import fs from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { claim } from './coordinator.mjs';
import { createHintEngine } from './hints.mjs';

const [com, baudText, hub, launchIdArg, modeArg] = process.argv.slice(2);
const launchId = /^[a-f0-9]{32}$/.test(launchIdArg || '') ? launchIdArg : crypto.randomBytes(16).toString('hex');
const launchMode = modeArg === 'bookmark' ? 'bookmark' : 'direct';
const baud = Number(baudText);
if (!/^COM[1-9]\d{0,3}$/.test(com) || Number(com.slice(3)) > 4096 || !Number.isInteger(baud) || baud < 1 || baud > 4000000 || !path.isAbsolute(hub || '')) {
  throw Error('Invalid session arguments');
}
const home = process.env.LOCALAPPDATA;
if (!home) throw Error('LOCALAPPDATA is not set');
const configDir = path.join(home, 'BenchRelayClean');
const configFile = path.join(configDir, 'settings.json');
const state = path.join(configDir, 'sessions');
const owners = path.join(configDir, 'owners');
await fs.mkdir(state, { recursive: true });

let closed = false;
let writeAllowed = false;
let quoted = false;
let bridge = null;
let wire = null;
let timer = null;
let generation = null;
let restartingForRevoke = false;
let lastError = '';
const startedAt = Date.now();
const controlSecret = crypto.randomBytes(32).toString('hex');
const agentSecret = crypto.randomBytes(32).toString('hex');
const watchers = new Set();
const notices = new Set();

const hints = createHintEngine({
  mode: 'serial',
  targetId: com,
  configDir,
  configFile,
  writeDevice: buf => wire.write(buf),
  isConnected: () => Boolean(wire && !wire.destroyed),
  isClosed: () => closed
});
await hints.init();

const note = text => process.stdout.write(`\r\n[BenchRelay ${com}] ${text}\r\n`);
function waitChild(p) {
  return new Promise(resolve => {
    if (p.exitCode !== null || p.signalCode !== null) return resolve();
    p.once('close', resolve);
  });
}

function clearWrite() {
  writeAllowed = false;
  for (const peer of watchers) peer.destroy();
}

function setWrite(value) {
  if (!wire || wire.destroyed || !generation) throw Error('No active device connection');
  const wasWritable = writeAllowed;
  clearWrite();
  if (!value && wasWritable) {
    restartingForRevoke = true;
    wire.destroy();
    if (bridge) bridge.kill();
  } else if (value) {
    writeAllowed = true;
  }
  note(writeAllowed
    ? 'Agent read-write enabled. Reconnect sharing clients. Your keyboard remains active.'
    : 'Agent read-only enabled. Bridge refreshed to discard pending data. Your keyboard remains active.');
}

function currentStatus() {
  return {
    com,
    baud,
    launchId,
    launchMode,
    connected: !!wire && !wire.destroyed,
    mode: writeAllowed && wire && !wire.destroyed ? 'readwrite' : 'readonly',
    generation,
    watchers: watchers.size,
    startedAt,
    lastError,
    pid: process.pid
  };
}

async function endBridge() {
  clearWrite();
  hints.resetInputState();
  generation = null;
  restartingForRevoke = false;
  clearTimeout(timer);
  timer = null;
  if (wire) {
    wire.destroy();
    wire = null;
  }
  if (bridge) {
    const child = bridge;
    bridge = null;
    child.kill();
    await waitChild(child);
  }
}

let sharing, control, noticeServer;
async function shutdown() {
  if (closed) return;
  closed = true;
  note('Closing this session.');
  process.stdin.pause();
  await hints.flushHistory();
  await endBridge();
  for (const socket of watchers) socket.destroy();
  for (const socket of notices) socket.destroy();
  if (sharing) await new Promise(resolve => sharing.close(resolve));
  if (noticeServer) await new Promise(resolve => noticeServer.close(resolve));
  if (control) await new Promise(resolve => control.close(resolve));
  try {
    const file = path.join(state, `${com}.json`);
    const current = JSON.parse(await fs.readFile(file, 'utf8'));
    if (current.secret === agentSecret) await fs.unlink(file);
  } catch {}
}

const owner = await claim(com, owners, async () => {
  await shutdown();
  setTimeout(() => process.exit(0), 50);
});

sharing = net.createServer(socket => {
  socket.setTimeout(5000, () => socket.destroy());
  let auth = Buffer.alloc(0), accepted = false;
  socket.on('error', () => {});
  socket.on('close', () => watchers.delete(socket));
  socket.on('data', data => {
    if (!accepted) {
      auth = Buffer.concat([auth, data]);
      const index = auth.indexOf(10);
      if (index < 0) {
        if (auth.length > 1024) return socket.destroy();
        return;
      }
      if (auth.subarray(0, index).toString('ascii').trim() !== agentSecret) return socket.destroy();
      accepted = true;
      socket.setTimeout(0);
      watchers.add(socket);
      data = auth.subarray(index + 1);
      auth = null;
    }
    if (data.length && writeAllowed && wire && !wire.destroyed) wire.write(data);
  });
});

await new Promise((resolve, reject) => {
  sharing.once('error', reject);
  sharing.listen(0, '127.0.0.1', resolve);
});

noticeServer = net.createServer(socket => {
  socket.setTimeout(5000, () => socket.destroy());
  let auth = Buffer.alloc(0), accepted = false;
  socket.on('error', () => {});
  socket.on('close', () => notices.delete(socket));
  socket.on('data', data => {
    if (!accepted) {
      auth = Buffer.concat([auth, data]);
      const index = auth.indexOf(10);
      if (index < 0) {
        if (auth.length > 1024) return socket.destroy();
        return;
      }
      if (auth.subarray(0, index).toString('ascii').trim() !== agentSecret) return socket.destroy();
      accepted = true;
      socket.setTimeout(0);
      notices.add(socket);
      data = auth.subarray(index + 1);
      auth = null;
    }
    if (data.length) process.stdout.write(data);
  });
});

await new Promise((resolve, reject) => {
  noticeServer.once('error', reject);
  noticeServer.listen(0, '127.0.0.1', resolve);
});

control = net.createServer(socket => {
  socket.setTimeout(1500, () => socket.destroy());
  socket.on('error', () => {});
  let input = '';
  socket.on('data', async bytes => {
    input += bytes.toString('utf8');
    if (input.length > 2048) return socket.destroy();
    if (!input.includes('\n')) return;
    try {
      const request = JSON.parse(input.slice(0, input.indexOf('\n')));
      if (request.secret !== controlSecret) return socket.destroy();
      if (request.action === 'set') {
        if (request.launchId !== launchId || !generation || request.generation !== generation) {
          throw Error('Connection changed; refresh and confirm again.');
        }
        if (!['readonly', 'readwrite'].includes(request.mode)) throw Error('Invalid mode');
        setWrite(request.mode === 'readwrite');
      } else if (request.action === 'stop') {
        if (request.launchId && request.launchId !== launchId) throw Error('Session already replaced.');
        socket.end(JSON.stringify({ ok: true, stopping: true }) + '\n', () => {
          shutdown().then(() => owner.release()).finally(() => process.exit(0));
        });
        return;
      } else if (request.action === 'tail') {
        const maxBytes = Math.min(16384, Math.max(256, Number(request.bytes) || 8192));
        const slice = hints.getTailBytes(maxBytes);
        socket.end(JSON.stringify({
          ok: true,
          ...currentStatus(),
          text: slice.toString('utf8'),
          bytes: slice.length
        }) + '\n');
        return;
      } else if (request.action === 'reload-ai') {
        await hints.reloadAiConfig();
      } else if (request.action !== 'status') {
        throw Error('Invalid action');
      }
      socket.end(JSON.stringify({ ok: true, ...currentStatus() }) + '\n');
    } catch (e) {
      socket.end(JSON.stringify({ ok: false, error: e.message }) + '\n');
    }
  });
});

await new Promise((resolve, reject) => {
  control.once('error', reject);
  control.listen(0, '127.0.0.1', resolve);
});

await fs.writeFile(
  path.join(state, `${com}.json`),
  JSON.stringify({
    port: sharing.address().port,
    secret: agentSecret,
    noticePort: noticeServer.address().port,
    controlPort: control.address().port,
    controlSecret,
    launchId,
    launchMode,
    baud,
    startedAt,
    pid: process.pid
  }) + '\n',
  { mode: 0o600 }
);

async function startBridge() {
  if (closed) return;
  const listener = net.createServer(socket => {
    if (wire || closed) return socket.destroy();
    clearWrite();
    wire = socket;
    lastError = '';
    generation = crypto.randomBytes(16).toString('hex');
    note('Connected. Agent sharing is read-only. Your keyboard remains active. Ctrl+G toggles agent write access; Ctrl+] exits.');
    socket.on('data', bytes => {
      hints.onDeviceBytes(bytes);
      if (!process.stdout.write(bytes)) {
        socket.pause();
        process.stdout.once('drain', () => { if (!socket.destroyed) socket.resume(); });
      }
      for (const peer of watchers) {
        if (peer.writableLength > 1048576) {
          peer.destroy();
          continue;
        }
        peer.write(bytes);
      }
    });
    socket.on('error', () => {});
    socket.on('close', () => {
      if (wire === socket) {
        clearWrite();
        hints.clearGhost();
        generation = null;
        wire = null;
      }
    });
  });

  await new Promise((resolve, reject) => {
    listener.once('error', reject);
    listener.listen(0, '127.0.0.1', resolve);
  });

  if (closed) {
    listener.close();
    return;
  }

  const port = listener.address().port;
  const child = spawn(
    hub,
    [
      '--write-limit=1048576',
      `--baud=${baud}`,
      '--data=8',
      '--parity=no',
      '--stop=1',
      '--octs=off',
      '--odsr=off',
      '--idsr=off',
      '--use-driver=serial',
      `\\\\.\\${com}`,
      '--use-driver=tcp',
      '--write-limit=1048576',
      '--interface=127.0.0.1',
      `*127.0.0.1:${port}`
    ],
    { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] }
  );
  bridge = child;
  let errText = '';
  child.stderr.on('data', b => { errText = (errText + b.toString()).slice(-2048); });
  child.on('error', err => {
    lastError = err.message;
    note(`Could not start bridge: ${err.message}`);
  });
  child.once('close', () => {
    listener.close();
    if (bridge === child) bridge = null;
    clearWrite();
    hints.clearGhost();
    generation = null;
    if (wire) {
      wire.destroy();
      wire = null;
    }
    if (closed) return;
    if (restartingForRevoke) {
      restartingForRevoke = false;
      timer = setTimeout(() => startBridge().catch(e => note(e.message)), 50);
      return;
    }
    const cleanErr = errText.replace(/[^\x20-\x7e\r\n]/g, '?').trim();
    if (cleanErr) lastError = cleanErr;
    note('Bridge disconnected or could not open the port. Check connection and port availability. Retrying in 2 seconds.');
    if (cleanErr) note(`Bridge details: ${cleanErr}`);
    timer = setTimeout(() => startBridge().catch(e => note(e.message)), 2000);
  });
}

process.stdin.on('data', buffer => {
  if (!quoted && hints.tryAcceptShortcut(buffer, quoted)) return;

  const forward = [];
  const stateObj = { changed: false };
  for (let i = 0; i < buffer.length; i++) {
    const byte = buffer[i];
    if (quoted) {
      quoted = false;
      forward.push(byte);
      continue;
    }
    if (byte === 22) { // Ctrl+V
      quoted = true;
      continue;
    }
    if (byte === 29) { // Ctrl+]
      shutdown().then(() => owner.release()).finally(() => process.exit());
      return;
    }
    if (byte === 7) { // Ctrl+G
      hints.clearGhost();
      try { setWrite(!writeAllowed); }
      catch { note('No device connected; agent sharing remains read-only.'); }
      continue;
    }
    hints.onInputByte(byte, i, buffer, stateObj);
    forward.push(byte);
  }

  if (forward.length && wire && !wire.destroyed) wire.write(Buffer.from(forward));
  if (stateObj.changed) hints.scheduleSuggestions();
});

process.stdin.on('end', () => shutdown().then(() => owner.release()).finally(() => process.exit()));
process.once('SIGTERM', () => shutdown().then(() => owner.release()).finally(() => process.exit()));
process.stdin.resume();
await startBridge();

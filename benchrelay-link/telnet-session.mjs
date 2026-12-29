import fs from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import crypto from 'node:crypto';
import { claim } from './coordinator.mjs';
import { createHintEngine } from './hints.mjs';

const [sessionId, hostArg, portText, launchIdArg, modeArg] = process.argv.slice(2);
const host = String(hostArg || '').trim();
const telnetPort = Number(portText || 23);
const launchId = /^[a-f0-9]{32}$/.test(launchIdArg || '') ? launchIdArg : crypto.randomBytes(16).toString('hex');
const launchMode = modeArg === 'bookmark' ? 'bookmark' : 'direct';

if (
  !/^[A-Za-z0-9_-]{4,48}$/.test(sessionId || '') ||
  !/^[A-Za-z0-9._:-]{1,253}$/.test(host) ||
  !Number.isInteger(telnetPort) ||
  telnetPort < 1 ||
  telnetPort > 65535
) {
  throw Error('Invalid Telnet session arguments');
}

const home = process.env.LOCALAPPDATA;
if (!home) throw Error('LOCALAPPDATA is not set');
const configDir = path.join(home, 'BenchRelayClean');
const configFile = path.join(configDir, 'settings.json');
const state = path.join(configDir, 'telnet-sessions');
const owners = path.join(configDir, 'owners');
await fs.mkdir(state, { recursive: true });

const targetLabel = `${host}:${telnetPort}`;
const ownerKey = `TELNET_${host.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 64)}_${telnetPort}`;

let closed = false;
let writeAllowed = false;
let quoted = false;
let wire = null;
let timer = null;
let generation = null;
let restartingForRevoke = false;
let lastError = '';
let remoteEcho = false;
let remoteNaws = false;
const startedAt = Date.now();
const controlSecret = crypto.randomBytes(32).toString('hex');
const agentSecret = crypto.randomBytes(32).toString('hex');
const watchers = new Set();
const notices = new Set();

const hints = createHintEngine({
  mode: 'serial',
  targetId: targetLabel,
  configDir,
  configFile,
  writeDevice: buf => writeToTelnet(buf),
  isConnected: () => Boolean(wire && !wire.destroyed),
  isClosed: () => closed
});
await hints.init();

const note = text => process.stdout.write(`\r\n[BenchRelay Telnet ${targetLabel}] ${text}\r\n`);

// Minimal RFC 854/855/1073/1091 Telnet IAC negotiation & payload stripper
const IAC = 255;
const DONT = 254;
const DO = 253;
const WONT = 252;
const WILL = 251;
const SB = 250;
const SE = 240;
const OPT_ECHO = 1;
const OPT_SGA = 3;
const OPT_TTYPE = 24;
const OPT_NAWS = 31;

function sendNaws(socket) {
  if (!socket || socket.destroyed || !remoteNaws) return;
  const cols = Math.max(40, Math.min(65535, Number(process.stdout.columns || process.env.BENCHRELAY_COLS) || 120));
  const rows = Math.max(12, Math.min(65535, Number(process.stdout.rows || process.env.BENCHRELAY_ROWS) || 32));
  const payload = [IAC, SB, OPT_NAWS, (cols >> 8) & 0xff, cols & 0xff, (rows >> 8) & 0xff, rows & 0xff, IAC, SE];
  const escaped = [];
  for (let i = 0; i < payload.length; i++) {
    escaped.push(payload[i]);
    if (i >= 3 && i < payload.length - 2 && payload[i] === IAC) escaped.push(IAC);
  }
  socket.write(Buffer.from(escaped));
}

function createTelnetDecoder(socket) {
  let stateMode = 0; // 0=DATA, 1=IAC, 2=CMD(DO/DONT/WILL/WONT), 3=SB, 4=SB_IAC
  let cmdCode = 0;
  let sbOption = 0;
  let sbBuf = [];

  return function decode(chunk) {
    const out = [];
    const replies = [];
    for (let i = 0; i < chunk.length; i++) {
      const b = chunk[i];
      if (stateMode === 0) {
        if (b === IAC) stateMode = 1;
        else out.push(b);
      } else if (stateMode === 1) {
        if (b === IAC) {
          out.push(IAC);
          stateMode = 0;
        } else if (b === WILL || b === WONT || b === DO || b === DONT) {
          cmdCode = b;
          stateMode = 2;
        } else if (b === SB) {
          sbBuf = [];
          sbOption = -1;
          stateMode = 3;
        } else {
          stateMode = 0;
        }
      } else if (stateMode === 2) {
        const opt = b;
        if (cmdCode === WILL) {
          if (opt === OPT_ECHO || opt === OPT_SGA) {
            if (opt === OPT_ECHO) remoteEcho = true;
            replies.push(IAC, DO, opt);
          } else {
            replies.push(IAC, DONT, opt);
          }
        } else if (cmdCode === WONT) {
          if (opt === OPT_ECHO) remoteEcho = false;
          replies.push(IAC, DONT, opt);
        } else if (cmdCode === DO) {
          if (opt === OPT_SGA || opt === OPT_TTYPE) {
            replies.push(IAC, WILL, opt);
          } else if (opt === OPT_NAWS) {
            remoteNaws = true;
            replies.push(IAC, WILL, OPT_NAWS);
          } else {
            replies.push(IAC, WONT, opt);
          }
        } else if (cmdCode === DONT) {
          if (opt === OPT_NAWS) remoteNaws = false;
          replies.push(IAC, WONT, opt);
        }
        stateMode = 0;
      } else if (stateMode === 3) {
        if (b === IAC) {
          stateMode = 4;
        } else if (sbOption < 0) {
          sbOption = b;
        } else if (sbBuf.length < 64) {
          sbBuf.push(b);
        }
      } else if (stateMode === 4) {
        if (b === SE) {
          if (sbOption === OPT_TTYPE && sbBuf[0] === 1) {
            replies.push(IAC, SB, OPT_TTYPE, 0, ...Buffer.from('xterm-256color', 'ascii'), IAC, SE);
          }
          stateMode = 0;
        } else if (b === IAC) {
          if (sbBuf.length < 64) sbBuf.push(IAC);
          stateMode = 3;
        } else {
          stateMode = 0;
        }
      }
    }
    if (replies.length && socket && !socket.destroyed) {
      socket.write(Buffer.from(replies));
      if (remoteNaws) sendNaws(socket);
    }
    return Buffer.from(out);
  };
}

function encodeTelnetTx(buf) {
  let hasIac = false;
  for (let i = 0; i < buf.length; i++) {
    if (buf[i] === IAC) {
      hasIac = true;
      break;
    }
  }
  if (!hasIac) return buf;
  const out = [];
  for (let i = 0; i < buf.length; i++) {
    out.push(buf[i]);
    if (buf[i] === IAC) out.push(IAC);
  }
  return Buffer.from(out);
}

function writeToTelnet(buf) {
  if (!wire || wire.destroyed) return;
  wire.write(encodeTelnetTx(buf));
}

function clearWrite() {
  writeAllowed = false;
  for (const peer of watchers) peer.destroy();
}

function setWrite(value) {
  if (!wire || wire.destroyed || !generation) throw Error('No active Telnet connection');
  const wasWritable = writeAllowed;
  clearWrite();
  if (!value && wasWritable) {
    restartingForRevoke = true;
    wire.destroy();
  } else if (value) {
    writeAllowed = true;
  }
  note(writeAllowed
    ? 'Agent read-write enabled. Reconnect sharing clients. Your keyboard remains active.'
    : 'Agent read-only enabled. Connection refreshed to discard pending data. Your keyboard remains active.');
}

function currentStatus() {
  return {
    id: sessionId,
    host,
    port: telnetPort,
    target: targetLabel,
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
  remoteEcho = false;
  remoteNaws = false;
  clearTimeout(timer);
  timer = null;
  if (wire) {
    wire.destroy();
    wire = null;
  }
}

let sharing, noticeServer, control;
async function shutdown() {
  if (closed) return;
  closed = true;
  note('Closing this Telnet session.');
  process.stdin.pause();
  await hints.flushHistory();
  await endBridge();
  for (const socket of watchers) socket.destroy();
  for (const socket of notices) socket.destroy();
  if (sharing) await new Promise(resolve => sharing.close(resolve));
  if (noticeServer) await new Promise(resolve => noticeServer.close(resolve));
  if (control) await new Promise(resolve => control.close(resolve));
  try {
    const file = path.join(state, `${sessionId}.json`);
    const current = JSON.parse(await fs.readFile(file, 'utf8'));
    if (current.secret === agentSecret) await fs.unlink(file);
  } catch {}
}

const owner = await claim(ownerKey, owners, async () => {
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
    if (data.length && writeAllowed && wire && !wire.destroyed) writeToTelnet(data);
  });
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

await Promise.all([
  new Promise((resolve, reject) => {
    sharing.once('error', reject);
    sharing.listen(0, '127.0.0.1', resolve);
  }),
  new Promise((resolve, reject) => {
    noticeServer.once('error', reject);
    noticeServer.listen(0, '127.0.0.1', resolve);
  }),
  new Promise((resolve, reject) => {
    control.once('error', reject);
    control.listen(0, '127.0.0.1', resolve);
  })
]);

await fs.writeFile(
  path.join(state, `${sessionId}.json`),
  JSON.stringify({
    ...currentStatus(),
    sharingPort: sharing.address().port,
    secret: agentSecret,
    noticePort: noticeServer.address().port,
    controlPort: control.address().port,
    controlSecret
  }) + '\n',
  { mode: 0o600 }
);

function startBridge() {
  if (closed) return;
  clearWrite();
  const socket = net.createConnection({ host, port: telnetPort });
  const decode = createTelnetDecoder(socket);
  let sockErr = '';

  socket.once('connect', () => {
    if (closed) {
      socket.destroy();
      return;
    }
    wire = socket;
    lastError = '';
    restartingForRevoke = false;
    generation = crypto.randomBytes(16).toString('hex');
    note('Connected. Agent sharing is read-only. Your keyboard remains active. Ctrl+G toggles agent write access; Ctrl+] exits.');
  });

  socket.on('data', rawBytes => {
    const bytes = decode(rawBytes);
    if (!bytes.length) return;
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

  socket.on('error', err => {
    sockErr = err.message || err.code || 'Connection error';
    lastError = sockErr;
  });

  socket.once('close', () => {
    const wasActive = wire === socket;
    if (wasActive) wire = null;
    clearWrite();
    hints.clearGhost();
    generation = null;
    remoteEcho = false;
    remoteNaws = false;
    if (closed) return;
    if (restartingForRevoke) {
      restartingForRevoke = false;
      timer = setTimeout(startBridge, 50);
      return;
    }
    note(`Telnet disconnected${sockErr ? ` (${sockErr})` : ''}. Retrying in 2 seconds.`);
    timer = setTimeout(startBridge, 2000);
  });
}

process.stdout.on('resize', () => {
  if (wire && !wire.destroyed && remoteNaws) sendNaws(wire);
});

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
      shutdown().then(() => owner.release()).finally(() => process.exit(0));
      return;
    }
    if (byte === 7) { // Ctrl+G
      hints.clearGhost();
      try { setWrite(!writeAllowed); }
      catch { note('No Telnet target connected; agent sharing remains read-only.'); }
      continue;
    }
    hints.onInputByte(byte, i, buffer, stateObj);
    forward.push(byte);
  }

  if (forward.length && wire && !wire.destroyed) {
    const buf = Buffer.from(forward);
    writeToTelnet(buf);
    if (!remoteEcho && !hints.isClosed?.()) {
      // Wait: BusyBox telnetd usually negotiates WILL ECHO; when remote does not echo, let target handle or keep clean.
    }
  }
  if (stateObj.changed) hints.scheduleSuggestions();
});

process.stdin.on('end', () => shutdown().then(() => owner.release()).finally(() => process.exit(0)));
process.once('SIGTERM', () => shutdown().then(() => owner.release()).finally(() => process.exit(0)));
process.stdin.resume();
startBridge();

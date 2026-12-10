import fs from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { createHintEngine } from './hints.mjs';

const [
  sessionId,
  target,
  portText,
  ytmuxFlag,
  cwdArg = '',
  conptyExe = 'direct',
  sshExe = 'ssh.exe',
  launchIdArg = '',
  modeArg = 'direct'
] = process.argv.slice(2);

if (!/^[A-Za-z0-9_-]{4,48}$/.test(sessionId || '')) throw Error('Invalid SSH session id');
if (!/^[A-Za-z0-9._-]+(?:@[A-Za-z0-9._:-]+)?$/.test(target || '')) throw Error('Invalid SSH target');
const sshPort = Number(portText || 22);
if (!Number.isInteger(sshPort) || sshPort < 1 || sshPort > 65535) throw Error('Invalid SSH port');
const useYtmux = ytmuxFlag === '1' || ytmuxFlag === 'true';
const cwd = String(cwdArg || '').replace(/[\r\n\x00-\x1f\x7f]/g, '').trim();
const launchId = /^[a-f0-9]{32}$/.test(launchIdArg || '') ? launchIdArg : crypto.randomBytes(16).toString('hex');
const launchMode = modeArg === 'bookmark' ? 'bookmark' : 'direct';

const home = process.env.LOCALAPPDATA;
if (!home) throw Error('LOCALAPPDATA is not set');
const configDir = path.join(home, 'BenchRelayClean');
const configFile = path.join(configDir, 'settings.json');
const sshStateDir = path.join(configDir, 'ssh-sessions');
await fs.mkdir(sshStateDir, { recursive: true });

let closed = false;
let wire = null;
let childProc = null;
let ctrlSock = null;
let quoted = false;
let connected = false;
const startedAt = Date.now();
const controlSecret = crypto.randomBytes(32).toString('hex');

const note = text => process.stdout.write(`\r\n[BenchRelay SSH] ${text}\r\n`);
const quoteSh = val => `'${String(val).replaceAll("'", "'\\''")}'`;

function writeToWire(buf) {
  if (!wire) return;
  if (typeof wire.write === 'function' && !wire.destroyed) wire.write(buf);
}

const hints = createHintEngine({
  mode: 'ssh',
  targetId: `${target}:${sshPort}`,
  configDir,
  configFile,
  writeDevice: writeToWire,
  isConnected: () => Boolean(wire && !wire.destroyed),
  isClosed: () => closed
});
await hints.init();

function buildSshArgs() {
  const args = ['-tt', '-p', String(sshPort), target];
  if (useYtmux) {
    const dirPart = cwd ? ` ${quoteSh(cwd)}` : '';
    const tmuxArgs = cwd ? `-c ${quoteSh(cwd)}` : '';
    const remote =
      `if command -v Ytmux >/dev/null 2>&1; then exec Ytmux open${dirPart}; ` +
      `elif [ -x "$HOME/bin/Ytmux" ]; then exec "$HOME/bin/Ytmux" open${dirPart}; ` +
      `elif [ -x /usr/local/bin/Ytmux ]; then exec /usr/local/bin/Ytmux open${dirPart}; ` +
      `elif command -v tmux >/dev/null 2>&1; then exec tmux new-session -A -s Ytmux ${tmuxArgs}; ` +
      `else exec "\${SHELL:-/bin/bash}" -l; fi`;
    args.push(remote);
  } else if (cwd) {
    args.push(`cd ${quoteSh(cwd)} && exec "\${SHELL:-/bin/bash}" -l`);
  }
  return args;
}

function currentStatus() {
  return {
    id: sessionId,
    target,
    port: sshPort,
    useYtmux,
    cwd,
    launchId,
    launchMode,
    connected,
    startedAt,
    pid: process.pid
  };
}

let controlServer;
async function shutdown() {
  if (closed) return;
  closed = true;
  hints.resetInputState();
  process.stdin.pause();
  await hints.flushHistory();
  if (ctrlSock && !ctrlSock.destroyed) ctrlSock.destroy();
  if (wire && !wire.destroyed) wire.destroy();
  if (childProc && childProc.exitCode === null && childProc.signalCode === null) {
    try { childProc.kill(); } catch {}
  }
  if (controlServer) await new Promise(r => controlServer.close(r));
  try {
    const file = path.join(sshStateDir, `${sessionId}.json`);
    const cur = JSON.parse(await fs.readFile(file, 'utf8'));
    if (cur.controlSecret === controlSecret) await fs.unlink(file);
  } catch {}
}

controlServer = net.createServer(socket => {
  socket.setTimeout(1500, () => socket.destroy());
  socket.on('error', () => {});
  let input = '';
  socket.on('data', async bytes => {
    input += bytes.toString('utf8');
    if (input.length > 2048) return socket.destroy();
    if (!input.includes('\n')) return;
    try {
      const req = JSON.parse(input.slice(0, input.indexOf('\n')));
      if (req.secret !== controlSecret) return socket.destroy();
      if (req.action === 'stop') {
        socket.end(JSON.stringify({ ok: true, stopping: true }) + '\n', () => {
          shutdown().finally(() => process.exit(0));
        });
        return;
      } else if (req.action === 'reload-ai') {
        await hints.reloadAiConfig();
      } else if (req.action !== 'status') {
        throw Error('Invalid action');
      }
      socket.end(JSON.stringify({ ok: true, ...currentStatus() }) + '\n');
    } catch (e) {
      socket.end(JSON.stringify({ ok: false, error: e.message }) + '\n');
    }
  });
});

await new Promise((resolve, reject) => {
  controlServer.once('error', reject);
  controlServer.listen(0, '127.0.0.1', resolve);
});

await fs.writeFile(
  path.join(sshStateDir, `${sessionId}.json`),
  JSON.stringify({
    ...currentStatus(),
    controlPort: controlServer.address().port,
    controlSecret
  }) + '\n',
  { mode: 0o600 }
);

function attachStreamHandlers(rxStream, txStream) {
  wire = txStream;
  connected = true;
  note(`Connected ${target}:${sshPort}${useYtmux ? ' [Ytmux]' : ''}. Ctrl+Space accepts hint; Ctrl+] disconnects.`);

  rxStream.on('data', bytes => {
    hints.onDeviceBytes(bytes);
    if (!process.stdout.write(bytes)) {
      rxStream.pause?.();
      process.stdout.once('drain', () => { if (!rxStream.destroyed) rxStream.resume?.(); });
    }
  });
  rxStream.on('error', () => {});
  rxStream.on('close', () => {
    connected = false;
    shutdown().finally(() => process.exit(0));
  });
}

async function startSshBridge() {
  const sshArgs = buildSshArgs();
  const useConpty = conptyExe && conptyExe !== 'direct' && path.isAbsolute(conptyExe);

  if (!useConpty) {
    const proc = spawn(sshExe, sshArgs, { stdio: ['pipe', 'pipe', 'pipe'] });
    childProc = proc;
    proc.stderr.on('data', d => process.stderr.write(d));
    proc.on('error', err => {
      note(`SSH launch failed: ${err.message}`);
      shutdown().finally(() => process.exit(1));
    });
    attachStreamHandlers(proc.stdout, proc.stdin);
    proc.once('close', code => {
      connected = false;
      shutdown().finally(() => process.exit(code || 0));
    });
    return;
  }

  const dataSrv = net.createServer(sock => {
    dataSrv.close();
    attachStreamHandlers(sock, sock);
  });
  const ctrlSrv = net.createServer(sock => {
    ctrlSrv.close();
    ctrlSock = sock;
    sock.on('error', () => {});
  });

  await Promise.all([
    new Promise((res, rej) => { dataSrv.once('error', rej); dataSrv.listen(0, '127.0.0.1', res); }),
    new Promise((res, rej) => { ctrlSrv.once('error', rej); ctrlSrv.listen(0, '127.0.0.1', res); })
  ]);

  const cols = Math.max(40, Number(process.stdout.columns || process.env.BENCHRELAY_COLS) || 120);
  const rows = Math.max(12, Number(process.stdout.rows || process.env.BENCHRELAY_ROWS) || 32);
  const args = [
    '--conpty',
    String(dataSrv.address().port),
    String(ctrlSrv.address().port),
    String(cols),
    String(rows),
    sshExe,
    ...sshArgs
  ];

  const proc = spawn(conptyExe, args, { stdio: 'ignore', windowsHide: true });
  childProc = proc;
  proc.on('error', err => {
    note(`ConPTY launch failed: ${err.message}`);
    shutdown().finally(() => process.exit(1));
  });
  proc.once('close', code => {
    connected = false;
    shutdown().finally(() => process.exit(code || 0));
  });

  process.stdout.on('resize', () => {
    if (ctrlSock && !ctrlSock.destroyed) {
      const c = Math.max(40, Number(process.stdout.columns) || 120);
      const r = Math.max(12, Number(process.stdout.rows) || 32);
      ctrlSock.write(`${c},${r}\n`);
    }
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
      shutdown().finally(() => process.exit(0));
      return;
    }
    hints.onInputByte(byte, i, buffer, stateObj);
    forward.push(byte);
  }

  if (forward.length) writeToWire(Buffer.from(forward));
  if (stateObj.changed) hints.scheduleSuggestions();
});

process.stdin.on('end', () => shutdown().finally(() => process.exit(0)));
process.once('SIGTERM', () => shutdown().finally(() => process.exit(0)));
process.stdin.resume();
await startSshBridge();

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
let autoInitSent = false;
let userInteracted = false;
let autoInitTimer = null;
let loginTail = '';
const startedAt = Date.now();
const controlSecret = crypto.randomBytes(32).toString('hex');
const agentSecret = crypto.randomBytes(32).toString('hex');
const watchers = new Set();
const notices = new Set();

const note = text => process.stdout.write(`\r\n[BenchRelay SSH] ${text}\r\n`);
const quoteSh = val => `'${String(val).replaceAll("'", "'\\''")}'`;
const stripAnsi = s => String(s || '').replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '');
const SENSITIVE_LOGIN_RE = /(?:password|passphrase|verification code|are you sure you want to continue connecting|yes\/no)\s*:?\s*$/i;
const SHELL_PROMPT_RE = /(?:^|[\r\n])[^\r\n]{0,120}(?:\$|#|❯|%>)\s*$/;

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
  return [
    '-tt',
    '-p', String(sshPort),
    '-o', 'StrictHostKeyChecking=no',
    '-o', 'UserKnownHostsFile=/dev/null',
    '-o', 'HostKeyAlgorithms=+ssh-rsa',
    '-o', 'PubkeyAcceptedAlgorithms=+ssh-rsa',
    '-o', 'KexAlgorithms=+diffie-hellman-group14-sha1,diffie-hellman-group1-sha1',
    target
  ];
}

function buildAutoInitCommand() {
  const dirPart = cwd ? ` ${quoteSh(cwd)}` : '';
  const cdPart = cwd ? `cd ${quoteSh(cwd)}` : '';
  if (useYtmux) {
    const tmuxArgs = cwd ? `-c ${quoteSh(cwd)}` : '';
    const ytmuxCmd =
      `(command -v Ytmux >/dev/null 2>&1 && Ytmux open${dirPart} || ` +
      `([ -x "$HOME/bin/Ytmux" ] && "$HOME/bin/Ytmux" open${dirPart}) || ` +
      `([ -x /usr/local/bin/Ytmux ] && /usr/local/bin/Ytmux open${dirPart}) || ` +
      `tmux new-session -A -s Ytmux ${tmuxArgs})`;
    return cdPart ? `${cdPart} && ${ytmuxCmd}` : ytmuxCmd;
  }
  return cdPart;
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
    mode: 'readwrite',
    watchers: watchers.size,
    startedAt,
    pid: process.pid
  };
}

let sharing, noticeServer, controlServer;
async function shutdown() {
  if (closed) return;
  closed = true;
  clearTimeout(autoInitTimer);
  hints.resetInputState();
  process.stdin.pause();
  await hints.flushHistory();
  for (const s of watchers) s.destroy();
  for (const s of notices) s.destroy();
  if (ctrlSock && !ctrlSock.destroyed) ctrlSock.destroy();
  if (wire && !wire.destroyed) wire.destroy();
  if (childProc && childProc.exitCode === null && childProc.signalCode === null) {
    try { childProc.kill(); } catch {}
  }
  if (sharing) await new Promise(r => sharing.close(r));
  if (noticeServer) await new Promise(r => noticeServer.close(r));
  if (controlServer) await new Promise(r => controlServer.close(r));
  try {
    const file = path.join(sshStateDir, `${sessionId}.json`);
    const cur = JSON.parse(await fs.readFile(file, 'utf8'));
    if (cur.controlSecret === controlSecret) await fs.unlink(file);
  } catch {}
}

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
    if (data.length && wire && !wire.destroyed) wire.write(data);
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
      } else if (req.action === 'tail') {
        const maxBytes = Math.min(16384, Math.max(256, Number(req.bytes) || 8192));
        const slice = hints.getTailBytes(maxBytes);
        socket.end(JSON.stringify({
          ok: true,
          ...currentStatus(),
          text: slice.toString('utf8'),
          bytes: slice.length
        }) + '\n');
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
    controlServer.once('error', reject);
    controlServer.listen(0, '127.0.0.1', resolve);
  })
]);

await fs.writeFile(
  path.join(sshStateDir, `${sessionId}.json`),
  JSON.stringify({
    ...currentStatus(),
    sharingPort: sharing.address().port,
    secret: agentSecret,
    noticePort: noticeServer.address().port,
    controlPort: controlServer.address().port,
    controlSecret
  }) + '\n',
  { mode: 0o600 }
);

function attachStreamHandlers(rxStream, txStream) {
  wire = txStream;
  connected = true;
  note(`Connected ${target}:${sshPort}${useYtmux ? ' [Ytmux]' : ''}. AI read-write ready. Ctrl+F accepts hint; Ctrl+] disconnects.`);

  rxStream.on('data', bytes => {
    hints.onDeviceBytes(bytes);
    if (!process.stdout.write(bytes)) {
      rxStream.pause?.();
      process.stdout.once('drain', () => { if (!rxStream.destroyed) rxStream.resume?.(); });
    }
    for (const peer of watchers) {
      if (peer.writableLength > 1048576) {
        peer.destroy();
        continue;
      }
      peer.write(bytes);
    }
    if (!autoInitSent && !userInteracted && (useYtmux || cwd)) {
      loginTail = (loginTail + stripAnsi(bytes.toString('utf8'))).slice(-1024);
      if (!SENSITIVE_LOGIN_RE.test(loginTail) && SHELL_PROMPT_RE.test(loginTail)) {
        clearTimeout(autoInitTimer);
        autoInitTimer = setTimeout(() => {
          if (autoInitSent || userInteracted || closed || !wire || wire.destroyed) return;
          autoInitSent = true;
          const cmd = buildAutoInitCommand();
          if (cmd) writeToWire(Buffer.from(cmd + '\r', 'utf8'));
        }, 50);
      }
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
  if (!autoInitSent && buffer.length) {
    userInteracted = true;
    clearTimeout(autoInitTimer);
  }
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

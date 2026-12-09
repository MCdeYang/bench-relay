import fs from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { claim } from './coordinator.mjs';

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

// In-memory rolling output ring buffer (never written to disk)
const RING_MAX_BYTES = 16384;
let ringBuffer = Buffer.alloc(0);
function appendRing(bytes) {
  if (!bytes || !bytes.length) return;
  ringBuffer = Buffer.concat([ringBuffer, bytes]);
  if (ringBuffer.length > RING_MAX_BYTES) {
    ringBuffer = ringBuffer.subarray(ringBuffer.length - RING_MAX_BYTES);
  }
}

// --- Inline AI / Local Ghost-Text Completion Engine ---
const EMBEDDED_COMMANDS = [
  'uci show', 'uci commit', 'uci set ', 'uci get ',
  'opkg update', 'opkg install ', 'opkg list-installed',
  'logread -f', 'logread -l 100', 'dmesg | tail -n 50',
  'cat /proc/mtd', 'cat /proc/cpuinfo', 'cat /etc/openwrt_release',
  'ifconfig', 'ip addr show', 'ip route show', 'iwinfo',
  'ps w', 'top -d 1', 'df -h', 'free -m', 'netstat -tulnp',
  'sysupgrade -n ', 'reboot', 'poweroff',
  'printenv', 'setenv ', 'saveenv', 'tftpboot ', 'bootm ', 'md.b ', 'ping '
];
const sessionCmdHistory = [];
function rememberTypedCommand(cmd) {
  const clean = cmd.trim();
  if (clean.length < 2 || clean.length > 160) return;
  const idx = sessionCmdHistory.indexOf(clean);
  if (idx >= 0) sessionCmdHistory.splice(idx, 1);
  sessionCmdHistory.unshift(clean);
  if (sessionCmdHistory.length > 40) sessionCmdHistory.length = 40;
}

let aiConfig = { enabled: false, baseUrl: '', apiKey: '', model: '' };
let aiConfigMtime = 0;
async function loadAiConfig() {
  try {
    const st = await fs.stat(configFile);
    if (st.mtimeMs === aiConfigMtime) return aiConfig;
    aiConfigMtime = st.mtimeMs;
    const parsed = JSON.parse(await fs.readFile(configFile, 'utf8'));
    const ai = parsed?.ai || {};
    aiConfig = {
      enabled: Boolean(ai.enabled && ai.baseUrl && ai.model),
      baseUrl: String(ai.baseUrl || '').replace(/\/+$/, ''),
      apiKey: String(ai.apiKey || ''),
      model: String(ai.model || '')
    };
  } catch {
    aiConfig = { enabled: false, baseUrl: '', apiKey: '', model: '' };
  }
  return aiConfig;
}
await loadAiConfig();

let typedBuffer = '';
let cursorAtEnd = true;
let ghostSuffix = '';
let ghostDebounce = null;
let ghostRedrawTimer = null;
let ghostAbort = null;
let pendingEchoCount = 0;

function clearGhost() {
  clearTimeout(ghostRedrawTimer);
  ghostRedrawTimer = null;
  if (ghostSuffix) {
    ghostSuffix = '';
    process.stdout.write('\x1b[K');
  }
}

function renderGhost(suffix) {
  if (!suffix || !cursorAtEnd || closed) return;
  if (ghostSuffix) process.stdout.write('\x1b[K');
  ghostSuffix = suffix;
  // Save cursor, write dim grey ghost text, reset SGR, restore cursor
  process.stdout.write(`\x1b7\x1b[90m${suffix}\x1b[0m\x1b8`);
}

function localSuggestionFor(prefix) {
  if (!prefix || prefix.length < 2) return '';
  for (const item of sessionCmdHistory) {
    if (item.startsWith(prefix) && item.length > prefix.length) {
      return item.slice(prefix.length);
    }
  }
  for (const item of EMBEDDED_COMMANDS) {
    if (item.startsWith(prefix) && item.length > prefix.length) {
      return item.slice(prefix.length);
    }
  }
  return '';
}

function sanitizeCompletion(raw, prefix) {
  if (!raw || typeof raw !== 'string') return '';
  let text = raw.replace(/\r?\n[\s\S]*$/, '').replace(/^`+|`+$/g, '');
  if (text.startsWith(prefix)) text = text.slice(prefix.length);
  if (!text || /[\x00-\x1f\x7f]/.test(text) || text.length > 96) return '';
  return text;
}

async function fetchLlmSuggestion(prefix, signal) {
  const cfg = await loadAiConfig();
  if (!cfg.enabled || !cfg.baseUrl || !cfg.model) return '';
  const tailText = ringBuffer.subarray(Math.max(0, ringBuffer.length - 1800))
    .toString('utf8')
    .replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '')
    .replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '');
  const endpoint = cfg.baseUrl.endsWith('/chat/completions')
    ? cfg.baseUrl
    : `${cfg.baseUrl}/chat/completions`;
  const headers = { 'Content-Type': 'application/json' };
  if (cfg.apiKey) headers.Authorization = `Bearer ${cfg.apiKey}`;
  const res = await fetch(endpoint, {
    method: 'POST',
    headers,
    signal,
    body: JSON.stringify({
      model: cfg.model,
      temperature: 0.1,
      max_tokens: 40,
      messages: [
        {
          role: 'system',
          content: 'You are an inline terminal command autocomplete engine for embedded Linux/OpenWrt/U-Boot serial consoles. Given recent terminal output and the user\'s typed command prefix, output ONLY the remaining suffix characters to complete the command on a single line. No markdown, no quotes, no explanation, no newline. Output empty string if unsure.'
        },
        {
          role: 'user',
          content: `Recent output:\n${tailText.slice(-900)}\n\nTyped prefix: ${prefix}`
        }
      ]
    })
  });
  if (!res.ok) return '';
  const data = await res.json();
  const content = data?.choices?.[0]?.message?.content || '';
  return sanitizeCompletion(content, prefix);
}

function scheduleSuggestions() {
  clearTimeout(ghostDebounce);
  if (ghostAbort) {
    ghostAbort.abort();
    ghostAbort = null;
  }
  if (!aiConfig.enabled || !cursorAtEnd || typedBuffer.length < 2) return;

  const snapshot = typedBuffer;
  const local = localSuggestionFor(snapshot);
  if (local) {
    clearTimeout(ghostRedrawTimer);
    ghostRedrawTimer = setTimeout(() => {
      if (cursorAtEnd && typedBuffer === snapshot && pendingEchoCount === 0) {
        renderGhost(local);
      }
    }, 35);
  }

  ghostDebounce = setTimeout(async () => {
    const cfg = await loadAiConfig();
    if (!cfg.enabled || !cursorAtEnd || typedBuffer !== snapshot) return;
    const ctrl = new AbortController();
    ghostAbort = ctrl;
    const timerAbort = setTimeout(() => ctrl.abort(), 3500);
    try {
      const suffix = await fetchLlmSuggestion(snapshot, ctrl.signal);
      if (suffix && cursorAtEnd && typedBuffer === snapshot && !ctrl.signal.aborted) {
        renderGhost(suffix);
      }
    } catch {
      // Network/timeout errors silently keep local suggestion or nothing
    } finally {
      clearTimeout(timerAbort);
      if (ghostAbort === ctrl) ghostAbort = null;
    }
  }, 350);
}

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
  clearGhost();
  clearTimeout(ghostDebounce);
  if (ghostAbort) ghostAbort.abort();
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

let sharing, control;
async function shutdown() {
  if (closed) return;
  closed = true;
  note('Closing this session.');
  process.stdin.pause();
  await endBridge();
  for (const socket of watchers) socket.destroy();
  if (sharing) await new Promise(resolve => sharing.close(resolve));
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
      if (auth.length > 1024) return socket.destroy();
      const index = auth.indexOf(10);
      if (index < 0) return;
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
        const maxBytes = Math.min(RING_MAX_BYTES, Math.max(256, Number(request.bytes) || 8192));
        const slice = ringBuffer.subarray(Math.max(0, ringBuffer.length - maxBytes));
        socket.end(JSON.stringify({
          ok: true,
          ...currentStatus(),
          text: slice.toString('utf8'),
          bytes: slice.length
        }) + '\n');
        return;
      } else if (request.action === 'reload-ai') {
        aiConfigMtime = 0;
        await loadAiConfig();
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
      appendRing(bytes);
      if (pendingEchoCount > 0) {
        pendingEchoCount = Math.max(0, pendingEchoCount - bytes.length);
      } else if (ghostSuffix && (bytes.includes(10) || bytes.length > 32 || bytes.includes(27))) {
        // Asynchronous log/newline/ANSI output arrived: clear ghost text to prevent visual overlap
        clearGhost();
        if (bytes.includes(10)) {
          typedBuffer = '';
          cursorAtEnd = true;
        }
      }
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
        clearGhost();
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
    clearGhost();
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
  // Handle Right Arrow (\x1b[C or \x1bOC) ghost completion accept when at end of typed line
  if (
    aiConfig.enabled &&
    ghostSuffix &&
    cursorAtEnd &&
    !quoted &&
    (buffer.equals(Buffer.from([27, 91, 67])) || buffer.equals(Buffer.from([27, 79, 67])))
  ) {
    const accept = ghostSuffix;
    clearGhost();
    typedBuffer += accept;
    pendingEchoCount += Buffer.byteLength(accept);
    if (wire && !wire.destroyed) wire.write(Buffer.from(accept, 'utf8'));
    return;
  }

  const forward = [];
  let changed = false;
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
      clearGhost();
      try { setWrite(!writeAllowed); }
      catch { note('No device connected; agent sharing remains read-only.'); }
      continue;
    }

    if (aiConfig.enabled) {
      if (byte === 27) { // ESC sequence
        clearGhost();
        if (i + 2 < buffer.length && buffer[i + 1] === 91 && buffer[i + 2] === 68) {
          cursorAtEnd = false; // Left Arrow
        } else {
          typedBuffer = '';
          cursorAtEnd = true;
        }
      } else if (byte === 13 || byte === 10) { // Enter
        clearGhost();
        rememberTypedCommand(typedBuffer);
        typedBuffer = '';
        cursorAtEnd = true;
      } else if (byte === 3 || byte === 21 || byte === 4) { // Ctrl+C / Ctrl+U / Ctrl+D
        clearGhost();
        typedBuffer = '';
        cursorAtEnd = true;
      } else if (byte === 9) { // Tab
        clearGhost();
        typedBuffer = '';
      } else if (byte === 127 || byte === 8) { // Backspace
        clearGhost();
        if (cursorAtEnd && typedBuffer.length > 0) {
          typedBuffer = typedBuffer.slice(0, -1);
          changed = true;
          pendingEchoCount += 3;
        }
      } else if (byte >= 32 && byte <= 126 && cursorAtEnd) {
        const ch = String.fromCharCode(byte);
        if (ghostSuffix && ghostSuffix.startsWith(ch)) {
          const rest = ghostSuffix.slice(1);
          clearGhost();
          typedBuffer += ch;
          pendingEchoCount += 1;
          if (rest) {
            ghostRedrawTimer = setTimeout(() => {
              if (cursorAtEnd && typedBuffer.endsWith(ch)) renderGhost(rest);
            }, 25);
          }
        } else {
          clearGhost();
          typedBuffer += ch;
          pendingEchoCount += 1;
          changed = true;
        }
      }
    }
    forward.push(byte);
  }

  if (forward.length && wire && !wire.destroyed) wire.write(Buffer.from(forward));
  if (changed && aiConfig.enabled) scheduleSuggestions();
});

process.stdin.on('end', () => shutdown().then(() => owner.release()).finally(() => process.exit()));
process.once('SIGTERM', () => shutdown().then(() => owner.release()).finally(() => process.exit()));
process.stdin.resume();
await startBridge();

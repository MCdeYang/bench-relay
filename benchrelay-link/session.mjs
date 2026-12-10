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

// --- Inline AI / Local Command-Line Hint Engine ---
const EMBEDDED_COMMANDS = [
  'uci show', 'uci show network', 'uci show wireless', 'uci commit', 'uci set ', 'uci get ',
  'opkg update', 'opkg install ', 'opkg list-installed',
  'logread -f', 'logread -l 100', 'dmesg | tail -n 50',
  'cat /proc/mtd', 'cat /proc/cpuinfo', 'cat /etc/openwrt_release', 'cat /etc/config/network',
  'ifconfig', 'ip addr show', 'ip route show', 'iwinfo', 'brctl show',
  'ubus list', 'ubus call ', '/etc/init.d/',
  'ps w', 'top -d 1', 'df -h', 'free -m', 'netstat -tulnp', 'ss -tulnp', 'tcpdump -i ',
  'sysupgrade -n ', 'reboot', 'poweroff',
  'printenv', 'setenv ', 'saveenv', 'tftpboot ', 'bootm ', 'md.b ', 'ping '
];
const cmdHistoryFile = path.join(configDir, 'cmd-history.json');
const CMD_HISTORY_MAX = 1000;
let cmdHistory = [];
let cmdHistoryMtime = 0;
let pendingHistorySave = new Map();
let historySaveTimer = null;
let historyWriteQueue = Promise.resolve();

function normalizeHistoryEntry(raw) {
  if (!raw || typeof raw.cmd !== 'string') return null;
  const cmd = raw.cmd.trim();
  if (cmd.length < 2 || cmd.length > 200 || /[\x00-\x1f\x7f]/.test(cmd)) return null;
  const count = Number.isFinite(raw.count) && raw.count > 0 ? Math.min(100000, Math.floor(raw.count)) : 1;
  const lastUsed = Number.isFinite(raw.lastUsed) && raw.lastUsed > 0 ? raw.lastUsed : Date.now();
  const ports = Array.isArray(raw.ports)
    ? raw.ports.filter(p => typeof p === 'string' && /^COM[1-9]\d{0,3}$/.test(p)).slice(0, 8)
    : [];
  return { cmd, count, lastUsed, ports };
}

function mergeHistoryLists(base, incoming) {
  const map = new Map();
  for (const raw of [...base, ...incoming]) {
    const item = normalizeHistoryEntry(raw);
    if (!item) continue;
    const prev = map.get(item.cmd);
    if (!prev) {
      map.set(item.cmd, item);
    } else {
      const mergedPorts = [...new Set([...item.ports, ...prev.ports])].slice(0, 8);
      map.set(item.cmd, {
        cmd: item.cmd,
        count: Math.max(prev.count, item.count),
        lastUsed: Math.max(prev.lastUsed, item.lastUsed),
        ports: mergedPorts
      });
    }
  }
  const now = Date.now();
  return [...map.values()]
    .sort((a, b) => {
      const scoreA = a.count * 3 + Math.max(0, 100 - (now - a.lastUsed) / 3600000);
      const scoreB = b.count * 3 + Math.max(0, 100 - (now - b.lastUsed) / 3600000);
      return scoreB - scoreA || b.lastUsed - a.lastUsed;
    })
    .slice(0, CMD_HISTORY_MAX);
}

async function loadCmdHistory() {
  try {
    const st = await fs.stat(cmdHistoryFile);
    if (st.mtimeMs === cmdHistoryMtime) return cmdHistory;
    const parsed = JSON.parse(await fs.readFile(cmdHistoryFile, 'utf8'));
    if (Array.isArray(parsed)) {
      cmdHistory = mergeHistoryLists(parsed, [...pendingHistorySave.values()]);
      cmdHistoryMtime = st.mtimeMs;
    }
  } catch {
    // Missing or unreadable history file starts empty
  }
  return cmdHistory;
}
await loadCmdHistory();

function flushCmdHistory() {
  clearTimeout(historySaveTimer);
  historySaveTimer = null;
  if (!pendingHistorySave.size) return historyWriteQueue;
  const delta = new Map(pendingHistorySave);
  pendingHistorySave.clear();

  const task = historyWriteQueue.then(async () => {
    let disk = [];
    try {
      const parsed = JSON.parse(await fs.readFile(cmdHistoryFile, 'utf8'));
      if (Array.isArray(parsed)) disk = parsed;
    } catch {}
    const map = new Map();
    for (const raw of disk) {
      const item = normalizeHistoryEntry(raw);
      if (item) map.set(item.cmd, item);
    }
    for (const [cmd, inc] of delta.entries()) {
      const prev = map.get(cmd);
      if (!prev) {
        map.set(cmd, inc);
      } else {
        map.set(cmd, {
          cmd,
          count: Math.min(100000, prev.count + inc.addedCount),
          lastUsed: Math.max(prev.lastUsed, inc.lastUsed),
          ports: [...new Set([com, ...prev.ports])].slice(0, 8)
        });
      }
    }
    cmdHistory = mergeHistoryLists([], [...map.values()]);
    const tmp = `${cmdHistoryFile}.${crypto.randomBytes(6).toString('hex')}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(cmdHistory) + '\n', { mode: 0o600 });
    await fs.rename(tmp, cmdHistoryFile);
    try { cmdHistoryMtime = (await fs.stat(cmdHistoryFile)).mtimeMs; } catch {}
  });
  historyWriteQueue = task.catch(() => {});
  return historyWriteQueue;
}

function rememberTypedCommand(cmd) {
  const clean = cmd.trim();
  if (clean.length < 2 || clean.length > 200 || /[\x00-\x1f\x7f]/.test(clean)) return;
  const now = Date.now();
  const prev = pendingHistorySave.get(clean);
  pendingHistorySave.set(clean, {
    cmd: clean,
    count: (prev?.count || 0) + 1,
    addedCount: (prev?.addedCount || 0) + 1,
    lastUsed: now,
    ports: [com]
  });
  const memIdx = cmdHistory.findIndex(x => x.cmd === clean);
  if (memIdx >= 0) {
    const existing = cmdHistory[memIdx];
    cmdHistory[memIdx] = {
      cmd: clean,
      count: existing.count + 1,
      lastUsed: now,
      ports: [...new Set([com, ...existing.ports])].slice(0, 8)
    };
  } else {
    cmdHistory.unshift({ cmd: clean, count: 1, lastUsed: now, ports: [com] });
    if (cmdHistory.length > CMD_HISTORY_MAX) cmdHistory.length = CMD_HISTORY_MAX;
  }
  clearTimeout(historySaveTimer);
  historySaveTimer = setTimeout(() => { flushCmdHistory(); }, 400);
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

const PROMPT_RE = /(?:^|[\r\n])(?:[\w.-]+@[\w.-]+:[^\r\n]{0,120}[#$]|(?:~|\/[^\r\n]{0,120})\s*[#$]|(?:root|admin|console|OpenWrt|LEDE|MeshLink)[^\r\n]{0,40}[#$>]|=>|U-Boot>)\s*$/;
const PASSWORD_PROMPT_RE = /(?:^|[\r\n])[^\r\n]{0,60}(?:password|passphrase|pin|login)\s*:\s*$/i;
const ALT_SCREEN_ENTER_RE = /\x1b\[\?(?:1049|47|1047)h/;
const ALT_SCREEN_EXIT_RE = /\x1b\[\?(?:1049|47|1047)l/;
const stripAnsi = text => String(text || '').replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '');

let typedBuffer = '';
let cursorAtEnd = true;
let inAltScreen = false;
let inSensitivePrompt = false;
let logBurstUntil = 0;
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

function canShowHintNow() {
  return !closed && !inAltScreen && !inSensitivePrompt && cursorAtEnd && Date.now() >= logBurstUntil;
}

function renderGhost(suffix) {
  if (!suffix || !canShowHintNow()) return;
  if (ghostSuffix) process.stdout.write('\x1b[K');
  ghostSuffix = suffix;
  // Save cursor, write dim grey ghost text, reset SGR, restore cursor
  process.stdout.write(`\x1b7\x1b[90m${suffix}\x1b[0m\x1b8`);
}

function rankHistoryScore(item, prefix, now) {
  const samePortBonus = item.ports.includes(com) ? 200 : 0;
  const ageHours = Math.max(0, (now - item.lastUsed) / 3600000);
  const recencyBonus = Math.max(0, 120 - ageHours * 2);
  const tokenBonus = prefix && item.cmd.startsWith(prefix) ? 300 : 0;
  return tokenBonus + samePortBonus + item.count * 12 + recencyBonus;
}

function localSuggestionFor(prefix) {
  if (!prefix || prefix.length < 2) return '';
  const now = Date.now();
  let best = null;
  let bestScore = -1;
  for (const item of cmdHistory) {
    if (item.cmd.startsWith(prefix) && item.cmd.length > prefix.length) {
      const s = rankHistoryScore(item, prefix, now);
      if (s > bestScore) {
        bestScore = s;
        best = item.cmd;
      }
    }
  }
  if (best) return best.slice(prefix.length);
  for (const item of EMBEDDED_COMMANDS) {
    if (item.startsWith(prefix) && item.length > prefix.length) {
      return item.slice(prefix.length);
    }
  }
  return '';
}

function selectHistoryContext(prefix) {
  if (!cmdHistory.length) return [];
  const now = Date.now();
  const firstToken = prefix.trim().split(/\s+/)[0] || '';
  return [...cmdHistory]
    .sort((a, b) => {
      const boostA = firstToken && a.cmd.startsWith(firstToken) ? 250 : 0;
      const boostB = firstToken && b.cmd.startsWith(firstToken) ? 250 : 0;
      return (rankHistoryScore(b, prefix, now) + boostB) - (rankHistoryScore(a, prefix, now) + boostA);
    })
    .slice(0, 25)
    .map(x => x.cmd);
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
  await loadCmdHistory();
  const tailText = stripAnsi(
    ringBuffer.subarray(Math.max(0, ringBuffer.length - 1800)).toString('utf8')
  ).replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '');
  const historyCtx = selectHistoryContext(prefix);
  const endpoint = cfg.baseUrl.endsWith('/chat/completions')
    ? cfg.baseUrl
    : `${cfg.baseUrl}/chat/completions`;
  const headers = { 'Content-Type': 'application/json' };
  if (cfg.apiKey) headers.Authorization = `Bearer ${cfg.apiKey}`;
  const userContent = [
    historyCtx.length ? `Persisted command history:\n${historyCtx.join('\n')}` : '',
    `Recent terminal output:\n${tailText.slice(-900)}`,
    `Typed prefix: ${prefix}`
  ].filter(Boolean).join('\n\n');
  const res = await fetch(endpoint, {
    method: 'POST',
    headers,
    signal,
    body: JSON.stringify({
      model: cfg.model,
      temperature: 0.1,
      max_tokens: 48,
      messages: [
        {
          role: 'system',
          content: 'You are an inline terminal command autocomplete engine for embedded Linux/OpenWrt/U-Boot serial consoles. Given persisted user command history, recent terminal output, and the user\'s typed command prefix, output ONLY the remaining suffix characters to complete the command on a single line. No markdown, no quotes, no explanation, no newline. Output empty string if unsure.'
        },
        {
          role: 'user',
          content: userContent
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
  clearTimeout(ghostRedrawTimer);
  if (ghostAbort) {
    ghostAbort.abort();
    ghostAbort = null;
  }
  if (!aiConfig.enabled || !cursorAtEnd || inAltScreen || inSensitivePrompt || typedBuffer.length < 2) return;

  const snapshot = typedBuffer;
  const waitQuiet = Math.max(0, logBurstUntil - Date.now());
  const localDelay = Math.max(35, waitQuiet);
  const aiDelay = Math.max(320, waitQuiet + 80);

  const local = localSuggestionFor(snapshot);
  if (local) {
    ghostRedrawTimer = setTimeout(() => {
      if (canShowHintNow() && typedBuffer === snapshot && pendingEchoCount === 0) {
        renderGhost(local);
      }
    }, localDelay);
  }

  ghostDebounce = setTimeout(async () => {
    const cfg = await loadAiConfig();
    if (!cfg.enabled || !canShowHintNow() || typedBuffer !== snapshot) return;
    const ctrl = new AbortController();
    ghostAbort = ctrl;
    const timerAbort = setTimeout(() => ctrl.abort(), 3500);
    try {
      const suffix = await fetchLlmSuggestion(snapshot, ctrl.signal);
      if (suffix && canShowHintNow() && typedBuffer === snapshot && !ctrl.signal.aborted) {
        renderGhost(suffix);
      }
    } catch {
      // Network/timeout errors silently keep local suggestion or nothing
    } finally {
      clearTimeout(timerAbort);
      if (ghostAbort === ctrl) ghostAbort = null;
    }
  }, aiDelay);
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
  await flushCmdHistory();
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
      const textChunk = bytes.toString('utf8');
      if (ALT_SCREEN_ENTER_RE.test(textChunk)) {
        inAltScreen = true;
        clearGhost();
        typedBuffer = '';
        cursorAtEnd = true;
      } else if (ALT_SCREEN_EXIT_RE.test(textChunk)) {
        inAltScreen = false;
      }
      if (pendingEchoCount > 0) {
        pendingEchoCount = Math.max(0, pendingEchoCount - bytes.length);
      } else if (!inAltScreen) {
        const tailClean = stripAnsi(
          ringBuffer.subarray(Math.max(0, ringBuffer.length - 512)).toString('utf8')
        );
        const endsWithNewline = /[\r\n]$/.test(tailClean);
        let tailCheck = tailClean;
        if (typedBuffer && tailCheck.endsWith(typedBuffer)) {
          tailCheck = tailCheck.slice(0, -typedBuffer.length);
        }
        if (!endsWithNewline && PASSWORD_PROMPT_RE.test(tailCheck)) {
          inSensitivePrompt = true;
          clearGhost();
        } else if (!endsWithNewline && PROMPT_RE.test(tailCheck)) {
          inSensitivePrompt = false;
          logBurstUntil = 0;
        } else if (bytes.includes(10) || bytes.length > 32 || bytes.includes(27)) {
          inSensitivePrompt = false;
          clearGhost();
          clearTimeout(ghostDebounce);
          logBurstUntil = Date.now() + 260;
          if (bytes.includes(10)) {
            typedBuffer = '';
            cursorAtEnd = true;
          }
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
        if (!inAltScreen && !inSensitivePrompt) rememberTypedCommand(typedBuffer);
        typedBuffer = '';
        cursorAtEnd = true;
        inSensitivePrompt = false;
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

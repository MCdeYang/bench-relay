import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import {
  findScp,
  listLocalDrives,
  listLocalDir,
  createLocalDir,
  browseIdentityKey,
  listRemoteDir,
  createRemoteDir,
  readRemotePreview,
  transferScp
} from './scp.mjs';

const execute = promisify(execFile);
const dir = path.dirname(fileURLToPath(import.meta.url));
const local = process.env.LOCALAPPDATA;
if (!local) throw Error('LOCALAPPDATA is not set');
const configDir = path.join(local, 'BenchRelayClean');
const configFile = path.join(configDir, 'settings.json');
const token = crypto.randomBytes(24).toString('hex');
const historyFile = path.join(configDir, 'history.json');
const sshHistoryFile = path.join(configDir, 'ssh-history.json');
const telnetHistoryFile = path.join(configDir, 'telnet-history.json');
let historyQueue = Promise.resolve();
let sshHistoryQueue = Promise.resolve();
let telnetHistoryQueue = Promise.resolve();

async function readHistory() {
  try {
    const value = JSON.parse(await fs.readFile(historyFile, 'utf8'));
    if (!Array.isArray(value) || value.length > 30) throw Error('Invalid history file');
    return value.map(entry => {
      if (
        !entry ||
        !/^[-a-f0-9]{24}$/.test(entry.id) ||
        !/^COM[1-9]\d{0,3}$/.test(entry.com) ||
        Number(entry.com.slice(3)) > 4096 ||
        !Number.isInteger(entry.baud) ||
        entry.baud < 1 ||
        entry.baud > 4000000 ||
        !['direct', 'bookmark'].includes(entry.mode) ||
        typeof entry.bookmark !== 'string' ||
        entry.bookmark.length > 120 ||
        /[\x00-\x1f]/.test(entry.bookmark) ||
        (entry.mode === 'bookmark' && !entry.bookmark.trim())
      ) {
        throw Error('Invalid history entry');
      }
      return {
        id: entry.id,
        com: entry.com,
        baud: entry.baud,
        mode: entry.mode,
        bookmark: entry.mode === 'bookmark' ? entry.bookmark : ''
      };
    });
  } catch (e) {
    if (e.code === 'ENOENT') return [];
    throw Error('Connection history cannot be read.');
  }
}

function updateHistory(change) {
  const work = historyQueue.then(async () => {
    const items = await readHistory();
    const next = change(items);
    await fs.mkdir(configDir, { recursive: true });
    const tmp = `${historyFile}.${crypto.randomBytes(8).toString('hex')}.tmp`;
    try {
      await fs.writeFile(tmp, JSON.stringify(next), { mode: 0o600, flag: 'wx' });
      await fs.rename(tmp, historyFile);
    } finally {
      await fs.unlink(tmp).catch(() => {});
    }
  });
  historyQueue = work.catch(() => {});
  return work;
}

async function remember(data) {
  await updateHistory(items => {
    const bookmark = data.mode === 'bookmark' ? data.bookmark.trim() : '';
    const found = items.find(x => x.com === data.com && x.baud === data.baud && x.mode === data.mode && x.bookmark === bookmark);
    const entry = {
      id: found?.id || crypto.randomBytes(12).toString('hex'),
      com: data.com,
      baud: data.baud,
      mode: data.mode,
      bookmark
    };
    return [entry, ...items.filter(x => x.id !== entry.id)].slice(0, 30);
  });
}

async function readSshHistory() {
  try {
    const value = JSON.parse(await fs.readFile(sshHistoryFile, 'utf8'));
    if (!Array.isArray(value) || value.length > 30) throw Error('Invalid SSH history file');
    return value.map(entry => {
      if (
        !entry ||
        !/^[-a-f0-9]{24}$/.test(entry.id) ||
        !/^[A-Za-z0-9._-]+(?:@[A-Za-z0-9._:-]+)?$/.test(entry.target || '') ||
        !Number.isInteger(entry.port) ||
        entry.port < 1 ||
        entry.port > 65535 ||
        !['direct', 'bookmark'].includes(entry.mode) ||
        typeof entry.bookmark !== 'string' ||
        entry.bookmark.length > 120 ||
        /[\x00-\x1f]/.test(entry.bookmark) ||
        (entry.mode === 'bookmark' && !entry.bookmark.trim())
      ) {
        throw Error('Invalid SSH history entry');
      }
      return {
        id: entry.id,
        alias: typeof entry.alias === 'string' ? entry.alias.slice(0, 40) : '',
        target: entry.target,
        port: entry.port,
        useYtmux: entry.useYtmux !== false,
        cwd: typeof entry.cwd === 'string' ? entry.cwd : '',
        identityFile: typeof entry.identityFile === 'string' ? entry.identityFile.slice(0, 260) : '',
        legacyScp: Boolean(entry.legacyScp),
        mode: entry.mode,
        bookmark: entry.mode === 'bookmark' ? entry.bookmark : ''
      };
    });
  } catch (e) {
    if (e.code === 'ENOENT') return [];
    throw Error('SSH history cannot be read.');
  }
}

function updateSshHistory(change) {
  const work = sshHistoryQueue.then(async () => {
    const items = await readSshHistory();
    const next = change(items);
    await fs.mkdir(configDir, { recursive: true });
    const tmp = `${sshHistoryFile}.${crypto.randomBytes(8).toString('hex')}.tmp`;
    try {
      await fs.writeFile(tmp, JSON.stringify(next), { mode: 0o600, flag: 'wx' });
      await fs.rename(tmp, sshHistoryFile);
    } finally {
      await fs.unlink(tmp).catch(() => {});
    }
  });
  sshHistoryQueue = work.catch(() => {});
  return work;
}

async function rememberSsh(data) {
  await updateSshHistory(items => {
    const bookmark = data.mode === 'bookmark' ? data.bookmark.trim() : '';
    const alias = String(data.alias || '').trim().slice(0, 40);
    const cwd = String(data.cwd || '').trim();
    const identityFile = String(data.identityFile || '').replace(/[\r\n\x00-\x1f\x7f]/g, '').trim().slice(0, 260);
    const legacyScp = Boolean(data.legacyScp);
    const useYtmux = data.useYtmux !== false;
    const found = items.find(
      x => x.target === data.target && x.port === data.port && x.useYtmux === useYtmux && x.cwd === cwd && x.mode === data.mode && x.bookmark === bookmark
    );
    const entry = {
      id: found?.id || crypto.randomBytes(12).toString('hex'),
      alias: alias || found?.alias || '',
      target: data.target,
      port: data.port,
      useYtmux,
      cwd,
      identityFile: identityFile || found?.identityFile || '',
      legacyScp: data.legacyScp !== undefined ? legacyScp : Boolean(found?.legacyScp),
      mode: data.mode,
      bookmark
    };
    return [entry, ...items.filter(x => x.id !== entry.id)].slice(0, 30);
  });
}

async function readTelnetHistory() {
  try {
    const value = JSON.parse(await fs.readFile(telnetHistoryFile, 'utf8'));
    if (!Array.isArray(value) || value.length > 30) throw Error('Invalid Telnet history file');
    return value.map(entry => {
      if (
        !entry ||
        !/^[-a-f0-9]{24}$/.test(entry.id) ||
        !/^[A-Za-z0-9._:-]{1,253}$/.test(entry.host || '') ||
        !Number.isInteger(entry.port) ||
        entry.port < 1 ||
        entry.port > 65535 ||
        !['direct', 'bookmark'].includes(entry.mode) ||
        typeof entry.bookmark !== 'string' ||
        entry.bookmark.length > 120 ||
        /[\x00-\x1f]/.test(entry.bookmark) ||
        (entry.mode === 'bookmark' && !entry.bookmark.trim())
      ) {
        throw Error('Invalid Telnet history entry');
      }
      return {
        id: entry.id,
        alias: typeof entry.alias === 'string' ? entry.alias.slice(0, 40) : '',
        host: entry.host,
        port: entry.port,
        mode: entry.mode,
        bookmark: entry.mode === 'bookmark' ? entry.bookmark : ''
      };
    });
  } catch (e) {
    if (e.code === 'ENOENT') return [];
    throw Error('Telnet history cannot be read.');
  }
}

function updateTelnetHistory(change) {
  const work = telnetHistoryQueue.then(async () => {
    const items = await readTelnetHistory();
    const next = change(items);
    await fs.mkdir(configDir, { recursive: true });
    const tmp = `${telnetHistoryFile}.${crypto.randomBytes(8).toString('hex')}.tmp`;
    try {
      await fs.writeFile(tmp, JSON.stringify(next), { mode: 0o600, flag: 'wx' });
      await fs.rename(tmp, telnetHistoryFile);
    } finally {
      await fs.unlink(tmp).catch(() => {});
    }
  });
  telnetHistoryQueue = work.catch(() => {});
  return work;
}

async function rememberTelnet(data) {
  await updateTelnetHistory(items => {
    const bookmark = data.mode === 'bookmark' ? data.bookmark.trim() : '';
    const alias = String(data.alias || '').trim().slice(0, 40);
    const found = items.find(x => x.host === data.host && x.port === data.port && x.mode === data.mode && x.bookmark === bookmark);
    const entry = {
      id: found?.id || crypto.randomBytes(12).toString('hex'),
      alias: alias || found?.alias || '',
      host: data.host,
      port: data.port,
      mode: data.mode,
      bookmark
    };
    return [entry, ...items.filter(x => x.id !== entry.id)].slice(0, 30);
  });
}

let config = {};
try { config = JSON.parse(await fs.readFile(configFile, 'utf8')); } catch {}

const present = async p => {
  try { return (await fs.stat(p)).isFile(); }
  catch { return false; }
};

async function first(paths) {
  for (const p of paths) if (p && await present(p)) return p;
  return null;
}

async function findInPath(exeName) {
  const pathEnv = process.env.PATH || '';
  for (const dirEntry of pathEnv.split(path.delimiter)) {
    if (!dirEntry) continue;
    const candidate = path.join(dirEntry, exeName);
    if (await present(candidate)) return candidate;
  }
  return null;
}

async function findPortableMoba(dirs) {
  for (const d of dirs) {
    if (!d) continue;
    try {
      const entries = await fs.readdir(d);
      const match = entries.find(name => /^MobaXterm[^\\/]*\.exe$/i.test(name));
      if (match) {
        const full = path.join(d, match);
        if (await present(full)) return full;
      }
    } catch {}
  }
  return null;
}

async function findHub() {
  if (config.hub && await present(config.hub)) {
    return { path: config.hub, source: 'custom' };
  }
  const userProfile = process.env.USERPROFILE || '';
  const programFiles = process.env.ProgramFiles || 'C:\\Program Files';
  const programFiles86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  const programData = process.env.ProgramData || 'C:\\ProgramData';
  const detected = await first([
    path.join(local, 'Programs', 'hub4com', 'hub4com.exe'),
    path.join(programFiles, 'com0com', 'hub4com.exe'),
    path.join(programFiles86, 'com0com', 'hub4com.exe'),
    path.join(userProfile, 'Serial', 'BenchRelay-Serial', 'hub4com.exe'),
    path.join(userProfile, 'scoop', 'apps', 'hub4com', 'current', 'hub4com.exe'),
    path.join(programData, 'chocolatey', 'bin', 'hub4com.exe')
  ]) || await findInPath('hub4com.exe');
  if (detected) return { path: detected, source: 'auto' };
  return { path: '', source: 'missing' };
}

async function findMoba() {
  if (config.moba && await present(config.moba)) {
    return { path: config.moba, source: 'custom' };
  }
  try {
    const script = "Get-Process -Name 'MobaXterm*' -ErrorAction SilentlyContinue | ForEach-Object { try { $_.Path } catch {} }";
    const { stdout } = await execute('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, timeout: 4000 });
    const running = stdout.split(/\r?\n/).map(v => v.trim()).filter(v => /MobaXterm[^\\/]*\.exe$/i.test(v));
    const candidate = await first(running);
    if (candidate) return { path: candidate, source: 'auto' };
  } catch {}

  const userProfile = process.env.USERPROFILE || '';
  const programFiles = process.env.ProgramFiles || 'C:\\Program Files';
  const programFiles86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  const detected = await first([
    path.join(programFiles, 'Mobatek', 'MobaXterm', 'MobaXterm.exe'),
    path.join(programFiles86, 'Mobatek', 'MobaXterm', 'MobaXterm.exe'),
    path.join(local, 'Programs', 'Mobatek', 'MobaXterm', 'MobaXterm.exe'),
    path.join(userProfile, 'scoop', 'apps', 'mobaxterm', 'current', 'MobaXterm.exe')
  ]) || await findInPath('MobaXterm.exe') || await findPortableMoba([
    path.join(local, 'Programs', 'MobaXterm'),
    path.join(userProfile, 'Desktop'),
    path.join(userProfile, 'Downloads')
  ]);
  if (detected) return { path: detected, source: 'auto' };
  return { path: '', source: 'missing' };
}

async function findSsh() {
  const programFiles = process.env.ProgramFiles || 'C:\\Program Files';
  const programFiles86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  const sysRoot = process.env.SystemRoot || 'C:\\Windows';
  const detected = await first([
    path.join(sysRoot, 'System32', 'OpenSSH', 'ssh.exe'),
    path.join(programFiles, 'OpenSSH-Win64', 'ssh.exe'),
    path.join(programFiles86, 'OpenSSH-Win64', 'ssh.exe')
  ]) || await findInPath('ssh.exe');
  return detected || '';
}

async function findConptyExe() {
  const envExe = process.env.BENCHRELAY_EXE || '';
  if (envExe && await present(envExe)) return envExe;
  const installed = path.join(local, 'Programs', 'BenchRelayLinkClean', 'BenchRelay-Link.exe');
  if (await present(installed)) return installed;
  return 'direct';
}

let cachedPnpNames = { at: 0, map: new Map() };
async function getPortDescriptions(devicePorts) {
  if (process.platform !== 'win32' || !devicePorts.length) return new Map();
  if (Date.now() - cachedPnpNames.at < 5000 && cachedPnpNames.map.size > 0) {
    return cachedPnpNames.map;
  }
  const map = new Map();
  try {
    const ps = [
      "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8;",
      "Get-CimInstance -ClassName Win32_PnPEntity -Filter \"Name LIKE '%(COM%'\" -ErrorAction SilentlyContinue |",
      "ForEach-Object { if ($_.Name -match '\\((COM[1-9]\\d{0,3})\\)') { \"$($Matches[1])`t$($_.Name)`t$($_.Manufacturer)\" } }"
    ].join(' ');
    const { stdout } = await execute('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { windowsHide: true, timeout: 3000 });
    for (const line of stdout.split(/\r?\n/)) {
      const parts = line.trim().split('\t');
      if (parts[0] && /^COM[1-9]\d{0,3}$/i.test(parts[0])) {
        const port = parts[0].toUpperCase();
        const rawName = (parts[1] || '').replace(/\s*\(COM\d+\)\s*$/i, '').trim();
        const manufacturer = (parts[2] || '').trim();
        map.set(port, { name: rawName || port, manufacturer });
      }
    }
    cachedPnpNames = { at: Date.now(), map };
  } catch {}
  return map;
}

async function ports(includeDetails = false) {
  let list = [];
  try {
    const { stdout } = await execute('reg.exe', ['query', 'HKLM\\HARDWARE\\DEVICEMAP\\SERIALCOMM'], { windowsHide: true, timeout: 4000 });
    list = [...new Set([...stdout.matchAll(/REG_SZ\s+(COM[1-9]\d{0,3})\b/gi)].map(m => m[1].toUpperCase()))]
      .sort((a, b) => Number(a.slice(3)) - Number(b.slice(3)));
  } catch {
    list = [];
  }
  if (!includeDetails) return list;
  const descMap = await getPortDescriptions(list);
  const details = list.map(port => {
    const info = descMap.get(port);
    const aliases = config.aliases && typeof config.aliases === 'object' ? config.aliases : {};
    return {
      port,
      name: info?.name || '串行通信端口',
      manufacturer: info?.manufacturer || '',
      alias: aliases[port] || ''
    };
  });
  return { list, details };
}

function quote(value) {
  return "'" + value.replaceAll("'", "'\\''") + "'";
}

function unixPath(value) {
  if (process.platform !== 'win32' && process.env.BENCHRELAY_TEST_URL && path.isAbsolute(value)) return value;
  if (!/^[A-Za-z]:[\\/]/.test(value)) throw Error('A local drive path is required');
  return '/drives/' + value[0].toLowerCase() + value.slice(2).replaceAll('\\', '/');
}

async function bookmarkSetup() {
  const scripts = path.join(configDir, 'scripts');
  await fs.mkdir(scripts, { recursive: true });
  const dispatcher = path.join(scripts, 'bookmark-dispatch.sh');
  const pending = path.join(scripts, 'bookmark-pending.sh');
  const sh = [
    '#!/bin/bash',
    'pending=' + quote(unixPath(pending)),
    'claimed="$pending.$$.run"',
    'if ! mv -- "$pending" "$claimed"; then echo \'No pending BenchRelay connection.\'; exit 1; fi',
    'exec bash "$claimed"',
    ''
  ].join('\n');
  await fs.writeFile(dispatcher, sh, { mode: 0o600 });
  return { command: 'bash ' + quote(unixPath(dispatcher)), pending };
}

async function isPendingBookmark() {
  return present(path.join(configDir, 'scripts', 'bookmark-pending.sh'));
}

async function launch(com, baud, mode, bookmark, launchId) {
  if (!(await ports()).includes(com)) throw Error('The serial device is no longer available.');
  const [hubInfo, mobaInfo] = await Promise.all([findHub(), findMoba()]);
  const hub = hubInfo.path;
  const moba = mobaInfo.path;
  if (!hub || !moba) throw Error('Required software is missing. Check the setup section.');
  const scripts = path.join(configDir, 'scripts');
  await fs.mkdir(scripts, { recursive: true });
  let file;
  if (mode === 'bookmark') {
    if (typeof bookmark !== 'string' || !bookmark.trim() || bookmark.length > 120 || /[\x00-\x1f]/.test(bookmark)) {
      throw Error('Enter the exact top-level custom shell script session name.');
    }
    ({ pending: file } = await bookmarkSetup());
  } else if (mode === 'direct') {
    file = path.join(scripts, `${crypto.randomBytes(10).toString('hex')}.sh`);
  } else {
    throw Error('Invalid launch mode.');
  }

  const cmd = [process.execPath, path.join(dir, 'session.mjs'), com, String(baud), hub, launchId, mode]
    .map((v, i) => (i === 0 ? quote(unixPath(v)) : quote(v.replaceAll('\\', '/'))))
    .join(' ');
  const script = [
    '#!/bin/bash',
    'saved=$(stty -g) || exit 1',
    'trap \'stty "$saved" 2>/dev/null; rm -f -- "$0"\' EXIT',
    `printf '\\033]0;BenchRelay ${com} (${baud})\\007'`,
    'stty raw -echo || exit 1',
    cmd,
    'rc=$?',
    'if [ "$rc" -ne 0 ]; then stty "$saved" 2>/dev/null; printf \'\\r\\n[BenchRelay] Session exited (%s). Press Enter to close...\\r\\n\' "$rc"; read -r _; fi',
    ''
  ].join('\n');
  try {
    await fs.writeFile(file, script, { mode: 0o600, flag: 'wx' });
  } catch (e) {
    if (e.code === 'EEXIST') {
      throw Error('A saved-session request is pending. Start the bookmark or cancel the pending request.');
    }
    throw e;
  }

  const args = mode === 'bookmark'
    ? ['-bookmark', bookmark.trim()]
    : ['-newtab', 'bash ' + quote(unixPath(file))];
  const child = spawn(moba, args, { detached: true, stdio: 'ignore' });
  try {
    await new Promise((resolve, reject) => {
      child.once('spawn', resolve);
      child.once('error', reject);
    });
  } catch (e) {
    await fs.unlink(file).catch(() => {});
    throw e;
  }
  child.unref();
}

function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
}

async function controlTcpJson(port, secret, request, timeoutMs, pidForCleanup, fileForCleanup) {
  if (!Number.isInteger(port) || port < 1 || port > 65535 || !/^[a-f0-9]{64}$/.test(secret || '')) {
    throw Error('Session does not support control.');
  }
  try {
    return await new Promise((resolve, reject) => {
      const socket = net.connect(port, '127.0.0.1');
      let body = '', done = false;
      function finish(err, result) {
        if (done) return;
        done = true;
        socket.destroy();
        err ? reject(err) : resolve(result);
      }
      socket.setTimeout(timeoutMs, () => finish(Error('Session is not responding.')));
      socket.on('error', err => {
        const error = Error('Session is not responding.');
        error.code = err.code;
        finish(error);
      });
      socket.on('connect', () => socket.write(JSON.stringify({ ...request, secret }) + '\n'));
      socket.on('data', chunk => {
        body += chunk;
        if (body.length > 4096) return finish(Error('Invalid session response.'));
        if (body.includes('\n')) {
          try {
            const data = JSON.parse(body.slice(0, body.indexOf('\n')));
            if (!data.ok) return finish(Error(data.error || 'Operation failed.'));
            finish(null, data);
          } catch {
            finish(Error('Invalid session response.'));
          }
        }
      });
      socket.on('close', () => finish(Error('Session is not responding.')));
    });
  } catch (err) {
    if (err.code === 'ECONNREFUSED' && pidForCleanup && !isProcessAlive(pidForCleanup) && fileForCleanup) {
      await fs.unlink(fileForCleanup).catch(() => {});
    }
    throw err;
  }
}

async function sessionControl(com, request, timeoutMs = 1500) {
  if (!/^COM[1-9]\d{0,3}$/.test(com) || Number(com.slice(3)) > 4096) throw Error('Invalid COM port.');
  const file = path.join(configDir, 'sessions', `${com}.json`);
  let record;
  try { record = JSON.parse(await fs.readFile(file, 'utf8')); }
  catch { throw Error('No controllable session for this port.'); }
  return controlTcpJson(record.controlPort, record.controlSecret, request, timeoutMs, record.pid, file);
}

async function sshControl(id, request, timeoutMs = 1500) {
  if (!/^[A-Za-z0-9_-]{4,48}$/.test(id || '')) throw Error('Invalid SSH session id.');
  const file = path.join(configDir, 'ssh-sessions', `${id}.json`);
  let record;
  try { record = JSON.parse(await fs.readFile(file, 'utf8')); }
  catch { throw Error('No controllable SSH session.'); }
  return controlTcpJson(record.controlPort, record.controlSecret, request, timeoutMs, record.pid, file);
}

async function listActiveSshSessions() {
  const sshDir = path.join(configDir, 'ssh-sessions');
  let files = [];
  try { files = await fs.readdir(sshDir); } catch { return []; }
  const ids = files
    .map(name => name.match(/^([A-Za-z0-9_-]{4,48})\.json$/)?.[1])
    .filter(Boolean);
  const results = await Promise.all(ids.map(async id => {
    try {
      const state = await sshControl(id, { action: 'status' }, 450);
      return { id, ...state };
    } catch {
      return null;
    }
  }));
  return results.filter(Boolean).sort((a, b) => (b.startedAt || 0) - (a.startedAt || 0));
}

async function telnetControl(id, request, timeoutMs = 1500) {
  if (!/^[A-Za-z0-9_-]{4,48}$/.test(id || '')) throw Error('Invalid Telnet session id.');
  const file = path.join(configDir, 'telnet-sessions', `${id}.json`);
  let record;
  try { record = JSON.parse(await fs.readFile(file, 'utf8')); }
  catch { throw Error('No controllable Telnet session.'); }
  return controlTcpJson(record.controlPort, record.controlSecret, request, timeoutMs, record.pid, file);
}

async function listActiveTelnetSessions() {
  const telnetDir = path.join(configDir, 'telnet-sessions');
  let files = [];
  try { files = await fs.readdir(telnetDir); } catch { return []; }
  const ids = files
    .map(name => name.match(/^([A-Za-z0-9_-]{4,48})\.json$/)?.[1])
    .filter(Boolean);
  const results = await Promise.all(ids.map(async id => {
    try {
      const state = await telnetControl(id, { action: 'status' }, 450);
      return { id, ...state };
    } catch {
      return null;
    }
  }));
  return results.filter(Boolean).sort((a, b) => (b.startedAt || 0) - (a.startedAt || 0));
}

async function buildSshInlineCmd(target, sshPort, useYtmux, cwd) {
  const cleanTarget = String(target || '').trim();
  if (!/^[A-Za-z0-9._-]+(?:@[A-Za-z0-9._:-]+)?$/.test(cleanTarget)) {
    throw Error('请输入有效的 SSH 目标，例如 yangyi@192.168.3.16。');
  }
  const portNum = Number(sshPort || 22);
  if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
    throw Error('SSH 端口必须在 1 到 65535 之间。');
  }
  const cleanCwd = String(cwd || '').replace(/[\r\n\x00-\x1f\x7f]/g, '').trim();
  const [sshExe, conptyExe] = await Promise.all([findSsh(), findConptyExe()]);
  if (!sshExe) throw Error('未检测到 OpenSSH (ssh.exe)。');
  const sessionId = 'ssh_' + crypto.randomBytes(6).toString('hex');
  const launchId = crypto.randomBytes(16).toString('hex');
  const args = [
    process.execPath,
    path.join(dir, 'ssh-session.mjs'),
    sessionId,
    cleanTarget,
    String(portNum),
    useYtmux ? '1' : '0',
    cleanCwd,
    conptyExe,
    sshExe,
    launchId,
    'direct'
  ].map((v, i) => (i === 0 ? quote(unixPath(v)) : quote(v.replaceAll('\\', '/')))).join(' ');
  const inline = `saved=$(stty -g 2>/dev/null); read -r _r _c < <(stty size 2>/dev/null || echo "32 120"); stty raw -echo 2>/dev/null; BENCHRELAY_COLS="\${_c:-120}" BENCHRELAY_ROWS="\${_r:-32}" ${args}; stty "$saved" 2>/dev/null`;
  return { cleanTarget, portNum, cleanCwd, sshExe, conptyExe, inline };
}

async function launchSsh(target, sshPort, useYtmux, cwd, mode, bookmark, launchId) {
  const { cleanTarget, portNum, cleanCwd, sshExe, conptyExe } = await buildSshInlineCmd(target, sshPort, useYtmux, cwd);
  const mobaInfo = await findMoba();
  if (!mobaInfo.path) throw Error('未检测到 MobaXterm，请在「环境与接入」中配置路径。');

  const scripts = path.join(configDir, 'scripts');
  await fs.mkdir(scripts, { recursive: true });
  let file;
  if (mode === 'bookmark') {
    if (typeof bookmark !== 'string' || !bookmark.trim() || bookmark.length > 120 || /[\x00-\x1f]/.test(bookmark)) {
      throw Error('请输入 MobaXterm 中已保存的自定义脚本会话名称。');
    }
    ({ pending: file } = await bookmarkSetup());
  } else if (mode === 'direct') {
    file = path.join(scripts, `${crypto.randomBytes(10).toString('hex')}.sh`);
  } else {
    throw Error('Invalid SSH launch mode.');
  }

  const sessionId = 'ssh_' + crypto.randomBytes(6).toString('hex');
  const cmd = [
    process.execPath,
    path.join(dir, 'ssh-session.mjs'),
    sessionId,
    cleanTarget,
    String(portNum),
    useYtmux ? '1' : '0',
    cleanCwd,
    conptyExe,
    sshExe,
    launchId,
    mode
  ].map((v, i) => (i === 0 ? quote(unixPath(v)) : quote(v.replaceAll('\\', '/')))).join(' ');

  const script = [
    '#!/bin/bash',
    'saved=$(stty -g) || exit 1',
    'trap \'stty "$saved" 2>/dev/null; rm -f -- "$0"\' EXIT',
    `printf '\\033]0;BenchRelay SSH ${cleanTarget}\\007'`,
    'read -r BR_ROWS BR_COLS < <(stty size 2>/dev/null || echo "32 120")',
    'export BENCHRELAY_COLS="${BR_COLS:-120}" BENCHRELAY_ROWS="${BR_ROWS:-32}"',
    'stty raw -echo || exit 1',
    cmd,
    'rc=$?',
    'if [ "$rc" -ne 0 ]; then stty "$saved" 2>/dev/null; printf \'\\r\\n[BenchRelay SSH] Exited (%s). Press Enter to close...\\r\\n\' "$rc"; read -r _; fi',
    ''
  ].join('\n');

  try {
    await fs.writeFile(file, script, { mode: 0o600, flag: 'wx' });
  } catch (e) {
    if (e.code === 'EEXIST') {
      throw Error('存在尚未启动的已保存会话请求，请先在 MobaXterm 运行或清除待启动请求。');
    }
    throw e;
  }

  const args = mode === 'bookmark'
    ? ['-bookmark', bookmark.trim()]
    : ['-newtab', 'bash ' + quote(unixPath(file))];
  const child = spawn(mobaInfo.path, args, { detached: true, stdio: 'ignore' });
  try {
    await new Promise((resolve, reject) => {
      child.once('spawn', resolve);
      child.once('error', reject);
    });
  } catch (e) {
    await fs.unlink(file).catch(() => {});
    throw e;
  }
  child.unref();
  return { id: sessionId, target: cleanTarget, port: portNum, useYtmux: Boolean(useYtmux), mode };
}

async function launchTelnet(host, telnetPort, mode, bookmark, launchId) {
  const cleanHost = String(host || '').trim();
  if (!/^[A-Za-z0-9._:-]{1,253}$/.test(cleanHost)) {
    throw Error('请输入有效的 Telnet 主机 IP 或地址，例如 192.168.30.1。');
  }
  const portNum = Number(telnetPort || 23);
  if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
    throw Error('Telnet 端口必须在 1 到 65535 之间。');
  }
  const mobaInfo = await findMoba();
  if (!mobaInfo.path) throw Error('未检测到 MobaXterm，请在「环境与接入」中配置路径。');

  const scripts = path.join(configDir, 'scripts');
  await fs.mkdir(scripts, { recursive: true });
  let file;
  if (mode === 'bookmark') {
    if (typeof bookmark !== 'string' || !bookmark.trim() || bookmark.length > 120 || /[\x00-\x1f]/.test(bookmark)) {
      throw Error('请输入 MobaXterm 中已保存的自定义脚本会话名称。');
    }
    ({ pending: file } = await bookmarkSetup());
  } else if (mode === 'direct') {
    file = path.join(scripts, `${crypto.randomBytes(10).toString('hex')}.sh`);
  } else {
    throw Error('Invalid Telnet launch mode.');
  }

  const sessionId = 'telnet_' + crypto.randomBytes(6).toString('hex');
  const cmd = [
    process.execPath,
    path.join(dir, 'telnet-session.mjs'),
    sessionId,
    cleanHost,
    String(portNum),
    launchId,
    mode
  ].map((v, i) => (i === 0 ? quote(unixPath(v)) : quote(v.replaceAll('\\', '/')))).join(' ');

  const script = [
    '#!/bin/bash',
    'saved=$(stty -g) || exit 1',
    'trap \'stty "$saved" 2>/dev/null; rm -f -- "$0"\' EXIT',
    `printf '\\033]0;BenchRelay Telnet ${cleanHost}:${portNum}\\007'`,
    'read -r BR_ROWS BR_COLS < <(stty size 2>/dev/null || echo "32 120")',
    'export BENCHRELAY_COLS="${BR_COLS:-120}" BENCHRELAY_ROWS="${BR_ROWS:-32}"',
    'stty raw -echo || exit 1',
    cmd,
    'rc=$?',
    'if [ "$rc" -ne 0 ]; then stty "$saved" 2>/dev/null; printf \'\\r\\n[BenchRelay Telnet] Exited (%s). Press Enter to close...\\r\\n\' "$rc"; read -r _; fi',
    ''
  ].join('\n');

  try {
    await fs.writeFile(file, script, { mode: 0o600, flag: 'wx' });
  } catch (e) {
    if (e.code === 'EEXIST') {
      throw Error('存在尚未启动的已保存会话请求，请先在 MobaXterm 运行或清除待启动请求。');
    }
    throw e;
  }

  const args = mode === 'bookmark'
    ? ['-bookmark', bookmark.trim()]
    : ['-newtab', 'bash ' + quote(unixPath(file))];
  const child = spawn(mobaInfo.path, args, { detached: true, stdio: 'ignore' });
  try {
    await new Promise((resolve, reject) => {
      child.once('spawn', resolve);
      child.once('error', reject);
    });
  } catch (e) {
    await fs.unlink(file).catch(() => {});
    throw e;
  }
  child.unref();
  return { id: sessionId, host: cleanHost, port: portNum, target: `${cleanHost}:${portNum}`, mode };
}

async function listActiveSessions() {
  const sessDir = path.join(configDir, 'sessions');
  let files = [];
  try { files = await fs.readdir(sessDir); } catch { return []; }
  const coms = files
    .map(name => name.match(/^(COM[1-9]\d{0,3})\.json$/i)?.[1]?.toUpperCase())
    .filter(Boolean)
    .sort((a, b) => Number(a.slice(3)) - Number(b.slice(3)));
  const results = await Promise.all(coms.map(async com => {
    try {
      const state = await sessionControl(com, { action: 'status' }, 450);
      return { com, ...state };
    } catch {
      return null;
    }
  }));
  return results.filter(Boolean);
}

async function browseExecutable(target) {
  if (process.platform !== 'win32') throw Error('File browser is only available on Windows.');
  const filter = target === 'hub'
    ? 'hub4com.exe|hub4com.exe|可执行文件 (*.exe)|*.exe'
    : 'MobaXterm (*.exe)|MobaXterm*.exe|可执行文件 (*.exe)|*.exe';
  const title = target === 'hub' ? '选择 hub4com.exe' : '选择 MobaXterm.exe';
  const script = [
    'Add-Type -AssemblyName System.Windows.Forms;',
    '$d = New-Object System.Windows.Forms.OpenFileDialog;',
    `$d.Title = '${title}';`,
    `$d.Filter = '${filter}';`,
    '$d.CheckFileExists = $true;',
    '$f = New-Object System.Windows.Forms.Form -Property @{ TopMost = $true };',
    'if ($d.ShowDialog($f) -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::OutputEncoding=[System.Text.Encoding]::UTF8; Write-Output $d.FileName }',
    '$f.Dispose()'
  ].join(' ');
  const { stdout } = await execute('powershell.exe', ['-NoProfile', '-NonInteractive', '-STA', '-Command', script], { timeout: 120000 });
  const selected = stdout.trim();
  return selected ? { cancelled: false, path: selected } : { cancelled: true, path: '' };
}

async function saveConfig(next) {
  await fs.mkdir(configDir, { recursive: true });
  const tmp = `${configFile}.${crypto.randomBytes(8).toString('hex')}`;
  try {
    await fs.writeFile(tmp, JSON.stringify(next), { mode: 0o600, flag: 'wx' });
    await fs.rename(tmp, configFile);
    config = next;
  } finally {
    await fs.unlink(tmp).catch(() => {});
  }
}

async function readJsonBody(req, limit = 2048) {
  let body = '';
  for await (const chunk of req) {
    body += chunk;
    if (body.length > limit) throw Error('Request too large');
  }
  return JSON.parse(body || '{}');
}

const page = await fs.readFile(path.join(dir, 'interface.html'), 'utf8');
let lastAccess = Date.now();

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (req.headers.host !== `127.0.0.1:${server.address().port}`) {
      res.writeHead(403).end();
      return;
    }
    if (req.method === 'GET' && url.pathname === '/' && url.searchParams.get('key') === token) {
      lastAccess = Date.now();
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'Referrer-Policy': 'no-referrer',
        'Content-Security-Policy': "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'self' data:"
      });
      res.end(
        page
          .replaceAll('__TOKEN__', token)
          .replaceAll('__THEME__', config.theme === 'dark' ? 'dark' : 'light')
      );
      return;
    }
    if (req.headers['x-benchrelay-token'] !== token) {
      res.writeHead(403).end();
      return;
    }
    lastAccess = Date.now();

    if (req.method === 'GET' && url.pathname === '/api/status') {
      const [{ list: devices, details: deviceDetails }, hubInfo, mobaInfo, pendingBookmark, sshPath, conptyExe, sshSessions, telnetSessions] = await Promise.all([
        ports(true),
        findHub(),
        findMoba(),
        isPendingBookmark(),
        findSsh(),
        findConptyExe(),
        listActiveSshSessions(),
        listActiveTelnetSessions()
      ]);
      const scpPath = await findScp(sshPath);
      const stableMcp = path.join(configDir, 'mcp', 'benchrelay-mcp.mjs');
      const mcpScript = (await present(stableMcp)) ? stableMcp : path.join(dir, 'mcp.mjs');
      const aiCfg = config.ai && typeof config.ai === 'object' ? config.ai : {};
      const sshCfg = config.ssh && typeof config.ssh === 'object' ? config.ssh : {};
      const telnetCfg = config.telnet && typeof config.telnet === 'object' ? config.telnet : {};
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify({
        devices,
        deviceDetails,
        aliases: config.aliases && typeof config.aliases === 'object' ? config.aliases : {},
        hub: hubInfo.path,
        hubSource: hubInfo.source,
        hubConfigured: config.hub || '',
        moba: mobaInfo.path,
        mobaSource: mobaInfo.source,
        mobaConfigured: config.moba || '',
        nodeVersion: process.version,
        pendingBookmark,
        defaultMode: config.defaultMode === 'readwrite' ? 'readwrite' : 'readonly',
        theme: config.theme === 'dark' ? 'dark' : 'light',
        closeToTray: config.closeToTray !== false,
        ai: {
          enabled: Boolean(aiCfg.enabled),
          baseUrl: aiCfg.baseUrl || '',
          model: aiCfg.model || '',
          hasKey: Boolean(aiCfg.apiKey)
        },
        ssh: {
          alias: sshCfg.alias || '',
          target: sshCfg.target || '',
          port: Number.isInteger(sshCfg.port) ? sshCfg.port : 22,
          useYtmux: sshCfg.useYtmux !== false,
          cwd: sshCfg.cwd || '',
          identityFile: sshCfg.identityFile || '',
          legacyScp: Boolean(sshCfg.legacyScp),
          mode: sshCfg.mode === 'bookmark' ? 'bookmark' : 'direct',
          bookmark: sshCfg.bookmark || '',
          sshPath,
          scpPath,
          hasConpty: conptyExe !== 'direct'
        },
        telnet: {
          alias: telnetCfg.alias || '',
          host: telnetCfg.host || '',
          port: Number.isInteger(telnetCfg.port) ? telnetCfg.port : 23,
          mode: telnetCfg.mode === 'bookmark' ? 'bookmark' : 'direct',
          bookmark: telnetCfg.bookmark || ''
        },
        sshSessions,
        telnetSessions,
        mcp: {
          nodeExe: process.execPath,
          scriptPath: mcpScript
        }
      }));
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/sessions') {
      const [sessions, sshSessions, telnetSessions] = await Promise.all([listActiveSessions(), listActiveSshSessions(), listActiveTelnetSessions()]);
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify({ sessions, sshSessions, telnetSessions }));
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/permission') {
      const com = String(url.searchParams.get('com') || '').toUpperCase();
      const state = await sessionControl(com, { action: 'status' });
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(state));
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/permission') {
      const data = await readJsonBody(req);
      const com = String(data.com || '').toUpperCase();
      const state = await sessionControl(com, {
        action: 'set',
        mode: data.mode,
        launchId: data.launchId,
        generation: data.generation
      });
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(state));
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/session/stop') {
      const data = await readJsonBody(req);
      const com = String(data.com || '').toUpperCase();
      const state = await sessionControl(com, { action: 'stop', launchId: data.launchId });
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(state));
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/preference') {
      const body = await readJsonBody(req);
      const next = { ...config };
      if (body.defaultMode !== undefined) {
        if (!['readonly', 'readwrite'].includes(body.defaultMode)) throw Error('Invalid default mode.');
        next.defaultMode = body.defaultMode;
      }
      if (body.theme !== undefined) {
        if (!['light', 'dark'].includes(body.theme)) throw Error('Invalid theme.');
        next.theme = body.theme;
      }
      if (body.closeToTray !== undefined) {
        next.closeToTray = Boolean(body.closeToTray);
      }
      await saveConfig(next);
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
        ok: true,
        defaultMode: next.defaultMode === 'readwrite' ? 'readwrite' : 'readonly',
        theme: next.theme === 'dark' ? 'dark' : 'light',
        closeToTray: next.closeToTray !== false
      }));
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/history') {
      await historyQueue;
      const history = await readHistory();
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify({ history }));
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/history/edit') {
      const data = await readJsonBody(req);
      const id = data.id;
      const com = String(data.com || '').trim().toUpperCase();
      const baud = Number(data.baud);
      const mode = data.mode;
      if (
        typeof id !== 'string' ||
        !/^[a-f0-9]{24}$/.test(id) ||
        !/^COM[1-9]\d{0,3}$/.test(com) ||
        Number(com.slice(3)) > 4096 ||
        !Number.isInteger(baud) ||
        baud < 1 ||
        baud > 4000000 ||
        !['direct', 'bookmark'].includes(mode)
      ) {
        throw Error('Check the port, baud rate and connection mode.');
      }
      const bookmark = mode === 'bookmark' && typeof data.bookmark === 'string' ? data.bookmark.trim() : '';
      if (mode === 'bookmark' && (!bookmark || bookmark.length > 120 || /[\x00-\x1f]/.test(bookmark))) {
        throw Error('Enter the exact top-level saved session name.');
      }
      await updateHistory(items => {
        if (!items.some(x => x.id === id)) throw Error('This history entry no longer exists.');
        if (items.some(x => x.id !== id && x.com === com && x.baud === baud && x.mode === mode && x.bookmark === bookmark)) {
          throw Error('Another history entry already has these settings.');
        }
        return items.map(x => (x.id === id ? { id, com, baud, mode, bookmark } : x));
      });
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ ok: true }));
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/history/delete') {
      const { id } = await readJsonBody(req);
      if (typeof id !== 'string' || !/^[-a-f0-9]{24}$/.test(id)) throw Error('Invalid history entry.');
      await updateHistory(items => items.filter(x => x.id !== id));
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ ok: true }));
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/bookmark-setup') {
      const { command } = await bookmarkSetup();
      const pending = await isPendingBookmark();
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ command, pending }));
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/bookmark-cancel') {
      const { pending } = await bookmarkSetup();
      await fs.unlink(pending).catch(e => { if (e.code !== 'ENOENT') throw e; });
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ ok: true, pending: false }));
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/browse') {
      const data = await readJsonBody(req);
      if (!['hub', 'moba'].includes(data.target)) throw Error('Invalid browse target.');
      const result = await browseExecutable(data.target);
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(result));
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/settings') {
      const data = await readJsonBody(req, 8192);
      for (const key of ['hub', 'moba']) {
        if (typeof data[key] !== 'string') throw Error('Invalid path.');
        const expected = key === 'hub' ? /hub4com\.exe$/i : /MobaXterm[^\\/]*\.exe$/i;
        if (data[key] && (!path.isAbsolute(data[key]) || !expected.test(data[key]) || !(await present(data[key])))) {
          throw Error('Check the ' + key + ' executable path.');
        }
      }
      await saveConfig({ ...config, hub: data.hub, moba: data.moba });
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ ok: true }));
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/aliases') {
      const data = await readJsonBody(req, 2048);
      const com = String(data.com || '').trim().toUpperCase();
      if (!/^COM[1-9]\d{0,3}$/.test(com) || Number(com.slice(3)) > 4096) throw Error('Invalid COM port.');
      const alias = String(data.alias || '').trim();
      if (alias.length > 40 || /[\x00-\x1f]/.test(alias)) throw Error('别名长度不能超过 40 个字符且不可包含控制字符。');
      const nextAliases = { ...(config.aliases && typeof config.aliases === 'object' ? config.aliases : {}) };
      if (alias) nextAliases[com] = alias;
      else delete nextAliases[com];
      await saveConfig({ ...config, aliases: nextAliases });
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ ok: true, aliases: nextAliases }));
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/ai/settings') {
      const data = await readJsonBody(req, 4096);
      const enabled = Boolean(data.enabled);
      const baseUrl = String(data.baseUrl || '').trim().replace(/\/+$/, '');
      const model = String(data.model || '').trim();
      if (baseUrl && !/^https?:\/\/.+/.test(baseUrl)) throw Error('API Base URL 必须以 http:// 或 https:// 开头。');
      if (enabled && (!baseUrl || !model)) throw Error('启用命令行提示时，请填写 Base URL 和 Model。');
      const prevKey = config.ai?.apiKey || '';
      const apiKey = data.clearKey ? '' : (typeof data.apiKey === 'string' && data.apiKey.trim() ? data.apiKey.trim() : prevKey);
      await saveConfig({ ...config, ai: { enabled, baseUrl, apiKey, model } });
      const [active, activeSsh, activeTelnet] = await Promise.all([listActiveSessions(), listActiveSshSessions(), listActiveTelnetSessions()]);
      await Promise.all([
        ...active.map(s => sessionControl(s.com, { action: 'reload-ai' }, 400).catch(() => {})),
        ...activeSsh.map(s => sshControl(s.id, { action: 'reload-ai' }, 400).catch(() => {})),
        ...activeTelnet.map(s => telnetControl(s.id, { action: 'reload-ai' }, 400).catch(() => {}))
      ]);
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
        ok: true,
        ai: { enabled, baseUrl, model, hasKey: Boolean(apiKey) }
      }));
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/ai/test') {
      const data = await readJsonBody(req, 4096);
      const baseUrl = String(data.baseUrl || config.ai?.baseUrl || '').trim().replace(/\/+$/, '');
      const model = String(data.model || config.ai?.model || '').trim();
      const apiKey = (typeof data.apiKey === 'string' && data.apiKey.trim()) ? data.apiKey.trim() : (config.ai?.apiKey || '');
      if (!/^https?:\/\/.+/.test(baseUrl) || !model) throw Error('请先填写有效的 Base URL 与 Model。');
      const endpoint = baseUrl.endsWith('/chat/completions') ? baseUrl : `${baseUrl}/chat/completions`;
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 7000);
      const t0 = Date.now();
      try {
        const headers = { 'Content-Type': 'application/json' };
        if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
        const r = await fetch(endpoint, {
          method: 'POST',
          headers,
          signal: ctrl.signal,
          body: JSON.stringify({
            model,
            temperature: 0,
            max_tokens: 32,
            messages: [{ role: 'user', content: 'Complete Linux command suffix for "logread -". Reply only "f".' }]
          })
        });
        const bodyText = await r.text();
        if (!r.ok) throw Error(`API 返回 HTTP ${r.status}: ${bodyText.slice(0, 160)}`);
        let json;
        try {
          json = JSON.parse(bodyText);
        } catch {
          throw Error(`接口返回非 JSON 内容 (${endpoint}): ${bodyText.slice(0, 120)}`);
        }
        if (!Array.isArray(json?.choices) || !json.choices.length) {
          throw Error(`接口未返回 choices 字段 (${endpoint})，请检查 Base URL（是否需包含 /v1）或 Model 名称。`);
        }
        const msg = json.choices[0]?.message || {};
        const reply = String(msg.content || msg.reasoning_content || '').trim();
        res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
          ok: true,
          latencyMs: Date.now() - t0,
          endpoint,
          model,
          reply
        }));
      } catch (err) {
        if (err.name === 'AbortError') throw Error(`连接接口超时（7s）：${endpoint}`);
        const cause = err.cause?.message || err.cause?.code || '';
        throw Error(cause ? `${err.message} (${cause})` : err.message);
      } finally {
        clearTimeout(t);
      }
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/ssh/history') {
      await sshHistoryQueue;
      const history = await readSshHistory();
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify({ history }));
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/ssh/history/edit') {
      const data = await readJsonBody(req, 4096);
      const id = data.id;
      const target = String(data.target || '').trim();
      const portNum = Number(data.port || 22);
      const useYtmux = data.useYtmux !== false;
      const cwd = String(data.cwd || '').replace(/[\r\n\x00-\x1f\x7f]/g, '').trim();
      const alias = String(data.alias || '').replace(/[\r\n\x00-\x1f\x7f]/g, '').trim().slice(0, 40);
      const identityFile = String(data.identityFile || '').replace(/[\r\n\x00-\x1f\x7f]/g, '').trim().slice(0, 260);
      const legacyScp = Boolean(data.legacyScp);
      const mode = data.mode;
      if (
        typeof id !== 'string' ||
        !/^[a-f0-9]{24}$/.test(id) ||
        !/^[A-Za-z0-9._-]+(?:@[A-Za-z0-9._:-]+)?$/.test(target) ||
        !Number.isInteger(portNum) || portNum < 1 || portNum > 65535 ||
        !['direct', 'bookmark'].includes(mode)
      ) {
        throw Error('请检查 SSH 目标、端口和打开方式。');
      }
      const bookmark = mode === 'bookmark' && typeof data.bookmark === 'string' ? data.bookmark.trim() : '';
      if (mode === 'bookmark' && (!bookmark || bookmark.length > 120 || /[\x00-\x1f]/.test(bookmark))) {
        throw Error('请输入 MobaXterm 中已保存的自定义脚本会话名称。');
      }
      await updateSshHistory(items => {
        if (!items.some(x => x.id === id)) throw Error('该 SSH 历史记录已不存在。');
        return items.map(x => (x.id === id ? { id, alias, target, port: portNum, useYtmux, cwd, identityFile, legacyScp, mode, bookmark } : x));
      });
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ ok: true }));
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/ssh/site/save') {
      const data = await readJsonBody(req, 4096);
      const id = typeof data.id === 'string' && /^[a-f0-9]{24}$/.test(data.id) ? data.id : '';
      const target = String(data.target || '').trim();
      const portNum = Number(data.port || 22);
      const useYtmux = data.useYtmux !== false;
      const cwd = String(data.cwd || '').replace(/[\r\n\x00-\x1f\x7f]/g, '').trim();
      const alias = String(data.alias || '').replace(/[\r\n\x00-\x1f\x7f]/g, '').trim().slice(0, 40);
      const identityFile = String(data.identityFile || '').replace(/[\r\n\x00-\x1f\x7f]/g, '').trim().slice(0, 260);
      const legacyScp = Boolean(data.legacyScp);
      const mode = data.mode === 'bookmark' ? 'bookmark' : 'direct';
      const bookmark = mode === 'bookmark' ? String(data.bookmark || '').trim() : '';
      if (
        !/^[A-Za-z0-9._-]+(?:@[A-Za-z0-9._:-]+)?$/.test(target) ||
        !Number.isInteger(portNum) || portNum < 1 || portNum > 65535
      ) {
        throw Error('请检查站点主机（如 user@ip）和端口（1–65535）。');
      }
      if (mode === 'bookmark' && (!bookmark || bookmark.length > 120 || /[\x00-\x1f]/.test(bookmark))) {
        throw Error('使用已保存会话模式时，请填写会话名称。');
      }
      let savedEntry = null;
      await updateSshHistory(items => {
        const existing = id ? items.find(x => x.id === id) : null;
        const entry = {
          id: existing ? existing.id : crypto.randomBytes(12).toString('hex'),
          alias,
          target,
          port: portNum,
          useYtmux,
          cwd,
          identityFile,
          legacyScp,
          mode,
          bookmark
        };
        savedEntry = entry;
        return [entry, ...items.filter(x => x.id !== entry.id)].slice(0, 30);
      });
      await saveConfig({ ...config, ssh: { alias, target, port: portNum, useYtmux, cwd, identityFile, legacyScp, mode, bookmark } }).catch(() => {});
      const history = await readSshHistory();
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ ok: true, site: savedEntry, history }));
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/ssh/history/delete') {
      const { id } = await readJsonBody(req);
      if (typeof id !== 'string' || !/^[-a-f0-9]{24}$/.test(id)) throw Error('Invalid SSH history entry.');
      await updateSshHistory(items => items.filter(x => x.id !== id));
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ ok: true }));
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/ssh/command') {
      const data = await readJsonBody(req, 4096);
      const { inline } = await buildSshInlineCmd(data.target, data.port, data.useYtmux !== false, data.cwd);
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ ok: true, command: inline }));
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/fs/drives') {
      const data = await listLocalDrives();
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(data));
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/fs/list') {
      const data = await readJsonBody(req, 4096);
      const listed = await listLocalDir(data.path || '');
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(listed));
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/fs/mkdir') {
      const data = await readJsonBody(req, 4096);
      const created = await createLocalDir(data.path || '', data.name || '');
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ ok: true, ...created }));
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/scp/browse-key') {
      const result = await browseIdentityKey();
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(result));
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/scp/remote/list') {
      const data = await readJsonBody(req, 8192);
      const sshExe = await findSsh();
      const listed = await listRemoteDir(sshExe, data, data.remotePath || '~', data.password || '');
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(listed));
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/scp/remote/mkdir') {
      const data = await readJsonBody(req, 8192);
      const sshExe = await findSsh();
      await createRemoteDir(sshExe, data, data.parentPath || '~', data.name || '', data.password || '');
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ ok: true }));
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/scp/remote/preview') {
      const data = await readJsonBody(req, 8192);
      const sshExe = await findSsh();
      const preview = await readRemotePreview(sshExe, data, data.filePath || '', data.password || '');
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(preview));
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/scp/transfer') {
      const data = await readJsonBody(req, 262144);
      const sshExe = await findSsh();
      const scpExe = await findScp(sshExe);
      const result = await transferScp({
        scpExe,
        site: data,
        direction: data.direction,
        localDir: data.localDir,
        remoteDir: data.remoteDir,
        items: data.items,
        password: data.password || ''
      });
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(result));
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/scp/upload-drop') {
      const metaRaw = req.headers['x-benchrelay-meta'];
      if (typeof metaRaw !== 'string' || !metaRaw) throw Error('Missing upload metadata.');
      const meta = JSON.parse(decodeURIComponent(metaRaw));
      const rawName = path.basename(String(meta.fileName || '')).replace(/[\x00-\x1f\\/:*?"<>|]/g, '_');
      if (!rawName || rawName === '.' || rawName === '..') throw Error('无效的文件名。');
      const chunks = [];
      let totalBytes = 0;
      const maxUploadBytes = 128 * 1024 * 1024;
      for await (const chunk of req) {
        totalBytes += chunk.length;
        if (totalBytes > maxUploadBytes) throw Error('单次拖拽文件超过 128 MB 上限，请在左栏选择盘符路径直接通过 SCP 上传大文件。');
        chunks.push(chunk);
      }
      const stageDir = path.join(configDir, 'drop-stage', crypto.randomBytes(8).toString('hex'));
      await fs.mkdir(stageDir, { recursive: true });
      const stagedFile = path.join(stageDir, rawName);
      try {
        await fs.writeFile(stagedFile, Buffer.concat(chunks), { mode: 0o600 });
        const sshExe = await findSsh();
        const scpExe = await findScp(sshExe);
        const result = await transferScp({
          scpExe,
          site: meta,
          direction: 'upload',
          remoteDir: meta.remoteDir || '/tmp',
          items: [{ path: stagedFile, kind: 'file' }],
          password: meta.password || ''
        });
        res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ ...result, fileName: rawName, bytes: totalBytes }));
      } finally {
        await fs.rm(stageDir, { recursive: true, force: true }).catch(() => {});
      }
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/ssh/open') {
      const data = await readJsonBody(req, 4096);
      const target = String(data.target || '').trim();
      const portNum = Number(data.port || 22);
      const useYtmux = data.useYtmux !== false;
      const cwd = String(data.cwd || '').replace(/[\r\n\x00-\x1f\x7f]/g, '').trim();
      const alias = String(data.alias || '').replace(/[\r\n\x00-\x1f\x7f]/g, '').trim().slice(0, 40);
      const identityFile = String(data.identityFile || '').replace(/[\r\n\x00-\x1f\x7f]/g, '').trim().slice(0, 260);
      const legacyScp = Boolean(data.legacyScp);
      const mode = data.mode || 'direct';
      const bookmark = mode === 'bookmark' ? String(data.bookmark || '').trim() : '';
      const launchId = crypto.randomBytes(16).toString('hex');
      const launched = await launchSsh(target, portNum, useYtmux, cwd, mode, bookmark, launchId);
      await saveConfig({ ...config, ssh: { alias, target: launched.target, port: launched.port, useYtmux, cwd, identityFile, legacyScp, mode, bookmark } }).catch(() => {});
      let historySaved = true;
      try { await rememberSsh({ alias, target: launched.target, port: launched.port, useYtmux, cwd, identityFile, legacyScp, mode, bookmark }); } catch { historySaved = false; }
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ ok: true, historySaved, launchId, session: launched }));
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/ssh/stop') {
      const data = await readJsonBody(req, 1024);
      const state = await sshControl(String(data.id || ''), { action: 'stop' });
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(state));
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/telnet/history') {
      await telnetHistoryQueue;
      const history = await readTelnetHistory();
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify({ history }));
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/telnet/history/edit') {
      const data = await readJsonBody(req, 4096);
      const id = data.id;
      const host = String(data.host || '').trim();
      const portNum = Number(data.port || 23);
      const alias = String(data.alias || '').replace(/[\r\n\x00-\x1f\x7f]/g, '').trim().slice(0, 40);
      const mode = data.mode;
      if (
        typeof id !== 'string' ||
        !/^[a-f0-9]{24}$/.test(id) ||
        !/^[A-Za-z0-9._:-]{1,253}$/.test(host) ||
        !Number.isInteger(portNum) || portNum < 1 || portNum > 65535 ||
        !['direct', 'bookmark'].includes(mode)
      ) {
        throw Error('请检查 Telnet 主机 IP、端口和打开方式。');
      }
      const bookmark = mode === 'bookmark' && typeof data.bookmark === 'string' ? data.bookmark.trim() : '';
      if (mode === 'bookmark' && (!bookmark || bookmark.length > 120 || /[\x00-\x1f]/.test(bookmark))) {
        throw Error('请输入 MobaXterm 中已保存的自定义脚本会话名称。');
      }
      await updateTelnetHistory(items => {
        if (!items.some(x => x.id === id)) throw Error('该 Telnet 历史记录已不存在。');
        return items.map(x => (x.id === id ? { id, alias, host, port: portNum, mode, bookmark } : x));
      });
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ ok: true }));
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/telnet/history/delete') {
      const { id } = await readJsonBody(req);
      if (typeof id !== 'string' || !/^[-a-f0-9]{24}$/.test(id)) throw Error('Invalid Telnet history entry.');
      await updateTelnetHistory(items => items.filter(x => x.id !== id));
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ ok: true }));
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/telnet/open') {
      const data = await readJsonBody(req, 4096);
      const host = String(data.host || '').trim();
      const portNum = Number(data.port || 23);
      const alias = String(data.alias || '').replace(/[\r\n\x00-\x1f\x7f]/g, '').trim().slice(0, 40);
      const mode = data.mode || 'direct';
      const bookmark = mode === 'bookmark' ? String(data.bookmark || '').trim() : '';
      const launchId = crypto.randomBytes(16).toString('hex');
      const launched = await launchTelnet(host, portNum, mode, bookmark, launchId);
      await saveConfig({ ...config, telnet: { alias, host: launched.host, port: launched.port, mode, bookmark } }).catch(() => {});
      let historySaved = true;
      try { await rememberTelnet({ alias, host: launched.host, port: launched.port, mode, bookmark }); } catch { historySaved = false; }
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
        ok: true,
        historySaved,
        launchId,
        defaultMode: config.defaultMode === 'readwrite' ? 'readwrite' : 'readonly',
        session: launched
      }));
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/telnet/permission') {
      const data = await readJsonBody(req, 1024);
      const state = await telnetControl(String(data.id || ''), {
        action: 'set',
        mode: data.mode,
        launchId: data.launchId,
        generation: data.generation
      });
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(state));
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/telnet/stop') {
      const data = await readJsonBody(req, 1024);
      const state = await telnetControl(String(data.id || ''), { action: 'stop', launchId: data.launchId });
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(state));
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/open') {
      const data = await readJsonBody(req);
      const com = String(data.com || '').toUpperCase();
      const baud = Number(data.baud);
      if (!/^COM[1-9]\d{0,3}$/.test(com) || Number(com.slice(3)) > 4096 || !Number.isInteger(baud) || baud < 1 || baud > 4000000) {
        throw Error('Invalid port or baud rate.');
      }
      const mode = data.mode || 'direct';
      const bookmark = mode === 'bookmark' ? data.bookmark : '';
      const launchId = crypto.randomBytes(16).toString('hex');
      await launch(com, baud, mode, bookmark, launchId);
      let historySaved = true;
      try { await remember({ com, baud, mode, bookmark }); } catch { historySaved = false; }
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
        ok: true,
        historySaved,
        launchId,
        defaultMode: config.defaultMode === 'readwrite' ? 'readwrite' : 'readonly'
      }));
      return;
    }

    res.writeHead(404).end();
  } catch (err) {
    res.writeHead(400, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: err.message }));
  }
});

server.listen(0, '127.0.0.1', () => {
  const url = `http://127.0.0.1:${server.address().port}/?key=${token}`;
  if (process.env.BENCHRELAY_TEST_READY_FILE) {
    fs.writeFile(process.env.BENCHRELAY_TEST_READY_FILE, url).catch(() => {});
    return;
  }
  if (process.env.BENCHRELAY_TEST_URL) {
    process.stdout.write(url + '\n');
    return;
  }
  const opener = spawn('rundll32.exe', ['url.dll,FileProtocolHandler', url], { detached: true, stdio: 'ignore', windowsHide: true });
  opener.on('error', () => {});
  opener.unref();
});

const parentPid = Number(process.env.BENCHRELAY_PARENT_PID || 0);
const isManaged = process.env.BENCHRELAY_MANAGED === '1' && Number.isInteger(parentPid) && parentPid > 0;
setInterval(() => {
  if (isManaged) {
    if (!isProcessAlive(parentPid)) server.close(() => process.exit());
    return;
  }
  if (Date.now() - lastAccess > 120000) server.close(() => process.exit());
}, 5000).unref();

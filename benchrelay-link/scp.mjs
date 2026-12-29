import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execute = promisify(execFile);

const present = async p => {
  try { return (await fs.stat(p)).isFile(); }
  catch { return false; }
};

async function first(paths) {
  for (const p of paths) if (p && await present(p)) return p;
  return '';
}

async function findInPath(exeName) {
  const pathEnv = process.env.PATH || '';
  for (const dirEntry of pathEnv.split(path.delimiter)) {
    if (!dirEntry) continue;
    const candidate = path.join(dirEntry, exeName);
    if (await present(candidate)) return candidate;
  }
  return '';
}

export async function findScp(sshExe = '') {
  if (process.platform !== 'win32') {
    return (await findInPath('scp')) || '/usr/bin/scp';
  }
  const sysRoot = process.env.SystemRoot || 'C:\\Windows';
  const programFiles = process.env.ProgramFiles || 'C:\\Program Files';
  const programFiles86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  const sibling = sshExe ? path.join(path.dirname(sshExe), 'scp.exe') : '';
  return (await first([
    sibling,
    path.join(sysRoot, 'System32', 'OpenSSH', 'scp.exe'),
    path.join(programFiles, 'OpenSSH-Win64', 'scp.exe'),
    path.join(programFiles86, 'OpenSSH-Win64', 'scp.exe')
  ])) || (await findInPath('scp.exe'));
}

export function normalizeLocalPath(inputPath) {
  let raw = String(inputPath || '').trim();
  if (!raw) return os.homedir();
  if (process.platform === 'win32') {
    if (/^[A-Za-z]:$/.test(raw)) raw += '\\';
    raw = raw.replaceAll('/', '\\');
  }
  return path.resolve(raw);
}

async function readNetworkDriveLabels() {
  const map = new Map();
  try {
    const { stdout } = await execute('cmd.exe', ['/d', '/c', 'chcp 65001>nul && reg query HKCU\\Network /s'], { windowsHide: true, timeout: 2500 });
    let curLetter = '';
    for (const rawLine of stdout.split(/\r?\n/)) {
      const line = rawLine.trim();
      const hdr = line.match(/^HKEY_CURRENT_USER\\Network\\([A-Za-z])$/i);
      if (hdr) {
        curLetter = hdr[1].toUpperCase() + ':\\';
        if (!map.has(curLetter)) map.set(curLetter, '');
        continue;
      }
      if (curLetter) {
        const rp = line.match(/^RemotePath\s+REG_(?:SZ|EXPAND_SZ)\s+(.+)$/i);
        if (rp) map.set(curLetter, rp[1].trim());
      }
    }
  } catch {}
  return map;
}

export async function listLocalDrives() {
  const home = os.homedir();
  const quickPaths = [];
  for (const [label, candidate] of [
    ['用户主目录', home],
    ['桌面', path.join(home, 'Desktop')],
    ['下载', path.join(home, 'Downloads')],
    ['文档', path.join(home, 'Documents')]
  ]) {
    try {
      const st = await fs.stat(candidate);
      if (st.isDirectory()) quickPaths.push({ label, path: candidate });
    } catch {}
  }

  if (process.platform !== 'win32') {
    return { drives: [{ path: '/', type: 'Fixed', label: 'Root', totalBytes: 0, freeBytes: 0 }], quickPaths };
  }

  const netLabels = await readNetworkDriveLabels();
  const driveSet = new Set(netLabels.keys());
  try {
    const { stdout } = await execute('fsutil.exe', ['fsinfo', 'drives'], { windowsHide: true, timeout: 2500 });
    for (const m of stdout.matchAll(/\b([A-Za-z]:\\)/g)) {
      driveSet.add(m[1].toUpperCase());
    }
  } catch {}

  if (driveSet.size === 0) {
    for (const ch of 'CDEFGHIJKLMNOPQRSTUVWXYZ') {
      const p = `${ch}:\\`;
      try {
        await fs.access(p);
        driveSet.add(p);
      } catch {}
    }
  }

  const drives = [...driveSet]
    .sort((a, b) => a.localeCompare(b))
    .map(p => {
      const unc = netLabels.get(p);
      return {
        path: p,
        type: unc !== undefined ? 'Network' : 'Fixed',
        label: unc || (unc !== undefined ? '网络映射盘' : ''),
        totalBytes: 0,
        freeBytes: 0
      };
    });

  return {
    drives: drives.length ? drives : [{ path: 'C:\\', type: 'Fixed', label: '', totalBytes: 0, freeBytes: 0 }],
    quickPaths
  };
}

export async function listLocalDir(dirPath) {
  const target = normalizeLocalPath(dirPath);
  let st;
  try {
    st = await fs.stat(target);
  } catch (err) {
    throw Error(`无法访问本地路径 ${target}: ${err.message}`);
  }
  if (!st.isDirectory()) throw Error(`不是有效的文件夹: ${target}`);

  const dirents = await fs.readdir(target, { withFileTypes: true });
  const items = [];
  for (const d of dirents) {
    const full = path.join(target, d.name);
    let kind = d.isDirectory() ? 'dir' : d.isSymbolicLink() ? 'link' : 'file';
    let size = 0;
    let mtimeMs = 0;
    try {
      const info = await fs.stat(full);
      if (info.isDirectory()) kind = 'dir';
      size = info.isDirectory() ? 0 : info.size;
      mtimeMs = info.mtimeMs;
    } catch {
      try {
        const linfo = await fs.lstat(full);
        mtimeMs = linfo.mtimeMs;
      } catch {
        continue;
      }
    }
    items.push({ name: d.name, path: full, kind, size, mtimeMs });
  }
  items.sort((a, b) => {
    const ad = a.kind === 'dir' ? 0 : 1;
    const bd = b.kind === 'dir' ? 0 : 1;
    if (ad !== bd) return ad - bd;
    return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
  });
  const parsed = path.parse(target);
  const parent = target === parsed.root ? '' : path.dirname(target);
  return { path: target, root: parsed.root, parent, items };
}

export async function createLocalDir(parentPath, folderName) {
  const base = normalizeLocalPath(parentPath);
  const name = String(folderName || '').trim();
  if (!name || /[\\/:*?"<>|\x00-\x1f]/.test(name) || name === '.' || name === '..') {
    throw Error('文件夹名称不合法。');
  }
  const dest = path.join(base, name);
  await fs.mkdir(dest, { recursive: false });
  return { path: dest };
}

export async function browseIdentityKey() {
  if (process.platform !== 'win32') throw Error('File dialog is only available on Windows.');
  const script = [
    'Add-Type -AssemblyName System.Windows.Forms;',
    '$d = New-Object System.Windows.Forms.OpenFileDialog;',
    "$d.Title = '选择 SSH 私钥文件';",
    "$d.Filter = '所有文件 (*.*)|*.*|私钥 (*.pem;*.key;id_*)|*.pem;*.key;id_*';",
    '$d.CheckFileExists = $true;',
    '$f = New-Object System.Windows.Forms.Form -Property @{ TopMost = $true };',
    'if ($d.ShowDialog($f) -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::OutputEncoding=[System.Text.Encoding]::UTF8; Write-Output $d.FileName }',
    '$f.Dispose()'
  ].join(' ');
  const { stdout } = await execute('powershell.exe', ['-NoProfile', '-NonInteractive', '-STA', '-Command', script], { timeout: 120000 });
  const selected = stdout.trim();
  return selected ? { cancelled: false, path: selected } : { cancelled: true, path: '' };
}

export function validateSiteSpec(site) {
  const target = String(site?.target || '').trim();
  if (!/^[A-Za-z0-9._-]+(?:@[A-Za-z0-9._:-]+)?$/.test(target)) {
    throw Error('请输入有效的目标站点（如 yangyi@192.168.3.16 或 root@192.168.30.1）。');
  }
  const port = Number(site?.port || 22);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw Error('站点端口必须在 1 到 65535 之间。');
  }
  const identityFile = String(site?.identityFile || '').replace(/[\r\n\x00-\x1f\x7f]/g, '').trim();
  const legacyScp = Boolean(site?.legacyScp);
  return { target, port, identityFile, legacyScp };
}

function posixQuote(val) {
  return "'" + String(val).replaceAll("'", "'\\''") + "'";
}

function sanitizeRemotePath(remotePath) {
  const clean = String(remotePath || '').replace(/[\r\n\x00-\x1f\x7f]/g, '').trim();
  return clean || '~';
}

function remoteCdSnippet(remotePath) {
  const clean = sanitizeRemotePath(remotePath);
  if (clean === '~') return 'cd';
  if (clean.startsWith('~/')) return `cd ~/${posixQuote(clean.slice(2))}`;
  return `cd -- ${posixQuote(clean)}`;
}

async function withAskpassEnv(password, fn, forceAskpass = false) {
  const pw = typeof password === 'string' ? password : '';
  if (!pw && !forceAskpass) {
    return fn({ env: { ...process.env }, hasPassword: false });
  }
  if (process.platform === 'win32') {
    const tmpCmd = path.join(os.tmpdir(), `br-askpass-${crypto.randomBytes(8).toString('hex')}.cmd`);
    const nodeCmd = `@"${process.execPath}" -e "process.stdout.write(process.env.BENCHRELAY_ASKPASS_VAL||'')"`;
    await fs.writeFile(tmpCmd, `@echo off\r\n${nodeCmd}\r\n`, { mode: 0o700 });
    try {
      return await fn({
        hasPassword: true,
        env: {
          ...process.env,
          SSH_ASKPASS: tmpCmd,
          SSH_ASKPASS_REQUIRE: 'force',
          DISPLAY: 'benchrelay:0',
          BENCHRELAY_ASKPASS_VAL: pw
        }
      });
    } finally {
      await fs.unlink(tmpCmd).catch(() => {});
    }
  }
  return fn({ env: { ...process.env }, hasPassword: false });
}

async function runWithBoardAuth(password, action) {
  try {
    return await withAskpassEnv(password, action, false);
  } catch (err) {
    const msg = String(err?.stderr || err?.message || '');
    if (!password && /Permission denied|publickey|password/i.test(msg)) {
      return await withAskpassEnv('', action, true);
    }
    throw err;
  }
}

function buildSshBaseArgs(spec, { isScp = false, hasPassword = false } = {}) {
  const args = [
    isScp ? '-P' : '-p',
    String(spec.port),
    '-o', 'ConnectTimeout=10',
    '-o', 'StrictHostKeyChecking=no',
    '-o', 'UserKnownHostsFile=/dev/null',
    '-o', 'HostKeyAlgorithms=+ssh-rsa',
    '-o', 'PubkeyAcceptedAlgorithms=+ssh-rsa',
    '-o', 'KexAlgorithms=+diffie-hellman-group14-sha1,diffie-hellman-group1-sha1'
  ];
  if (!isScp) args.unshift('-T');
  if (!hasPassword) args.push('-o', 'BatchMode=yes');
  if (spec.identityFile) args.push('-i', spec.identityFile);
  return args;
}

function explainSshFailure(err, site) {
  const msg = String(err?.stderr || err?.message || '').trim();
  if (/Permission denied|publickey|password/i.test(msg)) {
    return `认证失败 (${site.target}:${site.port})：开发板需要密码或公钥。请在上方密码框输入板子密码（或指定私钥）后再点连接。`;
  }
  if (/Could not resolve hostname|Connection timed out|Connection refused|No route/i.test(msg)) {
    return `无法连接到 ${site.target}:${site.port}：${msg.split(/\r?\n/)[0]}`;
  }
  return msg ? msg.split(/\r?\n/).slice(0, 3).join(' | ') : 'SSH / SCP 操作失败。';
}

export function parseLsLaOutput(rawOutput, fallbackPath = '/') {
  const lines = String(rawOutput || '').replace(/\r\n/g, '\n').split('\n');
  let resolvedPath = '';
  const items = [];
  for (const rawLine of lines) {
    const line = rawLine.trimEnd();
    if (!line) continue;
    if (!resolvedPath) {
      if (line.startsWith('/')) {
        resolvedPath = line.trim();
        continue;
      }
    }
    if (/^total\s+\d+/i.test(line)) continue;
    // Match GNU / BusyBox ls -la output: perms links owner group size (YYYY-MM-DD HH:MM | Mon DD HH:MM | Mon DD YYYY) name
    const m = line.match(
      /^([bcdlps-][rwxstST-]{9}[.+@]?)\s+\d+\s+\S+\s+\S+\s+(\d+(?:,\s*\d+)?)\s+((?:\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?(?:\s*[+-]\d{4})?)|(?:[A-Za-z]{3}\s+\d{1,2}\s+(?:\d{2}:\d{2}|\d{4})))\s+(.+)$/
    );
    if (!m) continue;
    const perms = m[1];
    const size = Number(m[2]) || 0;
    const modified = m[3].replace(/\s+/g, ' ').trim();
    let namePart = m[4];
    let linkTarget = '';
    const typeChar = perms[0];
    if (typeChar === 'l' && namePart.includes(' -> ')) {
      const idx = namePart.indexOf(' -> ');
      linkTarget = namePart.slice(idx + 4);
      namePart = namePart.slice(0, idx);
    }
    if (namePart === '.' || namePart === '..') continue;
    const base = resolvedPath || fallbackPath;
    const fullPath = base === '/' ? `/${namePart}` : `${base.replace(/\/+$/, '')}/${namePart}`;
    items.push({
      name: namePart,
      path: fullPath,
      kind: typeChar === 'd' ? 'dir' : typeChar === 'l' ? 'link' : 'file',
      size: typeChar === 'd' ? 0 : size,
      perms,
      modified,
      linkTarget
    });
  }
  items.sort((a, b) => {
    const rank = k => (k === 'dir' ? 0 : k === 'link' ? 1 : 2);
    const diff = rank(a.kind) - rank(b.kind);
    if (diff !== 0) return diff;
    return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
  });
  const finalPath = resolvedPath || fallbackPath;
  const trimmed = finalPath === '/' ? '/' : finalPath.replace(/\/+$/, '');
  const slashIdx = trimmed.lastIndexOf('/');
  const parent = trimmed === '/' ? '' : (slashIdx <= 0 ? '/' : trimmed.slice(0, slashIdx));
  return { path: trimmed, parent, items };
}

export async function listRemoteDir(sshExe, rawSite, remotePath, password = '') {
  if (!sshExe) throw Error('未检测到 OpenSSH (ssh.exe)。');
  const site = validateSiteSpec(rawSite);
  const cleanRemote = sanitizeRemotePath(remotePath);
  const script = `${remoteCdSnippet(cleanRemote)} && pwd && LC_ALL=C ls -la`;
  try {
    return await runWithBoardAuth(password, async ({ env, hasPassword }) => {
      const args = [...buildSshBaseArgs(site, { isScp: false, hasPassword }), site.target, script];
      const { stdout } = await execute(sshExe, args, { env, windowsHide: true, timeout: 15000, maxBuffer: 4 * 1024 * 1024 });
      return parseLsLaOutput(stdout, cleanRemote.startsWith('/') ? cleanRemote : '/');
    });
  } catch (err) {
    throw Error(explainSshFailure(err, site));
  }
}

export async function createRemoteDir(sshExe, rawSite, parentPath, folderName, password = '') {
  if (!sshExe) throw Error('未检测到 OpenSSH (ssh.exe)。');
  const site = validateSiteSpec(rawSite);
  const name = String(folderName || '').trim();
  if (!name || /[/\\\x00-\x1f]/.test(name) || name === '.' || name === '..') {
    throw Error('远端文件夹名称不合法。');
  }
  const base = sanitizeRemotePath(parentPath);
  const targetExpr = base === '~'
    ? `~/${posixQuote(name)}`
    : base.startsWith('~/')
      ? `~/${posixQuote(base.slice(2).replace(/\/+$/, '') + '/' + name)}`
      : posixQuote((base === '/' ? '' : base.replace(/\/+$/, '')) + '/' + name);
  const script = `mkdir -p -- ${targetExpr}`;
  try {
    await runWithBoardAuth(password, async ({ env, hasPassword }) => {
      const args = [...buildSshBaseArgs(site, { isScp: false, hasPassword }), site.target, script];
      await execute(sshExe, args, { env, windowsHide: true, timeout: 15000 });
    });
    return { ok: true };
  } catch (err) {
    throw Error(explainSshFailure(err, site));
  }
}

export async function readRemotePreview(sshExe, rawSite, remoteFilePath, password = '') {
  if (!sshExe) throw Error('未检测到 OpenSSH (ssh.exe)。');
  const site = validateSiteSpec(rawSite);
  const cleanFile = sanitizeRemotePath(remoteFilePath);
  if (!cleanFile || cleanFile === '~') throw Error('请选择要查看的远端文件。');
  const quoted = cleanFile.startsWith('~/') ? `~/${posixQuote(cleanFile.slice(2))}` : posixQuote(cleanFile);
  const script = `if [ ! -f ${quoted} ]; then echo '__ERR_NOT_FILE__'; exit 2; fi; wc -c < ${quoted}; head -c 131072 ${quoted}`;
  try {
    return await runWithBoardAuth(password, async ({ env, hasPassword }) => {
      const args = [...buildSshBaseArgs(site, { isScp: false, hasPassword }), site.target, script];
      const { stdout } = await execute(sshExe, args, { env, windowsHide: true, timeout: 15000, maxBuffer: 512 * 1024 });
      if (stdout.startsWith('__ERR_NOT_FILE__')) throw Error('仅支持查看常规远端文件。');
      const nl = stdout.indexOf('\n');
      const sizeBytes = nl >= 0 ? Number(stdout.slice(0, nl).trim()) || 0 : 0;
      const content = nl >= 0 ? stdout.slice(nl + 1) : stdout;
      return { path: cleanFile, sizeBytes, truncated: sizeBytes > 131072, content };
    });
  } catch (err) {
    throw Error(explainSshFailure(err, site));
  }
}

async function runScpOnce(scpExe, spec, hasPassword, env, useLegacyO, scpTargets) {
  const args = [
    ...(useLegacyO ? ['-O'] : []),
    ...buildSshBaseArgs(spec, { isScp: true, hasPassword }),
    ...scpTargets
  ];
  return execute(scpExe, args, { env, windowsHide: true, timeout: 300000, maxBuffer: 2 * 1024 * 1024 });
}

export async function transferScp({ scpExe, site: rawSite, direction, localDir, remoteDir, items, password = '' }) {
  if (!scpExe) throw Error('未检测到 OpenSSH scp.exe，请在「环境与设置」检查 OpenSSH。');
  const site = validateSiteSpec(rawSite);
  if (!['upload', 'download'].includes(direction)) throw Error('Invalid SCP direction.');
  if (!Array.isArray(items) || items.length === 0) throw Error('请先选择要传输的文件或文件夹。');

  const t0 = Date.now();
  const cleanRemoteDir = sanitizeRemotePath(remoteDir);
  const remoteDirClean = cleanRemoteDir === '/' ? '/' : cleanRemoteDir.replace(/\/+$/, '');

  const results = [];
  let usedLegacyScp = Boolean(site.legacyScp);

  await runWithBoardAuth(password, async ({ env, hasPassword }) => {
    for (const item of items) {
      let srcArg = '';
      let dstArg = '';
      let isDir = item?.kind === 'dir';
      let displayName = '';

      if (direction === 'upload') {
        const localPath = normalizeLocalPath(item?.path || item);
        let st;
        try {
          st = await fs.stat(localPath);
        } catch (e) {
          throw Error(`本地路径不存在或无权读取: ${localPath}`);
        }
        isDir = st.isDirectory();
        srcArg = localPath;
        const remoteSpec = remoteDirClean === '~' ? '~/' : `${remoteDirClean}/`;
        dstArg = `${site.target}:${remoteSpec.startsWith('~') ? remoteSpec : posixQuote(remoteSpec)}`;
        displayName = path.basename(localPath) || localPath;
      } else {
        const targetLocalDir = normalizeLocalPath(localDir);
        const stLocal = await fs.stat(targetLocalDir).catch(() => null);
        if (!stLocal || !stLocal.isDirectory()) throw Error(`本地目标目录不存在: ${targetLocalDir}`);
        const remPath = sanitizeRemotePath(item?.path || '');
        if (!remPath || remPath === '~' || remPath === '/') throw Error('远端路径无效。');
        srcArg = `${site.target}:${remPath.startsWith('~') ? remPath : posixQuote(remPath)}`;
        dstArg = targetLocalDir;
        displayName = path.posix.basename(remPath);
      }

      const itemArgs = [];
      if (isDir) itemArgs.push('-r');
      itemArgs.push('--', srcArg, dstArg);

      let out;
      try {
        out = await runScpOnce(scpExe, site, hasPassword, env, usedLegacyScp, itemArgs);
      } catch (err) {
        const stderr = String(err?.stderr || err?.message || '');
        if (!usedLegacyScp && /subsystem request failed|sftp|not found|Connection closed|ASH_EXEC/i.test(stderr)) {
          usedLegacyScp = true;
          try {
            out = await runScpOnce(scpExe, site, hasPassword, env, true, itemArgs);
          } catch (retryErr) {
            throw Error(`${displayName}: ${explainSshFailure(retryErr, site)}`);
          }
        } else {
          throw Error(`${displayName}: ${explainSshFailure(err, site)}`);
        }
      }
      results.push({
        name: displayName,
        src: srcArg,
        dst: dstArg,
        isDir,
        stderr: String(out?.stderr || '').trim()
      });
    }
  });

  return {
    ok: true,
    direction,
    usedLegacyScp,
    durationMs: Date.now() - t0,
    count: results.length,
    results
  };
}

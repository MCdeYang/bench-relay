import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'benchrelay-build-'));
const go = process.env.BENCHRELAY_GO || 'go';
const version = 'v0.0.0-20260205173254-56598839c808';
const expectedModuleSum = 'h1:ftnsTqIUH57XQEF+PnXX9++nlHCzdkuB5zbWyMMruZo=';
const expectedSource = '576eceece788f3ed7ac41ab1018f42cdfb7877973c9f1a777e2e2f621963dcdb';
const env = { ...process.env, GOWORK: 'off', GOTOOLCHAIN: 'local', GOOS: 'windows', GOARCH: 'amd64', CGO_ENABLED: '0' };

function run(args, capture = false, cwd = work) {
  return execFileSync(go, args, { cwd, env, stdio: capture ? 'pipe' : 'inherit', encoding: 'utf8' });
}

const manifestXml = Buffer.from(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<assembly xmlns="urn:schemas-microsoft-com:asm.v1" manifestVersion="1.0" xmlns:asmv3="urn:schemas-microsoft-com:asm.v3">
  <assemblyIdentity version="1.0.3.0" processorArchitecture="amd64" name="BenchRelay.Link" type="win32"/>
  <asmv3:application>
    <asmv3:windowsSettings>
      <dpiAware xmlns="http://schemas.microsoft.com/SMI/2005/WindowsSettings">true/pm</dpiAware>
      <dpiAwareness xmlns="http://schemas.microsoft.com/SMI/2016/WindowsSettings">PerMonitorV2,system</dpiAwareness>
    </asmv3:windowsSettings>
  </asmv3:application>
  <compatibility xmlns="urn:schemas-microsoft-com:compatibility.v1">
    <application>
      <supportedOS Id="{8e0f7a12-bfb3-4fe8-b9a5-48fd50a15a9a}"/>
      <supportedOS Id="{1f676c76-80e1-4239-95bb-83d0f6d0da78}"/>
    </application>
  </compatibility>
</assembly>
`, 'utf8');

function createIconSyso(icoBuffer) {
  const reserved = icoBuffer.readUInt16LE(0);
  const type = icoBuffer.readUInt16LE(2);
  const count = icoBuffer.readUInt16LE(4);
  if (reserved !== 0 || type !== 1 || count < 1) throw Error('Invalid benchrelay.ico');

  const entries = [];
  for (let i = 0; i < count; i++) {
    const off = 6 + i * 16;
    const width = icoBuffer.readUInt8(off);
    const height = icoBuffer.readUInt8(off + 1);
    const colorCount = icoBuffer.readUInt8(off + 2);
    const resByte = icoBuffer.readUInt8(off + 3);
    const planes = icoBuffer.readUInt16LE(off + 4);
    const bitCount = icoBuffer.readUInt16LE(off + 6);
    const bytesInRes = icoBuffer.readUInt32LE(off + 8);
    const imgOffset = icoBuffer.readUInt32LE(off + 12);
    entries.push({
      id: i + 1,
      width,
      height,
      colorCount,
      resByte,
      planes,
      bitCount,
      data: icoBuffer.subarray(imgOffset, imgOffset + bytesInRes)
    });
  }

  const grpBuf = Buffer.alloc(6 + count * 14);
  grpBuf.writeUInt16LE(0, 0);
  grpBuf.writeUInt16LE(1, 2);
  grpBuf.writeUInt16LE(count, 4);
  for (let i = 0; i < count; i++) {
    const e = entries[i];
    const p = 6 + i * 14;
    grpBuf.writeUInt8(e.width, p);
    grpBuf.writeUInt8(e.height, p + 1);
    grpBuf.writeUInt8(e.colorCount, p + 2);
    grpBuf.writeUInt8(e.resByte, p + 3);
    grpBuf.writeUInt16LE(e.planes || 1, p + 4);
    grpBuf.writeUInt16LE(e.bitCount || 32, p + 6);
    grpBuf.writeUInt32LE(e.data.length, p + 8);
    grpBuf.writeUInt16LE(e.id, p + 12);
  }

  // Build .rsrc tree: 3 types in ascending order (RT_ICON=3, RT_GROUP_ICON=14, RT_MANIFEST=24)
  const dirSize = n => 16 + n * 8;
  const rootOff = 0;
  const iconTypeOff = rootOff + dirSize(3);
  const groupTypeOff = iconTypeOff + dirSize(count);
  const manifestTypeOff = groupTypeOff + dirSize(1);
  let cursor = manifestTypeOff + dirSize(1);

  const iconLangOffs = [];
  for (let i = 0; i < count; i++) {
    iconLangOffs.push(cursor);
    cursor += dirSize(1);
  }
  const groupLangOff = cursor;
  cursor += dirSize(1);
  const manifestLangOff = cursor;
  cursor += dirSize(1);

  const iconDataEntryOffs = [];
  for (let i = 0; i < count; i++) {
    iconDataEntryOffs.push(cursor);
    cursor += 16;
  }
  const groupDataEntryOff = cursor;
  cursor += 16;
  const manifestDataEntryOff = cursor;
  cursor += 16;

  const align4 = n => (n + 3) & ~3;
  const iconPayloadOffs = [];
  for (let i = 0; i < count; i++) {
    cursor = align4(cursor);
    iconPayloadOffs.push(cursor);
    cursor += entries[i].data.length;
  }
  cursor = align4(cursor);
  const groupPayloadOff = cursor;
  cursor += grpBuf.length;
  cursor = align4(cursor);
  const manifestPayloadOff = cursor;
  cursor += manifestXml.length;
  const rsrcSize = align4(cursor);

  const rsrc = Buffer.alloc(rsrcSize);
  const writeDirHeader = (off, idCount) => rsrc.writeUInt16LE(idCount, off + 14);
  const writeDirEntry = (off, id, childOff, isDir) => {
    rsrc.writeUInt32LE(id >>> 0, off);
    rsrc.writeUInt32LE((((isDir ? 0x80000000 : 0) | childOff) >>> 0), off + 4);
  };

  // Root: RT_ICON (3), RT_GROUP_ICON (14), RT_MANIFEST (24)
  writeDirHeader(rootOff, 3);
  writeDirEntry(rootOff + 16, 3, iconTypeOff, true);
  writeDirEntry(rootOff + 24, 14, groupTypeOff, true);
  writeDirEntry(rootOff + 32, 24, manifestTypeOff, true);

  // Level 2: RT_ICON names 1..N
  writeDirHeader(iconTypeOff, count);
  for (let i = 0; i < count; i++) {
    writeDirEntry(iconTypeOff + 16 + i * 8, entries[i].id, iconLangOffs[i], true);
  }

  // Level 2: RT_GROUP_ICON name 1 & RT_MANIFEST name 1
  writeDirHeader(groupTypeOff, 1);
  writeDirEntry(groupTypeOff + 16, 1, groupLangOff, true);
  writeDirHeader(manifestTypeOff, 1);
  writeDirEntry(manifestTypeOff + 16, 1, manifestLangOff, true);

  // Level 3: Lang 0x0409
  const relocOffsets = [];
  for (let i = 0; i < count; i++) {
    writeDirHeader(iconLangOffs[i], 1);
    writeDirEntry(iconLangOffs[i] + 16, 0x0409, iconDataEntryOffs[i], false);
    const de = iconDataEntryOffs[i];
    rsrc.writeUInt32LE(iconPayloadOffs[i], de);
    rsrc.writeUInt32LE(entries[i].data.length, de + 4);
    relocOffsets.push(de);
    entries[i].data.copy(rsrc, iconPayloadOffs[i]);
  }

  writeDirHeader(groupLangOff, 1);
  writeDirEntry(groupLangOff + 16, 0x0409, groupDataEntryOff, false);
  rsrc.writeUInt32LE(groupPayloadOff, groupDataEntryOff);
  rsrc.writeUInt32LE(grpBuf.length, groupDataEntryOff + 4);
  relocOffsets.push(groupDataEntryOff);
  grpBuf.copy(rsrc, groupPayloadOff);

  writeDirHeader(manifestLangOff, 1);
  writeDirEntry(manifestLangOff + 16, 0x0409, manifestDataEntryOff, false);
  rsrc.writeUInt32LE(manifestPayloadOff, manifestDataEntryOff);
  rsrc.writeUInt32LE(manifestXml.length, manifestDataEntryOff + 4);
  relocOffsets.push(manifestDataEntryOff);
  manifestXml.copy(rsrc, manifestPayloadOff);

  const relocBuf = Buffer.alloc(relocOffsets.length * 10);
  for (let i = 0; i < relocOffsets.length; i++) {
    const off = i * 10;
    relocBuf.writeUInt32LE(relocOffsets[i], off);
    relocBuf.writeUInt32LE(0, off + 4); // Symbol 0 (.rsrc)
    relocBuf.writeUInt16LE(3, off + 8); // IMAGE_REL_AMD64_ADDR32NB
  }

  const coffHeader = Buffer.alloc(20);
  const ptrRaw = 60;
  const ptrReloc = ptrRaw + rsrc.length;
  const ptrSym = ptrReloc + relocBuf.length;
  coffHeader.writeUInt16LE(0x8664, 0); // AMD64
  coffHeader.writeUInt16LE(1, 2); // 1 section
  coffHeader.writeUInt32LE(ptrSym, 8);
  coffHeader.writeUInt32LE(1, 12); // 1 symbol

  const secHeader = Buffer.alloc(40);
  secHeader.write('.rsrc', 0, 'ascii');
  secHeader.writeUInt32LE(rsrc.length, 8);
  secHeader.writeUInt32LE(rsrc.length, 16);
  secHeader.writeUInt32LE(ptrRaw, 20);
  secHeader.writeUInt32LE(ptrReloc, 24);
  secHeader.writeUInt16LE(relocOffsets.length, 32);
  secHeader.writeUInt32LE(0x40000040, 36); // INITIALIZED_DATA | MEM_READ

  const symTable = Buffer.alloc(18 + 4);
  symTable.write('.rsrc', 0, 'ascii');
  symTable.writeInt16LE(1, 12); // Section 1
  symTable.writeUInt8(3, 16); // IMAGE_SYM_CLASS_STATIC
  symTable.writeUInt32LE(4, 18); // Empty string table size

  return Buffer.concat([coffHeader, secHeader, rsrc, relocBuf, symTable]);
}

function writePlaintextAssetsGo(pkgDir, mainSrcPath, varName, files) {
  let src = fs.readFileSync(mainSrcPath, 'utf8');
  src = src.replace(/^\t"embed"\r?\n/m, '');
  const embedRe = new RegExp(`^\\/\\/go:embed [^\\r\\n]+\\r?\\nvar ${varName} embed\\.FS`, 'm');
  if (!embedRe.test(src)) throw Error(`Could not locate embed declaration for ${varName}`);
  src = src.replace(embedRe, `// Plaintext assets embedded via assets_gen.go`);
  fs.writeFileSync(mainSrcPath, src, 'utf8');

  const entries = [];
  for (const [name, filePath] of Object.entries(files)) {
    const buf = fs.readFileSync(filePath);
    if (buf.includes('%TSD-Header-')) {
      throw Error(`Refusing to embed DLP-encrypted asset: ${name}`);
    }
    entries.push(`\t${JSON.stringify(name)}: ${JSON.stringify(buf.toString('base64'))},`);
  }
  const gen = `package main

import (
\t"encoding/base64"
\t"errors"
)

type plainAssets map[string]string

func (m plainAssets) ReadFile(name string) ([]byte, error) {
\tb64, ok := m[name]
\tif !ok {
\t\treturn nil, errors.New("asset not found: " + name)
\t}
\treturn base64.StdEncoding.DecodeString(b64)
}

var ${varName} = plainAssets{
${entries.join('\n')}
}
`;
  fs.writeFileSync(path.join(pkgDir, 'assets_gen.go'), gen, 'utf8');
}

try {
  for (const name of ['go.mod', 'go.sum']) {
    fs.copyFileSync(path.join(root, name), path.join(work, name));
  }
  const info = JSON.parse(run(['mod', 'download', '-json', 'github.com/jchv/go-webview2@' + version], true));
  if (info.Sum !== expectedModuleSum || !info.Dir) throw Error('Unexpected WebView2 module checksum.');
  fs.cpSync(info.Dir, path.join(work, 'upstream'), { recursive: true });
  function writableDirs(dir) {
    fs.chmodSync(dir, 0o700);
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) writableDirs(path.join(dir, entry.name));
    }
  }
  writableDirs(path.join(work, 'upstream'));

  const source = path.join(work, 'upstream', 'webview.go');
  fs.chmodSync(source, 0o600);
  const original = fs.readFileSync(source, 'utf8');
  if (crypto.createHash('sha256').update(original).digest('hex') !== expectedSource) {
    throw Error('Unexpected WebView2 source.');
  }
  const old = '\tchromium.SetPermission(edge.CoreWebView2PermissionKindClipboardRead, edge.CoreWebView2PermissionStateAllow)';
  if (!original.includes(old) || original.indexOf(old) !== original.lastIndexOf(old)) {
    throw Error('Unable to apply clipboard policy patch.');
  }
  fs.writeFileSync(source, original.replace(old, '\t// Clipboard permission remains under the WebView2 default policy.'));
  run(['mod', 'edit', '-replace=github.com/jchv/go-webview2=./upstream']);

  const syso = createIconSyso(fs.readFileSync(path.join(root, 'benchrelay.ico')));

  const launcherPkg = path.join(work, 'cmd', 'launcher');
  const setupPkg = path.join(work, 'cmd', 'setup');
  fs.mkdirSync(launcherPkg, { recursive: true });
  fs.mkdirSync(setupPkg, { recursive: true });

  const launcherMain = path.join(launcherPkg, 'main.go');
  fs.copyFileSync(path.join(root, 'launcher.go'), launcherMain);
  fs.copyFileSync(path.join(root, 'conpty_windows.go'), path.join(launcherPkg, 'conpty_windows.go'));
  fs.copyFileSync(path.join(root, 'tray_windows.go'), path.join(launcherPkg, 'tray_windows.go'));
  writePlaintextAssetsGo(launcherPkg, launcherMain, 'assets', Object.fromEntries(
    ['app.mjs', 'session.mjs', 'ssh-session.mjs', 'telnet-session.mjs', 'scp.mjs', 'hints.mjs', 'coordinator.mjs', 'mcp.mjs', 'interface.html'].map(f => [f, path.join(root, f)])
  ));
  fs.writeFileSync(path.join(launcherPkg, 'resource_windows_amd64.syso'), syso);

  const builtApp = path.join(setupPkg, 'BenchRelay-Link.exe');
  run(['build', '-buildvcs=false', '-ldflags', '-H=windowsgui -s -w', '-o', builtApp, './cmd/launcher']);

  const setupMain = path.join(setupPkg, 'main.go');
  fs.copyFileSync(path.join(root, 'setup.go'), setupMain);
  writePlaintextAssetsGo(setupPkg, setupMain, 'payload', {
    'BenchRelay-Link.exe': builtApp,
    'setup.html': path.join(root, 'setup.html'),
    'benchrelay.ico': path.join(root, 'benchrelay.ico'),
    'third-party-licenses.txt': path.join(root, 'third-party-licenses.txt')
  });
  fs.writeFileSync(path.join(setupPkg, 'resource_windows_amd64.syso'), syso);

  const dist = path.join(root, 'dist');
  fs.mkdirSync(dist, { recursive: true });
  const output = path.join(dist, 'BenchRelay-Link-Setup.exe');
  run(['build', '-buildvcs=false', '-ldflags', '-H=windowsgui -s -w', '-o', output, './cmd/setup']);

  const outBuf = fs.readFileSync(output);
  if (outBuf.includes('%TSD-Header-')) throw Error('Built installer unexpectedly contains DLP header.');
  const digest = crypto.createHash('sha256').update(outBuf).digest('hex');
  console.log('Built ' + output + '\nSHA-256 ' + digest);
} finally {
  try { fs.rmSync(work, { recursive: true, force: true }); } catch {}
}

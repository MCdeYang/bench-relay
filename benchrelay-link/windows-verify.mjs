import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import net from 'node:net';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { promisify } from 'node:util';

if (process.platform !== 'win32') {
  console.log('SKIP: windows-verify.mjs is intended for Windows.');
  process.exit(0);
}

const go = process.env.BENCHRELAY_GO || 'go';
const root = await fs.mkdtemp(path.join(os.tmpdir(), 'br-win-e2e-'));
const bin = path.join(root, 'bin');
const local = path.join(root, 'local');
const roaming = path.join(root, 'roaming');
const cfg = path.join(local, 'BenchRelayClean');
await fs.mkdir(bin, { recursive: true });
await fs.mkdir(path.join(local, 'Programs', 'hub4com'), { recursive: true });
await fs.mkdir(roaming, { recursive: true });
await fs.mkdir(cfg, { recursive: true });

const mockSrc = path.join(root, 'mocks');
await fs.mkdir(mockSrc, { recursive: true });

// 1. Mock reg.exe: returns COM42 & COM43 on HKLM\...\SERIALCOMM, otherwise delegates or exits 0
await fs.writeFile(path.join(mockSrc, 'reg.go'), `package main
import (
  "fmt"
  "os"
  "strings"
)
func main() {
  args := strings.Join(os.Args[1:], " ")
  if strings.Contains(args, "SERIALCOMM") {
    fmt.Println("HKEY_LOCAL_MACHINE\\\\HARDWARE\\\\DEVICEMAP\\\\SERIALCOMM")
    fmt.Println("    \\\\Device\\\\Serial0    REG_SZ    COM42")
    fmt.Println("    \\\\Device\\\\Serial1    REG_SZ    COM43")
  }
}
`);

// 2. Mock hub4com.exe: connects to *127.0.0.1:<port>, sends DEVICE_READY\n, echoes data, exits on FORCE_DROP
await fs.writeFile(path.join(mockSrc, 'hub.go'), `package main
import (
  "net"
  "os"
  "strings"
)
func main() {
  var target string
  for _, a := range os.Args[1:] {
    if strings.HasPrefix(a, "*127.0.0.1:") {
      target = strings.TrimPrefix(a, "*")
    }
  }
  if target == "" { os.Exit(2) }
  c, err := net.Dial("tcp", target)
  if err != nil { os.Exit(1) }
  defer c.Close()
  _, _ = c.Write([]byte("DEVICE_READY\\n"))
  buf := make([]byte, 4096)
  for {
    n, err := c.Read(buf)
    if n > 0 {
      s := string(buf[:n])
      if strings.Contains(s, "FORCE_DROP") { os.Exit(0) }
      _, _ = c.Write(buf[:n])
    }
    if err != nil { os.Exit(1) }
  }
}
`);

// 3. Mock MobaXterm.exe: appends args to %LOCALAPPDATA%\moba-args
await fs.writeFile(path.join(mockSrc, 'moba.go'), `package main
import (
  "os"
  "path/filepath"
  "strings"
)
func main() {
  f, err := os.OpenFile(filepath.Join(os.Getenv("LOCALAPPDATA"), "moba-args"), os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0600)
  if err != nil { os.Exit(1) }
  defer f.Close()
  _, _ = f.WriteString(strings.Join(os.Args[1:], "\\n") + "\\n---\\n")
}
`);

const regExe = path.join(bin, 'reg.exe');
const hubExe = path.join(local, 'Programs', 'hub4com', 'hub4com.exe');
const mobaExe = path.join(root, 'MobaXterm.exe');

execFileSync(go, ['build', '-o', regExe, path.join(mockSrc, 'reg.go')], { stdio: 'inherit' });
execFileSync(go, ['build', '-o', hubExe, path.join(mockSrc, 'hub.go')], { stdio: 'inherit' });
execFileSync(go, ['build', '-o', mobaExe, path.join(mockSrc, 'moba.go')], { stdio: 'inherit' });
await fs.writeFile(path.join(cfg, 'settings.json'), JSON.stringify({ moba: mobaExe }));

const env = {
  ...process.env,
  LOCALAPPDATA: local,
  USERPROFILE: root,
  PATH: bin + path.delimiter + process.env.PATH,
  BENCHRELAY_TEST_URL: '1'
};
const delay = ms => new Promise(r => setTimeout(r, ms));
const children = [];
function spawnChild(file, args) {
  const p = spawn(process.execPath, [file, ...args], { env });
  p.out = '';
  p.closed = false;
  p.stdout.on('data', b => { p.out += b.toString(); });
  p.stderr.on('data', b => { p.out += b.toString(); });
  p.on('close', () => { p.closed = true; });
  children.push(p);
  return p;
}
async function until(fn, label) {
  for (let i = 0; i < 400; i++) {
    if (await fn()) return;
    await delay(25);
  }
  throw Error('timeout: ' + label);
}

class El {
  constructor() {
    this.children = [];
    this.value = '';
    this.disabled = false;
    this.hidden = false;
    this.textContent = '';
    this.className = '';
    this.options = [];
    this.classList = { toggle() {} };
  }
  append(...items) { this.children.push(...items); }
  replaceChildren(...items) { this.children = items; this.options = []; this.value = ''; }
  add(opt) { this.children.push(opt); this.options.push(opt); if (!this.value) this.value = opt.value; }
}

try {
  // Part 1: Launch app.mjs + two concurrent session.mjs instances
  const app = spawnChild('app.mjs', []);
  const one = spawnChild('session.mjs', ['COM42', '1500000', hubExe, '11111111111111111111111111111111', 'direct']);
  const two = spawnChild('session.mjs', ['COM43', '115200', hubExe, '22222222222222222222222222222222', 'bookmark']);

  await until(() => app.out.includes('http://') && one.out.includes('DEVICE_READY') && two.out.includes('DEVICE_READY'), 'startup');
  const url = app.out.trim();
  const token = new URL(url).searchParams.get('key');
  const headers = { 'X-BenchRelay-Token': token, 'Content-Type': 'application/json' };

  // Verify HTML + CSP + /api/status + /api/sessions
  const page = await fetch(url);
  assert.equal(page.status, 200);
  const html = await page.text();
  assert(html.includes('BENCHRELAY LINK'));

  const status = await (await fetch(new URL('/api/status', url), { headers })).json();
  assert.deepEqual(status.devices, ['COM42', 'COM43']);
  assert.equal(status.hub, hubExe);
  assert.equal(status.moba, mobaExe);
  assert(Array.isArray(status.deviceDetails) && status.deviceDetails.length === 2);

  const sessionsRes = await (await fetch(new URL('/api/sessions', url), { headers })).json();
  assert.equal(sessionsRes.sessions.length, 2);
  assert.equal(sessionsRes.sessions[0].com, 'COM42');
  assert.equal(sessionsRes.sessions[0].baud, 1500000);
  assert.equal(sessionsRes.sessions[1].com, 'COM43');

  // Part 2: Simulated UI interactions (permissions, fast revoke without false disconnect note, history, custom baud)
  const ids = [
    'com', 'baud', 'baud-custom', 'baud-custom-wrap', 'status', 'open', 'hub', 'moba',
    'launchmode', 'bookmark', 'bookmark-options', 'bookmark-command', 'cancel-pending',
    'save', 'history-list', 'quick-history-list', 'history-editor', 'edit-com', 'edit-baud',
    'edit-mode', 'edit-bookmark', 'edit-bookmark-wrap', 'edit-save', 'edit-cancel',
    'connection-state', 'permission-status', 'perm-readonly', 'perm-readwrite',
    'default-mode', 'save-default', 'watchers-tag', 'port-count-tag', 'sessions-list',
    'nav-sessions-count', 'nav-history-count', 'pending-banner',
    'ai-enabled', 'ai-base-url', 'ai-model', 'ai-api-key', 'ai-key-hint', 'ai-state-tag',
    'ai-save', 'ai-test', 'ai-clear-key', 'ai-test-result',
    'ssh-alias', 'ssh-target', 'ssh-port', 'ssh-cwd', 'ssh-ytmux', 'ssh-launchmode',
    'ssh-bookmark', 'ssh-bookmark-options', 'ssh-bookmark-command', 'copy-ssh-bookmark-cmd',
    'ssh-cancel-pending', 'copy-ssh-inline', 'ssh-state-tag', 'open-ssh', 'ssh-sessions-list',
    'quick-ssh-history-list', 'ssh-history-list', 'ssh-history-editor',
    'edit-ssh-alias', 'edit-ssh-target', 'edit-ssh-port', 'edit-ssh-cwd',
    'edit-ssh-mode', 'edit-ssh-bookmark', 'edit-ssh-bookmark-wrap', 'edit-ssh-ytmux',
    'edit-ssh-save', 'edit-ssh-cancel', 'hist-tab-serial', 'hist-tab-telnet', 'hist-tab-ssh',
    'serial-history-panel', 'telnet-history-panel', 'ssh-history-panel', 'goto-ssh-history-quick',
    'telnet-host', 'telnet-port', 'telnet-alias', 'telnet-launchmode', 'telnet-bookmark',
    'telnet-bookmark-options', 'telnet-bookmark-warn', 'telnet-bookmark-command',
    'copy-telnet-bookmark-cmd', 'telnet-cancel-pending', 'open-telnet', 'telnet-sessions-list',
    'quick-telnet-history-list', 'telnet-history-list', 'telnet-history-editor',
    'edit-telnet-alias', 'edit-telnet-host', 'edit-telnet-port', 'edit-telnet-mode',
    'edit-telnet-bookmark', 'edit-telnet-bookmark-wrap', 'edit-telnet-save', 'edit-telnet-cancel',
    'goto-telnet-history-quick'
  ];
  const els = Object.fromEntries(ids.map(id => [id, new El()]));
  els.baud.value = '1500000';
  els.launchmode.value = 'direct';
  let answer = false;
  let prompts = 0;
  const doc = {
    getElementById: id => els[id],
    createElement: () => new El(),
    querySelectorAll: () => [],
    documentElement: { setAttribute() {}, getAttribute: () => 'light' }
  };
  const ctx = vm.createContext({
    document: doc,
    Option: class { constructor(text, value) { this.text = text; this.value = value; } },
    fetch: (u, o) => fetch(new URL(u, url), o),
    setInterval: () => 0,
    setTimeout: f => setTimeout(f, 1),
    clearTimeout: () => {},
    confirm: () => { prompts++; return answer; },
    console
  });
  vm.runInContext(html.match(/<script>([\s\S]*?)<\/script>/)[1], ctx);

  await until(() => els['permission-status'].textContent.includes('只读'), 'initial permission UI');
  await els['perm-readwrite'].onclick();
  assert.equal(prompts, 1);
  assert(els['permission-status'].textContent.includes('只读'), 'cancel kept readonly');

  answer = true;
  await els['perm-readwrite'].onclick();
  assert(els['permission-status'].textContent.includes('读写'), 'grant enabled readwrite');

  // Verify fast revoke does NOT emit "Bridge disconnected or could not open the port"
  const outBeforeRevoke = one.out.length;
  one.stdin.write(Buffer.from([7])); // Ctrl+G
  await until(() => one.out.slice(outBeforeRevoke).includes('read-only enabled'), 'Ctrl+G revoke');
  await until(async () => {
    await vm.runInContext('refreshPermission()', ctx);
    return !els['perm-readwrite'].disabled;
  }, 'fast 50ms bridge refresh after revoke');
  assert(!one.out.slice(outBeforeRevoke).includes('Bridge disconnected or could not open the port'), 'no false alarm on revoke');

  // Verify open connection with custom baud 1500000 & history persistence
  await els.open.onclick();
  const hist = await (await fetch(new URL('/api/history', url), { headers })).json();
  assert.equal(hist.history.length, 1);
  assert.equal(hist.history[0].baud, 1500000);

  // Verify stopping COM43 via /api/session/stop
  const stopRes = await fetch(new URL('/api/session/stop', url), {
    method: 'POST',
    headers,
    body: JSON.stringify({ com: 'COM43', launchId: '22222222222222222222222222222222' })
  });
  assert.equal(stopRes.status, 200);
  await until(() => two.closed, 'COM43 cleanly stopped via UI API');

  // Verify device alias persistence
  const aliasRes = await fetch(new URL('/api/aliases', url), {
    method: 'POST',
    headers,
    body: JSON.stringify({ com: 'COM42', alias: '主路由 U-Boot' })
  });
  assert.equal(aliasRes.status, 200);
  const statusAlias = await (await fetch(new URL('/api/status', url), { headers })).json();
  assert.equal(statusAlias.aliases.COM42, '主路由 U-Boot');
  assert.equal(statusAlias.deviceDetails.find(d => d.port === 'COM42')?.alias, '主路由 U-Boot');

  // Verify AI command-line hint + inline test UI + cross-session history + Right-Arrow acceptance
  let lastAiPrompt = '';
  const mockAiServer = http.createServer(async (req, res) => {
    let body = '';
    for await (const c of req) body += c;
    const parsed = JSON.parse(body || '{}');
    const prompt = parsed.messages?.[parsed.messages.length - 1]?.content || '';
    lastAiPrompt = prompt;
    const reply = prompt.includes('logread -')
      ? 'f'
      : prompt.includes('Current half-typed command line: cat /etc/config/net')
        ? 'work'
        : prompt.includes('dmes')
          ? 'g | tail -n 50'
          : '';
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { content: reply } }] }));
  });
  await new Promise(resolve => mockAiServer.listen(0, '127.0.0.1', resolve));
  const aiUrl = `http://127.0.0.1:${mockAiServer.address().port}/v1`;
  try {
    // Verify UI #ai-test updates inline #ai-test-result cleanly
    els['ai-base-url'].value = aiUrl;
    els['ai-model'].value = 'test-model';
    els['ai-api-key'].value = 'sk-test';
    await els['ai-test'].onclick();
    assert(els['ai-test-result'].textContent.includes('模型连通成功'), 'inline AI test result shown inside card');
    assert(els['ai-test-result'].className.includes('ok'), 'inline AI test result has ok style');

    els['ai-enabled'].checked = true;
    await els['ai-save'].onclick();
    assert(els['ai-state-tag'].textContent.includes('已启用'), 'AI toggle state updated');

    // Type 'dmes' -> local dictionary suggests 'g | tail -n 50'; accept with Ctrl+F (\x06)
    const ghostStart = one.out.length;
    one.stdin.write('dmes');
    await until(() => one.out.slice(ghostStart).includes('\x1b[90mg | tail -n 50'), 'ghost text ANSI grey rendered');
    one.stdin.write(Buffer.from([6])); // Ctrl+F accepts suffix without auto-Enter
    await until(() => {
      const seg = one.out.slice(ghostStart).split('\x1b[K');
      return seg.length > 1 && seg[seg.length - 1].includes('g | tail -n 50');
    }, 'Ctrl+F accepted ghost completion');
    const afterAccept = one.out.slice(ghostStart).split('\x1b[K').pop();
    assert(!afterAccept.includes('\r'), 'Ctrl+F completion must NOT auto-submit Enter');
    one.stdin.write('\r');
    const comCfg = JSON.parse(await fs.readFile(path.join(cfg, 'sessions', 'COM42.json'), 'utf8'));
    assert(Number.isInteger(comCfg.noticePort) && comCfg.noticePort > 0, 'COM session exposes noticePort for local banners');

    // Type piped command prefix 'logread | gr' -> local piped dictionary suggests 'ep -i '
    const pipeStart = one.out.length;
    one.stdin.write('logread | gr');
    await until(() => one.out.slice(pipeStart).includes('\x1b[90mep -i '), 'piped command completion rendered');
    one.stdin.write(Buffer.from([3])); // Ctrl+C clear line

    // Verify built-in iwpriv knowledge & partial-fragment / multi-interface matching
    const iwLocalStart = one.out.length;
    one.stdin.write('iwpriv ra0 show dr');
    await until(() => one.out.slice(iwLocalStart).includes('\x1b[90miverinfo'), 'iwpriv local command completion rendered');
    one.stdin.write(Buffer.from([3]));
    const iwIfaceStart = one.out.length;
    one.stdin.write('iwpriv rax0 set Assoc');
    await until(() => one.out.slice(iwIfaceStart).includes('\x1b[90mReqRssiThres=-75'), 'iwpriv interface-generalized fragment completion rendered');
    await until(() => lastAiPrompt.includes('Matching reference commands:') && lastAiPrompt.includes('AssocReqRssiThres=-75'), 'LLM prompt receives matched iwpriv reference catalog');
    one.stdin.write(Buffer.from([3]));

    // Run a custom command and ensure it persists to cmd-history.json for future sessions
    one.stdin.write('mycustomdiag --verbose\r');
    const cmdHistPath = path.join(cfg, 'cmd-history.json');
    await until(async () => {
      try {
        const list = JSON.parse(await fs.readFile(cmdHistPath, 'utf8'));
        return list.some(x => x.cmd === 'mycustomdiag --verbose');
      } catch { return false; }
    }, 'typed command persisted to cmd-history.json');

    // Verify same-port handover on COM42 still remembers persisted command history across sessions
    const replacement = spawnChild('session.mjs', ['COM42', '115200', hubExe, '44444444444444444444444444444444']);
    await until(() => one.closed && replacement.out.includes('DEVICE_READY'), 'same-port handover');
    const replGhostStart = replacement.out.length;
    replacement.stdin.write('mycu');
    await until(() => replacement.out.slice(replGhostStart).includes('\x1b[90mstomdiag --verbose'), 'new session recalls persisted history command');
    await until(() => lastAiPrompt.includes('mycustomdiag --verbose'), 'LLM prompt receives persisted history context');
    replacement.stdin.end(Buffer.from([29]));
    await until(() => replacement.closed, 'replacement closed cleanly');

    // Verify isolated SSH / Ytmux session (ssh-cmd-history.json separated from serial cmd-history.json)
    await fs.writeFile(path.join(mockSrc, 'mockssh.go'), `package main
import (
  "fmt"
  "os"
)
func main() {
  fmt.Print("yangyi@soft_app:~$ ")
  buf := make([]byte, 256)
  for {
    n, err := os.Stdin.Read(buf)
    if n > 0 {
      for _, b := range buf[:n] {
        if b == '\\r' || b == '\\n' {
          fmt.Print("\\r\\nyangyi@soft_app:~$ ")
        } else if b == '\\t' {
          fmt.Print("etc/config/")
        } else {
          os.Stdout.Write([]byte{b})
        }
      }
    }
    if err != nil { break }
  }
}
`);
    const mockSshExe = path.join(bin, 'mock-ssh.exe');
    execFileSync(go, ['build', '-o', mockSshExe, path.join(mockSrc, 'mockssh.go')], { stdio: 'inherit' });
    const sshProc = spawnChild('ssh-session.mjs', ['ssh_test1', 'yangyi@192.168.3.16', '22', '1', '', 'direct', mockSshExe, '55555555555555555555555555555555', 'direct']);
    await until(() => sshProc.out.includes('Ytmux open') && sshProc.out.trimEnd().endsWith('yangyi@soft_app:~$'), 'SSH mock session prompt rendered & auto-sent Ytmux open');

    const sshGhostStart = sshProc.out.length;
    sshProc.stdin.write('Ytmux p');
    await until(() => sshProc.out.slice(sshGhostStart).includes('\x1b[90manes'), 'SSH/Ytmux completion rendered');
    sshProc.stdin.write(Buffer.from([6])); // Ctrl+F accepts
    await until(() => sshProc.out.slice(sshGhostStart).split('\x1b[K').pop().includes('anes'), 'SSH Ctrl+F accepted completion');
    const beforeEnterSsh = sshProc.out.length;
    sshProc.stdin.write('\r');
    await until(() => sshProc.out.slice(beforeEnterSsh).includes('yangyi@soft_app:~$'), 'SSH prompt ready after Enter');

    // Verify ssh-relay.mjs skill helper: red-line block + allowed firmware build command + local noticePort banner
    const sshSkillScript = 'C:/Users/Administrator/.agents/skills/ssh-relay/scripts/ssh-relay.mjs';
    assert.throws(() => {
      execFileSync(process.execPath, [sshSkillScript, 'check', '--cmd', 'sudo apt-get update'], { stdio: 'pipe' });
    }, 'ssh-relay red-line blocks sudo/apt');
    assert.throws(() => {
      execFileSync(process.execPath, [sshSkillScript, 'check', '--cmd', 'echo bad > /etc/hosts'], { stdio: 'pipe' });
    }, 'ssh-relay red-line blocks /etc/ writes');
    assert.throws(() => {
      execFileSync(process.execPath, [sshSkillScript, 'check', '--cmd', 'git diff > /tmp/fix.diff'], { stdio: 'pipe' });
    }, 'ssh-relay red-line blocks writing diffs to /tmp');
    assert.throws(() => {
      execFileSync(process.execPath, [sshSkillScript, 'check', '--cmd', 'make V=s | tee /tmp/build.log'], { stdio: 'pipe' });
    }, 'ssh-relay red-line blocks writing logs to /tmp');
    assert.throws(() => {
      execFileSync(process.execPath, [sshSkillScript, 'check', '--cmd', 'TMPDIR=/tmp make'], { stdio: 'pipe' });
    }, 'ssh-relay red-line blocks TMPDIR=/tmp');
    execFileSync(process.execPath, [sshSkillScript, 'check', '--cmd', 'mkdir -p ~/misc && git diff > ~/misc/fix.diff'], { stdio: 'pipe' });
    execFileSync(process.execPath, [sshSkillScript, 'check', '--cmd', 'make package/wmapd/compile V=s -j8'], { stdio: 'pipe' });

    const beforeNoticeOut = sshProc.out.length;
    const sshWriteOut = execFileSync(
      process.execPath,
      [sshSkillScript, 'write', '--id', 'ssh_test1', '--agent', 'WinE2E', '--delay', '0', '--cmd', 'make package/wmapd/compile'],
      { env: { ...process.env, LOCALAPPDATA: local }, encoding: 'utf8' }
    );
    assert(sshWriteOut.includes('make package/wmapd/compile'), 'ssh-relay write returns compact echoed command');
    await until(() => sshProc.out.slice(beforeNoticeOut).includes('WRITE START') && sshProc.out.slice(beforeNoticeOut).includes('[WinE2E]'), 'ssh-relay sends local ANSI WRITE START banner via noticePort');

    // Verify relay.mjs & ssh-relay.mjs model symbol badges (He, H, Ne, C, CL, DS) & placeholder guard
    const relayScript = 'C:/Users/Administrator/.agents/skills/benchrelay/scripts/relay.mjs';
    const { formatAgent: fmtSerial } = await import(new URL('file:///' + relayScript).href);
    const { formatAgent: fmtSsh } = await import(new URL('file:///' + sshSkillScript).href);
    for (const fmt of [fmtSerial, fmtSsh]) {
      const he = fmt('Gemini 4 Helium');
      const h = fmt('Gemini 4 Hydrogen');
      const ne = fmt('Gemini Neon');
      const c = fmt('Gemini Carbon');
      const op = fmt('Claude Opus 4.6');
      const so = fmt('Claude Sonnet 4.6');
      const glm = fmt('glm-5.3-flash');
      const ds = fmt('deepseek-flash');
      assert(he.includes(' He ') && he.includes('[Gemini 4 Helium]') && he.includes('217;119;6'), 'Helium renders He symbol + gold badge');
      assert(h.includes(' H ') && h.includes('[Gemini 4 Hydrogen]') && h.includes('26;115;232'), 'Hydrogen renders H symbol + blue badge');
      assert(ne.includes(' Ne ') && ne.includes('[Gemini Neon]') && ne.includes('219;39;119'), 'Neon renders Ne symbol + magenta badge');
      assert(c.includes(' C ') && c.includes('[Gemini Carbon]') && c.includes('13;148;136'), 'Carbon renders C symbol + teal badge');
      assert(op.includes(' Op ') && op.includes('[Claude Opus 4.6]') && op.includes('217;119;87'), 'Claude Opus renders Op symbol + Claude orange badge');
      assert(so.includes(' So ') && so.includes('[Claude Sonnet 4.6]') && so.includes('217;119;87'), 'Claude Sonnet renders So symbol + Claude orange badge');
      assert(glm.includes(' GLM ') && glm.includes('[glm-5.3-flash]') && glm.includes('22;163;74'), 'GLM renders GLM symbol + distinct green badge');
      assert(ds.includes(' DS ') && ds.includes('[deepseek-flash]') && ds.includes('77;107;254'), 'DeepSeek renders DS symbol + DeepSeek blue badge');
      assert(fmt('He').includes('[Gemini 4 Helium]') && fmt('opus').includes('[Claude Opus]') && fmt('sonnet').includes('[Claude Sonnet]') && fmt('glm').includes('[glm-5.3-flash]') && fmt('ds').includes('[deepseek-flash]'), 'shorthand aliases resolve to full model names');
    }
    assert.throws(() => {
      execFileSync(process.execPath, [relayScript, 'write', '--com', 'COM42', '--agent', '<ACTUAL_MODEL>', '--cmd', 'uname -a'], { env: { ...process.env, LOCALAPPDATA: local }, stdio: 'pipe' });
    }, 'relay.mjs rejects unreplaced <ACTUAL_MODEL> placeholder');
    assert.throws(() => {
      execFileSync(process.execPath, [sshSkillScript, 'write', '--id', 'ssh_test1', '--agent', '<ACTUAL_MODEL>', '--cmd', 'git status'], { env: { ...process.env, LOCALAPPDATA: local }, stdio: 'pipe' });
    }, 'ssh-relay.mjs rejects unreplaced <ACTUAL_MODEL> placeholder');

    // Ensure serial-only command does NOT pollute SSH hints, and SSH command persists to ssh-cmd-history.json only
    const sshNegStart = sshProc.out.length;
    sshProc.stdin.write('mycu');
    await delay(150);
    assert(!sshProc.out.slice(sshNegStart).includes('stomdiag'), 'SSH session must NOT suggest serial-only history');
    sshProc.stdin.write(Buffer.from([3])); // Ctrl+C
    sshProc.stdin.write('git log --oneline -n 10\r');
    const sshHistPath = path.join(cfg, 'ssh-cmd-history.json');
    await until(async () => {
      try {
        const list = JSON.parse(await fs.readFile(sshHistPath, 'utf8'));
        return list.some(x => x.cmd === 'git log --oneline -n 10');
      } catch { return false; }
    }, 'SSH command persisted to ssh-cmd-history.json');
    const serialHistList = JSON.parse(await fs.readFile(cmdHistPath, 'utf8'));
    assert(!serialHistList.some(x => x.cmd === 'git log --oneline -n 10'), 'serial cmd-history.json must NOT contain SSH command');

    // Verify half-typed Tab completion screen-sync + dynamic LLM adaptation & segmented pipe matching
    sshProc.stdin.write(Buffer.from([3])); // Ctrl+C fresh prompt
    await delay(40);
    const tabStart = sshProc.out.length;
    sshProc.stdin.write('cat /\tnet');
    await until(() => sshProc.out.slice(tabStart).includes('\x1b[90mwork'), 'Tab-completed half-typed command adjusted by LLM');
    sshProc.stdin.write(Buffer.from([3])); // Ctrl+C
    await delay(40);
    const pipeSegStart = sshProc.out.length;
    sshProc.stdin.write('cat /etc/config/network | ta');
    await until(() => sshProc.out.slice(pipeSegStart).includes('\x1b[90mil -n 50'), 'segmented pipe filter adjusts half-typed command');

    sshProc.stdin.end(Buffer.from([29]));
    await until(() => sshProc.closed, 'SSH session closed cleanly');

    // Verify SSH bookmark mode + ssh-history.json + inline command API
    await fs.writeFile(path.join(bin, 'ssh.exe'), 'mock', 'utf8').catch(() => {});
    const sshCmdRes = await (await fetch(new URL('/api/ssh/command', url), {
      method: 'POST',
      headers,
      body: JSON.stringify({ target: 'yangyi@192.168.3.16', port: 22, useYtmux: true, cwd: '/home2/yangyi' })
    })).json();
    assert(sshCmdRes.ok && sshCmdRes.command.includes('ssh-session.mjs'), 'inline SSH terminal command generated');

    const sshOpenBm = await (await fetch(new URL('/api/ssh/open', url), {
      method: 'POST',
      headers,
      body: JSON.stringify({
        alias: '3.16 构建机',
        target: 'yangyi@192.168.3.16',
        port: 22,
        useYtmux: true,
        cwd: '/home2/yangyi',
        mode: 'bookmark',
        bookmark: 'BenchRelay Link'
      })
    })).json();
    assert.equal(sshOpenBm.ok, true);
    assert.equal(sshOpenBm.session.mode, 'bookmark');

    const sshHistApi = await (await fetch(new URL('/api/ssh/history', url), { headers })).json();
    assert.equal(sshHistApi.history.length, 1);
    assert.equal(sshHistApi.history[0].alias, '3.16 构建机');
    assert.equal(sshHistApi.history[0].mode, 'bookmark');

    await fetch(new URL('/api/bookmark-cancel', url), { method: 'POST', headers, body: '{}' });

    // Verify Telnet bridge: RFC IAC negotiation, readonly default + Ctrl+G toggle, Ctrl+F hints, relay.mjs --telnet, UI/API history
    const telnetServer = net.createServer(sock => {
      sock.on('error', () => {});
      // Send WILL ECHO, WILL SGA, DO TTYPE, DO NAWS, SB TTYPE SEND SE, then router prompt
      sock.write(Buffer.from([
        255, 251, 1, 255, 251, 3, 255, 253, 24, 255, 253, 31,
        255, 250, 24, 1, 255, 240
      ]));
      sock.write('root@MeshLink:~# ');
      let line = '';
      sock.on('data', chunk => {
        for (let i = 0; i < chunk.length; i++) {
          const b = chunk[i];
          if (b === 255) { // Skip incoming IAC responses in mock
            if (i + 1 < chunk.length && (chunk[i + 1] === 251 || chunk[i + 1] === 252 || chunk[i + 1] === 253 || chunk[i + 1] === 254)) {
              i += 2;
            } else if (i + 1 < chunk.length && chunk[i + 1] === 250) {
              while (i + 1 < chunk.length && !(chunk[i] === 255 && chunk[i + 1] === 240)) i++;
              i++;
            }
            continue;
          }
          if (b === 13 || b === 10) {
            const cmd = line.trim();
            line = '';
            sock.write('\r\n');
            if (cmd === 'uname -a') sock.write('Linux MeshLink 5.4.194 aarch64\r\n');
            sock.write('root@MeshLink:~# ');
          } else if (b === 3) {
            line = '';
            sock.write('^C\r\nroot@MeshLink:~# ');
          } else if (b >= 32 && b <= 126) {
            line += String.fromCharCode(b);
            sock.write(Buffer.from([b]));
          }
        }
      });
    });
    await new Promise(resolve => telnetServer.listen(0, '127.0.0.1', resolve));
    const mockTelnetPort = telnetServer.address().port;
    try {
      const telnetProc = spawnChild('telnet-session.mjs', ['tn_test1', '127.0.0.1', String(mockTelnetPort), '66666666666666666666666666666666', 'direct']);
      await until(() => telnetProc.out.includes('root@MeshLink:~#'), 'Telnet connected & stripped IAC cleanly');
      assert(!telnetProc.out.includes('\xff'), 'Telnet output must not leak raw IAC bytes');

      // Readonly default blocks relay.mjs write --telnet
      await assert.rejects(
        () => promisify(execFile)(process.execPath, [relayScript, 'write', '--telnet', `127.0.0.1:${mockTelnetPort}`, '--agent', 'glm', '--delay', '0', '--cmd', 'uname -a'], {
          env: { ...process.env, LOCALAPPDATA: local }
        }),
        'Telnet session starts readonly and rejects write'
      );

      // Ctrl+F ghost completion works on Telnet using serial embedded dictionary
      const tnGhostStart = telnetProc.out.length;
      telnetProc.stdin.write('iwpriv ra0 show dr');
      await until(() => telnetProc.out.slice(tnGhostStart).includes('\x1b[90miverinfo'), 'Telnet inline ghost hint rendered');
      telnetProc.stdin.write(Buffer.from([6])); // Ctrl+F accepts
      await until(() => telnetProc.out.slice(tnGhostStart).split('\x1b[K').pop().includes('iverinfo'), 'Telnet Ctrl+F accepted completion');
      telnetProc.stdin.write(Buffer.from([3])); // Ctrl+C
      await until(() => telnetProc.out.slice(tnGhostStart).includes('^C'), 'Telnet prompt cleared after Ctrl+C');

      // Unlock via /api/telnet/permission -> readwrite, run relay.mjs write --telnet, then revoke via Ctrl+G
      const tnSessRes = await (await fetch(new URL('/api/sessions', url), { headers })).json();
      assert.equal(tnSessRes.telnetSessions.length, 1);
      assert.equal(tnSessRes.telnetSessions[0].mode, 'readonly');

      const tnPermRes = await (await fetch(new URL('/api/telnet/permission', url), {
        method: 'POST',
        headers,
        body: JSON.stringify({
          id: 'tn_test1',
          mode: 'readwrite',
          launchId: tnSessRes.telnetSessions[0].launchId,
          generation: tnSessRes.telnetSessions[0].generation
        })
      })).json();
      assert.equal(tnPermRes.mode, 'readwrite');

      const beforeTnNotice = telnetProc.out.length;
      const { stdout: tnWriteOut } = await promisify(execFile)(
        process.execPath,
        [relayScript, 'write', '--telnet', `127.0.0.1:${mockTelnetPort}`, '--agent', 'glm', '--delay', '0', '--cmd', 'uname -a'],
        { env: { ...process.env, LOCALAPPDATA: local }, encoding: 'utf8' }
      );
      assert(tnWriteOut.includes('Linux MeshLink 5.4.194'), 'relay.mjs --telnet executed command cleanly');
      await until(() => telnetProc.out.slice(beforeTnNotice).includes('WRITE START') && telnetProc.out.slice(beforeTnNotice).includes('[glm-5.3-flash]'), 'Telnet shows local GLM notice banner');

      const beforeRevokeTn = telnetProc.out.length;
      telnetProc.stdin.write(Buffer.from([7])); // Ctrl+G back to readonly
      await until(() => telnetProc.out.slice(beforeRevokeTn).includes('read-only enabled'), 'Telnet Ctrl+G revokes write cleanly');

      // Stop Telnet session via /api/telnet/stop
      const tnStopRes = await fetch(new URL('/api/telnet/stop', url), {
        method: 'POST',
        headers,
        body: JSON.stringify({ id: 'tn_test1', launchId: '66666666666666666666666666666666' })
      });
      assert.equal(tnStopRes.status, 200);
      await until(() => telnetProc.closed, 'Telnet session stopped cleanly via /api/telnet/stop');

      // Verify Telnet UI open + persistent common history + edit/delete
      els['telnet-host'].value = '192.168.30.1';
      els['telnet-port'].value = '23';
      els['telnet-alias'].value = '主路由 Telnet';
      els['telnet-launchmode'].value = 'direct';
      await els['open-telnet'].onclick();
      const tnHist = await (await fetch(new URL('/api/telnet/history', url), { headers })).json();
      assert.equal(tnHist.history.length, 1);
      assert.equal(tnHist.history[0].host, '192.168.30.1');
      assert.equal(tnHist.history[0].port, 23);
      assert.equal(tnHist.history[0].alias, '主路由 Telnet');

      const tnEditRes = await (await fetch(new URL('/api/telnet/history/edit', url), {
        method: 'POST',
        headers,
        body: JSON.stringify({ id: tnHist.history[0].id, alias: '测试路由器', host: '192.168.30.1', port: 2323, mode: 'direct', bookmark: '' })
      })).json();
      assert.equal(tnEditRes.ok, true);
      const tnHistAfter = await (await fetch(new URL('/api/telnet/history', url), { headers })).json();
      assert.equal(tnHistAfter.history[0].port, 2323);
    } finally {
      telnetServer.close();
    }
  } finally {
    mockAiServer.close();
  }

  // Wait: MCP section now needs an active COM42 session — test MCP on a fresh session before closing it
  // Verify MCP tools on a fresh COM42 session
  const mcpSession = spawnChild('session.mjs', ['COM42', '115200', hubExe, '44444444444444444444444444444444']);
  await until(() => mcpSession.out.includes('DEVICE_READY'), 'mcp test session started');
  const mcp = spawnChild('mcp.mjs', []);
  const mcpLines = [];
  let mcpBuf = '';
  mcp.stdout.on('data', chunk => {
    mcpBuf += chunk.toString();
    while (mcpBuf.includes('\n')) {
      const idx = mcpBuf.indexOf('\n');
      const line = mcpBuf.slice(0, idx).trim();
      mcpBuf = mcpBuf.slice(idx + 1);
      if (line) mcpLines.push(JSON.parse(line));
    }
  });
  const mcpRpc = (id, method, params = {}) => {
    mcp.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    return until(() => mcpLines.find(m => m.id === id), 'mcp rpc ' + method).then(() => mcpLines.find(m => m.id === id));
  };
  const initRes = await mcpRpc(1, 'initialize', { protocolVersion: '2024-11-05' });
  assert.equal(initRes.result.serverInfo.name, 'benchrelay-link-mcp');
  const toolsRes = await mcpRpc(2, 'tools/list');
  assert.equal(toolsRes.result.tools.length, 3);
  const listRes = await mcpRpc(3, 'tools/call', { name: 'list_serial_sessions', arguments: {} });
  const listJson = JSON.parse(listRes.result.content[0].text);
  assert.equal(listJson.sessions.length, 1);
  assert.equal(listJson.sessions[0].alias, '主路由 U-Boot');
  assert.equal(listJson.sessions[0].mode, 'readonly');

  const readRes = await mcpRpc(4, 'tools/call', { name: 'read_serial_output', arguments: { com: 'COM42' } });
  const readJson = JSON.parse(readRes.result.content[0].text);
  assert(readJson.text.includes('DEVICE_READY'), 'MCP reads in-memory serial output buffer');

  const blockedSend = await mcpRpc(5, 'tools/call', { name: 'send_serial_input', arguments: { com: 'COM42', text: 'uname -a', appendNewline: true } });
  assert.equal(blockedSend.result.isError, true, 'MCP write rejected in read-only mode');

  // Authorize readwrite via API, then verify MCP send_serial_input succeeds
  answer = true;
  await vm.runInContext('refreshPermission()', ctx);
  await els['perm-readwrite'].onclick();
  const okSend = await mcpRpc(6, 'tools/call', { name: 'send_serial_input', arguments: { com: 'COM42', text: 'MCP_HELLO', appendNewline: true } });
  assert(!okSend.result.isError, 'MCP write succeeds once authorized');
  await until(() => mcpSession.out.includes('MCP_HELLO'), 'MCP command echoed on serial bridge');
  mcp.stdin.end();
  await until(() => mcp.closed, 'MCP server exited cleanly on stdin close');

  mcpSession.stdin.end(Buffer.from([29]));
  await until(() => mcpSession.closed, 'mcp test session closed cleanly');

  // Verify theme persistence across random-port restarts
  const themeRes = await fetch(new URL('/api/preference', url), {
    method: 'POST',
    headers,
    body: JSON.stringify({ theme: 'dark' })
  });
  assert.equal(themeRes.status, 200);
  app.kill();
  await until(() => app.closed, 'first app stopped for theme persistence check');
  const app2 = spawnChild('app.mjs', []);
  await until(() => app2.out.includes('http://'), 'second app started');
  const url2 = app2.out.trim();
  const token2 = new URL(url2).searchParams.get('key');
  const html2 = await (await fetch(url2)).text();
  assert(html2.includes('data-theme="dark"'), 'dark theme injected directly on initial render');
  const status2 = await (await fetch(new URL('/api/status', url2), {
    headers: { 'X-BenchRelay-Token': token2 }
  })).json();
  assert.equal(status2.theme, 'dark', 'dark theme persisted in settings.json');

  // Part 2b: Verify tray preference, editable SSH/SCP target sites, circular orbs & WinSCP dual-pane SCP E2E
  const headers2 = { 'X-BenchRelay-Token': token2, 'Content-Type': 'application/json' };
  assert(html2.includes('view-overview') && html2.includes('orb-ssh') && html2.includes('orb-serial') && html2.includes('orb-telnet'), 'UI includes overview circular orb showcase');
  assert(html2.includes('.orb-grid {') && html2.includes('.orb-card {') && html2.includes('.orb-wrap {') && html2.includes('@keyframes orbCalmBreath'), 'UI contains complete overview card/orb grid CSS and calm breath animation');
  assert(!html2.includes('@keyframes orbPulse') && !html2.slice(html2.indexOf('.orb-pulse-ring'), html2.indexOf('.orb-btn')).includes('filter: blur('), 'no flashing blur/pulse inside orb ring');
  assert(html2.includes('hide-to-tray-btn') && html2.includes('view-ssh') && !html2.includes('scp-upload-btn') && html2.includes('runScpUploadItems') && html2.includes('runScpUploadOsFiles'), 'UI includes tray button and pure drag-drop WinSCP panes');

  // Verify closeToTray preference persistence
  const trayPrefRes = await (await fetch(new URL('/api/preference', url2), {
    method: 'POST',
    headers: headers2,
    body: JSON.stringify({ closeToTray: false })
  })).json();
  assert.equal(trayPrefRes.closeToTray, false);
  const stAfterPref = await (await fetch(new URL('/api/status', url2), { headers: headers2 })).json();
  assert.equal(stAfterPref.closeToTray, false);
  await fetch(new URL('/api/preference', url2), { method: 'POST', headers: headers2, body: JSON.stringify({ closeToTray: true }) });

  // Verify editable SSH & SCP site save/edit endpoints
  const siteCreateRes = await (await fetch(new URL('/api/ssh/site/save', url2), {
    method: 'POST',
    headers: headers2,
    body: JSON.stringify({
      alias: 'OpenWrt DUT',
      target: 'root@192.168.30.1',
      port: 22,
      cwd: '/tmp',
      identityFile: 'C:\\keys\\dut_ed25519',
      legacyScp: true,
      useYtmux: false,
      mode: 'direct'
    })
  })).json();
  assert.equal(siteCreateRes.ok, true);
  assert.equal(siteCreateRes.site.legacyScp, true);
  const savedSiteId = siteCreateRes.site.id;

  const siteEditRes = await (await fetch(new URL('/api/ssh/site/save', url2), {
    method: 'POST',
    headers: headers2,
    body: JSON.stringify({
      id: savedSiteId,
      alias: 'OpenWrt DUT Edited',
      target: 'root@192.168.30.1',
      port: 2222,
      cwd: '/etc/config',
      identityFile: 'C:\\keys\\dut_ed25519',
      legacyScp: false,
      useYtmux: true,
      mode: 'direct'
    })
  })).json();
  assert.equal(siteEditRes.ok, true);
  assert.equal(siteEditRes.site.id, savedSiteId);
  assert.equal(siteEditRes.site.port, 2222);
  assert.equal(siteEditRes.site.alias, 'OpenWrt DUT Edited');

  // Verify local filesystem drives, dir listing & mkdir
  const drivesRes = await (await fetch(new URL('/api/fs/drives', url2), { headers: headers2 })).json();
  assert(Array.isArray(drivesRes.drives) && drivesRes.drives.length >= 1, 'lists Windows drives');

  const localWorkspace = path.join(root, 'scp-local-test');
  await fs.mkdir(localWorkspace, { recursive: true });
  const uploadSampleFile = path.join(localWorkspace, 'firmware.bin');
  await fs.writeFile(uploadSampleFile, 'MOCK_FIRMWARE_PAYLOAD_123', 'utf8');

  const mkLocalRes = await (await fetch(new URL('/api/fs/mkdir', url2), {
    method: 'POST',
    headers: headers2,
    body: JSON.stringify({ path: localWorkspace, name: 'sub-configs' })
  })).json();
  assert.equal(mkLocalRes.ok, true);

  const listLocalRes = await (await fetch(new URL('/api/fs/list', url2), {
    method: 'POST',
    headers: headers2,
    body: JSON.stringify({ path: localWorkspace })
  })).json();
  assert.equal(listLocalRes.items[0].name, 'sub-configs');
  assert.equal(listLocalRes.items[0].kind, 'dir');
  assert(listLocalRes.items.some(x => x.name === 'firmware.bin' && x.size === 25), 'lists uploaded sample file');

  // Verify mock ssh.exe receives OpenWrt Dropbear rsa hostkey + KEX options
  await fs.writeFile(path.join(mockSrc, 'mock_openssh.go'), `package main
import (
  "fmt"
  "os"
  "strings"
)
func main() {
  args := strings.Join(os.Args[1:], " ")
  if !strings.Contains(args, "HostKeyAlgorithms=+ssh-rsa") || !strings.Contains(args, "StrictHostKeyChecking=no") {
    fmt.Fprintln(os.Stderr, "missing ssh-rsa compatibility options")
    os.Exit(2)
  }
  if strings.Contains(args, "mkdir -p") {
    os.Exit(0)
  }
  if strings.Contains(args, "head -c 131072") {
    fmt.Print("18\\nconfig interface\\n")
    os.Exit(0)
  }
  if strings.Contains(args, "ls -la") {
    fmt.Println("/home2/yangyi")
    fmt.Println("total 12")
    fmt.Println("drwxr-xr-x 2 yangyi yangyi 4096 2026-12-28 10:00 openwrt sdk")
    fmt.Println("-rw-r--r-- 1 yangyi yangyi 1024 Dec 28 10:05 network.conf")
    fmt.Println("lrwxrwxrwx 1 yangyi yangyi 11 Dec 28 10:06 latest -> network.conf")
    os.Exit(0)
  }
}
`);
  await fs.writeFile(path.join(mockSrc, 'mock_scp.go'), `package main
import (
  "fmt"
  "os"
  "path/filepath"
  "strings"
)
func main() {
  hasLegacyO := false
  for _, a := range os.Args[1:] {
    if a == "-O" { hasLegacyO = true }
  }
  joined := strings.Join(os.Args[1:], " ")
  if !hasLegacyO {
    fmt.Fprintln(os.Stderr, "scp: subsystem request failed on channel 0")
    os.Exit(1)
  }
  // If download (remote -> localWorkspace), create a downloaded file to verify end-to-end
  last := os.Args[len(os.Args)-1]
  if !strings.Contains(last, "@") && strings.Contains(joined, "network.conf") {
    _ = os.WriteFile(filepath.Join(last, "network.conf"), []byte("downloaded_ok"), 0600)
  }
  os.Exit(0)
}
`);
  await fs.unlink(path.join(bin, 'ssh.exe')).catch(() => {});
  execFileSync(go, ['build', '-o', path.join(bin, 'ssh.exe'), path.join(mockSrc, 'mock_openssh.go')], { stdio: 'inherit' });
  execFileSync(go, ['build', '-o', path.join(bin, 'scp.exe'), path.join(mockSrc, 'mock_scp.go')], { stdio: 'inherit' });

  // Force app.mjs findSsh / findScp to resolve bin/ssh.exe & bin/scp.exe? Wait: app.mjs checks System32 / Program Files before PATH!
  // Let's directly verify scp.mjs + remote listing + -O fallback cleanly using bin/ssh.exe & bin/scp.exe:
  const scpMod = await import(new URL('file:///' + path.resolve('scp.mjs').replaceAll('\\', '/')).href);
  const remoteList = await scpMod.listRemoteDir(path.join(bin, 'ssh.exe'), { target: 'yangyi@192.168.3.16', port: 22 }, '~');
  assert.equal(remoteList.path, '/home2/yangyi');
  assert.equal(remoteList.items.length, 3);
  assert.equal(remoteList.items[0].name, 'openwrt sdk');
  assert.equal(remoteList.items[0].kind, 'dir');
  assert.equal(remoteList.items[1].name, 'latest');
  assert.equal(remoteList.items[1].linkTarget, 'network.conf');
  assert.equal(remoteList.items[2].name, 'network.conf');

  const preview = await scpMod.readRemotePreview(path.join(bin, 'ssh.exe'), { target: 'yangyi@192.168.3.16', port: 22 }, '/home2/yangyi/network.conf');
  assert(preview.content.includes('config interface'));

  const upRes = await scpMod.transferScp({
    scpExe: path.join(bin, 'scp.exe'),
    site: { target: 'root@192.168.30.1', port: 22, legacyScp: false },
    direction: 'upload',
    remoteDir: '/tmp',
    items: [{ path: uploadSampleFile, kind: 'file' }]
  });
  assert.equal(upRes.ok, true);
  assert.equal(upRes.usedLegacyScp, true, 'SCP auto-falls back to -O when sftp subsystem is unavailable');

  const dlRes = await scpMod.transferScp({
    scpExe: path.join(bin, 'scp.exe'),
    site: { target: 'yangyi@192.168.3.16', port: 22, legacyScp: true },
    direction: 'download',
    localDir: localWorkspace,
    items: [{ path: '/home2/yangyi/network.conf', kind: 'file' }]
  });
  assert.equal(dlRes.ok, true);
  assert.equal(await fs.readFile(path.join(localWorkspace, 'network.conf'), 'utf8'), 'downloaded_ok');

  // Part 3: Verify built installer v1.0.3 (custom --dir, PerMonitorV2 manifest, --silent, --uninstall)
  const setupExe = path.resolve('dist', 'BenchRelay-Link-Setup.exe');
  const setupBytes = await fs.readFile(setupExe);
  assert(setupBytes.includes('PerMonitorV2,system'), 'Setup.exe embeds PerMonitorV2 DPI manifest');
  assert(setupBytes.includes('1.0.3.0'), 'Setup.exe embeds v1.0.3.0 manifest');
  const installEnv = {
    ...process.env,
    LOCALAPPDATA: local,
    APPDATA: roaming,
    USERPROFILE: root,
    BENCHRELAY_INSTALL_TEST: '1',
    BENCHRELAY_TEST_SUFFIX: 'WinE2E'
  };
  const customInstallDir = path.join(root, 'CustomApps', 'BenchRelayV2');
  execFileSync(setupExe, ['--silent', `--dir=${customInstallDir}`], { env: installEnv, stdio: 'inherit' });
  const installedExe = path.join(customInstallDir, 'BenchRelay-Link.exe');
  const installedIco = path.join(customInstallDir, 'benchrelay.ico');
  const shortcut = path.join(roaming, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'BenchRelay Link.lnk');
  assert((await fs.stat(installedExe)).isFile(), 'installed BenchRelay-Link.exe exists in custom dir');
  assert((await fs.stat(installedIco)).isFile(), 'installed benchrelay.ico exists in custom dir');
  assert((await fs.stat(shortcut)).isFile(), 'Start Menu shortcut BenchRelay Link.lnk exists');
  const appExeBytes = await fs.readFile(installedExe);
  assert(appExeBytes.includes('PerMonitorV2,system'), 'BenchRelay-Link.exe embeds PerMonitorV2 DPI manifest');
  assert(!appExeBytes.includes('%TSD-Header-'), 'BenchRelay-Link.exe has no DLP ciphertext');

  execFileSync(setupExe, ['--uninstall', '--silent'], { env: installEnv, stdio: 'inherit' });
  await assert.rejects(() => fs.stat(installedExe), 'uninstalled exe cleanly removed from custom dir');

  console.log('PASS: Windows E2E verification (coordinator, session, fast-revoke, /api/sessions, stop, custom baud, handover, installer & uninstaller)');
} finally {
  for (const p of children) if (!p.closed) p.kill();
  await delay(150);
  await fs.rm(root, { recursive: true, force: true }).catch(() => {});
}

process.env.NODE_ENV = 'development'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { buildSshArgs, resolveOpenSshExecutable } = require('../../app/server/session-openssh')
const { sessionType } = require('../../app/server/session')

test('Windows OpenSSH resolution prefers system and supports installed x86 directory', () => {
  const system = 'C:\\Windows\\System32\\OpenSSH\\ssh.exe'
  const installed = 'C:\\Program Files (x86)\\OpenSSH-Win64\\ssh.exe'
  const env = { SystemRoot: 'C:\\Windows', 'ProgramFiles(x86)': 'C:\\Program Files (x86)', PATH: 'C:\\evil;C:\\Users\\me\\AppData\\Local\\Microsoft\\WindowsApps' }
  const files = new Set([system, installed])
  const stat = file => {
    if (files.has(file)) return { isFile: () => true }
    const err = new Error('missing')
    err.code = 'ENOENT'
    throw err
  }
  const options = { platform: 'win32', env, stat }
  const bundled = 'D:\\Apps\\BenchRelay\\resources\\openssh\\ssh.exe'
  files.add(bundled)
  assert.equal(resolveOpenSshExecutable('ssh', { ...options, resourcesPath: 'D:\\Apps\\BenchRelay\\resources' }), bundled)
  assert.equal(resolveOpenSshExecutable('ssh', options), system)
  files.delete(system)
  assert.equal(resolveOpenSshExecutable('ssh', options), installed)
  assert.throws(() => resolveOpenSshExecutable('sftp', options), /sftp\.exe not found/)
  files.delete(installed)
  files.add('C:\\evil\\OpenSSH-Win64\\ssh.exe')
  env.ProgramFiles = 'C:\\evil'
  assert.throws(() => resolveOpenSshExecutable('ssh', options), /ssh\.exe not found/)
  assert.equal(resolveOpenSshExecutable('ssh', { platform: 'linux' }), 'ssh')
})

test('OpenSSH receives discrete validated arguments', () => {
  assert.deepEqual(buildSshArgs({ host: 'example.org', port: 2222, username: 'engineer', privateKeyPath: '/tmp/key with spaces' }),
    ['-tt', '-p', '2222', '-l', 'engineer', '-i', '/tmp/key with spaces', 'example.org'])
  assert.deepEqual(buildSshArgs({ host: 'example.org', port: 2222, username: 'engineer', sftpMode: true }), ['-P', '2222', '-o', 'User=engineer', 'example.org'])
  assert.deepEqual(buildSshArgs({ host: 'example.org', identityFiles: ['/tmp/key one', 'none'], identitiesOnly: true, useSshAgent: false }), ['-tt', '-p', '22', '-i', '/tmp/key one', '-o', 'IdentityFile=none', '-o', 'IdentitiesOnly=yes', '-o', 'IdentityAgent=none', 'example.org'])
  assert.deepEqual(buildSshArgs({ host: '[::1]' }), ['-tt', '-p', '22', '::1'])
  assert.equal(sessionType({ host: 'example.org', type: 'remote' }), 'ssh')
  for (const options of [
    { host: '-oProxyCommand=bad' },
    { host: 'example.org\ncommand' },
    { host: 'example.org', username: '-x' },
    { host: 'example.org', port: 65536 },
    { host: 'example.org', port: true },
    { host: 'example.org', port: '22x' },
    { host: 'example.org', proxyCommand: 'bad' },
    { host: 'example.org', connectionHoppings: [{}] },
    { host: 'example.org', privateKey: 'key' },
    { host: 'example.org', unsupportedInlineKey: true },
    { host: 'example.org', identityFiles: ['bad\npath'] },
    { host: 'example.org', agentForward: true }
  ]) assert.throws(() => buildSshArgs(options))
})

test('SSH and SFTP session entries launch system programs and propagate failures', { skip: process.platform === 'win32' }, async () => {
  const fs = require('node:fs')
  const os = require('node:os')
  const path = require('node:path')
  const { startSession } = require('../../app/server/session')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openssh-entry-'))
  const oldPath = process.env.PATH
  try {
    for (const name of ['ssh', 'sftp']) {
      fs.writeFileSync(path.join(dir, name), `#!/bin/sh\nprintf '${name}-entry\\n'\nexit 23\n`, { mode: 0o700 })
    }
    process.env.PATH = dir + path.delimiter + oldPath
    for (const sftpMode of [false, true]) {
      const session = await startSession({ uid: `entry-${sftpMode}`, type: 'ssh', host: 'example.test', sftpMode, password: 'must-not-be-passed' })
      const result = await new Promise((resolve, reject) => {
        let output = ''
        const timeout = setTimeout(() => { session.kill(); reject(new Error('session did not exit')) }, 5000)
        session.on('data', data => { output += data.toString() })
        session.on('exit', code => { clearTimeout(timeout); resolve({ code, output }) })
      })
      assert.equal(result.code, 23)
      assert.match(result.output, sftpMode ? /sftp-entry/ : /ssh-entry/)
      assert.doesNotMatch(result.output, /must-not-be-passed/)
      session.kill()
    }
  } finally {
    process.env.PATH = oldPath
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('unsupported legacy routes fail explicitly instead of falling back', async () => {
  const { startSession } = require('../../app/server/session')
  const { createHopProxy } = require('../../app/server/session-hop')
  await assert.rejects(startSession({ type: 'ssh', host: 'example.test' }, null, 'test'), /Interactive OpenSSH/)
  await assert.rejects(startSession({ type: 'ssh', host: 'example.test', proxy: 'http://localhost:80' }), /unavailable/)
  await assert.rejects(startSession({ type: 'ssh', host: 'example.test', sshTunnels: [{}] }), /unavailable/)
  await assert.rejects(createHopProxy({ connectionHoppings: [{ host: 'jump.test' }] }), /unavailable/)
})

test('legacy RSA host compatibility is explicit and local to the connection', () => {
  const { buildScpArgs } = require('../../app/server/session-openssh')
  const { buildSubsystemArgs } = require('../../app/server/openssh-sftp')
  const { buildListingSshArgs } = require('../../app/server/legacy-scp-protocol')
  const { InteractiveLegacyScpBrowser } = require('../../app/server/legacy-scp-interactive-browser')
  const { LegacyScpTransfer, buildTransferArgs } = require('../../app/server/legacy-scp-transfer')
  const base = { host: 'board.example', username: 'root', port: 22 }
  const opt = 'HostKeyAlgorithms=+ssh-rsa'
  const build = site => [
    buildSshArgs(site),
    buildSshArgs({ ...site, sftpMode: true }),
    buildScpArgs({ ...site, scpFiles: ['/tmp/br-fixture'], scpRemotePath: '/tmp' }, 'linux', () => ({ isFile: () => true, isSymbolicLink: () => false })),
    buildSubsystemArgs(site),
    buildSubsystemArgs(site, true),
    buildListingSshArgs(site, '/tmp'),
    buildTransferArgs(new LegacyScpTransfer(site).site, 'upload', '/tmp/br-fixture', '/tmp/br-fixture', 'ssh'),
    buildSshArgs(new InteractiveLegacyScpBrowser(site).site)
  ]
  for (const args of build({ ...base, allowLegacyRsaHostKey: true })) {
    assert.equal(args.filter(value => value === opt).length, 1)
    assert.equal(args[args.indexOf(opt) - 1], '-o')
    assert.equal(args.some(value => /PubkeyAcceptedAlgorithms|StrictHostKeyChecking=no/i.test(value)), false)
  }
  for (const value of [false, undefined, 'true', 1]) {
    for (const args of build({ ...base, allowLegacyRsaHostKey: value })) assert.equal(args.includes(opt), false)
  }
})

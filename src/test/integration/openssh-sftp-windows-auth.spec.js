const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { once } = require('node:events')
const { spawn, execFileSync } = require('node:child_process')
const { Server, utils } = require('@electerm/ssh2')
const { attachSftp } = require('./lib/ssh-test-server')
const { OpenSftp, buildSubsystemArgs, getSftpError } = require('../../app/server/openssh-sftp')
const { OpenSftpTransfer } = require('../../app/server/openssh-sftp-transfer')
const { parseSftpPrompt } = require('../../app/server/openssh-sftp-askpass')
const state = require('../../app/server/global-state')

test('interactive SFTP has bounded authentication and does not expose raw output', () => {
  const options = { host: '127.0.0.1', username: 'fixture' }
  const batch = buildSubsystemArgs(options)
  const auth = buildSubsystemArgs(options, true)
  assert.ok(batch.includes('BatchMode=yes') && batch.includes('StrictHostKeyChecking=yes'))
  assert.ok(auth.includes('BatchMode=no') && auth.includes('StrictHostKeyChecking=ask'))
  assert.ok(auth.includes('ClearAllForwardings=yes') && auth.includes('RequestTTY=no'))
  assert.equal(getSftpError(255, 'REMOTE HOST IDENTIFICATION HAS CHANGED\nHost key verification failed').code, 'SSH_HOST_CHANGED')
  assert.ok(!getSftpError(255, 'secret\nPermission denied (publickey,password).').message.includes('secret'))
  assert.deepEqual(parseSftpPrompt("test@127.0.0.1's password: "), { kind: 'password' })
  assert.deepEqual(parseSftpPrompt('Password: '), { kind: 'keyboard-interactive' })
  assert.equal(parseSftpPrompt('continue connecting (yes/no/[fingerprint])?'), undefined)
  assert.equal(parseSftpPrompt("other@127.0.0.1's password: ", options), undefined)
  assert.equal(parseSftpPrompt("fixture@elsewhere's password: ", options), undefined)
  assert.ok(auth.includes('ProxyJump=none') && auth.includes('ProxyCommand=none') && auth.includes('HostName=127.0.0.1'))
})

const vendor = path.resolve(__dirname, '../../../vendor/openssh-win64')
const executable = path.join(vendor, 'ssh.exe')
const helper = path.join(vendor, 'benchrelay-sftp-askpass.exe')
const skip = process.platform !== 'win32' || !fs.existsSync(executable) || !fs.existsSync(helper)

test('Windows OpenSSH SFTP prompts once per connection, retains key mode and blocks changed hosts', { skip, timeout: 30000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'br-sftp-'))
  const remote = path.join(dir, 'remote')
  fs.mkdirSync(remote)
  const payload = Buffer.from(Array.from({ length: 5500 }, (_, i) => i % 239))
  fs.writeFileSync(path.join(remote, 'hello.txt'), payload)
  const known = path.join(dir, 'known_hosts')
  fs.writeFileSync(known, '')
  const key = utils.generateKeyPairSync('ed25519')
  const secret = 'loopback-fixture-only'
  let attempts = 0
  let keyAccepted = false
  const clients = new Set()
  const server = new Server({ hostKeys: [key.private] }, client => {
    clients.add(client)
    client.on('close', () => clients.delete(client))
    client.on('error', () => {})
    client.on('authentication', ctx => {
      if (keyAccepted && ctx.method === 'publickey') return ctx.accept()
      if (ctx.method === 'password') {
        attempts++
        if (ctx.password === secret) return ctx.accept()
      }
      ctx.reject(keyAccepted ? ['publickey'] : ['password'])
    })
    client.on('ready', () => client.on('session', accept => accept().on('sftp', accept => attachSftp(accept(), remote))))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const port = server.address().port
  const ids = []
  const deps = {
    resolveExecutable: () => executable,
    spawnProcess (program, args, options) {
      assert.ok(!JSON.stringify(args).includes(secret))
      assert.ok(!JSON.stringify(options.env).includes(secret))
      const prepend = ['-F', 'NUL', '-o', 'GlobalKnownHostsFile=NUL', '-o', 'UserKnownHostsFile="' + known + '"', '-o', 'UpdateHostKeys=no']
      return spawn(program, [...prepend, ...args], options)
    }
  }
  const newSession = (id, onPrompt, identityFiles = ['none']) => {
    const terminalId = id + '-terminal'
    const initOptions = { host: '127.0.0.1', port, username: 'fixture', identitiesOnly: true, identityFiles, useSshAgent: false }
    ids.push(terminalId)
    state.setSession(terminalId, { initOptions })
    return new OpenSftp({ uid: id, terminalId, type: 'sftp' }, onPrompt, deps)
  }
  let session, denied, keySession
  try {
    const promptTypes = []
    let bad = true
    session = newSession('win-sftp-password', (id, prompt) => {
      promptTypes.push([prompt.kind, prompt.retry])
      assert.ok(!JSON.stringify(prompt).includes(secret))
      assert.equal(session.authReply('wrong-id', secret), false)
      if (prompt.kind === 'host-key') {
        assert.match(prompt.fingerprint, /^SHA256:/)
        assert.equal(session.authReply(id, 'no'), false)
        assert.equal(session.authReply(id, 'yes'), true)
      } else {
        assert.equal(session.authReply(id, bad ? 'wrong-fixture' : secret), true)
        bad = false
      }
    })
    await session.connect()
    assert.deepEqual(promptTypes, [['host-key', false], ['password', false], ['password', true]])
    assert.equal(attempts, 2)
    assert.equal(session.auth, null)
    assert.ok(fs.readFileSync(known, 'utf8').includes('ssh-ed25519'))
    for (let i = 0; i < 2; i++) assert.ok((await session.list('/')).some(e => e.name === 'hello.txt'))
    const download = path.join(dir, 'download')
    const transfer = params => new Promise(resolve => new OpenSftpTransfer({ ...params, sftp: session.sftp, id: 'fixture-transfer', ws: { s: resolve } }))
    assert.match((await transfer({ type: 'download', remotePath: '/hello.txt', localPath: download })).id, /transfer:end/)
    assert.deepEqual(fs.readFileSync(download), payload)
    assert.match((await transfer({ type: 'upload', remotePath: '/up.txt', localPath: download })).id, /transfer:end/)
    assert.deepEqual(fs.readFileSync(path.join(remote, 'up.txt')), payload)
    assert.equal(attempts, 2)
    session.kill()
    session = undefined

    keyAccepted = true
    const identity = path.join(dir, 'identity')
    fs.writeFileSync(identity, utils.generateKeyPairSync('ed25519').private)
    // OpenSSH intentionally rejects private keys with inherited ACLs.
    const self = execFileSync('whoami.exe', { encoding: 'utf8' }).trim()
    execFileSync('icacls.exe', [identity, '/inheritance:r', '/grant:r', self + ':F'])
    const keyPrompts = []
    keySession = newSession('win-sftp-key', (...args) => keyPrompts.push(args), [identity])
    await keySession.connect()
    assert.deepEqual(keyPrompts, [])
    assert.ok((await keySession.list('/')).some(e => e.name === 'hello.txt'))
    keySession.kill()
    keySession = undefined

    const changedKey = utils.generateKeyPairSync('ed25519')
    fs.writeFileSync(known, '[127.0.0.1]:' + port + ' ' + changedKey.public.trim() + '\n')
    const deniedPrompts = []
    denied = newSession('win-sftp-denied', (...args) => deniedPrompts.push(args))
    await assert.rejects(denied.connect(), { code: 'SSH_HOST_CHANGED' })
    assert.deepEqual(deniedPrompts, [])
  } finally {
    session?.kill()
    denied?.kill()
    keySession?.kill()
    for (const id of ids) state.removeSession(id)
    for (const client of clients) client.end()
    server.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

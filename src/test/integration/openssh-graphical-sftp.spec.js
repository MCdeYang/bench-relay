process.env.NODE_ENV = 'development'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { once } = require('node:events')
const { execFileSync, execFile } = require('node:child_process')
const { promisify } = require('node:util')
const exec = promisify(execFile)
const { Server, utils } = require('@electerm/ssh2')
const { attachSftp } = require('./lib/ssh-test-server')
const { OpenSftp, buildSubsystemArgs } = require('../../app/server/openssh-sftp')
const { OpenSftpTransfer } = require('../../app/server/openssh-sftp-transfer')
const state = require('../../app/server/global-state')

function transfer (options) {
  return new Promise(resolve => new OpenSftpTransfer({ ...options, id: 'test', ws: { s: resolve } }))
}

test('graphical OpenSSH SFTP lists and transfers via binary subsystem', { skip: process.platform === 'win32', timeout: 20000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openssh-graphical-'))
  const remote = path.join(dir, 'remote')
  fs.mkdirSync(remote)
  fs.mkdirSync(path.join(dir, 'bin'))
  const keyPath = path.join(dir, 'identity')
  execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', keyPath])
  const hostKey = utils.generateKeyPairSync('ed25519').private
  const server = new Server({ hostKeys: [hostKey] }, client => {
    client.on('error', () => {})
    client.on('authentication', ctx => ctx.method === 'publickey' ? ctx.accept() : ctx.reject(['publickey']))
    client.on('ready', () => client.on('session', accept => accept().on('sftp', accept => attachSftp(accept(), remote))))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const oldPath = process.env.PATH
  let session
  try {
    const port = server.address().port
    const known = (await exec('ssh-keyscan', ['-t', 'ed25519', '-p', String(port), '127.0.0.1'])).stdout
    fs.writeFileSync(path.join(dir, 'known_hosts'), known)
    fs.writeFileSync(path.join(dir, 'config'), `Host *\n UserKnownHostsFile ${dir}/known_hosts\n StrictHostKeyChecking yes\n`)
    fs.writeFileSync(path.join(dir, 'bin', 'ssh'), `#!/bin/sh\nexec /usr/bin/ssh -F '${dir}/config' "$@"\n`, { mode: 0o700 })
    process.env.PATH = path.join(dir, 'bin') + path.delimiter + oldPath
    const options = { host: '127.0.0.1', port, username: 'test', privateKeyPath: keyPath, password: 'not-passed' }
    const args = buildSubsystemArgs(options)
    assert.ok(args.includes('StrictHostKeyChecking=yes'))
    assert.ok(args.includes('BatchMode=yes'))
    assert.ok(!args.includes(options.password))
    state.setSession('graphical-terminal', { initOptions: options })
    session = new OpenSftp({ uid: 'graphical-files', terminalId: 'graphical-terminal', type: 'sftp' })
    await session.connect()
    const remoteName = 'test ;$(never-executed) 中文.txt'
    const payload = Buffer.from(Array.from({ length: 200000 }, (_, i) => i % 256))
    fs.writeFileSync(path.join(remote, remoteName), payload)
    assert.ok((await session.list('/')).some(f => f.name === remoteName))
    const local = path.join(dir, 'download.bin')
    let result = await transfer({ type: 'download', sftp: session.sftp, remotePath: '/' + remoteName, localPath: local })
    assert.match(result.id, /transfer:end/)
    assert.deepEqual(fs.readFileSync(local), payload)
    result = await transfer({ type: 'download', sftp: session.sftp, remotePath: '/' + remoteName, localPath: local })
    assert.match(result.id, /transfer:err/)
    assert.deepEqual(fs.readFileSync(local), payload)
    result = await transfer({ type: 'upload', sftp: session.sftp, remotePath: '/upload.bin', localPath: local })
    assert.match(result.id, /transfer:end/)
    assert.deepEqual(fs.readFileSync(path.join(remote, 'upload.bin')), payload)
    result = await transfer({ type: 'upload', sftp: session.sftp, remotePath: '/upload.bin', localPath: local })
    assert.match(result.id, /transfer:err/)
    assert.deepEqual(fs.readFileSync(path.join(remote, 'upload.bin')), payload)
    fs.writeFileSync(path.join(dir, 'known_hosts'), '')
    const denied = new OpenSftp({ uid: 'denied-files', terminalId: 'graphical-terminal', type: 'sftp' })
    await assert.rejects(denied.connect(), { code: 'SSH_HOST_UNTRUSTED' })
    denied.kill()
  } finally {
    session?.kill()
    process.env.PATH = oldPath
    server.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

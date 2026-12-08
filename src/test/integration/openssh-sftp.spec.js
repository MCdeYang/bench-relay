process.env.NODE_ENV = 'development'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { once } = require('node:events')
const { execFile } = require('node:child_process')
const { promisify } = require('node:util')
const { Server, utils } = require('@electerm/ssh2')
const { attachSftp } = require('./lib/ssh-test-server')
const { startSession } = require('../../app/server/session')
const exec = promisify(execFile)

test('system SFTP prompts for a password and downloads through the session entry', { skip: process.platform === 'win32', timeout: 20000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openssh-sftp-'))
  const remote = path.join(dir, 'remote')
  fs.mkdirSync(remote)
  fs.mkdirSync(path.join(dir, 'bin'))
  fs.writeFileSync(path.join(remote, 'example.txt'), 'test content\n')
  const key = utils.generateKeyPairSync('ed25519').private
  const server = new Server({ hostKeys: [key] }, client => {
    client.on('error', () => {})
    client.on('authentication', ctx => ctx.method === 'password' && ctx.password === 'test-only' ? ctx.accept() : ctx.reject(['password']))
    client.on('ready', () => client.on('session', accept => {
      accept().on('sftp', accept => attachSftp(accept(), remote))
    }))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const oldPath = process.env.PATH
  let session
  try {
    const port = server.address().port
    const scan = await exec('ssh-keyscan', ['-t', 'ed25519', '-p', String(port), '127.0.0.1'])
    fs.writeFileSync(path.join(dir, 'known_hosts'), scan.stdout)
    fs.writeFileSync(path.join(dir, 'config'), `Host *\n UserKnownHostsFile ${dir}/known_hosts\n StrictHostKeyChecking yes\n PreferredAuthentications password\n PubkeyAuthentication no\n`)
    fs.writeFileSync(path.join(dir, 'bin', 'sftp'), `#!/bin/sh\nexec /usr/bin/sftp -F '${dir}/config' "$@"\n`, { mode: 0o700 })
    process.env.PATH = path.join(dir, 'bin') + path.delimiter + oldPath
    session = await startSession({ uid: 'test-system-sftp', type: 'ssh', host: '127.0.0.1', port, username: 'test', sftpMode: true })
    await new Promise((resolve, reject) => {
      let output = ''
      let phase = 0
      const timer = setTimeout(() => reject(new Error('SFTP interaction timed out')), 10000)
      session.on('data', data => {
        output += data.toString()
        if (phase === 0 && /password:/i.test(output)) {
          phase = 1
          output = ''
          session.write('test-only\r')
        } else if (phase === 1 && output.includes('sftp>')) {
          phase = 2
          output = ''
          session.write(`get example.txt ${dir}/download.txt\r`)
        } else if (phase === 2 && output.includes('sftp>')) {
          clearTimeout(timer)
          try {
            assert.equal(fs.readFileSync(path.join(dir, 'download.txt'), 'utf8'), 'test content\n')
            resolve()
          } catch (error) { reject(error) }
        }
      })
      session.on('exit', code => {
        clearTimeout(timer)
        reject(new Error(`SFTP exited before download: ${code}`))
      })
    })
    session.kill()
    session = await startSession({ uid: 'test-system-sftp-denied', type: 'ssh', host: '127.0.0.1', port, username: 'test', sftpMode: true })
    await new Promise((resolve, reject) => {
      let output = ''
      let attempts = 0
      const timer = setTimeout(() => reject(new Error('SFTP authentication failure timed out')), 10000)
      session.on('data', data => {
        output += data.toString()
        if (/password:/i.test(output) && attempts < 3) {
          attempts++
          output = ''
          session.write('wrong-test-password\r')
        }
      })
      session.on('exit', code => {
        clearTimeout(timer)
        try {
          assert.notEqual(code, 0)
          assert.equal(attempts, 3)
          resolve()
        } catch (error) { reject(error) }
      })
    })
  } finally {
    session?.kill()
    process.env.PATH = oldPath
    server.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

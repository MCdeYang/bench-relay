const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { once } = require('node:events')
const { spawn } = require('node:child_process')
const { Server, utils } = require('@electerm/ssh2')
const { LegacyScpChannel } = require('../../app/server/legacy-scp-channel')

test('channel drives password-only legacy SCP browsing and both transfer directions', { skip: process.platform === 'win32', timeout: 30000 }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'scp-channel-'))
  const bin = path.join(root, 'bin'); const remote = path.join(root, 'remote folder')
  fs.mkdirSync(bin); fs.mkdirSync(remote)
  const host = utils.generateKeyPairSync('ed25519')
  const server = new Server({ hostKeys: [host.private] }, client => {
    client.on('error', () => {})
    client.on('authentication', ctx => ctx.method === 'password' && ctx.password === 'fixture-secret' ? ctx.accept() : ctx.reject(['password']))
    client.on('ready', () => client.on('session', accept => {
      const session = accept()
      session.on('pty', accept => accept())
      session.on('exec', (accept, reject, info) => {
        const channel = accept(); const proc = spawn('/bin/sh', ['-c', info.command], { cwd: root })
        channel.pipe(proc.stdin); proc.stdout.pipe(channel, { end: false }); proc.stderr.pipe(channel.stderr, { end: false })
        proc.on('close', code => { channel.exit(code ?? 1); channel.end() }); channel.on('error', () => {})
      })
    }))
  })
  server.listen(0, '127.0.0.1'); await once(server, 'listening')
  const port = server.address().port; const oldPath = process.env.PATH
  let channel
  try {
    const known = path.join(root, 'known_hosts'); fs.writeFileSync(known, `[127.0.0.1]:${port} ${host.public.trim()}\n`)
    fs.writeFileSync(path.join(root, 'config'), `Host *\n UserKnownHostsFile ${known}\n StrictHostKeyChecking yes\n PreferredAuthentications password\n PubkeyAuthentication no\n NumberOfPasswordPrompts 1\n`)
    fs.writeFileSync(path.join(bin, 'ssh'), `#!/bin/sh\nexec /usr/bin/ssh -F '${root}/config' "$@"\n`, { mode: 0o700 })
    fs.writeFileSync(path.join(bin, 'scp'), '#!/bin/sh\nexec /usr/bin/scp "$@"\n', { mode: 0o700 })
    process.env.PATH = bin + path.delimiter + oldPath
    const responses = new Map(); const events = []; const answered = new Set()
    channel = new LegacyScpChannel({ host: '127.0.0.1', port, username: 'fixture' }, event => {
      events.push(event)
      if (event.action === 'scp-auth-output' && event.prompt?.kind === 'password' && !answered.has(event.id)) {
        answered.add(event.id); channel.handle({ action: 'scp-auth-input', operationId: event.id, input: 'fixture-secret\r' })
      }
      if (event.action === 'scp-complete') {
        const response = responses.get(event.requestId)
        if (event.error) response.reject(new Error(event.error)); else response.resolve(event.data)
      }
    })
    const request = (requestId, data) => new Promise((resolve, reject) => {
      responses.set(requestId, { resolve, reject }); channel.handle({ requestId, ...data })
    })
    assert.deepEqual(await request('list-1', { action: 'scp-list', remotePath: remote }), [])
    const local = path.join(root, 'one file.txt'); const target = path.join(remote, "a 'quote' 文件.txt")
    fs.writeFileSync(local, 'payload')
    await request('upload-1', { action: 'scp-transfer', direction: 'upload', localPath: local, remotePath: target, confirmRemoteOverwrite: true })
    assert.equal(fs.readFileSync(target, 'utf8'), 'payload')
    assert.deepEqual((await request('list-2', { action: 'scp-list', remotePath: remote })).map(x => x.name), [path.basename(target)])
    const output = path.join(root, 'download file.txt')
    await request('download-1', { action: 'scp-transfer', direction: 'download', localPath: output, remotePath: target })
    assert.equal(fs.readFileSync(output, 'utf8'), 'payload')
    assert.equal(answered.size, 1)
    assert.equal(JSON.stringify(events).includes('fixture-secret'), false)
  } finally {
    channel?.close(); process.env.PATH = oldPath; server.close(); fs.rmSync(root, { recursive: true, force: true })
  }
})

const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { once } = require('node:events')
const { spawn } = require('node:child_process')
const { Server, utils } = require('@electerm/ssh2')
const { LegacyScpSession } = require('../../app/server/legacy-scp-session')

test('site-scoped SCP adapter authenticates, browses and transfers without SFTP', { skip: process.platform === 'win32', timeout: 30000 }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'interactive-scp-transfer-'))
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
        proc.on('close', code => { channel.exit(code ?? 1); channel.end() })
        channel.on('error', () => {})
      })
    }))
  })
  server.listen(0, '127.0.0.1'); await once(server, 'listening')
  const port = server.address().port; const oldPath = process.env.PATH
  try {
    const known = path.join(root, 'known_hosts'); fs.writeFileSync(known, `[127.0.0.1]:${port} ${host.public.trim()}\n`)
    fs.writeFileSync(path.join(root, 'config'), `Host *\n UserKnownHostsFile ${known}\n StrictHostKeyChecking yes\n PreferredAuthentications password\n PubkeyAuthentication no\n NumberOfPasswordPrompts 1\n`)
    fs.writeFileSync(path.join(bin, 'ssh'), `#!/bin/sh\nexec /usr/bin/ssh -F '${root}/config' "$@"\n`, { mode: 0o700 })
    fs.writeFileSync(path.join(bin, 'scp'), '#!/bin/sh\nexec /usr/bin/scp "$@"\n', { mode: 0o700 })
    process.env.PATH = bin + path.delimiter + oldPath
    const site = { host: '127.0.0.1', port, username: 'fixture', password: 'not-retained' }
    const local = path.join(root, 'one file.txt'); const target = path.join(remote, "a 'quote' 文件.txt")
    fs.writeFileSync(local, 'payload')
    let prompts = ''; const answered = new Set()
    const session = new LegacyScpSession(site, event => {
      prompts += JSON.stringify(event)
      if (!answered.has(event.id) && event.prompt?.kind === 'password') { answered.add(event.id); session.input(event.id, 'fixture-secret\r') }
    })
    assert.equal((await session.connect()).username, 'fixture')
    assert.deepEqual(await session.list(remote), [])
    const upload = session.transfer({ direction: 'upload', localPath: local, remotePath: target, confirmRemoteOverwrite: true })
    await upload.result
    assert.equal(fs.readFileSync(target, 'utf8'), 'payload')
    assert.deepEqual((await session.list(remote)).map(x => x.name), [path.posix.basename(target)])
    const metadata = await session.stat(target)
    assert.equal(metadata.type, '-')
    assert.equal(metadata.isDirectory, false)
    assert.equal(metadata.mode, undefined)
    assert.equal(metadata.size, undefined)
    const output = path.join(root, 'download file.txt')
    const download = session.transfer({ direction: 'download', localPath: output, remotePath: target })
    await download.result
    assert.equal(fs.readFileSync(output, 'utf8'), 'payload')
    assert.equal(answered.size, 1)
    assert.equal(prompts.includes('fixture-secret'), false)
    session.close()
  } finally {
    process.env.PATH = oldPath; server.close()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { once } = require('node:events')
const { spawn } = require('node:child_process')
const { Server, utils } = require('@electerm/ssh2')
const { LegacyScpTransfer } = require('../../app/server/legacy-scp-transfer')

test('OpenSSH legacy SCP uploads and downloads without SFTP; downloads never overwrite', { skip: process.platform === 'win32', timeout: 30000 }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'legacy-scp-dual-'))
  const bin = path.join(root, 'bin'); const remote = path.join(root, "remote 'with space")
  fs.mkdirSync(bin); fs.mkdirSync(remote)
  const host = utils.generateKeyPairSync('ed25519')
  const server = new Server({ hostKeys: [host.private] }, client => {
    client.on('error', () => {})
    client.on('authentication', ctx => ctx.method === 'none' ? ctx.accept() : ctx.reject())
    client.on('ready', () => client.on('session', accept => {
      const session = accept()
      session.on('exec', (accept, reject, info) => {
        const channel = accept()
        const proc = spawn('/bin/sh', ['-c', info.command], { cwd: root })
        channel.pipe(proc.stdin); proc.stdout.pipe(channel, { end: false }); proc.stderr.pipe(channel.stderr, { end: false })
        proc.on('close', code => { channel.exit(code ?? 1); channel.end() })
        channel.on('error', () => {})
      })
    }))
  })
  server.listen(0, '127.0.0.1'); await once(server, 'listening')
  const port = server.address().port; const oldPath = process.env.PATH
  let session
  try {
    const known = path.join(root, 'known_hosts')
    fs.writeFileSync(known, `[127.0.0.1]:${port} ${host.public.trim()}\n`)
    fs.writeFileSync(path.join(root, 'config'), `Host *\n UserKnownHostsFile ${known}\n StrictHostKeyChecking yes\n`)
    fs.writeFileSync(path.join(bin, 'ssh'), `#!/bin/sh\nexec /usr/bin/ssh -F '${root}/config' "$@"\n`, { mode: 0o700 })
    fs.writeFileSync(path.join(bin, 'scp'), '#!/bin/sh\nexec /usr/bin/scp "$@"\n', { mode: 0o700 })
    process.env.PATH = bin + path.delimiter + oldPath
    const local = path.join(root, 'source one.txt'); fs.writeFileSync(local, 'source data')
    const target = path.join(remote, "文件 'quoted' $(touch SENTINEL).txt")
    session = new LegacyScpTransfer({ host: '127.0.0.1', port, username: 'fixture', password: 'never-used' })
    fs.writeFileSync(target, 'original target')
    await assert.rejects(session.run({ direction: 'upload', localPath: local, remotePath: target }), /explicitly confirmed/)
    assert.equal(fs.readFileSync(target, 'utf8'), 'original target')
    await session.run({ direction: 'upload', localPath: local, remotePath: target, confirmRemoteOverwrite: true })
    assert.equal(fs.readFileSync(target, 'utf8'), 'source data')
    assert.equal(fs.existsSync(path.join(root, 'SENTINEL')), false)
    const download = path.join(root, 'download.txt')
    await session.run({ direction: 'download', localPath: download, remotePath: target })
    assert.equal(fs.readFileSync(download, 'utf8'), 'source data')
    fs.writeFileSync(download, 'keep this')
    await assert.rejects(session.run({ direction: 'download', localPath: download, remotePath: target }), /EEXIST/)
    assert.equal(fs.readFileSync(download, 'utf8'), 'keep this')
    assert.ok(!fs.readdirSync(root).some(n => n.startsWith('.benchrelay-scp-')))
    fs.writeFileSync(known, '')
    await assert.rejects(session.run({ direction: 'download', localPath: path.join(root, 'bad.txt'), remotePath: target }), /host key|verification|failed/i)
  } finally {
    session?.close(); process.env.PATH = oldPath; server.close()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('legacy SCP rejects an unexpected filename from a malicious server', { skip: process.platform === 'win32', timeout: 20000 }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'legacy-scp-hostile-'))
  const bin = path.join(root, 'bin'); fs.mkdirSync(bin)
  const host = utils.generateKeyPairSync('ed25519')
  const server = new Server({ hostKeys: [host.private] }, client => {
    client.on('error', () => {})
    client.on('authentication', ctx => ctx.method === 'none' ? ctx.accept() : ctx.reject())
    client.on('ready', () => client.on('session', accept => {
      accept().on('exec', accept => {
        const stream = accept()
        stream.on('data', () => {})
        stream.write('C0644 4 unexpected.txt\n')
        setTimeout(() => { stream.exit(1); stream.end() }, 250)
        stream.on('error', () => {})
        stream.on('close', () => {})
      })
    }))
  })
  server.listen(0, '127.0.0.1'); await once(server, 'listening')
  const port = server.address().port; const oldPath = process.env.PATH
  let session
  try {
    const known = path.join(root, 'known_hosts')
    fs.writeFileSync(known, `[127.0.0.1]:${port} ${host.public.trim()}\n`)
    fs.writeFileSync(path.join(root, 'config'), `Host *\n UserKnownHostsFile ${known}\n StrictHostKeyChecking yes\n`)
    fs.writeFileSync(path.join(bin, 'ssh'), `#!/bin/sh\nexec /usr/bin/ssh -F '${root}/config' "$@"\n`, { mode: 0o700 })
    fs.writeFileSync(path.join(bin, 'scp'), '#!/bin/sh\nexec /usr/bin/scp "$@"\n', { mode: 0o700 })
    process.env.PATH = bin + path.delimiter + oldPath
    session = new LegacyScpTransfer({ host: '127.0.0.1', port, username: 'fixture' }, { timeoutMs: 5000 })
    const destination = path.join(root, 'destination.txt')
    await assert.rejects(session.run({ direction: 'download', localPath: destination, remotePath: '/tmp/expected.txt' }), /filename does not match|failed/)
    assert.equal(fs.existsSync(destination), false)
    assert.equal(fs.existsSync(path.join(root, 'unexpected.txt')), false)
    assert.ok(!fs.readdirSync(root).some(n => n.startsWith('.benchrelay-scp-')))
  } finally {
    session?.close(); process.env.PATH = oldPath; server.close()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

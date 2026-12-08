const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { once } = require('node:events')
const { spawn } = require('node:child_process')
const { Server, utils } = require('@electerm/ssh2')
const { LegacyScpBrowser } = require('../../app/server/legacy-scp-browser')

test('OpenSSH lists through remote shell without any SFTP subsystem and verifies host keys', { skip: process.platform === 'win32', timeout: 20000 }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'legacy-scp-browser-'))
  const bin = path.join(root, 'bin'); fs.mkdirSync(bin)
  const directory = path.join(root, "board ' files; test")
  fs.mkdirSync(directory)
  fs.writeFileSync(path.join(directory, "hello ' $(touch SENTINEL)"), 'data')
  fs.mkdirSync(path.join(directory, 'child directory'))
  const host = utils.generateKeyPairSync('ed25519')
  const server = new Server({ hostKeys: [host.private] }, client => {
    client.on('error', () => {})
    client.on('authentication', ctx => ctx.method === 'none' ? ctx.accept() : ctx.reject())
    client.on('ready', () => client.on('session', accept => {
      const session = accept()
      // Intentionally provide only exec; requesting SFTP is not supported.
      session.on('exec', (accept, reject, info) => {
        const channel = accept()
        const proc = spawn('/bin/sh', ['-c', info.command], { cwd: root })
        proc.stdout.pipe(channel, { end: false }); proc.stderr.pipe(channel.stderr, { end: false })
        proc.on('close', code => { channel.exit(code ?? 1); channel.end() })
        channel.on('error', () => {})
      })
    }))
  })
  server.listen(0, '127.0.0.1'); await once(server, 'listening')
  const port = server.address().port
  const oldPath = process.env.PATH
  let browser
  try {
    const known = path.join(root, 'known_hosts')
    fs.writeFileSync(known, `[127.0.0.1]:${port} ${host.public.trim()}\n`)
    fs.writeFileSync(path.join(root, 'config'), `Host *\n UserKnownHostsFile ${known}\n StrictHostKeyChecking yes\n`)
    fs.writeFileSync(path.join(bin, 'ssh'), `#!/bin/sh\nexec /usr/bin/ssh -F '${root}/config' "$@"\n`, { mode: 0o700 })
    process.env.PATH = bin + path.delimiter + oldPath
    browser = new LegacyScpBrowser({ host: '127.0.0.1', port, username: 'fixture' })
    const entries = await browser.list(directory)
    assert.deepEqual(entries.map(e => e.name).sort(), ['child directory', "hello ' $(touch SENTINEL)"].sort())
    assert.equal(entries.find(e => e.name === 'child directory').type, 'd')
    assert.equal(fs.existsSync(path.join(root, 'SENTINEL')), false)
    fs.writeFileSync(known, '')
    await assert.rejects(browser.list(directory), /host key|verification|failed/i)
  } finally {
    browser?.close()
    process.env.PATH = oldPath
    server.close()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { once } = require('node:events')
const { spawn } = require('node:child_process')
const { Server, utils } = require('@electerm/ssh2')
const { InteractiveLegacyScpBrowser } = require('../../app/server/legacy-scp-interactive-browser')
const { LegacyScpAuthBroker } = require('../../app/server/legacy-scp-auth-broker')

test('PTY prompts for host key and password before listing on SCP-only SSH service', { skip: process.platform === 'win32', timeout: 20000 }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'legacy-scp-auth-'))
  const bin = path.join(root, 'bin'); fs.mkdirSync(bin)
  const dir = path.join(root, "board ' dir"); fs.mkdirSync(dir)
  fs.writeFileSync(path.join(dir, 'example file'), 'data')
  const host = utils.generateKeyPairSync('ed25519')
  const server = new Server({ hostKeys: [host.private] }, client => {
    client.on('error', () => {})
    client.on('authentication', ctx => ctx.method === 'password' && ctx.password === 'fixture-secret' ? ctx.accept() : ctx.reject(['password']))
    client.on('ready', () => client.on('session', accept => {
      const session = accept()
      session.on('pty', accept => accept())
      session.on('exec', (accept, reject, info) => {
        const channel = accept(); const proc = spawn('/bin/sh', ['-c', info.command], { cwd: root })
        proc.stdout.pipe(channel, { end: false }); proc.stderr.pipe(channel.stderr, { end: false })
        proc.on('close', code => { channel.exit(code ?? 1); channel.end() })
        channel.on('error', () => {})
      })
    }))
  })
  server.listen(0, '127.0.0.1'); await once(server, 'listening')
  const port = server.address().port; const oldPath = process.env.PATH
  let browser
  try {
    const known = path.join(root, 'known_hosts'); fs.writeFileSync(known, '')
    fs.writeFileSync(path.join(root, 'config'), `Host *\n UserKnownHostsFile ${known}\n StrictHostKeyChecking ask\n PreferredAuthentications password\n PubkeyAuthentication no\n NumberOfPasswordPrompts 1\n`)
    fs.writeFileSync(path.join(bin, 'ssh'), `#!/bin/sh\nexec /usr/bin/ssh -F '${root}/config' "$@"\n`, { mode: 0o700 })
    process.env.PATH = bin + path.delimiter + oldPath
    let transcript = ''; let hostAnswered = false; let passwordAnswered = false; let capturedArgs
    const spawnPty = (program, args, opts) => { capturedArgs = { program, args, env: opts.env }; return require('node-pty').spawn(program, args, opts) }
    browser = new InteractiveLegacyScpBrowser({ host: '127.0.0.1', port, username: 'fixture', password: 'must-not-be-kept' }, { spawnPty })
    const broker = new LegacyScpAuthBroker(browser, event => {
      transcript += event.text
      if (!hostAnswered && /yes\/no/i.test(transcript)) { hostAnswered = true; broker.input(event.id, 'yes\r') }
      if (!passwordAnswered && /password:/i.test(transcript)) { passwordAnswered = true; broker.input(event.id, 'fixture-secret\r') }
    })
    const request = broker.list(dir)
    const result = await request.result
    assert.ok(hostAnswered); assert.ok(passwordAnswered)
    assert.deepEqual(result.map(e => e.name), ['example file'])
    assert.equal(transcript.includes('fixture-secret'), false)
    assert.equal(JSON.stringify(capturedArgs).includes('fixture-secret'), false)
    assert.equal(JSON.stringify(capturedArgs).includes('must-not-be-kept'), false)
    assert.equal(browser.site.password, undefined)
    assert.match(fs.readFileSync(known, 'utf8'), /ssh-ed25519/)
  } finally {
    browser?.close(); process.env.PATH = oldPath; server.close()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

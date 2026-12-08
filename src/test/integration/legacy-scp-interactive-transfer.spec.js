const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { once } = require('node:events')
const { spawn } = require('node:child_process')
const { Server, utils } = require('@electerm/ssh2')
const { startInteractiveTransfer } = require('../../app/server/legacy-scp-interactive-transfer')

test('interactive password works for legacy SCP upload and download without SFTP', { skip: process.platform === 'win32', timeout: 30000 }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'interactive-scp-transfer-'))
  const bin = path.join(root, 'bin'); const remote = path.join(root, 'remote folder')
  fs.mkdirSync(bin); fs.mkdirSync(remote)
  const host = utils.generateKeyPairSync('ed25519')
  const server = new Server({ hostKeys: [host.private] }, client => {
    client.on('error', () => {})
    client.on('authentication', ctx => ctx.method === 'password' && ctx.password === 'fixture-secret' ? ctx.accept() : ctx.reject(['password']))
    client.on('ready', () => client.on('session', accept => {
      const session = accept()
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
    let captured; let prompts = ''; let sent = false
    const spawnPty = (program, args, opts) => { captured = { program, args, env: opts.env }; return require('node-pty').spawn(program, args, opts) }
    const upload = startInteractiveTransfer(site, { direction: 'upload', localPath: local, remotePath: target, confirmRemoteOverwrite: true }, {
      spawnPty,
      onPrompt: text => { prompts += text; if (!sent && /password:/i.test(prompts)) { sent = true; upload.write('fixture-secret\r') } }
    })
    await upload.result
    assert.equal(fs.readFileSync(target, 'utf8'), 'payload')
    assert.ok(sent); assert.ok(!prompts.includes('fixture-secret'))
    assert.ok(!JSON.stringify(captured).includes('fixture-secret')); assert.ok(!JSON.stringify(captured).includes('not-retained'))
    const output = path.join(root, 'download file.txt'); prompts = ''; sent = false
    const download = startInteractiveTransfer(site, { direction: 'download', localPath: output, remotePath: target }, {
      spawnPty,
      onPrompt: text => { prompts += text; if (!sent && /password:/i.test(prompts)) { sent = true; download.write('fixture-secret\r') } }
    })
    await download.result
    assert.equal(fs.readFileSync(output, 'utf8'), 'payload')
    assert.ok(sent); assert.ok(!prompts.includes('fixture-secret'))
  } finally {
    process.env.PATH = oldPath; server.close()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

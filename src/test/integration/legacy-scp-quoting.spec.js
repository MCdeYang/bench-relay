const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { once } = require('node:events')
const { spawn } = require('node:child_process')
const { Server, utils } = require('@electerm/ssh2')
const { buildLegacyScpOperand } = require('../../app/server/legacy-scp-protocol')

test('real legacy SCP quotes a hostile remote directory without shell execution', { skip: process.platform === 'win32', timeout: 20000 }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'legacy-scp-quote-'))
  const remote = path.join(root, 'remote')
  const bin = path.join(root, 'bin')
  fs.mkdirSync(remote); fs.mkdirSync(bin)
  const local = path.join(root, 'file with space.txt')
  fs.writeFileSync(local, 'payload')
  const host = utils.generateKeyPairSync('ed25519')
  let command
  const server = new Server({ hostKeys: [host.private] }, client => {
    client.on('error', () => {})
    client.on('authentication', ctx => ctx.method === 'none' ? ctx.accept() : ctx.reject())
    client.on('ready', () => client.on('session', accept => {
      accept().on('exec', (accept, reject, info) => {
        command = info.command
        const channel = accept()
        const proc = spawn('/bin/sh', ['-c', info.command], { cwd: root, env: { ...process.env, PATH: bin + path.delimiter + process.env.PATH } })
        channel.pipe(proc.stdin); proc.stdout.pipe(channel, { end: false }); proc.stderr.pipe(channel.stderr, { end: false })
        proc.on('close', code => { channel.exit(code ?? 1); channel.end() })
        channel.on('error', () => {})
      })
    }))
  })
  server.listen(0, '127.0.0.1'); await once(server, 'listening')
  const port = server.address().port
  try {
    fs.writeFileSync(path.join(root, 'known_hosts'), `[127.0.0.1]:${port} ${host.public.trim()}\n`)
    fs.writeFileSync(path.join(root, 'config'), `Host *\n UserKnownHostsFile ${root}/known_hosts\n StrictHostKeyChecking yes\n`)
    fs.writeFileSync(path.join(bin, 'ssh'), `#!/bin/sh\nexec /usr/bin/ssh -F '${root}/config' "$@"\n`, { mode: 0o700 })
    fs.writeFileSync(path.join(bin, 'scp'), `#!/bin/sh\nprintf '%s\\0' "$@" > '${root}/remote-argv'\nexec /usr/bin/scp -t '${remote}/'\n`, { mode: 0o700 })
    const sentinel = path.join(root, 'SENTINEL')
    const name = `/tmp/test ' ; touch ${sentinel}; echo '`
    const args = ['-O', '-S', path.join(bin, 'ssh'), '-P', String(port), '-o', 'BatchMode=yes', '--', local, buildLegacyScpOperand('127.0.0.1', name)]
    const child = spawn('/usr/bin/scp', args, { stdio: ['ignore', 'pipe', 'pipe'] })
    let error = ''
    child.stderr.on('data', chunk => { error += chunk })
    const [code] = await once(child, 'close')
    assert.equal(code, 0, `${error}; command=${command}; argv=${fs.existsSync(path.join(root, 'remote-argv')) ? JSON.stringify(fs.readFileSync(path.join(root, 'remote-argv')).toString()) : 'missing'}`)
    assert.equal(fs.readFileSync(path.join(remote, 'file with space.txt'), 'utf8'), 'payload')
    assert.equal(fs.existsSync(sentinel), false)
    const remoteArgs = fs.readFileSync(path.join(root, 'remote-argv')).toString().split('\0').filter(Boolean)
    assert.equal(remoteArgs.at(-1), name)
    assert.ok(command.includes("\\'"))
  } finally {
    server.close()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

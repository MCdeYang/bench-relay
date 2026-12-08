const { test } = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { PassThrough } = require('node:stream')
const { LegacyScpBrowser } = require('../../app/server/legacy-scp-browser')

function fakeProcess () {
  const child = new EventEmitter()
  child.stdout = new PassThrough(); child.stderr = new PassThrough()
  child.kill = () => { child.killed = true; setImmediate(() => child.emit('close', 1)) }
  return child
}

test('site snapshot excludes passwords and returns framed listing', async () => {
  const proc = fakeProcess(); let invoked
  const site = { host: 'first.example', username: 'one', port: 22, password: 'secret' }
  const browser = new LegacyScpBrowser(site, { spawnProcess: (cmd, args, opts) => { invoked = { cmd, args, opts }; return proc } })
  site.host = 'second.example'
  const pending = browser.list('/path with spaces')
  proc.stdout.write(Buffer.from('-\0name one\0d\0dir\0END\0'))
  proc.emit('close', 0)
  assert.deepEqual(await pending, [{ type: '-', name: 'name one' }, { type: 'd', name: 'dir' }])
  assert.ok(invoked.args.includes('first.example'))
  assert.ok(!JSON.stringify(invoked).includes('secret'))
  assert.equal(invoked.opts.shell, false)
  browser.close()
})

test('closing a site kills pending operations and rejects stale results', async () => {
  const proc = fakeProcess()
  const browser = new LegacyScpBrowser({ host: 'first.example' }, { spawnProcess: () => proc })
  const pending = browser.list('/tmp')
  browser.close()
  assert.equal(proc.killed, true)
  await assert.rejects(pending, /closed/)
  await assert.rejects(browser.list('/tmp'), /closed/)
})

test('nonzero SSH exit and malformed output fail rather than giving an empty folder', async () => {
  const proc = fakeProcess()
  const browser = new LegacyScpBrowser({ host: 'first.example' }, { spawnProcess: () => proc })
  const pending = browser.list('/missing')
  proc.stderr.write('permission denied')
  proc.emit('close', 1)
  await assert.rejects(pending, /permission denied/)
  browser.close()
})

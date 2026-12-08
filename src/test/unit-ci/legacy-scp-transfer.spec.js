const { test } = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { PassThrough } = require('node:stream')
const { LegacyScpTransfer, buildTransferArgs } = require('../../app/server/legacy-scp-transfer')

function fakeProcess () {
  const child = new EventEmitter()
  child.stdout = new PassThrough(); child.stderr = new PassThrough()
  child.kill = () => { child.killed = true; setImmediate(() => child.emit('close', 1)) }
  return child
}

test('site credentials are not kept, SCP arguments retain strict host and filename checks', () => {
  const session = new LegacyScpTransfer({ host: 'board.example', username: 'alice', password: 'secret' })
  assert.equal(session.site.password, undefined)
  const args = buildTransferArgs(session.site, 'download', '/tmp/destination/', "/tmp/a b'$(id)", 'ssh')
  assert.ok(args.includes('-O'))
  assert.ok(args.includes('StrictHostKeyChecking=yes'))
  assert.ok(args.includes('BatchMode=yes'))
  assert.ok(!args.includes('-T'))
  assert.ok(!JSON.stringify(args).includes('secret'))
  session.close()
})

test('closing one site cancels its active transfer without affecting another site', async () => {
  const a = fakeProcess(); const b = fakeProcess()
  const first = new LegacyScpTransfer({ host: 'first.example' }, { spawnProcess: () => a })
  const second = new LegacyScpTransfer({ host: 'second.example' }, { spawnProcess: () => b })
  const aRun = first.execute(['fixture']); const bRun = second.execute(['fixture'])
  first.close()
  assert.equal(a.killed, true)
  assert.notEqual(b.killed, true)
  b.emit('close', 0)
  await bRun
  await assert.rejects(aRun, /closed/)
  second.close()
})

test('legacy unsupported proxy and invalid identity types fail before a request', () => {
  assert.throws(() => new LegacyScpTransfer({ host: 'board', proxy: { host: 'ignored' } }), /unavailable/)
  assert.throws(() => new LegacyScpTransfer({ host: 'board', identityFiles: 'not-an-array' }), /identity files/)
})

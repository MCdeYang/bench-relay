const { test } = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { InteractiveLegacyScpBrowser } = require('../../app/server/legacy-scp-interactive-browser')

function fakePty () {
  const pty = new EventEmitter()
  pty.writes = []
  pty.write = value => pty.writes.push(value)
  pty.kill = () => { pty.killed = true; setImmediate(() => pty.emit('exit', 1, 0)) }
  return pty
}

test('interactive PTYs isolate site input and reject stale input after cancel', async () => {
  const a = fakePty(); const b = fakePty(); let bArgs
  const first = new InteractiveLegacyScpBrowser({ host: 'first.example', password: 'not-stored' }, { spawnPty: () => a })
  const second = new InteractiveLegacyScpBrowser({ host: 'second.example' }, { spawnPty: (program, args) => { bArgs = args; return b } })
  const prompts = []
  const opA = first.list('/tmp', { onPrompt: s => prompts.push(s) })
  const opB = second.list('/tmp')
  a.emit('data', Buffer.from('Password: ')); opA.write('secret-input\r')
  assert.deepEqual(a.writes, ['secret-input\r'])
  assert.deepEqual(b.writes, [])
  assert.equal(JSON.stringify(first.site).includes('secret'), false)
  first.close()
  await assert.rejects(opA.result, /cancelled/)
  assert.equal(a.killed, true)
  assert.throws(() => opA.write('another\r'), /closed/)
  const marker = bArgs.at(-1).match(/BR-[a-f0-9]{32}/)[0]
  const frame = Buffer.from(`\0${marker}\0-\0file name\0END\0`)
  b.emit('data', frame.subarray(0, 7)); b.emit('data', frame.subarray(7)); b.emit('exit', 0, 0)
  assert.deepEqual(await opB.result, [{ type: '-', name: 'file name' }])
  assert.deepEqual(prompts, ['Password: '])
  second.close()
})

test('wrong exit and missing framing are errors rather than empty listings', async () => {
  const pty = fakePty()
  const browser = new InteractiveLegacyScpBrowser({ host: 'board.example' }, { spawnPty: () => pty })
  const op = browser.list('/tmp')
  pty.emit('data', Buffer.from('permission denied'))
  pty.emit('exit', 1, 0)
  await assert.rejects(op.result, /failed/)
  browser.close()
})

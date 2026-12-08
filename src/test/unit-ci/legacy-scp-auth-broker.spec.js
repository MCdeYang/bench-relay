const { test } = require('node:test')
const assert = require('node:assert/strict')
const { LegacyScpAuthBroker } = require('../../app/server/legacy-scp-auth-broker')

function fakeBrowser () {
  return {
    site: { host: '127.0.0.1', username: 'fixture' },
    ops: [],
    list (path, { onPrompt }) {
      let resolveOperation, rejectOperation
      const result = new Promise((resolve, reject) => { resolveOperation = resolve; rejectOperation = reject })
      const op = { path, onPrompt, result, resolve: resolveOperation, reject: rejectOperation, input: [], write (s) { this.input.push(s) }, cancel () { rejectOperation(new Error('cancelled')) } }
      this.ops.push(op)
      return op
    },
    close () { this.closed = true }
  }
}

test('prompts and inputs stay scoped to their site and expire on cancel', async () => {
  const a = fakeBrowser(); const b = fakeBrowser(); const aEvents = []; const bEvents = []
  const first = new LegacyScpAuthBroker(a, x => aEvents.push(x))
  const second = new LegacyScpAuthBroker(b, x => bEvents.push(x))
  const requestA = first.list('/one'); const requestB = second.list('/two')
  a.ops[0].onPrompt('Password: '); b.ops[0].onPrompt('Are you sure you want to continue connecting (yes/no/[fingerprint])? ')
  assert.equal(aEvents[0].id, requestA.id); assert.equal(bEvents[0].id, requestB.id)
  assert.throws(() => second.input(requestA.id, 'secret\r'), /Unknown/)
  first.input(requestA.id, 'secret\r')
  assert.deepEqual(a.ops[0].input, ['secret\r']); assert.deepEqual(b.ops[0].input, [])
  assert.equal(JSON.stringify(aEvents).includes('secret'), false)
  assert.equal(first.cancel(requestA.id), true)
  await assert.rejects(requestA.result, /cancelled/)
  assert.throws(() => first.input(requestA.id, 'other\r'), /expired/)
  b.ops[0].resolve([{ name: 'ok', type: '-' }])
  assert.deepEqual(await requestB.result, [{ name: 'ok', type: '-' }])
  first.close(); second.close()
})

test('site close cancels outstanding requests and ignores late prompts', async () => {
  const browser = fakeBrowser(); const events = []
  const broker = new LegacyScpAuthBroker(browser, x => events.push(x))
  const request = broker.list('/tmp')
  broker.close()
  browser.ops[0].onPrompt('late output')
  await assert.rejects(request.result, /cancelled/)
  assert.deepEqual(events, [])
  assert.equal(browser.closed, true)
  assert.throws(() => broker.input(request.id, 'text'), /closed/)
})

test('a completed SCP password is reused only on the same site and cleared on loss', async () => {
  const browser = fakeBrowser()
  const events = []
  const broker = new LegacyScpAuthBroker(browser, event => events.push(event))
  const pwPrompt = "fixture@127.0.0.1's password: "
  const first = broker.list('/root')
  browser.ops.at(-1).onPrompt('\x1b[?9001h** Warning: connection is not using a post-quantum key exchange algorithm\r\nfixture@127.0.')
  browser.ops.at(-1).onPrompt("0.1's password: \x1b[0m")
  assert.equal(events.at(-1).prompt.kind, 'password')
  assert.deepEqual(events.at(-1).prompt.warnings, ['post-quantum'])
  broker.input(first.id, 'fixture-password')
  const beforeSuccess = broker.list('/before-success')
  browser.ops.at(-1).onPrompt(pwPrompt)
  assert.deepEqual(browser.ops.at(-1).input, [])
  browser.ops.at(-1).resolve([])
  await beforeSuccess.result
  browser.ops[0].resolve([])
  await first.result
  const second = broker.list('/a')
  browser.ops.at(-1).onPrompt(pwPrompt)
  assert.deepEqual(browser.ops.at(-1).input, ['fixture-password\r'])
  browser.ops.at(-1).resolve([])
  await second.result

  const passphrase = broker.list('/unrelated-prompt')
  browser.ops.at(-1).onPrompt("Enter passphrase for key '/a':")
  assert.equal(events.at(-1).prompt.kind, 'passphrase')
  assert.deepEqual(browser.ops.at(-1).input, [])
  broker.cancel(passphrase.id)
  await assert.rejects(passphrase.result)
  const afterClear = broker.list('/after-cancel')
  browser.ops.at(-1).onPrompt(pwPrompt)
  assert.deepEqual(browser.ops.at(-1).input, [])
  assert.equal(events.at(-1).prompt.kind, 'password')
  assert.equal(JSON.stringify(events).includes('fixture-password'), false)
  broker.close()
  await assert.rejects(afterClear.result)
})

test('changed host key never prompts or forwards terminal bytes', async () => {
  const browser = fakeBrowser(); const events = []
  const broker = new LegacyScpAuthBroker(browser, x => events.push(x))
  const request = broker.list('/')
  browser.ops[0].onPrompt('\x1b[31mWARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!')
  browser.ops[0].reject(new Error('fixture lost connection'))
  await assert.rejects(request.result, /主机密钥/)
  assert.deepEqual(events, [])
  assert.deepEqual(browser.ops[0].input, [])
  broker.close()
})

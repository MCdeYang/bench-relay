const { test } = require('node:test')
const assert = require('node:assert/strict')

class Socket extends EventTarget {
  constructor () { super(); this.sent = [] }
  s (message) { this.sent.push(message) }
  close () { this.closed = true }
  receive (message) { this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(message) })) }
}

test('client associates prompts and replies with the owning operation', async () => {
  const { LegacyScpClient } = await import('../../client/common/legacy-scp-client.js')
  const ws = new Socket(); const prompts = []; const client = new LegacyScpClient(ws, { prompt: prompt => prompts.push(prompt) })
  const first = client.start('scp-list', { remotePath: '/' })
  const requestId = ws.sent[0].requestId
  ws.receive({ action: 'scp-started', requestId, operationId: 'op1' })
  ws.receive({ action: 'scp-auth-output', id: 'op1', prompt: { kind: 'password' } })
  assert.deepEqual(prompts[0], { operationId: 'op1', prompt: { kind: 'password' } })
  client.input('op1', 'secret\r')
  assert.equal(ws.sent.at(-1).input, 'secret\r')
  assert.equal(JSON.stringify(prompts).includes('secret'), false)
  assert.throws(() => client.input('other', 'secret'), /expired/)
  ws.receive({ action: 'scp-complete', requestId, operationId: 'op1', data: [] })
  assert.deepEqual(await first.result, [])
  assert.throws(() => client.input('op1', 'secret'), /expired/)
  client.destroy()
})

test('cancel before startup is forwarded after operation id is known', async () => {
  const { LegacyScpClient } = await import('../../client/common/legacy-scp-client.js')
  const ws = new Socket(); const client = new LegacyScpClient(ws)
  const operation = client.start('scp-list', { remotePath: '/' }); const requestId = ws.sent[0].requestId
  operation.cancel()
  ws.receive({ action: 'scp-started', requestId, operationId: 'op2' })
  assert.deepEqual(ws.sent.at(-1), { action: 'scp-cancel', operationId: 'op2' })
  ws.receive({ action: 'scp-complete', requestId, operationId: 'op2', error: 'cancelled' })
  await assert.rejects(operation.result, /cancelled/)
  client.destroy()
})

test('upload requires user confirmation before any transfer request', async () => {
  const { LegacyScpClient } = await import('../../client/common/legacy-scp-client.js')
  const ws = new Socket(); const client = new LegacyScpClient(ws, { confirmUpload: async () => false })
  await assert.rejects(client.upload({ localPath: '/a', remotePath: '/b' }), /cancelled/)
  assert.equal(ws.sent.length, 0)
  client.destroy()
})

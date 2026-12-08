const { test } = require('node:test')
const assert = require('node:assert/strict')
const { LegacyScpChannel } = require('../../app/server/legacy-scp-channel')

function fixture (prefix = 'op') {
  const ops = new Map(); let number = 0
  return {
    ops,
    startList () {
      const id = prefix + ++number; let resolveOperation, rejectOperation
      const result = new Promise((resolve, reject) => { resolveOperation = resolve; rejectOperation = reject })
      ops.set(id, { resolve: resolveOperation, reject: rejectOperation, input: [] })
      return { id, result }
    },
    transfer () { return this.startList() },
    input (id, text) { const op = ops.get(id); if (!op) throw new Error('Unknown or expired SCP operation'); op.input.push(text) },
    cancel (id) { const op = ops.get(id); if (op) op.reject(new Error('cancelled')) },
    close () { for (const op of ops.values()) op.reject(new Error('closed')); this.closed = true }
  }
}

test('each channel only accepts input and cancellation for its own operation', async () => {
  const a = fixture('a'); const b = fixture('b'); const sentA = []; const sentB = []
  const first = new LegacyScpChannel({}, e => sentA.push(e), { makeSession: () => a })
  const second = new LegacyScpChannel({}, e => sentB.push(e), { makeSession: () => b })
  first.handle({ action: 'scp-list', requestId: 'request-a', remotePath: '/a' })
  second.handle({ action: 'scp-list', requestId: 'request-b', remotePath: '/b' })
  assert.throws(() => second.handle({ action: 'scp-auth-input', operationId: 'a1', input: 'secret' }), /Unknown/)
  first.handle({ action: 'scp-auth-input', operationId: 'a1', input: 'secret' })
  assert.deepEqual(a.ops.get('a1').input, ['secret'])
  assert.equal(JSON.stringify(sentA).includes('secret'), false)
  first.handle({ action: 'scp-cancel', operationId: 'a1' })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(sentA.at(-1).error, 'cancelled')
  b.ops.get('b1').resolve([])
  await new Promise(resolve => setImmediate(resolve))
  first.close(); second.close()
})

test('upload requires explicit overwrite confirmation', () => {
  const session = fixture(); const channel = new LegacyScpChannel({}, () => {}, { makeSession: () => session })
  assert.throws(() => channel.handle({ action: 'scp-transfer', requestId: 'upload', direction: 'upload' }), /explicitly confirmed/)
  assert.equal(session.ops.size, 0)
  channel.close()
})

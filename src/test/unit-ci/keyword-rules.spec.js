const { test } = require('node:test')
const assert = require('node:assert/strict')

test('rule import is bounded and rejects dangerous regex and unknown fields', async () => {
  const { parseKeywordImport } = await import('../../client/common/keyword-rules.js')
  const valid = [{ keyword: 'Error+', color: '#ff8000', mode: 'literal', caseSensitive: true, wholeWord: true }]
  assert.deepEqual(parseKeywordImport(JSON.stringify(valid)), valid)
  assert.throws(() => parseKeywordImport(JSON.stringify([{ keyword: '(a+)+$', color: 'red' }])), /安全子集/)
  assert.throws(() => parseKeywordImport(JSON.stringify([{ keyword: 'x', color: 'red', password: 'x' }])), /字段/)
  assert.throws(() => parseKeywordImport(JSON.stringify(Array(101).fill(valid[0]))), /100/)
  assert.throws(() => parseKeywordImport(' '.repeat(65537)), /64 KiB/)
  assert.throws(() => parseKeywordImport(JSON.stringify([{ ...valid[0], color: '#123' }])), /RRGGBB/)
})

test('built-in preset exports can be safely re-imported', async () => {
  const { parseKeywordImport } = await import('../../client/common/keyword-rules.js')
  const { mobaStandardRules } = await import('../../client/common/moba-standard-rules.js')
  assert.deepEqual(parseKeywordImport(JSON.stringify(mobaStandardRules)), mobaStandardRules)
})

test('default rules fill only an absent setting, preserving disabled and custom lists', async () => {
  const { applyDefaultKeywordRules } = await import('../../client/common/moba-standard-rules.js')
  const original = { theme: 'mobaxterm' }
  const result = applyDefaultKeywordRules(original)
  assert.ok(result.keywords.some(rule => rule.keyword === 'error'))
  assert.equal(original.keywords, undefined)
  const empty = { keywords: [] }
  const custom = { keywords: [{ keyword: 'custom', color: 'red' }] }
  assert.equal(applyDefaultKeywordRules(empty), empty)
  assert.equal(applyDefaultKeywordRules(custom), custom)
})

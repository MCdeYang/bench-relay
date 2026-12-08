const { test } = require('node:test')
const assert = require('node:assert/strict')
const { Terminal } = require('@xterm/headless')
const load = async () => ({
  ...(await import('../../client/common/keyword-presets.js')),
  ...(await import('../../client/components/terminal/highlight-addon.js')),
  ...(await import('../../client/common/moba-standard-rules.js'))
})
const find = (presets, name) => presets.find(p => p.name.startsWith(name)).keywords

test('R3 standard uses green info and magenta localhost; URL is underlined, not white', async () => {
  const { KeywordHighlighterAddon, mobaStandardRules } = await load()
  const addon = new KeywordHighlighterAddon(mobaStandardRules)
  assert.equal(addon.highlightChunk('info localhost https://example.org/a'), '\x1b[38;2;24;237;147minfo\x1b[39m \x1b[38;2;255;77;255mlocalhost\x1b[39m \x1b[4mhttps://example.org/a\x1b[24m')
  assert.equal(addon.highlightChunk('\x1b[36minfo\x1b[39m'), '\x1b[36minfo\x1b[39m')
})

test('BSDmakefile is green in plain and indexed cyan output, preserving other ANSI colors', async () => {
  const { KeywordHighlighterAddon, mobaStandardRules } = await load()
  const term = new Terminal({ cols: 100 })
  const addon = new KeywordHighlighterAddon(mobaStandardRules, () => false, undefined, () => true)
  addon.activate(term)
  await new Promise(resolve => term.write('BSDmakefile \x1b[36mBSDmakefile other\x1b[39m \x1b[38;5;6mBSDmakefile other\x1b[39m\r\n', resolve))
  const line = term.buffer.active.getLine(0)
  assert.equal(line.getCell(0).getFgColor(), 0x18ed93)
  assert.equal(line.getCell(12).getFgColor(), 0x18ed93)
  assert.equal(line.getCell(24).getFgColor(), 6)
  assert.equal(line.getCell(30).getFgColor(), 0x18ed93)
  assert.equal(line.getCell(42).getFgColor(), 6)
  term.dispose()
  const other = new KeywordHighlighterAddon(mobaStandardRules, () => false, undefined, () => false)
  assert.equal(other.highlightChunk('\x1b[36mBSDmakefile\x1b[39m'), '\x1b[36mBSDmakefile\x1b[39m')
  assert.equal(other.highlightChunk('BSDmakefile'), 'BSDmakefile')
  const strict = new KeywordHighlighterAddon(mobaStandardRules, () => false, undefined, () => true)
  assert.equal(strict.highlightChunk('\x1b[31mBSDmakefile\x1b[39m'), '\x1b[31mBSDmakefile\x1b[39m')
  assert.equal(strict.highlightChunk('\x1b[36mxBSDmakefile BSDmakefile-old\x1b[39m'), '\x1b[36mxBSDmakefile BSDmakefile-old\x1b[39m')
})

test('opt-in example modes recognize their own syntax without changing defaults', async () => {
  const { KeywordHighlighterAddon, keywordPresets, mobaStandardRules } = await load()
  const run = (name, str) => new KeywordHighlighterAddon(find(keywordPresets, name)).highlightChunk(str)
  assert.match(run('Standard + Shell', 'echo $HOME && /dev/null'), /\x1b\[/)
  assert.match(run('Standard + Shell', 'aa:bb:cc:dd:ee:ff Gi1/0/1'), /\x1b\[38;2;255;77;255m/)
  assert.match(run('Unix Shell', 'if $HOME; then echo ok; fi'), /\x1b\[/)
  assert.match(run('Cisco', 'Gi1/0/1 administratively down'), /\x1b\[/)
  assert.match(run('Perl', 'my $count = 1;'), /\x1b\[/)
  assert.match(run('SQL', 'SELECT * FROM table_name;'), /\x1b\[/)
  assert.equal(new KeywordHighlighterAddon(mobaStandardRules).highlightChunk('SELECT $HOME Gi1/0/1'), 'SELECT $HOME Gi1/0/1')
  assert.equal(run('Cisco', 'MyGi1/0/1x'), 'MyGi1/0/1x')
})

test('preset upgrade keeps custom rules and upgrades unchanged R2 defaults', async () => {
  const { mobaStandardRules, keywordPresets, mergeKeywordPreset } = await load()
  const info = { ...mobaStandardRules.find(r => r.keyword === 'info'), color: '#54ccef' }
  const custom = { keyword: 'myapp', color: 'blue', mode: 'literal' }
  const merged = mergeKeywordPreset([info, custom], keywordPresets.find(p => p.name.startsWith('Standard keywords')))
  assert.deepEqual(merged[0], custom)
  assert.equal(merged.find(r => r.keyword === 'info').color, '#18ed93')
  const edited = { ...info, color: 'red' }
  assert.deepEqual(mergeKeywordPreset([edited], keywordPresets[0])[0], edited)
})

test('editing standard rules in the form does not block higher priority Shell rules', async () => {
  const { mobaStandardRules, keywordPresets, mergeKeywordPreset, KeywordHighlighterAddon } = await load()
  const saved = mobaStandardRules.map(rule => ({ ...rule, enabled: true, caseSensitive: !!rule.caseSensitive }))
  const preset = keywordPresets.find(p => p.name.startsWith('Standard + Shell'))
  const rules = mergeKeywordPreset(saved, preset)
  const addon = new KeywordHighlighterAddon(rules)
  assert.equal(addon.highlightChunk('/dev/null'), '\x1b[38;2;18;150;190m/dev/null\x1b[39m')
})

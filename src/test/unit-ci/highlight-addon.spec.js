const { describe, test } = require('node:test')
const assert = require('node:assert/strict')

const loadAddon = () => import('../../client/components/terminal/highlight-addon.js')

const RED = '\u001b[31m'
const GREEN = '\u001b[32m'
const RESET = '\u001b[39m'

function fakeTerminal () {
  const written = []
  return {
    written,
    displayRaw: false,
    write (data) { written.push(data) }
  }
}

describe('keyword highlight addon', () => {
  test('forwards the post-parse callback on every write path', async () => {
    const { KeywordHighlighterAddon } = await loadAddon()
    const pending = []
    const term = { write: (data, callback) => pending.push(callback) }
    let disabled = false
    const addon = new KeywordHighlighterAddon([{ keyword: 'down' }], () => disabled)
    addon.activate(term)
    const afterParse = () => {}
    term.write('down', afterParse)
    disabled = true
    term.write('plain', afterParse)
    term.displayRaw = true
    term.write('raw', afterParse)
    term.write('\x1bPdata\x1b\\', afterParse)
    term.write(Uint8Array.of(65), afterParse)
    assert.deepEqual(pending, Array(5).fill(afterParse))
  })

  test('highlights writes larger than the per-line limit line by line', async () => {
    const { KeywordHighlighterAddon } = await loadAddon()
    const addon = new KeywordHighlighterAddon([{ keyword: '\\bdown\\b', color: 'red' }])
    const term = fakeTerminal()
    addon.activate(term)

    // a coalesced `show running-config`-sized write: many short lines, > 4096 chars
    const lines = Array.from({ length: 400 }, (_, i) => `interface Gi1/0/${i} status down`)
    const chunk = lines.join('\r\n')
    assert.ok(chunk.length > addon.maxHighlightLength)
    term.write(chunk)

    const out = term.written[0]
    assert.equal(out.split(`${RED}down${RESET}`).length - 1, 400)
  })

  test('leaves a single over-long line unhighlighted but still highlights its neighbours', async () => {
    const { KeywordHighlighterAddon } = await loadAddon()
    const addon = new KeywordHighlighterAddon([{ keyword: 'up', color: 'green' }])
    const longLine = 'up ' + 'x'.repeat(addon.maxHighlightLength + 10)
    const out = addon.highlightChunk(`link up\n${longLine}\nlink up`)
    const [first, middle, last] = out.split('\n')

    assert.equal(first, `link ${GREEN}up${RESET}`)
    assert.equal(middle, longLine)
    assert.equal(last, `link ${GREEN}up${RESET}`)
  })

  test('skips writes over the chunk cap entirely', async () => {
    const { KeywordHighlighterAddon } = await loadAddon()
    const addon = new KeywordHighlighterAddon([{ keyword: 'down', color: 'red' }])
    const flood = 'down\n'.repeat(Math.ceil(addon.maxHighlightChunkLength / 5) + 1)
    assert.equal(addon.highlightChunk(flood), flood)
  })

  test('small writes behave as before', async () => {
    const { KeywordHighlighterAddon } = await loadAddon()
    const addon = new KeywordHighlighterAddon([{ keyword: 'down', color: 'red' }])
    assert.equal(addon.highlightChunk('link down'), `link ${RED}down${RESET}`)
  })
})

test('literal matching supports exact RGB, case and whole words', async () => {
  const { KeywordHighlighterAddon } = await loadAddon()
  const addon = new KeywordHighlighterAddon([{ keyword: 'ERR+', color: '#12a0ff', mode: 'literal', caseSensitive: true, wholeWord: true }])
  assert.equal(addon.highlightChunk('ERR+ err+ XERR+'), '\u001b[38;2;18;160;255mERR+\u001b[39m err+ XERR+')
})

test('first configured rule wins overlapping matches and disabled rules are skipped', async () => {
  const { KeywordHighlighterAddon } = await loadAddon()
  const addon = new KeywordHighlighterAddon([
    { keyword: 'bc', color: 'green', mode: 'literal' },
    { keyword: 'abc', color: 'red', mode: 'literal' },
    { keyword: 'tail', color: 'red', mode: 'literal', enabled: false }
  ])
  assert.equal(addon.highlightChunk('abc tail'), `a${GREEN}bc${RESET} tail`)
})

test('preserves terminal SGR around a highlighted match', async () => {
  const { KeywordHighlighterAddon } = await loadAddon()
  const addon = new KeywordHighlighterAddon([{ keyword: 'error', color: 'green', mode: 'literal' }])
  assert.equal(addon.highlightChunk('\u001b[1merror after\u001b[0m'), `\u001b[1m${GREEN}error${RESET} after\u001b[0m`)
  assert.equal(addon.highlightChunk('\u001b[31merror\u001b[39merror'), `\u001b[31merror\u001b[39m${GREEN}error${RESET}`)
})

test('split escape sequences pass through intact and split keywords are not buffered', async () => {
  const { KeywordHighlighterAddon } = await loadAddon()
  const addon = new KeywordHighlighterAddon([{ keyword: '31', color: 'red', mode: 'literal' }, { keyword: 'error', color: 'red', mode: 'literal' }])
  const term = fakeTerminal()
  addon.activate(term)
  term.write('\u001b[')
  term.write('31m')
  term.write('err')
  term.write('or')
  assert.deepEqual(term.written, ['\u001b[', '31m', 'err', 'or'])
})

test('fragmented SGR style is retained after highlighting resumes', async () => {
  const { KeywordHighlighterAddon } = await loadAddon()
  const addon = new KeywordHighlighterAddon([{ keyword: 'error', color: '#12a0ff', mode: 'literal' }])
  const term = fakeTerminal()
  addon.activate(term)
  term.write('\u001b[3')
  term.write('1m')
  term.write('error')
  assert.equal(term.written.join(''), '\u001b[31merror')
})

test('observed standard keywords leave uncolored samples unchanged', async () => {
  const { KeywordHighlighterAddon } = await loadAddon()
  const { keywordPresets } = await import('../../client/common/keyword-presets.js')
  const rules = keywordPresets.find(p => p.name.startsWith('Standard keywords')).keywords
  const addon = new KeywordHighlighterAddon(rules)
  for (const word of ['SUCCESS', 'success', 'enabled', 'warning', 'WARNING', 'WARN', 'disabled', 'error', 'ERROR', 'failed', 'FAILED', 'failure', 'denied', 'false', 'info']) {
    assert.notEqual(addon.highlightChunk(word), word, word)
  }
  for (const word of ['OK', 'ok', 'PASS', 'passed', 'UP', 'DOWN', 'FAIL', 'fatal', 'FATAL', 'timeout', 'DEBUG', 'true']) {
    assert.equal(addon.highlightChunk(word), word, word)
  }
})

test('observed output line matches sampled true colors', async () => {
  const { KeywordHighlighterAddon } = await loadAddon()
  const { keywordPresets } = await import('../../client/common/keyword-presets.js')
  const addon = new KeywordHighlighterAddon(keywordPresets.find(p => p.name.startsWith('Standard keywords')).keywords)
  const line = 'SUCCESS success enabled warning WARNING WARN disabled error ERROR failed FAILED failure denied false info OK ok PASS passed UP DOWN FAIL fatal FATAL timeout DEBUG true'
  const g = '\u001b[38;2;24;237;147m'
  const y = '\u001b[38;2;222;220;18m'
  const r = '\u001b[38;2;255;96;96m'
  const c = '\u001b[38;2;24;237;147m'
  const expected = `${g}SUCCESS${RESET} ${g}success${RESET} ${g}enabled${RESET} ${y}warning${RESET} ${y}WARNING${RESET} ${y}WARN${RESET} ${y}disabled${RESET} ${r}error${RESET} ${r}ERROR${RESET} ${r}failed${RESET} ${r}FAILED${RESET} ${r}failure${RESET} ${r}denied${RESET} ${r}false${RESET} ${c}info${RESET} OK ok PASS passed UP DOWN FAIL fatal FATAL timeout DEBUG true`
  assert.equal(addon.highlightChunk(line), expected)
})

test('xterm preserves existing attributes through keyword highlighting', async () => {
  const { Terminal } = require('@xterm/headless')
  const { KeywordHighlighterAddon } = await loadAddon()
  const term = new Terminal({ allowProposedApi: true, cols: 40, rows: 3 })
  const addon = new KeywordHighlighterAddon([{ keyword: 'error', color: '#ff6060', mode: 'literal' }])
  addon.activate(term)
  const write = data => new Promise(resolve => term.write(data, resolve))
  try {
    // Bytes bypass the addon's string SGR tracker, as can occur in terminal IO.
    await write(Uint8Array.from(Buffer.from('\u001b[1;3;4;44m')))
    await write('error tail')
    const line = term.buffer.active.getLine(0)
    const keyword = line.getCell(0)
    const following = line.getCell(6)
    for (const cell of [keyword, following]) {
      assert.ok(cell.isBold())
      assert.ok(cell.isItalic())
      assert.ok(cell.isUnderline())
      assert.equal(cell.getBgColor(), 4)
    }
    assert.equal(keyword.getFgColor(), 0xff6060)
    assert.equal(following.isFgDefault(), true)
  } finally {
    addon.dispose()
    term.dispose()
  }
})

test('foreground tracking survives binary input, disabled mode and oversized writes', async () => {
  const { KeywordHighlighterAddon } = await loadAddon()
  let disabled = false
  const addon = new KeywordHighlighterAddon([{ keyword: 'error', color: '#ff6060', mode: 'literal' }], () => disabled)
  const term = fakeTerminal()
  addon.activate(term)
  term.write(Uint8Array.from(Buffer.from('\u001b[31m')))
  term.write('error')
  assert.equal(term.written[1], 'error')
  disabled = true
  term.write('\u001b[39m')
  disabled = false
  term.write('error')
  assert.equal(term.written[3], '\u001b[38;2;255;96;96merror\u001b[39m')
  term.write('\u001b[32m' + 'x'.repeat(addon.maxHighlightChunkLength))
  term.write('error')
  assert.equal(term.written[5], 'error')
  term.write('\u001b[39m' + 'x'.repeat(addon.maxHighlightLength))
  term.write('error')
  assert.equal(term.written[7], '\u001b[38;2;255;96;96merror\u001b[39m')
})

test('colon SGR is never modified and explicit foreground remains intact', async () => {
  const { KeywordHighlighterAddon } = await loadAddon()
  const term = fakeTerminal()
  const addon = new KeywordHighlighterAddon([{ keyword: 'error', color: 'red', mode: 'literal' }])
  addon.activate(term)
  term.write('\u001b[38:2::20:30:40merror\u001b[39merror')
  assert.equal(term.written[0], '\u001b[38:2::20:30:40merror\u001b[39m\u001b[31merror\u001b[39m')
})

test('Moba theme keeps ANSI bold glyphs at regular weight', async () => {
  const { Terminal } = require('@xterm/headless')
  const { boldFontWeightForTheme } = await import('../../client/components/terminal/terminal-font-options.mjs')
  const term = new Terminal({ fontWeightBold: boldFontWeightForTheme('mobaxterm'), drawBoldTextInBrightColors: true })
  try {
    assert.equal(term.options.fontWeightBold, 'normal')
    assert.equal(term.options.drawBoldTextInBrightColors, true)
    term.options.fontWeightBold = boldFontWeightForTheme('default')
    assert.equal(term.options.fontWeightBold, 'bold')
  } finally { term.dispose() }
})

test('Moba observed mixed case and hyphenated identifier boundaries', async () => {
  const { KeywordHighlighterAddon } = await loadAddon()
  const { keywordPresets } = await import('../../client/common/keyword-presets.js')
  const addon = new KeywordHighlighterAddon(keywordPresets.find(p => p.name.startsWith('Standard keywords')).keywords)
  const red = '\u001b[38;2;255;96;96m'
  assert.equal(addon.highlightChunk('error Error eRrOr (error) xerror error_code error-code'), `${red}error${RESET} ${red}Error${RESET} ${red}eRrOr${RESET} (${red}error${RESET}) xerror error_code error-code`)
})

test('Moba preset preserves explicit styles and resumes after style reset', async () => {
  const { KeywordHighlighterAddon } = await loadAddon()
  const { keywordPresets } = await import('../../client/common/keyword-presets.js')
  const rules = keywordPresets.find(p => p.name.startsWith('Standard keywords')).keywords
  const addon = new KeywordHighlighterAddon(rules)
  const red = '\u001b[38;2;255;96;96m'
  const cyan = '\u001b[38;2;24;237;147m'
  const plain = `MMMMMMMMMM ${red}error${RESET} ${cyan}info${RESET}`
  assert.equal(addon.highlightChunk('MMMMMMMMMM error info'), plain)
  assert.equal(addon.highlightChunk('\u001b[1mMMMMMMMMMM error info\u001b[0m error info'), `\u001b[1mMMMMMMMMMM error info\u001b[0m ${red}error${RESET} ${cyan}info${RESET}`)
  assert.equal(addon.highlightChunk('\u001b[4merror\u001b[24merror'), `\u001b[4merror\u001b[24m${red}error${RESET}`)
  assert.equal(addon.highlightChunk('\u001b[1merror\u001b[22merror'), `\u001b[1merror\u001b[22m${red}error${RESET}`)
  assert.equal(addon.highlightChunk('\u001b[4:3merror\u001b[4:0merror'), `\u001b[4:3merror\u001b[4:0m${red}error${RESET}`)
})

test('custom rules retain their original boundary and bold behavior', async () => {
  const { KeywordHighlighterAddon } = await loadAddon()
  const addon = new KeywordHighlighterAddon([{ keyword: 'error', color: 'red', mode: 'literal', wholeWord: true }])
  assert.equal(addon.highlightChunk('\u001b[1merror-code\u001b[0m'), `\u001b[1m${RED}error${RESET}-code\u001b[0m`)
})

test('reapplying the standard preset upgrades matching old rules but preserves custom rules', async () => {
  const { keywordPresets, mergeKeywordPreset } = await import('../../client/common/keyword-presets.js')
  const preset = keywordPresets.find(p => p.name.startsWith('Standard keywords'))
  const existing = [{ keyword: 'error', color: '#ff6060', mode: 'literal', wholeWord: true }, { keyword: 'info', color: 'blue', mode: 'literal', wholeWord: true }]
  const merged = mergeKeywordPreset(existing, preset)
  assert.equal(merged.find(rule => rule.keyword === 'error').mobaStandard, true)
  assert.deepEqual(merged.find(rule => rule.keyword === 'info'), existing[1])
  assert.equal(existing[0].mobaStandard, undefined)
})

test('xterm cells match observed standard boundaries and styled output', async () => {
  const { Terminal } = require('@xterm/headless')
  const { KeywordHighlighterAddon } = await loadAddon()
  const { keywordPresets } = await import('../../client/common/keyword-presets.js')
  const term = new Terminal({ allowProposedApi: true, cols: 100, rows: 3 })
  const addon = new KeywordHighlighterAddon(keywordPresets.find(p => p.name.startsWith('Standard keywords')).keywords)
  addon.activate(term)
  const write = data => new Promise(resolve => term.write(data, resolve))
  try {
    await write('error Error eRrOr (error) xerror error_code error-code\r\n')
    await write('\u001b[1mMMMMMMMMMM error info\u001b[0m')
    const plain = term.buffer.active.getLine(0)
    for (const index of [0, 6, 12, 19]) assert.equal(plain.getCell(index).getFgColor(), 0xff6060)
    for (const index of [27, 33, 44]) assert.equal(plain.getCell(index).isFgDefault(), true)
    const bold = term.buffer.active.getLine(1)
    for (const index of [11, 17]) {
      assert.equal(bold.getCell(index).isFgDefault(), true)
      assert.ok(bold.getCell(index).isBold())
    }
  } finally {
    addon.dispose()
    term.dispose()
  }
})

test('Moba style tracking survives fragmented and binary SGR writes', async () => {
  const { KeywordHighlighterAddon } = await loadAddon()
  const { keywordPresets } = await import('../../client/common/keyword-presets.js')
  const term = fakeTerminal()
  const addon = new KeywordHighlighterAddon(keywordPresets.find(p => p.name.startsWith('Standard keywords')).keywords)
  addon.activate(term)
  term.write('\u001b[')
  term.write('1m')
  term.write('error')
  assert.equal(term.written[2], 'error')
  term.write(Uint8Array.from(Buffer.from('\u001b[0m')))
  term.write('error')
  assert.equal(term.written[4], '\u001b[38;2;255;96;96merror\u001b[39m')
})

test('updates keyword rules on an already connected terminal', async () => {
  const { KeywordHighlighterAddon } = await loadAddon()
  let rules = []
  const term = fakeTerminal()
  const addon = new KeywordHighlighterAddon(rules, () => false, () => rules)
  addon.activate(term)
  term.write('error')
  rules = [{ keyword: 'error', color: '#ff6060', mode: 'literal' }]
  term.write('error')
  assert.deepEqual(term.written, ['error', '\u001b[38;2;255;96;96merror\u001b[39m'])
})

test('reference preset prioritizes full phrases and explicit refusal precedence', async () => {
  const { KeywordHighlighterAddon } = await loadAddon()
  const { keywordPresets } = await import('../../client/common/keyword-presets.js')
  const addon = new KeywordHighlighterAddon(keywordPresets.find(p => p.name.startsWith('Standard keywords')).keywords)
  const r = '\u001b[38;2;255;96;96m'
  const y = '\u001b[38;2;222;220;18m'
  const c = '\u001b[38;2;24;237;147m'
  const line = 'access denied connection refused file not found low memory last failed login:'
  const expected = `${r}access denied${RESET} ${r}connection refused${RESET} ${y}file not found${RESET} ${y}low memory${RESET} ${c}last failed login:${RESET}`
  assert.equal(addon.highlightChunk(line), expected)
})

test('reference booleans are context sensitive and respect screenshots', async () => {
  const { KeywordHighlighterAddon } = await loadAddon()
  const { keywordPresets } = await import('../../client/common/keyword-presets.js')
  const addon = new KeywordHighlighterAddon(keywordPresets.find(p => p.name.startsWith('Standard keywords')).keywords)
  const g = '\u001b[38;2;24;237;147m'
  const r = '\u001b[38;2;255;96;96m'
  assert.equal(addon.highlightChunk('OK ok FAIL true yes no status=true result=ok check=no false'), `OK ok FAIL true yes no status=${g}true${RESET} result=${g}ok${RESET} check=${r}no${RESET} ${r}false${RESET}`)
})

test('reference addresses are colored as bounded tokens', async () => {
  const { KeywordHighlighterAddon } = await loadAddon()
  const { keywordPresets } = await import('../../client/common/keyword-presets.js')
  const addon = new KeywordHighlighterAddon(keywordPresets.find(p => p.name.startsWith('Standard keywords')).keywords)
  const w = '\u001b[4m'
  const m = '\u001b[38;2;255;77;255m'
  assert.equal(addon.highlightChunk('https://host.test/path?q=value localhost 192.168.1.4 null none 999.2.3.4 error-code error&x'), `${w}https://host.test/path?q=value\u001b[24m ${m}localhost${RESET} ${m}192.168.1.4${RESET} ${m}null${RESET} ${m}none${RESET} 999.2.3.4 error-code error&x`)
})

test('reference preset upgrades old defaults without changing custom priorities', async () => {
  const { KeywordHighlighterAddon } = await loadAddon()
  const { keywordPresets, mergeKeywordPreset } = await import('../../client/common/keyword-presets.js')
  const preset = keywordPresets.find(p => p.name.startsWith('Standard keywords'))
  const custom = { keyword: 'personal', color: 'blue', mode: 'literal', wholeWord: true }
  const old = { keyword: 'failed', color: '#ff6060', mode: 'literal', wholeWord: true, mobaStandard: true }
  const merged = mergeKeywordPreset([old, custom], preset)
  assert.deepEqual(merged[0], custom)
  assert.equal(merged.filter(rule => rule.keyword === 'failed').length, 1)
  assert.deepEqual(mergeKeywordPreset(merged, preset), merged)
  const addon = new KeywordHighlighterAddon(merged)
  assert.equal(addon.highlightChunk('connection failed'), '\u001b[38;2;255;96;96mconnection failed\u001b[39m')
})

test('reference markers and ordinary state words use intended colors', async () => {
  const { KeywordHighlighterAddon } = await loadAddon()
  const { keywordPresets } = await import('../../client/common/keyword-presets.js')
  const addon = new KeywordHighlighterAddon(keywordPresets.find(p => p.name.startsWith('Standard keywords')).keywords)
  const r = '\u001b[38;2;255;96;96m'
  const y = '\u001b[38;2;222;220;18m'
  const c = '\u001b[38;2;24;237;147m'
  const g = '\u001b[38;2;24;237;147m'
  assert.equal(addon.highlightChunk('(EE) (WW) (II) not allowed accepted deprecated loading'), `${r}(EE)${RESET} ${y}(WW)${RESET} ${c}(II)${RESET} ${r}not allowed${RESET} ${g}accepted${RESET} ${y}deprecated${RESET} ${c}loading${RESET}`)
})

test('reference matching stays bounded on long input and respects ANSI styling', { timeout: 3000 }, async () => {
  const { KeywordHighlighterAddon } = await loadAddon()
  const { keywordPresets } = await import('../../client/common/keyword-presets.js')
  const addon = new KeywordHighlighterAddon(keywordPresets.find(p => p.name.startsWith('Standard keywords')).keywords)
  const input = 'http://' + 'a'.repeat(4000) + '!'
  const before = Date.now()
  addon.highlightChunk(input)
  assert.ok(Date.now() - before < 2000)
  assert.equal(addon.highlightChunk('\u001b[1mconnection refused https://test.org\u001b[0m'), '\u001b[1mconnection refused https://test.org\u001b[0m')
})

test('terminal font uses the 8px default and respects existing and bookmark settings', async () => {
  const { Terminal } = require('@xterm/headless')
  const { resolveTerminalFont } = await import('../../client/components/terminal/terminal-font-options.mjs')
  const defaults = require('../../app/common/default-setting')
  const font = resolveTerminalFont({}, defaults)
  assert.equal(font.fontSize, 8)
  assert.equal(font.fontFamily, 'MobaFont, Consolas, monospace')
  const term = new Terminal(font)
  try {
    assert.equal(term.options.fontSize, 8)
    assert.equal(resolveTerminalFont({}, { ...defaults, fontSize: 16 }).fontSize, 16)
    assert.equal(resolveTerminalFont({ fontSize: 15 }, defaults).fontSize, 15)
  } finally { term.dispose() }
})

test('startup upgrades old Moba defaults without changing custom settings or priorities', async () => {
  const { mobaStandardRules, previousMobaStandardRules, applyDefaultKeywordRules } = await import('../../client/common/moba-standard-rules.js')
  const info = previousMobaStandardRules.find(rule => rule.keyword === 'info')
  const url = previousMobaStandardRules.find(rule => rule.keyword.startsWith('https?'))
  assert.equal(info.color, '#54ccef')
  assert.equal(url.color, '#cccccc')
  const disabled = { ...info, enabled: false }
  const personal = { ...info, color: '#123456' }
  const custom = { keyword: 'info', color: '#54ccef', mode: 'literal' }
  const config = { keywords: [disabled, personal, { ...url }, { ...info }, custom], zoom: 1.2 }
  const upgraded = applyDefaultKeywordRules(config)
  assert.deepEqual(upgraded.keywords, [
    disabled, personal, mobaStandardRules.find(rule => rule.keyword === url.keyword),
    mobaStandardRules.find(rule => rule.keyword === 'info'), custom
  ])
  assert.equal(upgraded.zoom, config.zoom)
  assert.equal(config.keywords[2].color, '#cccccc')
  assert.equal(applyDefaultKeywordRules(upgraded), upgraded)
  const empty = { keywords: [] }
  assert.equal(applyDefaultKeywordRules(empty), empty)
})

test('Moba filename highlight preserves saved color and does not recolor other ANSI content', async () => {
  const { KeywordHighlighterAddon } = await loadAddon()
  const { mobaStandardRules } = await import('../../client/common/moba-standard-rules.js')
  const exact = mobaStandardRules.find(rule => rule.keyword === 'BSDmakefile')
  const cyan = '\u001b[38;5;6m'
  const input = cyan + 'text BSDmakefile bsdmakefile'
  const custom = new KeywordHighlighterAddon([{ ...exact, color: '#123456' }], undefined, undefined, () => true)
  assert.equal(custom.highlightChunk(input), cyan + 'text \u001b[38;2;18;52;86mBSDmakefile' + cyan + ' bsdmakefile')
  const unrelated = new KeywordHighlighterAddon([{ ...exact, keyword: 'other' }], undefined, undefined, () => true)
  assert.equal(unrelated.highlightChunk(input), input)
  const disabled = new KeywordHighlighterAddon([{ ...exact, enabled: false }], undefined, undefined, () => true)
  assert.equal(disabled.highlightChunk(input), input)
})

test('all Moba compatibility presets can be applied and render their actual samples without replacing ANSI colors', async () => {
  const { KeywordHighlighterAddon } = await loadAddon()
  const { keywordPresets, mergeKeywordPreset } = await import('../../client/common/keyword-presets.js')
  const { validateKeywordRules, parseKeywordImport } = await import('../../client/common/keyword-rules.js')
  const samples = [
    ['Standard keywords', 'connection refused', [255, 96, 96], 'connection refused'],
    ['Standard + Shell', 'echo $HOME', [222, 220, 18], '$HOME'],
    ['Unix Shell', 'echo hello # comment', [24, 237, 147], '# comment'],
    ['Cisco', 'interface Gi0/1', [255, 77, 255], 'Gi0/1'],
    ['Perl', 'my $value', [222, 220, 18], '$value'],
    ['SQL', 'SELECT value FROM t', [255, 77, 255], 'SELECT']
  ]
  for (const [mode, sample, rgb, token] of samples) {
    const preset = keywordPresets.find(p => p.name.startsWith(mode))
    const rules = validateKeywordRules(mergeKeywordPreset([], preset))
    assert.deepEqual(parseKeywordImport(JSON.stringify(rules)), rules)
    const addon = new KeywordHighlighterAddon(rules)
    assert.ok(addon.highlightChunk(sample).includes('\u001b[38;2;' + rgb.join(';') + 'm' + token + RESET), mode)
    const styled = '\u001b[35m' + sample
    assert.equal(addon.highlightChunk(styled), styled, mode)
  }
})

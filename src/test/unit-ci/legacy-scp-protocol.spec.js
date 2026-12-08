const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { buildDirectoryCommand, parseDirectoryOutput, quoteRemotePath, buildListingSshArgs, buildLegacyScpOperand, validateLocalPath, MAX_LIST_BYTES } = require('../../app/server/legacy-scp-protocol')

test('POSIX directory framing preserves spaces, quotes and shell metacharacters', { skip: process.platform === 'win32' ? 'Requires a POSIX shell and filesystem' : false }, () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'scp-shell-'))
  const dir = path.join(root, "folder ' $(echo injected); name")
  fs.mkdirSync(dir)
  const names = ['normal', 'two words', "single'quote", '$(touch SENTINEL)', '-leading', '.hidden', 'line\nbreak']
  try {
    for (const n of names) fs.writeFileSync(path.join(dir, n), 'x')
    fs.mkdirSync(path.join(dir, 'a directory'))
    const output = execFileSync('/bin/sh', ['-c', buildDirectoryCommand(dir)], { cwd: root })
    const entries = parseDirectoryOutput(output)
    assert.deepEqual(entries.map(e => e.name).sort(), [...names, 'a directory'].sort())
    assert.equal(entries.find(e => e.name === 'a directory').type, 'd')
    assert.equal(fs.existsSync(path.join(root, 'SENTINEL')), false)
    assert.equal(fs.existsSync(path.join(dir, 'SENTINEL')), false)
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

test('untrusted or incomplete remote listing fails closed', () => {
  for (const input of ['d\0..\0END\0', '-\0a/b\0END\0', '-\0x\0', '-\0x\0-\0x\0END\0', 'z\0a\0END\0']) assert.throws(() => parseDirectoryOutput(Buffer.from(input)))
  assert.throws(() => parseDirectoryOutput(Buffer.concat([Buffer.from('-\0'), Buffer.from([0xff, 0]), Buffer.from('END\0')])))
  assert.throws(() => parseDirectoryOutput(Buffer.alloc(MAX_LIST_BYTES + 1)))
})

test('SSH browse args preserve strict host key verification and no credentials', () => {
  const args = buildListingSshArgs({ host: 'board.example', username: 'engineer', port: 22, password: 'secret' }, "/tmp/a ' b")
  assert.ok(args.includes('StrictHostKeyChecking=yes'))
  assert.ok(args.includes('BatchMode=yes'))
  assert.ok(!JSON.stringify(args).includes('secret'))
  assert.ok(args.at(-1).includes("'\\''"))
  assert.throws(() => buildListingSshArgs({ host: '-bad' }, '/tmp'))
})

test('legacy SCP operand quotes shell syntax and rejects record-breaking names', () => {
  assert.equal(quoteRemotePath("/tmp/a'b"), "'/tmp/a'\\''b'")
  assert.equal(buildLegacyScpOperand('board.example', "/tmp/a' $(touch x)"), "board.example:/tmp/a\\'\\ \\$\\(touch\\ x\\)")
  assert.equal(buildLegacyScpOperand('2001:db8::1', '/tmp/a b'), '[2001:db8::1]:/tmp/a\\ b')
  for (const p of ['relative', '/tmp/a\0b', '/tmp/a\nb']) assert.throws(() => buildLegacyScpOperand('board', p))
  assert.throws(() => validateLocalPath('relative', 'linux'))
  assert.equal(validateLocalPath('C:\\folder\\a b.txt', 'win32'), 'C:\\folder\\a b.txt')
})

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { buildScpArgs, resolveOpenSshExecutable } = require('../../app/server/session-openssh')
const file = { isFile: () => true, isSymbolicLink: () => false }
const options = { host: '192.0.2.1', port: 2222, username: 'board', scpFiles: ['/tmp/file with spaces'], scpRemotePath: '/tmp/board' }
test('legacy SCP uses discrete arguments, validates host and never passes credentials', () => {
  const args = buildScpArgs({ ...options, password: 'secret' }, 'linux', () => file)
  assert.deepEqual(args, ['-O', '-P', '2222', '-o', 'User=board', '--', '/tmp/file with spaces', '192.0.2.1:/tmp/board/'])
  assert.ok(!args.includes('secret'))
  assert.throws(() => buildScpArgs({ ...options, host: '-bad' }, 'linux', () => file))
})
test('SCP blocks shell expansion, traversal, directories and non-absolute files', () => {
  for (const remote of ['/tmp/$(touch x)', '/tmp/../etc', '/tmp/a b', 'relative', '/tmp/x;touch']) assert.throws(() => buildScpArgs({ ...options, scpRemotePath: remote }, 'linux', () => file))
  assert.throws(() => buildScpArgs({ ...options, scpFiles: ['relative'] }, 'linux', () => file))
  assert.throws(() => buildScpArgs(options, 'linux', () => ({ isFile: () => false })))
  assert.throws(() => buildScpArgs(options, 'linux', () => ({ isFile: () => true, isSymbolicLink: () => true })))
  assert.throws(() => buildScpArgs({ ...options, proxy: { host: 'bad' } }, 'linux', () => file))
})
test('Windows scp resolver prefers bundled executable', () => {
  const resolved = resolveOpenSshExecutable('scp', { platform: 'win32', resourcesPath: 'D:\\app\\resources', env: { SystemRoot: 'C:\\Windows' }, stat: () => file })
  assert.equal(resolved, 'D:\\app\\resources\\openssh\\scp.exe')
})

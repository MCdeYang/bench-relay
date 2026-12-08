const assert = require('node:assert/strict')
const { test } = require('node:test')
const { listWindowsDriveRoots, parseWindowsDriveRoots } = require('../../app/common/windows-drive-roots')

test('Windows drive output unions local, mapped network and remembered letters without probing the shares', async () => {
  const list = await listWindowsDriveRoots(async (exe, args, options) => {
    assert.equal(exe, 'powershell.exe')
    assert.equal(options.windowsHide, true)
    const script = Buffer.from(args.at(-1), 'base64').toString('utf16le')
    assert.match(script, /GetLogicalDrives/)
    assert.match(script, /HKCU:\\Network/)
    return { stdout: 'C:\\\r\nE:\\\r\nz:\\\r\nZ:\r\nR:\r\nTemp:\\\r\n\\\\server\\share\r\n' }
  })
  assert.deepEqual(list, ['C:', 'E:', 'R:', 'Z:'])
})

test('Windows drive parser ignores invalid lines and normalizes alphabetic names', () => {
  assert.deepEqual(parseWindowsDriveRoots(' x:/\nD:\\\nD:\nC:\\Folder\n\n7:\n'), ['D:', 'X:'])
})

test('Windows reports native logical drives on the current machine', { skip: process.platform !== 'win32' }, async () => {
  const roots = await listWindowsDriveRoots()
  assert.ok(roots.includes((process.env.SystemDrive || 'C:').toUpperCase()))
})

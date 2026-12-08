const { test } = require('node:test')
const assert = require('node:assert/strict')

test('one saved-site chooser selects transport without changing the file manager pane', async () => {
  const { openFileSite } = await import('../../client/common/open-file-site.js')
  const { fileSiteProtocol, selectFileTransport } = await import('../../client/common/file-site-protocol.js')
  const sites = [{ id: 'sftp-site' }, { id: 'scp-site', fileProtocol: 'scp' }]
  const store = {
    tabs: [],
    onSelectBookmark (id) {
      const site = sites.find(site => site.id === id)
      this.tabs.push({ ...site, id: id + '-tab', srcId: id })
    }
  }
  const sftp = { name: 'sftp' }
  const scp = { name: 'scp' }
  const factories = [() => scp, () => sftp]
  for (const site of sites) assert.equal(openFileSite(store, site.id), site.id + '-tab')
  assert.deepEqual(store.tabs.map(tab => tab.pane), ['fileManager', 'fileManager'])
  assert.deepEqual(store.tabs.map(fileSiteProtocol), ['sftp', 'scp'])
  assert.deepEqual(store.tabs.map(tab => selectFileTransport(tab, undefined, ...factories)), [sftp, scp])
  assert.equal(selectFileTransport({ fileProtocol: 'scp' }, 'ftp', ...factories), sftp)
  assert.throws(() => selectFileTransport(store.tabs[1], undefined, () => { throw new Error('no SCP') }, factories[1]), /no SCP/)
})

test('SCP queue accepts file uploads and downloads but rejects directory and remote moves', async () => {
  const { unsupportedScpTransfer } = await import('../../client/common/file-site-protocol.js')
  const upload = { typeFrom: 'local', typeTo: 'remote' }
  const download = { typeFrom: 'remote', typeTo: 'local' }
  for (const item of [upload, download]) {
    assert.equal(unsupportedScpTransfer({ ...item, fromFile: { isDirectory: false } }), '')
    assert.ok(unsupportedScpTransfer({ ...item, fromFile: { isDirectory: true } }))
    assert.ok(unsupportedScpTransfer({ ...item, operation: 'mv' }))
  }
  assert.ok(unsupportedScpTransfer({ typeFrom: 'remote', typeTo: 'remote', operation: 'cp' }))
  assert.equal(unsupportedScpTransfer({ typeFrom: 'local', typeTo: 'local', operation: 'mv', fromFile: { isDirectory: true } }), '')
})

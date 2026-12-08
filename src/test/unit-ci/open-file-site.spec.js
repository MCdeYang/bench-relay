const { test } = require('node:test')
const assert = require('node:assert/strict')

test('file site opens the selected bookmark in its own file-manager tab', async () => {
  const { openFileSite } = await import('../../client/common/open-file-site.js')
  const old = { id: 'previous', pane: 'terminal' }
  const store = { tabs: [old], onSelectBookmark (id) { this.tabs.push({ id: 'fresh', srcId: id, pane: 'terminal' }) } }
  assert.equal(openFileSite(store, 'site-2'), 'fresh')
  assert.equal(store.tabs[1].srcId, 'site-2')
  assert.equal(store.tabs[1].pane, 'fileManager')
  assert.equal(store.tabs[1].openFileManager, true)
  assert.deepEqual(old, { id: 'previous', pane: 'terminal' })
})

test('a missing site does not modify an existing tab', async () => {
  const { openFileSite } = await import('../../client/common/open-file-site.js')
  const store = { tabs: [{ id: 'old', srcId: 'missing' }], onSelectBookmark () {} }
  assert.equal(openFileSite(store, 'missing'), undefined)
  assert.equal(store.tabs[0].pane, undefined)
})

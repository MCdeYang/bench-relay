// Reuse the saved SSH bookmark without copying credentials to a new store.
export function openFileSite (store, id) {
  const before = new Set(store.tabs.map(tab => tab.id))
  store.onSelectBookmark(id)
  const tab = store.tabs.find(item => !before.has(item.id) && item.srcId === id)
  if (tab) {
    tab.openFileManager = true
    tab.pane = 'fileManager'
  }
  return tab?.id
}

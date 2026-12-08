// WIP adapter for the existing file-manager model. This module is not routed
// to a websocket or exposed in the UI until its ownership and UX are verified.
const path = require('path')
const { InteractiveLegacyScpBrowser } = require('./legacy-scp-interactive-browser')
const { startInteractiveTransfer } = require('./legacy-scp-interactive-transfer')
const { LegacyScpAuthBroker } = require('./legacy-scp-auth-broker')
const { validateRemotePath } = require('./legacy-scp-protocol')

class LegacyScpSession {
  constructor (site, emit, dependencies = {}) {
    this.browser = new InteractiveLegacyScpBrowser(site, dependencies.browser)
    // Bind the transfer factory to this site's immutable, credential-free
    // snapshot. No later site switch can replace its host or identity.
    const snapshot = this.browser.site
    this.broker = new LegacyScpAuthBroker(this.browser, emit, {
      startTransfer: (request, { onPrompt }) => startInteractiveTransfer(snapshot, request, { ...dependencies.transfer, onPrompt })
    })
    this.closed = false
  }

  async connect () {
    if (this.closed) throw new Error('SCP site closed')
    return { username: this.browser.site.username }
  }

  async getHomeDir () { return '/' }

  startList (remotePath) {
    validateRemotePath(remotePath)
    return this.broker.list(remotePath)
  }

  async list (remotePath) { return this.startList(remotePath).result }

  async stat (remotePath) {
    validateRemotePath(remotePath)
    if (remotePath === '/') return { isDirectory: true, type: 'd' }
    const parent = path.posix.dirname(remotePath)
    const name = path.posix.basename(remotePath)
    const match = (await this.list(parent)).find(item => item.name === name)
    if (!match) { const error = new Error('No such file'); error.code = 'ENOENT'; throw error }
    // The bounded listing supplies type only; do not invent permissions, size, or timestamps.
    return { isDirectory: match.type === 'd', isSymbolicLink: match.type === 'l', type: match.type }
  }

  async lstat (remotePath) { return this.stat(remotePath) }

  clearAuthentication () { this.broker.clearPassword() }
  input (id, text) { this.broker.input(id, text) }
  cancel (id) { return this.broker.cancel(id) }
  transfer (request) { return this.broker.transfer(request) }

  close () {
    if (this.closed) return
    this.closed = true
    this.broker.close()
  }
}
module.exports = { LegacyScpSession }

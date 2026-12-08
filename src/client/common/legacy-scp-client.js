// Desktop-only legacy SCP adapter. The caller owns the socket and dialogs;
// authentication input is sent directly and is never retained here.
import generate from './uid.js'

export class LegacyScpClient {
  constructor (ws, { prompt, confirmUpload } = {}) {
    this.ws = ws
    this.prompt = prompt
    this.confirmUpload = confirmUpload
    this.pending = new Map()
    this.operations = new Map()
    this.closed = false
    this.onMessage = this.onMessage.bind(this)
    ws.addEventListener('message', this.onMessage)
    ws.onclose = () => this.failAll(new Error('SCP connection closed'))
  }

  onMessage (event) {
    let message
    try { message = JSON.parse(event.data) } catch { return }
    const { action, requestId, operationId } = message
    if (action === 'scp-started') {
      const pending = this.pending.get(requestId)
      if (!pending) return
      pending.operationId = operationId
      this.operations.set(operationId, requestId)
      if (pending.cancelled) this.ws.s({ action: 'scp-cancel', operationId })
    } else if (action === 'scp-auth-output') {
      if (!this.operations.has(message.id)) return
      if (message.prompt) this.prompt?.({ operationId: message.id, prompt: message.prompt })
    } else if (action === 'scp-auth-notice') {
      if (this.operations.has(message.id) && message.warning === 'post-quantum') this.prompt?.({ warning: message.warning })
    } else if (action === 'scp-complete' || action === 'scp-rejected') {
      const pending = this.pending.get(requestId)
      if (!pending) return
      this.pending.delete(requestId)
      if (pending.operationId) this.operations.delete(pending.operationId)
      this.prompt?.({ operationId: pending.operationId, done: true })
      if (message.error) pending.reject(new Error(message.error))
      else pending.resolve(message.data)
    }
  }

  start (action, fields) {
    if (this.closed) throw new Error('SCP connection closed')
    const requestId = generate() + generate()
    let pending
    const result = new Promise((resolve, reject) => {
      pending = { resolve, reject, cancelled: false }
      this.pending.set(requestId, pending)
      try { this.ws.s({ action, requestId, ...fields }) } catch (error) {
        this.pending.delete(requestId)
        reject(error)
      }
    })
    return {
      result,
      cancel: () => {
        if (!this.pending.has(requestId) || pending.cancelled) return
        pending.cancelled = true
        if (pending.operationId) this.ws.s({ action: 'scp-cancel', operationId: pending.operationId })
      }
    }
  }

  input (operationId, text) {
    if (!this.operations.has(operationId) || typeof text !== 'string') throw new Error('SCP prompt expired')
    this.ws.s({ action: 'scp-auth-input', operationId, input: text })
  }

  cancel (operationId) {
    if (this.operations.has(operationId)) this.ws.s({ action: 'scp-cancel', operationId })
  }

  clearAuthentication () {
    if (!this.closed) this.ws.s({ action: 'scp-clear-auth' })
  }

  async connect (site) { return { username: site.username } }
  async getHomeDir () { return '/' }
  list (remotePath) { return this.start('scp-list', { remotePath }).result }
  async stat (remotePath) {
    if (remotePath === '/') return { type: 'd', isDirectory: true }
    const last = remotePath.lastIndexOf('/')
    const directory = remotePath.slice(0, last) || '/'
    const name = remotePath.slice(last + 1)
    const entry = (await this.list(directory)).find(item => item.name === name)
    if (!entry) throw new Error('No such file')
    return { type: entry.type, isDirectory: entry.type === 'd', isSymbolicLink: entry.type === 'l' }
  }

  lstat (remotePath) { return this.stat(remotePath) }

  async transfer (direction, { localPath, remotePath, isDirectory, onEnd, onError }) {
    if (isDirectory) throw new Error('Traditional SCP directory transfer is not supported yet')
    if (direction === 'upload' && !(await this.confirmUpload?.({ localPath, remotePath }))) throw new Error('SCP upload cancelled')
    const operation = this.start('scp-transfer', { direction, localPath, remotePath, ...(direction === 'upload' ? { confirmRemoteOverwrite: true } : {}) })
    operation.result.then(data => onEnd?.(data), error => onError?.(error))
    return { destroy: operation.cancel, pause: operation.cancel, resume: () => {} }
  }

  upload (options) { return this.transfer('upload', options) }
  download (options) { return this.transfer('download', options) }

  failAll (error) {
    if (this.closed) return
    this.closed = true
    for (const pending of this.pending.values()) pending.reject(error)
    this.pending.clear()
    this.operations.clear()
    this.prompt?.({ done: true, all: true })
  }

  destroy () {
    if (this.closed) return
    this.failAll(new Error('SCP site closed'))
    this.ws.removeEventListener('message', this.onMessage)
    this.ws.close()
  }
}

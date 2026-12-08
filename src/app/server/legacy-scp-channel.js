// WIP per-site message adapter. It is not yet registered on the application's
// websocket routes; the owning site must exclusively own this instance.
const { LegacyScpSession } = require('./legacy-scp-session')

class LegacyScpChannel {
  constructor (site, send, { makeSession } = {}) {
    if (typeof send !== 'function') throw new Error('Missing SCP channel output')
    this.send = send
    this.closed = false
    this.active = new Map()
    const emit = event => { if (!this.closed) this.send(event) }
    this.session = makeSession ? makeSession(site, emit) : new LegacyScpSession(site, emit)
  }

  handle (message) {
    if (this.closed) throw new Error('SCP channel closed')
    if (!message || typeof message !== 'object') throw new Error('Invalid SCP message')
    const { action, operationId } = message
    if (action === 'scp-clear-auth') {
      this.session.clearAuthentication()
      return
    }
    if (action === 'scp-auth-input') {
      if (typeof operationId !== 'string' || typeof message.input !== 'string' || message.input.length > 4096) throw new Error('Invalid SCP input')
      if (!this.active.has(operationId)) throw new Error('Unknown or expired SCP operation')
      // Input is delivered only to this channel's owning session and is never
      // echoed, persisted, sent to another channel or included in errors.
      this.session.input(operationId, message.input)
      return
    }
    if (action === 'scp-cancel') {
      if (typeof operationId !== 'string' || !this.active.has(operationId)) throw new Error('Unknown SCP operation')
      this.session.cancel(operationId)
      return
    }
    if (typeof message.requestId !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(message.requestId)) throw new Error('Invalid SCP request id')
    if ([...this.active.values()].includes(message.requestId)) throw new Error('Duplicate SCP request id')
    let operation
    if (action === 'scp-list') {
      operation = this.session.startList(message.remotePath)
    } else if (action === 'scp-transfer') {
      const { direction, localPath, remotePath, confirmRemoteOverwrite } = message
      if (direction === 'upload' && confirmRemoteOverwrite !== true) throw new Error('Remote overwrite must be explicitly confirmed')
      operation = this.session.transfer({ direction, localPath, remotePath, confirmRemoteOverwrite: confirmRemoteOverwrite === true })
    } else throw new Error('Unsupported SCP operation')
    this.active.set(operation.id, message.requestId)
    this.send({ action: 'scp-started', requestId: message.requestId, operationId: operation.id })
    operation.result.then(
      data => this.complete(operation.id, null, data),
      error => this.complete(operation.id, error)
    )
  }

  complete (operationId, error, data) {
    const requestId = this.active.get(operationId)
    this.active.delete(operationId)
    if (this.closed || !requestId) return
    // Only implementation-generated errors are returned. Never include input
    // frames, args, environment or stack traces in an authentication response.
    this.send({ action: 'scp-complete', operationId, requestId, ...(error ? { error: String(error.message || 'SCP operation failed').slice(0, 512) } : { data }) })
  }

  close () {
    if (this.closed) return
    this.closed = true
    this.active.clear()
    this.session.close()
  }
}
module.exports = { LegacyScpChannel }

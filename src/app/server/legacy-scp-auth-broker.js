// One broker per owning site socket. A verified SSH password may be held only
// in memory here and supplied once per later operation for the same site.
const { randomUUID } = require('crypto')
const { interpretAuthOutput } = require('./file-auth-output')

class LegacyScpAuthBroker {
  constructor (browser, emit, { startTransfer } = {}) {
    if (!browser || typeof emit !== 'function') throw new Error('Invalid SCP authentication broker')
    this.browser = browser
    this.emit = emit
    this.startTransfer = startTransfer
    this.operations = new Map()
    this.closed = false
    this.password = null
    this.passwordAccount = null
    this.authRevision = 0
    this.warnings = new Set()
  }

  list (remotePath) {
    if (this.closed) throw new Error('SCP site closed')
    return this.start(onPrompt => this.browser.list(remotePath, { onPrompt }))
  }

  transfer (request) {
    if (this.closed) throw new Error('SCP site closed')
    if (typeof this.startTransfer !== 'function') throw new Error('SCP transfer unavailable')
    return this.start(onPrompt => this.startTransfer(request, { onPrompt }))
  }

  clearPassword () {
    this.password?.fill(0)
    this.password = null
    this.passwordAccount = null
    this.authRevision++
    for (const state of this.operations.values()) {
      state.candidate?.secret.fill(0)
      state.candidate = null
    }
  }

  onOutput (state, text) {
    if (this.closed || !this.operations.has(state.id)) return
    // Bound fragmented escape sequences and prompts. Reset on recognized
    // prompts and input instead of retaining or forwarding a terminal transcript.
    state.tail = (state.tail + text).slice(-4096)
    const { warning, error, prompt } = interpretAuthOutput(state.tail, this.browser.site)
    if (warning && !this.warnings.has(warning)) {
      this.warnings.add(warning)
      this.emit({ action: 'scp-auth-notice', id: state.id, warning })
    }
    if (error) {
      this.clearPassword()
      state.error = error
      state.tail = ''
      return
    }
    if (!prompt || state.prompt) return
    state.tail = ''
    if (prompt.kind === 'password' && this.password && prompt.target === this.passwordAccount && !state.sentPassword) {
      state.sentPassword = true
      try {
        state.operation.write(this.password.toString('utf8') + '\r')
        return
      } catch {
        this.clearPassword()
      }
    }
    if (prompt.kind === 'password' && state.sentPassword) this.clearPassword()
    state.prompt = prompt
    this.emit({ action: 'scp-auth-output', id: state.id, prompt: { ...prompt, warnings: [...this.warnings], retry: state.sentPassword } })
  }

  start (factory) {
    const id = randomUUID()
    const state = { id, tail: '', operation: null, sentPassword: false, candidate: null, prompt: null, error: null }
    const operation = factory(text => this.onOutput(state, text))
    state.operation = operation
    this.operations.set(id, state)
    const result = operation.result.then(
      value => {
        if (!this.closed && state.candidate?.revision === this.authRevision) {
          this.password?.fill(0)
          this.password = Buffer.from(state.candidate.secret)
          this.passwordAccount = state.candidate.account
        }
        this.remove(state)
        return value
      },
      error => {
        if (!state.cancelled) this.clearPassword()
        this.remove(state)
        if (state.error === 'host-key') throw new Error('OpenSSH 拒绝连接：请核实远端主机密钥。')
        if (state.error === 'password') throw new Error('SSH 认证失败，请核对用户名和密码后重试。')
        throw error
      }
    )
    return { id, result }
  }

  remove (state) {
    state.tail = ''
    state.candidate?.secret.fill(0)
    state.candidate = null
    state.prompt = null
    this.operations.delete(state.id)
  }

  input (id, text) {
    if (this.closed) throw new Error('SCP site closed')
    const state = this.operations.get(id)
    if (!state?.prompt) throw new Error('Unknown or expired SCP authentication prompt')
    if (typeof text !== 'string') throw new Error('Invalid SCP authentication input')
    const value = text.replace(/\r$/, '')
    // eslint-disable-next-line no-control-regex
    if (!value || /[\u0000-\u001f\u007f]/.test(value) || value.length > 4094) throw new Error('Invalid SCP authentication input')
    const { kind, target: account } = state.prompt
    if (kind === 'host-key' && value !== 'yes') throw new Error('Host key confirmation required')
    state.tail = ''
    state.operation.write(value + '\r')
    state.prompt = null
    if (kind === 'password') {
      state.sentPassword = true
      state.candidate = { secret: Buffer.from(value, 'utf8'), revision: this.authRevision, account }
    }
  }

  cancel (id) {
    const state = this.operations.get(id)
    if (!state) return false
    state.cancelled = true
    this.clearPassword()
    this.remove(state)
    state.operation.cancel()
    return true
  }

  close () {
    if (this.closed) return
    this.closed = true
    this.clearPassword()
    for (const state of this.operations.values()) {
      state.cancelled = true
      this.remove(state)
      state.operation.cancel()
    }
    this.browser.close()
  }
}
module.exports = { LegacyScpAuthBroker }

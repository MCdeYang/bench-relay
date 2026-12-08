const { createServer } = require('net')
const { randomBytes, timingSafeEqual } = require('crypto')

const tokenPattern = /^[a-f0-9]{64}$/
const base64Pattern = /^[+/=A-Za-z0-9]+$/
const maxRequest = 24000

function parseSftpPrompt (raw, options) {
  const prompt = String(raw).replace(/\r/g, '').trimEnd()
  // Never render raw askpass argv: only typed fields and a validated fingerprint.
  if (/\bcontinue connecting \(yes\/no(?:\/\[fingerprint\])?\)\?$/i.test(prompt)) {
    const fingerprint = prompt.match(/\bSHA256:[A-Za-z0-9+/]{43}=?\b/)?.[0]
    const host = prompt.match(/(?:^|\n)The authenticity of host '([^'\n]+)' can't be established\./i)?.[1]?.split(' ')[0]
    if (!fingerprint || (options && !matchesSiteHost(host, options))) return undefined
    return { kind: 'host-key', fingerprint }
  }
  if (/^Enter passphrase for key ['"][^\n]+['"]:\s*$/i.test(prompt)) return { kind: 'passphrase' }
  const account = prompt.match(/^([a-zA-Z0-9_][a-zA-Z0-9_.-]{0,127})@([a-fA-F0-9:[\].a-zA-Z_-]{1,253})'s password:\s*$/i)
  if (account) {
    if (options && (!matchesSiteHost(account[2], options) || (options.username && account[1] !== options.username))) return undefined
    return { kind: 'password', ...(options && !options.username ? { target: account[1] + '@' + account[2] } : {}) }
  }
  // PAM keyboard-interactive frequently labels its single challenge this way.
  if (/^password:\s*$/i.test(prompt)) return { kind: 'keyboard-interactive' }
  return undefined
}

function matchesSiteHost (host, options) {
  if (!host || !options.host) return false
  const expected = options.host.toLowerCase().replace(/^\[|\]$/g, '')
  const actual = host.toLowerCase()
  return actual === expected || actual === '[' + expected + ']' ||
    actual === '[' + expected + ']:' + Number(options.port || 22)
}

class SftpAskpass {
  constructor (onPrompt, options) {
    this.onPrompt = onPrompt
    this.options = options
    this.pending = null
    this.token = randomBytes(32).toString('hex')
    this.name = 'benchrelay-sftp-askpass-' + randomBytes(16).toString('hex')
    this.path = '\\\\.\\pipe\\' + this.name
    this.sockets = new Set()
    this.attempts = 0
    this.closed = false
    this.server = createServer(socket => this.accept(socket))
  }

  async start () {
    await new Promise((resolve, reject) => {
      const onError = () => reject(new Error('Could not start OpenSSH authentication'))
      this.server.once('error', onError)
      try {
        this.server.listen(this.path, () => {
          this.server.removeListener('error', onError)
          this.server.on('error', () => this.close())
          if (this.closed) this.server.close()
          resolve()
        })
      } catch {
        this.server.removeListener('error', onError)
        reject(new Error('Could not start OpenSSH authentication'))
      }
    })
    if (this.closed) throw new Error('OpenSSH authentication cancelled')
  }

  env (helper) {
    return {
      BENCHRELAY_SFTP_ASKPASS_PIPE: this.name,
      BENCHRELAY_SFTP_ASKPASS_TOKEN: this.token,
      SSH_ASKPASS: helper,
      SSH_ASKPASS_REQUIRE: 'force'
    }
  }

  accept (socket) {
    socket.on('error', () => socket.destroy())
    if (this.closed || this.sockets.size >= 8) return socket.destroy()
    this.sockets.add(socket)
    socket.on('close', () => {
      this.sockets.delete(socket)
      if (this.pending?.socket === socket) this.pending = null
    })
    socket.setTimeout(3000, () => socket.destroy())
    let input = ''
    socket.setEncoding('ascii')
    const onData = chunk => {
      input += chunk
      if (input.length > maxRequest) return socket.destroy()
      const lines = input.split('\n')
      if (lines.length < 3) return
      socket.removeListener('data', onData)
      const [token, request, rest] = lines
      input = ''
      if (lines.length !== 3 || rest || this.pending || this.attempts >= 8 ||
          !tokenPattern.test(token) || !timingSafeEqual(Buffer.from(token), Buffer.from(this.token)) ||
          !base64Pattern.test(request)) return socket.destroy()
      const prompt = parseSftpPrompt(Buffer.from(request, 'base64').toString('utf8'), this.options)
      if (!prompt) return socket.destroy()
      socket.setTimeout(0)
      const id = randomBytes(16).toString('hex')
      const retry = prompt.kind !== 'host-key' && this.lastKind === prompt.kind
      this.lastKind = prompt.kind
      this.attempts++
      this.pending = { id, kind: prompt.kind, socket }
      this.onPrompt(id, { ...prompt, retry })
    }
    socket.on('data', onData)
  }

  reply (id, value) {
    const prompt = this.pending
    if (!prompt || id !== prompt.id || typeof value !== 'string' ||
        !value || Buffer.byteLength(value) > 2048 || /[\0\r\n]/.test(value) ||
        (prompt.kind === 'host-key' && value !== 'yes')) return false
    this.pending = null
    prompt.socket.end(Buffer.from(value, 'utf8').toString('base64') + '\n')
    return true
  }

  cancel (id) {
    if (!this.pending || id !== this.pending.id) return false
    this.close()
    return true
  }

  close () {
    if (this.closed) return
    this.closed = true
    this.pending = null
    for (const socket of this.sockets) socket.destroy()
    this.sockets.clear()
    if (this.server.listening) this.server.close()
  }
}

module.exports = { SftpAskpass, parseSftpPrompt }

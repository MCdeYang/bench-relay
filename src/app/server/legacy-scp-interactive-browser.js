// Work-in-progress: a site-scoped PTY browsing operation. It is not wired to
// the GUI. Each request gets its own OpenSSH process; prompt input is forwarded
// immediately and is never placed in args, environment, persistent state or logs.
const crypto = require('crypto')
const { buildSshArgs, resolveOpenSshExecutable } = require('./session-openssh')
const { buildDirectoryCommand, parseDirectoryOutput, MAX_LIST_BYTES } = require('./legacy-scp-protocol')
const { localShellEnv } = require('./session-local')

class InteractiveLegacyScpBrowser {
  constructor (site, { spawnPty, timeoutMs = 120000 } = {}) {
    buildSshArgs({ ...site, sftpMode: false, enableSsh: true })
    const { host, port, username, privateKeyPath, identityFiles, identitiesOnly, useSshAgent, allowLegacyRsaHostKey } = site
    this.site = Object.freeze({ host, port, username, privateKeyPath, identityFiles: identityFiles && Object.freeze([...identityFiles]), identitiesOnly, useSshAgent, allowLegacyRsaHostKey: allowLegacyRsaHostKey === true })
    this.spawnPty = spawnPty || ((program, args, opts) => require('node-pty').spawn(program, args, opts))
    this.timeoutMs = timeoutMs
    this.active = new Set()
    this.closed = false
  }

  list (remotePath, { onPrompt = () => {} } = {}) {
    if (this.closed) throw new Error('SCP session closed')
    const marker = Buffer.from(`\0BR-${crypto.randomBytes(16).toString('hex')}\0`, 'utf8')
    const markerText = marker.subarray(1, -1).toString('ascii')
    const args = buildSshArgs({ ...this.site, sftpMode: false, enableSsh: true })
    args.splice(1, 0, '-o', 'ClearAllForwardings=yes', '-o', 'NumberOfPasswordPrompts=1')
    args.push(`stty -echo -onlcr 2>/dev/null || :; printf '\\0%s\\0' '${markerText}'; ${buildDirectoryCommand(remotePath)}`)
    const env = localShellEnv(process.env)
    // Do not let an inherited askpass helper receive authentication requests.
    delete env.SSH_ASKPASS
    delete env.SSH_ASKPASS_REQUIRE
    const pty = this.spawnPty(resolveOpenSshExecutable('ssh'), args, { name: 'xterm-256color', encoding: null, cols: 100, rows: 30, env, useConptyDll: true })
    let done = false; let found = false; let tail = Buffer.alloc(0); let size = 0; let promptBytesTotal = 0; const chunks = []
    let finish
    const result = new Promise((resolve, reject) => {
      const timer = setTimeout(() => finish(new Error('SCP authentication or directory listing timed out')), this.timeoutMs)
      finish = (err, value) => {
        if (done) return
        done = true; clearTimeout(timer); this.active.delete(operation)
        if (err) { try { pty.kill() } catch {} reject(err) } else resolve(value)
      }
      pty.on('data', input => {
        if (done) return
        let data = Buffer.isBuffer(input) ? input : Buffer.from(input)
        if (!found) {
          // Forward a short password prompt immediately, but never forward
          // directory bytes arriving in the same chunk as the start marker.
          const previous = tail.length
          const current = data
          data = Buffer.concat([tail, current])
          const start = data.indexOf(marker)
          const promptBytes = start < 0 ? current : current.subarray(0, Math.max(0, start - previous))
          promptBytesTotal += promptBytes.length
          if (promptBytesTotal > 65536) return finish(new Error('SCP authentication output exceeds limit'))
          if (start >= 0) found = true
          try { if (promptBytes.length) onPrompt(promptBytes.toString('utf8')) } catch { return finish(new Error('SCP prompt delivery failed')) }
          if (start < 0) { tail = data.subarray(Math.max(0, data.length - marker.length + 1)); return }
          data = data.subarray(start + marker.length); tail = Buffer.alloc(0)
        }
        size += data.length
        if (size > MAX_LIST_BYTES + 4096) return finish(new Error('SCP directory response exceeds limit'))
        chunks.push(data)
      })
      pty.on('exit', (code, signal) => {
        if (this.closed) return finish(new Error('SCP session closed'))
        if (code !== 0 || signal) return finish(new Error('SCP connection or authentication failed'))
        if (!found) return finish(new Error('SCP shell did not start the directory operation'))
        const data = Buffer.concat(chunks); const end = data.lastIndexOf(Buffer.from('END\0'))
        if (end < 0) return finish(new Error('Incomplete SCP directory response'))
        try { finish(null, parseDirectoryOutput(data.subarray(0, end + 4))) } catch (err) { finish(err) }
      })
    })
    const operation = {
      result,
      // Never retain or emit the input; only the caller's active PTY receives it.
      write: text => {
        if (done || found || this.closed) throw new Error('SCP operation closed')
        if (typeof text !== 'string' || text.length > 4096 || text.includes('\0')) throw new Error('Invalid input')
        pty.write(text)
      },
      cancel: () => finish(new Error('SCP operation cancelled'))
    }
    this.active.add(operation)
    return operation
  }

  close () {
    if (this.closed) return
    this.closed = true
    for (const operation of [...this.active]) operation.cancel()
  }
}
module.exports = { InteractiveLegacyScpBrowser }

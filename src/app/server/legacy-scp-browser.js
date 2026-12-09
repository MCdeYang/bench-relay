// Unwired read-only legacy-SCP browsing primitive. Authentication is limited
// to an already trusted host and a noninteractive identity/agent. Do not route
// passwords into this class: an interactive authentication channel remains to
// be designed and verified separately.
const { spawn } = require('child_process')
const { buildListingSshArgs, parseDirectoryOutput, MAX_LIST_BYTES } = require('./legacy-scp-protocol')
const { resolveOpenSshExecutable, buildSshArgs } = require('./session-openssh')

class LegacyScpBrowser {
  constructor (site, { spawnProcess = spawn, timeoutMs = 30000 } = {}) {
    // Validate unsupported SSH options before retaining a minimal snapshot.
    buildSshArgs({ ...site, sftpMode: true })
    const { host, port, username, privateKeyPath, identityFiles, identitiesOnly, useSshAgent, allowLegacyRsaHostKey, connectionHoppings, sshTunnels, proxy, proxyCommand, x11 } = site
    // Snapshot permitted connection data; no credential or mutable caller
    // object is retained when another site becomes active.
    this.site = Object.freeze({ host, port, username, privateKeyPath, identityFiles: identityFiles && Object.freeze([...identityFiles]), identitiesOnly, useSshAgent, allowLegacyRsaHostKey: allowLegacyRsaHostKey === true, connectionHoppings, sshTunnels, proxy, proxyCommand, x11 })
    this.spawnProcess = spawnProcess
    this.timeoutMs = timeoutMs
    this.children = new Set()
    this.closed = false
  }

  list (remotePath) {
    if (this.closed) return Promise.reject(new Error('SCP session closed'))
    const args = buildListingSshArgs(this.site, remotePath)
    const executable = resolveOpenSshExecutable('ssh')
    return new Promise((resolve, reject) => {
      let child
      try { child = this.spawnProcess(executable, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, shell: false }) } catch (err) { return reject(err) }
      this.children.add(child)
      let done = false; let bytes = 0; let stderr = ''; const chunks = []
      const timer = setTimeout(() => finish(new Error('SCP directory request timed out')), this.timeoutMs)
      const finish = (error, output) => {
        if (done) return
        done = true
        clearTimeout(timer)
        this.children.delete(child)
        if (error) { child.kill(); reject(error) } else resolve(output)
      }
      child.stdout.on('data', chunk => {
        bytes += chunk.length
        if (bytes > MAX_LIST_BYTES) return finish(new Error('SCP directory response exceeds limit'))
        chunks.push(chunk)
      })
      child.stderr.on('data', chunk => { stderr = (stderr + chunk.toString('utf8')).slice(-4096) })
      child.on('error', err => finish(err))
      child.on('close', code => {
        if (this.closed) return finish(new Error('SCP session closed'))
        if (code !== 0) return finish(new Error(`SCP directory request failed (${code}): ${stderr.trim()}`))
        try { finish(null, parseDirectoryOutput(Buffer.concat(chunks))) } catch (err) { finish(err) }
      })
    })
  }

  close () {
    if (this.closed) return
    this.closed = true
    for (const child of this.children) child.kill()
  }
}

module.exports = { LegacyScpBrowser }

// Unwired, noninteractive legacy-SCP transfer primitive. A separate verified
// authentication channel and the GUI transfer queue are still required.
const fs = require('fs')
const fsp = require('fs/promises')
const path = require('path')
const { spawn } = require('child_process')
const { buildSshArgs, resolveOpenSshExecutable } = require('./session-openssh')
const { validateLocalPath, validateRemotePath, buildLegacyScpOperand } = require('./legacy-scp-protocol')

function buildTransferArgs (site, direction, local, remote, sshExecutable, { interactive = false } = {}) {
  const args = buildSshArgs({ ...site, sftpMode: true, enableSsh: true })
  const host = args.pop()
  validateRemotePath(remote)
  const operand = buildLegacyScpOperand(host, remote)
  const auth = interactive ? ['-o', 'NumberOfPasswordPrompts=1'] : ['-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes']
  const prefix = ['-O', '-S', sshExecutable, ...args, ...auth, '-o', 'ClearAllForwardings=yes', '--']
  if (direction === 'upload') return [...prefix, local, operand]
  if (direction === 'download') return [...prefix, operand, local]
  throw new Error('Invalid SCP direction')
}

class LegacyScpTransfer {
  constructor (site, { spawnProcess = spawn, timeoutMs = 120000, interactive = false } = {}) {
    // Validate unsupported SSH options before retaining a minimal snapshot.
    buildSshArgs({ ...site, sftpMode: true })
    const { host, port, username, privateKeyPath, identityFiles, identitiesOnly, useSshAgent, allowLegacyRsaHostKey, connectionHoppings, sshTunnels, proxy, proxyCommand, x11 } = site
    this.site = Object.freeze({ host, port, username, privateKeyPath, identityFiles: identityFiles && Object.freeze([...identityFiles]), identitiesOnly, useSshAgent, allowLegacyRsaHostKey: allowLegacyRsaHostKey === true, connectionHoppings, sshTunnels, proxy, proxyCommand, x11 })
    this.spawnProcess = spawnProcess
    this.timeoutMs = timeoutMs
    this.interactive = interactive
    this.children = new Set()
    this.closed = false
  }

  async run ({ direction, localPath, remotePath, confirmRemoteOverwrite = false }) {
    if (this.closed) throw new Error('SCP session closed')
    validateLocalPath(localPath)
    validateRemotePath(remotePath)
    if (!['upload', 'download'].includes(direction)) throw new Error('Invalid SCP direction')
    let temporary
    try {
      let scpLocal = localPath
      if (direction === 'upload') {
        if (!confirmRemoteOverwrite) throw new Error('Remote overwrite must be explicitly confirmed')
        const st = await fsp.lstat(localPath)
        if (!st.isFile() || st.isSymbolicLink()) throw new Error('Only regular files are supported')
      } else {
        const name = path.posix.basename(remotePath)
        if (!name || name === '.' || name === '..' || /[\r\n\\]/.test(name)) throw new Error('Invalid remote filename')
        // Stage in a unique directory under the destination parent. The final copy uses EXCL and
        // cannot silently overwrite an existing local destination.
        temporary = await fsp.mkdtemp(path.join(path.dirname(localPath), '.benchrelay-scp-'))
        scpLocal = temporary + path.sep
      }
      if (this.closed) throw new Error('SCP session closed')
      const args = buildTransferArgs(this.site, direction, scpLocal, remotePath, resolveOpenSshExecutable('ssh'), { interactive: this.interactive })
      await this.execute(args)
      if (this.closed) throw new Error('SCP session closed')
      if (direction === 'download') {
        const staged = path.join(temporary, path.posix.basename(remotePath))
        const entries = await fsp.readdir(temporary)
        if (entries.length !== 1 || entries[0] !== path.posix.basename(remotePath)) throw new Error('Unexpected SCP download response')
        const st = await fsp.lstat(staged)
        if (!st.isFile() || st.isSymbolicLink()) throw new Error('Unexpected SCP download type')
        if (this.closed) throw new Error('SCP session closed')
        await fsp.copyFile(staged, localPath, fs.constants.COPYFILE_EXCL)
      }
    } finally {
      if (temporary) await fsp.rm(temporary, { recursive: true, force: true })
    }
  }

  execute (args) {
    if (this.closed) return Promise.reject(new Error('SCP session closed'))
    const executable = resolveOpenSshExecutable('scp')
    return new Promise((resolve, reject) => {
      let child
      try { child = this.spawnProcess(executable, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, shell: false }) } catch (err) { return reject(err) }
      this.children.add(child)
      let done = false; let stderr = ''
      const timer = setTimeout(() => finish(new Error('SCP transfer timed out')), this.timeoutMs)
      const finish = error => {
        if (done) return
        done = true; clearTimeout(timer); this.children.delete(child)
        if (error) { child.kill(); reject(error) } else resolve()
      }
      child.stdout.resume()
      child.stderr.on('data', chunk => { stderr = (stderr + chunk.toString('utf8')).slice(-4096) })
      child.on('error', err => finish(err))
      child.on('close', code => {
        if (this.closed) return finish(new Error('SCP session closed'))
        if (code !== 0) return finish(new Error(`SCP transfer failed (${code}): ${stderr.trim()}`))
        finish()
      })
    })
  }

  close () {
    if (this.closed) return
    this.closed = true
    for (const child of this.children) child.kill()
  }
}
module.exports = { LegacyScpTransfer, buildTransferArgs }

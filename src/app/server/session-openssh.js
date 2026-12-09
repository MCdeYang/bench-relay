const path = require('path')
const fs = require('fs')
const { isIP } = require('net')
const { TerminalBase } = require('./session-base')
const globalState = require('./global-state')
const { localShellEnv } = require('./session-local')

function resolveOpenSshExecutable (program, { platform = process.platform, env = process.env, resourcesPath = process.resourcesPath, stat = fs.statSync } = {}) {
  if (program !== 'ssh' && program !== 'sftp' && program !== 'scp') throw new Error('Invalid OpenSSH program')
  if (platform !== 'win32') return program
  const validRoot = value => typeof value === 'string' && /^[a-zA-Z]:\\/.test(value) && !value.split(/[\\/]/).some(part => part === '..' || part === '.')
  const root = [env.SystemRoot, env.windir, 'C:\\Windows'].find(validRoot)
  const drive = root.slice(0, 2)
  const programRoots = [env.ProgramW6432, env.ProgramFiles, env['ProgramFiles(x86)'], `${drive}\\Program Files`, `${drive}\\Program Files (x86)`].filter(dir => validRoot(dir) && /^[a-zA-Z]:\\Program Files(?: \(x86\))?\\?$/i.test(dir))
  const bundled = validRoot(resourcesPath) ? [path.win32.join(resourcesPath, 'openssh', `${program}.exe`)] : []
  const candidates = [...bundled, path.win32.join(root, 'System32', 'OpenSSH', `${program}.exe`), ...programRoots.map(dir => path.win32.join(dir, 'OpenSSH-Win64', `${program}.exe`))]
  for (const candidate of candidates) {
    try {
      if (stat(candidate).isFile()) return candidate
    } catch (err) {
      if (err.code !== 'ENOENT' && err.code !== 'ENOTDIR') throw err
    }
  }
  throw new Error(`OpenSSH ${program}.exe not found in application resources, Windows System32 or installed OpenSSH-Win64 directories`)
}

function buildSshArgs (options) {
  const inputHost = options.host
  const host = typeof inputHost === 'string' && /^\[[^\]]+\]$/.test(inputHost) ? inputHost.slice(1, -1) : inputHost
  const username = options.username
  if (typeof host !== 'string' || host.length > 253 || (!/^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/.test(host) && isIP(host) !== 6)) {
    throw new Error('Invalid SSH host')
  }
  if (username !== undefined && username !== null && username !== '' && (typeof username !== 'string' || !/^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,127}$/.test(username))) {
    throw new Error('Invalid SSH username')
  }
  const value = options.port === undefined || options.port === '' ? 22 : options.port
  if ((typeof value !== 'number' && (typeof value !== 'string' || !/^\d+$/.test(value)))) throw new Error('Invalid SSH port')
  const port = Number(value)
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) throw new Error('Invalid SSH port')
  if (options.enableSsh === false && !options.sftpMode) throw new Error('SFTP-only sessions require the system SFTP terminal')
  if (options.connectionHoppings?.length || options.sshTunnels?.length || options.proxy || options.proxyCommand || options.x11) {
    throw new Error('Saved hopping, proxy, tunnels and X11 settings are unavailable; configure OpenSSH directly')
  }
  if (options.privateKey || options.certificate || options.agentIdentity || options.unsupportedInlineKey || options.certificatePath || options.agentForward || (options.sshAgent && options.sshAgent !== 'SSH_AUTH_SOCK')) {
    throw new Error('Inline keys and agent identities are unavailable; configure OpenSSH identity files')
  }
  const args = options.sftpMode ? ['-P', String(port)] : ['-tt', '-p', String(port)]
  if (username) {
    if (options.sftpMode) args.push('-o', `User=${username}`)
    else args.push('-l', username)
  }
  if (options.identityFiles !== undefined && !Array.isArray(options.identityFiles)) throw new Error('Invalid SSH identity files')
  const identities = [...new Set([options.privateKeyPath, ...(options.identityFiles || [])].filter(Boolean))]
  for (const identity of identities) {
    if (typeof identity !== 'string' || identity.length > 4096 || /[\0\r\n]/.test(identity)) {
      throw new Error('Invalid SSH identity path')
    }
    if (identity === 'none') args.push('-o', 'IdentityFile=none')
    else args.push('-i', identity)
  }
  if (options.identitiesOnly === true) args.push('-o', 'IdentitiesOnly=yes')
  if (options.useSshAgent === false) args.push('-o', 'IdentityAgent=none')
  if (options.allowLegacyRsaHostKey === true) args.push('-o', 'HostKeyAlgorithms=+ssh-rsa')
  args.push(options.sftpMode && isIP(host) === 6 ? `[${host}]` : host)
  return args
}

// SCP legacy mode delegates the wire protocol and host-key checking to OpenSSH.
// Restrict remote paths because scp -O passes them to a remote shell.
function buildScpArgs (options, platform = process.platform, stat = fs.lstatSync) {
  if (options.sftpMode || !Array.isArray(options.scpFiles) || !options.scpFiles.length || options.scpFiles.length > 50) throw new Error('请选择 1 至 50 个本地文件')
  const remote = options.scpRemotePath
  if (typeof remote !== 'string' || remote.length > 1024 || !/^\/[a-zA-Z0-9_./-]*$/.test(remote) || remote.split('/').includes('..')) throw new Error('远端目录必须是仅含字母、数字、点、下划线和横线的绝对路径')
  const paths = options.scpFiles.map(file => {
    if (typeof file !== 'string' || file.length > 4096 || /[\0\r\n]/.test(file) || !(platform === 'win32' ? path.win32.isAbsolute(file) && /^[a-zA-Z]:[\\/]/.test(file) : path.posix.isAbsolute(file))) throw new Error('无效的本地文件路径')
    const info = stat(file)
    if (!info.isFile() || info.isSymbolicLink()) throw new Error('传统 SCP 仅支持普通文件，不能上传目录或符号链接')
    return file
  })
  const ssh = buildSshArgs({ ...options, scpMode: false, sftpMode: true })
  const host = ssh.pop()
  const dest = (isIP(host) === 6 ? `[${host.replace(/^\[|\]$/g, '')}]` : host) + ':' + (remote.endsWith('/') ? remote : remote + '/')
  return ['-O', ...ssh, '--', ...paths, dest]
}

class TerminalOpenSsh extends TerminalBase {
  init () {
    const args = this.initOptions.scpMode ? buildScpArgs(this.initOptions) : buildSshArgs(this.initOptions)
    const win = process.platform === 'win32'
    const program = this.initOptions.scpMode ? 'scp' : this.initOptions.sftpMode ? 'sftp' : 'ssh'
    const executable = resolveOpenSshExecutable(program)
    if ((win && this.initOptions.sftpMode) || this.initOptions.scpMode) args.unshift('-S', resolveOpenSshExecutable('ssh'))
    const pty = require('node-pty')
    this.term = pty.spawn(executable, args, {
      name: this.initOptions.term || 'xterm-256color',
      encoding: null,
      cols: this.initOptions.cols || 80,
      rows: this.initOptions.rows || 24,
      cwd: process.env[win ? 'USERPROFILE' : 'HOME'],
      env: localShellEnv(process.env),
      useConptyDll: true
    })
    this.isPty = true
    this.pendingOutput = []
    this.pendingBytes = 0
    this.outputListeners = new Set()
    this.exitListeners = new Set()
    this.exitArgs = null
    this.term.on('data', data => {
      if (this.outputListeners.size) {
        for (const listener of this.outputListeners) listener(data)
      } else {
        this.pendingOutput.push(data)
        this.pendingBytes += data.length
        if (this.pendingBytes > 1024 * 1024) this.term.kill()
      }
    })
    this.term.on('exit', (...args) => {
      this.exitArgs = args
      for (const listener of this.exitListeners) listener(...args)
    })
    globalState.setSession(this.pid, this)
    return this
  }

  get outputStreams () { return [this.term] }
  on (event, listener) {
    if (event === 'data') {
      this.outputListeners.add(listener)
      for (const data of this.pendingOutput) listener(data)
      this.pendingOutput = []
      this.pendingBytes = 0
    } else if (event === 'exit') {
      this.exitListeners.add(listener)
      if (this.exitArgs) {
        setImmediate(() => {
          if (this.exitListeners.has(listener)) listener(...this.exitArgs)
        })
      }
    } else {
      this.term.on(event, listener)
    }
  }

  off (event, listener) {
    if (event === 'data') this.outputListeners.delete(listener)
    else if (event === 'exit') this.exitListeners.delete(listener)
    else this.term?.removeListener(event, listener)
  }

  resize (cols, rows) { this.term.resize(cols, rows) }
  write (data) { this.term.write(data) }
  kill () {
    this.sessionLogger?.destroy()
    this._vtTerm?.dispose()
    this.term?.kill()
    if (globalState.getSession(this.pid) === this) this.onEndConn()
  }
}

exports.session = async (options, ws) => new TerminalOpenSsh(options, ws).init()
exports.test = async () => { throw new Error('Interactive OpenSSH login cannot be tested without opening a terminal') }
exports.buildSshArgs = buildSshArgs
exports.buildScpArgs = buildScpArgs
exports.resolveOpenSshExecutable = resolveOpenSshExecutable

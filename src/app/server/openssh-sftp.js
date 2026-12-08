// SFTP packet codec only; SSH transport and authentication are provided by ssh.
const { spawn } = require('child_process')
const { join, dirname } = require('path')
const { statSync } = require('fs')
const { SftpAskpass } = require('./openssh-sftp-askpass')
const { SFTP } = require('@electerm/ssh2/lib/protocol/SFTP')
const { Sftp } = require('./session-sftp')
const { buildSshArgs, resolveOpenSshExecutable } = require('./session-openssh')
const globalState = require('./global-state')

function buildSubsystemArgs (options, interactive = false) {
  const args = buildSshArgs({ ...options, sftpMode: false, enableSsh: true })
  args.splice(0, 1, '-T', '-o', 'BatchMode=' + (interactive ? 'no' : 'yes'), '-o', 'StrictHostKeyChecking=' + (interactive ? 'ask' : 'yes'), '-o', 'ClearAllForwardings=yes', '-o', 'RequestTTY=no')
  if (interactive) {
    // Graphical prompts are framed for this direct saved site, not a jump
    // host/alias supplied by a user's OpenSSH configuration.
    args.splice(1, 0, '-o', 'NumberOfPasswordPrompts=3', '-o', 'ProxyJump=none', '-o', 'ProxyCommand=none',
      '-o', 'CanonicalizeHostname=no', '-o', 'HostName=' + args.at(-1))
  }
  args.splice(args.length - 1, 0, '-s')
  args.push('sftp')
  return args
}

function getSftpError (code, stderr) {
  if (/REMOTE HOST IDENTIFICATION HAS CHANGED|POSSIBLE DNS SPOOFING|Offending .* key/i.test(stderr)) {
    return Object.assign(new Error('SFTP 主机密钥已变更。核对新指纹前不会连接。'), { code: 'SSH_HOST_CHANGED' })
  }
  if (/Host key verification failed/i.test(stderr)) {
    return Object.assign(new Error('SFTP 主机尚未受信任，请先核对主机指纹。'), { code: 'SSH_HOST_UNTRUSTED' })
  }
  if (/Permission denied \([^)]*(?:password|keyboard-interactive)/i.test(stderr)) {
    return Object.assign(new Error('SFTP 身份验证失败。请检查用户名、密码或密钥。'), { code: 'SSH_AUTH_REQUIRED' })
  }
  if (/Permission denied/i.test(stderr)) return new Error('SFTP 身份验证失败。请检查登录密钥或 SSH Agent。')
  if (/subsystem request failed/i.test(stderr)) return new Error('此服务器没有启用 SFTP 子系统。')
  if (/Connection refused/i.test(stderr)) return new Error('SFTP 连接被拒绝，请检查主机和端口。')
  return new Error('SFTP 连接已关闭（OpenSSH ' + String(code ?? '未返回退出状态') + '）。')
}

function openSubsystem (options, spawnProcess = spawn, { authEnv, executable = resolveOpenSshExecutable('ssh') } = {}) {
  const args = buildSubsystemArgs(options, Boolean(authEnv))
  const env = { ...process.env }
  delete env.SSH_ASKPASS
  delete env.SSH_ASKPASS_REQUIRE
  delete env.BENCHRELAY_SFTP_ASKPASS_PIPE
  delete env.BENCHRELAY_SFTP_ASKPASS_TOKEN
  const proc = spawnProcess(executable, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, shell: false, env: { ...env, ...authEnv } })
  let stderr = ''
  proc.stderr.on('data', chunk => { stderr = (stderr + chunk.toString()).slice(-4096) })
  const outgoing = { id: 0, state: 'open', window: 0x7fffffff, packetSize: 32768 }
  const protocol = {
    channelData (_id, packet) {
      if (proc.stdin.destroyed) throw new Error('OpenSSH SFTP connection closed')
      proc.stdin.write(packet)
      outgoing.window += packet.length
    },
    channelClose () { proc.stdin.end(); proc.kill() }
  }
  const codec = new SFTP({ _protocol: protocol }, { type: 'session', incoming: {}, outgoing }, {})
  const ready = new Promise((resolve, reject) => {
    let settled = false
    let closed = false
    const timeout = setTimeout(() => fail(new Error('OpenSSH SFTP 连接超时。')), authEnv ? 120000 : 30000)
    function fail (err) {
      clearTimeout(timeout)
      if (!closed) {
        closed = true
        codec.push(null)
      }
      proc.kill()
      if (!settled) {
        settled = true
        reject(err)
      }
    }
    codec.once('ready', () => { if (!settled) { settled = true; clearTimeout(timeout); resolve(codec) } })
    codec.on('error', fail)
    proc.on('error', fail)
    proc.stdin.on('error', fail)
    proc.on('close', code => fail(getSftpError(code, stderr)))
    proc.stdout.on('data', data => { try { codec.push(data) } catch (err) { fail(err) } })
    codec._init()
  })
  return {
    proc,
    ready,
    authWarnings: () => /not using a post-quantum key exchange algorithm/i.test(stderr)
      ? ['post-quantum']
      : []
  }
}

class OpenSftp extends Sftp {
  constructor (options, onAuthPrompt, deps = {}) {
    super(options)
    this.transfers = {}
    this.onAuthPrompt = onAuthPrompt
    this.deps = deps
  }

  async connect () {
    const terminal = globalState.getSession(this.initOptions.terminalId)
    if (!terminal || !terminal.initOptions || terminal.type === 'ftp') throw new Error('OpenSSH terminal session not available')
    if (this.connecting || this.closed) throw new Error('SFTP 会话正在连接或已关闭。')
    const options = terminal.initOptions
    if (this.sftp) return { username: options.username }
    this.connecting = true
    try {
      this.sftp = await this.authenticate(options)
      return { username: options.username }
    } finally {
      this.connecting = false
    }
  }

  async authenticate (options) {
    if (this.closed) throw new Error('SFTP 会话已关闭。')
    const { resolveExecutable = resolveOpenSshExecutable, spawnProcess = spawn, platform = process.platform } = this.deps
    const executable = resolveExecutable('ssh')
    const initial = openSubsystem(options, spawnProcess, { executable })
    this.proc = initial.proc
    try {
      return await initial.ready
    } catch (err) {
      if (this.closed || platform !== 'win32' || !this.onAuthPrompt ||
          (err.code !== 'SSH_AUTH_REQUIRED' && err.code !== 'SSH_HOST_UNTRUSTED')) throw err
      const helper = join(dirname(executable), 'benchrelay-sftp-askpass.exe')
      if (!statSync(helper, { throwIfNoEntry: false })?.isFile()) throw err
      let interactive
      const broker = new SftpAskpass((id, prompt) => this.onAuthPrompt(id, {
        ...prompt,
        warnings: interactive?.authWarnings() || []
      }), options)
      this.auth = broker
      try {
        await broker.start()
        if (this.closed) throw new Error('SFTP 会话已关闭。')
        interactive = openSubsystem(options, spawnProcess, { executable, authEnv: broker.env(helper) })
        this.proc = interactive.proc
        return await interactive.ready
      } finally {
        broker.close()
        if (this.auth === broker) this.auth = null
      }
    }
  }

  authReply (id, value) {
    return this.auth?.reply(id, value)
  }

  authCancel (id) {
    if (this.auth?.cancel(id)) this.proc?.kill()
  }

  async list (remotePath) {
    const entries = await super.list(remotePath)
    for (const entry of entries) {
      if (typeof entry.name !== 'string' || !entry.name || /[\\/\0]/.test(entry.name)) {
        throw new Error('SFTP server returned an unsafe file name')
      }
    }
    return entries.filter(entry => entry.name !== '.' && entry.name !== '..')
  }

  kill () {
    this.closed = true
    this.auth?.close()
    for (const transfer of Object.values(this.transfers)) transfer.destroy()
    this.sftp?.end()
    this.proc?.kill()
    this.onEndConn()
  }
}

module.exports = { OpenSftp, openSubsystem, buildSubsystemArgs, getSftpError }

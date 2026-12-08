// Internal WIP bridge: the local scp executable owns file bytes, while PTY
// authentication prompts and user input are forwarded for this operation only.
// No password is added to arguments, environment, application state or logs.
const { EventEmitter } = require('events')
const { PassThrough } = require('stream')
const { LegacyScpTransfer } = require('./legacy-scp-transfer')
const { localShellEnv } = require('./session-local')

function startInteractiveTransfer (site, request, { onPrompt = () => {}, spawnPty } = {}) {
  let pty; let finished = false
  const spawn = spawnPty || ((program, args, opts) => require('node-pty').spawn(program, args, opts))
  const transfer = new LegacyScpTransfer(site, {
    interactive: true,
    spawnProcess: (program, args) => {
      const env = localShellEnv(process.env)
      delete env.SSH_ASKPASS
      delete env.SSH_ASKPASS_REQUIRE
      pty = spawn(program, args, { name: 'xterm-256color', encoding: null, cols: 100, rows: 30, env, useConptyDll: true })
      const child = new EventEmitter()
      child.stdout = new PassThrough(); child.stderr = new PassThrough()
      child.kill = () => { try { pty.kill() } catch {} }
      pty.on('data', data => {
        if (finished) return
        try { onPrompt(Buffer.isBuffer(data) ? data.toString('utf8') : data) } catch { child.kill() }
      })
      pty.on('exit', (code, signal) => child.emit('close', signal ? 1 : code))
      return child
    }
  })
  const result = transfer.run(request).then(
    value => { finished = true; transfer.close(); return value },
    error => { finished = true; transfer.close(); throw error }
  )
  return {
    result,
    write: text => {
      if (finished || transfer.closed || !pty) throw new Error('SCP authentication is not active')
      if (typeof text !== 'string' || text.length > 4096 || text.includes('\0')) throw new Error('Invalid input')
      pty.write(text)
    },
    cancel: () => { transfer.close() }
  }
}
module.exports = { startInteractiveTransfer }

/**
 * sftp through ws
 */

import generate from './uid'
import Transfer from './transfer'
import { transferTypeMap, instSftpKeys as keys } from './constants'
import initWs from './ws'

const transferKeys = Object.keys(transferTypeMap)

class Sftp {
  onAuthMessage = event => {
    let message
    try { message = typeof event.data === 'string' ? JSON.parse(event.data) : event.data } catch { return }
    if (message?.action !== 'sftp-auth' || typeof message.promptId !== 'string' || !message.prompt) return
    this.clearPrompt()
    this.authPromptId = message.promptId
    this.onPrompt?.(this, { operationId: message.promptId, prompt: message.prompt })
  }

  clearPrompt = () => {
    if (!this.authPromptId) return
    this.onPrompt?.(this, { operationId: this.authPromptId, done: true })
    this.authPromptId = null
  }

  input (promptId, value) {
    if (promptId !== this.authPromptId || typeof value !== 'string') throw new Error('SFTP authentication prompt expired')
    this.ws.s({ action: 'sftp-auth-reply', id: this.id, promptId, value })
    this.clearPrompt()
  }

  cancel (promptId) {
    if (promptId !== this.authPromptId) return
    this.ws.s({ action: 'sftp-auth-cancel', id: this.id, promptId })
    this.clearPrompt()
  }

  async init (terminalId, port, session, onPrompt) {
    const id = generate()
    const ws = await initWs('sftp', id, terminalId, undefined, port, session)
    this.ws = ws
    this.id = id
    this.terminalId = terminalId
    this.port = port
    this.onPrompt = onPrompt
    if (onPrompt && this.type !== 'ftp') {
      ws.addEventListener('message', this.onAuthMessage)
      const previousClose = ws.onclose
      ws.onclose = () => {
        previousClose?.call(ws)
        this.clearPrompt()
      }
    }
    ws.s({
      action: 'sftp-new',
      id,
      type: this.type,
      terminalId
    })
    const th = this
    this.ws = ws
    keys.forEach(func => {
      th[func] = async (...args) => {
        if (transferKeys.includes(func)) {
          return Transfer({
            sftpId: id,
            isFtp: this.type === 'ftp',
            ...args[0],
            terminalId,
            type: func,
            port,
            session
          })
        }
        const fid = generate()
        const uid = func + ':' + fid
        // let ws = await initWs()
        return new Promise((resolve, reject) => {
          ws.s({
            action: 'sftp-func',
            id,
            uid,
            func,
            args,
            terminalId,
            type: this.type
          })
          ws.once((arg) => {
            if (arg.error) {
              console.debug('sftp error', arg.error.message)
              return reject(new Error(arg.error.message))
            }
            resolve(arg.data)
          }, uid, reject)
        })
      }
    })
  }

  async destroy () {
    const { ws } = this
    this.clearPrompt()
    if (this.onPrompt && this.type !== 'ftp') {
      ws.removeEventListener('message', this.onAuthMessage)
    }
    if (ws.connected !== false) {
      ws.s({
        action: 'sftp-destroy',
        id: this.id,
        terminalId: this.terminalId
      })
    }
    ws.close()
  }
}

export default async (terminalId, type = 'sftp', port, session, onPrompt) => {
  const sftp = new Sftp()
  sftp.type = type
  await sftp.init(terminalId, port, session, onPrompt)
  return sftp
}

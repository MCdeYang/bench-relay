const fs = require('fs')
const { promisify } = require('util')

// Exclusive creation protects against races after the UI's conflict check.
class OpenSftpTransfer {
  constructor ({ id, type, sftp, localPath, remotePath, isDirectory, ws }) {
    this.id = id
    this.ws = ws
    this.sftp = sftp
    if (isDirectory || !['upload', 'download'].includes(type)) {
      setImmediate(() => this.fail(new Error('图形 SFTP 暂只支持单个文件；目录传输请使用 SFTP 终端')))
      return
    }
    this.run(type, localPath, remotePath).catch(err => this.fail(err))
  }

  async run (type, localPath, remotePath) {
    if (type === 'download') {
      await new Promise((resolve, reject) => {
        this.source = this.sftp.createReadStream(remotePath)
        this.destination = fs.createWriteStream(localPath, { flags: 'wx' })
        this.source.on('error', reject)
        this.destination.on('error', reject)
        this.destination.on('finish', resolve)
        this.source.pipe(this.destination)
      })
    } else {
      const open = promisify(this.sftp.open.bind(this.sftp))
      const write = promisify(this.sftp.write.bind(this.sftp))
      const close = promisify(this.sftp.close.bind(this.sftp))
      this.source = fs.createReadStream(localPath, { highWaterMark: 16384 })
      // Opening the remote file is asynchronous; retain local errors until the
      // async iterator is attached instead of emitting an unhandled error.
      this.source.on('error', () => {})
      const handle = await open(remotePath, 'wx')
      let offset = 0
      let error
      try {
        for await (const chunk of this.source) {
          if (this.done) throw new Error('Transfer cancelled')
          await write(handle, chunk, 0, chunk.length, offset)
          offset += chunk.length
        }
      } catch (err) { error = err }
      try { await close(handle) } catch (err) { error ||= err }
      if (error) throw error
    }
    this.finish()
  }

  finish () {
    if (this.done) return
    this.done = true
    this.ws?.s({ id: 'transfer:end:' + this.id, data: null })
  }

  fail (err) {
    if (this.done) return
    this.done = true
    this.source?.destroy()
    this.destination?.destroy()
    this.ws?.s({ id: 'transfer:err:' + this.id, error: { message: err.message, stack: '' } })
  }

  pause () { this.source?.pause() }
  resume () { this.source?.resume() }
  destroy () { this.done = true; this.source?.destroy(); this.destination?.destroy() }
}

module.exports = { OpenSftpTransfer }

/** Standalone serial capture and optional virtual port bridge. */
const fs = require('fs')
const http = require('http')
const crypto = require('crypto')
const { once } = require('events')

class Capture {
  constructor (capacity) {
    this.capacity = capacity
    this.buffer = Buffer.alloc(0)
    this.end = 0
  }

  record (data) {
    this.end += data.length
    this.buffer = Buffer.concat([this.buffer, data]).subarray(-this.capacity)
  }

  read (offset, limit) {
    const start = this.end - this.buffer.length
    if (offset === undefined) offset = Math.max(start, this.end - limit)
    if (offset > this.end) throw new Error('offset exceeds current end')
    const lost = Math.max(0, start - offset)
    offset = Math.max(start, offset)
    const data = this.buffer.subarray(offset - start, offset - start + limit)
    return { start, end: this.end, offset, next_offset: offset + data.length, lost, data_base64: data.toString('base64') }
  }
}

function createReader (capture, token) {
  return http.createServer((req, res) => {
    const supplied = Buffer.from(req.headers.authorization || '')
    const expected = Buffer.from(`Bearer ${token}`)
    if (supplied.length !== expected.length || !crypto.timingSafeEqual(supplied, expected)) {
      res.writeHead(401).end()
      return
    }
    if (req.method !== 'GET') {
      res.writeHead(405).end()
      return
    }
    const url = new URL(req.url, 'http://127.0.0.1')
    if (url.pathname !== '/read') {
      res.writeHead(404).end()
      return
    }
    try {
      const params = url.searchParams
      if ([...params.keys()].some(key => !['offset', 'limit'].includes(key) || params.getAll(key).length !== 1)) throw new Error('invalid parameters')
      const parse = (name, fallback) => {
        if (!params.has(name)) return fallback
        const value = params.get(name)
        if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) throw new Error('invalid parameter')
        return Number(value)
      }
      const offset = parse('offset', undefined)
      const limit = parse('limit', 65536)
      if (limit < 1 || limit > capture.capacity) throw new Error('invalid limit')
      const body = JSON.stringify(capture.read(offset, limit))
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(body)
    } catch (err) {
      res.writeHead(400).end(err.message)
    }
  })
}

async function write (stream, data) {
  if (!stream.write(data)) await once(stream, 'drain')
}

async function run (options) {
  const { SerialPort } = require('serialport')
  const capture = new Capture(options.capacity)
  const token = crypto.randomBytes(32).toString('hex')
  const log = fs.createWriteStream(options.log, { flags: 'wx' })
  let physical
  let virtual
  let server
  let stopping = false
  const fail = err => {
    if (!stopping) {
      console.error(err.message)
      process.exitCode = 1
      stop()
    }
  }
  function stop () {
    if (stopping) return
    stopping = true
    if (server) server.close()
    if (physical && physical.isOpen) physical.close()
    if (virtual && virtual.isOpen) virtual.close()
    log.end()
  }
  log.on('error', fail)
  try {
    await once(log, 'open')
    physical = new SerialPort({ path: options.port, baudRate: options.baud })
    physical.on('error', fail)
    await once(physical, 'open')
    if (options.virtualPort) {
      virtual = new SerialPort({ path: options.virtualPort, baudRate: options.baud })
      virtual.on('error', fail)
      await once(virtual, 'open')
    }
    server = createReader(capture, token)
    server.on('error', fail)
    server.listen(options.listenPort, '127.0.0.1')
    await once(server, 'listening')
    const pump = async (source, destination, record) => {
      for await (const data of source) {
        if (record) {
          await write(log, data)
          capture.record(data)
        }
        if (destination) await write(destination, data)
      }
      if (!stopping) fail(new Error('serial port closed'))
    }
    pump(physical, virtual, true).catch(fail)
    if (virtual) pump(virtual, physical, false).catch(fail)
    process.once('SIGINT', stop)
    process.once('SIGTERM', stop)
    console.log(JSON.stringify({ url: `http://127.0.0.1:${server.address().port}/read`, token, pid: process.pid }))
  } catch (err) {
    fail(err)
  }
}

if (require.main === module) {
  const { Command } = require('commander')
  const program = new Command()
  program.requiredOption('--port <port>').requiredOption('--log <path>')
    .option('--virtual-port <port>').option('--baud <number>', 'baud rate', '115200')
    .option('--capacity <number>', 'buffer size', '1048576').option('--listen-port <number>', 'local port', '0')
  program.parse()
  const options = program.opts()
  for (const key of ['baud', 'capacity', 'listenPort']) {
    if (!/^\d+$/.test(options[key])) program.error(`invalid ${key}`)
    options[key] = Number(options[key])
    if (!Number.isSafeInteger(options[key])) program.error(`invalid ${key}`)
  }
  if (options.baud < 1 || options.capacity < 65536 || options.listenPort > 65535) program.error('invalid baud, capacity or listen port')
  if (options.virtualPort && options.virtualPort.toLowerCase() === options.port.toLowerCase()) program.error('ports must differ')
  run(options)
}

module.exports = { Capture, createReader }

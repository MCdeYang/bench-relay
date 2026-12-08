// Building blocks for a future graphical legacy-SCP session. No credentials
// are persisted and this module is deliberately not connected to the UI yet.
const path = require('path')
const { TextDecoder } = require('util')
const { isIP } = require('net')
const { buildSshArgs } = require('./session-openssh')

const MAX_PATH_BYTES = 4096
const MAX_LIST_BYTES = 8 * 1024 * 1024
const MAX_ENTRIES = 50000

function validateRemotePath (value) {
  if (typeof value !== 'string' || !value.startsWith('/') || value.includes('\0') || Buffer.byteLength(value, 'utf8') > MAX_PATH_BYTES) {
    throw new Error('Remote path must be an absolute UTF-8 path')
  }
  // Unpaired surrogates cannot round-trip as a filename.
  if (Buffer.from(value, 'utf8').toString('utf8') !== value) throw new Error('Invalid Unicode in remote path')
  return value
}

function quoteRemotePath (value) {
  return "'" + validateRemotePath(value).replace(/'/g, "'\\''") + "'"
}

// Only a fixed POSIX shell program is used. User-supplied paths are passed as
// one single-quoted shell word, never interpolated as executable shell text.
// The output consists of NUL-delimited type/name pairs and a mandatory end
// marker. Literal newlines, quotes, spaces and glob characters in names are
// therefore data rather than separators. Requires a POSIX-compatible shell.
function buildDirectoryCommand (remotePath) {
  return `LC_ALL=C; export LC_ALL; cd -P ${quoteRemotePath(remotePath)} || exit 1; ` +
    'for f in ./* ./.[!.]* ./..?*; do ' +
    '[ -e "$f" ] || [ -L "$f" ] || continue; ' +
    'n=$' + '{f#./}; if [ -L "$f" ]; then t=l; elif [ -d "$f" ]; then t=d; else t=-; fi; ' +
    'printf "%s\\0%s\\0" "$t" "$n" || exit 1; done; printf "END\\0"'
}

function parseDirectoryOutput (buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length > MAX_LIST_BYTES) throw new Error('Invalid or oversized directory listing')
  const decode = new TextDecoder('utf-8', { fatal: true })
  const fields = []; let start = 0
  for (let i = 0; i < buffer.length; i++) {
    if (buffer[i] !== 0) continue
    fields.push(buffer.subarray(start, i)); start = i + 1
    if (fields.length > MAX_ENTRIES * 2 + 1) throw new Error('Too many directory entries')
  }
  if (start !== buffer.length || !fields.length || fields.pop().toString('ascii') !== 'END' || fields.length % 2) throw new Error('Incomplete directory listing')
  const entries = []; const seen = new Set()
  for (let i = 0; i < fields.length; i += 2) {
    if (fields[i].length !== 1 || ![45, 100, 108].includes(fields[i][0])) throw new Error('Invalid remote entry type')
    const type = fields[i].toString('ascii')
    let name
    try { name = decode.decode(fields[i + 1]) } catch { throw new Error('Remote filename is not valid UTF-8') }
    if (!['d', 'l', '-'].includes(type) || !name || name === '.' || name === '..' || name.includes('/') || name.includes('\\') || seen.has(name)) throw new Error('Unsafe or duplicate remote filename')
    seen.add(name)
    entries.push({ type, name })
  }
  return entries
}

function buildListingSshArgs (options, remotePath) {
  const args = buildSshArgs({ ...options, sftpMode: false, enableSsh: true })
  args.splice(0, 1, '-T', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', 'ClearAllForwardings=yes')
  args.push(buildDirectoryCommand(remotePath))
  return args
}

// SCP's -O backend interpolates the remote operand into a remote shell. Quote
// it explicitly; newline is rejected because the legacy SCP record protocol
// cannot safely represent filenames containing line breaks.
function buildLegacyScpOperand (host, remotePath) {
  validateRemotePath(remotePath)
  if (/[\r\n]/.test(remotePath)) throw new Error('Legacy SCP paths cannot contain newlines')
  if (typeof host !== 'string' || host.length > 253) throw new Error('Invalid host')
  const bare = /^\[[^\]]+\]$/.test(host) ? host.slice(1, -1) : host
  if (!/^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/.test(bare) && isIP(bare) !== 6) throw new Error('Invalid host')
  const formatted = isIP(bare) === 6 ? `[${bare}]` : bare
  // Backslash-escaping is understood by both the POSIX shell and scp's
  // strict fnmatch check for downloaded filenames. Whole-path single quotes
  // are treated literally by scp's local matcher and break downloads.
  const escaped = [...remotePath].map(c => /[\p{L}\p{N}_./-]/u.test(c) ? c : '\\' + c).join('')
  return formatted + ':' + escaped
}

function validateLocalPath (file, platform = process.platform) {
  if (typeof file !== 'string') throw new Error('Invalid local path')
  const absolute = platform === 'win32' ? path.win32.isAbsolute(file) : path.posix.isAbsolute(file)
  if (!absolute || /[\0\r\n]/.test(file) || Buffer.byteLength(file, 'utf8') > MAX_PATH_BYTES) throw new Error('Invalid local path')
  return file
}

module.exports = { validateRemotePath, quoteRemotePath, buildDirectoryCommand, parseDirectoryOutput, buildListingSshArgs, buildLegacyScpOperand, validateLocalPath, MAX_LIST_BYTES }

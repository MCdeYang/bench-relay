// Only categorized OpenSSH prompts leave the PTY. Never show the raw buffer.
const { stripVTControlCharacters } = require('node:util')

function interpretAuthOutput (raw, site = {}) {
  const text = stripVTControlCharacters(raw)
    .replace(/\r\n/g, '\n')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '')
  const last = text.split('\n').at(-1).trim()
  const warning = /post-quantum key exchange|store now, decrypt later/i.test(text) ? 'post-quantum' : ''
  if (/REMOTE HOST IDENTIFICATION HAS CHANGED|Host key verification failed/i.test(text)) return { warning, error: 'host-key' }
  if (/Permission denied(?:,\s*please try again|\s+\([a-z,-]+\))|Authentication failed/i.test(text)) return { warning, error: 'password' }
  if (/Are you sure you want to continue connecting\s*\(yes\/no(?:\/\[fingerprint\])?\)\?\s*$/i.test(last)) {
    const fingerprint = text.match(/(?:SHA256:[A-Za-z0-9+/=]{20,100}|MD5:(?:[a-f0-9]{2}:){15}[a-f0-9]{2})/i)?.[0]
    return { warning, prompt: { kind: 'host-key', fingerprint } }
  }
  const password = last.match(/^([a-z0-9_][a-z0-9_.-]{0,127})@(.+)'s password:$/i)
  const normalizeHost = host => host.replace(/^\[|\]$/g, '').toLowerCase()
  if (password && typeof site.host === 'string' && normalizeHost(password[2]) === normalizeHost(site.host) &&
      (!site.username || site.username === password[1])) {
    return { warning, prompt: { kind: 'password', target: password[1] + '@' + normalizeHost(site.host) } }
  }
  if (/^Enter passphrase for key .+:\s*$/i.test(last)) return { warning, prompt: { kind: 'passphrase' } }
  if (/^(?:password|passcode|verification code|otp|token|one[- ]time password|response|password for [^\s]+):$/i.test(last)) {
    return { warning, prompt: { kind: 'keyboard-interactive' } }
  }
  return { warning }
}

module.exports = { interpretAuthOutput }

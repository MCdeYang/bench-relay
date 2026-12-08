/**
 * Shared SSH connection-hopping utility.
 *
 * Creates a dynamic-SOCKS5 SSH tunnel through one or more hop servers
 * and returns the proxy URL to use for the final connection.
 *
 * Used by both VNC and RDP sessions.
 */

const { getFreePort } = require('../lib/free-port')

// bind probe, not find-free-port's connect probe: a Windows reserved port
// looks free to a connect and then refuses to bind (see ../lib/free-port.js)
function getPort (fromPort = 12023) {
  return getFreePort({
    from: fromPort,
    host: '127.0.0.1'
  })
}

/**
 * Set up an SSH hop tunnel if connectionHoppings are configured.
 *
 * @param {object} initOptions - Session init options
 * @param {Array}  initOptions.connectionHoppings - Hop server definitions (mutated: last item is popped)
 * @param {string} [initOptions.proxy] - Existing proxy URL to chain through
 * @returns {Promise<{ proxyUrl: string|null, ssh: object|null }>}
 *   proxyUrl - SOCKS5 URL to use for the final connection, or original proxy, or null
 *   ssh      - SSH session that must be killed on cleanup, or null
 */
async function createHopProxy (initOptions) {
  const {
    proxy,
    connectionHoppings
  } = initOptions

  if (!connectionHoppings || !connectionHoppings.length) {
    return { proxyUrl: proxy || null, ssh: null }
  }

  throw new Error('SSH connection hopping is unavailable with OpenSSH')
}

module.exports = { createHopProxy, getPort }

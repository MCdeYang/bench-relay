const { test } = require('node:test')
const assert = require('node:assert/strict')

test('MobaXterm preset maps captured terminal palette without changing other themes', async () => {
  const { mobaTheme, defaultTheme } = await import('../../client/common/theme-defaults.js')
  const p = mobaTheme()
  assert.equal(p.id, 'mobaxterm')
  assert.deepEqual(p.themeConfig, {
    foreground: '#ececec',
    background: '#1c1c1c',
    cursor: '#00ff80',
    cursorAccent: '#1c1c1c',
    selectionBackground: 'rgba(200, 200, 200, 0.6)',
    black: '#1e1e1e',
    brightBlack: '#808080',
    red: '#ff6060',
    brightRed: '#ff8080',
    green: '#0eb16c',
    brightGreen: '#18ed93',
    yellow: '#bebe12',
    brightYellow: '#dedc12',
    blue: '#1296be',
    brightBlue: '#1bbae9',
    magenta: '#ff4dff',
    brightMagenta: '#ff7dff',
    cyan: '#54ccef',
    brightCyan: '#8eddf4',
    white: '#cccccc',
    brightWhite: '#cccccc'
  })
  assert.equal(defaultTheme().id, 'default')
})

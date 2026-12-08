/**
 * Windows drive aliases visible to this login. Enumerating logical names
 * avoids probing the roots of disconnected network and removable drives.
 */

const { execFile } = require('child_process')
const { promisify } = require('util')

const run = promisify(execFile)

const driveScript = String.raw`
$logical = try { [Environment]::GetLogicalDrives() } catch {}
$provider = Get-PSDrive -PSProvider FileSystem -ErrorAction SilentlyContinue |
  Where-Object { $_.Name -match '^[A-Za-z]$' -and $_.Root -match '^[A-Za-z]:[\\/]*$' } |
  ForEach-Object { $_.Root }
$remembered = Get-ChildItem -LiteralPath 'HKCU:\Network' -ErrorAction SilentlyContinue |
  Where-Object { $_.PSChildName -match '^[A-Za-z]$' } |
  ForEach-Object { $_.PSChildName + ':' }
@($logical) + @($provider) + @($remembered) | Where-Object { $_ } | Write-Output
`

function parseWindowsDriveRoots (stdout) {
  const roots = String(stdout || '').split(/\r?\n/)
    .map(line => line.trim().match(/^([A-Za-z]):[\\/]*$/))
    .filter(Boolean)
    .map(match => match[1].toUpperCase() + ':')
  return [...new Set(roots)].sort()
}

async function listWindowsDriveRoots (exec = run) {
  const { stdout } = await exec('powershell.exe', [
    '-NoLogo',
    '-NoProfile',
    '-NonInteractive',
    '-EncodedCommand',
    Buffer.from(driveScript, 'utf16le').toString('base64')
  ], { encoding: 'utf8', windowsHide: true, timeout: 6000 })
  return parseWindowsDriveRoots(stdout)
}

module.exports = { listWindowsDriveRoots, parseWindowsDriveRoots }

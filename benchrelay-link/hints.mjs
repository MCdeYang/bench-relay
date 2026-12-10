import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';

const IWPRIV_CATALOG = [
  // Driver, client and statistics queries
  { cmd: 'iwpriv ra0 show driverinfo', desc: 'driver version' },
  { cmd: 'iwpriv ra0 stat', desc: 'wireless statistics' },
  { cmd: 'iwpriv ra0 get_mac_table', desc: 'connected clients MAC table' },
  { cmd: 'iwpriv ra0 get_ba_table', desc: 'BlockAck table' },
  { cmd: 'iwpriv ra0 get_wsc_profile', desc: 'WPS profile' },
  { cmd: 'iwpriv ra0 show stat', desc: 'statistics counters' },
  { cmd: 'iwpriv ra0 show stainfo', desc: 'associated STA info' },
  { cmd: 'iwpriv ra0 show stacountinfo', desc: 'STA TX/RX byte counters' },
  { cmd: 'iwpriv ra0 show stasecinfo', desc: 'STA security info' },
  { cmd: 'iwpriv ra0 show bainfo', desc: 'BlockAck info' },
  { cmd: 'iwpriv ra0 show reptinfo', desc: 'MAC Repeater info' },
  { cmd: 'iwpriv ra0 show wdsinfo', desc: 'WDS link info' },
  { cmd: 'iwpriv ra0 show igmpinfo', desc: 'IGMP Snooping table' },
  { cmd: 'iwpriv ra0 show mbss', desc: 'MBSS PHY mode' },
  { cmd: 'iwpriv ra0 show blockch', desc: 'DFS blocked channels' },
  { cmd: 'iwpriv apcli0 show connStatus', desc: 'AP-Client uplink status' },
  { cmd: 'iwpriv ra0 set Debug=3', desc: 'driver log level 0-5' },
  { cmd: 'iwpriv ra0 set ResetCounter=1', desc: 'clear statistics counters' },

  // Scanning and channel
  { cmd: 'iwpriv ra0 set PartialScan=1', desc: 'partial scan mode (0=full)' },
  { cmd: 'iwpriv ra0 set SiteSurvey=', desc: 'trigger passive or Target_SSID active scan' },
  { cmd: 'iwpriv ra0 get_site_survey', desc: 'show scan results after SiteSurvey' },
  { cmd: 'iwpriv ra0 set Channel=2', desc: 'set primary channel' },
  { cmd: 'iwpriv ra0 set AutoChannelSel=3', desc: 'auto channel 0=off 1=AP 2=CCA 3=busy' },

  // Basic wireless settings
  { cmd: 'iwpriv ra0 set SSID=MySsid', desc: 'set SSID' },
  { cmd: 'iwpriv ra0 set WirelessMode=16', desc: '2.4G b/g/n/AX mode (17=5G a/an/ac/AX)' },
  { cmd: 'iwpriv rai0 set WirelessMode=17', desc: '5G A/AN/AC/AX mixed mode' },
  { cmd: 'iwpriv ra0 set HideSSID=1', desc: 'hide SSID 0=off 1=on' },
  { cmd: 'iwpriv ra0 set BeaconPeriod=100', desc: 'Beacon period ms' },
  { cmd: 'iwpriv ra0 set DtimPeriod=1', desc: 'DTIM period in Beacons' },
  { cmd: 'iwpriv ra0 set FragThreshold=2346', desc: 'fragmentation threshold' },
  { cmd: 'iwpriv ra0 set RTSThreshold=2347', desc: 'RTS threshold' },
  { cmd: 'iwpriv ra0 set TxPower=100', desc: 'TX power percent' },
  { cmd: 'iwpriv ra0 set TxPreamble=1', desc: 'preamble 0=long 1=short 2=auto' },
  { cmd: 'iwpriv ra0 set TxBurst=1', desc: 'TX burst 0=off 1=on' },
  { cmd: 'iwpriv ra0 set PktAggregate=0', desc: 'packet aggregation' },
  { cmd: 'iwpriv ra0 set ShortSlot=1', desc: 'short slot time' },
  { cmd: 'iwpriv ra0 set NoForwarding=1', desc: 'intra-BSSID client isolation' },
  { cmd: 'iwpriv ra0 set NoForwardingBTNBSSID=1', desc: 'inter-BSSID isolation' },
  { cmd: 'iwpriv ra0 set NoForwardingMBCast=1', desc: 'block intra-BSSID multicast/broadcast' },

  // Bandwidth, rate and aggregation
  { cmd: 'iwpriv ra0 set HtBw=1', desc: 'HT bandwidth 0=20M 1=20/40M' },
  { cmd: 'iwpriv ra0 set VhtBw=1', desc: 'VHT bandwidth 0=off 1=80M 2=160M 3=80+80M' },
  { cmd: 'iwpriv ra0 set HtMcs=33', desc: 'HT MCS 33=auto 0-15/32=fixed' },
  { cmd: 'iwpriv ra0 set HtGi=1', desc: 'HT guard interval 0=long 1=short' },
  { cmd: 'iwpriv ra0 set HtStbc=1', desc: 'HT STBC' },
  { cmd: 'iwpriv ra0 set VhtStbc=1', desc: 'VHT STBC' },
  { cmd: 'iwpriv ra0 set HtOpMode=0', desc: 'HT mode 0=Mixed 1=Greenfield' },
  { cmd: 'iwpriv ra0 set HtExtcha=0', desc: 'extension channel 0=below 1=above' },
  { cmd: 'iwpriv ra0 set HtMpduDensity=4', desc: 'MPDU density 4=2us' },
  { cmd: 'iwpriv ra0 set HtRdg=1', desc: 'HT reverse direction grant' },
  { cmd: 'iwpriv ra0 set HtAutoBa=1', desc: 'auto BlockAck setup' },
  { cmd: 'iwpriv ra0 set BADecline=0', desc: 'reject BlockAck request' },
  { cmd: 'iwpriv ra0 set HtAmsdu=0', desc: 'A-MSDU aggregation' },
  { cmd: 'iwpriv ra0 set HtDisallowTKIP=0', desc: 'HT rate limit under TKIP/WEP' },
  { cmd: 'iwpriv ra0 set VhtBwSignal=1', desc: 'VHT BW signaling 0=off 1=static 2=dynamic' },
  { cmd: 'iwpriv ra0 set BASetup=00:0c:43:01:02:03-0', desc: 'setup BlockAck MAC-TID' },
  { cmd: 'iwpriv ra0 set BAOriTearDown=00:0c:43:01:02:03-0', desc: 'teardown originator BA MAC-TID' },
  { cmd: 'iwpriv ra0 set BARecTearDown=00:0c:43:01:02:03-0', desc: 'teardown recipient BA MAC-TID' },

  // RSSI threshold and disconnect STA
  { cmd: 'iwpriv ra0 set AssocReqRssiThres=-75', desc: 'reject assoc below RSSI dBm (0=off)' },
  { cmd: 'iwpriv ra0 set KickStaRssiLow=-80', desc: 'kick connected STA below RSSI dBm (0=off)' },
  { cmd: 'iwpriv ra0 set DisConnectSta=', desc: 'disconnect STA by MAC' },
  { cmd: 'iwpriv ra0 set DisConnectAllSta=1', desc: 'disconnect all STAs' },

  // AP auth, encryption and PMF
  { cmd: 'iwpriv ra0 set AuthMode=WPA2PSK', desc: 'AP authentication mode' },
  { cmd: 'iwpriv ra0 set EncrypType=AES', desc: 'AP encryption cipher' },
  { cmd: 'iwpriv ra0 set WPAPSK=', desc: 'WPA pre-shared key' },
  { cmd: 'iwpriv ra0 set PMFMFPC=1', desc: 'PMF capable' },
  { cmd: 'iwpriv ra0 set PMFMFPR=1', desc: 'PMF required' },
  { cmd: 'iwpriv ra0 set PMFSHA256=1', desc: 'PMF SHA256' },

  // AP-Client uplink and repeater
  { cmd: 'iwpriv apcli0 set ApCliEnable=0', desc: 'disable AP-Client before config' },
  { cmd: 'iwpriv apcli0 set ApCliAuthMode=WPA2PSK', desc: 'AP-Client auth mode' },
  { cmd: 'iwpriv apcli0 set ApCliEncrypType=AES', desc: 'AP-Client cipher' },
  { cmd: 'iwpriv apcli0 set ApCliSsid=', desc: 'root AP SSID' },
  { cmd: 'iwpriv apcli0 set ApCliWPAPSK=', desc: 'root AP passphrase' },
  { cmd: 'iwpriv apcli0 set ApCliEnable=1', desc: 'enable AP-Client' },
  { cmd: 'iwpriv apcli0 set ApCliBssid=', desc: 'pin root AP BSSID' },
  { cmd: 'iwpriv apcli0 set ApCliAutoConnect=1', desc: 'AP-Client auto reconnect' },
  { cmd: 'iwpriv ra0 set MACRepeaterEn=1', desc: 'enable MAC Repeater' },

  // WPS
  { cmd: 'iwpriv ra0 set WscConfMode=7', desc: 'WPS role mask' },
  { cmd: 'iwpriv ra0 set WscConfStatus=1', desc: 'WPS config status 1=unconf 2=conf' },
  { cmd: 'iwpriv ra0 set WscMode=2', desc: 'WPS mode 1=PIN 2=PBC' },
  { cmd: 'iwpriv ra0 set WscGetConf=1', desc: 'start WPS' },
  { cmd: 'iwpriv ra0 set WscStop=1', desc: 'stop WPS' },
  { cmd: 'iwpriv ra0 set WscStatus=0', desc: 'query WPS status' },
  { cmd: 'iwpriv ra0 set WscGenPinCode=1', desc: 'generate WPS PIN' },
  { cmd: 'iwpriv ra0 set WscVendorPinCode=', desc: 'set 8-digit WPS vendor PIN' },
  { cmd: 'iwpriv ra0 set WscSetupLock=1', desc: 'lock WPS setup' },
  { cmd: 'iwpriv ra0 set WscSetupLockTime=0', desc: 'WPS lock timeout 0=permanent' },
  { cmd: 'iwpriv ra0 set WscOOB=1', desc: 'reset WPS to OOB unconfigured' },

  // Protection, WMM and IGMP
  { cmd: 'iwpriv ra0 set BGProtection=0', desc: '11bg protection 0=auto 1=on 2=off' },
  { cmd: 'iwpriv ra0 set DisableOLBC=0', desc: '0=enable OLBC 1=disable' },
  { cmd: 'iwpriv ra0 set HtProtect=1', desc: '802.11n protection' },
  { cmd: 'iwpriv ra0 set HtBssCoex=1', desc: '2.4G HT 20/40 coexistence' },
  { cmd: 'iwpriv ra0 set AP2040Rescan=1', desc: 'trigger 20/40 coex rescan' },
  { cmd: 'iwpriv ra0 set WmmCapable=1', desc: 'WMM QoS enable' },
  { cmd: 'iwpriv ra0 set IgmpSnEnable=1', desc: 'enable IGMP snooping' },
  { cmd: 'iwpriv ra0 set IgmpAdd=226.2.2.3', desc: 'add IGMP group' },
  { cmd: 'iwpriv ra0 set IgmpDel=226.2.2.3', desc: 'delete IGMP group' },

  // ACL
  { cmd: 'iwpriv ra0 set AccessPolicy=0', desc: 'ACL policy 0=off 1=allow 2=deny' },
  { cmd: 'iwpriv ra0 set ACLAddEntry=', desc: 'add ACL MAC' },
  { cmd: 'iwpriv ra0 set ACLDelEntry=', desc: 'delete ACL MAC' },
  { cmd: 'iwpriv ra0 set ACLShowAll=1', desc: 'show ACL entries' },
  { cmd: 'iwpriv ra0 set ACLClearAll=1', desc: 'clear ACL list' },

  // Fixed rate & RF test
  { cmd: 'iwpriv ra0 set FixedTxMode=HT', desc: 'fixed TX mode' },
  { cmd: 'iwpriv ra0 set BasicRate=15', desc: 'basic rate mask' },
  { cmd: 'iwpriv rai0 set fpga_on=6', desc: 'VHT fixed rate test step 1' },
  { cmd: 'iwpriv rai0 set dataphy=4', desc: 'VHT fixed rate PHY' },
  { cmd: 'iwpriv rai0 set databw=2', desc: 'VHT fixed rate BW' },
  { cmd: 'iwpriv rai0 set datagi=0', desc: 'VHT fixed rate GI' },
  { cmd: 'iwpriv rai0 set datamcs=24', desc: 'VHT fixed rate MCS' },
  { cmd: 'iwpriv ra0 set FixedRate=1-8-2-11-1-0-0-0-7-0', desc: 'HE fixed rate WCID tuple' },
  { cmd: 'iwpriv ra0 set AutoRate=1:1', desc: 'restore auto rate (MT7915)' },

  // Country and EEPROM (placeholder args intentionally left for manual fill)
  { cmd: 'iwpriv ra0 set CountryString=TAIWAN', desc: 'regulatory country code' },
  { cmd: 'iwpriv ra0 e2p ', desc: 'EEPROM read offset / start:end / write offset=value' }
];

const SERIAL_COMMANDS = [
  'uci show', 'uci show network', 'uci show wireless', 'uci show dhcp', 'uci show firewall',
  'uci show | grep ', 'uci show network | grep ', 'uci show wireless | grep ',
  'uci commit', 'uci set ', 'uci get ', 'uci changes',
  'ubus list', 'ubus call system board', 'ubus call network.interface.lan status', 'ubus call network.interface.wan status',
  'opkg update', 'opkg install ', 'opkg list-installed | grep ',
  'logread -f', 'logread -l 100', 'logread | grep -i ', 'logread -f | grep -i ', 'logread | tail -n 100',
  'dmesg | tail -n 50', 'dmesg | grep -i ', 'dmesg -T | tail -n 50',
  'cat /proc/mtd', 'cat /proc/cpuinfo', 'cat /etc/openwrt_release', 'cat /etc/config/network',
  'cat /etc/config/wireless', 'cat /proc/net/nf_conntrack | wc -l', 'cat /sys/kernel/debug/',
  'ifconfig', 'ip addr show', 'ip route show table all', 'ip -s link show ', 'ip neigh show',
  'iwinfo', 'iwinfo wlan0 assoclist', 'iwinfo | grep -E "ESSID|Channel|Signal"', 'iw dev',
  ...IWPRIV_CATALOG.map(x => x.cmd),
  'brctl show', 'brctl showmacs br-lan', 'swconfig dev switch0 show',
  'iptables -L -n -v | head -n 40', 'iptables -t nat -L -n -v', 'tc -s qdisc show',
  'tcpdump -i br-lan -nn -c 20 ', 'find /etc -name "*" | xargs grep -n ',
  'ps w | grep ', 'top -b -n 1 | head -n 20', 'df -h', 'free -m',
  'netstat -tulnp | grep ', 'ss -tulnp | grep ',
  '/etc/init.d/', 'sysupgrade -n ', 'reboot', 'poweroff',
  'printenv', 'setenv ', 'saveenv', 'tftpboot ', 'bootm ', 'md.b ', 'ping -c 4 '
];

const SSH_COMMANDS = [
  'Ytmux open', 'Ytmux panes', 'Ytmux info', 'Ytmux cwd', 'Ytmux peek 120', 'Ytmux peek 300',
  'tmux ls', 'tmux attach -t ', 'tmux list-panes -a', 'tmux capture-pane -p -S -100',
  'git status -s', 'git diff --stat', 'git log --oneline -n 20', 'git branch -vv', 'git grep -n ',
  'rg -n ', 'rg -n --glob "*.c" ', 'grep -rn "" . | head -n 30',
  'find . -maxdepth 4 -name ', 'find . -name "*.c" | xargs grep -n ',
  'make -j$(nproc)', 'make -j$(nproc) V=s', 'make package/', 'make target/linux/compile V=s',
  'ps aux | grep ', 'ss -tulnp | grep ', 'netstat -tulnp | grep ', 'lsof -i :',
  'journalctl -n 100 --no-pager', 'journalctl -u  -n 50 --no-pager', 'systemctl status ',
  'dmesg -T | tail -n 50', 'dmesg -T | grep -i ',
  'df -h', 'free -h', 'du -sh * | sort -hr | head -n 20', 'ls -lah',
  'tail -n 100 -f ', 'tar -czf ', 'tar -xzf ',
  'docker ps -a', 'docker logs --tail 100 -f '
];

const PIPE_FILTERS = [
  'grep -i ',
  'grep -E ""',
  'grep -v ',
  'tail -n 50',
  'tail -n 100',
  'head -n 30',
  'wc -l',
  'awk \'{print $1}\'',
  'sort -hr',
  'uniq -c',
  'xargs grep -n '
];

const PROMPT_RE = /(?:^|[\r\n])(?:[\w.-]+@[\w.-]+:[^\r\n]{0,120}[#$]|(?:~|\/[^\r\n]{0,120})\s*[#$]|(?:root|admin|console|OpenWrt|LEDE|MeshLink)[^\r\n]{0,40}[#$>]|=>|U-Boot>)\s*$/;
const PROMPT_LINE_PREFIX_RE = /^(?:[\w.-]+@[\w.-]+:[^\r\n]{0,120}[#$]|(?:~|\/[^\r\n]{0,120})\s*[#$]|(?:root|admin|console|OpenWrt|LEDE|MeshLink)[^\r\n]{0,40}[#$>]|=>|U-Boot>)\s*(.*)$/;
const PASSWORD_PROMPT_RE = /(?:^|[\r\n])[^\r\n]{0,60}(?:password|passphrase|pin|login)\s*:\s*$/i;
const ALT_SCREEN_ENTER_RE = /\x1b\[\?(?:1049|47|1047)h/;
const ALT_SCREEN_EXIT_RE = /\x1b\[\?(?:1049|47|1047)l/;
const EDITOR_CMD_RE = /^(?:sudo\s+)?(?:vi|vim|nvim|nano|emacs|less|more|man|top|htop|btop|tig|watch|make\s+(?:menuconfig|nconfig|xconfig))\b/;
const stripAnsi = text => String(text || '').replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '');

function normalizeTerminalLastLine(rawText) {
  const afterNewline = rawText.split('\n').pop() || '';
  const crParts = afterNewline.split('\r');
  let active = crParts[crParts.length - 1] || '';
  if (!active && crParts.length > 1) {
    for (let i = crParts.length - 2; i >= 0; i--) {
      if (crParts[i]) { active = crParts[i]; break; }
    }
  }
  const clean = stripAnsi(active);
  const chars = [];
  for (const ch of clean) {
    if (ch === '\b' || ch === '\x7f') {
      if (chars.length) chars.pop();
    } else if (ch >= ' ') {
      chars.push(ch);
    }
  }
  return chars.join('');
}

const PROFILES = {
  serial: {
    historyName: 'cmd-history.json',
    builtIn: SERIAL_COMMANDS,
    catalog: IWPRIV_CATALOG,
    systemPrompt:
      'You are an inline terminal command autocomplete engine for embedded Linux/OpenWrt/U-Boot serial consoles. ' +
      'The user may have typed half a command or partial fragments (including after Tab path completion, history recall, flags, iwpriv subcommands, or pipes). ' +
      'Dynamically adapt and output ONLY the remaining single-line suffix to complete the exact typed prefix based on persisted serial command history, reference catalog, and recent terminal output. ' +
      'Include MediaTek/Ralink iwpriv commands (ra0/rai0/apcli0: show, stat, get_*, set Param=Value, e2p) preserving the user-typed interface and exact parameter casing, plus multi-stage piped filters (| grep, | awk, | tail, | wc -l) and uci/ubus/iwinfo/logread commands. ' +
      'No markdown, no quotes, no explanation, no newline. Output empty string if unsure.'
  },
  ssh: {
    historyName: 'ssh-cmd-history.json',
    builtIn: SSH_COMMANDS,
    catalog: [],
    systemPrompt:
      'You are an inline terminal command autocomplete engine for Linux build/development SSH servers and tmux (Ytmux) workspaces. ' +
      'Keep commands strictly relevant to Linux server / OpenWrt SDK / git / make / rg / find / Ytmux / tmux workflows (do NOT mix target-board-only serial commands unless present in history or output). ' +
      'The user may have typed half a command (including after Tab path completion, history recall, flags, or pipes). ' +
      'Dynamically adapt and output ONLY the remaining single-line suffix to complete the exact typed prefix based on persisted SSH history and recent terminal output. ' +
      'Support multi-stage piped commands (| grep, | xargs, | sort, | head, | awk) and multi-flag invocations. No markdown, no quotes, no explanation, no newline. Output empty string if unsure.'
  }
};

export function createHintEngine({ mode, targetId, configDir, configFile, writeDevice, isConnected, isClosed }) {
  const profile = PROFILES[mode] || PROFILES.serial;
  const cmdHistoryFile = path.join(configDir, profile.historyName);
  const CMD_HISTORY_MAX = 1000;

  let cmdHistory = [];
  let cmdHistoryMtime = 0;
  const pendingHistorySave = new Map();
  let historySaveTimer = null;
  let historyWriteQueue = Promise.resolve();

  let aiConfig = { enabled: false, baseUrl: '', apiKey: '', model: '' };
  let aiConfigMtime = 0;

  let typedBuffer = '';
  let cursorAtEnd = true;
  let inAltScreen = false;
  let inEditorApp = false;
  let inSensitivePrompt = false;
  let tmuxPrefixPending = false;
  let logBurstUntil = 0;
  let ghostSuffix = '';
  let ghostDebounce = null;
  let ghostRedrawTimer = null;
  let ghostAbort = null;
  let pendingEchoCount = 0;
  let pendingEchoTimer = null;
  let screenSyncPending = false;
  let screenSyncTimer = null;
  let screenSyncBaseline = '';
  let escIgnoreCount = 0;
  const aiCache = new Map();

  function setAiCache(key, suffix) {
    if (aiCache.size >= 64) {
      const oldest = aiCache.keys().next().value;
      if (oldest !== undefined) aiCache.delete(oldest);
    }
    aiCache.set(key, { suffix, at: Date.now() });
  }

  function getAiCache(key) {
    const hit = aiCache.get(key);
    if (!hit) return null;
    if (Date.now() - hit.at > 20000) {
      aiCache.delete(key);
      return null;
    }
    return hit.suffix;
  }

  function bumpEcho(n) {
    pendingEchoCount += n;
    clearTimeout(pendingEchoTimer);
    pendingEchoTimer = setTimeout(() => { pendingEchoCount = 0; }, 90);
  }

  const RING_MAX_BYTES = 16384;
  let ringBuffer = Buffer.alloc(0);

  function appendRing(bytes) {
    if (!bytes || !bytes.length) return;
    ringBuffer = Buffer.concat([ringBuffer, bytes]);
    if (ringBuffer.length > RING_MAX_BYTES) {
      ringBuffer = ringBuffer.subarray(ringBuffer.length - RING_MAX_BYTES);
    }
  }

  function getTailBytes(maxBytes = 8192) {
    return ringBuffer.subarray(Math.max(0, ringBuffer.length - maxBytes));
  }

  function normalizeHistoryEntry(raw) {
    if (!raw || typeof raw.cmd !== 'string') return null;
    const cmd = raw.cmd.trim();
    if (cmd.length < 2 || cmd.length > 220 || /[\x00-\x1f\x7f]/.test(cmd)) return null;
    const count = Number.isFinite(raw.count) && raw.count > 0 ? Math.min(100000, Math.floor(raw.count)) : 1;
    const lastUsed = Number.isFinite(raw.lastUsed) && raw.lastUsed > 0 ? raw.lastUsed : Date.now();
    const targets = Array.isArray(raw.targets)
      ? raw.targets.filter(t => typeof t === 'string' && t.length > 0 && t.length <= 128).slice(0, 8)
      : Array.isArray(raw.ports)
        ? raw.ports.filter(t => typeof t === 'string' && t.length > 0 && t.length <= 64).slice(0, 8)
        : [];
    return { cmd, count, lastUsed, targets };
  }

  function mergeHistoryLists(base, incoming) {
    const map = new Map();
    for (const raw of [...base, ...incoming]) {
      const item = normalizeHistoryEntry(raw);
      if (!item) continue;
      const prev = map.get(item.cmd);
      if (!prev) {
        map.set(item.cmd, item);
      } else {
        map.set(item.cmd, {
          cmd: item.cmd,
          count: Math.max(prev.count, item.count),
          lastUsed: Math.max(prev.lastUsed, item.lastUsed),
          targets: [...new Set([...item.targets, ...prev.targets])].slice(0, 8)
        });
      }
    }
    const now = Date.now();
    return [...map.values()]
      .sort((a, b) => {
        const scoreA = a.count * 3 + Math.max(0, 100 - (now - a.lastUsed) / 3600000);
        const scoreB = b.count * 3 + Math.max(0, 100 - (now - b.lastUsed) / 3600000);
        return scoreB - scoreA || b.lastUsed - a.lastUsed;
      })
      .slice(0, CMD_HISTORY_MAX);
  }

  async function loadCmdHistory() {
    try {
      const st = await fs.stat(cmdHistoryFile);
      if (st.mtimeMs === cmdHistoryMtime) return cmdHistory;
      const parsed = JSON.parse(await fs.readFile(cmdHistoryFile, 'utf8'));
      if (Array.isArray(parsed)) {
        cmdHistory = mergeHistoryLists(parsed, [...pendingHistorySave.values()]);
        cmdHistoryMtime = st.mtimeMs;
      }
    } catch {}
    return cmdHistory;
  }

  function flushCmdHistory() {
    clearTimeout(historySaveTimer);
    historySaveTimer = null;
    if (!pendingHistorySave.size) return historyWriteQueue;
    const delta = new Map(pendingHistorySave);
    pendingHistorySave.clear();

    const task = historyWriteQueue.then(async () => {
      let disk = [];
      try {
        const parsed = JSON.parse(await fs.readFile(cmdHistoryFile, 'utf8'));
        if (Array.isArray(parsed)) disk = parsed;
      } catch {}
      const map = new Map();
      for (const raw of disk) {
        const item = normalizeHistoryEntry(raw);
        if (item) map.set(item.cmd, item);
      }
      for (const [cmd, inc] of delta.entries()) {
        const prev = map.get(cmd);
        if (!prev) {
          map.set(cmd, inc);
        } else {
          map.set(cmd, {
            cmd,
            count: Math.min(100000, prev.count + inc.addedCount),
            lastUsed: Math.max(prev.lastUsed, inc.lastUsed),
            targets: [...new Set([targetId, ...prev.targets])].slice(0, 8)
          });
        }
      }
      cmdHistory = mergeHistoryLists([], [...map.values()]);
      const tmp = `${cmdHistoryFile}.${crypto.randomBytes(6).toString('hex')}.tmp`;
      await fs.writeFile(tmp, JSON.stringify(cmdHistory) + '\n', { mode: 0o600 });
      await fs.rename(tmp, cmdHistoryFile);
      try { cmdHistoryMtime = (await fs.stat(cmdHistoryFile)).mtimeMs; } catch {}
    });
    historyWriteQueue = task.catch(() => {});
    return historyWriteQueue;
  }

  function rememberTypedCommand(cmd) {
    const clean = cmd.trim();
    if (clean.length < 2 || clean.length > 220 || /[\x00-\x1f\x7f]/.test(clean)) return;
    const now = Date.now();
    const prev = pendingHistorySave.get(clean);
    pendingHistorySave.set(clean, {
      cmd: clean,
      count: (prev?.count || 0) + 1,
      addedCount: (prev?.addedCount || 0) + 1,
      lastUsed: now,
      targets: [targetId]
    });
    const memIdx = cmdHistory.findIndex(x => x.cmd === clean);
    if (memIdx >= 0) {
      const existing = cmdHistory[memIdx];
      cmdHistory[memIdx] = {
        cmd: clean,
        count: existing.count + 1,
        lastUsed: now,
        targets: [...new Set([targetId, ...existing.targets])].slice(0, 8)
      };
    } else {
      cmdHistory.unshift({ cmd: clean, count: 1, lastUsed: now, targets: [targetId] });
      if (cmdHistory.length > CMD_HISTORY_MAX) cmdHistory.length = CMD_HISTORY_MAX;
    }
    clearTimeout(historySaveTimer);
    historySaveTimer = setTimeout(() => { flushCmdHistory(); }, 400);
  }

  async function loadAiConfig(force = false) {
    if (force) aiConfigMtime = 0;
    try {
      const st = await fs.stat(configFile);
      if (st.mtimeMs === aiConfigMtime) return aiConfig;
      aiConfigMtime = st.mtimeMs;
      const parsed = JSON.parse(await fs.readFile(configFile, 'utf8'));
      const ai = parsed?.ai || {};
      aiConfig = {
        enabled: Boolean(ai.enabled && ai.baseUrl && ai.model),
        baseUrl: String(ai.baseUrl || '').replace(/\/+$/, ''),
        apiKey: String(ai.apiKey || ''),
        model: String(ai.model || '')
      };
    } catch {
      aiConfig = { enabled: false, baseUrl: '', apiKey: '', model: '' };
    }
    return aiConfig;
  }

  function clearGhost() {
    clearTimeout(ghostRedrawTimer);
    ghostRedrawTimer = null;
    if (ghostSuffix) {
      ghostSuffix = '';
      process.stdout.write('\x1b[K');
    }
  }

  function resetInputState() {
    clearGhost();
    clearTimeout(ghostDebounce);
    clearTimeout(pendingEchoTimer);
    clearTimeout(screenSyncTimer);
    screenSyncPending = false;
    pendingEchoCount = 0;
    if (ghostAbort) {
      ghostAbort.abort();
      ghostAbort = null;
    }
    typedBuffer = '';
    cursorAtEnd = true;
    inSensitivePrompt = false;
  }

  function canShowHintNow() {
    return !isClosed() && !inAltScreen && !inEditorApp && !inSensitivePrompt && cursorAtEnd && Date.now() >= logBurstUntil;
  }

  function renderGhost(suffix) {
    if (!suffix || !canShowHintNow()) return;
    if (ghostSuffix) process.stdout.write('\x1b[K');
    ghostSuffix = suffix;
    process.stdout.write(`\x1b7\x1b[90m${suffix}\x1b[0m\x1b8`);
  }

  function rankHistoryScore(item, prefix, now) {
    const sameTargetBonus = item.targets.includes(targetId) ? 200 : 0;
    const ageHours = Math.max(0, (now - item.lastUsed) / 3600000);
    const recencyBonus = Math.max(0, 120 - ageHours * 2);
    const tokenBonus = prefix && item.cmd.startsWith(prefix) ? 300 : 0;
    return tokenBonus + sameTargetBonus + item.count * 12 + recencyBonus;
  }

  function localSuggestionFor(prefix) {
    if (!prefix || prefix.length < 2) return '';
    const now = Date.now();
    let best = null;
    let bestScore = -1;
    for (const item of cmdHistory) {
      if (item.cmd.startsWith(prefix) && item.cmd.length > prefix.length) {
        const s = rankHistoryScore(item, prefix, now);
        if (s > bestScore) {
          bestScore = s;
          best = item.cmd;
        }
      }
    }
    if (best) return best.slice(prefix.length);
    for (const item of profile.builtIn) {
      if (item.startsWith(prefix) && item.length > prefix.length) {
        return item.slice(prefix.length);
      }
    }

    // Interface-generalized matching for iwpriv <iface> <subcommand/param> (e.g. rax0 / rai0 / apclii0)
    const iwMatch = prefix.match(/^iwpriv\s+([A-Za-z0-9._-]+)(\s+.*)$/);
    if (iwMatch) {
      const typedIface = iwMatch[1];
      const typedRest = iwMatch[2];
      const isApcli = /^apcli/i.test(typedIface);
      const iwCandidates = [
        ...cmdHistory.map(h => h.cmd),
        ...profile.builtIn
      ].filter(c => /^iwpriv\s+/.test(c));
      const ordered = iwCandidates.sort((a, b) => {
        const aApcli = /^iwpriv\s+apcli/i.test(a) ? 1 : 0;
        const bApcli = /^iwpriv\s+apcli/i.test(b) ? 1 : 0;
        return (aApcli === Number(isApcli) ? 0 : 1) - (bApcli === Number(isApcli) ? 0 : 1);
      });
      for (const cand of ordered) {
        const cm = cand.match(/^iwpriv\s+([A-Za-z0-9._-]+)(\s+.*)$/);
        if (cm && cm[2].startsWith(typedRest) && cm[2].length > typedRest.length) {
          return cm[2].slice(typedRest.length);
        }
      }
    }

    // Segmented matching for half-typed piped or chained commands (e.g. "uci show | gr", "dmesg && ta")
    const segMatch = prefix.match(/^.*(?:\|\||&&|[|;])\s*([^\s|;&].*)$/);
    if (segMatch) {
      const segPrefix = segMatch[1];
      if (segPrefix.length >= 2) {
        for (const item of cmdHistory) {
          const parts = item.cmd.split(/\s*(?:\|\||&&|[|;])\s*/);
          for (const part of parts) {
            if (part.startsWith(segPrefix) && part.length > segPrefix.length) {
              return part.slice(segPrefix.length);
            }
          }
        }
        for (const f of PIPE_FILTERS) {
          if (f.startsWith(segPrefix) && f.length > segPrefix.length) {
            return f.slice(segPrefix.length);
          }
        }
        for (const b of profile.builtIn) {
          if (b.startsWith(segPrefix) && b.length > segPrefix.length) {
            return b.slice(segPrefix.length);
          }
        }
      }
    }
    return '';
  }

  function selectHistoryContext(prefix) {
    if (!cmdHistory.length) return [];
    const now = Date.now();
    const firstToken = prefix.trim().split(/\s+/)[0] || '';
    return [...cmdHistory]
      .sort((a, b) => {
        const boostA = firstToken && a.cmd.startsWith(firstToken) ? 250 : 0;
        const boostB = firstToken && b.cmd.startsWith(firstToken) ? 250 : 0;
        return (rankHistoryScore(b, prefix, now) + boostB) - (rankHistoryScore(a, prefix, now) + boostA);
      })
      .slice(0, 25)
      .map(x => x.cmd);
  }

  function selectReferenceContext(prefix) {
    const entries = profile.catalog && profile.catalog.length
      ? profile.catalog
      : profile.builtIn.map(cmd => ({ cmd, desc: '' }));
    if (!entries.length) return [];
    const lowerPrefix = prefix.toLowerCase().trim();
    const tokens = lowerPrefix.split(/[\s=:|;&]+/).filter(t => t.length >= 2);
    if (!tokens.length) return [];
    const ranked = [];
    for (const entry of entries) {
      const lcCmd = entry.cmd.toLowerCase();
      const lcDesc = (entry.desc || '').toLowerCase();
      let score = 0;
      if (lcCmd.startsWith(lowerPrefix)) score += 200;
      for (const tok of tokens) {
        if (lcCmd.includes(tok)) score += 90;
        else if (lcDesc.includes(tok)) score += 50;
      }
      if (score > 0) {
        ranked.push({ score, text: entry.desc ? `${entry.cmd}  # ${entry.desc}` : entry.cmd });
      }
    }
    return ranked
      .sort((a, b) => b.score - a.score)
      .slice(0, 18)
      .map(x => x.text);
  }

  function sanitizeCompletion(raw, prefix) {
    if (!raw || typeof raw !== 'string') return '';
    let text = raw.replace(/\r?\n[\s\S]*$/, '').replace(/^`+|`+$/g, '');
    if (text.startsWith(prefix)) text = text.slice(prefix.length);
    if (!text || /[\x00-\x1f\x7f]/.test(text) || text.length > 180) return '';
    return text;
  }

  async function fetchLlmSuggestion(prefix, signal) {
    const cfg = await loadAiConfig();
    if (!cfg.enabled || !cfg.baseUrl || !cfg.model) return '';
    await loadCmdHistory();
    const tailText = stripAnsi(
      ringBuffer.subarray(Math.max(0, ringBuffer.length - 2400)).toString('utf8')
    ).replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '');
    const historyCtx = selectHistoryContext(prefix);
    const refCtx = selectReferenceContext(prefix);
    const endpoint = cfg.baseUrl.endsWith('/chat/completions')
      ? cfg.baseUrl
      : `${cfg.baseUrl}/chat/completions`;
    const headers = { 'Content-Type': 'application/json' };
    if (cfg.apiKey) headers.Authorization = `Bearer ${cfg.apiKey}`;
    const userContent = [
      historyCtx.length ? `Persisted command history:\n${historyCtx.join('\n')}` : '',
      refCtx.length ? `Matching reference commands:\n${refCtx.join('\n')}` : '',
      `Recent terminal output:\n${tailText.slice(-1100)}`,
      `Current half-typed command line: ${prefix}`
    ].filter(Boolean).join('\n\n');
    const res = await fetch(endpoint, {
      method: 'POST',
      headers,
      signal,
      body: JSON.stringify({
        model: cfg.model,
        temperature: 0.1,
        max_tokens: 96,
        messages: [
          { role: 'system', content: profile.systemPrompt },
          { role: 'user', content: userContent }
        ]
      })
    });
    if (!res.ok) return '';
    const data = await res.json();
    const content = data?.choices?.[0]?.message?.content || '';
    return sanitizeCompletion(content, prefix);
  }

  function scheduleSuggestions() {
    clearTimeout(ghostDebounce);
    clearTimeout(ghostRedrawTimer);
    if (ghostAbort) {
      ghostAbort.abort();
      ghostAbort = null;
    }
    if (!aiConfig.enabled || !cursorAtEnd || inAltScreen || inEditorApp || inSensitivePrompt || typedBuffer.length < 2) return;

    const snapshot = typedBuffer;
    const waitQuiet = Math.max(0, logBurstUntil - Date.now());
    const localDelay = Math.max(35, waitQuiet);
    const aiDelay = Math.max(220, waitQuiet + 60);

    const local = localSuggestionFor(snapshot);
    const cached = getAiCache(snapshot);
    const immediate = cached || local;
    if (immediate) {
      ghostRedrawTimer = setTimeout(() => {
        if (canShowHintNow() && typedBuffer === snapshot && pendingEchoCount === 0) {
          renderGhost(immediate);
        }
      }, localDelay);
    }
    if (cached) return;

    ghostDebounce = setTimeout(async () => {
      const cfg = await loadAiConfig();
      if (!cfg.enabled || !canShowHintNow() || typedBuffer !== snapshot) return;
      const ctrl = new AbortController();
      ghostAbort = ctrl;
      const timerAbort = setTimeout(() => ctrl.abort(), 3500);
      try {
        const suffix = await fetchLlmSuggestion(snapshot, ctrl.signal);
        if (suffix && !ctrl.signal.aborted) {
          setAiCache(snapshot, suffix);
          if (canShowHintNow() && typedBuffer === snapshot) {
            renderGhost(suffix);
          }
        }
      } catch {} finally {
        clearTimeout(timerAbort);
        if (ghostAbort === ctrl) ghostAbort = null;
      }
    }, aiDelay);
  }

  function onDeviceBytes(bytes) {
    appendRing(bytes);
    const textChunk = bytes.toString('utf8');

    if (mode === 'serial') {
      if (ALT_SCREEN_ENTER_RE.test(textChunk)) {
        inAltScreen = true;
        resetInputState();
      } else if (ALT_SCREEN_EXIT_RE.test(textChunk)) {
        inAltScreen = false;
      }
    }

    if (bytes.length > 128) aiCache.clear();

    if (pendingEchoCount > 0) {
      pendingEchoCount = Math.max(0, pendingEchoCount - bytes.length);
      if (pendingEchoCount === 0) clearTimeout(pendingEchoTimer);
      if (!screenSyncPending) return;
    }

    if (inAltScreen) return;

    const lastLine = normalizeTerminalLastLine(ringBuffer.subarray(Math.max(0, ringBuffer.length - 1024)).toString('utf8'));
    const promptMatch = lastLine.match(PROMPT_LINE_PREFIX_RE);
    if (screenSyncPending && promptMatch) {
      const liveCmd = promptMatch[1] || '';
      if (liveCmd !== screenSyncBaseline) {
        screenSyncPending = false;
        clearTimeout(screenSyncTimer);
        inSensitivePrompt = false;
        inEditorApp = false;
        logBurstUntil = 0;
        typedBuffer = liveCmd;
        cursorAtEnd = true;
        if (liveCmd.length >= 2) scheduleSuggestions();
      }
      return;
    }

    const tailClean = stripAnsi(ringBuffer.subarray(Math.max(0, ringBuffer.length - 512)).toString('utf8'));
    const endsWithNewline = /[\r\n]$/.test(tailClean);
    let tailCheck = tailClean;
    if (typedBuffer && tailCheck.endsWith(typedBuffer)) {
      tailCheck = tailCheck.slice(0, -typedBuffer.length);
    }

    if (!endsWithNewline && PASSWORD_PROMPT_RE.test(tailCheck)) {
      inSensitivePrompt = true;
      clearGhost();
      return;
    }

    if (!endsWithNewline && PROMPT_RE.test(tailCheck)) {
      inSensitivePrompt = false;
      inEditorApp = false;
      logBurstUntil = 0;
      return;
    }

    const hasLogBurst = bytes.includes(10) || bytes.length > 48 || (mode === 'serial' && bytes.includes(27));
    if (hasLogBurst) {
      inSensitivePrompt = false;
      clearGhost();
      clearTimeout(ghostDebounce);
      logBurstUntil = Date.now() + 260;
      if (bytes.includes(10)) {
        typedBuffer = '';
        cursorAtEnd = true;
      }
    }
  }

  function tryAcceptShortcut(buffer, quoted) {
    // Ctrl+F (0x06) accepts inline suggestion without auto-submitting Enter
    if (
      aiConfig.enabled &&
      ghostSuffix &&
      cursorAtEnd &&
      !quoted &&
      buffer.length === 1 &&
      buffer[0] === 6
    ) {
      const accept = ghostSuffix;
      clearGhost();
      typedBuffer += accept;
      bumpEcho(Buffer.byteLength(accept));
      if (isConnected()) writeDevice(Buffer.from(accept, 'utf8'));
      return true;
    }
    return false;
  }

  function onInputByte(byte, i, buffer, stateObj) {
    if (escIgnoreCount > 0) {
      escIgnoreCount--;
      return;
    }
    if (mode === 'ssh') {
      if (tmuxPrefixPending) {
        tmuxPrefixPending = false;
        clearGhost();
        typedBuffer = '';
        cursorAtEnd = true;
        return;
      }
      if (byte === 2) { // Ctrl+B tmux prefix
        tmuxPrefixPending = true;
        clearGhost();
        return;
      }
    }

    if (!aiConfig.enabled) return;

    if (byte === 27) { // ESC sequence
      clearGhost();
      let seqEnd = i;
      if (i + 1 < buffer.length && (buffer[i + 1] === 91 || buffer[i + 1] === 79)) {
        seqEnd = i + 1;
        if (buffer[i + 1] === 91) {
          while (seqEnd + 1 < buffer.length && !(buffer[seqEnd] >= 64 && buffer[seqEnd] <= 126 && seqEnd > i + 1)) {
            seqEnd++;
          }
        } else if (i + 2 < buffer.length) {
          seqEnd = i + 2;
        }
        escIgnoreCount = seqEnd - i;
      }
      if (i + 2 < buffer.length && buffer[i + 1] === 91 && buffer[i + 2] === 68) {
        cursorAtEnd = false; // Left Arrow
      } else if (i + 2 < buffer.length && buffer[i + 1] === 91 && (buffer[i + 2] === 65 || buffer[i + 2] === 66)) {
        // Up/Down shell history recall: sync half-recalled command line from echoed screen prompt
        screenSyncBaseline = typedBuffer;
        screenSyncPending = true;
        clearTimeout(screenSyncTimer);
        screenSyncTimer = setTimeout(() => { screenSyncPending = false; }, 350);
      } else {
        typedBuffer = '';
        cursorAtEnd = true;
      }
    } else if (byte === 13 || byte === 10) { // Enter
      clearGhost();
      screenSyncPending = false;
      const submitted = typedBuffer.trim();
      if (mode === 'ssh' && EDITOR_CMD_RE.test(submitted)) {
        inEditorApp = true;
      } else if (!inAltScreen && !inSensitivePrompt) {
        if (inEditorApp && (submitted === ':q' || submitted === ':q!' || submitted === ':wq' || submitted === 'q')) {
          inEditorApp = false;
        } else if (!inEditorApp) {
          rememberTypedCommand(submitted);
        }
      }
      typedBuffer = '';
      cursorAtEnd = true;
      inSensitivePrompt = false;
    } else if (byte === 3 || byte === 21 || byte === 4) { // Ctrl+C / Ctrl+U / Ctrl+D
      clearGhost();
      screenSyncPending = false;
      typedBuffer = '';
      cursorAtEnd = true;
      inEditorApp = false;
    } else if (byte === 9) { // Tab completion: keep syncing actual completed line from shell echo
      clearGhost();
      screenSyncBaseline = typedBuffer;
      screenSyncPending = true;
      clearTimeout(screenSyncTimer);
      screenSyncTimer = setTimeout(() => { screenSyncPending = false; }, 350);
    } else if (byte === 23) { // Ctrl+W delete word: re-sync from echoed line
      clearGhost();
      screenSyncBaseline = typedBuffer;
      screenSyncPending = true;
      clearTimeout(screenSyncTimer);
      screenSyncTimer = setTimeout(() => { screenSyncPending = false; }, 350);
    } else if (byte === 127 || byte === 8) { // Backspace
      clearGhost();
      if (cursorAtEnd && typedBuffer.length > 0) {
        typedBuffer = typedBuffer.slice(0, -1);
        stateObj.changed = true;
        bumpEcho(3);
      }
    } else if (byte >= 32 && byte <= 126 && cursorAtEnd && !inEditorApp && !inAltScreen) {
      const ch = String.fromCharCode(byte);
      clearGhost();
      typedBuffer += ch;
      bumpEcho(1);
      if (ghostSuffix && ghostSuffix.startsWith(ch) && !' |&;/.-'.includes(ch)) {
        const rest = ghostSuffix.slice(1);
        if (rest) {
          ghostRedrawTimer = setTimeout(() => {
            if (canShowHintNow() && typedBuffer.endsWith(ch)) renderGhost(rest);
          }, 25);
        }
      }
      stateObj.changed = true;
    }
  }

  return {
    init: async () => { await Promise.all([loadCmdHistory(), loadAiConfig()]); },
    reloadAiConfig: () => loadAiConfig(true),
    flushHistory: flushCmdHistory,
    clearGhost,
    resetInputState,
    onDeviceBytes,
    tryAcceptShortcut,
    onInputByte,
    scheduleSuggestions,
    getTailBytes
  };
}

// Independently authored examples, not an export of MobaXterm's active rules.
// These sets are opt-in and deliberately bounded to keep terminal writes safe.
const m = (keyword, color, extra = {}) => ({ keyword, color, mode: 'regex', mobaStandard: true, ...extra })
const green = '#18ed93'
const magenta = '#ff4dff'
const blue = '#1296be'
const yellow = '#dedc12'
const red = '#ff6060'
const shell = [
  m('(?<!\\\\)(?:^|(?<=\\s))#[^\\r\\n]{0,512}', green),
  m('\\$\\(\\([^()\\r\\n]{1,128}\\)\\)', yellow),
  m('\\$\\([^()\\r\\n]{1,128}\\)|`[^`\\r\\n]{1,128}`', red),
  m('\\$\\{[a-z_][a-z0-9_]{0,63}\\}|\\$[a-z_][a-z0-9_]{0,63}|\\$[?@#$]', yellow),
  m('(?<![a-z0-9_/.-])--?[a-z][a-z0-9_-]{0,63}', green),
  m('(?<![a-z0-9_-])(?:for|while|do|done|if|then|else|elif|fi|case|esac|return|continue|exit)(?![a-z0-9_-])', magenta),
  m('(?<![a-z0-9_/.-])/dev/null(?![a-z0-9_/.-])|\\|\\||&&', blue),
  m('(?<![a-z0-9_-])(?:echo|printf|export|unset|setenv|alias|function)(?![a-z0-9_-])', green)
]
const network = [
  m('(?<![a-z0-9])(?:[0-9a-f]{2}[:-]){5}[0-9a-f]{2}(?![a-z0-9])', magenta),
  m('(?<![a-z0-9])(?:[0-9a-f]{4}\\.){2}[0-9a-f]{4}(?![a-z0-9])', magenta),
  m('(?<![a-z0-9_-])(?:GigabitEthernet|FastEthernet|Gi|Fa|Vlan|Dot11Radio|bvi)[0-9]+(?:[/.][0-9]+){0,4}(?![a-z0-9_-])', magenta),
  m('(?<![a-z0-9_-])(?:administratively down|session disconnected|session closed|rejected|does not exist)(?![a-z0-9_-])', red),
  m('(?<![a-z0-9_-])(?:session opened|active|up)(?![a-z0-9_-])', green),
  m('(?<![a-z0-9_-])(?:shutdown|unassigned|discarded|discarding)(?![a-z0-9_-])', yellow)
]
export const mobaShellRules = [...shell, ...network]
export const mobaOptionalPresets = [
  { name: 'Unix Shell（试用）', description: '独立 Shell 示例规则：变量、命令替换、注释、控制流和常见命令。', keywords: shell },
  { name: 'Cisco（试用）', description: '独立网络设备示例规则：接口、MAC 地址和接口状态。', keywords: network },
  { name: 'Perl（试用）', description: '独立 Perl 示例规则：变量、声明、流程控制、注释及操作符。', keywords: [
    m('(?<!\\\\)#([^\\r\\n]{0,512})', green), m('[$@%][a-z_][a-z0-9_]{0,63}', yellow),
    m('(?<![a-z0-9_])(?:my|our|local|sub|use|package|return|if|elsif|else|unless|while|foreach)(?![a-z0-9_])', magenta),
    m('(?<![a-z0-9_])(?:print|say|warn|die|eval)(?![a-z0-9_])', green), m('=>|=~|!~|&&|\\|\\|', blue)
  ] },
  { name: 'SQL（试用）', description: '独立 SQL 示例规则：查询、连接、逻辑运算、注释及字符串。', keywords: [
    m('--[^\\r\\n]{0,512}', green), m("'(?:[^'\\r\\n]|''){0,128}'", yellow),
    m('(?<![a-z0-9_])(?:select|from|where|join|inner|outer|left|right|on|group|order|by|having|limit)(?![a-z0-9_])', magenta),
    m('(?<![a-z0-9_])(?:insert|into|values|update|set|delete|create|alter|drop|table)(?![a-z0-9_])', magenta),
    m('(?<![a-z0-9_])(?:and|or|not|is|in|like|between|null)(?![a-z0-9_])', blue)
  ] }
]

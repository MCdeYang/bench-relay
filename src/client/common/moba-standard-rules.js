// Independently expressed, bounded rules informed by the user's sample file.
// These are a compatibility preset, not a copy of Moba's active definition.
const red = '#ff6060'
const green = '#18ed93'
const yellow = '#dedc12'
const magenta = '#ff4dff'
const cyan = green
const rg = (keyword, color, wholeWord = true) => ({ keyword, color, mode: 'regex', wholeWord, mobaStandard: true })
const literal = (keyword, color) => ({ keyword, color, mode: 'literal', wholeWord: true, mobaStandard: true })

// Order is priority: URL and full phrases before their component words; red
// refused takes precedence over the yellow sample where the categories overlap.
export const mobaStandardRules = [
  { ...literal('BSDmakefile', green), caseSensitive: true, mobaFilename: true },
  { ...rg('https?://[a-z0-9][a-z0-9._~:/?#@!$&%+={}()-]{0,510}[a-z0-9/_~#=)}-]', 'default'), underline: true },
  rg('last (?:failed )?login:', cyan, false),
  rg('(?:operation|connection|authentication|access|permission) (?:denied|disallowed|not allowed|refused|problem|failed|failure|not permitted)', red),
  rg('(?:bad|wrong|incorrect|improper|invalid|unsupported)(?: file| memory)? (?:descriptor|alloc(?:ation)?|addr(?:ess)?|owner(?:ship)?|arg(?:ument)?|param(?:eter)?|setting|length|filename)', red),
  rg('no [a-z]{1,32}(?: [a-z]{1,32})? found', red),
  rg('(?:not properly|not supported|not ok|not implemented|core dump|segmentation fault)', red),
  rg('not allowed|not permitted|disallowed|problem|refused', red),
  rg('(?:connection (?:to (?:remote host|[a-z0-9.]{1,100}) )?)?(?:not responding|closed|terminated|stopped)', yellow),
  rg('(?:command|binary|file) not found|no more [a-z]{1,32} available|out of (?:space|memory)|low (?:memory|disk)|caught signal [0-9]{1,5}', yellow),
  rg('could not|unable to', yellow),
  rg('(?<=[=:\\"\'.,;({\\[>]) {0,8}(?:true|yes|ok)(?=$|[\\s=:\\"\'.,;)}\\]>])', green, false),
  rg('(?<=[=:\\"\'.,;({\\[>]) {0,8}(?:no|ko)(?=$|[\\s=:\\"\'.,;)}\\]>])', red, false),
  rg('(?:25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])(?:\\.(?:25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])){3}', magenta),
  rg('localhost|null|none', magenta),
  rg('(?<![a-z0-9_&-])\\((?:ee|ni)\\)(?![a-z0-9_&-])', red, false),
  rg('(?<![a-z0-9_&-])\\((?:ww|\\?\\?)\\)(?![a-z0-9_&-])', yellow, false),
  rg('(?<![a-z0-9_&-])\\((?:ii|!!)\\)(?![a-z0-9_&-])', cyan, false),
  rg('not properly|improperly|invalid|unsupported|segfault|corruption|corrupted|corrupt|overflow|underrun|unimplemented|unsuccessfull|permerrors?|fehlers?|errore|errors?|erreurs?|fejl|virhe|erro|crashed|crash|fel|refused', red),
  rg('accepted|allowed|connected|erfolgreich|exitoso|successo|sucedido|successfully|successful|succeeded', green),
  rg('cannot|exited|unexpected|unknown|disconnected|deprecated|disconnection|disconnect|advertencia|avvertimento|attention|warnings?|achtung|exclamation|alerts?|warnungs?|advarsel|pedwarn|aviso|varoitus|upozorenje|peringatan|uyari|varning|avertissement', yellow),
  rg('launching|checking|loading|creating|building|important|booting|starting|notice|informational|informationen|informazioni|oplysninger|informations?|informasi|note', cyan),
  ...[
    ['success', green], ['enabled', green], ['warning', yellow], ['warn', yellow],
    ['disabled', yellow], ['error', red], ['failed', red], ['failure', red],
    ['denied', red], ['false', red], ['info', cyan]
  ].map(([word, color]) => literal(word, color))
]

export const previousMobaStandardRules = mobaStandardRules.map(rule => {
  const previous = { ...rule }
  if (rule.color === green && /last \(\?:failed|launching|\(\?:ii|^info$/.test(rule.keyword)) previous.color = '#54ccef'
  if (rule.underline) { previous.color = '#cccccc'; delete previous.underline }
  return previous
})

export function sameKeywordRule (a, b) {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)])
  const value = (rule, key) => {
    if (key === 'enabled') return rule[key] !== false
    if (['caseSensitive', 'wholeWord', 'mobaStandard', 'mobaFilename', 'underline'].includes(key)) return !!rule[key]
    return rule[key]
  }
  return [...keys].every(key => value(a, key) === value(b, key))
}

const legacyRules = previousMobaStandardRules.flatMap((previous, i) => {
  const current = mobaStandardRules[i]
  return sameKeywordRule(previous, current) ? [] : [{ previous, current }]
})

export function applyDefaultKeywordRules (config) {
  if (config.keywords === undefined) return { ...config, keywords: mobaStandardRules.map(rule => ({ ...rule })) }
  if (!Array.isArray(config.keywords)) return config
  let changed = false
  const keywords = config.keywords.map(rule => {
    // Match only untouched, marked defaults. Keep custom priorities, empty
    // lists, intentionally disabled rows and any customized style unchanged.
    const upgrade = rule?.mobaStandard && legacyRules.find(({ previous }) => sameKeywordRule(rule, previous))
    if (!upgrade) return rule
    changed = true
    return { ...rule, color: upgrade.current.color, ...(upgrade.current.underline ? { underline: true } : {}) }
  })
  return changed ? { ...config, keywords } : config
}

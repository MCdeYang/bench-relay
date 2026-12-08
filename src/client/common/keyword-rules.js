import { mobaStandardRules } from './moba-standard-rules.js'
import { mobaShellRules, mobaOptionalPresets } from './moba-optional-rules.js'

const keywordColors = ['red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white']
const safePresetRegex = new Set([...mobaStandardRules, ...mobaShellRules, ...mobaOptionalPresets.flatMap(p => p.keywords)].filter(rule => rule.mode === 'regex').map(rule => rule.keyword))

export const maxKeywordRules = 100
export const maxKeywordLength = 256
export const maxKeywordImportLength = 65536
const allowedKeys = new Set(['keyword', 'color', 'mode', 'caseSensitive', 'wholeWord', 'enabled', 'mobaStandard', 'underline', 'mobaFilename'])

export function validateKeywordRules (rules, { imported = false } = {}) {
  if (!Array.isArray(rules) || rules.length > maxKeywordRules) throw new Error(`最多允许 ${maxKeywordRules} 条高亮规则`)
  for (const rule of rules) {
    if (!rule || typeof rule !== 'object' || Array.isArray(rule) || Object.keys(rule).some(key => !allowedKeys.has(key))) throw new Error('无效的高亮规则字段')
    if (typeof rule.keyword !== 'string' || rule.keyword.length > maxKeywordLength || [...rule.keyword].some(c => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)) throw new Error(`关键词必须是不超过 ${maxKeywordLength} 个字符的单行文本`)
    if (typeof rule.color !== 'string' || (!keywordColors.includes(rule.color) && !(rule.color === 'default' && rule.underline === true) && !/^#[0-9a-f]{6}$/i.test(rule.color))) throw new Error('颜色必须是预设名称或 #RRGGBB')
    if (rule.mode !== undefined && !['literal', 'regex'].includes(rule.mode)) throw new Error('无效的匹配模式')
    for (const key of ['caseSensitive', 'wholeWord', 'enabled', 'mobaStandard', 'underline', 'mobaFilename']) {
      if (rule[key] !== undefined && typeof rule[key] !== 'boolean') throw new Error(`${key} 必须为布尔值`)
    }
    if (rule.mode !== 'literal') {
      // Imported expressions use a deliberately conservative subset: no
      // repetition, groups or alternation. Existing local rules remain usable.
      if (imported && !safePresetRegex.has(rule.keyword) && /[()*+?{}|]/.test(rule.keyword)) throw new Error('导入的正则表达式仅支持无重复、分组和或运算的安全子集；可使用普通文本模式')
      try { RegExp(rule.keyword, rule.caseSensitive ? 'g' : 'gi') } catch { throw new Error('无效的正则表达式') }
    }
  }
  return rules
}

export function parseKeywordImport (text) {
  if (typeof text !== 'string' || new TextEncoder().encode(text).length > maxKeywordImportLength) throw new Error('高亮文件不能超过 64 KiB')
  return validateKeywordRules(JSON.parse(text), { imported: true })
}

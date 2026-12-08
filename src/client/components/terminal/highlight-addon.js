export class KeywordHighlighterAddon {
  constructor (keywords, isHighlightDisabled = () => false, getKeywords, isMobaTheme = () => false) {
    this.keywords = keywords || []
    this.isHighlightDisabled = isHighlightDisabled
    this.getKeywords = getKeywords
    this.isMobaTheme = isMobaTheme
    this.sgrStyles = new Set()
    this.compiledPatterns = this.compilePatterns()
    // Lines longer than this are written without highlighting. Write coalescing
    // in the attach addon merges ordinary command output (e.g. `show running-config`)
    // into chunks well over this size, so large writes are highlighted line by
    // line instead of being skipped whole; only single huge lines are skipped.
    this.maxHighlightLength = 4096
    // Writes larger than this bypass keyword highlighting entirely: a command
    // flood or download progress, where scanning every byte (and rebuilding the
    // result string) is pure overhead.
    this.maxHighlightChunkLength = 256 * 1024
    // Compile the ANSI/OSC splitter once instead of allocating a new RegExp on
    // every write (this was the #1 allocation in the hot path under load).
    const ESC = String.fromCharCode(27) // \x1b
    const BEL = String.fromCharCode(7) // \x07
    // eslint-disable-next-line no-control-regex
    this._ansiPattern = new RegExp('(' + ESC + '\\][^' + BEL + ESC + ']*(?:' + BEL + '|' + ESC + '\\\\)|' + ESC + '\\[\\??[0-9:;]*[A-Za-z])', 'g')
  }

  // Pre-compile all regex patterns once for better performance
  compilePatterns = () => {
    const patterns = []
    for (const obj of this.keywords) {
      const { keyword, color = 'red', mode, caseSensitive, wholeWord, enabled, mobaStandard, underline, mobaFilename } = obj || {}
      if (typeof keyword === 'string' && keyword && enabled !== false) {
        try {
          const expression = mode === 'literal' ? keyword.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') : keyword
          patterns.push({
            regex: new RegExp(expression, caseSensitive ? 'g' : 'gi'),
            wholeWord: !!wholeWord,
            mobaStandard: !!mobaStandard,
            mobaFilename: !!mobaFilename,
            isExactMobaFilename: !!mobaFilename && mode === 'literal' && keyword === 'BSDmakefile',
            underline: !!underline,
            colorCode: this.getColorCode(color)
          })
        } catch (e) {
          console.error('Invalid keyword regex:', keyword, e)
        }
      }
    }
    return patterns
  }

  getColorCode = (color) => {
    if (color === 'default') return ''
    if (typeof color === 'string' && /^#[0-9a-f]{6}$/i.test(color)) {
      const rgb = [1, 3, 5].map(i => parseInt(color.slice(i, i + 2), 16))
      return `\u001b[38;2;${rgb.join(';')}m`
    }
    const colorMap = {
      green: '\u001b[32m',
      yellow: '\u001b[33m',
      blue: '\u001b[34m',
      magenta: '\u001b[35m',
      cyan: '\u001b[36m',
      white: '\u001b[37m',
      red: '\u001b[31m'
    }
    return colorMap[color] || colorMap.red
  }

  containsDcsSequence = (text) => {
    const ESC = String.fromCharCode(27)
    return text.includes(ESC + 'P')
  }

  escape = str => {
    return str.replace(/\\x1B/g, '\\x1B')
      .replace(/\033/g, '\\033')
  }

  highlightKeywords = (text) => {
    // Early exit if no patterns
    if (this.compiledPatterns.length === 0) {
      return text
    }

    // Split text into segments: ANSI/OSC sequences vs plain text
    // Match OSC sequences (ESC ] ... BEL or ESC ] ... ESC \) and CSI sequences (ESC [ ... letter)
    const ansiPattern = this._ansiPattern
    ansiPattern.lastIndex = 0

    const segments = []
    let lastIndex = 0
    let match

    while ((match = ansiPattern.exec(text)) !== null) {
      // Add plain text before this sequence
      if (match.index > lastIndex) {
        segments.push({ type: 'text', content: text.slice(lastIndex, match.index) })
      }
      // Add the ANSI sequence (don't highlight)
      segments.push({ type: 'ansi', content: match[0] })
      lastIndex = ansiPattern.lastIndex
    }

    // Add remaining plain text
    if (lastIndex < text.length) {
      segments.push({ type: 'text', content: text.slice(lastIndex) })
    }

    // Highlight only plain text segments using two-phase approach
    // to prevent patterns from interfering with each other's ANSI codes
    const result = segments.map(seg => {
      if (seg.type === 'ansi') {
        this.recordSgr(seg.content)
        return seg.content
      }
      const content = seg.content
      // Do not replace foreground colors explicitly supplied by the remote
      // application. Resume highlighting after it restores the default.
      if (this.foregroundIsCustom) {
        // Only the observed filename in the Moba profile is recolored; put
        // the server's indexed cyan back immediately after the exact token.
        const filenameRule = this.foregroundCyan && this.isMobaTheme() &&
          this.compiledPatterns.find(rule => rule.isExactMobaFilename && rule.colorCode)
        if (filenameRule) {
          return content.replace(/(?<![\p{L}\p{N}_&-])BSDmakefile(?![\p{L}\p{N}_&-])/gu,
            match => filenameRule.colorCode + match + this.foregroundCyan)
        }
        return content
      }
      // Phase 1: collect all match positions from all patterns on original text
      const matches = []
      for (const { regex, colorCode, wholeWord, mobaStandard, mobaFilename, underline } of this.compiledPatterns) {
        if (mobaFilename && !this.isMobaTheme()) continue
        if (mobaStandard && this.sgrStyles.size) continue
        regex.lastIndex = 0
        let m
        while ((m = regex.exec(content)) !== null) {
          if (m[0].length === 0) {
            regex.lastIndex++
            continue
          }
          const wordChar = mobaStandard ? /[\p{L}\p{N}_&-]/u : /[\p{L}\p{N}_]/u
          if (wholeWord && ((m.index > 0 && wordChar.test(content[m.index - 1])) ||
              (m.index + m[0].length < content.length && wordChar.test(content[m.index + m[0].length])))) continue
          matches.push({
            start: m.index,
            end: m.index + m[0].length,
            text: m[0],
            underline,
            colorCode
          })
          if (matches.length > 8192) return content
        }
      }
      if (matches.length === 0) {
        return content
      }
      // Rule order determines priority for every overlapping match.
      const occupied = new Uint8Array(content.length)
      const filtered = []
      for (const item of matches) {
        if (occupied.subarray(item.start, item.end).some(Boolean)) continue
        occupied.fill(1, item.start, item.end)
        filtered.push(item)
      }
      filtered.sort((a, b) => a.start - b.start)
      // Build result with ANSI codes inserted at correct positions
      let highlighted = ''
      let pos = 0
      for (const m of filtered) {
        highlighted += content.slice(pos, m.start)
        // Highlighting only runs on the default foreground. Restore just that
        // color so bold, italic, underline and background remain untouched.
        highlighted += (m.underline ? '\u001b[4m' : '') + m.colorCode + m.text + (m.colorCode ? '\u001b[39m' : '') + (m.underline ? '\u001b[24m' : '')
        pos = m.end
      }
      highlighted += content.slice(pos)
      return highlighted
    }).join('')

    return result
  }

  // Highlight a write of any size: small writes in one pass, larger ones line
  // by line so a long line can't make the whole chunk skip highlighting.
  highlightChunk = (text) => {
    if (this.compiledPatterns.length === 0 || text.length > this.maxHighlightChunkLength) {
      return text
    }
    if (text.length <= this.maxHighlightLength) {
      return this.highlightKeywords(text)
    }
    return text.split('\n').map(line => {
      if (line.length <= this.maxHighlightLength) return this.highlightKeywords(line)
      this._ansiPattern.lastIndex = 0
      for (const match of line.matchAll(this._ansiPattern)) this.recordSgr(match[0])
      return line
    }).join('\n')
  }

  // Do not insert escape codes into a control sequence split across writes.
  // Plain keywords split across writes are intentionally not buffered: terminal
  // prompts and xterm write callbacks must not wait for a future packet.
  recordSgr = (sequence) => {
    if (sequence.startsWith('\u001b[') && /^[0-9:;]*m$/.test(sequence.slice(2))) {
      const parts = sequence.slice(2, -1).split(';')
      for (let i = 0; i < parts.length; i++) {
        const value = Number(parts[i].split(':')[0] || 0)
        if (value === 0) {
          this.foregroundIsCustom = false
          this.foregroundCyan = null
          this.sgrStyles.clear()
        } else if (value === 39) { this.foregroundIsCustom = false; this.foregroundCyan = null } else if ((value >= 30 && value <= 37) || (value >= 90 && value <= 97) || value === 38) {
          this.foregroundIsCustom = true
          this.foregroundCyan = value === 36 || value === 96 ? `\u001b[${value}m` :
            value === 38 && parts[i + 1] === '5' && ['6', '14'].includes(parts[i + 2]) ? `\u001b[38;5;${parts[i + 2]}m` : null
        }
        if (value === 4 && parts[i].startsWith('4:0')) this.sgrStyles.delete('style-4')
        else if (value >= 1 && value <= 9) this.sgrStyles.add(value === 2 ? 'dim' : `style-${value}`)
        if (value === 21) this.sgrStyles.add('style-4')
        if (value === 22) { this.sgrStyles.delete('style-1'); this.sgrStyles.delete('dim') }
        if (value >= 23 && value <= 29) {
          this.sgrStyles.delete(`style-${value - 20}`)
          if (value === 25) this.sgrStyles.delete('style-6')
        }
        if ((value >= 40 && value <= 47) || (value >= 100 && value <= 107) || value === 48) this.sgrStyles.add('background')
        if (value === 49) this.sgrStyles.delete('background')
        if (value === 53) this.sgrStyles.add('overline')
        if (value === 55) this.sgrStyles.delete('overline')
        if (['38', '48', '58'].includes(parts[i])) {
          if (parts[i + 1] === '2') i += 4
          else if (parts[i + 1] === '5') i += 2
        }
      }
    }
  }

  controlSequenceIncomplete = (text, alwaysRecord = false) => {
    const hadPending = !!this.controlState
    let state = this.controlState || ''
    let buffer = this.controlBuffer || ''
    const completed = []
    for (const char of text) {
      if (!state) {
        if (char === '\u001b') { state = 'escape'; buffer = char }
      } else {
        if (buffer.length < 4096) buffer += char
        if (state === 'escape') {
          state = char === '[' ? 'csi' : char === ']' ? 'osc' : char === 'P' ? 'dcs' : ''
        } else if (state === 'csi') {
          if (char >= '@' && char <= '~') state = ''
        } else if (state === 'osc' || state === 'dcs') {
          if (char === '\u0007' && state === 'osc') state = ''
          else if (char === '\u001b') state += '-escape'
        } else if (state.endsWith('-escape')) {
          state = char === '\\' ? '' : state.slice(0, -7)
        }
        if (!state) { completed.push(buffer); buffer = '' }
      }
    }
    this.controlState = state
    this.controlBuffer = buffer
    const skip = hadPending || !!state || this.containsDcsSequence(text)
    if (skip || alwaysRecord) completed.forEach(this.recordSgr)
    return skip
  }

  activate (terminal) {
    this.terminal = terminal
    // Store the original write method properly bound to terminal
    this.originalWrite = terminal.write.bind(terminal)
    const self = this
    terminal.write = function (data, callback) {
      if (typeof data !== 'string') {
        if (data instanceof Uint8Array) {
          self.dataDecoder ||= new TextDecoder()
          self.controlSequenceIncomplete(self.dataDecoder.decode(data, { stream: true }), true)
        }
        return self.originalWrite(data, callback)
      }
      // displayRaw applies to every write regardless of size: raw mode shows
      // escape sequences as text, so skipping escape() for large chunks would
      // let raw ESC bytes be interpreted by xterm instead of displayed.
      if (terminal.displayRaw) {
        return self.originalWrite(self.escape(data), callback)
      }
      if (self.getKeywords) {
        const current = self.getKeywords() || []
        if (current !== self.keywords) {
          self.keywords = current
          self.compiledPatterns = self.compilePatterns()
        }
      }
      const disabled = self.isHighlightDisabled()
      if (self.controlSequenceIncomplete(data, disabled || data.length > self.maxHighlightChunkLength)) {
        return self.originalWrite(data, callback)
      }
      return self.originalWrite(disabled ? data : self.highlightChunk(data), callback)
    }
  }

  dispose () {
    // Restore the original write method when disposing the addon
    this.terminal.write = this.originalWrite
    this.originalWrite = null
    this.terminal = null
  }
}

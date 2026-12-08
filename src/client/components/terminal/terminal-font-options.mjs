// Moba's BoldAsFont=0 keeps the regular glyph and uses the bright palette.
export function boldFontWeightForTheme (theme) {
  return theme === 'mobaxterm' ? 'normal' : 'bold'
}

// A bookmark overrides the saved profile; zoom remains a per-terminal action.
export function resolveTerminalFont (tab = {}, config = {}) {
  return {
    fontFamily: tab.fontFamily || config.fontFamily,
    fontSize: tab.fontSize || config.fontSize
  }
}

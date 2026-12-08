import { Button, Dropdown, Space } from 'antd'
import BookmarkTransport from '../tree-list/bookmark-transport'
import download from '../../common/download'
import time from '../../common/time'
import { keywordPresets, mergeKeywordPreset } from '../../common/keyword-presets'
import { maxKeywordImportLength, parseKeywordImport, validateKeywordRules } from '../../common/keyword-rules.js'

const e = window.translate

export default class KeywordsTransport extends BookmarkTransport {
  name = 'keywords-highlight'

  beforeUpload = async (file) => {
    const { store } = this.props
    try {
      if (typeof file.size === 'number' && file.size > maxKeywordImportLength) throw new Error('高亮文件不能超过 64 KiB')
      const txt = file.fileContent !== undefined
        ? file.fileContent
        : await window.fs.readFile(file.filePath)
      const existing = store.config.keywords || []
      const seen = new Set(existing.map(rule => JSON.stringify(rule)))
      const added = parseKeywordImport(txt).filter(rule => !seen.has(JSON.stringify(rule)))
      store.setConfig({ keywords: validateKeywordRules([...existing, ...added]) })
    } catch (e) {
      store.onError(e)
    }
    this.props.resetKeywordForm()
    return false
  }

  handleDownload = () => {
    const { store } = this.props
    const arr = store.config.keywords || []
    const txt = JSON.stringify(arr, null, 2)
    const stamp = time(undefined, 'YYYY-MM-DD-HH-mm-ss')
    download('electerm-' + this.name + '-' + stamp + '.json', txt)
  }

  handleApplyPreset = ({ key }) => {
    const { store } = this.props
    const preset = keywordPresets.find(p => p.name === key)
    if (!preset) {
      return
    }
    try {
      store.setConfig({ keywords: validateKeywordRules(mergeKeywordPreset(store.config.keywords, preset)) })
    } catch (err) {
      store.onError(err)
      return
    }
    this.props.resetKeywordForm()
  }

  renderPresets () {
    const items = keywordPresets.map(p => ({
      key: p.name,
      label: <span title={p.description}>{p.name}</span>
    }))
    return (
      <Dropdown
        menu={{ items, onClick: this.handleApplyPreset }}
        trigger={['click']}
        key='presets'
      >
        <Button
          title={e('presets')}
          className='keyword-presets-icon'
        >
          {e('presets')}
        </Button>
      </Dropdown>
    )
  }

  render () {
    return (
      <Space.Compact>
        {this.renderExport()}
        {this.renderImport()}
        {this.renderPresets()}
      </Space.Compact>
    )
  }
}

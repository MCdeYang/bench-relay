import { useState } from 'react'
import { Popover } from 'antd'
import { FolderOpenOutlined, EditOutlined, PlusOutlined } from '@ant-design/icons'
import { auto } from 'manate/react'
import { openFileSite } from '../../common/open-file-site'
import { fileSiteProtocol } from '../../common/file-site-protocol'

export default auto(function SitePicker ({ currentId, compact = false }) {
  const { store } = window
  const [open, setOpen] = useState(false)
  const sites = store.bookmarks.filter(item => item.host && (!item.type || item.type === 'ssh' || item.type === 'remote'))
  const content = (
    <div className='file-site-menu'>
      <div className='file-site-heading'>文件站点 <span>SFTP / SCP</span></div>
      {sites.length === 0 && <div className='file-site-empty'>尚无保存的站点</div>}
      {sites.map(site => (
        <div className='file-site-row' key={site.id}>
          <button type='button' className='file-site-open' onClick={() => { setOpen(false); openFileSite(store, site.id) }} title={`${site.username || ''}@${site.host}`}>
            <FolderOpenOutlined /> {site.title || site.host} <span className='file-site-protocol'>{fileSiteProtocol(site).toUpperCase()}</span>{site.id === currentId ? ' · 当前' : ''}
          </button>
          <button type='button' className='file-site-edit' aria-label={`编辑 ${site.title || site.host}`} onClick={() => { setOpen(false); store.openBookmarkEdit(site) }}><EditOutlined /></button>
        </div>
      ))}
      <button type='button' className='file-site-new' onClick={() => { setOpen(false); store.onNewSsh() }}><PlusOutlined /> 新建站点</button>
    </div>
  )
  return (
    <Popover trigger='click' placement={compact ? 'rightTop' : 'bottomRight'} content={content} open={open} onOpenChange={setOpen}>
      <button type='button' className={compact ? 'file-sites-sidebar control-icon' : 'file-site-selector'} title='选择或管理文件站点' aria-label='文件站点'>
        <FolderOpenOutlined />{!compact && ' 站点'}
      </button>
    </Popover>
  )
})

import { useMemo, useState } from 'react'
import {
  ArrowUpOutlined,
  EyeInvisibleFilled,
  EyeFilled,
  ReloadOutlined,
  ArrowRightOutlined,
  LoadingOutlined,
  HomeOutlined,
  PlusOutlined,
  HistoryOutlined,
  MenuOutlined,
  HddOutlined
} from '@ant-design/icons'
import {
  Button,
  Input,
  Tooltip,
  Popover
} from 'antd'
import {
  typeMap, isWin
} from '../../common/constants'
import AddrBookmark from './address-bookmark'

const e = window.translate

function AddressPrefixIcons (props) {
  const {
    type,
    host,
    realPath
  } = props
  const isShow = props[`${type}ShowHiddenFile`]
  const title = `${isShow ? e('hide') : e('show')} ${e('hfd')}`
  const Icon = isShow ? EyeFilled : EyeInvisibleFilled
  return (
    <>
      <Tooltip
        title={title}
        placement='topLeft'
        arrow={{ pointAtCenter: true }}
      >
        <Icon
          type='eye'
          className='mg1r'
          onClick={() => props.toggleShowHiddenFile(type)}
        />
      </Tooltip>
      <Tooltip
        title={e('goParent')}
        arrow={{ pointAtCenter: true }}
        placement='topLeft'
      >
        <ArrowUpOutlined
          onClick={() => props.goParent(type)}
          className='mg1r'
        />
      </Tooltip>
      <HomeOutlined
        onClick={() => props.gotoHome(type)}
        className='mg1r'
      />
      <AddrBookmark
        store={window.store}
        realPath={realPath}
        host={host}
        type={type}
        className='mg1r'
        navigate={props.navigate}
      />
    </>
  )
}

function MobileAddressPrefix (props) {
  const [open, setOpen] = useState(false)
  const content = (
    <div className='sftp-addr-menu-content'>
      <AddressPrefixIcons {...props} />
    </div>
  )
  return (
    <Popover
      content={content}
      trigger='click'
      placement='bottomLeft'
      open={open}
      onOpenChange={setOpen}
    >
      <MenuOutlined className='sftp-addr-menu-icon' />
    </Popover>
  )
}

function renderAddonBefore (props, realPath) {
  if (window.store.isMobile) {
    return (
      <MobileAddressPrefix {...props} realPath={realPath} />
    )
  }
  return (
    <AddressPrefixIcons {...props} realPath={realPath} />
  )
}

function renderAddonAfter (isLoadingRemote, onGoto, GoIcon, type, handleUploadFromBrowser) {
  const handleClick = (e) => {
    e.stopPropagation()
    if (!isLoadingRemote) {
      onGoto(type)
    }
  }
  return (
    <>
      {
        type === typeMap.local && window.et.isWebApp
          ? (
            <PlusOutlined
              className='mg1r'
              title={e('uploadFromBrowser')}
              onClick={(e) => {
                e.stopPropagation()
                handleUploadFromBrowser()
              }}
            />
            )
          : null
      }
      <GoIcon
        onClick={handleClick}
      />
    </>
  )
}

export default function AddressBar (props) {
  const {
    loadingSftp,
    type,
    onGoto
  } = props
  const n = `${type}PathTemp`
  const path = props[n]
  const realPath = props[`${type}Path`]
  const isLoadingRemote = type === typeMap.remote && loadingSftp
  const GoIcon = isLoadingRemote
    ? LoadingOutlined
    : (realPath === path ? ReloadOutlined : ArrowRightOutlined)
  const [driveMenu, setDriveMenu] = useState({ status: 'idle', roots: [] })
  const [drivesOpen, setDrivesOpen] = useState(false)
  const isLocalWindows = isWin && type === typeMap.local
  const canBrowse = !window.et?.isWebApp && typeof window.api?.openDialog === 'function'
  const activeDrive = realPath?.match(/^[a-z]:/i)?.[0]?.toUpperCase()
  const showDrives = async open => {
    setDrivesOpen(open)
    if (!open) return
    setDriveMenu(prior => ({ ...prior, status: 'loading' }))
    try {
      const roots = await window.fs.readdirAsync('/')
      setDriveMenu({ roots, status: 'loaded' })
    } catch {
      setDriveMenu(prior => ({ ...prior, status: 'error' }))
    }
  }
  const openLocalLocation = location => {
    setDrivesOpen(false)
    props.navigate(type, /^[A-Za-z]:$/.test(location) ? location + '\\' : location)
  }
  const browseLocal = async () => {
    setDrivesOpen(false)
    try {
      const [folder] = (await window.api.openDialog({
        title: e('chooseFolder'),
        defaultPath: realPath && realPath !== '/' ? realPath : undefined,
        properties: ['openDirectory', 'dontAddToRecent'],
        noBrowserTransfer: true
      })) || []
      if (folder) openLocalLocation(folder)
    } catch (err) {
      window.store.onError(err)
    }
  }
  const [historyOpen, setHistoryOpen] = useState(false)
  const locations = useMemo(() => historyOpen
    ? props.history.read().filter(entry => entry.path !== realPath || entry.item)
    : [], [historyOpen, props.history, realPath])
  const history = historyOpen && locations.map(({ path, item }) => (
    <Button
      key={path}
      type='text'
      className='sftp-location'
      title={item ? path + ' · ' + item : path}
      onClick={() => {
        setHistoryOpen(false)
        props.navigate(type, path, item)
      }}
    >
      <span className='elli'>{path}</span>
      {item && <small className='elli'>{item}</small>}
    </Button>
  ))

  return (
    <div className='pd1y sftp-title-wrap'>
      {isLocalWindows && (
        <Popover
          trigger='click'
          placement='bottomLeft'
          open={drivesOpen}
          onOpenChange={showDrives}
          content={
            <div className='file-drive-menu'>
              {driveMenu.roots.map(root => (
                <button
                  type='button'
                  key={root}
                  aria-current={root === activeDrive ? 'location' : undefined}
                  onClick={() => openLocalLocation(root)}
                >
                  {root}
                </button>
              ))}
              {driveMenu.status === 'loading' && <small>正在读取盘符…</small>}
              {driveMenu.status === 'error' && <small>无法读取盘符，可直接输入路径。</small>}
              {driveMenu.status === 'loaded' && !driveMenu.roots.length && <small>未找到盘符，可直接输入路径。</small>}
              {canBrowse && <button type='button' onClick={browseLocal}>{e('chooseFolder')}…</button>}
              <small>也可在地址栏输入盘符或网络路径，例如 Z:\ 或 \\服务器\共享。</small>
            </div>
          }
        >
          <button type='button' className='file-drive-selector' aria-label='选择本地磁盘' title='选择本地磁盘'>
            <HddOutlined /> <span>{activeDrive || '磁盘'}</span>
          </button>
        </Popover>
      )}
      <div
        className='sftp-title'
        onBlur={event => {
          if (!event.currentTarget.contains(event.relatedTarget)) setHistoryOpen(false)
        }}
        onKeyDown={event => {
          if (event.key === 'Escape') {
            setHistoryOpen(false)
            event.currentTarget.querySelector('input')?.focus()
          }
        }}
      >
        <Input
          value={path}
          onChange={event => {
            setHistoryOpen(false)
            props.onChange(event, n)
          }}
          onPressEnter={event => {
            setHistoryOpen(false)
            onGoto(type, event)
          }}
          prefix={renderAddonBefore(props, realPath)}
          onClick={event => { if (event.target.tagName === 'INPUT') setHistoryOpen(true) }}
          disabled={isLoadingRemote}
          suffix={
            <>
              <Button
                type='text' size='small'
                aria-label={e('history')} title={e('history')}
                aria-expanded={historyOpen}
                icon={<HistoryOutlined />}
                onClick={() => setHistoryOpen(open => !open)}
              />
              {renderAddonAfter(isLoadingRemote, onGoto, GoIcon, type, props.handleUploadFromBrowser)}
            </>
          }
        />
        {historyOpen && <div className='sftp-locations'>{locations.length ? history : e('noData')}</div>}
      </div>
    </div>
  )
}

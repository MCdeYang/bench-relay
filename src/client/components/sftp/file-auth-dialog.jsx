import { useRef } from 'react'
import { Alert, Button, Input, Space } from 'antd'
import Modal from '../common/modal'
import './file-auth-dialog.styl'

const labels = {
  password: 'SSH 密码',
  passphrase: '私钥口令',
  'keyboard-interactive': '服务器要求的验证信息'
}

export default function FileAuthDialog ({ protocol, target, prompt, onSubmit, onCancel }) {
  const secret = useRef(null)
  const isHostKey = prompt.kind === 'host-key'
  const label = labels[prompt.kind] || labels['keyboard-interactive']
  return (
    <Modal
      open
      title={protocol + (isHostKey ? ' 主机指纹确认' : ' 连接验证')}
      className='file-auth-dialog'
      onCancel={onCancel}
      maskClosable={false}
    >
      <form onSubmit={event => {
        event.preventDefault()
        if (isHostKey) {
          if (prompt.fingerprint) onSubmit('yes')
          return
        }
        const input = secret.current?.input
        const value = input?.value
        if (input) input.value = ''
        if (value) onSubmit(value)
      }}
      >
        <p className='file-auth-target'>{target}</p>
        {isHostKey
          ? (
            <>
              <p>请从可信渠道核对服务器指纹。不确定时选择取消。</p>
              <div className='file-auth-fingerprint'>{prompt.fingerprint || 'OpenSSH 未返回可识别的指纹。'}</div>
            </>
            )
          : (
            <label className='file-auth-label'>
              {label}
              <Input
                type='password'
                ref={secret}
                autoFocus
                autoComplete='off'
                aria-label={label}
                placeholder={'请输入' + label}
                required
              />
            </label>
            )}
        {prompt.retry && <Alert showIcon type='error' message='上一次认证未成功，请重新输入。' />}
        {prompt.warnings?.includes('post-quantum') && <Alert showIcon type='warning' message='服务器未协商后量子密钥交换。这不是密码错误。' />}
        {!isHostKey && prompt.kind === 'password' && <p className='file-auth-hint'>密码仅用于当前站点连接，不会保存。</p>}
        <Space className='file-auth-actions'>
          <Button onClick={onCancel}>取消</Button>
          <Button type='primary' htmlType='submit' disabled={isHostKey && !prompt.fingerprint}>{isHostKey ? '已核对并信任' : '验证'}</Button>
        </Space>
      </form>
    </Modal>
  )
}

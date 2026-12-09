// SSH config using common fields
import { formItemLayout } from '../../../common/form-layout.js'
import { connectionMap, authTypeMap, defaultEnvLang } from '../../../common/constants.js'
import defaultSetting from '../../../common/default-setting.js'
import { createBaseInitValues, getTerminalDefaults, getSshDefaults, getTerminalBackgroundDefaults, getAuthTypeDefault } from '../common/init-values.js'
import { commonFields } from './common-fields.js'

const e = window.translate

const sshConfig = {
  key: connectionMap.ssh,
  type: connectionMap.ssh,
  initValues: (props) => {
    const { store } = props
    return createBaseInitValues(props, connectionMap.ssh, {
      port: 22,
      authType: authTypeMap.password,
      id: '',
      envLang: defaultEnvLang,
      enableSftp: false,
      fileProtocol: 'sftp',
      allowLegacyRsaHostKey: false,
      sshTunnels: [],
      connectionHoppings: [],
      watchers: [],
      useSshAgent: true,
      sshAgent: '',
      agentForward: false,
      kex: [],
      hmac: [],
      serverHostKey: [],
      cipher: [],
      compress: [],
      ...getTerminalDefaults(store),
      ...getSshDefaults(),
      ...getTerminalBackgroundDefaults(defaultSetting),
      ...getAuthTypeDefault(props)
    })
  },
  layout: formItemLayout,
  tabs: () => [
    {
      key: 'auth',
      label: e('auth'),
      fields: [
        { type: 'info', name: 'openssh-info', props: { message: '系统 OpenSSH', description: 'SSH 使用 OpenSSH；传统 SCP 通过交互提示验证主机和登录，密码不会保存。' } },
        commonFields.category, commonFields.colorTitle, commonFields.host, commonFields.username, commonFields.port,
        { type: 'input', name: 'privateKeyPath', label: '私钥文件路径' },
        { type: 'select', name: 'fileProtocol', label: '文件协议', options: [{ value: 'sftp', label: 'SFTP' }, { value: 'scp', label: '传统 SCP（需要远端 shell）' }] },
        { type: 'switch', name: 'allowLegacyRsaHostKey', label: '兼容旧版 SSH 主机签名', valuePropName: 'checked', props: { label: '仅此站点允许 RSA/SHA-1（ssh-rsa）' } },
        commonFields.description, commonFields.type
      ]
    }
  ]
}
export default sshConfig

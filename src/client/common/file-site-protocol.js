// Site protocol changes the backend, never the pane or its file controls.
export function fileSiteProtocol (tab) {
  return tab?.type === 'ftp' ? 'ftp' : tab?.fileProtocol === 'scp' ? 'scp' : 'sftp'
}

export function selectFileTransport (tab, type, createScp, createSftp) {
  return type !== 'ftp' && fileSiteProtocol(tab) === 'scp'
    ? createScp()
    : createSftp()
}

export function unsupportedScpTransfer ({ typeFrom, typeTo, operation, fromFile }) {
  if (typeFrom !== 'remote' && typeTo !== 'remote') return ''
  if (typeFrom === typeTo || operation === 'mv') return '传统 SCP 不支持剪切或移动远端文件，请拖放复制。'
  if (fromFile?.isDirectory) return '传统 SCP 暂不支持目录传输，请选择文件。'
  return ''
}

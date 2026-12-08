# Windows OpenSSH 构建依赖

源码分支不跟踪安装包、构建目录或本地 OpenSSH 二进制文件。构建 Windows x64 包前，准备官方 [PowerShell/Win32-OpenSSH](https://github.com/PowerShell/Win32-OpenSSH/releases) 的 OpenSSH-Win64.zip。已验证的版本为 10.4.0.0p1-Preview，压缩包 SHA-256：

    b67ff8becd203502190ec42ac7787c24c2cd3325ed7700485fe7a1c83d2a7957

校验后把下列文件从压缩包中的 OpenSSH-Win64 目录复制到仓库根目录下的 vendor/openssh-win64：

    ssh.exe scp.exe sftp.exe libcrypto.dll ssh-pkcs11-helper.exe
    ssh-shellhost.exe ssh-sk-helper.exe LICENSE.txt NOTICE.txt

在仓库根目录运行以下 PowerShell 命令生成图形 SFTP 的密码提示助手：

    $csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
    & $csc /nologo /target:winexe /platform:x64 /optimize+ /out:vendor\openssh-win64\benchrelay-sftp-askpass.exe src\build\win32\benchrelay-sftp-askpass.cs
    if ($LASTEXITCODE) { throw "Failed to build SFTP askpass: $LASTEXITCODE" }

Windows 打包配置会把这个目录复制到应用的 resources/openssh。不要把站点配置、凭据或设备日志放进 vendor 目录。

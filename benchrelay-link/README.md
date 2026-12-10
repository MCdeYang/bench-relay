# BenchRelay Link — Windows 串口人机协作桥梁

`BenchRelay Link` 是面向 Windows 嵌入式 / OpenWrt / 路由器调试场景的轻量桌面串口协作工具（独立于主工程 `electerm` 构建与运行）。它通过独占物理 COM 口并创建受控本地共享桥梁，让工程师在 MobaXterm 中照常使用串口终端的同时，允许外部 AI 助手或本地脚本安全地同步读取日志、并在工程师显式授权后执行受控写入。

> **安全边界**：所有新串口连接默认以**只读**启动；界面默认偏好仅用于提示，不构成自动授权；切回只读会立即断开共享客户端并刷新桥接以丢弃未发送数据；串口断线重连后写权限自动重置为只读；应用程序本身不将串口原始数据落盘保存。

---

## 核心特性

- **原生高分屏桌面体验（WebView2 + PerMonitorV2）**
  - 内嵌双主题工作台（**Porcelain 浅色** / **Smoked Obsidian 深色**，阻尼弹簧微动效，主题偏好自动持久化），原生支持 Windows `PerMonitorV2` 高 DPI 清晰渲染与多尺寸嵌入式 PE 图标。
  - 独立 Windows 图形化安装向导（`BenchRelay-Link-Setup.exe`），支持环境预检、旧版无缝覆盖升级、可选桌面/开始菜单快捷方式以及 `--silent` / `--uninstall` 参数。

- **安全可靠的串口协调与多端口隔离**
  - 基于 Windows 命名管道（`\\.\pipe\benchrelay-...`，POSIX 兼容 Unix Domain Socket）实现同 COM 口独占协调与平滑热交接，消除固定 TCP 端口冲突。
  - 支持同时管理多个并发 COM 口桥梁（`活跃桥梁` 面板实时显示连接状态、客户端数 `watchers`、波特率、断线诊断，并支持单端口独立授权或安全停止）。
  - 自动读取 Windows WMI/PnP 硬件设备名称，支持为常用串口设置自定义备注别名（如 `主路由 U-Boot`），支持常见高速波特率（`74880` / `1000000` / `1500000` / `2000000` / `3000000`）及自定义输入。

- **终端智能命令行提示（`Ctrl + Space` 采纳，串口与 SSH/Ytmux 独立双引擎）**
  - 在「环境与组件」中通过拨钮开关配置 OpenAI 兼容接口（适配 OpenAI、DeepSeek、本地 Ollama 等）后，仅在终端停在命令提示符输入指令时以灰字提示补全（绝不干扰正常日志打印），先以 0ms 匹配跨会话持久化历史命令与内置高阶管道命令库，再结合历史与近期输出上下文异步更新提示；按 `Ctrl + Space` 采纳补全（绝不自动提交回车）。
  - 串口会话（`cmd-history.json`）与 SSH / `Ytmux` 会话（`ssh-cmd-history.json`）严格分库分提示词，互不混淆；支持一键在 MobaXterm 中打开 SSH 并自动附着 `Ytmux` 会话。

- **Skill 为主 + 可选内置标准 MCP Server**
  - 完整保留 `%LOCALAPPDATA%\BenchRelayClean\sessions\<COM>.json` 本地共享协议，无缝兼容现有 `bench-relay` Skill。
  - 内置零依赖 stdio MCP Server（`%LOCALAPPDATA%\BenchRelayClean\mcp\benchrelay-mcp.mjs`），提供 `list_serial_sessions`、`read_serial_output`（只读内存环形缓冲）与受权门控的 `send_serial_input`，可在设置页一键复制 MCP 客户端配置。

---

## 运行依赖

Windows x64 运行环境需要：
1. **Microsoft Edge WebView2 Runtime**（安装程序会自动检测）
2. **Node.js 20+**
3. **hub4com.exe**（来自 com0com / hub4com）
4. **MobaXterm**（安装版或便携版均可，应用会自动扫描常见路径，也可在「环境与组件」中点击“浏览…”手动指定）

> 若使用 MobaXterm 的「已保存自定义脚本会话」模式，需新建一级 **Custom shell script** 会话并填入界面提供的命令，不要使用原生 Serial 会话。

---

## 本地构建

安装 Go 1.25.6 与 Node.js 20+ 后执行：

```bash
node build.mjs
```

构建脚本会下载并校验固定版本的 `github.com/jchv/go-webview2` 模块及 `webview.go` SHA-256，应用剪贴板默认策略补丁，生成包含多尺寸图标与 `PerMonitorV2` 清单的 Windows COFF `.syso` 资源，并输出安装程序到 `dist/BenchRelay-Link-Setup.exe`（若 `go` 不在 `PATH` 中，可设置 `BENCHRELAY_GO` 环境变量）。

---

## 自动化验证

- Windows 端到端验证（双串口并发桥梁、1500000 波特率、设备别名、AI 幽灵补全与右键采纳、MCP stdio 三工具及只读拦截、跨重启主题持久化、静默安装与卸载）：

```bash
node coordinator-test.mjs
node windows-verify.mjs
```

- 类 Unix 环境模拟测试：

```bash
node coordinator-test.mjs
node session-test.mjs
node app-test.mjs
node history-ui-test.mjs
node permission-ui-test.mjs
```

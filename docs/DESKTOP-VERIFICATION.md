# Windows 桌面发行验证

在独立工作目录、测试账号和测试主机上验证。构建顺序见[桌面 README](../xw-code-desktop/README.md)。以下命令在 `xw-code-desktop/` 下执行。

```powershell
npm run prepare
npm run verify
npm run pack:dir
node scripts/audit-distribution.mjs --unpacked release/win-unpacked
$env:DSH_DESKTOP_VERIFY_EXE = (Resolve-Path 'release/win-unpacked/XW Code.exe').Path
$env:DSH_DESKTOP_VERIFY_SANDBOX = '1'
npm run verify
Remove-Item Env:DSH_DESKTOP_VERIFY_EXE
Remove-Item Env:DSH_DESKTOP_VERIFY_SANDBOX
npm run pack:nsis
Get-FileHash -Algorithm SHA256 release/*.exe
```

验证脚本会创建自己的配置目录并检查本地 Web、Relay、会话主机和退出流程。脚本默认使用 `--no-sandbox`；上面的打包程序验收通过环境变量启用 Chromium 沙箱，贴近日常启动方式。发布者还应实际运行安装包，在普通桌面配置下核对以下项目。

- **全新安装**。安装向导、可执行文件、窗口、程序图标、快捷方式及卸载项显示 XW Code。默认沙箱模式可以启动并完成首次登录。
- **已有用户升级**。在测试账号准备旧版设备与本地配置。升级后同一账号、主机身份和已有会话仍可打开；避免在真实运行中的主机上做此项测试。
- **跨设备**。手机在可信网络登录，进入指定主机，查看历史、发送测试消息并切回桌面。使用合成会话确认 Codex 分支、接回与交还三个入口各自对应预期行为。
- **分发内容**。核对最终解包目录中的 Relay、Web、真实 Host 和许可证，并记录安装包实际 SHA256 及代码签名状态。关闭托盘进程、卸载程序，检查后台服务正常清理。

电子签名、安装向导及真实手机网络连接需在相应环境单独验证，不能从源码测试结果推断。

## 本机工作区与恢复

普通 `npm run verify` 会从独立配置打开「使用这台电脑」，确认仅监听回环地址、侧栏隐藏自建服务、原生设置能进入同一台电脑、概要没有额度或传输明细。退出后仅在该测试目录移走主恢复记录，再核对端口和设备身份。还应在测试机对照检查[默认设置](PRODUCT-ARCHITECTURE.md#本机入口与默认设置)和[升级流程](REGRESSIONS.md#service-resume)。

在 Windows 上额外验证 Claude 首次发现和原会话续聊时，把 `CLAUDE_CODE_EXECUTABLE` 设为本机兼容的官方 `claude.exe` 绝对路径，使用不含 ACP 适配器的文字模式环境，运行 `node verify/run-verify.mjs --local-claude`。可同时指定上述打包程序和沙箱。此检查使用独立的 Claude-3p Code 索引、临时配置和回环模拟模型，不需要登录真实账号。验证两轮消息在刷新后仍按序保留，并检查未写入授权文件。

### 覆盖旧版配置

设置 `DSH_DESKTOP_VERIFY_PREVIOUS_EXE` 和 `DSH_DESKTOP_VERIFY_EXE`，分别指向受信任的旧版和候选版解包目录中的 `XW Code.exe`，再运行 `node verify/run-verify.mjs --workspace-upgrade`。旧版应支持当前桌面设置接口。测试从旧版实际创建两份隔离配置，分别在服务运行和主动停止时退出，再用候选版打开同一配置。验证自动连接、账号、端口、设备身份以及停用选择。该流程不执行安装器，正式安装、卸载与便携版替换仍按发布流程验收。

### 同一 Codex 线程

配置打包程序、沙箱、`DSH_HOST_CODEX_BINARY`（本机 Codex CLI）和 `DSH_VERIFY_PEER_BROWSER`（Chrome）。在验证环境设置 `DSH_HOST_CLAUDE=0`，运行 `node verify/chat-roundtrip.mjs --shared-control`。脚本创建临时 Codex 主目录和回环模拟模型，验证桌面、模拟手机、终端在同一线程上的操作与中断。逐套执行可见窗口测试，后台窗口可能按产品策略暂停轮询。

### 本机入口改动的验证记录

以 `81d8a0d` 为对照，在 Windows x64 上验证这次工作区改动。新程序沿用 RC.26 版本号，以下记录对应本地解包构建。

| 范围 | 结果 |
| --- | --- |
| 基础检查 | Web 基础检查与类型检查通过，Web 单测 51 项、Host 单测 148 项、桌面单测 220 项通过，无跳过。 |
| 浏览器 | 131 个交互场景、5 个移动视口场景、PWA 安装和离线更新通过。早期配对弹层和快速切换测试在按钮可点击前读取或点击，修正等待条件后完整复跑通过。 |
| 桌面 | 解包资源审计、14 个图标尺寸、152 项桌面检查通过。测试配置移走主恢复记录后，仍复用备份中的服务意图与原设备。 |
| 覆盖配置 | 旧 RC.26 解包版实际登录后由新程序复用同一配置。客户端身份、Host 身份、登录账号、端口和停止选择一致。安装器替换与回滚使用临时模拟程序。 |
| 端到端续聊 | 官方 Claude Code CLI 配合合成 Claude-3p 索引和回环模型，在同一会话续聊，刷新后两轮内容各出现一次。Codex 使用临时原生线程和回环模型，桌面、模拟手机与终端协作专项共 144 项通过。 |
| 双主机 | 同构建替换服务、纯 Relay、局域网直连及失败回退、上游插件 Host 验证通过。 |

各套件分开验证。可见窗口同时运行曾导致遮挡、轮询暂停和过早截图。复测时顺序启动窗口，等待已连接工作区完成绘制，确认中断后草稿仍在，再清空测试输入。上述结果不覆盖真实安装卸载、macOS 实机、实体手机或在线模型。

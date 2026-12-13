# XW Code 发布检查

## v0.1.0-rc.13

- Windows x64 本地验证通过。Web 和 Host 均完成类型检查和生产构建，Web 152 项基础测试和 3 项用量测试、Host 56 项、桌面 61 项测试通过。
- Chrome 84 项交互回归、PWA 外壳验证、桌面资源审计和隔离的 Electron 126 项检查通过。覆盖手机任务用量、中文输入法、切换会话和标题栏更新入口。移动端使用浏览器触屏模拟。
- 使用 rc.12 标签中的更新器及模拟发布数据，验证 Windows 安装版、便携版和两种 Mac 架构的包名、下载校验、重启交接和升级后缓存清理。安装交接使用测试替身。真实安装包升级、同一提交的 CI 和八个附件的 SHA-256 核对由发布工作流执行。[候选版说明](releases/v0.1.0-rc.13.md)

## v0.1.0-rc.12

- Web 和 Host 的类型检查及生产构建通过。Web 152 项、Host 56 项、桌面 57 项单元测试通过。
- 调整版本号前，同一份界面代码通过 Chrome 78 项交互回归、PWA 外壳验证及 Electron 125 项检查。覆盖搜索、草稿带入、长会话阅读位置、未读提示、输入权与菜单切换。移动端使用浏览器触屏模拟。
- 发布工作流需核对同一提交的 CI、两种 Mac 架构的启动和升级、Windows 安装与便携升级，以及八个发布附件的摘要。[候选版说明](releases/v0.1.0-rc.12.md)

## v0.1.0 封版预检（本地历史记录）

本轮从 `v0.1.0-rc.11` 验证升级。以下结果来自 Windows x64 本地构建，使用 Node.js 25.3.0、Electron 43.8.13、隔离账号和模拟模型。正式发布前仍需在最终提交上运行仓库指定的 Node.js 22 CI 和桌面打包工作流。

| 检查 | 本地结果 |
| --- | --- |
| Web 与 Host | 两端的 TypeScript 检查通过。Web 152 项、Host 56 项、Chrome 74 项回归通过。重新配对后，即使主机和会话 ID 相同，也不会显示旧配对的会话预览、未读标记或草稿。 |
| PWA | 安装引导、离线启动、网关无响应、通知跳转和重连通过。键盘和触屏行为使用浏览器模拟。 |
| 会话与升级 | 保持 rc.11 Host 在线升级 Web 和 Relay、使用插件版 Host 重建服务均通过。Codex 0.177.1 验证了原窗口问题回执、三端控制、接管后图文草稿仅发送一次。[兼容范围与等待时间](COMPATIBILITY.md) |
| Windows | 57 项单元测试通过。安装版和便携版均构建成功。复制解包目录后，在 Chromium 沙箱下通过 123 项客户端检查。另两次专项验收分别通过 118 项，包含重复检查。 |
| 部署 | [双容器回归](../xw-code-web/scripts/e2e-compose.mjs)验证登录、注册、WebSocket 和重建后的原配对。一体镜像通过健康检查、静态页面、许可和管理页面排除检查。 |
| 分发依赖 | 四份 npm 锁文件的生产依赖审计均未报告已知漏洞。独立核对两种 Docker 部署和 Windows 包内的 Relay 均加载 `ws` 8.23.0。Windows 包内 Web 文件由 7,477,827 降至 1,878,228 字节，主要来自移除源码映射。 |

### 公开前复验

1. 在最终提交上运行 [CI](../.github/workflows/ci.yml) 和 [Desktop packages](../.github/workflows/macos.yml)。试构建时保持 `publish_rc` 关闭、`publish_stable_tag` 为空。确认 Windows 安装和便携升级、macOS 两种架构的 DMG 与 ZIP 启动、签名和更新回退。
2. 按[桌面验证步骤](DESKTOP-VERIFICATION.md)在独立环境检查从浏览器下载后的首次安装。Windows 包未签名，macOS 采用临时签名、未经 Apple 公证。用 iPhone 和 Android 真机验证安装、中文输入、通知跳转及断线重连。
3. 发布获确认后，在 `main` 上手动运行 Desktop packages，保持 `publish_rc` 关闭，输入完整标签 `v0.1.0`。无需预先建标签。工作流核对版本、CI 提交、主分支位置、同名标签和附件摘要。RC 发布只勾选 `publish_rc`，版本号需匹配 `X.Y.Z-rc.N`。

## v0.1.0-rc.11

- Host 的 54 项测试、Web 的 150 项冒烟测试及 73 项 Chrome 浏览器回归全部通过。覆盖手机提交目标、快速模式选择、前台自动刷新套餐余量，以及旧 Host 截断排队回答和会话历史延迟到达的情况。Host 与 Web 均通过 TypeScript 检查。
- 模拟 10 个客户端同时请求相同的 Codex 目录和预览，每类上游读取只执行一次。延迟返回 DSH 目录时，Codex 仍能先显示。手机尺寸下用 100 轮模拟对话检查最新回复先显示、历史完整补齐和阅读位置保持。
- 本机替换 Web 和 Relay 后，原设备和会话保留，升级前后的消息均可读。使用当前 Host 和上游插件 Host 分别验证了未打开的 DSH 会话只读取元数据即可同步标题。PWA 测试覆盖资源解压一致性、离线启动、网关暂时不可用，以及权限错误原样返回。
- 使用本机 Codex 和隔离会话，验证了原窗口保存问答回执、处理排队消息，以及写入权交接后同一条消息只被引导一次。
- Windows x64 的 53 项桌面单元测试和 123 项打包客户端验收通过。覆盖 Host 并发重试、旧进程状态隔离、更新断点续传和完整文件校验。已检查解包目录的 Web、Host、Relay 和第三方许可证。
- 发布工作流在公开 RC 前验证 Windows 安装版和便携版升级、两种 Mac 架构的签名与启动，以及同一提交的 CI 和附件 SHA-256。[桌面打包工作流](../.github/workflows/macos.yml)

## v0.1.0-rc.10

- 手机尺寸的 Chrome 已验证历史回放、实时输入和离线重连都会保留原始提问与回复。当前 Host 和上游插件 Host 都通过了后台改名测试，未打开会话的历史读取次数为 0。Host 测试另覆盖独立 DSH 进程写入标题及首次创建标题存储目录。
- 本轮桌面改动在 Windows 上通过 45 项测试和 122 项 Electron 窗口验收。另用 RC3 便携版的隔离副本验证了重启替换与配置保留。
- 发布任务会使用实际安装包验证 Windows 安装版和便携版的升级，以及 Apple 芯片和 Intel Mac 的原位更新与启动失败回退。全部打包任务和同一提交的 CI 通过后，发布任务才会核对附件 SHA-256 并公开候选版。[桌面打包工作流](../.github/workflows/macos.yml)

## v0.1.0-rc.9

- 本地通过 48 项 Host 测试、143 项 Web 冒烟测试和 32 项桌面单元测试。历史预览、后台同步、未读提示、目标与权限、服务器选择和 PWA 安装提示均有对应回归用例。
- 发行附件沿用 Windows x64 和 macOS arm64、x64 桌面打包流程，发布任务会等待同一提交的 CI 通过，并核对上传附件的 SHA-256。[桌面打包工作流](../.github/workflows/macos.yml)

## v0.1.0-rc.8

- 本轮本地通过了 40 项 Host 测试、138 项 Web 冒烟测试和 64 项浏览器会话测试。浏览器回归覆盖 Codex 同步与异步提问、最新回复旁的用量入口，以及 iPhone 键盘视口和中文输入法草稿的模拟场景。
- 已验证 PWA 安装、离线冷启动、通知跳转、Relay 加密推送和保留原配对信息的自托管升级。桌面图标已检查 Windows ICO 的 14 种尺寸和 macOS ICNS 的 8 种尺寸。
- Windows 开发版通过 32 项桌面单元测试和 119 项 Electron 原生验收，覆盖登录失败后关闭弹窗、返回原工作区，以及 200% 缩放下的任务栏角标。
- 发布工作流检查同一提交的 CI，验证 Windows x64 和两种 Mac 架构的产物，并在公开候选版前逐个比对上传附件的 SHA-256。[桌面打包工作流](../.github/workflows/macos.yml)

## v0.1.0-rc.7

- 本地已通过 Web 冒烟测试 137 项、Host 测试 33 项、桌面单元测试 31 项和 Windows 桌面端到端检查 119 项。61 项浏览器回归覆盖切换主机、读取额度、会话后台同步以及按会话显示 Codex 权限，手机布局使用 Chrome 触屏仿真验证。
- README 中的 Compose 示例已通过配置校验，包含 Web、Relay 和持久卷。本次本地检查未启动容器。
- 发布时需通过候选提交的 CI，并核对 Windows x64 安装版和便携版、macOS arm64 和 x64 的 DMG 与 ZIP、FFmpeg 源码包及 SHA-256 清单。macOS 签名和启动验证由对应架构的打包任务执行。[桌面打包工作流](../.github/workflows/macos.yml)

## v0.1.0-rc.6

- Windows 桌面端 28 项单元测试、Web 端 130 项冒烟测试和 58 项浏览器回归测试通过。桌面和手机布局均验证了项目菜单和新建会话。Windows x64 解包应用已通过审计，EXE 内嵌的 14 个尺寸的图标与仓库资源一致。
- 发布工作流核对 Windows x64 安装版和便携版、Apple 芯片和 Intel Mac 的 DMG 和 ZIP，并校验随附的 FFmpeg 源码包与 SHA-256 清单。[候选版发布页](https://github.com/wang48/xwcode/releases/tag/v0.1.0-rc.6)

## v0.1.0-rc.5

- 本版验收覆盖手机和宽屏的归档查找、跨地址 HTTP 登录、等待新主机上线，以及原会话断线后编辑草稿和重连后的手动发送。Windows 桌面端到端检查通过 116 项，覆盖同名离线主机辨认、移除时重新输入密码和中文输入法确认候选。
- 发布时核对 Windows x64 安装版、便携版及两种 Mac 架构的 DMG 和 ZIP，并将发行附件与 `SHA256SUMS.txt` 对照。[候选版发布页](https://github.com/wang48/xwcode/releases/tag/v0.1.0-rc.5)

## v0.1.0-rc.4

- 本版验收覆盖服务器下的同名主机与离线移除、额度缓存刷新、重新打开会话时的后台同步，以及手机端导航和输入。Windows 桌面端到端检查通过 111 项，Web 库测试通过 128 项。
- 发布时核对 Windows x64 安装版与便携版、两种 Mac 架构的 DMG 与 ZIP、FFmpeg 源码包及 `SHA256SUMS.txt`。macOS 工作流检查磁盘映像、应用签名和启动。[候选版发布页](https://github.com/wang48/xwcode/releases/tag/v0.1.0-rc.4)

## v0.1.0-rc.3

- 此版更新桌面、Web 与 Host。主机详情可查询 Codex 额度和 DSH 钱包余额，新建会话时可选择主机支持的后端和工作目录。跨端输入的适用范围及手机尺寸浏览器的实测结果见[兼容范围](COMPATIBILITY.md)和[手机网页实测](MOBILE-WEB-AUDIT.md)。
- Windows x64 提供安装版和便携版。macOS 的 Apple 芯片与 Intel 架构各提供一份 DMG 和 ZIP。发布流程会核对两个架构的签名和启动结果，并校验安装包、FFmpeg 源码包与 SHA-256 清单。[候选版发布页](https://github.com/wang48/xwcode/releases/tag/v0.1.0-rc.3)

## v0.1.0-rc.2

- 本次候选版支持调整侧栏的会话来源顺序，并通过支持会话共享的 Host 查看待发送的 Codex 消息、引导当前轮次或删除队列项。点输入框下方的用量可以查看后端提供的账号额度。[兼容范围](COMPATIBILITY.md)
- 桌面「设置 → 关于 → 检查更新」可手动查询 GitHub Releases 并打开新版下载页。正式版检查正式发布，候选版也检查较新的候选发布。
- Windows x64 提供安装版和便携版。macOS 提供 Apple 芯片和 Intel 各自的 DMG 与 ZIP。安装时优先选用与处理器匹配的 DMG。[下载与 SHA-256 校验清单](https://github.com/wang48/xwcode/releases/tag/v0.1.0-rc.2)
- macOS 验收覆盖原生架构检查、磁盘映像校验、从 DMG 和 ZIP 中读取应用、递归签名校验和启动。工作流日志记录各项结果。应用使用 ad hoc 签名，此版本尚无 Developer ID 签名和 Apple 公证。[桌面打包工作流](../.github/workflows/macos.yml)
- 桌面二进制与对应的 FFmpeg 源码包一同发布。源码打包脚本读取 Electron 与 Chromium 的依赖清单，逐个应用 Electron 的 FFmpeg 补丁，并将原始源码、补丁和构建配置打包。[桌面第三方说明](../xw-code-desktop/THIRD-PARTY-NOTICES.md)

## v0.1.0-rc.1

- 此次 GitHub 首发候选只包含源码、锁文件、演示截图和构建配置。本地先前生成的安装包包含一套授权来源待核实的上游管理网页。下列桌面打包记录属于当时的构建；对外提供二进制前，应以更新后的打包规则重建并审计最终产物。[许可核查](LEGAL-REVIEW.md)
- 更新规则后，在新构建的 Windows x64 解包应用中验证了登录、主机和浏览器注册，以及许可文件。按仓库 Dockerfile 重新构建并启动的一体化镜像也通过首页、Relay 健康检查、账号登录、许可文本和旧管理网页排除检查。[跨版本与上游实测](COMPATIBILITY.md)
- Windows x64 提供安装程序和便携版。应用程序、安装包和便携版均内嵌黑白 ICO。桌面与 Web 的「关于」页显示产品、版本和 MIT 许可证。
- Web 库测试 88 项、Host 测试 16 项和桌面单元测试 3 项通过。Windows 打包程序在隔离配置中通过 80 项桌面验收。
- macOS 提供 Apple Silicon 和 Intel ZIP，最低系统版本为 macOS 12。已在 Apple Silicon Mac 上将本机构建的 ZIP 解压到另一目录，通过依赖链接和许可审计，并在隔离配置中启动窗口。Web 返回 HTTP 200，Relay 就绪，真实 Host 成功连接。
- 本次 Windows 和 macOS 构建均未进行发行签名，macOS 应用未公证。下载文件可用随附的 `SHA256SUMS.txt` 核对。

## 0.2.0 旧开发版验收记录（2026-11-25）

0.2.0 的 Windows x64 安装版和便携版均已生成。从两个最终 EXE 提取的 `app.asar`、Host 运行时、Web 入口、图标和抽查的第三方许可文件，与通过桌面验收的解包目录逐一校验一致。两个 EXE 均未签名。

| 范围 | 实测结果 |
| --- | --- |
| Web 与 Host | 在干净目录、Node.js 25.3 环境下，Web 库测试 88/88、Host 测试 15/15 通过。GitHub Actions 工作流配置为 Node.js 22 |
| Windows 桌面与浏览器 | 桌面单元测试 2/2 通过。Chrome 会话测试 23/23 通过，另完成桌面和手机窄屏的聊天流程回归 |
| Windows 打包程序 | 在隔离资料目录中实际启动 `win-unpacked/XW Code.exe`，确认 Electron 以打包模式运行，桌面验收 77/77 通过。准备好的运行资源及实际解包目录（含 `app.asar`）均通过分发审计 |
| 跨端会话 | 使用隔离的真实 Relay、两个设备身份及真实 Codex 进程，通过本地测试模型验证会话收发与交接 |
| 容器与运行资源 | 从固定摘要的 GHCR 镜像提取 Relay。实际运行单容器方案；双容器方案经镜像缓存使用 Docker Hub 官方 Node 22 Alpine 基础镜像，按仓库 Dockerfile 构建，启动及重启后健康检查通过 |
| 依赖与源码 | Electron 版本为 43.8.13。四个 npm 锁文件在本次审计时均返回 0 个已知漏洞。源码检查覆盖待提交文件和现有 3 个 Git 提交；本次工作树已清除旧运维文档中的本机网卡地址 |

本次移动端覆盖为 Chrome 窄屏及触屏仿真。真实 iPhone、Windows 代码签名和安装向导的交互式覆盖升级仍需单独验收。后续依赖审计结果会随漏洞数据库更新。

## GitHub 源码

1. 从待发布的完整工作树检查 `git status --short`、`git diff --check` 和忽略规则。新代码、图标、合成截图、依赖锁和构建脚本应纳入源码，实际凭据、主机身份、日志、真实会话、依赖目录及生成的运行资源应排除。
2. 在干净检出中依次验证 Web 类型、库测试及生产构建，Host 上游同步、类型、单元测试及独立构建。具体命令见[贡献指南](../CONTRIBUTING.md)和[工作流](../.github/workflows/ci.yml)。
3. 核对根 README、兼容性、第三方归属及相对链接。按固定镜像摘要和运行时包版本检查依赖来源。[上游依赖](UPSTREAM.md)
4. 复验桌面和手机窄屏登录、主机选择、会话列表、历史及消息输入。使用测试数据；区分浏览器仿真、实体手机和实际 Agent 的验证结果。

GitHub Actions 在临时本地账号下启动 Web、Relay 和 Host，用手机尺寸的 Chrome 打开已有会话并发送消息。替换 Web 和 Relay 后，测试用同一浏览器再次发送，核对设备公钥、会话和历史。在具有 XW Code 目录结构的拉取请求中，旧 Web、Relay 和持续运行的 Host 来自该请求的基准提交。首次导入及普通推送验证当前候选版本的服务重建。[持续集成工作流](../.github/workflows/ci.yml)

同一套回归还使用 `ds-harness-remote@0.6.4` 发行包导出的 Host 运行时，检查原插件协议能否与当前自托管服务互通。测试用合成的 Harness 会话生成固定回复。CI 另行构建一体化 Docker 镜像，从其公开端口检查首页、Relay 健康状态及许可证。手动触发桌面打包或推送 `v*` 标签时，Windows 解包目录及两种 macOS 架构的 DMG、ZIP 均接受产物审计。[桌面打包工作流](../.github/workflows/macos.yml)

## 安装包或容器

- Windows 构建需完成资源准备、打包与解包目录检查，再在独立 Windows 用户环境运行安装、日常启动、升级和卸载。[桌面验证](DESKTOP-VERIFICATION.md)
- Web + Relay 容器按[部署指南](../xw-code-web/DEPLOYMENT.md)启动，验证登录、主机授权、会话收发和容器重启后的设备保留。
- 对最终产物记录版本、哈希、验证平台和已知限制。分发包应附随许可文本，并可提供[依赖清单](SBOM.md)。源码、模拟数据测试及实际安装分别记录结果。

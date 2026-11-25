<img src="xw-code-web/app/public/favicon.svg" width="64" height="64" alt="">

# XW Code

**简体中文** · [English](README.en.md)

用手机或桌面浏览器，接着操作另一台电脑上的 DSH 或 Codex 会话。登录自己的服务后，选中主机和已有会话，就能查看历史、跟进执行进度、继续发送消息。Agent 在原电脑上运行，沿用那里的项目文件、工具和模型配置。

**AI 辅助开发**　本项目使用 Codex 辅助实现功能、编写测试和整理文档。[测试与发布记录](docs/RELEASE-CHECKS.md)

| 在哪里用 | 可以做什么 |
| --- | --- |
| Windows 或 macOS 桌面 | 连接已有服务器，或在一台电脑上启动 Web、Relay 和 Host，供自己的设备使用 |
| 手机或桌面浏览器 | 搜索工作区与会话，发送文字或图片，查看回复、工具活动及后端提供的用量 |
| 多台电脑 | 将各台 Host 授权到同一服务器，登录后按主机切换 |
| 原生 Codex 与 XW Code 之间 | 在同一会话交还或接回输入，保留历史。运行中的任务由发起端确认停止；原生客户端持有会话时需要在该客户端释放 |

DSH 和 Codex 支持新建及续聊。Claude 等通过 ACP 接入的会话，目前在本 Web 客户端中提供列表和历史浏览。每台主机需自行安装并授权要使用的 Agent。[后端兼容性](docs/COMPATIBILITY.md)

首个公开候选版 `v0.1.0-rc.1` 以源码形式提供。下列安装包名称供本地构建时核对。要试用当前版本，请参阅[从源码启动](#从源码启动)。

## Windows 安装

Windows x64 安装包名为 `XW-Code-Setup-<版本>-x64.exe`。需要免安装使用时，选择 `XW-Code-<版本>-win-x64-portable.exe`。下载后可用 PowerShell 的 `Get-FileHash` 与同一版本的 `SHA256SUMS.txt` 核对。首次启动可选择连接已有服务器，也可以启动本机服务，再用手机扫码打开网页版。

## macOS 安装

此版本的最低系统要求为 macOS 12。在苹果菜单的「关于本机」里查看芯片。Apple 芯片选择 `XW-Code-<版本>-mac-arm64.zip`，Intel 处理器选择 `XW-Code-<版本>-mac-x64.zip`。解压后将 `XW Code.app` 拖进「应用程序」。此 RC 为社区测试版，尚无 Apple Developer ID 签名和公证，Gatekeeper 可能会提示无法验证开发者。可用 `shasum -a 256` 与发布包中的 `SHA256SUMS.txt` 核对下载。

桌面端可在「设置 → 关于」查看版本，网页端可通过账号菜单查看「关于」。

## 从源码启动

**先看界面**，只需 Node.js 22.18+。从仓库根目录运行以下命令，然后打开 [本地演示](http://127.0.0.1:5173/?mock=1)。演示使用合成数据，可以直接查看桌面和窄屏布局。

```sh
cd xw-code-web/app
npm ci
npm run dev
```

**连接真实会话**，按使用方式选择一个入口。

- **桌面客户端**。构建 Web 和 Host，再启动桌面程序。要用手机连接，在桌面「设置 → Web 与 Server」开启局域网访问，然后在手机上打开设置中显示的网址并登录。[桌面构建步骤](xw-code-desktop/README.md) · [服务与跨设备登录](docs/SERVER-MANAGEMENT.md)
- **自托管 Web**。使用 Docker Compose 运行 Web 和 Relay，在持有会话的电脑上启动 XW Code Host，并授权到同一台 Relay。使用自己的服务账号即可完成配对和续聊。原版 DSH Remote 插件可按已验证的版本和能力接入同一服务。[容器部署](xw-code-web/DEPLOYMENT.md) · [独立 Host](xw-code-host/README.md) · [兼容范围](docs/COMPATIBILITY.md)

## 与 DSH Remote 的关系

XW Code 的灵感来自 DSH Remote 插件，复用了部分上游代码。主机端使用插件的 Host 运行时管理设备身份、连接 Relay 中继服务。网页端使用上游的通信协议和加密传输代码与主机通信。自托管部署也使用上游的 Relay 服务。XW Code 的界面、桌面集成和会话交接逻辑由本项目维护。[上游插件](https://github.com/liguobao/ds-harness-remote) · [复用组件与版本](docs/UPSTREAM.md)

## 和 T3 Code 有什么区别？

T3 Code 是独立的开源项目。两者都能从另一个设备操作编程 Agent，区别在于你想从哪里接着工作。

| 使用场景 | 项目侧重点 |
| --- | --- |
| 手机上想看办公室电脑的 DSH 跑到哪一步，或者接回刚在原生 Codex 里打开的那段对话 | **XW Code** 从已授权的主机进入，沿用该主机上的 Agent 会话。已有 DSH Remote 的服务和插件主机可以接入 |
| 想围绕一个代码仓库并行开工，审阅某一轮的代码差异，再提交、推送或创建 PR | **T3 Code** 把 Agent 对话、Git worktree 和代码审查放在同一套工作流程里。它也支持连接远程环境 |

T3 Code 的远程连接和 Git 工作流程可以分别查阅其[远程访问指南](https://github.com/pingdotgg/t3code/blob/main/docs/user/remote-access.md)和[版本控制指南](https://github.com/pingdotgg/t3code/blob/main/docs/user/source-control.md)。

## 界面预览

以下为演示会话。

![桌面端查看会话](docs/screenshots/desktop-dark-chat.png)

<img src="docs/screenshots/mobile-dark-sessions.png" width="320" alt="手机端浏览会话列表">

## 开发与许可

Web 客户端位于 `xw-code-web/app/`，主机端位于 `xw-code-host/`，桌面外壳位于 `xw-code-desktop/`。既有部署可继续使用原有的 `DSH_*` 环境变量和主机配对。[架构](docs/PRODUCT-ARCHITECTURE.md) · [贡献与测试](CONTRIBUTING.md) · [发布检查](docs/RELEASE-CHECKS.md)

本项目代码使用 MIT 许可。依赖保留各自的许可证和版权声明。桌面程序不分发 Agent 二进制、Claude ACP adapter 或 Anthropic SDK。[项目许可证](LICENSE) · [第三方归属](docs/UPSTREAM.md) · [发布许可核查](docs/LEGAL-REVIEW.md) · [安全报告](SECURITY.md)

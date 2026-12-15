# XW Code 桌面端

Windows 和 macOS 桌面程序使用 Electron，提供 Web 控制台、服务设置和系统托盘。它可以连接已有 Server，也可以在本机运行 Web 前端、Relay 和 Host，供手机及其他电脑访问。

## 首次从源码启动

准备 Node.js 22.18+、npm、可运行 Linux 容器的 Docker Desktop，以及要使用的本机 Agent。首次构建会从 npm 获取固定的上游 Host 运行时，从 GHCR 获取固定摘要的 Relay 镜像。容器用于准备资源；已准备好的桌面程序直接运行本机子进程。

在仓库根目录打开 PowerShell，依次执行：

```powershell
cd xw-code-web/app
npm ci
npm run build

cd ../../xw-code-host
npm ci
npm run sync-plugin-runtime
npm run build:standalone

cd ../xw-code-desktop
npm ci
npm run prepare
npm run dev:fast
```

日常启动复用同一个配置和已打开的窗口。需要并行测试时，运行 `npm run dev:preview` 打开标有「预览」的独立实例。内置 Web 默认使用固定端口，日常实例为 `8080`，预览实例为 `24872`。已有安装沿用保存的端口。如果端口被占用，可关闭占用程序，或在「设置 → 本机服务」修改端口后重试。

修改 Web 界面后，桌面目录的 `npm run dev` 会重新构建、复制 Web 资源并启动开发版。修改 Host 后，先在 Host 目录执行 `npm run build:standalone`，再回桌面目录执行 `npm run prepare` 并重新启动桌面程序。重启前先结束使用中的任务。

## 使用

- **更新桌面端**。发现新版本时，左侧明暗切换按钮上方会出现下载图标。点击即可下载，图标原位显示进度。安装包就绪后会弹窗询问是否重启。「设置 → 关于」可手动检查或开启自动下载。
- **编辑排队消息**。在 Codex 会话中，点击「引导」旁的铅笔可以修改尚未发送的消息。保存会保留原有图片和排队位置，输入框中的草稿也会保留。需要主机和 Codex 支持队列编辑。
- **粘贴图片**。在新会话输入框或 Codex、DSH 会话中粘贴图片文件或截图。发送前可点击缩略图预览。支持 PNG、JPEG、WebP 和 GIF，每条消息最多 4 张，单张不超过 8 MB，合计不超过 12 MB。
- **查看本机服务**。点击左侧服务器图标，查看这台电脑的服务、Web 控制台和 Host 状态。在本机工作区还能看到访问地址。点击弹窗底部的「本机服务设置」可启动服务或修改配置。
- **在手机上继续工作**。设置中打开「本机服务」，启动本机服务，设置账号密码及局域网访问地址。在手机浏览器打开所示地址，登录后选择主机。[跨设备登录](../docs/SERVER-MANAGEMENT.md)
- **连接另一台计算机**。在「设置 → 服务器与主机」中添加主机，或点「切换服务器」连接其他服务器。
- **共享 DSH 会话**。内置主机接入本机已安装的 DeepSeek Harness 后，点会话顶栏的「打开共享 DSH 窗口」，在 DSH 网页界面中选择同一会话。手机连接这台主机即可接着聊，无需在 DSH 中启用插件。旧会话若被独立 DSH 占用，等任务结束后完全退出独立程序再重试。[输入权与兼容性](../docs/COMPATIBILITY.md#dsh-会话输入权)
- **排查连接**。「运行概览」区分本机 Web、Server 和 Host 的状态；「应用与维护」可打开日志和数据目录。本地配置包含登录凭据和设备身份，请勿公开。
- **更新 DeepSeek Harness**。等当前任务结束并保存草稿，在「设置 → 运行概览」暂停 DSH。完成官方客户端更新后，点击「恢复 DSH」重新检测。暂停和恢复会重启共用 Host，Codex、Claude 等会短暂断开。本机 Web 和 Server 继续运行。完全退出 XW Code 后，暂停状态清除。
- **模型不可用**。旧会话可能引用主机上未注册的服务商。出现 `NO_ADAPTER` 时，先在输入框右下角选择已配置的模型，再重新发送。XW Code 不会自动更换服务商。
- **日志保留**。桌面主进程、Server、Web 和 Host 各自保留一份当前日志和一份轮转日志，每份新日志最多 2 MiB。旧版遗留的超大日志可能作为上一份日志保留。

桌面应用会复用已有的测试配置目录，以保留账号、浏览器登录状态与主机配对。全新安装使用 XW Code 目录。可在「应用与维护」中查看当前实际使用的数据目录。

### 应用内更新

Windows x64 安装版、便携版和 macOS 应用启动约 3 秒后自动检查更新，此后每 15 分钟检查一次。距上次检查满 5 分钟时，切回应用或唤醒电脑会提前检查。断网重连后也会补查，频繁切换网络时会合并请求。

RC 可升级到较新的 RC 或正式版，正式版只接收正式版。默认按需下载，下载中断后可重试续传。安装前会再次校验 SHA-256。

下载完成时，如果窗口在后台，应用会等你切回前台再询问。选择「稍后」会保留安装包，可随时点击左侧重启图标继续。完全退出再打开时会再次询问，从托盘恢复窗口不会重复提醒。即使开启了自动下载，重启安装也要先确认。

- rc.9 及更早版本需先手动升级一次。rc.10 至 rc.12 会自动下载，下载后可在「设置 → 关于」重启更新。
- rc.13 的更新入口在标题栏。若还未收到提示，可在「设置 → 关于」检查更新。
- rc.14 的更新入口在会话列表底部，收起列表后会移到左侧工具栏。
- 开发版和预览版仅检查版本。安装版若无法原位更新，请查看「关于」中的原因。在 Mac 上请先将应用拖入可写的「应用程序」目录，再从那里打开。

## Windows 验证与打包

从桌面目录执行 `npm run verify`，在隔离的验证配置中检查 Electron 窗口、内置服务和退出流程。更多真实 Agent 测试的前置条件见[兼容性说明](../docs/COMPATIBILITY.md)。

```powershell
npm run pack:dir
node scripts/audit-distribution.mjs --unpacked release/win-unpacked
npm run pack:nsis
```

解包程序与安装包写入 `release/`。`npm run pack` 还可生成便携版。桌面分发需要包含上游 Relay 和 Host 所用第三方许可证。[第三方归属](THIRD-PARTY-NOTICES.md) · [桌面发行验证](../docs/DESKTOP-VERIFICATION.md)

## macOS 构建

在 macOS 上准备好 Web、Host 和桌面运行资源后，从本目录运行 `npm run pack:mac -- --arm64` 或 `npm run pack:mac -- --x64`。输出是包含 `XW Code.app` 的 ZIP。仓库中的 [macOS 工作流](../.github/workflows/macos.yml) 也可以先在 Linux 从固定镜像准备运行资源，再分别交给 Apple Silicon 和 Intel runner 打包并启动验收。

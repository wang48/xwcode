# v0.1.0-rc.1 源码与发行许可核查

这次核查覆盖首次公开的源码、交付给浏览器的 JavaScript、桌面打包规则及容器构建步骤。自托管改变的是部署方。复用、修改或向使用者分发代码时，仍需履行相应许可条件。MIT 允许修改和再分发，要求在软件副本或实质部分中保留原版权与许可声明。仓库根目录和各组件的 `LICENSE` 同时列出 DSH Remote 与 XW Code 贡献者，上游许可原件单独保留。[MIT 条款](https://opensource.org/license/mit) · [上游版本与导入记录](UPSTREAM.md)

| 交付物 | 已核对的来源与处理 |
| --- | --- |
| Host 与 Web | Host 打包固定版本 npm 提供的 `HostPluginRuntime`。Web 和 Host 共用上游协议、加密、传输与客户端代码，包含本地修改。两个构建均输出 `THIRD-PARTY-LICENSES.txt`，Web 另输出 `bundled-licenses.md`，部署静态资产时须一并分发。 |
| 桌面应用 | Electron 的 MIT 许可、Chromium 第三方清单和 Web、Host、桌面 npm 依赖的许可随包分发。扫码库 `jsqr` 固定为 1.4.0，其 Apache-2.0 原文已纳入桌面许可清单。后续修改该库时须标出修改，适用时保留原 NOTICE。 |
| Relay | 桌面使用上游 Relay 后端。单容器构建从固定镜像提取后端、协议包、`ws` 与 `zod`，携带 `/app/LICENSE.relay`。双容器 Compose 默认由部署方直接拉取固定摘要的上游 Relay 镜像。 |
| 模型与 Agent | Host 调用用户自行安装并授权的 Agent。桌面构建排除 Claude ACP 适配器、Claude Code 与 Anthropic Agent SDK。模型账号、服务访问和本地安装受各提供方条款约束。 |

源码分发和二进制分发的适用依赖有所不同。审查时应结合实际包含的文件与各自许可。例如 Apache-2.0 的再分发和商标条款见第 4、6 条，Electron 的 Chromium 清单包含多种第三方许可。[Apache-2.0](https://www.apache.org/licenses/LICENSE-2.0) · [桌面署名及文件位置](../xw-code-desktop/THIRD-PARTY-NOTICES.md) · [依赖清单](SBOM.md)

## 具体发现与发布边界

- 上游 `apps/server/web/UPSTREAM.md` 将管理网页的主题、样式和部分页面追溯到一份本地 `deepseek-harness-server` 源码。现有材料无法确认这份源码及原品牌图片的单独再分发授权。旧 RC 桌面包包含 `server/dist/public/` 下的这套网页。现打包流程排除该目录，单容器最终镜像也只从构建阶段复制所需后端。公开下载应使用按新流程重建并校验的包。[上游管理网页的来源说明](https://github.com/liguobao/ds-harness-remote/blob/1a69007698255e66d39309df8f70981abe50de03/apps/server/web/UPSTREAM.md)
- Windows 验证包实际包含 `ffmpeg.dll`。随包的 Chromium 许可清单列出 FFmpeg 及 LGPL-2.1-or-later 说明，运行时报告 Electron 43.8.13、Chromium 150.0.7871.250。发布含该库的二进制前，需确认该构建的 FFmpeg 源码版本、补丁、构建选项以及接收者获取对应源码的方式；本次校验了署名文件，尚未准备对应源码交付。源码仓库未附带这些二进制。[FFmpeg 分发说明](https://ffmpeg.org/legal.html) · [LGPL 2.1 原文](https://www.gnu.org/licenses/old-licenses/lgpl-2.1.html)
- 发布 Compose 文件时可引用上游镜像。自行镜像或发布定制镜像时，另按最终基础系统成分核对第三方署名及适用的源代码提供要求。仓库的 npm 清单覆盖不到镜像操作系统和浏览器运行时。[依赖清单](SBOM.md) · [Electron 许可](https://github.com/electron/electron/blob/main/LICENSE)
- 项目使用 XW Code 名称与图标。DSH Remote、DeepSeek、Codex、T3 Code 用于说明来源、兼容性或比较；文案应准确反映测试范围。现有源码不能证明产品名已完成商标检索，也不能替贡献者或雇主确认其授权。首次发布者仍需确认有权以 MIT 发布其提交的代码、图片与截图。[GitHub 的仓库许可说明](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/customizing-your-repository/licensing-a-repository)

`xw-code-desktop/scripts/audit-distribution.mjs --require-resources` 核对预备资源，`--unpacked <目录>` 核对最终解包的 Windows 或 macOS 应用，两者均用 `node` 执行。检查会比对项目和上游 MIT 原文、jsQR 许可，并检查旧管理网页目录和已知的 Claude 包路径。依赖升级时还应复核新版本的原始许可、NOTICE、构建输入及实际产物。

已用新规则构建 Windows x64 解包应用并通过上述两层检查。用该包的 Web 与 Relay 在隔离的回环端口实际验证了 `/app/login`、`/app/remote`、账号登录、两类设备注册和读取设备身份；旧管理网页的图片路径返回 404。旧 Windows、macOS 和源码压缩包均早于这些改动。

## v0.1.0-rc.2 桌面版的 FFmpeg 源码

Electron 43.8.13 采用 Chromium 150.0.7871.250 的 FFmpeg 源码，固定提交为 `ad41607c61898cf7150e0fb20fe4bbabd44922a3`。Electron 另有五个 FFmpeg 补丁，发布配置选择共享 FFmpeg 库。对应源码附件收录 Chromium 的 FFmpeg 源码、Electron 源码（含补丁、编译参数和构建说明）及 Chromium 的依赖清单。桌面包内的第三方说明也提供下载链接。[Electron 依赖清单](https://github.com/electron/electron/blob/v43.8.13/DEPS) · [Electron FFmpeg 补丁](https://github.com/electron/electron/tree/v43.8.13/patches/ffmpeg) · [桌面第三方说明与源码下载](../xw-code-desktop/THIRD-PARTY-NOTICES.md)

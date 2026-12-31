# 上游代码与版权归属

XW Code 的灵感来自 liguobao 维护的 DSH Remote 插件（`ds-harness-remote`），复用了部分上游代码。主机端通过 `HostPluginRuntime`、设备身份存储和服务器凭据存储接入 Relay。网页端复用了上游的协议、加密和传输模块，桌面与容器部署使用上游发布的 Relay 服务。[DSH Remote 上游](https://github.com/liguobao/ds-harness-remote)

| 组件 | 固定来源 | 本仓库如何使用 |
| --- | --- | --- |
| Web 协议、加密、传输与客户端 | 导入记录为上游根包 0.6.4、共享包 0.5.21 | `xw-code-web/app/src/vendor/` 保存源码及本地适配，Web 与独立 Host 构建共用 |
| HostPluginRuntime 与相关模块 | npm 包 `ds-harness-remote@0.6.4` | 同步脚本校验压缩包的 SHA256，解包到忽略提交的 `vendor/ds-harness-remote/dist/`，由 Host 构建使用 |
| Relay Server | 上游发布的 `ghcr.io/liguobao/ds-harness-remote/server` 镜像 | 桌面从镜像提取运行资源；容器方案使用相同的固定摘要 |
| 界面、桌面集成与 Host 适配 | 本仓库 | React 移动和桌面布局、Electron 服务管理、本机会话接入和 Codex 写入权交接 |

桌面和容器使用 [Web 锁文件](../xw-code-web/app/package-lock.json) 中的 `ws` 8.23.4 覆盖 Relay 镜像自带的旧版本，保留其 MIT 许可。[上游公告](https://github.com/websockets/ws/releases/tag/8.23.4)

桌面和容器打包时都运行 [Relay 准备脚本](../xw-code-web/app/deploy/prepare-relay.mjs)，为固定版本的网关加入多主机支持。设备目录通过 `multiHost` 声明支持。同一页面的各条连接共享已认证的客户端设备身份，网关按发起请求的 WebSocket 转发数据，在线状态和登录记录仍按设备统计。更新镜像时需核对脚本中的源码匹配位置，复测多主机切换、跨窗口接管和撤销设备。

目录还通过每台在线主机的 `webRtcEnabled` 标记可协商的传输能力。实际路径由客户端连接统计确定。网关对已撤销的 Host 使用关闭码 `4004`，对可尝试刷新凭据的 Host 使用 `4002`，避免把撤权当成临时断网。升级网关时要同时验证在线撤权、离线撤权后重新连接，以及其他主机不受影响。

[Host 运行时适配](../xw-code-host/src/host-runtime.mjs)沿用上游协商与 Noise 协议。桌面端的 [RTC 桥接](../xw-code-desktop/src/host-rtc.cjs)在隔离的 Electron Chromium 环境中使用 `RTCPeerConnection`。独立 Node Host 沿用上游运行时探测，不额外分发固定版本的 `werift`。桌面打包检查桥接模块与预加载文件是否齐全。升级上游还需复查身份和凭据存储的文件接口，以及 Claude ACP 会话加载、释放和审批的行为。

Web 的 `client-core/remote-gateway.ts` 增加了对 `xw.host-capabilities.v1` 的识别。完成身份校验后，即使最后一个会话服务已停用，电脑也能保持连接。各项服务仍需分别声明能力和就绪状态。上游版本不变，该文件本地适配后的 SHA256 为 `0e5f527dde4c9e8993b29750c5a7610d5411abe1e7b458575ef75bab48593e82`。

## 如何核对

- Host 输入包的 SHA256 为 `6055a0e45096062524b44a2c36f9bd8238f15eea724d234ceb4a666bbb21cb39`。[同步脚本](../xw-code-host/scripts/sync-plugin-runtime.mjs)
- Relay 镜像摘要为 `sha256:0ff0f2b6569c5919c1c6c21d9d2dbcc13f86e6caf3cf5962cc030838088c729f`。[桌面准备脚本](../xw-code-desktop/scripts/prepare-server.mjs) · [容器定义](../xw-code-web/app/deploy/Dockerfile.allinone)
- 导入时留下了[文件哈希](upstream-files.sha256.json)。首发核查另按上游源码快照 `1a69007698255e66d39309df8f70981abe50de03` 逐文件比对四个共享模块。统一换行符后，22 个 TypeScript 文件中 15 个一致，7 个有本地差异，集中在 `client-core` 的 ACP、Codex、Harness、网关和 `webrtc` 的自适应传输、导出、发送背压。该提交标识本次核查的参照版本，历史导入提交号未记录。[参照源码](https://github.com/liguobao/ds-harness-remote/tree/1a69007698255e66d39309df8f70981abe50de03/packages) · [Vendor 说明](../xw-code-web/app/src/vendor/README.md)
- 自有代码使用 MIT 许可。上游原有的 `Copyright (c) 2026 DSH Remote contributors` 署名随许可保留。桌面、Web、Host 的第三方依赖分别见对应清单；生成的分发包也应保留所含依赖的许可证。[上游 MIT 原文](../xw-code-web/app/THIRD-PARTY-LICENSES/ds-harness-remote-MIT.txt) · [桌面](../xw-code-desktop/THIRD-PARTY-NOTICES.md) · [Web](../xw-code-web/app/THIRD-PARTY-NOTICES.md) · [Host](../xw-code-host/THIRD-PARTY-NOTICES.md)

## 更新依赖

更新 Host 时同步修改固定版本和包哈希。更新 vendored 源码时记录新来源、上游 commit 或包版本、文件哈希及保留的本地差异。Relay 更新后回归登录、授权、主机发现、会话、文件传输和重连。npm 版本及完整性由各组件的 lockfile 记录。

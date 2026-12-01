# 自托管部署与 Agent 兼容性

XW Code 的支持范围以用户部署的 Relay 为界。Web、桌面和 Host 各自配置到同一个服务，登录和设备授权都在该服务完成。使用上游的通信代码和 Relay 镜像无需登录上游托管网站。

| 组合 | 维护范围 |
| --- | --- |
| XW Code Web 或桌面 + 自托管 Relay + XW Code Host | 主要支持。服务端和客户端可以先升级；验收时保留 Host 进程、已配对设备和已有会话，检查断线后的续聊。 |
| XW Code 客户端 + 同一 Relay + 原版 DSH Remote 插件 | 可选互通。按已验证的插件版本与能力记录结果，升级上游时单独复验。 |
| DSH Remote 官方托管 Web、官方账号或跨 Relay 配对迁移 | 由上游管理，处于本项目支持范围之外。改用自己的 Relay 时，需在新服务注册或登录并重新授权主机。 |

## 本机 Agent

| 后端 | 主机要求 | XW Code 中的操作 |
| --- | --- | --- |
| DeepSeek Harness | 桌面可发现并加载的本地 Harness，或已授权到同一 Relay 并提供 Harness 会话能力的插件 | 新建或打开会话、文字和图片输入、读取回复与活动 |
| Codex | Host 可调用的本机 Codex App Server、已授权工作区和可用模型 | 新建、续聊、读取历史、查看进度、交还与接回原会话输入 |
| Claude 及其他 ACP | 开启相应能力的 Host 与本机适配器 | 浏览后端提供的会话列表与历史 |

客户端根据主机实际报告的能力展示入口。两个不同的 Server 各自管理账号和已授权设备。

## 连接已有 DSH Remote

本仓库以 `ds-harness-remote@0.6.4` 为集成基线。将原版插件指向自托管 Relay，在该服务完成主机授权，再在 XW Code 中选择主机。功能取决于主机握手时公布的能力。某个版本能完成配对，仅能证明设备授权可用；各后端的收发、进度和写入权交接分别验证。[上游项目与版本](UPSTREAM.md)

桌面端可为本机安装的 DeepSeek Harness 创建专用运行配置，在同一 Host 接入 DSH 与 Codex 会话。Windows 和 macOS 的安装路径发现均有自动化测试，macOS 实机启动见[发行验收记录](RELEASE-CHECKS.md)。DSH 数据目录按运行环境默认设置或 `DSH_HOME` 解析。独立 Host 命令行提供 Codex 和已启用的 ACP，需要 DSH 时选择桌面集成或上游插件 Host。

## Codex 写入权

手机网页和 XW Code 桌面连接同一台 Host 后，可以同时打开同一条 Codex 会话，各自编写草稿。空闲时发送会开始新一轮。对于 Host 能控制的活跃轮，发送会沿用主机 Codex 的后续消息偏好，缺省为「引导」。设为「排队」时，消息会等待当前轮结束。按 Ctrl+Enter（macOS 为 Cmd+Enter）可为这条消息反转默认行为，输入框的「＋」菜单也提供「排队发送」。[Codex 后续消息说明](https://learn.chatgpt.com/docs/prompting#steering-and-queuing)

待处理消息显示在输入框上方。桌面与手机可以查看和删除同一条原生队列记录。点「引导」时，如果之前显示会话由其他窗口持有，客户端会重新向主机核对。主机已接手当前轮时，消息会追加到这一轮，确认送达后才从队列移除。如果仍由独立的原生 Codex 窗口处理，本机 XW Code 桌面提供「打开原会话」，可跳到那里点「引导」。手机可以保留消息，等待当前轮结束后按顺序发送。轮次正在等待批准或输入时，客户端会显示原因。其他设备处理消息后，列表会同步更新。

**独立原生 Codex 窗口持有会话时**，普通发送通过原窗口的原生队列提交。原窗口空闲时会开始下一轮，忙碌时会在当前轮结束后处理。该进程负责执行、审批以及轮内引导。此路径需要原生进程支持队列接口。

**需要直接控制同一轮的本机终端**可以与 XW Code 共用一个 Codex App Server。在桌面设置的「网络与访问」开启「与 Codex 终端共享会话」，保存后复制连接命令，在这台电脑的终端运行并选择会话。该命令使用当前服务的本机地址和令牌文件，服务重启后需要重新复制。独立部署的 Host 也可以使用 `XW_CODE_CODEX_ENDPOINT` 和 `XW_CODE_CODEX_TOKEN_FILE` 连接已启动的回环服务。该功能需要支持带认证 WebSocket 的 Codex App Server 和支持 `--remote` 的 Codex CLI。

如需手动交接，可在输入框的「＋ → 输入权与分支」中操作。要从独立原生窗口接回完整写入权，在手机点「接回输入」，再在电脑关闭这条会话。最后一个订阅者退出后，Codex 默认还会等待约 60 秒才卸载空闲会话。保持手机网页在前台，最多等待两分钟，草稿和附件会保留。使用较早的 Codex 版本时，也可以通过「带草稿创建分支」继续处理，或使用已配对的 ChatGPT 手机 App 操作电脑上的会话。[Codex 会话释放说明](https://developers.openai.com/codex/app-server/#unsubscribe-from-a-loaded-thread) · [官方远程连接说明](https://learn.chatgpt.com/docs/remote-connections)

手动交接使用 XW Code Host 扩展。主机不支持该操作时，可在持有端结束操作，或升级 Host 后再接回原会话。

如果只有手机网页提示原生窗口占用，请先核对桌面设置中的 Web 地址、端口及所选主机。同一台电脑可以同时运行几个 XW Code 实例。它们可以提供同一版网页，却连接到启动时间和版本不同的 Host。更新 Host 程序后，重启对应实例才会启用新的发送能力。

## 查看账户额度

手机上点右上角的主机图标，再点已连接主机右侧的「详情」，即可看到该主机的 Codex 额度。点「DSH」可查看钱包余额，点刷新按钮可重新查询。要查看另一台主机的账户，请先连接那台主机。已有会话也可点输入框下方的 token 用量查看明细，尚无 token 统计时，同一位置显示「账户额度」。

- Codex 使用 ChatGPT 登录时显示服务返回的套餐、限额窗口、剩余百分比和重置时间。主机收到点数余额或可用重置次数时一并显示。
- DSH 平台登录按币种显示普通余额和赠送余额。使用官方 DeepSeek API Key 时，主机向官方钱包读取总额、充值和赠送余额。自定义 API 端点应在相应服务商查看账单。钱包接口未提供周期套餐余量。
- 底部圆环表示当前会话的上下文占用。token 累计量和上下文占用都无法推算账户剩余额度。

## 验证入口

| 首发前实测 | 结果与范围 |
| --- | --- |
| 旧内部开发包 `0.2.0` → 首个公开候选 `0.1.0-rc.1` | 手机尺寸 Chrome 在旧版打开原会话并发送，替换 Web 和 Relay 进程后，原 Host 进程重新上线。浏览器沿用登录和设备密钥，读到旧回复、再次发送，重新打开可见新回复。两个构建使用同一固定 Relay 协议基线。 |
| npm 原版 `ds-harness-remote@0.6.4` 的 Host 运行时 + 自托管 Relay | 自动化测试实际完成设备授权、发现主机、读取会话历史、发送并收到回复。测试使用上游包中的 Host 运行时和合成 Harness 后端，未覆盖上游桌面插件的安装界面、真实模型或官方托管站点。 |

[升级回归](../xw-code-web/scripts/e2e-selfhost-upgrade.mjs)在独立账号、临时数据库及浏览器配置中运行。两个场景均使用生产 Web、Relay、WebSocket 和 Noise 传输。常规推送检查同一构建的服务重建；具备基线源码的拉取请求额外使用目标分支旧版本产生的 Web、Relay 与 Host。[CI 配置](../.github/workflows/ci.yml)

[交接测试](../xw-code-host/test/write-control.test.ts)覆盖任务轮次、授权设备和原生写入者的约束。在桌面目录运行 `node verify/chat-roundtrip.mjs --handoff-only` 会让手机尺寸的浏览器向原会话发送图文，再由独立的 Codex 进程发起下一轮，并检查手机在该轮进行中能否继续发送。它也检查手动接回后图片草稿能否正常发送一次。完整的 `node verify/chat-roundtrip.mjs` 还会验证本地 DSH 和 Codex 的新建、发送和历史重开。运行前需要准备好桌面资源、同步后的原插件运行时和本机 Agent。Codex 指令路径可用 `DSH_HOST_CODEX_BINARY` 指定。

在桌面目录运行 `node verify/chat-roundtrip.mjs --external-queue-only` 可以用两个独立的 Codex 进程验证原窗口空闲和忙碌时的图文排队。将 `DSH_VERIFY_PEER_BROWSER` 设为 Chromium 浏览器的可执行文件路径，运行 `node verify/chat-roundtrip.mjs --shared-control`，可以验证桌面、触屏浏览器和第三个 Codex 客户端接收同一条消息、在回复途中切换设备，以及向原轮次追加指令。测试使用临时配置和本机模拟模型。

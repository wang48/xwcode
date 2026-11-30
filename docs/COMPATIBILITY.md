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

在手机、桌面和原生窗口打开同一会话，可以查看同一段历史。XW Code 发起的任务正常结束后会交还写入权。若准备提前换端，可在发起设备确认「停止并交还」，在目标 XW Code 窗口点「接回输入」，或在原生 Codex 使用重试入口。原生 Codex 正在持有会话时，在其窗口结束当前操作、关闭会话，再回到 XW Code 接回。手动交接使用 XW Code Host 扩展。主机没有该方法时，客户端报告不支持，保留原会话；可在持有端结束操作，或升级 Host。

**需要直接控制同一轮的本机终端**可以与 XW Code 共用一个 Codex App Server。在桌面设置的「网络与访问」开启「与 Codex 终端共享会话」，保存后复制连接命令，在这台电脑的终端运行并选择会话。该命令使用当前服务的本机地址和令牌文件，服务重启后需要重新复制。独立部署的 Host 也可以使用 `XW_CODE_CODEX_ENDPOINT` 和 `XW_CODE_CODEX_TOKEN_FILE` 连接已启动的回环服务。该功能需要支持带认证 WebSocket 的 Codex App Server 和支持 `--remote` 的 Codex CLI。

## 验证入口

| 首发前实测 | 结果与范围 |
| --- | --- |
| 旧内部开发包 `0.2.0` → 首个公开候选 `0.1.0-rc.1` | 手机尺寸 Chrome 在旧版打开原会话并发送，替换 Web 和 Relay 进程后，原 Host 进程重新上线。浏览器沿用登录和设备密钥，读到旧回复、再次发送，重新打开可见新回复。两个构建使用同一固定 Relay 协议基线。 |
| npm 原版 `ds-harness-remote@0.6.4` 的 Host 运行时 + 自托管 Relay | 自动化测试实际完成设备授权、发现主机、读取会话历史、发送并收到回复。测试使用上游包中的 Host 运行时和合成 Harness 后端，未覆盖上游桌面插件的安装界面、真实模型或官方托管站点。 |

[升级回归](../xw-code-web/scripts/e2e-selfhost-upgrade.mjs)在独立账号、临时数据库及浏览器配置中运行。两个场景均使用生产 Web、Relay、WebSocket 和 Noise 传输。常规推送检查同一构建的服务重建；具备基线源码的拉取请求额外使用目标分支旧版本产生的 Web、Relay 与 Host。[CI 配置](../.github/workflows/ci.yml)

[交接测试](../xw-code-host/test/write-control.test.ts)覆盖任务轮次、授权设备和原生写入者的约束。在桌面目录运行 `node verify/chat-roundtrip.mjs` 可验证本地 DSH 和 Codex 的新建、发送、历史重开；需要准备好桌面资源、同步后的原插件运行时和本机 Agent。Codex 指令路径可用 `DSH_HOST_CODEX_BINARY` 指定。实际模型的账号和配额由各 Agent 管理。

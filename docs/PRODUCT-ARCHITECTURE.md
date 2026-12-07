# XW Code 架构

```text
浏览器 / Windows 或 macOS 桌面窗口
        │  同源 HTTP、WebSocket
        ▼
Web 静态服务及反向代理 ── Relay Server（登录、设备授权、加密消息中继）
                             ▲                ▲
                             │ 出站连接       │
                          主机 A            主机 B
                             ├─ DeepSeek Harness
                             ├─ Codex App Server
                             └─ ACP adapter
```

客户端在同一个登录账号下选择主机，再按后端和工作区列出会话。Web 服务转发 `/api` 与 `/ws`，浏览器和 Host 之间通过上游协议建立 Noise 加密会话。Relay 不执行用户发给 Agent 的任务。自托管部署的浏览器访问地址须与 Relay 配置的公开 origin 匹配。桌面内置 Web 服务也支持同一端口的多个本机 IPv4 地址，内嵌 Relay 监听回环地址。

## 会话数据从哪里来

| 后端 | 主机端入口 | Web 客户端 |
| --- | --- | --- |
| DSH | 兼容的上游 DSH Remote 插件，或 Windows 桌面发现已安装 Harness 后启动的 DSH 会话服务 | 工作区、会话历史、创建与发送、实时活动 |
| Codex | 本机 `codex app-server`、已授权工作区和原生 thread ID | 创建与续聊、历史、运行状态、交还与接回输入 |
| Claude | 已启用 Claude 输入的 Host 与本机 Claude ACP 适配器 | 会话列表、历史、文本续聊和单次工具授权 |
| 其他 ACP 后端 | Host 已启用的本机 ACP 适配器 | 根据能力展示会话列表和历史 |

独立 Host 复用上游 HostPluginRuntime。桌面版可以把 DSH 与 Codex 暴露在同一台 Host 上。浏览器按主机及后端区分工作区、会话和草稿。已打开的历史可以先显示本地预览，连接恢复后从主机同步；实际发送由主机确认。

Codex 会话在多个端上沿用原 thread ID。已连接的设备可以查看同一轮进度。使用同一 XW Code Host 或共享 Codex App Server 时，另一台已授权设备也能点击停止。Host 按当前轮次 ID 核对输入权，过期的操作不会中断下一轮。停止后可以在原会话继续发送，输入框会保留尚未发送的草稿。由独立 Codex 进程持有且仅提供排队接口的轮次，需要在该进程中停止。

## 部署与源码

- Windows 和 macOS 桌面可以作为客户端，也可以运行本机 Web、Relay 与 Host。服务地址、账号和局域网设置由桌面管理页维护。[桌面端](../xw-code-desktop/README.md)
- Docker 方案运行 Web 与 Relay。Agent 在各自主机上运行，通过同一 Server 接入。[部署指南](../xw-code-web/DEPLOYMENT.md)
- 协议、加密和客户端库位于 Web 的 `src/vendor`，Host 构建也使用这些源码。归属和固定依赖见[上游说明](UPSTREAM.md)。

# 自托管 XW Code Web 和 Relay

为所有设备准备一个固定地址。只需部署一套 Web 和 Relay。Relay 管理一个配置账号、设备目录、授权、信令和必要的加密中继。每台运行 Agent 的电脑在桌面首页选「添加这台电脑」，用同一个地址和账号登录，核对后点「允许远程访问这台电脑」并确认。也可以单独运行 [Host](../xw-code-host/README.md)。会话和 Agent 登录信息留在原电脑。

已有部署时直接沿用该地址。「设置第一台电脑」会在桌面端创建独立的登录入口。只想访问已加入的电脑时，桌面首页选「使用其他电脑」。[添加与切换电脑](../docs/SERVER-MANAGEMENT.md#多台电脑共用一个入口)

## 选择访问地址

**升级前检查监听网卡。** 两种 Compose 配置现在都默认绑定 `127.0.0.1`。先前没有设置 `DSH_WEB_BIND` 的部署，升级后只能从本机访问。要保留局域网或 Tailscale 访问，在重建前显式填写服务器对应网卡的 IP，保留原入口、Compose 项目名和数据卷。独立服务的账号和配对不会自动合并。

### 可信 Tailscale 或局域网 HTTP

在 `xw-code-web/app/deploy/` 目录中，双容器使用 `.env`，一体化使用 `.env.allinone`。在对应文件中配置以下变量，另填 `DSH_SERVER_ACCOUNT` 和 `DSH_SERVER_PASSWORD`。将示例中的两处 IP 换成服务器自己的 Tailscale IPv4，局域网部署则使用对应私有网卡地址。

```dotenv
DSH_WEB_BIND=100.75.10.2
DSH_WEB_PORT=8080
DSH_SERVER_PUBLIC_URL=http://100.75.10.2:8080
```

仅向可信设备开放该端口。用 tailnet 访问控制和主机防火墙限制来源，勿做公网端口映射。确认 Tailscale 已连接，再在登录表单勾选信任该 HTTP 地址。`100.64.0.0/10` 是共享地址段，IP 本身不能证明隧道存在。HTTP 使用内网 IP，域名请用 HTTPS。

Tailscale 加密隧道内的流量。浏览器访问非回环 HTTP 时通常仍处于非安全上下文，可能没有网页推送、Service Worker 和离线外壳。Noise 保护客户端到 Host 的会话数据，网页下载和账号登录仍依赖入口本身的安全性。

### 公网 HTTPS 或 Tailscale Serve

公网必须使用 HTTPS。若同一台服务器上的反向代理或 Tailscale Serve 提供受信任的 HTTPS 地址，可沿用回环监听。将示例域名换成设备实际访问的域名。

```dotenv
DSH_WEB_BIND=127.0.0.1
DSH_WEB_PORT=8080
DSH_SERVER_PUBLIC_URL=https://code.example.com
```

将整个站点转发至 `http://127.0.0.1:8080`，包括 `/api/`、`/ws/` 和 `/healthz`，支持 WebSocket 升级并保留原始 `Origin`。所有电脑和手机使用相同协议、主机和端口，直接填写最终地址，不带账号、密码、路径或查询参数。请勿关闭 Origin 校验。

请直接打开工作区。内置 Web 服务和示例 Nginx 配置禁止其他页面用 iframe 嵌入工作区。反向代理应保留响应中的内容安全策略和缓存限制，避免向 HTML 注入统计脚本或改写启动脚本。登录、接口与健康检查响应不应被共享缓存保存。带版本指纹的静态文件可继续缓存。

## 两个容器

准备 Docker Compose，构建时需要访问 npm 和 GHCR。在 `xw-code-web/app/deploy/.env` 中填写上面的地址配置、账号和至少 12 个字符的密码，实际环境文件仅保存在部署机。仅供本机试用时可以省略地址配置，访问 `http://localhost:8080`。

```dotenv
DSH_SERVER_ACCOUNT=you@example.com
DSH_SERVER_PASSWORD=
```

从仓库根目录执行以下命令。构建或升级后，确认所有设备都能从同一地址访问 `/healthz`，再登录并逐台授权。

```sh
cd xw-code-web/app/deploy
docker compose --env-file .env -f compose.yaml up -d --build
```

## 直连和中继

默认不使用第三方 ICE 服务器。支持 WebRTC 的两端会先尝试本地候选地址，无法直连时使用 Relay。需要跨网络协商时，可以在服务端环境文件添加自建 STUN。需要 TURN 时同时设置 URL 和共享密钥，示例如下。

```dotenv
DSH_SERVER_STUN_URLS=stun:ice.example.com:3478
DSH_SERVER_TURN_URLS=turn:ice.example.com:3478?transport=udp,turns:ice.example.com:5349?transport=tcp
DSH_SERVER_TURN_SECRET=
DSH_SERVER_TURN_TTL_SECONDS=300
```

部署者需另行提供对应的 ICE 服务，替换域名，填写与 TURN 服务一致的共享密钥。多地址用逗号分隔。短期凭据默认 300 秒，可设为 60 到 3600 秒。长期密钥仅保存在 TURN 和 Relay 服务端，客户端与 Host 凭已授权设备和当前连接 ID 领取短期凭据。不使用 TURN 时将 URL 和密钥都留空。

每台电脑分别尝试直连、已配置且可用的 TURN、Relay。认证或身份校验失败时停止本次连接。桌面内置 Host 使用 Electron 的 WebRTC 能力，独立 Node Host 缺少兼容实现时只使用 Relay。实际路径以[电脑详情](../docs/SERVER-MANAGEMENT.md#查看每台电脑的传输方式)为准。

## 手机主屏应用与通知

1. 为 Web 配置手机信任的 HTTPS 证书，将 `DSH_SERVER_PUBLIC_URL` 设为手机实际打开的地址，例如 `https://code.example.com`。反向代理将同一域名的网页、`/api/` 和 `/ws/` 转发至 Web 容器。局域网 HTTP 地址仍可用于扫码和聊天。
2. 打开 Web 页面，在登录窗口选择安装入口。Chrome 或 Edge 满足安装条件时，点击可打开浏览器的安装确认框。iPhone 在 Safari 分享菜单中选「添加到主屏幕」，如有「作为网页 App 打开」选项，将其开启。安装后从图标打开并登录。打开过的会话可在断网时显示最近缓存的内容，恢复连接后同步。
3. 在会话列表点右上角「更多 → 安装与通知 → 开启任务通知」，允许系统通知。iPhone 需要 iOS 16.4 或更高版本，并且要从主屏幕打开。Android 需要支持 Web Push 的浏览器。再次进入同一位置可以关闭通知。

更新 Web、Relay 和运行 Agent 的 XW Code Host 后，已订阅的设备可收到该账号下主机报告的任务完成和待批准提醒。通知只显示事件类型，点击后再从对应主机打开会话。主机必须保持运行，Relay 需要能访问设备所用浏览器的推送服务。独立运行的旧 Host 和原版上游插件可以继续聊天，其会话不会自动产生这些通知。

Relay 自行生成 Web Push 签名密钥，和订阅一起保存在数据卷的 `state.json.push.json` 中。备份时与 `state.json` 一并保留。更换服务地址或重置账号凭据后，请在对应主屏应用中重新登录、开启通知。

## 一个容器

这个方式把 Web 和 Relay 放在一个镜像中，使用命名卷保存服务状态。从仓库根目录准备 Web 构建产物。首次使用时复制示例配置，升级时保留原文件。

```sh
cd xw-code-web/app
npm ci
npm run build
cd deploy
test -e .env.allinone || cp .env.allinone.example .env.allinone
```

仅首次创建 `.env.allinone`，升级时保留原文件。填写账号、密码和上方的地址配置。务必带上 `--env-file`，这样 Compose 在映射端口时也会读取 `DSH_WEB_BIND` 和 `DSH_WEB_PORT`。配置文件中的 `env_file` 只负责容器内的环境变量。

```sh
docker compose --env-file .env.allinone -f compose.allinone.yaml up -d --build
docker compose --env-file .env.allinone -f compose.allinone.yaml ps
```

## 运维

- **健康检查**。访问 Web 地址的 `/healthz`。如果能打开页面但没有看到在线主机，请检查 Host 的 Server 地址、授权和网络连接。
- **登录出现 403**。检查浏览器地址与 `DSH_SERVER_PUBLIC_URL` 的协议、主机和端口是否一致。两个入口指向同一 IP，也可能是不同 origin。
- **保存部署数据**。双容器用 `server-data`，一体化用 `remote-state`，均挂载到 `/data`。升级时保留原 Compose 项目名和原卷，备份整个卷，包括 `state.json` 和启用推送后生成的 `state.json.push.json`。切换两种配置不会自动迁移数据。各台电脑上的 Agent 历史需分别备份。包含密码和 TURN 密钥的环境文件只保存在部署机。
- **移除离线主机**。桌面内置服务和本仓两种 Compose 部署都提供主机管理接口。使用独立上游 Relay 的部署需要升级为带此接口的 XW Code Relay，沿用原有数据卷。移除后该主机原有的接入凭据会失效，目标电脑可以用同一设备身份重新配对。

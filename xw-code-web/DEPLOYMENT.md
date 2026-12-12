# 自托管 XW Code Web 和 Relay

Web 提供手机与桌面使用的同一套界面，Relay 负责账号、主机授权与会话流量转发。持有 Agent 会话的电脑还需运行已授权的 Host。[连接 Host](../xw-code-host/README.md)

## 两个容器

从仓库根目录执行以下 PowerShell 命令。需要 Docker Compose，可在构建过程中访问 npm 和 GHCR。账号填自己的登录标识，密码至少 12 个字符。

```powershell
cd xw-code-web
$env:DSH_SERVER_ACCOUNT = Read-Host '登录账号'
$secret = Read-Host '登录密码' -AsSecureString
$env:DSH_SERVER_PASSWORD = [System.Net.NetworkCredential]::new('', $secret).Password
docker compose -f app/deploy/compose.yaml up -d --build
```

默认在 [本机 Web](http://localhost:8080) 登录。端口被占用时可设置 `DSH_WEB_PORT`，例如 `18080`。只在本机访问时可将 `DSH_WEB_BIND` 设为 `127.0.0.1`。

手机访问前，将 `DSH_SERVER_PUBLIC_URL` 设为手机实际访问的协议、主机和端口，例如 `http://192.168.1.10:18080`，再执行相同的 `up` 命令。通过 HTTPS 域名访问时，填写对外的 HTTPS 地址，并让反向代理转发普通 HTTP 和 WebSocket。

## 手机主屏应用与通知

1. 为 Web 配置手机信任的 HTTPS 证书，将 `DSH_SERVER_PUBLIC_URL` 设为手机实际打开的地址，例如 `https://code.example.com`。反向代理将同一域名的网页、`/api/` 和 `/ws/` 转发至 Web 容器。局域网 HTTP 地址仍可用于扫码和聊天。
2. 打开 Web 页面，在登录窗口选择安装入口。Chrome 或 Edge 满足安装条件时，点击可打开浏览器的安装确认框。iPhone 在 Safari 分享菜单中选「添加到主屏幕」，如有「作为网页 App 打开」选项，将其开启。安装后从图标打开并登录。打开过的会话可在断网时显示最近缓存的内容，恢复连接后同步。
3. 在会话列表点右上角「更多 → 安装与通知 → 开启任务通知」，允许系统通知。iPhone 需要 iOS 16.4 或更高版本，并且要从主屏幕打开。Android 需要支持 Web Push 的浏览器。再次进入同一位置可以关闭通知。

更新 Web、Relay 和运行 Agent 的 XW Code Host 后，已订阅的设备可收到该账号下主机报告的任务完成和待批准提醒。通知只显示事件类型，点击后再从对应主机打开会话。主机必须保持运行，Relay 需要能访问设备所用浏览器的推送服务。独立运行的旧 Host 和原版上游插件可以继续聊天，其会话不会自动产生这些通知。

Relay 自行生成 Web Push 签名密钥，和订阅一起保存在数据卷的 `state.json.push.json` 中。备份时与 `state.json` 一并保留。更换服务地址或重置账号凭据后，请在对应主屏应用中重新登录、开启通知。

## 一个容器

这个方式把 Web 和 Relay 放在一个镜像中，通过命名卷持久化 Server 状态。先准备 Web 构建产物：

```sh
cd xw-code-web/app
npm ci
npm run build
cd deploy
cp .env.allinone.example .env.allinone
```

编辑新文件，填写 `DSH_SERVER_ACCOUNT`、`DSH_SERVER_PASSWORD` 和 `DSH_SERVER_PUBLIC_URL`，然后执行：

```sh
docker compose -f compose.allinone.yaml up -d --build
docker compose -f compose.allinone.yaml ps
```

## 运维

- **健康检查**。访问 Web 地址的 `/healthz`。如果能打开页面但没有看到在线主机，请检查 Host 的 Server 地址、授权和网络连接。
- **登录出现 403**。检查浏览器地址与 `DSH_SERVER_PUBLIC_URL` 的协议、主机和端口是否一致。两个入口指向同一 IP，也可能是不同 origin。
- **保存部署数据**。Server 状态保存在挂载到 `/data` 的命名卷内；备份或升级时保留该卷。各台主机的 Agent 历史保存在对应主机上，需要分别备份。包含密码的实际环境文件应只保存在部署环境。
- **移除离线主机**。桌面内置服务和本仓两种 Compose 部署都提供主机管理接口。使用独立上游 Relay 的部署需要升级为带此接口的 XW Code Relay，沿用原有数据卷。移除后该主机原有的接入凭据会失效，目标电脑可以用同一设备身份重新配对。

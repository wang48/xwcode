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

浏览器打开 [本机 Web](http://localhost:8080) 并登录。默认映射端口为 8080。手机访问前，在启动 Compose 的环境中将 `DSH_SERVER_PUBLIC_URL` 设置为手机实际访问的 origin，再执行相同的 `up` 命令。例如通过 HTTPS 域名访问时，填该域名的 HTTPS 地址；反代应同时转发普通 HTTP 和 WebSocket。局域网访问需要放通 Web 端口。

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

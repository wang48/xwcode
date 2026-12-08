<p align="center">
  <a href="https://xw.do/"><img src="xw-code-web/app/public/favicon.svg" width="72" height="72" alt="XW Code 官网"></a>
</p>
<h1 align="center">XW Code</h1>

<p align="center">
  <strong>简体中文</strong> · <a href="README.en.md">English</a>
</p>
<p align="center">
  <a href="https://xw.do/">官网 xw.do</a> ·
  <a href="https://github.com/wang48/xwcode/releases">下载 Windows / macOS 版</a> ·
  <a href="#用-docker-compose-部署服务端">Docker Compose 部署</a>
</p>

在手机上继续电脑里的 Codex 或 DeepSeek Harness（DSH）会话，查看进度、发送消息。Agent 在原电脑上运行，沿用已有的文件和工具。使用 Claude Code 需在主机上安装 ACP 适配器并启用输入。[兼容范围](docs/COMPATIBILITY.md)

<p>
  <img src="docs/screenshots/desktop-dark-chat.png" width="70%" alt="桌面端查看会话和工具活动">
  <img src="docs/screenshots/mobile-dark-sessions.png" width="22%" alt="手机端按项目浏览会话">
</p>

## 用手机接着聊

1. 在运行 Agent 的电脑上打开 XW Code，进入「设置 → 本机服务」，开启局域网访问并保存。
2. 手机连上同一可信局域网，扫描「设置 → 设备配对」的二维码，用「本机服务」里的账号和密码登录。
3. 选择在线主机，打开原会话。使用期间保持主机和服务运行。[连接指南](docs/SERVER-MANAGEMENT.md)

## 用 Docker Compose 部署服务端

Compose 会启动 Web 和 Relay 两个容器。克隆本仓库，在 `xw-code-web/app/deploy/` 里新建 `.env`。填写自己的账号和至少 12 位的密码，把示例网址改成浏览器实际使用的协议、主机和端口。

```dotenv
DSH_SERVER_ACCOUNT=you@example.com
DSH_SERVER_PASSWORD=
DSH_SERVER_PUBLIC_URL=http://192.168.1.10:8080
```

保存后，从仓库根目录运行以下命令。

```sh
cd xw-code-web/app/deploy
docker compose up -d --build
docker compose ps
```

打开 `DSH_SERVER_PUBLIC_URL` 登录。在运行 Agent 的电脑上将 Host 配对到同一地址，即可看到主机和会话。公网部署请使用 HTTPS 域名，并让反向代理转发 WebSocket。升级时保留 `server-data` 数据卷。[Host 配对](xw-code-host/README.md) · [部署与排障](xw-code-web/DEPLOYMENT.md)

XW Code 基于 DSH Remote 的 Host 运行时、协议和 Relay，项目代码采用 MIT 许可。[上游与归属](docs/UPSTREAM.md) · [许可证](LICENSE) · [参与开发](CONTRIBUTING.md)

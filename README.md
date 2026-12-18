<h1 align="center">
  <img src="xw-code-web/app/public/favicon.svg" width="56" height="56" alt=""><br>
  XW Code
</h1>

<p align="center">在手机上查看进度、接着聊。Codex 和 DeepSeek Harness（DSH）继续在你的电脑上运行。</p>

<p align="center">
  <a href="https://github.com/wang48/xwcode/releases"><strong>下载桌面版</strong></a> ·
  <a href="#用-docker-compose-部署服务端">Docker Compose</a> ·
  <a href="https://xw.do/">官网 xw.do</a> ·
  <a href="README.en.md" lang="en">English</a>
</p>

## 用手机接着聊

1. 在运行 Codex 或 DSH 的电脑（Windows 或 macOS）上打开 XW Code。在「设置 → 本机服务」开启服务，允许局域网设备连接并保存。
2. 手机连上同一可信局域网，扫描「设置 → 设备配对」里的二维码，用「本机服务」里显示的账号和密码登录。
3. 在手机上选择在线的电脑，打开已有会话就能继续发消息。使用期间保持电脑和 XW Code 运行。

如果服务使用 HTTPS，还可以把 XW Code 添加到手机主屏幕，开启任务完成和待批准提醒。[主屏幕安装与通知](xw-code-web/DEPLOYMENT.md#手机主屏应用与通知)

也可以安装 Android 或 iPhone 客户端。首次打开时粘贴同一个服务地址，就能在 App 里使用移动网页版。[手机壳构建与试用](docs/MOBILE-APP.md)

[桌面端截图](docs/screenshots/desktop-dark-chat.png) · [手机端截图](docs/screenshots/mobile-dark-sessions.png) · [连接指南](docs/SERVER-MANAGEMENT.md)

## 用 Docker Compose 部署服务端

Compose 提供 Web 和 Relay 服务。克隆仓库，创建 `xw-code-web/app/deploy/.env`。填入账号和至少 12 个字符的密码，把示例地址换成浏览器实际访问的地址（含协议和端口）。

```dotenv
DSH_SERVER_ACCOUNT=you@example.com
DSH_SERVER_PASSWORD=
DSH_SERVER_PUBLIC_URL=http://192.168.1.10:8080
```

从仓库根目录启动服务。

```sh
cd xw-code-web/app/deploy
docker compose up -d --build
```

在浏览器打开配置的地址登录，再将运行 Agent 的电脑配对到同一地址。公网部署请使用 HTTPS 并转发 WebSocket，升级时保留 `server-data` 数据卷。[主机配对](xw-code-host/README.md) · [部署与排障](xw-code-web/DEPLOYMENT.md)

## 项目说明

要接入 Claude Code，先在主机上登录 Claude CLI，安装 ACP 适配器并启用输入。[Agent 兼容性](docs/COMPATIBILITY.md)

XW Code 使用 DSH Remote 的 Host 运行时、协议和 Relay。项目自身代码采用 MIT 许可。[上游与归属](docs/UPSTREAM.md) · [许可证](LICENSE) · [参与开发](CONTRIBUTING.md)

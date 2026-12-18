<h1 align="center">
  <img src="xw-code-web/app/public/favicon.svg" width="56" height="56" alt=""><br>
  XW Code
</h1>

<p align="center">Follow progress and reply from your phone while Codex or DeepSeek Harness (DSH) runs on your computer.</p>

<p align="center">
  <a href="https://github.com/wang48/xwcode/releases"><strong>Download the desktop app</strong></a> ·
  <a href="#deploy-the-server-with-docker-compose">Docker Compose</a> ·
  <a href="https://xw.do/">xw.do</a> ·
  <a href="README.md" lang="zh-CN">简体中文</a>
</p>

## Connect your phone

1. Open XW Code on the Windows PC or Mac running Codex or DSH. Under **Settings → Local Service (本机服务)**, start the service, enable LAN access, and save.
2. Connect your phone to the same trusted network. Scan the QR code under **Settings → Device Pairing (设备配对)** and sign in with the credentials shown under Local Service.
3. Select the online computer on your phone and open an existing session to send a message. Keep the computer and XW Code running.

If the service uses HTTPS, you can also add XW Code to your home screen and enable alerts when a task finishes or needs approval. [Home screen setup and notifications](xw-code-web/DEPLOYMENT.md#手机主屏应用与通知)

The Android and iPhone apps open the mobile web client at your own server address. [Build and try the mobile apps (Chinese)](docs/MOBILE-APP.md)

[Desktop screenshot](docs/screenshots/desktop-dark-chat.png) · [Phone screenshot](docs/screenshots/mobile-dark-sessions.png) · [Connection guide](docs/SERVER-MANAGEMENT.md)

## Deploy the server with Docker Compose

Compose runs the Web and Relay services. Clone the repository and create `xw-code-web/app/deploy/.env`. Set your login and a password of at least 12 characters. Replace the example URL with the address you’ll open in your browser, including the scheme and port.

```dotenv
DSH_SERVER_ACCOUNT=you@example.com
DSH_SERVER_PASSWORD=
DSH_SERVER_PUBLIC_URL=http://192.168.1.10:8080
```

Run from the repository root.

```sh
cd xw-code-web/app/deploy
docker compose up -d --build
```

Sign in at the configured address, then pair the computer running your agent with the same address. For public access, use HTTPS and forward WebSocket connections through your reverse proxy. Keep the `server-data` volume when upgrading. [Pair a host](xw-code-host/README.md) · [Deployment and troubleshooting](xw-code-web/DEPLOYMENT.md)

## Project notes

To connect Claude Code, sign in to the Claude CLI on the host, install the ACP adapter, and enable input. [Agent compatibility](docs/COMPATIBILITY.md)

XW Code uses the DSH Remote Host runtime, protocol, and Relay. XW Code’s own code is MIT-licensed. [Upstream credits](docs/UPSTREAM.md) · [License](LICENSE) · [Contributing](CONTRIBUTING.md)

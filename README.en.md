<p align="center">
  <a href="https://xw.do/"><img src="xw-code-web/app/public/favicon.svg" width="72" height="72" alt="XW Code website"></a>
</p>
<h1 align="center">XW Code</h1>

<p align="center">
  <a href="README.md">简体中文</a> · <strong>English</strong>
</p>
<p align="center">
  <a href="https://xw.do/">Visit xw.do</a> ·
  <a href="https://github.com/wang48/xwcode/releases">Download for Windows / macOS</a> ·
  <a href="#deploy-the-server-with-docker-compose">Docker Compose</a>
</p>

Continue a Codex or DeepSeek Harness (DSH) session from your phone. Follow tool activity and send a follow-up while the agent keeps working with the files and tools on its original computer. Claude Code requires a host with the ACP adapter installed and input enabled. [Compatibility](docs/COMPATIBILITY.md)

<p>
  <img src="docs/screenshots/desktop-dark-chat.png" width="70%" alt="Conversation and tool activity on desktop">
  <img src="docs/screenshots/mobile-dark-sessions.png" width="22%" alt="Sessions grouped by project on a phone">
</p>

## Connect your phone

1. Open XW Code on the computer running the agent. In **Settings → Local Service (本机服务)**, enable LAN access and save.
2. Connect your phone to the same trusted network. Scan the QR code under **Settings → Device Pairing (设备配对)** and sign in with the credentials shown under Local Service.
3. Select the online host and open your existing session. Keep the computer and its services running. [Connection guide](docs/SERVER-MANAGEMENT.md)

## Deploy the server with Docker Compose

Compose starts the Web and Relay containers. Clone this repository and create `.env` in `xw-code-web/app/deploy/`. Set your login and a password of at least 12 characters. Replace the example URL with the exact scheme, host, and port you will use in your browser.

```dotenv
DSH_SERVER_ACCOUNT=you@example.com
DSH_SERVER_PASSWORD=
DSH_SERVER_PUBLIC_URL=http://192.168.1.10:8080
```

Start the services from the repository root.

```sh
cd xw-code-web/app/deploy
docker compose up -d --build
docker compose ps
```

Open `DSH_SERVER_PUBLIC_URL` to sign in. Pair the Host on the computer running your agent with that same address to see its sessions. For public access, use an HTTPS domain and configure your reverse proxy to forward WebSockets. Keep the `server-data` volume when upgrading. [Pair a Host](xw-code-host/README.md) · [Deployment and troubleshooting](xw-code-web/DEPLOYMENT.md)

XW Code uses the DSH Remote Host runtime, protocol, and Relay. XW Code’s own code is MIT-licensed. [Upstream credits](docs/UPSTREAM.md) · [License](LICENSE) · [Contributing](CONTRIBUTING.md)

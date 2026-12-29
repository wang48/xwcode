<h1 align="center">
  <img src="xw-code-web/app/public/favicon.svg" width="56" height="56" alt=""><br>
  XW Code
</h1>

<p align="center">Use one self-hosted account to switch computers and reply from your phone. Codex, Claude Code and DeepSeek Harness (DSH) run on the computers that own the sessions.</p>

<p align="center">
  <a href="https://github.com/wang48/xwcode/releases"><strong>Download the desktop app</strong></a> ·
  <a href="#deploy-the-server-with-docker-compose">Docker Compose</a> ·
  <a href="https://xw.do/">xw.do</a> ·
  <a href="README.md" lang="zh-CN">简体中文</a>
</p>

## Start on this computer

Open the desktop app and choose **Use this computer** (使用这台电脑). A new workspace listens only on this computer. You can skip sign-in address setup. XW Code can reuse a running local service. On paired computers the desktop app talks directly to the local Host, even when sharing is paused or the remote server is offline. After an update or reinstall, keep the original data directory so XW Code can restore your last workspace and enabled services. Services you turned off stay off.

## Connect your phone

1. On a computer you can leave on, choose **Allow other devices to access this computer → Create a sign-in address** (允许其他设备访问这台电脑 → 自建登录地址), then Connect a phone and other computers (连接手机和其他电脑). If you already use a local workspace, go to Settings → My computers → Connect a phone (设置 → 我的电脑 → 连接手机). Check that you trust the selected network before allowing other devices to sign in.
2. Connect your phone to the same trusted Wi-Fi or Tailscale network. Scan the QR code with the phone camera and check the address and account. Choose Show password (显示密码) on the computer and type it on the phone. The QR code contains no password.
3. Once the computer shows **Online** (已上线), tap its name on the phone and open your conversation. Tap the conversation title to check its project and session ID.

### Already have a sign-in address?

**To add a second computer**, open Settings → My computers → Connect to other devices on a computer where you’re signed in. Select Add another computer (添加另一台电脑) and copy the address. On the new computer, choose Allow other devices to access this computer → Share via an existing account (允许其他设备访问这台电脑 → 通过已有账号共享), sign in to the same account, review the details and confirm Allow remote access to this computer (允许远程访问这台电脑). You can also use an address from an [existing deployment](#deploy-the-server-with-docker-compose).

**To work on another computer without sharing yours**, choose Connect to other devices from this computer (从这台电脑连接其他设备). Tap the computer icon on mobile or a computer name in the desktop sidebar to switch. Each keeps its own session and draft while the page stays open.

Keep XW Code running on each host. Each connection tries WebRTC directly and can fall back to a relay. Host details show the current route. Signing out leaves sharing enabled. To disable access, choose Stop sharing (停止共享) on the original computer. This preserves local history and the pairing. The Host restarts to drop the shared permissions, which can interrupt active tasks.

If the service uses HTTPS, you can also add XW Code to your home screen and enable alerts when a task finishes or needs approval. [Home screen setup and notifications](xw-code-web/DEPLOYMENT.md#手机主屏应用与通知)

The Android and iPhone apps open the mobile web client at your own server address. [Build and try the mobile apps (Chinese)](docs/MOBILE-APP.md)

[Desktop screenshot](docs/screenshots/desktop-dark-chat.png) · [Phone screenshot](docs/screenshots/mobile-dark-sessions.png) · [Connection guide](docs/SERVER-MANAGEMENT.md)

## Deploy the server with Docker Compose

Create `xw-code-web/app/deploy/.env` and set a password of at least 12 characters. For HTTP on a trusted tailnet, replace both example IPs with the server’s actual Tailscale IPv4 address and restrict access to trusted devices. Both Compose configurations now bind to `127.0.0.1` by default. Check `DSH_WEB_BIND` before upgrading an existing deployment.

```dotenv
DSH_SERVER_ACCOUNT=you@example.com
DSH_SERVER_PASSWORD=
DSH_WEB_BIND=100.75.10.2
DSH_WEB_PORT=8080
DSH_SERVER_PUBLIC_URL=http://100.75.10.2:8080
```

Run from the repository root.

```sh
cd xw-code-web/app/deploy
docker compose up -d --build
```

Sign in at the configured address, then pair the computer running your agent with the same address. For public access, use HTTPS and forward WebSocket connections through your reverse proxy. Keep the `server-data` volume when upgrading. [Pair a host](xw-code-host/README.md) · [Deployment and troubleshooting](xw-code-web/DEPLOYMENT.md)

## Project notes

For local use, XW Code tries to show verified **Claude Desktop Code projects** and enable the **local Codex terminal connection** by default. It respects your saved preferences. To share Code projects with a phone, go to Settings → My computers (设置 → 我的电脑) on the original computer, enable Claude Desktop (Claude 桌面端), and confirm the account and permissions. For LAN access, enable the Codex terminal connection separately if you need it.

Before creating a session, check the computer, source and full path. Each source keeps its own folder choice while the dialog is open. Switching to a different path requires a choice. Archiving and restoring update the sidebar, home and search together. Use Undo in the confirmation, or open Archived sessions (已归档会话) in the sidebar to find and restore a conversation later.

Search for “Claude Desktop” to find Code sessions. A compatible, signed-in Claude Code CLI can continue text conversations. New sessions and tool approvals require a separate ACP adapter. Two-way continuation in the original Claude Desktop Code window still needs testing. [Agent requirements and testing limits](docs/COMPATIBILITY.md#claude-的交还与恢复)

XW Code uses the DSH Remote Host runtime, protocol, and Relay. XW Code’s own code is MIT-licensed. [Upstream credits](docs/UPSTREAM.md) · [License](LICENSE) · [Contributing](CONTRIBUTING.md)

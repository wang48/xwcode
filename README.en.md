<h1 align="center">
  <img src="xw-code-web/app/public/favicon.svg" width="56" height="56" alt=""><br>
  XW Code
</h1>

<p align="center">
  <strong>Code at your desk. Continue on your phone.</strong><br>
  Manage Codex, Claude Code and DeepSeek Harness sessions in XW Code.<br>
  Work locally or connect multiple computers with one self-hosted account.
</p>

<p align="center">
  <a href="https://github.com/wang48/xwcode/releases"><strong>Download for desktop</strong></a> ·
  <a href="#get-started">Get started</a> ·
  <a href="#supported-tools">Compatibility</a> ·
  <a href="#deploy-the-server-with-docker-compose">Self-hosting</a> ·
  <a href="https://xw.do/en">Website</a> ·
  <a href="README.md" lang="zh-CN">简体中文</a>
</p>

<p align="center">
  <a href="docs/screenshots/desktop-dark-chat.png"><img src="docs/screenshots/desktop-dark-chat.png" width="72%" alt="Projects, sessions and an open conversation in the desktop app"></a>
  <a href="docs/screenshots/mobile-dark-sessions.png"><img src="docs/screenshots/mobile-dark-sessions.png" width="21%" alt="Projects and sessions on a phone"></a>
</p>

- **Find a session by project.** Search by title, review the conversation and check progress. Select the title to confirm the computer, project directory and session ID.
- **Reply from your phone.** Open the same session in your browser to add instructions. In supported sessions, approve or decline tool requests.
- **Switch computers.** When multiple computers are connected, select All computers to search across them. The page keeps each computer’s last session and draft while it stays open. Save drafts before refreshing or signing out.

External images in conversations and file previews load only when you select them. Check the site shown on the button first. The site will see your network address and may receive cookies from your browser.

## Get started

Download a pre-release from [GitHub Releases](https://github.com/wang48/xwcode/releases). You can verify the file against the matching `SHA256SUMS.txt`. Set up [your coding tools](#supported-tools) on the computer that runs the project.

- **Windows x64** offers an installer (Setup) and a portable build. Both are unsigned.
- **macOS** offers DMG and ZIP files for Apple silicon (arm64) and Intel (x64). The app has an ad hoc signature and has not been notarized by Apple.

On Windows, XW Code runs local copies of the DeepSeek Harness runtime and supported Codex desktop CLI files so the original apps can update. This needs extra disk space. After your tasks finish, restart XW Code to pick up the new versions.

### Start on this computer

Open the desktop app and choose **Use this computer** (使用这台电脑). A fresh setup creates a local-only workspace with no sign-in address to enter. Choose a project to resume a session or start one.

Creating a sign-in address directly on first launch uses desktop port `6651` by default. Existing configurations keep their saved port, including when you enable LAN access from a local workspace. You can change it under Settings → Self-hosted sign-in address → Network settings (设置 → 自建登录地址 → 网络设置).

XW Code reuses a running local service. On a paired computer, it connects directly to the local Host even when sharing is paused or the remote server is offline. Model requests still depend on each tool’s network access and sign-in status.

Keep the original data directory when updating or reinstalling so it can try to restore your last workspace and enabled services. Services you turned off stay off, and paused sharing stays paused. If the saved port is occupied, the app stays open and shows the error. Change the port under Settings → Self-hosted sign-in address → Network settings (设置 → 自建登录地址 → 网络设置), then retry.

Before creating a session, check the computer, source and full path. The dialog remembers the folder for each source until you close it. Select a folder again when switching to a different path.

Archiving or restoring a session updates the sidebar, home screen and search results together. Choose Undo in the confirmation, or open Archived sessions (已归档会话) in the sidebar to find and restore a session later.

### Connect your phone

Your coding tools run on the original computer. For remote access, keep it online with XW Code running.

1. **Allow connections on the computer.** Join the same trusted Wi-Fi or Tailscale network on both devices. Open Settings → My computers → Connect a phone (设置 → 我的电脑 → 连接手机). On first launch, you can also choose Allow other devices to access this computer → Create a sign-in address (允许其他设备访问这台电脑 → 自建登录地址), then Connect a phone and other computers. Check the network, save drafts and wait for tasks to finish before allowing other devices to sign in.
2. **Sign in on your phone.** Scan the QR code with the camera and check the address and account in the browser. HTTP does not encrypt sign-in information. For a private HTTP address, check the confirmation box only after verifying the network is trusted. Select Show password (显示密码) on the computer and enter it on the phone. The QR code contains no password.
3. **Resume a session.** When the computer shows Online (已上线), tap its name on your phone and find the session by project. [Connection guide in Chinese](docs/SERVER-MANAGEMENT.md#设置第一台电脑并连接手机)

Sign in over trusted HTTPS in a browser that supports Web Push to subscribe to task completion and approval alerts. On iPhone, open XW Code from the Home Screen on iOS 16.4 or later. [Home Screen and notifications in Chinese](xw-code-web/DEPLOYMENT.md#手机主屏应用与通知)

A phone browser is enough. You can also build the Android or iPhone app from source. Enter the full sign-in address to load the same mobile web client. Sign in separately in the app and browser. [Mobile build guide in Chinese](docs/MOBILE-APP.md)

Share below a reply opens the system share sheet when the browser supports it, or copies the reply otherwise. Retry failed file previews in place. Android Back closes session details and other overlays first. In the iPhone app, conversation links that request a new window open in the system browser, keeping the current chat and draft.

### Add another computer

On a computer where you’re signed in, open Settings → My computers → Connect to other devices from this computer → Add another computer and copy the sign-in address. If you [deployed a separate server](#deploy-the-server-with-docker-compose), use its address.

- **Share this computer.** On the new computer, choose Allow other devices to access this computer → Share via an existing account (允许其他设备访问这台电脑 → 通过已有账号共享). Sign in with the same address and account. Review the account and permissions, then confirm Allow remote access to this computer (允许远程访问这台电脑). Devices on that account can view shared sessions, send messages and run tasks.
- **Access other computers only.** Choose Connect to other devices from this computer (从这台电脑连接其他设备). Signing in does not start sharing this computer. Select the computer icon on your phone or a computer name in the desktop sidebar to switch.
- **Stop sharing.** Signing out does not stop sharing. Choose Stop sharing (停止共享) on the computer you added to pause remote access and keep the pairing and local history. Wait for tasks to finish first, as restarting the Host can interrupt them. To close the desktop app’s LAN sign-in address, open Settings → Self-hosted sign-in address (自建登录地址) on the computer providing it. Turn off Allow LAN connections (允许局域网设备连接), save and restart. This affects all devices using that address. [Disconnection and unpairing in Chinese](docs/SERVER-MANAGEMENT.md#断开停止共享与解除配对)

In RC.27, the corresponding options are Add this computer (添加这台电脑) and Use other computers (使用其他电脑).

Each computer tries a direct WebRTC connection and can fall back to a relay. Computer details show the current route. Older Relay versions may allow only one connection at a time. [Switching and connection details in Chinese](docs/SERVER-MANAGEMENT.md#同时连接多台电脑)

## Supported tools

Available actions depend on the tool version, sign-in status and permissions on the original computer.

- **Codex** needs a working Codex App Server, an available model and access to the workspace. Start or resume sessions, review history and follow progress.
- **Claude Code** requires a signed-in official CLI and a separate ACP adapter (`@agentclientprotocol/claude-agent-acp`) for new sessions and tool approvals.
- **DeepSeek Harness (DSH)** needs a local Harness runtime or an authorized plugin. Start or reopen sessions, send text and images, and read replies.

**Claude Desktop** support covers verified local Code projects only. Regular chats are excluded. Search for “Claude Desktop” (桌面端) to find a session. Access may be read-only without a compatible CLI. With text replies enabled, a compatible, signed-in CLI can continue an existing conversation without tools or attachments. Finish any active task and close the Code tab using that session first. Two-way continuation in the original Code window still needs testing. [Compatibility and testing limits in Chinese](docs/COMPATIBILITY.md#claude-的交还与恢复)

**Local and remote permissions.** In a local-only workspace with no saved preferences, XW Code tries to detect Claude Desktop Code projects and enable the local Codex terminal connection. To access Code projects from a phone, grant permission separately under Settings → My computers → Claude Desktop (Claude 桌面端) on the original computer. Configure Codex terminal access separately for LAN or remote pairings.

## Deploy the server with Docker Compose

The desktop app can provide a sign-in address. To run Web and Relay separately, create `xw-code-web/app/deploy/.env` with an account and a password of at least 12 characters. Both Compose configurations bind to `127.0.0.1` by default. Check `DSH_WEB_BIND` before upgrading an existing deployment.

This example assumes a trusted Tailscale network. Replace both IPs with the server’s actual Tailscale IPv4 address and restrict access to trusted devices. HTTP itself does not encrypt sign-in information.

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

Sign in at the configured address in a browser, then pair the computer running your tools with that address. For public access, use HTTPS and forward WebSocket connections. Keep the `server-data` volume when upgrading this two-container deployment. [Host pairing](xw-code-host/README.md) · [Deployment and troubleshooting in Chinese](xw-code-web/DEPLOYMENT.md)

## Project notes

XW Code uses the DSH Remote Host runtime, protocol and Relay. XW Code’s own code is MIT-licensed. [Upstream credits](docs/UPSTREAM.md) · [License](LICENSE) · [Contributing](CONTRIBUTING.md)

The [runtime review in Chinese](docs/RUNTIME-REVIEW.md) records fixes and validation for temporary processes, Windows runtime copies, history caching and dependency updates.

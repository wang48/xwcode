<img src="xw-code-web/app/public/favicon.svg" width="64" height="64" alt="">

# XW Code

[简体中文](README.md) · **English**

Pick up a DSH or Codex session on another computer from your phone or desktop browser. Sign in to your own server, choose a host, and open a session to read its history, follow its progress, or send the next message. The agent runs on the original computer with its project files, tools, and model settings.

**AI-assisted development.** We used Codex to help implement features, write tests, and prepare documentation. [Testing and release checks](docs/RELEASE-CHECKS.md)

| Where you work | What you can do |
| --- | --- |
| Windows or macOS desktop | Connect to an existing server, or run Web, Relay, and Host on one computer for your other devices to use. |
| Phone or desktop browser | Search workspaces and sessions, send text or images, and see replies, tool activity, and usage figures when the backend provides them. |
| Multiple computers | Authorize each Host on the same server and switch between them after signing in. |
| Native Codex and XW Code | On a Host with session sharing, continue the same conversation, see queued messages and steer the current turn. |

You can start and continue conversations with DSH and Codex. Hosts with the Claude ACP adapter and Claude input support also accept new chats and follow-up messages from the Web client. Other ACP agents support browsing sessions and reading their history. Install and authorize the agents you want to use on each host. [Backend compatibility](docs/COMPATIBILITY.md)

Desktop release candidate `v0.1.0-rc.4` offers a Windows x64 installer, a portable Windows app and separate disk images for Apple silicon and Intel Macs. Choose the file for your device. [GitHub release](https://github.com/wang48/xwcode/releases/tag/v0.1.0-rc.4)

## Install on Windows

For Windows x64, use `XW-Code-Setup-0.1.0-rc.4-x64.exe` to install the app or `XW-Code-0.1.0-rc.4-win-x64-portable.exe` to run it as a portable app. To verify a package, compare the output of PowerShell’s `Get-FileHash` with the entry in `SHA256SUMS.txt` for that build. On first launch, connect to an existing server or start local services and scan the QR code with your phone to open the Web client.

## Install on macOS

Check **About This Mac** in the Apple menu to identify your processor. Choose `XW-Code-0.1.0-rc.4-mac-arm64.dmg` for Apple silicon or `XW-Code-0.1.0-rc.4-mac-x64.dmg` for Intel. Open the DMG, drag `XW Code.app` into Applications and launch it from there.

The app has an ad hoc signature for integrity checks. This candidate has no Apple Developer ID signature or notarization, so Gatekeeper may block it. If macOS reports the file is damaged, compare the output of `shasum -a 256 filename.dmg` with the entry in the release’s `SHA256SUMS.txt`. If the values differ, download the DMG for your processor again.

In the desktop app, open **Settings → About → Check for updates** to look for a newer release and open its GitHub download page. Stable builds check stable releases. Release candidates also check newer candidates. The Web client shows its version under **About** in the account menu.

## Run from source

To preview the interface, install Node.js 22.18 or later and run these commands from the repository root. The local demo uses sample conversations and works at desktop and phone widths. [Open the local demo](http://127.0.0.1:5173/?mock=1)

```sh
cd xw-code-web/app
npm ci
npm run dev
```

To connect to sessions on your own computer, choose one of these setups.

- **Desktop app.** Build Web and Host, then launch the desktop app. To connect a phone, enable LAN access under **Settings → Local Service (本机服务)**. Open the address shown there on your phone and sign in. [Desktop build guide](xw-code-desktop/README.md) · [Services and cross-device sign-in](docs/SERVER-MANAGEMENT.md)
- **Self-hosted Web.** Run Web and Relay with Docker Compose. Start XW Code Host on the computer where the sessions live and authorize it with the same Relay. Use your own server account to pair devices and resume conversations. The original DSH Remote plugin can also connect to that Relay for the versions and features covered by the compatibility tests. [Container deployment](xw-code-web/DEPLOYMENT.md) · [Standalone Host](xw-code-host/README.md) · [Compatibility](docs/COMPATIBILITY.md)

## Relationship to DSH Remote

The DSH Remote plugin inspired XW Code, and XW Code reuses some of its code. The Host uses the plugin’s runtime to manage device identities and connect to the Relay. The Web client uses the upstream protocol and encrypted transport to communicate with the Host. Self-hosted deployments also use the upstream Relay service. This project maintains the XW Code interface, desktop integration, and session handoff logic. [Upstream plugin](https://github.com/liguobao/ds-harness-remote) · [Reused components and versions](docs/UPSTREAM.md)

## How does XW Code compare with T3 Code?

T3 Code is an independent open-source project. Both projects let you work with coding agents from another device. They focus on different workflows.

| What you want to do | Project focus |
| --- | --- |
| Check a DSH task running on your office computer from your phone, or continue a conversation you opened in native Codex | **XW Code** connects to an authorized host and opens the agent sessions already on it. It can also connect to a compatible DSH Remote server and plugin hosts. |
| Work on parallel tasks in one repository, review the changes from a turn, and then commit, push, or open a pull request | **T3 Code** brings agent conversations, Git worktrees, and code review into one workflow. It also supports connecting to remote environments. |

See T3 Code’s guides to [remote access](https://github.com/pingdotgg/t3code/blob/main/docs/user/remote-access.md) and [source control](https://github.com/pingdotgg/t3code/blob/main/docs/user/source-control.md).

## Screenshots

These screenshots show demo sessions.

![Reading a conversation on desktop](docs/screenshots/desktop-dark-chat.png)

<img src="docs/screenshots/mobile-dark-sessions.png" width="320" alt="Browsing the session list on a phone">

## Development and licensing

The Web client is in `xw-code-web/app/`, the Host is in `xw-code-host/`, and the desktop shell is in `xw-code-desktop/`. Existing deployments can keep their `DSH_*` environment variables and host pairings. [Architecture](docs/PRODUCT-ARCHITECTURE.md) · [Contributing and testing](CONTRIBUTING.md) · [Release checks](docs/RELEASE-CHECKS.md)

XW Code’s own code is licensed under MIT. Dependencies retain their respective licenses and copyright notices. Agent executables, the Claude ACP adapter, and the Anthropic SDK are distributed separately from the desktop app. [Project license](LICENSE) · [Third-party attribution](docs/UPSTREAM.md) · [Release license review](docs/LEGAL-REVIEW.md) · [Security policy](SECURITY.md)

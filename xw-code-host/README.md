# XW Code Host

Run the Host on the computer that owns the agent workspaces. It connects out to a self-hosted Relay and exposes authorized sessions to the XW Code web and desktop clients. Codex uses the locally installed App Server. With an authorized Claude CLI and a compatible ACP adapter, the Web client can create, read and continue Claude conversations on a Host that advertises Claude input. For DSH sessions, use a desktop installation that can load DeepSeek Harness, or pair the upstream DSH Remote plugin with the same Relay. [Compatibility](../docs/COMPATIBILITY.md)

On macOS and Windows the desktop app can also authorize its embedded Host to list verified local Claude Desktop Code sessions. It matches `cliSessionId` to the original project and transcript. Reading history requires no adapter. A compatible signed-in CLI can resume existing sessions for text only. Creating sessions or using tools requires ACP. [Access and handoff](../docs/COMPATIBILITY.md#claude-的交还与恢复)

## Choose how to join

Deploy Web and Relay once. Use the same origin and account on every computer. Public access requires HTTPS. Use HTTP only for loopback or an IP on a trusted private network, including a verified tailnet. Keep credentials out of the URL.

- On the computer you want to access, choose Allow other devices to access this computer → Share via an existing account (允许其他设备访问这台电脑 → 通过已有账号共享) in the desktop app. Sign in, review the computer name, address and account, then confirm Allow remote access to this computer (允许远程访问这台电脑). If already signed in, open Settings → My computers (我的电脑) → Allow other devices to access this computer. Wait for the computer to come online. Each enrollment has a distinct Host identity protected by the system key store. The desktop uses the client's short-lived device authorization and starts the Host independently of the local Web and Relay services.

The bundled desktop renderer can also use a local IPC peer on that same runtime. This path requires the desktop process channel. It has no public listener and never grants a remote account additional Claude privileges. When the pairing is paused, the desktop can run the Host in local-only mode without a server identity or registration.
- For a standalone Node Host, follow the build instructions below. Keep its data directory private and separate from the desktop's encrypted identities. Remove the account password from the launch environment after initial authorization. The saved device credentials are sufficient for normal restarts.

Each Host connects outbound. Desktop Hosts can use the bundled Electron browser engine for WebRTC. A standalone Host probes the local runtime for a compatible RTC provider and advertises only Relay if none loads. Set `DSH_HOST_FORCE_RELAY=1` to force Relay. The standalone package does not include a fixed `werift` build. [Network setup](../xw-code-web/DEPLOYMENT.md)

## Build and connect

Use Node.js 22.18 or newer. Run these commands from this directory. Build from a full checkout with the sibling `xw-code-web/app/src/vendor` sources and `xw-code-desktop/src/claude-native-session.cjs` available.

```sh
npm ci
npm run sync-plugin-runtime
npm run check
npm test
npm run build:standalone
```

Set `DSH_SERVER_URL` to the Server URL used by the clients. The default is `http://localhost:8080` for a Relay on the same computer. On first use supply `DSH_SERVER_ACCOUNT` and `DSH_SERVER_PASSWORD` in the environment to authorize the Host. Then run:

```sh
npm run standalone
```

To add the same Host again after removing it from the server, stop its process, supply the account and password in the environment and run `npm run standalone -- --reauthorize`. This registers its existing device identity with fresh credentials.

The Host stores its device identity and authorization under `DSH_HOST_DATA_DIR` (default `~/.xw-code-host`; existing installations automatically reuse `~/.dsh-remote-host` if the new directory does not exist). Keep this directory across restarts, and give each computer its own identity. `DSH_HOST_NAME` overrides the displayed machine name. `DSH_HOST_CODEX_BINARY` selects a specific Codex executable when needed. Actual model calls require the agent's own local credentials.

## Inspect local agents

`npm run list` lists known agents. `npm run detect` checks installed commands. These commands and the optional `serve` loopback management API are separate from the remote Host process. Registry entries describe detection and installation support; the web client's conversation support depends on the backend.

```sh
node --disable-warning=ExperimentalWarning --experimental-transform-types src/cli.ts sessions codex --json
node --disable-warning=ExperimentalWarning --experimental-transform-types src/cli.ts claude-adapter --dry-run
```

Session inspection closes its temporary Codex or ACP process after reading the catalog. If that process ignores the initial termination signal, it is forcibly stopped after two seconds. Existing shared Agent processes keep their normal lifecycle.

The CLI supports `install <id> [--upgrade] [--dry-run] [--yes]`. An actual install requires explicit confirmation. `serve` exposes a loopback API for detection, install/upgrade and local session inspection. Authenticated routes use the local token created by the management API. Keep this token private.

Access diagnostics and management directly at `http://127.0.0.1:<port>` or `http://localhost:<port>` using the actual listener port. Both interfaces accept local tools and same-origin browser requests. Do not expose them through a reverse proxy. Local processes can still reach diagnostics. Check the local application when a diagnostic reports a generic failure.

## Runtime and licenses

`sync-plugin-runtime` fetches the pinned MIT package from npm, checks the tarball and extracts the runtime. The Host build bundles the required components. Agent executables, the Claude adapter and the Anthropic SDK are installed on the user's machine separately. [Runtime sources](vendor/README.md) · [Third-party notices](THIRD-PARTY-NOTICES.md)

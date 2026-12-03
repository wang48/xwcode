# XW Code Host

Run the Host on the computer that owns the agent workspaces. It connects out to a self-hosted Relay and exposes authorized sessions to the XW Code web and desktop clients. Codex uses the locally installed App Server. With an authorized Claude CLI and a compatible ACP adapter, the Web client can create, read and continue Claude conversations on a Host that advertises Claude input. For DSH sessions, use a desktop installation that can load DeepSeek Harness, or pair the upstream DSH Remote plugin with the same Relay. [Compatibility](../docs/COMPATIBILITY.md)

## Build and connect

Use Node.js 22.18 or newer. Run these commands from this directory. The sibling `xw-code-web/app/src/vendor` directory is part of the build inputs.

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

The CLI supports `install <id> [--upgrade] [--dry-run] [--yes]`. An actual install requires explicit confirmation. `serve` exposes a loopback API for detection, install/upgrade and local session inspection. Authenticated routes use the local token created by the management API. Keep this token private.

## Runtime and licenses

`sync-plugin-runtime` fetches the pinned MIT package from npm, checks the tarball and extracts the runtime. The Host build bundles the required components. Agent executables, the Claude adapter and the Anthropic SDK are installed on the user's machine separately. [Runtime sources](vendor/README.md) · [Third-party notices](THIRD-PARTY-NOTICES.md)

# Vendored DSH Remote client libraries

The client stack was imported from liguobao/ds-harness-remote under MIT. The import record identifies root package 0.6.4 and shared packages 0.5.21. This repository maintains local changes in client-core and the transport layer. See the [source and license record](../../../../docs/UPSTREAM.md) and the [upstream MIT license](../../THIRD-PARTY-LICENSES/ds-harness-remote-MIT.txt).

| Directory | Upstream directory | Role |
| --- | --- | --- |
| `crypto/` | `packages/crypto/src` | Key exchange, Noise IK and encryption helpers |
| `protocol/` | `packages/protocol/src` | Wire types, validation and message codecs |
| `webrtc/` | `packages/webrtc/src` | Relay and WebRTC transport implementations |
| `client-core/` | `packages/client-core/src` | RPC correlation and Harness, Codex and ACP clients |

Vite and TypeScript resolve imports from `@dsh-remote/*` to these directories. The standalone Host also consumes this source during bundling. The [import manifest](../../../../docs/upstream-files.sha256.json) records historical file hashes. Preserve the upstream license, identify the upstream revision and document local changes when refreshing these libraries.

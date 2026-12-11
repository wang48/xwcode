# Third-party notices — XW Code Desktop

## Remote components

XW Code uses the Relay Server and Host plugin runtime from liguobao/ds-harness-remote under MIT. The Web client and Host build also use that project's protocol, crypto, transport and client-core packages. Local adaptations are maintained in this repository. Original attribution: Copyright (c) 2026 DSH Remote contributors. [Upstream project](https://github.com/liguobao/ds-harness-remote)

The source distribution contains the [upstream license](../xw-code-host/vendor/ds-harness-remote/LICENSE) and component notices for the [Web client](../xw-code-web/app/THIRD-PARTY-NOTICES.md) and [Host](../xw-code-host/THIRD-PARTY-NOTICES.md). Desktop distributions include `licenses/LICENSE` and `licenses/ds-harness-remote-LICENSE` under `resources/` on Windows and `Contents/Resources/` on macOS. XW Code supplies its own Web interface for the Relay API.

## Desktop and Web dependencies

- Electron is distributed under MIT and bundles Chromium and other libraries with their own licenses. `LICENSE.electron.txt` and `LICENSES.chromium.html` ship beside the executable on Windows and under `Contents/Resources/` on macOS.
- Electron 43.8.13 ships a shared FFmpeg library under LGPL-2.1-or-later. Download the corresponding source, Electron patches, release build settings and build instructions from the same release as the desktop binaries. [FFmpeg source for v0.1.0-rc.11](https://github.com/wang48/xwcode/releases/download/v0.1.0-rc.11/FFmpeg-source-electron-43.8.13.tar.gz) · [Chromium FFmpeg revision](https://chromium.googlesource.com/chromium/third_party/ffmpeg/+/ad41607c61898cf7150e0fb20fe4bbabd44922a3/)
- jsQR (QR decoding) uses Apache-2.0. The `qrcode` package uses MIT. The texts from installed production dependencies are included in `resources/desktop-dependencies-LICENSES.txt` inside the desktop runtime resources.
- The Windows taskbar badge uses Koffi and its native Windows binary under the MIT license. The desktop dependency notices include the license text.
- React, React DOM and the project build tools Vite and electron-builder use MIT. The Web, Host and Relay each pull in further dependencies whose licenses still apply.

## External agent software

The application invokes user-installed DeepSeek Harness, Codex CLI and compatible ACP adapters. Model accounts and permissions are managed by the corresponding agent. Claude Code, the Claude ACP adapter and the Anthropic SDK are installed separately. Their terms apply to the user's installations.

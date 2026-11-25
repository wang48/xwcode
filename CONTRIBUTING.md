# 参与 XW Code

使用 Node.js 22.18+、npm 和仓库中的 lockfile。三个组件分别安装依赖。首次开发桌面版请按[桌面构建步骤](xw-code-desktop/README.md)准备 Web、Host 和内嵌 Relay。仅修改界面时，Web 的 `?mock=1` 演示模式即可离线运行。

## 提交前测试

| 修改范围 | 从对应目录运行 |
| --- | --- |
| Web，`xw-code-web/app` | `npm ci`、`npm run check`、`npm test`、`npm run build` |
| Host，`xw-code-host` | `npm ci`、`npm run sync-plugin-runtime`、`npm run check`、`npm test`、`npm run build:standalone` |
| Windows 桌面，`xw-code-desktop` | 准备好 Web 和 Host 产物，执行 `npm ci`、`npm test`、`npm run prepare`、`npm run verify` |
| 用户可见的变化 | 用合成数据回归桌面、窄屏和深浅色，附复现步骤及截图 |

浏览器端到端检查在 `xw-code-web/` 运行。先构建 `app/`，再在父目录执行 `npm ci`、`npm run verify`。浏览器测试环境的设置见[CI 配置](.github/workflows/ci.yml)。依赖或协议变更请更新版本、许可和相应回归测试。[上游说明](docs/UPSTREAM.md)

## 提交与报告

- 源码改动、回归测试和用户说明请尽量放在同一项变更中。提交前在仓库根目录运行 `git diff --check`，并检查未跟踪文件。
- 本机账号、密码、令牌、真实会话、设备身份、日志以及生成的安装包均需留在本地。使用合成数据制作公开截图。
- 普通问题请提供操作系统、Node/Agent 版本、复现步骤和脱敏错误信息。安全问题按[安全政策](SECURITY.md)私下报告。

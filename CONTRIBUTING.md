# 参与 XW Code

使用 Node.js 22.18+、npm 和仓库中的 lockfile。桌面打包建议使用 Node.js 22 最新补丁版（至少 22.22.2）或 24.15 以上的 24.x 版本。三个组件分别安装依赖。首次开发桌面版请按[桌面构建步骤](xw-code-desktop/README.md)准备 Web、Host 和内嵌 Relay。仅修改界面时，Web 的 `?mock=1` 演示模式即可离线运行。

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

## 回归清单

[项目规则](AGENTS.md) 汇总历史故障形成的约定。[回归清单](docs/REGRESSIONS.md) 按问题组织验收条件，[源数据](docs/regressions.json) 记录提交号和可搜索的具体测试。使用完整仓库、已安装的各组件依赖及 Node.js 22.18+，在根目录运行以下命令。

| 命令 | 覆盖范围 |
| --- | --- |
| `node scripts/regressions.mjs` | 检查条目、测试文件、唯一断言和文档同步。各组件的 `npm test`、桌面和 Web 的 `npm run verify` 会先执行这一步，再运行各自套件。 |
| `node scripts/regressions.mjs --history` | 另行检查每个提交号可从当前 HEAD 唯一追溯。需要完整 Git 历史，CI 在首次检出时执行。 |
| `node scripts/regressions.mjs --unit` | 运行 Web 与 Host 类型检查、Web 基础检查和三个组件的单元测试。 |
| `node scripts/regressions.mjs --run` | 包含上项，接着构建 Web 和 Host、准备桌面资源、执行浏览器、移动视口、PWA、双 Host 和分发审计。Windows 还会实际启动 Electron 验证工作区。任一步失败即返回非零。 |

完整运行需要本机 Chrome、OpenSSL、Host 运行时和准备好的 Relay。首次准备请参考[桌面构建](xw-code-desktop/README.md)。可用 `CHROME_PATH` 指定 Chrome。双 Host 默认在同版本上模拟服务替换，新旧版本组合、上游插件和容器分别由 [CI](.github/workflows/ci.yml) 验证。打包版按 [Windows 验证](docs/DESKTOP-VERIFICATION.md) 指定可执行文件。安装卸载、macOS、iOS、真实账号和实际模型交互需另行验收。报告中区分索引校验、用例实际执行和手工结果。

### 每次修复

在 `docs/regressions.json` 更新已有问题或追加一条记录。使用稳定的英文短 ID，填写 `problem`、`expected` 和 `checks`。每个检查写成 `仓库相对路径#用例标题或唯一断言`，在文件中只能匹配一次。将新用例接入对应的测试命令。必要时添加 `manual`，写清设备、操作和可观察结果。已有提交填入 `history`。同一次修复尚无提交号时写 `"history": []` 并用 `baseline` 指明对照提交，后续可补上修复提交。执行 `node scripts/regressions.mjs --write` 生成说明，再运行对应场景及上述回归套件。

单独复现浏览器场景时，在 `xw-code-web` 下执行 `node scripts/e2e-session-folds.mjs --match "paired computer"`。可用多个子串选取一组用例，如 `--match "Clarity /" "Archives /" "Access UI /"`。任一子串没有匹配项会报错。部分用例沿用同一个页面前面的操作，可通过 `npm run verify` 复核完整流程。

在仓库根目录执行 `node xw-code-desktop/verify/computer-settings.mjs` 可用模拟桌面接口检查设备、邀请、设置、维护与更新页面，需要 Web 浏览器测试依赖和 Chrome。构建 Web 后，在 `xw-code-desktop` 目录执行 `node_modules/.bin/electron verify/local-ipc-renderer.cjs` 可用隔离窗口检查本机直连及 Windows 菜单。两项均无需真实账号或共享设备。

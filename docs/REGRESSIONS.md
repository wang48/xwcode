# XW Code 回归清单

本页由 [regressions.json](regressions.json) 生成。每项包含用户遇到的问题、预期行为、测试和历史依据。带“对照”的提交表示修复前的基线。早期 RC.2–7 的记录来自最早导入的代码快照。

按 [测试说明](../CONTRIBUTING.md#回归清单) 执行测试。链接用于定位断言，不能证明测试通过。安装、系统权限、真机和实际 Agent 交互需在相应环境单独验收。

## native-input

同一 Codex 会话在桌面和手机同时输入时，第二次提交可能重开线程、重复发送或误停别人的任务。

**验收**　两端共用原线程。控制权交接后只有当前持有人可以引导正在运行的轮次，停止操作保留未发送草稿。

**复测**　用测试账号打开同一线程。从终端开始一轮，手机接管并补充一条指令，桌面停止任务。确认原线程只有一条补充消息，手机草稿仍在。

[0740308](https://github.com/wang48/xwcode/commit/0740308) · [write-control.test.ts](../xw-code-host/test/write-control.test.ts) · [shared-codex.mjs](../xw-code-desktop/verify/shared-codex.mjs)

## native-queue

独立 Codex 窗口正在写入会话时，手机排队的文字和图片可能发到分支，或在重连后重复入队。

**验收**　核对已授权的线程、原生写入者和队列能力。沿用提交编号重试，消息仅在原线程执行一次。

[0740308](https://github.com/wang48/xwcode/commit/0740308)、[60cb1f8](https://github.com/wang48/xwcode/commit/60cb1f8) · [write-control.test.ts](../xw-code-host/test/write-control.test.ts) · [external-queue.mjs](../xw-code-desktop/verify/external-queue.mjs) · [chat-composer.mjs](../xw-code-desktop/verify/chat-composer.mjs)

## quota-failure

Codex 额度耗尽后，页面可能保持运行状态，重开会话时丢失失败原因或重复提示。

**验收**　实时消息和分页历史都保留一条脱敏的额度提示，停止按钮回到发送状态。

[0740308](https://github.com/wang48/xwcode/commit/0740308)、[8538d20](https://github.com/wang48/xwcode/commit/8538d20) · [usage-limit.test.ts](../xw-code-host/test/usage-limit.test.ts) · [smoke-lib.mjs](../xw-code-web/app/scripts/smoke-lib.mjs) · [e2e-session-folds.mjs](../xw-code-web/scripts/e2e-session-folds.mjs)

## archive-restore

同名归档会话不易区分，恢复时可能选错项目或操作越权会话。

**验收**　手机和桌面能按标题、目录或会话编号检索并恢复指定项。恢复前核对授权目录和归档编号，运行中的会话不能被强制归档。归档、恢复时侧栏、首页和搜索立即一致，成功可撤销，失败回滚并保留草稿。退出后忽略旧回执。

[0740308](https://github.com/wang48/xwcode/commit/0740308) · [e2e-session-folds.mjs](../xw-code-web/scripts/e2e-session-folds.mjs) · [write-control.test.ts](../xw-code-host/test/write-control.test.ts)

## project-create

相同目录或相同工作区编号下的不同来源可能混在一起，创建空白对话也可能改变项目排序。

**验收**　在项目行新建时保留指定来源和工作目录。空白对话留在原位置，首次真实对话后再按活动排序。新建窗口显示目标电脑、来源和目录，按来源分别保留选择。切换到不同路径或原目录编号被复用时，须重新选择。

[0740308](https://github.com/wang48/xwcode/commit/0740308)、[60cb1f8](https://github.com/wang48/xwcode/commit/60cb1f8) · [e2e-session-folds.mjs](../xw-code-web/scripts/e2e-session-folds.mjs) · [smoke-lib.mjs](../xw-code-web/app/scripts/smoke-lib.mjs)

## source-folds

切换会话或重新加载后，来源顺序、同名项目的折叠状态和当前选中会话可能互相覆盖。

**验收**　各来源和项目单独保存折叠状态。调整顺序后刷新，手机抽屉和列表保持一致，桌面仍选中原会话。

[0740308](https://github.com/wang48/xwcode/commit/0740308) · [e2e-session-folds.mjs](../xw-code-web/scripts/e2e-session-folds.mjs)

## offline-draft

断线、切换登录地址或关闭设置时，用户还没发出的文字和图片可能被清空。

**验收**　断线时仍能编辑草稿，恢复后须手动发送。取消切换服务或退出时保留所有草稿，包括正在读取的图片。

[0740308](https://github.com/wang48/xwcode/commit/0740308)、[60cb1f8](https://github.com/wang48/xwcode/commit/60cb1f8) · [e2e-session-folds.mjs](../xw-code-web/scripts/e2e-session-folds.mjs) · [smoke-lib.mjs](../xw-code-web/app/scripts/smoke-lib.mjs) · [desktop-workspace.test.cjs](../xw-code-desktop/verify/desktop-workspace.test.cjs)

## mobile-reading

窄屏上的中文 Markdown、宽表格、长代码和附件可能撑开聊天区，引用内容会显示不完整。

**验收**　保留中文段落和附件的可读宽度，长代码或表格在内容区内独立滚动，链接和图片仍可使用。

**复测**　在窄屏触摸设备打开含中文加粗、超宽表格和代码块的回复，左右滑动表格和代码块，再向上滚动正文，检查页面无整体横向溢出。

[0740308](https://github.com/wang48/xwcode/commit/0740308)、[efddf40](https://github.com/wang48/xwcode/commit/efddf40) · [e2e-session-folds.mjs](../xw-code-web/scripts/e2e-session-folds.mjs) · [markdown.test.mjs](../xw-code-web/app/scripts/markdown.test.mjs)

## host-identity

更改本机登录邮箱可能丢失已配对的设备，移除离线设备后旧凭据也可能继续使用。

**验收**　修改邮箱保持设备身份和撤销状态。只有所属账号能移除离线设备，旧令牌失效，重新配对仍可用。

[0740308](https://github.com/wang48/xwcode/commit/0740308) · [host-directory-relay.test.cjs](../xw-code-desktop/verify/host-directory-relay.test.cjs) · [client-connections.test.cjs](../xw-code-desktop/verify/client-connections.test.cjs)

## lan-origins

多网卡监听时，错误地址可能无法建立 WebSocket，或把账号密码发送给未经信任的 HTTP 服务。

**验收**　核对请求来源和实际网卡。支持可信内网地址登录和建立连接，拒绝公网明文登录、带凭据的地址和跨来源冒用。

[0740308](https://github.com/wang48/xwcode/commit/0740308)、[e203bf0](https://github.com/wang48/xwcode/commit/e203bf0) · [web-origins.test.cjs](../xw-code-desktop/verify/web-origins.test.cjs) · [host-transport.test.mjs](../xw-code-web/app/scripts/host-transport.test.mjs) · [desktop-workspace.test.cjs](../xw-code-desktop/verify/desktop-workspace.test.cjs)

## first-connection

第一次从网页连接另一台服务器时，输入凭据的页面可能不属于目标服务，设备上线后也不易找到。

**验收**　先进入目标服务器的登录页面，再输入账号密码。登录后能发现新接入的主机。普通登录不会自动共享本机。

[0740308](https://github.com/wang48/xwcode/commit/0740308)、[7fbe26b](https://github.com/wang48/xwcode/commit/7fbe26b)、[e203bf0](https://github.com/wang48/xwcode/commit/e203bf0) · [e2e-session-folds.mjs](../xw-code-web/scripts/e2e-session-folds.mjs) · [desktop-workspace.test.cjs](../xw-code-desktop/verify/desktop-workspace.test.cjs)

## profile-isolation

便携版或旧安装升级后可能切换到空的数据目录，同时运行预览版还可能争用日常版端口和登录状态。

**验收**　日常版沿用原登录和主机目录。首次直接自建登录地址默认端口为 6651，预览版使用独立目录、实例锁和端口 24872。已保存的地址与端口优先，包括旧版的 8080。

**复测**　在隔离的测试账号先安装日常版并配对，再启动预览版。确认两边能同时使用各自端口，更新日常版后原配对仍在。

[0740308](https://github.com/wang48/xwcode/commit/0740308)、[8f71f5e](https://github.com/wang48/xwcode/commit/8f71f5e) · [profile.test.cjs](../xw-code-desktop/verify/profile.test.cjs) · [instance-services.test.cjs](../xw-code-desktop/verify/instance-services.test.cjs) · [run-verify.mjs](../xw-code-desktop/verify/run-verify.mjs)

## release-discovery

发布接口限流、分页失败或版本顺序不一致，可能误报已是最新版，或把稳定版用户引向候选版本。

**验收**　候选版按版本顺序寻找新发布并可升级到正式版。稳定版过滤预发布版本，部分查询失败时保留可信结果，无法确认时显示错误。

[0740308](https://github.com/wang48/xwcode/commit/0740308)、[d5cbdd7](https://github.com/wang48/xwcode/commit/d5cbdd7) · [release-updates.test.cjs](../xw-code-desktop/verify/release-updates.test.cjs)

## pwa-notification

应用不在前台时可能收不到审批和完成通知，点击提醒后也可能打开错误会话。

**验收**　只向已订阅设备投递必要元数据。点击后优先唤起能确认接收的窗口，冷启动也能进入对应设备、主机和会话。

**复测**　在已安装的 HTTPS 主屏应用中启用通知，用测试任务分别触发审批和完成提醒。切到后台和完全关闭应用各试一次，核对进入的会话和通知正文。

[0740308](https://github.com/wang48/xwcode/commit/0740308)、[575a2a6](https://github.com/wang48/xwcode/commit/575a2a6) · [task-push.test.ts](../xw-code-host/test/task-push.test.ts) · [pwa-push-relay.test.cjs](../xw-code-desktop/verify/pwa-push-relay.test.cjs) · [e2e-pwa-shell.mjs](../xw-code-web/scripts/e2e-pwa-shell.mjs) · [pwa-conversation.mjs](../xw-code-web/scripts/pwa-conversation.mjs)

## pwa-install

安装提示在移动端遮挡登录，已安装的主屏应用或原生壳可能反复展示安装入口。

**验收**　在普通浏览器展示适用的安装方式，关闭提示后刷新仍保持关闭。主屏应用与原生壳隐藏浏览器安装按钮。

**复测**　用 iPhone Safari 查看分享菜单中的添加到主屏幕指引，再从图标启动。确认能正常登录且安装提示不再出现。

[0740308](https://github.com/wang48/xwcode/commit/0740308)、[f3180d8](https://github.com/wang48/xwcode/commit/f3180d8)、[43cb348](https://github.com/wang48/xwcode/commit/43cb348) · [e2e-pwa-shell.mjs](../xw-code-web/scripts/e2e-pwa-shell.mjs)

## pwa-cache

局域网连接挂起、网关重启或缓存读取失败，会导致已安装的网页无法启动；版本切换还可能让旧窗口丢失脚本。

**验收**　服务暂停时可打开已缓存的界面，缓存不可读但网络可用时仍能加载资源。更新期间保留旧窗口依赖，不缓存登录参数或接口数据。启动脚本受内容安全策略约束，主题、工作区和离线服务仍可正常加载。

[0740308](https://github.com/wang48/xwcode/commit/0740308)、[575a2a6](https://github.com/wang48/xwcode/commit/575a2a6)、[5e1fa88](https://github.com/wang48/xwcode/commit/5e1fa88)、[0545915](https://github.com/wang48/xwcode/commit/0545915) · [e2e-pwa-shell.mjs](../xw-code-web/scripts/e2e-pwa-shell.mjs)

## session-usage

用户容易把会话 Token 和缓存命中率误认成账号额度，手机上用量明细也会挤占输入空间。

**验收**　手机最新回复旁仅保留一个会话用量入口。会话统计读取当前消息，账号额度独立显示套餐与周期。

[609d1b9](https://github.com/wang48/xwcode/commit/609d1b9)、[65b8b03](https://github.com/wang48/xwcode/commit/65b8b03) · [e2e-session-folds.mjs](../xw-code-web/scripts/e2e-session-folds.mjs) · [smoke-lib.mjs](../xw-code-web/app/scripts/smoke-lib.mjs)

## ios-keyboard

iPhone 软键盘弹出、切换中文候选或立即重新聚焦时，聊天区可能黑屏、跳动或遮住最新回复。

**验收**　输入框和最新回复保持在可视区域，键盘收起后聊天和菜单恢复高度，用户已有的阅读位置不被打乱。

**复测**　分别在 Safari 主屏模式和 iOS 应用中使用系统拼音键盘。输入多行文字，切换候选，收起后立刻重新聚焦，再横竖屏切换，检查草稿、滚动位置和发送按钮。

[ff34c3b](https://github.com/wang48/xwcode/commit/ff34c3b)、[13f3df8](https://github.com/wang48/xwcode/commit/13f3df8)、[44e126a](https://github.com/wang48/xwcode/commit/44e126a)、[43cb348](https://github.com/wang48/xwcode/commit/43cb348) · [e2e-session-folds.mjs](../xw-code-web/scripts/e2e-session-folds.mjs)

## catalog-preview

手机进入长会话后要等待整份历史，后台预读还会挤占用户主动打开会话的读取。

**验收**　后台只读取授权范围内的有限预览。点击时可先显示近期文字，再合并完整历史。后台预览不能触发工具或覆盖前台新内容。

[6d544eb](https://github.com/wang48/xwcode/commit/6d544eb)、[a84c535](https://github.com/wang48/xwcode/commit/a84c535)、[1964b28](https://github.com/wang48/xwcode/commit/1964b28) · [codex-history.test.ts](../xw-code-host/test/codex-history.test.ts) · [harness-history-preview.test.ts](../xw-code-host/test/harness-history-preview.test.ts) · [e2e-session-folds.mjs](../xw-code-web/scripts/e2e-session-folds.mjs) · [smoke-lib.mjs](../xw-code-web/app/scripts/smoke-lib.mjs)

## native-catalog

在原生窗口新建、改名或完成任务后，空闲的 XW 侧栏仍显示旧标题和旧状态。

**验收**　合并来自原生会话的变更通知。未打开的 DSH 会话只读取授权标题元数据，迟到的列表不能覆盖新名称，当前选中项和草稿不变。

[6d544eb](https://github.com/wang48/xwcode/commit/6d544eb)、[a84c535](https://github.com/wang48/xwcode/commit/a84c535)、[180860e](https://github.com/wang48/xwcode/commit/180860e)、[7772884](https://github.com/wang48/xwcode/commit/7772884) · [catalog-changes.test.ts](../xw-code-host/test/catalog-changes.test.ts) · [external-catalog.mjs](../xw-code-desktop/verify/external-catalog.mjs) · [e2e-selfhost-upgrade.mjs](../xw-code-web/scripts/e2e-selfhost-upgrade.mjs)

## codex-goals

Codex 目标跨轮次执行时可能丢失输入控制权、收不到审批，或把目标草稿作为普通消息再次发送。

**验收**　目标命令作用于原线程并服从当前写入权限。接管和重连后继续路由后续轮次的审批，输入菜单保留已有目标草稿。

[0af2ee3](https://github.com/wang48/xwcode/commit/0af2ee3)、[8538d20](https://github.com/wang48/xwcode/commit/8538d20) · [write-control.test.ts](../xw-code-host/test/write-control.test.ts) · [smoke-lib.mjs](../xw-code-web/app/scripts/smoke-lib.mjs) · [e2e-session-folds.mjs](../xw-code-web/scripts/e2e-session-folds.mjs)

## login-dismiss

桌面登录连接失败时，弹窗可能提前消失，关闭弹窗后无法回到原工作区。

**验收**　连接失败时在原弹窗给出提示，用户关闭后返回工作区，仍可重新打开连接入口。

[4bbb920](https://github.com/wang48/xwcode/commit/4bbb920)、[f0dfaaf](https://github.com/wang48/xwcode/commit/f0dfaaf) · [run-verify.mjs](../xw-code-desktop/verify/run-verify.mjs)

## saved-login

登录地址、账号候选和已填密码可能沿用到另一台服务器；关闭候选列表也可能误关整个登录框。

**验收**　按服务器保存邮箱提示，不保存带密码或查询参数的地址。切换账号或服务器清理原密码，关闭候选后还可继续编辑。

**复测**　在测试服务 A 填写账号和密码，展开候选后按 Esc。确认登录框保留，再切换到测试服务 B，检查密码已清空且只提供 B 的邮箱。

[7fbe26b](https://github.com/wang48/xwcode/commit/7fbe26b)、[bde0d79](https://github.com/wang48/xwcode/commit/bde0d79) · [smoke-lib.mjs](../xw-code-web/app/scripts/smoke-lib.mjs) · [e2e-session-folds.mjs](../xw-code-web/scripts/e2e-session-folds.mjs) · [server-endpoints.test.cjs](../xw-code-desktop/verify/server-endpoints.test.cjs)

## camera-retry

扫码遇到权限拒绝、摄像头不可用或播放失败时，用户难以判断如何重试。取消后的异步回执也可能重新占用摄像头。

**验收**　区分请求中、扫描中和拒绝状态，提供重试与选择图片的提示。停止或切换图片后释放视频轨道，忽略迟到的授权和播放结果。桌面端仅在当前配对设置页允许申请摄像头视频，离开后拒绝新请求，不开放麦克风。

对照 [f1879c8](https://github.com/wang48/xwcode/commit/f1879c8) · [pairing.test.cjs](../xw-code-desktop/verify/pairing.test.cjs) · [renderer-permissions.test.cjs](../xw-code-desktop/verify/renderer-permissions.test.cjs) · [renderer-permissions.cjs](../xw-code-desktop/verify/renderer-permissions.cjs)

## mobile-connect

手机连接失败时可能保存错误地址或泄露配对参数。修改地址后重试还可能继续使用旧配对链接。iPhone 中同服务的新窗口链接可能替换当前聊天并丢失草稿。Android 网页进程退出时可能崩溃，页面销毁后也可能残留文件选择回调。

**验收**　成功前保留原服务器。原样重试沿用原请求，编辑后只提交新地址。公网拒绝 HTTP，可信内网确认仅对当前地址生效。离线地址选择页只执行构建时固定摘要的脚本，禁止页面直接发起网络连接。iPhone 的新窗口会话链接交系统浏览器，打开失败保留当前聊天，迟到回调不得影响已经替换的页面。Android 网页进程退出后释放旧页面和回调，返回连接页并保留重试目标；Activity 销毁时释放 WebView。

**复测**　在 iOS 和 Android 上先保存有效服务，再输入返回 503 的测试配对地址。原样重试后修改为另一地址，检查错误页没有配对密钥，重新启动仍能回到此前可用服务。按 xw-code-ios/Tests/README.md 运行隔离 WKWebView 测试。在 Android API 26+ 的测试设备上终止 WebView 渲染进程，确认返回连接页、能重试且不自动发送；在文件选择器打开时切换或关闭 App，确认旧回调不影响新页面。此过程中的内存草稿可能被系统清除。

[9bd1fd3](https://github.com/wang48/xwcode/commit/9bd1fd3)、[43cb348](https://github.com/wang48/xwcode/commit/43cb348)、[db5bf67](https://github.com/wang48/xwcode/commit/db5bf67) · [mobile-native.mjs](../xw-code-web/scripts/mobile-native.mjs) · [BrowserNavigation.swift](../xw-code-ios/Tests/BrowserNavigation.swift)

## mobile-permissions

切换 Codex 会话或等待主机回复时，权限菜单可能显示上一条会话的选中项，给用户错误的权限预期。

**验收**　权限标签和菜单勾选以当前会话经主机确认的状态为准。重新载入时尊重已更新的原生沙箱设置。

[0af2ee3](https://github.com/wang48/xwcode/commit/0af2ee3)、[8b74717](https://github.com/wang48/xwcode/commit/8b74717) · [e2e-session-folds.mjs](../xw-code-web/scripts/e2e-session-folds.mjs) · [smoke-lib.mjs](../xw-code-web/app/scripts/smoke-lib.mjs) · [codex-history.test.ts](../xw-code-host/test/codex-history.test.ts)

## offline-update

网络中断或重启后，用户可能找不到已下载的安装包，也可能在没有确认时被要求中断工作。

**验收**　只在用户点击或明确开启自动下载后获取匹配的安装包。准备就绪后才询问是否重启，取消后离线仍可再次确认。

[d5cbdd7](https://github.com/wang48/xwcode/commit/d5cbdd7)、[aeebc19](https://github.com/wang48/xwcode/commit/aeebc19)、[84083ac](https://github.com/wang48/xwcode/commit/84083ac)、[f8b6063](https://github.com/wang48/xwcode/commit/f8b6063) · [desktop-updater.test.cjs](../xw-code-desktop/verify/desktop-updater.test.cjs) · [settings-updates.test.cjs](../xw-code-desktop/verify/settings-updates.test.cjs)

## update-integrity

下载中断后续传可能拼接错误的文件，已损坏的前缀、过期清单或截断内容也可能被当作完整安装包。

**验收**　只有匹配当前版本校验值的分片可以续传。下载后重新校验整包，缺失或重复的校验值、损坏或截断的文件均不能安装。

[d5cbdd7](https://github.com/wang48/xwcode/commit/d5cbdd7)、[1e7cd64](https://github.com/wang48/xwcode/commit/1e7cd64) · [desktop-updater.test.cjs](../xw-code-desktop/verify/desktop-updater.test.cjs)

## mac-upgrade

Mac 更新替换旧应用后，新包启动失败可能导致旧版也无法恢复。

**验收**　替换后核实启动目标，失败时恢复原应用。成功时沿用原数据目录。

**复测**　分别在 Intel 和 Apple 芯片测试机上，用独立配置从旧版更新。验证重启后的应用路径、版本和标记文件。再用测试脚本模拟新应用无法启动，确认旧版可用。

[ae3b11e](https://github.com/wang48/xwcode/commit/ae3b11e)、[9d548e2](https://github.com/wang48/xwcode/commit/9d548e2) · [macos-update.mjs](../xw-code-desktop/verify/macos-update.mjs)

## windows-upgrade

Windows 安装版与便携版采用不同的替换方式，旧进程未完成退出、管道断开或启动器更新失败可能让应用无法重新打开。

**验收**　更新器先验证包和安装类型，等待退出再替换。校验失败时，更新助手退出并释放文件和工作目录后返回错误。安装版正常重启，便携版启动失败时恢复旧启动器，用户数据目录保留。

**复测**　在两套独立 Windows 测试环境分别运行 Setup 和便携版升级。关闭原终端后检查新版本自动打开、设置页可见、登录信息保留且无旧进程残留。

[14153b1](https://github.com/wang48/xwcode/commit/14153b1)、[b67d42e](https://github.com/wang48/xwcode/commit/b67d42e)、[3ab0668](https://github.com/wang48/xwcode/commit/3ab0668)、[04ee905](https://github.com/wang48/xwcode/commit/04ee905) · [windows-update.test.cjs](../xw-code-desktop/verify/windows-update.test.cjs) · [windows-update-install.cjs](../xw-code-desktop/verify/windows-update-install.cjs)

## dsh-private-context

DSH 将系统提醒、运行时上下文或生成的文件说明混入用户消息，旧预览中还可能残留半截提示。

**验收**　实时、完整历史和旧预览都隐藏生成的上下文，保留用户实际问题、附件、引用示例和原回复。

[9b4fa6d](https://github.com/wang48/xwcode/commit/9b4fa6d)、[180860e](https://github.com/wang48/xwcode/commit/180860e) · [smoke-lib.mjs](../xw-code-web/app/scripts/smoke-lib.mjs) · [e2e-selfhost-upgrade.mjs](../xw-code-web/scripts/e2e-selfhost-upgrade.mjs)

## quota-refresh

切换电脑或从后台返回后，额度刷新可能显示另一台电脑的数据，重复请求或停留在旧余额。

**验收**　按连接和来源复用查询，合并重复刷新。窗口重新可见时补查，旧连接的排队结果不得写入新连接。

[b13f0e8](https://github.com/wang48/xwcode/commit/b13f0e8)、[f4891d7](https://github.com/wang48/xwcode/commit/f4891d7)、[af240c6](https://github.com/wang48/xwcode/commit/af240c6) · [smoke-lib.mjs](../xw-code-web/app/scripts/smoke-lib.mjs) · [e2e-session-folds.mjs](../xw-code-web/scripts/e2e-session-folds.mjs)

## codex-tier

在手机上切换 Codex 快速和标准服务时，可能误改模型或推理强度，恢复标准后仍沿用快速配置。

**验收**　独立更新服务档位，保留当前模型和推理强度。选回标准时清除旧档位，仅使用主机声明支持的功能。

[2d6cca6](https://github.com/wang48/xwcode/commit/2d6cca6)、[8ea975b](https://github.com/wang48/xwcode/commit/8ea975b) · [smoke-lib.mjs](../xw-code-web/app/scripts/smoke-lib.mjs) · [e2e-session-folds.mjs](../xw-code-web/scripts/e2e-session-folds.mjs)

## codex-questions

Codex 提问与普通聊天共用草稿，迟到的回答回执可能清空新回答或错误标记另一道题。

**验收**　单选、自填答案和中文候选互不干扰，按题目编号匹配回执。重连后只允许有权设备回答未完成的题目。

[0740308](https://github.com/wang48/xwcode/commit/0740308)、[ad082f1](https://github.com/wang48/xwcode/commit/ad082f1)、[60cb1f8](https://github.com/wang48/xwcode/commit/60cb1f8) · [e2e-session-folds.mjs](../xw-code-web/scripts/e2e-session-folds.mjs) · [write-control.test.ts](../xw-code-host/test/write-control.test.ts)

## catalog-scope

多台设备同时读取目录时重复查询，归档列表与活动列表可能混用目录；一个来源变慢会拖住其他来源。

**验收**　只合并同范围的正在进行的读取。不同来源独立加载，失败时保留最后一次有效快照，允许后续重试。

[1964b28](https://github.com/wang48/xwcode/commit/1964b28)、[7e29249](https://github.com/wang48/xwcode/commit/7e29249) · [codex-history.test.ts](../xw-code-host/test/codex-history.test.ts) · [e2e-session-folds.mjs](../xw-code-web/scripts/e2e-session-folds.mjs)

## host-restart

连续重试或切换服务器时，旧服务的迟到回调可能启动第二个 Host、覆盖新状态或清除无关错误。

**验收**　同一轮重试共享一次关闭和启动。原服务器的回调不能重启或清理新 Host，恢复成功仅清除本次失败。

[8e278ee](https://github.com/wang48/xwcode/commit/8e278ee)、[60cb1f8](https://github.com/wang48/xwcode/commit/60cb1f8) · [host-lifecycle.test.cjs](../xw-code-desktop/verify/host-lifecycle.test.cjs)

## selfhost-upgrade

自托管 Web 和中继重建后，原手机可能要求重新配对，已运行的主机断开或原会话丢失。

**验收**　重新创建服务后仍沿用原设备身份和公钥。升级 Web 与中继无需重启已配对的 Host，原浏览器可在同一会话继续收发。

**复测**　保留测试部署的数据卷，在手机发送一条消息后替换 Web 和中继，保持 Host 运行。用原浏览器再次发送，核对设备编号、会话编号和两条消息的顺序。

[0740308](https://github.com/wang48/xwcode/commit/0740308)、[180860e](https://github.com/wang48/xwcode/commit/180860e)、[5e1fa88](https://github.com/wang48/xwcode/commit/5e1fa88)、[84083ac](https://github.com/wang48/xwcode/commit/84083ac)、[e203bf0](https://github.com/wang48/xwcode/commit/e203bf0)、[1e9f4c4](https://github.com/wang48/xwcode/commit/1e9f4c4) · [e2e-compose.mjs](../xw-code-web/scripts/e2e-compose.mjs) · [e2e-selfhost-upgrade.mjs](../xw-code-web/scripts/e2e-selfhost-upgrade.mjs)

## web-compression

传输较大的前端脚本和样式时加载缓慢，压缩资源与未压缩版本不一致还会破坏离线更新。

**验收**　支持压缩的客户端收到 gzip 资源，解压后与构建文件逐字节一致。离线缓存只记录原始资源地址。

[5e1fa88](https://github.com/wang48/xwcode/commit/5e1fa88) · [e2e-pwa-shell.mjs](../xw-code-web/scripts/e2e-pwa-shell.mjs)

## history-scroll

打开长对话一次挂载过多内容，向上翻阅时可能重复添加历史批次，导致阅读位置跳动。

**验收**　优先显示最新问题与回复。向前加载时等待上一批渲染结束，保留阅读锚点，超长消息可按需完整展开。

**复测**　在手机上打开数百轮含长代码的会话，记住屏幕顶部的一句，快速向上滚动并等待新一批出现。确认可连续读到前文，没有重复段落或突然回到底部。

[ea41fed](https://github.com/wang48/xwcode/commit/ea41fed)、[efddf40](https://github.com/wang48/xwcode/commit/efddf40)、[4c4a4fb](https://github.com/wang48/xwcode/commit/4c4a4fb) · [e2e-session-folds.mjs](../xw-code-web/scripts/e2e-session-folds.mjs)

## runtime-discovery

从系统启动应用时缺少终端环境变量，可能找不到已安装的 Claude、Node 或 Codex，或误选不兼容的旧版本。

**验收**　优先使用有效的显式路径。Windows 和 macOS 按各自的安装布局发现可执行文件，避免使用不可信的相对路径和错误的命令入口。

[8362494](https://github.com/wang48/xwcode/commit/8362494)、[7bc5b74](https://github.com/wang48/xwcode/commit/7bc5b74) · [claude-runtime.test.cjs](../xw-code-desktop/verify/claude-runtime.test.cjs) · [codex.test.ts](../xw-code-host/test/codex.test.ts)

## model-selection

Codex 模型列表较长、加载缓慢或缓存到期时，菜单可能清空当前模型、只显示第一页或不能关闭。

**验收**　按连接预热并刷新模型目录，加载完成前保留当前选择。手机可滚动到最后一个选项且能随时关闭。明确不可用时在输入区说明并可刷新、切换，保留草稿。列表不全或读取失败不能直接判定模型不可用。

[84083ac](https://github.com/wang48/xwcode/commit/84083ac)、[3b336c4](https://github.com/wang48/xwcode/commit/3b336c4) · [e2e-session-folds.mjs](../xw-code-web/scripts/e2e-session-folds.mjs) · [smoke-lib.mjs](../xw-code-web/app/scripts/smoke-lib.mjs)

## release-preflight

组件版本、锁文件或发布通道不一致时，桌面更新可能指向错误的发布包，随附源码也可能仍链接上一版。

**验收**　发布前核对版本号、锁文件、发布说明和对应源码链接。候选版与正式版只允许选择匹配的单一发布通道。

[84083ac](https://github.com/wang48/xwcode/commit/84083ac) · [release-plan.test.cjs](../xw-code-desktop/verify/release-plan.test.cjs)

## desktop-logs

Windows 更新后旧终端管道断开可能让设置页空白、服务无法启动；大量输出还会让日志持续增长。

**验收**　打包版启动不依赖继承的输出管道，断管或磁盘异常不能引发递归记录。运行中轮转日志并在退出前完成写入。

[04ee905](https://github.com/wang48/xwcode/commit/04ee905)、[f0dfaaf](https://github.com/wang48/xwcode/commit/f0dfaaf) · [desktop-logs.test.cjs](../xw-code-desktop/verify/desktop-logs.test.cjs) · [run-verify.mjs](../xw-code-desktop/verify/run-verify.mjs)

## dsh-maintenance

DSH 正在被 Host 使用时无法更新，更新替换后仍可能使用旧安装路径。

**验收**　Windows 上使用独立的进程名与运行文件，原安装可替换。确认后暂停与恢复只重启 Host，恢复时重新检测原安装及其组件，失败不重占源文件。

**复测**　在独立 Windows 环境同时打开 XW Code 和 DeepSeek Harness，确认 XW 的 Host 从独立目录运行。让官方客户端执行升级，检查 XW 会话可继续使用。任务结束后暂停和恢复 DSH，确认本机登录地址仍可访问、新安装已载入且能打开原会话。

[356fd19](https://github.com/wang48/xwcode/commit/356fd19)、[3343562](https://github.com/wang48/xwcode/commit/3343562)、[c8c1909](https://github.com/wang48/xwcode/commit/c8c1909) · [windows-agent-cases.cjs](../xw-code-desktop/verify/windows-agent-cases.cjs) · [desktop-workspace.test.cjs](../xw-code-desktop/verify/desktop-workspace.test.cjs) · [dsh-maintenance.test.cjs](../xw-code-desktop/verify/dsh-maintenance.test.cjs) · [dsh-runtime.test.cjs](../xw-code-desktop/verify/dsh-runtime.test.cjs)

## codex-desktop-update

Windows 桌面端的 Codex 子进程可能占用安装文件。共享进程退出后，重试启动仍可能沿用已退出的实例。

**验收**　Windows 的共享与私有服务使用桌面 CLI 的独立副本，保留外部服务和独立 CLI。重试重新检测已退出的实例，不打断活跃服务，旧退出通知不覆盖新实例。 同源并发准备共用一份副本，退出时等待正在扫描或复制的操作完成清理，磁盘写入失败后仍可重试。

**复测**　在可丢弃的 Windows 环境分别开启和关闭终端共享，检查官方客户端可替换安装文件，任务结束后重启 XW Code 并确认原线程能继续使用。

[c8c1909](https://github.com/wang48/xwcode/commit/c8c1909) · [windows-agent-cases.cjs](../xw-code-desktop/verify/windows-agent-cases.cjs) · [desktop-workspace.test.cjs](../xw-code-desktop/verify/desktop-workspace.test.cjs)

## dsh-model-route

新版 DSH 的模型目录结构变化后，新建会话看不到默认模型，旧会话不再可用的服务商也可能被静默替换。

**验收**　读取兼容的模型目录，明确显示不可用的原选择。由用户手动切换后才更新当前模型。

[dd52166](https://github.com/wang48/xwcode/commit/dd52166)、[928c905](https://github.com/wang48/xwcode/commit/928c905) · [harness-model-catalog.test.ts](../xw-code-host/test/harness-model-catalog.test.ts) · [smoke-lib.mjs](../xw-code-web/app/scripts/smoke-lib.mjs) · [e2e-session-folds.mjs](../xw-code-web/scripts/e2e-session-folds.mjs) · [dsh-shared-window.mjs](../xw-code-desktop/verify/dsh-shared-window.mjs)

## dsh-failed-turn

DSH 失败轮次重开后可能消失、重复显示或被标成成功，服务商原始诊断也可能被带到用户界面。

**验收**　保留已完成的部分文本与一次安全的失败提示，实时界面和重新打开的记录一致。

[1128dda](https://github.com/wang48/xwcode/commit/1128dda)、[928c905](https://github.com/wang48/xwcode/commit/928c905) · [smoke-lib.mjs](../xw-code-web/app/scripts/smoke-lib.mjs) · [e2e-session-folds.mjs](../xw-code-web/scripts/e2e-session-folds.mjs) · [dsh-shared-window.mjs](../xw-code-desktop/verify/dsh-shared-window.mjs)

## clipboard-images

在创建会话期间连续粘贴照片、文件和截图时，附件可能丢失、重复或变成一条本地路径。

**验收**　创建和发送后保持附件顺序及实际图片类型。只从已授权的临时目录恢复原生图片，拒绝不支持的拖放。

**复测**　在空白聊天中先粘贴截图，再连续粘贴两张图片，等待创建后发送。换到只支持文字的会话拖入文件，确认没有插入路径或自动发送。

[913dd47](https://github.com/wang48/xwcode/commit/913dd47)、[60cb1f8](https://github.com/wang48/xwcode/commit/60cb1f8)、[0545915](https://github.com/wang48/xwcode/commit/0545915) · [e2e-session-folds.mjs](../xw-code-web/scripts/e2e-session-folds.mjs) · [smoke-lib.mjs](../xw-code-web/app/scripts/smoke-lib.mjs) · [codex-history.test.ts](../xw-code-host/test/codex-history.test.ts) · [composer-images.mjs](../xw-code-web/scripts/composer-images.mjs)

## queue-edit

编辑排队消息时可能丢掉原图、改变队列顺序，断线后还可能把新版本覆盖掉。

**验收**　原位更新对应编号和版本的完整文字，保留附件。重连后如消息已变化或已离队，保留编辑内容并提示冲突。

[0c3f79a](https://github.com/wang48/xwcode/commit/0c3f79a)、[60cb1f8](https://github.com/wang48/xwcode/commit/60cb1f8) · [write-control.test.ts](../xw-code-host/test/write-control.test.ts) · [smoke-lib.mjs](../xw-code-web/app/scripts/smoke-lib.mjs) · [e2e-session-folds.mjs](../xw-code-web/scripts/e2e-session-folds.mjs)

## send-time

运行中追加的消息可能沿用第一条提问时间，重开会话后的时间与实际发送顺序不符。

**验收**　首条提问可使用轮次开始时间，后续引导消息不能借用该时间。实时消息和历史保留正确的阶段和完成时间。

**复测**　发送问题后等待一段时间再追加指令，比较两条消息时间并逐条复制。重新加载后核对顺序、显示时间和复制内容。

[bd2dc0c](https://github.com/wang48/xwcode/commit/bd2dc0c) · [smoke-lib.mjs](../xw-code-web/app/scripts/smoke-lib.mjs)

## dsh-workspace

在指定目录新建 DSH 会话后，独立 DSH 可能找不到它；兼容旧接口时重复创建还会产生两条会话。

**验收**　先关联原生工作区，再创建一次。只有明确缺失接口时才走兼容路径。重启独立进程后仍可通过原会话和目录继续。

[69ff829](https://github.com/wang48/xwcode/commit/69ff829)、[928c905](https://github.com/wang48/xwcode/commit/928c905)、[60cb1f8](https://github.com/wang48/xwcode/commit/60cb1f8) · [smoke-lib.mjs](../xw-code-web/app/scripts/smoke-lib.mjs) · [dsh-shared-window.mjs](../xw-code-desktop/verify/dsh-shared-window.mjs)

## dsh-shared-window

打开共享 DSH 窗口可能指向其他服务，或在 Host 已停止后仍打开过期登录页面。

**验收**　只打开当前本机 DSH 的窗口，拒绝外部跳转和过期授权。两个界面交替输入时，原会话中每条消息只有一次。

[84083ac](https://github.com/wang48/xwcode/commit/84083ac)、[69ff829](https://github.com/wang48/xwcode/commit/69ff829)、[928c905](https://github.com/wang48/xwcode/commit/928c905) · [shared-dsh.test.cjs](../xw-code-desktop/verify/shared-dsh.test.cjs) · [e2e-session-folds.mjs](../xw-code-web/scripts/e2e-session-folds.mjs) · [dsh-shared-window.mjs](../xw-code-desktop/verify/dsh-shared-window.mjs)

## send-receipt

发送超时后重试可能重复执行，或在发送其他消息后重新输入相同内容，却误用旧回执并显示成功。

**验收**　保留原稿重试时沿用原提交编号并核验回执，明确清空或另一次发送成功后生成新编号。迟到回执不能覆盖新尝试。

[60cb1f8](https://github.com/wang48/xwcode/commit/60cb1f8) · [smoke-lib.mjs](../xw-code-web/app/scripts/smoke-lib.mjs) · [write-control.test.ts](../xw-code-host/test/write-control.test.ts)

## queue-owner

排队任务自动启动后，审批可能找不到原提交设备，或者错误发送给同一会话的旁观设备。

**验收**　根据已核验的提交编号、设备和轮次恢复控制权。不能确认时不把审批自动交给其他设备。

**复测**　用两个测试设备打开同一会话，手机排队一条需要审批的测试消息。前一轮结束后确认审批发给原手机，未授权的旁观设备无法代答。

[60cb1f8](https://github.com/wang48/xwcode/commit/60cb1f8) · [write-control.test.ts](../xw-code-host/test/write-control.test.ts) · [external-queue.mjs](../xw-code-desktop/verify/external-queue.mjs)

## late-creation

从首页或项目新建的空会话在刷新后可能消失，分支创建的迟到响应还可能带走用户刚编辑的新草稿。

**验收**　新建会话在刷新和重连后仍可找到。切换页面、开始搜索或修改内容后，旧创建结果不再改变当前页面和草稿。

[60cb1f8](https://github.com/wang48/xwcode/commit/60cb1f8) · [e2e-session-folds.mjs](../xw-code-web/scripts/e2e-session-folds.mjs)

## catalog-completeness

Claude 等 ACP 后端的后续项目可能无法显示，Windows 路径大小写和分隔符差异还会制造重复分组。

**验收**　遍历全部项目并保留每个目录的协议上限提示。Windows 盘符和 UNC 变体正确归并，保留原始路径与 POSIX 大小写。

[60cb1f8](https://github.com/wang48/xwcode/commit/60cb1f8) · [smoke-lib.mjs](../xw-code-web/app/scripts/smoke-lib.mjs)

## service-rollback

本机服务更换账号或端口时，候选服务启动或写盘失败可能留下新旧配置混用，导致重启后无法登录。

**验收**　配置和凭据成对提交或回滚，候选启动失败恢复原服务，停止操作中止待启动任务。

[60cb1f8](https://github.com/wang48/xwcode/commit/60cb1f8) · [service-config.test.cjs](../xw-code-desktop/verify/service-config.test.cjs) · [desktop-workspace.test.cjs](../xw-code-desktop/verify/desktop-workspace.test.cjs)

## workspace-accessibility

应用命令和连接操作混在文件菜单中，辅助文字偏小，浅深主题下状态、焦点和操作目标难以辨识。

**验收**　应用和连接命令按目的分组，各平台连接入口一致。Windows 工作区支持 F10、方向键与 Esc。抽检两种主题的文字对比度、字号、按钮尺寸和无障碍名称，检查设置页缩放与窄窗布局。

**复测**　检查 Windows 系统缩放与讲述人，使用键盘进入原生菜单并关闭。复核 macOS 和 Linux 系统菜单，确认系统角色、快捷键和命令目的地。

对照 [f1879c8](https://github.com/wang48/xwcode/commit/f1879c8) · [e2e-session-folds.mjs](../xw-code-web/scripts/e2e-session-folds.mjs) · [desktop-workspace.test.cjs](../xw-code-desktop/verify/desktop-workspace.test.cjs) · [local-ipc-renderer.cjs](../xw-code-desktop/verify/local-ipc-renderer.cjs) · [settings-accessibility.mjs](../xw-code-desktop/verify/settings-accessibility.mjs)

## theme-switch

切换服务器后，网页保存的旧主题可能覆盖桌面选择；手机在跟随系统时也可能保留过期的明暗状态。

**验收**　桌面沿用应用级主题。原生壳在切换来源时恢复明确选择，跟随系统时响应系统外观变化。

**复测**　在桌面切换两个主题偏好不同的测试服务，再在 iOS 和 Android 壳中选择跟随系统，分别切换系统明暗模式并检查状态栏和页面背景。

[a840ced](https://github.com/wang48/xwcode/commit/a840ced)、[2b57db4](https://github.com/wang48/xwcode/commit/2b57db4)、[b9d53eb](https://github.com/wang48/xwcode/commit/b9d53eb) · [e2e-session-folds.mjs](../xw-code-web/scripts/e2e-session-folds.mjs) · [e2e-pwa-shell.mjs](../xw-code-web/scripts/e2e-pwa-shell.mjs) · [mobile-native.mjs](../xw-code-web/scripts/mobile-native.mjs)

## switch-confirmation

切换服务器时可能重复询问是否放弃未发送内容，按 Esc 也可能丢失草稿。

**验收**　一次切换仅出现一次草稿确认。默认焦点按既定交互指向放弃，按 Esc 或取消不切换并保留草稿。

[03e4e81](https://github.com/wang48/xwcode/commit/03e4e81)、[60cb1f8](https://github.com/wang48/xwcode/commit/60cb1f8) · [desktop-workspace.test.cjs](../xw-code-desktop/verify/desktop-workspace.test.cjs)

## memory-history

连续打开长会话时，原始历史页、超大工具输出和后台图片会一直占用内存。

**验收**　近期历史共享内存预算，过大内容退回静态预览。收起工具面板后释放输出，重新展开仍能恢复最新内容和滚动位置。 复用相同正文的完整快照时仍推进观测时间，拒绝更早发出的迟到结果。浏览器不支持 createImageBitmap 或拒绝解码时，备用图片解码仍遵守缩略图尺寸预算，释放临时资源；单图失败不阻塞后续图片。

**复测**　用固定的长文本、工具输出和图片样本反复切换会话，记录首次加载、连续切换及空闲后的进程内存。与同机基线比较，检查释放后不会随切换轮数持续增长。

[efddf40](https://github.com/wang48/xwcode/commit/efddf40)、[40d315b](https://github.com/wang48/xwcode/commit/40d315b)、[db5bf67](https://github.com/wang48/xwcode/commit/db5bf67) · [smoke-lib.mjs](../xw-code-web/app/scripts/smoke-lib.mjs) · [e2e-session-folds.mjs](../xw-code-web/scripts/e2e-session-folds.mjs) · [e2e-mobile-media.mjs](../xw-code-web/scripts/e2e-mobile-media.mjs)

## memory-transfers

多设备反复读取大段历史时，重复传输和未完成的分片可能使内存持续增长，断开后仍保留旧缓冲区。

**验收**　未变化的内容经授权核对后可省略重复传输。消费者按序共享读取，断线、超时和失败后释放临时帧与待提交数据。

[efddf40](https://github.com/wang48/xwcode/commit/efddf40)、[db5bf67](https://github.com/wang48/xwcode/commit/db5bf67) · [codex-history.test.ts](../xw-code-host/test/codex-history.test.ts) · [transfer-core.test.mjs](../xw-code-web/app/scripts/transfer-core.test.mjs) · [host-memory-lifecycle.test.ts](../xw-code-host/test/host-memory-lifecycle.test.ts) · [codex-stdio-client.test.ts](../xw-code-host/test/codex-stdio-client.test.ts)

## memory-idle

仅做启动探测的 Codex 进程和隐藏登录窗口会长期驻留，过早回收又可能打断已连接设备。

**验收**　只释放未使用的私有启动进程和从未编辑的隐藏登录页。并发首次访问只唤醒一个进程，保持已有连接及共享进程。 目录探测结束后回收忽略退出信号的临时进程，重复清理共用计时器，进程退出后取消计时。

[efddf40](https://github.com/wang48/xwcode/commit/efddf40)、[40d315b](https://github.com/wang48/xwcode/commit/40d315b) · [codex-startup.test.ts](../xw-code-host/test/codex-startup.test.ts) · [desktop-workspace.test.cjs](../xw-code-desktop/verify/desktop-workspace.test.cjs) · [process-lifecycle.test.ts](../xw-code-host/test/process-lifecycle.test.ts)

## read-markers

会话目录更新早于正文时可能漏掉未读提示，迟到的旧版本又会让已读消息重新亮点。

**验收**　确实看到最后一条回复后才清除未读与任务栏计数，折叠或调整窗口后也应更新。忽略已读旧版本，下一条新回复仍提醒。

[65d0976](https://github.com/wang48/xwcode/commit/65d0976)、[40d315b](https://github.com/wang48/xwcode/commit/40d315b)、[db5bf67](https://github.com/wang48/xwcode/commit/db5bf67) · [smoke-lib.mjs](../xw-code-web/app/scripts/smoke-lib.mjs) · [e2e-session-folds.mjs](../xw-code-web/scripts/e2e-session-folds.mjs)

## history-pagination

旧版 Codex 主机只显示最近一页，跨页工具调用和结果可能被拆散，读取中断时还可能保存半份会话。

**验收**　沿首个快照的游标向前读取，各页工具记录只合并一次。取消、游标停滞或读取失败时不提交残缺历史。

[db5bf67](https://github.com/wang48/xwcode/commit/db5bf67) · [smoke-lib.mjs](../xw-code-web/app/scripts/smoke-lib.mjs)

## stop-before-ack

用户在发送获确认前点停止时，可能中断之后才开始的另一台设备的任务。

**验收**　仅在获知原发送对应的轮次编号后停止这一轮，不能确认时不猜测当前活动任务。

**复测**　设备 A 在发送确认延迟时立即点停止，设备 B 随后开启新一轮。检查 B 的任务未被旧停止请求中断。

[db5bf67](https://github.com/wang48/xwcode/commit/db5bf67) · [e2e-session-folds.mjs](../xw-code-web/scripts/e2e-session-folds.mjs)

## claude-stream

Claude 单条会话断流后无法重试，未接收的消息会丢失，失败的历史读取还可能覆盖原有预览。

**验收**　忽略旧流的迟到消息，允许在原会话重新发送。明确拒收时保留草稿，历史读取失败后保留已有内容并可重试。

[db5bf67](https://github.com/wang48/xwcode/commit/db5bf67) · [smoke-lib.mjs](../xw-code-web/app/scripts/smoke-lib.mjs) · [e2e-session-folds.mjs](../xw-code-web/scripts/e2e-session-folds.mjs)

## file-preview

图片预览可能复用另一台电脑的路径，点开后显示错误原图，关闭后仍继续请求大量分片。损坏图片可能只显示破图，临时读取失败后缺少重试入口。

**验收**　按连接和文件上下文隔离查询，使用已解析的原图路径。关闭时停止读取并避免重复扫描长文本。切换设备或重新配对后关闭原预览，即使工作区和会话同名也要隔离。正式版不在页面全局对象保留文件路径调试记录。图片解码失败显示明确提示，原电脑上的文件读取失败可在当前预览重试。

[db5bf67](https://github.com/wang48/xwcode/commit/db5bf67) · [file-preview.test.mjs](../xw-code-web/app/scripts/file-preview.test.mjs) · [e2e-session-folds.mjs](../xw-code-web/scripts/e2e-session-folds.mjs) · [e2e-mobile-media.mjs](../xw-code-web/scripts/e2e-mobile-media.mjs)

## host-shutdown

Host 在监听端口、初始化或接收退出信号时失败，可能遗留后台进程、日志句柄或失效监听器。

**验收**　失败时保留原始错误，清理已启动的资源。并发退出请求只执行一次清理，不再发布就绪状态。

[db5bf67](https://github.com/wang48/xwcode/commit/db5bf67)、[8e278ee](https://github.com/wang48/xwcode/commit/8e278ee) · [standalone.test.ts](../xw-code-host/test/standalone.test.ts) · [desktop-workspace.test.cjs](../xw-code-desktop/verify/desktop-workspace.test.cjs)

## multi-host

不同电脑的会话编号可能相同，切换时容易沿用错误的历史和草稿。较慢的连接完成后可能抢走当前选择。

**验收**　每台电脑独立保存历史、草稿和选中项。切换时复用连接，迟到结果不抢焦点，一台掉线不阻塞其他设备。

[e203bf0](https://github.com/wang48/xwcode/commit/e203bf0) · [e2e-selfhost-upgrade.mjs](../xw-code-web/scripts/e2e-selfhost-upgrade.mjs) · [e2e-session-folds.mjs](../xw-code-web/scripts/e2e-session-folds.mjs) · [smoke-lib.mjs](../xw-code-web/app/scripts/smoke-lib.mjs)

## rtc-fallback

连接状态可能把控制通道在线误报为直连，直连协商失败时原会话无法使用。

**验收**　以真实传输路径判断直连状态，直连失败时回退中继并继续在原会话发送。退出和切换不遗留下一个设备的监听器。

**复测**　在两台测试电脑间先确认直连和双向流量，再通过测试夹具阻断直连协商。检查详情显示中继，消息仍进入原会话。

[e203bf0](https://github.com/wang48/xwcode/commit/e203bf0) · [host-transport.test.mjs](../xw-code-web/app/scripts/host-transport.test.mjs) · [host-rtc.test.cjs](../xw-code-desktop/verify/host-rtc.test.cjs) · [e2e-selfhost-upgrade.mjs](../xw-code-web/scripts/e2e-selfhost-upgrade.mjs)

## share-consent

普通登录可能被误当成远程授权，确认期间切换账号、退出页面或保存失败也可能留下活动共享。

**验收**　只有用户在本机确认相同服务和账号后才允许发布。确认失效时终止操作。停止共享应立即切断访问，即使持久化失败也不能保留活动授权。

[e203bf0](https://github.com/wang48/xwcode/commit/e203bf0) · [host-sharing.test.cjs](../xw-code-desktop/verify/host-sharing.test.cjs) · [desktop-workspace.test.cjs](../xw-code-desktop/verify/desktop-workspace.test.cjs)

## native-claude

同名项目或不可信路径可能把 Claude 交还操作导向错误会话，任务和审批未结束时切换写入者还可能造成冲突。

**验收**　只接受当前主机为已空闲会话签发的一次性交还凭据。核对原生编号和工作目录，获得本机确认后才恢复对应会话。

**复测**　准备两个同名但目录不同的测试项目。先在有待批任务时尝试交还，再结束任务后确认交还，核对恢复的原生编号和目录，仅目标会话发生变化。

[e203bf0](https://github.com/wang48/xwcode/commit/e203bf0)、[7bc5b74](https://github.com/wang48/xwcode/commit/7bc5b74) · [claude-handoff.test.ts](../xw-code-host/test/claude-handoff.test.ts) · [desktop-workspace.test.cjs](../xw-code-desktop/verify/desktop-workspace.test.cjs) · [claude-runtime.test.cjs](../xw-code-desktop/verify/claude-runtime.test.cjs)

## native-codex

在桌面打开 Codex 原会话可能误发排队内容，或者允许其他电脑提供任意应用链接。

**验收**　只为当前本机主机和合法线程编号打开指定原生会话，不发送消息、不创建分支。

[0740308](https://github.com/wang48/xwcode/commit/0740308)、[e203bf0](https://github.com/wang48/xwcode/commit/e203bf0) · [codex-thread-link.test.cjs](../xw-code-desktop/verify/codex-thread-link.test.cjs) · [run-verify.mjs](../xw-code-desktop/verify/run-verify.mjs) · [smoke-lib.mjs](../xw-code-web/app/scripts/smoke-lib.mjs) · [e2e-session-folds.mjs](../xw-code-web/scripts/e2e-session-folds.mjs)

## dsh-handoff

DSH 原工作进程仍占用会话时，等待、分支和跨电脑切换可能导致重复执行或把草稿带到错误会话。

**验收**　只有确认拒收后才允许另建分支。接续须核对原会话、目录和活动代理，冲突或切换失败时保留草稿，不能自动重发不确定的请求。

[84083ac](https://github.com/wang48/xwcode/commit/84083ac)、[e203bf0](https://github.com/wang48/xwcode/commit/e203bf0) · [smoke-lib.mjs](../xw-code-web/app/scripts/smoke-lib.mjs) · [e2e-session-folds.mjs](../xw-code-web/scripts/e2e-session-folds.mjs)

## host-capabilities

只启用了 DSH 的主机升级后，客户端可能误显示 Codex 队列、Claude 文字续聊等不可用功能。

**验收**　只采用当前认证主机明确声明的能力。未启用或旧版本不支持时不试发任务，不调用对应的模型、队列或工具接口。

[e203bf0](https://github.com/wang48/xwcode/commit/e203bf0)、[7bc5b74](https://github.com/wang48/xwcode/commit/7bc5b74)、[1e9f4c4](https://github.com/wang48/xwcode/commit/1e9f4c4) · [e2e-selfhost-upgrade.mjs](../xw-code-web/scripts/e2e-selfhost-upgrade.mjs) · [smoke-lib.mjs](../xw-code-web/app/scripts/smoke-lib.mjs) · [e2e-session-folds.mjs](../xw-code-web/scripts/e2e-session-folds.mjs)

## claude-index

Claude Desktop 已安装且有 Code 项目，Windows 侧栏仍可能为空，或把桌面显示编号当作原生会话编号。

**验收**　检查 Claude 和 Claude-3p 支持的本地目录，包含 Windows 本地应用数据与商店安装目录。匹配原生编号、项目及本地历史，排除普通聊天、云端项目和歧义记录。

**复测**　在 Windows 的标准安装和商店安装中分别建立一条合成 Code 会话，再创建同名普通聊天。刷新本机侧栏，确认只显示可核对的 Code 会话并核实原目录。

[7bc5b74](https://github.com/wang48/xwcode/commit/7bc5b74)、[69004b1](https://github.com/wang48/xwcode/commit/69004b1) · [claude-desktop.test.ts](../xw-code-host/test/claude-desktop.test.ts) · [claude-runtime.test.cjs](../xw-code-desktop/verify/claude-runtime.test.cjs)

## claude-branch

Claude 新窗口、归档、回退或导入状态变化后，网页可能仍向旧映射发送消息，或把旧历史写回缓存。

**验收**　读取时核对可见分支，发送前重新检查当前映射和所有相关窗口。任务或审批未完成时阻止写入并保留草稿，失效映射不能恢复旧缓存。

[7bc5b74](https://github.com/wang48/xwcode/commit/7bc5b74) · [claude-desktop.test.ts](../xw-code-host/test/claude-desktop.test.ts) · [host-transport.test.mjs](../xw-code-web/app/scripts/host-transport.test.mjs) · [claude-desktop-roundtrip.cjs](../xw-code-desktop/verify/claude-desktop-roundtrip.cjs)

## claude-readonly

已选择仅查看的用户在安装 CLI、添加适配器或更换账号后，可能被授予未经确认的写入和工具权限。

**验收**　只读模式禁止发送和工具操作。升级文字续聊需要单独确认，取消或能力不足仍保持原权限。旧授权不能转给新账号或新配对。

[7bc5b74](https://github.com/wang48/xwcode/commit/7bc5b74)、[f7196be](https://github.com/wang48/xwcode/commit/f7196be)、[0545915](https://github.com/wang48/xwcode/commit/0545915) · [claude-desktop.test.ts](../xw-code-host/test/claude-desktop.test.ts) · [e2e-session-folds.mjs](../xw-code-web/scripts/e2e-session-folds.mjs) · [computer-settings.mjs](../xw-code-desktop/verify/computer-settings.mjs) · [desktop-workspace.test.cjs](../xw-code-desktop/verify/desktop-workspace.test.cjs)

## claude-text

Windows 缺少独立 CLI 或版本过旧时只能查看已有的 Claude Code 会话，选择错误的内置程序还会带来额外风险。

**验收**　通过签名、产品和功能检查后才能使用内置 CLI。文字模式限定已核验的原会话和工作目录，不允许新建、模型切换或工具操作，也不传递主机凭据。

**复测**　在 Windows 测试环境移除独立 CLI 的搜索路径，保留官方桌面包。确认可用的文字续聊能写回原对话，工具、附件和新建入口不可用。

[7bc5b74](https://github.com/wang48/xwcode/commit/7bc5b74)、[f7196be](https://github.com/wang48/xwcode/commit/f7196be) · [claude-runtime.test.cjs](../xw-code-desktop/verify/claude-runtime.test.cjs) · [claude-desktop.test.ts](../xw-code-host/test/claude-desktop.test.ts) · [host-transport.test.mjs](../xw-code-web/app/scripts/host-transport.test.mjs)

## claude-lan

手机通过可信局域网 HTTP 打开 Claude 历史时，浏览器可能缺少随机 UUID 接口，导致主机报告 RPC 参数无效。

**验收**　在缺少该接口的环境仍生成符合协议的传输编号，正常读取已获授权的活动会话历史。

**复测**　手机在可信测试内网以 HTTP 连接已授权的主机，打开并刷新 Claude Code 会话。确认可读取已有内容，页面无参数无效提示。

[f7196be](https://github.com/wang48/xwcode/commit/f7196be) · [host-transport.test.mjs](../xw-code-web/app/scripts/host-transport.test.mjs)

## account-wallet

切换到 DSH 后可能把自定义服务商凭据发到错误的余额接口，或将不支持余额查询误报成余额为零。

**验收**　核验当前服务商、授权方式和官方目标。只返回余额及额度必要字段，区分未登录、不支持和临时失败。

[7bc5b74](https://github.com/wang48/xwcode/commit/7bc5b74) · [account-quota.test.ts](../xw-code-host/test/account-quota.test.ts) · [smoke-lib.mjs](../xw-code-web/app/scripts/smoke-lib.mjs)

## host-reconnect

共享电脑自动重连时可能被误判为在线，凭据刷新锁被占用却不断回退重启，错误提示也可能在列表刷新时消失。

**验收**　保留每台电脑的上次失败信息直到该连接恢复。普通断线继续重试，凭据锁冲突给出明确提示并停止无效回退，原配对不丢失。

[66faaea](https://github.com/wang48/xwcode/commit/66faaea) · [standalone.test.ts](../xw-code-host/test/standalone.test.ts) · [desktop-workspace.test.cjs](../xw-code-desktop/verify/desktop-workspace.test.cjs) · [smoke-lib.mjs](../xw-code-web/app/scripts/smoke-lib.mjs) · [e2e-session-folds.mjs](../xw-code-web/scripts/e2e-session-folds.mjs)

## windows-taskbar

Windows 浅色任务栏上圆角图标四角出现黑线，不同缩放比例下字标和未读角标可能模糊。

**验收**　各尺寸图标保留透明四角且没有半透明黑边。可执行文件嵌入正确图稿，未读角标按实际显示尺寸生成。

**复测**　在 Windows 浅色任务栏分别以 100%、125%、150% 和 200% 缩放检查运行中及固定的图标。跨屏移动窗口后触发并清除未读角标，检查圆角和字标。

[0740308](https://github.com/wang48/xwcode/commit/0740308)、[69004b1](https://github.com/wang48/xwcode/commit/69004b1) · [windows-icon.test.cjs](../xw-code-desktop/verify/windows-icon.test.cjs) · [windows-icon.mjs](../xw-code-desktop/verify/windows-icon.mjs) · [run-verify.mjs](../xw-code-desktop/verify/run-verify.mjs)

## windows-tray

任务栏窗口图标已更新，但 Windows 通知区域仍从另一份资源加载旧图，四角继续出现黑线。

**验收**　通知区域和窗口共用已修复的多尺寸 ICO，其他平台沿用各自的资源。

**复测**　完全退出旧进程后启动新版，分别检查右下角通知区域和隐藏图标列表。切换系统主题与缩放，在托盘菜单打开、关闭后再次确认四角干净。

[cc4afe3](https://github.com/wang48/xwcode/commit/cc4afe3) · [desktop-workspace.test.cjs](../xw-code-desktop/verify/desktop-workspace.test.cjs) · [windows-icon.test.cjs](../xw-code-desktop/verify/windows-icon.test.cjs)

## mobile-back

Android 返回键可能直接关闭正在编辑的登录框、跳过会话信息面板，或在平板状态弹层打开时退出应用。隐藏会话中的图片草稿也可能被误弃。

**验收**　优先收起地址候选、会话信息、状态和额度弹层。关闭信息后仍停留在原聊天并保留草稿；返回列表后草稿仍存在，真正离开页面前检查未发文字和附件。

**复测**　用 Android 系统返回键或手势依次关闭登录建议、会话信息、聊天页和横屏状态弹层。在聊天粘贴图片后返回列表并尝试离开，确认仍提示保留草稿。

[db5bf67](https://github.com/wang48/xwcode/commit/db5bf67)、[0545915](https://github.com/wang48/xwcode/commit/0545915) · [mobile-native.mjs](../xw-code-web/scripts/mobile-native.mjs)

## landscape-input

手机横屏打开软键盘后，可用区域过窄，连接、重试、移除图片及发送按钮可能被遮住。

**验收**　地址与重试错误可见，输入多行文字和附图时仍可操作预览、移除及发送，按钮不落到键盘后面。

**复测**　在小屏 iPhone 和 Android 横屏唤起系统键盘，先测试连接失败后的编辑重试，再在含图草稿中输入多行文字，逐个点击预览、关闭和移除。

[43cb348](https://github.com/wang48/xwcode/commit/43cb348)、[db5bf67](https://github.com/wang48/xwcode/commit/db5bf67)、[0545915](https://github.com/wang48/xwcode/commit/0545915) · [mobile-native.mjs](../xw-code-web/scripts/mobile-native.mjs)

## stale-connections

握手结束瞬间断开可能仍显示在线，恢复后旧定时器会重复重连。移除的电脑还可能被迟到的列表重新添加。

**验收**　握手和重试结果仅更新仍有效的连接，恢复后取消旧重试。移除或重新配对后，旧目录、工作区和草稿不再进入新连接。

[0545915](https://github.com/wang48/xwcode/commit/0545915) · [smoke-lib.mjs](../xw-code-web/app/scripts/smoke-lib.mjs) · [e2e-session-folds.mjs](../xw-code-web/scripts/e2e-session-folds.mjs)

## codex-unloaded

Codex 会话卸载后仍显示运行中、待回答或待审批，上一轮结束事件也可能清除新任务的状态。

**验收**　关闭和卸载清理相关写入者、问题和审批。迟到的完成事件只结束匹配轮次，不能将未知结果标为成功。

[0545915](https://github.com/wang48/xwcode/commit/0545915) · [write-control.test.ts](../xw-code-host/test/write-control.test.ts) · [smoke-lib.mjs](../xw-code-web/app/scripts/smoke-lib.mjs)

## search-navigation

调整会话来源顺序后输入关键词仍停留在排序模式，折叠项目还可能隐藏运行中的工作。

**验收**　键入关键词回到搜索结果，折叠项目仍可看到运行项。快捷键聚焦搜索，上下键选择，回车打开正确会话。

**复测**　用 Ctrl+K 或 ⌘+K 打开搜索，输入中文并用回车确认候选，随后用方向键选中结果并打开。检查选词阶段未误开会话。

[0545915](https://github.com/wang48/xwcode/commit/0545915) · [e2e-session-folds.mjs](../xw-code-web/scripts/e2e-session-folds.mjs)

## composer-resize

缩放窗口后多行草稿高度未重新计算。阅读上文时编辑输入框可能把聊天突然拉回底部。

**验收**　根据新宽度重新换行。原来位于底部时继续跟随，主动向上翻阅后保留阅读位置。

[0545915](https://github.com/wang48/xwcode/commit/0545915)、[4c4a4fb](https://github.com/wang48/xwcode/commit/4c4a4fb) · [e2e-session-folds.mjs](../xw-code-web/scripts/e2e-session-folds.mjs) · [composer-chat.mjs](../xw-code-web/scripts/composer-chat.mjs)

## feedback-actions

快速点击反馈按钮可能重复提交，失败后丢失原选择。上一条命令的迟到回复也可能关闭后来打开的菜单。

**验收**　仅支持反馈的消息显示操作，提交中阻止重复请求。失败后恢复上次选择，新菜单不受旧命令影响。

[0545915](https://github.com/wang48/xwcode/commit/0545915)、[4c4a4fb](https://github.com/wang48/xwcode/commit/4c4a4fb)、[81d8a0d](https://github.com/wang48/xwcode/commit/81d8a0d) · [e2e-session-folds.mjs](../xw-code-web/scripts/e2e-session-folds.mjs) · [composer-chat.mjs](../xw-code-web/scripts/composer-chat.mjs)

## settings-after-save

修改本机端口或账号后，设置页仍显示上个服务的电脑列表，或错误展示远程工作区的设备。

**验收**　按已保存的新地址和账号重新读取，忽略切换前仍在途的旧目录。远程工作区和本机管理信息保持分离。

[0545915](https://github.com/wang48/xwcode/commit/0545915) · [desktop-workspace.test.cjs](../xw-code-desktop/verify/desktop-workspace.test.cjs) · [run-verify.mjs](../xw-code-desktop/verify/run-verify.mjs)

## deferred-installer

暂缓安装已下载的候选版后，用户可能无法继续检查更新，或在新版本已发布后误装旧包。

**验收**　保留手动检查入口。发现新版本时更新提示，离线时保留可用包，重新安装仍需用户确认。

[0545915](https://github.com/wang48/xwcode/commit/0545915) · [desktop-updater.test.cjs](../xw-code-desktop/verify/desktop-updater.test.cjs) · [settings-updates.test.cjs](../xw-code-desktop/verify/settings-updates.test.cjs)

## logout-notifications

退出登录时推送提供方无法退订，系统通知区仍可能显示上一账号的审批和完成提醒。

**验收**　退订失败也清除当前注册中已显示的通知，退出登录同时清除本地会话预览。

**复测**　在测试浏览器接收两种通知。模拟退订失败后退出登录，检查系统通知中心不再显示旧提醒，重新登录其他账号不显示旧预览。

[0545915](https://github.com/wang48/xwcode/commit/0545915) · [e2e-pwa-shell.mjs](../xw-code-web/scripts/e2e-pwa-shell.mjs) · [smoke-lib.mjs](../xw-code-web/app/scripts/smoke-lib.mjs)

## computer-overview

单台电脑概览堆叠额度、版本、数据量和多组开关，设置中却缺少这些内容。

**验收**　概览只显示电脑身份、连接状态和连接操作。名称、来源、Claude、额度、通道和版本集中在设置，原生设置对准同一设备。

**复测**　查看已连接和离线电脑，确认进入设置后才会显示额度。切换到另一台电脑设置，核对名称与来源不会相互覆盖。

[c265721](https://github.com/wang48/xwcode/commit/c265721) · [run-verify.mjs](../xw-code-desktop/verify/run-verify.mjs) · [e2e-session-folds.mjs](../xw-code-web/scripts/e2e-session-folds.mjs) · [desktop-workspace.test.cjs](../xw-code-desktop/verify/desktop-workspace.test.cjs) · [e2e-first-connection.mjs](../xw-code-web/scripts/e2e-first-connection.mjs)

## service-rail

未开自建服务时左侧出现服务按钮，让人误以为必须先开服务。

**验收**　停止、未配置或仅供本机的工作区隐藏服务入口。已开启的自建服务可从侧栏查看，关闭后不残留浮层。

[c265721](https://github.com/wang48/xwcode/commit/c265721) · [run-verify.mjs](../xw-code-desktop/verify/run-verify.mjs) · [e2e-session-folds.mjs](../xw-code-web/scripts/e2e-session-folds.mjs)

## one-computer

打开本机 Agent 需要先选择服务架构，已配对电脑还可能启动第二套服务或跳到其他电脑。

**验收**　分开本机使用、允许远程访问和访问其他设备。已配对时通过桌面进程直连同一个 Host，远端离线不阻断本机。暂停或无法读取配对时只启动本机，不能恢复共享。目录按地址、账号和设备筛选，重试与切换不串用身份或旧请求。

**复测**　在隔离配置中用合成本机和目标设备，核对未共享、确认、取消、离线重试和切换。暂停时可进入本机，远端恢复后仍需明确同意才恢复共享。使用仅查看和文字续聊两种 Claude 授权检查可见会话和输入边界。

[c265721](https://github.com/wang48/xwcode/commit/c265721) · [desktop-workspace.test.cjs](../xw-code-desktop/verify/desktop-workspace.test.cjs) · [computer-settings.mjs](../xw-code-desktop/verify/computer-settings.mjs) · [e2e-picker-focus.mjs](../xw-code-web/scripts/e2e-picker-focus.mjs) · [smoke-lib.mjs](../xw-code-web/app/scripts/smoke-lib.mjs) · [workspace-resume.test.cjs](../xw-code-desktop/verify/workspace-resume.test.cjs) · [e2e-session-folds.mjs](../xw-code-web/scripts/e2e-session-folds.mjs) · [local-ipc-renderer.cjs](../xw-code-desktop/verify/local-ipc-renderer.cjs) · [desktop-local.test.ts](../xw-code-host/test/desktop-local.test.ts) · [standalone.test.ts](../xw-code-host/test/standalone.test.ts) · [host-transport.test.mjs](../xw-code-web/app/scripts/host-transport.test.mjs) · [run-verify.mjs](../xw-code-desktop/verify/run-verify.mjs)

## service-resume

更新、覆盖安装或启动竞态可能丢失已开启的服务，主动停用与意外退出也容易混淆。保存的端口被占用后，恢复界面异常还可能导致应用退出。

**验收**　原配置目录内保存启动意图与备份，分开恢复前台工作区和后台服务。主动停止、仅连接、已暂停和配置损坏均不应新增监听。端口恢复失败保留首页、原错误和配置，由用户点击进入设置，不能因自动跳转设置失败而退出。改端口后可恢复，主动停用后重开不再监听。

**复测**　在可丢弃的测试机分别从运行、停止和远端前台升级，核对原端口、账号、设备、登录会话及主题。不要在日常安装上测试卸载。

[c265721](https://github.com/wang48/xwcode/commit/c265721)、[8b55ad9](https://github.com/wang48/xwcode/commit/8b55ad9) · [workspace-resume.test.cjs](../xw-code-desktop/verify/workspace-resume.test.cjs) · [windows-workspace-upgrade.mjs](../xw-code-desktop/verify/windows-workspace-upgrade.mjs) · [e2e-session-folds.mjs](../xw-code-web/scripts/e2e-session-folds.mjs) · [windows-port-recovery.mjs](../xw-code-desktop/verify/windows-port-recovery.mjs) · [windows-update.test.cjs](../xw-code-desktop/verify/windows-update.test.cjs)

## local-defaults

使用本机 Claude 桌面 Code 会话和 Codex 终端续聊需要多次手动配置。

**验收**　仅回环且没有既有选择时自动检测。沿用只读或停用，工具请求保留审批，终端不可用仍可用普通 Codex。对外共享不继承本机自动权限。

**复测**　使用合成 Code 索引分别验证只读、文本和 ACP。停用并重启，再切换到局域网和配对账号，核对本机的自动许可没有带过去。

[c265721](https://github.com/wang48/xwcode/commit/c265721) · [desktop-workspace.test.cjs](../xw-code-desktop/verify/desktop-workspace.test.cjs) · [windows-claude-default.mjs](../xw-code-desktop/verify/windows-claude-default.mjs) · [run-verify.mjs](../xw-code-desktop/verify/run-verify.mjs)

## external-images

阅读含外部图片的会话可能自动联系第三方，暴露访问时间和当前页面地址。

**验收**　先显示来源和站点 Cookie 提示，用户选择后只加载当前图片，不发送来源页地址。其他会话不继承选择，加载失败可重试。拒绝带内嵌凭据的网页地址，保留本地文件预览。

**复测**　用拦截网络请求的测试页面打开含两张同站图片的历史。按 Tab 和回车加载一张，确认没有打开外层链接。切到另一会话，模拟图片请求失败再重试。

对照 [25fcefa](https://github.com/wang48/xwcode/commit/25fcefa) · [file-preview.test.mjs](../xw-code-web/app/scripts/file-preview.test.mjs) · [e2e-session-folds.mjs](../xw-code-web/scripts/e2e-session-folds.mjs)

## desktop-permissions

桌面设置与工作区共用浏览器会话。切换页面或服务后，旧页面发起的本机操作可能仍然返回信息。

**验收**　维护操作只接受当前设置页主框架。诊断、截图和登录都核对调用页面，登录回执还须匹配当前服务。工作区仅按需放行剪贴板写入和本地网络访问。隔离的 RTC 页面拒绝浏览器权限、弹窗和导航。外部链接只接收无内嵌凭据的 HTTP 或 HTTPS 地址。

对照 [25fcefa](https://github.com/wang48/xwcode/commit/25fcefa) · [desktop-workspace.test.cjs](../xw-code-desktop/verify/desktop-workspace.test.cjs) · [renderer-permissions.test.cjs](../xw-code-desktop/verify/renderer-permissions.test.cjs) · [web-response.test.cjs](../xw-code-desktop/verify/web-response.test.cjs)

## host-diagnostics

本机诊断和管理接口仅监听回环地址时，仍要区分浏览器请求的来源。版本探测或运行出错时，原始错误可能包含本机私有信息。

**验收**　仅接受实际监听端口的 127.0.0.1 或 localhost，校验浏览器来源，保留本机工具访问及管理令牌和操作确认。禁止缓存响应，诊断错误使用固定分类，不回显原始异常或命令错误输出。

对照 [25fcefa](https://github.com/wang48/xwcode/commit/25fcefa) · [standalone.test.ts](../xw-code-host/test/standalone.test.ts) · [loopback-http.test.ts](../xw-code-host/test/loopback-http.test.ts) · [inventory.test.ts](../xw-code-host/test/inventory.test.ts)

## web-response-policy

自建入口的页面可能被嵌入其他网站，私有接口响应可能被缓存。转发失败或记录启动信息时可能暴露上游连接细节。

**验收**　桌面内置和独立 Web 都拒绝框架嵌入、类型嗅探和发送来源页地址。接口和健康检查响应禁止缓存，带摘要的静态资源保留长期缓存。代理错误使用固定提示，启动日志只保留后端来源。

对照 [25fcefa](https://github.com/wang48/xwcode/commit/25fcefa) · [web-response.test.cjs](../xw-code-desktop/verify/web-response.test.cjs)

## mobile-share

回复的分享按钮仅复制文字，支持系统分享的手机也无法选择分享目标。

**验收**　有 Web Share 支持时由用户点击打开系统分享面板，进行中不重复打开；取消不复制或报错，不支持时继续复制回复。

**复测**　在支持 Web Share 的手机浏览器中点回复下方的分享，先取消并确认剪贴板未改变，再选择自己的应用目标。内网 HTTP 或不支持该 API 时确认显示复制结果。

对照 [3b09452](https://github.com/wang48/xwcode/commit/3b09452) · [e2e-mobile-media.mjs](../xw-code-web/scripts/e2e-mobile-media.mjs)

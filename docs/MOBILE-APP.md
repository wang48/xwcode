# 在 Android 和 iPhone 上使用 XW Code

两个 App 都直接加载你部署的移动网页。登录、电脑列表、聊天和图片附件由同一个 Web 客户端提供。更新服务器上的网页后，手机重新打开即可加载新版本。

首版采用 Android WebView 和 iOS WKWebView。用户可以输入任意一台自己的 XW Code 服务器，网页、登录 API 和 WebSocket 沿用该服务的域名和端口。如果将来要把 React 前端随 App 分发，并在两端共用原生插件，可以采用 Capacitor，届时需要适配本地网页到自托管服务的跨域连接。Capacitor 的标准流程会将构建产物同步进两端工程，配置项 `server.url` 用于开发时热重载。[构建流程](https://capacitorjs.com/docs/basics/workflow) · [配置说明](https://capacitorjs.com/docs/config)

## 连接手机

1. **准备电脑。** 首次使用，在一台常开的电脑上点「允许其他设备访问这台电脑 → 自建登录地址 → 连接手机和其他电脑」。已有本机工作区时，打开「设置 → 我的电脑 → 连接手机」。让手机和电脑连入同一个可信 Wi-Fi 或 Tailscale 网络，核对网络范围后确认允许其他设备登录。[连接步骤](SERVER-MANAGEMENT.md#设置第一台电脑并连接手机)
2. **打开登录页。** 用手机相机扫码会打开浏览器。使用 App 时，在连接页粘贴完整登录地址（含协议和端口），点「下一步」。如果已有独立部署的入口，直接用它的地址。iPhone 首次连接局域网时，允许访问本地网络。
3. **登录后选择在线电脑。** 核对地址和账号。二维码不含密码，在提供地址的电脑上点「显示密码」，在手机输入。浏览器和 App 各自登录一次，App 会记住成功连接的地址。

公网使用 HTTPS。内网 HTTP 仅用于确认可信的网络。使用 Tailscale 时，先确认两端已连接，再核对电脑实际的 Tailscale IP。地址属于 `100.64.0.0/10` 本身无法证明隧道已连接。

点会话列表顶部的电脑名或聊天页的电脑图标切换。多台电脑有可查看的会话时，可选「全部电脑」按项目查找。电脑名旁的信息按钮可查看连接详情、重新检查离线电脑或单独断开连接。

**再添加一台电脑**时，在手机的电脑列表里点「添加电脑」。到要添加的电脑上打开桌面版，点「允许其他设备访问这台电脑 → 通过已有账号共享」，用同一个地址和账号登录，再点「允许远程访问这台电脑」并确认。手机上的指引会在前台查找新上线的电脑。看到电脑名后点「查看电脑列表」，也可以点「刷新电脑列表」手动检查。手机不能代替电脑授权。

**接着聊 Claude 桌面端的本地项目**。仅本机自动启用的 Code 项目不会自动共享给手机。请在原电脑打开「设置 → 我的电脑」，在「Claude 桌面端」一行点「启用」，核对账号和权限后确认。

在手机上选择这台电脑，搜索「桌面端」，点会话标题核对目录和会话 ID。显示「仅查看」时不能发送。「可文字续聊」可以接着发消息，手机新建会话需要「可使用工具」。等任务和审批结束后点标题，选「交还 Claude 输入」，回到原电脑的 Code 标签页核对最新消息。手机不会启动电脑上的应用。官方窗口与实体手机的双向续聊仍待[实机验收](COMPATIBILITY.md#claude-的交还与恢复)。

换网络、解锁或回到前台后，等连接恢复并核对最新一轮，再发送或审批。过期的审批需在当前会话重新确认，发送结果不明时先核对历史，避免重复提交。系统可能暂停后台页面。网页推送和离线外壳依赖浏览器支持及安全上下文，详见[手机主屏应用与通知](../xw-code-web/DEPLOYMENT.md#手机主屏应用与通知)。

在网页的电脑列表中点「更换地址」，或在登录页点「已保存的地址」，就能管理登录地址。iPhone 也可以长按主屏幕上的 XW Code 图标，点「切换服务器」。外观默认跟随系统，可在网页的外观设置中选择浅色或深色。要在开发环境验证界面，可以在服务地址末尾加上 `/?mock=1`。

如果连接失败，地址框会显示刚才尝试的服务器地址，省略配对链接中的路径和参数。点「重试连接」会重新请求原链接。编辑地址后，按钮会变回「下一步」，只使用新输入的内容。需要保留配对信息时，请重新粘贴完整链接。

切换服务器前，如果还有未发送的内容，请先保存或选择取消，确认离开会丢弃草稿。Android 系统返回键会先关闭会话信息或其他弹窗，再退回会话列表。旧网页无法报告草稿状态时，新版 App 也会询问是否离开。iPhone 只在目标页面加载成功后记住新地址。会话中需要新窗口打开的链接交给系统浏览器，当前聊天和草稿保留；无法打开时可关闭提示继续操作。

回复下方的「分享」在浏览器支持时打开系统分享面板；取消不会复制内容，不支持时会复制回复。文件或图片预览读取失败后，可点「重试读取」留在原预览重新加载。待发送图片无法预览时，请移除后重新选择。

Android 的网页进程被系统终止时，App 会返回连接页，显示原地址并提供重试，不会自动重复发送消息。进程中的未发送草稿可能已被系统清除。

草稿保存在当前页面的内存中，不会自动同步到其他设备。关闭 App 或系统回收进程前请另行保存重要内容。要获得完整保护，请同时更新 Web 和原生 App。

## 构建两端共用的连接页

首次构建或更新连接表单后，先从仓库根目录执行以下命令。它把 Web 自带的登录组件和样式打成一个本地 HTML，供用户在尚未连接服务器时填写地址。

```sh
cd xw-code-web/app
npm ci
npm run build:mobile-connect
```

## Android 调试包

安装 JDK 17 和 Android SDK Platform 34、Build Tools 34.0.0。用 Android Studio 打开 `xw-code-android`，或在仓库根目录执行以下命令。

```powershell
cd xw-code-android
.\gradlew.bat assembleDebug
```

macOS 或 Linux 使用 `sh gradlew assembleDebug`。将 `app/build/outputs/apk/debug/app-debug.apk` 复制到手机安装，或连接开启 USB 调试的手机后运行 `adb install -r app/build/outputs/apk/debug/app-debug.apk`。网页由 Android System WebView 渲染，请使用支持当前网页的新版 WebView。

## iPhone 调试版

在 Mac 上用 Xcode 打开 `xw-code-ios/XWCode.xcodeproj`，选择 `XWCode` scheme 和一台 iPhone 模拟器，点 Run 即可启动。安装到自己的 iPhone 时，在 Target 的 **Signing & Capabilities** 选择开发团队，再选择已连接的 iPhone 运行。若 Xcode 提示标识符已被占用，将 Bundle Identifier 改为开发团队自己的唯一标识符。

在 Xcode 27 的 Device Hub 里，如果点输入框后只看到底部工具条，保持输入框有焦点，从 **Device → Keyboard → Toggle Software Keyboard** 调出屏幕键盘。若菜单还提供 **Simulate Hardware Keyboard**，可取消勾选后再点输入框。[Apple 的 Device Hub 操作说明](https://developer.apple.com/documentation/xcode/interacting-with-your-app-in-device-hub)

验证软键盘布局时，可在演示模式下做两次横屏操作。先在地址框输入演示网址，保持键盘展开，转为横屏后直接点「下一步」。再打开会话输入草稿，切到后台后返回，确认草稿仍在、输入框紧贴键盘上方。转为横屏后点一次发送，确认消息已出现在会话中，输入框已清空。

在仓库根目录也可以构建模拟器版本。

```sh
xcodebuild -project xw-code-ios/XWCode.xcodeproj -scheme XWCode \
  -configuration Debug -destination 'generic/platform=iOS Simulator' build
```

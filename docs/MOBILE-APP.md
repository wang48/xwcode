# 在 Android 和 iPhone 上使用 XW Code

两个 App 都直接加载你部署的移动网页。登录、主机列表、聊天和图片附件由同一个 Web 客户端提供。更新服务器上的网页后，手机重新打开即可加载新版本。

首版采用 Android WebView 和 iOS WKWebView。用户可以输入任意一台自己的 XW Code 服务器，网页、登录 API 和 WebSocket 沿用该服务的域名和端口。如果将来要把 React 前端随 App 分发，并在两端共用原生插件，可以采用 Capacitor，届时需要适配本地网页到自托管服务的跨域连接。Capacitor 的标准流程会将构建产物同步进两端工程，配置项 `server.url` 用于开发时热重载。[构建流程](https://capacitorjs.com/docs/basics/workflow) · [配置说明](https://capacitorjs.com/docs/config)

## 连接手机

1. 在电脑端「设置 → 本机服务」开启服务和局域网访问。手机连接同一可信 Wi-Fi，复制「设备配对」里的网址。使用自托管服务时，复制平时在手机浏览器里访问的 HTTPS 地址。
2. 在手机 App 的网页连接表单里粘贴完整地址（含协议和端口），点「连接服务器」。iPhone 首次连接局域网时，允许访问本地网络。
3. 用服务账号登录，选择在线主机，打开已有会话。App 会记住服务器，登录状态由该服务器的网页保存在 App 内。浏览器和 App 首次登录各自独立。

在网页的主机菜单中点「切换服务器」，或在登录页点「管理服务器」，就能重新填写地址。iPhone 也可以长按主屏幕上的 XW Code 图标，点「切换服务器」。外观默认跟随系统，可在网页的外观设置中选择浅色或深色。要在开发环境验证界面，可以在服务地址末尾加上 `/?mock=1`。

切换服务器前，如果还有未发送的内容，请先保存或选择取消，确认离开会丢弃草稿。Android 系统返回键会先尝试关闭弹窗或退回会话列表。旧网页无法报告草稿状态时，新版 App 也会询问是否离开。iPhone 只在目标页面加载成功后记住新地址。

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

在仓库根目录也可以构建模拟器版本。

```sh
xcodebuild -project xw-code-ios/XWCode.xcodeproj -scheme XWCode \
  -configuration Debug -destination 'generic/platform=iOS Simulator' build
```

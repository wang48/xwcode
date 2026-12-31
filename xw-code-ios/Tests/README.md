# iOS 原生导航回归

`BrowserNavigation.swift` 在真正的 WKWebView 中运行本地 HTTP 测试服务，检查失败地址不会覆盖已保存入口、重试保留配对请求、切换服务的草稿确认，以及新窗口链接不会替换聊天。外部应用打开接口使用可控回调，覆盖成功、失败和页面切换后的延迟结果；不实际打开 Safari，也不访问真实账号。

需要 macOS、Xcode 和已安装的 iOS 模拟器运行时。先从仓库根目录构建连接页：

```sh
npm --prefix xw-code-web/app run build:mobile-connect
```

下面复制一份独立工程，将测试入口替换为它的 `AppDelegate.swift`，并使用独立的 Bundle Identifier。正式工程不会改动。

```sh
test_root=$(mktemp -d "${TMPDIR:-/tmp}/xw-native-navigation.XXXXXX")
cp -R xw-code-ios "$test_root/"
mkdir -p "$test_root/xw-code-mobile-web"
cp xw-code-mobile-web/connect.html xw-code-mobile-web/shell.js "$test_root/xw-code-mobile-web/"
cp xw-code-ios/Tests/BrowserNavigation.swift "$test_root/xw-code-ios/XWCode/AppDelegate.swift"
xcodebuild -project "$test_root/xw-code-ios/XWCode.xcodeproj" -scheme XWCode \
  -configuration Debug -destination 'generic/platform=iOS Simulator' \
  -derivedDataPath "$test_root/derived" \
  PRODUCT_BUNDLE_IDENTIFIER=do.xw.code.mobile.navigation-tests CODE_SIGNING_ALLOWED=NO build
```

用 `xcrun simctl list runtimes` 和 `xcrun simctl list devicetypes` 查看本机可用标识。以下示例使用 iOS 27.2 的 iPhone 17e；按本机安装情况替换两个标识。创建新的模拟器，避免影响日常使用的 App 数据。

```sh
test_device=$(xcrun simctl create 'XW Code Navigation QA' \
  com.apple.CoreSimulator.SimDeviceType.iPhone-17e com.apple.CoreSimulator.SimRuntime.iOS-27-2)
xcrun simctl boot "$test_device"
xcrun simctl bootstatus "$test_device" -b
xcrun simctl install "$test_device" "$test_root/derived/Build/Products/Debug-iphonesimulator/XWCode.app"
xcrun simctl launch --console-pty "$test_device" do.xw.code.mobile.navigation-tests
```

成功时输出 `PASS WKWebView server persistence, retry and draft guard` 并退出；断言失败会输出具体原因。测试结束后清理本次创建的模拟器：

```sh
xcrun simctl shutdown "$test_device"
xcrun simctl delete "$test_device"
```

临时工程路径保存在 `$test_root`，可保留构建日志排查失败。实体 iPhone 的系统浏览器切换、软键盘、后台恢复和低内存回收仍需按 [手机说明](../../docs/MOBILE-APP.md) 手工验收。

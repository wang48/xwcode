<h1 align="center">
  <img src="xw-code-web/app/public/favicon.svg" width="56" height="56" alt=""><br>
  XW Code
</h1>

<p align="center">
  <strong>在电脑上写代码，在手机上接着聊</strong><br>
  用 XW Code 管理 Codex、Claude Code 和 DeepSeek Harness 会话。<br>
  可以只在本机使用，也可以用一个自建账号连接多台电脑。
</p>

<p align="center">
  <a href="https://github.com/wang48/xwcode/releases"><strong>下载桌面版</strong></a> ·
  <a href="#开始使用">开始使用</a> ·
  <a href="#支持的编程工具">兼容性</a> ·
  <a href="#用-docker-compose-部署服务端">自托管</a> ·
  <a href="https://xw.do/">官网</a> ·
  <a href="README.en.md" lang="en">English</a>
</p>

<p align="center">
  <a href="docs/screenshots/desktop-dark-chat.png"><img src="docs/screenshots/desktop-dark-chat.png" width="72%" alt="桌面端按项目排列的会话和当前对话"></a>
  <a href="docs/screenshots/mobile-dark-sessions.png"><img src="docs/screenshots/mobile-dark-sessions.png" width="21%" alt="手机端的项目和会话列表"></a>
</p>

- **按项目找会话**。搜索标题，查看历史和任务进度。点会话标题可核对电脑、项目目录和会话 ID。
- **在手机上回复**。用浏览器打开原会话，补充要求。在支持审批的会话里，可以确认或拒绝工具请求。
- **切换电脑**。连接多台电脑后，选「全部电脑」可跨电脑查找会话。切回时，当前页面会保留每台电脑上次打开的会话和草稿。刷新或退出前请保存草稿。

会话和文件预览中的外部图片默认不加载。先核对按钮上的站点，再按需加载单张图片。该站点会看到你的网络地址，也可能收到浏览器已有的 Cookie。

## 开始使用

从 [GitHub Releases](https://github.com/wang48/xwcode/releases) 下载候选版，可用同一版本的 `SHA256SUMS.txt` 核对文件。在运行项目的电脑上准备好[要用的编程工具](#支持的编程工具)。

- **Windows x64** 提供安装版（Setup）和便携版（portable），均未签名。
- **macOS** 按 Apple 芯片（arm64）或 Intel（x64）选择 DMG 或 ZIP。应用使用临时签名，未经 Apple 公证。

在 Windows 上，桌面版会为 DeepSeek Harness 和受支持的 Codex 桌面版准备独立运行文件，方便原应用更新。运行副本需要额外磁盘空间。等任务结束后重启 XW Code 即可载入新版。[更新本机 Agent](xw-code-desktop/README.md#更新本机-agent)

### 先在本机使用

打开桌面版，点 **「使用这台电脑」**。首次使用会创建仅本机可访问的工作区，无需填写登录地址。选择项目，打开已有会话或新建会话。

首次直接自建登录地址时，桌面版默认使用端口 `6651`。已有配置和从本机工作区开启局域网访问时沿用保存的端口，可在「设置 → 自建登录地址 → 网络设置」修改。

XW Code 会复用已运行的本机服务。已配对的电脑可直接连接本机 Host，即使远程登录地址离线或共享已暂停，也能打开本机工作区。模型调用仍取决于各工具的网络和登录状态。

升级或重装时保留原数据目录，XW Code 会尝试恢复上次的工作区和已开启的服务。手动关闭的服务和已暂停的共享会保持原状。恢复时端口被占用会显示错误并保留应用窗口，可在「设置 → 自建登录地址 → 网络设置」修改端口后重试。

新建会话时，核对电脑、来源和完整路径。新建窗口会分别记住各来源选择的目录，关闭窗口后不再保留。切换到不同路径时需重新选择目录。

归档和恢复会同步更新侧栏、首页和搜索结果。在成功提示中点「撤销」即可撤回操作。提示关闭后，仍可从侧栏的「已归档会话」查找并恢复。

### 用手机接着聊

编程工具在原电脑上运行。远程使用时，请保持电脑开机、联网并运行 XW Code。

1. **在电脑上允许连接**。让两台设备连上同一个可信 Wi-Fi 或 Tailscale 网络。打开「设置 → 我的电脑 → 连接手机」。首次启动也可以选「允许其他设备访问这台电脑 → 自建登录地址」，再选「连接手机和其他电脑」。核对网络范围，保存草稿并等任务结束后，再允许其他设备登录。
2. **在手机上登录**。用相机扫码，在浏览器核对地址和账号。HTTP 不加密登录信息，使用内网 HTTP 时，请先确认网络可信再勾选确认框。电脑上点「显示密码」，在手机上输入密码。二维码不含密码。
3. **打开原会话**。电脑显示「已上线」后，在手机点电脑名，按项目查找会话。[连接指南](docs/SERVER-MANAGEMENT.md#设置第一台电脑并连接手机)

使用支持 Web Push 的浏览器，通过受信任的 HTTPS 地址登录后，可订阅任务完成和待审批提醒。iPhone 需 iOS 16.4 或更高版本，并从主屏幕打开。[主屏幕与通知](xw-code-web/DEPLOYMENT.md#手机主屏应用与通知)

手机浏览器可直接使用。仓库还提供可自行构建的 Android 和 iPhone 客户端，输入完整登录地址即可加载同一移动网页。App 和浏览器分别登录。[手机端构建与试用](docs/MOBILE-APP.md)

回复下方的「分享」可调用浏览器支持的系统分享面板，不支持时复制回复。文件预览读取失败后可在原处重试。Android 返回键会先关闭会话信息等浮层；iPhone App 中需要新窗口打开的会话链接交给系统浏览器，保留当前聊天和草稿。

### 添加另一台电脑

在已登录的电脑上打开「设置 → 我的电脑 → 从这台电脑连接其他设备 → 添加另一台电脑」，复制登录地址。已有[独立部署的服务](#用-docker-compose-部署服务端)时直接用它的地址。

- **共享这台电脑**。在新电脑上选「允许其他设备访问这台电脑 → 通过已有账号共享」，用同一地址和账号登录。核对账号和权限，再点「允许远程访问这台电脑」并确认。该账号下的设备可查看共享会话、发送消息和执行任务。
- **只访问其他电脑**。选「从这台电脑连接其他设备」。登录不会开启本机共享。点手机上的电脑图标或桌面侧栏的电脑名即可切换。
- **停止共享**。退出登录不会停止共享。在加入账号的电脑上点「停止共享」可暂停远程访问，保留配对和本地历史。会话服务重启可能中断任务，请先等任务结束。要关闭桌面版提供的局域网登录入口，在提供地址的电脑上打开「设置 → 自建登录地址」，关闭「允许局域网设备连接」并保存重启。这会影响所有依赖该入口的设备。[断开、停止共享与解除配对](docs/SERVER-MANAGEMENT.md#断开停止共享与解除配对)

使用 RC.27 时，共享和访问其他电脑的入口分别叫「添加这台电脑」和「使用其他电脑」。

每台电脑分别尝试 WebRTC 直连，必要时使用中继。电脑详情中可查看实际路径。旧版 Relay 可能一次只能连接一台电脑。[切换与连接详情](docs/SERVER-MANAGEMENT.md#同时连接多台电脑)

## 支持的编程工具

可用操作取决于原电脑上的工具版本、登录状态和权限。

- **Codex** 需要可用的 Codex App Server、模型和已授权的工作区。可新建或继续会话、查看历史和进度。
- **Claude Code** 支持新建会话和审批工具调用，需登录官方 CLI 并另装 ACP 适配器（`@agentclientprotocol/claude-agent-acp`）。
- **DeepSeek Harness（DSH）** 需要本机可加载的 Harness 或已授权的插件。可新建或打开会话、发送文字和图片、查看回复。

**Claude 桌面端**只显示能核实的本地 Code 项目，不导入普通聊天。搜索「桌面端」可找回会话。缺少兼容的 CLI 时可能只能查看。启用文字续聊后，已登录的兼容 CLI 可以在原会话发送文字，文字模式不支持工具或附件。请先结束原任务并关闭占用会话的 Code 标签页。与官方原窗口双向续聊仍待实测。[兼容性与验证范围](docs/COMPATIBILITY.md#claude-的交还与恢复)

**本机与远程权限**。仅在本机使用且没有已保存的选择时，XW Code 默认尝试检测 Claude 桌面端 Code 项目并启用 Codex 本机终端连接。手机访问 Code 项目需在原电脑的「设置 → 我的电脑 → Claude 桌面端」单独授权。局域网或远程配对的 Codex 终端连接也需单独设置。

## 用 Docker Compose 部署服务端

桌面版可以提供登录地址。需要独立运行 Web 和 Relay 时，在 `xw-code-web/app/deploy/.env` 填入账号和至少 12 个字符的密码。两种 Compose 配置默认只监听 `127.0.0.1`，旧部署升级时也要检查 `DSH_WEB_BIND`。

以下示例只适用于可信的 Tailscale 网络。把两处 IP 换成服务器的实际 Tailscale IPv4，限制允许访问的设备。HTTP 本身不加密登录信息。

```dotenv
DSH_SERVER_ACCOUNT=you@example.com
DSH_SERVER_PASSWORD=
DSH_WEB_BIND=100.75.10.2
DSH_WEB_PORT=8080
DSH_SERVER_PUBLIC_URL=http://100.75.10.2:8080
```

从仓库根目录启动服务。

```sh
cd xw-code-web/app/deploy
docker compose up -d --build
```

在浏览器打开配置的地址登录，再将运行编程工具的电脑配对到同一地址。公网部署请使用 HTTPS 并转发 WebSocket。升级以上双容器部署时保留 `server-data` 数据卷。[主机配对](xw-code-host/README.md) · [部署与排障](xw-code-web/DEPLOYMENT.md)

## 项目说明

XW Code 使用 DSH Remote 的 Host 运行时、协议和 Relay。项目自身代码采用 MIT 许可。[上游与归属](docs/UPSTREAM.md) · [许可证](LICENSE) · [参与开发](CONTRIBUTING.md)

[运行与资源审查](docs/RUNTIME-REVIEW.md)记录临时进程回收、Windows 运行副本、历史缓存和依赖更新的修复与验证范围。

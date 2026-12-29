<h1 align="center">
  <img src="xw-code-web/app/public/favicon.svg" width="56" height="56" alt=""><br>
  XW Code
</h1>

<p align="center">用一个自建账号管理多台电脑，在手机上接着聊。Codex、Claude Code 和 DeepSeek Harness（DSH）在各自的电脑上运行。</p>

<p align="center">
  <a href="https://github.com/wang48/xwcode/releases"><strong>下载桌面版</strong></a> ·
  <a href="#用-docker-compose-部署服务端">Docker Compose</a> ·
  <a href="https://xw.do/">官网 xw.do</a> ·
  <a href="README.en.md" lang="en">English</a>
</p>

## 先在本机使用

打开桌面版，点 **「使用这台电脑」**。首次使用会自动建立仅本机可访问的工作区，无需填写登录地址。已配对的电脑直接连接本机 Host，即使远程登录地址离线或共享已暂停，也可以打开本机工作区。升级或重装后，只要保留原数据目录，XW Code 会尝试恢复上次的工作区和已开启的服务。手动停用的服务会保持关闭。

## 用手机接着聊

1. 在一台常开的电脑上点 **「允许其他设备访问这台电脑 → 自建登录地址」**，选「连接手机和其他电脑」。如果已在本机工作区，打开「设置 → 我的电脑 → 连接手机」。核对可信网络后，确认允许其他设备登录。[连接步骤](docs/SERVER-MANAGEMENT.md#设置第一台电脑并连接手机)
2. 让手机和电脑连上同一个可信 Wi-Fi 或 Tailscale 网络。用手机相机扫码，核对地址、账号和网络。电脑上点「显示密码」，在手机上输入密码登录。二维码不含密码。
3. 电脑显示 **「已上线」** 后，在手机上点电脑名，按项目打开原会话。保持电脑开机并运行 XW Code。

### 已有登录地址

**要让手机访问第二台电脑**，在已登录的电脑上打开「设置 → 我的电脑 → 从这台电脑连接其他设备」，点「添加另一台电脑」复制地址。在第二台电脑上点「允许其他设备访问这台电脑 → 通过已有账号共享」，用同一地址和账号登录，核对信息后点「允许远程访问这台电脑」并确认。已有[独立部署的服务](#用-docker-compose-部署服务端)也可以直接用这一步。

**只想打开其他电脑的会话**，选「从这台电脑连接其他设备」。登录不会开启本机共享。点手机上的电脑图标或桌面侧栏的电脑名即可切换。同一页面内各台电脑保留各自的会话和草稿。[切换电脑](docs/SERVER-MANAGEMENT.md#同时连接多台电脑) · [断开与停止共享的区别](docs/SERVER-MANAGEMENT.md#断开停止共享与解除配对)

每台电脑独立尝试 WebRTC 直连，必要时走中继。电脑详情显示实际路径。退出登录会保留已开启的共享。要停止远程访问，在已加入账号的那台电脑上点「停止共享」。

如果服务使用 HTTPS，还可以把 XW Code 添加到手机主屏幕，开启任务完成和待批准提醒。[主屏幕安装与通知](xw-code-web/DEPLOYMENT.md#手机主屏应用与通知)

也可以安装 Android 或 iPhone 客户端。首次打开时粘贴同一个服务地址，就能在 App 里使用移动网页版。[手机壳构建与试用](docs/MOBILE-APP.md)

[桌面端截图](docs/screenshots/desktop-dark-chat.png) · [手机端截图](docs/screenshots/mobile-dark-sessions.png) · [连接指南](docs/SERVER-MANAGEMENT.md)

## 用 Docker Compose 部署服务端

在 `xw-code-web/app/deploy/.env` 填入账号和至少 12 个字符的密码。下面以可信 Tailscale 内网为例，将两处 IP 换成服务器自己的 Tailscale IPv4，并限制允许访问的设备。两种 Compose 配置默认只监听 `127.0.0.1`，旧部署升级时也要检查 `DSH_WEB_BIND`。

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

在浏览器打开配置的地址登录，再将运行 Agent 的电脑配对到同一地址。公网部署请使用 HTTPS 并转发 WebSocket，升级时保留 `server-data` 数据卷。[主机配对](xw-code-host/README.md) · [部署与排障](xw-code-web/DEPLOYMENT.md)

## 项目说明

仅本机使用时，XW Code 默认尝试显示可核实的 **Claude 桌面端 Code 项目**，并开启 **Codex 本机终端连接**。已有设置会保留。要让手机查看 Code 项目，请在原电脑的「设置 → 我的电脑」中单独启用「Claude 桌面端」，核对账号和权限后确认。开启局域网访问时，Codex 终端连接也需单独设置。

新建会话时先核对电脑、来源和完整路径。新建窗口会分别记住各来源选择的目录，关闭后不保留。切换到不同路径时需要先选择目录。归档和恢复会同步更新侧栏、首页和搜索，成功提示中可点「撤销」。提示关闭后，仍可从侧栏「已归档会话」查找并恢复。

搜索「桌面端」可找回 Code 会话。兼容且已登录的官方 CLI 支持文字续聊，新建和工具审批需另装 ACP 适配器。官方 Code 原窗口与 XW Code 的双向续聊仍待实测。[支持条件和验证范围](docs/COMPATIBILITY.md#claude-的交还与恢复)

XW Code 使用 DSH Remote 的 Host 运行时、协议和 Relay。项目自身代码采用 MIT 许可。[上游与归属](docs/UPSTREAM.md) · [许可证](LICENSE) · [参与开发](CONTRIBUTING.md)

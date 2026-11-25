# Windows 桌面发行验证

在独立工作目录、测试账号和测试主机上验证。构建顺序见[桌面 README](../xw-code-desktop/README.md)。以下命令在 `xw-code-desktop/` 下执行。

```powershell
npm run prepare
npm run verify
npm run pack:dir
node scripts/audit-distribution.mjs --unpacked release/win-unpacked
$env:DSH_DESKTOP_VERIFY_EXE = (Resolve-Path 'release/win-unpacked/XW Code.exe').Path
$env:DSH_DESKTOP_VERIFY_SANDBOX = '1'
npm run verify
Remove-Item Env:DSH_DESKTOP_VERIFY_EXE
Remove-Item Env:DSH_DESKTOP_VERIFY_SANDBOX
npm run pack:nsis
Get-FileHash -Algorithm SHA256 release/*.exe
```

验证脚本会创建自己的配置目录并检查本地 Web、Relay、会话主机和退出流程。脚本默认使用 `--no-sandbox`；上面的打包程序验收通过环境变量启用 Chromium 沙箱，贴近日常启动方式。发布者还应实际运行安装包，在普通桌面配置下核对以下项目。

- **全新安装**。安装向导、可执行文件、窗口、程序图标、快捷方式及卸载项显示 XW Code。默认沙箱模式可以启动并完成首次登录。
- **已有用户升级**。在测试账号准备旧版设备与本地配置。升级后同一账号、主机身份和已有会话仍可打开；避免在真实运行中的主机上做此项测试。
- **跨设备**。手机在可信网络登录，进入指定主机，查看历史、发送测试消息并切回桌面。使用合成会话确认 Codex 分支、接回与交还三个入口各自对应预期行为。
- **分发内容**。核对最终解包目录中的 Relay、Web、真实 Host 和许可证，并记录安装包实际 SHA256 及代码签名状态。关闭托盘进程、卸载程序，检查后台服务正常清理。

电子签名、安装向导及真实手机网络连接需在相应环境单独验证，不能从源码测试结果推断。

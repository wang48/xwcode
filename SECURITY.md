# 安全政策

## 报告漏洞

优先使用仓库启用的 GitHub 私密漏洞报告功能，或联系维护者的私密渠道。请附上影响版本、复现条件及影响范围；清除账号密码、设备私钥、会话内容和访问令牌后再提供诊断材料。

## 部署边界

- 浏览器通过同源 Web 入口登录 Relay，已授权的 Host 连接同一 Relay。浏览器与 Host 的会话数据由 Noise 加密，登录凭据仍依赖浏览器与 Server 之间的传输安全。
- Windows 局域网模式会开放选定 Web 端口；内置 Relay 保持回环监听。只在可信局域网使用明文 HTTP。跨公网访问时，在 Web 前配置 HTTPS 反向代理，并转发 WebSocket。[服务设置](docs/SERVER-MANAGEMENT.md) · [容器部署](xw-code-web/DEPLOYMENT.md)
- 桌面应用数据目录包含本地登录和设备身份信息。浏览器保留设备凭据与已访问会话的本地数据。备份这些目录或分享浏览器配置文件时，请按账号凭据对待。
- Agent 使用主机上自己的凭据和权限。远程客户端可触发主机授权范围内的 Agent 操作。向其他人开放账号或工作区前，请检查主机的 Agent 配置。
- Electron 的生产窗口使用上下文隔离及沙箱。请在正式发行环境完成桌面正常启动验证。[桌面验证](docs/DESKTOP-VERIFICATION.md)

## RC.30 安全检查

- **桌面权限**。维护操作需要当前设置页。本机登录和截屏在异步操作完成后再次检查发起页面。只有配对页可以请求摄像头视频。隔离的 RTC 窗口拒绝网页权限申请。请继续只连接可信服务。[桌面权限回归](docs/REGRESSIONS.md#desktop-permissions)
- **会话和文件**。外部图片逐张确认，加载时不发送当前页面地址。目标站点仍可能通过网络地址、链接参数或已有 Cookie 识别访问者。切换工作区时关闭旧预览。[外部图片回归](docs/REGRESSIONS.md#external-images)
- **Web 与移动端**。构建时为启动脚本生成摘要，桌面设置只执行随包脚本。自建入口拒绝网页嵌入，私有接口响应禁止缓存。离线缓存仍保存应用外壳。独立反向代理需要保留这些限制。更新移动端离线页需重新构建客户端。[部署说明](xw-code-web/DEPLOYMENT.md)
- **Host**。回环接口检查地址、端口和浏览器来源，管理令牌与操作确认仍然必需。这些检查无法区分同一电脑上的本地进程。部分错误只返回类别，其他诊断、安装输出和本地日志仍需在分享前人工脱敏。[诊断回归](docs/REGRESSIONS.md#host-diagnostics)
- **构建与分发**。检查锁文件来源、完整性字段和 npm 已知公告，核对解包后的资源和版本。公告比对不覆盖未知问题或外部 Agent。Windows 包未签名，Mac 包使用临时签名且未公证。请从官方发布页下载，核对文件摘要。

检查参考 [Electron 安全建议](https://www.electronjs.org/docs/latest/tutorial/security)、[OWASP HTTP 响应头指南](https://cheatsheetseries.owasp.org/cheatsheets/HTTP_Headers_Cheat_Sheet.html) 和 [npm audit](https://docs.npmjs.com/cli/v11/commands/npm-audit/)。验证范围见[发布检查](docs/RELEASE-CHECKS.md)。

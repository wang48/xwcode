# XW Code Web 客户端

React + Vite 实现的浏览器控制台。手机使用会话列表和对话两级页面，桌面使用侧栏布局。两端连接同一台 Server，可以查看同一 Host 的会话、活动和工具输出。输入、模型选择和统计项取决于实际后端提供的能力。[后端支持矩阵](../../docs/COMPATIBILITY.md)

移动端的回复分享优先使用系统分享面板，不支持时复制内容。文件预览支持读取失败后原位重试，图片解码失败会显示明确提示。图片缩略图在 `createImageBitmap` 不可用时也按相同尺寸限制缩放，逐张解码并释放临时资源。

## 本地开发

从本目录执行：

```sh
npm ci
npm run dev
```

打开 [离线演示](http://127.0.0.1:5173/?mock=1) 可使用合成会话。要连接真实主机，请设置 `DSH_SERVER_BACKEND` 为 Relay 地址，`DSH_SERVER_PUBLIC_ORIGIN` 为 Relay 配置的公开 origin，然后打开开发服务器根路径。Vite 代理转发 `/api` 和 `/ws`。

```sh
npm run check
npm test
npm run build
```

## 生产部署

`dist/` 是编译好的 SPA。`server/serve.mjs` 提供静态资源并将 API、WebSocket 请求转发到 Relay。独立启动时指定不同的 Web 监听端口和 Relay 后端地址，避免反向代理指向自身。完整部署可直接按[Docker Compose 指南](../DEPLOYMENT.md)操作。

| 变量 | 用途 |
| --- | --- |
| `HOST`、`PORT` | Web 进程的监听接口与端口 |
| `STATIC_ROOT` | 构建后的 SPA 目录 |
| `BACKEND` | Web 代理要访问的 Relay HTTP 地址 |
| `DSH_SERVER_PUBLIC_URL` | Relay 校验的浏览器公开 origin，在 Relay 进程上配置 |

浏览器和 Host 之间的协议、加密及传输基于 ds-harness-remote 的 MIT 库。本仓库维护 Web 界面以及为会话交接、历史和传输所需的本地修改。[Vendor 来源](src/vendor/README.md) · [第三方许可](THIRD-PARTY-NOTICES.md)

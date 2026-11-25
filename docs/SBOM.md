# 分发依赖清单

npm lockfile 记录各组件解析的包及完整性。要生成生产依赖的 CycloneDX 清单，请从仓库根目录使用支持子 shell 的终端执行：

```sh
mkdir -p release-assets
(cd xw-code-web/app && npm sbom --package-lock-only --omit=dev --sbom-format cyclonedx) > release-assets/web.cdx.json
(cd xw-code-host && npm sbom --package-lock-only --omit=dev --sbom-format cyclonedx) > release-assets/host.cdx.json
(cd xw-code-desktop && npm sbom --package-lock-only --omit=dev --sbom-format cyclonedx) > release-assets/desktop.cdx.json
```

这些清单使用 lockfile 中的生产依赖，可能包含适用于其他平台的可选包。Electron 虽然是开发依赖，其运行时会随桌面包分发。发行安装包或镜像时，还应核对**实际产物**，另行记录 Electron 和 Chromium 版本及许可、Relay 镜像摘要、Host 运行时版本和构建产物 SHA256。上游源码导入及运行时来源见[依赖记录](UPSTREAM.md)。

桌面发行包和容器的第三方说明分别参见[桌面](../xw-code-desktop/THIRD-PARTY-NOTICES.md)、[Host](../xw-code-host/THIRD-PARTY-NOTICES.md)和[Web](../xw-code-web/app/THIRD-PARTY-NOTICES.md)的归属清单。

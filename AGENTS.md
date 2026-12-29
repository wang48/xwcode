# XW Code 项目约定

在改动对应的组件目录内工作。先读 [产品架构](docs/PRODUCT-ARCHITECTURE.md)、[使用说明](docs/SERVER-MANAGEMENT.md) 和涉及本次改动的 [回归清单](docs/REGRESSIONS.md)。清单中的短提交号可用于 `git show <sha>`，也可用 `git log -- <文件>` 查看约束的由来。早期版本随仓库快照导入，避免把导入日期当成问题发生日期。

## Git 提交署名

代用户在本仓库创建新提交（含 RC 发布提交）时，除非用户另有指定，作者和提交者均优先使用 `wang48`，邮箱沿用仓库中 `wang48` 的既有提交邮箱。合并或拣选他人提交时保留原作者署名。

提交前用 `git var GIT_AUTHOR_IDENT` 和 `git var GIT_COMMITTER_IDENT` 核对实际生效的姓名与邮箱。若与约定不符，检查环境变量覆盖，仅在本仓库用 `git config --local` 修正配置，复核后再提交。不要修改全局 Git 配置。

## 修复流程

1. 在独立配置和合成数据中复现。记录触发条件、失败表现、用户预期和受影响的客户端。优先补能重现问题的最小用例，再改实现。涉及多端时保留老客户端和旧服务的测试。
2. 搜索 [regressions.json](docs/regressions.json) 的相关条目。相同症状扩充原条，新的问题追加唯一 ID。写明预期、可运行的测试文件和唯一标题或断言。需要设备或安装环境时补手工步骤。
3. 运行 `node scripts/regressions.mjs --write`，复测相邻问题与完整用户路径。按 [贡献指南](CONTRIBUTING.md#回归清单) 运行对应套件。失败时核实原因，不用减少断言、跳过场景或延长固定等待掩盖失败。
4. 用户可见行为同步更新中英文入口和组件说明。汇报通过、失败、跳过以及模拟范围。提交前执行 `git diff --check`、`git status --short`，检查新文件和敏感数据。不要提交本机日志、凭据、会话、测试配置、安装包或带真实资料的截图。

## 历史故障形成的规则

- **电脑和权限**。区分当前查看的工作区、共享本机的账号、提供登录地址的本机服务。选择时核对地址、账号和设备身份。暂停、撤销、退出登录各自独立。仅本机的默认能力不可随 LAN 开关或配对带到其他账号。原生操作在主进程校验来源、窗口、当前授权，异步返回时再核对。见 [共享授权](docs/REGRESSIONS.md#share-consent) 和 [过期连接](docs/REGRESSIONS.md#stale-connections)。
- **会话和输入权**。使用原生线程标识，按服务、账号、设备身份和会话隔离草稿、缓存与未读。Claude Code 要核对项目和 UUID，禁止把普通桌面聊天混入 Code 项目。重试不得重复提交，离线草稿由人发送。切换、接管、停止和工具审批都要验证当前归属。见 [原生输入](docs/REGRESSIONS.md#native-input)、[桌面索引](docs/REGRESSIONS.md#claude-index) 和 [草稿](docs/REGRESSIONS.md#offline-draft)。
- **界面和性能**。概览保留高频动作，详情按需请求。后台目录刷新不能覆盖新选择。分页限制并发和保留量，滚动锚点、附件释放和空状态都要测。用真实点击验证焦点、遮挡、键盘、返回、窄屏、深浅色。见 [历史滚动](docs/REGRESSIONS.md#history-scroll)、[内存](docs/REGRESSIONS.md#memory-history) 和 [手机返回](docs/REGRESSIONS.md#mobile-back)。
- **配置和升级**。区分用户启动意图与短暂进程状态。账户和网络作为一组保存，失败可回滚。升级保留原配置目录、设备和主动关闭的选择。测试运行、停止、远端前台、旧配置和异常退出。更新校验完整安装包，真实安装和卸载在可丢弃的环境执行。见 [服务回滚](docs/REGRESSIONS.md#service-rollback)、[Windows 升级](docs/REGRESSIONS.md#windows-upgrade) 和 [校验](docs/REGRESSIONS.md#update-integrity)。
- **交付**。Web、Host、桌面资源按依赖顺序构建。图标改动检查窗口、任务栏、托盘、各尺寸透明边缘和打包后的 EXE。区分源代码测试、解包应用、真实安装升级与各平台 CI。发布时按 [发布检查](docs/RELEASE-CHECKS.md) 记录准确版本、提交和验证范围。见 [任务栏](docs/REGRESSIONS.md#windows-taskbar) 与 [托盘](docs/REGRESSIONS.md#windows-tray)。

# 真实集成与系统级变更授权清单

日期：2026-11-14。状态：**流程文档，不代表任何真实操作已执行。** 本文把“需要用户逐项批准”的事项集中列出，避免把一句“都批准”外推成真实账户、外部写或系统级授权。

关联：[项目工作入口](../AGENTS.md) · [路线图](DELIVERY_ROADMAP.md) · [隐私与行动安全](PRIVACY_AND_ACTION_SECURITY.md) · [开发工作流程](DEVELOPMENT_WORKFLOW.md)

## 1. 基本规则

1. 授权按**动作**、按**批次**生效；上一批的批准不能推导下一批。
2. 真实动作必须点名：账号、服务、对象、可见范围、最终载荷（含附件字节版本）、次数、期限、验收方式、清理方式、回退方式。
3. “测试一下”“都批准”“按计划进行”不构成真实账户或外部写授权；离线实现、文档和合成测试不受此限。
4. 任何参数变化（收件人、正文、附件、课程/作业、公开范围、对象版本）都需重新预览与批准。
5. 结果 unknown 只允许核对；不自动重发、不换通道、不换账号。
6. 删除、撤销、停用是不同动作；已发送给模型或第三方的内容不能承诺撤回。

## 2. 分阶段清单

### R5 系统与网络隔离（Windows 主机层 / WSL）

| 需点名项 | 示例 |
|---|---|
| 路线 | 专用 WSL2 发行版 / Windows 临时身份 / VM |
| 身份 | 创建哪些本地用户、密码或凭据如何保管、何时删除 |
| 根目录 | 数据根、证据目录的绝对路径与保留期限 |
| ACL / 管道 | 允许的 SID、socket/管道名称、权限 |
| 网络 | 防火墙规则、允许/拒绝目标、是否使用本地代理 |
| 模型进程 | 本地模型来源、遥测、DNS/代理、资源预算 |
| 回退 | 删除身份/规则/发行版的精确命令与核验方式 |

**不做**：管理员/SYSTEM 可读私有根、loopback 经过本地代理、程序级规则不继承子进程等上限必须写入报告，不得表述为强隔离。

GATE-01 首批 Windows 的拟定身份、目录、管道、出口判定和回退见 [首批执行范围](R5B_PERMISSION_RESEARCH.md#gate-01-windows-first-batch)。现场只用合成数据，主机、接收端地址及清理归属须按下方执行契约确认。

实际系统变更前先运行 [只读预检](R5B_PERMISSION_RESEARCH.md#gate-01-windows-preflight)。该模式不接受 `-AcceptRouteBLimits`，不要求提权，也不创建用户、规则、目录、管道或网络连接；出现 `blocked` 或 `unverified` 时先在本机正常终端复核，不进入执行开关。

<a id="gate-06a-windows-local"></a>

### GATE-06A Windows 目录权限、备份恢复和保留预览（2026-11-20）

经授权在本机固定 NTFS 卷创建独立临时根和一个 Windows 标准账户。给本轮所有者、系统和管理员设置目录权限。标准账户可读测试对照并写入测试结果目录。备份、恢复和切换只处理同一套合成数据，切换目标为临时验收用的 SQLite 登记。无真实库、网络调用或系统加密配置变更。 [Windows 目录权限](https://learn.microsoft.com/windows-server/administration/windows-commands/icacls) · [Node.js SQLite 在线备份](https://nodejs.org/download/release/latest-v24.x/docs/api/sqlite.html)

| 规则 | 验证 | 实测结果 |
|---|---|---|
| 非授权标准账户不能读取或写入私密文件 | 同一已核实身份先读取允许的对照文件，再对运行中的主库、WAL、SHM、对象、备份文件、备份对象、清单和检查点逐个打开读写句柄 | 8 个文件的 16 次尝试均收到权限拒绝。活动、备份、检查点、对象和恢复五个目录均拒绝创建文件 |
| 活动库可在线备份并复核内容 | 写连接仍打开且 WAL/SHM 存在时做一次 SQLite 备份，并备份一份库外合成对象，登记两份文件的 SHA-256 | 恢复库通过完整性、外键和 schema 36 核验。库外对象摘要匹配，原库和备份主文件摘要保持一致 |
| 失败或旧检查点不得切换活动库 | 验证截断备份、旧一代登记和故意损坏的 SQLite。再验证健康备份，最后推进临时活动库登记 | 三个反例均被拒，登记保持第 1 代。健康备份通过完整复核后才切换到第 2 代 |
| 保留预览只列出符合条件的终态记录 | 对照源库和恢复库，核对默认窗口、墓碑、结果未知、待核验、未决通知和活动计划 | 两库预览一致，行动计划默认 90 天，只有一条已核验到期计划计入候选。两条未决证据与一条墓碑仍可核对，物理删除入口未启用 |
| 记录本机静态保护和回退 | 只读核验 BitLocker。按 SID 和目录归属清理，独立复核资源 | D 盘 BitLocker 为关闭，卷完整解密。验收账户、进程、临时数据根均已清理 |

首轮修正测试夹具中 SQLite 返回的未定义字段比较，第二轮补齐普通账户执行探针的权限和进程启动设置。两轮均回退后再复跑。隔离家目录和临时数据根运行了 4 个文件的 27 项回归。生产运行配置和 schema 无改动。

```powershell
node .\node_modules\vitest\vitest.mjs run --no-cache test/integration/gate06BackupRestore.test.ts test/integration/forget.test.ts test/application/retentionPlanner.test.ts test/entries/retentionPlan.test.ts --reporter=dot
```

本批完成临时根的跨身份 ACL 和合成数据恢复现场子项。检查点与活动库切换随后补充了下方合成演练。

<a id="gate-06a-checkpoint-switch-offline"></a>

### GATE-06A 独立检查点与活动库切换（L0，2026-11-20）

从同一临时 SQLite 库生成遗忘前后的合成备份。将检查点和活动库登记放在恢复包外的另一个临时 SQLite 库，由单独启动的恢复进程核验。测试把恢复包的登记及数据文件一起换回旧版，并在另一次恢复中于切换事务提交前强制结束进程。

| 规则 | 验证 | 结果 |
|---|---|---|
| 恢复包不能自行把可信检查点降级 | 用旧快照配旧登记，再用旧快照配最新登记 | 前者被检查点拒绝，后者被文件摘要拒绝，活动库登记均未变 |
| 恢复核验和切换提交后才开放新库 | 通过文件摘要、SQLite 完整性和外键核验后，在切换事务提交前结束恢复进程，再启动恢复 | 提交前和结束后读取登记均指向原库，暂存库无法经测试入口打开。重试成功后才允许从新库读取并写入合成事实，原库和备份文件摘要未变 |
| 切换期间到达的写入须重新定位活动库 | 切换进程提交前暂停。另一进程先看到原库，在同一个登记库上尝试取得写锁。切换提交后由测试端明确触发重试，写进程持锁重读指针并调用应用的事实写入服务 | 首次尝试返回 `SQLITE_BUSY`，原库和暂存库摘要未变。重试后只有新库可查到合成事实，原库无此记录 |
| 已遗忘事实不能随恢复重现 | 切换后查询原事实、尝试用原事实标识重新写入，并再次提交旧恢复包 | 原事实无法读取或搜索，同标识写入被拒。墓碑和保留事实仍可核对，活动库未切回 |

隔离家目录和临时数据根，复用上方命令运行 4 个文件、28 项通过，`npm run typecheck` 通过。测试临时目录随用例清理。写锁和重试由测试夹具协调，生产写入入口尚未接入这套切换机制。检查点库与恢复包分开保存，两者仍使用同一 Windows 身份和存储，尚未验证检查点自身随磁盘回滚或断电时的行为。正式私有根和生产切换未测，静态加密实测按用户要求暂停。新真实只读来源继续等待 GATE-06A 放行。

<a id="gate-06a-checkpoint-windows-acl"></a>

### GATE-06A Windows 跨身份检查点与活动库切换（2026-11-20）

在 NTFS 临时根 `D:\pi-gate06a-20261120-2` 用标准账户 `PiGate06Probe02` 替换合成恢复包。恢复包目录授予该账户修改权限，活动库与独立检查点目录只授权本轮宿主、管理员和 SYSTEM。恢复复用 GATE-06A 的合成 SQLite 切换进程。全程在本机进行。

| 规则 | 验证 | 实测结果 |
|---|---|---|
| 能修改恢复包的标准账户不得控制检查点或活动库 | 在独立 Windows 登录进程中核对 SID 和非管理员身份。用 Node 文件探针替换包内快照及登记，尝试读取、以写方式打开和覆盖检查点、在检查点目录创建文件，并尝试读写活动库 | 包内两份文件实际被替换。检查点 4 次、活动库 2 次访问均被拒。恢复前检查点与原活动库的 SHA-256 未变 |
| 可信检查点须阻止旧恢复包降级活动库 | 用同一受控切换进程处理标准账户替换后的旧快照与旧登记，再核验最新登记配旧快照 | 两次都拒绝，活动登记仍指向原库 |
| 只切换到通过核验的健康副本 | 恢复最新合成快照，核对保留事实、已遗忘事实和墓碑，再次提交旧包 | 健康副本通过核验并成为活动库。保留事实和墓碑可核对，旧值不可见，原库摘要未变。再次提交旧包被拒，登记没有切回 |
| 仅回退本轮资源 | 等待探针退出，按创建记录核对 SID 和测试根路径、创建时间及重解析点 | 账户、相应用户配置和测试数据根均确认不存在 |

使用 Windows PowerShell `Start-Process -Credential` 和 Node.js `v24.13.1` 实测。启动 PowerShell 探针遇到命令参数与脚本执行策略问题，相关尝试已清理，最终以临时 Node 探针运行，未改执行策略。结论覆盖同盘 NTFS 跨身份权限与合成切换。静态加密、检查点卷级回滚和生产活动库切换仍未验收。

另在隔离家目录和临时数据根中复跑本节上方的四文件 Vitest 命令，28 项通过。

<a id="gate-06a-checkpoint-cross-volume"></a>

### GATE-06A Windows 跨卷检查点与活动库切换联合验收（2026-11-20）

在 C 盘测试进程的临时目录放置可信检查点和活动库登记，在 D 盘工作区的临时根放置合成 SQLite 库和恢复包。`mountvol C:\ /L` 和 `mountvol D:\ /L` 显示两个不同卷，Node 文件系统设备编号也不同。使用现有切换测试进程，仅在其临时副本中把合成数据根约束到 D 盘本轮目录，C 盘检查点仍受原临时路径约束。全程本机运行、使用同一 Windows 身份。

| 规则 | 现场验证 | 结果 |
|---|---|---|
| 数据卷的旧副本不能降级外部检查点 | 将 D 盘整套测试数据目录换回遗忘前的副本，包含旧库、旧包和旧登记。由新进程用 C 盘当前检查点核验 | 旧包被拒，未生成恢复候选。C 盘登记仍指向原库，检查点文件摘要未变 |
| 检查点不可用时阻止恢复 | 将 C 盘本轮检查点目录临时改名，提交 D 盘健康包，再复原 C 盘路径 | 恢复进程非零退出，无新检查点或恢复候选。复原后检查点摘要和登记均未变 |
| 切换事务中断时保留原库 | 暂存健康包后，在切换事务提交前终止进程，从另一连接读 C 盘登记，再重开复查 | 两次均指向原库，暂存库未发布，原库摘要保持一致 |
| 健康恢复保留墓碑 | 新进程完成完整性和外键核验，再提交切换。通过恢复库的应用服务查询合成事实、尝试按原标识写回 | 活动登记指向恢复库。已遗忘事实不可搜索，同标识写回被拒，墓碑与其他事实保留 |

现场使用一次性命令 `node --experimental-transform-types .private-data/gate06-cross-volume-c80318/run.ts`，退出码为 0。另在隔离家目录中复跑本节上方的四文件 Vitest 命令，28 项通过。`node .\node_modules\typescript\bin\tsc --noEmit` 通过。D 盘试验目录已按归属删除，复核 C、D 两盘无本轮目录残留。

本批覆盖不同卷上的合成目录替换和测试入口拒绝。Windows 整卷回滚、同时回滚两个卷、断电、正式数据根、生产活动库切换未测。静态加密仍暂停，新真实来源继续等待 GATE-06A 放行。

### R6 真实只读账户

| 需点名项 | 示例 |
|---|---|
| 账户 | 服务、账号、主体标识 |
| 范围 | 邮箱/文件夹/课程、时间窗口、读取频率、上限 |
| 用途 | 受理、摘要、跟进；不得推导长期画像 |
| 出口 | 允许的模型/日志/通知目的地 |
| 保留 | 本地副本保留期、删除方式 |
| 撤销 | 如何暂停/吊销、远端与本地效果差异 |

**注意**：读即标已读、远程图片、附件执行等隐式效果必须单独确认；本仓库 R6 只读实现已固定 `EXAMINE` + `BODY.PEEK`。

<a id="gate-04-offline"></a>

### GATE-04 只读来源轮询离线准备（L0）

选择一条合成入站消息来源。宿主绑定一个合成账户与 `message.received` 事件，只登记 `message.read` 能力。验收复用 [§8.21 轮询调度契约](DATA_AND_API_CONTRACTS.md)，用注入时钟手动触发轮次，间隔 60 秒，每批最多一条。

| 规则 | 验证 | 结果 |
|---|---|---|
| 只轮询已登记、到期的来源 | 首轮读取一条，未到期再触发；后续检查请求上限与游标 | 合成消息进入所绑定账户的私密收集箱；未到期时没有来源调用；后续游标为 `1` |
| 重投不重复入账 | 重开临时 SQLite，重建轮询服务后让同一来源从头返回首条消息 | 重投计数为 1，新增为 0；保留原收集项和同一条持久回执 |
| 达到容量上限即暂停读取 | 分别把收集项和观察回执上限设为 1，各用一次成功轮询填满，再添加待取消息并推进时钟 | 两种场景均报告 `backpressure`，没有新增来源调用、收集项、回执或失败记录 |
| 撤销后停止读取 | 容量仍有余量，来源有新消息且已到期，此时从宿主启用列表移除绑定 | 报告 `revoked`，没有新增来源调用、收集项或回执 |
| 保持只读与私密出口 | 核对正文对象、轮次摘要、安全日志和行动/通知计数 | 正文可在私密对象中读取，运行摘要和日志无合成正文，模型调用、批准、消息派发及通知投递均为零 |

本地撤销通过宿主逐轮显式传入 `enabled_binding_ids` 演练。真实平台的账号主体、只读响应与游标、时间窗口、凭据撤销和网络出口均未测，留到统一验收。测试没有启动监听或常驻调度。

新增[集成测试](../test/integration/gate04ReadOnlyPollingAcceptance.test.ts) 3 项通过。相关回归共 7 个文件、74 项通过，`npm run typecheck` 通过。命令在隔离家目录和临时数据根下运行。

```powershell
node .\node_modules\vitest\vitest.mjs run --no-cache test/integration/gate04ReadOnlyPollingAcceptance.test.ts test/application/messageInbound.test.ts test/application/observationIngest.test.ts test/application/observationPolling.test.ts test/application/scheduledSourceRunner.test.ts test/application/sourceRetryScheduling.test.ts test/application/inboundFailureRecovery.test.ts
```

本批只新增测试与验收记录，无运行时或数据库迁移。回退可以移除集成测试与离线勾选记录。

<a id="gate-04-feishu-readonly-adapter"></a>

#### GATE-04 飞书官方只读适配器（L0）

使用官方文档确认接口后，以合成 HTTP 响应验证 `authen/v1/user_info`、Docx 元数据/`raw_content`、`im/v1/chats`、`im/v1/messages` 和单条消息 GET。token provider 与预期 `open_id` 只由组合根显式注入；测试不读取环境变量、真实凭据或飞书账户。

| 规则 | 验证 | 结果 |
|---|---|---|
| 主体先于资料接口核验 | 合成 token 的 `user_info.open_id` 与绑定值一致/不一致 | 一致时读取文档；不一致返回 `account_subject_mismatch`，资料接口零调用 |
| 云文档只读且版本稳定 | 单篇 `docx` 链接读取元数据与纯文本 | 返回账户、文档标识、标题、正文、原文、`revision_id` 和观察时间；三次请求均为 GET，token 不进入结果 |
| 群聊是首版主路径 | 合成群列表只返回当前用户可见群，群 `chat_id` 限定 24 小时窗口 | 返回群名称、消息文本、发送者和新 opaque cursor；图片消息不进入正文，单聊不从群列表伪造 |
| 消息范围与内容绑定 | 消息详情同时核验 `chat_id`、时间和正文类型 | 时间窗外或会话不符的详情被拒；单聊仅在调用方显式给出可见 `chat_id` 时读取 |
| 错误与秘密不扩散 | 业务码 `20005`、权限拒绝和不可用响应 | 分别映射重新认证、范围拒绝和连接器不可用；错误与摘要不含 token 或平台正文 |
| 常驻宿主只在显式注入时开放 | 向 `createPersonalAgentHost` 注入上述 fetch 替身 | 手机首页出现云文档/会话入口并能读取合成文档与群列表；未注入时不显示入口 |

定向回归：

```powershell
npx vitest run test/adapters/feishuReadConnector.test.ts test/integration/personalAgentHost.test.ts
```

全量回归 217 个文件、1960 项通过、1 项跳过；`npm run typecheck`、`npm run build` 与 `git diff --check` 通过。

真实飞书账户、OAuth 获取/刷新、租户 scope、单聊可见范围、分页边界和撤销仍待统一验收。当前 JSON CLI 不发现或读取飞书 token；本批没有启动监听、连接真实飞书或执行外部写。

<a id="gate-04-page-retry-offline"></a>

#### GATE-04 分页失败恢复（L0）

对应[统一验收方案 D4](UNIFIED_REAL_ACCEPTANCE_PLAN.md#d4真实只读来源gate-04-与-gate-05)的游标与重投核对。复用合成 `message.read` 来源，单批最多两条。在临时 SQLite 中让第二页的后一条消息写回执失败，再移除故障并推进测试时钟。

| 规则 | 验证 | 结果 |
|---|---|---|
| 单条消息的正文、收集项与回执一起提交 | 在该条收集项和正文写入后中断回执写入 | 该条三种记录均回滚；同页先提交的消息及回执保留，新增一条可重试失败记录 |
| 未到期不读，失败页不推进游标 | 故障移除后先立即触发，再推进一个轮询间隔 | 立即触发时零读取；到期沿用游标 `1` 重读原页，已提交消息去重一次，失败消息成功入账一次，失败记录清除 |
| 成功后继续读下一页 | 再推进一个轮询间隔 | 从游标 `3` 读下一条；最终四条消息各有一份正文、收集项和回执 |
| 诊断输出保持低敏 | 扫描轮次摘要和安全日志，核对模型、连接器及通知计数 | 无合成正文或原始 SQLite 错误文本；模型、外部动作与通知均为零 |

使用上节命令加 `--reporter=dot`，在隔离家目录和临时数据根中复跑，7 个文件共 76 项通过。`npm run typecheck` 通过。故障注入只作用于合成库，测试结束后清理。本批无运行时或数据迁移，真实来源的游标语义及隐式已读行为留待 D4 现场验收。

### R7 真实发信

| 需点名项 | 示例 |
|---|---|
| 账户与收件人 | 发件账户、To/Cc/Bcc、线程 |
| 最终载荷 | 主题、正文、附件实际字节版本 |
| 次数与期限 | 本批最多发送几次、批准有效到何时 |
| 核验 | 如何核对远端 message id/发送状态 |
| 清理 | 失败或误发后的处理方式（不能假设可撤回） |
| 通道 | SMTP 官方设置已核对：`mail.sjtu.edu.cn:465`（SSL），用户名=完整邮箱；密码由用户在 TTY 隐藏输入 |

**不做**：批量、定时、reply_all/forward、自动重试、结果 unknown 时换通道重发。

### R8 真实上传 / 提交 / 重交

| 需点名项 | 示例 |
|---|---|
| 对象 | 课程、作业、提交类型 |
| 文件 | 绝对路径、文件顺序、字节版本 |
| 覆盖关系 | 首次提交或重交；被替代的提交 id/attempt |
| 次数与期限 | 本批次数、批准有效期 |
| 上行主机 | multipart 上传主机允许列表、重定向策略 |
| 回执 | 远端文件 id、提交 id/attempt、状态读回方式 |

**不做**：跳课/跳作业、批量处理全部课程、上传成功即宣称提交完成、unknown 时换 API/Browser 再提交。

### R9 互动/消息平台

| 需点名项 | 示例 |
|---|---|
| 平台与账户 | 服务、账号、主体 |
| 对象与范围 | 帖子/会话/接收方、公开范围 |
| 动作 | react/unreact/comment/message，每次只一种 |
| 内容 | 最终文字或目标反应状态 |
| 次数与撤销 | 本批次数、能否撤销及撤销方式 |

### R10 通知、监听与常驻

| 需点名项 | 示例 |
|---|---|
| 通知通道 | 真实飞书应用/凭据、推送服务、接收人 |
| 监听 | 绑定地址、端口、TLS 证书、是否仅本机 |
| 常驻 | 启停方式、自启动项、运行时长、静默时段 |
| 预算 | 模型请求/费用上限、每日提醒上限 |
| 观察 | soak 时长、健康指标、故障联系人 |
| 回退 | 停止顺序、撤销自启动、删除规则 |

### M1 飞书连接器、可选通知兼容层与 Pi 工作台

Pi 工作台是唯一产品交互界面。本节的飞书机器人、卡片和回调已经完成的记录继续作为可选通知兼容层的真实证据；它们不定义产品主路径，不承载聊天或文档内容预览，也不承载任务、核对或批准。真实飞书资料连接器按 GATE-04 单独核验指定云文档与指定会话的只读访问。

M1-c-1/2 提供回调信封校验、签名、解密、白名单与持久受理。GATE-02 的合成联调证据见[下方记录](#gate-02-offline)。真实飞书接入前仍须逐项点名。

| 需点名项 | 示例 |
|---|---|
| 应用与租户 | App ID、Tenant Key、机器人能力、订阅的事件类型 |
| 凭据保管 | Verification Token/Encrypt Key 的本地保管位置、轮换与撤销方式 |
| 会话与发送者 | 允许的 chat_id/open_id 列表、加入/移除流程、拒绝后的处理 |
| HTTP 边缘 | 回调路径、绑定地址/端口、TLS 证书来源、签名头校验、请求体上限 |
| 启动与常驻 | 手动启动命令、是否自启动、运行时长、睡眠/断网行为 |
| 通知内容 | 模板、允许字段、接收人、频率与静默时段 |
| 验证 | 一次 URL challenge、一次合成卡片打开、重投去重；真实批准的绑定与期限 |
| 回退 | 停用应用订阅、停止服务、撤销 token/密钥、删除本地配置与台账的顺序 |

飞书不能批准 private 写、配对、解冻、恢复账户、降敏或扩范围；这些仍只在本机或已配对手机私密工作台完成。

<a id="gate-02-test-app-setup"></a>

#### GATE-02 测试应用准备（2026-11-20）

1. 打开飞书开发者后台，创建名为「Pi 工作台测试」的企业自建应用。在「测试企业和人员」将应用关联到测试企业并切至测试版本。已有获准内部测试应用时，沿用其测试范围。 [飞书测试应用步骤](https://open.feishu.cn/document/historical-version/quickly-develop-interactive-cards/step-one-create-and-configure-the-application?lang=zh-CN)
2. 在「添加应用能力」启用机器人。第一批只发一张合成结果卡，开通 `im:message:send_as_bot`。确认机器人在一个测试单聊可见，或被添加到一个仅有测试人员的内部群。 [发送消息权限与前置条件](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/im-v1/message/create)
3. 所需非敏感范围为测试应用名称与版本、一个目标会话、一个测试发送者、一次卡片投递和回退负责人。App Secret 只在本机服务端使用。等本机接入准备完成后通过本机隐藏输入或获准凭据存储交接。 [自建应用凭证](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/authentication-management/access-token/tenant_access_token)
4. 第一张卡只带合成状态和「打开工作台」链接，无私密正文与批准按钮。工作台继续走 Tailscale 私网。收到卡后，从已授权手机打开，取得相同合成计划的台账详情，核对浏览前后派发数和通知送达情况。本轮使用一次性验收工具投递，工作台的合成通知通道仍未连接飞书。见[真实单卡投递记录](#gate-02-single-card-live)。

入站订阅单独验收。单聊接收仅开 `im:message.p2p_msg:readonly`，群聊仅开 `im:message.group_at_msg:readonly`，订阅 `im.message.receive_v1`。私网测试可选择飞书长连接，但需要先接入 SDK 并保持该测试客户端在线才能保存订阅。HTTPS 回调路径另需被飞书直接访问的专用地址，并按官方协议分别验证 URL challenge 和签名事件。手机的 Tailscale 地址继续仅供手机使用。先完成应用和会话准备，接入方式与范围确认后再配置订阅。 [接收消息权限](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/im-v1) · [飞书长连接接收事件](https://open.feishu.cn/document/ukTMukTMukTM/uYDNxYjL2QTM24iN0EjN/event-subscription-configure-) · [飞书事件验签](https://open.feishu.cn/document/server-docs/event-subscription-guide/event-subscription-configure-/encrypt-key-encryption-configuration-case)

#### 单聊接收人与机器人只读预检

在 API 调试台绑定本次测试版本，打开「发送消息」接口并选择 `open_id`，用「复制 open_id」选定接收者本人。只复制标识，无需执行发消息接口。此标识属于当前应用，换应用时需重新获取。 [飞书获取 open_id](https://open.feishu.cn/document/faq/trouble-shooting/how-to-obtain-openid)

在本机交互终端运行以下预检，App Secret 由终端隐藏输入。只向官方 OAuth 端点申请 `im:message:send_as_bot`，随后读取机器人信息，核对权限和启用状态。进程输出应用名称、状态或安全错误码，不保存访问令牌。包含六项合成传输回归，无依赖、配置或数据库迁移。 [自建应用 OAuth](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/authentication-management/access-token/tenant_access_token) · [获取机器人信息](https://open.larkenterprise.com/document/client-docs/bot-v3/obtain-bot-info)

```powershell
npm run build
node .\dist\entries\gate02FeishuCheck.js --check <测试应用AppID>
node .\node_modules\vitest\vitest.mjs run --no-cache test/adapters/feishuBotPreflight.test.ts
```

这一预检只确认应用凭证和机器人。单聊接收者仍由用户在测试应用和获准范围内确认，实际卡片投递另行点名卡片内容与次数。

2026-11-20 在本机交互终端完成真实只读预检。官方接口返回所需的单一发送权限，机器人资料显示已启用。用户指定测试应用内与机器人的一个单聊，并提供在该应用下取得的接收标识。预检窗口退出后，本轮启动文件和状态文件已清理。

<a id="gate-02-single-card-live"></a>

#### GATE-02 真实测试机器人单卡投递（2026-11-20）

用户授权测试机器人向指定的本人单聊发送一张「GATE-02 合成测试」卡片。卡片带「合成邮件已核对」和「打开工作台」，链接只含固定私网地址和台账安全引用。凭证由本机终端隐藏输入。一次性验收工具生成合成回执，真实投递只调用一次飞书发送接口。 [飞书发送消息接口](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/im-v1/message/create) · [飞书卡片按钮](https://open.feishu.cn/document/common-capabilities/message-card/add-card-interaction/interactive-components/button?lang=zh-CN)

| 规则 | 验证 | 结果 |
|---|---|---|
| 发给获准单聊，卡片只带低敏状态与深链 | 发送前检查卡片字段，向指定接收标识发出一次请求 | 飞书返回成功。用户确认在该单聊收到一张卡。卡片没有原文、收发地址、批准按钮或回传操作 |
| 已授权手机能够查看同一回执 | 华为手机从卡片点「打开工作台」，主机核对页面中的计划与正文和本轮合成回执相符 | 用户确认打开合成邮件回执，主机记录一次原回执页面读取。本轮未观察到浏览器带跨站标记进入离线测试覆盖的转接分支 |
| 查看不触发写操作 | HTTPS 只开放读取和会话入口。对照合成回执的派发和查询计数 | 单次模拟派发、两次只读查询，回执为 `succeeded / verified`。打开卡片未增加派发或查询，没有真实邮件发出 |
| 核对后撤销并关闭 | 检查本轮退出标记、进程启动时间、端口绑定以及 Serve 和 Funnel 状态 | 已撤销本轮设备授权，验收进程退出，8443 无监听，Serve 和 Funnel 无规则。本轮临时库及启动文件已清理 |

单卡阶段相关回归共 3 个文件、21 项通过。本阶段无 Windows 或 Tailscale 设置变更，无依赖或数据库迁移。入站进展见[单聊长连接验收](#gate-02-single-chat-inbound)。

```powershell
node .\node_modules\vitest\vitest.mjs run --no-cache test/adapters/feishuBotPreflight.test.ts test/integration/gate02FeishuAcceptance.test.ts test/application/gate03MobileAcceptance.test.ts --reporter=dot
```

<a id="gate-02-single-chat-inbound"></a>

#### GATE-02 单聊长连接入站（2026-11-20）

由飞书官方 SDK 使用测试应用凭据建立出站长连接。此批使用测试版企业自建应用和同一个机器人单聊。只开 `im:message.p2p_msg:readonly`，只订阅 `im.message.receive_v1`。飞书要求先连上本机客户端，再在事件配置中保存长连接模式。记录原订阅方式和权限，验完撤回本轮增量。 [长连接配置](https://open.feishu.cn/document/ukTMukTMukTM/uYDNxYjL2QTM24iN0EjN/event-subscription-configure-) · [单聊权限](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/im-v1/guide/faq)

已认证的 SDK 宿主将单聊事件转交现有受理服务。应用、租户、会话、发送者必须相符，只持久化安全结论和不透明引用，同一事件再次受理复用已有回执。真实试验在匹配测试应用、已知发送者和一次性测试文字后确定单聊和租户。临时数据库仅用于受理标记与重开核对。SDK 1.76.0 只安装在本轮临时目录，安装脚本关闭。工作台无需监听，没有新增项目依赖或数据库迁移。

| 规则 | 验证 | 结果 |
|---|---|---|
| 测试应用只接指定单聊的合成消息 | 核对本机连接和应用范围，用户在测试版保存订阅后发送合成文字 | 本机有一条出站加密连接，零监听。首次发送未收到事件，原因未确认。用户手动再发一次后，主机收到一条事件并创建一条安全受理回执 |
| 同一事件重投不重复入账 | 断开连接后重新打开临时数据库，将去除正文的原事件在本机再次交给同一受理服务 | 返回原回执，回执总数仍为一条。未观察到飞书平台重投 |
| 私密正文和批准不经过飞书受理 | 核对回执与临时数据库中的合成文字标记，检查运行器调用面 | 临时数据库未发现测试文字，运行器没有回复、模型或批准路径。离线回归另验证错误身份、群聊和原 HTTPS 校验 |
| 测试结束后撤回连接及新增授权 | 核对连接状态、进程退出和目录清理。用户在后台操作并反馈结果 | 本机已断开，临时 SDK、数据库和启动文件已清理。用户确认移除本轮新增事件及权限。未发送撤回后的探针 |

类型检查、构建和 4 个文件的 43 项回归通过。飞书侧重投见[平台补推记录](#gate-02-platform-redelivery)，HTTPS 实测见[回调地址和事件签名](#gate-02-https-callback)。回退代码只需移除 SDK 单聊受理入口及相应测试。

```powershell
node .\node_modules\vitest\vitest.mjs run --no-cache test/application/feishuInbound.test.ts test/adapters/feishuEventParser.test.ts test/application/feishuHttpEdge.test.ts test/integration/gate02FeishuAcceptance.test.ts --reporter=dot
```

<a id="gate-02-platform-redelivery"></a>

#### GATE-02 飞书平台补推去重（2026-11-20）

沿用同一测试应用、单聊和官方 SDK 1.76.0。用户手动发送一条新的合成消息。一次性验收工具只对首条已入账的匹配事件模拟一次接收失败，引出飞书平台的失败补推。仅使用出站长连接与临时合成库，无生产实现、依赖或迁移改动。 [飞书事件补推](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/event-subscription-guide/event-subscriptions)

| 规则 | 验证 | 结果 |
|---|---|---|
| 首次受理先保存回执 | 将获准单聊的匹配测试事件交给既有受理服务，提交后关闭数据库，再让 SDK 返回一次测试失败 | 首次投递 1 次，测试失败响应 1 次，回执 1 条 |
| 平台补推复用原回执 | 飞书在约 15.2 秒后再次推送。主机核对应用、租户、会话、发送者和事件及消息标识一致，重新打开数据库受理 | SDK 收到同一事件补推 1 次并正常返回；原回执及时间保持一致，回执和安全活动各 1 条。未使用本机重放 |
| 正文无持久副本，接入可回退 | 检查临时库测试文字标记，关闭连接和进程，清理目录。用户在测试版撤回本轮设置 | 临时库未找到正文标记，机器人未发消息。连接、数据库、SDK 和启动文件已清理，用户确认撤回新增事件和权限 |

定向回归 3 个文件、33 项通过。此批证明同一 `event_id` 的平台补推去重。HTTPS 实测见[回调地址和事件签名](#gate-02-https-callback)。常驻通知独立验收。

```powershell
node .\node_modules\vitest\vitest.mjs run --no-cache test/application/feishuInbound.test.ts test/application/feishuHttpEdge.test.ts test/integration/gate02FeishuAcceptance.test.ts --reporter=dot
```

<a id="gate-02-https-callback"></a>

#### GATE-02 HTTPS 回调地址校验与事件签名（2026-11-20）

飞书配置回调请求地址时会发送 `url_verification`。配置 Encrypt Key 后，边缘允许无签名头的加密地址校验，解密后必须核对 Verification Token，只回显 challenge。事件仍须携带完整有效的签名。明文地址校验、错误 token、部分签名头、错误签名和未签名的加密事件均不能走这个例外。 [飞书地址校验](https://open.feishu.cn/document/ukTMukTMukTM/uYDNxYjL2QTM24iN0EjN/event-subscription-configure-/choose-a-subscription-mode/send-notifications-to-developers-server) · [飞书事件验签](https://open.feishu.cn/document/server-docs/event-subscription-guide/event-subscription-configure-/encrypt-key-encryption-configuration-case)

同一飞书测试版和单聊使用专用临时 Cloudflare Quick Tunnel。公网 TLS 由 Cloudflare 提供，本机回调和转发工具管理端口只监听回环。回调加密材料由用户在本机隐藏输入。转发工具 2026.11.1 的 SHA-256 与官方发布摘要一致。 [Cloudflare Quick Tunnel](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/) · [工具版本](https://github.com/cloudflare/cloudflared/releases/tag/2026.11.1)

| 规则 | 验证 | 结果 |
|---|---|---|
| 公网转发只供专用回调 | 经公网探测手机路径和该回调路径上的错误签名，检查主机监听 | 手机路径 404，错误签名 401，临时库零写入。主机只绑定回环 |
| 地址校验仅验证加密 challenge | 在测试版保存临时回调地址。本机解密后核对 token | 首次保存未成功，转发记录 401，具体原因未定位。重开后收到了无签名头的有效加密 challenge，回显一次，地址保存成功 |
| 真实事件须验签和匹配指定单聊 | 用户发送一条合成消息，核对签名、解密信封和作用域 | 收到一条真实签名事件，回执一条，临时库未找到测试正文。机器人未发送消息 |
| 停用后公网入口不可用 | 停止两次运行的宿主及转发，重新访问最后的测试地址。用户撤回后台配置 | 原进程和监听均归零，公网地址访问返回 530。两次运行的临时文件已清理，用户确认撤回新增订阅、权限及临时地址 |

类型检查和构建通过，相关回归 4 个文件、44 项通过。回退代码仅涉及地址校验兼容分支，无新增项目依赖或数据库迁移。单聊消息事件验签和卡片回传分别取证，卡片见[真实卡片回传与通知去重](#gate-02-card-callback-live)。

```powershell
node .\node_modules\vitest\vitest.mjs run --no-cache test/application/feishuHttpEdge.test.ts test/application/feishuInbound.test.ts test/adapters/feishuEventParser.test.ts test/integration/gate02FeishuAcceptance.test.ts --reporter=dot
```

<a id="gate-02-card-callback-live"></a>

#### GATE-02 真实签名卡片回传与通知去重（2026-11-20）

复用同一测试版、机器人单聊和独立临时 HTTPS 回调。一张测试卡只含合成状态、两个不透明行动引用和三个验收按钮。试验期间通知队列投递一张，后续诊断和复测继续使用原卡。按钮只返回固定提示，未连接真实邮箱或开放手机工作台。 [飞书卡片交互](https://open.feishu.cn/document/feishu-cards/configuring-card-interactions)

| 规则 | 验证 | 结果 |
|---|---|---|
| 单条结果通知只投递一次 | 用合成邮件已核对的结果入队，经现有通知 relay 和一次性飞书通道实际投递，随后重复检查三轮 | 首轮投递 1 张，后三轮新增投递为 0，发送 API 共调用一次。修复期间未发新卡 |
| 新版加密卡片仍须校验原始签名和时间窗 | 首次点击收到飞书错误 200671，本机拒绝并返回 401。诊断验证 59 字符的时间戳头参与签名后哈希匹配 | 旧边缘只接受 Unix 秒。修复后按原始字节验签，再用已签名加密卡片信封中的创建时间校验时间窗。签名、nonce、Token 和会话范围校验均保留。公网错误签名探针被拒，离线回归覆盖过期、篡改、无签名及重复 nonce |
| 同一原卡只允许查看，不能批准待处理计划 | 重开原合成库，原卡的查看和批准测试按钮依次回传。用已验签的同一应用、操作者和原卡不透明引用绑定卡片与会话 | 查看取得一条指向原合成结果的回执。批准请求得到一条拒绝回执，待批准计划的版本、批准数量及派发均未增加 |
| 撤销会话后，原卡新点击不入账 | 本机移除允许的真实会话，再点击「撤销后复查」 | 收到已签名的新点击，返回已撤销提示。回执仍为两条 |
| 回退临时公开入口 | 检查原进程、监听、本机文件与已撤下的公网地址，用户撤回测试版配置 | 测试进程和端口清零，公网复查返回 530，临时库、启动文件和转发工具已清理。用户确认撤回新增回调和临时地址 |

类型检查、构建和 5 个文件的 85 项回归通过。代码变化限于飞书验签时间窗兼容分支及回归，无新增项目依赖或数据库迁移。本轮的短时复查是单卡通知证据。常驻通知所需的固定时长、连续性、恢复和资源指标由 GATE-10 单独验收。

```powershell
node .\node_modules\vitest\vitest.mjs run --no-cache test/application/feishuHttpEdge.test.ts test/application/feishuInbound.test.ts test/adapters/feishuEventParser.test.ts test/integration/gate02FeishuAcceptance.test.ts test/application/actionCenter.test.ts --reporter=dot
```

<a id="gate-02-offline"></a>

#### GATE-02 合成低敏通知与回调联调（L0）

用合成邮箱在本机预览、批准并执行一次，再通过既有通知 relay 和飞书模拟通道生成结果卡。回调以进程内 HTTP 请求交给已实现的边缘处理器，凭据、会话和发送者均为合成值。重开临时 SQLite 并重建处理器来演练重启后的重投。

| 规则 | 验证 | 结果 |
|---|---|---|
| 通知只携带低敏状态和私密工作台入口 | 核对一次合成派发与一次投递，检查卡片动作、深链和本机解锁 | 只有打开工作台入口。本机解锁前拒绝解析，解锁后定位同一行动 |
| 回调先校验签名，重投只受理一次 | 签名 URL challenge；签名加密卡片首次打开；重开库后对同一事件换 nonce 再签名 | challenge 正确回显。两次卡片回调均获成功应答，复用同一条持久回执，通知无重复投递 |
| 飞书不授予私密批准或会话范围 | 发送有效签名的批准按钮回调；随后用移除原会话的白名单重建处理器，发送原会话的新打开事件 | 批准被拒，批准数和行动状态不变。被移除会话只收到成功应答，无新回执，邮件派发次数仍为一 |
| 私密值不进入低敏出口 | 检查通知、卡片、回调响应、持久回执、活动与日志 | 未发现合成收发地址、标题、正文或回调凭据 |

移除单个会话时，合成试验保留另一条授权。处理器仍拒绝空会话列表的配置，撤销最后一条时由宿主[停用原回调入口](#gate-02-callback-stop-offline)。真实应用签名材料、真实通知投递、回调订阅与凭据撤销仍待统一验收。

验证在临时测试家目录和数据根运行。新增[集成测试](../test/integration/gate02FeishuAcceptance.test.ts)通过，相关回归共 7 个文件、103 项通过，`npm run typecheck` 通过。

```powershell
node .\node_modules\vitest\vitest.mjs run --no-cache test/integration/gate02FeishuAcceptance.test.ts test/application/feishuHttpEdge.test.ts test/application/feishuInbound.test.ts test/application/feishuControlPlane.test.ts test/application/ledgerLink.test.ts test/application/actionCenter.test.ts test/integration/gate07EmailAcceptance.test.ts
```

本批只改测试与文档，无运行时、配置或数据库迁移。回退可以移除该测试与离线勾选记录。

<a id="gate-02-mobile-link-offline"></a>

#### GATE-02 合成结果卡与手机台账深链（L0）

在飞书模拟器显式设置一个固定 HTTPS origin 后，合成邮件结果卡可用 `/mobile/ledger/email_action/{safe_ref}/page` 指向手机私密工作台。链接只携带固定台账类型和不透明安全引用。未配置时仍生成原来的本机工作台链接，其他卡片也保留原行为。GATE-03 合成宿主只额外允许打开本轮邮件自己的这条路径。

| 规则 | 验证 | 结果 |
|---|---|---|
| 卡片不能指定入口或增加私密字段 | 合成卡片使用固定 HTTPS origin；用带路径或账号的 origin、非 HTTPS 或无效行动引用尝试生成卡片 | 正常链接只含固定台账路径及安全引用，异常配置或引用被拒。卡片、回调、持久回执和普通日志不含合成地址、主题、正文或验证凭据 |
| 深链不是手机授权 | 未登录打开链接，再用合成 Passkey 登录并重开原链接；吊销测试设备后再次使用旧 Cookie | 未登录返回 401，吊销后返回 403 / `device_revoked`。有效会话打开同一邮件的私密详情，响应使用 `no-store` |
| 查看与业务执行分开 | 核对原计划、批准数、派发次数和通知投递次数 | 打开链接不会新增批准、派发或通知。合成宿主拒绝指向其他行动的路径 |

在隔离测试环境运行以下回归，10 个文件 122 项通过。`npm run typecheck` 与 `npm run build` 通过。

```powershell
node .\node_modules\vitest\vitest.mjs run --no-cache `
  test/integration/gate02FeishuAcceptance.test.ts test/application/gate03MobileAcceptance.test.ts `
  test/application/feishuHttpEdge.test.ts test/application/feishuInbound.test.ts `
  test/application/feishuControlPlane.test.ts test/application/mobileHttpHandler.test.ts `
  test/application/ledgerLink.test.ts test/application/webAuthnLogin.test.ts `
  test/adapters/feishuEventParser.test.ts test/integration/gate07EmailAcceptance.test.ts --reporter=dot
```

本批未启动监听、操作真实手机或连接飞书。真实卡片跳转、站点访问、签名及应用撤销仍待现场验收。无数据迁移。回退只需撤回模拟器的可选链接配置与合成宿主的单条详情路径。

<a id="gate-02-tailscale-handoff-offline"></a>

#### GATE-02 Tailscale 手机结果卡跳转（L0，2026-11-20）

已授权手机从外部应用打开标准邮件台账链接时，工作台先返回无私密内容的登录页。页面用同源请求取得短期会话，再自动回到卡片指向的原行动。跨站导航只接受浏览器顶层文档，第一步不签发 Cookie、不返回计划正文或 CSRF。普通私密接口的同源要求继续适用。

| 规则 | 离线结果 |
|---|---|
| 手机登录后回到同一结果 | 用合成飞书结果卡、Tailscale 节点和实际页面脚本演练。首次打开无原文，登录后显示原计划与原正文。 |
| 跨站入口不读取私密数据 | 使用已有 Cookie 的外部导航仍先看到登录页。未登记或已吊销节点、iframe、跨站会话 POST 和附带外部跳转参数均被拒。 |
| 浏览不改变业务 | 原批准、派发、通知计数不变。未连接真实飞书，未启动入口。 |

隔离环境回归 7 个文件、97 项通过。类型检查和构建通过。回退只需撤回外部导航转接和登录目标传递，无依赖或数据迁移。

```powershell
node .\node_modules\vitest\vitest.mjs run --no-cache `
  test/integration/gate02FeishuAcceptance.test.ts test/application/feishuHttpEdge.test.ts `
  test/application/feishuInbound.test.ts test/adapters/feishuEventParser.test.ts `
  test/application/mobileHttpBoundary.test.ts test/application/mobileHttpHandler.test.ts `
  test/application/gate03MobileAcceptance.test.ts --reporter=dot
```

<a id="gate-02-callback-stop-offline"></a>

#### GATE-02 合成回调入口停用（L0）

宿主调用 `FeishuHttpEdge.stop()` 后，该实例立即停止受理；重复停用没有额外效果。停用只通过宿主调用，回调请求不能触发或解除停用。正在读取的正文会被取消，进入签名和持久受理前再次核对停用状态。已经提交的回执保持原样。分块正文的读取期限从开始读取起计算，新分块不会刷新期限。

| 规则 | 合成验证 | 结果 |
|---|---|---|
| 停用后的旧凭据不能继续使用原入口 | 成功受理一条签名事件后停用，向原入口提交有效签名的新事件和 URL challenge | 两者都返回固定的 `404 / not_found`，不回显 challenge，不新增事件回执、批准、派发或投递 |
| 不让尚未受理的请求越过停用 | 挂起已签名回调的正文读取，连续调用两次停用 | 读取只取消一次，回调返回 404，不落回执，旧回执保留 |
| 正文读取总期限不续期 | 在合成时钟接近期限时送入分块，继续保持流打开 | 仍按原期限取消并返回 400，无事件受理 |

在隔离测试环境执行以下命令，5 个文件、62 项通过。

```powershell
node .\node_modules\vitest\vitest.mjs run --no-cache `
  test/application/feishuHttpEdge.test.ts test/integration/gate02FeishuAcceptance.test.ts `
  test/application/feishuInbound.test.ts test/adapters/feishuEventParser.test.ts `
  test/application/feishuControlPlane.test.ts --reporter=dot
```

此检查只验证进程内旧入口的行为，不操作飞书后台、撤销真实凭据或订阅，也未启动监听。真实停用仍需先撤销订阅或凭据、停止入口并核对后续请求。无数据迁移；可撤回宿主停用方法与正文读取改动。

<a id="real-action-execution-contract"></a>

## 3. 每次真实动作前必须提供的“执行契约”

```text
目标 / 非目标：
账户与主体：
对象与范围：
最终载荷或参数（含版本/字节）：
次数与期限：
网络出口与接收方：
日志/通知/模型出口：
回退与清理：
停止条件：
验收方式：
```

<a id="gate-02-10-notification-restart"></a>

#### GATE-02 与 GATE-10 合成通知退避、进程中断和恢复（2026-11-20）

用 Windows 上的 Node.js `v24.13.1` 启动三个独立子进程，依次打开同一临时 SQLite 库。合成邮件只批准并模拟发送一次。通知用实际队列和飞书模拟通道，重试截止时间由注入的测试时钟推进，进程则实际中断与重启。

| 规则 | 验证 | 结果 |
|---|---|---|
| 通道失败须记录退避时间 | 首次通知返回失败，重试截止前 1 ms 再处理队列 | 原 Delivery 进入 `retry_wait`，未到期时新增投递尝试为 0 |
| 已写入的投递意图须能在进程退出后恢复 | 到期开始第二次通知。确认 `delivering` 和尝试次数 2 已提交，再在通道回报结果前结束测试子进程 | 重开同一库可读到原投递意图。启动恢复使其回到 `retry_wait`，重复恢复 0 条 |
| 恢复只重试同一通知 | 以飞书模拟通道处理恢复项，比较 Delivery、outbox 标识及安全载荷摘要，再开第三个进程处理队列 | 原通知成功，最终尝试次数为 3，含一次失败和一次中断。成功重试生成 1 张合成卡，之后新增投递为 0 |
| 通知恢复不改变业务回执或泄露私密内容 | 对比原计划与回执摘要，检查连接器调用、通知载荷、模拟卡片和进程输出 | 业务发送总计 1 次，重启后零发送、零查询，原计划和回执摘要未变。合成主题、正文和收件人标记零命中 |

两个验收脚本用 `node` 加载已编译模块，通过进程间通信交换合成标识与摘要。试验结束后清理所有临时库和脚本。相关定向回归 5 个文件、38 项通过，命令如下。无监听、真实飞书投递或生产改动。中断发生在通道确认前，真实平台是否已收件及平台端去重仍须独立验收。

```powershell
node .\node_modules\vitest\vitest.mjs run --no-cache test/integration/gate02FeishuAcceptance.test.ts test/application/messageResultNotification.test.ts test/application/emailSendFlow.test.ts test/application/ledgerReconcile.test.ts test/entries/r10Soak.test.ts --reporter=dot
```

<a id="gate-09-feishu-group-reply-offline"></a>

#### GATE-09 飞书群聊单条回复离线准备（L0，2026-11-20）

| 规则 | 合成验证 | 结果 |
|---|---|---|
| 回复必须绑定用户刚看到的群消息 | 手机提交群 ID、消息 ID、时间窗、发送时间和内容摘要；服务端重新读取该消息 | 主体、群、时间或正文摘要任一不符时不创建计划；成功计划绑定重新读取的精确消息和最终正文 |
| 发信前仍有独立批准 | 创建计划后检查连接器调用，再由已配对设备走既有挑战、批准和单独派发 | 批准前网络写调用为 0；派发意图提交并消费批准后才调用一次回复 |
| 回复能力不隐式开放普通发送 | 仅设置 `message_reply=true` 时对合成群消息执行回复，并尝试普通发送 | 回复只对精确原消息 POST 一次；普通发送缺少独立能力，在联网前返回 `forbidden` |
| 结果只读核对 | 回复返回合成远端消息 ID，再读取该消息正文、群和 `parent_id`/`root_id` | 匹配时 `verified`；重复派发不新增连接器调用 |
| 默认不开放真实写 | 未设置 `options.feishu.message_reply=true` 时查看手机页面并直接请求回复路由 | 不显示回复按钮，请求不创建计划，平台写调用为 0 |

本批只用合成 token、faux HTTP 响应和临时数据库。真实飞书租户、群可见性、回复权限、平台限频、撤销与真实回执仍须在 GATE-09 统一验收。没有启动监听、连接真实飞书或提交外部消息。

<a id="gate-09-feishu-group-send-offline"></a>

#### GATE-09 飞书群聊普通文本发送离线准备（L0，2026-11-21）

| 规则 | 合成验证 | 结果 |
|---|---|---|
| Pi 自主发现目标群 | private Pi 从自然语言请求选择群列表工具，再用返回的群标识调用发送预览工具 | 模型不填账户、平台、可见范围或期限；宿主重新列群并排除直接会话和不可见群 |
| 发送能力独立授权 | 仅开启 `message_send`，准备后尝试使用回复能力；另检查未开启时不注册工具 | 普通发送计划可创建；回复能力不被推导，未开启时工具、连接器和计划均为 0 |
| 规划不等于发送 | 原请求登记消息计划后打开手机最终预览 | 准备与页面读取阶段飞书写请求为 0；页面仍要求独立批准和另一次执行 |
| 批准后发送并回读 | 批准合成 `message.send`，调用固定 `im/v1/messages`，再读取返回消息 | 主体和群匹配时只发送一次，正文摘要与群核验为 `verified`；重复派发不新增调用 |
| 主体不符时停止 | 发送前让 token 返回另一 `open_id` | 只发生主体检查，飞书写请求与计划派发均为 0 |

本批使用真实 Pi SDK 1.5.2 的 faux provider、合成 token、HTTP 响应和临时数据库。真实飞书群可见性、发消息权限、平台限频、撤销、真实回执与手机批准体验仍留 GATE-09 统一验收。

## 4. 默认拒绝项

- 未点名账户、批量操作、自动回复/提交/点赞。
- 把 private 原文发送到未批准的模型、日志、通知或缓存。
- 结果 unknown 时自动重试、换通道或换账号。
- 删除未决证据、抑制记录或回执来腾容量。
- 用 localhost、DPAPI、Low IL、独立目录、mock 拒绝替代真实 OS 隔离证据。
- 声称已完成“强隔离”“全部安全”“真实账号已验收”而缺少对应证据。

## 5. 回退原则

1. 外部副作用不能靠 git 或本地数据库回退；只能按回执核对、人工处理或使用服务方能力。
2. 系统级变更（用户、ACL、规则、发行版、监听、证书、自启动）必须有精确、可枚举的删除/还原步骤。
3. 本地删除与远端删除分开报告；备份、缓存、索引和平台副本的残留如实说明。
4. 停止不等于删除证据：保留安全日志、回执与最小审计，并说明已完成、未知与下一步核对方法。

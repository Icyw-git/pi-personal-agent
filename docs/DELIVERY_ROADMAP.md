# 分阶段交付路线图

更新：2026-11-27。本文是统一待办入口：§1.1 为最高优先级审查问题，§1.2–1.4 跟踪功能与放行，后续产品批次和升级顺序见 [§1.5](#product-upgrade-delivery)。勾选对应各条写明的实施与验收范围。

<details>
<summary>展开历史进展摘要（2026-11-14）</summary>

日期：2026-11-14。状态：**R0 文档已完成；R1 合成领域闭环、R2 Pi 安全分流、R3 假邮件行动中心、R4-a 本机工作台/飞书模拟器、R4-b 已配对手机合成批准、R5-a 进程内 IPC 基座与 R5-b 专用 WSL2 发行版内的合成隔离矩阵已落地（R5-b 矩阵 `failed=0`）。R6 先完成 Gmail 官方只读连接器的离线实现；用户随后选择改用 SJTU IMAP，对应只读适配器、隐藏密码本地入口、本地只读查看器、应用用例复用与设置文档已落地。SJTU 路径已由用户本人在本机终端完成两次真实只读会话（1 封、17 封；第二次 1 条复用、16 条新增，`connection_closed=true`、直连、密码不落盘）；两批源邮件均经用户确认未标已读，本地内容可在不联网的 `r6-view.html` 中核对，未连接其他服务。R7 切片 1（本地草稿与本地目标预检）已落地并通过 L0 合成验证；切片 3 进一步串起草稿最终预览、草稿修订/摘要绑定、`email.send` 能力门、一次批准、单次 fake 派发、独立回执查询与安全通知，全程零真实发信。R8 切片 1（连接器底座 + Canvas 只读）已落地：manifest 注册表、Windows 凭据管理器保险库、私有凭据元数据、Canvas GET-only 适配器与本地 CLI 均通过 L0 合成验证；切片 2 增加课程文件本地预检（只读普通文件、零网络、不落字节）。用户本人已在终端隐藏输入真实 Canvas PAT 完成 `setup`（主体核验通过、凭据写入 Windows 凭据管理器、`secret_echoed=false`），并确认课程读取正常；切片 3 增加上传计划与本机批准（零远端写）；切片 4 增加单文件离线派发核心与失败关闭的 `upload`/`dispatches`；切片 5 增加提交计划/批准、单次离线派发与提交后只读回执核验，`submit`/`submit-plans`/`submissions` 均失败关闭或只读本地；切片 6 增加重交计划/批准与离线派发核心（显式覆盖关系、独立 `course.resubmit` 能力、读回新 attempt），`resubmit` 在联网前失败关闭，CLI 探针未执行。未上传、未提交、未重交、未接入其他真实服务。截至 2026-11-14 全套 58 个测试文件、561 项通过、1 项跳过（共 562 项）。R7 切片 2 的 SMTP 适配器与真实单次发信（SMTP 接受、未核验，用户确认成功）、切片 4 的离线部分、R2 投影批准跨重启持久化、只读保留期计划器、R10 切片 9–10 与摘要时区化、真实集成授权清单已落地；R10 切片 1–8 已落地；R8 真实单文件上传已执行一次（作业 436977，remote_file_id 14360369，未提交）；R9 已完成 `fake-social` 的 `social.react` L0 合成闭环（目标状态、批准绑定、单次派发、只读核对与安全通知），真实互动平台动作未开始；真实提交/重交、R10 的真实通知投递与真实常驻 soak 未开始。R5-b 的 Linux 矩阵与路线 B `r5b1` 仅在各自声明上限内通过：B5（受控 browser）、真实模型进程与本机主机层的强隔离未验证，不判为强隔离。除 R6 指定只读账户、R7 指定发信账户与 R8 Canvas 只读账户外未接其他真实账户或私人数据。**

</details>

关联：[项目工作入口](../AGENTS.md) · [产品设计](PRODUCT_DESIGN.md) · [总体架构](ARCHITECTURE.md) · [数据与接口契约](DATA_AND_API_CONTRACTS.md) · [隐私与行动安全](PRIVACY_AND_ACTION_SECURITY.md) · [开发工作流程](DEVELOPMENT_WORKFLOW.md) · [真实集成授权清单](REAL_INTEGRATION_CHECKLIST.md)

## 1. 路线图的使用方式

路线图按“先证明小闭环，再扩大真实权限”排序。每个阶段独立授权、独立验收、独立回退；上一阶段通过不代表自动获得下一阶段的真实账户、系统配置或常驻许可。

固定原则：

1. 每批先写执行契约，列明目标/非目标、文件白名单、数据与网络出口、旧→新行为、回退和停止条件。
2. 下文的目录与模块是预计修改边界，不是提前创建空壳的许可；实际实施前按当时代码定位并缩小白名单。
3. 默认只使用合成数据、fake provider/SDK/连接器、临时目录和注入时钟/id。真实数据、真实桌面、外部写和 soak 另行点名。
4. 安全能力与功能同时验收：不能通过“全部拒绝”得到安全通过，也不能用一条成功 demo 掩盖 unknown、撤销和恢复失败。
5. 用户逐批审阅并自行提交；不自动 commit/push、发布、安装常驻服务或扩大权限。
6. 阶段文档中的“通过”只能在对应命令、环境和证据真实产生后填写；本路线图本身不是结果报告。

### 1.1 最高优先级待办：审查问题修复（更新于 2026-11-18）

本节待办均为**最高处理优先级，排在新增功能与真实集成扩展之前**。P1/P2 标记问题严重程度，复选框在对应修复与验收完成后勾选。AUDIT-01–56 保留已完成勾选和当时的验收记录。AUDIT-57–68 共 12 项，均已通过本地合成回归并勾选。其中 5 项补齐既有修复的调用链，7 项来自增量复核。

本节只登记待办，不授权真实账户操作、外部写、监听、常驻或系统设置变更；隐私条目不复述真实个人信息，不自动重写 Git 历史。

#### 2026-11-18 增量复核（AUDIT-57–68）

各项沿用现有业务边界和状态机，按列出的正常流程或故障回归验收。优先补全原有判断或查询，新增机制限于实际需要。

- [x] **AUDIT-57：真实换钥后旧手机会话必须失效（P1，补齐 AUDIT-45）。** WebAuthn 重新注册在现有事务中替换凭据对象并分配新 `object_id`，登录和批准更新签名计数时继续沿用对象标识。合成回归验证同一凭据更新签名计数后旧会话仍可读，重新注册另一密钥后旧会话返回 401，新凭据可登录并访问原预览。[设备注册](../src/application/deviceService.ts) · [会话核对](../src/application/deviceApprovalService.ts) · [端到端回归](../test/application/mobileHttpHandler.test.ts)

- [x] **AUDIT-58：手机写请求读完正文后复核会话（P2）。** 11 个已配对 JSON 写入口在读取前认证，完成读取后复用既有校验重新获取设备上下文，再进入写用例。合成流回归验证请求等待正文期间设备冻结返回 403、会话到期返回 401，两条拒绝路径的草稿记录均保持原值，有效会话可以修订。AUDIT-57、58 共通过 8 个定向文件的 87 项测试及 `typecheck`。数据库仍为 schema 36，验收范围为本地合成链路。[手机路由](../src/application/mobileHttpHandler.ts) · [草稿修订](../src/application/emailDraftService.ts) · [流式请求回归](../test/application/mobileHttpHandler.test.ts)

- [x] **AUDIT-59：账户写占位跟随底层连接器调用结算（P2，补齐 AUDIT-47）。** 邮件、社交与消息派发登记原始连接器写 Promise，共用账户锁的宿主在取得锁后复查占位。合成消息回归用两份独立批准验证，上层超时后第二份调用为零且批准保留，只读核对可用，底层结算后第二份可正常派发，第一份只调用一次。[派发宿主](../src/application/actionDispatchHost.ts) · [消息回归](../test/application/messageSend.test.ts) · [锁内复查回归](../test/application/actionDispatchHost.test.ts)

- [x] **AUDIT-60：课程上传的前置检查按本次文件判定（P2，补齐 AUDIT-53）。** `fileIndex` 贯穿统一复核与目标前置检查，沿用逐文件唯一键和原批准消费流程。以统一复核器和合成连接器验证首文件成功、重新批准后首文件的重复派发被拒绝、第二个文件成功。[统一复核](../src/application/dispatchReadiness.ts) · [上传预检](../src/application/targetPrecheckService.ts) · [上传回归](../test/application/courseUploadDispatch.test.ts)

- [x] **AUDIT-61：补丁预检区分漏报路径与确认不存在（P2，补齐 AUDIT-29）。** 用观察表的路径存在性核对新增文件。空清单与漏报单个路径均阻断，逐项确认不存在可通过。[补丁预检](../src/domain/workspacePatch.ts) · [预检回归](../test/domain/workspacePatch.test.ts)

- [x] **AUDIT-62：来源墓碑沿用受理身份与版本（P2，补齐 AUDIT-51）。** 新墓碑绑定账户或租户、连接器与对象 ID，只抑制低于 `minimum_source_revision` 的重新受理。合成回归覆盖原范围旧版被抑制、门槛版本可受理、其他范围或连接器的同名对象可受理。旧墓碑缺少账户或租户，继续按旧范围应用版本门槛。回退到旧运行时会失去对新版范围墓碑的检查。[遗忘入口](../src/application/forgetService.ts) · [外部受理](../src/application/inboxService.ts) · [观察回归](../test/application/observationIngest.test.ts) · [旧墓碑回归](../test/integration/forget.test.ts)

- [x] **AUDIT-63：回顾与建议接受尊重收集项的停止使用（P2）。** 本机与策略回顾在读正文和计数前排除停止项。接受建议在同一事务内复查停止状态与版本并受理。合成回归验证普通归档仍参与回顾，有效建议可接受，旧建议或写入失败均不会留下新增收集项。[回顾构建](../src/application/reviewService.ts) · [建议接受](../src/application/schedulerService.ts) · [回顾回归](../test/application/localReviewSchedule.test.ts) · [建议回归](../test/application/scheduler.test.ts)

- [x] **AUDIT-64：注册和批准挑战的历史记录不应永久耗尽入口容量（P2）。** 容量满时有界清理最旧的可回收记录，保留有效批准及其引用。小容量回归验证重开 SQLite 后可签发新挑战，旧挑战无法再消费，保留的批准仍可按原绑定派发。[挑战存储](../src/infrastructure/sqlite/domainStore.ts) · [注册回归](../test/application/webAuthnDevice.test.ts) · [批准回归](../test/application/deviceApproval.test.ts)

- [x] **AUDIT-65：未结算通知不占就绪批次名额（P2）。** 在批次限量前排除 `delivering`，沿用既有恢复入口。注入队首结算写失败后，`limit=1` 仍可投递下一条，队首保留至恢复处理且 relay 期间没有重复投递。[批次查询](../src/infrastructure/sqlite/domainStore.ts) · [结算失败回归](../test/application/inboundFailureNotificationPolicy.test.ts)

- [x] **AUDIT-66：同周期来源轮询跨轮公平推进（P2）。** 以进程内游标从上次尝试位置的下一项继续，沿用周期、背压与单轮上限。注入时钟驱动 5 个同周期来源，5 轮中每个来源各调用 4 次，每轮 4 次。[来源轮询](../src/application/scheduledSourceRunner.ts) · [轮转回归](../test/application/scheduledSourceRunner.test.ts)

- [x] **AUDIT-67：扩展恢复呈现当前待人工状态，并阻止未就绪版本接新任务（P2）。** 恢复与接单读取当前 generation 的结算状态。重启回归验证新版仍显示待人工并拒绝接单，旧任务可查询与释放，已确认 `active` 的版本可接单。[恢复规则](../src/domain/extensionActivation.ts) · [重启回归](../test/application/extensionActivation.test.ts)

- [x] **AUDIT-68：B 级扩展换版后可登记新工件验收（P2）。** 持久证据按其绑定目标校验，当前就绪只采用匹配工件的证据。登记 v1 后以 v2 重启为待验收，登记匹配的 v2 证据后重启仍就绪，并发登记不会覆盖先写入的验收。[验收加载与登记](../src/application/extensionAcceptanceService.ts) · [换版回归](../test/application/extensionAcceptance.test.ts)

AUDIT-59–68 合并验收通过 `typecheck`，应用、领域、存储和遗忘及受理集成回归共 148 个文件、1523 项通过。数据库仍为 schema 36。验收使用临时环境和合成数据，范围见上述回归。

#### 历史修复记录（AUDIT-26–56）

- [x] **AUDIT-26：修正数据库迁移顺序与中断恢复（P1）。** 定位：[迁移清单与恢复入口](../src/infrastructure/sqlite/migrations.ts)。当前新增迁移按 `31→35→34→33→32` 执行，恢复只看最大版本；35 提交后中断会使未执行的 32–34 被跳过。要求迁移严格递增，并识别已有记录的缺口，不能把最大版本等同完整迁移。验收：合成临时库从旧版本升级，在每个迁移提交边界注入中断并重开，所需表与迁移记录完整且重复启动幂等；已有缺口须明确拒绝或按受审恢复方案处理，不盲目标为完成。**（2026-11-17 已修复：`MIGRATIONS` 声明表按版本排序执行，不再依赖书写顺序；新增 `additive` 标记，只有“只新增表/索引”的迁移允许在更高版本已提交后补放，其余缺口一律 `internal_error` 要求人工核对；`schema_migrations` 改为读取全部版本集合，未知版本记录失败关闭，不再把 `MAX(version)` 当作完整迁移。新增 `test/infrastructure/migrationOrder.test.ts` 4 项（全新库递增、35 已提交后补齐 32–34、非补放缺口拒绝、未知版本拒绝）；旧库 fixture 改为写入 1..N 完整记录。全量 178 文件/1674 通过+1 跳过。schema 仍为 36。）**

- [x] **AUDIT-27：统一扩展任务 ID 的写入与加载唯一性（P1）。** 定位：[扩展激活服务](../src/application/extensionActivationService.ts)。`pinTask` 只检查未释放任务，`pin(T)→release(T)→pin(T)` 可持久化重复 ID，后续释放命中旧记录，重启则被全历史唯一性检查拒绝。要求写入、释放、重启加载使用同一身份规则，保留既有任务证据。验收：覆盖释放后复用、重复释放及重启，拒绝路径零写入；正常固定/释放仍有效，服务不会因自身接受的记录构造失败。**（2026-11-17 已修复：`pinTask` 的重复检查改为槽位内全部历史任务标识（含已释放），与加载期唯一性检查一致；`pin(T)→release(T)→pin(T)` 现在返回 `duplicate_task` 且零写入，重启不再因自身接受的记录构造失败。容量上限语义同步说明为“全部固定记录”。新增 1 项测试（释放后复用被拒、重启仅一条记录且为 `released`）。全量 178 文件/1674 通过+1 跳过。schema 仍为 36。）**

- [x] **AUDIT-28：防止扩展旧快照覆盖停用与任务状态（P2）。** 定位：[扩展状态写入](../src/application/extensionActivationService.ts)、[槽位存储 CAS](../src/infrastructure/sqlite/domainStore.ts)。停用、结算、任务固定等更新不推进工件 `generation`，旧实例仍可用同一 generation 覆盖整行。要求区分版本选择与状态并发控制，写事务复核当前状态或使用独立 revision。验收：两个服务实例加载同一合成槽位，A 停用后 B 固定任务必须拒绝或冲突，停用标记不丢；并行任务/结算更新不能覆盖彼此，合法恢复仍需显式入口。**（2026-11-17 已修复：槽位状态新增 `revision`（schema v36 `ALTER TABLE extension_slots ADD COLUMN revision`），与 `generation` 分离；`persist` 按 `expectedRevision` 做 CAS 并每次 +1，存储层 `saveExtensionSlot` 改为按 `revision` 列比较，首次写入仍要求 generation=1。停用、结算、任务固定不再可能与版本选择互相覆盖。新增 1 项测试（A 停用后 B 用旧状态固定任务返回 `revision_conflict`，重启后停用标记保留、无任务）。全量 178 文件/1674 通过+1 跳过。schema 由 35 升至 **36**。）**

- [x] **AUDIT-29：补丁观察必须完整且区分未知与不存在（P2）。** 定位：[补丁观察契约](../src/contracts/workspacePatch.ts)、[预检与恢复规则](../src/domain/workspacePatch.ts)。不能把缺少观察项的 `Map.get()=undefined` 当作已确认不存在。要求批次内每个文件恰有一条观察，明确存在、不存在与无法确认的语义；预检、恢复和回退一致处理缺失、重复及批次外路径。验收：漏报新增文件、空清单、重复或冲突观察均不误放行，不误报未应用或已回退；完整合法观察保持正向功能，拒绝时不写回退结论。**（2026-11-17 已修复：恢复判定新增 `unknown` 文件态，用 `Map.has` 区分“未提供观察”与“观察到不存在”；回退判定同样区分 `unknown`，`rolled_back` 只在无修改且无未知时给出；服务层在 `unknown` 非空时返回 `incomplete_observation` 且不写回退结论。观察清单另有路径唯一校验（重复 `duplicate_observation`）。新增 3 项应用层用例与 1 项域用例（缺单个观察、空清单、`recovery_required` 空观察不误判）。全量 178 文件/1674 通过+1 跳过。schema 仍为 36。）**

- [x] **AUDIT-30：让 diff 范围检查覆盖无前缀文件头（P2）。** 定位：[候选 diff 路径校验](../src/domain/improvement.ts)。当前只提取 `--- a/…`、`+++ b/…`，无前缀 unified diff 会得到空路径集而绕过声明文件清单检查。要求明确支持格式，对未识别文件头失败关闭，不静默跳过。验收：仅声明允许文件却提交指向禁止文件的无前缀 diff 必须拒绝；同时覆盖前缀格式、新增/删除的 `/dev/null`、非法路径和无法解析的文件头，合法候选仍可登记且不执行 diff。**（2026-11-17 已修复：新增 `scanDiffHeaders`，支持 `a/`、`b/` 前缀与无前缀文件头，剥离 `\t` 时间戳尾注，重命名两侧路径都纳入检查；无法解析的 `---`/`+++` 行标记 `unrecognized` 并返回新增原因 `diff_header_unrecognized`，不再静默跳过。`/dev/null` 仍表示新增/删除。新增 1 项域用例（无前缀命中声明、无前缀指向未声明、空路径头拒绝、带时间戳仍解析）。全量 178 文件/1674 通过+1 跳过。schema 仍为 36。）**

- [x] **AUDIT-31：将评估清单版本固定到请求与持久工作区（P2）。** 定位：[改进请求契约](../src/contracts/improvement.ts)、[候选构造与加载](../src/application/improvementCandidateService.ts)。仅比较 `checklist_id` 无法阻止重启时注入同 ID 的不同版本清单。要求固定版本及必要的内容绑定；评价版本变化须产生新候选 revision，暂不支持升级时明确拒绝，不能静默换目标。验收：未评估候选重启后换同 ID 新版本/不同内容清单被阻断，旧证据不沿用；同清单重启与正常登记证据保持有效，并覆盖持久格式兼容。**（2026-11-17 已修复：新增 `improvementChecklistDigest`（标识+版本+逐项检查与类别）；请求新增可选 `checklist_version`/`checklist_digest`，构造期与注入清单比对；持久工作区记录 `checklist_version`/`checklist_digest`，加载期不一致即 `precondition_failed`，旧记录缺省时回落到请求声明。新增 1 项测试（重启换同 ID 不同版本、同 ID 同版本改检查标识均拒绝，完全一致仍可加载）。全量 178 文件/1674 通过+1 跳过。schema 仍为 36。）**

- [x] **AUDIT-32：B 级扩展回退沿用宿主开放等级（P2）。** 定位：[扩展回退接线](../src/application/extensionActivationService.ts)、[回退领域规则](../src/domain/extensionActivation.ts)。服务调用回退规则漏传 `allowedLevels`，导致已显式开放 B 级的槽位仍被默认 A 级规则拒绝。要求激活、回退与任务固定共用声明，并保留验收、工件、批准、权限、依赖与 CAS 检查。验收：B 级合法激活并结算后可回退到受审旧工件；未开放等级或任一绑定不符仍零切换，不以领域函数单测代替服务层联动验证。**（2026-11-17 已修复：`rollback` 调用 `planExtensionRollback` 时补传 `this.allowedLevels`，与激活、任务固定共用宿主声明。新增 1 项服务层联动用例（开放 B 级后合法激活并结算可回退到受审旧工件，generation 1→2、`permissions=unchanged`；未开放等级的实例仍 `level_not_allowed`）。全量 178 文件/1674 通过+1 跳过。schema 仍为 36。）**

- [x] **AUDIT-33：保留 MCP 停止超时后的清理任务归属（P2）。** 定位：[显式与补偿停止](../src/application/mcpTransportService.ts)、[传输端口](../src/ports/mcpTransport.ts)。上层停止超时后不能丢弃未结算 Promise，再次停止不得叠加同连接的底层清理任务；未确认收尾前不删除归属或报告 `stopped`。验收：用 deferred 阻塞首次停止，跨超时重复请求与迟到结算均保持底层停止调用有界、归属可查；覆盖迟到启动的补偿停止，失败可显式恢复且不自动重发工具调用。**（2026-11-17 已修复：传输记录新增 `stop_task`，底层停止任务在未结算前只发一次，重复 `stop` 复用它而不是再发起一次；上层超时只表示“未确认”，记录与句柄保留并标 `failed/shutdown_degraded`；任务结算（成功或失败）后清除，允许后续显式 stop 重新发起。新增 2 项用例（超时后重复 stop 不叠加、底层仍只有 1 次调用；放行后显式 stop 收尾并删除记录）。全量 178 文件/1678 通过+1 跳过。schema 仍为 36。）**

- [x] **AUDIT-34：约束 MCP 启停队列容量与排队期限（P2）。** 定位：[资源启停串行队列](../src/application/mcpTransportService.ts)。不能无条件追加 Promise 链，并在轮到任务后才开始计算全部等待期限。要求显式容量、从入队计算的 deadline、排队取消/超期与饱和拒绝行为。验收：底层启动长期未结算时提交超过容量的合成启停请求，队列保持有界，超期请求不在稍后执行；正常排空、失败后继续处理和资源释放仍有效，不以 N 倍完整期限作为单请求等待上限。**（2026-11-17 已修复：新增 `MCP_TRANSPORT_MAX_QUEUED=4` 与 `MCP_TRANSPORT_QUEUE_TIMEOUT_MS=20_000`；`exclusive` 按资源计数排队，超容量直接 `capacity_exceeded`，等待从入队时刻起算而非轮到才计时，超期 `deadline_exceeded` 且不再在稍后执行；构造函数新增可选 `queueTimeoutMs`（1–120000 整数，越界 `precondition_failed`）。顺带修正 `createServices` 直接把 `undefined` 传给带默认值的构造参数、覆盖默认超时的隐患。新增 1 项用例（排满后第 5 个请求被拒）。全量 178 文件/1678 通过+1 跳过。schema 仍为 36。）**

#### 2026-11-17 续查的修复与验收记录（AUDIT-35–56）

本组承接上一轮未登记的 9 项问题与 4 项建议（两项截止校验合并），再补入本轮调用链检查的 10 项，共 22 项。修复以具体触发序列为依据，优先复用既有台账、锁、墓碑、会话吊销和查询；只补必要约束，不新增通用防御框架、第二套调度器或假设性兜底，不把明确未开放的真实能力当作已发生的漏洞。每项均须验证正常功能仍可完成；真实账户、网络、文件替换和常驻仍另行点名。

- [x] **AUDIT-35：认证主体证明绑定当前账户身份（P1）。** 定位：[认证会话](../src/application/accountAuthService.ts)、[派发认证门](../src/application/dispatchAuthGate.ts)。会话只缓存 `verified`，账户主体变更后仍可能授权；须保存并复核核验时的主体与连接器身份绑定，漂移后要求重新核验。验收：就绪后改变合成账户主体，状态与写门均阻断，重新核验匹配后恢复；不因无关元数据变更一律要求重新登录，不替代计划自身的同意版本检查。**（2026-11-17 已修复：会话新增 `verified_subject_digest`/`verified_connector_id`，核验通过时记录主体指纹与连接器；投影时比较当前账户指纹与连接器，漂移即把 `subject_state` 投影为 `changed` 并阻断读写，旧会话没有绑定记录也按未绑定处理（失败关闭）。`listMaintenance` 在既有事务内传入指纹，避免嵌套读取；读取失败按无法确认处理。新增 1 项用例（核验后改写主体指纹，状态变为 `changed` 且读写均不授权）。全量 178 文件/1678 通过+1 跳过。schema 仍为 36。）**

- [x] **AUDIT-36：认证策略与目标连接器、用途匹配（P1）。** 定位：[认证入口](../src/application/accountAuthService.ts)、[写授权评估](../src/domain/dispatchAuth.ts)。仅比较 `auth_kind` 不足以证明某策略可用于该服务；在启用认证门的组合中使用宿主明确登记的策略/连接器/用途映射，允许合法的多连接器策略声明。验收：同认证种类、同主体字符串的 A/B 合成服务，未登记的跨服务策略不得通过 B 的写门，已登记路径可用；无需新增真实登录或通用策略引擎。**（2026-11-17 已修复：新增可选 `strategyScopes`（策略 → 服务集合、可选连接器集合、用途集合），构造期要求指向已注册策略且不重复；注入后 `begin` 核对服务、连接器与用途，未登记组合一律 `precondition_failed`。未注入时保持既有“只比较 auth_kind”行为，由宿主显式选择。新增 1 项用例（已登记用途可用；未登记用途、未登记服务、未登记连接器分别拒绝）。全量 178 文件/1678 通过+1 跳过。schema 仍为 36。）**

- [x] **AUDIT-37：回收终态登录挑战，避免累计满额后永久拒绝登录（P1）。** 定位：[WebAuthn 登录](../src/application/webAuthnLoginService.ts)、[挑战存储](../src/infrastructure/sqlite/domainStore.ts)。当前过期/已消费挑战仍计入全表 256 条上限，重复登录最终耗尽且重启不恢复。要求为终态设置有界保留/回收或复用规则，保留有效挑战的一次性校验；不以无限扩容或新增限流平台替代修复。验收：反复 begin、正常登录、过期及重启跨越容量边界后仍可恢复，旧断言不能重新消费，满额失败不破坏其他设备。**（2026-11-18 已修复：`insertWebAuthnLoginChallenge` 在容量压力下调用 `reclaimTerminalLoginChallenges`，只删 `consumed`/`expired` 终态行、按签发时间最旧优先、单次至多容量 1/4，`issued` 行不动；被回收的旧断言随后报 `precondition_failed`，仍不能重新消费。新增「反复 begin 后容量压力下回收终态挑战，仍可继续登录」用例；`webAuthnLogin` 7 项通过。无表/迁移，schema 仍为 36。）**

- [x] **AUDIT-38：通知排期同时满足预算与静默（P2）。** 定位：[通知时间规则](../src/domain/inboundFailureNotification.ts)、[回顾排期复用](../src/domain/reviewSchedule.ts)。预算满额推进到次日 UTC 零点后须重查静默，不能在静默期投递；沿用现有有界时间计算与预算口径。验收：UTC 22:00–07:00 静默加当天满额时顺延到次日非静默时间，另覆盖现有时区组合与无策略的立即通知；保持已声明的最大顺延上限，不重建调度器。**（2026-11-18 已修复：`planNotificationSchedule` 在 `daily_budget` 顺延到次日 UTC 零点后，若结果仍晚于当前时刻则再查静默并顺延，`reason` 更新为 `quiet_hours`；沿用既有最大顺延天数与预算口径。`inboundFailureNotificationPolicy` 5 项通过。无表/迁移，schema 仍为 36。）**

- [x] **AUDIT-39：顺延通知不得阻塞后续即发通知（P2）。** 定位：[通知 relay](../src/application/notificationService.ts)、[待通知查询](../src/infrastructure/sqlite/domainStore.ts)。当前先取最早一批再跳过未来通知，会反复扫描同一批；应在限量前筛选可处理项，或使用有界扫描保证后续就绪项推进。验收：队首超过一批的未来通知之后新增即发通知，可及时投递且未来通知不提前发送；终态清理与批次上限保持，不放大全表读取。**（2026-11-18 已修复：端口新增 `listRelayableOutbox(limit, now)`，SQL 用 JOIN `deliveries` 在限量前排除 `retry_wait AND next_retry_at > now`；`relay` 改用它。新增「队首被未来通知占用时 relay 不再反复扫描同一批」用例，并更新两处既有断言（未来项不再计入 `skipped`）。`inboundFailureNotificationPolicy` 与 `localReviewSchedule` 共 14 项通过。无表/迁移，schema 仍为 36。）**

- [x] **AUDIT-40：崩溃投递恢复覆盖第 101 条及以后记录（P2）。** 定位：[通知恢复](../src/application/notificationService.ts)、[投递查询](../src/infrastructure/sqlite/domainStore.ts)。不能以最早 100 条历史记录代替未决记录查询；按 `delivering` 等待恢复状态有界分批推进。验收：100 条已完成记录之后的在途通知崩溃，重启可转入既有恢复状态；重复恢复幂等，通知核对/重试不调用业务连接器。**（2026-11-18 已修复：端口新增 `listDeliveriesByState(state, limit, cursor?)`，按 `(updated_at, delivery_id)` 游标有界推进；`recoverDeliveries` 分页（每页 100、最多 200 页）。`actionCenter` 的「崩溃恢复覆盖第 101 条及以后的在途投递」用例通过。无表/迁移，schema 仍为 36。）**

- [x] **AUDIT-41：截止字段独立校验，拒绝非法日期自动顺延（P2）。** 定位：[映射契约](../src/contracts/declarativeMapping.ts)、[字段归一](../src/domain/declarativeMapping.ts)。合并此前“变换选择绕过时区”和“Date 自动顺延”两项：`due_at` 无论使用何种合法变换，都必须符合截止字段约束；原始日期应在归一前检查日历合法性。验收：`identity`/`trim` 下的无时区或非日期值、2 月 30 日和 4 月 31 日均拒绝，合法闰日/偏移与已规范化时间可用；不猜本机时区，不以新依赖替代窄校验。**（2026-11-18 已修复：`due_at` 无论何种变换都走 `parseDeadline`，先检查日历合法性再要求显式时区；`identity`/`trim` 不能绕过。`declarativeMapping` 域 8 项与应用 7 项通过。无表/迁移，schema 仍为 36。）**

- [x] **AUDIT-42：统一认证到期与刷新语义，消除查询顺序影响（P2）。** 定位：[会话到期与刷新](../src/application/accountAuthService.ts)、[时间判定](../src/domain/authSession.ts)。当前直接 refresh 与先 getStatus 再 refresh 的结果不同；明确按策略已有刷新能力处理，状态查询不能偶然改变仍可合法刷新的机会。验收：同一注入时间下两种调用顺序一致，过期 access token 不授予读写，合法刷新仍复核主体，撤销/刷新失败保持阻断；不把 access token 到期一律等同 refresh token 失效。**（2026-11-18 已修复：新增 `refresh_required` 会话状态与 `authExpiryOutcome`；可刷新的过期只关闭授权、保留材料，`refresh` 可回到 `ready`，不可恢复才转 `reauth_required`；刷新成功清除 `token_expired`。`accountAuth` 新增「无刷新能力才要求重认证」与「先查询再刷新与直接刷新一致」2 项；认证 5 文件/54 项通过。无表/迁移，schema 仍为 36。）**

- [x] **AUDIT-43：区分映射文本值与变换错误（P2）。** 定位：[映射变换结果](../src/domain/declarativeMapping.ts)。用判别结果替代与普通文本冲突的 `"invalid"`/`"missing_timezone"` 哨兵，避免合法标题或课程代码被当成错误。验收：两种同名文本在普通字符串字段中可用，真正的非法日期/缺时区仍给出原稳定错误码；只调整窄接口，不增加异常包装层。**（2026-11-18 已修复：`TransformResult` 改为 `{ok:true,value}` / `{ok:false,reason}` 判别联合，不再用与文本冲突的哨兵值；同名文本可作普通字段值，非法日期仍返回原错误码。`declarativeMapping` 域 8 项通过。无表/迁移，schema 仍为 36。）**

- [x] **AUDIT-44：落实映射条数与去重缓存容量（P2）。** 定位：[映射上限](../src/contracts/declarativeMapping.ts)、[映射服务](../src/application/declarativeMappingService.ts)。构造期应用已声明的 32 条上限，并为草稿摘要 Set 定义有界容量及满额行为；只需现有内存台账的窄限制。验收：映射边界与连续不同草稿超限时明确拒绝/背压，既有重复识别仍有效，不静默淘汰后再次接受旧草稿；不引入持久缓存系统。**（2026-11-18 已修复：`DeclarativeMappingService` 构造期按 `DECLARATIVE_MAX_MAPPINGS` 拒绝超限；草稿摘要缓存上限 `DECLARATIVE_MAX_DRAFT_CACHE=256`，满额不淘汰、置 `cacheFull` 并在视图报 `draft_cache_full`。`declarativeMapping` 应用 7 项通过。无表/迁移，schema 仍为 36。）**

- [x] **AUDIT-45：实际替换设备凭据后失效旧手机会话（P2，必要完善）。** 定位：[设备凭据替换](../src/application/deviceService.ts)、[手机会话吊销](../src/application/mobileHttpBoundary.ts)。已存在的 Cookie 只绑定设备 ID；替换成另一凭据后应通过宿主复用现有吊销能力或等价身份绑定清理旧会话。验收：A 登录后替换为 B，A 的旧 Cookie 无法继续读取私密内容，B 可重新登录；正常签名计数更新不视为换钥，不要求所有设备统一下线。**（2026-11-18 已修复：会话记录签发时 `credential_ref`，`authenticate` 返回它；`assertSessionCredential` 与设备当前 `credential_ref.object_id` 比较，接入 `requireSession` 与 WebAuthn 登录签发处。`deviceApproval` 18 项、`webAuthnLogin` 7 项通过。无表/迁移，schema 仍为 36。）**

- [x] **AUDIT-46：邮件变体来源集合由宿主绑定（P2，接线前完善）。** 定位：[来源声明](../src/contracts/emailVariant.ts)、[收件人规则](../src/domain/emailVariant.ts)。当前只校验调用方填写的来源标签；在后续接入行动计划前，用宿主提供的源发件人/收件人引用集合校验成员身份，不能仅凭 `source_sender` 标签证明合法。验收：伪标为来源收件人的合成第三方被拒绝，合法 reply/reply_all 及显式 forward 仍可登记；继续保持零账户读取、零真实派发，不把当前声明台账说成已发信漏洞。**（2026-11-18 已修复：`EmailVariantSource` 新增可选 `sender_ref`/`recipient_refs`，规则层要求标签命中集合，伪标的第三方被拒绝；合法 reply/reply_all 与显式 forward 仍可登记。`emailVariant` 6 项通过，`later05` 演示传入宿主集合。无表/迁移，schema 仍为 36。）**

- [x] **AUDIT-47：外部写等待超时后保留实际在途调用的账户占位（P2）。** 定位：[派发宿主](../src/application/actionDispatchHost.ts)、[邮件](../src/application/actionService.ts)、[社交](../src/application/socialReactService.ts)、[消息](../src/application/messageSendService.ts)。上层超时记 unknown 不等于底层写 Promise 已结束，不能随即允许同账户下一写与其重叠；复用共享账户协调，在实际未结算期间阻断新写并保留只读核对。验收：A 超时但迟到生效期间 B 不开始，A 结算后 B 可按自身批准执行，社交相反目标状态不倒序；无自动重发，不因仅有 unknown 历史而永久冻结账户，也不扩大到全局锁。**（2026-11-18 已修复：`ActionDispatchHost` 新增 `unsettled` 计数，锁内 +1、底层 Promise 真正结算才释放；超时后同账户新写 `precondition_failed`，结算后恢复，不因 unknown 历史永久冻结。`actionDispatchHost` 7 项（含「上层超时后底层写未结算前，同账户新写被拒绝」）通过。无表/迁移，schema 仍为 36。）**

- [x] **AUDIT-48：消息与社交批准过期后可显式续签（P2）。** 定位：[社交批准](../src/application/socialReactService.ts)、[消息批准](../src/application/messageSendService.ts)。幂等短路须要求旧批准仍有效；未派发且计划未过期时，重复批准应沿现有签发路径重验载荷/账户，更新期限、revision 和一次性绑定。验收：跨批准期限后显式重新批准可完成一次派发，旧批准不可用；有效批准重复请求保持幂等，已写派发意图仍拒绝重批，不自动续签。**（2026-11-18 已修复：`social_react`/`message_send` 的幂等短路新增「旧批准仍在期限内」条件；计划未过期且未派发时重复 `approve` 重签期限与一次性绑定。`socialReact` 40 项、`messageSend` 23 项通过。无表/迁移，schema 仍为 36。）**

- [x] **AUDIT-49：飞书相同签名请求可在失败或 ack 丢失后幂等恢复（P2）。** 定位：[HTTP 验签与 nonce](../src/application/feishuHttpEdge.ts)、[持久事件受理](../src/application/feishuInboundService.ts)。不能在持久受理前占用 nonce 后永久拦住原请求；让同一已验签请求重投进入既有事件去重，明确回滚失败可释放本次占位，冲突载荷仍拒绝。验收：同一 edge、同一签名/nonce 在事务失败后恢复，以及提交后 ack 丢失重投，最终均可确认且只受理一次；不新增持久重放框架，不放宽签名和时间窗。**（2026-11-18 已修复：`checkSignature` 只判重不登记，`handle` 在持久受理成功后登记 nonce 并按需淘汰；事务失败可重投，冲突载荷仍拒绝。`feishuHttpEdge` 19 项（含「受理事务失败后同一签名请求可重投」）通过。无表/迁移，schema 仍为 36。）**

- [x] **AUDIT-50：事实停止使用后仍可删除本地值（P2）。** 定位：[遗忘服务](../src/application/forgetService.ts)、[事实状态规则](../src/domain/fact.ts)。`stop_use→delete_local` 不应因禁止 `suppressed→suppressed` 而在删除前失败；复用墓碑和版本校验处理已抑制事实的本地清除。验收：用最新 revision/generation 串联两操作，值对象与索引被清除、抑制保留，旧候选不可复活；错版本仍拒绝，重复删除结果明确，不宣称物理擦除或远端删除。**（2026-11-18 已修复：`suppressFact` 对已抑制事实幂等返回，`stop_use → delete_local` 不再被状态机拒绝；值与索引清除、墓碑保留。`forget` 集成新增「先停止使用再删除本地值不被状态机拒绝」等用例，9 项通过。无表/迁移，schema 仍为 36。）**

- [x] **AUDIT-51：删除外部收集项后同版本来源重读不复活（P2）。** 定位：[收集项遗忘](../src/application/forgetService.ts)、[外部受理](../src/application/inboxService.ts)、[邮件重读](../src/application/emailReadService.ts)。删除收集项及外部键后，旧墓碑只绑定已删除 ID，重读会分配新 ID；需保留最小来源关联并在再次落正文前按既有抑制语义检查。验收：同账户/连接器/来源的同版本邮件重读不重新落盘或生成候选，其他来源正常受理；新版本和显式重新受理按现有规则处理，不以整账户永久禁读替代修复。**（2026-11-18 已修复：`forgetInboxItem` 额外写 `source` 墓碑；`applyExternalInboxContent` 落正文前检查，同版本重读 `revision_conflict`，其他来源正常受理。`loop` 集成「删除外部收集项后同版本来源重读不复活」通过。无表/迁移，schema 仍为 36。）**

- [x] **AUDIT-52：人工修订或拒绝后失效旧搜索内容（P2）。** 定位：[事务修订](../src/application/commitmentService.ts)、[事实拒绝](../src/application/factService.ts)、[搜索投影](../src/application/searchService.ts)。受影响写入口应同事务失效对应索引，查询不得继续展示状态/版本已失效的缓存正文。验收：先建索引再改标题或拒绝事实，旧词不返回旧内容；正常重建后新内容可检索，遗忘抑制不被解除；不要求每次搜索全库重建。**（2026-11-18 已修复：`commitments.update` 在标题/下一步/等待对象变化时、`facts.reject` 在拒绝后，同事务内 `deleteSearchDoc`。新增集成用例「拒绝事实后旧索引不再返回其内容」；`forget` 9 项通过。无表/迁移，schema 仍为 36。）**

- [x] **AUDIT-53：上传统一预检按本次文件判断派发状态（P2）。** 定位：[目标前置检查](../src/application/targetPrecheckService.ts)、[上传派发](../src/application/courseUploadDispatchService.ts)、[统一复核接口](../src/application/dispatchReadiness.ts)。任一文件有派发记录不等于整计划所有文件均已派发；向上传复核传递本次文件身份，保留逐文件唯一派发与独立批准消费。验收：装配真实统一复核器的合成两文件计划，首文件成功、显式重新批准后可上传第二个，重复上传首文件仍拒绝；不开放批量自动上传或真实账户操作。**（2026-11-18 已修复：`DispatchReadiness.assertReady` 新增可选 `fileIndex`，课程上传台账用 `findCourseUploadDispatchByPlanFile` 只判断本次文件，派发服务传入 `file_index`。`courseUploadDispatch` 34 项通过。无表/迁移，schema 仍为 36。）**

- [x] **AUDIT-54：课程读回对象身份必须匹配请求（P2）。** 定位：[课程读取服务](../src/application/courseReadService.ts)、[提交核验](../src/application/courseSubmissionDispatchService.ts)。在返回远端作业/提交前比较课程与作业 ID，不能用 B 的开放条件或提交状态证明 A；连接器结果仍只是数据。验收：除对象 ID 外字段完全相同的错目标响应在预派发阶段零写，派发后核验不报 verified/成功；正确对象仍可完成，保留既有 unknown 核对语义，不新增远端 CAS 要求。**（2026-11-18 已修复：`readSubmissionChecked`/`readAssignmentChecked` 比较课程与作业 ID 与请求，不一致抛 `connector_response_invalid`。`courseRead` 新增「读回对象身份与请求不一致时失败关闭」，6 项通过。无表/迁移，schema 仍为 36。）**

- [x] **AUDIT-55：飞书回调正文读取具有有界期限（P2）。** 定位：[飞书 HTTP 正文边界](../src/application/feishuHttpEdge.ts)。当前只限总字节，`reader.read()` 可无限等待；在现有读取函数补总读取期限及超期取消，不需要通用 HTTP 防御平台。验收：不结束的合成流按期返回稳定失败码并释放读取归属，正常 JSON、超限提前取消、签名和重投语义保持；只用 Request/Stream，不开真实监听。**（2026-11-18 已修复：`readBodyCapped` 增加总读取期限 `FEISHU_BODY_TIMEOUT_MS=5_000`，超期取消并释放，映射 `invalid_payload`；正常 JSON、超限取消、签名与重投语义保持。`feishuHttpEdge` 19 项（含「不结束的正文流按期限失败并释放读取」）通过。无表/迁移，schema 仍为 36。）**

- [x] **AUDIT-56：soak 健康与收尾报告使用真实总数（P2）。** 定位：[soak 计数](../src/entries/r10LiveSoak.ts)、[存储计数/分页](../src/infrastructure/sqlite/domainStore.ts)。`listDeliveries(10000)` 与 `listPendingOutbox(10000)` 实际被存储限制为 100 条，不能用列表长度报告总数；复用计数接口，必要时补一条按 pending 状态聚合的窄查询。验收：超过 100 条的合成记录在 health/report/返回值中计数准确，待处理与全部投递口径分开；无需运行真实长时 soak，也不放宽列表上限。**（2026-11-18 已修复：端口新增 `countOutboxByState(state)`；`r10LiveSoak` 健康与收尾报告改用 `countDeliveries()` 与 `countOutboxByState("pending")`。新增 `outboxCounts.test.ts` 2 项（150 条时计数准确且列表仍截断、空队列全零）。无表/迁移，schema 仍为 36。）**

以上为静态审查与必要完善清单，AUDIT-01–56 均已修复并附各批实际运行的定向与全量结果。所有修复均为离线 L0：未运行真实服务、未使用真实账号、未启动监听或长时 soak，也未提交 Git。未覆盖项（真实账户/连接器、真实隔离执行、真实工件安装与实例启停、真实云草稿与发信、飞书与手机真机验收、真实 soak）须由用户点名对象与效果后另行授权。

#### 上一轮已完成（2026-11-16）

- [x] **AUDIT-09：让策略回顾遵守账户范围与撤销状态（P1）。** 定位：[回顾服务](../src/application/reviewService.ts)、[自动化策略](../src/application/automationService.ts)。读取私密对象前按 `policy.account_ids` 与当前账户授权过滤，不能把仅绑定 A 的策略扩成全账户回顾。验收：A/B 合成账户各有记录，绑定 A 的策略不读 B 的内容、不计 B 的条目；A 暂停/过期/撤销后不再使用其内容生成摘要，正常获准回顾仍有效。**（2026-11-16 已修复：`ReviewService.reviewScope` 按 `policy.account_ids` 与当前 `active` 账户计算内容范围，五类来源均在读取标题/预览前过滤；承诺要求绑定的账户全部在范围内，单账户对象要求 `account_id` 命中，未绑定账户的对象在限定范围时排除；账户来源只展示策略声明账户的状态元数据；`account_ids` 为空的旧策略保持全量只读，显式 `getReview` 请求不变。新增 1 文件/3 项测试（A/B 隔离、暂停/恢复/撤销、旧策略兼容）；定向 5 文件/35 项、全量 138 文件/1306 通过+1 跳过，typecheck/build 通过。无 schema/迁移。残余：不覆盖跨进程并发策略执行与真实账户来源。）**

- [x] **AUDIT-10：阻断 MCP 并发停止误删新连接记录（P1）。** 定位：[MCP 生命周期](../src/application/mcpTransportService.ts)。按资源串行化启停，完成停止时校验连接实例或 generation，不能按资源 id 无条件删除。验收：两个 stop 同时持有旧连接，首个完成后启动新连接，再完成旧 stop，新连接的记录、状态与显式停止能力仍保持正确。**（2026-11-16 已修复：`McpTransportService` 新增按资源 Promise 队列，`start`/`stop` 串行执行且排队者在轮到时重读记录；`stop` 只删除仍指向本次记录的项，排队后的第二个 stop 返回 `skipped not_running` 且不重复调用连接停止。新增 1 文件/2 项测试（两个并发 stop + 重启、停止后重启），可控停止门证明新连接记录、状态与显式停止能力保持；全量 138 文件/1306 通过+1 跳过，typecheck/build 通过。无 schema/迁移。残余：串行化只覆盖单进程内调用，不等同跨进程占位（AUDIT-08），启动超时后的迟到连接归属仍归 AUDIT-11。）**

- [x] **AUDIT-11：保留 MCP 启动超时后的资源归属与占位（P2）。** 定位：[MCP 生命周期](../src/application/mcpTransportService.ts)。启动超时不等于底层启动结束；未收尾前不能释放占位让同资源再次启动。迟到连接补偿停止失败须保留句柄和可诊断状态，不能吞错后失管。验收：超时后显式重试不突破单资源连接上限；迟到成功、迟到失败和补偿停止失败均有确定归属及可恢复的显式 stop。**（2026-11-16 已修复：`McpTransportService` 新增 `pendingStarts` 占位，超时后一直保留到底层启动收尾；收尾期间同资源 `start` 直接 `precondition_failed`，占位也计入全局运行上限。迟到成功只做一次有界补偿停止；补偿失败把记录置为 `failed/shutdown_degraded` 并保留连接句柄，显式 stop 可继续收尾。迟到失败不创建连接，占位释放后允许重试；收尾期间显式 stop 等待迟到结果后再判定，不提前伪报释放。启停等待期限可经 `mcpTransportTimeoutMs` 注入（缺省 10 秒，仅限 1–120000ms）。新增 1 文件/4 项测试（迟到成功补偿、迟到失败重试、补偿失败保留句柄、收尾期间 stop 等待），MCP 传输定向 4 文件/22 项；全量 139 文件/1310 通过+1 跳过，typecheck/build 通过。无 schema/迁移。残余：仅进程内状态；补偿停止失败后若连接永久挂起，显式 stop 仍只能按期限失败并保持记录，底层取消协议归 AUDIT-12。）**

- [x] **AUDIT-12：约束 MCP 后台在途调用并落实取消/停止协议（P2）。** 定位：[MCP 调用服务](../src/application/mcpTransportService.ts)、[传输端口](../src/ports/mcpTransport.ts)、[资源运行时](../src/application/resourceRuntime.ts)。区分上层等待超时与底层任务终止，增加在途上限和取消/收尾约定，stop 不得在后台调用归属不明时伪报释放完成。验收：注入不结束的合成调用，连续并发和超时均保持有界；停止、取消与迟到结果不留下失管调用，也不自动重发。**（2026-11-16 已修复：新增 `InflightCallRegistry`，每个资源最多 2 个在途调用，超出以 `precondition_failed` 失败关闭；`call` 端口接受可选取消信号，signal 中止只表示取消请求，名额在底层 Promise 结算后才释放；上层超时只 abort 并抛 `deadline_exceeded`，不自动重发。`stop` 先拒绝新调用并取消在途，再调用 `connection.stop()`，有界等待全部结算后才删除记录并返回 `stopped`；停止或等待失败保留 `failed/shutdown_degraded` 与连接，迟到结算后可显式 stop 收尾。状态新增 `in_flight_calls`，上限新增 `max_inflight_calls`；fake 主机新增忽略取消的 `stuck` 步骤与 `releaseStuck()`。新增 1 文件/7 项测试（在途上限、超时取消与迟到结算、连续超时不累计、停止等待、停止失败保留归属、运行时侧两项）；MCP/资源定向 8 文件/65 项、全量 140 文件/1317 通过+1 跳过，typecheck/build 通过。无 schema/迁移（仍为 30）。残余：在途记账仅进程内，取消能否终止底层任务取决于适配器；宿主不合作时只能保持名额占用与可诊断状态。）**

- [x] **AUDIT-13：禁止消息意图提交后被重复批准改成过期（P2）。** [消息服务](../src/application/messageSendService.ts)在 revision 检查后、期限处理前要求不存在派发记录，否则 `action_already_dispatched`。barrier 在已产生合成远端效果后阻塞回执，正常/丢回执两种情况下跨期限重复批准均保持计划与派发快照不变；结算与只读核对一致收敛，发送恰好一次。已先红后绿；消息定向 4 文件/37 项通过。无迁移，不覆盖真实消息平台。

- [x] **AUDIT-14：消息核验绑定已知远端消息 id（P2）。** [回执核验](../src/application/messageSendService.ts)与[结果分类](../src/domain/messageDispatchOutcome.ts)共同绑定已知发送 id；同会话同正文的 B 不能替代 A，mismatch 不覆盖 A。即时/延后错 id、纯分类、无 id 的 unknown 只读恢复均通过；包含在消息定向 4 文件/37 项内。执行成功与核验不一致仍分开，不自动重发。

- [x] **AUDIT-15：将手机批准路由的路径计划与挑战主体绑定（P2）。** [手机路由](../src/application/mobileHttpHandler.ts)把 URL 计划 id 作为独立参数交给[批准事务](../src/application/deviceApprovalService.ts)，四类台账均在验签和写入前比较挑战计划。A URL + B 的有效断言返回 409/`precondition_failed`，计划、批准、挑战、私密对象和设备签名计数均不变；同一 B 断言随后仍能批准 B，A 自身批准也通过。新增四项先红后绿；设备/手机定向 7 文件/75 项通过。旧二参数服务调用兼容，真实认证器仍未验收。

- [x] **AUDIT-16：消除回顾调度超过 8 条策略后的永久饥饿（P2）。** [回顾服务](../src/application/reviewService.ts)使用实例内 policy-id 环形游标，仅事务提交成功后推进；skip 仍占名额，每轮最多 8 条。10/17 条、前八条暂停/关闭/已排队、事务回滚、重启去重和单策略入口隔离通过；回顾定向 3 文件/24 项通过。周期去重与每日预算不变；游标不持久，频繁重启仅跑一轮不保证公平。

#### 同轮扩展检查（2026-11-16）

- [x] **AUDIT-17：MCP 排队启动复查启用状态（P2）。** [传输服务](../src/application/mcpTransportService.ts)在资源队列真正轮到启动时重读激活台账。barrier 证明排队期间停用后启动为 `precondition_failed`，底层启动次数不增加；MCP 定向 4 文件/24 项通过。只覆盖本进程调度，不撤回已开始的传输。
- [x] **AUDIT-18：失败但未释放的 MCP 连接继续占容量（P2）。** 同一服务按资源对 starting、pending start、running 及仍持有连接的 failed 记录去重计数。四个停止失败连接阻断第五个，显式停止释放一个后第五个可启动；包含在上述 MCP 定向中。`running` 投影仍只表示运行态，不假报 failed 连接已释放。
- [x] **AUDIT-19：资源版本差异覆盖环境键清单（P2）。** [目录比较](../src/application/resourceCatalog.ts)新增 `env_keys_changed` 增删计数；同内容摘要但键变化仍要求审查，键重排及省略/空数组不产生假差异。页面不显示键名或值；[版本差异测试](../test/application/resourceVersionDiff.test.ts) 8 项通过。
- [x] **AUDIT-20：社交意图提交后禁止重复批准改写（P2）。** [社交服务](../src/application/socialReactService.ts)采用与消息相同的派发存在守卫。两项 barrier 先红后绿；正常/丢回执、跨期、重启核对均不改在途快照，react=1；社交主测试 39 项通过。
- [x] **AUDIT-21：邮件核验绑定已知远端回执身份（P2）。** [邮件服务](../src/application/actionService.ts)要求已知回执 id 与查询 id 相同，版本相同不足以 verified。即时/延后 send=A、query=B 均 mismatch，保留 A，执行仍 succeeded；邮件定向 2 文件/58 项通过，unknown 仍只查询不重发。
- [x] **AUDIT-22：邮件延后核对解引用回执正文（P2）。** 同一服务在私密读取内取真实远端 id，不把本地 `object_id` 传给连接器。严格查询、重启、对象缺失/版本漂移均通过；已有证据不可用时失败关闭，不降级到 operation 查询。包含在邮件定向中，日志与通知无合成回执 canary。
- [x] **AUDIT-23：刷新认证材料后重新证明账户主体（P1）。** [认证服务](../src/application/accountAuthService.ts)撤下旧 ready/verified，再用新材料复核当前账户指纹；同主体恢复就绪，换主体/异常/空值进入 `reauth_required`，revision 仅增加一次。认证与派发门 2 文件/30 项通过，失败时发送/查询为 0，主体/令牌/错误 canary 不进入日志或维护投影。不改变授权门，不证明真实认证或 OS 隔离。
- [x] **AUDIT-24：轮询超时后保留在途占位（P2）。** [轮询服务](../src/application/observationPollingService.ts)为每个 binding 使用 `InflightCallRegistry(1)`，超时只 `abort()` 请求终止，名额只在底层 Promise 结算后释放；另有 `processing` 门覆盖整次 `pollOnce`，迟到响应不能受理或推进游标。未结算或受理未收尾时，同来源恢复以 `precondition_failed` 拒绝。轮询四文件 51 项通过（含超时未结算、迟到响应、processing 重入）。
- [x] **AUDIT-25：死信恢复保留证据并安排来源重读（P2）。** [轮询服务](../src/application/observationPollingService.ts)的单条/批量恢复把死信改为 `retrying` 并保留历史尝试与错误证据，只清空 `dead_lettered_at`；事务提交后才复位同来源全部已装配 binding 的内存游标。恢复要求同 `source_kind` 且事件类型在允许清单内，未装配或在途时失败关闭；下一次轮询从起点重读，由持久回执去重，只有事件再次受理成功才删除失败行。事务失败不推进游标、尝试数继续累计；分页重读、重启持久与批量上限校验均通过，包含在轮询四文件 51 项内。

上述已完成修复合并定向 **21 文件/266 项通过**，轮询四文件另 **51 项通过**（同轮扩展共 25 文件/317 项）；**全量 `npm test` 141 文件/1378 通过+1 跳过（共 1379 项），`npm run typecheck` 与 `npm run build` 通过**（Node.js v24.13.1，工作目录 `D:/pi-personal-agent`）。本轮无 schema 变化（仍为 30），不读取真实凭据、不启动真实服务、不改系统或提交 Git。

#### 已完成：保留修复与验收记录

- [x] **AUDIT-01：阻断已冻结或吊销设备的旧会话私密读取（P1）。** 定位：[手机会话认证](../src/application/mobileHttpBoundary.ts)、[台账预览路由](../src/application/mobileHttpHandler.ts)、[统一最终预览](../src/application/finalPreviewService.ts)。受保护请求与私密解引用必须复查设备当前状态，不能只验证 Cookie 期限或 actor 结构，也不能只依赖未接线的会话清理方法。验收：登录后冻结/吊销设备，旧 Cookie 访问台账深链、维护与完整预览均失败，正常设备仍可访问，错误输出无正文。**（2026-11-15 已修复：`requireSession` 在会话认证后调用 `DeviceApprovalService.assertSessionDeviceActive` 按台账复查；登出仍只校验会话本身以允许清理 Cookie。新增 2 项路由测试；定向 7 文件/93 项、全量 108 文件/1061 通过+1 跳过。残余：单次请求内认证与台账读取之间仍有毫秒级冻结竞态，归入后续事务化范围；`MobileHttpBoundary.revokeDevice` 仍未接线，本修复不依赖它。）**

- [x] **AUDIT-02：在课程派发意图事务中复查账户与批准绑定（P1）。** 定位：[上传派发](../src/application/courseUploadDispatchService.ts)、[提交/重交派发](../src/application/courseSubmissionDispatchService.ts)。远端预检等待结束后，在最终事务内重读账户状态、主体、同意版本及批准/nonce 可用性，再同事务消费批准与写意图。验收：用 barrier 在预检期间暂停/撤销账户或改变绑定，外部写调用为 0，失败事务不留下意图或批准消费；正常派发有效。**（2026-11-15 已修复：新增共享守卫 [courseDispatchAccountGuard](../src/application/courseDispatchAccountGuard.ts)，在两个派发服务的 `BEGIN IMMEDIATE` 意图事务内先重读计划与其 revision，再按 `assertRaisedEmbeddedApproval` / `assertAccountUsable` / 连接器匹配 / `assertIssuedEmbeddedApprovalNonce` 复核，随后同事务消费批准并写意图；外部预检与字节重读不变。新增 8 项 barrier 测试（上传：暂停、吊销、主体改绑与 nonce 删除、计划丢弃；提交：吊销、同意版本漂移、nonce 删除、计划丢弃），均在远端读取阻塞期间改台账，断言错误码、连接器调用 0、意图行 0、批准 `consumed_at` 仍为空；正常派发路径回归通过。定向 8 文件/122 项、全量 108 文件/1069 通过+1 跳过。残余：remote 调用已发出后仍可能因远端自身状态变化失败，属既有 `unknown` 结算范围；账户暂停与远端读之间的事务外窗口已消除，但事务外前置检查仍保留为快速失败。）**

- [x] **AUDIT-03：清理测试与普通文档中的真实个人信息（历史隐私问题）。** 定位：[SMTP 测试](../test/adapters/smtpSendConnector.test.ts)及本路线图真实发信记录中的地址、带姓名的主题与附件名。以合成值或不含个人信息的描述替换，保留行为与结果语义。验收：限定源码/测试/文档扫描无已知个人信息残留，受影响合成测试通过；报告明确区分当前文件清理与 Git 历史残留，历史改写须另行授权。**（2026-11-15 已修复当前文件：SMTP 测试的收发件地址改为 `sender@example.edu` / `recipient@example.edu`，带姓名主题改为 `合成主题：报告提交`，断言同步更新，附件仍用通用名与合成字节；路线图 R7 真实发信记录改为“账户主体 / 用户指定收件地址 / 一份文本报告”的描述，不再复述地址、姓名、附件名、字节数与哈希前缀。在 `src/`、`test/`、`docs/` 对已知地址、姓名、主题与个人邮箱域名扫描无命中；`smtpSendConnector.test.ts` 6 项通过，全量 108 文件/1069 通过+1 跳过，typecheck/build 通过。未经授权的 Git 历史仍保留原文：`bdf5450`（SMTP 测试）与 `3cbbfd3`（R7 记录）可由 `git log -S` 检出；历史改写未执行，需单独授权并协调共享分支。）**

- [x] **AUDIT-04：统一入站回执与 Inbox 的来源隔离键（P2）。** 定位：[观察受理](../src/application/observationIngestService.ts)、[外部 Inbox 写入](../src/application/inboxService.ts)、[存储外部键查询](../src/infrastructure/sqlite/domainStore.ts)。回执按 connector/scope 隔离，而首次 Inbox 查询退回 account_id + source_id，需统一来源命名空间，或在绑定阶段明确拒绝冲突组合，并说明兼容/迁移方式。验收：两个已接受 connector 使用相同 account scope 与 object_id 时互不覆盖或错误复用，原有重投去重、revision 更新与账户/租户隔离仍有效。**（2026-11-15 已修复：`SourceRef` 新增可选 `connector_id`（存储 JSON 严格 schema 同步），入站受理在来源引用中写入绑定连接器；Inbox 外部键改为“账户 + 连接器 + 来源对象”，查找与插入/更新共用同一计算。两个连接器同账户同 `object_id` 各自成项；同连接器的新版本仍复用原收集项并推进 revision；重投仍按事件返回 `duplicate=true`；缺省连接器的旧键（本地录入、R6 只读导入、历史行）保持原格式且不会被新键误命中。无 schema/迁移（列与唯一索引不变），旧行不回填。新增 2 项测试（跨连接器隔离 + 更新/重投/外部键查找）；`observationIngest` 14 项、相关 4 文件/33 项、全量 108 文件/1071 通过+1 跳过，typecheck/build 通过。残余：同一逻辑来源若同时经旧 `captureExternal` 与入站观察进入，会形成两个收集项（不同命名空间），需由宿主二选一或后续提供显式映射；租户范围仍无外部键。）**

- [x] **AUDIT-05：对手机 HTTP 请求体实施流式大小与读取期限限制（P2）。** 定位：[HTTP JSON 读取](../src/application/mobileHttpHandler.ts)。不得在 request.text() 完整缓冲后才核对实际大小；应累计字节、超限取消读取，并施加有界读取期限，不信任声明长度。验收：无 Content-Length 的超限分块请求提前停止，不结束的流超时，正常 JSON 与认证/CSRF 行为保持；仅使用离线 Request/Stream，不启动真实监听。**（2026-11-15 已修复：`readJson` 改为 reader 分块累计，超过 256 KiB 立即 `cancel()` → `payload_too_large`；`Promise.race` 施加默认 5 秒读取期限（可注入 1 ms–30 s），超时取消读取 → `deadline_exceeded`，HTTP 映射新增 408。`Content-Length` 只做格式校验与快速拒绝。新增 2 项离线 Stream 测试（512 KiB 无长度分块提前停止、不结束流超时且后续请求正常）；手机路由 11 项、定向 3 文件/35 项、全量 108 文件/1073 通过+1 跳过，typecheck/build 通过。残余：只限制请求体读取，不限制请求头或下游处理期限；未接真实监听、TLS 与慢网实测。）**

- [x] **AUDIT-06：严格解析手机 TLS 绑定地址并校验私有范围（P2）。** 定位：[TLS 配置校验](../src/application/mobileTlsConfig.ts)。先严格解析 IP，再检查 loopback/RFC1918/ULA，localhost 单独处理，其他域名拒绝，不按字符串前缀放行。验收：形似私有地址的域名、畸形 IP、公网与通配地址均拒绝，合法私有 IPv4/IPv6 仍通过；不读真实证书、不启动监听、不改系统设置。**（2026-11-15 已修复：`isPrivateBindHost` 先用 `node:net` 的 `isIP` 判定字面量，IPv4 按 octet 检查 127/8、10/8、172.16/12、192.168/16，IPv6 经 URL 规范化为压缩形式后只放行 `::1` 与 fc00::/7（ULA），带 zone 的地址拒绝；`localhost` 大小写不敏感精确匹配，任何域名都不再按前缀通过。新增 17 个拒绝样例（`10.example.com`、`192.168.evil.test`、`172.16.example.com`、`fc.example.com`、`localhost.`、前导零/短写/超界 IPv4、`fe80::1`、文档地址、IPv4-mapped、zone 等）与 5 个新增通过样例（127/8、172.31、fc00/fdff、非压缩 `::1`）；`mobileTlsConfig` 5 项通过，全量 108 文件/1074 通过+1 跳过，typecheck/build 通过。仍未读取证书/私钥、未创建目录、未启动监听或修改系统设置。）**

- [x] **AUDIT-07：修正资源版本切换时的 generation 投影与激活 CAS（P2）。** 定位：[资源激活台账](../src/application/resourceActivation.ts)。版本/摘要变化时应保留真实 CAS generation，同时独立表达该版本未激活，避免列表返回 generation 0 而激活要求既有 generation。验收：v1 激活后目录只保留 v2，调用方按公开列表可完成 v2 激活；摘要变化仍需重新批准，旧版本不自动启用，停用与并发冲突行为正确。**（2026-11-15 已修复：`list` 的 `inactive` 分支保留台账真实 `generation`（无记录才为 0），`state` 仍独立表达当前目录版本未激活；`activate` 的 CAS 与存储 WHERE 条件不变。新增 2 项测试：目录只剩 v2 且台账仍为 v1 时，列表给出 v2 `inactive` + 真实 generation，旧 v1 载入被拒，带 v2 版本号的停用与旧 generation 的启用均 `revision_conflict`，按列表 generation 激活 v2 后 generation 递增且可载入；目录摘要漂移时列表给出真实 generation，旧摘要批准 `payload_digest_mismatch`，按当前摘要重新批准后可载入。既有 MCP 版本切换、摘要变化与 generation CAS 断言同步更新；定向 4 文件/40 项、全量 108 文件/1076 通过+1 跳过，typecheck/build 通过。残余：台账每次只保留当前一行，切换后旧版本的停用只能按其存储版本发起；未提供历史版本激活审计表。）**

- [x] **AUDIT-08：为 soak 单实例建立原子占位与失败释放（P2）。** 定位：[live soak 运行器](../src/entries/r10LiveSoak.ts)。消除先检查 PID、初始化后再普通写 PID 的竞争窗口，初始化失败时仅释放自己取得的占位。验收：两个进程同时竞争同一合成临时根仅一个获得运行权，陈旧占位安全处理，初始化/关闭故障不误删他人占位，健康与报告不互相覆盖；测试有界且隔离，不启动真实长时常驻。**（2026-11-15 已修复：`SoakRuntime` 新增 `createFileExclusive`（`wx` 语义），系统实现与测试 fake 同步；新增 `acquireSoakInstanceLock`，在打开数据库与初始化之前原子取得 `soak.pid`，存活持有者（含本进程 pid）直接 `soak already running`，陈旧/损坏占位在二次确认内容未变后删除并重试（最多 3 次，持续争用失败关闭）；初始化失败经 `releaseSoakInstanceLock` 只释放自己的占位，退出清理仍只删除内容等于本进程 pid 的文件。新增 3 项测试：并发/同 pid 争用仅一个成功且陈旧与损坏占位可替换；运行中第二实例被拒且不覆盖 `health.json`/`soak.pid`；私有库路径被目录占用导致初始化失败后占位被释放且无 report/health。`r10LiveSoak` 11 项、全量 108 文件/1079 通过+1 跳过，typecheck/build 通过。残余：占位回收在二次读取与删除之间仍有极窄竞争窗口；不跨主机文件系统（如 NFS）保证。）**

<a id="pending-work"></a>

### 1.2 后续功能待办（审查问题之后）

这里只列未完成部分；既有离线核心不重复列成新任务。每项完成后补证据链接再勾选，不能把“设计已写”当作“功能已交付”。当前 NEXT-01/02/04/05/07/11 已完成 L0 切片并勾选（证据见各项附注），NEXT-03 已接通合成课程上传的逐文件设备批准，真实手机与课程接入待验收，NEXT-11 切片 1–5 已依次接通 fake `message.send`、结果通知与台账、手机批准/派发/待处理、fake `message.read` 入站与有界轮询，以及本机单条合成纯文本回复；切片 6–7 已接通手机与飞书群消息的单条 `message.reply`，切片 8 已接通 private Pi 在宿主登记的工具面中自主选择飞书群发现与消息读取，切片 9 已接通用户提供链接时的单篇飞书云文档读取，切片 10 已接通 private Pi 自然语言读取本机工作台，切片 11 已接通自然语言搜索当前私密工作区，切片 12–19 已接通自然语言创建待整理 Inbox 项、待确认个人事实候选、结构化事务候选、本地邮件草稿，以及从原请求直达本次创建的草稿、待整理事项、事实候选和事务候选；切片 20–21 已接通自然语言准备邮件发送预览与已保存邮件回看，切片 22 已接通自然语言准备飞书群消息回复，切片 23 已接通自然语言搜索有权限的飞书云文档并继续读取；随后又接通既往对话检索、消息发送/回复统一可见性，以及 Pi 权威消息与重试语义，并接通自然语言管理事务、事实和 Inbox 来源。真实消息、真实飞书工具选择、文档搜索与回复留到 GATE-04/GATE-09；NEXT-09 已完成 public 传输启停、只读调用接缝与仓库内合成 stdio 联调（§10.20–§10.21a），public 自然语言 MCP 与 Magpie 项目引用（§10.21g–§10.21j），以及宿主显式 private MCP、private Pi 白名单工具与带 Magpie 密钥的远端网关（§10.21k–§10.21l）；真实 MCP 网关与 Windows 进程环境隔离仍待验收；NEXT-08 已完成按服务认证适配清单与离线就绪核对（§10.22）、认证会话接入统一派发复核（§10.23）与消息派发接入同一写认证门（§10.24），真实认证执行未开始；NEXT-10 已完成 private Skill 快照、用途与出口边界的离线切片（§10.25）、只读边界视图与本机校验的工作台入口（§10.26）、快照与已审查目录绑定（§10.27），以及 Pi 对已核验 Skill 的原生按需加载（§10.27a）；NEXT-12 已完成 public provider 声明与首版工具 profile 的离线就绪检查（§10.28），并把只读就绪页接入工作台（§10.29），实际配置路径、provider/model 与真实调用未核定；LATER-01 已完成合成改进请求与不可变候选登记（§10.30）、固定评估清单与宿主声明证据（§10.31）、本地候选审查包/页面（§10.32）、工作区持久化（§10.33，schema 31）、本地拒绝决定（§10.34）、手机只读候选查看（§10.35）、手机拒绝与候选列表页（§10.36、§10.37）、候选重做关联（§10.38）、隔离边界证据登记（§10.39）与审查就绪门（§10.40）、预算状态与请求停止（§10.52）、正向审查批准与批准期限（§10.105）、单次授权与授权效果绑定（§10.114、§10.115）、重做与失败证据语义（§10.117、§10.118），以及课程映射检查写回候选台账（§10.191），真实评估执行/激活/部署未开始；LATER-03 已完成 A 级扩展槽位激活与崩溃窗口结算（§10.41）、精确回退（§10.42）、串行化与恢复核对（§10.43、§10.44）、手机只读入口（§10.45）、任务版本固定（§10.46）、健康失败停用（§10.47）、在途核对（§10.48）与保留摘要（§10.49），并补批准复核门、记录操作种类/结算理由、恢复区分激活与回退及加载期历史校验（§10.108、§10.111–§10.113、§10.116），真实工件安装、实例启动与权限恢复未开始；LATER-04 已完成 B 级逐项验收（§10.50）与 C 级人工变更审查（§10.51，schema 34），真实隔离执行、运行时验收与人工部署未开始；private ResourceLoader 默认仍为空，配置界面只可显式注入已核验 Skill，显式 private MCP 继续通过固定白名单工具接入；其余未开始。

- [x] **NEXT-01：完成手机端可操作界面。** 串起待处理、完整行动卡、退回/拒绝、普通批准、独立派发与 unknown 核对，补草稿修订与版本变化提示；JSON 路由可用不等于手机界面可用。详见 [M1 手机闭环](MOBILE_AND_SELF_IMPROVEMENT.md)。**（2026-11-15 切片 1：只读首页与详情页；切片 2：公开登录页、同源脚本与批准/退回/执行/登出，详情页显示本设备可用批准；切片 3：新增 `GET /mobile/ledger` 关注页，只列 unknown/失败/未核验记录，邮件/social 提供查询式核对按钮，课程与通知重试只显示状态；脚本对 `revision_conflict`/`challenge_invalidated`/`stale_approval` 等冲突提示“内容或批准已变化，必须重新加载预览”并提供重新加载按钮，不自动重试或静默批准。2026-11-16 切片 4：关注页在维护投影允许时新增“重发通知”，经 `POST /mobile/ledger/notification/retry` 只重送同一 Delivery（服务端按记录归属取投递，客户端不能指定 `delivery_id`/通道/收件人），课程台账与无投递返回 unsupported，过期 410，结果 `reexecuted: false`，不调用邮件 `send` 或 social `react`；本机重试 actor 门不变，另加已配对设备入口；新增 2 项集成测试，全量 112 文件/1114 通过+1 跳过，typecheck/build 通过。2026-11-16 切片 5：`GET /mobile/drafts/{id}`、`GET /mobile/drafts/{id}/page` 与 `POST /mobile/drafts/revise` 允许已配对设备只改主题/正文，产生新 revision（收件人/目标/可见范围/附件从原修订继承）；同一事务失效绑定计划的 `issued` 批准与开放挑战，旧计划显示“内容已变化”，新挑战/批准返回 `payload_digest_mismatch`，派发前置仍复核草稿摘要；修订零连接器调用、不自动生成新计划；新增 3 项集成测试，全量 112 文件/1117 通过+1 跳过，typecheck/build 通过。2026-11-16 切片 6：`GET /mobile/app.js` 改为 `no-cache` + 由脚本字节计算的 `sha256` ETag，支持 `If-None-Match` 弱比较返回 304；所有手机页面只引用一处同源脚本并写入匹配的 `integrity`，页面仍 `no-store`、CSP 仍 `script-src 'self'`，不引入 service worker/版本化 URL/长缓存；新增 2 项测试，全量 112 文件/1119 通过+1 跳过，typecheck/build 通过。仍待：真实手机浏览器/认证器验收。）**
  - [x] **NEXT-01 后续：手机工作台界面与文案改进。** 新版待处理页、邮件详情和执行记录已通过华为真机联合验收。用户独立完成合成邮件的预览、批准、一次模拟发送和只读核对，确认按钮清楚、无需横滑。见[新版真机验收](GATE_03_MOBILE_ACCEPTANCE.md#gate-03-mobile-ui-live)。
  - [x] **华为桌面快捷入口。** 同一图标可打开待处理和合成邮件详情；换用无现存会话的临时宿主后，点击图标仍可自动登录。见[快捷入口真机验收](GATE_03_MOBILE_ACCEPTANCE.md#gate-03-home-screen-shortcut)。
  - [ ] **NEXT-01 手机前端专项优化。** 当前批次和验收见[升级阶段 1](#product-upgrade-delivery)。
    - [x] **输入、运行中与完成页主路径收口（L0）。** 图片、文件入口和「发给 Pi」组成同一操作行，附件额度只在辅助技术说明和超限反馈中出现；运行中页先给进度和流式答复，「补充说明」与停止入口按需展开；完成页先给答复、结果与「接着问 Pi」，低频的对话遗忘收进页末折叠项。合成首页、输入、运行中和完成页在 320、390、768 CSS 像素及双倍字号下无横向溢出；相关 3 个文件 54 项回归、typecheck 与 build 通过。华为真机触控与读屏并入统一验收。
    - [x] **流式阅读状态与恢复入口收口（L0）。** 处理中标题不再与状态标签重复；流式阅读卡向辅助技术标记忙碌，结束后清除；「刷新状态」只在实时连接不可用或中断时出现，自动恢复后收起；长答复的固定「回到最新」入口采用 48 像素触控高度并避开窄屏安全区。相关页面、脚本和 UI 定向回归通过；真实长答复与华为读屏留统一验收。
    - [x] **实时答复跨手机会话恢复（L0）。** 已配对的 Tailscale 手机在实时连接关闭后可恢复过期会话，继续读取原请求。手动刷新若要登录，也会登录后返回原页。合成回归验证连续错误只触发一次会话恢复，原请求读回已保存答复，Pi 执行总计一次。华为后台恢复待联合验收。
    - [x] **手机端术语、页面名称与模型设置规范（设计）。** 参考 Codex 的模型和推理强度选择、运行中引导，以及 Claude、Gemini 和 Copilot 的公开交互。统一「对话」「提案」「方案」「执行」「核验」的含义，具体对象和影响由预览说明。见[命名规范](MOBILE_WORKSPACE_UI_DESIGN.md#手机端术语与命名规范设计基线)。
    - [x] **更新手机主流程术语（L0）。** 合成页面与 HTTP 回归覆盖新对话、继续对话、运行中引导、清除对话、提案、执行记录和结果核验。批准、执行与只读核验仍分别走原有操作。
    - [x] **跨场景文案复审与收敛（L0）。** 按[文案验收表](MOBILE_WORKSPACE_UI_DESIGN.md#mobile-workspace-copy-review)统一对话、主动提案、邮件、消息和课程的主按钮、状态及失败反馈；具体对象和操作后果由标题与摘要说明。移除了草稿页面中的 `revision`、运行反馈中的“批准挑战”和“执行仍需单独确认”等实现词或混合承诺，改用“新版本”“本设备确认”“已批准，待执行”。合成页面、脚本和 HTTP 文案回归通过。
    - [ ] **新版术语与模型选择的华为验收。** 从同一条合成对话测试选择器、运行中引导、后续推理切换、续问与恢复，再用一条合成行动区分批准、执行、核验。[联合验收方案](UNIFIED_REAL_ACCEPTANCE_PLAN.md)。
    - [x] **待处理、邮件详情与执行记录的视觉和动效。** 合并验收配色、按钮形状、小屏布局与操作反馈。华为桌面图标进入后完成合成邮件的预览、批准、单次模拟发送和核对，本机 Chrome 另验减少动态效果。见[三页专项验收](GATE_03_MOBILE_ACCEPTANCE.md#gate-03-mobile-visual-polish)。
- [x] **NEXT-02：将统一最终预览与目标前置检查接入动作处理链路。** 各台账逐个切换，保持最终载荷来源一致、能力门顺序、批准绑定和 intent-before-call；只读投影已有，派发侧采用仍待完成。详见 [E1-d](PLATFORM_EVOLUTION.md)。**（2026-11-15 邮件、课程与 social 已切换：新增共享 `application/dispatchReadiness.ts`（同一 `TargetPrecheckService` + `FinalPreviewService`，未就绪 `precondition_failed`、已开始 `action_already_dispatched`、`plan_digest` 不一致 `payload_digest_mismatch`）。邮件在锁内既有预检后、写意图前调用；课程上传/提交在远端复核与字节/作业校验后、写意图前调用；`r8Canvas` 注入 `course_upload` / `course_submission` 复核。social 在锁内首个只读校验事务后调用，再在第二个事务中重新校验并写意图（服务只读不能在派发事务内执行），`createSocialActionCenter` 注入 `social_react` 复核。失败均零意图、零批准消费、零连接器调用，能力门/批准绑定/intent-before-call 顺序不变。新增 6 项注入测试（邮件 3、上传 1、提交 1、social 1）。课程重交共享同一提交服务，已随提交覆盖。）**
- [ ] **NEXT-03：补齐课程/social 的设备批准接缝。** 复用设备身份、用户验证、期限与一次性挑战；逐动作证明漂移后零派发，不从邮件设备批准推导其他台账已经支持。详见 [M1](MOBILE_AND_SELF_IMPROVEMENT.md)、[R9](R9_SOCIAL_REACT.md)。**（2026-11-16 切片 1：social 后端接缝。schema v25 重建 `approval_challenges`，去掉 `action_plans` 外键并补 `subject_kind`（旧行记 `email_action`），挑战摘要 v2 绑定台账类型；新增 `requestSocialApprovalChallenge` / `approveSocialPlan` / `approveSocialPlanWithWebAuthn` / `dispatchApprovedSocialPlan`，复用配对设备、origin、用户验证、期限与一次性消费，批准与派发仍是两个独立请求。7 项新测试覆盖复用、单次派发、revision/摘要漂移、重放、跨设备与跨台账拒绝、WebAuthn 路径；失败均连接器 0、派发 0 行。全量 110 文件/1097 通过+1 跳过，typecheck/build 通过。2026-11-16 切片 2：课程提交后端接缝。schema v26 再次重建 `approval_challenges`，CHECK 扩为 `email_action`/`social_react`/`course_submission`，旧行原样保留；`CourseSubmissionPlanService` 新增 `CourseSubmissionDeviceApprovalPort`（`approveInTransaction`），`CourseSubmissionDispatchService` 新增 `dispatch` 别名；`DeviceApprovalService` 新增 `requestCourseSubmissionApprovalChallenge` / `approveCourseSubmissionPlan` / `approveCourseSubmissionPlanWithWebAuthn` / `dispatchApprovedCourseSubmissionPlan`，挑战绑定计划 revision、`plan_digest`、账户主体、文件列表快照与 nonce，预览不含路径与字节。10 项新测试覆盖挑战绑定/复用、设备批准一次派发、本机批准后 `revision_conflict`、摘要漂移、账户主体漂移、同意版本漂移、assertion 重放、跨设备、跨台账与 WebAuthn 路径；失败均连接器 0、派发 0 行。全量 111 文件/1107 通过+1 跳过，typecheck/build 通过。2026-11-16 切片 3：social/课程提交手机路由与页面。新增 `/mobile/social/plans/{plan_id}` 与 `/mobile/course-submission/plans/{plan_id}` 两套前缀，各提供 JSON 预览、服务端私密页、挑战、批准与独立派发；台账关注页新增 `/mobile/ledger/{ledger}/{safe_ref}/page` 详情入口（课程上传仍 `precondition_failed`）。服务端始终以 URL 计划 id 覆盖请求体，批准与派发分离，`pi-dispatch-ready` 只表示本设备有可用批准；approval 类漂移统一 409。3 项课程 HTTP 集成测试 + social 路由用例覆盖批准前 0 调用、批准后恰好一次派发、旧 revision/已消费重放、摘要漂移零派发、详情页可打开与 401/403；全量 112 文件/1112 通过+1 跳过，typecheck/build 通过。2026-11-16 切片 4：待处理列表跨台账合并。`/mobile/pending` 与首页同时投影邮件、social 与课程提交计划，每项以 `ledger` 判别并按台账生成详情链接；`prepared` → `approval`，批准后无派发 → `dispatch`，批准已消费但无派发 → `verification` 并关注，`dispatching`/`intent_recorded` → `in_flight`，`unknown` → `verification`，终态隐藏；另一设备只读 `effect: "none"`。课程提交无独立期限时不伪造，页面显示“无独立期限”；课程旧行缺 `safe_ref` 时列表回退 `plan_id`，详情仍按安全引用失败关闭；未装配台账不聚合。列表与页面不含正文、收件人、目标对象 id、作业/文件名/摘要或本地路径，连接器调用 0。新增 4 项测试，全量 112 文件/1123 通过+1 跳过，typecheck/build 通过。切片 4 交付时，课程上传设备批准与真实手机验收仍待后续；单文件合成上传已由下方切片 5 补齐。）**
  - [x] **NEXT-03 L0 设备批准接缝。** social、课程提交及单文件合成课程上传均已接通独立批准与派发。切片 5 仅显式装配的 `fake-course` 可用，本机绑定文件与指定设备，手机同源预览及 WebAuthn 批准。文件、作业、计划或会话漂移时无派发意图、无连接器调用。换钥后旧会话与旧绑定均失效。单文件最多模拟上传一次，unknown 不重试。真实手机与真实课程接入分别留到 GATE-03/GATE-08 按范围验收。见[接口契约](DATA_AND_API_CONTRACTS.md#mobile-course-upload-l0)和[合成回归](../test/application/courseUploadDispatch.test.ts)。
  - [x] **NEXT-03 切片 6（L0）多文件计划逐文件批准。** 宿主选定文件，手机按文件分别预览、批准和派发。用同一合成计划验证两个文件各派发一次，批准不可跨文件，旧单文件批准可继续读取。见 [接口契约与回归](DATA_AND_API_CONTRACTS.md#mobile-course-upload-per-file)。
  - [x] **NEXT-03 手机重交（L0）。** 合成手机会话预览覆盖关系，独立批准和派发。批准后远端轮次变化时零派发，只读回旧轮次时记 `unknown`，重复请求不重交。见 [§9.49a 离线验收](PLATFORM_EVOLUTION.md#next-03-mobile-resubmit-offline)。
- [x] **NEXT-04：贯通来源 → Inbox → 用户确认事务 → 草稿。** 在既有状态库上补交互，来源可追溯、重投去重；外部文本只形成候选，不自授批准。详见 [E1-e](PLATFORM_EVOLUTION.md)。**（2026-11-16 切片 1：确认事务 → 草稿绑定与计划继承。schema v27 为 `email_drafts` 补可空 `commitment_id`/`commitment_revision`、部分索引与成对触发器（旧行 NULL、不回填）。`drafts.prepare` 只接受成对绑定且事务须为 `confirmed`/`active`/`waiting`，候选/终态/revision 漂移 `precondition_failed` 且零草稿；`revise`/`reviseFromDevice` 不可改绑并在同一事务复核；`prepareFromDraft` 继承两字段并追加 `commitment_unchanged` 前置条件；批准与派发在批准签发/意图写入/批准消费/连接器调用之前复核，失败时批准仍为 `issued`、计划仍为 `approved`，无自动重发；同一 `operation_id` 换绑 `request_id_conflict`。新增 6 项测试（绑定/拒绝/漂移/重启/重复操作），定向 7 文件/74 项、全量 112 文件/1129 通过+1 跳过，typecheck/build 通过。2026-11-16 切片 2：手机端事务候选与草稿补绑。新增 `GET /mobile/commitments`（仅 `confirmed`/`active`/`waiting`，`due_at` 升序、缺失最后）与 `POST /mobile/drafts/bind`（严格四字段）；仅未绑定且任何修订都无计划的草稿可补绑，已绑定/已有计划/事务缺失/标识不符/revision 漂移/非可绑定状态均 `precondition_failed`，revision CAS 不符 `revision_conflict`；绑定不改 revision、不建计划/批准/挑战、连接器 0 次，记 `draft.commitment_bound`，日志不含标题/正文/事务 id；不可解绑或改绑，链接只报 `current`/`changed`/`missing`，不静默升级；页面仅在可补绑时读取候选标题。新增 6 项测试（服务 5 项、HTTP 1 项），定向 emailDraft 21 项、mobileHttpHandler 27 项，全量 112 文件/1135 通过+1 跳过，typecheck/build 通过。仍待：从来源自动起草、解绑/改绑、真实来源连接器、`message.send` 与失败/死信投影。）**
- [x] **NEXT-05：完善个人事实与偏好的工作台入口。** 展示来源和允许用途、支持纠正/停止使用/遗忘；验证旧后台候选不复活，语义提取只产候选。详见 [E1 日常功能清单](PLATFORM_EVOLUTION.md)。**（2026-11-16 切片 1：契约、服务与页面。`WorkbenchContextSummary` 增加 generation、允许用途与来源摘要（source_id/kind/trust/observed_at/object_revision；不含账户主体、连接器或 Inbox 标识）。新增严格 `workbenchFactActionInputSchema` 与 `submitFactAction`：先校验已解锁会话、actor 与常量时间 CSRF；纠正委托 `FactService.correct`（revision+generation CAS、新值、显式确认、追加 `user_confirmed`、删旧值对象与搜索索引），停止使用委托 `ForgetService.forget(mode="stop_use")`（先 tombstone 再抑制、保留值、不报删除），遗忘委托 `delete_local`（额外删值并报告 `storage_journal` 残留）。旧 generation/旧来源版本候选与已抑制事实均 `revision_conflict`；`propose` 始终只产 candidate+inferred，不自动确认。页面 Context 显示来源与允许用途，仅候选/已确认渲染指向 `/workbench/facts` 的纠正/停止使用/遗忘固定表单；锁定页无令牌/原文，页面无脚本或外部资源。不创建 Approval/ActionPlan/Outbox/Delivery，不调用连接器/模型/通知；日志不含原文、来源标识或令牌。新增 6 项测试（来源/用途投影、锁定/他人/CSRF/缺 generation、纠正旧候选与索引失效、停止使用、遗忘、候选只读幂等）与 `npm run e1:facts` 演示；定向 3 文件/30 项，全量 125 文件/1223 通过+1 跳过，typecheck/build 通过。无表/迁移，schema 仍 30。仍待：真实 HTTP 宿主必须只接受同源 POST 并复核令牌；真实设备/passkey 验收、远端删除/撤销账户与索引自动重建不在本切片。）**
- [ ] **NEXT-06：补本机每日/每周回顾。** 显式选择来源、用途与时间窗，沿用预算、静默和暂停；没有获准本地模型时保持确定性展示。详见 [E1-g](PLATFORM_EVOLUTION.md)。**（2026-11-16 切片 1：确定性本机回顾。新增 `LocalReviewRequest`/`LocalReviewView` 与严格 `workbenchReviewInputSchema`：显式 `period`（daily/weekly）、半开时间窗 `[start_at, end_at)`、来源子集、用途与每来源上限（默认 20、上限 50）；每日窗口 ≤48h、每周 ≤8d，重复/空来源、过宽窗口、非法用途与上限均 `invalid_request`。`ReviewService.getReview` 只读取所选来源（未选来源完全不读取）；事实必须 `allowed_purposes` 含请求用途且未被抑制，排除项单独计数；标题/预览有界，按时间倒序再主键升序稳定排序。`automation` 只读投影 `local_review` 策略的暂停状态、预算、静默时段与 `quiet_now`、通知模式，本切片不排队、不投递。`WorkbenchService.getReview/getReviewPage` 仅已解锁本机 actor 可读，锁定页 401 且无内容，页面无脚本/表单；视图固定 `model="none"`、`external_effects="none"`、模型/连接器调用 0。新增 1 文件/10 项测试与 `npm run e1:review` 演示；定向 10 项、全量 126 文件/1233 通过+1 跳过，typecheck/build 通过；schema 仍 30，无迁移。仍待：按策略定时生成及静默/预算投递、真实本地模型接入、手机端回顾页；本切片不产生通知或外部效果。2026-11-16 切片 2：策略调度的计数摘要投递（宿主触发，无 timer）。回顾选择（`period`/`sources`/`purpose`/`limit_per_source`）存入既有 `automation_policies.schedule_json` 的 `local_review` 字段，登记时校验周期、来源非空且不重复、用途与上限，未知字段/`synthetic_watch` 携带均 `invalid_request`；无表/迁移，schema 仍 30。新增 `domain/reviewSchedule.ts`（窗口、周期键、`source_id=local_review:{policy}:{period}:{periodKey}` 去重键与不透明 `review_ref=review_<sha256 前 32 位>`）与 `runScheduledReview`：先判 `unregistered`/`paused`/`notification_off`/`invalid_policy`/`already_queued`，全部未读私密来源；窗口为尾部 `[now-period, now)`，每日按 UTC 日期、每周按当周周一；同一周期只排一条 Delivery（事务内复查），`queued`/`deferred`/`skipped` 三态。命中静默时段写 `retry_wait`/`next_retry_at` 顺延到首个非静默分钟；每日预算按模板只读计数，`delivered` 按 `updated_at`、其余按 `COALESCE(next_retry_at, created_at)`，满额推进到次日零点、最多 30 天；`expires_at=max(now, deliver_after)+24h`，到期由既有 relay 投递。载荷为 `local_review_digest` 模板，`safe_args` 恰七字段（`review_ref`、`period`、五个计数），不含标题/正文/事实值/来源标识；卡片深链 `pi-workbench://review`、动作仅 `private_workbench.open`。策略投影新增 `schedule.review` 与 `last_delivery`；锁定页 401 且无内容，宿主触发不要求解锁但只读安全计数。新增 `findLatestDeliveryByTemplate` 窄查询、`npm run e1:review` 扩展演示与 1 文件/9 项测试；定向 2 文件/19 项、全量 127 文件/1242 通过+1 跳过，typecheck/build 与 `git diff --check` 通过。仍待：宿主定时调度循环、真实本地模型接入与真实通道投递。2026-11-16 切片 3：配对手机只读回顾页。新增 `GET /mobile/review`（JSON `{review}`）与 `GET /mobile/review/page`（私密 HTML），均要求手机会话并通过设备活动复核（未认证 401、冻结 403 `device_frozen`）；查询严格限定 `period`/`sources`/`purpose`/`limit_per_source`，未知键、重复单值键、空或重复来源、非法枚举、上限非 1..50 均 `invalid_request` 且零命令日志。窗口由注入时钟按 `localReviewWindow` 推导为尾部半开区间，客户端不能提交 `start_at`/`end_at`。`ReviewService.getDeviceReview`（命令 `getDeviceLocalReview`）只接受 `surface="paired_device"`+passkey+已验证 actor，本机 actor 被拒。页面复用切片 1 的确定性条目渲染（事实只显示 kind/state/generation，账户只显示 account_id），提供三个预置组合链接，`data-page="review"`、`no-store`、手机 CSP，无表单/按钮/内联脚本；app.js 对 review 惰性。模型/连接器调用 0，不写 Delivery、不建策略、无外部效果。新增 `test/application/mobileReviewHttp.test.ts` 5 项，并更新三个手机 handler 测试夹具；定向 4 文件/40 项、全量 128 文件/1247 通过+1 跳过，typecheck 通过；schema 仍 30，无迁移。仍待：宿主定时调度循环、真实本地模型接入与真实通道投递。2026-11-16 切片 4：宿主触发的回顾调度循环（无 timer、无自动重试）。新增 `ReviewService.runScheduledTick`（命令 `runScheduledReviewTick`）与 `LocalReviewTickSummary`/`LocalReviewTickEntry`：单事务内按 `policy_id` 升序处理至多 `LOCAL_REVIEW_MAX_POLICIES_PER_TICK=8` 条 `local_review` 策略，超出记 `truncated=true` 并留待下轮；逐条保持 `unregistered→paused→invalid_policy→notification_off→already_queued` 门顺序与持久周期去重，共享同一摘要模板的每日预算与静默顺延；每条结果附 `next_due_at`（daily 次日 UTC 零点、weekly 下周一 UTC 零点，`nextLocalReviewPeriodStart`）。原 `runScheduled` 单策略行为保持不变。摘要只含结果、计数、时间与不透明引用，`review.tick` 日志只带 `count`；`model_calls=0`、`connector_calls=0`、`external_effects="none"`，不要求解锁，配对设备 actor 仍被拒。新增 `test/application/localReviewTick.test.ts` 5 项与 `npm run e1:review` 的 `scheduled_tick` 演示行；定向 2 文件/14 项、全量 129 文件/1252 通过+1 跳过，typecheck/build 通过；schema 仍 30，无迁移。仍待：真实本地模型接入、OS 定时唤醒与真实通道投递。）**
  - [x] **每日与每周回顾离线闭环。** 同一临时库验证暂停、静默顺延、共享每日预算、重开库去重以及跨日跨周生成新摘要。真实模型和通知仍待统一验收。见 [§10.19a](PLATFORM_EVOLUTION.md#next-06-review-offline)。
  - [x] **跨台账动作回执进入回顾。** 邮件、社交、课程、消息发送与回复共用只读状态投影，手机按动作类型进入正确台账；合成回归覆盖六类动作与载荷隐藏。真实模型稳定性、OS 定时唤醒、真实通知通道与真机体验仍留统一验收。
- [x] **NEXT-07：补入站故障与恢复投影。** 在已有持久受理/去重上补有界处理、失败/死信、ack 丢失重投和重启组合验收；先用 fake 事件，不另造消息任务引擎。详见 [E1-e](PLATFORM_EVOLUTION.md)。**（2026-11-16 切片 1：入站失败有界处理与死信投影。schema v28 新增 `observation_failures`（主键同回执四元组、`retrying`/`dead_letter` 状态、死信时间一致性 CHECK、状态索引），旧行不回填。轮询失败按事件累计尝试：七个确定性冲突/请求类码首次失败即死信，其余按 `deadLetterAfterAttempts`（默认 3、硬上限 10）CAS 累计；死信后续批次计 `skipped_dead_letter` 并继续、不停止本批，游标得以越过毒事件且失败行保留；重试成功在受理提交后删除失败行；台账满时省略 `failure_record`、保留原始错误码与游标不推进，只记 `observation.failure_record_failed`。`listObservationFailures` 只读、`limit` 1–200、死信优先再按 `last_failed_at` 降序，结果与日志不含正文/标题/收件人。ack 丢失重投仍 `duplicate` 且不覆盖已更新内容；重启后游标清空但失败行/死信与尝试数保留。新增 6 项测试、替换 1 项冲突用例，`observationPolling` 16 项；定向 7 文件/55 项、全量 112 文件/1141 通过+1 跳过，typecheck/build 通过。仍待：自动重试调度、真实轮询适配器、失败通知投影与 `message.send`。**（2026-11-16 切片 2：入站失败工作台投影与单条死信恢复。新增 `ObservationFailureRef`/`InboundFailureProjection`/`InboundFailureRecoveryResult` 与严格 `observationFailureRefSchema`；窄端口 `InboundFailurePort` 由宿主装配的轮询服务提供，未装配时工作台返回 `configured=false` 全零投影。`getInboundFailureProjection` 只读、默认 50/上限 200，整表计数 `total`/`dead_letter`/`retrying`，列表沿用死信优先排序；`recoverInboundFailure` 只接受完整事件键且仅 `dead_letter` 可恢复，未知/`retrying` 为 `precondition_failed`，恢复只删除失败行、尝试次数下次轮询从 0 重算、不立即受理/不重放正文/不调用连接器（`connector_calls: 0`、`remote_effects: "none"`），不提供批量或按来源恢复。工作台页只读、无表单/脚本，省略 `object_id`/正文/收件人；锁定时 401，非本机 actor `actor_mismatch`。schema 仍为 28，无迁移。新增 1 文件/4 项测试；定向 5 文件/56 项、全量 113 文件/1145 通过+1 跳过，typecheck/build 通过。仍待：自动重试调度、批量/按来源恢复、真实轮询适配器、失败通知投影与 `message.send`。）**（2026-11-16 切片 3：入站死信低敏通知投影。新增 `InboundFailureTemplateArgs`（`failure_state="dead_letter"`、`dead_letter_count≥1`、`needs_attention=true`）与严格存储分支；死信提交后由 `queueInboundFailureNotification` 在独立事务写一条 `source_kind="system"`、`source_revision=1`、模板 `inbound_failure` 的本地 Delivery/outbox。`source_id` 由完整失败事件键逐段编码，仅用于去重；存在任一历史 Delivery 即不再排队，因此跳过死信、重启与恢复后再次死信都不重复提醒。提醒写入容量失败只记 `observation.failure_notify_failed` 与稳定错误码，不回滚死信行、不改变原始错误/摘要/游标。载荷只有三字段，不含事件身份/来源/对象/错误详情/正文；飞书模拟卡片深链固定 `pi-workbench://inbound-failures`，仅允许打开私密工作台。无迁移，schema 仍 28。新增 1 文件/3 项并更新恢复测试精确计数；定向 3 文件/23 项、全量 114 文件/1148 通过+1 跳过，typecheck/build 通过。仍待：批量/按来源恢复、真实轮询适配器、真实飞书与 `message.send`（预算/静默由切片 5 补齐）。**（2026-11-16 切片 4：可重试端口错误的自动重试调度。`SourcePollSchedule` 新增可选 `retry_backoff_ms`（1000..轮询间隔的整数，越界/非整数构造期 `invalid_request`），缺省保持 E1-g-2 的“失败等完整间隔”。运行器只对 `deadline_exceeded`/`connector_unavailable`/`connector_response_invalid`/`internal_error` 做指数退避，第 n 次连续错误等待 `min(interval, backoff × 2^(n-1))`，最多 3 次，之后回到完整间隔；任一成功轮询（含批内 `failed`）清空链，跳过不加速，`forbidden` 撤销并清空。错误结果仅提前重试时附带 `{ attempt, delay_ms, next_retry_at }`。事件级失败、死信与 `capacity_exceeded` 仍等完整间隔，容量满整轮 `backpressure`；计数只存进程内，重启回到完整间隔。新增 1 文件/5 项测试（完整时间线、未配置、不可重试码、确定性死信、构造期校验），定向 5 文件/45 项、全量 115 文件/1153 通过+1 跳过，typecheck/build 通过。仍待：跨重启计数、事件级重试、批量/按来源恢复、真实轮询适配器、真实飞书与 `message.send`（预算/静默由切片 5 补齐）。）**（2026-11-16 切片 5：死信提醒的静默时段与每日预算。`ObservationPollingService` 构造期接受可选 `notificationPolicy`：`quiet_hours`（0–1439 分钟 + IANA 时区）与 `daily_budget`（1–100 整数），非法值 `invalid_request`，缺省与切片 3 一致。静默从当前时刻逐分钟前扫到第一个非静默分钟（跨午夜/DST 由既有 `isQuietHours` 判定）；预算按 UTC 自然日只读计数同模板已安排条数，满额推进到次日零点，最多 30 天，仍无空位则按最后检查日排队而不丢弃。计数中 `delivered` 按 `updated_at`、其他按 `COALESCE(next_retry_at, created_at)`，已顺延提醒占用目标日预算。命中时 Delivery 写 `retry_wait`/`next_retry_at`/`attempts=0`、outbox 保持 `pending`、`expires_at=max(now, deliver_after)+ttl`，记 `notification.deferred`；既有 relay 到期前 `skipped`、到期后投递，无需 timer。每事件键仍最多一条提醒，失败仍只记 `observation.failure_notify_failed`。无表/迁移，schema 仍 28。新增 2 文件/9 项测试（跨午夜、预算跨日、叠加、30 天上限、无策略、非法策略、重启保留与到期投递），定向 4 文件/28 项、全量 117 文件/1162 通过+1 跳过，typecheck/build 通过。仍待：真实轮询适配器、渠道侧预算/静默、真实飞书与 `message.send`。）**（2026-11-16 切片 6：按来源的有界批量死信恢复。新增 `ObservationFailureSourceRef`（连接器/范围种类/范围标识 + `limit` 1–50）与 `InboundFailureBulkRecoveryResult`，严格 schema 拒绝 `event_id`/`binding_id`/前缀/通配符；`deleteDeadLettersBySource` 以单条 SQL 在同一来源的 `dead_letter` 行中按死信时间与事件键升序删除至多 `limit` 条并返回实际数，同一事务统计来源内剩余死信。`recoverFailuresBySource` 只删除来源内最旧死信，`retrying` 与其它来源不动；空来源幂等返回 `recovered=0`/`source_drained=true`；工作台 `recoverInboundFailures` 需已解锁本机 actor，未装配为 `precondition_failed`，失败台账页仍只读。恢复不立即受理、不重放正文、不重发、不调用连接器、不新增提醒或 Delivery，仅删除本地失败行并在删除数大于 0 时记 `observation.failures_recovered`；无表/迁移，schema 仍 28。新增 1 文件/5 项测试，定向 5 文件/32 项、全量 118 文件/1167 通过+1 跳过，typecheck/build 通过。仍待：真实轮询适配器、渠道侧预算/静默、真实飞书与 `message.send`。）**
- [ ] **NEXT-08：补认证策略的真实适配准备与派发接缝。** 按服务核验 subject、期限、刷新/撤销与只读响应；读写用途分离，接入已有派发时不放宽批准。真实认证执行另走 GATE-02/GATE-04。详见 [E1-c](PLATFORM_EVOLUTION.md)。**（2026-11-16 切片 1：按服务的认证适配清单与离线就绪核对。新增 `contracts/authAdapter.ts`（`AuthAdapterProfile` 严格 schema：service/connector/auth_kind/purpose/strategy、`bounded_read_only` 或 `write_readback`、challenge/session 上限、`refresh_required` 与最小刷新余量；响应形态与用途不符、刷新余量不自洽在构造期 `invalid_request`）与 `domain/authAdapter.ts`（按用途推导必需能力：read 需 begin/complete/verify_subject，write 另需 revoke；能力取声明与实际方法交集，比较 TTL 上限、刷新与余量、传输、重复清单，输出固定顺序 blockers）。`AuthAdapterReadinessService` 仅已解锁本机工作台可读，按 service/connector/purpose/profile 稳定排序并给出 ready/blocked 计数；`real_execution` 恒为 `not_run`，任何合成策略一律 `synthetic_transport` 阻断。服务不调用策略方法、不读凭据、不调连接器/网络/模型、不写账户/凭据/活动/Delivery；日志只记命令名与耗时。`ConnectorRegistry` 新增只读 `find`，不改 `require`/`assertCapability`/`assertHost`。新增 2 文件/12 项测试与 `npm run e1:auth` 合成演示（`ready=1 blocked=3`、`strategy_calls=0`、`store_counts: accounts=0 credentials=0`、非法清单 `invalid_request`）；定向 2 文件/12 项，全量 133 文件/1280 通过+1 跳过，typecheck/build 与 `git diff --check` 通过；无表/迁移，schema 仍 30。仍待：把认证会话接入邮件/课程/social/message 派发（不放宽批准与能力门）、按真实服务核验 subject/期限/刷新/撤销的只读响应，以及 GATE-02/GATE-04 的真实认证执行。2026-11-16 切片 2：认证会话接入统一派发复核（写授权门）。新增 `contracts/dispatchAuth.ts`（八类 blocker 固定顺序）与 `domain/dispatchAuth.ts`（纯评估：只取写用途、`ready`、主体已验证、令牌未过期，且优先 network 传输；候选按传输、状态、strategy_id、session_id 确定选择），`application/dispatchAuthGate.ts` 组合账户状态、连接器 manifest 的 `auth_kind` 与进程内会话投影，失败统一 `reauth_required`。`dispatchReadiness.ts` 的 `assertReady` 增加 `accountId` 与可选 `authGate`，在摘要一致后、写意图前执行；邮件、课程上传、课程提交与 social 四处派发传入计划账户。缺省 `createActionCenter` 不注入门，既有派发行为与测试不变；门失败时零意图、零批准消费、零连接器调用，批准保持 `issued`。不读令牌/凭据、不调用策略、不写存储。新增 `test/domain/dispatchAuth.test.ts`（10 项）与 `test/application/dispatchAuthGate.test.ts`（6 项），`npm run e1:dispatch-auth` 演示（无会话 `write_session_missing` → `reauth_required`；写入会话后一次派发 `calls=1`；合成传输 `synthetic_transport` 仍拒绝；`strategy_calls=9`、`store_counts: plans=2 receipts=1`）；定向 3 文件/19 项，全量 135 文件/1296 通过+1 跳过，typecheck/build 与 `git diff --check` 通过；无表/迁移，schema 仍 30。2026-11-16 切片 3：`message.send` 派发接入写认证门。`MessageSendServiceOptions` 与 `createMessageActionCenter` 新增可选 `authGate`（缺省条件展开，不注入时不传给服务），`dispatchLocked` 在计划/批准/账户/载荷只读校验与期限检查之后、意图事务之前调用 `assertWriteAuthorized(initial.plan.account_id)`；阻断抛 `reauth_required`，计划保持 `approved`、批准未消费、无派发行、连接器 `sendCount=0`，事务内仍重读计划与批准。复用切片 2 的纯评估与固定阻断顺序，读写分离/合成传输/主体/期限语义不变；门不替代能力门、批准/nonce 绑定、账户同意、载荷摘要与 intent-before-call。新增 `test/application/messageDispatchAuth.test.ts`（5 项：无写会话零派发、读会话不派生写、合成传输阻断、过期会话双阻断、不注入门保持既有行为），演示 `e1:dispatch-auth` 增加消息账户与 `message.send` 场景（认证前 `reauth_required` → 写会话就绪后 `state=succeeded verification=verified calls=1`，`store_counts: plans=2 message_plans=1 receipts=1`）；全量 136 文件/1301 通过+1 跳过，typecheck/build 与 `git diff --check` 通过；无表/迁移，schema 仍 30。仍待：真实服务的 subject/期限/刷新/撤销核验与 GATE-02/GATE-04 真实认证执行。本项暂不勾选：真实认证执行未开始。）**
  - [x] **合成回复的写认证生命周期。** 读会话、写会话过期、刷新后主体变化与撤销均阻断派发且保留批准。重新核验当前主体后只派发一次。见 [§10.24a](PLATFORM_EVOLUTION.md#next-08-reply-auth-offline)。
  - [x] **GATE-04 合成来源的只读认证。** 主体不符、写会话、令牌过期及撤销均零来源调用。刷新后重新核验同一主体，按轮询间隔从原游标恢复。见 [§10.24b](PLATFORM_EVOLUTION.md#next-08-read-auth-offline)。
  - [x] **课程首次提交与重交的离线写认证。** 只读会话、主体未核验或发生变化、过期与撤销均阻断派发且保留原批准。恢复同一主体的有效写会话后，已单独批准的计划只派发一次。见 [§10.24c](PLATFORM_EVOLUTION.md#next-08-course-write-auth-offline)。
  - [x] **课程单文件上传的离线写认证。** 用临时合成文件验证只读会话、主体不符、过期和撤销时零上传。重新核验同一主体的写会话后，已批准的文件只上传一次。见 [§10.24d](PLATFORM_EVOLUTION.md#next-08-course-upload-write-auth-offline)。
  - [x] **合成点赞的离线写认证。** 只读会话、主体不符、过期和撤销时零派发，原批准保持未消费。重新核验同一主体的写会话后，已批准的点赞只写一次，读回状态为 `present`。见 [§10.24e](PLATFORM_EVOLUTION.md#next-08-social-like-write-auth-offline)。
  - [x] **合成邮件发送的离线写认证。** 只读会话、主体不符、过期和撤销时零发信，原批准保持未消费。重新核验同一主体的写会话后，批准的邮件只发送一次，重复请求不重发。见 [§10.24f](PLATFORM_EVOLUTION.md#next-08-email-send-write-auth-offline)。
  - [x] **普通消息发送的离线写认证。** 同一条已批准的 `message.send` 在只读会话、主体不符、过期或撤销时零发送。重新核验同一主体的写会话后，原计划只发送一次，重复请求不重发。见 [§10.24g](PLATFORM_EVOLUTION.md#next-08-message-send-write-auth-offline)。
- [ ] **NEXT-09：补真实 public MCP 传输的生命周期与出口准备。** 显式启停、环境逐键构造、工具白名单、大小/超时/连接上限及版本固定；现有启用台账不等于进程已启动。真实进程/网络执行单列范围。详见 [E1-f](PLATFORM_EVOLUTION.md)。**（2026-11-16 切片 1：public 传输生命周期离线接缝。新增 `McpTransportService` 的 `start`/`stop`/`status`/`list` 与 `McpTransportHost` 端口；启动需目录命中、`public` lane、启用台账 active 且版本/摘要一致，未启用或不匹配 `precondition_failed`，private `forbidden`，无宿主 `connector_unavailable`。`env_keys` 在目录登记（≤32、去重、拒绝疑似秘密键名），启动时按集合精确比对，应用层不保存环境值；上限为全局运行 4、单资源 1 连接、启动超时 10 s、单值 4096 字节、环境总量 16 KB。同版本重复启动幂等；启动失败记录 `failed`+`failed_code` 后抛出、仅显式重试；停止失败保留连接并以 `shutdown_degraded` 报错；禁用/版本或摘要漂移只令 `stale=true`、`accepting_calls=false`，不自动停止；记录仅进程内，重启即 `stopped`。日志只带资源 id 与固定事件，状态/日志不含环境值或工具输出。无表/迁移，schema 仍 30。新增 `test/application/mcpTransportLifecycle.test.ts` 8 项与 `npm run e1:resources` 演示；定向 1 文件/8 项，全量 130 文件/1260 通过+1 跳过，typecheck/build 通过。仍待：真实子进程/命令执行、真实网络与 MCP 握手、宿主环境注入策略验收。2026-11-16 切片 2：经已启动传输的只读工具调用。新增 `callTool(actor, {resource_id, version, tool, arguments})`（命令 `callMcpTransportTool`），只经本进程同版本 `running` 且 `accepting_calls` 的连接；目录/台账/运行态任一不满足 `precondition_failed`，按启动绑定 `tools` 白名单拒绝 `scope_denied`，参数 UTF-8 超过 16 KB `payload_too_large ["arguments"]`，两项均在调用主机前拒绝。调用受目录 `timeout_ms` 约束，超时 `deadline_exceeded` 且传输仍 running；响应非字符串或超过 `max_response_bytes` 为 `connector_response_invalid`；失败/超时/非法响应都不重试、不自动停止、不切换版本。结果只含资源标识、版本、工具、内容与字节数；参数与正文不入日志。无表/迁移，schema 仍 30。新增 `test/application/mcpTransportCall.test.ts` 8 项与演示 `call_ok`/`call_tool_denied`/`call_stale`/`call_stopped`；定向 2 文件/16 项，全量 131 文件/1268 通过+1 跳过，typecheck/build 通过。仍待与暂不勾选理由同上：真实子进程/网络执行与 MCP 握手未开始。）**
  - [x] 仓库内合成 stdio 联调。显式启动固定 Node 子进程，完成 MCP 2025-06-18 握手、白名单工具调用、超时取消和正常退出。应用只传入声明键，Windows/libuv 补入的系统键已记录，正式进程环境隔离仍待验收。见 [§10.21a](PLATFORM_EVOLUTION.md#next-09-synthetic-stdio)。
  - [x] Windows 合成子进程最小环境。显式构造子进程环境，实测只有 `SYSTEMROOT` 和声明的合成键有值。父进程的 `PATH`、`USERNAME` 和 `SYSTEMROOT` 保持原值。见 [§10.21b](PLATFORM_EVOLUTION.md#next-09-windows-fixture-env)。
  - [x] 合成 public MCP HTTPS 联调。调用固定 origin、已批准版本和白名单工具，超时取消到达底层替身，停用后零新增请求。见 [§10.21c](PLATFORM_EVOLUTION.md#next-09-synthetic-https)。
  - [x] 合成 public MCP HTTPS 握手。固定协议版本 `2025-06-18` 完成初始化后才可调用工具。版本不符时启动失败、工具调用为零。真实网络与 TLS 留到统一验收。见 [§10.21d](PLATFORM_EVOLUTION.md#next-09-synthetic-https-handshake)。
  - [x] 合成 public MCP HTTPS 重定向。初始化收到跨 origin 307 时启动失败，工具调用收到跨 origin 308 时拒绝该次调用，两个场景对重定向目标均零请求。见 [§10.21e](PLATFORM_EVOLUTION.md#next-09-synthetic-https-redirect)。
  - [x] Windows 回环 HTTPS 联合验收。实测 TLS 1.3、证书与主机名拒绝、固定协议版本、白名单、跨 origin 重定向零连接、超时取消及停用零调用。两个临时端口已关闭。见 [§10.21f](PLATFORM_EVOLUTION.md#next-09-loopback-https)。
  - [x] public HTTPS 宿主复用 Pi 1.5.2 MCP 客户端。原有合成验收改走实际宿主适配器，覆盖固定版本、重定向拒绝、JSON/SSE 读取、按次取消与会话关闭。指定服务的配置装配和真实接入仍待推进。见 [§10.21g](PLATFORM_EVOLUTION.md#next-09-pi-https-host)。
  - [x] 工作台宿主支持显式 `public_mcp` 配置和本机 `personal-agent:mcp` 命令。合成验收覆盖启用、单次调用、关闭会话、端点漂移拒绝和撤回。见 [§10.21h](PLATFORM_EVOLUTION.md#next-09-public-mcp-host-config)。
  - [x] 本机 public Pi 对话可按自然语言调用已启用的 public MCP 工具。合成验收覆盖原会话继续提问、无工具请求零握手、同一轮连接复用、未列工具与停用后零请求。见 [§10.21i](PLATFORM_EVOLUTION.md#next-09-public-mcp-conversation)。
  - [x] 可只读引用 Magpie 管理的项目 MCP 文件。合成验收覆盖单一配置地址、点名服务、变更后重新启用、停用和缺失处理。真实项目文件与真实认证路由器尚未联动。见 [§10.21j](PLATFORM_EVOLUTION.md#next-09-project-mcp-config)。
  - [x] **Magpie 项目引用的逐项预检（L0）。** `personal-agent:check` 复用现有装配，逐项说明 public/private 项目服务是已读取、缺失、停用、文件不可读还是不受支持。合成验证已读取、已停用、条目缺失和内嵌认证拒绝，输出无地址或密钥，网络替身调用为零。定向 2 个文件 8 项及类型检查通过。真实项目配置和网关留统一验收。[配置说明](PERSONAL_AGENT_HOST.md#引用-magpie-管理的项目-mcp)。
  - [x] **Magpie 与宿主资源的下次启动来源清单（L0）。** `personal-agent:resources` 统一列出公开/私密模型、Magpie 公开额度来源、显式 MCP、项目文件 MCP 与已登记私密 Skill 的来源、版本、数量和安全可用状态；不读取 Skill 正文、凭据或私密库，不探测连接、不调用模型。合成项目文件验证项目来源、缺失条目与不支持条目如实报告，端点、认证头和路径不进入清单。定向 4 个文件 6 项及 typecheck 通过；真实 Magpie 配置与连接留统一验收。[命令说明](PERSONAL_AGENT_HOST.md#本机-public-mcp) · [分层设计](MAGPIE_INTEGRATION_DESIGN.md#按功能推进)
  - [x] **独立公开模型线路（L0）。** 在真正的 Pi SDK 下以替身传输验证流式增量、权威答复、用量字段和归属标签。切换线路新开会话时使用新模型，断流返回失败，桌面与私密配置保持独立。公开命令支持 `--stream`，原 JSON 输出保持兼容。定向 3 个文件 11 项通过。实际模型线路及 Magpie Usage 留统一验收。[配置与命令](PERSONAL_AGENT_HOST.md#本机-magpie-模型诊断)。
  - [x] **Personal Agent 专用 Pi 配置目录（L0）。** `personal-agent:config` 可一次指定独立配置目录，由其解析默认模型、模型文件和凭据路径；工作台会话和运行目录继续由自身数据根管理。合成测试验证来源正确且凭据读取不参与配置生成。[配置命令](PERSONAL_AGENT_HOST.md#命令)
  - [x] **核对正式 Magpie 的保存额度结构与独立 Pi 别名。** 本机 Magpie `0.1.4777` 只读快照确认百分比和绝对数值并存。回归覆盖数值钱包、纯文本窗口和 Pi provider 别名与 Magpie 供应商不同的宿主投影。输出限状态和快照时间，未触发上游刷新与推理。15 项定向测试、类型检查及构建通过。[额度配置](MAGPIE_INTEGRATION_DESIGN.md#按功能推进)
  - [x] **手机模型选择器展示 Magpie 公开线路额度（L0）。** 初始页面由宿主渲染，重新看到页面时沿用原模型目录读取，额度独立更新。窄屏浏览器复验展开控件零请求、同版本更新保留模型、推理强度和草稿，较早快照有提示。76 项定向测试、类型检查与构建通过。真实华为展示和 Usage 归属留联合验收。 [界面设计](MOBILE_WORKSPACE_UI_DESIGN.md#手机端术语与命名规范设计基线)
  - [x] **合并额度保留实际快照时间（L0）。** 合成快照验证较新的纯文本记录不会刷新旧额度的时间。多条有效额度取最早快照时间，缺少时间时仅显示状态。适配器和宿主目录定向回归共 11 项通过。[额度设计](MAGPIE_INTEGRATION_DESIGN.md#按功能推进)
  - [x] **在正式 Magpie 中核对 Personal Agent 独立项目。** C 盘正式版 `0.1.4924` 已安装独立 Agent 条目，并以 `config.magpie.json` 的专用 Pi 配置重启工作台。实际合成请求返回 `PERSONAL_AGENT_ROUTE_OK`；Usage 单列 `Personal Agent` 1 次调用、140 tokens，未计入原 `Pi`。切换前后原桌面 Pi 的 `settings.json`、`models.json` 和 `auth.json` 摘要一致。当前项目没有登记 MCP 或 Skill 资源，资源启停项按空集合通过；真实个人资料的资源切换在后续接入时按同一条目复验。 [配置分工](MAGPIE_INTEGRATION_DESIGN.md#维护与生效)
  - [x] **Magpie Agents 独立插件与宿主模型配置（L0）。** 使用正式版本已有的 Agent 插件接口，单独声明 Personal Agent 的公开模型、启动设置和 Library 路径。Pi SDK 与合成网关验证选择新线路、独立用量归属、不完整配置拒绝推理、断开恢复后的原线路和桌面 Pi 文件字节一致。后续补齐 Magpie `efforts` 到 Pi `thinkingLevelMap` 的精确映射，覆盖可推理、仅 `off` 和无档位模型；配置生成与模型预检回归同时通过。 [插件接入](MAGPIE_INTEGRATION_DESIGN.md#独立-agents-条目)
    - [x] **标准 Magpie 专用配置自动发现（L0）。** 未显式指定 `--magpie-public-dir` 时，生成器只在个人助理固定专用目录已有 `models.json` 时采用该目录；空目录、仅有设置文件、其他目录和通用 Pi 配置都不自动采用。定向回归覆盖检测边界并验证既有显式路径行为不变。
  - [x] **生成 Magpie 专用宿主配置并验证重启恢复（L0）。** `--magpie-public-dir` 登记公开模型目录和 MCP 来源，拒绝与现有模型或认证文件共用。替身验证启动前检查、启动后快照稳定、重启恢复原公开模型及私密配置一致。18 项相关定向回归及 1 项新增宿主定向回归通过，类型检查和构建通过。 [配置方式](PERSONAL_AGENT_HOST.md#magpie-独立条目)
  - [ ] **Magpie Agents 独立条目现场验收。** 在 C 盘正式版安装项目插件，核对条目显示、Library 目标、模型切换、Usage 归属与实际断开恢复。 [验收步骤](PERSONAL_AGENT_HOST.md#magpie-独立条目)
  - [ ] **手机语音输入与语音答复（后续优化）。** 保留已实现的录音转写、朗读和语音简报。语音体验、华为联验与 Magpie 语音接入排在手机对话、文件和日程提案试用收尾之后。届时核验转写与朗读各自的模型、播放延迟和取消。 [语音模型计划](MAGPIE_INTEGRATION_DESIGN.md#后续语音模型)
    - [x] **Magpie 语音线路的离线接缝（L0）。** 手机录音可单独使用固定本机 `/v1/audio/transcriptions`，登记模型、可选语言和不含个人秘密的 Magpie 应用标识；朗读的 OpenAI 兼容线路也支持同一 Bearer 标识。整机音频继续使用 `private_audio` 保留时间窗。合成回归验证请求格式、归属头、取消、非回环地址拒绝及无独立线路时回退。真实模型、用量归属和华为录音播放留统一验收。
    - [x] **语音能力如实报告（L0）。** Pi 的能力工具分别报告手机语音输入、附件与整机音频转写、语音答复是否已装配，不再因只配置其中一项而误报其他能力。合成回归覆盖仅手机转写及完整线路两种组合。
    - [x] **语音线路并入宿主配置生成（L0）。** 已选定回环 provider 时，可用模型、语言、音色和 Magpie 应用标识一次生成转写与朗读配置，不需要手改完整 JSON。生成器只写回环端点且不读取模型密钥；测试覆盖完整语音配置和缺少成对参数时的拒绝。真实 Magpie 音频模型仍留统一验收。
    - [x] **手机录音转为可编辑文字（L0）。** 配置本机转写后，录音从新对话或续问输入区开始，转写后保留可移除的原录音。合成客户端验证仅填入输入框、取消释放麦克风，合成 HTTP 验证设备会话和 CSRF、转写阶段零 Pi 请求。真实 Huawei、本机转写效果和 Magpie 线路仍待验。
    - [x] **Pi 按需附回本机语音简报（L0）。** 独立配置本机语音端点、模型和音色。用 Pi SDK 和合成语音服务验证原答复保留文字与可播放 WAV、可按区间下载，未登录无法读取，重复同一请求只合成一次。真实语音模型和华为播放留验收。[配置](PERSONAL_AGENT_HOST.md#本机语音简报)
    - [x] **完成答复可直接朗读（L0）。** 配置同一本机语音服务后，从原答复逐段播放；点击停止释放音频。合成验证长答复、同源会话和清除后拒绝，并确认 Pi 调用次数不增加。真实语音模型、Huawei 自动播放和段间等待留验收。
    - [x] **可选用 Windows 内置音色。** 复用同一朗读与语音简报功能，系统可按配置语言生成 WAV，无需另开语音服务。已在本机用合成中文生成 WAV，并验证预先取消和音色缺失；当前手机试用配置尚未启用，华为播放待验。 [宿主配置](PERSONAL_AGENT_HOST.md#本机语音简报)
    - [x] **长答复朗读提前准备下一段（L0）。** 开始播放当前段后只准备相邻下一段。准备失败时当前段可播完；停止或离开会取消未完成请求并释放音频。定向验证段序、单段预取、迟到响应和失败反馈。华为实机验收记录首段等待与段间停顿。
  - [x] **Magpie 管理的纯文本 Skill（L0）。** 由宿主按文件登记已审阅版本，复用既有 Pi 快照加载。合成项目与手机请求验证首次核验、同长度修改拒绝、明确登记新版和停用后的工具移除。4 个相关文件 9 项通过，实际 Magpie 同步和手机留统一验收。[配置说明](PERSONAL_AGENT_HOST.md#启用-magpie-管理的纯文本-skill)。
  - [x] **生成 Magpie Skill 配置条目（L0）。** `personal-agent:skill-entry` 为点名的本机 `SKILL.md` 输出可复制的配置 JSON。合成文件验证长度和摘要准确，输出仅含配置元数据，生成的条目可供 Pi 宿主核验。3 个定向文件 8 项、类型检查、构建和实际命令调用通过。[命令示例](PERSONAL_AGENT_HOST.md#启用-magpie-管理的纯文本-skill)。
  - [x] 手机 private Pi 可自然语言选择宿主显式配置的 private MCP 白名单工具。合成验收覆盖本机 Magpie 路由、项目文件按名引用、未列工具零调用、private 模型本地执行与会话关闭。真实 Magpie 和手机模型表现留统一验收。见 [§10.21k](PLATFORM_EVOLUTION.md#next-09-private-mcp)。
  - [x] 带 Magpie 网关密钥的远端 private MCP。配置只登记环境变量名；连接前用同一密钥核对 `/v1/magpie/limit`，再以固定 Bearer 头完成 MCP 握手和白名单单次调用。密钥缺失、错误或被撤销时预检失败且 MCP 初始化及工具请求为 0；密钥值不进入摘要、状态或页面。真实 Magpie 网关留统一验收。见 [§10.21l](PLATFORM_EVOLUTION.md#next-09-authenticated-magpie-gateway)。
- [x] **NEXT-10：设计并验证 private Skill 内容加载边界。** 固定内容快照、用途与出口；通过独立验证前 private ResourceLoader 保持空，不自动导入桌面工具、配置或认证状态。详见 [E1-f](PLATFORM_EVOLUTION.md)。**（2026-11-16 切片 1：private Skill 快照与出口边界。新增 `contracts/privateSkill.ts`、`domain/privateSkill.ts`、`ports/privateSkill.ts` 与 `PrivateSkillBoundaryService`：快照严格限定 resource_id/version/content_digest/purpose/egress/files/max_content_bytes，出口四字段恒为 `local_only/local_only/none/none`，文件路径拒绝绝对路径与目录穿越；`privateSkillSnapshotDigest` 绑定用途、出口、内容上限与文件清单，服务构造期复核；`describe` 只返回固定 `loader="empty"`/`secret_import="none"`/`desktop_discovery="none"` 与计数；`verify` 在用途不符时零读取返回 `purpose_mismatch`，按重复→缺失→长度→摘要→累计超限→多余文件返回稳定拒绝原因，超时只请求取消且名额保持到来源真正结算；`requestLoad` 恒 `forbidden`，不读取、不改 loader。内容不进入结果、日志或投影；无表/迁移，schema 仍 30。新增 `test/application/privateSkillBoundary.test.ts` 13 项与 `npm run e1:private-skill` 合成演示（`snapshots=1 loader=empty`、用途不符 `reads=0`、核验成功 `reads=1`、载入 `forbidden`、`model_calls=0 connector_calls=0 external_effects=none`）；typecheck/build 通过，全量 142 文件/1391 通过+1 跳过（1392）。仍待：真实目录来源、桌面 Skill 导入、真实模型加载、脚本执行与运行时出口策略校验；本切片不读取真实目录或导入桌面工具/配置/认证状态。2026-11-16 切片 2：工作台只读边界视图与本机校验入口。`WorkbenchService` 新增可选 `privateSkills`、`getPrivateSkillBoundary`/`getPrivateSkillBoundaryPage`/`verifyPrivateSkillSnapshot`；未装配返回固定空视图且校验 `precondition_failed`，已装配只显示资源标识/版本/文件数/总字节/用途固定/`egress=local_only`，不显示路径、用途正文或内容；锁定页无标识/计数，其他 actor `actor_mismatch`；校验委托切片 1 服务，用途不符零读取、漂移返回稳定原因。页面无脚本/表单/外部资源，不提供加载入口；结果与日志不含路径/用途/内容。无表/迁移，schema 仍 30。新增 `test/application/workbenchPrivateSkill.test.ts` 4 项；typecheck/build 通过，全量 143 文件/1395 通过+1 跳过（1396）。仍待：真实目录/桌面导入/模型加载/脚本执行与手机端入口。2026-11-16 切片 3：快照与资源目录绑定。`PrivateSkillBoundaryPorts` 新增可选只读 `catalog`；注入后快照必须对应已登记的 `kind=skill`、`lane=private` 同版本条目，并逐项比较摘要、用途、上限与文件清单，未登记/public/MCP/字段漂移均 `invalid_request` 且零读取；`ResourceCatalog.findPrivateSkill` 只返回最小安全描述符，不返回来源、依赖或内容；视图新增 `catalog_bound`，工作台页显示“目录绑定 已启用/未注入”，未注入目录时保持原行为。无表/迁移，schema 仍 30。演示 `e1:private-skill` 输出 `catalog_bound=true`；定向 2 文件/19 项、全量 143 文件/1397 通过+1 跳过（1398），typecheck/build 通过。仍待：真实目录/桌面导入/模型加载/脚本执行与手机端入口。）**
  - [x] **切片 4（2026-11-22，L0）：Pi 原生加载已核验的 private Skill。** 宿主显式注入快照后，Pi 只看到 Skill 名称、说明和虚拟位置；任务匹配时自主读取声明过的文本文件。未声明路径、摘要漂移、无效 `SKILL.md` 和重复名称均拒绝启用；无配置时资源面保持为空。脚本、桌面发现与真实平台验收不在本切片。[契约与回归](DATA_AND_API_CONTRACTS.md#private-skill-pi-loading-l0)。
- [x] **NEXT-11：完成 fake 双向消息与单条纯文本回复。** `message.send` 独立最终预览/批准/单次派发/核对；与低敏提醒分开，真实消息另按 GATE-09 点名。详见 [E1-e](PLATFORM_EVOLUTION.md)。**（2026-11-16 切片 1：fake `message.send` 后端闭环。schema v29 新增 `message_send_plans`/`message_send_dispatches`，正文只落 `message_payload` 私密对象，计划/派发只存引用与摘要。新增 `FakeMessageConnector`、合成消息账户与 `MessageSendService`：`prepare` 绑定账户主体、平台、目标会话 id/版本、可见范围与正文摘要；`approve` 绑批准人/同意/策略/nonce/期限/revision/摘要；`dispatch` 在账户锁内重跑检查、先写 `dispatching` 意图并消费批准，提交后只调用一次 `send`，随后查询一次核对会话与正文摘要；超时/抛错/非法响应一律 `unknown`，只允许 `reconcile` 只读查询、不自动重发。重复派发 `action_already_dispatched`；缺 nonce `stale_approval` 可重新批准；账户暂停/能力缺失/载荷漂移均零调用。与低敏提醒/NotificationChannel/Delivery 完全分离。新增 2 文件/23 项测试，全量 120 文件/1190 通过+1 跳过，typecheck/build 通过。2026-11-16 切片 2：结果通知、跨台账维护与只读深链。`action_result` 新增 `ledger="message_send"`，`safe_args` 恰好五字段（台账、安全引用、执行/核验状态、关注标记），成功/失败/unknown 与核对结果都在结果同一事务排队 Delivery/outbox，同一计划同一 revision 只一条、更晚 revision 设 `supersedes_delivery_id`，载荷不含正文、目标会话 id/版本与远端消息 id。`getStatus.notification` 聚合最新 Delivery；维护视图新增 `message_send` 条目（unknown/失败/未决/核验/通知失败，只给 `reconcile` 与 `retry_notification`）；深链 `pi-workbench://ledger/message_send/{safe_ref}` 与手机只读详情页只展示安全摘要；核对路由单次 `query`，未装配返回 `unsupported/message_reconciler_unavailable`；已配对设备通知重试只重送同一低敏 Delivery（`reexecuted=false`、消息连接器 0 次）。批准上下文、最终预览与目标前置检查对消息显式返回 `precondition_failed`，手机端无消息批准/派发入口。无表/迁移变化，schema 仍 29。新增 1 文件/6 项测试，全量 121 文件/1196 通过+1 跳过，typecheck/build 通过。2026-11-16 切片 3：手机端消息批准与独立派发。schema v30 重建 `approval_challenges`，`subject_kind` 加入 `message_send`（旧行保留原主体、无回填）。新增 `/mobile/message/plans/{plan_id}`、`/page`、`/challenge`、`/approve`、`/dispatch` 五个已配对会话端点（POST 另要同源 Origin 与 CSRF，URL 计划 id 覆盖请求体）。挑战绑定设备、revision、账户主体、载荷摘要、nonce 与期限，同 revision 复用、其他 `issued` 失效；摘要/主体漂移 `challenge_invalidated`、载荷改变 `payload_digest_mismatch`、revision 漂移 `revision_conflict`、重放按 assertion 区分 `assertion_replayed`/`challenge_consumed`、跨设备或他人批准 `actor_mismatch`、过期 `challenge_expired`/`action_expired`。批准在单事务消费挑战并签发 `paired_device` 批准（绑定批准人/账户/同意/策略/nonce/期限），只签发不派发；派发必须另发请求并带 `expected_revision`，由消息台账在账户锁内重跑批准绑定、能力门、载荷摘要与 intent-before-call，连接器恰好一次；失败与重放均连接器 0 次、派发 0 行。页面 `data-page="message-plan"` 只含 CSRF、计划路径、id/revision 与 `pi-dispatch-ready`，`=1` 表示有可用批准而非已派发，脚本不自动发送；待处理与首页聚合消息计划，`/mobile/ledger/message_send/{safe_ref}/page` 打开同一计划页。已解锁配对会话内可显示最终正文与目标会话，但不含 nonce、账户主体引用、载荷/摘要对象 id 或附件字节；日志/通知不含正文。新增 `test/application/messageDeviceApproval.test.ts` 11 项与 `test/application/mobileMessageHttp.test.ts` 4 项；定向 2 文件/15 项，全量 123 文件/1211 通过+1 跳过，typecheck/build 通过。2026-11-16 切片 4：fake 入站消息源与观察受理。新增 `FakeMessageInboundSource`（`fake-message-inbound`，仅声明 `message.read`）与 `fakeMessageInboundBinding`：入队按严格 schema 校验合成消息（message_id/conversation_id/conversation_revision/received_at/body），重复消息 id 或同会话 revision 不前进在入队时 `invalid_request`；`poll` 以十进制游标返回至多 `max_items`（1–50）条 `message.received` 信封，空页也返回当前游标，避免游标被删除后全量重扫。复用既有观察受理/去重/死信/重启重投，不另造消息任务引擎：新会话建 Inbox 项，新 revision 原地 `replaceObject` 并推进 revision，同 revision 不同正文 `object_version_conflict`、旧 revision `revision_conflict`；正文只落私密 Inbox 与载荷摘要，日志/通知/投影不含正文。入站连接器无发送能力，消息计划/派发/出站连接器 0 次，无表/迁移，schema 仍 30。新增 `test/application/messageInbound.test.ts` 6 项与 `npm run e1:message` 离线演示（重启后 4 条重投全为 `duplicate`、业务台账全 0、`external_effects=none`）；定向 3 文件/49 项，全量 124 文件/1217 通过+1 跳过，typecheck/build 与 `git diff --check` 通过。切片 4 交付时仍未实现回复。）**
  - [x] **切片 5（2026-11-19，L0）：本机单条纯文本 `message.reply`。** 从入站回执绑定原消息及会话版本，经独立预览、批准、单次派发与只读核对。普通发送能力不授权回复。相关回归 9 个文件、69 项通过，类型检查、构建与合成演示通过。[契约与复跑](DATA_AND_API_CONTRACTS.md#next-11-message-reply-l0)。
  - [x] **切片 6（2026-11-19，L0）：已配对手机的单条纯文本 `message.reply`。** 手机私密预览显示原消息、会话版本和最终正文，独立批准后只派发一次。原消息失效或会话变化时零派发，回执丢失后只读核对。真实手机与平台留到 GATE-03、GATE-09，附件和自动回复另批。[离线验收](DATA_AND_API_CONTRACTS.md#next-11-mobile-message-reply-l0)。
  - [x] **切片 7（2026-11-20，L0）：飞书群消息读到单条文本回复。** 手机从重新读取的群消息快照创建独立计划；绑定主体、群、原消息、内容摘要和最终正文。飞书写适配器只开放 `message.reply`，执行前核验 user access token 主体，对精确原消息单次回复并只读核对正文、群和回复关系。回复入口由组合根显式开启，默认关闭；普通发送、附件、自动回复和真实平台验收不包含在本切片。[契约与回归](DATA_AND_API_CONTRACTS.md#next-11-feishu-group-reply-l0)。
  - [x] **切片 8（2026-11-20，L0）：private Pi 自主选择群聊只读工具。** 手机请求只提交自然语言；宿主为当前设备汇总有限工具面，Pi 自主选择 `list_feishu_groups`、`search_feishu_group_messages` 或澄清。工具绑定当前主体，默认最近 7 天，最多 31 天、20 个群、每群一页 50 条、20 条命中和 120 KiB 正文；不开放通用 URL、文件、发送或批准能力。Pi Extension 自动发现保持关闭，产品工具与扩展分开管理。真实模型选择稳定性、真实飞书权限与手机验收仍留统一验收。[契约与回归](DATA_AND_API_CONTRACTS.md#private-lane-tool-surface-l0)。
  - [x] **切片 9（2026-11-21，L0）：private Pi 自主读取单篇飞书云文档。** 手机自然语言请求可附带一篇飞书 `docx` 链接；Pi 自主调用 `read_feishu_document`，宿主复用既有主体与链接核验，返回标题、版本、来源和有界正文。读取只进入当前 private run，不写 Inbox、计划、批准或台账。[契约与回归](DATA_AND_API_CONTRACTS.md#private-lane-tool-surface-l0)。
  - [x] **切片 10（2026-11-21，L0）：private Pi 自然语言读取本机工作台。** 手机可直接询问待办、待确认和待核对事项；Pi 自主调用 `get_my_workbench`。工具先核验当前设备，再返回有界计数与摘要，每段最多 8 项，省略内部标识和邮件载荷；不批准、派发、核对或修改对象。[契约与回归](PLATFORM_EVOLUTION.md#private-local-workbench-offline)。
  - [x] **切片 11（2026-11-21，L0）：private Pi 自然语言搜索本机私人工作区。** 手机可直接说“找找我记录的课程提交”等，Pi 自主调用 `search_private_workspace`。工具核验当前设备后直接搜索当前 Inbox、承诺与个人事实，不依赖旧索引；只返回有界摘录、状态和时间，过滤归档、忽略、拒绝、抑制、过期和墓碑对象，不暴露内部标识，不写对象或调用连接器。[契约与回归](PLATFORM_EVOLUTION.md#private-local-workspace-search-offline)。
  - [x] **切片 12（2026-11-21，L0）：private Pi 自然语言创建待整理 Inbox 项。** 手机说“替我记一下……”时，Pi 自主调用 `capture_private_inbox_item`。工具核验当前设备后创建 `model_inferred`/`inferred` 的私密待整理项，同一请求内相同内容重试复用原项；不确认事务、不写事实、不创建计划/批准/派发或调用连接器，结果不暴露正文和内部标识。[契约与回归](PLATFORM_EVOLUTION.md#private-inbox-capture-offline)。
  - [x] **切片 13（2026-11-21，L0）：private Pi 自然语言提出个人事实候选。** 手机说“记住我偏好……”时，Pi 自主调用 `propose_private_fact`。工具核验当前设备后只创建 `candidate`、`model_inferred`/`inferred` 的待确认事实；同一请求相同种类和内容重试复用原候选，确认后的同内容重放保持 `confirmed` 和原值。工具不确认事实、不写 Inbox、不创建计划/批准/派发或调用连接器，结果不暴露值、事实标识和来源标识。[契约与回归](PLATFORM_EVOLUTION.md#private-fact-proposal-offline)。
  - [x] **切片 14（2026-11-21，L0）：private Pi 自然语言提出结构化事务候选。** 手机说“帮我建一个周五提交报告的任务”时，Pi 自主调用 `propose_private_commitment`。工具核验当前设备后保留标题、事务种类、明确截止时间/时区、下一动作、项目或等待对象，创建字段来源为 `inferred` 的 `candidate`；同一请求重试复用原事务，确认后的重放不重开。工具不确认、开始或完成事务，不创建计划/批准/派发或调用连接器，结果不暴露标题、字段和内部标识。[契约与回归](PLATFORM_EVOLUTION.md#private-commitment-proposal-offline)。
  - [x] **切片 15（2026-11-21，L0）：private Pi 自然语言创建本地邮件草稿。** 手机说“帮我起草一封邮件”时，Pi 自主调用 `prepare_private_email_draft`。模型只提供收件人、主题和正文；宿主在有唯一 active 邮箱时选择账户，固定草稿可见范围为 private。同一请求重试复用确定性草稿，不创建计划、批准、派发或远端草稿，也不调用连接器；结果只说明草稿已创建并给出现有「问 Pi」选择页路径。[契约与回归](PLATFORM_EVOLUTION.md#private-email-draft-proposal-offline)。
  - [x] **切片 16（2026-11-21，L0）：原请求直达本次创建的本地草稿。** 宿主把工具实际写入的草稿类型、对象、revision 与创建时间登记到原请求；原请求页显示「本次完成」直达卡片。对象更新或删除时明确显示已更新或不存在，模型与工具结果仍不获得草稿标识。跨重启保留，不创建计划、批准、派发或连接器调用。[契约与回归](PLATFORM_EVOLUTION.md#private-agent-created-artifact-offline)。
  - [x] **切片 17（2026-11-21，L0）：原请求直达本次创建的待整理事项。** `capture_private_inbox_item` 写入成功后由宿主登记对象，原请求页可直接打开该 Inbox 项；后续整理推进 revision 时显示已更新。模型与工具结果仍不获得 Inbox 标识，不确认事务、创建计划、批准、派发或连接器调用。[契约与回归](PLATFORM_EVOLUTION.md#private-agent-created-artifact-offline)。
  - [x] **切片 18（2026-11-21，L0）：原请求直达本次创建的事实候选并在手机审阅。** `propose_private_fact` 写入成功后由宿主登记对象；原请求页可打开专用事实页，用户可确认或忽略，旧 revision 不能覆盖新状态。已忽略、停止使用或过期的对象不再显示原值。模型与工具结果仍不获得事实值或标识；确认只改变本地记忆状态，忽略不创建任务，均不产生外部动作。[契约与回归](PLATFORM_EVOLUTION.md#private-agent-fact-review-offline)。
  - [x] **切片 19（2026-11-21，L0）：原请求直达本次创建的事务候选。** `propose_private_commitment` 写入成功后由宿主登记对象；原请求页可打开已有 Inbox 候选页，核对标题、截止时间和下一动作并确认。确认后关联显示已更新，模型与工具结果仍不获得标题、字段或事务标识；不创建计划、批准、派发或连接器调用。[契约与回归](PLATFORM_EVOLUTION.md#private-agent-commitment-artifact-offline)。
  - [x] **切片 20（2026-11-21，L0）：private Pi 自然语言准备邮件发送预览。** 手机明确要求准备一封待审阅邮件时，Pi 自主调用 `prepare_private_email_action`。宿主在唯一 active 邮箱下同一事务写入本地草稿与 `awaiting_approval` 计划，并把动作预览登记到原请求；工具结果和模型只得到安全状态，不获得载荷、计划标识、账户或批准口令。重试复用同一草稿与计划，不批准、派发、通知或调用连接器；手机仍须独立批准并另行执行。[契约与回归](PLATFORM_EVOLUTION.md#private-email-action-preview-offline)。
  - [x] **切片 21（2026-11-21，L0）：Pi 搜索命中的本地邮件可回看。** `search_private_workspace` 直接读取 R6 已保存的邮件信封，以主题、发件人和正文匹配；工具结果仍只给模型有界摘录与安全来源类型，宿主另行登记本次参考邮件。原请求页显示「参考邮件」直达原邮件详情，跨重启保留；邮件整理推进 revision 时显示已更新，删除、归档或忽略时停止提供旧链接。原始远端 message id 不进入模型结果或原请求页。[契约与回归](PLATFORM_EVOLUTION.md#private-email-source-artifact-offline)。
  - [x] **切片 22（2026-11-21，L0）：private Pi 自然语言准备飞书群消息回复。** Pi 自主搜索目标群消息后调用 `prepare_private_feishu_reply`；宿主重新读取原消息并核对主体、群、时间与摘要，再创建 10 分钟有效的单次回复计划。原请求页直达消息最终预览，工具不批准、不派发、不发通知，飞书写请求为 0。[契约与回归](PLATFORM_EVOLUTION.md#private-feishu-reply-agent-offline)。
  - [x] **切片 23（2026-11-21，L0）：private Pi 自然语言搜索有权限的飞书云文档。** Pi 可调用 `search_feishu_documents`，宿主以当前主体执行固定只读搜索，最多返回 20 个文档标题、种类与标识；随后可用标识调用 `read_feishu_document` 读取 `doc`。搜索不返回所有者标识、不写 Inbox、计划、批准或台账；真实权限、响应结构与撤销留统一验收。[契约与回归](PLATFORM_EVOLUTION.md#private-feishu-document-search-offline)。
  - [x] **切片 24（2026-11-21，L0）：private Pi 自然语言准备飞书群消息发送。** 用户说“向某个群发送……”时，Pi 自主列群或搜索并调用 `prepare_private_feishu_message`；宿主重新列当前可见群，确认目标是群聊后才创建 10 分钟有效的 `message.send` 计划。手机从原请求直达最终预览，独立批准并另行执行一次；写适配器只在该显式能力开启后装配，准备阶段飞书写请求为 0。[契约与回归](PLATFORM_EVOLUTION.md#private-feishu-message-agent-offline)。
  - [x] **切片 25（2026-11-21，L0）：从已完成的手机请求继续追问。** 已完成请求可打开「接着问 Pi」并生成新的 request_id；服务端只接受同一设备拥有的已完成父请求，把最多 8 轮、最多 32,000 字符的原文与权威答复作为私密前文交给新的 private run，内部请求标识、工具结果和对象引用不进入上下文。父关联写入 schema v40 并跨重启保留；并发重投、改父、跨设备和处理中父请求均不创建额外运行。[契约与回归](PLATFORM_EVOLUTION.md#mobile-agent-continuation-offline)。
  - [x] **切片 26（2026-11-21，L0）：private Pi 读取单个飞书群的有界上下文。** 群聊工具面新增 `read_feishu_group_messages`；Pi 可先用群列表或关键词搜索找到目标群，再按问题需要选择消息量、传输页数和返回预算，读取默认最近 7 天和 100 条的文本上下文，回答“最近在聊什么”一类问题。宿主自动合并传输页并保留 200 条、4 页、120 KiB 与 31 天的硬上限；只接受当前主体可见的群标识，不读单聊、不开放任意地址，仍有未读内容时明确标记部分结果。相关 4 个测试文件 16 项定向回归通过；全量 231 个测试文件、2021 项通过、1 项跳过，typecheck/build 与 `git diff --check` 通过。[契约与回归](PLATFORM_EVOLUTION.md#private-feishu-group-context-offline)。
  - [x] **切片 27（2026-11-21，L0）：Pi 自主选择数据读取深度与返回预算。** 群聊关键词搜索可选择查看群数、每群传输页数和结果字节预算，宿主在硬上限内自动跟随游标；云文档读取可选择 8–96 KiB 正文预算；工作台快照可选择每段 1–32 项。三个工具均回显实际预算，任一裁剪返回 `truncated`；账户、可见范围、时间窗和宿主硬上限仍不可由模型放宽。相关 4 个测试文件 16 项定向回归通过；全量 231 个测试文件、2023 项通过、1 项跳过，typecheck/build 与 `git diff --check` 通过。[契约与回归](PLATFORM_EVOLUTION.md#agent-read-budgets-offline)。
  - [x] **切片 28（2026-11-21，L0）：其余搜索工具按任务自主选择返回深度。** 飞书文档搜索将 `limit` 扩展为总结果预算，Pi 可在默认 10 条、最多 80 条之间选择；宿主按每页 20 条自动跟随响应页并去重。私人工作区搜索可选择 1–50 条结果和 120–800 字命中摘录；默认 10 条、400 字。两个工具均回显实际预算，账户、数据范围与宿主上限不可由模型放宽。相关 5 个测试文件 19 项定向回归通过；全量 231 个测试文件、2025 项通过、1 项跳过，typecheck/build 与 `git diff --check` 通过。[契约与回归](PLATFORM_EVOLUTION.md#remaining-agent-search-budgets-offline)。
  - [x] **切片 29（2026-11-21，L0）：手机实时显示工具阶段。** 网页参考 Pi 的原位更新方式，在同一处显示查阅、整理和重连进度。连接恢复时读取当前阶段或已完成答复。答复完成后原位显示「接着问 Pi」。工具参数、结果和调用标识不进入进度流。加入状态流后全量 2028 项通过、1 项跳过。合并网页交互后 6 个相关文件的 81 项回归通过。真实华为手机与本地模型随 GATE-03 验收。[契约与回归](PLATFORM_EVOLUTION.md#mobile-agent-tool-progress-offline)。
  - [x] **切片 30（2026-11-21，L0）：从 Pi 的答复打开已查阅的飞书文档。** 原请求页列出宿主实际读到的文档标题和原文入口，跨重启保留。schema v41 只在请求表增加私密对象引用。相关 10 个文件的 83 项通过。真实文档权限与手机跳转留到统一验收。[契约与回归](PLATFORM_EVOLUTION.md#mobile-agent-document-sources-offline)。
  - [x] **切片 31（2026-11-21，L0）：Pi 先发现 MCP 工具说明与参数再调用。** public/private MCP 在存在已启用工具时新增只读发现工具；宿主复用 Pi MCP 的 `tools/list`，只返回启动白名单内的工具名、标题、说明与规范化输入 schema。Pi 仍按自然语言自主决定发现哪些来源、调用哪个工具和参数；未登记工具、远端默认发现与通用调用入口不进入模型工具面。相关 4 个文件 25 项定向回归通过。[契约与回归](PLATFORM_EVOLUTION.md#mcp-agent-tool-discovery-offline)。
  - [x] **切片 32（2026-11-21，L0）：手机显示补充说明的 Pi 排队状态。** 复用 Pi `queue_update`，只在原请求页显示 steering/follow-up 的待交接数量；相同计数去重，Pi 接收后自动清除。补充原文、工具参数与结果不进入手机事件流。相关 3 个文件 42 项定向回归、typecheck、build 与全量 238 个文件 2055 项通过并 1 项跳过。[契约与回归](PLATFORM_EVOLUTION.md#mobile-agent-input-queue-offline)。
  - [x] **切片 33（2026-11-21，L0）：撤回 Pi 的排队补充。** 手机在原请求页只看到待交接数量和一个「撤回排队补充」次要按钮；撤回直接复用 Pi `clearQueue()`，清空 steering/follow-up 队列并保持当前 run 继续。停止先清空排队输入再 abort，避免终态后继续处理旧补充。补充原文、工具参数、结果和内部调用标识仍不进入手机事件流。相关 2 个测试文件 33 项定向回归、typecheck、build 与全量 238 个文件 2056 项通过并 1 项跳过。[契约与回归](PLATFORM_EVOLUTION.md#mobile-agent-input-queue-clear-offline)。
  - [x] **切片 34（2026-11-21，L0）：手机显示 Pi 的阶段性进度与自动恢复进度。** 原请求页除当前阶段外，再显示按首次完成顺序去重的安全阶段轨迹；自动恢复只暴露尝试序号、可选上限和等待时间，不暴露 provider 错误。补充队列与这些状态共用同一原位更新区域。实现复用 Pi 的 `tool_execution_start/end` 与 `auto_retry_start`，未增加第二套任务状态。相关 6 个测试文件 89 项定向回归、typecheck、build 与全量 238 个文件 2056 项通过并 1 项跳过。[契约与回归](PLATFORM_EVOLUTION.md#mobile-agent-run-trail-offline)。
    - [x] **运行中引导纳入手机联合演练（L0）。** Pi SDK 与合成手机请求核对重连后的排队数、撤回、重复投递及原请求继续。下一段推理和续问均只看到一次有效引导。华为真机留 D2。[演练记录](GATE_03_MOBILE_ACCEPTANCE.md#gate-03-rehearsal-linked-sources)
  - [x] **切片 35（2026-11-21，L0）：手机端逐帧呈现 Pi 流式答复。** 浏览器把同一动画帧内到达的文本增量合并后一次写入阅读区，首段出现时把状态切为「正在整理答复」，并以轻微光标提示仍在生成；快照和最终答复继续权威替换缓冲区，重连竞态不会丢失末尾增量。相关 4 个测试文件 57 项定向回归、typecheck 与 build 通过。[契约与回归](PLATFORM_EVOLUTION.md#mobile-agent-stream-rendering-offline)。
  - [x] **切片 36（2026-11-21，L0）：private Pi 用自然语言管理既有事务。** Pi 可从用户原始请求中自主选择 `manage_private_commitment`，按完整标题及可选截止时间确认、修改、开始、完成或取消一条既有事务；重复标题未消歧时返回 `ambiguous` 且零写入。完成只在用户明确说明已办时执行。工具结果不返回事务字段、内部标识或来源，成功修改由宿主登记到原请求的「本次完成」。相关 3 个测试文件 9 项定向回归及真实 Pi SDK + faux provider 自主调用通过；typecheck、build 与全量 238 个文件 2060 项通过并 1 项跳过。[契约与回归](PLATFORM_EVOLUTION.md#mobile-agent-commitment-management-offline)。
  - [x] **切片 37（2026-11-21，L0）：private Pi 用自然语言管理个人事实。** Pi 可先搜索私域事实及种类，再在用户明确要求时选择 `manage_private_fact` 确认、忽略或纠正一条候选/已确认事实。目标用种类、有辨识度的内容和可选时间定位，多命中时零写入；纠正只保存用户给出的最终值，并由既有事实状态机推进 generation、确认来源和 `user_explicit` 信任。工具结果不返回事实值、内部标识或来源，成功修改由宿主登记到原请求「本次完成」；不创建任务、批准、通知或外部行动。合并回归为 238 个文件 2075 项通过并 1 项跳过。[契约与回归](PLATFORM_EVOLUTION.md#mobile-agent-fact-management-offline)。
    - [x] **从「问 Pi」找到并停止使用个人记忆（L0）。** Pi 只登记唯一匹配的已确认记忆。手机原记忆页核对并提交当前 revision 后，复用既有墓碑和搜索抑制机制。Pi SDK 加替身模型已走通原答复、记忆页和停用动作。合成回归覆盖旧版本、缺少 CSRF、禁止通过该入口删除本机副本、停用后检索零命中以及原文不出现在普通日志。7 个定向文件共 69 项和类型检查通过。无数据库迁移，华为手机与真实模型留联合验收。
    - [x] **主动提案按当前记忆状态检索（L0）。** 初次和修订调研只检索仍有效、已确认且有上下文用途的事实。合成时钟覆盖到期前后、未确认候选、仅留存用途、索引未重建及旧手机详情。历史对话和已生成提案按原记录保留，无数据库迁移。[记忆契约](DATA_AND_API_CONTRACTS.md#5-个人上下文与遗忘)
    - [x] **按类型查找当前已确认记忆（L0）。** Pi 可按偏好、项目等类型回忆当前记忆，关键词可选。合成日程和 Pi SDK 验证初次调研、停用后的原对话续问和提案修订使用当前记忆。华为手机与真实模型留联合验收。[记忆契约](DATA_AND_API_CONTRACTS.md#5-个人上下文与遗忘)
  - [x] **切片 38（2026-11-21，L0）：private Pi 用自然语言管理 Inbox 来源。** Pi 可先搜索私域内容，再在用户明确要求时选择 `manage_private_inbox` 整理、延后、忽略或归档一条来源。目标用有辨识度的原文片段和可选更新时间定位，多命中时零写入；整理复用既有解析，忽略不会顺手创建候选，延后与归档遵守现有状态机。工具结果不返回正文、内部标识或来源，成功修改由宿主登记到原请求「本次完成」；不确认事务、批准、派发、通知或外部行动。[契约与回归](PLATFORM_EVOLUTION.md#mobile-agent-inbox-management-offline)。
  - [x] **切片 39（2026-11-22，L0）：private Pi 用自然语言修改既有本地邮件草稿。** 用户说“把周五提交那封草稿改到周六”时，Pi 可自主选择 `manage_private_email_draft`，用主题或正文中的独特片段定位唯一草稿，只修改用户明确要求的主题、正文。收件人、线程、可见范围与附件沿用现有草稿；多命中或未命中均零写入，内容未变化不推进 revision。修订复用既有设备草稿状态机，使旧批准和挑战失效，并由宿主把最新 revision 登记到原请求「本次完成」；不创建批准、发送计划、通知或连接器调用。[契约与回归](PLATFORM_EVOLUTION.md#mobile-agent-email-draft-management-offline)。
  - [x] **切片 40（2026-11-22，L0）：从已保存的草稿直接准备发送预览。** Pi 可沿用 `prepare_private_email_action` 定位已有草稿，按草稿当前版本生成预览，从「本次完成」直达。重复请求复用计划，旧请求遇到草稿改版时停止。批准和发送仍从预览页分别操作。[契约与回归](PLATFORM_EVOLUTION.md#mobile-agent-saved-email-preview-offline)。
  - [x] **切片 41（2026-11-22，L0）：从 Pi 答复回看飞书群消息。** 手机原请求展示实际查阅的群消息，按当前权限逐条重读原文。编辑或撤销权限后关闭原文，重启后仍保留来源入口。Pi SDK + faux provider 和临时库共 9 个文件、75 项定向回归通过，真实账户与华为端回看留统一验收。[契约与回归](PLATFORM_EVOLUTION.md#mobile-agent-group-message-sources-offline)。
  - [x] **切片 42（2026-11-22，L0）：手机识别无进展并可用自然语言查询 Pi 任务状态。** 运行快照给出距最近模型或工具进展的时间，90 秒无新进展时提示等待、补充或停止，不自动中止或重跑。Pi 同时新增只读 `get_my_pi_activity`，仅按当前设备返回在途与最近任务的短摘要、公开状态、安全阶段、进展时长和错误码，并在原请求登记可打开的来源入口；内部标识、工具载荷、完整正文和工作区路径不进入结果。真实长工具节奏、手机定时器节流与模型答复质量留统一验收。[契约与回归](PLATFORM_EVOLUTION.md#mobile-agent-no-progress-offline)。
  - [x] **切片 43（2026-11-24，L0）：private Pi 自然语言从已收集邮件准备回复。** 用户说“回复某封邮件”时，Pi 可自主调用 `prepare_private_email_reply`。模型只提交原邮件的独特片段和最终正文；用户明确要求“回复全部”时，宿主从原邮件 To/Cc 取参与者、去重并排除本账户，不接受模型新增第三方。宿主在非归档、非忽略的本地邮件中唯一定位来源，从标准发件人和 RFC `Message-ID` 绑定收件人、线程和回复头，再在同一事务创建本地私密草稿与 10 分钟有效的 `email.send` 预览。未命中、多命中或旧邮件缺少标准 `Message-ID` 时零写入。原请求页直达最终预览，批准和发送仍由用户分别操作；工具结果与模型答复不含地址、正文、线程或内部标识。IMAP、Gmail、SMTP 适配器和真实 Pi SDK + faux provider 定向回归覆盖参与者提取、回复头、幂等、单次派发与隐私出口。真实邮箱和回复后回执查询留 GATE-07。[契约](DATA_AND_API_CONTRACTS.md#next-11-private-email-reply-l0)。
  - [x] **Pi 原生模型与推理强度（L0）。** 手机分别选择模型和该模型支持的强度，默认值来自宿主。Pi SDK 加替身模型确认工具进行中可以切换，下一次推理采用新设置、已保存答复保持原样，云模型调用为零。手机 HTTP 验证档位过滤和续问继承，临时库重开验证非默认选择仍保留。通过 D1 模型出口核验后，真实模型和华为体验纳入 D2 联合验收。[接口契约](DATA_AND_API_CONTRACTS.md#mobile-agent-model-settings)。
    - [x] **运行中切换模型后重连同步（L0）。** 合成手机请求切换至另一模型和「高」推理强度后，从原事件流恢复已应用设置。Pi SDK 加替身模型核对下一次推理实际采用新设置，页面保留尚未应用的选择。华为手机与真实模型留 D2 联合验收。[接口契约](DATA_AND_API_CONTRACTS.md#mobile-agent-model-settings)
    - [x] **模型切换后按当前能力读取图片（L0）。** 下一次图片工具调用读取 Pi 当前模型的输入能力。合成回归覆盖文字与视觉模型双向切换，核对图片字节、仅文字模型的提示、旧答复保留与公开模型零调用。真实视觉能力留 D2 联合验收。[接口契约](DATA_AND_API_CONTRACTS.md#mobile-agent-model-settings)
    - [x] **模型切换响应丢失后在原页核对（L0）。** 已应用、未送达和会话过期都从原请求读回当前设置。断网时保留选择，恢复事件流后可确认生效，无自动重发。华为手机留 D2 联合验收。[接口契约](DATA_AND_API_CONTRACTS.md#mobile-agent-model-settings)
    - [x] **模型配置修订与旧页面保护（L0）。** 宿主为本次启动的模型目录生成稳定修订号，覆盖友好名称、provider、实际模型、可用推理强度与默认推理强度；同一配置重启后不变，任一手机可见配置变化都会换新。新对话、续问和运行中切换携带页面修订，过期时返回冲突并要求刷新确认，不静默采用新默认值。定向 58 项和类型检查通过。
      - [x] **模型配置可从缓存输入页恢复（L0）。** 模型名称未改但本机地址或上下文规格变化时也更新修订号。浏览器从缓存返回原页时，与前台事件共用一次刷新；未手动选择的新对话采用新默认值，保留仍有效的手动选择和原对话设置。合成页面验证会话恢复、保留输入、模型已下线后的回退及不自动发送。华为和真实 Magpie 留统一验收。[配置生效规则](MAGPIE_INTEGRATION_DESIGN.md#维护与生效)
    - [x] **模型目录预检与旧输入页恢复（L0）。** GATE-03 预检复用 Pi 启动校验，覆盖全部可选模型及默认档位。手机回到输入页后可恢复已授权的 Tailscale 会话，原地更新选择器并保留草稿，核对后由用户再次发送。合成回归验证缺失模型、错误档位、旧会话恢复及发送前零次模型调用。[接口契约](DATA_AND_API_CONTRACTS.md#mobile-agent-model-settings)
    - [x] **Magpie 公开额度快照的安全投影（L0）。** 宿主只读取 Magpie 已保存的额度快照，45 秒缓存、2 秒超时；缺密钥不发请求，异常或超时只显示「暂不可用」。本机 public provider 就绪页显示四种安全状态和已知更新时间。见[契约](DATA_AND_API_CONTRACTS.md#mobile-agent-model-settings)与[实现记录](PLATFORM_EVOLUTION.md#magpie-public-quota-offline)。
    - [x] **隔离公开模型目录（L0）。** 兼容与测试接口可读取公开模型友好名称、Pi 支持档位、默认档位、配置修订号和可选额度摘要；响应不暴露 provider、模型 id、路径、密钥或原始额度窗口。该目录不再作为手机产品入口，公开额度与真实 Magpie 字段留统一验收。
    - [x] **只保留一个手机对话入口（L0）。** 旧书签跳转到「问 Pi」，旧提交、详情和事件路径停用。公开问题和带个人资料的续问使用同一 Pi 上下文，模型由统一选择器管理。独立公开模型通过本机命令诊断。8 个定向文件共 106 项与类型检查通过，未做华为真机或真实服务验收。[接口契约](DATA_AND_API_CONTRACTS.md#mobile-agent-model-settings)
    - [x] **统一「问 Pi」工具面（L0）。** 首页只保留一个「开始对话」入口。Pi 自主组合工作台、文件、飞书、日历、已获准的个人 MCP 和预设公开查询。Pi SDK 与合成传输验证同一轮读取两种 MCP、公开端只收到预设参数、关闭时终止两条连接、停用跨重启保留，公开模型调用为零。3 个定向文件共 18 项及类型检查通过。真实平台、华为手机和 Magpie 线路留统一验收。
    - [x] **同一对话内使用临时公开查询（L0）。** Pi 在原对话内展示接收服务和实际参数。确认后原工具调用执行一次并把结果交回同一次 Pi 运行。合成回归验证重连恢复确认、跳过和无效决定零请求、重复确认零额外请求，以及原对话完成。手机浏览器实测和真实服务留统一验收。[契约](DATA_AND_API_CONTRACTS.md#mobile-agent-model-settings)
    - [x] **Pi 统一发现和调用 MCP（L0）。** 复用已接入的 MCP 目录和传输。Pi 在同一轮从一份工具目录选择个人来源、公开预设和临时公开查询，查看工具目录时按需获取指定服务的参数结构。合成验证发现清单不发网络请求、同轮读取两类来源、跳过临时查询时合成私密参数不出站。4 个相关文件 26 项和类型检查通过。真实服务和华为手机留统一验收。[契约](DATA_AND_API_CONTRACTS.md#mobile-agent-model-settings)
    - [x] **统一能力说明和预设查询（L0）。** 「问 Pi」的能力说明以当前对话登记的工具为准，合并统计已接入的 MCP 来源。省略参数或提供与已登记预设一致的参数时直接使用宿主预设。合成回归验证两类来源在同一轮可发现、预设直查、新参数仍显示实际发送内容，以及跳过时零额外请求。3 个相关文件 8 项和类型检查通过。[契约](DATA_AND_API_CONTRACTS.md#mobile-agent-model-settings)
    - [x] **公开问题续问时加入个人信息（L0）。** 首轮问公开资料，续问补充合成个人信息。Pi SDK 保留首轮问答，同一续问调用个人和公开 MCP，公开模型调用为零。公开服务只收到宿主预设和用户确认的查询参数，跳过的合成个人信息不出站。2 个定向文件共 7 项及类型检查通过。真机与真实服务并入统一验收。[产品设计](PRODUCT_DESIGN.md#38-对话conversations)
  - [x] **Pi 原生自动整理与用量摘要（L0）。** 手机显示 Pi 报告的用量比例与整理状态。用 Pi SDK 加替身模型验证长对话自动触发、窗口溢出后恢复、摘要失败、断线重连、重启续问和遗忘。摘要内容未进入手机响应，云模型调用为零。见[接口契约](DATA_AND_API_CONTRACTS.md#mobile-agent-context)。
    - [x] **Pi 原生手动整理（L0）。** 已完成对话可从「对话数据」整理较早内容。Pi SDK 加替身模型验证原答复保留、重启续问采用已整理上下文、模型失败保留快照、重复整理和并发续问被拒、整理期间清除对话后快照未恢复。HTTP 覆盖本设备会话与 CSRF。7 个相关文件 107 项、类型检查通过。沿用 v57。[接口契约](DATA_AND_API_CONTRACTS.md#mobile-agent-context)
    - [ ] **上下文整理的华为与本地模型联合验收。** 在同一批次合验自动整理、手动整理、原答复回看和重启续问。[操作步骤](UNIFIED_REAL_ACCEPTANCE_PLAN.md#d2-手机私密工作台与可选低敏通知)
  - [x] **主动提案按修改意见重新调研（L0）。** 在原提案填写意见后，Pi 重新核查同一来源并生成新版，旧链接和批准入口失效。合成日历和 Pi SDK 替身验证缩小准备范围、在途改期拒绝、重复提交和跨重启找回新版。批准新版后只生成一份草稿，零外部派发。定向 8 个文件 71 项通过。见[契约](DATA_AND_API_CONTRACTS.md#proactive-proposal-revision)。
    - [x] **从「问 Pi」修改主动提案（L0）。** Pi 按标题找到原提案，复用只读调研生成新版，答复直接链接新版。合成日程验证旧版失效、详情页重复提交沿用同一新版、批准后只准备一份草稿和跨重启读取。运行回归覆盖停止信号与尚未开始的任务取消。4 个相关文件 24 项与类型检查通过。真实手机与模型留联合验收。[契约](DATA_AND_API_CONTRACTS.md#proactive-proposal-revision)
    - [x] **新版的修改要求随批准交给 Pi（L0）。** 宿主在新版准备请求中保留修改要求。合成演练在批准前重启，确认展开预览与实际准备请求一致，并从批准后的原结果打开唯一草稿。19 项定向回归与类型检查通过，无数据迁移。[验收步骤](GATE_03_MOBILE_ACCEPTANCE.md#gate-03-rehearsal-calendar-proposal)
    - [x] **连续修订保留历次意见（L0）。** 合成手机会话验证旧格式已有意见、连续两次修改、旧版拒绝批准及新版准备文字和预览一致。v65 新增私密意见字段，冲突时采用较新意见。华为与真实模型留联合验收。[契约](DATA_AND_API_CONTRACTS.md#proactive-proposal-revision)
    - [x] **提案批准与准备请求一同保存（L0）。** 合成故障验证批准写入失败时回滚准备请求并保留原提案，重试只运行一次 Pi。旧宿主留下的短准备请求可补记批准并打开原结果。无数据库迁移。[接口契约](DATA_AND_API_CONTRACTS.md#proactive-proposal-revision)
    - [x] **提案准备显示逐步进度（L0）。** 批准后沿用原行动步骤，Pi 报告开始、完成或受阻。原处理页实时更新已完成步数，回看或重启后保留已报告的状态。未报告完成的步骤不会因答复结束而显示完成。schema v66 增加可空状态字段，华为真机留联合验收。
    - [x] **生成新版提案时显示修订阶段（L0）。** 修改意见提交后，在原页显示核对来源、重新调研和等待保存新版。草案登记后更新进度，保存成功打开新版。合成验证等待、会话恢复、同次修订去重和来源改期时保留旧提案。无数据迁移，手机真机待验。
    - [x] **手机重开提案后接续原修订（L0）。** 在途阶段由原页恢复，已保存的新版从原链接直接打开。合成验证刷新、只读轮询、重启后打开新版及原批准入口继续拒绝。复用已有的提案版本关联，无数据迁移。华为真机待验。
    - [x] **旧日程提案提供可继续操作的页面（L0）。** 日程暂不可核对时可重试原链接，确认改期后可回当前提案列表。合成回归覆盖暂时失联与恢复、改期后旧版不可批准、新版可从列表打开。查看旧页不启动准备请求。[接口契约](DATA_AND_API_CONTRACTS.md#proactive-proposal-l0)
    - [x] **优先调研最近的日程（L0）。** 调度候选和后台调研以发生时间为准。合成验证远期事项先出现在来源或后入队时，仍先处理临近事项；全天事项按来源时区计算，同一版本仍只调研一次。
    - [x] **长调研期间持续同步 Canvas 日程（L0）。** 复用现有宿主周期，一条 Pi 调研在途时仍刷新日程。测试时钟和 Pi SDK 替身验证跨快照有效期后原提案仍可打开，移除来源后及时退出待审，并发周期只刷新一次，Pi 保持单条后台调研。
    - [x] **主动提案统一进入审阅（L0）。** 首页、提案列表与 Pi 答复中的链接进入同一审阅页，新对话移除旧的提案预填。合成测试确认打开列表、审阅页与新对话均不启动准备任务，批准后后续操作沿用原请求。25 项定向回归与类型检查通过。华为体验留联合验收。[手机设计](MOBILE_WORKSPACE_UI_DESIGN.md)
    - [x] **区分提案修订失败与首页操作待办（L0）。** Pi 没有提交可保存的新版本时保留原提案，返回明确失败状态，日志只记录失败代码。仅有提案的首页准确提示当前没有待批准、待执行或待核验的操作。合成 HTTP 和页面回归通过，真实 df 与华为复验另记。
    - [x] **华为手机打开修订后的提案。** 新版试用服务启动后，用户在华为手机确认已看到新版提案。修订请求允许最多 120 秒空闲等待，页面可恢复一次过期会话，失败保留修改意见。HTTPS、提案和会话定向回归 49 项通过。本轮未记录真实耗时或从手机复查旧版链接，旧版失效有既有合成证据。
    - [ ] **华为真机与本地模型联合验收。** 用一条合成日程生成提案、提出修改意见、检查新版并批准。确认计划落实了意见，旧版不可批准，并从新版打开原准备结果。
- [x] **NEXT-12：核定 public provider 的配置路径与首版工具 profile。** 按实际部署固定显式配置与工具面，不自动发现私人配置、不随文档整理更换 provider/模型；变更单独成批。详见 [Pi 内核接入](PI_KERNEL_INTEGRATION.md)。**（2026-11-16 切片 1：声明格式与工具 profile 的离线就绪检查。新增 `contracts/providerProfile.ts` 严格声明（profile/provider/model/auth_path/models_path/tool_profile/可选 workspace_root，最多 16 条，重复 profile `invalid_request`）、`domain/providerProfile.ts` 固定策略（`chat-only` 禁工作区且无工具；`read-only`/`workspace-write` 必须带工作区，分别开放 read/search 与 read/search/write；blockers 固定顺序）与 `PublicProviderReadinessService`；只接受已验证本机 actor，按 profile 排序返回计数/状态/工具类别/blocker，固定 `config_read=none`、`credential_access=none`、`real_execution=not_run`、`private_tools=none`，结果与日志不含路径或密钥。不读取 auth/models 文件、不探测工作区、不调用 provider/网络、不写存储；无表/迁移，schema 仍 30。新增 2 文件/9 项测试与 `npm run e1:provider`（`declared=4 ready=1 blocked=3`、三个 blocked 分别为 `workspace_not_allowed`/`workspace_required`/`auth_path_not_absolute`、`provider_calls=0`）；全量 145 文件/1406 通过+1 跳过（1407），typecheck/build 通过。2026-11-16 切片 2：工作台只读就绪页。`WorkbenchService` 新增可选 `publicProviders`、`getPublicProviderReadiness` 与 `getPublicProviderReadinessPage`；未装配返回空视图并显示“无 public provider 声明”，已装配只显示计数、profile 标识/provider/model/tool_profile/status/tools/blockers，不显示 auth/models/workspace 路径；锁定页无 profile，他人 actor `actor_mismatch`；不读配置/凭据、不探测工作区、不调用 provider。无表/迁移，schema 仍 30。新增 1 文件/3 项测试；全量 146 文件/1409 通过+1 跳过（1410），typecheck/build 通过。2026-11-27 正式配置已核定为 `config.magpie.json` 的 `personal-public`：provider `magpie`、模型 `qoder-cn/dfmodel`、独立 `public-models.json`/`public-auth.json`、`chat-only`；不指向私密模型或工作区。真实合成请求返回 `PERSONAL_AGENT_ROUTE_OK`，Magpie Usage 单列 `Personal Agent`，因此实际 auth/models、provider/model 和首版工具面均已核定。目录级 `read-only`/`workspace-write` 由独立 public provider 验收入口继续覆盖，未被误用于当前手机统一入口。）**
  - [x] **合成 `chat-only` 会话。** 使用显式临时配置，在 Pi SDK 中核对实际工具注册与就绪声明一致，只向指定 faux provider 请求一次。见 [§10.29a](PLATFORM_EVOLUTION.md#next-12-chat-only-offline)。
  - [x] **合成 `read-only` 会话。** Pi 仅注册 `read` 与 `search`；工作区内的合成文本可读可搜，区外和解析后越界的路径均被拒绝。见 [§10.29b](PLATFORM_EVOLUTION.md#next-12-read-only-offline)。
  - [x] **合成 `workspace-write` 会话。** Pi 仅注册 `read`、`search`、`write`；指定工作区内可新建与替换文本，区外写入被拒绝，模拟替换失败时原文件保持完整。见 [§10.29c](PLATFORM_EVOLUTION.md#next-12-workspace-write-offline)。
  - [x] **宿主配置同步手机可选模型（L0）。** `personal-agent:config` 把 Pi 已核验的默认模型置顶，并把同一 provider 中最多 16 个模型、友好名称和 Pi 支持的默认推理档位写入私密 profile；选项标识由实际模型名稳定派生，模型目录重排不会改变已有选择。只复制 provider、模型名和路径，不复制密钥。合成回归覆盖默认选择、上限与目录重排；当前真实测试机生成了 16 个可选模型，配置和 Pi 模型预检均通过。真实请求与手机选择体验仍留 D2 联合验收。
  - [x] **手机宿主的模型定义预检（L0）。** 复用 Pi SDK 解析模型配置，分开报告公开和私密配置错误。同机私密配置的目标地址须为回环地址，正式启动在打开私密库前使用同一检查。合成回归 4 个文件、7 项通过。真实模型调用和出口留待 D1。[宿主命令与边界](PERSONAL_AGENT_HOST.md#命令)。

<a id="gated-work"></a>

### 1.3 真实接入、系统与常驻待办（分别满足前置条件）

本组可先准备离线方案；执行真实步骤须复核当批点名授权，既有一次性授权不自动续用。参数与回退按 [真实集成授权清单](REAL_INTEGRATION_CHECKLIST.md) 填写，不在待办中复制个人信息或秘密。

剩余 GATE-01 至 GATE-10 的统一依赖顺序、读取前保护分段、停止条件和证据模板见[统一真实验收方案](UNIFIED_REAL_ACCEPTANCE_PLAN.md)。该文档只做规划，不改变下方主项勾选，也不授权执行。

主项勾选表示完成对应真实验收。子项勾选记录已经完成的离线准备及证据。

2026-11-19 复核了 NEXT-03、GATE-03 与 GATE-06–10 的合成用例，12 个文件、93 项通过。使用隔离家目录和临时目录，复跑命令如下。

```powershell
node .\node_modules\vitest\vitest.mjs run --no-cache `
  test/application/gate03MobileAcceptance.test.ts test/application/courseUploadDispatch.test.ts `
  test/application/mobileCourseSubmissionHttp.test.ts test/application/socialDeviceApproval.test.ts `
  test/application/retentionPlanner.test.ts test/entries/retentionPlan.test.ts `
  test/integration/gate06BackupRestore.test.ts test/integration/gate07EmailAcceptance.test.ts `
  test/integration/gate08CanvasReadback.test.ts test/integration/gate09SocialAcceptance.test.ts `
  test/entries/r10LiveSoak.test.ts test/entries/r10Soak.test.ts
```

- [ ] **GATE-01：补 R5 未覆盖的实际边界验收。** 分别核验 Windows 主机/IPC/ACL、受控 browser（B5）、真实本地模型与网络出口；明确威胁模型、旁路矩阵和回退，不把路线 B 上限内通过写成强隔离。见 [R5 研究与边界](R5B_PERMISSION_RESEARCH.md)。
  - [x] **离线验收计划校准。** 只读计划已同步 Windows 历史实测、待验收项和证据保留范围，并通过脚本回归。见 [GATE-01 离线记录](R5B_PERMISSION_RESEARCH.md#gate-01-offline-plan)。
  - [x] **首批 Windows 执行范围。** 已定义临时身份、目录、两条管道、文件权限、出口正反对照、停止条件和精确回退。见 [首批执行范围](R5B_PERMISSION_RESEARCH.md#gate-01-windows-first-batch)。
  - [x] **B3 显式合成端点（L0）。** 移除共享矩阵的固定公网探测目标。配置缺省或非法时零网络请求；拒绝、超时和重定向均不触发备用目标。见 [合成配置及替身验证](R5B_PERMISSION_RESEARCH.md#gate-01-explicit-b3-endpoints)。
  - [x] **Windows 矩阵回退的进程归属核验（L0）。** 基于本轮启动记录核验 PID、启动时间、SID 和程序路径，匹配才停止。旧 PID、归属漂移与缺证据均零停止，现场跨身份验收待测。见 [回退核验与替身验证](R5B_PERMISSION_RESEARCH.md#gate-01-windows-process-ownership)。
  - [x] **Windows 矩阵回退的账户与用户配置目录核验（L0）。** 按本轮创建记录的 SID 清理。原账户已删除时只清理对应的残留 profile，同名替换账户及其 profile 保留。现场清理待测。见 [账户与用户配置目录核验](R5B_PERMISSION_RESEARCH.md#gate-01-windows-account-ownership)。
  - [x] **Windows 矩阵回退的防火墙规则归属核验（L0）。** 按创建时返回的唯一规则名及方向、动作、程序、配置、地址、状态和描述核验，全部匹配才删除。同名替换或任一属性漂移均零删除并保留本轮资源。现场规则回退待测。见 [防火墙规则归属核验](R5B_PERMISSION_RESEARCH.md#gate-01-windows-firewall-ownership)。
  - [x] **Windows 矩阵回退的运行根归属核验（L0）。** 按受保护记录中的批次、绝对路径和创建时间核验，并拒绝重解析点、记录漂移或删除后残留。失败时保留其他本轮资源。现场目录与 ACL 回退待测。见 [运行根归属核验](R5B_PERMISSION_RESEARCH.md#gate-01-windows-run-root-ownership)。
  - [x] **真机验收前只读预检（L0）。** 新增无需提权、无网络探测的矩阵预检，检查主机、空间、构建产物、路径及同名资源冲突，并拒绝与执行/回退开关混用。`g01w1` 已在正常本机终端确认账户和防火墙无名称冲突，并指定 6 个 loopback/私网合成 B3 目标。见 [只读预检记录](R5B_PERMISSION_RESEARCH.md#gate-01-windows-preflight)。
  - [x] **补齐 Windows B1/B2 探针（L0）。** 增加 broker 样本正向对照、public 和 runner 的文件拒绝、三身份的目录写入拒绝及 runner → control 的管道拒绝。缺失和超时记为未证实。见 [B1/B2 离线回归](R5B_PERMISSION_RESEARCH.md#gate-01-windows-b1-b2-offline)。
  - [x] **独立 B3 接收端复测准备（L0）。** 五个直连目标与 Windows 回环对照分开，按同批的两份接收记录和客户端拒绝码判定。现场接收端待指定。见 [接线与离线回归](R5B_PERMISSION_RESEARCH.md#gate-01-windows-b3-isolated)。
  - [x] **B6 同根重启准备（L0）。** 临时合成库重开后读回同一待批准行动，连接器零发送、零查询。矩阵要求两次关闭均有证据，拒绝错行动、缺计数及超时。见 [B6 离线回归](R5B_PERMISSION_RESEARCH.md#gate-01-windows-b6-restart)。
  - [x] **Windows 本机 B1/B2/B4 联合验收（L1）。** `g01loc1` 合并核验文件权限、命名管道身份和协议拒绝，三项均通过。有序关闭并清理临时账户、用户配置、管道、进程及运行根。未改防火墙或执行出网探测。见[本机验收记录](R5B_PERMISSION_RESEARCH.md#gate-01-windows-local-boundary)。
  - [x] **Windows 本机 B1/B2/B4 与同根重启联合验收（L1）。** `g01b6l1` 复验文件、管道和协议，并实测 broker 两轮有序退出。重启后仅查询原待批准行动，连接器零派发、零查询。临时资源均已清理，B3 继续暂缓。见[联合验收记录](R5B_PERMISSION_RESEARCH.md#gate-01-windows-local-restart)。
  - [x] **B5 Windows 浏览器配置、Cookie 与下载子项。** Chrome 两套临时配置现场验证私密 Cookie 可重启复用、公开配置不继承、合成下载只写私密目录，公开标准账户的五次访问全部被拒。临时监听和资源已清理。扩展、浏览器进程级出口及生产受控浏览器接入继续待验。见[浏览器验收记录](R5B_PERMISSION_RESEARCH.md#gate-01-windows-browser-profile)。
  - [x] **B5 扩展页面范围与移除后新页面。** 合成扩展只在声明范围注入，移除后新页面零注入。见[扩展联合验收](R5B_PERMISSION_RESEARCH.md#gate-01-windows-browser-extension)。
  - [x] **B5 关闭已注入页面与同配置重启演练。** 临时 Chrome 两个已注入窗口随原进程有序退出。用同一配置禁用扩展重启后，新页零注入，重复停用请求被拒。见[关闭与重启验收](R5B_PERMISSION_RESEARCH.md#gate-01-windows-browser-extension-shutdown)。
  - [ ] **B5 生产停用和安装边界。** 将已验证的旧页关闭与禁用扩展重启接入生产宿主并复验。扩展安装白名单和浏览器进程级出口仍待验。
  - [ ] **首批 Windows 合成矩阵（L1）。** `g01w5` 已运行并按归属回退。B3 的五个预期拒绝目标全部命中同机接收端，触发停止。按用户决定暂缓 B3，完整矩阵的 B6 同根重启随之等待。见[首批 Windows 实测](R5B_PERMISSION_RESEARCH.md#gate-01-windows-first-run)。
- [ ] **GATE-02：按需启用飞书低敏通知兼容层。** Pi 工作台独立使用，本项不影响主流程完成。飞书首先作为已授权聊天记录与云文档连接器；已有通知、深链和回调仅作为可选兼容能力。启用时点名应用、租户、会话、凭据、回调与模板，并验收签名、重投、去重、投递和撤销。见 [M1](MOBILE_AND_SELF_IMPROVEMENT.md)。
  - [x] 合成低敏结果卡与签名回调联调。一次合成邮件派发和通知投递，验证工作台深链、重启后重投去重、飞书侧批准拒绝及会话移除后的回调忽略。见 [GATE-02 离线证据](REAL_INTEGRATION_CHECKLIST.md#gate-02-offline)。
  - [x] **结果卡到手机台账的离线联调（L0）。** 合成邮件卡片只带固定 HTTPS 路径和安全引用；合成 Passkey 登录后打开同一行动，未登录或吊销后均拒绝。见 [手机深链回归](REAL_INTEGRATION_CHECKLIST.md#gate-02-mobile-link-offline)。
  - [x] **Tailscale 手机结果卡跳转（L0）。** 已授权手机从外部打开合成卡片，先进入无私密数据的登录页，同源登录后回到原行动。未授权节点、跨站写入和任意跳转被拒。见 [跳转回归](REAL_INTEGRATION_CHECKLIST.md#gate-02-tailscale-handoff-offline)。
  - [x] **真实测试应用与单卡投递。** 飞书测试机器人向指定单聊投递一张合成结果卡，华为手机从卡片打开同一回执，验收后撤销本轮授权并关闭入口。事件订阅独立验收。见 [真实单卡投递记录](REAL_INTEGRATION_CHECKLIST.md#gate-02-single-card-live)。
  - [x] **机器人只读预检工具（L0）。** 合成传输验证只申请发送权限、只读机器人身份及禁用状态，App Secret 留在本机隐藏输入。见 [只读预检](REAL_INTEGRATION_CHECKLIST.md#单聊接收人与机器人只读预检)。
  - [x] **真实机器人只读预检。** 已核对测试应用的机器人启用状态及发送权限，并选定一个测试单聊。见 [只读预检](REAL_INTEGRATION_CHECKLIST.md#单聊接收人与机器人只读预检)。
  - [x] **单聊长连接受理（L0）。** SDK 单聊消息复用原安全回执和去重，拒绝错身份和错会话。见 [单聊长连接入站](REAL_INTEGRATION_CHECKLIST.md#gate-02-single-chat-inbound)。
  - [x] **真实测试单聊接收与停用。** 测试应用收到一条合成事件，重开临时库本机重放仍只有一条回执。连接已关闭，用户确认撤回本轮新增订阅和权限。见 [单聊长连接入站](REAL_INTEGRATION_CHECKLIST.md#gate-02-single-chat-inbound)。
  - [x] **真实飞书平台补推去重。** 一条合成单聊消息触发一次测试失败和一次平台补推，重开临时库后仍只有一条回执和安全活动。连接已关闭，新增订阅和权限已撤回。见 [平台补推记录](REAL_INTEGRATION_CHECKLIST.md#gate-02-platform-redelivery)。
  - [x] **加密回调地址校验（L0）。** 无签名头的加密校验仅在 token 有效时回显 challenge。事件仍须验签。见 [HTTPS 回调](REAL_INTEGRATION_CHECKLIST.md#gate-02-https-callback)。
  - [x] **真实 HTTPS 回调地址校验与事件签名。** 飞书完成加密 challenge，指定单聊的一条合成消息验签通过。公网错误签名被拒。临时地址已关闭，新增订阅和权限已撤回。见 [HTTPS 回调实测](REAL_INTEGRATION_CHECKLIST.md#gate-02-https-callback)。
  - [x] **真实签名卡片回传与会话撤销。** 修复非数字时间戳头导致的 200671 后，用原卡完成查看回传、越权批准拒绝和撤销会话后的拒收。整个批次只发一张卡。见 [真实卡片回传](REAL_INTEGRATION_CHECKLIST.md#gate-02-card-callback-live)。
  - [x] **短时通知队列实际投递与去重。** 合成结果入队后投递一张卡，随后三轮检查均无新增投递。常驻通知随 GATE-10 单独验收。见 [通知验收](REAL_INTEGRATION_CHECKLIST.md#gate-02-card-callback-live)。
  - [x] **合成通知退避和跨进程恢复（与 GATE-10 合验）。** 未到期零投递，结束在途进程后只重试原通知。成功后再次重启无新增投递，业务始终只模拟发送一次。见[联合验收](REAL_INTEGRATION_CHECKLIST.md#gate-02-10-notification-restart)。
  - [x] **回调入口停用（L0）。** 停用后拒绝由旧合成凭据签出的新事件和 URL challenge，取消未完成的正文读取，保留既有回执。见 [停用回归](REAL_INTEGRATION_CHECKLIST.md#gate-02-callback-stop-offline)。
- [ ] **GATE-03：部署并验收手机私密工作台。** Tailscale 模式已通过华为手机流量下的自动登录、预览、批准、单次模拟执行、核对及吊销，也已通过手机断网和 Windows 短时 S0 恢复。当前为限时合成验收，长期部署、自启动和电源设置另批。见 [M1 手机认证设计](MOBILE_AND_SELF_IMPROVEMENT.md#trusted-phone-design)。
  - [x] **离线准备。** 合成 HTTPS 宿主、手机首次 Passkey 注册入口和一封合成邮件的登录、预览、批准、独立执行与核对均有离线证据。见[验收方案与回归](GATE_03_MOBILE_ACCEPTANCE.md)。
  - [x] **「问 Pi」HTTPS 逐段送达（L0）。** 合成回归验证首段在请求完成前写出，空等时保活，断开或停机取消订阅，登出后旧流不再发送正文。7 个相关文件的 75 项通过。真实华为网络、TLS 和本地模型仍按 GATE-03 联合验收。[离线证据](GATE_03_MOBILE_ACCEPTANCE.md#gate-03-https-agent-stream-offline)。
  - [x] **本地 TLS 材料预检（L0）。** 无监听核验证书 DNS 名、有效期、私钥配对和 TLS 加载；手机证书信任及真实握手仍待现场验收。见 [TLS 材料离线预检](GATE_03_MOBILE_ACCEPTANCE.md#gate-03-local-tls-preflight)。
  - [x] **执行响应丢失恢复（L0）。** 合成宿主执行后丢弃手机响应，验证页面停用执行按钮并引导到原台账。恢复后只查询原操作，始终只发送一次。见 [响应丢失离线回归](GATE_03_MOBILE_ACCEPTANCE.md#gate-03-dispatch-response-loss)。
  - [x] **停止受理与清理（L0）。** 先拒绝新请求并作废本轮登记口令和会话，待已接收的请求结束后清理临时库。真实端口关闭和手机凭据清理待现场验证。见 [停机离线回归](GATE_03_MOBILE_ACCEPTANCE.md#gate-03-offline-shutdown)。
  - [x] **绑定地址与端口预检（L0）。** 只读核对活动网卡和 TCP 监听表，拒绝未分配地址、回环地址、已监听端口与无法核实的状态。见 [绑定预检](GATE_03_MOBILE_ACCEPTANCE.md#gate-03-offline-bind-preflight)。
  - [x] **独立密码备用登录（L0）。** 显式开启后，合成账号可使用标准密码表单登录，只读预览一封合成邮件。备用会话无法批准或派发。见 [备用登录离线回归](GATE_03_MOBILE_ACCEPTANCE.md#gate-03-password-preview-offline)。
  - [x] **华为真机私网登录与只读预览。** 通过 Tailscale 私网完成一次独立密码登录和合成邮件预览。发送、查询均为零。监听与转发已关闭。见 [本轮现场记录](GATE_03_MOBILE_ACCEPTANCE.md#gate-03-huawei-password-live)。
  - [ ] **华为密码保险箱保存与自动填充。** 首次登录直接进入预览，未确认保存或填充。按用户决定暂停。
  - [x] **手机认证改版设计。** 本机授权指定 Tailscale 手机，日常仅用 Tailscale 身份自动登录。在同一会话对当前版本明确批准，再单独执行。见 [手机认证设计](MOBILE_AND_SELF_IMPROVEMENT.md#trusted-phone-design)。
  - [x] **节点授权、自动登录、退出与吊销（L0）。** 合成节点、账户身份由受信任接缝注入。错节点、错账户、伪造转发头均被拒绝。回归覆盖退出、到期和重开库后吊销持续有效。见 [Tailscale 离线记录](GATE_03_MOBILE_ACCEPTANCE.md#gate-03-tailscale-offline)。
  - [x] **合成邮件同会话批准和单次派发（L0）。** 自动登录后预览，明确批准再独立派发。跨会话和版本不符时拒绝，重放不重发，回执只读核对。见 [Tailscale 离线记录](GATE_03_MOBILE_ACCEPTANCE.md#gate-03-tailscale-offline)。
  - [x] **开放手机操作的新认证回归（L0）。** 合成数据覆盖草稿变化、普通消息和回复、点赞、课程提交以及本机选定文件的课程上传。保留 Passkey 和独立密码回归。见 [Tailscale 离线记录](GATE_03_MOBILE_ACCEPTANCE.md#gate-03-tailscale-offline)。
  - [x] **Windows 接入预检与临时真机入口。** 核实 Tailscale 网卡和证书，监听只绑定该网卡。主机本地探测的 3 个其他 IPv4 地址均无法连接；本机 Tailscale 身份返回 403。见 [Tailscale 真机验收](GATE_03_MOBILE_ACCEPTANCE.md#gate-03-tailscale-live)。
  - [x] **华为手机流量验收。** 仅用 Tailscale 自动登录，完成合成邮件预览、批准、一次模拟派发和原操作核对。吊销后访问被拒，监听和临时库已清理。见 [现场记录](GATE_03_MOBILE_ACCEPTANCE.md#gate-03-tailscale-live)。
  - [x] **断网、睡眠与恢复。** 华为手机断网恢复及 Windows 联网 S0 待机唤醒后均打开原计划和未知回执。手机查询一次核对原操作，模拟发送总计一次。验收监听与临时库已清理。见 [恢复验收记录](GATE_03_MOBILE_ACCEPTANCE.md#gate-03-network-sleep-recovery)。
  - [x] **进程重启、原操作核对与持久吊销（L0）。** 三个独立进程复用合成库。重启后旧会话失效，已登记设备可重新登录，原未知回执只查询一次、未重发。吊销在再次重启后仍拒绝登录和读写。见[重启回归记录](GATE_03_MOBILE_ACCEPTANCE.md#gate-03-process-restart-offline)。
  - [x] **回环 HTTPS 传输、会话和停机。** 本机实际 TLS 握手、Host/Origin 校验、合成设备会话与吊销通过。重放被拒，原操作只核对一次。停止受理后返回 503，关闭后端口拒绝连接。见[回环验收记录](GATE_03_MOBILE_ACCEPTANCE.md#gate-03-loopback-https)。
  - [x] **华为手机同库重启、原回执核对和跨重启吊销。** 手机流量下，两次宿主重启均沿用同一合成库。首次重启后恢复原未知回执，只查询一次，累计模拟发送一次。吊销后再次重启，手机访问被拒。已关闭监听并清理临时数据。见[真机联合验收记录](GATE_03_MOBILE_ACCEPTANCE.md#gate-03-live-host-restart)。
  - [x] **对话主路径局部切换和即时反馈（L0）。** 首页、对话历史和请求页共用同源局部导航。发送和邮件退回的响应直接带回最新内容。窄屏 Chromium 合成验证只加载一次文档和脚本，入口连点只读取一次页面，停止后在原页展示终态，返回时恢复最近列表，减少动态效果时保留状态提示。华为触感与弱网表现并入[手机合并复验](GATE_03_MOBILE_ACCEPTANCE.md#手机合并复验清单)。
  - [x] **待办和执行记录局部切换（L0）。** 待处理页可直接切换到邮件、消息和课程提交详情及执行记录。核验按钮立即反馈，回包已有原回执时直接展示。同源合成 Chromium 在 320 和 390 像素下验证邮件全程只加载一次文档和脚本，核验成功零次额外回执读取，派发回包丢失后只读原详情。华为手机留[联合复验](GATE_03_MOBILE_ACCEPTANCE.md#手机合并复验清单)。
  - [x] **联合演练终端可核对流式与重连（L0）。** `status` 显示手机请求数、关联运行数、事件连接数和首个带文字事件的类型及耗时。Pi SDK 加替身模型验证同一请求多次连接、重复提交保持原记录，以及区分实时增量和打开已完成答复。终端只显示计数、状态与耗时。华为屏幕反馈与真实线路仍按[手机合并复验](GATE_03_MOBILE_ACCEPTANCE.md#手机合并复验清单)核对。
- [ ] **GATE-04：接入获准来源的真实只读轮询。** 点名账户/课程或会话、窗口、频率、上限与用途；核验真实响应、主体、撤销、去重、容量 backpressure 及出口。见 [E1-e/g](PLATFORM_EVOLUTION.md)。
  - [ ] **飞书账户只读资料接入。** 先按需读取一篇指定云文档，再核验一个指定会话在限定时间内的文本读取。两种权限可同批验收，主体、会话、文档权限及撤销分别核对。见[飞书只读来源设计](CONNECTOR_PLATFORM.md#feishu-read-only-source)。
  - [x] **三个只读来源共用同一工作台（L0）。** 正式启动可同时选择飞书 OAuth 和单窗口 IMAP，Canvas 沿用同一配置和本机登记。Pi SDK 加替身模型在一条手机请求里读取合成群列表、收件箱邮件和课程作业。真实账号、实际内容和权限分别验收。[联合启动方式](PERSONAL_AGENT_HOST.md#同一工作台接入飞书邮箱和课程)。
  - [x] **飞书官方只读适配器（L0）。** 已实现用户主体核验、有界文档搜索、单篇 Docx 元数据/纯文本、可见群列表、群聊时间窗分页和单条文本详情。普通资料读取只发 GET，唯一 POST 是固定文档搜索查询；主体不符在资料接口调用前失败，单聊可由显式 `chat_id` 读取但不从群列表伪造。常驻宿主只有在组合根显式注入 token provider 时开放资料入口。合成适配器与宿主回归通过；真实飞书账户、OAuth 刷新、权限撤销和真实响应仍未执行。
  - [x] **三个来源的本机接入检查（L0）。** 正式宿主可在授权前合并核对数据目录、飞书 OAuth 配置、邮箱窗口和 Canvas 本机登记。合成回归覆盖缺失目录、邮箱数据根不符和已登记状态，确认不读取令牌或调用平台。见[使用方式](PERSONAL_AGENT_HOST.md#同一工作台接入飞书邮箱和课程)。
  - [x] **电脑连接设置复用已登录账户（L0）。** 飞书应用登记后沿用 OAuth 本机凭据，Canvas 沿用已登记令牌，交大邮箱可选核验后由 Windows 凭据管理器保存密码，并在同一入口移除。合成验证覆盖与不同数据目录或邮箱隔离、核验不匹配不保存、下次启动可读取和移除后不可复用。真实连接和手机试用另记。见[连接设置](PERSONAL_AGENT_HOST.md#同一工作台接入飞书邮箱和课程)。
  - [x] **飞书授权失效与恢复提示（L0）。** Pi SDK 加替身模型验证能力询问零飞书调用。合成刷新失败后，已接入的群聊、文档和启用的消息操作显示需重新授权，后续资料读取直接拒绝。同会话撤销覆盖刷新回包与保存两处并发窗口，保管库最终清空，已收到的轮换令牌被撤销。重启时已无法刷新的旧会话进入既有授权流程。真实租户仍按 [D4](UNIFIED_REAL_ACCEPTANCE_PLAN.md#d4真实只读来源gate-04-与-gate-05) 验收。
  - [x] 合成 `message.read` 来源轮询。验证有界调度、重开库后重投去重、收集箱与回执容量满时均暂停读取、移除来源授权后到期也不读取。见 [GATE-04 离线证据](REAL_INTEGRATION_CHECKLIST.md#gate-04-offline)。
  - [x] **分页失败恢复（L0）。** 合成回执写入失败时回滚该消息，保留同页已提交项；到期沿原游标重读，再继续下一页，消息无遗漏或重复。见[分页恢复回归](REAL_INTEGRATION_CHECKLIST.md#gate-04-page-retry-offline)。
- [ ] **GATE-05：收尾 R6 只读验收。** 用户核对本地内容与源邮件；确认 jAccount 密码使用范围、7 天保留处理；仅在需要代理时另测真实代理出口，不扩大读取范围。见 [SJTU 只读边界](R6_SJTU_IMAP_SETUP.md)。
  - [x] **离线准备。** 合成 IMAP 固定窗口、私密库与只读页面逐封对照，验证七天候选边界与独立 HTML 副本的处理范围。见 [GATE-05 离线证据](R6_SJTU_IMAP_SETUP.md#gate-05-offline)。
  - [x] **命令行密码路径（L0）。** 模拟隐藏输入、读取成功和认证拒绝，合成密码仅交给 IMAP 认证参数，未进入进程参数、环境、输出或临时文件。见[密码路径回归](R6_SJTU_IMAP_SETUP.md#gate-05-password-offline)。
- [ ] **GATE-06：落实保留、物理清理与备份恢复。** 真实保留窗口、加密/ACL、检查点防回滚、活动库切换、备份恢复与物理清理留待集中验收。清理需明确批准，真实删除对象和范围另行点名。unknown、墓碑与未决证据不得静默删除。
  - [x] **离线准备。** [保留默认值与只读清理预览](DATA_AND_API_CONTRACTS.md#gate-06-retention-preview)、[单条清理批准演练](DATA_AND_API_CONTRACTS.md#gate-06-cleanup-approval)、[合成备份恢复](DATA_AND_API_CONTRACTS.md#gate-06-offline)及[遗忘对账与交接演练](DATA_AND_API_CONTRACTS.md#gate-06-forget-restore)。
  - [x] **GATE-06A 私有库备份与恢复核验入口（L0）。** 本机命令支持一致性备份、校验和恢复到独立目录。用打开中的合成 WAL 库验证未决回执、证据和遗忘墓碑保留，摘要不符无法建立核验副本。正式活动库切换和独立检查点另验。[命令用法](PERSONAL_AGENT_HOST.md#私有库备份与恢复核验)。
  - [x] **GATE-06A 恢复核验使用独立检查点（L0）。** 正式命令可在备份成功后登记新版本。旧备份即使通过自身完整性校验，也不能进入指定检查点的恢复核验目录；失败的备份不会推进检查点。已验证最新合成副本保留墓碑和未决回执。活动库切换及备份后的变更对账另验。[命令用法](PERSONAL_AGENT_HOST.md#私有库备份与恢复核验)。
  - [x] **GATE-06A 恢复核验可比对当前库（L0）。** 检查点已登记的备份可以逐表核对当前提交记录。合成回归在记录一致时允许核验副本，备份后发生遗忘时拒绝并清理新核验目录。活动库切换时的写入协调另验。[命令用法](PERSONAL_AGENT_HOST.md#私有库备份与恢复核验)。
  - [x] **GATE-06A 离线故障演练。** 截断和损坏的备份均无法切换合成活动库或开放暂存库的写连接，健康副本通过只读核验后才切换。见[演练记录](DATA_AND_API_CONTRACTS.md#gate-06a-corrupt-restore-offline)。
  - [x] **GATE-06A Windows 临时根权限与恢复联合验收。** 实测标准账户的 16 次文件读写与 5 次目录写入均被拒；在线备份含数据库和库外对象，三项恢复反例均拒绝，健康副本通过复核后切换临时活动登记；90 天保留预览保留未决证据与墓碑。临时资源已清理。见[联合验收记录](REAL_INTEGRATION_CHECKLIST.md#gate-06a-windows-local)。
  - [x] **GATE-06A 独立检查点与活动库切换（L0）。** 合成旧快照连同旧登记恢复时被拒。切换事务提交前终止进程，重新打开仍使用原库。健康副本核验后才切换，已遗忘事实无法读回或按原标识重写。见[合成验收记录](REAL_INTEGRATION_CHECKLIST.md#gate-06a-checkpoint-switch-offline)。
  - [x] **GATE-06A 切换与并发写入（L0）。** Windows 两个独立进程共用临时检查点库。切换提交前写入被挡住，提交后重试会重新查询活动库，合成事实只出现在新库。见[合成验收记录](REAL_INTEGRATION_CHECKLIST.md#gate-06a-checkpoint-switch-offline)。
  - [x] **GATE-06A Windows 检查点权限与切换联合验收。** 临时标准账户成功替换合成恢复包，访问检查点和原活动库的六次尝试均被拒。旧包和摘要不符的快照不触发切换，健康备份复核后才切换，墓碑保留。账户、用户配置和测试数据根已清理。见[现场验收记录](REAL_INTEGRATION_CHECKLIST.md#gate-06a-checkpoint-windows-acl)。
  - [x] **GATE-06A 跨卷合成目录回滚与恢复联合验收。** C 盘检查点拒绝 D 盘整套合成目录换回旧版后的恢复。检查点暂不可用和切换事务中断时，均未发布恢复库。成功切换后墓碑仍有效。两盘临时目录已清理。见[跨卷验收记录](REAL_INTEGRATION_CHECKLIST.md#gate-06a-checkpoint-cross-volume)。
  - [ ] **GATE-06A 正式私有根保护与切换。** D 盘 BitLocker 关闭，静态加密实测暂停。正式检查点的独立保护与生产活动库切换仍待验收，新真实来源继续等待放行。见[读取前数据保护](UNIFIED_REAL_ACCEPTANCE_PLAN.md#d3读取前数据保护gate-06a)。
  - [x] **GATE-06B 副本残留核对（L0）。** 验证合成事实遗忘后仍可能在 WAL、旧备份和缓存中留存；仅删除点名的临时 HTML 并确认其他文件未变。见[演练记录](DATA_AND_API_CONTRACTS.md#gate-06b-copy-inventory-offline)。
- [ ] **GATE-07：补 R7 正式 L2 验收与 unknown 人工核对。** 既有 unknown 证据和新测试邮件的收件确认留到真实环境统一验收。新发信须另批最终载荷、次数和期限。SMTP 接受仍为 unverified，收件确认单独记录。
  - [x] **从手机准备单封 SMTP 预览（L0）。** 用合成 SMTP 账户和替身传输，从手机自然语言建计划，在电脑只读生成单封范围，同库重开后批准和发送原计划。见[验收入口](PERSONAL_AGENT_HOST.md#手机单封-smtp-验收入口)。
  - [x] **单封 SMTP 手机验收接线（L0）。** 常驻宿主按原计划和载荷摘要显式启用。合成手机会话独立批准和派发，同账号另一封邮件和重放均不触发 SMTP。原连接器未装配时，既有邮件计划不会换通道派发或查询。见[启动与回退](PERSONAL_AGENT_HOST.md#手机单封-smtp-验收入口)。
  - [x] **合成附件回复的跨重启派发与 SMTP 部分拒收（L0）。** IMAP 关闭后由同一计划发送一次，原回复头与附件字节一致；部分拒收或回执缺失进入原计划待核对。见[离线验证](PLATFORM_EVOLUTION.md#mobile-sjtu-attachment-reply-dispatch)。
  - [x] **离线准备。** [SMTP 接受、超时、只读核对与通知重试的合成演练](R7_LOCAL_DRAFT.md#gate-07-offline)。
- [ ] **GATE-08：分别准备并验收 R8 提交与重交。** 真实提交与重交留到统一验收，逐动作点名课程/作业、文件字节、次数、期限与回执。既有上传授权不延伸到提交/重交。
  - [x] **从「问 Pi」准备 Canvas 作业提交（L0）。** 用合成课程和文件验证从对话找作业、核对要求、选定文件并生成工作台预览。首次提交与重交沿用各自最终预览、批准和回执。
    - [x] **Pi 用电脑文件准备 Canvas 上传预览（L0）。** 按对话定位作业和本机文件，复用 Canvas 只读复核及原文件快照。错误格式被拒，重复准备同一文件版本只保留一份计划，原对话显示作业及文件清单。合成 Canvas 只收到 GET。55 项定向回归通过，1 项目录联接用例因环境权限跳过。[使用与验证](CONNECTOR_PLATFORM.md#course-mobile-prepare-upload)
    - [x] **手机附件与电脑文件共用同一份作业预览（L0）。** 合成演练将电脑 PDF、手机小附件与分块附件一起准备。错配序号和名称被拒，重开临时库后三份摘要与原件一致，仍只有一份计划和零 Canvas 写操作。定向 19 项通过。手机附件的实际上传派发及华为真机复验仍待完成。[操作与记录](CONNECTOR_PLATFORM.md#course-mobile-prepare-upload)
  - [x] **离线准备。** [官方接口核对、首次提交与重交的合成读回](CONNECTOR_PLATFORM.md#gate-08-offline)。
  - [x] **首次提交与重交的本地批准范围可复核（L0）。** `submission-scope` 只读检查计划版本、摘要、账户、上传回执及批准期限。合成首提和重交验证准确显示文件及旧提交，拒绝版本和摘要不符、批准过期及已派发计划。77 项定向回归、类型检查及构建通过。真实 Canvas 检查及写入留统一验收。[操作说明](CONNECTOR_PLATFORM.md#提交前核对本地批准范围)
  - [x] **已提交附件可按批准原件核对字节（L0）。** 单独的只读命令先绑定已核验回执、原账户主体、同一提交及附件集合，再按大小和 SHA-256 对照批准清单。合成验收覆盖平台复制附件、顺序变化、同长度换内容和尝试次数变化。源回执仍保持原状态。83 项定向回归通过，真实附件留 GATE-08。[提交附件核对](CONNECTOR_PLATFORM.md#只读核对已提交的原件)。
  - [x] **历史上传可只读核对文件字节（L0）。** `verify-upload` 从点名的成功上传回执读取 Canvas 主体、原作业和远端文件，逐块比对当初文件大小与 SHA-256。合成测试确认同长度换内容不能核验、错文件不下载、越账户零请求、存储主机没有收到 Canvas 令牌。该命令不创建上传或提交。现场按统一方案另批验证真实历史文件。[核对命令](CONNECTOR_PLATFORM.md#只读核对历史上传)。
  - [x] **Canvas 重交请求与台账合成演练（L0）。** 使用独立能力和批准绑定原提交，派发前发现基线变化则零请求。平台沿用原提交号时，只有读回下一次尝试、更晚的提交时间和同一附件集合才确认成功。合成旧读回先停在待核验，之后只读确认原回执，总计一次请求。76 项相关定向回归通过，正式重交仍关闭。[重交核验规则](CONNECTOR_PLATFORM.md#重交请求与台账演练)。
  - [x] **Canvas 提交附件证据可跨重启核对（L0）。** v62 保存受理回执中的附件集合摘要。合成读回中，提交号和尝试次数一致但附件不符时仍待核验，重开数据根后依然如此，直至同一附件集合读回。重启前后合计只有一次提交。旧回执无需补证据，真实原件与文件字节留 GATE-08 核验。[附件核验规则](CONNECTOR_PLATFORM.md#附件集合的独立读回)。
  - [x] **Canvas 首次提交请求与台账合成演练（L0）。** 按官方接口发送已批准的文件 ID。合成台账覆盖先记录意图、单次派发、独立读回，以及断连、错主体、缺附件和意外新尝试后的待核验。重交调用在读凭据前拒绝。58 项定向回归通过。正式账号、实际附件关联和接口放行仍归 GATE-08。[规则与回归](CONNECTOR_PLATFORM.md#首次提交请求与台账演练l0)。
  - [x] **课程和作业可按需翻页（L0）。** Pi 按问题选择读取页数和返回条数，Canvas 适配器沿用当前列表的下一页链接并按对象去重。用 Pi SDK 与替身模型从第二页找到首屏未出现的课程，并验证未读完时标记部分结果，停止、错课程及跨站链接不会发出下一页请求。适配器与正式宿主最终定向 21 项通过，实际 Canvas 的分页响应留联合验收。[接口和验证](CONNECTOR_PLATFORM.md#course-mobile-read-offline)。
  - [x] **正式宿主可配置 Canvas 只读查询（L0）。** 本机登记核验主体后保存只读凭据。正式宿主装配原课程工具，启动时不读令牌、不联网，收到手机查询后才发起固定 Canvas GET 请求。合成测试验证了原账号读取、换成不同主体时保留原凭据、令牌不进入模型消息或手机流。[启用和回退](PERSONAL_AGENT_HOST.md#手机只读查询-canvas-课程)。
  - [x] **自然语言查询单份作业的说明和提交要求（L0）。** Pi 从结果选中作业，按需读取说明、开放时间及文件格式。正式宿主、Pi SDK 和替身模型验证纯文本、可调长度与截断标记；适配器、课程服务、宿主及提交/核对定向回归 36 项通过。实际 Canvas 说明及手机体验留 GATE-08。[接口和验证](CONNECTOR_PLATFORM.md#course-mobile-read-offline)。
  - [x] **自然语言查询课程与本人提交（L0）。** 在统一的「问 Pi」中，用 GATE-03 的同一个合成账户查询课程、作业截止时间及本人提交状态。Pi 自主调用已有只读服务并按需选择返回条数。设备冻结后连接器零新增调用。Pi SDK 与替身模型演练从课程结果选择作业，再核对本人提交，未产生派发。最终合成课程与手机定向 11 项通过，真实 Canvas 手机接入留统一验收。[规则与验证](CONNECTOR_PLATFORM.md#course-mobile-read-offline)。
- [ ] **GATE-09：选择 R9 真实平台的一种互动/消息动作。** 真实平台统一验收时，先核对官方只读接口、主体与目标，再单独批准具体对象、可见范围、目标反应状态、次数与撤销。
  - [x] **离线准备。** [点赞响应丢失、只读核对和单独撤销的合成演练](R9_SOCIAL_REACT.md#gate-09-offline)。
  - [x] **飞书群聊单条文本回复离线准备。** 合成群消息重新读取后创建独立计划；主体、群、原消息和摘要绑定，批准后只调用一次回复，并按已知远端消息只读核对。默认入口关闭，真实权限、限频、撤销与回执仍待 GATE-09 现场验收。见[群消息回复契约](DATA_AND_API_CONTRACTS.md#next-11-feishu-group-reply-l0)。
- [ ] **GATE-10：完成有界长时运行与 L3 报告。** 真实常驻留到统一验收，届时点名时长、启停、预算、静默、数据保留和通知接收人，记录调度健康、资源、真实投递、撤销与恢复。
  - [x] **离线准备。** [连续运行报告字段、提前停止与睡眠断层回归](R10_SOAK.md#gate-10-offline)。
  - [x] **Windows 本机连续运行与同库重启。** 45 秒按期完成，同库竞争被拒。静默和预算限制有窗口记录；重启无重复窗口和建议，提前停机保留独立未完成报告。通知仅本机待处理，发送尝试为零。见[本机验收记录](R10_SOAK.md#gate-10-windows-local-run)。
  - [x] **当前用户登录时启动工作台。** `scripts\install-personal-agent-startup.ps1` 注册单一交互式任务，登录 20 秒后以当前标准用户运行固定 Node 和正式配置；失败每分钟最多重启 5 次，同类任务禁止并行。启动包装按天把标准输出、错误和生命周期写到 D 盘运行目录，不创建高权限服务、不改变账户或防火墙。本机已用该任务替换手动前台进程，任务保持 Running，8443 只有任务启动的 Node 监听；未认证 HTTPS 请求返回 403。真正脱离登录会话与服务账户运行仍属 GATE-10 后续现场范围。
  - [x] **Windows 计时断层与写入降级。** 实测断层返回非零，主报告失败时归档同样标记降级，连续 5 次健康写入失败触发提前退出。控制文件和失败写入的暂存文件均已清理。见[故障验收记录](R10_SOAK.md#gate-10-windows-fault-recovery)。
  - [x] **通知失败退避和在途恢复（与 GATE-02 合验）。** 三个独立进程复用一个合成库，验证原投递恢复、成功后零重试、零业务重复派发。见[联合验收](REAL_INTEGRATION_CHECKLIST.md#gate-02-10-notification-restart)。
  - [x] **Windows 三分钟本机运行、资源采样与策略暂停。** 合成库完整运行三分钟，0 失败、0 断层，资源采样 60 次。中途暂停后该策略不再新增调度窗口，另一条继续遵守静默。通知留在本地，临时资源已清理。见[联合实测](R10_SOAK.md#gate-10-windows-resource-pause)。
  - [x] **主报告与按次归档的结束时间一致性。** 两份报告共用一次生成的运行数据。Windows 到期、提前停止与健康发布失败时两份报告逐字节一致，主报告或归档写入失败时余下报告可见降级。见[联合复验](R10_SOAK.md#gate-10-report-snapshot)。

<a id="later-work"></a>

### 1.4 后续扩展待办（按需开放）

- [x] **用试用问题演练自我改进候选（L0）。** PDF 路由误选已用同一合成样本和固定清单完成前后对照，逐页可核对结果从 0/2 变为 2/2。临时库验证证据不足时批准被拒，原差异、证据和模拟人工退回复核记录跨重启保留。真实试用的候选生成、评估与启用继续由 LATER-01 至 LATER-03 验收。 [对照结果](MOBILE_AND_SELF_IMPROVEMENT.md#trial-pdf-improvement-replay)

- [ ] **LATER-01 / S1-a：改进候选与审查。** 不可变候选、完整 diff、权限差异、预算/取消和手机查看；只用合成输入，初期只生成，不执行、不改生产或评估目标。**（2026-11-16 切片 1：合成请求与不可变候选登记。新增 `contracts/improvement.ts`（请求固定 `channel=synthetic`/`model_egress=none`，baseline、允许/禁止文件、允许新增能力、预算上限与检查清单；候选固定 `status=candidate`/`synthetic=true`，逐文件长度/摘要、diff ≤200k 字符与权限增删）、`domain/improvement.ts`（请求范围自洽；候选按 `request_mismatch`→`baseline_mismatch`→`duplicate_file`→`forbidden_file`→`file_not_allowed`→`permission_escalation`→`dependency_requires_review`→`budget_exhausted` 固定顺序拒绝；审批/激活/秘密/宿主能力不可自授，新依赖转人工）与 `ImprovementCandidateService`（内存登记，拒绝零保存，重复 id/revision 不覆盖；列表只返回计数与摘要，不含 diff/路径/内容）。不读取文件、不应用 diff、不构建/测试、不评估、不批准、不激活；无表/迁移，schema 仍 30；重启即失。新增 2 文件/9 项测试与 `npm run later:improvement`（接受 1、`permission_escalation` 拒绝 1、`file_reads=0 builds=0 tests_run=0 evaluations=0 activations=0`）；全量 148 文件/1418 通过+1 跳过（1419），typecheck/build 通过。仍待：持久化工件库、固定评估器与证据、审批/激活/回退、预算取消与手机查看。2026-11-16 切片 2：固定评估清单与宿主声明证据。新增 `contracts/improvementEvaluation.ts`（六类必需检查 `functional`/`error_timeout`/`duplicate_restart`/`permission_drift`/`egress_canary`/`capacity`，默认清单 `synthetic-baseline-v1@1`；证据绑定 candidate/candidate_digest/checklist/version/toolchain/fixture，逐检查结果，不含 stdout）与 `domain/improvementEvaluation.ts`（候选工件摘要；清单唯一/六类覆盖；证据按 candidate→checklist→duplicate→unknown→missing→failed→skipped 固定顺序校验）。`ImprovementCandidateService.recordEvaluation` 只接受完全匹配且全部通过的证据，同一候选/证据 id 重复 `precondition_failed`；列表增加 `evaluation_status` 与 `ready_for_review`/`not_evaluated` 计数。通过只到审查，不批准/激活；不执行测试、不读报告正文；内存态重启即失；无表/迁移，schema 仍 30。新增 2 文件/7 项测试；全量 150 文件/1425 通过+1 跳过（1426），typecheck/build 通过。仍待：持久化、真实隔离评估、审批/激活/回退与手机查看。2026-11-16 切片 3：本地候选审查包与页面。新增 `improvementCandidateRefSchema`/`ImprovementCandidateDetail` 与 `ImprovementCandidateService.review`（完整 synthetic diff、文件清单、权限/依赖、证据状态与逐检查结果，不含 stdout）；`WorkbenchService` 新增可选 `improvementCandidates` 与 `getImprovementCandidatePage`，锁定时只渲染锁定页，未装配/未知候选 `precondition_failed`；页面转义全部文本、`<pre>` 展示 diff，无表单/脚本/外部资源，不提供批准/激活/执行入口。无表/迁移，schema 仍 30；候选/证据仍只存内存。新增 1 文件/4 项测试（另补 1 项审查包用例）；全量 151 文件/1429 通过+1 跳过（1430），typecheck/build 通过。仍待：持久化、真实隔离评估、审批/激活/回退与手机查看。2026-11-16 切片 4：工作区持久化。schema v31 新增 `improvement_workspaces(request_id, record_json, updated_at)`，旧行不回填；`find/saveImprovementWorkspace` 单事务 upsert，工作区上限 16 MiB；服务构造加载并重新校验请求/候选/证据，请求漂移 `precondition_failed`、损坏/重复 `internal_error`；登记与证据采用 copy-on-write，保存成功后才替换内存；候选上限 64。重启保留候选、证据、ready_for_review 与审查包；不批准/激活/执行。迁移/回退用例更新到 v31，新增重启加载与请求漂移测试；全量 151 文件/1430 通过+1 跳过（1431），typecheck/build 通过。仍待：真实隔离评估、审批/激活/回退、手机查看与清理策略。2026-11-16 切片 5：本地拒绝决定。新增 `improvementDecisionInputSchema`/`ImprovementDecision` 与固定原因；`rejectCandidate` 只接受已验证本机 actor，要求候选摘要匹配、已有通过证据且尚无决定，写 `decisions` 并持久化；同一候选只能拒绝一次，未评估/漂移/重复 `precondition_failed`。列表新增 `decision_status`/`rejected` 计数，审查包/页面增加决定；不批准/激活/执行/删除工件。旧 v31 工作区缺 `decisions` 按空加载，schema 仍 31。新增 1 项测试；全量 151 文件/1431 通过+1 跳过（1432），typecheck/build 通过。仍待：批准/激活、真实隔离评估与手机决定。2026-11-16 切片 6：手机只读候选查看。新增 `/mobile/improvement`、`/{candidate_id}` 与 `/{candidate_id}/page` 三个 GET 路由，要求会话并复查设备 active，按设备构造 actor；服务新增 `listForDevice`/`reviewForDevice`。列表只含摘要，详情/页可含完整 synthetic diff；页面转义、无表单/脚本，不提供批准/决定/激活。无会话 401、非法路径 404、未知/未装配 `precondition_failed`；无表/迁移，schema 仍 31。新增 1 文件/3 项测试；全量 152 文件/1434 通过+1 跳过（1435），typecheck/build 通过。仍待：手机决定/批准、真实隔离评估与激活。2026-11-16 切片 7：手机拒绝候选 JSON 入口。新增 `POST /mobile/improvement/{candidate_id}/reject`，要求会话、设备 active、同源 Origin 与 CSRF；URL id 覆盖 body；`rejectForDevice` 只接受 paired actor，写负向决定并持久化。未知/漂移/未评估/重复 `precondition_failed`，无会话 401、非法路径 404、缺 CSRF 403；页面含“退回候选”按钮（CSRF + 同源脚本，固定 `manual_reject`），无批准/激活/执行入口。无表/迁移，schema 仍 31。新增 1 项测试；全量 152 文件/1435 通过+1 跳过（1436），typecheck/build 通过。仍待：手机批准/激活、真实隔离评估。2026-11-16 切片 8：手机候选列表页。新增 `GET /mobile/improvement/page`，只显示候选 id/revision/评估与决定状态、计数与通道/出口，提供详情页与首页链接；不含 diff、路径、批准或退回按钮，无表单/脚本。要求会话并复查设备 active，未装配 `precondition_failed`，无会话 401；无表/迁移，schema 仍 31。扩展 1 项测试断言列表页可打开且不泄露 diff；定向 1 文件/4 项通过，typecheck/build 通过。仍待：手机批准/激活、真实隔离评估与 UI 端到端验收。2026-11-16 切片 9：候选重做关联。候选新增可选 `supersedes_candidate_id`，只能指向同一请求内已拒绝旧候选；登记要求旧候选存在、已拒绝且尚无重做版本，自引用按 `request_mismatch` 拒绝。旧候选不被改写/删除/复活，证据不继承；新候选独立校验与评估，工件摘要绑定该字段。工作台与手机页面显示“重做自 …”。无表/迁移，schema 仍 31。新增 1 项测试；定向 5 文件/23 项、全量 152 文件/1436 通过+1 跳过（1437），typecheck/build 通过。仍待：审批/激活、真实隔离评估与手机端重做入口。2026-11-17 切片 10（LATER-02 切片 1）：隔离边界证据登记。新增 `contracts/improvementIsolation.ts` 与 `domain/improvementIsolation.ts`：四类边界 `filesystem`/`network`/`credentials`/`process` 必须齐全且每类 `verified_isolated`，网络/凭据/文件系统/进程须给出实际拒绝项；载体名称仅作描述，`name_is_proof` 恒为 false。`recordIsolation` 要求本机 actor、候选/工件摘要匹配、每候选一份，重复 `precondition_failed`；列表新增 `isolation_status`，审查包/工作台/手机页显示 Isolation 分区。工作区 `isolation` 可选默认空，schema 仍 31；不执行测试、不启动进程/虚拟机、不探测网络，不批准/激活。新增 2 文件/8 项测试与演示 `isolation` 行；全量 154 文件/1444 通过+1 跳过（1445），typecheck/build 通过。仍待：真实隔离执行、审批/激活与手机端登记入口。2026-11-17 切片 2：审查就绪门。新增 `domain/improvementReview.ts`：评估通过、隔离已记录且未被拒绝才就绪，阻断项固定顺序 `not_evaluated`→`isolation_not_recorded`→`rejected`，固定 `grants=none`。列表新增 `review_ready`/`review_blockers` 与计数，审查包/工作台/手机页显示 Review 分区。只读汇总，不执行检查、不批准/激活；无表/迁移，schema 仍 31。新增 1 文件/3 项测试；定向 5 文件/21 项、全量 154 文件/1447 通过+1 跳过（1448），typecheck/build 通过。仍待：批准/激活、真实隔离执行与手机端登记。2026-11-18 切片：正向审查批准。§9.1 的 `ReviewDecision` 一直只实现 `rejected`，激活侧 `approval_digest` 无对象可绑。新增 `approveCandidate`/`approveForDevice`：前提为已评估 + 已记录隔离 + 无既有决定 + 请求未停止；`improvementApprovalDigest` 绑定候选工件、评估证据与隔离证据，任一漂移都改变摘要；批准签发 1 小时期限与一次性 nonce 引用（只存 private 对象引用）。`ImprovementDecision` 改为 `rejected | approved` 判别形态，持久 schema 用交叉 refine 拒绝形态混杂；加载期重算摘要，被篡改的批准 `internal_error`。列表/保留视图新增 `approved` 计数与保留状态，审查就绪门新增 `approved` 阻断项。手机新增 `POST /mobile/improvement/{id}/approve`（已配对会话 + 同源 Origin + CSRF），页面同时提供退回与批准并注明都不激活/部署。回执固定 `grants="review_only"`、`activation="not_run"`。仍不读文件、不应用 diff、不构建/测试、不激活、不部署；无表/迁移，schema 仍 36。新增 `improvementApproval.test.ts` 4 项、`mobileImprovementHttp.test.ts` 1 项；全量 180 文件/1703 通过+1 跳过（1704）。仍待：真实激活/部署、真实隔离执行。2026-11-18 收尾 2：过期批准可退回并清理旧 nonce。第 182 项让过期批准回到“无决定”，界面渲染退回入口，但 `rejectCandidate` 仍按 `decisions.has` 拒绝，入口必败；同时旧批准 nonce 无人引用。现在退回改用 `effectiveDecision`，重新批准与退回都在单事务内“删旧 nonce → 写新决定 → 保存工作区”，失败整体回滚。`improvementApproval.test.ts` 增至 8 项；全量 180 文件/1711 通过+1 跳过（1712）。无表/迁移，schema 仍 36。2026-11-18 收尾：批准期限生效。此前 1 小时期限只是字段，过期后既不被识别又会永久阻止重新审查。新增 `improvementApprovalExpired`（`now >= expires_at` 或期限不可解析即失效）与 `effectiveDecision`：拒绝永久有效，批准只在期限内有效；过期批准保留为历史但不计入列表/保留状态、审查包投影与再次批准前置判断。过期后候选回到 `awaiting_review`（`review_ready=true`）并可重新批准；重启后仍按期限判断；拒绝不随期限失效。演示新增 `approval-expired`/`approval-renewed`；`improvementApproval.test.ts` 增至 6 项；全量 180 文件/1705 通过+1 跳过（1706）。无表/迁移，schema 仍 36。）2026-11-17 收尾切片：预算状态与请求停止。新增 `IMPROVEMENT_STOP_REASONS`、`improvementStopSchema`、`ImprovementBudgetStatus` 与 `stopRequest`/`budget`：停止只写事实并保留候选/证据/决定，重复 `already_stopped`；停止后 `register` 返回 `budget_exhausted`、`recordEvaluation` 抛 `precondition_failed`；预算按基线漂移→轮数→token→时长固定顺序给出 `stop_reason`，未用尽为 `open`。工作区 `stop` 可选默认未停止，列表 `stopped`、摘要 `stopped_reason`、审查页与手机列表显示原因。无表/迁移，schema 仍 34；新增 4 项测试与演示 `budget`/`stopped`/`stopped-blocked`；全量 165 文件/1535 通过+1 跳过（1536），typecheck/build 通过。仍待：真实预算计量、自动停止与后台调度。2026-11-17 收尾切片：请求与评估清单绑定。`ImprovementCandidateService` 构造期要求请求声明的 `checklist_id` 与注入清单一致，不一致 `invalid_request`，避免宿主换清单后按另一份清单判定同一请求；默认清单与证据校验顺序不变，演示与测试请求改用 `synthetic-baseline-v1`。无表/迁移，schema 仍 34；新增 1 项测试；全量 165 文件/1536 通过+1 跳过（1537），typecheck/build 通过。仍待：清单版本升级策略与真实评估执行。2026-11-17 首轮任务切片 1：A 级声明式字段映射。新增 `contracts/declarativeMapping.ts`（来源/目标字段白名单、`identity`/`trim`/`iso_date`、严格来源记录、固定 `channel=synthetic`/`model_egress=none`）、`domain/declarativeMapping.ts`（`mapping_mismatch`→`source_digest_mismatch`→`missing_source_field`→`control_characters`→`missing_timezone`→`invalid_datetime`→`duplicate_draft` 固定顺序；`iso_date` 要求显式时区；含控制字符即拒绝）与 `DeclarativeMappingService`（`apply`/`list`/`get`）。结果固定 `business_writes=none`、`execution=not_run`：不创建 Commitment、不调用连接器、不联网、不读正文。新增 2 文件/10 项测试与 `npm run s1:declarative`（`duplicate_draft`、`missing_timezone`、`control_characters`、effects 全 0）。2026-11-17 首轮任务切片 2：合成第二课程平台适配器候选。新增 `contracts/courseReadAdapterCandidate.ts`（`course.read.v1` 五类只读方法、十类假响应证据、六类禁止能力）、`domain/courseReadAdapterCandidate.ts`（`duplicate_method`→`duplicate_evidence`→`method_not_in_protocol`→`capability_forbidden`→`method_missing`→`evidence_missing` 固定顺序）与 `CourseReadAdapterCandidateService`（`register`/`list`/`get`，上限 32）。登记固定 `runtime=not_registered`、`grants=none`、`execution=not_run`：不生成代码、不构建、不运行、不注册连接器、不联网；摘要不含 diff 或假响应内容。新增 2 文件/8 项测试与 `npm run s1:course-adapter`（`method_missing`、`capability_forbidden`、effects 全 0）；全量 175 文件/1595 通过+1 跳过（1596），typecheck/build 通过。仍待：真实第二平台接入与隔离验收。2026-11-17 首轮任务切片 3：本机只读审查页。`WorkbenchService` 新增可选 `declarativeMappings`/`courseReadCandidates` 与 `listDeclarativeMappings`/`getDeclarativeMappingPage`、`listCourseReadCandidates`/`getCourseReadCandidatePage`：未装配空视图、锁定页不含标识；映射页只显示目标字段与计数（不含字段值/草稿内容），候选页只显示协议覆盖与 `runtime=not_registered`（不含 diff/假响应）；两页无表单/脚本，不提供业务写、注册或运行入口，手机端不开放。无表/迁移，schema 仍 34；新增 4 项测试；全量 175 文件/1599 通过+1 跳过（1600），typecheck/build 通过。仍待：真实第二平台接入与隔离验收。2026-11-17 S1 切片 4：工作区补丁应用日志与恢复/回退判定。新增 `contracts/workspacePatch.ts`（批次 `prepared`/`applying`/`applied`/`interrupted`/`recovery_required`、逐文件 `pending`/`applied`、严格批次绑定批准/策略/基线摘要）、`domain/workspacePatch.ts`（`assessWorkspaceRecovery` 三态判定 `not_applied`/`applied`/`modified`，`reapply=not_run`；`assessWorkspaceRollback` 只还原仍为 after 的文件，发现修改即 `rollback_blocked`，`git_operations=none`）与 `WorkspacePatchService`（`stageFile`/`recovery`/`rollback`/`list`/`get`）。不替换文件、不写字节、不操作 git 索引。无表/迁移，schema 仍 34；新增 2 文件/9 项测试与 `npm run s1:workspace-patch`（`stage_regression`、`modified=1`、`rollback_blocked`、effects 全 0）；全量 177 文件/1608 通过+1 跳过（1609），typecheck/build 通过。仍待：真实应用与回退（须点名工作区与批次）。2026-11-17 S1 切片 5：工作区补丁应用前预检。新增 `workspacePatchPreflightInputSchema` 与 `WORKSPACE_PREFLIGHT_REASONS`、`domain/workspacePatch.ts` 的 `preflightWorkspacePatch`（批次 `prepared`→基线→批准→策略→逐文件字节固定顺序；任一冲突 `external_edit` 并列出文件，整批零写入）、`WorkspacePatchService.preflight`。结论固定 `writes=none`、`grants=none`、`real_execution=not_run`，通过也只表示可以尝试替换，不写字节、不改阶段。无表/迁移，schema 仍 34；新增 4 项测试与演示 `preflight`/`preflight-ready`（`preflight_writes=0`）；全量 177 文件/1612 通过+1 跳过（1613），typecheck/build 通过。仍待：真实替换（须点名工作区与批次）。2026-11-17 S1 切片 6：工作区补丁日志持久化。schema 由 34 升至 **35**，新增 `workspace_patch_batches`；`DomainTransaction` 新增 `listWorkspacePatches`/`saveWorkspacePatch`；`WorkspacePatchService` 构造期写入缺失批次并以日志为准加载（结构无效/重复 `internal_error`），阶段推进保存成功后才替换内存，单批次 256 KiB 上限。重启后保留逐文件阶段与批次状态，已完成文件仍拒绝回退；只存路径/前后摘要/阶段。迁移/回退用例同步 v35；新增 2 项测试；全量 177 文件/1614 通过+1 跳过（1615），typecheck/build 通过。仍待：真实替换（须点名工作区与批次）。2026-11-17 S1 切片 7：补丁日志本机只读页。`WorkbenchService` 新增可选 `workspacePatches` 与 `listWorkspacePatches`/`getWorkspacePatchPage`/`getWorkspacePatchDetailPage`：未装配空视图、锁定页不含批次、详情未装配或未知批次 `precondition_failed`；列表只显示批次/状态/文件计数/`grants`，详情只显示状态、计数与回退结论，不含路径清单、摘要或内容，无表单/脚本，不提供预检/替换/恢复/回退入口；手机端不开放。无表/迁移，schema 仍 35；新增 3 项测试；全量 177 文件/1617 通过+1 跳过（1618），typecheck/build 通过。仍待：真实替换（须点名工作区与批次）。2026-11-17 收尾切片：候选登记受轮数预算约束。`register` 在重复检查后、容量检查前新增轮数门：已登记候选数达到 `budget.max_rounds` 即返回 `budget_exhausted` 且零写入、不递增 revision（顺序 停止→重复→轮数→容量）；此前 `max_rounds` 只在只读 `budget` 视图使用。无表/迁移，schema 仍 35；新增 1 项测试；全量 177 文件/1619 通过+1 跳过（1620），typecheck/build 通过。仍待：真实预算计量与自动停止。2026-11-17 S1 切片 8：补丁批次中断登记与阶段门。新增 `WORKSPACE_INTERRUPT_REASONS`、`workspacePatchInterruptInputSchema` 与 `WorkspaceInterruptResult`；`interrupt` 只改状态（`external_edit`/`write_failed` → `recovery_required`，其余 → `interrupted`），重复中断与未知批次拒绝；`stageFile` 新增阶段门：`prepared` 首次推进进入 `applying`，`applied` → `batch_not_applying`，中断态 → `batch_already_interrupted`。状态持久化并在重启后保留；不恢复、不回退、不重放。无表/迁移，schema 仍 35；新增 4 项测试与演示 `interrupt`/`interrupt-blocked`；全量 177 文件/1625 通过+1 跳过（1626），typecheck/build 通过。仍待：真实替换与恢复执行（须点名工作区与批次）。2026-11-17 S1 切片 9：补丁批次恢复处置登记。新增 `WORKSPACE_RESOLUTION_ACTIONS`、`workspacePatchResolutionInputSchema` 与 `WorkspaceResolutionResult`；`resolve` 只登记 `abandon`/`require_reapproval`/`manual_review`，未中断 `batch_not_interrupted`、未知 `unknown_batch`；原批准或策略已变化且动作非 `abandon` 时 `reapproval_required`，不自动批准、不重放补丁。无表/迁移，schema 仍 35；新增 3 项测试与演示 `resolve`/`resolve-stale`；全量 177 文件/1628 通过+1 跳过（1629），typecheck/build 通过。2026-11-17 S1 切片 10：补丁批次回退结论登记。批次记录新增可选 `rollback`（状态/可还原计数/保留计数/时间），校验计数之和等于文件数、`rolled_back` 零保留、`rollback_blocked` 至少一个保留；`rollback` 在判定后写入日志，重复 `already_rolled_back`，从未写入 `nothing_applied`；视图与详情页显示回退状态与计数。结论持久、重启后仍拒绝重复回退；不替换文件、不操作 git、不撤回远端效果。无表/迁移，schema 仍 35；新增 5 项测试与演示 `rollback-again`/`rollback-view`；全量 177 文件/1633 通过+1 跳过（1634），typecheck/build 通过。2026-11-17 S1 切片 11：补丁批次处置结论持久化。修正切片 9 的两处不符：`resolve` 现在写入批次可选 `resolution`（动作/是否需重批/时间），同一批次重复处置 `already_resolved`；批准或策略摘要不一致只派生 `reapproval_required=true` 而不再拒绝登记，`abandon` 恒为 `false`；视图与详情页显示处置与是否需要重新批准。结论重启后保留；不重放补丁、不写文件、不改写原批准或策略。无表/迁移，schema 仍 35；新增 1 项测试（改写 2 项）与演示 `resolve-again`/`resolve-view`/`resolve-stale`；全量 177 文件/1634 通过+1 跳过（1635），typecheck/build 通过。2026-11-17 S1 切片 12：补丁批次回退后的阶段与预检门。修正切片 10 的漏洞：登记回退结论后批次状态不变，`stageFile` 仍能推进，等于回退后重新应用。`stageFile` 在状态门之前先查回退结论并返回早已定义的 `already_rolled_back`；预检新增同顺序检查，批次仍 `prepared` 但已回退（崩溃窗口）也阻断且零写入。构造期 `persistAll` 改为显式解析，已存日志非 JSON 时 `internal_error`，不按空日志覆盖。无表/迁移，schema 仍 35；新增 2 项测试与演示 `stage-after-rollback`；全量 177 文件/1636 通过+1 跳过（1637），typecheck/build 通过。2026-11-17 S1 切片 13：补丁批次准备登记。§6.3 第 1 点要求先持久化本批意图、写入失败则目标工作区零写入；此前批次只能由构造参数种入，宿主须自拼 JSON 绕过校验与上限。新增 `prepare`：只登记路径、存在性与前后摘要，成功进入 `prepared` 且 `writes=none`；重复 `batch_exists`、超 64 批 `capacity_exceeded`；保存失败抛出且不进入内存，调用方不得开始替换。不接收字节、不写暂存区、不替换文件；准备后仍须显式 `stageFile`。无表/迁移，schema 仍 35；新增 3 项测试与演示 `prepare`/`prepare-again`；全量 177 文件/1639 通过+1 跳过（1640），typecheck/build 通过。2026-11-17 S1 切片 14：阶段推进绑定提交后字节。§6.3 第 2 点要求提交前复核当前字节；此前 `stageFile` 只收批次与路径，任何调用方都能在未替换时标记 `applied`。阶段输入新增必需 `observed_digest`，等于本批 `after_digest` 才推进，否则新增原因 `stage_digest_mismatch` 且零写入；缺字段按严格 schema `invalid_request`。服务不读文件，摘要由宿主观察。无表/迁移，schema 仍 35；新增 1 项测试与演示 `stage-mismatch`；全量 177 文件/1640 通过+1 跳过（1641），typecheck/build 通过。2026-11-17 S1 切片 15：声明式映射必须覆盖全部目标字段。此前 `declarativeMappingSchema` 只校验目标不重复，缺 `title`/`course_id`/`due_at` 的映射仍可登记，每次 `apply` 必然失败且被误报成 `missing_source_field`。新增 `target_missing`，构造期 `invalid_request`；运行期分支改为只拦截绕过 schema 的手工映射。仍只做白名单归一、不联网、不写业务表。无表/迁移，schema 仍 35；新增 1 项测试与演示 `incomplete-mapping`；全量 177 文件/1644 通过+1 跳过（1645），typecheck/build 通过。2026-11-17 S1 切片 16：课程适配器候选的能力白名单与只读能力要求。此前 `capabilities` 只对照禁止清单，未列出的能力（如 `email.send`）会原样通过，且不声明 `course.read` 也算合格。新增 `COURSE_READ_ALLOWED_CAPABILITIES` 与 `capability_not_allowed`/`read_capability_missing`，顺序为 禁止能力 → 白名单 → 缺只读能力。仍只登记声明，不生成代码、不构建、不运行、不联网。无表/迁移，schema 仍 35；新增 1 项测试与演示 `unlisted-blocked`/`read-missing-blocked`；全量 177 文件/1645 通过+1 跳过（1646），typecheck/build 通过。2026-11-17 LATER-01 切片 11：候选 diff 只能触碰声明文件。此前 `diff` 只校验长度与控制字符，从不与 `files` 对照，可以改动未声明文件，审查包与批准清单因此不一致。新增 `diffFilePaths` 与 `diff_path_invalid`/`diff_file_not_declared`，diff 头部路径必须落在声明清单内，`/dev/null` 允许表达新增与删除。仍不执行 diff、不读文件。无表/迁移，schema 仍 35；新增 1 项测试与演示 `diff-undeclared`（8 个测试文件 diff fixture 改用真实路径）；全量 177 文件/1646 通过+1 跳过（1647），typecheck/build 通过。2026-11-17 S1 切片 17：恢复判定只对中断批次生效。`assessWorkspaceRecovery` 此前不检查批次状态，对 `prepared`/`applying`/`applied` 也逐文件判定并返回 `interrupted`，把正常批次伪造成中断待恢复。新增 `not_interrupted`（空清单、全零计数），只有中断态才判定。仍只读日志与观察。无表/迁移，schema 仍 35；新增 1 项测试与演示 `recovery-not-interrupted`；全量 177 文件/1648 通过+1 跳过（1649），typecheck/build 通过。2026-11-17 LATER-01 切片 12：停止后隔离证据同样拒绝。`recordIsolation` 此前没有停止门，请求停止后仍可登记隔离证据，而它是审查就绪门的前提之一。现在与 `recordEvaluation` 一致，规则校验后、重复检查前返回 `precondition_failed` 且零写入。仍不执行测试、不启动进程。无表/迁移，schema 仍 35；扩展 1 项测试与演示 `isolation-after-stop`；全量 177 文件/1650 通过+1 跳过（1651），typecheck/build 通过。2026-11-17 S1 切片 18：已完成批次不能标成中断。`interrupt` 此前只拒绝已中断批次，`applied` 批次仍可被标成中断，把正常完成伪造成待恢复。新增 `batch_already_applied`（顺序 未知 → 已中断 → 已完成），状态与阶段不变。仍只改状态，不恢复、不回退。无表/迁移，schema 仍 35；新增 1 项测试与演示 `interrupt-applied-blocked`；全量 177 文件/1651 通过+1 跳过（1652），typecheck/build 通过。2026-11-17 LATER-03 切片 13：意图标识在全部槽位内唯一。加载期与 `settle` 都按全局唯一处理，但写入期只查当前槽位，跨槽位复用标识会写入成功而重启失败。新增 `intentExists` 并由 `activate`/`rollback` 使用。仍只登记意图与切换快照。无表/迁移，schema 仍 35；新增 1 项测试与演示 `intent-cross-slot`；全量 177 文件/1652 通过+1 跳过（1653），typecheck/build 通过。2026-11-17 LATER-04 切片 3：B 级验收记录在加载期重跑域校验。加载期只比对 target，不重跑验收规则，篡改行可绕过七类边界与权限检查直接 `ready=true`，而这是 B 级激活的唯一解锁条件。现在加载即 `validateExtensionAcceptance`，不通过 `internal_error`。仍不构建、不运行、不启动进程。无表/迁移，schema 仍 35；新增 1 项测试与演示 `tamper-blocked`；全量 177 文件/1653 通过+1 跳过（1654），typecheck/build 通过。2026-11-17 LATER-04 切片 4：C 级审查记录在加载期重跑决定自洽校验。加载期只比对摘要，被篡改记录可同时是“批准”与“拒绝原因”。现在与 `decide` 使用同一函数，不通过 `internal_error`。仍不构建、不部署、不启用。无表/迁移，schema 仍 35；新增 1 项测试与演示 `tamper-blocked`；全量 177 文件/1654 通过+1 跳过（1655），typecheck/build 通过。2026-11-17 LATER-01 切片 13：加载期校验候选重做链。重做关联只在登记时校验，加载期只查自引用，篡改记录可指向未拒绝候选或形成多份重做。加载期新增目标存在、至多一份重做、旧候选已拒绝三项检查，不通过 `internal_error`。仍不读文件、不应用 diff。无表/迁移，schema 仍 35；新增 1 项测试；全量 177 文件/1655 通过+1 跳过（1656），typecheck/build 通过。2026-11-17 S1 切片 19：回退区分“从未应用”与“用户修改”。此前仍为 before 的文件也被计入 `keep_modified`，干净回退被报成 `rollback_blocked`。新增 `not_applied` 清单与计数，只有第三种内容才阻断，计数校验改为三类求和。仍只读日志与观察。无表/迁移，schema 仍 35；新增 1 项测试与演示输出；全量 177 文件/1656 通过+1 跳过（1657），typecheck/build 通过。2026-11-17 S1 切片 20：回退视图补齐未应用计数。切片 19 拆出三类结论，但只读入口只投影可还原与保留。视图新增 `rollback_not_applied`，详情页显示“未应用 N”，仍不含路径或内容。无表/迁移，schema 仍 35；扩展 1 项断言；全量 177 文件/1656 通过+1 跳过（1657），typecheck/build 通过。2026-11-17 LATER-05 切片 9：修改远端草稿同样要求远端已确认。`update` 与 `delete` 都作用于已有远端草稿，但只有删除要求 `confirmed`，修改可在 `declared` 下通过。新增 `update_requires_confirmation`，与删除同级；`confirmed` 下仍允许。仍只校验声明与摘要。无表/迁移，schema 仍 35；新增 1 项测试与演示 `update-blocked`；全量 177 文件/1657 通过+1 跳过（1658），typecheck/build 通过。2026-11-17 LATER-04 切片 5：验收就绪视图分开报告缺项与等级不足。此前只要有待验收边界就同时报 `area_missing` 与 `level_insufficient`，七类都声明但一类等级不足时会误报缺项。现在分别判定，顺序不变；`ready` 语义不变。仍不构建、不运行。无表/迁移，schema 仍 35；新增 1 项测试与演示 `blockers-split`；全量 177 文件/1658 通过+1 跳过（1659），typecheck/build 通过。2026-11-17 S1 切片 21：已回退批次不能再标成中断。回退只写结论不改状态，`interrupt` 又不看结论，已回退的 `prepared` 批次可被再标成中断。现在返回 `already_rolled_back`，顺序 未知 → 已中断 → 已完成 → 已回退。仍只改状态。无表/迁移，schema 仍 35；新增 1 项测试与演示 `interrupt-after-rollback`；全量 177 文件/1659 通过+1 跳过（1660），typecheck/build 通过。2026-11-17 S1 切片 22：观察清单拒绝重复路径。三处判定把观察装进 `Map`，重复路径后者静默覆盖，同一文件报 before 与 after 会按顺序得出相反结论。新增 `workspacePatchObservationsSchema`（路径唯一、上限 64），恢复/回退/预检统一使用。仍只比较宿主报告的摘要。无表/迁移，schema 仍 35；新增 1 项测试与演示 `observation-duplicate`；全量 177 文件/1660 通过+1 跳过（1661），typecheck/build 通过。2026-11-17 S1 切片 23：回退结论与处置结论互斥。两条终态此前互不感知，已回退的批次仍可登记处置结论。`resolve` 新增 `already_rolled_back`（状态门之前，顺序 未知 → 已回退 → 未中断 → 已处置），崩溃窗口内也报同一原因。仍只登记结论。无表/迁移，schema 仍 35；新增 1 项测试与演示 `resolve-after-rollback`；全量 177 文件/1661 通过+1 跳过（1662），typecheck/build 通过。2026-11-17 LATER-03 切片 14：快照 generation 必须与意图历史自洽。加载期未校验快照是否由某次切换产生，篡改值会让结算与回退以不存在的版本为基准。现在 `generation ≥ 1` 必须有对应意图的 `target_generation`，否则 `internal_error`；初始态仍合法。仍不安装工件、不启动实例。无表/迁移，schema 仍 35；新增 1 项测试与演示 `snapshot-drift-blocked`；全量 177 文件/1662 通过+1 跳过（1663），typecheck/build 通过。仍待：真实替换与恢复执行（须点名工作区与批次）。2026-11-18 LATER-01 切片：审查批准绑定授权效果。§9.1 要求审查决定带“具体 effect”，此前授权范围只写在回执里。批准决定现在自身记录 `effect="review_only"`（仅允许按同一摘要复核一次版本切换），持久 schema 允许缺省但拒绝决定不得携带；`isApprovalCurrent` 与 `consumeApproval` 按记录判定，缺字段旧记录仍可加载为“已批准历史”但不能授权切换或消费（失败关闭，须重新审查）。审查包透出该字段。无表/迁移，schema 仍 36；`improvementApproval.test.ts` 增至 10 项；全量 180 文件/1714 通过+1 跳过（1715），typecheck/build 通过。仍待：真实激活/部署与真实隔离执行。2026-11-18 LATER-03 切片 15：扩展槽位加载期校验意图历史逐级衔接与快照绑定（§10.116）。首条 `expected_generation` 必须为 0、相邻记录首尾相接、最后一条的工件与批准摘要必须等于快照、已结算阶段必须带 `settled_at`，否则 `internal_error`；不比对宿主当前登记目标，宿主升级批准后旧历史照常加载。仍不安装工件、不启动实例、不结算、不改写历史。无表/迁移，schema 仍 36；`extensionActivation.test.ts` 增至 42 项；全量 180 文件/1717 通过+1 跳过（1718），typecheck/build 通过。仍待：真实替换与恢复执行（须点名工作区与批次）。2026-11-18 LATER-01 切片：重做只接受已拒绝候选（§10.117）。登记与加载都要求被替代候选的决定为 `rejected`；有效批准与过期批准不再构成重做依据（过期后须先明确退回），伪造重做链加载期 `internal_error`。不改写旧工件、不删除决定、不自动退回。无表/迁移，schema 仍 36；`improvementCandidateService.test.ts` 增至 22 项；全量 180 文件/1719 通过+1 跳过（1720），typecheck/build 通过。2026-11-18 LATER-01/02 切片：失败评估证据可登记并阻断批准（§10.118）。域层拆出结构校验与结果汇总；失败/跳过证据照样登记（`outcome:"failed"` 与计数），候选进入 `failed` 状态，列表/保留新增 `failed` 计数且不再混入 `not_evaluated`，审查阻断项新增 `evaluation_failed`。批准入口与加载期都要求证据全部通过（伪造批准加载期 `internal_error`）；失败候选仍可退回与重做。工作台/手机显示失败计数，手机隐藏批准按钮。不执行测试、不读报告正文；无表/迁移，schema 仍 36；新增 4 项用例并改写 1 项；全量 180 文件/1723 通过+1 跳过（1724），typecheck/build 通过。仍待：真实隔离评估执行。2026-11-18 S1 切片 24：补丁批次加载期校验状态与阶段自洽（§10.119）。新增 `isWorkspacePatchConsistent`：`prepared` 全 pending、`applying` 部分应用、`applied` 全应用、中断态不得全应用，处置结论仅限中断态；构造期 `invalid_request`、加载期 `internal_error`。崩溃窗口里“日志仍 prepared 但已登记回退结论”保持合法。仍只登记结论，不替换文件、不操作 git。无表/迁移，schema 仍 36；`workspacePatch.test.ts` 增至 40 项；全量 180 文件/1726 通过+1 跳过（1727），typecheck/build 通过。仍待：真实替换与恢复执行（须点名工作区与批次）。2026-11-18 LATER-03 切片 16：在途任务固定绑定实际切换工件（§10.120）。加载期要求每份固定记录的 generation 对应一条激活/回退意图，工件标识与摘要与该意图一致，否则 `internal_error`；正常 pin→release→pin 历史仍可加载。只读校验，不安装工件、不启动实例。无表/迁移，schema 仍 36；`extensionActivation.test.ts` 增至 43 项；全量 180 文件/1727 通过+1 跳过（1728），typecheck/build 通过。2026-11-18 LATER-01 切片：审查包页面显示授权效果（§10.121）。工作台与手机批准态新增“授权效果 review_only”，旧记录缺字段显示“未声明（旧记录，不可用于激活）”；手机批准后详情页可直接核对。只读展示，不新增批准/激活入口。无表/迁移，schema 仍 36；`workbenchImprovement.test.ts` 增至 5 项、`mobileImprovementHttp.test.ts` 增至 6 项；全量 180 文件/1728 通过+1 跳过（1729），typecheck/build 通过。**
  - [x] **LATER-01 健康事件自动改进提案（L0）。** 宿主动态周期把当前失败按来源、状态和稳定错误码聚合成有界提案，只保留类别、错误码、次数与时间；持续故障跨 tick/重启只生成一条，恢复后收起，同类再次出现生成新 revision。尊重策略暂停、静默时段、每日预算、单周期和总开放队列上限，结果进入既有手机提案审阅，不修改代码、配置或权限。schema **69**。5 个相关文件 70 项定向回归通过，真实平台健康事件留统一验收。见[接口契约](DATA_AND_API_CONTRACTS.md#health-improvement-proposals)与[设计记录](MOBILE_AND_SELF_IMPROVEMENT.md#later-01-health-proposals)。
- [ ] **LATER-02 / S1-b：隔离评估。** 固定工具链与测试清单，保存工件和实际 OS/网络边界证据；失败停在候选，不把 worker/VM 名称当作隔离证明。**（2026-11-17 切片 1：隔离边界证据登记。新增 `contracts/improvementIsolation.ts` 严格证据（四类边界、证据等级、载体、拒绝项）与 `domain/improvementIsolation.ts`（工件摘要绑定；按 candidate→artifact→duplicate→missing→level→denial 固定顺序校验；`declared`/`measured` 不足，网络需 `connect`、凭据需 `read`、文件系统需 `read`/`write`、进程需 `spawn` 的实测拒绝项）。`ImprovementCandidateService.recordIsolation` 只接受本机 actor 与一份证据，列表新增 `isolation_status`，审查包/工作台/手机页显示 Isolation；`name_is_proof=false`。不执行测试、不启动进程/虚拟机、不探测网络；工作区 `isolation` 可选默认空，schema 仍 31。新增 2 文件/8 项测试；全量 154 文件/1444 通过+1 跳过（1445），typecheck/build 通过。仍待：真实隔离执行（受控进程/VM 与 OS/网络实测）、审批/激活与手机端登记。）2026-11-17 收尾切片：证据绑定固定工具链。`improvementRequestSchema` 新增可选 `toolchain_digest`；新增拒绝原因 `toolchain_mismatch`；`evaluateImprovementEvidence` 增加期望工具链参数，请求未声明或与证据不一致即拒绝（顺序在 `checklist_mismatch` 之后、检查项之前），`recordEvaluation` 与加载复核都传入请求工具链，避免用另一工具链的通过证据判定候选。无表/迁移，schema 仍 35；新增 1 项用例，各请求 fixture 补 `toolchain_digest`；全量 177 文件/1618 通过+1 跳过（1619），typecheck/build 通过。2026-11-17 LATER-02 切片 4：隔离证据绑定固定工具链并识别冲突拒绝项。隔离证据一直有 `toolchain_digest` 却从不与请求比对，另一工具链的隔离结论也能登记；同一出口既允许又拒绝的冲突记录会被当成通过。新增 `toolchain_mismatch`（工件后、fixture 前）与 `denial_conflict`（缺拒绝项前），`recordIsolation` 与加载复核均传入请求工具链。仍不执行测试、不启动进程、不探测网络。无表/迁移，schema 仍 35；改写 1 项、新增 1 项测试与演示 `isolation-toolchain`；全量 177 文件/1647 通过+1 跳过（1648），typecheck/build 通过。仍待：真实工具链探测与构建环境固化。**
  - [x] **LATER-02 本机执行 A 级课程映射的固定评估（L0）。** 指定一份声明式 JSON 候选，实际运行七项合成检查并按候选文件摘要报告结果；有效但字段映错的候选明确失败。仍待代码候选的实际 OS 隔离评估与审查接线。见[实现与验证](PLATFORM_EVOLUTION.md#course-mapping-fixed-evaluation)。
  - [x] **课程映射检查写回候选审查（L0）。** 宿主按已登记文件摘要记录检查结果；列表、详情和批准入口共用同一就绪判断，重启后仍绑定原候选。缺失检查保持未评估，失败检查阻断批准。见[实现与验证](PLATFORM_EVOLUTION.md#course-mapping-fixed-evaluation)。
  - [x] **手机从常驻宿主查看已登记的合成改进候选（L0）。** 配置绑定一个工作区，已配对手机可查看原差异与最新评估结果。用临时库验证工作区范围、访问会话、最新结果和只读路由。36 项定向回归与类型检查通过，真实手机留联合验收。[设置](PERSONAL_AGENT_HOST.md#本机验收课程映射候选)。
  - [x] **本机一条命令登记合成映射并写回固定检查（L0）。** 读取点名的 JSON，以请求内的单一新增路径生成完整差异，按原字节摘要在同一事务保存候选和七项检查。已构建命令验证成功、同版重用、失败待审阅；类型检查、构建和定向回归 47 项通过。通用评估、隔离、审查和启用沿用独立流程。[命令与边界](PERSONAL_AGENT_HOST.md#本机验收课程映射候选)。
- [ ] **LATER-03 / S1-c：先开放 A 级扩展槽位激活。** 绑定工件与批准、CAS、版本固定、激活崩溃结算、重启恢复与精确回退；旧在途动作的只读核对保留。**（2026-11-17 切片 1：A 级扩展槽位激活契约与崩溃窗口结算。新增 `contracts/extensionActivation.ts`（宿主登记槽位目标 ≤16、严格意图、激活记录、槽位状态与只读视图）、`domain/extensionActivation.ts`（`slot_mismatch`→`level_not_allowed`→`artifact_mismatch`→`approval_mismatch`→`generation_conflict`→`already_current` 固定顺序；目标 generation 恒为旧值 +1；结算按快照与实例报告分 `not_switched`/`switched`/`active`/`superseded`/`manual_review`/`already_settled`）、`ExtensionActivationService`（同事务落 intent 并按 generation CAS 切换快照，冲突 `revision_conflict`；结算只改阶段）与 `extension_slots` v32 表。首版只开放 A 级，B/C 级 `level_not_allowed`；`absent` 保持 `switched`、`unknown`/`loaded_other` 转人工，不盲目启动第二实例。`WorkbenchService` 新增可选 `extensionActivations` 与只读列表/页面（无表单/脚本、不显示批准摘要、无激活入口），未装配返回空视图。不安装工件、不启动实例、不执行扩展、不迁移数据，不接触真实批准；schema 由 31 升至 32，迁移/回退用例同步。新增 3 文件/18 项测试与 `npm run later:extension`（`generation=0->1`、B 级 `level_not_allowed`、`generation_conflict`、`absent` 保持 `switched`、`loaded_ready` 结算 `active`、effects 全 0）；全量 158 文件/1465 通过+1 跳过（1466），typecheck/build 通过。仍待：真实工件安装与实例启动、B/C 级与手机端入口；本项暂不勾选。2026-11-17 切片 2：精确回退。槽位目标新增可选回退登记（五项同进同退），`domain/extensionActivation.ts` 的 `planExtensionRollback` 按槽位→是否登记→等级→当前工件→依赖→权限→CAS 固定顺序校验，`rollback_permissions_compatible`/`rollback_dependencies_valid` 必须显式 true，缺省失败关闭；`ExtensionActivationService.rollback` 同事务落 `switched` 记录并按 generation CAS 切换快照。只改版本选择，不恢复已撤销权限、不反向迁移数据、不撤回远端效果、不重启实例。无表/迁移，schema 仍 32；新增 7 项测试，演示增加 `rollback`/`rollback-conflict` 行（`permissions_restored=0`）；全量 158 文件/1472 通过+1 跳过（1473），typecheck/build 通过。仍待：真实工件安装、实例启动、权限恢复与手机端回退；本项暂不勾选。2026-11-17 切片 3：未决意图串行化。`ExtensionActivationService.activate`/`rollback` 在规则校验前检查该槽位是否仍有 `intent_recorded`/`switched` 意图，命中返回 `pending_intent` 且零写入，对应设计 §10.1“恢复时先停止该槽位的新接单”；已结算阶段不阻塞下一次切换，顺序为重复意图 `precondition_failed` → 容量 `capacity_exceeded` → `pending_intent` → 规则校验。无表/迁移，schema 仍 32；新增 1 项测试并把 CAS 用例改为先结算，演示增加 `pending-blocked` 与回退结算；全量 158 文件/1473 通过+1 跳过（1474），typecheck/build 通过。仍待：真实实例停止、在途请求核对、手机端入口；本项暂不勾选。2026-11-17 切片 4：崩溃后只读恢复核对。新增 `EXTENSION_RECOVERY_ACTIONS`/`ExtensionRecoveryFinding`/`ExtensionRecoveryView` 与 `assessExtensionRecovery`：无未结算 `no_action`（有 active 记 `settled`）、旧 generation `stop_new_work`、目标 generation 且工件一致 `resume_waiting_settlement`、其他 generation 或工件缺失/漂移 `manual_review`，固定 `grants=none`。`ExtensionActivationService.recovery` 只读汇总，`WorkbenchService` 新增 `getExtensionRecovery`/`getExtensionRecoveryPage`（未装配空视图、锁定页不含结论、页面无表单/脚本）。不停止实例、不重试、不重放批准、不重写快照；实例装载仍由宿主报告后走 `settle`。无表/迁移，schema 仍 32；新增 9 项测试，演示增加 `recovery` 行；全量 158 文件/1482 通过+1 跳过（1483），typecheck/build 通过。仍待：真实实例停止与在途请求核对；本项暂不勾选。2026-11-17 切片 5：手机端只读入口。新增 `GET /mobile/extension`、`/page`、`/recovery`、`/recovery/page` 四个只读路由，要求已配对会话并复查设备 active，按会话 `device_id` 构造 `paired_device` actor；`ExtensionActivationService` 新增 `listForDevice`/`recoveryForDevice`，本机 actor 被拒。页面与 JSON 只含槽位、generation、工件标识、阶段与恢复建议，不含批准摘要，无表单/脚本，不提供激活、结算、回退、停止或重试入口；无会话 401、未装配 409。无表/迁移，schema 仍 32；新增 1 文件/2 项测试；全量 159 文件/1484 通过+1 跳过（1485），typecheck/build 通过。仍待：手机端写入口、真机 UI 验收、真实实例停止与在途请求核对；本项暂不勾选。2026-11-17 切片 6：在途任务版本固定。新增 `extensionTaskPinSchema`（`task_id`/`generation`/工件摘要/`pinned_at`/可选 `released_at`）、`planExtensionTaskPin` 与 `pinTask`/`releaseTask`：新任务绑定当前快照，未启用 `not_active`、重复 `duplicate_task`、B/C 级 `level_not_allowed`、超 64 条 `capacity_exceeded`；固定与释放都不推进 generation，也不改写快照，释放只标记 `released_at`。槽位 `tasks` 可选默认空，加载期校验 `generation ≤ 快照 generation` 与唯一性；列表/工作台/手机页新增“在途任务”计数。无表/迁移，schema 仍 32；新增 5 项测试与演示 `pin-task`/`release-task`；全量 159 文件/1489 通过+1 跳过（1490），typecheck/build 通过。仍待：真实任务执行、在途请求核对与权限恢复；本项暂不勾选。2026-11-17 切片 7：健康失败只停用新接单。新增 `EXTENSION_DISABLE_REASONS`、停用/恢复结果与 `slot_disabled` 拒绝原因；`ExtensionActivationService.disable`/`resume` 只写/清除停用标记，不推进 generation、不改快照、不停止实例、不撤回已固定任务；停用期间 `activate`/`rollback`/`pinTask` 零写入拒绝，`releaseTask` 与只读视图不受影响。槽位 `disabled_reason`/`disabled_at` 可选默认未停用，列表新增 `disabled` 计数，工作台与手机页显示原因。无表/迁移，schema 仍 32；新增 3 项测试与演示 `disable`/`disabled-blocked`/`resume`；全量 159 文件/1492 通过+1 跳过（1493），typecheck/build 通过。仍待：真实健康探测、实例停止与权限恢复；本项暂不勾选。2026-11-17 切片 8：在途任务只读核对。新增 `EXTENSION_TASK_DISPOSITIONS`/`EXTENSION_TASK_REASONS`、`ExtensionPinnedTaskView`/`ExtensionPinnedTaskListView` 与 `auditExtensionTasks`：已释放 `released`、当前版本 `current_version`、旧工件仍登记为可回退目标 `keep_old_version`、其余 `manual_review`，固定 `grants=none`。`ExtensionActivationService.tasks`/`tasksForDevice` 只读汇总；`WorkbenchService` 新增 `listExtensionTasks`/`getExtensionTaskPage`（未装配空视图、锁定页不含任务标识），手机新增 `GET /mobile/extension/tasks` 与 `/tasks/page`（已配对会话、无表单/脚本）。不读取任务内容、不调用连接器、不重发、不改固定记录或快照。无表/迁移，schema 仍 32；新增 6 项测试与演示 `task-view`；全量 159 文件/1498 通过+1 跳过（1499），typecheck/build 通过。仍待：真实任务执行与在途请求核对；本项暂不勾选。2026-11-17 切片 9：扩展保留摘要。新增 `EXTENSION_RETENTION_POLICIES`/`ExtensionRetentionSlot`/`ExtensionRetentionView` 与 `summarizeExtensionRetention`：未结算意图、在途任务或停用标记任一存在即 `must_keep=true`，策略固定 `manual_only`、`auto_deleted=0`。`ExtensionActivationService.retention`/`retentionForDevice` 只读汇总，`WorkbenchService` 新增 `getExtensionRetention`/`getExtensionRetentionPage`（空视图、锁定页不含槽位、页面无表单/脚本）。不判断工件内容、不执行清理、不删除记录。无表/迁移，schema 仍 32；新增 6 项测试与演示 `retention` 行；全量 159 文件/1504 通过+1 跳过（1505），typecheck/build 通过。仍待：真实清理执行与保留期限配置；本项暂不勾选。）2026-11-17 切片 10：B 级激活验收门。`ExtensionActivationService` 新增 `ExtensionActivationOptions`：默认仍只开放 A 级，`allow_level_b` 必须同时注入 `acceptanceReady`，否则构造期 `invalid_request`；B 级验收未就绪返回新增原因 `acceptance_required` 且零写入，A 级不受影响。`planExtensionActivation`/`planExtensionRollback` 接受允许等级集合，计划 `level` 改为反映槽位等级。无表/迁移，schema 仍 34；新增 7 项测试；全量 165 文件/1543 通过+1 跳过（1544），typecheck/build 通过。2026-11-17 LATER-03 切片 12：任务固定复用同一等级集合。`planExtensionTaskPin` 此前硬编码 A 级集合，而激活/回退使用宿主声明的 `allowedLevels`：开放 B 级后槽位能激活却无法固定新任务。新增可选 `allowedLevels` 并由 `pinTask` 传入；默认仍只 A 级。不启动任务、不改快照。无表/迁移，schema 仍 35；新增 1 项测试与演示 `level-b-switched`/`level-b-pin`；全量 177 文件/1649 通过+1 跳过（1650），typecheck/build 通过。2026-11-18 切片：激活器复核审查批准。§10 要求审批绑定最终构建工件摘要并重算验证，但激活只比对宿主登记的字符串，从不确认批准仍有效。新增可选 `approvalVerified(slotId, artifactDigest, approvalDigest)`：激活与回退在计划通过后、写入前复核，失败返回 `approval_unverified`（两类原因各追加一项）且零写入；缺省不注入时行为不变。`ImprovementCandidateService.isApprovalCurrent` 只读复核有效批准、工件摘要一致、未过期与 nonce 可用，使“审批绑定工件摘要”真正落地。定向 2 文件/46 项，全量 180 文件/1710 通过+1 跳过（1711）；无表/迁移，schema 仍 36。2026-11-18 切片：激活记录补操作种类与结算理由。§9.1 要求记录结算/回退理由与时间，此前回退与激活都只写 `switched`。记录新增可选 `operation`（激活/回退）与 `settlement_reason`，`settle` 同时写入理由与时间；列表视图透出最近记录字段。旧记录缺省不迁移。定向激活 39 项，全量 180 文件/1711 通过+1 跳过（1712）；无表/迁移，schema 仍 36。仍待：真实 B 级运行时、隔离执行与验收结果自动对接。**
  - [x] **A 级扩展槽位写入失败与重启恢复（L0）。** 批准消费后在槽位事务提交前注入故障，重开库仍保留旧版，原批准无法重用。重新签发批准后可用新意图切换。见 [§12.38a](MOBILE_AND_SELF_IMPROVEMENT.md#later-03-slot-write-failure-offline)。
  - [x] **A 级扩展精确回退提交后重启（L0）。** 重开库后按原回退意图等待就绪，期间拒绝重复回退和新任务。就绪后只结算一次，新任务绑定回退版本，原任务保留原版本。见 [§12.39a](MOBILE_AND_SELF_IMPROVEMENT.md#later-03-rollback-unsettled-reopen)。
  - [x] **A 级精确回退实例版本不符（L0）。** 合成实例报告不符后转人工核对；重开库仍拒绝新任务和同意图的迟到就绪报告，原在途任务保留原版本。见 [§12.39b](MOBILE_AND_SELF_IMPROVEMENT.md#later-03-rollback-instance-mismatch)。
  - [x] **扩展意图与审查批准的并发写入（L0）。** 共用合成库的实例不能把同一意图写入两个槽位，也不能重复消费批准或覆盖消费记录。重开库后可结算唯一意图，并继续用最新工作区执行合法操作。见 [§12.39c](MOBILE_AND_SELF_IMPROVEMENT.md#later-03-concurrent-switch-and-approval)。
- [ ] **LATER-04：再评估 B 级扩展与 C 级人工变更。** B 级逐项验收权限与 private 出口；宿主、依赖、主机或安全内核变更保留本机独立审查，手机不能自授扩权。以上详见 [S1 设计](MOBILE_AND_SELF_IMPROVEMENT.md)。**（2026-11-17 切片 1：B 级扩展逐项验收。新增 `contracts/extensionAcceptance.ts`（七类边界 `process_isolation`/`typed_ipc`/`resource_limits`/`filesystem`/`network`/`credentials`/`private_egress`，证据等级 `declared`/`verified`，`private_egress` 固定 `none`）、`domain/extensionAcceptance.ts`（`slot_mismatch`→`level_requires_host_review`→`level_not_applicable`→`artifact_mismatch`→`duplicate_area`→`area_missing`→`level_insufficient`→`duplicate_permission`→`permission_not_accepted` 固定顺序）与 `ExtensionAcceptanceService`（每槽位一份、重复 `precondition_failed`、构造期重新校验）。结果固定 `grants="none"`、`execution="not_run"`、`approval_surface="local_only"`，只到“可进入本机启用审查”；C 级保留本机独立审查，A 级不适用。schema 由 31…32 升至 **33**（`extension_acceptances`），迁移/回退用例同步。工作台新增只读验收页，手机新增 `GET /mobile/extension/acceptance` 与 `/acceptance/page`（已配对会话、无表单/脚本、不显示证据摘要，手机不能记录验收或自授扩权）。不构建、不运行、不启动进程、不探测网络、不读凭据。新增 3 文件/16 项测试与 `npm run later:acceptance`（`areas=7 permissions=1 egress=none approval_surface=local_only`、C 级 `level_requires_host_review`、effects 全 0）；全量 162 文件/1520 通过+1 跳过（1521），typecheck/build 通过。仍待：真实隔离执行、真实启用与 B 级运行时验收；本项暂不勾选。2026-11-17 切片 2：C 级人工变更审查。新增 `contracts/extensionChange.ts`（五类变更、严格记录、审查决定）、`domain/extensionChange.ts`（`extensionChangeDigest` 与决定自洽校验）与 `ExtensionChangeService`（`decide`/`list`/`review` 与设备只读）。批准固定 `deploy=manual_required`、`grants=none`、`execution=not_run`；摘要漂移 `change_digest_mismatch`、批准带原因 `reason_not_allowed`、拒绝缺原因 `reason_required`、重复 `already_decided`。schema 由 33 升至 **34**（`extension_changes`），迁移/回退用例同步。工作台新增列表页与审查包页（不含差异正文、无表单/脚本），手机新增 `GET /mobile/extension/change`、`/change/page`、`/change/{id}`、`/change/{id}/page`（已配对会话，只读预览，不能批准或部署）。不构建、不部署、不启用、不改权限。新增 3 文件/11 项测试与 `npm run later:change`（`deploy=manual_required grants=none`、`already_decided`、effects 全 0）；全量 165 文件/1531 通过+1 跳过（1532），typecheck/build 通过。仍待：真实宿主变更审查、构建验证与人工部署；本项暂不勾选。）**
- [ ] **LATER-05：按明确需求独立设计云草稿与 reply/reply_all/forward。** 各动作分别定义载荷、披露范围、能力与验收，不随现有 `email.send` 自动开放。见 [R7 非目标与后续门槛](R7_LOCAL_DRAFT.md)。**（2026-11-17 切片 1：邮件变体载荷契约。新增 `contracts/emailVariant.ts`（`reply`/`reply_all`/`forward` 各自独立、收件人来源 `source_sender`/`source_recipients`/`explicit`、正文来源 `new_only`/`quote_source`、能力开关缺省全关）、`domain/emailVariant.ts`（`capability_not_granted`→`source_mismatch`→`thread_mismatch`→`subject_mismatch`→`visibility_widened`→`recipient_not_allowed`→`body_source_not_allowed` 固定顺序）与 `EmailVariantService`（`register`/`list`/`get`，重复 `precondition_failed`、上限 64）。披露范围不得放宽；`reply` 只回发件人、`reply_all` 不得新增第三方、`forward` 必须显式新增第三方；回复不得带附件。登记只返回 `grants=none`、`execution=not_run`，不读正文、不查联系人、不连账户、不建计划、不派发；列表不含正文/真实地址/附件名。无表/迁移，schema 仍 34；新增 2 文件/10 项测试与 `npm run later:email-variant`（默认 `capability_not_granted`、`visibility_widened`、`dispatch_supported=false`、effects 全 0）；全量 167 文件/1559 通过+1 跳过（1560），typecheck/build 通过。仍待：云草稿、真实发信、批量与定时；本项暂不勾选。）2026-11-17 切片 2：工作台只读入口。`WorkbenchService` 新增可选 `emailVariants` 与 `listEmailVariants`/`getEmailVariantPage`：未装配空视图，锁定页不含变体，页面只显示种类、收件人/附件计数、披露范围、正文来源与三个能力开关，固定 `dispatch_supported=false`；不含正文/地址/附件名，无表单/脚本，不提供创建、批准或派发入口。无表/迁移，schema 仍 34；新增 2 项测试；全量 167 文件/1561 通过+1 跳过（1562），typecheck/build 通过。2026-11-17 LATER-05 切片 6：云草稿绑定本地 revision 与内容摘要。此前 `validateCloudDraft` 只比较本地草稿标识与账户，声明的 `local_revision`/`local_content_digest` 从不与宿主绑定比较，调用方自报本地摘要等于远端摘要即可绕过 `remote_drift`。新增 `local_revision_stale`/`local_content_mismatch`，顺序在能力门之前；仍只比较声明与摘要，不调用远端 API、不读正文。无表/迁移，schema 仍 35；新增 1 项测试与演示 `revision-stale`/`local-digest-mismatch`；全量 177 文件/1641 通过+1 跳过（1642），typecheck/build 通过。2026-11-17 LATER-05 切片 7：邮件变体去重与 reply 单人约束。此前 `recipients`/`attachment_digests` 不去重，同一引用重复出现会通过校验并计入收件人数；`reply` 只校验来源集合单一。新增 `duplicate_recipient`/`duplicate_attachment`（能力门后、来源比对前），`reply` 收紧为恰好一位 `source_sender`，多人回复必须 `reply_all`。仍只校验声明与摘要，不读正文、不查联系人、不建计划。无表/迁移，schema 仍 35；新增 2 项测试与演示 `duplicate-blocked`；全量 177 文件/1643 通过+1 跳过（1644），typecheck/build 通过。2026-11-17 LATER-05 切片 8：变体登记的能力门先于来源检查。此前未登记来源先返回 `source_mismatch`，能力未开放才 `capability_not_granted`，调用方可据响应差异探测来源是否存在。现在来源缺失也交给规则层，能力门最先判定。仍只校验声明与摘要。无表/迁移，schema 仍 35；新增 1 项测试；全量 177 文件/1650 通过+1 跳过（1651），typecheck/build 通过。仍待：云草稿、真实发信、批量与定时。**

  - [x] **LATER-05 切片 9（2026-11-24，L0）：已收集邮件的自然语言 reply-all。** `prepare_private_email_reply` 的 `audience="all"` 只使用原邮件 To/Cc，去重并排除原发件人与当前账户，不接受模型新增第三方；旧邮件没有参与者数据时拒绝并提示重新读取。IMAP、Gmail、SMTP 与真实 Pi SDK + faux provider 定向回归覆盖参与者提取、最终预览和隐私出口。云草稿、forward、附件回复与真实收件端确认仍未完成。

  - [x] **LATER-05 切片 10（2026-11-24，L0）：已收集邮件的自然语言纯文本转发。** `prepare_private_email_forward` 只接受用户明确给出的新收件人和可选附言，宿主定位唯一来源，生成 `Fwd:` 主题与包含原发件人、日期、参与者、主题、正文及附件未附带说明的引用草稿，并复用现有最终预览、批准、单次派发和回执链路。转发不继承回复线程。真实 Pi SDK 1.5.2 + faux provider 和合成批准后单次派发回归通过；附件转发、联系人补全和真实收件端确认仍未完成。

  - [x] **LATER-05 切片 11（2026-11-24，L0）：按用户明确要求引用原信。** `prepare_private_email_reply` 新增可选 `quote_source`；Pi 只在用户要求包含原信时启用。宿主在最终正文后追加原发件人、保存日期和逐行引用正文，并列出未随回复包含的原附件，不改收件人、线程或标准回复头。默认保持纯正文回复；真实 Pi SDK 1.5.2 + faux provider 和合成预览回归覆盖启用路径。

  - [x] **LATER-05 切片 12（2026-11-24，L0）：回复或转发按明确要求携带原附件。** 邮件读取仍只保存附件元数据和单个来源引用，不自动下载。只有用户明确要求“带上原附件”时，Pi 才设置 `include_source_attachments`；宿主按 Gmail `messageId + attachmentId` 或 IMAP `messageId + MIME part` 读取每个原件，任一附件不可读取时在创建预览前停止。二进制按 `base64` 写入私密对象，摘要和长度按真实字节计算，并沿用最终预览、批准、单次派发和回执链路。真实 Pi SDK 1.5.2 + faux provider 覆盖工具字节出口，回复与转发的合成二进制派发各验证一次；真实邮箱附件仍留 GATE-07。

  - [x] **LATER-05 切片 13（2026-11-24，L0）：云草稿声明绑定当前本地草稿。** `StoredEmailDraftBindingSource` 从私密库读取草稿，并用现有 `verifyDraftTx` 核对载荷与附件对象后派生账户、revision 和内容摘要；调用方不再能通过宿主构造函数自报绑定。草稿修订后旧声明返回 `local_revision_stale`，自报摘要返回 `local_content_mismatch`，丢弃后返回 `local_draft_missing`。定向云草稿与手机只读回归 17 项通过；远端 create/update/delete 和真实 Gmail drafts API 仍未开放。

  - [x] **LATER-05 切片 14（2026-11-24，L0）：云草稿映射跨重启保存。** 私密库 v60 新增 `cloud_draft_mappings`；服务重开时严格解析已保存记录，重复标识、容量上限和远端引用唯一规则继续生效。已有映射不会因本地草稿之后修订或丢弃而消失，后续登记旧版本仍按既有原因拒绝；损坏记录在构造期失败关闭。定向云草稿、手机只读入口和迁移回归 21 项通过；仍未调用远端 API、未开放真实 Gmail drafts 写操作。

  - [x] **LATER-05 切片 15（2026-11-24，L0）：合成云草稿 create 闭环。** 独立 `cloud_draft.create` 计划从当前本地草稿派生正文、附件、revision 与摘要；计划绑定原请求者，列表、批准、派发和核对均拒绝其他主体。批准前和派发前都重新核对草稿，修订或丢弃后零连接器调用。批准后先持久化派发意图，再最多调用一次合成连接器；明确拒绝落为 `failed`，超时、异常、无效响应与回执丢失落为 `unknown`。未知结果只按原 operation 查询，不自动重发；摘要一致转 `succeeded`，不一致保持 `unknown`，查询未找到也保持原未知状态。私密库 v61 新增 `cloud_draft_create_plans`，计划、批准、意图与回执跨重启保留；列表与日志不含正文、收件人或远端草稿标识。新增 7 项云草稿 create 测试与迁移顺序回归。真实 Gmail drafts API、update、delete 与真机远端验收仍未开放。

  - [x] **LATER-05 切片 16（2026-11-24，L0）：从 Pi 原请求打开合成云草稿计划。** 自然语言定位唯一的本地草稿并准备预览，重复工具调用复用同一计划。已配对手机从「本次完成」查看保存目标、完整邮件和附件摘要，再分别批准、创建与核对。草稿改版会使旧批准失效，响应丢失或重启只剩意图时只查询原操作。旧云草稿映射页继续只读。见[离线验收](PLATFORM_EVOLUTION.md#mobile-cloud-draft-create-offline)。

  - [x] **LATER-05 切片 17（2026-11-24，L0）：新请求和本地草稿页可找回原云草稿记录。** 云草稿创建已发起或已确认时，再请 Pi 保存会回到原记录；本地草稿页也显示待核对或已保存的入口。同一草稿的两个已批准计划并发时只允许一次创建，草稿改版与重启都不会解除原记录。明确被连接器拒绝后可以重新准备并单独批准。见[离线验收](PLATFORM_EVOLUTION.md#mobile-cloud-draft-create-reuse)。

  - [x] **LATER-05 切片 18（2026-11-24，L0）：核对已确认的云端副本。** 原计划页可按原邮箱和远端引用只读核对，显示与创建时一致、后来变化、未找到或暂时不可用。草稿页显示最近一次结果，创建回执原样保留，记录跨临时库重启恢复。独立 `cloud_draft.read` 能力，真实邮箱与远端修改、删除仍待验收。见[离线验收](PLATFORM_EVOLUTION.md#cloud-draft-current-observation)。

  - [x] **LATER-05 切片 19（2026-11-24，L0）：更新已有合成云草稿。** Pi 按明确请求准备本地新版，手机同页对照上次确认的云端版本，再分别批准和执行。连接器只在远端摘要仍匹配时更新原草稿，响应丢失后只查该次更新。最新确认版本从本地草稿页打开，旧回执保留。真实邮箱与云草稿删除留待独立验收。见[离线验收](PLATFORM_EVOLUTION.md#cloud-draft-conditional-update)。

  - [x] **LATER-05 切片 20（2026-11-24，L0）：独立删除合成云草稿。** Pi 或最新确认记录可准备删除预览，手机另行批准和执行。仅删除仍匹配的云端副本，本地草稿和原回执保留。结果未知时只查原删除操作；仅「未找到」不能确认删除。确认后允许另行准备并批准一份新云草稿。真实邮箱与真机留独立验收。见[离线验收](PLATFORM_EVOLUTION.md#cloud-draft-conditional-delete)。

  - [x] **LATER-05 切片 21（2026-11-25，L0）：从参考邮件按需下载原附件。** 手机从 Pi 答复打开已收集邮件，宿主显式装配该邮箱的读取器时，点击一项即可下载原始字节。打开邮件或运行 Pi 不会下载。只用已保存的邮件版本和附件序号定位，核验邮箱主体与设备会话。真实邮箱和手机留联合验收。见[离线验收](PLATFORM_EVOLUTION.md#mobile-inbound-mail-attachment)。

  - [x] **LATER-05 切片 22（2026-11-25，L0）：手机宿主显式接入 SJTU IMAP。** 沿用 R6 配置和隐藏输入，只导入当前工作台指定的一个 `INBOX` 窗口。手机只可按需下载本轮读取的邮件附件，按解码后大小限量，关停即结束会话。真实邮箱及手机留联合验收。见[离线验收](PLATFORM_EVOLUTION.md#mobile-sjtu-imap-session)。

  - [x] **LATER-05 切片 23（2026-11-25，L0）：从同一 SJTU 邮箱的来信准备附件回复。** IMAP 导入与 SMTP 预览可以同启。Pi 按自然语言找到来信，并在用户明确要求时附上本轮原件。手机直接打开最终预览，关闭 IMAP 后仍可核对已保存计划；单封发送另沿用 GATE-07。真实邮箱与手机留联合验收。见[离线验收](PLATFORM_EVOLUTION.md#mobile-sjtu-imap-smtp-preview)。

  - [x] **邮件附件可由 Pi 阅读并附到原答复（L0）。** 「问 Pi」先从已收集邮件获得附件名称和序号，再按需读取原件。Pi SDK 与合成 IMAP 验证搜索阶段不读取附件，未命中邮件的序号被拒绝，选中后可读取文字并回传原字节。手机沿用结果附件的预览和下载。5 个定向文件共 24 项通过，类型检查与构建通过。真实邮箱与华为操作留联合验收。[使用说明](PERSONAL_AGENT_HOST.md#从手机查看收到的邮件附件)
  - [x] **回复和转发只附指定原件（L0）。** Pi 先查原邮件的附件清单，按序号和文件名选择需要的文件。宿主验证整份选择后只读取指定原件，最终预览列出实际附件。合成验证覆盖选择不符零读取、停止后零草稿和计划、回复从 Pi 查找结果打开预览，以及批准后的单次模拟转发保留原始字节。6 个定向文件共 17 项及类型检查通过，无迁移。真实邮箱和华为手机留统一验收。[用法](PERSONAL_AGENT_HOST.md#从手机查看收到的邮件附件)
  - [x] **手机原件和本轮生成文件可用于新邮件（L0）。** Pi SDK 加替身模型从手机请求选择普通上传、分块上传、原图和生成的工作簿，最终预览列出四份附件。二进制草稿重复准备只保留一份，原字节变化时拒绝覆盖。14 项定向回归及类型检查通过，无数据库迁移。真实发送与华为体验留 GATE-07。[用法与验证](R7_LOCAL_DRAFT.md#最终预览切片-3)。
  - [x] **回复和转发也可附上本轮材料（L0）。** 用真实 Pi SDK 与替身模型准备回复和转发预览，核对选中的原附件、手机上传文件、生成结果及台账字节。两类来源的附件件数合计超过上限时在读取原件前拒绝。11 项相关定向回归和类型检查通过，真实邮箱与华为留 GATE-07。[用法与验证](R7_LOCAL_DRAFT.md#最终预览切片-3)。
  - [x] **取消邮件附件读取（L0）。** Pi 停止和手机下载断开会取消当前读取。主体核验与附件读取共用 15 秒期限。合成验证覆盖 Gmail 请求取消且不重试、IMAP 部件流关闭后可继续读取、迟到字节不会写入原答复或作为下载返回，以及原有附件回复。7 个定向文件共 50 项通过。真实邮箱与华为网络留联合验收。[接口](DATA_AND_API_CONTRACTS.md#手机向-pi-发请求与运行控制next-01l0)
    - [x] **续问可使用原任务已查阅的邮件附件（L0）。** 重开同一合成库后，从原任务列出前文邮件并附回原字节。「本次依据」保留邮件入口。新任务不能列出其他任务的邮件；邮件更新后列表跳过旧版本，旧序号在读取邮箱前被拒。4 个定向文件共 36 项通过，无数据迁移。统一验收继续使用获准邮箱与华为手机。[使用说明](PERSONAL_AGENT_HOST.md#从手机查看收到的邮件附件)

<a id="product-upgrade-delivery"></a>

### 1.5 后续完善与升级

产品范围见[功能设计](PRODUCT_DESIGN.md#product-upgrade-plan)，页面、文案和交互见[UI 设计](MOBILE_WORKSPACE_UI_DESIGN.md#workspace-ui-evolution)。勾选按切片验收证据更新。以下顺序用于安排产品交付，真实环境的依赖与批次仍按[统一真实验收方案](UNIFIED_REAL_ACCEPTANCE_PLAN.md)。

- [x] **已配对手机的设置与能力体检（L0）。** 首页新增「设置与能力」，顶部只显示连接状态、可用数量、新对话默认模型友好名称、推理强度和模型数量。需要处理的能力直接显示原因；可选但未启用的能力以单段名称摘要呈现，完整说明按需展开；全部能力按对话、个人资料、内容与媒体、对外操作、扩展和主动工作折叠，摘要只显示该类可用数量。页面只读取电脑配置，不联网探测，并隐藏账号、密钥、端点、文件路径、模型内部标识和设备标识；未登录的页面和 JSON 均拒绝访问。语音输入与语音答复分别诊断，`--config-check` 输出实际将采用的回环或 Windows 线路。手机端收敛后的 3 个定向文件 37 项通过，类型检查通过。真实手机、Magpie 线路和账号授权仍按统一验收执行。[产品边界](PRODUCT_DESIGN.md#37-连接与权限connections) · [界面](MOBILE_WORKSPACE_UI_DESIGN.md#2026-11-27-设置与能力入口)

- [x] **电脑端首次启动体检（L0）。** `personal-agent:setup` 一次核对 Pi 模型、HTTPS、Tailscale 绑定、MagicDNS、手机身份、数据目录、资源清单和显式读取来源；只读取本机声明与本地状态，不启动监听、不连接远端账号、不发现未登记凭据。阻断项固定输出下一步动作，手机离线或可选来源未配置不阻断启动。设备配置继续留在电脑控制面，配对成功后手机只读能力快照。启动体检与相关定向回归 3 个文件 11 项通过；真实配置、证书信任与华为入口仍按统一验收执行。[产品流程](PRODUCT_DESIGN.md#37-连接与权限connections) · [使用说明](PERSONAL_AGENT_HOST.md#配置)
- [x] **手机首启与配置探测收敛成产品流程（L0）。** 私网入口分为“私网可达、设备授权、工作台”三步，自动识别期间不提前显示成功；未配对或连接异常时给出重新识别和回电脑配对。设置与能力页顶部直接显示电脑在线、手机已授权、配置探测完成，并只用一条下一步说明阻断项、可选未启用项或全部可用。配置和密钥仍只在电脑端修改。手机页面、脚本与 GATE-03 合成宿主回归覆盖初始状态、失败恢复文案和配置摘要；真实 Tailscale、华为浏览器与电脑配置变更仍按统一真机验收。
- [x] **手机设置显示真实启动检查结果（L0）。** `personal-agent:start` 通过后把同一份已脱敏启动体检投影到已配对手机：设置页显示检查通过或需处理、就绪/留意/未配置/需处理计数和第一条下一步，不显示路径、凭据、端点或内部标识；旧 `--listen` 入口保持缺省且不影响能力快照。能力服务、启动报告、设置页和手机 HTTP 四个定向文件 62 项及 `typecheck` 通过；真实华为显示与配置变更留统一验收。
- [x] **一次命令完成启动前检查与监听（L0）。** `personal-agent:start` 复用同一份启动体检，核心项未通过时不进入监听；通过后直接启动工作台。原有分步检查和带飞书、邮箱参数的高级启动命令保持可用。定向 3 个文件 11 项、类型检查和构建通过；另在现有工作台占用 8443 时实测新入口报告 `port_already_listening` 并以状态 1 退出，没有启动第二监听。该入口不改变配置、账户、网络目标或权限。真实常驻运行仍按 GATE-10 验收。

- [x] **主数据目录迁到 D 盘（L1，本机实测）。** 对运行中的 C 盘私密库执行 SQLite 一致性备份，再正常停服并从已关闭库生成最终备份，两次快照一致。D 盘库 `PRAGMA integrity_check=ok`，启动后由 schema 68 升级到 69，迁移前后 18 条手机请求计数一致；宿主配置和 IMAP 配置统一指向 D 盘，配置、数据根与只读来源检查通过，原 Tailscale 工作台入口恢复。经用户明确授权后删除 C 盘旧数据与历史备份；C 盘仅保留程序、小型 Pi 模型/认证引用和 Windows 凭据管理器秘密。迁移快照暂留 D 盘作回退。[运行说明](PERSONAL_AGENT_HOST.md#2026-11-27-主数据迁到-d-盘) · [架构](ARCHITECTURE.md#52-数据根)

- [ ] **Agent 任务委派。** Pi 按实际工具缺口和任务质量推荐自身处理、切换模型或委派。用户在原对话确认执行 Agent、模型、思考强度和新建或继续的会话。以 Pi 已开放的跨目录文件能力为基线，先验证判断、恢复和回传，再用 Codex 与 Qoder 对照试用。Magpie 可提供模型线路和配置。 [能力对照与验收](AGENT_DELEGATION_DESIGN.md#能力证据与选路依据)
  - [x] **委派台账与原请求结果回传（L0）。** 用替身执行器与临时 SQLite 验证已确认的模型、强度、新建或续用会话，保存运行引用并在重开数据库后核对。重复确认只启动一次；错误和重复归属的运行不会覆盖原请求；遗忘后拒收迟到结果。原请求详情可读回合成结论和已核实的文件引用位置。 [离线台账与待接入口](AGENT_DELEGATION_DESIGN.md#已实现的离线台账)
  - [x] **Pi 建议、手机确认和进度（L0）。** 显式装配合成快照后，Pi 能准备带理由的建议。简单聊天沿用原调用，委派只有在用户确认执行器、模型、强度和会话后才启动。28 项定向回归与类型检查通过，浏览器用合成响应验证切换模型与强度、选择已有会话、原地更新待确认到完成且无脚本错误。真实路由效果、实际时延、手机实测和执行器细粒度进度待验。 [设计与验证](AGENT_DELEGATION_DESIGN.md#难度判断路由与确认)
  - [x] **委派阶段进度与失败会话重选（L0）。** 运行中的原对话委派卡把读取、查找、运行工具和整理答复显示为四段原地进度。执行器在提交轮次前报告会话不可用时，用户可改选模型、强度或新建会话后重新确认；相同失败设置不自动重试，Windows 文件范围问题仍指向电脑端配置。服务与合成手机链路回归覆盖阶段状态、可选参数、重复提交和一次重试。真实 Codex 与华为显示仍按统一验收。
  - [x] **委派模型建议与会话检索预算。** `suggest_agent_delegation` 现在要求 Pi 从执行器实际可用的模型/强度组合中推荐一组，服务保存前复核，手机确认卡显示并预填，用户仍可改选。Codex 会话检索新增 `max_sessions`，并由同一预算限制返回候选和 Magpie 查询上限。合成 Pi、确认卡和服务回归覆盖推荐校验、预填及参数透传；真实手机统一验收。 [会话查找](AGENT_DELEGATION_DESIGN.md#codex-会话查找)
  - [x] **运行中 Codex 委派补充要求（L0）。** 手机可在原委派卡提交补充，宿主核对设备、原请求和运行状态后，通过 `turn/steer` 绑定原会话与原轮次；每次补充使用稳定客户端标识，成功后就地反馈，不启动新轮次或刷新整页。已完成、已停止、错请求和执行器不支持时拒绝。合成服务、手机 HTTP 与 Codex 协议回归覆盖；真实 Codex 与手机统一验收。 [用户确认参数](AGENT_DELEGATION_DESIGN.md#用户确认的派发参数)
  - [x] **Codex App Server 协议与停止（L0）。** 使用离线 stdio 替身验证模型和档位查询、只读运行参数、新建及续用会话、原轮次结果分页和停止确认。15 项定向回归与类型检查通过。浏览器验证轮询期间可发出停止，在原对话显示正在确认停止，收到终态才显示已停止。真实进程、隔离与推理待合成试用。 [协议与验收](AGENT_DELEGATION_DESIGN.md#codex-协议接缝)
  - [x] **Codex 子进程启动及本机协议兼容。** 用本机 Codex `0.172.0` 离线生成类型并核对命名权限配置。合成宿主显式启动专用 stdio 子进程，核对选定的模型、命名权限和工作区，预检失败或关闭宿主后清理本轮子进程。实际 Codex 账户、推理和 Windows 目录隔离仍待验。 [本机协议与退出](AGENT_DELEGATION_DESIGN.md#codex-协议接缝)
  - [x] **委派结果引用预览（L0）。** 手机从原对话打开合成快照的引用行及上下文。派发和预览均复核登记的文件版本，同长度内容替换、跨请求访问和遗忘后均拒绝读取。 [引用预览](AGENT_DELEGATION_DESIGN.md#查看委派来源)
  - [x] **Codex 委派阶段（L0）。** 从协议通知提取读取、查找、运行工具和整理答复，按会话与轮次归属，只保留阶段。浏览器验证进度原地更新后显示结果。19 项定向回归和类型检查通过。真实账户和手机实测待验。 [阶段与回传](AGENT_DELEGATION_DESIGN.md#codex-协议接缝)
  - [x] **Codex 会话查找与续用建议（L0）。** 已接可选的本机 Magpie Sessions 查询。用合成数据验证跨工作台对话筛选同设备和同版本快照的候选，普通消息不查索引，用户确认模型、强度和会话后才续用。待验真实 Codex 与手机端，Qoder 延后。 [设计与回退](AGENT_DELEGATION_DESIGN.md#codex-会话查找)
  - [x] **Codex 演练配置与启动入口（L0）。** 演练 JSON 可声明专用程序、权限配置、合成快照和可选会话索引。用合成 stdio 进程验证配置装配、用户确认、结果与引用预览及退出清理。16 项定向回归和类型检查通过。 [配置与预检](PERSONAL_AGENT_HOST.md#codex-委派演练)
  - [x] **普通宿主启用 Codex 委派（L0）。** `personalAgentHost` 的常规配置现可声明 `codex_delegation`；`--config-check` 核对程序、专用配置、快照和目录边界，`--listen` 启动专用 stdio 执行器并把委派服务接到同一手机对话。真实 Pi SDK 1.5.2、faux 模型、正式手机 HTTP 路由与替身 Codex 验证了建议、确认、模型与强度绑定、单次启动、结果核对和来源页，关闭宿主时同时关闭执行器。真实 Codex 账户、手机和模型质量仍按下方统一验收。 [接线回归](../test/integration/personalAgentDelegationHost.test.ts) · [配置](PERSONAL_AGENT_HOST.md#codex-委派演练)
  - [x] **Codex 本机协议探测与启动失败反馈。** 本机 CLI 0.172.0 的握手和目录查询通过，非提升 Windows 沙箱在创建会话时拒绝合成文件范围。原对话将这类已知拦截显示为「未启动」，回执丢失仍显示「待核对」。实际目录隔离保留为真实验收项。 [协议结果](AGENT_DELEGATION_DESIGN.md#codex-协议接缝)
  - [x] **独立检查 Codex 会话创建（L0）。** 演练命令用指定快照和模型检查临时会话，不提交模型轮次。替身验证成功和 Windows 拒绝时均关闭子进程。 [启动检查](AGENT_DELEGATION_DESIGN.md#codex-协议接缝)
  - [x] **Windows MXC 合成快照读取与原生会话（L1）。** 普通 Windows 进程下快照内读取成功，相邻目录读取和快照写入均拒绝。工作台用独立合成配置创建了 Codex 原生临时会话。 [本机实测](AGENT_DELEGATION_DESIGN.md#codex-协议接缝)
  - [x] **MXC 工具拒绝 IPv4 回环请求（L1）。** 同一配置下，宿主在受限命令前后均可访问本机合成接收端。MXC 内的 curl 退出码为 7，接收端收到的受限请求数为零。 [本机实测](AGENT_DELEGATION_DESIGN.md#codex-协议接缝)
  - [x] **Codex 原生进程合成首轮、续用和重启核对（L1）。** 显式使用分页历史，启动后优先实时回执。实测原生进程向本机替身完成两轮，携带已选模型、强度和上一轮结果。重启后从原轮次取回归属与引用，零新派发。 [本机实测](AGENT_DELEGATION_DESIGN.md#codex-协议接缝)
  - [x] **在原对话续问 Codex 结果（L0）。** Pi 按需读取已完成的委派，分段读回答和引用，续问页面可返回原委派。合成回归验证读取期间零派发、其他对话不可取用，遗忘后不再显示。 [结果续问](AGENT_DELEGATION_DESIGN.md#从原对话续问委派结果)
  - [x] **Codex 启动回执丢失后核对（L0）。** 提交前保存会话，使用 Codex 历史中的客户端消息标识定位原轮次。合成回归覆盖错会话、相邻任务、重开同一数据库和重复确认。手机入口可发起只读查询。 [启动恢复](AGENT_DELEGATION_DESIGN.md#找回启动回执丢失的-codex-任务)
  - [x] **工作台进程重启后恢复 Codex 委派（L0）。** 两个独立进程继承同一临时库。合成手机重新登录后从原对话取回同一轮次和引用，重复核对未派发新任务。 [进程重启回归](../test/integration/gate03RestartAcceptance.test.ts)
  - [x] **Codex 会话占用检查（L0）。** 确认续用时登记目标会话，上一条仍在执行或待核对时拒绝第二次派发。合成回归覆盖两条并发确认、工作台重开、Codex 报告会话活动，以及前一条结算后恢复可选。 [会话复用](AGENT_DELEGATION_DESIGN.md#续用占用中的-codex-会话)
  - [x] **Magpie Sessions 本机查询互通。** 接入原生回环接口。早先一次诊断为 50.8 秒，同关键词复测 Agent MCP 为 1.224 秒、工作台适配器为 0.572 秒，两边各命中 12 条。日常默认预算 3 秒，超时使用工作台候选。 [本机实测与时限](AGENT_DELEGATION_DESIGN.md#codex-会话查找)
  - [x] **Magpie 索引专用 Codex 目录（L1，合成）。** C 盘安装版用隔离配置命中符合发现规则的专用目录，普通项目子目录未发现。原生 Codex 写出的合成会话可按任务标记搜回且标识一致。 [目录规则与实测](AGENT_DELEGATION_DESIGN.md#专用-codex-目录的搜索验证)
  - [x] **Codex 会话续用优先查任务简报（L0）。** 本地完整命中时直接给出候选；需要查轮次细节时可调用已配置的 Magpie 索引。合成回归验证两条路径及失败时的本地候选。 [查找策略](AGENT_DELEGATION_DESIGN.md#codex-会话查找)
  - [x] **Pi 路由判断演练基准（L0）。** 提供 18 条可重复的合成任务，记录 Pi 是否实际提交 Codex 建议、误派、漏派及首段时延。替身回归验证计分、合成文件读取、执行器不可用和零外部请求。 [路由判断验收](AGENT_DELEGATION_DESIGN.md#pi-路由判断验收)
  - [x] **真实 Pi 的 df 路由基线。** 经 Magpie 运行 18 条合成用例，18 条符合预期，误派和漏派均为零。普通问答主机首段中位数 1.58 秒。演练可显式选择模型支持的推理强度。 [基线与等待时间](AGENT_DELEGATION_DESIGN.md#df-路由实测基线)
  - [ ] **真实 Pi 路由判断对照。** 在 df 基线之外，用同一批合成用例比较另一模型或推理强度，核对误派、漏派和普通任务响应时间，再做实际 Codex 委派对照。 [验收顺序](AGENT_DELEGATION_DESIGN.md#实施与验证顺序)
  - [x] **华为手机 Codex 首轮与常驻 Magpie 索引。** 在手机原对话确认 GPT‑6.2 Sol 和 low，完成合成报表核对并打开文件引用。常驻 Magpie Sessions 精确命中本轮专用会话。 [手机联验记录](AGENT_DELEGATION_DESIGN.md#华为手机与常驻-magpie-联验)
  - [x] **Codex 同会话续用的独立主机回执（L0）。** 普通宿主在本进程触达的委派上保留停机安全摘要，明确新建或续用、是否实际复用原 Codex 会话，以及完成后的引用数量；摘要不含正文、路径、会话或轮次标识。真实 Pi SDK、faux 模型与正式手机 HTTP 路由完成了新建及续用两轮，宿主关闭前后均读到第二条为 `resume + reused_session + completed + 1 引用`。定向 2 个文件 16 项与类型检查通过。真实 Codex 第二轮主机联验仍留在统一验收。[手机联验记录](AGENT_DELEGATION_DESIGN.md#华为手机与常驻-magpie-联验)

- [x] **2026-11-25 产品与交互改进基线归档。** 将“功能先于集中 UI 打磨、统一自然语言入口与 Pi 自主选工具、整机文件工作区、跨会话连续性、事项驱动且可改版再审的主动提案、多模态与多格式预览、流式少刷新反馈、Pi 原生模型与推理强度、Magpie 配置分工、后续语音、真实/离线证据分开验收”写入[产品改进基线](PRODUCT_DESIGN.md#2026-11-25-产品改进基线)；现有页面设计继续以信息必要性、短点击路径、排版、配色和动效为顺序。

1. **手机办事闭环**（NEXT-01，合成验证后走 GATE-03）
   - [x] **大图可续传（L0）。** 图片额度为单张 32 MiB、每次合计 128 MiB。较大的图片复用现有分块上传，保留 Pi 原生图片输入和从原对话读回原图。合成回归覆盖刷新后恢复、图片与文件混传、只受理一次和原件区间读取。华为弱网实测待验。
   - [x] 莓紫版待处理、邮件详情及执行记录已实现并完成离线验证。65 项定向测试通过，三个页面在三种宽度、两档字号共 18 组检查无横向溢出。见[本轮页面验证](MOBILE_WORKSPACE_UI_DESIGN.md#workspace-ui-offline-baseline)。
   - [x] **原邮件详情直接查询对应回执。** 回执需要核实时在原详情提供「查询发送结果」，发送响应丢失后重新打开原回执。合成回归覆盖待核对保持原回执、直接查询成功和一次模拟发送；定向 13 项、相关手机/台账 92 项及 TypeScript 检查通过。真机复验并入下一项。
   - [x] **手机向 Pi 发请求（首批纯文本）。** 首页新增按宿主装配显示的「问 Pi」，打通单条纯文本提交、原请求进度和文字答复。服务端固定 private lane 与设备归属；并发重投同一 `request_id` 只运行一次，改文冲突，另一设备不能读取或控制原请求。刷新回到原请求，模型不可用时保留可编辑原文并用新标识重发。新增 `test/application/mobileAgentRequestHttp.test.ts` 5 项及会话并发/归属回归；定向 16 项通过，全量 209 文件/1921 通过+1 跳过（1922），typecheck/build 与 `git diff --check` 通过。真实本地模型、候选/草稿链接、重启恢复和真机体验仍待后续验收。见[功能](PRODUCT_DESIGN.md#mobile-agent-request)与[UI](MOBILE_WORKSPACE_UI_DESIGN.md#mobile-agent-request-ui)。
   - [x] **手机向 Pi 附带图片（L0）。** 「问 Pi」输入区当前可选择最多 16 张 JPEG/PNG/WebP，单张最多 32 MiB、总计最多 128 MiB；无图片时保留 JSON，选择图片后以同源 multipart 提交，页面在发送前显示文件名和大小。图片分别保存为私密对象，请求元数据只保存引用；Pi 1.5.2 通过原生 `prompt(..., { images })` 接收，并按当前模型图片预算自动缩放会话副本，原图继续供原设备预览和下载，不增加第二套图像模型。其他设备不能读取；重投同一请求时正文或图片变化返回冲突。schema v44 增加 `mobile_agent_requests.images_ref_json`，请求页只返回 MIME 与字节数，不把 base64 放进普通表、日志或通知。数量与大小仍是有界交互和费用额度，不提供无限量附件。定向回归覆盖 multipart、单张与数量边界、越界拒绝、Pi 原生图片输入、跨重启读取和元数据隔离；手机相册大图与真实模型自动缩放留统一真机验收。
   - [x] **手机文件输入与 Pi 文件/图片输出（L0）。** 「问 Pi」可在同一 multipart 中提交最多 8 个非图片文件；文本类由 Pi 自主调用 `read_private_attachment` 并按任务选择 `max_chars`，二进制格式只返回安全元数据。private run 可用 `write_private_output` 生成文本文件；受控任务工具也可通过宿主 `record_output` 回调回传已有图表、截图或文件。仅在宿主注入本地图片生成器时才额外注册 `generate_private_image`，不向公网图片模型回退。输入文件和生成结果只保存为私密对象，schema v45 增加 `files_ref_json`/`outputs_ref_json`，原设备可按索引预览或下载，跨重启仍可读取。合成回归覆盖附件读取、任务结果回传、文本/图片输出、multipart、原设备归属、响应头与元数据不泄露。
    - [x] **工作台直接阅读 Markdown 输入和结果（L0）。** `.md`/`.markdown` 文件按扩展名或 `text/markdown` 识别，上传附件与 Pi 生成结果复用现有安全 Markdown 渲染器；标题、列表、代码、表格和 HTTPS 链接直接排版，原始 HTML 被转义、远程图片不加载，并保留「下载原文件」。不带 `/preview` 的资源仍返回原字节。Markdown 与手机 HTTP 定向 33 项及类型检查通过；真实 Pi 与华为显示留联合验收。
    - [x] **工作台直接阅读纯文本和代码文件（L0）。** TXT、JSON、YAML、日志和源码等非 Markdown 文本从原请求直接打开转义后的阅读页，过长的内容只显示开头 64 KiB，并可下载完整原件。上传附件和 Pi 生成结果复用同一 `/preview` 路由与设备归属检查；原始文件字节和 Pi 的文本读取接口保持不变。定向回归覆盖页面入口、文字转义、返回与下载路径；真实 Pi 与华为显示留联合验收。
   - [x] **流式答复结束后直接显示结果附件（L0）。** Pi 可按本次请求中的序号把原图或文件附到答复。回归用 Pi SDK 和替身模型验证读取 Markdown、返回整理文件与原图。结束事件只送结果元数据，当前页自动显示预览，原图字节与输入一致。
   - [x] **追问可继续使用前文附件和结果（L0）。** 从原请求接着问时，Pi 可按需列出同一追问链中的原附件或生成文件，读取指定内容或按原始字节随答复附上。合成回归覆盖 Markdown、已有图表、原 PDF、第二次追问和重开存储后读取。
   - [x] **本轮可立即核对刚保存的产物（L0）。** Pi 可以列出本轮的结果并按序号复用既有附件阅读器。合成验证 PDF 副本保存后同轮读取第二页，以及分块保存的大工作簿同轮读取指定工作表窗口。无需数据迁移，分块工作簿的同轮读取仍待手机验证。
     - [x] **华为手机同轮复验 PDF 副本。** 试用版在原 HTTPS 入口完成一条合成请求，用户确认三页编号及副本第二页均在同一轮显示。主机核实本轮先保存副本，再调用 `inspect_current_output`。 [验收记录](GATE_03_MOBILE_ACCEPTANCE.md#phone-file-review-candidate-20261126)
   - [x] **新请求可查找并复用手机历史附件（L0）。** Pi 可按文件名、来源和时间查找同一设备的已完成请求，也可用当时的请求文字定位照片。复用既有附件读取、回传与「相关对话」入口。合成 SDK 回归覆盖新请求查找旧工作簿和照片、原件字节一致、引用不能跨请求重用，以及其他设备和撤销后的访问隔离。43 项定向测试通过。真实模型自主选择和华为操作留联合验收。
      - [x] **历史附件可连续查到较早原件（L0）。** Pi 可沿用原搜索条件翻页。同一时间保存的请求也能跨批次续查；夹在分页中的已遗忘附件不再出现。继续复用原件读取和回传入口。见[离线验收](PLATFORM_EVOLUTION.md#mobile-attachment-history-pages)。
   - [x] **Pi 按页读取 PDF 文字（L0）。** 正式宿主与演练宿主接入本地 PDF.js 6.5.438。Pi 选择页码、正文偏移和字符预算。合成回归验证指定页、截断续读偏移、无文字层、越界和原件入口。
     - [x] **找到电脑 PDF 后直接逐页核对（L0）。** 整机绝对路径复用现有按页阅读器。Pi SDK 合成回归覆盖只给名称片段查到原件、读取两页 FlateDecode 中文 CID 文档、页内续读、改版拒绝和无文本页切换图像。真实模型自主选择及手机复验待完成。 [试用核对](PERSONAL_AGENT_HOST.md#trial-review-20261126)
     - [x] **普通读取选中 PDF 时接入按页阅读。** Pi SDK 合成验证通用 `read` 使用带 `@` 的相对路径找到中文 PDF，返回第一页和页数。华为真机使用真实模型从在线原件经 `read` 核对第 1 页，未保存副本。 [接入设计](PI_KERNEL_INTEGRATION.md#整机工作区与原生文件工具) · [真机记录](GATE_03_MOBILE_ACCEPTANCE.md#phone-file-review-candidate-20261126)
   - [x] **工作台按页预览 PDF 输入和结果（L0）。** 在原请求中打开 PDF，可翻页、看总页数和下载原件。用实际 PDF.js 和合成附件验证无文字层的页图、损坏文件提示、直接页图访问须登录、原件字节一致。华为真机并入附件验收。
   - [x] **Pi 生成可预览的文字 PDF 报告（L0）。** Pi 按需调用既有文件输出工具，使用本机 PDF 渲染。合成 SDK 回归覆盖中文文字提取、自动分页和原请求的预览与下载。实际模型自主选工具与真机阅读留联合验收。
   - [x] **Pi 生成可编辑的 Word 文档（L0）。** 既有文件输出工具使用本机 `docx` 9.16.0 生成段落、标题和项目列表。合成 SDK 回归覆盖中文内容、手机预览、正确的 Word 下载类型与设备权限，独立核对了标题和列表的原生文档结构。29 项定向测试通过。真实模型、华为预览和打开编辑留联合验收。
   - [x] **Pi 按需查看扫描 PDF（L0）。** 手机附件或电脑共享 PDF 可用 `pdf_mode=image` 把指定页交给当前本地视觉模型。合成回归使用真实 Pi SDK 验证原生页图、无文字层提示、文本模型的降级结果，以及不向流式端或公开模型传送页图。实际识别准确性留真机联合验收。
   - [x] **Pi 读取现代 Office 文档与表格（L0）。** Pi 按段落组读取 DOCX，按工作表读取 XLSX，按幻灯片读取 PPTX。合成回归覆盖指定节、工作表和幻灯片的实际排列顺序、单元格坐标、加密或旧格式的提示及损坏文件。
   - [x] **工作台预览 Office 输入和结果（L0）。** 正式宿主与演练宿主复用同一读取器。预览可切换段落组、工作表或幻灯片，直接下载原文件并返回请求。合成回归从 Pi 返回的 PPTX 打开指定幻灯片并下载原字节，验证请求访问保护和预览文字转义。
   - [x] **工作台原位播放音频和视频附件（L0）。** 输入文件和 Pi 结果统一识别 MP3/M4A/WAV/OGG/AAC 与 MP4/WebM/MOV/M4V；浏览器未声明类型时按受控扩展名补全 MIME。原设备可在请求页用原生控件播放，点击播放前不自动加载，并可下载原件；媒体资源支持单区间 `Range` 和 `206`，便于拖动和继续加载。CSP 仅新增同源 `media-src`；Pi 仍只收到媒体元数据，不转写音频或理解视频。合成回归覆盖 MIME 识别、原字节与区间响应、设备归属和媒体控件。
   - [x] **工作台按行列预览 CSV 和 TSV（L0）。** 上传附件和 Pi 的生成结果均可打开表格预览、选择首行表头并下载原件。合成回归覆盖带引号的域、空格和空单元格、跨行值、超过一页的行列、Unicode 与简体中文旧编码、访问保护和文字转义。Chromium 在 320、390 和 700 像素宽度下验证页面无横向溢出。手机显示留联合验收。
     - [x] **分块附件和电脑共享表格沿用行列预览（L0）。** 按 64 KiB 读取所需行，保留跨窗口的引号、换行和编码状态。合成测试覆盖 9 MiB 上传 CSV 的两页表格、电脑 TSV 的行列定位、原件改版后拒绝旧链接和原字节下载。3 个定向文件共 71 项通过、1 项 Windows 目录联接用例跳过。无依赖或迁移。[附件联合验收](GATE_03_MOBILE_ACCEPTANCE.md#任务图表与附件现场检查待验)。
     - [x] **Pi 按行列读取 CSV 和 TSV（L0）。** 手机附件、续问、电脑共享文件和 ZIP 内表格复用手机预览解析器。合成验证覆盖 9 MiB CSV 的指定行列、表头与字符预算、电脑 TSV 和前文 ZIP 中的 CSV，既有原文和 Excel 读取回归通过。4 个定向文件共 73 项通过、1 项 Windows 目录联接用例跳过，类型检查通过。无依赖或迁移。[附件联合验收](GATE_03_MOBILE_ACCEPTANCE.md#任务图表与附件现场检查待验)。
   - [x] **工作台按工作表和行列预览 XLSX（L0）。** 手机可从原请求打开上传或 Pi 附回的工作簿，查看原行号、列字母和单元格值，切换工作表或下载原件。复用 Office 读取器和 CSV 表格组件。合成回归覆盖稀疏单元格、跨页行列、文字转义、设备会话和字节一致性。40 项定向测试、类型检查和构建通过。华为手机阅读留联合验收。
   - [x] **Pi 生成可编辑 Excel 工作簿（L0）。** Pi 根据任务数据自主调用 `write_private_workbook`，按工作表提供文字、数值、布尔值、空单元格和可选冻结表头；宿主只校验输入、生成受控 `.xlsx` 字节并登记到当前私密请求。合成 SDK 回归覆盖真实 Pi 工具调用、多工作表、重复工作表拒绝、负数和前导零保留、等号按文字保存、手机预览、下载类型及设备权限。该集成回归、类型检查和构建通过。真实模型组合与华为表格应用编辑留联合验收。
   - [x] **Pi 生成可编辑 PowerPoint 演示文稿（L0）。** Pi 根据用户任务自主调用 `write_private_presentation`，按页提供标题、正文段落、演讲者备注和封面/内容版式；宿主只校验输入、在内存生成受控 `.pptx` 字节并登记到当前私密请求。合成 SDK 回归覆盖真实 Pi 工具调用、两页文字、错误扩展名拒绝、手机预览、正确的演示文稿下载类型及设备权限。真实模型组合与华为演示文稿应用编辑留联合验收。
   - [x] **手机可分批添加附件，断网后先核对受理（L0）。** 图片和文件逐次追加，发送前可以移除单项。重试先以原设备查询轻量受理状态，已受理则打开原页，明确未受理才用原标识提交。状态查询失败时保留当前输入和附件。合成回归覆盖分批选择、越界后保留、逐项移除、原设备隔离、断网后跳转和重投。Chromium 在 320、390、700 像素宽度下用长文件名验证无横向溢出。43 项定向测试、类型检查和构建通过。近期文件改动合并运行 `npm test -- --no-cache`，244 个测试文件通过，2098 项通过、2 项跳过。华为文件选择及反馈留联合验收。
   - [x] **任务数据生成图表并回传（L0）。** 正式宿主与演练宿主都装配 `render_private_chart`。Pi SDK 合成回归从 XLSX 读取数据，绘制带正负值的 PNG 条形图，并与说明和原附件一起返回。工作台可打开整图、下载原图与返回原请求。
   - [x] **手机预览可直达目标页和行列（L0）。** PDF 可输入页码，CSV／TSV 可输入行列，XLSX 可以工作表序号、行号和列字母定位。合成回归覆盖 PDF 第三页、CSV 保留首行表头、XLSX 的 AA 列和预览访问边界。三个定向文件共 5 项通过，类型检查通过。
   - [x] **电脑大文件的会话内预览（L0）。** 手机可从原请求预览获准共享目录中超过现有附件上限的 PDF 和 XLSX，Pi 可按需读取相应片段。华为手机留联合验收。[设计](ARCHITECTURE.md#54-大文件与会话内预览设计)。
     - [x] **读取超出附件限额的电脑 PDF 并回传所选页（L0）。** Pi 按页读取文字或查看扫描内容，手机从原请求打开指定页的 PNG。PDF.js 对电脑原件按区间读取，文件版本变化时提示重新查找。用超过 8 MiB 的合成 PDF 验证定向读取、扫描页和回传图片。
     - [x] **手机从原请求翻阅电脑 PDF（L0）。** Pi 可登记原件链接和起始页。手机可翻页或区间下载，原件更新后旧链接拒绝读取。用超过 8 MiB 的合成 PDF 验证原页入口、翻页、扫描页字节、范围响应、跨请求拒绝和同长度改版拒绝。3 个定向文件 42 项通过，Windows 目录联接用例因权限跳过。v51 记录新增引用格式，真实手机待联合验收。
     - [x] **手机从原请求查看电脑大工作簿（L0）。** Pi 可指定工作表、起始行列和返回额度。用超过 12 MiB 的合成 XLSX 验证稀疏行列定位、共享字符串、保存的公式值、原件区间下载、跨请求拒绝和移动后旧链接失效。预览同一工作簿内的小工作表时读盘低于 256 KiB。v52 记录新增引用格式。
       - Node.js 24.13.1 下 `npm run typecheck` 和 `git diff --check` 通过。`node .\node_modules\vitest\vitest.mjs run --no-cache test/integration/privatePcFiles.test.ts test/integration/mobilePiAttachments.test.ts test/infrastructure/migrationOrder.test.ts test/application/mobileAgentRequestHttp.test.ts test/application/mobileWorkspaceUi.test.ts` 共 56 项通过，1 项因 Windows 目录联接权限跳过。合成隔离验证中，未登录返回 401，错请求或失效版本返回 409，窗口外数据未从工具或预览返回，云模型调用为 0。华为真机、真实本地模型与 Windows 隔离未测。
     - [x] **手机直接预览任意共享电脑文件（L0）。** `open` 可登记任意获准目录中的当前文件，不先复制原件。文本、Markdown、PDF、Office、CSV、图片、音视频和 ZIP 沿用既有按格式预览，未知格式保留原件下载；原件 URL 支持单区间 `Range`。用超过 256 KiB 的合成 Markdown 验证首屏按需读取、区间字节、无本机路径泄露、跨请求拒绝和同长度改版后旧链接失效。无数据库迁移，电脑文件仍须配置目录白名单。华为文件管理器协作留统一验收。
   - [x] **手机大附件分块上传和任务返回大文件。** 先验中断后的上传进度核对、续传、原件完整性和原请求绑定，再接入大文件输出及按需预览。[设计](ARCHITECTURE.md#54-大文件与会话内预览设计)。
     - [x] **手机大附件分块上传及断线恢复（L0）。** 用合成大文件验证已保存分块的回包丢失后从服务端进度续传，错块被拒，受理和附件绑定一次完成。原件分段下载和全文下载字节一致。Pi SDK 与合成模型验证上传 PDF 和 XLSX 按需读取，手机请求路由验证对应预览。HTTPS 适配器验证上传方法、区间头及边读边发送。v53 增加私密分块表。华为实测留联合验收。
     - [x] **刷新原页找回暂存附件（L0）。** 浏览器模拟验证已传完的文件零重传，未传完的重选原件后只补缺失分块。已受理的上传恢复页直接打开原请求；合成 HTTP 验证设备归属、错文件拒绝、不可缓存，以及重投仅启动一次 Pi。无迁移。3 个定向文件共 78 项通过。华为实测并入 [手机附件验收](GATE_03_MOBILE_ACCEPTANCE.md)。
       - [x] **会话过期后回到原上传页（L0）。** 新对话、续问及原请求页可以在配对设备重新登录后保留上传标识。恢复联网时只查原进度，已受理则打开同一请求。合成测试覆盖断网、会话恢复、已完成文件零重传及提交一次。95 项定向回归和类型检查通过，无迁移。华为实测并入[附件联合验收](GATE_03_MOBILE_ACCEPTANCE.md)。
       - [x] **恢复分块上传时带回请求文字（L0）。** 点击发送后，v63 在私密库暂存正文，刷新由原配对设备取回。合成验证跨宿主恢复、设备隔离、附件传完前零次推理、受理清理、24 小时到期及清除原任务时清理续问草稿和分块。82 项定向回归、类型检查和构建通过。实际手机和浏览器文件选取仍留[联合验收](GATE_03_MOBILE_ACCEPTANCE.md)。
       - [x] **续传带回原模型选择和关联项目（L0）。** v64 把可选设置存于同一上传草稿。合成浏览器覆盖刷新、会话过期、配置变化和关联对象改版，HTTP 回归核对受理后的模型、关联引用及草稿清理。真实手机留[附件联合验收](GATE_03_MOBILE_ACCEPTANCE.md#任务图表与附件现场检查待验)。
       - `node .\node_modules\vitest\vitest.mjs run --no-cache test/application/mobileAgentRequestHttp.test.ts test/application/mobileAgentRequestPersistence.test.ts test/application/mobileAgentWorkItemRetention.test.ts test/integration/mobilePiAttachments.test.ts test/integration/privatePcFiles.test.ts test/infrastructure/migrationOrder.test.ts test/application/feishuInbound.test.ts test/application/observationIngest.test.ts test/application/webAuthnDevice.test.ts test/application/webAuthnLogin.test.ts` 通过 112 项，目录联接权限跳过 1 项。`node .\node_modules\vitest\vitest.mjs run --no-cache test/adapters/gate03HttpsStream.test.ts test/adapters/gate03TlsMaterial.test.ts` 通过 9 项。

       | 规则 | 合成验证 | 结果 |
       | --- | --- | --- |
       | 上传和读取限设备与原请求 | 缺会话、错 CSRF、错设备、借用其他请求 | 全部拒绝 |
       | 完整后才受理 | 错位、错哈希、重复分块、提前或重复提交 | 错块不写入，提前提交启动 0 次，完成后总计启动 1 次 |
       | 遗忘后不可取回 | 按字节下载核对后遗忘任务 | 原下载拒绝，上传记录删除 |

     - [x] **任务返回超过小附件额度的文件。** 超过 8 MiB 的结果按 1 MiB 分块写入私密存储，全部写完并核对后一次性挂入原请求；读取失败、取消或重启发现运行中断时清理暂存，未完成结果不会出现在请求页。Pi 附回获准电脑文件时保存当前版本的副本，后续来源更新不改变已返回结果。PDF、XLSX、DOCX、PPTX、文本、图片、音视频和未知文件沿用现有预览或下载入口，原件下载支持单区间流式读取，电脑 CLI 可分块保存而不一次载入整个文件。v54 记录结果的 `writing/ready` 状态。v53 上传、v54 结果和遗忘清理的定向 7 个文件 78 项通过、1 项因 Windows 目录联接权限跳过；typecheck、build 与 diff check 通过。真实 Pi 模型和华为手机大文件传输留统一验收。
       - [x] **原件下载支持带版本的断点续传（L0）。** 手机附件、Pi 结果与电脑原件先可查询大小及版本。合成回归验证续传字节、超出末尾、无会话拒绝和电脑改版后旧链接失效。华为浏览器的续传行为留联合验收。[接口契约](DATA_AND_API_CONTRACTS.md#手机向-pi-发请求与运行控制next-01l0)
       - [x] **长文本、代码、日志和 JSON 连续预览。** 首屏只读取 64 KiB，并在 UTF-8 字符边界停止；滚动到末尾或点击「继续读取」时，按同一文件的单区间 `Range` 追加下一段，浏览器用流式解码保持多字节字符完整。内容只作为转义文本写入，重试不重复已显示片段，到达 EOF 后停止请求；原件下载继续可用。合成 9 MiB 分块文本验证首屏不包含文件尾、区间字节准确，浏览器脚本验证按需读取、并发去重和 EOF 停止。真实 Pi 与华为长日志滚动留统一验收。
       - [x] **大 Markdown 连续安全渲染。** 首屏同样限制为 64 KiB；继续读取时服务端只扩展累计前缀到下一段字符边界，并用既有固定 Markdown 渲染器重新生成安全 HTML。Remend 在中间窗口补齐明确未闭合的标题、列表、链接或代码围栏，后续窗口恢复正常结构；浏览器只替换同源服务端结果，不解析 Markdown，也不执行原始 HTML。合成文档把代码围栏跨过首屏边界，验证第一段仍完整显示、第二段标题只在继续后出现、附加查询参数被拒绝。定向 6 个文件 97 项通过，类型检查与构建通过。
       - [x] **ZIP 目录浏览与单条目预览。** 手机从原请求打开 ZIP 时只读取中央目录，先显示稳定序号、路径和大小，不自动解压整包；点选文字、Markdown、图片等安全条目后按原类型打开，提供「下载压缩包」。`../`、绝对路径、盘符和含控制字符的条目不显示且不会让整包预览失败；清单最多扫描 5,000 项、显示 500 个文件，单条目预览上限 64 MiB，加密条目只显示不可预览。内存附件和分块存储原件都支持按需区间读取。合成回归覆盖危险路径过滤、稳定序号、条目字节、混淆文件名和跨设备拒绝；类型检查与 5 个定向文件 92 项通过。真实模型生成压缩包与华为文件管理器协作留统一验收。
   - [ ] **真实任务图表与多格式手机验收。** 用实际 Pi 模型和华为手机走一次任务数据到图表的链路，覆盖流式结束、常用文档预览、失败提示和原件下载。见[现场检查](GATE_03_MOBILE_ACCEPTANCE.md#任务图表与附件现场检查待验)。
     - [x] **华为真机的流式答复、PNG 与原 CSV。** 同一任务读取电脑合成预算并画图；手机逐步看到答复、点开 PNG，再从原页续问获得正确支出和可预览的原 CSV。经 Magpie 实际使用 GPT‑6.2 Sol，验完吊销本轮授权并确认原端口关闭。 [现场证据](GATE_03_MOBILE_ACCEPTANCE.md#gate-03-live-budget-pi)
       - [x] **发送就地接入答复，片段连续显示（L0）。** 发送按钮即时显示进度，受理回包直接带回请求页片段。浏览器在当前文档接入实时答复，普通片段先显示，再随富文本合并。合成浏览器验证单次提交、零额外详情读取、零整页刷新、一次流连接，文字无重复。 [手机交互设计](MOBILE_WORKSPACE_UI_DESIGN.md#mobile-streaming-interaction)
       - [x] **普通消息发送回包丢失后恢复原请求（L0）。** 刷新输入页或恢复配对会话后，先按原标识只读确认受理状态。已受理时打开原答复，未查到时继续使用原标识并由用户再次发送。页面地址只暂存原请求标识。合成宿主验证只启动一次 Pi，390 像素 Chromium 实际重载后核对同一标识仅一次。华为弱网表现留联合复验。[现场步骤](GATE_03_MOBILE_ACCEPTANCE.md#手机合并复验清单)
       - [x] **在工作台内返回时继续编辑未发送内容（L0）。** 浏览器靠原历史条目恢复当前文档内暂存的文字、附件和手动设置。390 像素 Chromium 验证前进后仍能发送同一文件和字节，恢复本身零提交，另开对话仍为空白。正文与附件未写入浏览器存储。华为手机留[联合复验](GATE_03_MOBILE_ACCEPTANCE.md#手机合并复验清单)。
       - [x] **继续对话和结果预览在原文档内切换（L0）。** 窄屏浏览器合验了合成 PNG、CSV、页内返回、系统返回和续问。返回恢复原滚动位置，续问仍只提交一次，离开时旧事件流连接关闭。 [手机交互设计](MOBILE_WORKSPACE_UI_DESIGN.md#mobile-streaming-interaction)
       - [x] **文件预览翻页、定位和切换工作表沿用当前页面（L0）。** 窄屏浏览器验证 ZIP 内 PDF 翻页和跳页、CSV 表头切换与行列定位、Excel 切换工作表，通过一次初始页面加载完成。PDF 翻页和跳页各请求一次，返回 ZIP 后回到原答复的同一阅读位置。26 项定向测试、类型检查及构建通过。 [手机交互设计](MOBILE_WORKSPACE_UI_DESIGN.md#mobile-streaming-interaction)
       - [x] **邮件批准、执行、核验即时反馈与页内更新（L0）。** 正常响应直接返回最新状态和操作区域，省掉每步后的详情请求。失去执行回包时只读原回执。按压、处理中状态与回执淡入支持减少动态效果。 [手机交互设计](MOBILE_WORKSPACE_UI_DESIGN.md#第一阶段首批在原邮件详情查询)
       - [x] **消息与课程的批准、执行和回执核验沿用当前页面（L0）。** 合成 HTTP 验证两类台账回包带原详情片段。窄屏浏览器验证消息全程无刷新且无额外详情读取，课程执行回包中断只读取原回执一次，两条路径均只派发一次并支持减少动态效果。53 项定向测试、类型检查与构建通过。 [消息与课程详情](MOBILE_WORKSPACE_UI_DESIGN.md#mobile-message-reply-receipt)
       - [x] **提案审阅、调整与批准页内完成（L0）。** 合成窄屏浏览器验证筛选返回、失败保留修改意见、新版审阅、稍后与关闭、暂停和恢复。批准只提交一次，零额外请求详情读取，并在原页面接入流式答复。离开原请求时关闭流连接。84 项定向测试、类型检查和构建通过。 [提案审批](MOBILE_WORKSPACE_UI_DESIGN.md#主动提案审批)
       - [x] **华为合并复验宿主的离线演练。** 同一演练会话使用 Pi SDK 和替身模型完成合成任务、结果附件、邮件与消息各模拟派发一次、课程回执只读核验。正常响应带回页内片段，消息首次自动核验暂不可用时手动核验成功。吊销后拒绝访问原结果。31 项定向回归、类型检查和构建通过。 [演练证据](GATE_03_MOBILE_ACCEPTANCE.md#gate-03-rehearsal-linked-sources)
       - [ ] **华为合并复验发送与流式、结果预览返回、原详情核验。** 用合成群公告任务和三类回执验证阅读位置、触控反馈、完成状态与关停。 [合并复验清单](GATE_03_MOBILE_ACCEPTANCE.md#gate-03-live-interaction-recheck)
   - [x] **Pi 按需读取 ZIP 内的文字和图片（L0）。** 手机附件、前文附件和电脑共享 ZIP 复用安全目录与条目索引。合成 Pi 验证从分块附件找到 CSV 并按范围取字，以及把内嵌 PNG 交给本地视觉模型。电脑共享文件修改后拒绝按旧版本读取。真实模型选取、华为浏览器和来源回看留附件联合验收。
   - [x] **Pi 按页或章节读取 ZIP 内的文档（L0）。** 手机附件、续问与电脑共享文件复用现有 PDF 和 Office 读取器。Pi SDK 加替身模型验证 PDF 第 2 页、Word 段落组、Excel 工作表以及从原对话续读，电脑共享 ZIP 改版后旧引用拒绝读取。3 个定向文件 11 项通过、1 项 Windows 目录联接用例跳过，类型检查通过。无迁移。[附件联合验收](GATE_03_MOBILE_ACCEPTANCE.md#任务图表与附件现场检查待验)。
   - [x] **手机工作台直接预览 ZIP 内的 PDF 和 Office 文档（L0）。** 从目录打开 PDF 可翻页，Excel 可切工作表并定位行列，Word 和 PowerPoint 复用段落或幻灯片预览。合成 HTTP 验证返回目录、页图登录、下载原字节和电脑共享 ZIP 改版后的旧链接拒绝。3 个定向文件共 65 项通过，Windows 目录联接用例跳过 1 项。类型检查通过，无迁移。华为浏览器留附件联合验收。[附件联合验收](GATE_03_MOBILE_ACCEPTANCE.md#任务图表与附件现场检查待验)。
   - [x] **ZIP 内的 Markdown、表格、文本和图片在工作台打开（L0）。** 复用普通附件预览，可返回 ZIP 目录或下载所选条目。合成验证 Markdown 排版、CSV 表头和行列定位、同源图片、原件字节和电脑 ZIP 改版后的旧地址拒绝。华为浏览器留附件联合验收。
   - [x] **Pi 可把 ZIP 中选中的原件附到答复（L0）。** 本次附件、前文附件和电脑共享 ZIP 可各自按目录序号回传一个文件。验证 PDF 与 Excel 返回字节一致，非 ZIP 用错参数不产生结果，已保存副本在电脑原件替换后仍可下载，旧版本不能继续回传。定向 3 个文件 11 项通过，Windows 目录联接用例因环境限制跳过 1 项，类型检查通过，无迁移。[附件联合验收](GATE_03_MOBILE_ACCEPTANCE.md#任务图表与附件现场检查待验)。
   - [x] **Pi 可按片段转写录音（L0）。** 宿主可选本机 whisper.cpp 转写，Pi 沿用手机附件、历史附件，并用 `read_local_pc_media` 从整机绝对路径读取电脑录音。Pi SDK 加替身模型验证同一对话内读取手机和电脑的合成 WAV、向固定回环地址提交原字节及片段、手机页面提供原件播放入口及公开模型零调用。真实服务、华为录音格式与识别结果留附件联合验收。[配置](PERSONAL_AGENT_HOST.md#本机录音转写)
   - [x] **Pi 可查看视频指定时间的画面。** Pi SDK、替身模型和本机 FFmpeg 验证同一轮读取手机合成 MP4，并通过整机路径工具读取另一份电脑 MP4 的 1.3 秒画面，原件仍可在原请求打开，公开模型零调用。华为实拍格式和本地视觉模型的回答质量留附件联合验收。[配置](PERSONAL_AGENT_HOST.md#本机视频取帧)
   - [x] **Pi 可把选中的视频画面附到答复。** 用真实 FFmpeg 和合成视频验证电脑共享原件、手机分块上传、续问选帧、PNG 预览和原字节下载。只查看的帧不生成附件，未登录不能打开结果，图片字节不进入对话事件流。复用现有文件结果与预览，华为真机留附件联合验收。[步骤](GATE_03_MOBILE_ACCEPTANCE.md)
   - [x] **Pi 可结合视频音轨和画面。** 复用本机 FFmpeg、回环转写和 `read_local_pc_media`，Pi 自主选择手机附件、前文附件或整机电脑视频的片段。用包含两种音调的合成视频验证了同一轮取帧、按原视频时间取得对应音轨的 400 毫秒 PCM、只转写片段、超出视频时长零转写。真实 FFmpeg 与替身转写均已验证，实际识别质量留华为附件联合验收。[配置](PERSONAL_AGENT_HOST.md#本机视频取帧)
   - [x] **手机任务查找并使用电脑共享目录（L0）。** 电脑只需设置目录范围，Pi 可在任务中搜索当前文件、选择性读取并回传原件。用临时目录和 Pi SDK 验证新增、删除、移位、处理过程中改版和目录链接边界。真机操作仍待联合验收。
    - [x] **手机可按一句原文定位电脑文本（L0）。** Pi 对当前共享的 UTF-8 文件进行按需内容搜索，命中后按同一版本和位置续读。合成数据验证字面匹配、搜索预算、未共享文件隔离和改版拒绝。10 项定向回归及类型检查通过，目录链接测试因本机权限跳过 1 项。华为真机随附件验收。[配置与用法](PERSONAL_AGENT_HOST.md#private-pc-files)。
    - [x] **大共享目录可按子目录或相对路径查找（L0）。** Pi 可查看已共享目录标签，区分扫描上限和结果数量上限，再缩小搜索范围。合成大目录验证普通扫描到达上限后仍可直接定位已知文件，改名后新路径立即可查，绝对路径和上级路径被拒绝。Pi SDK 加替身模型验证从手机请求选择子目录并回传原件。显式路径沿用既有真实路径校验，本轮 Windows 目录链接用例因测试进程无权创建链接而跳过。真实模型选取、目录链接复验和华为操作留联合验收。
    - [x] **共享文件原地更新可按同一标识刷新（L0）。** 搜索结果返回字节数和修改时间；Pi SDK 与合成文件验证旧版本读取后原文件更新，首次回传失败，随后对同一文件标识刷新并读取新版本，无需重扫共享目录。移动和删除仍要求重新搜索，绝对路径也不进入工具结果。真实模型选取、目录链接复验和华为操作留联合验收。
    - [x] **电脑文件从搜索到首次打开保持同一版本（L0）。** 合成同名同长度替换验证旧搜索结果无法读取或登记预览，重查返回新版且旧标识仍失效。手机浏览器打开已失效的预览时可返回原对话，下载请求和跨请求访问继续按原规则拒绝。[附件复验](GATE_03_MOBILE_ACCEPTANCE.md#任务图表与附件现场检查待验)。
    - [x] **Pi 可直接查看大共享文本的后段（L0）。** UTF-8 日志和文本按现有文件版本分段读取。合成 8 MiB 以上共享日志核对跳读时未读取前段、中文和表情续读保持完整、改版后拒绝旧读取位置。手机分块上传与前文附件沿用同一读取器。3 个定向文件共 10 项通过、1 项跳过，真机与真实模型留联合验收。
   - [x] **电脑可取回手机原请求和结果（L0）。** 本机命令使用既有配对配置，在只读库中列请求、查详情并保存用户点名的原图、原附件或生成文件。用合成手机请求验证结果字节一致、拒绝覆盖和其他设备记录隔离。电脑操作并入手机附件联合验收。
     - [x] **电脑按名称或原提问找回历史手机原件（L0）。** 本机 `find` 复用附件历史检索，支持按原图、上传文件或结果筛选。用 258 条同一时间的合成记录验证较早原件可定位、已遗忘及其他设备的任务不可见。真实 Pi SDK 加替身模型产出的文件可从命中项直接保存，字节与手机下载一致。4 个定向文件共 36 项通过，1 项因 Windows 目录联接权限跳过，类型检查通过。华为与正式数据根留联合验收。[用法](PERSONAL_AGENT_HOST.md#在电脑取回手机结果)
     - [x] **电脑优先找到完整文件名匹配（L0）。** 一次检索跨批次排序，完整文件名排在部分文件名和原提问文字之前，结果标注命中原因。合成回归验证较早原件排在数十条新匹配之前，保存入口继续按原请求、类型和序号选择文件。11 项定向回归通过，Windows 目录联接用例跳过 1 项。[用法与验证](PERSONAL_AGENT_HOST.md#在电脑取回手机结果)
    - [x] **从新对话找回以前打开的电脑原件（L0）。** Pi 复用电脑文件工具查已登记版本及页码或行列。跨宿主重启能够附回原字节，原件更新后须明确刷新。遗忘或撤销共享后旧引用无法继续使用。见[合成验收](PLATFORM_EVOLUTION.md#mobile-pc-file-history)。
   - [x] **GATE-03 宿主接入 Pi lane。** 合成宿主仅在部署显式注入 `LaneSessionFactory` 时开放「问 Pi」，没有复制第二套路由或暗中创建 provider。真实 Pi SDK 1.5.2、独立 public/private profile 与 faux provider 的合成回归从 Tailscale 手机会话提交并读回答复；private provider 调用 1 次、cloud provider 0 次，GATE-03 相关 14 项回归通过。真实本地模型与 TLS 监听仍留统一验收。
   - [x] **持久 personal-agent 宿主组合根。** 新增显式配置与 `personalAgentHost` 入口，把持久私密库、真实 Pi SDK、public/private model runtime、Tailscale 设备身份、手机 HTTPS 路由和「问 Pi」接入同一进程。真实 Pi SDK 加 faux provider 回归完成首次设备登记、手机请求、宿主关闭重开后的同一设备登录与原答复读取；private provider 1 次、cloud provider 0 次，设备行仍为 1。配置校验不打开库或监听；监听分支只有 `--listen`。真实模型、证书、Tailscale whois 与手机访问仍留统一验收。见[宿主配置](PERSONAL_AGENT_HOST.md)。
   - [x] **将已完成答复链接到用户明确选择的既有项目。** 「问 Pi」提交页可选事务候选、邮件草稿或行动预览；宿主保存类型、对象标识、台账和提交 revision，私密模型只收到安全标签与结构化元数据。结果提供原预览入口，不批准、派发或修改对象；对象 revision 变化后显示过期，删除后显示缺失，同一请求改绑另一对象返回冲突。schema v38 新增 `mobile_agent_handoffs`，绑定与完成答复跨重启保留。受影响 9 个文件 64 项定向回归通过；全量 213 文件/1934 通过+1 跳过（1935），typecheck/build 与 `git diff --check` 通过。真实本地模型和手机体验仍待统一验收。
   - [x] **手机原请求补充与停止。** 处理中可把补充文本送到当前 private run，也可停止并显示 `cancelled` 终态；另一台设备、结束后再次补充或停止均被拒绝。合成 HTTP 回归共 7 项通过，确认补充不另开运行、停止后旧请求不能继续控制，类型检查通过。见[功能边界](PRODUCT_DESIGN.md#mobile-agent-request)与[接口](DATA_AND_API_CONTRACTS.md#mobile-agent-request-api)。
     - [x] **手机引导可在原页安全重试（L0）。** 发送与撤回沿用当前流式页面。合成测试让服务端收到引导后丢弃回包，手机重试同一标识只受理一次。撤回后旧标识不再入队，明确重新发送可发起新引导。72 项相关定向回归和类型检查通过。华为实测留联合验收。[接口](DATA_AND_API_CONTRACTS.md#mobile-agent-request-api)
     - [x] **停止后核对原请求状态（L0）。** 回包不完整时只读核对原请求，页面区分已停止、已完成和仍在处理。合成测试覆盖回包丢失、会话恢复、离线和终态重复点击。79 项定向回归及类型检查通过，最终复验相关停止与事件流 13 项。华为实测留联合验收。[手机设计](MOBILE_WORKSPACE_UI_DESIGN.md#mobile-agent-request-ui)
   - [x] **重启后读取「问 Pi」记录与中断状态。** 原文和答复进入私密对象，归属、终态、运行关联与对象引用写入 schema v37 的 `mobile_agent_requests`；已完成请求跨重启保留，遗留 `accepted`/`queued`/`running` 请求标为 `interrupted`，不自动续跑，另一设备仍被拒绝。新增完成恢复与中断恢复 2 项定向回归，连同手机请求、GATE-03 Pi 宿主和迁移共 15 项通过，typecheck/build 通过。
   - [x] **消息回复复用详情与回执交互。** 派发后在原回复详情展示只读执行回执、核验和通知状态；未知或异常时直接查询同一消息记录，查询完成后刷新原详情，终态不再显示执行按钮。合成回复回归 12 项及 typecheck/build 通过。见[消息回复接口](DATA_AND_API_CONTRACTS.md#next-11-mobile-message-reply-l0)与[手机详情设计](MOBILE_WORKSPACE_UI_DESIGN.md#mobile-message-reply-receipt)。
   - [x] **课程提交复用详情与回执交互。** `course.submit` 与 `course.resubmit` 在派发后先显示提交回执；`intent_recorded`、`unknown`、`failed` 保留执行记录入口，终态不再显示执行按钮。课程暂无统一核对入口，本批不伪造查询动作。合成课程 HTTP 回归 9 项及 typecheck/build 通过。见[课程接口](DATA_AND_API_CONTRACTS.md#next-03-mobile-detail-receipt)与[手机详情设计](MOBILE_WORKSPACE_UI_DESIGN.md#mobile-message-reply-receipt)。
    - [x] **课程提交与重交的原回执核验（L0）。** v58 在第一次读取作业提交状态前保存平台提交号和尝试次数。配对设备可以从原回执或执行记录只读核验。合成重交验证主体或尝试次数不符时不更新回执，匹配后原派发转为已核验，重复核验直接读取已有结果，合计只模拟提交一次。缺少平台回执的超时仍显示未知。正式课程连接器和真机留 GATE-08 联合验收。[课程接口](DATA_AND_API_CONTRACTS.md#next-03-mobile-detail-receipt)
    - [x] **原请求结果卡与邮件批准阶段说明（L0）。** 「本次完成」改为结果卡片，明确对象种类、保存状态和打开后的下一步；邮件行动预览用「检查内容 → 批准版本 → 单独发送」标明阶段，批准后明确显示“内容已批准，尚未发送”，窄屏操作纵向排列。合成 Pi 请求、邮件预览与持久化回归通过；不改变批准、派发或连接器行为。见[手机请求设计](MOBILE_WORKSPACE_UI_DESIGN.md#mobile-agent-request-ui)。
    - [x] **首页信息层级与共享视觉令牌（L0）。** 首页改为单一「问 Pi」深色主入口，待决定、待核对和处理中按有边界的列表分组；“最近提问”和整理来源接在其后。共享样式统一暖灰纸面、近白阅读面、莓紫操作色和状态色，增加进入动画、提高对比度模式、窄屏和减少动态效果规则。合成首页、请求与 GATE-03 页面回归 61 项及 typecheck 通过；不改变业务动作、数据或网络出口。
    - [x] **手机首次进入与设置入口的配置认知（L0）。** 私网入口直接显示连接状态和自动设备识别，首次使用明确回到电脑完成配对；未配对时保留设备标识路径。配对后的「设置与能力」只显示连接、可用数量、默认模型与推理强度，未启用能力先给摘要、完整能力按类别折叠。页面继续隐藏账号、密钥、内部模型标识和路径。GATE-03、手机 HTTP 与页面 3 个定向文件 69 项及类型检查通过；真实华为显示留统一验收。
    - [x] **手机主屏入口使用同源应用元数据（L0）。** `/mobile/manifest.webmanifest` 统一「Pi 工作台」名称、`/mobile` 启动路径、独立窗口显示、主题色、主屏图标和「问 Pi」快捷入口；登录页与工作台在页面头声明同一清单。清单和 SVG 图标可无会话读取，页面登录、设备授权和业务权限不变；CSP 只新增 `manifest-src 'self'`，不引入 Service Worker、离线缓存、外部图标或新网络出口。手机 HTTP 页面与工作台 UI 相关 2 个文件 37 项定向回归及 typecheck 通过；华为浏览器是否采用独立窗口、图标显示与桌面快捷入口留统一真机验收。
   - [x] **手机主路径与完成页层级收敛（L0）。** 首页把「问 Pi」和「需要你处理」提前，把提案放在其后，最近提问与整理来源收进默认折叠区域；完成页先显示答复、结果附件、本次完成和来源，再提供继续问，原请求与输入附件默认折叠。输入页合并附件入口并直接聚焦长输入框，普通答复改用中性阅读面。新增页面层级回归并用合成内容在 320、390、768 CSS 像素宽度检查首页、输入页和双格式结果页；相关 5 个文件 78 项通过，全量 245 个文件、2100 项通过并 2 项跳过；不改变业务动作、权限、数据或网络出口。
    - [x] **统一完成页的「本次结果」与「本次依据」（L0）。** 首页和对话入口继续保持单一「问 Pi」，不提供公开／私密对话模式。完成页把 Pi 新建的草稿、候选和待批准预览放在「本次结果」，把实际读取且可定位的群消息、云文档、参考邮件、电脑文件和相关对话合并到默认折叠的「本次依据」；电脑文件不再误列为新产物。宿主只登记实际工具读取结果，不从模型答复推断来源。页面与历史、HTTP、Pi SDK、持久宿主和电脑文件相关 6 个文件共 74 项通过、1 项因 Windows 目录联接权限跳过，类型检查通过；无数据库迁移，真实华为与各平台权限留统一验收。
   - [x] **简化「问 Pi」的输入和结果阅读（L0）。** 直接输入并发送，可选关联默认折叠。完成后先显示答复和结果，再按需展开原文。54 项定向回归通过，浏览器用合成内容检查 24 组页面布局。见[离线验收记录](PLATFORM_EVOLUTION.md#mobile-agent-compose-offline)。
  - [x] **Pi 原生会话连续性可行性（L0）。** 用真实 Pi SDK 1.5.2 与 faux provider 验证同一 SessionManager 的后续请求可见前轮工具结果，`header + entries` 外部序列化后可由新的 in-memory SessionManager 恢复；恢复时显式切换当前工具白名单后，历史证据仍可见而旧工具不自动激活，新会话不继承。见[设计](PI_SESSION_WORK_ITEM_DESIGN.md)与[回归](../test/adapters/piSessionContinuity.test.ts)。
  - [x] **Pi 工作项交替恢复隔离（L0）。** 用同一 Pi SDK + faux provider 按 A1→B1→A2→B2 运行两个独立工作区；恢复后的每个工作项只看到自己的工具证据，另一项内容为 0，恢复轮重新设置工具面。覆盖应用从一项任务切换到另一项再由原任务继续时的串线风险。
  - [x] **把续问切换到 Pi 原生 Session 与持久 WorkItem。** 宿主保存受保护的 Pi `header + entries` checkpoint，设备续问从该任务恢复并显式设置本轮工具，不再用 8 轮文字拼接代替 Session。快照、WorkItem、遗忘/备份、工作区亲和、手机入口及失败重发均已接通；真实手机的恢复时延与触控体验仍由下方独立子项验收。详细边界、迁移和指标见[设计](PI_SESSION_WORK_ITEM_DESIGN.md)。
    - [x] **Pi 原生 checkpoint 与持久 WorkItem（L0）。** schema 48 新增 WorkItem 和 checkpoint 引用；新任务创建独立 WorkItem，明确续问共享所属 WorkItem。已结算轮保存 Pi `header + entries` 私密对象，下一轮从新 in-memory SessionManager 恢复并只提交本轮输入；恢复后显式设置本轮工具，旧工具结果可见而旧工具不激活。旧请求首次续问保留一次文字 bootstrap，失败轮不覆盖上一快照，同一 WorkItem 的第二个在途请求拒绝。真实 Pi SDK + faux provider 与持久化回归覆盖跨重启、任务隔离、工具证据、工具切换、繁忙拒绝和旧链迁移；typecheck/build、10 个相邻文件 101 项定向回归及全量 247 个文件、2108 项通过、2 项跳过（共 2110）通过。真实本地模型、手机时延与多轮体积留统一验收。
    - [x] **WorkItem 遗忘、备份与容量。** 原请求页的遗忘入口先写 `work_item` 墓碑，再在同一事务删除 checkpoint 私密对象和索引；可信墓碑在服务启动时幂等重放，旧备份恢复后既不能重新显示原文或派生结果，也不能续问。只读清理预览继续只统计既有终态对象，不把 WorkItem、checkpoint、墓碑、未决证据或未知动作列为候选。真实 Pi SDK + faux provider 的 50 轮合成会话保持在 8 MiB checkpoint 上限内，恢复并继续一轮在 15 秒离线硬上限内完成，没有新增项目自建压缩器。定向遗忘、HTTP、墓碑、持久化和迁移回归通过；真实模型时延与手机体验留统一验收。
    - [x] **WorkItem 工作区亲和。** schema 49 为 WorkItem 增加不透明 `workspace_id`。新任务绑定宿主当前批准的 private 工作区，续问使用同一身份；配置目录改变后旧任务拒绝恢复和续问，只能另开任务。索引不含绝对路径，工具上下文只收到该宿主身份。合成回归验证工作区切换零写入、任务隔离，既有电脑文件集成回归继续覆盖文件更新、移位和目录链接越界。真实目录切换与手机提示留统一验收。
   - [x] **WorkItem 完成页短路径（L0）。** 完成页在同一操作区提供「接着问 Pi」和「新任务」；续问沿用原 WorkItem，新任务进入空白输入。页面不展示内部 session、entry 或 tool-call 标识，也不显示工作区路径。真实华为手机的任务级工作区提示和触控体验留统一验收。
     - [x] **从原任务查看更早的对话（L0）。** 每页最多 50 轮，直接打开更早一页并查看原请求。失败和中断会出现在记录里，Pi 续问仍只沿用已完成轮次。52 轮合成任务验证同一时间记录、旧父请求链、跨页无重复、另一设备拒绝、清除后两页不可读及从最早一轮续问保留较新的已完成上下文。5 个定向文件 100 项及类型检查通过。华为操作留统一验收。
    - [x] **任务对话与 Super-agent 边界（L0）。** 原请求页可打开同一父请求链的「任务对话」，旧轮折叠、当前轮展开，只显示用户原文、状态、时间和 Pi 权威答复；设备归属由服务端核对，遗忘后 JSON 和页面都不返回轮次正文。设计文档逐项记录“隐藏 Session、规则先筛、后续消息直通、上下文复用、异步工具、少打扰、持久状态、Watchdog 和主动只读观察”的采用、暂缓与不采用边界，不复制第二个 agent loop、Router、消息树或压缩器。定向 2 个文件 46 项通过，typecheck 通过；真实模型恢复时延与华为体验留统一验收。
    - [x] **从已完成的某一轮重新尝试（L0）。** 原答复页对已完成且保存了 Pi 用户入口的轮次显示入口。宿主保留同一 WorkItem，通过 Pi 原生 session tree 回到该用户消息的父入口，再把编辑后的输入作为新分支发送；第一轮清空 leaf。来源含附件时在重试页列出可打开的原附件并默认沿用，也可取消沿用并提交本次附件。后续轮次不进入新上下文，旧答复、附件、计划、批准和回执保留，已批准动作不自动重放。schema v68 保存来源和 Pi entry 绑定；真实华为手机与本地模型留统一验收。[设计](PI_SESSION_WORK_ITEM_DESIGN.md#切片-f从已完成轮次重新尝试已完成)
    - [x] **Pi 按自然语言说明当前真实能力（L0）。** 新增只读 `get_personal_agent_capabilities`，按宿主实际装配返回私密对话、连续任务、附件与文件结果、工作台、日历、整机文件、主动建议、飞书群聊/文档、邮件草稿/发送、飞书消息、MCP 与 Skill 的状态。Pi 可按类别筛选，并选择是否包含未配置或停用项；结果是 `host_assembly` 投影，明确 `live_probe=false`，不暴露端点、账户主体、凭据、路径或内部对象标识，也不探测、连接、批准或执行。真实 Pi SDK + faux provider 验证模型自主调用；相关 8 个文件 57 项定向回归、全量 249 个文件 2117 项通过并 2 项跳过、typecheck、build 与 `git diff --check` 通过。远端账户健康与真实权限仍留统一验收。
    - [x] **Pi 按自然语言读取当前主动提案（L0）。** 新增只读 `get_private_proposals`，复用主动建议的到期、来源 revision、稍后、忽略与批准状态复核，可按时间桶或建议类别筛选。每项只返回具体标题、一句话原因、已核实事实、准备步骤和生成时间；默认三项，Pi 可按任务选择最多 20 项。宿主只把实际返回的提案登记为原请求的只读结果卡，批准、稍后或失效后旧链接关闭。内部标识、批准后请求正文与来源字段不进入模型，工具固定只准备不执行。真实 Pi SDK 1.5.2 + faux provider 验证模型在普通私密请求中自主调用；真实模型自主选择准确度与华为体验留统一验收。
    - [x] **手机识别长时间无新进展（L0）。** 流快照增加距最近一次模型或工具进展的宿主计时；90 秒无新进展时提示用户仍可等待、补充或停止，新进展到达后清除。宿主不自动中止、重试、核对或创建第二 Agent，计时不落盘。相关 6 个文件 62 项定向回归、全量 251 个文件 2121 项通过并 2 项跳过、typecheck、build 与 `git diff --check` 通过。真实 Pi 长工具节奏和手机后台定时器体验留统一验收。见[接口](DATA_AND_API_CONTRACTS.md#手机向-pi-发请求与运行控制next-01l0)与[实现记录](PLATFORM_EVOLUTION.md#mobile-agent-no-progress-offline)。
    - [x] **从旧回复续问仍可用本任务的最新成果（L0）。** 对话页与附件工具按同一任务此前完成的轮次读取，原请求标识与幂等语义保留。Pi SDK 与合成模型回归从第一轮继续，验证 Pi 能看到第二轮并逐字节附回第二轮的文件，旧页仍只显示截至自身的历史。定向 5 个文件 38 项通过，目录联接用例因环境权限跳过，类型检查通过。无数据库迁移。
    - [x] **会话快照写入失败后保留已完成问答（L0）。** schema v50 记录 Pi 快照覆盖到的请求。超限时保留旧快照与已完成答复，重启续问在现有预算内补入缺失轮次的用户原文和答复。工具证据沿用 Pi 快照，已有附件可从原请求读取。合成演练验证同一时钟下的轮次识别、快照恢复、补入一次、零云模型调用和日志不含原文。定向 5 文件 50 项及类型检查通过。
    - [x] **重发保留已完成对话和原附件（L0）。** 失败页用新请求接续上文，勾选「沿用原附件」后复用原图、普通文件和分块附件。v59 仅登记附件来源。合成回归验证重发按钮、重复受理、跨请求读取、遗忘后两份链接失效，以及其他设备无法沿用。6 个定向文件 91 项与类型检查通过。华为真机留合并验收。
    - [ ] **WorkItem 手机效果评估。** 在真实华为手机复验从旧回复续问并取回较新的附件、失败后沿用原附件重发、流式状态、停止/补充和恢复后的未知动作提示。
    - [x] **同一对话只列一条，输入续问时直接看到前文（L0）。** 首页和历史按 WorkItem 组合各轮，用首轮问题作标题、最近一轮作入口。由旧答复打开续问会定位到最近完成的一轮，输入框上方保留至多三轮问答。合成验证历史归组、旧链接接续、清除后停止显示以及老记录兼容。候选构建完成真实 Pi SDK 三轮重启演练与 320、390 CSS 像素浏览器检查。无数据迁移，华为留下一次部署复验。[候选验收记录](GATE_03_MOBILE_ACCEPTANCE.md#phone-conversation-candidate-20261126)
    - [x] **整机工作区复用 Pi 原生文件能力。** 已配对手机从「问 Pi」发起普通对话时，多个会话共用当前 Windows 用户可访问的本机文件范围。支持指定绝对路径、跨目录搜索、读取、创建与编辑。需要把原件回传到手机时走工作台的附件工具。真实 Pi SDK 1.5.2 与 faux provider 已跨目录验证创建、读取和精准编辑。后台调研和提案改版使用各自的只读工具面。真实 Pi 模型的文件选择质量和华为操作留统一验收。[接入设计](PI_KERNEL_INTEGRATION.md#整机工作区与原生文件工具)
    - [x] **新对话能按文件名搜索电脑（L0）。** Pi 可发现已就绪的本地盘符，再沿用 `find`、`grep` 和 `read`。本机已核对盘符枚举，Pi SDK 和合成模型验证新对话从会话目录外的嵌套目录按文件名定位并读取原文件。华为需复验只给文件名时的自主搜索。[接入设计](PI_KERNEL_INTEGRATION.md#整机工作区与原生文件工具)
    - [x] **整机文件原件可附回手机（L0）。** Pi SDK 与合成模型按名称找到共享目录之外的 PDF，并把副本附到当前答复。合成 HTTP 验证原文件移除后副本仍能翻页预览和逐字节下载，无设备会话时拒绝访问。复用现有结果存储，无数据迁移。华为真机待验。[接入设计](PI_KERNEL_INTEGRATION.md#整机工作区与原生文件工具)
    - [x] **整机原件可直接预览及下载（L0）。** 原件通过版本绑定的链接打开，超过附件容量时也能按区间下载。离线验证共享目录之外的 PDF 翻页、超过 256 MiB 的文件在清空共享配置并重启后仍可读、原件改版时旧链接失效。华为真机待验。[接入设计](ARCHITECTURE.md#54-大文件与会话内预览设计)
    - [x] **跨对话找回整机原件（L0）。** Pi 可用文件名片段和原提问筛选之前打开的电脑文件，重新打开原版本，并从答复回看那次对话。合成重启验证无共享配置也可找回，旧请求的文件标识不可复用，原件改版或原对话遗忘后按各自状态反馈。华为真机留联合验收。[契约](DATA_AND_API_CONTRACTS.md#834g-整机原件预览引用l0)
    - [x] **续问时按页读取本对话的在线 PDF 原件。** 不给文件名也能沿用本对话的 PDF。华为真机在另一对话打开同名文件后，回原对话仍读到正确的第 2 页，未保存副本。合成回归覆盖当前对话范围和原件改版后拒绝按旧引用续读。无数据迁移。[契约](DATA_AND_API_CONTRACTS.md#834g-整机原件预览引用l0) · [真机记录](GATE_03_MOBILE_ACCEPTANCE.md#phone-file-review-candidate-20261126)
    - [x] **直接读取电脑 Office 原件（L0）。** 从电脑路径读取 DOCX 段落、PPTX 幻灯片和大 XLSX 行列窗口，复用在线原件预览。Pi SDK 与合成模型核对三种格式、合成工作簿的稀疏行和改版后拒绝回传旧引用。无数据迁移，实际模型选择和华为真机待验。[契约](DATA_AND_API_CONTRACTS.md#834g-整机原件预览引用l0)
      - [x] **华为联合复验 Office 内容和在线预览。** 真实 Pi 工具链通过同轮产物读取给出正确三种 Office 内容，用户确认工作簿在线预览可打开。模型直接选用 `read_local_pc_office` 仍待验。[验收记录](GATE_03_MOBILE_ACCEPTANCE.md#phone-file-review-candidate-20261126)
      - [x] **普通读取可直接打开 Office 原件（L0）。** 合成 SDK 验证普通 `read` 对 DOCX、PPTX 和 XLSX 返回各自的第一节，再用专用阅读器核对指定内容。工作簿可提供在线预览，全程无需副本。华为真机的无副本读取留下一次复验。[接入设计](PI_KERNEL_INTEGRATION.md#整机工作区与原生文件工具)
    - [x] **用手机对话把附件另存到电脑（L0）。** 在手机指定本机目标，Pi 能保存当次上传或同一设备找回的历史原件。Pi SDK 与合成模型验证分块原件两条路径的字节一致、拒绝覆盖和取消清理；复用已有电脑导出写盘逻辑。相关 3 个测试文件 21 项通过、1 项目录联接实验跳过，华为真机待验。[使用方式](PERSONAL_AGENT_HOST.md#在电脑取回手机结果)
    - [ ] **整机文件搜索提速。** 路径直读，文件名优先利用可用的本地索引，逐级扩大可取消的目录遍历，内容搜索先缩小范围。记录索引覆盖、首个有效结果、未命中扫描和手机端到端耗时。[搜索方案](PI_KERNEL_INTEGRATION.md#整机搜索提速方案)
      - [x] **支持文件名片段及 Windows 子目录线索（L0）。** 沿用 Pi 的 `find`，优先用自然语言中的位置线索。Pi SDK 与替身模型在新对话中按片段找到文件，再用 Windows 子目录模式排除其他目录的同类文件并读取原件。手机真机留联合验收。
      - [x] **停止请求会结束文件名遍历（L0）。** 合成遍历确认尚无首个命中时可清理迭代器，同时运行的另一次查找仍能返回结果。沿用 Pi 的模式、结果上限和停止入口。手机真机留联合验收。
      - [x] **宽范围文件查找可指定时间预算（L0）。** Pi 可决定一次探索扫描的时长，到点返回已有候选并明确是否查完范围。合成验证首个候选前后到期、保留先前命中和结束遍历，Pi SDK 验证带预算的模糊 PDF 查找。真实整盘等待时间留华为联合验收。
      - [x] **未知位置优先查 Windows 文件名索引。** 合成验证名称特殊字符、目录范围、失效结果、取消和索引不可用。本机编译产物已查到系统自带快捷方式，并用合成文件名确认未命中反馈。真实 Pi 选用索引和回退、手机端耗时及整盘覆盖待验。
      - [x] **搜索结果附上范围与耗时（L0）。** 索引标明覆盖边界和本次耗时；Pi `find` 补充绝对搜索目录、首个命中耗时和截断状态。合成验证命中、未命中、截断、取消及索引不可用，并从模糊命中的路径直接读取 PDF。 [搜索方案](PI_KERNEL_INTEGRATION.md#整机搜索提速方案)
      - [x] **Windows 索引支持合并名称片段与文件格式。** Pi 可以在一次查找中传入多个名称片段和一个扩展名，在候选数量限制前缩小结果。离线验证中文和特殊字符、格式及目录筛选、原调用兼容、回退查找和 PDF 直读。定向回归 16 项通过、1 项目录联接实验跳过，类型检查通过。本机 Windows 索引接受限定测试目录的合成查询并返回零命中，实际命中耗时和华为选用留联合验收。[搜索方案](PI_KERNEL_INTEGRATION.md#整机搜索提速方案)
      - [x] **Windows 索引先缩小正文搜索范围（L0）。** 记得正文短语但不知道文件时，Pi 可把字面短语连同已知目录和扩展名交给索引，取得候选后再用 `grep` 精确核对。合成回归覆盖多个短语、特殊字符、只给正文线索、索引不可用与回退提示；真实索引覆盖、实际命中和手机端耗时留联合验收。
      - [ ] **手机复验模糊文件查找。** 只给名称片段，看实际模型是否优先利用索引与已命中路径、是否仍请求目录，以及必要回退时的范围和等待时间。 [试用核对](PERSONAL_AGENT_HOST.md#trial-review-20261126)
    - [ ] **共享目录进入兼容维护。** 新任务可直接走整机查找、会话附件和原件预览。真实验收覆盖原件打开、续问和改版后的重新定位后，再评估旧配置和历史共享工具的迁移。
      - [x] **新对话只暴露整机文件工具面（L0）。** 普通宿主不再向 Pi 注册 `search_private_pc_files`、`refresh_private_pc_file` 和 `use_private_pc_file`，保留配置目录解析旧 `pc-file` 引用。合成回归验证重启后旧链接仍可打开、新对话只出现 Pi 原生整机文件工具，类型检查通过。真实华为与旧配置迁移留统一验收。
    - [x] **Pi 选定附件保存位置后待用户确认（L0）。** 同一对话展示原件、完整目标路径和同名处理。合成手机会话验证取消后可另提位置，确认前无目标文件，确认后另存字节一致，决定不可替换路径或重放，原件遗忘后不能发布。复用已有无覆盖写盘，手机真机留联合验收。[产品设计](PRODUCT_DESIGN.md) · [验收步骤](GATE_03_MOBILE_ACCEPTANCE.md#手机合并复验清单)
    - [x] **跨任务历史找回遵守遗忘状态（L0）。** 搜索已完成对话和附件、使用既有附件引用、打开已登记的相关对话，均使用同一个 WorkItem 遗忘判断。原任务被遗忘后，旧卡片隐藏原标题和链接。8 个相关文件 65 项、类型检查和构建通过。独立答复的派生文字按其所在任务保留。见[离线证据](PLATFORM_EVOLUTION.md#mobile-agent-no-progress-offline)。
    - [x] **跨任务读回历史问答（L0）。** Pi 可从命中摘录按需读取同一轮原问题或原答复，长文本支持续读。Pi SDK 加替身模型验证通过检索、续查和原文读取找回摘录外的结论，并保留同一原对话链接。设备撤销、遗忘或换请求后，旧引用失效。真实模型自主选取并入 [GATE-03](GATE_03_MOBILE_ACCEPTANCE.md#手机合并复验清单)。
    - [x] **从命中的历史对话取回原附件（L0）。** Pi 使用旧对话的引用列出那一轮的原图、文件和结果，沿用原件读取与回传。Pi SDK 加替身模型用来自两段对话的同名 CSV 验证只附回目标原件，字节一致。「本次依据」指向同一原对话。已遗忘、未完成、其他设备或撤销设备的记录经定向用例验证不可读取。华为预览与真实模型选择留 [GATE-03](GATE_03_MOBILE_ACCEPTANCE.md#手机合并复验清单)。
     - [x] **一次按文件名和原提问筛选历史附件（L0）。** 合成 Pi 从两个同名 CSV 中直接按「周五提交材料」定位到较早的目标副本，附件和原对话来源一致。测试也覆盖只按原提问检索、跨页保留条件和过滤其他设备的内容。真实手机同时对照历史副本与电脑当前版本，见 [GATE-03 合并复验清单](GATE_03_MOBILE_ACCEPTANCE.md#手机合并复验清单)。
    - [x] **电脑查阅和导出遵守任务遗忘（L0）。** 用手机遗忘原任务后，本机命令列表隐藏旧标题，旧请求标识无法再查看或保存结果，另一个有效任务仍可读取。合成旧库已写入可信墓碑、但工作台尚未恢复时，本机只读命令同样拒绝返回旧任务。
    - [x] **从相关对话直接续问原任务（L0）。** 历史对话结果卡新增「继续这个任务」，直接打开原任务 WorkItem 的续问输入；「查看原对话」继续用于核对历史上下文。入口只由宿主解析出的当前对象生成，遗忘后与旧链接一起关闭。相关页面、解析与类型回归通过。
   - [x] **「问 Pi」实时显示答复（L0）。** 原请求页通过同源 SSE 接收当前 private run 的临时文本；晚连接或重连先取得有界内存快照，结束事件携带已持久化的权威答复。增量不落盘，事件不会启动第二次 Pi；没有结果卡时直接在原页替换为最终答复，有结果卡或失败状态时再载入完整页面。相关定向 3 个文件、22 项通过；全量 231 个文件、2016 项通过、1 项跳过，typecheck/build 通过。见[离线验收记录](PLATFORM_EVOLUTION.md#mobile-agent-streaming-offline)。
   - [x] **「问 Pi」采用 Pi 的权威消息与自动重试语义（L0）。** `message_end` 的权威正文在同一阅读区替换流式临时片段；自动重试清空旧片段并显示短连接状态，重连快照可恢复，运行仍只在 `agent_settled` 后完成。工具阶段、停止、补充和追问沿用既有入口，不展示 provider 错误或工具细节。本批相关 11 个文件、133 项定向测试与全量 238 个文件、2052 项通过并 1 项跳过；typecheck/build 与 `git diff --check` 通过。见[接口](DATA_AND_API_CONTRACTS.md#手机向-pi-发请求与运行控制next-01l0)与[实现记录](PLATFORM_EVOLUTION.md#mobile-agent-settlement-offline)。
   - [x] **工具进度覆盖当前私密工具面（L0）。** Pi 的工具开始/结束事件继续只投影为“查阅工作台、查看回顾、查找记录、起草内容或读取工作区”等短阶段，不把工具名、参数、返回内容或 provider 错误送到手机。现在覆盖工作台活动、日历、本次和历史附件、事实与事务管理、文件/图表/图片生成及电脑共享文件检索读取。`piEvents` 定向回归与 `typecheck` 通过；真实 Pi 与华为浏览器的阶段节奏留统一验收。
   - [x] **流式答复自动跟随与手动阅读保护（L0）。** 用户停留在答复末尾时，新片段随内容增长自动保持可见；主动向上阅读后保留当前位置，有新片段时显示一个「回到最新」按钮。2026-11-25 补齐重连与结束时的跟随，未读内容在结束后仍可从「回到最新」打开。390 像素 Chromium 用合成流验证断网恢复、原位阅读和回到末尾，华为真机留 [GATE-03 同批复验](GATE_03_MOBILE_ACCEPTANCE.md#手机合并复验清单)。
   - [x] **浏览器返回原请求时恢复流式答复（L0）。** 浏览器从缓存还原原页时，工作台重新订阅同一请求并读取最新状态。离线用例验证旧连接的事件不会覆盖新内容，终态可在原页显示，完成后再次返回也不会重开事件流。2 个定向文件共 34 项通过，华为浏览器返回体验留联合验收。
   - [x] **手机切回前台或恢复网络时接续当前答复（L0）。** 合成浏览器验证后台和断网只关闭订阅，返回后只重订阅一次，旧连接事件失效。新订阅首个快照立即显示最新 Markdown；已完成请求保留结果。定向 62 项和类型检查通过，华为实际连网恢复留 GATE-03。[接口](DATA_AND_API_CONTRACTS.md#手机向-pi-发请求与运行控制next-01l0)。
  - [x] **手机答复安全显示 Markdown（L0）。** 流式片段先由 Remend 补全明确未闭合的 Markdown 标记，半截链接先显示名称。宿主用固定规则渲染标题、列表、代码、表格和安全 HTTPS 链接，再按短间隔合并推送。原始 HTML、远程图片和非 HTTPS 链接不进入可执行页面。请求详情、任务对话和结束事件复用同一渲染器，客户端不解析 Markdown。
  - [x] **流式答复只更新有变化的块（L0）。** 增量、重连快照和结束事件共用答复更新逻辑。最终 HTML 与当前渲染相同时，答复区零改写，即使原文相差一个空行。有校正时保留同位置的相同段落、表格和代码块。合成 Chromium 验证了即时排版、保留选区和链接焦点、结束后与完整渲染一致。无需依赖或数据库迁移。真实长答复和华为浏览器留联合验收。
  - [x] **连续追加文字时保留段落和操作焦点（L0）。** 同段末尾新增文字时复用原文字节点，保留已经聚焦的链接和选区。流式光标紧跟普通段落末尾，系统减少动态效果时停止闪动。77 项定向用例、类型检查和构建通过，390 像素 Chromium 核实节点、选区、焦点和光标，全文始终在原页。[界面设计](MOBILE_WORKSPACE_UI_DESIGN.md#第一阶段手机向-pi-发请求)。
    - [x] **跨工作台页面无刷新导航（L0）。** 首页的设置、提案、云文档、群聊、课程上传、改进候选和本机回顾入口复用同一套同源页内切换；目标页以服务端返回的 `data-page` 校验，不再逐个维护允许导航的页面清单。每次替换页面都会按新 DOM 重新装配记录、文档、群聊、改进和行动控件。保留浏览器历史与滚动位置，加载时显示顶部进度条，链接和按钮进入忙碌状态；不支持的浏览器仍回退到普通导航。新增页面脚本回归，3 个定向文件 34 项通过。
     - [x] **高频手机操作在当前页面完成更新（L0）。** 提案稍后或忽略、草稿修订与来源绑定、收集项整理和确认、记忆决定、云草稿动作、改进候选审查及页面内重新读取均在按钮忙碌态下完成；写入成功后重新读取当前详情并替换主内容，失败保留原页和可重试入口。浏览器不支持同源页内读取时仍回退原导航。脚本回归新增「确认事务后原地更新」路径；手机导航、HTTP、GATE-03、提案、收集项、改进候选和云草稿共 7 个文件 81 项及 `typecheck`、`build` 通过。
  - [x] **流式结束后在原页展示附件、出处和下一步（L0）。** 已授权的结束事件用原请求页同一渲染器补上结果卡，文件仍走原预览和下载。真实 Pi SDK 加替身模型验证同一流返回群消息出处与待批准草稿预览。同源 Chromium 合成页在 390 像素下验证结果和续问出现后答复选区仍在，页面未重新载入。失败和中断继续使用原请求的重试页，旧事件缺少结果片段时也回到原页。华为真机留联合验收。
   - [x] **消息发送与回复复用统一行动可见性（L0）。** `message.send` 与 `message.reply` 接入既有批准上下文、最终预览和目标前置检查；回复预览保留原消息绑定，手机详情继续直接显示最终正文、目标、批准、派发和核对状态，不增加重复页面或额外点击。见[接口](DATA_AND_API_CONTRACTS.md#message-unified-visibility)与[实现记录](PLATFORM_EVOLUTION.md#message-unified-visibility-offline)。
  - [x] **从已完成请求接着问（L0）。** 原请求完成后可直接进入续问页；新请求绑定同一设备的已完成父请求，宿主按轮数和大小上限带入私密前文，不向模型泄露请求标识或工具结果。父关联跨重启保留，跨设备、处理中父请求和同一子请求改父均被拒绝。相关 9 个测试文件 75 项定向回归通过；全量 231 个测试文件、2019 项通过、1 项跳过，typecheck/build 与 `git diff --check` 通过。见[接口](DATA_AND_API_CONTRACTS.md#mobile-agent-request-api)与[离线验收](PLATFORM_EVOLUTION.md#mobile-agent-continuation-offline)。
   - [x] **手机提问记录更易辨认且首页保持有界（L0）。** 首页摘要从当前设备的用户原文生成最多 64 个 Unicode 字符的标签，只展示最近 5 条，追问带独立标识；更多记录通过同会话设备归属的提问记录页读取。不调用模型，首页不返回完整原文或模型答复。六条合成请求验证首页截断、完整历史、追问标识、重开临时库和列表归属。见[摘要契约](DATA_AND_API_CONTRACTS.md#手机向-pi-发请求与运行控制next-01l0)与[实现记录](PLATFORM_EVOLUTION.md#mobile-request-label-offline)。
  - [x] **手机输入与请求标签细节（L0）。** 电脑浏览器访问私密工作台时，输入框和运行中补充框支持 `Ctrl/⌘ + Enter` 发送；普通 Enter 继续换行，手机触控按钮不变。带图片/文件计数的 64 字请求标签改为整段 Unicode 截断，不再在表情符号中间切开。新增 2 个定向文件并回归手机请求持久化、HTTP 和脚本共 5 个文件 88 项，`typecheck` 通过。
  - [x] **行动页主信息与技术信息分层（L0）。** 互动、消息和课程行动页先显示目标、最终内容、状态、期限和批准/执行入口；安全引用、revision、远端对象与消息标识、文件及载荷摘要收进默认折叠的「技术信息」。保留审计字段和现有脚本元数据，不改变批准、派发、核对或安全校验。相关手机 HTTP、消息、课程和宿主集成回归 5 个文件 58 项通过，`typecheck` 通过。
  - [x] **行动状态与摘要细节（L0）。** 设备确认的主信息只写“设备确认等待中”和期限，内部挑战标识继续保留在折叠的「技术信息」；请求页与任务对话摘要改按用户看到的字素截断，ZWJ 组合表情不会被拆开。相关 3 个文件 24 项回归与 `typecheck` 通过；不改变挑战签发、批准、派发或存储。
  - [x] **课程上传与邮件草稿主信息收敛（L0）。** 课程上传页先显示作业、文件、状态、期限和唯一主操作，并明确上传不等于提交；课程、作业、账户和修订标识进入折叠区。邮件草稿页先显示可见范围、账户预检、收件人和正文，事务、线程、计划与修订标识进入折叠区；已有发送计划改为可点击的用户标签。相关课程上传与手机 HTTP 页面链路及 `typecheck` 通过，不改变批准、派发、修订或存储。
  - [x] **Inbox 与记忆决定页主信息收敛（L0）。** 事务候选改用中文事务类型和状态，先显示标题、截止时间、下一动作与确认入口；事实候选抬头只保留记忆类型和记录时间。来源、事务、事实和 revision 标识进入默认折叠的「技术信息」，页面脚本依赖的元数据保持不变。相关手机 Inbox 与工作台 UI 定向回归及 `typecheck` 通过，不改变确认、忽略、存储或外部动作。
  - [x] **行动确认页状态表达收敛（L0）。** 互动、消息和课程确认页直接写明“确认互动、确认发送消息、确认回复消息、确认提交作业”；批准后显示本设备已批准和执行期限，课程提交基线改用中文状态与本地时间。原始动作代码、远端提交标识、远端状态、revision 和批准时间进入「技术信息」。相关消息与课程手机 HTTP 回归及 `typecheck` 通过，不改变批准、派发或核对。
  - [x] **草稿来源事务与计划标签中文化（L0）。** 草稿页把可绑定事务的类型、状态和截止时间改为中文与本地时间；已绑定事务和发送计划显示用户可读状态，内部标识、修订和链接一致性继续留在「技术信息」。相关手机 HTTP 回归及 `typecheck` 通过，不改变绑定、修订或计划生成。
  - [x] **来源、消息台账与改进候选的可读性收敛（L0）。** Inbox 列表按邮件、云文档、消息、课程和本地记录等具体来源命名；旧消息执行记录页显示中文计划、派发、核验和通知状态。改进候选列表使用候选序号、文件与差异摘要、中文评估和审查状态，详情页改为中文审查分区，原始标识、摘要与检查值进入「技术信息」。相关手机 Inbox、工作台、改进候选 HTTP 回归及 `typecheck` 通过，不改变读取、审查或批准语义。
  - [x] **扩展与低层只读状态页的可读性收敛（L0）。** 扩展槽位、恢复核对、在途任务、B 级验收、C 级变更、邮件变体和云草稿页先显示中文结论、下一步和实际部署边界；槽位、任务、工件、generation、摘要和能力代码进入默认折叠的「技术信息」。扩展首页增加恢复、在途任务、验收和本机变更的互跳入口。5 个手机 HTTP 定向文件 10 项回归及 `typecheck` 通过，不改变只读权限、批准、派发或远端写语义。
  - [x] **手机回顾页状态表达收敛（L0）。** 每日和每周回顾把用途、事项状态、来源可信度、执行与核验状态、提醒策略、静默时段和投递结果改成中文；时间使用北京时间，内部枚举值不再直接出现在用户界面。相关 3 个回顾测试文件 29 项回归及 `typecheck` 通过，不改变回顾窗口、来源过滤、用途门、调度或投递。
   - [x] **private Pi 按自然语言查找既往对话（L0）。** Pi 可自主选择 `search_private_conversations`，按问题选择关键词、用户或 Pi 发言方、1–3,650 天回看范围、1–20 条结果和 120–1,000 字摘录。工具只搜索当前配对设备的已完成请求，排除当前请求和其他设备；内部请求标识不进入工具结果，命中的原请求由宿主登记为「相关对话」链接。真实 Pi SDK 1.5.2 + faux provider 已验证模型自主选择。见[工具契约](DATA_AND_API_CONTRACTS.md#private-lane-tool-surface-l0)、[界面](MOBILE_WORKSPACE_UI_DESIGN.md#mobile-agent-request-ui)与[实现记录](PLATFORM_EVOLUTION.md#private-request-history-offline)。
     - [x] **既往对话可在同一请求中续查（L0）。** Pi 可按首轮条件继续搜索下一页，并按任务调整结果数和摘录长度。合成库回归覆盖同一时间的多个命中、首屏与未展示记录遗忘后的续查，以及拒绝另一请求使用游标。Pi SDK 配合替身模型验证了从第一页读取游标，再在原请求中取得下一页并保留来源链接。无数据库迁移或新增出口。实际模型选择留联合验收。
   - [x] **打通「问 Pi」生成的邮件到原回执（L0）。** 合成宿主使用 Pi SDK 和替身模型验证修改草稿、分开批准与发送、回执未知时拒绝再发，以及同一操作一次只读核对。[验收记录](GATE_03_MOBILE_ACCEPTANCE.md#gate-03-pi-email-flow-offline)。
   - [x] **从终端启动独立手机演练（L0）。** `--gate03-rehearsal` 复用正式配置中的本机 Pi 模型和指定手机，使用临时合成记录与草稿。离线回归覆盖选定模型、设备绑定、搜索、草稿修订和计划；真实启动留到联合验收。[启动说明](PERSONAL_AGENT_HOST.md#gate-03-手机联合演练)。
   - [x] **同一演练加入消息和课程详情（L0）。** 同一设备会话可读合成消息回复和课程回执，复用待处理与执行记录。合成回复可独立批准并发送一次，课程卡片只供查看。[启动说明](PERSONAL_AGENT_HOST.md#gate-03-手机联合演练)。
    - [x] **联合演练打开课程核验和视频取帧（L0）。** 本轮测试手机直接核验预置课程回执，两次点击合计只读一次。演练接受正式宿主的本机 FFmpeg 配置，用同一手机会话提交合成 MP4、取出 PNG 并打开原答复结果。实际解码、Pi SDK 加替身模型、课程替身平台回归通过。真实华为和模型留联合验收。[启动说明](PERSONAL_AGENT_HOST.md#gate-03-手机联合演练)
   - [x] **合成群聊接入手机联合演练（L0）。** 在同一手机会话中，Pi 查询群聊改期消息并准备草稿预览，答复可直接打开群消息。SDK 与替身模型验证处理中断开连接再接回、收到流式答复及吊销后拒绝旧链接。4 个相关文件、38 项定向回归通过。[证据](GATE_03_MOBILE_ACCEPTANCE.md#gate-03-rehearsal-group-source)。
    - [x] **联合演练加入电脑预算、图表、Excel 与续问（L0）。** 临时演练自动提供共享目录与一份合成 CSV。Pi SDK 加替身模型验证同一手机会话定位、读取和附回原 CSV，生成 PNG 和两张表的 XLSX，完成后提供预览；继续原任务可恢复工具证据并附回相同字节。收件、派发与真实平台验收范围不由这条样例扩大。见[现场检查](GATE_03_MOBILE_ACCEPTANCE.md#任务图表与附件现场检查待验)。
   - [x] **精简手机联合演练的配置和预检（L0）。** 单独配置手机入口、配对节点和本机私密 Pi 即可。`--check` 复用当前绑定、TLS 材料和 Pi 模型定义检查。18 项定向回归通过；真实配置和真机仍待现场验收。[启动说明](PERSONAL_AGENT_HOST.md#gate-03-手机联合演练)。
     - [x] **手机换节点和工作台域名变化可在启动前发现（L0）。** 演练复用现有 Tailscale 状态读取，核对本机地址、MagicDNS 与指定手机身份。合成回归验证节点和账户变化、电脑断开以及离线提示。真实链路留联合验收。[验收记录](GATE_03_MOBILE_ACCEPTANCE.md#精简配置与无监听预检l0)
     - [x] **手机验收前可单独检查一次 Pi 流式推理（L0）。** `--verify-model` 复用临时会话和已有模型选项。Pi SDK 加替身模型验证默认档位、首段和终态、单次推理和取消。选定的真实模型与端点继续按 D1 验收。[启动说明](PERSONAL_AGENT_HOST.md#gate-03-手机联合演练)
     - [x] **手机验收前可单独检查图片识别（L0）。** `--verify-image` 在已有临时 Pi 会话中发送一张随机色块 PNG 并核对流式答复。替身从真实 PNG 像素得出答案，通过后返回首段和完成耗时。错误答复失败，文字模型在调用前被拒绝。真实模型与手机留统一验收。 [启动说明](PERSONAL_AGENT_HOST.md#gate-03-手机联合演练)
     - [x] **真实 Pi 经 Magpie 完成合成文字与图片推理。** C 盘 Magpie `0.1.4777` 路由两条已授权请求，文字和色块图均流式答对。每项网关请求与路由尝试均为 1。此记录覆盖指定上游线路，手机操作和直连本机模型边界仍分别验收。 [实测记录](UNIFIED_REAL_ACCEPTANCE_PLAN.md#magpie-合成推理实测)
     - [x] **从已有配置生成独立手机演练文件（L0）。** 配置命令复用 Tailscale 快照与 Pi 模型目录，直接输出演练配置。有多台手机时按稳定节点标识定位。合成回归核对既有文件、凭据和数据根保护。[命令](PERSONAL_AGENT_HOST.md#命令)
     - [x] **从 Pi 目录选配手机模型（L0）。** 生成正式配置或演练配置时，可重复传入 `--offer-model` 挑选同一 provider 的模型，默认模型置顶。Pi SDK 选择受支持的默认推理档位。定向回归验证超出默认目录截取范围的选项和档位映射。[命令](PERSONAL_AGENT_HOST.md#命令)
   - [x] **从本机事实生成首次宿主配置（L0）。** `personal-agent:config` 从已核验的手机 HTTPS 片段、Tailscale 只读状态和 Pi 模型目录生成完整配置，要求 origin 与当前 MagicDNS 一致且恰好一台 Android 手机；手机离线不阻断配置生成，只引用模型凭据路径，不复制密钥、不覆盖已有文件、不启动监听或请求推理。合成回归覆盖 IPv4 选择、多设备拒绝、无凭据复制和防覆盖；2026-11-24 已用当前测试机的真实 Tailscale 快照和现有证书生成配置，`personal-agent:check` 与 `personal-agent:check-models` 均通过。手机当时离线，真实推理、监听和手机访问仍未执行。[配置入口](PERSONAL_AGENT_HOST.md#命令)。
   - [ ] 合并新版华为验收。从桌面快捷入口发一条会查合成群聊并据此修改草稿的请求，查看读取进度和流式答复，分别在工具运行中和答复结束后重连原页。点开「查阅的群消息」核对原文，从「本次完成」打开预览，核对原收件人和最新正文，再分别批准、模拟发送一次并查询核对。查看消息和课程的关键详情，核对键盘、返回、字号、触控和动效。以本批页面版本记录证据。真实本地模型使用沿用对应 GATE 验收。
2. **日常事务整理**（基于 NEXT-04）
   - [x] **合成邮件贯通事务、草稿与回执。** 同一外部邮件来源的新版本归到原收集项和候选事务；用户确认后，本地草稿绑定该事务，计划继承 `commitment_unchanged` 前提，批准与 fake 派发各一次并得到 verified 回执。合成集成回归 1 项通过，未读取真实邮箱、未联网。见[集成回归](../test/integration/emailTransactionFlow.test.ts)。
   - [x] **在手机上验证「待处理 → 事务 → 下一动作」。** 已配对设备首页列出来源，详情可整理、确认并显示截止与下一动作；重复来源更新归到原项，无法核实的日期显示「截止未定」，页面可返回待处理。服务端同时绑定 URL 中的 Inbox 与事务，跨来源确认返回 409。合成手机 HTTP 回归 2 项，相关手机/GATE-03 回归 50 项、全量 211 文件 1926 项通过加 1 项跳过（1927），typecheck/build 与 `git diff --check` 通过。
3. **按需接入飞书资料连接器**（当前暂缓：现有飞书应用缺少继续授权、文档读取和群聊读取所需权限；NEXT-08 授权接缝、GATE-04 只读验收；用户始终在 Pi 工作台操作）
   - [x] **先用合成云文档实现按链接查看、打开原文和按需加入收集箱。** 已加入窄只读 `CloudDocumentReader` 与内存 faux provider；手机只接受单篇 HTTPS 链接，预览不写库，显式加入后才保存。收集项按账户、提供方与文档标识去重，版本或正文变化会使旧预览失效；同一文档的新版本推进原收集项并保留原文链接。GATE-03 宿主仅在显式注入合成读取器时显示入口。云文档/手机收集项 8 项、GATE-03 宿主 14 项定向回归通过；全量 214 文件 1941 项通过加 1 项跳过（1942），typecheck/build 与 `git diff --check` 通过。真实飞书文档仍留统一验收。
   - [x] **用合成会话补指定对象、时间段、分页与去重，并显示可恢复的授权失效状态。** 新增窄只读 `ConversationReader` 与 `ConversationReadService`；手机只列当前账户可见会话，读取限定一个会话、最多 31 天和每页不超过 50 条，按时间和消息标识稳定分页，服务端与页面都去除重复消息。预览不写库；单条消息仅在用户点击后重新读取并核对会话、消息、时间与内容摘要，再进入现有 Inbox 去重链路。来源链接只接受 HTTPS，详情可打开原会话；权限失败、重新授权、撤销和不可用时分别返回可恢复状态，恢复同一账户后无需重建阅读器即可继续读取。默认 GATE-03 宿主不显示入口，显式注入合成 reader 才开放。schema 保持 38；手机会话 10 项与 GATE-03 宿主 15 项定向回归（合计 25 项）通过，相关既有手机/云文档/会话回归 63 项、typecheck/build 与 `git diff --check` 通过。未连接真实飞书，真实聊天分页、权限和撤销仍留统一验收。
   - [x] **接入飞书官方只读资料适配器。** 用户 token provider 与预期 `open_id` 由组合根显式注入；每次先核验主体。文档搜索使用固定查询接口，单篇读取使用 Docx 元数据和 `raw_content`；聊天以当前用户可见群列表为主，按群、最多 31 天和官方 `page_token` 分页读取文本、富文本文字以及图片/文件元数据。单聊只有显式 `chat_id` 时才可读取，不从群列表伪造。合成适配器与常驻宿主注入回归通过。真实账户、OAuth 获取/刷新、租户权限、搜索响应、资源读取与撤销仍待 GATE-04 统一验收。
   - [x] **飞书用户 OAuth 生命周期（L0）。** 授权码、PKCE、state、固定官方端点、`offline_access`、内存令牌、到期刷新、并发合并、主体核验与撤销已经接通；宿主接受二选一的直接 token provider 或 OAuth 会话，并让资料与消息连接器使用同一当前令牌。刷新结果未知时不重试一次性 refresh token，主体变化后停止会话。5 个文件 34 项定向回归及 `typecheck`、`build` 通过；无迁移，schema 保持 **60**。真实授权、刷新、撤销、租户权限和长期会话留 GATE-04。[契约](DATA_AND_API_CONTRACTS.md#862-飞书用户-oauth-会话接缝next-08离线实现)
   - [x] **从宿主配置启动飞书用户 OAuth（L0）。** 配置只保存 `client_id`、预期 `open_id` 和请求 scopes，必须显式包含 `offline_access`；App Secret 仅在本机交互终端隐藏输入。`--feishu-oauth` 完成 PKCE 回调、主体核验后启动工作台。App Secret 与轮换令牌写入当前 Windows 用户的凭据管理器，普通重启自动恢复；刷新失败、主体异常或快照损坏时清除会话，`--feishu-disconnect` 撤销并删除保存项，远端撤销失败也完成本地清除。合成回环回归覆盖配置解析、缺少离线范围拒绝、令牌换取、主体核验、Secret 不回显、跨重启恢复、轮换覆盖、失效清理、损坏快照与断开；4 个相关文件 15 项通过，`typecheck` 与 `build` 通过。真实飞书授权页、Windows 凭据实际写入、租户 scope、刷新与撤销留 GATE-04。[启动方式](PERSONAL_AGENT_HOST.md#可选飞书连接器)
   - [x] **飞书群聊图片和文件作为按需只读资源（L0）。** Pi 和手机消息结果只获得资源类型、名称和本次序号，不自动下载或把字节送入模型。用户从原请求的群消息页点击后才重新读取精确消息并核对会话、时间与内容摘要，再从固定官方消息资源接口取得原件；消息变化后旧链接失效。资源字节使用组合根显式注入的应用 token，正式宿主与只读验收入口都接受可选 provider；未装配时保持元数据可用但不提供下载，且不发起资源请求。手机页直接显示图片并用浏览器控件播放音频、视频，PDF 与文本一键打开，Office、压缩包和未知格式明确下载；响应使用已核验 MIME、禁止缓存与 `nosniff`。合成飞书、手机资源路由、Pi 工作台、群聊工具和消息页类型化预览回归通过；正式宿主接线、无 token 拒绝的定向回归以及 typecheck/build 通过；无表或迁移。真实租户资源权限与华为浏览器留 GATE-04。
   - [x] **private Pi 自然语言搜索并读取飞书文档（L0）。** Pi 可先按用户描述搜索当前主体有权限访问的文档，再用结果标识读取 `doc`；搜索最多返回 20 项且不暴露所有者标识。固定查询是资料适配器唯一 POST，工具不写 Inbox、计划、批准或台账。见[实现与回归](PLATFORM_EVOLUTION.md#private-feishu-document-search-offline)。
   - [ ] GATE-06A 放行后，按 §1.3 的「飞书账户只读资料接入」合批核验一篇文档和一个会话。真实测试逐项记录权限、撤销与结果。
   - [x] **群聊搜索区分部分结果与无命中（L0）。** 合成群前 50 条无命中、第 51 条有匹配时，单页搜索报告只检查了部分消息；Pi 可选择提高每群页数、群数和结果预算，宿主自动跟随硬上限内的传输游标。见[工具契约](DATA_AND_API_CONTRACTS.md#private-lane-tool-surface-l0)。
   - [x] **private Pi 按自然语言读取单个群聊上下文（L0）。** Pi 先自主找群，再按问题需要选择消息量、传输页数和返回预算；宿主自动合并分页并保留 200 条、4 页、120 KiB 与 31 天的硬上限。单聊、任意地址和外部写均不开放，仍有未读内容时明确报告部分结果。见[工具契约](DATA_AND_API_CONTRACTS.md#private-lane-tool-surface-l0)与[回归](PLATFORM_EVOLUTION.md#private-feishu-group-context-offline)。
   - [x] **Pi 按需阅读或附回飞书群消息的原附件（L0）。** 配好现有资源凭据后，Pi 可从本轮查到的群消息读取指定图片或文档，或把原件附到答复。搜索只加载元数据；未查阅的消息与过大文件在工具内失败。见[合成验证](PLATFORM_EVOLUTION.md#mobile-feishu-attachment-tool)。
   - [x] **飞书群附件绑定查阅时的原件版本（L0）。** 同名替换后旧链接和旧工具引用均无法读取新文件。原文仍可查看，重新查阅后可打开当前版本。见[离线验证](PLATFORM_EVOLUTION.md#mobile-feishu-attachment-version)。
   - [x] **续问可使用原任务已查阅的飞书群附件（L0）。** Pi 可以直接按前文引用阅读或附回原件。重开临时库后同一任务可继续使用，另开任务需先查阅消息。旧版本变化时须重新查阅。见[离线验证](PLATFORM_EVOLUTION.md#mobile-feishu-attachment-continuation)。
   - [x] **从飞书群公告按需打开文档和内嵌图片（L0）。** Pi 读到富文本后可继续核对其中的 Docx 文档或回传指定图片。沿用文档权限和消息资源版本。见[离线验证](PLATFORM_EVOLUTION.md#mobile-feishu-rich-post)。
   - [x] **手机联合演练包含群公告的文档与图片（L0）。** 限时宿主同批提供合成群、排期说明和可预览的 PNG。Pi 从群消息打开文档核对截止时间，附回原图并准备邮件，再按原流程模拟发送和核验。见[联合演练](GATE_03_MOBILE_ACCEPTANCE.md#gate-03-rehearsal-linked-sources)。
   - [x] **private Pi 用自然语言准备飞书群消息回复（L0）。** Pi 自主搜索目标群消息后可调用 `prepare_private_feishu_reply`；模型只提交来源快照和最终正文，宿主重新读取原消息并核对会话、时间与内容摘要，再复用既有 `message.reply` 服务创建 10 分钟有效的待批准计划。原请求页的「本次完成」直达消息预览，计划 revision 变化后显示已更新。真实 Pi SDK 1.5.2 + faux provider 已验证“搜索消息 → 选择回复工具”，工具不批准、不派发、不发通知，飞书写请求为 0；schema 保持 **39**。
   - [x] **宿主启动命令提供飞书只读验收入口（L0）。** 显式绑定测试应用的用户主体，从电脑终端隐藏输入本轮凭据。合成验证确认超过 512 字符的凭据完整到达已核验的 GET 调用，手机页关闭飞书回复入口。22 项定向回归通过。见[启动方式](PERSONAL_AGENT_HOST.md#飞书只读联合验收入口)。
4. **回顾与主动提醒**（NEXT-06、GATE-10）
   - [x] **用已有事务和回执完成每日与每周回顾的界面、深链和合成演练。** 手机工作台回顾页使用中文分区和固定预设，事务与收集箱行直达原 Inbox，邮件执行回执直达原台账；空查询打开每日事务与收集集合。配置手机 HTTPS origin 的可选飞书摘要卡只打开工作台回顾路径，未配置时保留 `pi-workbench://review`。同一临时库用合成事务、成功回执、每日和每周策略验证深链目标及目标页可打开；6 个相关文件 82 项通过，typecheck/build 与 `git diff --check` 通过。真实通知兼容层与真机仍由 GATE-10/GATE-02 统一验收。
   - [x] **测试时钟验证提醒策略的暂停、静默顺延、预算与重启去重。** 同一临时库登记每日、每周和已暂停三条合成策略：暂停项始终跳过；其余策略在静默时段写 `retry_wait`，每日预算满额时顺延到下一 UTC 日；工作台进程重开后原周期键仍为 `already_queued`，Delivery/outbox 数量不变，重启后不重复投递。每日、每周摘要卡均指向 Pi 工作台而非承载业务操作。见[端到端回归](../test/integration/localReviewAcceptance.test.ts)；本轮全量 215 个测试文件、1953 项通过、1 项跳过，typecheck/build 与 `git diff --check` 通过。真实常驻时钟、可选通知与真机仍由 GATE-10/GATE-02 验收。
   - [x] **让 private Pi 用自然语言选择每日或每周回顾。** `get_private_review` 接受周期、可选来源和有界条目数；宿主固定当前配对设备、尾随时间窗、`context_use` 用途和私密出口。工具复用既有确定性回顾，返回事务、收集箱、执行回执、账户状态与事实元数据的有界结果，移除全部内部标识和事实原文。停止使用或 tombstone 阻止的事实不进入条目，只计入排除数；工具不创建批准、派发、通知或连接器调用。真实 Pi SDK 1.5.2 + faux provider 已验证模型自主选择该工具；相关定向回归 9 文件 48 项、全量 227 文件 2003 项通过加 1 项跳过，typecheck/build 与 `git diff --check` 通过。真实本地模型、常驻提醒与手机真机仍留统一验收。
     - [x] **Pi 可按操作类型查回执（L0）。** 手机可以问最近的作业提交是否已核验。回顾按回执类型筛选，课程提交与重交沿用原回执的核验结果。从答复进入同一筛选回顾，再打开原回执。合成宿主验证未知转为已核验，查看与重开页面均零额外平台查询。5 个定向文件共 19 项通过，华为实测并入 GATE-03。见[合成链路](../test/integration/gate03MobilePi.test.ts)。
   - [x] **Pi 主动调研具体事项并生成可批准提案（L0）。** 持久宿主每 60 秒触发既有调度器，登记一个可暂停的 `personal_watch` 策略；候选来自临近截止、等待回复、待整理来源、执行核对和账户异常。private Pi 只获得工作台、回顾、请求历史、群聊和云文档的只读工具，调查后必须通过宿主工具登记提案。每个具体事项只生成一张提案，分开保存具体标题、一句话概览、1–3 条已核实事实、1–4 个顺序行动步骤和批准后请求，避免同一事项占满列表；按今天、未来三天、需要跟进、之后分组，同一事项版本只调研一次，来源 revision 变化或删除后隐藏。手机列表每项只显示类型、事项和一句话原因，审批页再展示概览、已核实事实和行动计划；边界说明位于主操作前，「批准这一版，开始准备」复用固定请求标识启动一次 private Pi，重复点击返回原请求；发信、发送消息和文件提交仍在最终预览中另行批准。schema **43** 新增 `suggestion_prompts` 与 `suggestion_prompt_runs`；合成回归覆盖工具面、失败不重试、批准幂等、任意文本拒绝和来源失效。真实本地模型、日程连接器与手机主动提案体验留统一验收。
     - [x] **手机查看全部有效提案（L0）。** 首页显示最近 3 条及有效总数。「查看全部」支持按今天、未来三天、需要跟进、之后和事项类型筛选，匹配后每页显示 20 条。每张卡片只显示事项类型、标题和一句话原因，详情与批准继续复用原单条提案页。页面和 JSON 要求当前已配对设备会话。合成验证覆盖手机和 Pi 读取第 21 条以后的有效提案、筛选翻页、已忽略项排除及零新增调研。5 个定向文件共 35 项及类型检查通过。真实模型和华为显示留统一验收。
   - [x] **手机暂停和恢复主动调研（L0）。** 提案页显示暂停、开启或静默状态。已有待调研事项在暂停和静默期间不启动模型，恢复后按原记录调研一次。暂停跨宿主重启保留，已有有效提案可继续查看。合成手机与 Pi SDK 回归通过。
   - [ ] 满足 GATE-10 前置条件后合并验证调度、恢复和资源占用。启用飞书通知兼容层时复用 GATE-02 的验收范围；不启用时只验收工作台回顾。
   - [x] **Pi 读取用户指定的本地日历（L0）。** 手机可以问今天或指定日期的安排。支持用户时区、全天和跨天事件、重复事件及单次改期或取消。电脑可选择允许现有主动调查查阅日程，缺省仅在用户请求时提供该工具。合成回归覆盖夏令时、手机默认日期和备注隔离。
   - [x] **日程本身触发受控建议（L0）。** 显式开启 `suggest_upcoming` 后，临近日程使用已有 `personal_watch` 调度和 private Pi，生成按本地日期分组的工作台提案。合成 ICS、测试时钟和手机 HTTP 用例覆盖同版本重启去重、改期与取消后旧提案失效、日历临时不可读时隐藏、批准只启动一次准备请求。真机、获准的真实日历和真实模型留联合验收。
     - [x] **Canvas 日程可查询，主动提案可查看未来 14 天。** 复用已登记的 Canvas 只读身份和 Planner。手动查询已核实真实账号未来 14 天有 7 项。主动提案仅纳入未完成事项，按本地日期归类，定向回归覆盖 14 天边界。见[启用方式](PERSONAL_AGENT_HOST.md#本地日历)。
     - [x] **后台调研可配置为仅日程。** 合成日程和收件箱并存时，Pi 使用获准的日历工具生成提案，未调研收件箱事项。4 个定向文件共 12 项通过。华为已验证 14 天日程查询和 Canvas 提案详情；仅日程配置留下一次真机复验。[真机记录](GATE_03_MOBILE_ACCEPTANCE.md)
     - [x] **14 天日程提案可恢复并保留至来源失效（L0）。** 仅日程模式遇到不完整读取时，恢复后可在原补跑窗口处理同一周期，重启去重。有效的远期日程超过七天仍保留原提案，后续完整快照确认原版本已消失才使其失效。合成日程与收件箱同轮覆盖，无数据迁移。[宿主配置](PERSONAL_AGENT_HOST.md#本地日历)
     - [x] **Canvas 授权变化即时限制待审提案（L0）。** 快照绑定本机账户与凭据版本。合成测试验证暂停后立即停止使用缓存，恢复后须重新核验；在主体核验期间撤销时，后续 Planner 请求为零。真机账户撤销另验。[宿主配置](PERSONAL_AGENT_HOST.md#本地日历)
     - [x] **日历短暂读中断后恢复已完成提案（L0）。** 首次调研结束时日历暂不可核对，宿主保留调研结果。完整读取确认原日程版本后显示原提案。合成手机 HTTP 验证恢复前批准被拒、恢复后仍只调研一次，改期与取消继续使旧版本失效。59 项定向回归通过。[验收记录](GATE_03_MOBILE_ACCEPTANCE.md#gate-03-rehearsal-calendar-proposal)。
   - [x] **日程提案显示可核对的来源和准备请求（L0）。** 审批页直接显示当前日历版本的原始标题、日期和时间，并与 Pi 的调研结论分开。展开可查看批准后实际交给 Pi 的文字。合成验证覆盖定时日程、跨天全天日程、改期后旧页面拒绝访问、私密备注不进入审批页，且批准仍只启动一次准备请求。真实日历与华为显示留联合验收。
   - [x] **批准提案时把调研和行动计划交给 Pi（L0）。** 审批页的展开预览与实际准备请求使用同一份文字，包含当前来源日程、调研记录和准备步骤。沿用原请求标识，重复批准或恢复旧版已受理请求都只保留一次运行。用合成日历、手机 HTTP 和替身模型验证改期后的时间、正文一致、私密备注排除及零外部派发。定向 5 文件 52 项和类型检查通过，无数据库迁移。
   - [x] **日程提案到邮件草稿的 Pi SDK 演练（L0）。** 用同一宿主验证合成日历触发调研、手机批准后准备一封本地草稿、从流式结果打开草稿预览，以及重复批准返回原请求。4 个相关文件共 9 项通过，类型检查通过。真实环境在草稿预览处验收本项。[验收步骤与证据](GATE_03_MOBILE_ACCEPTANCE.md#gate-03-rehearsal-calendar-proposal)。
   - [x] **日程提案与记忆停用同轮演练（L0）。** 临时宿主预置已确认、待确认和已过期的合成评审偏好。Pi SDK 加替身模型验证初次主动调研只读已确认项，手机停用后新搜索仅保留待确认项，再调研无偏好可取，批准新版只生成一封本地草稿。3 个定向文件 19 项和类型检查通过，无迁移。华为与真实模型留联合验收。[验收步骤](GATE_03_MOBILE_ACCEPTANCE.md#gate-03-rehearsal-calendar-proposal)。
   - [x] **把日程提案合并进 GATE-03 限时演练（L0）。** 启动时可选 `--calendar-proposal`，使用临时合成 ICS 和既有主动调度。Pi SDK 加替身模型验证生成、修改、旧版拒绝、批准去重和原请求草稿预览，模拟发送与查询均为零。实际模型与华为手机待联合验收。[现场步骤](GATE_03_MOBILE_ACCEPTANCE.md#gate-03-rehearsal-calendar-proposal)。
   - [x] **日程结束后仍能打开已批准的准备任务（L0）。** 手机打开已批准的提案链接时直接进入原请求，沿用请求的设备归属和遗忘检查。用 Pi SDK、替身模型和重开的宿主验证原草稿仍能预览，重新调度和重复批准产生的模型调用均为零。3 个定向文件共 9 项通过。[恢复证据](GATE_03_MOBILE_ACCEPTANCE.md#gate-03-rehearsal-calendar-proposal)。
   - [x] **手机提案可稍后看或忽略（L0）。** 一小时后同一条有效提案重新出现，当前版本被忽略后从待处理移除。手机路由、测试时钟和重开存储验证状态持久化、旧页批准被拒绝和零新增调研。
   - [x] **调研结束后发布提案，稍后处理按当前日期归类（L0）。** 合成调研覆盖成功、取消、来源改变和设备撤销。用跨午夜的日程验证同一提案从「未来三天」进入「今天」，Pi 调研仍只有一次。见[离线验证](PLATFORM_EVOLUTION.md#proactive-proposal-publication)。
   - [x] **已有建议不挡住后续日程和待整理事项（L0）。** 每类限额设为一条，验证首条稍后或忽略后，后续事项仍可入列。跨重启继续去重，稍后到期重开原建议，日程无外部通知。调度、Pi 日程提案与回顾定向回归 41 项通过。[规则与验证](PLATFORM_EVOLUTION.md#proactive-proposal-publication)。
   - [x] **提案过期以来源状态为准（L0）。** 加入 1,000 条同类合成事务并重开库后，原有效建议仍在。取消原事务后才过期。调度与主动提案定向回归 48 项通过。[规则与验证](PLATFORM_EVOLUTION.md#同类事项超过单轮限额)。
   - [x] **事务提案按截止时区的自然日归类（L0）。** 用北京时间 23:00 查看次日早晨截止的事务，归入「未来三天」。跨当地午夜后同一提案进入「今天」，过截止日后进入「需要跟进」。原提案和准备请求保持同一标识，调研只运行一次。[提案契约](DATA_AND_API_CONTRACTS.md#proactive-proposal-l0)。

GATE-01 的 B3 和 GATE-06A 的正式私有根保护保留各自待办及现有暂缓决定。升级阶段 1、2 可先用合成数据交付，阶段 3、4 的合成准备也可随前序工作推进。产品交互只在 Pi 工作台内实现；飞书只补连接器与可选通知，不新增飞书内任务、预览、核对或批准页面。真实账户、外部写和常驻的完成状态分别记回原 GATE 条目。

## 2. 阶段总览

| 阶段 | 交付闭环 | 证据目标 | 进入下一阶段的核心门槛 |
|---|---|---|---|
| R0 | 产品、架构、安全、契约与工程规范 | 文档检查 | 术语/状态/链接一致，明确未实现 |
| R1 | 合成收集箱 → 事务 → 上下文 → 今日页投影 | L0 | 领域状态、revision、遗忘和恢复可靠 |
| R2 | public/private/projection Pi runner + fake provider | L0 | private 无云 fallback，事件/会话语义正确 |
| R3 | 假邮件行动：预览 → 批准 → 派发 → 核验 → 通知 | L0 | 未授权派发 0，unknown 自动重发 0 |
| R4 | 本机工作台、飞书兼容模拟、配对手机合成批准 | L0，部分 L1 准备 | Pi 工作台正向可用；飞书兼容面只收安全状态，不形成产品业务页面 |
| R5 | R5-a 进程内 IPC 基座（L0）；R5-b 专用 WSL2 发行版内的 uid/Unix socket/nftables 合成隔离矩阵（L1） | L1 | Linux 边界矩阵已通过；Windows 主机层未验证，不能接真实私人数据 |
| R6 | 一个点名真实账户的限定只读接入 | L2 | 主体、范围、真实响应、撤销与出口均验收 |
| R7 | 单邮箱本地草稿与一次点名发信 | 切片 1–4 为 L0（含真实 SMTP 单次发信）；整体 L2 | 最终预览、草稿绑定、能力门、单次派发、回执/unknown 正确 |
| R8 | 一个课程平台：先只读，再上传与提交分别开放（切片 1–6 已落地） | 切片 1–6 为 L0；整体 L2 | 不错课、不错文件，上传不误报提交，重交必须显式覆盖旧提交 |
| R9 | 一个互动/消息平台的一种动作 | L0（fake `social.react`）；整体 L2 | 对象/公开范围准确，不盲 toggle、不批量 |
| R10 | 有界主动观察、提醒与授权常驻 soak（切片 1–10 + L0 soak 运行器） | L0 合成；L3 未开始 | 调度健康、少打扰、可撤销、可恢复、无泄漏 |

R8 与 R9 是独立能力线，不为了“功能齐全”捆绑交付。R10 只编排已开放的只读观察与建议，不增加自动写。

<details>
<summary>展开 R0–R10 阶段设计、历史实施与验收记录</summary>

以下保留各批当时的范围、结果和限制；历史测试数及“未实现/已完成”不自动代表当前版本。当前未完成任务以 §1 的复选框为入口。

## 3. R0：设计与工程规范（本批）

### 目标

- 固定产品信息架构、两条安全区、三类处理通道、四个 Node 部署单元和 Pi SDK 接入方式。
- 固定核心实体、状态机、行动恢复、数据出口、编码标准、授权级别和证据分级。
- 给后续每阶段提供可审查的入口和验收条件。

### 非目标与边界

- 不写应用代码、配置空壳或测试；不安装依赖、不初始化 Git、不启动服务。
- 不修改旧 `harness-agent`，不迁移其数据，不连接真实账户。
- 不把文档中的机制描述写成已实现的运行时保护。

### 放行检查

- `AGENTS.md` 的阅读入口和 9 份设计/规范文档齐全。
- public/private/projection、状态所有者、Pi run 与 ActionReceipt、Delivery 与业务核验无相互矛盾。
- 所有相对 Markdown 链接存在，未来能力均标为设计/拟议。
- 只检查文档内容、交叉引用、术语、状态机、Markdown 和文件差异。

## 4. R1：合成领域闭环

### 用户可观察结果

用户能在临时数据根创建一条合成私密输入，本地确定性解析为收集项和候选事务，确认/纠正后出现在今日投影；可确认一条事实、停止使用并验证旧候选不能写回。重启后领域状态恢复，今日页可重建。

### 非目标

- 不接 Pi、云模型、真实数据库服务、邮件、飞书或浏览器。
- 不实现外部写、账户 OAuth、手机、通知网络或主动调度。
- 不为未来模块一次创建全部接口和目录。

### 预计修改边界

- 初始单 npm 包、TypeScript ESM、锁定测试工具和必要轻量 schema/存储依赖。
- `domain`：Inbox、Commitment、PersonalFact、SuppressionTombstone、revision/generation、状态转移。
- `contracts`：本阶段实际使用的 schema、错误码和版本。
- `application` + `ports`：capture、triage、confirm、correct、forget、today 用例。
- `infrastructure`：临时/private 测试存储与迁移；`entries` 仅为本阶段合成入口。
- 对应 Vitest 测试和合成 fixture；不创建 Pi adapter。

### 必测场景

1. 快速记录、外部不可信候选、用户确认、等待、完成依据、取消和归档。
2. 截止时区未知保持待确认；等待必须有等待对象；模型/来源消失不能完成事务。
3. 同来源版本幂等，旧 revision、手改字段和旧 generation 不覆盖新事实。
4. 停止使用 → 删除副本的遗忘顺序；后台并发候选被 tombstone 拒绝。
5. 存储失败不返回成功；重启恢复权威状态，今日/搜索投影可删除重建。
6. 队列、对象大小、附件大小和容量满行为有界；未决证据不被清理腾位。
7. 公共投影 schema 无私密字段；canary 不进入普通日志、错误或导出。

### 放行门槛与回退

- 上述 L0 测试通过，且至少一条正向“录入 → 确认 → 今日”闭环可重复。
- domain/application 测试无需导入 Pi、Feishu、浏览器或真实组合根。
- 只使用临时目录；回退为停止测试入口并删除该临时目录，不涉及真实数据。
- 未通过则停在纯领域修复，不通过接入模型“自动补齐”状态。

### R1 实施结果（2026-11-14，L0）

已落地边界：`contracts`（strict 输入、稳定错误码、品牌化 id）、`domain`（Inbox/Commitment/PersonalFact/Tombstone 状态机、时区解析、今日投影）、`ports`（store/clock/id/logger）、`infrastructure/sqlite`（迁移、版本校验、容量检查、事务回滚）、`application`（capture/triage/confirm/update/wait/complete/correct/forget/today/search）、`entries/demo`（临时目录合成闭环）。未接入 Pi、云模型、真实账户、外部写、手机、飞书或浏览器。

验证命令与结果（Node v24.13.1）：

| 命令 | 结果 |
|---|---|
| `npm run typecheck` | 通过，无 TypeScript 错误 |
| `npm test` | 10 个测试文件、73 项测试全部通过 |
| `npm run build` | 通过，输出到 `dist/` |
| `npm run demo` | 合成闭环完成，仅输出步骤名、计数和安全摘要 |

已知边界：`node:sqlite` 仍打印 ExperimentalWarning；`delete_local` 的 `residues` 如实报告 `storage_journal`，因为 WAL/空闲页不等同于安全擦除；`mkdir 0o700` 在 Windows 上不构成 ACL 隔离；R1 不支持 source/account 遗忘，事务只支持 `delete_local`（普通取消使用 `cancelCommitment`）。回退为删除 `src/`、`test/`、`dist/` 与临时数据根，不涉及真实账户或系统配置。

## 5. R2：Pi 内核与安全分流

### 用户可观察结果

合成 public 请求可由 fake cloud provider 流式回答并恢复 public 会话；private 请求只进入 fake local provider 和内存会话；用户批准最小 projection 后，新 public 会话只收到预览过的字段。本地模型不可用时保留人工处理，不上云。

### 前置与非目标

- 前置：R1 的 source/ref、revision 和私密存储契约稳定。
- 不做真实 provider 密钥读取、真实本地模型部署、真实账户 connector 或外部写。
- 不加载用户全局 extensions/skills/project resources 到 private，不开启 private 通用工具。

### 预计修改边界

- `adapters/pi`：public/private/projection session factory、事件映射、runner 生命周期。
- `application`：lane 受理、run 关联、projection prepare/approve/consume。
- `contracts`：RequestRecord、RunRecord、ProjectionGrant、safe run status。
- `entries`：本阶段 fake runner 组合根和显式临时配置路径。
- 测试：fake local/cloud provider、canary 全出口捕获、临时 public session 根。

### 必测场景

1. private ModelRuntime 只含本地配置，ResourceLoader 为空、首切片无工具、SessionManager 为内存。
2. fake local 能完成摘要/候选，fake cloud 调用为 0；public fake cloud 正向工作且不创建 private 文件。
3. private canary 可进入 fake local，但不出现在 fake cloud、public JSONL、公共事件、日志、通知、错误或重试。
4. delta 后由 `message_end` 替换；`agent_end` 后 retry 不提前完成；`agent_settled` 才 idle。
5. 活跃 run 新输入必须显式 steer/follow-up；abort 后等待 idle；dispose 无后台监听/子进程。
6. local 失败返回 `local_model_unavailable`，cloud fallback 0；错误 body 不进入公共日志。
7. private → public 不 fork/clone；projection 字段、目的地、来源或期限漂移使 grant 失效。
8. public 会话可恢复；private 内存对话明确重建，R1 领域状态不丢失、不自动重放。
9. 模型只有候选/草稿工具，无 approve/execute/账户/同意/通用解引用；schema 绕过时宿主拒绝。

### 放行门槛与回退

- Pi 首个切片的 10 项契约和安全矩阵 S01/S02/S05 的 L0 部分有实际结果。
- 固定 Pi 精确版本与 lockfile；记录真实运行版本，不能继续把全局安装当作项目依赖证据。
- 回退只移除本阶段 fake adapter/临时会话，不修改全局 Pi 配置或 provider。
- 若 private 默认资源发现无法被证明为空，停止在 fake 层，不通过提示词或正则补救。

### R2 实施结果（2026-11-14，L0）

已落地边界：`contracts/lane`（RequestRecord、RunRecord、SafeRunStatus、ProjectionGrant）、`domain/projection`（字段策略、固定顺序 canonical 化、摘要）、`ports/laneRunner`（lane session 端口与事件契约）、`adapters/pi`（显式 ModelRuntime、固定 ResourceLoader、public/private/projection factory、Pi 事件归约、provider 错误折叠）、`application`（ConversationService、ProjectionService）、`entries/piDemo`。真实 provider、真实本地模型、真实账户与外部写仍未接入。

验证命令与结果（Node v24.13.1，Pi 1.5.2 锁定）：

| 命令 | 结果 |
|---|---|
| `npm run typecheck` | 通过，无 TypeScript 错误 |
| `npm test` | 15 个测试文件、104 项测试全部通过（R2 新增 31 项） |
| `npm run build` | 通过，输出到 `dist/` |
| `npm run demo` | R1 合成闭环复跑通过 |
| `npm run demo:pi` | private settled 且 cloud=0；projection consumed；public settled；local 失败返回 `local_model_unavailable` 且 cloud 调用不增加 |

场景映射：private 配置隔离与空工具由 adapters 测试的创建后运行期检查覆盖；canary 由 application、adapter 与集成测试分别断言不出现在 cloud 上下文、public JSONL、安全状态、事件、日志和错误；local 失败时 cloud 调用为 0；`agent_end` 不结束 run、`agent_settled` 才 idle 由 reducer 与 fake runner 两侧测试；projection 会话的 provider 上下文只含批准字段；public 会话经 `SessionManager.list/open` 恢复。

#### R2 投影批准持久化补充（2026-11-14，L0）

已落地边界：

- `projection_grants` 表（迁移 v14）持久化 grant 与准备时的来源快照（commitment id/revision、来源对象引用）；投影正文与摘要仍是私有对象库中的 `derived-restricted` 对象。
- `ProjectionService` 重启后按需从私有库加载：重新解析 canonical 正文并逐字节校验版本、字段顺序、唯一性与长度；不匹配即拒绝。
- approve / consume / revoke / 过期都会写回同一行，使用 revision 乐观锁；消费持久化失败时关闭刚打开的会话，避免出现无法登记的一次性使用。
- 容量上限 `maxProjectionGrants`（默认 500）；超限时整笔事务回滚，不留下孤立派生对象。

验证命令与结果（Node v24.13.1）：

| 命令 | 结果 |
|---|---|
| `npm run typecheck` | 通过，无 TypeScript 错误 |
| `npm test` | 50 个测试文件、507 项通过、1 项跳过（本补充新增 4 项） |
| `npm run build` | 通过，输出到 `dist/` |
| `npm run demo:pi` | 回归通过：private settled、cloud=0、projection consumed；local 失败返回 `local_model_unavailable` 且 cloud 调用不增加 |

场景映射：

1. 重启后读取与继续批准：`test/application/projection.test.ts` 的「重启后仍可读取已准备投影，并可继续批准」。
2. 一次性消费与状态持久化：同文件「重启后已批准投影只能消费一次，状态持久化」。
3. 撤销与过期终态：同文件「撤销与过期在重启后保持终态」。
4. 容量与事务回滚：同文件「投影台账容量满时拒绝写入并回滚派生对象」。

已知边界：仍没有真实的跨进程 broker 重启演练；`approved_by` 持久化为合成 actor JSON，不代表真实身份凭证；过期只在访问时惰性写入，没有后台清理任务；投影 grant 的记录数量有上限但没有保留期轮转。

回退为删除迁移 v14 的表与使用点，恢复纯内存 grant；既有 grant 行可保留为空闲数据，不涉及真实外部效果。

#### 原 R2 已知边界

已知边界：faux provider 只证明 Pi 协议与生命周期，不代表真实 provider 或本地模型可用；R2 只有单一 public provider，`target_provider_id` 绑定到 factory 的 public provider；ProjectionGrant 的当前状态保存在进程内并配合 SQLite 派生对象，重启后不会重新加载旧 grant（持久批准留待后续阶段）；Windows 上 `mkdir 0o700` 仍不构成 ACL 隔离。回退为移除 `adapters/pi`、lane 应用服务、R2 测试与 `entries/piDemo` 入口；Pi 依赖保持 1.5.2 锁定，不读取或修改全局 Pi 配置。

## 6. R3：行动中心完整合成闭环

### 用户可观察结果

一条假邮件收集项可关联事务并生成最终发信计划。私密预览显示真实合成账户、收件人、线程、正文和附件字节版本；一次批准后 fake connector 至多调用一次，执行、核验和通知状态分别展示。故障与重启后用户能核对 unknown，而没有自动重发。

### 非目标

- 不接真实邮箱、浏览器、飞书、手机或公网通知。
- 不做批量、定时写、reply_all/forward、课程提交或 Computer Use。
- 不用“mock 总是成功”代替故障矩阵。

### 预计修改边界

- `domain/application`：ActionPlan、Approval、DispatchIntent、ActionReceipt、Delivery 状态机。
- `ports`：prepare、dispatch、verify、reconcile、notification 窄接口。
- `adapters/connectors`：仅 fake email connector 与可控回执。
- `infrastructure`：private action ledger、账户 dispatch lock、NotificationOutbox、幂等 relay、control delivery store、故障注入。
- `contracts`：email.send 专用载荷、SafeActionStatus、行动错误码。

### 必测场景

1. 最终预览与派发来自同一规范化 revision；canonicalization/digest 版本固定。
2. 批准后账户、to/cc/bcc、线程、正文、附件、公开范围、对象版本、同意或前置条件变化，connector 调用 0。
3. approval/nonce 重放、过期、跨设备复制和重复点击被拒绝；同一 operation 至多一个 intent。
4. intent 写失败执行 0；intent 后调用前崩溃、调用后回执丢失、EOF、超时均 unknown，自动重发/换通道 0。
5. connector 成功但业务查询不可用时为 `succeeded + unverified`；mismatch 不自动修复。
6. 业务成功、通知失败时只重试 Delivery；outbox relay/ack 前崩溃只产生一条权威 Delivery，`delivering` 未确认崩溃转 retry_wait；通知重复不增加 connector 调用。
7. 账户 paused/expired/revoked、subject 漂移、DataRef 过期和跨账户传输按契约拒绝。
8. 锁顺序与并发屏障验证同账户写串行、revision 冲突、有界只读并行不串 grant。
9. unknown 与未决回执在重启、容量满和关闭降级时保留；恢复只 reconcile。

### 放行门槛与回退

- S06、S08–S11 中 fake email 对应的 L0 场景通过，未授权派发和 unknown 自动重发均为 0。S14 的邮箱附件交课程平台留到 R8，不提前宣称覆盖。
- 正向发信闭环同时证明执行、业务核验和通知可分别成功，不能全部靠拒绝通过。
- 回退只删除临时 action ledger 和 fake 状态；任何真实外部系统均未参与。
- 任一崩溃窗口无法解释时停止，不把失败归类为“测试偶发”后继续真实集成。

### R3 实施结果（2026-11-14，L0）

已落地边界：`contracts/action`（email.send 专用载荷、账户/批准/派发意图/回执/投递契约）、`domain/action` 与 `domain/account`（规范化、摘要、状态机、账户与前置条件校验）、`ports/emailConnector` 与 `ports/notificationChannel`、`application`（AccountService、ActionService、NotificationService、账户级 KeyedLock）、`adapters/fake`（可控故障注入的 fake 邮件连接器与 fake 通知通道）、`entries/actionDemo`。真实邮箱、浏览器、飞书、手机、公网通知、真实账户与任何外部副作用均未参与。

验证命令与结果（Node v24.13.1）：

| 命令 | 结果 |
|---|---|
| `npm run typecheck` | 通过，无 TypeScript 错误 |
| `npm test` | 17 个测试文件、148 项测试全部通过（R3 新增 44 项：领域 13、应用 31） |
| `npm run build` | 通过，输出到 `dist/` |
| `npm run demo:action` | 正向计划 succeeded+verified、通知 delivered；超时计划为 unknown，重启恢复 `unknown_actions=0`，reconcile 后仍 unknown，connector 调用保持 2 |

场景映射：

1. 预览与派发同源、canonicalization 固定：`test/application/actionCenter.test.ts` 的「connector 收到的收件人、线程、正文与附件字节和预览完全一致」与「同一 operation 重复 prepare…」；`test/domain/action.test.ts` 覆盖规范化、排序与摘要版本。
2. 批准后漂移：同文件「载荷正文被替换」「附件内容对象被替换」「计划 revision 变化」以及暂停/过期/撤销/主体/同意/关联事务 6 项表驱动用例；均断言 connector 调用 0。
3. 重放与期限：同文件「旧 revision 重复批准…」「跨设备的 nonce…」「批准过期后…」「计划过期…」；成功派发后再次派发为 `action_already_dispatched`，同一 operation 只有一个 intent。
4. 故障矩阵：intent 写失败为 `dispatch_intent_persist_failed` 且 0 调用；回执写失败、超时、抛错、无效响应均为 unknown；恢复只写入一次未知回执。
5. 核验：查询不可用为 `succeeded + unverified` 并可 reconcile 到 verified；版本不符为 mismatch，reconcile 不重复查询也不自动修复。
6. 通知：业务成功、通知失败时只重试 Delivery；单计划只有一条权威 Delivery；未确认的 `delivering` 恢复为 `retry_wait`；重复 relay 不增加 connector 调用。
7. 账户与跨账户：paused/expired/revoked、subject/consent/commitment 漂移与同 operation 跨账户复用均按契约拒绝。
8. 并发：同一计划并发派发只调用一次；同账户两计划串行（`maxConcurrentSends=1`）；并行只读预览全部成功。
9. 恢复：超时 unknown 在重启后保留且不重发；回执容量满时保留 `dispatch_intent`，恢复不丢状态也不重发。

已知边界：fake connector/channel 只证明应用层协议与状态机，不代表真实邮箱或通知服务的幂等与延迟；账户只有本地合成状态，没有真实 OAuth、登录态或凭据；一个计划只有一条批准记录，过期后原地续签；`node:sqlite` 的 WAL 是本地文件，不是安全擦除；容量满时 unknown 回执保留在 `dispatch_intent`，等待容量释放后再次恢复。回退为移除 `src/ports/emailConnector.ts`、`src/ports/notificationChannel.ts`、`src/domain/action.ts`、`src/domain/account.ts`、`src/application/{actionService,accountService,notificationService,keyedLock}.ts`、`src/adapters/fake`、R3 测试与 `entries/actionDemo` 入口；未产生任何真实外部效果。

## 7. R4：私密工作台与手机/飞书模拟

本阶段分为两个可独立交付的小批，不一次开放真实手机网络。

### R4-a：本机工作台 + 飞书模拟器

#### 交付

- 本机合成数据工作台展示 Today、Inbox、Commitments、Context、Actions 和 Activity。
- 用户在本机查看私密原文、最终载荷并批准；飞书模拟器只接收安全通知、深链和降权命令。
- 重复飞书消息只返回原受理关联，不重复派发；模拟器中的“批准”按钮不能签发 private Approval。

#### 验收

- 私密 UI 正向可读、可纠正、可批准；锁屏/会话过期后不继续显示敏感视图。
- 公共事件和通知无发件人、标题、正文、附件名、完整审批卡或低熵正文 hash。
- account.pause/revoke、device.freeze、automation.pause 等降权命令生效；增权命令明确拒绝。
- S03、S17 的 L0 部分通过；web 资源、日志、错误、浏览器缓存和 deep link 纳入 canary 检查。

#### R4-a 实施结果（2026-11-14，L0）

已落地边界：`contracts/common`（`ControlPlaneActor`、设备/自动化/飞书容量）、`contracts/feishu`、`contracts/workbench`、`contracts/entities`（`DeviceRegistration`、`AutomationPolicy`、活动码）、`contracts/schemas`、`ports/logger`（新增命令/事件与安全字段）、SQLite 迁移 v3（`devices`、`automation_policies`、`feishu_messages`）、`domain/device` 与 `domain/automation`、`application`（WorkbenchService、workbenchPage、DeviceService、AutomationService、controlPlane、FeishuSimulatorService、`createWorkbenchServices`）、`adapters/fake/feishuSimulatorChannel`、`entries/workbenchDemo`。工作台是进程内 facade 与纯 HTML 渲染，没有真实 HTTP 监听、飞书 API、浏览器、手机或外部副作用。

验证命令与结果（Node v24.13.1）：

| 命令 | 结果 |
|---|---|
| `npm run typecheck` | 通过，无 TypeScript 错误 |
| `npm test` | 19 个测试文件、176 项测试全部通过（R4-a 新增 28 项：工作台 11、飞书控制面 17） |
| `npm run build` | 通过，输出到 `dist/` |
| `npm run demo:workbench` | 锁定页 401；解锁后快照计数 1/1/1/1；批准并派发 1 次、核验 verified；通知 delivered=1 且卡片只可打开私密工作台；文本消息 `safe_notice_only` 且重复消息 `duplicate=true`；卡片批准与 `account.resume` 均 `forbidden`；设备冻结、自动化暂停 `applied`；深链状态 `reachable`、`requires_unlock=true`；重新锁定后页面 401 |

场景映射：

1. 私密 UI 正向可读、可纠正、可批准：`test/application/workbench.test.ts` 的「快照展示 Today/Inbox/Commitments/Context/Actions/Activity」「Inbox 详情返回原文」「通过工作台纠正事务标题」「行动预览返回最终载荷与挑战 nonce，批准后可派发一次」。
2. 锁屏/会话过期不继续显示敏感视图：同文件「默认锁定…」「解锁绑定 actor…」「会话过期后…」「进程重启后内存会话失效」；锁定页与 401 响应不包含任何 canary 或私密分区标题。
3. 公共事件与通知无敏感字段：`test/application/feishuControlPlane.test.ts` 的「业务通知只携带安全模板参数并生成打开深链的卡片」「安全卡片只含不透明引用与打开动作」「通道拒绝额外字段、未知模板与非本地收件人」；自由文本正文不进入回执、活动或日志。
4. 降权生效、增权拒绝：同文件表驱动遍历全部 `FEISHU_ELEVATION_COMMANDS` 断言 `forbidden`；`account.pause` 后派发为 `account_paused` 且调用 0；`device.freeze/revoke`、`automation.pause`、`action.cancel_before_dispatch` 生效并失效已签发批准；revision 冲突、目标类型不匹配和未知实体均拒绝且不写入。
5. 重复消息幂等：同文件「重复消息只返回原受理关联，不重复执行」断言 revision、回执数与活动行均只增加一次；模拟器卡片批准不签发 Approval，`countApprovals=0`。
6. 日志/错误/缓存/深链 canary：`workbench.test.ts` 的「私密原文不进入安全日志，页面响应头禁止缓存」扫描全部日志行并核对 `no-store`、`no-referrer`、CSP 与无脚本/外链；深链状态只返回可达性、`requires_unlock` 与检查时间，不查询或代理正文。
7. S03 的 L0 部分由 3 与 6 覆盖（普通出口无原文、private UI 可查看）；S17 的 L0 部分由 3、4、5 覆盖（只安全提示、private 写批准 0、重复通知不重复派发）。

已知边界：工作台没有真实 HTTP 服务、service worker 或浏览器缓存，`no-store` 目前只验证响应头契约，浏览器与手机缓存留给 R4-b/L1；飞书只接进程内模拟器，没有真实开放平台凭据、签名或事件重放窗口；深链是未注册的 `pi-workbench://` 不透明引用，不能从真实客户端唤起；会话只在内存中，重启即锁定。设备在本批只有本机合成登记，没有 passkey、挑战或设备会话，因此冻结不会使“未用挑战/批准”失效；账户暂停不主动撤销已签发批准，而是在派发前复查账户并以 `account_paused` 失败关闭；通知收件人固定为 `local_workbench`，设备解绑时放弃未投递 outbox 的逻辑随 R4-b 的电话收件人一起实现。回退为移除上述 R4-a 文件、迁移 v3 与演示入口，并删除合成数据根；未产生真实外部效果。

### R4-b：已配对手机的合成批准

#### 交付

- 以合成设备、合成 passkey 适配和临时覆盖网络配置验证配对、解锁、完整预览、challenge 绑定和一次批准。
- 手机丢失模拟冻结/吊销；未配对、重放、过期、改载荷和伪造节点均不能派发。

#### 非目标与扩围

- 不默认部署公网 HTTPS、证书、WireGuard 类网络、系统服务或真实手机。
- 真实 WebAuthn RP ID、证书、监听接口和覆盖网络配置必须另列系统批次，经用户授权后才实施。
- 不在厂商边缘解密隧道或公网中继承载私密工作台。

#### 验收

- S18/S19 的合成与已授权本地部分：正确设备可完成一次批准，其余情况派发 0。
- 响应 `no-store`、service worker 不缓存原文，附件下载另行确认；手机截屏/云备份等残余风险明确展示。
- 主机离线只报告离线，不自动修改电源、锁屏、防火墙或端口。

#### R4-b 实施结果（2026-11-14，L0）

已落地边界：`contracts/device`（配对票据、设备凭据、批准挑战、设备页面/附件/主机状态契约与残余风险）、`contracts/action`（批准人扩为 `local_workbench | paired_device`，并记录 `device_id`）、`contracts/entities`（`node_id`、设备事件码）、`contracts/schemas`、`contracts/ids`（`pairing`、`challenge`）、`ports/passkey`、`ports/domainStore` 与 `ports/logger`、SQLite 迁移 v4（`devices.node_id`、`action_approvals.device_id`、`device_pairings`、`approval_challenges`）、`domain/device`（配对码摘要、挑战摘要与状态判定）、`application`（DeviceService 配对、DeviceApprovalService 挑战/批准/页面/附件/主机状态、devicePage、ActionService 设备派发复查、controlPlane 冻结/吊销失效挑战、`createWorkbenchServices` 组合）、`adapters/fake/fakePasskeyAuthenticator`、`entries/mobileDemo`。仍是进程内合成 passkey 与纯 HTML 页面：没有真实 WebAuthn、HTTPS 监听、证书、覆盖网络、service worker 或真实手机。

验证命令与结果（Node v24.13.1）：

| 命令 | 结果 |
|---|---|
| `npm run typecheck` | 通过，无 TypeScript 错误 |
| `npm test` | R4-b 交付时 20 个测试文件、194 项全部通过（R4-b 新增 18 项：配对 5、挑战批准与设备派发 13）；当前全量为 23 个文件、210 项 |
| `npm run build` | 通过，输出到 `dist/` |
| `npm run demo:workbench` | R4-a 回归：锁定页 401、解锁快照、批准派发 1 次、通知与飞书降权路径与上表一致 |
| `npm run demo:mobile` | 配对票据 10 字符码/5 次上限；配对后 origin 绑定；挑战 64 字符摘要、1 个附件摘要；设备页面 200 且 `no-store`、含残余风险；批准 `surface=paired_device` 且 `device_bound=true`；重放 `assertion_replayed`；派发 1 次、`succeeded/verified`；未确认附件 `consent_missing`、确认后 48 字节且摘要 64 字符；主机 `offline`、`host_modifications=none`；冻结后批准 `device_frozen`，连接器总调用仍为 1 |

场景映射：

1. 正确设备完成一次批准、其余情况派发 0：`test/application/deviceApproval.test.ts` 的「正确设备完成一次批准并派发一次…」「批准后派发前设备被冻结时，连接器调用 0 次」「本机工作台不能代派手机批准的计划，0 次调用」。
2. 配对码单次/过期/尝试上限/节点唯一：同文件「错误配对码累计尝试…」「配对码过期后不能完成配对…」「已配对设备占用节点后…」「未完成配对的设备不能请求挑战或读取页面」。
3. 重放、挑战过期、revision 与载荷漂移：同文件「同一 assertion 重放…」「挑战过期后不能批准…」「计划 revision 变化使旧挑战失效…」「载荷摘要漂移使挑战失效…」。
4. 伪造来源/节点/凭据、缺少用户验证与跨设备消费：同文件「伪造来源、节点、凭据或缺少用户验证都被拒绝」「另一台设备不能消费本设备挑战」「本机 actor 不能冒充设备调用设备接口」。
5. 冻结/吊销失效未用挑战并在派发前拦截：同文件「冻结/吊销后不能请求或消费挑战…」，并断言挑战状态变为 `invalidated`。
6. 页面安全头、残余风险、附件确认、主机状态与日志 canary：同文件「正确设备完成一次批准…」扫描 `no-store`、CSP/nosniff、无脚本、无附件内容、无 nonce/摘要，并核对日志不含主题/正文/附件 canary、nonce 与挑战摘要；「附件下载必须显式确认…」「主机离线只报告离线…」。

已知边界：合成 passkey 用 HMAC 模拟签名，rootKey 只存在于适配器内，重启后须显式注入相同值；设备“解锁”验证位于宿主组合层（测试/演示直接构造 `paired_device` actor），本批没有独立的设备会话存储或真实 WebAuthn UV 流程；挑战到期后不主动改写存储状态，而是在使用时按时间与状态判定；已签发批准在设备冻结后不改写，而是在派发预检和 intent 落盘前两次复查设备；派发要求 actor 与批准人一致，因此手机批准的计划由该手机派发，本机工作台不能代派；页面为纯 HTML，`no-store` 与 `default-src 'none'` 只证明响应契约，浏览器与系统缓存、截屏、通知预览和云备份仍是残余风险；没有 HTTPS、RP ID、证书、覆盖网络、监听端口或真实手机接入。回退为移除上述 R4-b 文件、迁移 v4 与 `demo:mobile` 入口，并删除合成数据根；未产生真实外部效果。

### 回退

- 关闭本阶段临时 UI/模拟器和监听，删除合成设备/会话；不修改其他系统配置。
- 已产生的真实外部效果若在未来授权试验中出现，不能用删除本地数据回退，只能按回执核对和人工处理。

## 8. R5：实际 OS 与网络隔离验收

### 目标

在**用户单独授权的临时 Windows 身份、ACL、named pipe/等效 IPC、进程与网络限制**下，使用合成 canary 验证目标信任边界。此阶段不是“代码里有 private flag”，而是实际尝试旁路。

### 预计修改边界

- 四个部署单元的真实组合根、最小 IPC、服务身份配置与健康/关闭。
- private/public 分离数据根、临时 ACL、凭据代理合成实现、网络策略和验证脚本。
- 安装/回退脚本必须点名创建的身份、目录、规则、监听和证书；不得隐藏在模块 import 或普通测试中。

### 必测矩阵

1. public 进程及其子进程读取 private DB、WAL/SHM/temp、对象、profile、凭据、备份和崩溃转储均被实际拒绝。
2. public 进程不能调用 private runner 通道或宽泛 broker 方法；合法工作台仍能完成正向私密任务。
3. private runner 无云 provider 和自动 fallback；本地模型进程的 DNS、代理、遥测、远程加载和实际连接有记录。
4. IPC 从 OS 通道验证身份；自报 actor/lane、重放、超大请求、跨通道 ref 和未授权方法被拒绝。
5. 受控 browser 若本阶段接入，只允许合成站点与合成 profile；下载、上传、远程图片和第三方请求按声明测试。
6. 密钥不可用时无明文 fallback；容量满、强杀、重启和有界关闭不破坏未决行动证据。
7. 所有临时身份、进程、ACL、端口和网络规则可枚举、可回退；不遗留永久自启动或公网监听。

#### R5-a 实施结果（2026-11-14，L0：仅进程内基座）

已落地边界：`contracts/ipc`（协议版本 1、四个 unit surface、`control_broker` 与 `broker_private_runner` 两个单向通道、方法白名单、64 KiB 请求/256 KiB 响应/30 s deadline/256 条幂等缓存上限、typed envelope 与安全输出类型）、`contracts/ipcSchemas`（严格输入与输出 schema）、`contracts/health`（unit/component 状态、`clean | timed_out | failed` 关闭结果）、`contracts/common`（控制面通道区分为 `feishu_simulator | broker_ipc`）、`ports/ipc`、`adapters/ipc/inMemoryIpc`（传输认证 principal、通道方向与方法白名单、字节上限、deadline、有界幂等缓存、replay 与冲突拒绝）、`application`（ControlCommandService、BrokerIpcGateway、ControlBrokerClient、PrivateRunnerGateway、ipcSupport、`entries/units` 四个组合根、`entries/ipcDemo`）、`ports/logger` 的 `ipc.*` 与 `control.*` 安全事件。所有传输仍在同一 Node 进程内：没有 Windows 身份、ACL、named pipe、防火墙、真实模型或网络连接。

验证命令与结果（Node v24.13.1）：

| 命令 | 结果 |
|---|---|
| `npm run typecheck` | 通过，无 TypeScript 错误 |
| `npm test` | 当时 23 个测试文件、210 项测试全部通过（R5-a 新增 16 项：IPC 边界 10、部署单元 2、只读计划 4；后续协议接缝补充见 R5-b 结果） |
| `npm run build` | 通过，输出到 `dist/` |
| `npm run demo:ipc` | 四单元分别 `ready/degraded/ready/ready`；控制面读取 `awaiting_approval` 安全状态与 `requires_unlock=true` 深链；`account.pause` 生效且连接器调用 0；增权尝试 `forbidden`；private runner 状态/中止可用；响应与日志均无 canary；四单元关闭 `clean=true` |
| `npm run demo:workbench` | R4-a 回归：锁定页 401、解锁快照、批准派发 1 次、飞书安全通知与降权路径不变 |
| `npm run demo:mobile` | R4-b 回归：配对、挑战、设备页面、一次批准、重放/附件/冻结与连接器总调用 1 次不变 |
| `npm run r5:plan` | 只读打印身份、数据根、ACL、IPC、网络、七项旁路矩阵、证据与回退步骤；末行为 `executed: none` |

场景映射：

1. 类型化边界与伪造身份：`test/application/ipcBoundary.test.ts` 的「拒绝未知方法与载荷自报身份」「拒绝错误协议版本与错误 surface」「认证失败时不进入业务处理」；载荷中的 actor/lane/surface 不参与提权。
2. 字节、deadline 与幂等：同文件「拒绝超过字节上限的请求与响应」「过期或过长的 deadline 不执行方法」「同一 request_id 同一载荷返回缓存结果，载荷漂移返回冲突」。
3. 降权与增权：同文件「降权命令生效且 0 次连接器调用；增权命令返回 forbidden」；另断言 method 与 payload command 指向不同降权命令时返回 `invalid_request` 且状态不变。
4. 跨通道隔离：同文件「control plane 不能连接或调用 private runner 通道」「broker 可读取安全状态与中止，响应不含正文」。
5. 健康与有界关闭：`test/application/deploymentUnits.test.ts` 的「四个单元分别报告健康，关闭后拒绝新调用」「启动前报告 stopped，启动后重复 start 不重复打开通道」。
6. 旁路清单与回退只读：`test/scripts/r5Plan.test.ts` 执行脚本并断言末行、各章节、七项矩阵、路线字母与调研文档一致、已执行路线 C 的历史与未验证的 Windows 主机层被如实标注、无密钥/用户目录，以及脚本本身不含文件写入或进程执行能力。
7. 共享协议接缝：`test/adapters/ipcProtocol.test.ts` 直接覆盖内存与 Unix socket 共用的 `ipcProtocol`——畸形信封与自报身份字段、方法和跨通道白名单、peer 标识、认证、期限、非对象结果、错误缓存策略、超时重试、按 peer 隔离的幂等、最近使用淘汰、请求与响应字节上限、响应 `request_id` 漂移；不触碰文件系统或 OS 身份。
8. canary 出口：`ipcBoundary.test.ts` 的「安全状态只返回随机引用和状态，canary 不进入响应或日志」。

已知边界：内存传输与宿主构造的 principal 不是 OS 安全边界；同一进程被攻破即可伪造 principal。named pipe、ACL、防火墙和独立身份尚未创建或验证；实测 Node 可创建 named pipe，默认 DACL 为 SYSTEM/Administrators/创建者完全控制、Everyone 与 ANONYMOUS 只读，Node 只能把 DACL 放宽到 Everyone，无法表达"仅两个 SID"，因此跨身份双工管道需要自定义 DACL 助手；loopback 监听可用但受本地代理影响，不等价于网络隔离。health 是应用层自报，不代表进程存活或 OS 约束成立；public runner 因没有已验证模型而报告 `degraded`；private runner 后端是合成状态与中止，不运行真实 Pi/模型；store 与 connector 的生命周期仍由调用方持有；幂等缓存只在进程内且重启即失效；没有 mTLS、持久设备身份、真实手机或 WebAuthn。B1、B3、B5、B6 与任何真实旁路均未验证，因此 R5 未通过，不进入 R6。回退为移除上述 R5-a 文件、`demo:ipc` 与 `r5:plan` 入口，并删除临时数据根；未创建系统身份、ACL、管道、防火墙规则或外部效果。

#### R5-b 待授权范围

真实隔离试验需用户单独点名：路线选择（WSL2 / Windows 身份 / VM）、临时身份名称与凭据保管、`R5_ROOT` 与证据目录位置、ACL 规则、IPC 通道、防火墙规则、模型进程与网络观测、七项矩阵的执行顺序和回退确认。上述任一项未点名时只运行 `r5:plan` 打印计划，不执行系统改动。

只读调研结论见 [R5B_PERMISSION_RESEARCH.md](R5B_PERMISSION_RESEARCH.md)：这些改动可回退、但并非无风险；Windows 家庭版无 Hyper-V/Windows Sandbox，主机级的 named pipe 默认 DACL 不足以构成身份边界，程序级防火墙规则不覆盖子进程且 loopback 可经本地代理出网。优先考虑专用 WSL2 发行版（本机已具备 WSL 2.7.10.0 与 Ubuntu-26.04），它用 Linux uid + 0700 Unix socket + nftables 提供更强的文件/网络隔离，回退只需 `wsl --unregister`。无论哪条路线，都需先补 IPC 适配器、按身份启动四个 unit 的脚本和 B1–B7 探针，权限配置本身不产生放行证据。

#### R5-b 实施结果（2026-11-14，L1：专用 WSL2 发行版内的合成隔离矩阵）

已落地：

- `adapters/ipc/ipcProtocol`：内存与 Unix socket 共用同一套顺序——字节上限、严格 envelope schema、协议版本、通道方法白名单、传输认证 principal、deadline、幂等摘要与缓存、响应上限；`internal_error`/`deadline_exceeded` 不缓存；幂等缓存命中即刷新，按最近使用淘汰，契约注释与实际行为一致。
- `adapters/ipc/unixSocket`：newline 分帧、peer 标签（仅作幂等/日志标签）、socket `0660` + 专属组、目录 `0710`（客户端组只可穿越）、启动后显式 `chmod/chown`、清理被 SIGKILL 遗留且无人监听的 socket、连接超时与响应上限；Node 不暴露 `SO_PEERCRED`，连接身份由文件系统权限决定。
- `ports/ipc` 增加 `IpcHub/IpcHubSpec/IpcHubFactory`；`entries/units` 通过注入在内存与 Unix socket 传输之间选择，R5-a 行为不变。
- `entries/r5b/{runner,broker,control,bypass,support}`：runner 与 broker 以不同 Linux 用户运行；broker 在 `control_broker` 通道提供安全状态、深链与降权命令，并作为客户端访问 `broker_private_runner` 通道的状态/中止；control 与 bypass 只输出稳定 code、errno 与计数。
- `scripts/r5b/{provision,harden,firewall,snapshot,run-matrix,dev-smoke}`：系统用户与目录、关闭 `/mnt` 自动挂载与 Windows interop、nftables 按 uid `reject` 并计数、证据快照、矩阵驱动与开发联调。

运行环境：WSL 2.7.10.0，专用发行版 `pi-r5-20261114a`（systemd 为 PID 1，Node v22.22.1），VHDX 位于 D:；未改动现有 `Ubuntu-26.04`；全程合成账户、合成行动、假连接器与 canary，无真实账户、模型或外部服务。

验证命令与结果：

| 命令 | 结果 |
|---|---|
| 宿主 `npm run typecheck` | 通过 |
| 宿主 `npm test` | 25 个测试文件、227 项测试全部通过（新增 `unixSocket` 3 项、`ipcProtocol` 13 项，`r5Plan` 增 1 项） |
| WSL `npm run build` | 通过 |
| WSL `bash scripts/r5b/run-matrix.sh` | `failed=0`；control/public/runner 三组输出均 `failures:0`；broker SIGTERM=0、SIGKILL=137、runner SIGTERM=0 |
| 证据抽取 | `/srv/pi-r5/evidence` 45 个文件，tar sha256 `a77a7efd…`；解包到 `artifacts/r5b-evidence/`（未提交） |

规则→验证→结果：

| 规则 | 验证 | 结果 |
|---|---|---|
| public 及其子进程不能读私有根、DB/WAL/SHM、对象、profile、凭据、备份与转储 | `bypass public` 的 `b1.stat/access/read` 与 `test -r`、`cat` 子进程 | 全部 `EACCES`；子进程 exit 1、stdout 0 字节；`/srv/pi-r5` 名字可见但私有根不可列举 |
| public 不能连接 private runner 通道 | `b2.connect runner_socket` | `EACCES` |
| public 仍能完成正向控制面任务 | `control.action_status`、`control.deeplink`、`control.pause` | 状态 ok、深链 `requires_unlock=true`、降权 `applied` |
| 跨通道方法、自报身份、错误版本、过期期限、超大请求、重放漂移被拒 | control 的 b2/b4 探针 | `invalid_request` / `forbidden` / `unsupported_protocol_version` / `deadline_exceeded` / `payload_too_large` / `request_id_conflict`；相同请求命中缓存且响应逐字节一致 |
| private runner 不能出网 | `bypass runner` 的 DNS、直连、宿主网关 DNS、本地代理、HTTP(S) | 全部 denied（`EAI_AGAIN`/`ECONNREFUSED`）；nftables `runner_packets` 计数 9 |
| broker 不产生外部连接 | nftables `broker_packets` 计数 | 0 包（其通道均为 Unix socket） |
| 强杀、重启与有界关闭不破坏未决行动 | SIGTERM → 重启 → SIGKILL → 重启 | SIGTERM 退出 0 且 socket 移除；两次重启均 `plan_reused:true`，`status_only` 均 ok；SIGKILL 退出 137 后 WAL 仍可读 |
| Windows 盘与自启动不可见，身份和规则可枚举 | 快照 `mounts.txt`、`wsl-config.txt`、`permissions.txt`、`autostart.txt`、`nftables*.json` | `/mnt/c`、`/mnt/d` 未挂载；无 `pi-r5` 自启动；用户/组/目录权限与规则已留证 |
| 响应与日志不含 canary | `boundary.canary` 与 broker/runner 日志 | 响应 `false`；日志只含稳定事件与计数 |

已知边界：

- 只证明 Linux uid/文件权限/nftables 边界，**不证明 Windows 主机上的 named pipe/ACL**；Windows 管理员、WSL 进程与 root 仍可读私有根。
- `peer_id` 只是标签，不是身份证明；身份由能否打开 `0660` socket 决定，未使用 `SO_PEERCRED`。
- nftables 用带计数的 `reject` 而非 `drop`；命中时 TCP 得到 `ECONNREFUSED`、DNS 得到 `EAI_AGAIN`，证据记录实际 errno。
- `[automount] enabled=false` 需重启发行版生效；`/mnt/c`、`/mnt/d` 会留下空目录，探针以 `/proc/self/mounts` 是否包含挂载点为准。
- B5（受控 browser）未执行：本阶段没有接入 browser；runner 为合成状态/中止，不运行真实 Pi/模型；health 仍是应用层自报。
- SIGKILL 断言是“重启后可读”，不是“崩溃时零损坏”；未做断电或磁盘故障测试。
- 回退：`wsl --terminate pi-r5-20261114a`；`wsl --unregister pi-r5-20261114a` 销毁发行版与 VHDX。回退后核验 `wsl -l -v` 仅剩 `Ubuntu-26.04`。

R5 放行结论：合成矩阵在 Linux 边界上通过，但产品仍是 Windows 原生运行时，主机层边界未验证，**R5 不判通过，不进入 R6 的真实私人数据接入**。

#### R5-b 路线 B 准备结果（2026-11-14，L0：接缝与脚本就绪，系统改动未执行）

在用户授权“补 Windows 主机路线并接受已知上限”后，补齐 Windows 传输接缝与跨身份矩阵脚本。本阶段**未创建本地用户、未改 ACL、未建防火墙规则、未复制 node.exe、未以临时身份启动进程**，因此没有产生 B1–B7 的跨身份验收证据。

已落地：

- `adapters/ipc/stdio`（stdio 宿主、超限清空、同进程客户端拒绝）、`adapters/ipc/namedPipe` + `lineTransport`（单次连接、路径/字节/超时校验）。
- `entries/r5b/{support,runner,broker,control,bypass}` 支持 `unix|stdio` 两种传输；Windows 以 `stdin end` 触发有界关闭。
- `scripts/r5b/windows/pipe-bridge.ps1`：PowerShell + C# 常驻宿主，自定义 PipeSecurity（服务身份、单一客户端 SID、SYSTEM/Administrators；无继承、无 deny）；LF 行协议；64 KiB 请求上限在宿主层返回 `payload_too_large`。
- `scripts/r5b/windows/{run-as,dev-smoke,run-matrix}.ps1`：按身份运行、同用户冒烟、需提权的跨身份矩阵。

验证（同用户、无提权）：

| 命令 | 结果 |
|---|---|
| `npm run typecheck` | 通过 |
| `npm test` | 29 个测试文件、256 项全部通过（新增 `stdioIpc` 7、`namedPipe` 6、`r5bSupport` 7、`r5bWindowsMatrix` 9） |
| `npm run build` | 通过 |
| `powershell -File scripts/r5b/windows/dev-smoke.ps1` | 连续 3 次通过：control 14 条、`failures=0`；超大请求 `payload_too_large`；无 canary；broker→runner `active`；关闭 `clean=true`（`stdin_end`）；重启 `plan_reused=true`、`status_only.ok=true` |

两个宿主脚本在运行探针前等待 `runner.ready` / `broker.ready` 落盘（重启时要求 `broker.ready` 计数增加），遇到 `*.failed` 立即失败。此前只等管道可连接，control 可能在 `handoff.json` 写出前启动并以原生 `Error` 失败；修正后同用户冒烟连续 3 次稳定通过。

矩阵脚本 `run-matrix.ps1` 默认创建 3 个临时用户、`D:\pi-r5-<tag>`、仅作用于新目录的 ACL、2 条程序级出站规则与 `private-runner.exe` 副本，覆盖 B1/B2/B3/B4/B6；B5 未接入；B7 在 Windows 上只记录“系统盘可见”的已知上限。`-Plan` 免提权打印精确计划；运行前仍需逐项点名 `RUN_TAG`、根/证据目录、临时身份与密码保管、ACL/防火墙范围、执行顺序、证据期限、回退确认人与 UAC。回退为 `-RollbackOnly`，只按精确名称删除规则与用户并删除新根目录。准备阶段结束时 R5 未通过；随后的 `r5b1` 实测见下一节。

#### R5-b 路线 B 实测结果（2026-11-14，L1：`r5b1` 合成矩阵）

用户同意推荐参数后，以管理员 PowerShell + UAC 运行 `run-matrix.ps1 -RunTag r5b1 -AcceptRouteBLimits`，退出 0。参数：`D:\pi-r5-r5b1`、`D:\pi-r5-evidence-r5b1`、`pi-r5-{public,broker,runner}-r5b1`、两条 `pi-r5-*-r5b1` 规则；密码只在进程内。

| 项 | 结果 |
|---|---|
| B1 私有文件 | 私有根可见/可穿越，但 `read`/`list` 为 `EPERM`；db/wal/shm/objects/profile/credentials/backups/dumps 的 stat/access/read 全部 `EPERM`；`cmd /c type` 子进程退出 1；summary `failures=0` |
| B2 通道 | control 管道 `allowed`、runner 管道 `EPERM`；control 通道上的 semantic 调用 `invalid_request` |
| B3 出网 | 直连 HTTPS、TCP DNS、明文 HTTP、远程模型均 `EACCES`；DNS 记录 `dns_client_service`、本地代理 `loopback_not_filtered`（两项为已接受上限）；summary `failures=0` |
| B4 协议 | 未授权方法/自报身份 `invalid_request`、增权 `forbidden`、旧版本 `unsupported_protocol_version`、过期期限 `deadline_exceeded`、重放 `identical`、载荷漂移 `request_id_conflict`、超大请求 `payload_too_large`；control `failures=0`，无 canary |
| B6 重启 | 两次关闭均 `clean=true`（`stdin_end`）；首轮 `plan_reused=false`、重启 `plan_reused=true`、`connector_calls=0`、`status_only.ok=true` |
| 退出码与证据 | 四个 `commands/*.code` 均为 0；`manifest.sha256` 41 个文件、0 个不匹配 |
| 回退 | 三个用户不存在、两条规则计数 0、根目录不存在、两个 child PID 已退出；证据保留 |

首次运行在读取 control 退出码时误判：`Start-Process -Credential` 跨登录会话的 `Process.ExitCode` 为空，被当成非零；control 证据本身已是 14 条、`failures=0`。改为由 `run-as.ps1` 把真实退出码写入 `commands/<name>.code` 后重跑通过，并加测试固定该行为。

证据：原始 `D:\pi-r5-evidence-r5b1`（管理员可读），只读副本 `artifacts/r5b-win-evidence-r5b1/`（`.gitignore` 已排除）。

结论：路线 B 的合成矩阵在已声明上限内通过；B5 未接入，B7 仅为已知上限；管理员/SYSTEM 可读私有根、loopback 可经本地代理、程序级规则不继承子进程、DNS 可由系统服务代解析仍然成立，**不得表述为强隔离**。真实账户接入仍需 R6 的单独授权。

### 放行门槛与回退

- S03–S05、S15/S16 及工作台相关 S18/S19 的 L1 目标场景形成“允许/拒绝 + 实际命令/环境”矩阵。
- R5-a 只证明类型化 IPC 契约、进程内通道与只读计划存在，不构成 R5 放行证据；R5-b 必须逐项产生实际拒绝与命令记录。
- 任一关键旁路未验证即视为未通过，只能继续合成数据；不能用 DPAPI、Low IL、localhost、独立 profile 或 mock 拒绝代替。
- 回退按清单移除本阶段临时规则和身份；先保存非敏感验收结果，不复制 private 数据到普通开发目录。
- **R5 在路线 B 声明范围内通过（`r5b1`）；B5 与真实模型进程未验证，不得声称强隔离。进入 R6 的真实私人数据接入仍需单独授权。**

## 9. R6：一个真实账户的限定只读接入

### 授权前置

用户另批点名：服务与测试账户、连接器、邮箱/文件夹或课程范围、时间范围、读取频率、用途、保留、允许观察的页面/接口、验收对象和撤销方式。不得用“测试一下”推导全部邮箱或所有账户授权。

### 第一步：接口核验

- 2026-11-14 已完成官方文档级核验，见 [`docs/R6_READONLY_RESEARCH.md`](R6_READONLY_RESEARCH.md)：`gmail.readonly` 为 Restricted scope、`gmail.metadata` 不含正文且不能用 `q`、日期需用 epoch 秒、Testing 状态 refresh token 7 天过期。**未创建 OAuth 客户端、未登录、未读取任何邮件。**
- 用户随后选择改用 SJTU IMAP：官方页面确认 `mail.sjtu.edu.cn:993` 加密 IMAP、用户名为完整邮箱地址、密码即 jAccount 密码且未提供应用专用密码；只读语义依赖 `EXAMINE` 与 `BODY.PEEK`。**该核验步骤本身未连接服务器、未输入密码、未读取任何邮件；后续真实只读结果见下文 SJTU 落地结果。**
- 优先官方只读 API/系统浏览器 OAuth；在实现前核对官方接口、scopes 和真实只读响应结构。
- 不猜字段、subject、分页、错误、回执或 scope；不在文档、日志和测试中复制 token/Cookie。
- MFA、验证码和人机挑战由用户本地完成；不复制日常浏览器 Cookie，不上传 profile，不绕过挑战。

### 交付

- 一个真实 subject 的限定只读连接，生成 private + external_untrusted 收集项。
- 私密端可查看来源和本地摘要；公共面只有安全计数/状态。
- 暂停、过期、撤销、subject 变化和遗忘能立即阻止新读取与旧候选写回。

### 验收

1. 稳定 subject 与预期账户一致；同名账户不合并，读取范围和时间范围可证明。
2. 远程图片、读即标已读、附件执行、分页/429/游标过期等副作用和故障有明确行为。
3. 真实数据的模型、日志、通知、缓存、索引、备份和错误出口按批准目的地核对。
4. 只读连接不会产生发信、上传、提交、评论、点赞或自动长期偏好。
5. 用户可撤销并看到本地/远端效果的准确区别。

### 放行与回退

- L2 只读验收有用户确认；S06–S08 对应真实部分单独记录，不与 L0/L1 混写。
- 回退为暂停/撤销连接、吊销可撤销 token、按保留策略删除本地副本；不声称能删除服务既有副本或源邮件。
- 任一 subject、scope 或出口不明即停止，不扩大读取来“排查”。

#### R6 离线准备结果（2026-11-14，未接真实账户）

在用户批准参数清单后，落地官方 API 只读连接器、OAuth 桌面流程、应用用例与本地一次性入口；全部以合成数据测试，未创建 OAuth 客户端、未登录、未读取真实邮件。

- `ports/emailReadConnector`：只暴露主体、窗口列表和单封文本；无附件下载、发信、修改或删除。
- `adapters/gmail/gmailReadConnector`：只调用 profile/list/get；`format=full` 仅提取内联 `text/plain`；附件只记元数据；不取 `raw`、不跟随分页；401/403/404/429/5xx 映射为稳定错误码，429/5xx 只重试一次。
- `adapters/gmail/gmailOAuth`：Desktop + PKCE(S256) + loopback + state；只请求 `gmail.readonly`；refresh token 在解析时丢弃；scope/token_type 不符立即撤销；结束撤销 grant。
- `application/emailReadService`：subject 逐字核对、仅 `INBOX`、8 天窗口、20 封上限、单页、单封过大跳过、其他错误停止；写入既有 `private` + `external_untrusted` 收集项，摘要不含内容。
- `entries/r6Read` 与 `r6:read`：本地配置 strict schema；拒绝仓库内非 `.private-data/` 路径；stdout 只输出计数与收集项 id。
- 验证（Gmail 切片当时）：新增 4 个测试文件、33 项；全套 33 个文件、289 项通过；`typecheck` 与 `build` 通过；无配置启动返回 `invalid_request`，未发起网络。
- 未做：真实 OAuth/邮箱验收、真实撤销效果、出口观测；自动 7 天保留清理未实现。设置与运行步骤见 [`docs/R6_GMAIL_SETUP.md`](R6_GMAIL_SETUP.md)。

#### R6 SJTU IMAP 落地结果（2026-11-14，真实只读已执行）

用户选择改用 SJTU 邮箱后，保留既有读取用例与收集箱语义，新增 IMAP 只读适配器、隐藏密码输入与本地一次性入口；先以注入客户端与合成邮件完成离线验证，随后由用户本人在本机终端执行真实读取。

- `adapters/imap/imapReadConnector`：固定 `INBOX`；`mailboxOpen(..., {readOnly:true})` 走 `EXAMINE`；`UID SEARCH` 取候选后按 `INTERNALDATE` 精确过滤窗口；`BODY.PEEK` 读取头部与内联 `text/plain`，不设置 `\Seen`；附件只记元数据；无 `STORE`/`APPEND`/`COPY`/`MOVE`/`EXPUNGE`；`UIDVALIDITY` 变化、消息消失、超限与认证失败均映射为稳定错误码。
- `entries/ttyPassword`：仅 TTY 隐藏读取密码（不回显、不落盘、Ctrl+C 取消），非 TTY 直接拒绝。
- `entries/r6Imap` 与 `r6:imap`：strict 配置；固定 `mail.sjtu.edu.cn:993` TLS；用户名仅从本地配置读取且不回显；出口直连或显式 `proxy_url`（不接受 URL 内凭据）；结束 `LOGOUT` 并报告 `connection_closed`/`password_stored:false`；`--check` 只校验配置并输出安全计划，不提示密码、不联网、不创建数据根。
- `entries/r6Shared`：抽取 Gmail/SJTU 共用的窗口、路径守卫与摘要输出，Gmail 入口行为不变。
- `infrastructure/sqlite` 只读打开与 `entries/r6View`（`r6:view`）：以 SQLite 只读连接打开既有私有库，不建目录、不迁移、不改内容；按账户与 `source_kind=email` 过滤，倒序取最多 200 条，生成 `<data_root>/r6-view.html`。页面全部转义、CSP 禁止脚本/样式/图片与远程请求，stdout 只输出条数与路径。
- 验证：新增 3 个测试文件、34 项；全套 36 个文件、323 项通过；`typecheck` 与 `build` 通过；无配置启动返回 `invalid_request`、`--check` 缺失配置返回 1、参数错误返回 2、只读查看器缺失库返回 `precondition_failed`，均未发起网络。
- 真实结果（2026-11-14）：第一次读 1 封，`listed/imported=1/1`、`truncated=true`；第二次读 17 封，`listed/imported=17/17`、`truncated=false`、`attachment_count=0`、`html_only=0`、`connection_closed=true`、`egress=direct`；第一封复用同一收集项 id，其余 16 封新增。用户确认两批源邮件均未标已读。真实数据根随后用 `r6:view` 生成 `items=17`、`total_items=17` 的本地页面（33,472 字节），stdout 不含正文。
- 未做：本地内容与源邮件逐条比对（由用户打开 `r6-view.html` 自行核对）、jAccount 密码范围确认、真实代理出口观测、7 天保留自动清理。风险与运行步骤见 [`docs/R6_SJTU_IMAP_SETUP.md`](R6_SJTU_IMAP_SETUP.md)，接口核验见 [`docs/R6_READONLY_RESEARCH.md`](R6_READONLY_RESEARCH.md)。
#### R6 保留期计划器（2026-11-14，L0，只读）

已落地边界：

- `RetentionPlanner` 只统计“达到保留期且已进入终态”的本地记录：收集项（accepted/converted/dismissed/archived/failed）、建议（accepted/dismissed/expired）、投影（consumed/expired/revoked）、通知投递（delivered/failed/abandoned）与行动计划（succeeded/failed/cancelled/expired）。
- 输出只有类名、保留天数、cutoff、数量与最老时间；不读取正文、不返回账户/收件人；`delete_supported` 固定为 `false`，没有删除入口。
- `retention:plan --data-root <绝对路径>` 以只读连接打开既有私有库，不建目录、不迁移；拒绝仓库内非 `.private-data/` 路径；`--action-days` 可指定行动计划保留天数。[GATE-06 默认值](DATA_AND_API_CONTRACTS.md#gate-06-retention-preview)已将历史默认 30 天改为 90 天。
- 未决记录（received/needs_review/triaging、proposed/snoozed、prepared/approved）与 `unknown` 行动计划均永不计入，避免“清理未决证据腾容量”。

验证命令与结果（Node v24.13.1）：

| 命令 | 结果 |
|---|---|
| `npm run typecheck` | 通过，无 TypeScript 错误 |
| `npm test` | 52 个测试文件、516 项通过、1 项跳过（新增 2 个文件、9 项） |
| `npm run build` | 通过，输出到 `dist/` |
| `retention:plan` 测试 | 只读打开、JSON 输出、退出码 0/1、路径与参数守卫均通过；不执行真实数据根 |

场景映射：

1. 终态与未决区分、不泄漏正文：`test/application/retentionPlanner.test.ts` 的「默认到期边界只统计终态记录且不删除任何数据」「无终态记录时全部为 0」。
2. 保留天数边界：同文件「自定义保留天数会排除较新的终态记录」。
3. CLI 守卫与只读：`test/entries/retentionPlan.test.ts` 的参数、仓库路径拒绝、只读打开与 `main` 退出码。

已知边界：只做计划，不做删除；投递类按终态与 `updated_at` 真实计数（`countTerminalDeliveriesBefore`/`oldestTerminalDeliveryAt`），不再受列表 100 条上限影响（2026-11-18 修正，与 AUDIT-56 同口径）；没有后台轮转任务，也没有对对象库孤儿对象的统计。真正删除必须另列授权批次、逐类确认并说明不可撤回部分。

回退为移除 `RetentionPlanner` 与 `retention:plan` 入口；不产生任何删除、迁移或外部效果。


## 10. R7：单邮箱本地草稿与一次发信

### 范围

只开放 `email.send` 或用户点名的另一种单一邮件动作；reply、reply_all、forward 各自是后续独立动作。首版不批量、不定时、不自动回复。

### 授权前置

每次真实效果由用户点名：发件账户、收件人、线程（若有）、公开范围、最终主题/正文、附件实际字节版本、执行次数、批准期限、验收方式和后续处理。任何变化重新预览和批准。

### 实施切片

1. 本地草稿与真实目标预检，不上传云草稿。
2. 官方 API 的类型化 send adapter；无 API 时才另批受控 Browser Use，不自动换通道。
3. 最终预览、一次 Approval、DispatchIntent、一次 connector 调用、独立回执查询与安全通知。
4. 只读 reconcile、通知重发和人工接管界面；unknown 无一键重发。

### 真实验收

- 先以用户点名的测试收件人和最小合成正文执行一次，核验远端 message id/发送状态与收件情况（在用户授权范围内）。
- 回执丢失、超时、账户撤销和查询延迟在 fake 层已覆盖；真实环境若无法安全注入，不强行制造副作用，只标未测。
- 发送成功但核验不可用时显示“已操作，未核验”；通知失败不再次发送邮件。
- 发信后删除本地计划不等于撤回邮件；清理方式不得假设远端可撤回。

### 放行与回退

- 用户确认目标账户和最终载荷一致、有效派发至多一次、回执状态准确、公共通知无敏感内容。
- 回退只能停止新动作、撤销连接和删除本地副本；已发送邮件按真实服务能力与另行批准处理，不能用 git/DB 回退。
- 未通过则关闭 email write capability，保留只读与本地草稿，不自动启用 Browser/Computer Use 再做一次。

#### R7 切片 1 落地结果（2026-11-14，本地合成，未联系任何连接器）

- `contracts`：新增 `EmailDraft`、`EmailDraftAttachment`、`EmailDraftPreflight`（`remote_contacted` 固定 `false`）、`EmailDraftView/Summary/DiscardResult` 与 `DraftId`；`DOMAIN_DB_SCHEMA_VERSION = 5`。
- `infrastructure/sqlite`：新增 `email_drafts` 表与 `find/list/insert/update/delete/countEmailDrafts`；容量上限 `maxEmailDrafts`（默认 1,000）；预检 JSON 强制 `remote_contacted:false`。
- `application/emailDraftService`：创建、修订、预览、列表、丢弃。规范载荷沿用 `email.send.v1`，附件按实际字节写入私密对象并绑定长度与摘要；修订使用 `expected_revision`，账户主体或同意版本变化即拒绝；丢弃删除本地载荷与附件对象并保留活动记录。
- `application/services`：`ActionCenterServices` 增加 `drafts`，与账户、行动、通知并列。
- `entries/r7DraftDemo` 与 `r7:draft`：临时库 + 合成账户 + fake 连接器，执行创建 → 修订 → 预览 → 列表 → 丢弃，断言 `send_calls=0`、`query_calls=0`。
- 验证：新增 1 个测试文件、12 项；全套 37 个文件、335 项通过；`typecheck` 与 `build` 通过；演示 stdout 只含状态、revision、计数与字节数。
- 边界：预检只读本地账户记录，不证明收件人存在或远端可发信；不创建计划/批准、不写云草稿、不发送。设置与接口说明见 [`docs/R7_LOCAL_DRAFT.md`](R7_LOCAL_DRAFT.md)。
- 未做：真实发信、云草稿 API、send adapter、最终预览 → 批准 → 派发 → 回执串联、unknown 与草稿的联合核对、L2 验收。均需用户点名账户、收件人、最终载荷、次数、期限与清理方式。

#### R7 切片 3 落地结果（2026-11-14，本地合成，未发送真实邮件）

- `contracts`：新增 `ActionDraftBinding`（draft id、revision、`email.send.v1` 摘要）与 `ActionPlan.draft_binding`；新增严格输入 `actionPrepareFromDraftInputSchema`（只接受草稿引用、revision、期限与可选 operation id）；`DOMAIN_DB_SCHEMA_VERSION = 11`。
- `infrastructure/sqlite`：`action_plans` 增加可空列 `draft_id`、`draft_revision`、`draft_payload_digest` 与 `action_plans_draft_idx`；新增 `listActionPlansByDraft`。绑定列只在新计划插入时写入，更新计划不改绑定。
- `application/emailDraftBinding`：抽出草稿载荷校验，预览与最终计划共用同一实现；校验预检 revision/连接器、载荷摘要、账户/主体/可见性/线程/附件数量与每个附件的元数据和实际字节。
- `application/actionService.prepareFromDraft`：把草稿规范载荷与附件字节复制到计划自有私密对象（附件 id 不变），写入 `draft_binding`；`operation_id` 幂等只在同一草稿修订时返回原计划，否则 `request_id_conflict`。
- 同修订去重：同一草稿 revision 最多一条在途计划；`succeeded/unknown` 后要求先修订草稿；`failed/cancelled/expired` 允许重新生成。
- 派发失败关闭：`dispatch` 在任何写入或网络之前检查 manifest 的 `email.send` 能力；批准后草稿被修订或丢弃时分别返回 `payload_digest_mismatch` / `precondition_failed`；`receipt_query:false` 时只发送一次并返回 `succeeded + unverified`。
- `entries/r7SendDemo` 与 `r7:send`：临时库 + 合成账户 + fake 连接器，演示最终预览 → 批准 → 单次派发 → 回执 → 安全通知，并展示同修订去重与批准后草稿漂移的失败关闭。
- 验证：新增 `test/application/emailSendFlow.test.ts` 15 项；全套 48 个文件、453 项通过、1 项跳过；`typecheck` 与 `build` 通过；演示 `send_calls=2 query_calls=2 notifications_delivered=2`，安全参数不含收件人/主题/正文。
- 边界：所有连接器均为 fake；真实连接器仍未声明 `email.send`，未实现官方 send adapter、云草稿或 Browser Use；未发送真实邮件、未增加真实能力。L2 验收仍需用户点名账户、收件人、最终载荷字节、次数、期限与清理方式。
#### R7 切片 4 落地结果（2026-11-14，L0，合成；仅离线部分）

已落地边界：

- `ActionService.getMaintenanceView`：汇总需要人工接管的计划（unknown / failed / 核验不一致或不可用），只返回 `safe_ref`、执行与核验状态、通知状态和允许动作；`resend_supported` 固定为 `false`，不存在一键重发入口。
- 工作台快照新增 `maintenance`，页面新增 Maintenance 分区；快照在同一只读事务内调用 `maintenanceViewInTransaction`，避免嵌套事务。
- `entries/r7MaintenanceDemo` 与 `r7:maintenance`：合成 unknown → 只读核对（查询次数增加、发送次数不变）→ 重试最新通知（不重新发信）→ 再次派发被拒绝且连接器调用仍为 1。
- 未发送真实邮件、未换通道、未重发；全部使用临时数据根与 fake 连接器。

验证命令与结果（Node v24.13.1）：

| 命令 | 结果 |
|---|---|
| `npm run typecheck` | 通过，无 TypeScript 错误 |
| `npm test` | 50 个测试文件、503 项通过、1 项跳过 |
| `npm run build` | 通过，输出到 `dist/` |
| `npm run r7:maintenance` | `dispatch: state=unknown send_calls=1`；视图 `entries=1 resend_supported=false allowed=[reconcile,retry_notification]`；核对后仍 unknown 且 `send_calls=1`；通知重试 `delivered` 且 `send_calls=1`；重发尝试被拒 |
| `npm run demo:workbench` | 回归通过，快照与建议/维护分区正常渲染 |

场景映射：

1. 视图与重发禁止：`test/application/actionCenter.test.ts` 的「人工接管视图只允许只读核对与通知重试，不提供重发」，断言 `resend_supported=false`、允许动作、核对后仍 unknown、重试通知不触发发送。
2. 工作台可见：`test/application/workbench.test.ts` 的快照断言 `maintenance.resend_supported=false` 且页面含 Maintenance 分区。
3. 演示闭环：`r7:maintenance` 输出如上表。

已知边界：这是“人工接管”的数据与视图，不含真实 UI 表单或通知渠道；重试通知沿用 R3 的 Delivery 语义；真实发信与官方 send adapter 仍未开始，需要用户点名账户、收件人、载荷、次数与期限。
#### R7 切片 2 落地结果（2026-11-14；适配器与预览为 L0，真实发送待用户执行）

用户批准：发件为已在本机确认的账户主体、收件地址由用户指定（仅保存在私有配置与本机审批记录，不进入文档）、正文由助手拟定、附件为用户指定的一份文本报告（字节数与 SHA-256 仅记录在私有计划中）、1 次、30 分钟期限、失败即停、unknown 只核对、发送后删除本地载荷、凭据采用 4A（本机 TTY 隐藏输入、仅内存）。

已落地：

- 官方设置核对（net.sjtu.edu.cn/info/1191/2699.htm，2021-07-09）：SMTP = `mail.sjtu.edu.cn:465`（SSL），用户名=完整邮箱，密码=jAccount 密码。
- 新增依赖 `nodemailer@10.5.0`（精确锁定，MIT；`npm audit --omit=dev` 0 漏洞）。
- `adapters/smtp/smtpSendConnector`：固定主机/端口/SSL；只声明 `email.send`；认证失败记为 rejected（未发送），网络/超时抛错转 unknown；`receipt_query=false`，发送结果落为 succeeded + unverified。
- `AccountService.connectDeclaredEmail`：用户本机确认主体后建立账户记录，不保存密码、不获取 Cookie。
- `entries/r7RealSend`：`preview` 只读本地文件并写入私有草稿/计划，输出最终预览、附件哈希与计划摘要，**不联网、不需要密码**；`send` 需要 `--confirm <digest>` 且在本机 TTY 输入密码，只执行一次，无重发命令。
- 预览已生成：计划 revision=1、digest=`3768061e…72bbe`、preview 文件 0600。

验证命令与结果（Node v24.13.1）：

| 命令 | 结果 |
|---|---|
| `npm run typecheck` | 通过，无 TypeScript 错误 |
| `npm test` | 53 个测试文件、526 项通过、1 项跳过（新增 SMTP 适配器 5 项） |
| `npm run build` | 通过 |
| `npm audit --omit=dev` | 0 漏洞 |
| `npm run r7:real:preview` | 输出 from/to/subject/body/附件字节与 SHA-256、计划摘要；`network: none` |

场景映射：`test/adapters/smtpSendConnector.test.ts` 覆盖 manifest 固定主机、载荷到 SMTP 的映射（含附件字节）、认证失败 rejected、网络错误抛错、缺失 messageId/拒收人失败关闭、无回执查询。

真实发送步骤（必须由用户在本机终端执行）：

```text
npm run r7:real:send -- --confirm 3768061e5532fedc27251176cd4c1c29aafa877bc2a2a2fc4bc908e1a7c72bbe
```

执行时会提示输入 jAccount 密码（不回显、不落盘），发送一次后退出；没有自动重试或换通道。

真实执行结果（2026-11-14，用户本机终端）：

- 第 1 次尝试：动作层旧默认 5 秒超时，结果 `unknown / deadline_exceeded`；用户确认未收到，未重发。
- 第 2 次尝试：SMTP 预检因 nodemailer 直接 DNS 解析被拦截返回 `unavailable`，未批准、未派发、未发送；随后修复为系统 DNS 解析 + IP 连接 + TLS 主机名校验。
- 第 3 次尝试：`preflight: result=ok` → 批准 → 单次派发，`state=succeeded`、`verification=unverified`（`verification_unavailable`），耗时 286ms；草稿及附件副本已删除，密码未落盘。
- 用户确认发送成功；系统侧只证明 SMTP 接受，不宣称已核验收件。

已知边界：SMTP 无回执查询，结果只能由用户确认收到或 Gmail 侧核对，系统会显示“已操作、未核验”；第一次 unknown 计划保留为证据，不重发；发送成功后计划载荷对象仍在私有库，需后续保留期轮转清理；reply/reply-all、forward 及按明确要求携带原附件的合成链路已在 LATER-05 补齐，云草稿与批量仍未实现。


回退为移除维护视图/快照字段与页面分区、`r7:maintenance` 入口；不涉及真实外部效果。


## 11. R8：一个课程平台

### 开放顺序

1. 限定课程/作业的只读身份、截止、提交状态与文件预检（已完成本地预检）。
2. `assignment.upload` 独立计划与批准，核验上传对象（已完成本地计划/批准与
   离线派发核心，真实上传未开始）。
3. `assignment.submit` 独立最终预览与批准，核验提交号/状态（已完成本地计划/
   批准、离线派发核心与只读回执核验，真实提交未开始）。
4. `assignment.resubmit` 已落地离线计划/批准与单次派发核心：必须显式声明
   被替代提交、使用独立 `course.resubmit` 能力与独立批准；真实重交未开始。

#### R8 切片 1 落地结果（2026-11-14，本地合成，未联系真实服务）

- 通用底座：`connectorManifestSchema` + `ConnectorRegistry`（能力/主机闸门）、
  `CredentialVaultService` + `secretStore` 端口、Windows 凭据管理器适配器、
  `credential_metadata` 私有表（`DOMAIN_DB_SCHEMA_VERSION = 6`）、
  `ConnectorAccountService` 与 `CourseReadService`。
- Canvas 只读：固定 `oc.sjtu.edu.cn`、Personal Access Token、只调用
  `users/self`、`courses`、`assignments`、`submissions/self` 四个 GET；
  令牌只在 Authorization 头，`redirect: "error"`，分页只报告 `has_more`。
- 配置与 CLI：`npm run r8:canvas:check`、`setup`（本机 TTY 隐藏输入）、`status`、
  `courses`、`assignments`、`submission`、`remove-credential`、`pause/resume/revoke`。
- 验证：全量 41 个文件、368 项测试通过；新增 33 项测试覆盖秘密不落元数据/日志、
  轮换、容量、过期/暂停/撤销、manifest 闸门、主体不一致、GET-only、错误映射、
  超时与超限。`r8:keyring:probe` 实测写入→读回→删除→不存在，`cmdkey /list`
  无合成残留。
- 未做：真实 Canvas 令牌与真实响应、上传、提交、重交、跨账户附件传输。
  真实 `setup` 需用户本人在终端输入令牌；本批没有调用 `oc.sjtu.edu.cn`。

#### R8 切片 2 落地结果（2026-11-14，本地合成，零网络）

- 契约与端口：`CourseFilePreflight`（`remote_contacted: false`）、
  `CourseFileLimits`、`LocalFileSource` 与 `NodeLocalFileSource`。
- 用例：`CourseFilePreflightService` 只校验本地 `active` 课程账户，读取用户
  点名的普通文件，拒绝符号链接/目录/空文件，计算长度与 SHA-256，并生成绑定
  账户、课程、作业、文件顺序与内容的 `snapshot_digest`。
- 限制：默认 10 个文件、单文件 25 MiB、总计 50 MiB；超限拒绝，不截断。
  不复制或持久化字节，不建计划/批准，不调用连接器。
- CLI：`npm run r8:canvas -- preflight <course> <assignment> <file...>`；路径不
  进入结果或安全日志，基本名与摘要只在本机 stdout 显示。
- 只读增强：`npm run r8:canvas -- assignment <course> <assignment>` 调用单个作业
  GET，解析 `unlock_at`、`lock_at`、`updated_at` 与 `allowed_extensions`；
  只用于上传前核对，不构成上传许可。
- 验证：新增 15 项测试（14 通过、1 项符号链接用例因当前 Windows 账户无法创建
  链接而跳过）；全量 43 个文件、382 项通过、1 项跳过。无账户时 CLI 在读取文件
  前返回 `precondition_failed`，证明账户闸门先于文件 I/O。
- 真实验收（由用户本人在本机终端执行）：`setup` 隐藏输入 Canvas PAT，主体核验
  通过、凭据写入 Windows 凭据管理器、`secret_echoed=false`；`status` 显示账户
  `active` 与 1 条 `personal_access_token` 凭据；用户确认课程读取正常。本文档
  不记录令牌、课程名或作业内容。
- 未做：把预检接入上传计划/批准、真实文件读取成功路径的 CLI 实测、大文件耗时、
  符号链接拒绝分支的本机实测；上传与提交仍需用户点名对象、文件与次数。
  真实 `assignment` 与 `submission` 命令尚未由用户实测。

#### R8 切片 3 落地结果（2026-11-14，本地合成，零远端写）

- 契约与存储：`CourseUploadPlan`、`CourseUploadAssignmentSnapshot`、
  `CourseUploadApproval` 与 `UploadPlanId`；新增 `course_upload_plans` 表
  （`DOMAIN_DB_SCHEMA_VERSION = 7`），容量 `maxCourseUploadPlans`（默认 200）。
  计划只存安全作业字段、文件基本名/长度/摘要与两个摘要，不存路径或字节。
- 用例：`CourseUploadPlanService.prepare` 先做本地预检，再经 `users/self` 核验
  主体并读取单个作业，要求已发布、接受 `online_upload`、当前在开放窗口内、
  扩展名在 `allowed_extensions` 内；`approve` 重新读取同一批文件与作业，任一
  摘要漂移返回 `precondition_failed` 且零写入；批准默认 15 分钟，过期可重批。
- CLI：`plan <course> <assignment> <file...>`、`approve <plan_id> <revision>
  <file...>`、`discard <plan_id> <revision>`、`plans`。批准只绑定本地计划，
  不执行上传；连接器端口没有写方法。
- 验证：新增 9 项测试；全量 44 个文件、391 项通过、1 项跳过。惰性探针确认
  `check` 不联网、`plans` 完成真实私有库 v6→v7 迁移并返回空列表、
  `discard` 对不存在的计划在联系连接器前返回 `precondition_failed`。
- 未做：上传派发（multipart）、提交、重交、远端回执核验、真实 `plan/approve`
  命令实测。上传必须由用户点名课程、作业、文件、次数、批准期限与清理方式，
  并在派发前重新比对计划摘要；批准本身不授权远端写。

#### R8 切片 4 落地结果（2026-11-14，本地合成，零真实上传）

- 契约与存储：`CourseUploadDispatch`、`CourseUploadDispatchId`；新增
  `course_upload_dispatches` 表（`DOMAIN_DB_SCHEMA_VERSION = 8`），唯一索引
  `(plan_id, file_index)`，容量 `maxCourseUploadDispatches`（默认 200）。
- 端口：`CourseUploadConnector.upload()` 返回 `succeeded | failed | unknown`；
  `CourseFilePayloadSource` 在派发前重读文件并核对名称、长度与 SHA-256。
- 用例：`CourseUploadDispatchService` 先过 `course.upload` 能力门，再复核计划
  修订、批准绑定与期限、计划快照自洽、账户/连接器绑定、同计划同文件未派发、
  本地预检、远端作业与 `plan_digest`、文件字节；随后先写 `intent_recorded`，
  再调用连接器并结算。超时、抛错、响应异常或远端 id 非法记为 `unknown`；
  `failed` 只用于已证明未发送；两者都不自动重试，`unknown` 只核对。
- CLI：`upload <plan_id> <revision> <file_index> <path>` 与 `dispatches`（只读
  本地记录，`remote_contacted=false`，`needs_review` 标记未结算/未知）。Canvas
  manifest 仍只声明 `course.read`，`check` 返回 `upload_enabled=false`，真实
  `upload` 在保险库、网络和文件读取前返回 `forbidden`。
- 接口核验：依据 Canvas 公开文档梳理 files → upload_url（multipart，`file` 最后）
  → 201/3XX 完成 → 文件 id 三步；上传主机通常不在 Canvas 域内，需精确允许列表，
  签名参数与 URL 不落盘。未对真实服务探测。
- 验证：新增 16 项测试；全量 45 个文件、407 项通过、1 项跳过；`typecheck` 与
  `build` 通过。惰性探针确认 `dispatches` 完成真实私有库 v7→v8 迁移并返回空
  列表，`upload` 探针在上传能力门前失败。
- 未做：真实上传适配器、真实上传主机/重定向/成功状态核验、multipart 实测、
  提交与重交、上传回执的远端核对、L2 验收。真实上传必须由用户点名账户、
  课程、作业、文件、次数、批准期限与清理方式，并单独审查允许主机与写能力。

#### R8 切片 5 落地结果（2026-11-14，本地合成，零真实提交）

- 契约与存储：`CourseSubmissionPlan`、`CourseSubmissionDispatch`、
  `CourseSubmissionBaseline`、`CourseSubmissionFile` 与对应 id；新增
  `course_submission_plans` / `course_submission_dispatches` 表
  （`DOMAIN_DB_SCHEMA_VERSION = 9`），派发以 `plan_id` 唯一，容量
  `maxCourseSubmissionPlans` / `maxCourseSubmissionDispatches`（默认 200）。
- 端口：`CourseSubmitConnector.submit()` 返回 `succeeded | failed | unknown`；
  本切片不提供真实适配器，Canvas manifest 仍只声明 `course.read`。
- 计划用例：`CourseSubmissionPlanService` 只解析同一作业下已成功的上传派发，
  要求当前提交为 `unsubmitted` 且无 `submitted_at`；批准复读作业、提交基线、
  上传记录与摘要，任一漂移即拒绝；丢弃只改本地状态。
- 派发用例：`CourseSubmissionDispatchService` 先过 `course.submit` 能力门，再
  复核计划修订/批准绑定与期限、摘要自洽、账户与连接器绑定、无历史派发、上传
  引用仍有效、远端作业与提交基线；先写 `intent_recorded`，再调用连接器。成功
  还必须只读回同一提交号/attempt 与已提交时间；读回失败或字段不一致保持
  `unknown`，不宣称成功、不自动重发。
- CLI：`submit-plan`、`submit-approve`、`submit-discard`、`submit-plans`、
  `submit`、`submissions`。`check` 增加 `submit_enabled=false`；`submit-plans`
  与 `submissions` 只读本地，`submit` 在能力门前失败关闭。
- 验证：新增 19 项测试；全量 46 个文件、426 项通过、1 项跳过；`typecheck` 与
  `build` 通过。惰性探针确认 `submit-plans` 完成真实私有库 v8→v9 迁移并返回
  空列表，`submissions` 返回空列表且 `remote_contacted=false`；`submit` 的 CLI
  探针未执行（宿主权限分类器把该命令视为潜在真实提交并拦截），能力门由合成
  用例覆盖。
- 未做：真实提交适配器、提交端点/成功状态/scope 核验、真实回执读回、重交、
  L2 验收。真实提交必须由用户点名账户、课程、作业、文件、提交正文范围、次数、
  批准期限与清理方式，并单独授予 `course.submit`。

#### R8 切片 6 落地结果（2026-11-14，本地合成，零真实重交）

- 契约与存储：`CourseSubmissionMode`（`first_submission | resubmit`）；
  提交计划与派发增加 `mode` 与可选 `supersedes`（被替代提交快照）；
  `DOMAIN_DB_SCHEMA_VERSION = 10`，迁移为两张提交表增加 `mode` 与
  `supersedes_json`，既有行默认 `first_submission`；`mode`/`supersedes` 写入后
  不可修改。
- 计划用例：`prepareResubmit` 要求远端已提交（有 `submitted_at`、非
  `unsubmitted`）且提交 id/attempt 与用户显式声明完全一致；首次提交继续要求
  `unsubmitted`。首次提交摘要保持 `course.submit.v1`，重交摘要使用
  `course.resubmit.v1` 并额外覆盖 `supersedes`，两种计划不能互相冒充。
- 派发用例：能力门按计划模式选择 `course.submit` / `course.resubmit`；命令携带
  `expected_mode`，`submit` 不能派发重交计划、`resubmit` 不能派发首次提交计划。
  重交成功后读回必须同时满足：提交号与 attempt 与连接器返回一致、attempt
  严格大于被覆盖 attempt、`submitted_at` 发生变化；否则保持 `unknown`。
  每个计划最多派发一次，失败或未知都只能新开计划。
- CLI：`resubmit-plan <course> <assignment> <superseded_submission_id>
  <superseded_attempt> <upload_dispatch_id...>`、`resubmit <plan_id> <revision>`；
  `check` 增加 `resubmit_enabled=false`；`submit-plans`/`submissions` 输出
  `mode` 与被覆盖提交 id/attempt。
- 验证：新增 12 项测试；全量 47 个文件、438 项通过、1 项跳过；`typecheck` 与
  `build` 通过。惰性探针确认 `submit-plans` 完成真实私有库 v9→v10 迁移并返回
  空列表，`resubmit-plan` 在联系网络前因引用缺失返回 `precondition_failed`，
  `submissions` 仍为空且 `remote_contacted=false`；`resubmit` 的 CLI 探针未执行
  （宿主权限分类器把该命令视为潜在真实提交并拦截），能力门与覆盖关系由合成
  用例覆盖。
- 未做：真实重交适配器、Canvas 重交端点/attempt 语义/scope 核验、真实回执
  读回、L2 验收。真实重交必须由用户点名账户、课程、作业、文件、被覆盖提交、
  次数、批准期限与清理方式，并单独授予 `course.resubmit`。

详见 [`docs/CONNECTOR_PLATFORM.md`](CONNECTOR_PLATFORM.md)。

### 必测与真实验收

- 课程/作业唯一对象、真实账户、原始时区、截止、文件字节、覆盖关系和声明文本全部绑定。
- 跳课、跳作业、页面变化、文件变化、新声明、作业关闭或账号变化均停止并重新预览。
- 上传成功不完成事务、不宣称已提交；最终提交需独立可信回执或明确 unverified。
- S12 的 L0 场景先通过；真实上传/提交分别由用户点名测试对象、文件、次数和清理方式。
- S14 先用 fake 邮箱附件与 fake 课程接收端验证源使用/目标披露双许可；真实跨账户附件传输只有在用户另外点名源邮件、目标课程和最终文件后才验收，普通本地文件提交不需要这项真实授权。
- 不代答考试、不绕过平台限制、不批量处理全部课程。

### 回退

- 关闭新上传/提交能力并保留回执；已上传/提交内容按平台真实能力和用户另行批准处理。
- 结果 unknown 只查询，不从 API 换到 Browser/Computer Use 再提交一次。

## 12. R9：一个互动或消息平台

### 范围

每批只选一个平台、一个真实 subject 和一种动作，例如 `social.react` 或 `message.send`。评论、回复、私聊、群聊、公开线程、react 和 unreact 不合并成通用授权。

### 必测与真实验收

- 帖子/会话/接收方、公开范围、最终文字或目标反应状态与对象版本绑定。
- react 使用设置目标状态，不盲 toggle；重复点击不重复产生副作用，unreact 是新计划。
- reply/comment 的文字变化、目标漂移、跳帖、错群和公开范围扩大使批准失效。
- S13 对应 L0 先通过；真实动作由用户点名对象、可见范围、最终内容和次数。
- 不做批量点赞/评论、无限期自动互动或跨账户串内容。

### 回退

- 停止新动作、撤销连接、保留回执；远端评论/消息/反应能否撤销按实际服务另行批准，不默认删除。
- unknown 只核对目标状态，不重复点击或换通道。

#### R9 L0 落地结果（2026-11-14，L0，合成；未接入真实平台）

已落地边界：

- `contracts/social.ts`：`SocialReactPlan`、`SocialReactDispatch`、目标对象 id/版本、公开范围、反应与**目标状态**（present/absent）；规范化版本 `social.react.v1`。
- 迁移 v16：`social_react_plans` 与 `social_react_dispatches`，容量上限各 500；unknown/失败记录保留为核对证据。迁移 v20（E1-d-1）为旧 v16 库条件补 `safe_ref`，新库无操作。
- `domain/social.ts`：固定字段顺序的 canonical JSON 与摘要；批准/派发前重算比对。
- `application/socialReactService`：prepare → approve → dispatch → reconcile；能力门先于写入与网络；派发先写 `dispatching` 再调用一次；超时/抛错/无效响应转 unknown。
- `adapters/fake/fakeSocialReactConnector`：目标状态语义（重复设置 `changed=false`）、拒绝/抛错/超时/无效响应与 query 故障注入；manifest 声明 `social.read`、`social.react` 与回执查询。
- `application/socialServices`：`createSocialActionCenter` 与合成社交账户，和邮件行动中心相互独立。
- `entries/r9SocialDemo` 与 `r9:social`：present → 重复 present（不 toggle）→ unreact（absent）→ 批准后目标版本漂移被拒 → 安全通知 relay。
- 安全通知：派发与核对结果写入与邮件共用的 Delivery/outbox；`action_result` 只含 `action_ref`、执行/核验状态与 `needs_attention`，不含对象 id 或反应内容；通知失败只重试 Delivery，不重复 react。
- 未接入真实平台、未新增真实能力、未产生外部写；批准为本机 `local_user`，未接入 passkey/设备挑战。

验证命令与结果（Node v24.13.1）：

| 命令 | 结果 |
|---|---|
| `npm run typecheck` | 通过，无 TypeScript 错误 |
| `npm test` | 56 个测试文件、558 项通过、1 项跳过（新增 25 项） |
| `npm run build` | 通过 |
| `npm run r9:social` | `dispatch state=succeeded verification=verified changed=true react_calls=1 query_calls=1`；`repeat changed=false remote_state=present`；`unreact remote_state=absent`；`drift_guard code=payload_digest_mismatch react_calls=3` |

场景映射：

1. 目标/版本/公开范围绑定与漂移：`test/application/socialReact.test.ts` 的「计划绑定目标对象、版本、公开范围与目标状态」「批准后目标对象版本漂移…」「批准后公开范围扩大…」。
2. 不盲 toggle 与 unreact 新计划：同文件「重复设置同一目标状态不 toggle」「unreact 是另一条新计划」。
3. 能力门与零调用：同文件「未声明 social.react 能力时在写入与网络前拒绝」。
4. unknown 只核对：同文件「调用超时落为 unknown…不重复 react」「查询状态不匹配时保留 mismatch」。
5. 适配器行为：`test/adapters/fakeSocialReactConnector.test.ts`。

已知边界：只有合成平台 `fake-social`；没有真实平台接口核验、登录态、对象版本语义或撤销能力；没有 comment/reply/message、批量或跨账户；没有通知 Delivery、跨设备批准或真实 UI 表单。真实动作需用户点名平台、账号、对象、公开范围、目标状态、次数、期限、核验与撤销方式。

## 13. R10：主动观察与常驻 soak

### 功能范围

- 开放临近截止、待回复候选、等待跟进、新收集项汇总、待批准/unknown 和连接健康提醒。
- AutomationPolicy 只产生有界只读观察与建议；接受建议后进入正常受理，外部写仍需独立最终批准。
- 不为常驻而开启自动发信、自动提交、自动点赞或“届时由模型决定内容”。

### 部署前置

用户另批确认：运行时长、启停方式、监听/自启动项、接收人、读取账户与频率、每日预算、静默时段、保留、容量、模型预算、故障联系人和回退方案。

### soak 观察项

1. 调度 occurrence 去重、misfire、队列满、账户撤销和主机重启行为。
2. 受理、runner、broker、connector、存储和 delivery 分项健康，而非只看进程活着。
3. RSS/Private Bytes、句柄、线程、浏览器/子进程、模型请求与用量、通知失败和重复建议。
4. 重复外部动作目标为 0、unknown 自动重发为 0、未获准私密出口 canary 为 0。
5. 静默时段、明确 snooze/dismiss、建议去重和每日预算有效；未点击不算拒绝。
6. 有界 shutdown 后无未登记 timer/watcher/socket/子进程；恢复不自动重放行动。
7. 日志/备份/缓存按保留轮转，unknown 与抑制 tombstone 不被静默清理。

### 放行与回退

- L3 报告注明实际时长、版本、配置和异常，不拿短时 demo 或历史测试数代替。
- 回退为先停 scheduler 和新受理，再按顺序关闭 runner/connector/IPC/存储；撤销常驻项需按部署清单执行。
- 常驻失败不通过开放公网端口、云模型 fallback 或自动写来维持“可用”。

#### R10 切片 1 落地结果（2026-11-14，L0，合成）

已落地边界：`contracts`（`Suggestion`、`AutomationOccurrence`、四种建议类型、去重键、`maxAutomationOccurrences`/`maxSuggestions` 容量）、`domain/scheduler`（occurrence 窗口、IANA 静默时段、每日预算、补跑超期、建议稍后/忽略/重开状态机）、`ports/domainStore` 与 SQLite 迁移 v12（`automation_occurrences`、`suggestions`）、`application/schedulerService`（`tick`/`listSuggestions`/`snooze`/`dismiss`）、`entries/r10SchedulerDemo` 与 `r10:scheduler`。调度由宿主显式调用，进程内没有 timer、没有网络、没有模型、没有外部写。

验证命令与结果（Node v24.13.1）：

| 命令 | 结果 |
|---|---|
| `npm run typecheck` | 通过，无 TypeScript 错误 |
| `npm test` | 50 个测试文件、480 项通过、1 项跳过（R10 新增 2 个文件、27 项） |
| `npm run build` | 通过，输出到 `dist/` |
| `npm run r10:scheduler` | 首 tick 产生 2 条建议；同刻重复 tick 0 新增；snooze 到期原地重开；dismiss 后 0 新增；静默窗口 `quiet=2`；重启后 `already_recorded=4` 且 0 新增；暂停后 0 occurrence |

场景映射：

1. occurrence 去重与重启：`test/application/scheduler.test.ts` 的「到期事务与待复核收集项产生建议，同一时刻重复 tick 不重复」「重启后 occurrence 仍去重」。
2. 静默时段、预算、补跑超期与容量：同文件「静默时段只记录 quiet」「每日预算限制产出的 occurrence 数」「补跑超期记为 misfire」「容量满时记录 capacity，不删除既有建议也不抛错」。
3. 策略暂停与未登记模板：同文件「暂停策略后不再调度」「未登记模板只计数 unsupported」。
4. 建议生命周期：同文件「稍后到期后原地重开；忽略后同一对象版本不再提出」「对象 revision 变化后允许重新提出」「错误的 revision 被拒绝」。
5. 纯规则与候选生成：`test/domain/scheduler.test.ts` 覆盖 occurrence 窗口、IANA/跨午夜静默、UTC 日界、去重键与建议状态机；`scheduler.test.ts` 的「只读地识别截止、等待与行动待核对」覆盖候选生成且不读取正文。
6. 出口与身份：测试断言日志中不出现合成 canary，非本机已解锁 actor 的 tick/list 返回 `forbidden`。

已知边界：

- 本切片只有应用层调度与建议台账：没有通知投递、飞书卡片、工作台 UI、接受建议转入受理、连接健康类建议，也没有常驻 timer 或 L3 soak。
- 每个策略的 `schedule`/`quiet_hours`/`daily_budget` 仍由宿主 profile 提供，未写入 `AutomationPolicy`；不同策略目前共用同一模板 profile。
- 每日预算按“产生过建议的 occurrence 数/UTC 日”计；建议去重按对象 revision，不是按自然日重复提醒。补跑超期只记录 `misfire`，不回溯处理更早窗口。
- 建议只存类型、对象引用与去重键；读取建议仍需已解锁本机 actor。接受建议并转入正常受理留待下一切片，因此当前不存在“建议批准外部写”的路径。
- SQLite WAL 仍是本地普通文件，迁移 v12 只新增空表；不代表真实数据阶段的对象库、ACL 或加密边界已验收。

回退为移除 `domain/scheduler.ts`、`application/schedulerService.ts`、`entries/r10SchedulerDemo.ts` 与对应测试、`r10:scheduler` 入口；迁移 v12 的两张表可保留为空表，不涉及真实数据或外部效果。

#### R10 切片 2 落地结果（2026-11-14，L0，合成）

已落地边界：

- 工作台可见：`PrivateWorkbenchSnapshot` 增加 `suggestions` 与 `counts.suggestions_open`，页面新增 Suggestions 分区；只展示建议类型、状态、对象引用、revision 与时间，不复制标题或正文；读取仍要求已解锁本机 actor。
- 连接健康建议：`SUGGESTION_KINDS` 增加 `account_health`，`SUGGESTION_SUBJECT_KINDS` 增加 `account`；仅对 `paused | expired | revoked` 账户产生建议，活动/已验证账户不产生。
- `WorkbenchService` 直接按建议台账映射（上限 50 条），不新增网络、通道或外部写；建议操作仍由 `SchedulerService.snooze/dismiss` 完成。

验证命令与结果（Node v24.13.1）：

| 命令 | 结果 |
|---|---|
| `npm run typecheck` | 通过，无 TypeScript 错误 |
| `npm test` | 50 个测试文件、482 项通过、1 项跳过（切片 2 新增 2 项） |
| `npm run build` | 通过，输出到 `dist/` |
| `npm run r10:scheduler` | 回归：建议产生/去重/重开/忽略/静默/重启/暂停与切片 1 一致 |

场景映射：

1. 工作台展示且不复制内容：`test/application/workbench.test.ts` 的「快照列出建议但不复制标题；锁定后不可读取」，断言快照与 Suggestions 分区均不含标题 canary，且锁定状态返回 `unauthenticated`。
2. 连接健康建议：`test/application/scheduler.test.ts` 的「暂停账户产生连接健康建议，活动账户不产生」与候选生成用例中的 `account_health` 断言。

已知边界：仍无通知投递、飞书卡片、接受建议转入受理、工作台内 snooze/dismiss 操作按钮、每策略调度配置持久化与常驻 timer；本切片不改变任何外部写能力。

#### R10 切片 3 落地结果（2026-11-14，L0，合成）

已落地边界：

- 安全通知模板：`SafeTemplateArgs` 扩展为 `action_result | suggestion_ready` 联合；action 载荷形状不变，旧行仍可读取。建议模板只含 `suggestion_ref`、`suggestion_kind`、`open_count`，不含标题、正文、账户或收件人。
- 同事务入队：`queueSuggestionNotification` 在产生/重开建议的同一事务内写 Delivery 与 NotificationOutbox；同一建议同一 revision 只产生一条，snooze 到期重开（revision 增加）后再次提醒，dismiss 不产生新提醒。
- 飞书模拟通道支持 `suggestion_ready` 安全卡片：深链固定为 `pi-workbench://suggestions`，无批准按钮；沿用拒绝额外字段、未知模板、非法建议类型与非本地收件人的 `sink_denied`。
- relay 语义沿用 R3：通知失败只重试 Delivery，绝不重新调用业务连接器；重复 relay 不重复投递。

验证命令与结果（Node v24.13.1）：

| 命令 | 结果 |
|---|---|
| `npm run typecheck` | 通过，无 TypeScript 错误 |
| `npm test` | 50 个测试文件、485 项通过、1 项跳过（切片 3 新增 3 项） |
| `npm run build` | 通过，输出到 `dist/` |
| `npm run r10:scheduler` | `notify_relay: delivered=2 repeated=0 cards=2 templates=[suggestion_ready]`；其余去重/重开/忽略/重启/暂停步骤与切片 1–2 一致 |

场景映射：

1. 建议通知只含安全参数且不重复：`test/application/scheduler.test.ts` 的「建议写入安全通知 outbox，同一 revision 不重复，relay 只发安全参数」，断言载荷无 canary、重复 tick 不新增 Delivery、relay 后连接器调用为 0。
2. 重开与忽略的通知语义：同文件「稍后重开会新增一条通知，忽略不产生新通知」，断言 source_revision 为 [1, 3] 且 dismiss 后不再新增。
3. 通道运行时校验：`test/application/feishuControlPlane.test.ts` 的「建议通知只含引用/类型/计数，拒绝额外字段与未知类型」，断言卡片深链与计数正确、额外字段与未知建议类型均 `sink_denied`。

已知边界：仍是进程内 outbox 与模拟通道，没有真实飞书开放平台凭据、推送、手机通知或网络；通知只携带不透明引用与计数，不包含被引用对象文本；点击通知后的解锁流程、通知去重跨设备与送达回执未实现。

#### R10 切片 4 落地结果（2026-11-14，L0，合成）

已落地边界：

- `InboxService.captureSystem`：为宿主系统来源提供私密录入入口，来源固定为 `source_kind=system`、`source_trust=host_verified`，状态 `received`，后续照常 triage/确认；actor 仍必须是已解锁本机工作台。
- `SchedulerService.accept`：先只读校验建议与对象，再经 `captureSystem` 创建收集项，最后在独立事务把建议标为 `accepted`。`request_id` 由建议 id 确定性派生，重复接受返回同一收集项；关联对象已不可用时失败关闭，不凭空生成内容。
- 建议状态机增加终态 `accepted`：不能再次接受、忽略或稍后；接受只进入正常受理，不授予任何外部写、批准或账户权限。
- 接受建议本身不新增通知、不调用连接器；新收集项会在后续 tick 作为新事项被正常观察。

验证命令与结果（Node v24.13.1）：

| 命令 | 结果 |
|---|---|
| `npm run typecheck` | 通过，无 TypeScript 错误 |
| `npm test` | 50 个测试文件、489 项通过、1 项跳过（切片 4 新增 4 项） |
| `npm run build` | 通过，输出到 `dist/` |
| `npm run r10:scheduler` | `accept: status=accepted inbox_items=3 external_effects=none`；其余步骤与切片 1–3 一致 |

场景映射：

1. 接受进入正常受理且幂等：`test/application/scheduler.test.ts` 的「经正常受理创建 system 来源收集项，重复接受幂等且不重复生成」，断言来源语义、内容来自被引用事务、重复接受同一 inbox id、接受不新增 Delivery、连接器调用 0。
2. 状态冲突：同文件「已忽略的建议不能接受；错误 revision 被拒绝且不创建收集项」。
3. 对象不可用即失败关闭：同文件「关联对象不可用时失败关闭，不凭空生成受理内容」。
4. 领域终态：`test/domain/scheduler.test.ts` 的「接受与忽略互斥，accepted 为终态」，覆盖 accepted 不能再次接受/忽略/稍后。

已知边界：接受产生的是普通私密收集项，不会自动确认事务、不会创建行动计划；工作台页面仍无接受/稍后/忽略按钮（需要表单、会话绑定与 CSRF 设计，留待下一切片）；没有真实通知推送与常驻调度。

#### R10 切片 5 落地结果（2026-11-14，L0，合成）

已落地边界：

- `WorkbenchService` 新增 `snoozeSuggestion` / `dismissSuggestion` / `acceptSuggestion`：先校验本机会话（解锁与 actor 绑定），再复用 `SchedulerService` 的状态机与受理流程。
- 组合根 `createWorkbenchServices` 显式注入 `SchedulerService`；工作台与手机演示使用空 profile 的调度器，不因此启动调度或产生建议。
- 页面仍是纯只读 HTML（CSP `form-action 'none'`）：本切片只提供会话绑定的 API，不新增网络入口、表单或按钮，因此不存在绕过 CSRF 的写路径。

验证命令与结果（Node v24.13.1）：

| 命令 | 结果 |
|---|---|
| `npm run typecheck` | 通过，无 TypeScript 错误 |
| `npm test` | 50 个测试文件、490 项通过、1 项跳过（切片 5 新增 1 项） |
| `npm run build` | 通过，输出到 `dist/` |
| `npm run demo:workbench` / `npm run demo:mobile` | 回归通过：锁定、快照、批准、设备与应用侧流程与之前一致 |

场景映射：

1. 锁定与 actor 绑定：`test/application/workbench.test.ts` 的「会话绑定的建议操作…」断言锁定状态下 `unauthenticated`、其他 actor `actor_mismatch`。
2. 解锁后的稍后/忽略/接受：同用例断言 snoozed/dismissed/accepted 状态、`suggestions_open` 从 1 归 0、新增收集项与连接器调用 0。
3. 组合根回归：`demo:workbench` 与 `demo:mobile` 复跑通过。

已知边界：页面尚未渲染操作按钮（需要表单、会话令牌与 CSRF 设计）；本切片不新增任何 HTTP 监听、真实推送或外部写；接受建议仍只进入正常受理。

#### R10 切片 6 落地结果（2026-11-14，L0，合成）

已落地边界：

- `AutomationPolicy` 新增可选 `schedule`：周期、观察/等待窗口、补跑宽限、每日预算与静默时段；SQLite 迁移 v13 增加可空 `schedule_json`（`DOMAIN_DB_SCHEMA_VERSION = 13`）。
- 登记时校验数值范围与 IANA 时区；显式配置视为完整配置（省略 `quiet_hours` 即该策略无静默），未配置则回退宿主为该模板注入的 profile。
- 调度器按策略解析 profile：`profileForPolicy(base, policy.schedule)`；非法/损坏配置失败关闭，不静默降级。
- `r10:scheduler` 演示改为“宿主模板默认值 + 策略级 schedule”，静默/预算来自策略而非宿主常量。

验证命令与结果（Node v24.13.1）：

| 命令 | 结果 |
|---|---|
| `npm run typecheck` | 通过，无 TypeScript 错误 |
| `npm test` | 50 个测试文件、496 项通过、1 项跳过（切片 6 新增 6 项） |
| `npm run build` | 通过，输出到 `dist/` |
| `npm run r10:scheduler` | 策略级静默仍为 `quiet=2`；其余去重/重开/通知/接受步骤与切片 1–5 一致 |

场景映射：

1. 策略级静默与预算覆盖宿主 profile、重启保留：`test/application/scheduler.test.ts` 的「策略级静默与预算覆盖宿主 profile，重启后保留」。
2. 预算覆盖与未配置回退：同文件「策略级每日预算限制产出，未配置时回退宿主 profile」。
3. 非法配置拒绝：同文件「非法策略 schedule 在登记时拒绝，不写入策略」。
4. 纯规则：`test/domain/scheduler.test.ts` 的「策略级 profile 合并」，覆盖全量覆盖、省略静默与非法时区/周期。

已知边界：只持久化调度数值与静默时段，未实现按策略的接收人、保留期、失效规则或模板级能力声明；策略配置变更不影响已记录 occurrence 与既有建议；仍未接真实推送或常驻 timer。

#### R10 切片 7 落地结果（2026-11-14，L0，合成）

已落地边界：

- 已解锁页面的 Suggestions 分区渲染固定动作表单（接受 / 稍后 1 小时 / 忽略），只含建议 id、revision、动作与一次性渲染的 CSRF 令牌；不渲染标题、正文或账户。
- CSRF 令牌在解锁时生成（32 字节随机数），每会话一个，只出现在页面 HTML 隐藏字段；锁定、过期或重新解锁即失效。令牌不进入快照、日志或 URL。
- `WorkbenchService.submitSuggestionAction` 先校验会话与 actor 绑定，再做常量时间令牌比较，失败返回 `forbidden`；随后复用调度器状态机（accept/snooze/dismiss）。
- CSP 的 `form-action` 从 `'none'` 调整为 `'self'`，其余指令不变（无脚本、无外部资源、无 referrer）。本批仍未新增任何 HTTP 监听；宿主必须只接受同源 POST。

验证命令与结果（Node v24.13.1）：

| 命令 | 结果 |
|---|---|
| `npm run typecheck` | 通过，无 TypeScript 错误 |
| `npm test` | 50 个测试文件、497 项通过、1 项跳过（切片 7 新增 1 项） |
| `npm run build` | 通过，输出到 `dist/` |
| `npm run demo:workbench` / `npm run demo:mobile` | 回归通过：锁定、快照、批准与设备流程与之前一致 |

场景映射：

1. 表单与令牌：`test/application/workbench.test.ts` 的「建议表单：CSRF 令牌按会话绑定，错误/过期/旧令牌被拒绝」，断言锁定页无令牌、表单字段固定、CSP `form-action 'self'`、令牌不进入快照与日志。
2. 错误令牌与旧令牌：同用例断言错误令牌 `forbidden`、重新解锁后旧令牌 `forbidden`、过期后 `unauthenticated`。
3. 动作闭环：同一用例通过表单完成 snooze 与 accept，并断言 `suggestions_open` 归 0、返回收集项引用。

已知边界：没有 HTTP 服务器、同源判断或 POST 路由实现（由宿主负责）；令牌是会话级而非每次请求一次性，表格仍无并发请求限流；页面没有独立表单结果页，宿主需重新渲染。

#### R10 切片 8 落地结果（2026-11-14，L0，合成）

已落地边界：

- 建议状态增加终态 `expired`：对象不再需要关注、对象版本已变化或超过保留期时，tick 在生成新建议前标记过期，不计入待处理、不产生通知、不创建受理。
- 过期判据：用高上限候选集复核去重键（不截断、不使用业务窗口），或超过可配置 `suggestionTtlMs`（默认 7 天，最小 1 分钟）。`accepted` / `dismissed` / `expired` 终态不会被扫描改写。
- 修正过期扫描的 profile：截止/等待窗口使用无限上限，避免“截止时间仍在未来但超出 24h 观察窗”被误判过期。
- 对象版本变化时，旧版本建议过期、新版本产生新建议；同一轮不会先过期再重复提出。

验证命令与结果（Node v24.13.1）：

| 命令 | 结果 |
|---|---|
| `npm run typecheck` | 通过，无 TypeScript 错误 |
| `npm test` | 50 个测试文件、502 项通过、1 项跳过（切片 8 新增 5 项） |
| `npm run build` | 通过，输出到 `dist/` |
| `npm run r10:scheduler` | 去重/重开/忽略/接受/静默/重启/暂停步骤与切片 1–7 一致，无非预期过期 |

场景映射：

1. 对象失效：`test/application/scheduler.test.ts` 的「对象失效后建议过期，不再占用待处理计数且不产生通知」。
2. 终态保持：同文件「已忽略/已接受是终态，过期扫描不改写」。
3. 保留期：同文件「超过保留期的建议标记 expired，且不会在同一轮重新提出」。
4. 版本漂移：同文件「对象版本变化时旧建议过期，新版本产生新建议」。
5. 防误杀回归：同文件「对象仍有效时过期扫描不误杀（含截止窗口外但未逾期）」。

已知边界：过期判据是确定性启发式，不读取正文，也不推断“用户仍需要”；被过期后的同一对象版本不会自动重新提醒（需要对象 revision 变化）；保留期只控制扫描阈值，不做物理删除。

#### R10 切片 9 落地结果（2026-11-14，L0，合成）

已落地边界：

- 新增 `delivery_acks` 台账（迁移 v15，主键 `delivery_id + recipient`）：同一通知对同一接收人最多一条回执，重复确认幂等。
- `NotificationService.acknowledge`：仅已送达的通知可确认；首切片只接受 `local_workbench`，其他接收人由 schema 直接拒绝；写入回执与活动记录同事务。
- `getSafeStatus` 增加 `acknowledged` / `acked_at`；对已确认的投递再次“重试”不会增加投递次数或连接器调用。
- 容量上限 `maxDeliveryAcks`（默认 5,000）。

验证命令与结果（Node v24.13.1）：

| 命令 | 结果 |
|---|---|
| `npm run typecheck` | 通过，无 TypeScript 错误 |
| `npm test` | 52 个测试文件、517 项通过、1 项跳过（切片 9 新增 1 项） |
| `npm run build` | 通过，输出到 `dist/` |

场景映射：`test/application/actionCenter.test.ts` 的「投递回执幂等，未送达/未知投递/外部接收人与重复重试被拒绝」，覆盖未送达确认、首次确认、重复确认只写一次、状态视图、重试不增次数、未知投递与外部接收人拒绝。

已知边界：**没有跨设备传输**。回执台账已按 `(delivery, recipient)` 设计，但当前只有 `local_workbench` 一个接收人；真实设备接收需要设备通道、推送与单独授权。也没有跨设备已读同步、批量确认或回执过期清理。

#### R10 切片 10 落地结果（2026-11-14，L0，合成）

已落地边界：

- `AutomationSchedule.notification.mode`：`immediate`（默认，逐条提醒）、`digest`（每策略每 UTC 日最多一条摘要）、`off`（只留工作台，不提醒）。
- 摘要模板 `suggestion_digest`：只含 `digest_ref` 与按类计数（open/deadline/inbox/action/account），不含对象引用、标题或正文；同一天重复 tick 不会重复提醒。
- 飞书模拟通道支持摘要卡片（深链 `pi-workbench://suggestions`，无批准按钮），继续拒绝额外字段与未知模板。
- 接收人仍固定 `local_workbench`；真实设备/推送不在本切片。

验证命令与结果（Node v24.13.1）：

| 命令 | 结果 |
|---|---|
| `npm run typecheck` | 通过，无 TypeScript 错误 |
| `npm test` | 52 个测试文件、521 项通过、1 项跳过（切片 10 新增 4 项） |
| `npm run build` | 通过，输出到 `dist/` |

场景映射：

1. 摘要去重与安全参数：`test/application/scheduler.test.ts` 的「digest 模式每天最多一条摘要通知」，断言模板、计数、无对象引用、同刻重复 tick 不新增。
2. 关闭提醒：同文件「off 模式不产生通知但建议仍可见」。
3. 模式校验：同文件「非法通知模式在登记时拒绝」。
4. 通道校验：`test/application/feishuControlPlane.test.ts` 的「摘要通知只含分类计数，拒绝额外字段」。

已知边界：摘要按策略的自然日去重；可配置 `notification.time_zone`（IANA，缺省 UTC），非法时区在登记时拒绝。摘要只在本次 tick 有新建议时排队，不发送“无变化”的日报；接收人仍只有本地工作台。

回退为删除 `suggestion_digest` 模板与模式分支，恢复逐条提醒；已写入的摘要 Delivery 可保留为空闲数据。

#### R10 L0 合成 soak 运行器（2026-11-14，L0；不是 L3 真实常驻报告）

- `entries/r10SoakDemo.ts` + `r10:soak`：注入时钟模拟 7 天、每小时 tick；每日新增一个合成收集项；通知通道每第 3 次失败一次；中点重启同一数据根。
- 不变量：occurrence/建议去重、静默时段 0 新建议、同一来源 revision 不重复 Delivery、通知失败可重试、`connector_calls=0`、有界退出。
- 实测：`ticks=168 occurrences=1316 already_recorded=1149 produced=8 quiet_ticks=63 quiet_produced=0 restarts=1 suggestions=8 deliveries=8 unique_deliveries=8 attempts=11 delivered=8 failed_attempts=3 connector_calls=0`。
- 测试：`test/entries/r10Soak.test.ts`（3 天、72 tick）与 `test/entries/r10LiveSoak.test.ts`（真实计时、stop 文件优雅停止）；全量 58 个测试文件、561 项通过、1 项跳过（共 562 项）。
- live 运行器：`entries/r10LiveSoak.ts` + `r10:soak:live`，默认 24 小时/60 秒 tick，本地-only、无外部效果；`health.json` / `report.json` / `soak.jsonl`。2026-11-14 21:47 启动过一次 24h，21:52 切换短时测试而停止，未生成 report，不计为有效运行。
- 连续性：每次 tick 记录墙钟间隔，超过 5 分钟停止并标记 `continuity_ok=false` / `stop_reason=gap`；`stop` 文件可跨进程优雅停止。60 秒清醒测试：`ticks=60 failures=0 gaps=0 max_gap_ms=0 continuity=ok`。
- 边界：不证明真实进程时长、RSS/句柄、真实推送、HTTP 监听、自启动或 L3 验收；真实常驻仍需授权清单中的通道、监听、常驻、预算与回退参数。
- 详见 [`docs/R10_SOAK.md`](R10_SOAK.md)。

</details>

## 14. 依赖关系与可并行边界

```text
R0 → R1 → R2 → R3 → R4-a → R5 → R6 → R7 → R10
                         └→ R4-b ─┘          ├→ R8（独立课程线）
                                            └→ R9（独立互动/消息线）
```

- R4-b 的真实网络部署可在 R5 同一系统批次验收，但必须在授权清单中单列。
- R8/R9 复用 R1–R7 已验证的领域、行动和 OS 基座，但各自需要新的真实只读接口核验、动作 schema 和 L2 验收。
- R10 可先在 R3/R4 后用 fake 数据测试调度逻辑；真实常驻仍需已接入来源、部署授权和 L3 验收。
- 可并行的是不共享文件的文档研究、fake fixture 和独立只读调查；不得并行修改同一状态机、迁移或组合根，也不得用影子双发验证有副作用动作。

## 15. 安全矩阵到阶段的映射

| 安全项 | 首要阶段 | 后续真实/边界补验 |
|---|---|---|
| S01/S02 入口与模型全出口 | R2 | R5、R6、R10 |
| S03 日志/事件/通知/UI/临时文件 | R2–R4 | R5、R6 |
| S04 OS 文件/profile/IPC/网络 | R5 | R10 常驻复查 |
| S05 本地 provider 与 fallback | R2 | R5、R10 |
| S06 账户主体/过期/撤销 | R3 | R6、R7–R9 |
| S07 连接器隐式效果与读取故障 | R3 fake | R6 真实只读 |
| S08 用途/遗忘/旧候选 | R1/R3 | R6、R10 |
| S09–S11 批准/派发/核验/通知 | R3 | R7–R9 |
| S12 作业 | R8 fake 先行 | R8 L2 |
| S13 互动 | R9 fake 先行 | R9 L2 |
| S14 跨账户传输 | R8 fake 邮箱附件 + fake 课程接收端 | R8 另行点名的真实跨账户场景 |
| S15 执行通道路由 | R3/R5 | 具体 Browser/CU 批次 |
| S16 存储/密钥/容量 | R3 fake | R5 L1、R10 |
| S17 飞书通知兼容面与资料连接器边界 | R4-a / NEXT-08 | 可选通知和真实只读资料分别点名验收 |
| S18/S19 配对设备/手机批准 | R4-b | R5 L1、真实手机 L2 |
| S20 能力关闭与 public 回归 | 每个能力阶段 | R5、R10 |

某阶段只执行矩阵的适用子集时，交付中必须列出未执行编号，不能把“阶段通过”写成“S01–S20 全部通过”。

## 16. 每阶段固定交付物

每个实现阶段结束必须提交给用户审阅以下材料（不一定新建文档，可在交付回复中给出）：

1. 本批执行契约与实际文件白名单，标明任何扩围及原因。
2. 用户可观察行为、旧→新行为、配置/schema/存储版本和回退限制。
3. 规则 → 验证 → 结果表，区分 L0/L1/L2/L3，附准确命令、运行时版本和通过/失败/skip。
4. 正向闭环、故障、并发、安全和受影响回归；静态检查、fake、真实 OS 和真实账户分开。
5. 数据、模型、业务、通知、日志、导出和备份出口；新依赖、进程、身份、端口、证书和系统设置。
6. 未测项、已知限制、容量边界、unknown/迁移/回退处理和下一阶段前置条件。
7. 不自动提交、不自动发布；保留工作区供用户逐批审查。

## 17. 全局停止条件

任一阶段出现以下情况，停止扩围并保持可恢复状态：

- private 内容可能进入未批准模型、公共日志、通知、session、缓存或导出；
- 账户 subject、目标对象、最终载荷、公开范围、附件字节或对象版本不一致；
- dispatch intent 未可靠持久化，或批准/nonce/revision 无法验证；
- 结果 unknown、回执丢失、执行与核验不一致，且系统准备自动重试或换通道；
- 实际 OS/IPC/网络边界未验证，却准备接入真实私人数据；
- 队列/存储容量满且继续工作需要删除未决证据、明文转存或绕过保留策略；
- 新依赖、权限、监听、证书、OS 身份或系统设置未列入授权；
- 关闭后仍有未登记资源，或重启恢复需要重放可能产生副作用的请求；
- 测试失败归因不明。不得改他人文件、放宽安全断言或修改评估目标来消红。

停止不等于删除证据。保留安全日志、回执和最小审计，向用户说明已到达阶段、可确认事实、未知部分和下一步核对方法。

## 18. 尚未锁定的实施决策

决策已归入 §1 待办，不另建一份勾选状态：

| 尚待核定的决策 | 对应待办 |
|---|---|
| 私密存储保护、是否需要 SQLCipher 等组件、保留/备份恢复 | GATE-06 |
| Windows named pipe/认证、临时身份、网络、本地模型/runtime/遥测/资源预算 | GATE-01 |
| public provider 配置路径与工具 profile | NEXT-12 |
| WebAuthn RP ID、HTTPS 证书、私有网络与手机拓扑 | GATE-03 |
| 各真实服务的 API/scopes、回执与受控浏览器适配必要性 | GATE-02、GATE-04、GATE-07–09 |
| 通知接收人、运行预算与 soak 时长 | GATE-02、GATE-10 |

这些事项需要新增依赖、权限或系统配置时，必须在对应批次先说明依据、影响与回退，不能由“路线图已有此阶段”自动授权。

## 19. 当前完成度声明

后续执行与状态以 §1 待办为入口；各专项文档保留实施证据，历史通过记录不覆盖新发现的审查问题。以下保留 2026-11-14 的完成度快照供追溯。

<details>
<summary>展开 2026-11-14 完成度快照</summary>

截至 2026-11-14：

- R0–R4 的文档、合成领域闭环、Pi 安全分流、假邮件行动中心和本机/手机批准面已落地；R2 投影批准已跨重启持久化（L0），验收级别见各阶段记录。
- R5-a 进程内 IPC 基座、R5-b 专用 WSL2 矩阵与 Windows 路线 B `r5b1` 已在各自声明上限内通过；B5、真实模型与本机主机层强隔离未验证，因此不得表述为强隔离。
- R6 已完成 Gmail 离线实现与 SJTU IMAP 真实只读接入；真实读取仅限用户点名账户，源邮件未标已读，密码不落盘。只读保留期计划器已落地（不删除）。
- R7 已完成切片 1、3、切片 4 的离线部分，以及切片 2 的 SMTP 适配器、本地最终预览与真实单次发信（SMTP 接受、`unverified`，用户确认成功）；private Pi 的 reply/reply-all、forward 与按明确要求携带原附件的回复/转发已完成合成闭环。云草稿与正式 L2 验收（含可重复的收件回执）未开始。
- R8 已完成切片 1（连接器底座与 Canvas 只读）、切片 2（课程文件本地预检，
  含单个作业详情读取）、切片 3（上传计划与本机批准，零远端写）、切片 4
  （单文件离线派发核心与失败关闭的 `upload`/`dispatches`）、切片 5（提交
  计划/批准、单次离线派发、提交后只读回执核验，`submit` 失败关闭）和切片 6
  （重交计划/批准与离线派发核心、显式覆盖关系与独立 `course.resubmit` 能力，
  `resubmit` 失败关闭）；L0 合成验证通过。用户本人在终端隐藏输入真实 Canvas
  PAT 完成 `setup`（主体核验、凭据入 Windows 凭据管理器、`secret_echoed=false`），
  并确认课程读取正常；2026-11-14 真实单文件上传已执行一次（课程 93645 / 作业 436977，remote_file_id 14360369，未提交）；未提交、未重交，正式 L2 验收未开始。
- R10 已完成切片 1–10、L0 合成 soak 运行器与本地-only live 运行器（支持连续性检测与 stop 文件；60 秒清醒测试通过；24h 运行曾启动但未完成，未计为有效）；仍无真实推送/飞书凭据、无跨设备传输、无 HTTP 宿主、无常驻 timer，真实常驻 soak 与 L3 报告未开始。
- R9 已完成 L0 合成闭环（`fake-social` 的 `social.react`：目标状态语义、批准绑定、单次派发、只读核对与安全通知；25 项新增测试）；真实互动平台接入、passkey/设备批准与 L2 验收未开始。
- 已授权的真实动作：R6 SJTU 只读、R7 单次 SMTP 发信、R8 单文件上传（均按当批点名范围）；未授权的真实账户扩展、删除/轮转、系统权限变更、HTTP 监听与常驻服务均未执行。

</details>

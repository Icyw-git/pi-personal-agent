# Pi 内核接入设计

日期：2026-11-14。状态：**R2 已按本文第 4、7、11 节落地到 `src/adapters/pi` 与 `src/application`，使用锁定 Pi 1.5.2 与 faux provider；真实 provider、真实本地模型和真实账户尚未接入。**

关联：[总体架构](ARCHITECTURE.md) · [隐私与行动安全](PRIVACY_AND_ACTION_SECURITY.md) · [编码标准](coding-standards.md)

## 1. 已核实基准

本机实际命令结果：

- `pi --version` → **1.5.2**；
- `node --version` → **v24.13.1**；
- 包名：`@earendil-works/pi-coding-agent@1.5.2`；
- 依赖：`@earendil-works/pi-agent-core@1.5.2`、`@earendil-works/pi-ai@1.5.2`；
- Pi package engines：Node.js `>=22.19.0`。

本设计阅读了随包 `docs/sdk.md`、`rpc.md`、`cli-integration.md`、`extensions.md`、`security.md`、`session-format.md`、`how-pi-works.md` 和对应 SDK examples。旧记忆中 1.3/1.4 的行为不直接作为当前事实。

## 2. 选择 SDK，不选择 RPC 或 fork

| 方案 | 判断 | 原因 |
|---|---|---|
| TypeScript SDK | **采用** | 官方推荐的 Node 内嵌方式；可显式注入 model/session/settings/resource/tools，事件和生命周期完整 |
| Pi RPC 子进程 | 备用，不作为主架构 | 适合非 Node 宿主；本项目全 TypeScript，额外 RPC 只增加协议与进程管理 |
| 修改 Pi 源码 fork | 不采用 | 升级成本高；所需能力可通过 SDK、独立进程和宿主 broker 实现 |
| 只写 Pi extension | 不足以实现产品 | extension 与 Pi 同权限，无法独立持有 private store、账户批准和 OS 信任边界 |

SDK 解决 agent 能力复用；进程边界解决权限隔离，两者不能互相替代。

## 3. 复用与自建的责任分界

### 3.1 直接复用 Pi

- 模型请求、流式 assistant 响应、工具调用循环；
- public 会话树、active branch、压缩与恢复；
- `prompt()`、`steer()`、`followUp()`、`abort()`、`waitForIdle()`；
- `agent_start/end/before_settle/settled`、message/tool/retry/compaction 事件；
- ModelRuntime、SettingsManager、SessionManager、ResourceLoader；
- custom tools、受审 extensions、provider 配置和 TypeBox schema 互操作。

### 3.2 项目必须自建

- 入口 lane 分流、请求去重、业务 run 关联；
- 收集箱、事务、个人上下文和今日投影；
- 账户 subject、用途、scope、同意、撤销和设备；
- private store、DataRef 解引用、跨账户披露检查；
- ActionPlan、最终预览、批准、dispatch intent、execute/verify/reconcile；
- 安全通知、delivery、自动化预算和 OS 进程/网络边界。

不得为了让 Pi “管理一切”把这些事实塞入 `custom_message` 或工具文本。

## 4. 两类 Session Factory

### 4.1 配置矩阵

| 配置 | public runner | private runner | projection runner |
|---|---|---|---|
| SessionManager | 独立 public 目录的持久会话 | **inMemory 默认** | 新 public 持久会话 |
| ModelRuntime | 显式 public auth/models | **独立 local-only auth/models** | 用户指定 public provider |
| SettingsManager | 项目 public 配置 | 项目 private 配置，首切片关闭自动压缩/retry | public 配置 + 投影约束 |
| ResourceLoader | 明确选择的 public 资源 | **空 extensions/skills/prompts/themes/context** | 与 public 相同，但不继承 private 资源 |
| Tools | 按 public profile 最小开放 | 原请求期间获得宿主登记的有限 custom tools；模型自主选择 | 仅投影所需 public 工具 |
| cwd | 已登记 public workspace | 无用户工作区的受控空目录 | 新 public workspace/空目录 |
| provider fallback | 不自动换 provider | **禁止云 fallback** | 不超出批准目的地 |
| 历史跨 lane | 不接收 private 历史 | 不读取 public 历史 | 只接收获准投影 |

### 4.2 private factory 契约示例

以下只表达配置意图，不是当前已存在代码：

```ts
const settingsManager = SettingsManager.inMemory({
  compaction: { enabled: false },
  retry: { enabled: false },
});

const modelRuntime = await ModelRuntime.create({
  authPath: privatePaths.localOnlyAuth,
  modelsPath: privatePaths.localOnlyModels,
});

const { session } = await createAgentSession({
  cwd: privatePaths.emptyControlledCwd,
  agentDir: privatePaths.runtimeDir,
  model: approvedLocalModel,
  modelRuntime,
  settingsManager,
  resourceLoader: emptyPrivateResourceLoader,
  sessionManager: SessionManager.inMemory(privatePaths.emptyControlledCwd),
  customTools: approvedPrivateToolsForThisRequest,
  tools: approvedPrivateToolsForThisRequest.map((tool) => tool.name),
});
```

强制检查：

1. `ModelRuntime.create()` 在 private 不得使用无参数默认形式，避免继承用户全局 provider/credential 配置。
2. local-only models 配置只含已批准本地 provider；其凭据文件不含云账户密钥。
3. `emptyPrivateResourceLoader` 返回空 extensions/skills/prompts/themes/agents files，系统提示由项目固定版本提供。
4. `cwd` 不指向用户真实工作区，避免项目资源和默认工具路径形成隐式输入。
5. custom tools 必须由宿主组合根按当前主体登记；客户端、模型和扩展不能自行声明工具或扩大 scope。没有登记工具时仍以 `noTools: "all"` 创建。
6. 初切片关闭自动压缩和 retry，先证明单请求出口；以后开启时仍只能走同一 local-only runtime。
7. private subscriber 不把 message/tool/error 事件传给公共 logger、Feishu 或 control-plane 正文流。

### 4.2.1 private 会话连续性与工作项

private 继续使用 `SessionManager.inMemory`，不会为了续问把 Pi JSONL 写入普通文件目录。同一用户任务跨请求、跨重启时，宿主从受保护对象恢复 `header + entries` 到新的内存 SessionManager；Pi 负责 active branch、工具结果与后续压缩，宿主负责 WorkItem、设备、工作区、保留和遗忘。

恢复已有 entries 后必须用宿主本轮工具集合显式调用 `setActiveToolsByName()`。历史工具结果可作为当前任务的上下文，但历史工具不会因出现在 transcript 中而自动重新启用；历史批准也不会扩展当前授权。首个切片只保存当前 WorkItem 的最近完整 checkpoint，不按 token 或工具调用重复保存。

当前 `mobile_agent_requests.parent_request_id` 表示一次明确续问，宿主据此关联稳定 WorkItem。新任务创建 WorkItem，续问复用所属 WorkItem。已结算轮次把 Pi `header + entries` 和覆盖轮次保存为私密快照，正常续问从该快照恢复并提交本轮输入。新快照写入失败时，下一轮在旧快照上补入之后已保存的问答文字。旧请求首次续问时惰性创建 WorkItem，并仅用既有文字前文做一次 bootstrap；旧轮无法补造的工具结果不冒充已经恢复。same-WorkItem 的第二个在途请求返回 `run_already_active`，失败或中断轮不覆盖最近一次已结算快照。完整方案、迁移与后续遗忘/工作区切片见 [Pi 原生会话与持久工作项适配](PI_SESSION_WORK_ITEM_DESIGN.md)。

已完成轮次还可显式创建 `branch_from_request_id`。宿主保存该轮 Pi 用户 entry 及其父入口；恢复 WorkItem checkpoint 后使用 Pi 原生 session tree 移至父入口，再提交编辑后的输入。第一轮重试清空 leaf。新请求重新绑定当前工具面并保留原 WorkItem；后续轮次不进入新上下文，旧批准、外部计划、回执和工具闭包不会自动重放。附件轮次默认沿用原附件，也可在新分支替换附件。旧记录没有 Pi 用户 entry 时不显示重试入口。

原始 Pi 工具事件只映射为用户可理解的工作阶段：工作台与能力查询显示为“查阅工作台”，回顾与日历显示为“查看回顾”，本次与历史附件显示为“查找记录”，事实、事务、草稿和各类文件/图表/图片生成显示为“起草内容”，整机文件搜索、读取和写入显示为“读取工作区”。未明确映射的工具只显示通用“处理中”。工具名、参数、返回内容和 provider 错误都不进入手机事件。

### 4.3 public factory 契约

- ModelRuntime 可由用户明确选择现有 Pi public provider 配置路径，但应用只引用路径，不读取、打印或复制密钥。
- public session 目录与 private 数据根分离；public cwd 显式传入，不能默认扫描任意目录。
- ResourceLoader 只加载审查过的 public 资源；project trust 不是工具权限，也不自动信任新工作区。
- 首版工具 profile 建议分 `chat-only`、`read-only`、`workspace-write`；private handle/connector 工具不因 public profile 提升而出现。

2026-11-16 NEXT-12 切片 1 已把上述声明与 profile 策略离线落地（`contracts/providerProfile.ts`、`domain/providerProfile.ts`、`PublicProviderReadinessService`、`npm run e1:provider`，见 PLATFORM_EVOLUTION §10.28）：声明必须显式给出 provider/model/auth_path/models_path/tool_profile 与所需工作区，就绪检查只做语法与策略判断，不读取文件、不探测工作区、不调用 provider。切片 2 已把同一就绪视图接入工作台只读页（§10.29），页面不显示路径或密钥。2026-11-27 的正式 `config.magpie.json` 已固定 `personal-public` 为 Magpie `qoder-cn/dfmodel`、独立 `public-models.json`/`public-auth.json` 和 `chat-only`；该线路经真实编译宿主完成合成请求，并由 Magpie Usage 单列为 `Personal Agent`。当前手机统一入口按设计装配宿主私密工具，不使用这个 public provider 的工作区工具；目录级 public provider 的 `read-only`/`workspace-write` 继续由独立验收入口覆盖。

public 工厂已支持显式 `read-only` 与 `workspace-write`。宿主需提供绝对 `workspace_root`，工具以该目录为准，即使会话的 `cwd` 位于另一处。两种配置共用 `read` 与 `search`，`workspace-write` 另开放 `write`，支持在已有目录中新建或整体替换单个 UTF-8 文本文件。private、projection 与默认 `chat-only` 会话沿用原工具配置。真实 provider 和实际工作区留待部署核定。见 [只读离线证据](PLATFORM_EVOLUTION.md#next-12-read-only-offline)与[写入离线证据](PLATFORM_EVOLUTION.md#next-12-workspace-write-offline)。

## 5. 模型路由与凭据

### 5.1 路由决策

路由输入至少包括：lane、purpose、sensitivity、允许字段、provider 许可、本地模型健康、deadline 和 projection grant。

| 情况 | 路由 |
|---|---|
| public 普通问答/编码 | 用户选定的 public provider |
| private 查询、筛选、日期提取 | 本地确定性逻辑，优先不调用模型 |
| private 摘要、候选提取、草拟 | 已验证本地 provider；不可用则人工处理 |
| private 需要云通用规划 | 默认拒绝；仅在用户批准最小 projection 后新建 public run |
| credential 处理 | 不进入任何模型；由认证/connector 组件使用 |
| local provider 失败 | private failed/degraded，不自动切换 public |

provider 名称、`localhost` URL 或模型自述不能证明本地性。真实启用前检查进程、DNS/代理、遥测、模型下载、插件和实际网络连接。

### 5.2 凭据配置

- public ModelRuntime 可使用 Pi 官方 `authPath/modelsPath` 机制；路径由部署配置显式给定。
- 现有 Pi 用户配置只有在用户选择 public 复用时才接入，不复制到项目，不进入 fixture、日志和文档。
- private ModelRuntime 使用独立目录和最小配置，不读取 public auth。
- 邮箱、课程、社区账户 token/cookie 不属于 Pi model auth，统一由 private credential proxy 持有。
- 禁止通过环境变量把所有账户凭据注入 public runner；子进程环境按白名单构造。

## 6. 工具设计

### 6.1 public tools

按 run profile 显式选择，不默认全开：

- `chat-only`：无内置工具；
- `read-only`：只读文件/搜索等，限定 public workspace；
- `workspace-write`：经工作区锁和普通写策略开放必要工具；
- Browser/Computer Use 只用于 public 内容，private 页面不在这里打开。

Pi 自带工具没有逐次业务审批保证。需要审批的 public 高风险动作由宿主工具/进程策略补充，且不能声称进程内 hook 是 OS 沙箱。

### 6.2 private custom tools

首次零工具切片已允许后续按用例扩展。当前请求由宿主汇总有限 custom tools，Pi 根据用户自然语言决定是否调用：

- `capture_private_inbox_item`：当前实现私密 Inbox 候选录入的第一片子集。输入一条 1–4,000 字符的文本，在当前有效配对设备下创建来源为 `model_inferred`、信任级别为 `inferred` 的待整理 Inbox 项；同一手机请求中的同一内容重试复用原项，不直接确认事务；
- `manage_private_inbox`：按用户明确要求整理、延后、忽略或归档一条既有私域 Inbox 来源。Pi 先用私域搜索取得有辨识度的原文片段、状态与时间，`target.match_text` 和可选 `target.updated_at` 用于定位；多命中时零写入。`triage` 复用确定性解析并可能创建事务候选；`dismiss` 关闭来源但不解析或创建候选；`defer` 与 `archive` 只在既有状态机允许时执行。工具输出只有操作与当前状态，不返回正文、对象或来源标识；
- `inbox.create_candidate`：后续结构化入参的候选创建目标；当前片断只创建待整理正文，不伪造课程、截止时间或来源 ref；
- `propose_private_commitment`：`commitment.propose` 的首个可执行子集。输入标题、事务种类及可选的截止时间/时区、下一动作、项目和等待对象；宿主先落一条 `model_inferred` 私密来源，再复用确定性 triage 创建 `candidate` 事务。同一请求重复调用复用原事务，已确认或推进后的同内容重放不重开候选；
- `manage_private_commitment`：按用户明确要求确认、修改、开始、完成或取消一条既有事务。Pi 先用工作台或私域搜索取得完整标题，`target.title` 与可选的 `target.due_at` 用于定位；同名事务未用截止时间消歧时零写入。工具输出只有操作、事务种类、当前状态和稳定结果码，不含标题、字段内容、对象/来源标识或批准信息；“标成完成”只在用户明确说明已办时使用；
- `propose_private_fact`：`context.propose_fact` 的首个可执行子集。输入 `{ kind, value }`，在当前有效配对设备下创建来源为 `model_inferred`、信任级别为 `inferred`、状态为 `candidate` 的个人事实候选；只用于用户明确要求记住的稳定偏好、课程、项目、联系人、可用性或身份别名。同一手机请求中的同一 `kind` 与内容重试复用原候选；既有候选已由用户确认且内容相同时只返回“已经存在”，不重开候选或改写确认值；
- `manage_private_fact`：按用户明确要求确认、忽略或纠正一条既有个人事实。Pi 先用私域搜索取得 `fact_kind`、状态与内容，`target.match_text` 和可选 `target.observed_at` 用于定位；多命中时零写入。`correct` 只采用用户给出的最终值，并复用既有 generation/revision、旧值删除和显式确认规则；工具输出不返回事实值、对象/来源标识或批准信息；
- `prepare_private_email_draft`：`action.prepare_draft` 的首个可执行子集。输入只含收件人、主题和正文；宿主在有且只有一个 active 邮箱时选择账户，固定草稿可见范围为 private。同一请求重试复用确定性本地草稿；不创建计划、批准、派发、远端草稿或通知，也不调用连接器；
- `prepare_private_email_reply`：用户要求回复一封已收集邮件时，输入只含原邮件主题、发件人或正文中的独特片段、最终回复正文、仅在用户明确要求回复全部时设为 `all` 的 `audience`，仅在用户明确要求引用原信时设为 `true` 的 `quote_source`，以及仅在用户明确要求带上原文件时设为 `true` 的 `include_source_attachments`。宿主在未归档、未忽略的本地邮件中唯一定位来源，从标准发件人、原 To/Cc、当前账户与 RFC `Message-ID` 确定收件人、线程、`Re:` 主题和回复头；需要引用时追加原发件人、保存日期和逐行引用正文。需要原附件时只按保存的单个来源引用读取，任一附件失败时零草稿、零计划。宿主创建私密草稿与 10 分钟有效的 `email.send` 预览，工具不批准、派发、通知或调用发送接口；未命中、多命中或缺少标准 `Message-ID` 时零写入；
- `prepare_private_email_forward`：用户明确要求把一封已收集邮件转给新收件人时，输入只含原邮件主题、发件人或正文中的独特片段、用户点名的 `to`/可选 `cc`/`bcc`、可选附言，以及仅在用户明确要求带上原文件时设为 `true` 的 `include_source_attachments`。宿主唯一定位来源，生成 `Fwd:` 主题和带原发件人、日期、参与者、主题与正文的引用块，再创建私密草稿与 10 分钟有效的 `email.send` 待批准预览。原件读取仍只使用单个来源引用；未命中、多命中、来源账户不符或任一附件不可读取时零写入；
- `manage_private_email_draft`：用户明确要求修改既有本地邮件草稿时，用 1–500 字符的主题或正文片段定位唯一草稿，只更新其明确给出的主题或正文。收件人、线程、可见范围和附件不变；多命中或未命中时零写入。修订复用既有 revision/CAS 与草稿失效规则，不返回载荷、对象标识或批准信息，也不创建批准、计划、通知或调用连接器；
- `prepare_private_email_action`：准备 10 分钟有效的待批准发送预览。新邮件提供收件人、主题和正文，由宿主选择唯一可用邮箱并写入草稿。已有草稿只传主题或正文中有辨识度的 `target.match_text`，宿主沿用所选草稿的账户和当前载荷。同一请求重试复用计划，草稿变化后旧请求作废。工具返回处理状态，宿主登记预览入口，用户在手机上批准后单独发送；
- `action.prepare_draft`：后续扩大到其他草稿类型或待预览计划的统一目标；邮箱之外的字段、附件与计划不由当前工具推断；
- `source.get_private_semantic_view`：仅在 private runner 内返回本地语义所需内容。
- `list_feishu_groups` / `search_feishu_group_messages`：只读发现当前主体可见群聊并读取有界文本及图片/文件元数据；工具结果不含资源字节，用户打开原消息后宿主才按精确快照读取，结果不能变成批准或外部写。
- `prepare_private_feishu_reply`：在 `search_feishu_group_messages` 命中后，接收原消息快照与用户要求的最终正文；宿主重新读取并核对主体、群、时间与内容摘要，再复用既有 `message.reply` 服务创建固定 10 分钟有效的待批准计划。工具不批准、派发、通知或调用写接口。
- `prepare_private_feishu_message`：用户明确要求向群发送消息时，先由 Pi 列出或搜索可见群，再提交群标识与最终正文；宿主重新列出当前可见群并确认目标仍是群聊，随后复用 `message.send` 创建固定 10 分钟有效的待批准计划。工具不批准、派发、通知或调用写接口。
- `search_feishu_documents`：按用户自然语言查询搜索当前飞书主体有权限访问的文档。Pi 可选择总结果预算，默认 10、最多 80；宿主按每页 20 项自动跟随响应页并去重，只返回标题、种类和文档标识，不返回所有者标识，不写收集箱或行动台账。
- `read_feishu_document`：读取 `search_feishu_documents` 命中的 `doc`，或用户提供的单篇飞书 `/docx/` 链接；宿主复用既有账户与文档范围核验，返回有界正文，不写收集箱或行动台账。
- `get_my_workbench`：读取当前配对设备的近期事务、待确认、需关注和待处理动作摘要。先由既有设备待处理服务核验设备有效性；每段最多 8 项，不返回内部对象标识或邮件正文，不开放批准、派发、核对和修改。
- `get_personal_agent_capabilities`：回答用户询问“你现在能做什么、某个平台是否接好、为什么某项不可用”。条目由组合根实际装配生成，按类别筛选，区分只读、本地变更与外部写批准。询问特定平台时使用 `include_unavailable`，以显示未配置项和已知的授权问题。活动邮箱数量与飞书 OAuth 的本地失效状态在调用时读取。结果固定声明未做远端探测，省略端点、账户主体、凭据、路径和内部标识。
- `get_private_proposals`：用户问“你现在建议我先处理什么”或按时间、事项类型询问建议时，Pi 可读取当前仍有效的主动提案。工具复用主动建议服务对设备、来源 revision、稍后和忽略状态的复核，只返回具体标题、原因、已核实事实、准备步骤、类别与时间桶；默认三项，Pi 可按任务选择最多 20 项。宿主只把实际返回的提案登记为当前请求的只读结果，原请求页显示「本次找到的提案」，提案被批准、稍后或失效后旧链接关闭。内部提案标识、批准后请求正文和来源标识不进入模型结果，工具也不能代替工作台批准。后台主动调研不注册该工具，避免在调查下一个事项时递归读取既有提案。
- `search_private_workspace`：按用户给出的短词或短语搜索当前活跃的 Inbox、承诺与个人事实。Pi 可选择 1–50 条结果和 120–800 字命中摘录，默认 10 条与 400 字。工具直接读取当前事务数据，避免尚未重建的搜索索引漏掉刚记录的内容；每条只返回实体种类、事实种类（适用时）、状态、时间和模型选定长度的摘录，邮件项另带固定 `source_kind`，省略内部标识、修订与远端 message id，不重建索引、不写对象或调用连接器。宿主另行登记本次邮件来源，原请求页可打开本地邮件详情；来源更新或删除后停止提供旧链接。
  Pi 也可指定 `fact_kind` 检索当前已确认记忆。已知关键词时可以叠加 `query`。后续推理需要用到持久偏好时，以本次查询的有效记忆为准。
- `search_private_conversations`：按用户自然语言搜索当前配对设备的已完成问答。Pi 可选择 `query`、`speaker=user|assistant|both`、1–3,650 天回看范围、1–20 条结果和 120–1,000 字摘录，默认回看 90 天、双方、5 条与 320 字。宿主排除当前请求和其他设备，只返回状态固定为已完成的发言方、时间和有界摘录；内部请求标识不进入工具结果，历史内容也不能当批准、当前事实或当前对象指令。宿主把选中的原请求登记为原请求页「相关对话」链接，不自动把旧内容写回记忆或允许模型续跑旧 run。
- `read_private_conversation_turn`：使用搜索返回的 `turn_ref` 按需读回同一轮原问题或原答复，正文可按字符偏移续读。Pi 自己决定何时补读，手机沿用同一来源链接。引用限本次请求，每次读取复核设备及原任务的遗忘状态。
- `get_private_review`：按用户自然语言选择每日或每周回顾，可收窄来源并限制每来源条数。宿主固定当前配对设备、尾随时间窗和 `context_use` 用途，复用手机回顾的确定性投影；事务、收集箱和回执返回有界内容，事实只返回种类、状态与时间。工具结果移除内部标识、来源与事实原文，tombstone/停止使用内容不展示，不开放批准、执行、核对、通知或连接器调用。
- `record_proactive_prompts`：只在主动调研 run 中出现，只接受一个具体事项的结构化提案。`title` 是事项名称，`overview` 是一句话处理原因，`facts` 为 1–3 条已核实事实，`action_steps` 为 1–4 个顺序准备步骤，`prompt` 是用户批准后继续交给 private Pi 的完整请求。宿主校验字段、来源 revision 和当前事项后保存；模型答复文字不能生成提案或链接。工具不批准、不执行、不发送，也不改变账户。
- `discover_mcp_tools`：工作台统一列出已启用 MCP 的来源和工具名。Pi 指定来源后，宿主复用 Pi MCP 的 `tools/list` 读取该来源已登记工具的名称、标题、说明和规范化输入 schema。说明和 schema 是外部参考资料。
- `read_mcp_tool`：Pi 选择已启用的工具并按任务填写参数，宿主路由到已登记的连接。公开查询可直接使用预设，临时外送参数在原对话确认。远端 Magpie 密钥由宿主按环境变量名解析，连接前核验 `/v1/magpie/limit` 后注入固定 Bearer header；密钥正文不进入工具参数、事件、状态或模型上下文。工具结果按外部参考资料处理。

手机附带的图片不是新工具，也不创建第二套图像处理链。宿主把同一请求中的最多 16 张 JPEG/PNG/WebP 转换为 Pi 1.5.2 原生 `ImageContent`，随 `AgentSession.prompt(input, { images })` 进入 private run；单张上限 32 MiB、总量上限 128 MiB。宿主保存手机原片供原设备预览和下载；Pi 1.5.2 在进入会话历史前按当前模型的原生图片预算自动缩放副本并记录说明，不把未处理的原始大图永久带入后续上下文。模型自主决定是否查看图片、调用哪些已有工具或准备后续草稿；图片不能声明账户、工具、批准或外部写。请求元数据只保存私密对象引用，原请求页由宿主按设备归属读取，模型答复文字不能生成图片链接。

非图片附件通过同一 private run 的三个宿主工具接入。`read_private_attachment` 只在当前请求有附件时出现，Pi 选择附件序号和 `max_chars`；宿主读取 UTF-8 与带 BOM 的 UTF-16 文本，二进制格式只返回名称、类型、字节数和固定不支持状态，不暴露对象引用。`write_private_output` 把模型明确生成的文本、Markdown、JSON、CSV 或代码保存为本请求的私密结果，返回固定状态与序号，不返回对象标识。`generate_private_image` 只在组合根注入本地图片生成端口时出现，输入是用户目标而非公网地址，输出 MIME 和字节由宿主复核后写入私密对象。任务工具还可通过宿主专用 `record_output` 回调直接回传已有图片或文件，例如调研图表、截图、导出表格；模型看不到对象引用或字节，原请求页只显示任务结果和预览入口。原请求页按设备归属列出输入文件和生成结果；未配置本地图片生成器时该工具根本不会注册，也不会回退到云视觉或公网图片模型。

当前请求有附件时也注册 `attach_private_input(kind, index)`。Pi 按 `image` 或 `file` 的独立序号选择要随结果回传的原始字节。工具结果只含登记状态、输出序号、名称、MIME 和字节数。原请求页收到结束事件后加载这些结果。

文档需求由 Pi 理解并选择工具。Skill 可提供写作和排版规则，已接入的能力工具可生成实际原件，并通过宿主的 `record_output` 进入同一结果入口。当前私密 MCP 装配提供只读资料工具。对于普通文字报告，现有 `write_private_output` 可用 `.pdf` 文件名或 `application/pdf` 调用本机渲染器，复用已有 Skia PDF 能力。工作台继续按同一套 PDF 预览和下载流程展示文件。

同一工具接受 `.docx` 文件名或 Word MIME，交给宿主在本机生成可编辑文档。正文支持段落、三级标题和简单项目列表，Pi 或 Skill 负责组织内容。新增固定依赖 `docx` 9.16.0，使用其 Word 文档模型与 OOXML 打包，首次生成时加载。文档字节写入原有私密结果对象，手机继续用 Office 预览和下载接口。回退应用和 lockfile 可撤回生成能力，已有 DOCX 仍可打开。 [docx 官方用法](https://github.com/dolanmiu/docx/blob/master/docs/quickstart.md)

Pi 可按用户需要调用 `write_private_workbook`，按行提供工作表数据，保留数值、文字、布尔值和空单元格。首行可视为列标题并在 Excel 中冻结。本机适配器使用固定版本 `write-excel-file` 4.1.1 在内存生成 XLSX，复用已锁定的 `fflate`，首次调用时加载。工作簿通过 `record_output` 回到同一结果入口。回退应用与 lockfile 可撤回生成能力，已保存工作簿可继续预览和下载。 [工作簿生成库](https://github.com/catamphetamine/write-excel-file/blob/master/README.md)

Pi 还可在用户需要演示文稿时调用 `write_private_presentation`，按页提供标题、正文段落和演讲者备注。宿主使用固定版本 `pptxgenjs` 4.0.1 在本机内存生成可编辑 PowerPoint，统一使用清晰的中文文字版式；依赖树中的 `image-size` 固定为 2.0.3，避免当前审计中的解析器拒绝服务问题。生成文件通过 `record_output` 回到现有 Office 预览与下载入口，演讲者备注不混入正文预览。回退应用与 lockfile 可撤回生成能力，已经保存的演示文稿仍可读取。

遇到没有文字层的 PDF 或需要核对版式时，Pi 可对手机附件或已选电脑文件使用 `pdf_mode=image` 查看指定页。宿主沿用 PDF 预览渲染器，Pi 通过原生工具图片读取页图。当前私密模型须声明 `image` 输入，文本模型继续读取 PDF 的文字层。工具图片只存在于当前内存会话，模型答复仍经原有正文和事件接口返回。

有祖先附件的手机续问还会获得 `list_previous_attachments` 和 `use_previous_attachment`。列表按轮次给出文件名和序号，Pi 需要时再读取指定内容；用户要求附上原件时，沿用当前请求的私密结果入口。前文的附件字节不随续问提示词自动带入。

新请求可用 `search_private_attachments` 查找同一设备已完成请求中的原图、上传文件和 Pi 结果。Pi 可自主选择关键词、来源、日期范围及结果数，也可按当时的请求文字寻找难凭名称识别的照片。有原对话检索结果时，Pi 可直接使用它的 `turn_ref` 查找那一轮的附件。搜索返回附件信息和本轮引用。`use_previous_attachment` 接受该引用，复用现有本地附件阅读与回传。宿主把实际使用的附件所对应的原请求挂到「相关对话」。

同名附件可以用 `query` 加 `request_query` 一起查找，例如文件名是「安排.csv」，原问题提过「周五提交」。返回的是与历史对话绑定的已保存副本，按附件的来源和当时的时间辨认。若用户要电脑里的当前文件，Pi 重新定位并读取电脑路径。

正式及演练宿主给 `read_private_attachment` 装配了 PDF 文字读取。采用固定版本 `pdfjs-dist` 6.5.438，首次调用时才加载，PDF 字节来自当前请求的私密对象。解析器使用包内字体与 CMap，读取指定页的文本层，不渲染页面或调用外部服务。Pi 可以按页码、偏移和字符预算继续读取，空白页与扫描页可能没有文本层。依赖使用仓库 lockfile 安装，无新增系统组件。回退应用版本即可恢复原先的只存取 PDF 行为，原始附件和数据库格式兼容。

Office 读取和工作台预览共用本地适配器。新增并锁定 `yauzl` 3.4.0 和 `@xmldom/xmldom` 0.9.12，用于遍历 ZIP 目录和解析相关 XML。解析器只从内存里的当前文件读取必要部件，最多处理 2,048 个 ZIP 条目及 12 MiB XML。Excel 提取单元格坐标与已保存的值，PowerPoint 按演示文稿内的顺序提取幻灯片文字。计算、图片、演示版式和旧版 Office 格式仍交给打开原件的软件。加密容器无法预览时保留下载入口。回退应用版本并按原 lockfile 恢复依赖即可，原始附件和数据库格式兼容。

图表工具只在宿主提供本次请求的私密结果登记能力时开放。渲染器使用内存中的结构化数值和标签，输出固定大小规则的 PNG。`@napi-rs/canvas` 1.2.0 已由 PDF.js 间接安装，本批声明为直接依赖并在绘图时加载，使用系统已有字体。回退应用及 lockfile 可撤回图表能力，旧请求生成的 PNG 仍可读取。

普通 private 对话只装配一组整机原生文件工具，不再同时暴露旧的 `search_private_pc_files`、`refresh_private_pc_file` 和 `use_private_pc_file`。旧的共享目录配置仍保留在宿主中，用于解析此前登记的 `pc-file`、`pc-pdf`、`pc-workbook` 链接及其版本、请求归属和遗忘检查；新任务使用 Pi 的 `read`、`ls`、`find`、`grep`、`write`、`edit` 以及 PDF、Office 和附件工具。这样模型只看到一套文件入口，历史链接也不需要数据库迁移即可继续打开。

本机日历工具 `read_private_calendar` 使用 `ical.js` 2.2.1 解析 ICS 并展开重复事件，使用 `temporal-polyfill` 1.0.6 计算用户时区的自然日和跨夏令时边界。两项依赖锁定在仓库内，不更改系统时区。工具只返回标题、起止时间和是否全天，默认不会进入后台主动工具面。授权路径、日历备注及参会人不出现在工具结果。开启日程触发后，已有的 private Pi 主动调研入口收到同样的单一事项目录字段，并用 `record_proactive_prompts` 登记提案。原 UID 和重复实例键只用于宿主识别版本。

工具提供者还能取得宿主固定的当前 `request_id` 和仅供宿主工具使用的 `record_artifact` 回调，用于请求级幂等或审计关联；该上下文只由宿主传入，不能由客户端、模型或工具参数扩大。`capture_private_inbox_item` 只返回安全状态与 `/mobile/pending` 路径，不把正文或 Inbox 内部标识交给模型；宿主另行登记实际 Inbox 项，使原请求页可直接打开。`manage_private_inbox` 只返回操作与当前状态，不返回目标正文、对象或来源标识；整理产生候选时宿主登记事务，其他成功操作登记更新后的 Inbox 项。`propose_private_commitment` 只返回事务种类、当前状态和固定操作提示，不把标题、下一动作、项目名或内部标识交给模型；宿主另行登记实际事务候选，使原请求页可打开已有 Inbox 候选详情。`manage_private_commitment` 只返回操作、事务种类、当前状态和稳定结果码，不返回目标标题、字段内容、对象/来源标识或批准信息；成功状态由宿主登记到当前请求。`propose_private_fact` 只返回固定的待确认/已存在状态、事实种类和状态，不把事实值、事实标识或来源标识交给模型；宿主另行登记实际候选，使原请求页可打开受保护的事实审阅页。`manage_private_fact` 只返回种类、操作和状态，不返回事实值、对象/来源标识或批准信息；成功状态由宿主登记到当前请求。私域搜索为事实命中提供 `fact_kind`，但仍不提供内部标识。`prepare_private_email_draft` 只返回固定 `draft_created` 状态与 `/mobile/agent/page`，不把收件人、主题、正文、账户或草稿标识交给模型；宿主另行登记实际草稿，使原请求页可直接打开结果。`prepare_private_email_action` 只返回固定 `approval_preview_created` 状态、`awaiting_approval` 与同一安全路径，不把载荷、账户、草稿/计划标识或批准 nonce 交给模型；宿主登记实际计划，使原请求页直达最终预览。`prepare_private_feishu_reply` 与 `prepare_private_feishu_message` 同样只返回固定状态，不返回正文、来源或计划标识；宿主分别登记回复或发送计划，使原请求页直达消息最终预览。

`manage_private_email_draft` 的工具结果只含草稿种类、操作、当前状态和稳定结果码，不返回主题、正文、收件人、账户、草稿标识或批准信息；成功修订由宿主把最新 revision 登记到当前请求。同一请求对同一草稿重复登记时，展示版本只向前推进到较大 revision，不会把修改后的结果退回旧版本。

`prepare_private_email_reply` 的工具结果只含 `reply_preview_created`、`awaiting_approval`、附件数量和固定路径，不返回原邮件地址、主题、正文、线程、RFC `Message-ID`、附件名或来源引用、账户、草稿或计划标识。宿主根据实际写入的计划登记原请求结果，批准和发送仍由用户在既有最终预览中分别操作。

`prepare_private_email_forward` 的工具结果只含 `forward_preview_created`、`awaiting_approval`、附件数量和固定路径，不返回地址、主题、正文、引用内容、附件名或来源引用、账户、草稿或计划标识。宿主登记实际计划，用户在最终预览中核对新收件人、引用后的全文和附件，再分别批准和执行一次。

**不向模型注册**：`action.approve`、`action.execute_approved`、账户配对、同意修改、通用解引用、任意 HTTP、任意 JS、shell、通用文件读写和无约束 Computer Use。批准后的执行由宿主/broker 触发，而不是模型再次调用工具。

工具结果保持 private lane；不能因结果经过 `tool_result` hook 或截断就变成 public。

### 6.3 Schema 约束

- 输入只接受有限字段、长度、条数、revision 和 handle；业务约束在执行函数再次校验。
- TypeBox 的 `Type.Refine()` 不会在 Pi 工具参数校验中自动运行；不得把关键不变量只写在那里。
- Pi 可能做 loose coercion，宿主仍需验证原始类型、字符串长度、数组上限和业务枚举。
- 工具描述也是模型输入，不能包含真实账户名、邮件标题、token 或私人示例。

## 7. 事件到项目状态的映射

| Pi 事件/方法 | 项目用途 | 不应解释为 |
|---|---|---|
| `prompt()` resolved | 当前接受的 agent 工作结束，包括其自动恢复 | 所有业务行动成功 |
| `message_update.text_delta` | 同 lane 的即时 UI | 权威持久消息或可安全通知 |
| `tool_execution_start/end` | 手机显示当前受控阶段和去重的已完成阶段轨迹 | 工具参数、结果、调用标识或具体工具名 |
| `message_end` | 权威完成 assistant 消息 | 外部回执已核验 |
| `agent_end` | 一个低层 agent run 结束 | 整个请求已 idle |
| `agent_settled` | Pi 不再自动继续，更新 runner idle | ActionReceipt completed |
| `steer()` | 当前 assistant turn/工具后插话 | 立即打断当前工具或改变权限 |
| `followUp()` | 当前 pending work 后排入下一条 | 高优先级审批通道 |
| `clearQueue()` | 撤回尚未交接的 steering/follow-up 输入并返回数量 | 删除当前运行或已交接消息 |
| `abort()` | 停止本地活动并等待 idle | 已撤销远端副作用 |
| retry/compaction events | 自动恢复的尝试次数、上限与等待时间的低敏状态；用量、健康、出口审计 | 可忽略的第二模型出口、provider 错误正文或推理内容 |
| extension UI | public 交互辅助 | private 写批准或设备用户验证 |

host 在 prompt 前订阅；live delta 最终被 `message_end` 替换。业务 UI 同时显示 run 状态和 ActionReceipt，避免“模型说完成”覆盖真实回执。

## 8. 会话、压缩与遗忘

### 8.1 public session

- 使用 Pi v3 JSONL 树和 `SessionManager` API，不手写并行历史格式。
- 压缩、branch summary、context edit 都由 Pi active branch 语义管理；项目只保存 session/run 关联。
- public session 可能包含 prompt、工具参数、文件内容和凭据，导出/分享前必须审查；public 不等于“可随意公开日志”。

### 8.2 private session

- 默认内存；进程退出后语义上下文消失是可接受的默认降级，领域状态仍在 private store。
- 若未来需要持久私密对话，必须先设计受保护 transcript、保留和删除，不得把 `SessionManager` 直接改到普通文件目录。
- 自动压缩、branch summary、标题和 memory extraction 都是额外模型调用；private 只能在 local-only runtime 中执行，输出仍标 private。
- private forget 不能靠 Pi `context_edit` 代替：它只改变未来模型上下文，不删除原始 entry。真正的遗忘由 private object/domain store 的抑制和删除协议完成。
- private → public 不使用 fork/clone；只允许新 projection session。

## 9. Extensions、Skills 与项目资源

- private 默认仍使用空 ResourceLoader，不自动加载 `~/.pi/agent/extensions`、项目 `.pi`、`.agents/skills`、AGENTS 上下文或桌面 MCP。宿主可以显式注入已核验 private Skill：Pi 只收到 `SKILL.md` 中的名称、说明和虚拟位置；任务匹配时由固定 `read_private_skill_file` 工具读取该快照声明过的文本文件。宿主通过 `private_mcp` 显式装入已登记服务，工作台统一使用 `discover_mcp_tools` 和 `read_mcp_tool`；HTTPS Magpie 服务可显式引用网关密钥环境变量，宿主在连接前预检并仅向该 origin 注入 Bearer header。
- 接入有搜索或分页能力的资料工具时，按用途提供可选的查询范围、结果数或正文预算。Pi 根据用户意图选工具和参数，省略时使用工具默认值。连接器在预算内自动翻页，有未返回结果时标记部分结果。宿主继续校验账户主体、可见范围和资源硬上限。外部写工具沿用独立预览与批准流程。
- public extensions 必须源码审查并锁定版本；它们能查看 prompt、工具、文件、凭据和 session，不属于低权限插件。
- Skill 只提供领域知识、术语、流程建议和帮助选择 workflow；账号、用途、批准、隔离和 unknown 恢复必须在 host/broker 代码中。
- private Skill 的内容来源、资源版本、用途、逐文件长度与 SHA-256、总字节上限和出口在注入前绑定。未声明的路径、变化的字节、缺失的 `SKILL.md` 或无效名称/说明都会阻止启用；脚本、外部文件、Extensions 和桌面发现仍不开放。
- workflow 的可复用部分是状态机和前置/失败分支，网站具体动作属于版本化 connector，不让 Skill 动态生成任意 JS/Python 持久执行。
- public 与 private 都可使用宿主显式配置的 MCP，但分别绑定各自的 lane、配置、工具白名单、预算和出口。二者都不自动继承桌面 Pi 的全局工具或认证状态；私密 MCP 的结果仍属 private，MCP 协议本身不提升信任等级。

## 10. 错误与可观测性

- Pi command/prompt 接受、provider 失败、abort 和业务动作失败分别记录。
- SDK/HTTP error body、stack、response failed 事件可能含请求正文，先进入 private 受限错误对象，再映射安全 code。
- 部分流后不重放已显示文本；模型自动 retry 配置和 host retry 不得叠加成无界请求。
- usage 按 run/model role/lane/provider 记录数值；缺失 usage/价格显示 unknown，不当 0。
- private 的日志只保留 run id、状态、模型配置 id、token 数值、错误 code 和耗时；不记录模型 prompt/response 文本。

## 11. 首个 Pi 切片的测试契约

1. **配置静态/运行检查**：private factory 的 model registry 只有本地 provider，资源列表为空，实际工具名单与宿主传入集合完全一致，session 无文件路径。
2. **fake local provider**：private prompt 能产生摘要/候选；fake cloud provider 调用次数为 0。
3. **fake cloud public**：public prompt 正常流式输出并持久化；不会创建 private session 文件。
4. **canary**：private 原文可出现在 fake local 请求，但不出现在 fake cloud、public JSONL、公共事件、日志、通知和错误文本。
5. **local 失败**：返回 `local_model_unavailable`，cloud 调用 0，系统允许人工输入/编辑。
6. **事件**：delta 后由 message_end 替换；agent_end 后发生 retry 时 run 不提前完成；agent_settled 才 idle。
7. **控制**：活跃 run 必须显式 steer/followUp；abort 后 wait idle；dispose 后无监听/后台资源。
8. **工具**：模型可创建候选/草稿并从已登记 MCP 白名单中选择只读工具，但无 approve/execute 或通用 MCP 发现工具；schema 绕过、额外字段和超大输入被拒绝。
9. **模式切换**：private → public 只携带用户预览过的 projection；新 public session 不含 private 历史。
10. **重启**：public 会话由 SessionManager 恢复；private 领域状态恢复，内存对话明确重建，行动不自动重放。

## 12. Pi 原生能力到手机端的取舍

Pi 1.5.2 已提供会话、流式事件、工具、模型选择和上下文管理。手机工作台应把 Pi 的完整能力折叠成少量用户语义，而不是复制 Pi 的控制台或暴露 RPC 方法。判断标准是：这项能力是否直接帮助用户完成或理解当前任务；用户是否需要理解 Pi entry、branch、provider 或 tool id 才能安全操作。

| Pi 原生能力 | 当前项目 | 手机端取舍 |
|---|---|---|
| `prompt()`、流式文本、权威 `message_end` | 已接入；文本增量实时显示，完成后以 Pi 最终答复为准 | **主路径采用。** 处理中显示阶段和答复，结算以宿主结果为准。 |
| `tool_execution_start/end` | 已折叠为查阅、整理、核对等安全阶段轨迹 | **主路径采用。** 只显示用户能理解的动作，不显示工具参数、结果正文或调用标识。 |
| `steer()` | 已接入为原请求页的「补充说明」 | **主路径采用。** 一个输入框表示“补充当前任务”，不让用户选择 steering 和 follow-up 两种内部模式。 |
| `followUp()`、排队策略 | runner 已有接入口；手机没有单独表单 | **不单独暴露。** 当前运行中的补充使用 steering；完成后从「接着问 Pi」恢复同一 WorkItem。只有用户明确需要“本轮完成后再处理”时才增加一次选择。 |
| `clearQueue()`、`abort()` | 已接入「撤回排队补充」和「停止本次处理」 | **主路径采用。** 停止只表示结束本地运行；已经派发的外部动作仍须通过 business receipt 核对。 |
| Pi session、SessionManager、分支与 compaction entries | WorkItem checkpoint 已保存并恢复 Pi 原生 session | **复用而不重做。** 用户看到原任务和「接着问 Pi」，看不到 Session JSONL、entry id 或 branch。 |
| `setModel()`、`cycleModel()`、可用模型查询 | 手机已接 `setModel()`，宿主配置可选模型与新对话默认值 | 手机显示已登记选项，由宿主解析到 local-only runtime。运行中切换适用于下一次推理。 |
| `setThinkingLevel()`、`cycleThinkingLevel()`、`supportsThinking()` | 手机已接 `setThinkingLevel()`，选项来自 Pi `getSupportedThinkingLevels()` | 「推理强度」独立选择。电脑端配置每个模型的默认等级，手机仅显示当前模型支持的等级。 |
| 自动 compaction、`compact()`、`abortCompaction()`、`getContextUsage()` | 手机对话已复用 Pi 自动整理和用量，空闲对话可在「对话数据」手动整理 | private 整理沿用当前已登记的本地直连模型。手机只收用量比例和整理状态。 |
| `getSessionStats()`、token/cost/usage | 运行事件和用量已隔离记录，手机只保留必要运行状态 | **简化展示。** 默认可显示上下文是否健康；Token、费用和详细统计放在高级信息。 |
| `navigateTree()`、`fork()`、branch summary | `SessionManager.branch()` 与 checkpoint 恢复已接通；尚未开放 branch summary 编辑器 | **使用用户语义“从这一轮重新尝试”。** 宿主从所选 Pi 用户 entry 的父入口建立新分支；不展示 session tree、entry 或 branch 标识。 |
| `newSession()`、`switchSession()`、重命名、会话列表 | Pi 原生支持；当前产品使用 WorkItem 组织续问 | **不让用户直接管理 Pi session。** 工作台列任务对话；新任务、续接和必要分叉由宿主映射到 Pi session。 |
| 工作目录 `cwd` 与项目资源发现 | Pi session 固定工作目录；当前 WorkItem 绑定宿主批准的 workspace identity | **会话内拒绝改变根目录。** 用户在开始新任务时使用宿主已授权的 workspace；后续续问沿用原绑定，模型不能通过工具参数扩围。 |
| 文本和图片输入、工具图片结果 | 已接入手机图片、文件和多格式结果预览 | **主路径采用。** Pi 接收模型需要的原生图片内容，宿主负责上传、格式限制、输出登记和归档。 |
| Skills、custom tools、MCP、ResourceLoader、extensions | 宿主可显式注入已核验资源；手机已有安全的调用结果与只读状态页 | **调用复用，管理留在桌面端。** 安装、启停、版本升级、白名单和凭据变更只在本机受保护配置中完成。 |
| provider、auth、`models.json`、OAuth/API key | 由宿主启动和预检管理 | **桌面端专用。** 手机不接收凭据，也不能通过自然语言改写模型端点或登录状态。 |
| 自动 retry | Pi 事件已折叠为安全进度；当前配置默认关闭 | **只显示进度。** retry 只恢复模型请求；有副作用的外部动作仍执行查询式核对，不能由 Pi retry 再发送一次。 |
| shell、任意文件工具、export/share、bug report | Pi 内核或扩展可以拥有 | **手机不开放通用入口。** 产品或桌面诊断可提供窄功能，但不能成为绕过批准、工作区和遗忘边界的通道。 |

实现顺序按用户价值和安全复用关系排列：

1. **模型与推理强度。** 先提供安全状态和宿主已批准选项，再在会话记录中保存当前设置。Pi 原生设置允许处理中切换；工作台调用 `setModel()` / `setThinkingLevel()` 后显示设置从下一次模型推理生效，已经开始的模型调用与工具调用不重放。切换失败保留原设置。电脑端指定新会话默认模型及每模型默认推理强度；手机选择可覆盖当前会话。
2. **上下文用量与整理。** 手机私密对话使用 Pi 原生 threshold 和 overflow 路径。每个模型为整理预留至多四分之一窗口（上限 16,384 tokens），近期内容的保留目标为三分之一窗口（上限 20,000 tokens），模型切换时用对应设置。整理使用该对话当前的本地直连模型，保留既有禁用自动网络错误重试的设置。宿主把进度折叠为手机用量和状态，快照仍保存 Pi 原生 entries。手动整理从已保存快照打开临时内存会话，调用原生 `compact()`，成功后按工作项当前修订保存。原生整理保留历史条目，供用户在原对话回看。宿主关闭时取消在途整理。
3. **提案修改后重新调研。** 用户在提案页写修改意见，宿主创建新的 private Pi 请求，在原来源与当前 revision 上生成新提案 revision。旧批准失效，新版本仍由用户批准。
4. **任务内重启点。** 已完成轮次可映射为“从这一轮重新尝试”。新请求复用 WorkItem 与 Pi session tree，旧分支、答复和外部回执保留，后续轮次不进入新上下文，旧动作不重放。附件可沿用或替换；branch summary 编辑器暂不开放。

以下属于明确重复或高风险做法，不进入手机产品：

- 另造第二套消息树、thinking 状态、工具循环或 context compressor；
- 把 Pi RPC、session entry、branch 或原始 tool result 做成手机开发者控制台；
- 让用户在手机编辑 provider URL、模型密钥、MCP 命令或 extension 源码；
- 把模型切换当作权限提升，或让模型自行扩大 private provider、工作区和工具白名单；
- 用 Pi retry 代替业务租约、派发意图、未知结果核对和人工批准。

### 整机工作区与原生文件工具

已配对手机发起普通对话时，宿主在本次 Pi 会话中启用原生文件工具。新对话与续问均可使用。范围采用当前 Windows 用户可访问的本地卷。Pi 的 `cwd` 给相对路径提供起点，绝对本机路径可定位其他目录和本地盘。续问可以使用原会话的文件线索，执行前仍按当前位置和版本读取。各任务的 Pi 会话和上下文各自持久化。

用户要求把找到的电脑原件附到当前答复时，Pi 可调用 `attach_local_pc_file`。宿主按本机绝对路径打开普通文件，容量允许时可保存一份当前版本的完整副本。用户只要预览时，Pi 可选 `operation=open`。原件超过会话附件容量也走原版本链接，手机按需预览或区间下载。工具只向 Pi 返回文件名、类型、大小与附回状态，工作台链接仅对原设备有效。新任务无需登记共享目录，配置中已有的共享目录只用于旧引用兼容，不会重新向 Pi 注册旧共享工具。外部发信、消息和课程提交仍走各自的批准与执行流程。

需要理解电脑上的 PDF 时，Pi 将搜索命中的绝对路径或本轮历史查找返回的 `file_ref` 交给 `read_local_pc_pdf`。用户说「刚才打开的 PDF」时，可先用 `search_local_pc_file_history` 的 `current_conversation` 范围查找在线原件；上传的文件和保存的副本走附件历史。阅读工具复用现有按页解析，支持页码、字符预算和续读偏移。首次打开的文件版本用于本轮后续读取和回传，源文件变化时要求重新定位原件。空文本页会标明是否可用当前模型查看页图。用户要求核对全文时，答复给出来源页码和未检查的页。

普通手机对话里的 Pi `read` 对 `.pdf` 路径也复用这个阅读器。路径仍由 Pi 解析，宿主返回第 1 页至多 6,000 个字符、总页数及可用的页内续读偏移。更长文本、其余页和页图继续使用 `read_local_pc_pdf`。非 PDF 路径沿用 Pi 原生读取。

电脑上的 DOCX、PPTX 和 XLSX 可用 `read_local_pc_office` 按段落组、幻灯片或工作表窗口直接读取。普通 `read` 也会经同一阅读器返回首组段落、首张幻灯片或首个工作表窗口。指定其他节和精确行列时用 `read_local_pc_office`。三个格式复用原件范围读取和版本核验。需要从答复打开文件时，Pi 继续使用原件在线链接。

电脑上的录音和视频可用 `read_local_pc_media` 通过绝对路径或本次对话的历史 `file_ref` 直接读取。Pi 先用原生 `find` 等工具定位未知路径，再按任务选择音频窗口转写、视频画面或视频音轨片段；要求随答复返回画面时设置 `attach_frame`。工具不要求共享目录前置配置，并沿用当前 Windows 用户权限、同一轮原件版本核验、本机转写/解码配置、手机结果预览和遗忘边界。旧的 `use_private_pc_file(operation=read)` 只保留给历史共享引用。

优先复用 Pi 1.5.2 的 `read`、`ls`、`find`、`grep`、`write`、`edit` 定义及其文件操作接缝。用户只提供文件名、内容或用途线索时，Pi 可以先调用 `list_pc_search_roots` 取得用户目录和已就绪的本地盘符，再从可能的目录扩大搜索。Windows 上这个工具只在调用时运行一条固定的卷枚举命令。文件名搜索经 Pi 的 `find` 接缝使用 Node 的本地 glob，支持递归扫描且无需安装 `fd`。内容搜索仍复用 Pi 的 `grep`，沿用其文本格式与忽略规则；已定位的文件可直接 `read`。宿主检查当前设备和 Windows 文件访问结果。手机继续用附件预览和原件入口查看结果。写入根据用户当前任务执行。外部发送、上传、提交仍使用各自的行动批准。后台调研沿用独立来源配置。

手机私密对话现在显式注册 Pi 1.5.2 的 `read`、`ls`、`find`、`grep`、`write`、`edit` 定义。它们使用当前 Windows 用户的文件权限，以私密 profile 的 `cwd` 作为相对路径起点，并可按绝对路径访问其他目录和本地盘。工具开始/结束只投影为「读取工作区」，手机不会收到工具参数、返回正文或绝对路径。Pi 上下文整理不注册这组文件工具；后台调研仍使用各自的只读来源。

已用锁定的 SDK 和 faux provider 在两个临时目录验证原生接缝：从手机私密对话按绝对路径创建文件、读取和精准编辑，目录列举正常，模型侧只收到 Pi 原生工具结果。真实 Pi 模型的文件选择质量和华为手机的任务体验留统一验收。

离线验收用两个合成目录和两个独立 Pi 会话，覆盖跨目录读取、查找、准确路径、写入新文件、编辑原文件、跨会话读回最新版本、不可访问项和撤销后拒绝。另用现有原件预览入口核对手机能打开得到的文件。正式启用以本机账户和已配对手机的实际测试记录为准。

#### 整机搜索提速方案

当前 `find` 的 `limit` 约束返回结果数量。命中不足时，递归查询仍会遍历本次查询范围。一次本机只读抽样各跑三遍，精确路径属性查询耗时 0.3–1.4 ms，在 `src` 递归查不存在的文件名耗时 11.6–20.5 ms，在仓库根目录做同样查询耗时 541.2–638.0 ms。这些数字仅计本地文件操作。整盘扫描、正文搜索和模型往返还需单独测量。

1. 有绝对路径时直接读取。只有文件名或主题时，Pi 利用提问线索、原对话路径和常用目录选择起点。按正文搜索时先用路径、文件类型或日期缩小范围，再调用 Pi 的 `grep`。
2. 文件名未知位置时，优先利用系统已有的本地索引查询文件名和路径；记得正文片段但不知道文件时，可把字面短语传给同一索引的正文查询，并结合已知目录和文件类型先得到候选。Windows Search 是否运行及其目录覆盖率须先在目标机核实。命中后按 Windows 当前权限重新读取、检查元数据或用 `grep` 精确核对。索引不可用、命中不足或范围未覆盖时，由 Pi 按可能的目录继续用 `find` 或 `grep`，需要时扩大到本地卷。[Windows Search 索引处理](https://learn.microsoft.com/en-us/windows/win32/search/-search-indexing-process-overview) · [Windows Search CONTAINS](https://learn.microsoft.com/en-us/windows/win32/search/-search-sql-contains)
3. Pi 根据任务决定查找范围和结果条数。宽范围遍历支持取消并标明已查范围与是否查完。先用合成树验证命中、未命中、索引失效、目录外命中、文件移动及取消。效果分别记录首次候选耗时、范围扫描耗时和手机从提问到出现可用结果的耗时。

文件名查找现已使用 Pi 的每次调用取消信号。宿主在目录遍历节点和取得命中时检查该信号。停止之后，待完成的文件系统读取可返回，遍历随即结束。取消发生在首次命中之前也有效。另一次并行查找继续使用自己的信号。

2026-11-26 的开发机没有注册 `WSearch` 服务，正文索引查询按“不可用”回退。合成回归覆盖生成的 `CONTAINS(System.Search.Contents, ...)` SQL、目录与扩展名组合、特殊字符和只给正文线索；真实全文索引命中与耗时仍待有索引覆盖的 Windows 环境验收。

Windows 手机对话已接入 `search_indexed_pc_files`。用户只记得文件名片段且位置未知时，Pi 可先调用这个工具。查询只读已运行的 Windows Search 本机索引，支持按本机目录缩小范围。宿主排除失效路径、目录和所选范围之外的结果。结果标明只覆盖索引收录范围，索引不可用或没有合适候选时可继续使用原有 `find`。本机用编译后的工具查询系统自带快捷方式命中一次，用合成文件名验证未命中。耗时分别为 650 和 414 毫秒，包含启动查询进程，手机端耗时及整盘覆盖仍待实测。[微软索引查询文档](https://learn.microsoft.com/windows/win32/search/using-sql-and-aqs-to-query-the-index)

`query` 可传一个名称片段，也可传最多六个片段。多片段需要都出现在文件名中，顺序不限。若请求给出格式，Pi 可用 `extension` 指定最后一段扩展名。查询在返回数量限制前应用这些条件，同名前缀的其他格式不占名额。目录、格式、结果条数均由 Pi 根据请求选择；线索不足时可省略目录或格式。单片段调用沿用原行为。[Windows 索引扩展名字段](https://learn.microsoft.com/en-us/windows/win32/properties/props-system-fileextension)

记得正文短语但不知道文件时，Pi 可把 `content` 设为单个短语或最多四个字面短语，并同时给出已知目录或扩展名。索引先用 `CONTAINS(System.Search.Contents, ...)` 返回可能包含这些短语的文件，再由 Pi 用 `grep` 或读取工具精确核对。命中数量受 Pi 选择的 `limit` 限制，索引不可用或未覆盖时仍回退目录搜索。

索引查询返回实际限定目录和本次耗时。`find` 保留 Pi 原有相对路径输出，另附绝对搜索目录、总耗时、首个命中耗时和结果是否截断。Pi 据此直接读取合适的候选，遇到未解决的查找时可以说明查过的范围。未截断仅表示本次可遍历范围内的结果返回完毕；索引未命中也不能证明整盘没有该文件。取消沿用 Pi 中断状态。耗时不含模型往返，不额外写入诊断日志或推送路径。

面对宽范围的模糊名称，Pi 可以给 `find` 传入可选的 `budget_ms`。遍历达到预算时保留先前的命中，并报告 `limited: true` 和 `stop_reason: "time_budget"`。到点仍无匹配时只表示部分范围未找到。预算在文件系统遍历返回控制权时检查，当前系统读取耗时可能使最终时间稍长。省略预算时沿用原来的有界结果数和主动取消机制。

模糊线索直接在对话输入。例如「找一下文件名里有预算的表格」，Pi 可把「预算」作为名称片段交给 `find`。记得用途时，Pi 可以尝试相关名称，并在候选目录里检查可搜索的正文。目录线索优先作为搜索起点，命中多个文件时结合路径、日期和必要的内容判断。仍无法区分时列出候选。当前 `find` 支持名称片段和限定子目录，Windows 反斜杠路径也按同一子目录规则查询。图片和扫描件的内容是否可查取决于已有文字提取或索引。

## 13. 升级与参考

实现时 lockfile 固定 Pi 版本。升级需对照 changelog、导出的 `.d.ts`、session format 和上述测试，不依赖全局 Pi 已更新就改变项目行为。

本机随包资料：

- `D:/npm/node_modules/@earendil-works/pi-coding-agent/docs/sdk.md`
- `D:/npm/node_modules/@earendil-works/pi-coding-agent/docs/extensions.md`
- `D:/npm/node_modules/@earendil-works/pi-coding-agent/docs/security.md`
- `D:/npm/node_modules/@earendil-works/pi-coding-agent/docs/session-format.md`
- `D:/npm/node_modules/@earendil-works/pi-coding-agent/examples/sdk/12-full-control.ts`

上游源码与文档入口：[earendil-works/pi](https://github.com/earendil-works/pi)。在线 main 可能晚于本机 1.5.2，具体行为以项目锁定版本的随包文档和 declarations 为准。

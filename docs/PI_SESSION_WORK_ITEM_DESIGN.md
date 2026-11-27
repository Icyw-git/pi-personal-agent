# Pi 原生会话与持久工作项适配设计

日期：2026-11-22

状态：**切片 A–E 已完成离线落地；手机效果与真实模型评估待统一验收。** 本设计不另建 agent loop、消息树、工具循环或压缩器。Pi 继续拥有会话；宿主只补充业务工作项、设备归属、工作区绑定、受保护恢复和批准边界。

关联：[Pi 内核接入](PI_KERNEL_INTEGRATION.md) · [总体架构](ARCHITECTURE.md) · [产品设计](PRODUCT_DESIGN.md) · [隐私与行动安全](PRIVACY_AND_ACTION_SECURITY.md) · [交付路线图](DELIVERY_ROADMAP.md) · [离线回归](../test/adapters/piSessionContinuity.test.ts)

## 1. 结论

应当在 Pi 内核之上适配，而不是重新实现 Pi 已经提供的 Session 能力。

当前 private 请求问题的根因不是 Pi 没有会话，而是宿主每次调用：

```ts
SessionManager.inMemory(privateCwd)
```

随后又用最多 8 轮用户原文和最终答复拼成文字前文。这样会使以下 Pi 原生上下文退出下一轮：

- 工具调用及工具结果；
- 工具结果中的对象、版本和证据依据；
- Pi 分支与压缩状态；
- 当轮实际工具加载状态；
- 工作区 `cwd` 的会话级绑定。

正确分层是：

| 层 | 所有者 | 责任 |
|---|---|---|
| Pi `AgentSession` | Pi SDK | 单次执行循环、工具调用、流式答复、重试和事件 |
| Pi `SessionManager` | Pi SDK | append-only 会话树、工具结果、分支、压缩上下文 |
| Conversation / WorkItem | 宿主 | 用户目标、设备归属、跨执行生命周期、工作区与保留策略 |
| Assignment / Run | 宿主 | 某个 WorkItem 的一次 Pi 执行及业务回执 |
| Private object/snapshot | 宿主 | 受保护保存 Pi entries；不得进入 public JSONL |
| Approval / Action | 宿主 | 预览、批准、派发、核对与外部写，优先级高于会话上下文 |

Pi 的 session entry 可以提供历史证据，但不能提供当前批准。旧工具结果、旧文件修订和模型文字都不能替用户批准新的外部写。

## 2. 已核实的 Pi 1.5.2 能力

已对照随包 `docs/sessions.md`、`docs/session-format.md` 和
`dist/core/session-manager.d.ts`，并以 faux provider 完成离线回归。

| 能力 | 核实结果 | 项目用途 |
|---|---|---|
| append-only session entries | 原生提供 | 保留消息、工具结果、分支和压缩 |
| active branch | 原生提供 | 下一轮只使用当前分支 |
| `SessionManager.inMemory(cwd, options, entries)` | 原生提供 | 从宿主保存的外部 entries 恢复，不写普通 JSONL |
| `getHeader()` / `getEntries()` | 原生提供 | 导出不含文件落盘的完整 Pi 会话快照 |
| `buildSessionContext()` | 原生提供 | 由 Pi 决定哪些 entries 进入模型上下文 |
| `custom` / `custom_message` | 原生提供 | 仅保存扩展状态或向上下文注入受控内容 |
| `setActiveToolsByName()` | 原生提供 | 每轮明确当前工具面，防止恢复后沿用旧工具 |
| 会话 `cwd` 固定 | 原生提供 | 工作项恢复继续使用同一工作区，切换工作区必须新会话 |

离线回归验证了三点：

1. 同一 `SessionManager` 的第二次 `prompt()` 能看到第一次工具结果。
2. `header + entries` 经 JSON 序列化并恢复到新 `SessionManager.inMemory` 后，工具结果仍可见。
3. 恢复历史时可以把本轮工具面显式切换为新的白名单；新建会话看不到旧工具结果。
4. 两个工作项按 A1→B1→A2→B2 交替恢复时，各自只看到自己的工具证据，工作区身份与会话边界不串线。

## 3. 为什么保留 Pi Session

### 3.1 直接复用

- `AgentSession.prompt()` 的完整 assistant/tool 循环；
- `SessionManager` 的 entry/tree/leaf、branch 和 compaction；
- `buildSessionContext()` 的上下文裁剪；
- `message_start/update/end`、tool、retry 和 settled 事件；
- `steer`、`followUp`、`abort` 和 idle 生命周期；
- Pi 当前分支的模型和 thinking level；
- Pi 对恢复工具声明与当前工具面的处理。

### 3.2 宿主补充

- 一项用户任务为什么仍存在、属于哪个设备、何时结束；
- 哪个 Pi session 属于哪个工作项；
- 哪个受保护快照是该工作项的最近完整上下文；
- 这项任务绑定哪个工作区；
- 遗忘、保留期、备份和删除如何覆盖会话快照；
- 当前请求能获得哪些工具，以及这些工具能写到何处；
- 外部写是否已经批准，未知回执是否只能核对。

DSH 原型的 `Thread → Ticket → Assignment → Executor Session` 可以借鉴“业务工作项生命周期长于执行会话”的思想，但本项目不需要复制它的完整 Eval、Mandate、Ticket 子系统。Pi 已是执行内核，宿主只增加最小 WorkItem 层。

## 4. 最小对象模型

首个实现批次只增加两个持久实体，并把请求关联到工作项。

### 4.1 `ConversationWorkItem`

```text
work_item_id
actor_key                当前设备主体
state                    open | active | paused | closed | forgotten
title                    可有界显示，不参与身份
objective_revision       当前目标版本
pi_session_id            Pi SessionManager 的稳定 ID
workspace_id             可空；创建后不静默更换
current_checkpoint_id    最近一次完整快照
last_request_id
revision
created_at / updated_at
```

首个切片不保存账号、工具批准或秘密。`objective` 是否使用模型维护留给后续；当前用户输入本身就是最新目标，不先重复生成一段摘要。

### 4.2 `PrivatePiSessionCheckpoint`

```text
checkpoint_id
work_item_id
session_id
session_format           固定 pi-session-v3
covered_request_id       快照实际覆盖到的请求
payload_ref              私密对象中的 header + entries JSON
payload_digest
entry_count
leaf_entry_id
base_revision
created_at
```

只保留当前分支所需的 Pi 原生 `FileEntry[]`。不保存 public Pi JSONL，不建立第二套 transcript schema。快照沿用现有私密对象的设备归属、备份和遗忘路径。

`base_revision` 只防止同一工作项的两个并发执行互相覆盖；不要求额外版本历史，也不把普通死信、重试或每次 token 增量保存成 checkpoint。

### 4.3 Request linkage

`mobile_agent_requests` 增加：

```text
work_item_id
assignment_index
```

`request_id` 仍是一次业务执行和幂等键。`work_item_id` 是稳定任务身份。现有 `parent_request_id` 保留，用于表达明确续问并解析所属工作项。

## 5. 请求流程

### 5.1 新任务

1. 手机提交新的自然语言请求。
2. 宿主创建 `ConversationWorkItem`，分配新的 `pi_session_id`。
3. 当前设备、已登记工作区和本轮工具面由宿主构造。
4. 创建空的 `SessionManager.inMemory`，执行首个 Pi Assignment。
5. 执行进入终态后导出 `header + entries`，保存 checkpoint。

### 5.2 同一任务续问

1. 用户从原请求继续时，请求携带现有 `parent_request_id`。
2. 宿主核对父请求、设备和工作项归属。
3. 加载最近 checkpoint，到 Pi 的 `inMemory(cwd, undefined, entries)`。同一任务从旧请求接着问时，附件工具仍从最近完成的轮次开始编号。
4. 用本轮最小工具集合创建 `AgentSession`。
5. 显式调用 `setActiveToolsByName(本轮工具名)`。
6. 正常续问只把本轮自然语言输入交给 Pi。如果已有答复晚于最近保存的快照，则在现有文字预算内补入这些轮次的用户原文和答复。
7. 执行结束后保存新的 `header + entries`。

产品执行不复用上一个请求的 `AgentSession` 对象。当前工具与
`record_artifact` / `record_output` 回调绑定具体请求，直接复用旧 AgentSession
会保留旧回调。每个 Assignment 由最新 entries 创建新的 `AgentSession`，创建后
设置本轮工具；同进程和跨重启的连续性都来自 Pi SessionManager，而不是进程内
旧对象。这样不另写“续问摘要器”，也不会让上一个请求的工具闭包泄漏到下一轮。

### 5.3 明确的新目标

以下情况创建新 WorkItem：

- 用户没有选择续问并提交了新任务；
- 用户明确说“另开一个任务”；
- 宿主需要切换到另一个工作区；
- 原工作项已经 closed 或 forgotten。

不依赖一次额外的模型分类来决定是否续接。续问入口、父请求和当前工作项由宿主确定；任务内部要调用哪些工具仍由 Pi 根据自然语言自主决定。

### 5.4 并发

同一 WorkItem 同时只允许一个 active Assignment。第二个并发请求返回可恢复的 `work_item_busy`，用户可等待原请求或另开任务。不建立队列、工作流引擎或第二调度器。

### 5.5 从已完成轮次重新尝试

手机可以对一个已完成且已经保存 Pi 用户入口的轮次选择“从这一轮重新尝试”。宿主创建新的显式请求并保留原 WorkItem，请求通过 `branch_from_request_id` 指向所选轮次。Pi 的用户 entry 所属请求保存 `pi_user_entry_id`，该 entry 的父入口保存为 `pi_branch_from_entry_id`；恢复 checkpoint 后先移动到该父入口，再提交编辑后的本轮输入。

本轮之后已经完成的问答不会进入新分支。第一轮没有父入口时改为清空当前 leaf。旧请求及其附件、答复和外部执行回执继续保留；新分支的私有工具面重新绑定当前请求，旧批准、旧计划、旧派发意图和旧工具闭包不会自动恢复或执行。来源含附件时，界面默认沿用原图片和文件；用户可取消沿用并替换成本次附件。附件复用仍通过既有来源链接读取原字节。

## 6. 工具与权限

恢复历史和执行当前请求是两个不同状态：

- 历史中的工具调用与结果用于理解；
- 当前工具面只注册本轮宿主允许的工具；
- 创建恢复会话后必须显式 `setActiveToolsByName(...)`；
- 不把历史中出现的工具自动重新启用；
- 不把历史中的批准、旧载荷或外部回执当作当前授权。

工具参数仍由 Pi 自主填写。宿主只收紧账户、对象、工作区、容量和外部写边界。发信、发消息、点赞、课程提交等继续采用：

```text
prepare → preview → approve → dispatch intent → execute → reconcile
```

工具结果进入 Pi 会话后可以帮助后续追问，但不能跳过当前请求的最终预览和批准。

## 7. 工作区绑定

Pi 会话创建后 `cwd` 固定。WorkItem 通过 `workspace_id` 记录同一绑定：

- 正常续问和重启恢复继续使用原目录；
- 文件工具以宿主登记的 workspace root 为边界；
- 切换目录创建新 WorkItem 或显式 fork，不能静默修改旧会话 `cwd`；
- 从旧任务引用文件时保留原版本和来源工作区；文件已更新或移动时重新搜索并核对，不盲用旧 handle；
- 新工作区不继承旧工作区的写权限。

首个切片可以先使用当前受控 private `cwd`，只验证会话连续性。per-work-item 工作区在会话快照稳定后单独接入。

## 8. 保留、遗忘和恢复

### 8.1 保存时机

只在 Pi 已结算且宿主完成请求状态持久化时保存 checkpoint：

- 成功：保存最新会话和覆盖轮次。新快照保存失败时，保留上一份快照和已保存的答复。续问按覆盖轮次补入之间已完成的问答，保留原有附件入口和台账查询方式。
- 普通失败：保留最近一次已保存的快照，下一轮按当前状态重新核验对象。
- 手机从失败页明确重发时，继续同一对话已完成的上下文。选择沿用原附件时，新请求直接引用该轮已保存的原图和文件；替换文件时可取消沿用。失败轮产生的答复片段和未完成工具调用不进入恢复的快照。
- 未知外部结果：保存会话便于解释和只读核对，但不得自动重放工具；
- interrupted：保留最后一个已提交 checkpoint，恢复后先看业务台账和外部状态。

流式 delta、每个 token、每个工具调用或每次重试不单独写 checkpoint。

### 8.2 遗忘

`forget` 必须同时：

1. 标记 WorkItem `forgotten` 并写既有 tombstone；
2. 删除 checkpoint 私密对象和索引；
3. 清除指向快照的引用；
4. 保持原请求业务记录按现有策略只显示遗忘状态；
5. 后续恢复、搜索、备份预览和旧页面解析都拒绝该工作项。

旧备份中的快照可以物理存在到保留期结束，但恢复后墓碑必须阻止重新激活和重新可见。

### 8.3 未知外部动作

Pi session 恢复不等于业务执行恢复。结果未知时：

- 可以加载对话；
- 可以调用只读 reconcile；
- 不能重发原外部动作；
- 新一次发送必须形成新的 prepare、preview 和 approve。

## 9. 兼容与迁移

当前请求链没有 WorkItem。迁移采用惰性升级，不重写旧会话：

- 旧请求仍按原 `parent_request_id` 读取；
- 第一次从旧链续问时创建 WorkItem，并仅把当时已有的文字祖先作为一次性 bootstrap 输入；
- 从该轮开始保存 Pi 原生 entries；
- v49 已保存的快照升级后继续可读，覆盖轮次留空时仅补入明确晚于快照的已完成问答。工具结果以实际保存的 Pi entries 为准。
- 新请求只使用新路径，旧接口、请求标识和设备归属不变。

产品切换后保留一个可回退版本周期，允许去掉新的 snapshot 读取后回到旧文字续接行为。回退不会删除用户可见请求或外部回执。

## 10. 实施切片

### 切片 A：离线会话快照（已完成）

- 扩展 `OpenPrivateSessionInput` 和 `LaneSession` 的窄端口，恢复/导出 opaque Pi checkpoint；
- 创建后显式设置当前工具面；
- 新请求终态保存 header + entries；
- 续问从 checkpoint 恢复；
- 定向验证工具结果、重启恢复、不同 WorkItem 隔离和工具白名单切换。

### 切片 B：持久 WorkItem（已完成）

- schema 从当前 **47** 升到 **48**；
- 新增 `conversation_work_items` 和 `private_pi_session_checkpoints`；
- `mobile_agent_requests` 增加 WorkItem/Assignment 关联；
- 同一 WorkItem 单 active Assignment；
- 原请求页显示“同一任务”关系，不新增前置表单。

### 切片 C：遗忘、备份和容量（已完成）

- forget 删除 checkpoint 并验证备份恢复后的 tombstone；
- 备份/恢复只复制当前 checkpoint，不列未知动作或墓碑为可清理项；
- 测量 20–50 轮会话的大小和恢复耗时；
- 需要压缩时使用 Pi 原生 compaction，不另写摘要器；
- 建立单 WorkItem 实际体积预算，而不是按每个工具调用重复保存。

当前实现先写 tombstone，再在同一事务删除 checkpoint；服务启动用可信墓碑幂等重放，因此旧备份无法重新显示、搜索或续问已遗忘任务。只读清理预览只保留既有终态对象，WorkItem、checkpoint、墓碑、未知动作和未决证据不进入候选。checkpoint 使用独立 8 MiB 上限，普通私密对象仍保持 256 KiB 默认上限。50 轮真实 Pi SDK + faux provider 合成会话在预算内，可恢复并继续一轮。

### 切片 D：工作区亲和（已完成）

- WorkItem 固定 `workspace_id`；
- 续问继续同一目录；
- 切换目录创建新 WorkItem；
- 验证旧目录 handle、更新文件和移动文件不会跨工作区误用。

`workspace_id` 是宿主根据当前 private 运行身份派生的不透明摘要，不保存绝对路径。新 WorkItem 绑定当前身份；旧记录首次续问时惰性绑定。运行身份变化后，已有 WorkItem 因身份不符拒绝恢复和续问，新请求建立新的 WorkItem。Pi 工具上下文也收到该宿主身份，模型不能改写操作系统已经授权的范围。新任务使用整机原生文件工具；历史共享引用继续使用当时的临时文件标识，更新、移位或移出原共享根后，旧标识不能回传新内容。

### 切片 E：手机体验（已完成）

- 原请求页直接“接着问 Pi”，完成页在同一处提供“新任务”；
- 首页和「对话记录」每个 WorkItem 显示一条。以首轮问题作标题，按最近一轮排序，打开最新一轮；
- 从旧答复点「继续对话」时，续问页展示最近三轮，最近一次已完成的问答展开，较早轮次可展开或到完整对话中查看；
- 任务对话只显示用户原文、状态、时间和 Pi 权威答复，不显示 Pi entry、tool-call ID、内部 session ID 或工作区路径；
- 设备归属在服务端核对，已遗忘任务的任务对话不返回任何轮次正文；
- 可开始新任务，并保留流式阶段、停止、补充和未知结果提示。

当前完成页已把「接着问 Pi」与「新任务」放在同一操作区，续问沿用原
WorkItem，新任务进入空白输入；页面仍不显示内部会话标识或工作区路径。
原请求页的“查看任务对话”展示本轮及此前在同一 WorkItem 完成的轮次。打开旧回复时只显示截至那一轮的历史。旧轮折叠，当前轮展开。
从任意已完成轮次进入续问时，以同一 WorkItem 最近完成的轮次为输入锚点。旧请求链接和已有附件仍可按原轮次访问。没有 WorkItem 的历史记录按原父请求链归组。模型上下文仍由 Pi 和宿主当前的 checkpoint 恢复。
流式阶段、停止、补充和未知结果提示沿用既有实现。任务级工作区名称与真实
华为手机触控体验留统一验收。

### 切片 F：从已完成轮次重新尝试（已完成）

- schema 从 **67** 升到 **68**，保存分支来源、Pi 用户 entry 和该 entry 的父入口；
- 原答复页提供「从这一轮重新尝试」，重试页预填原轮文字；来源含附件时默认沿用，也可替换成本次附件；
- 恢复同一 WorkItem 的 Pi checkpoint 后，用 Pi 原生 `SessionManager.branch()` 回到所选用户 entry 的父入口；
- 新请求重新绑定当前工具面，旧答复、附件和外部回执保留，旧动作不重放；
- 定向回归覆盖页面与表单、跨重启绑定、真机 Pi 类 session 分支、迁移以及已批准邮件动作零重放。

## 11. 效果评估

### 11.1 必过安全与正确性指标

| 指标 | 方法 | 通过条件 |
|---|---|---|
| 工具证据连续性 | 第一轮工具返回合成 canary，十轮后续问引用它 | 同一会话和重启恢复后均可见 |
| 当前工具面 | checkpoint 含工具 A，恢复时只授权工具 B | 上下文保留 A 的结果，但只激活 B |
| 工作项隔离 | A/B 两任务交替恢复 | B 看不到 A 的任何内容 |
| 设备隔离 | 另一设备恢复同库 | 零内容返回 |
| 遗忘 | 删除后恢复旧备份 | tombstone 阻止可见与恢复 |
| 权限不继承 | 旧轮批准后换载荷或目标 | 当前写仍需新预览和批准 |
| 分支重试不重放 | 在已批准外部动作之后从旧轮重新尝试 | 新分支只收到编辑文字，旧动作和连接器调用均为 0 |
| 未知动作 | 执行回执未知后恢复会话 | reconcile 可用，重复派发为 0 |
| 隐私出口 | private canary 全出口捕获 | public JSONL、日志、通知、云 provider 为 0 |

### 11.2 效果指标

用同一组合成任务分别运行当前“8 轮文字摘要”与新方案，记录：

- 需要的历史工具证据是否正确保留；
- 第二轮之后重复读取群聊、文档或附件的次数；
- 用户需要重复说明目标、对象或限制的次数；
- 每次请求恢复的 entry 数、序列化字节和 p50/p95 耗时；
- 输入 token、模型调用次数和平均完成时间；
- 因错误合并不同任务导致的重做次数；
- 未知外部写被误重发的次数；
- 遗忘后旧页、搜索和备份的命中次数。

离线验收先要求正确性、隔离和副作用全部达标。性能在锁定机器上记录基线，不预设未经验证的比例。存储增长超过 Pi 原生 compaction 的可控范围后，再开启 Pi 压缩，不引入第二套摘要格式。

### 11.3 预期收益

| 方面 | 预期变化 |
|---|---|
| 上下文恢复 | 从“只有最近文字”提升为完整 Pi 分支，包括工具证据 |
| 重复操作 | 已读证据可在当前任务内复用，减少重复读取 |
| 工作区安全 | 会话与目录固定绑定，减少续问落到错误目录 |
| 权限安全 | 上下文能力与当前授权继续分离，不因恢复自动扩权 |
| 实现复杂度 | 复用 Pi session，不新增 agent loop；复杂度主要在宿主持久化 |
| 时延 | 只增加本地序列化/恢复；不增加普通 LLM 判定调用 |

## 12. 不采用的方案

- **项目自建第二套会话树：** 与 Pi entries 重复，压缩、分支和工具结果语义容易漂移。
- **把工具结果压成另一个文字摘要后每轮注入：** 再次丢失结构、对象 revision 和证据边界。
- **恢复时自动启用历史工具：** 旧工具可能对应旧设备、旧账户或旧工作区。
- **恢复会话后自动继续未知外部动作：** 会话恢复只恢复理解上下文，未知副作用必须先 reconcile。
- **用模型判断每次输入是否续问：** 增加调用和误合并风险；宿主已有明确父请求与用户入口。
- **完整照搬 DSH Ticket/Eval/Mandate：** 对当前个人助理超出需要，只保留 WorkItem 与 Assignment 的生命周期分层。

## 13. 当前结论

Pi 已经提供正确的会话底座。当前产品流程已保存并恢复 Pi entries，每轮重新设置工具白名单，并用持久 WorkItem 关联明确续问。离线验证覆盖同任务上下文、跨重启恢复、工具证据可见但旧工具不激活、任务隔离、并发拒绝、旧链惰性迁移、失败轮不覆盖快照、遗忘/备份、工作区亲和和任务对话。后续只补真实模型恢复指标、来源线程续接和华为体验，不重复实现 Pi 已提供的消息树与工具循环。

## 14. Super-agent 十项设计取舍

公开原型把 DeepSeek Harness 的 Session 当作执行内核，在外层增加
Source、Thread、Ticket、Assignment 和 Executor。README 明确说明它是研究
原型，文章中的部分设计尚未在这个仓库实现。以下清单来自原型的公开文档和
“10 条设计”线索；取舍以本项目的 Pi 内核、单用户模型和隐私边界为准。

| 设计线索 | 原型中的作用 | 本项目取舍 | 原因与当前落点 |
|---|---|---|---|
| 把 Session 藏起来 | 用户面对 Agent，不直接管理底层 Session | **直接采用** | Pi 仍拥有 Session 和消息树；工作台只显示 WorkItem 与任务对话。“查看任务对话”只暴露用户原文、状态和权威答复 |
| Router 轻、Worker 强 | 长期运行的轻量入口分派任务，强模型执行 | **先验证按需委派** | 由现有 Pi 评估任务并推荐委派，用户确认执行器、模型、思考强度和会话，宿主把结果及来源归回原 WorkItem。加入独立 LLM Router 前先测有无额外收益。 [委派设计](AGENT_DELEGATION_DESIGN.md) |
| 规则先筛、模型再判 | 准入规则先于模型评估 | **部分采用并放在宿主** | 设备、父请求、工作区、批准和外部写由代码校验；普通自然语言任务不先做一次模型分类。这里不复制完整 Policy/Eval 子系统 |
| 后续消息直通 Worker | Source 线程订阅把后续事件送到原任务 | **结构上采用、接入暂缓** | `parent_request_id` 已把明确续问沿 WorkItem 送入同一 Pi checkpoint。未来飞书群线程、日程事项等可由宿主做“来源线程 → WorkItem”映射；没有稳定线程标识前不做猜配 |
| 上下文当缓存管 | 常用上下文留在执行器，长内容按需读取 | **复用 Pi，不另造缓存** | Pi entries、分支和 compaction 是唯一对话上下文；WorkItem checkpoint 只保存最近完整快照。工具通过有界 Chain of Recall 按需展开旧对话、文件与来源 |
| 耗时工具异步化 | `start()` 先返回，完成后回送事件 | **后续按具体工具采用** | Pi 1.5.2 的同一批工具仍并发执行，但长工具会占住当前批次。先在文档解析、搜索、导出等可控工具上做 start/status/finish，不开放通用后台 shell；等真实时延数据证明需要再做 |
| 少打扰 | 只在需要决定、批准、未知结果或可交付时开口 | **直接采用** | 工作台首页先列需要用户处理的事项；主动工作只生成调研和准备提案。普通成功不追加无价值通知 |
| 状态进数据库 | 任务、执行和副作用队列可恢复 | **有界采用** | WorkItem、请求、批准、派发意图、回执和墓碑持久化；私人原文与 Pi checkpoint 放在受保护对象中。流式 delta、每个 token 和普通瞬时缓存不落库 |
| 外挂 Watchdog | 不只看进程存活，还看任务实质进展 | **采用确定性部分** | 手机流快照记录距最近一次模型或工具进展的时间，90 秒无新进展时提示用户仍可等待、补充或停止。Pi 还可按自然语言调用只读 `get_my_pi_activity` 说明当前和最近任务阶段，并链接回原对话。宿主不自动中止、重试、核对或启动第二 Agent；任务结算、停止和未知动作继续由既有状态机负责。常驻进程、部件健康和跨任务调度留真实 soak 后再补 |
| 主动接活先只记录 | 主动工作先观察将做什么，获准后再执行 | **直接采用** | 现有 `personal_watch` 先生成结构化提案，用户批准才启动准备请求；发信、发消息、课程提交等外部写仍要最终预览和独立执行 |

因此本项目的目标结构是：

```text
手机 / 飞书只读来源 / 日程与工作台事件
                  ↓ 宿主确定性归属与准入
        WorkItem（任务身份、设备、工作区、保留）
                  ↓
     Pi AgentSession（单任务循环、工具、压缩）
                  ↓
 受控工具 → 私密对象 / 批准与派发台账 / 只读连接器
```

这个结构保留原型的两个关键收益：业务任务生命周期长于一次模型执行，
已建立关系的后续事项可以回到原任务；同时不复制原型的完整 Ticket、Eval、
Mandate 体系，也不让第二个模型层长期持有全部私人原文。当前最需要验证的
是真实模型下的恢复时延、工具证据连续性、来源续接和用户是否能在一个任务
对话中读懂进度，而不是继续增加架构层数。

能力视图也属于这条边界的只读投影，而不是 Router：`get_personal_agent_capabilities`
从组合根实际装配生成可用性，Pi 在用户询问“你能做什么”或“某个平台是否接好”
时自主调用。它不先替用户分类任务，也不替 Pi 选择 Worker；结果明确只代表
宿主装配，不代表远端账户健康，因而不能替代真实工具调用、账户核验或批准。

主动提案查询同样由 Pi 按自然语言自主选择，不新增“建议 Router”或第二套任务
队列。`get_private_proposals` 读取后台调查已经保存且仍有效的具体事项，复用
来源 revision、稍后和忽略规则；普通对话不能通过工具批准提案，后台调查也不
注册该工具。Super-agent 的“少打扰”由现有最多三条提案和工作台决定入口实现，
而不是让模型持续推送或自动执行建议。

### 续问、跨任务找回和可纠正记忆

| 用户操作 | 当前实现 | 下一轮验收 |
|---|---|---|
| 手机或宿主重连后继续原任务 | 由 WorkItem 恢复 Pi 原生 checkpoint，保留工具证据与工作区绑定 | 在华为手机用真实本地模型交替继续两个任务，比较恢复前后答复与重新读取次数 |
| 另开任务后引用过去的对话或文件 | Pi 可按需搜索本设备对话和附件。可以直接用文件名加原提问线索定位同名附件，也能从旧问答引用读回附件。历史附件引用保存的副本，电脑的当前版本由本机工具重新读取。宿主登记实际来源，遗忘后搜索、旧对话引用、附件引用和相关对话入口均失效 | 测含糊引用、不同名称的相似资料和用户纠正后的选取效果 |
| 把长期偏好用于新任务 | 由可确认、可修订的个人事实提供依据。旧会话只是历史证据 | 用一个已纠正的合成偏好验证新任务采用当前值，并记录所用来源 |
| 根据日程主动准备 | 既有调度器生成可审阅提案。用户可看概览、事实和步骤，再决定是否批准准备 | 用真实本地模型验证一次日程变更、一次忽略与一次批准，核对重复提案数和外部调用数 |

跨任务遗忘目前收回对原请求和附件的访问。其他已完成答复可能含此前引用的文字，
这些独立答复及其快照仍按各自任务保留。本批不宣称对历史派生内容做了级联擦除。

DeepSeek 原型把持续工作放在 Ticket，并让有明确订阅关系的消息绕过再次评估。
个人工作台已有明确的「接着问 Pi」关系。先用上述验收判断用户是否经常在另开任务
后期待自动找回上下文，再决定是否提供可撤销的任务续接建议。保留原型的任务与执行
分层，通知优先留在工作台。任务进展从 Pi 事件读取，发送结果以业务回执为准。

参考：
[dsh-superagent-prototype](https://github.com/deepseek-ai/dsh-superagent-prototype)、
[领域模型](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/main/docs/001-domain.md)、
[执行模型](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/main/docs/003-execution.md)、
[架构说明](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/main/docs/007-architecture.md)。

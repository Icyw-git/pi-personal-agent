# 总体架构

日期：2026-11-14。状态：**目标架构；R1 合成领域闭环、R2 Pi 安全分流（faux provider）、R3 假邮件行动中心、R4-a 本机工作台/飞书模拟器、R4-b 已配对手机合成批准与 R5-a 进程内 IPC 基座已在单包内落地，目标进程、真实 OS 身份/ACL、真实账户与外部写尚未实现。**

关联：[产品设计](PRODUCT_DESIGN.md) · [Pi 内核接入](PI_KERNEL_INTEGRATION.md) · [数据与接口契约](DATA_AND_API_CONTRACTS.md) · [隐私与行动安全](PRIVACY_AND_ACTION_SECURITY.md)

当前实现进展与平台扩展、账户维护、行动收敛、入站消息、MCP/Skills 及常驻功能的后续演进，见 [平台扩展与个人助理功能演进设计](PLATFORM_EVOLUTION.md)。本文页首为早期架构阶段快照，不作为 R6–R10 当前验收结论。

## 1. 架构决策摘要

1. **直接嵌入 Pi SDK**：Node.js/TypeScript 内使用 `createAgentSession()`，不重写 agent loop，不增加 Python/RPC 中转层。
2. **两个安全区、两类 Pi runner**：public runner 可使用云模型和公开工作区；private runner 只使用经验证的本地模型，默认内存会话。
3. **领域状态不属于 Pi**：收集项、事务、个人上下文、账户、同意、行动和回执由 private broker 拥有。
4. **private broker 是唯一业务写边界**：连接器、浏览器和动作执行器只能经它访问凭据、私密正文和外部写。
5. **工作台是产品前端，控制面不持有私密原文**：Pi 本机/手机工作台承载用户交互；run 协调、公开会话、飞书连接器网关和可选通知只处理各自授权范围内的数据或安全投影。飞书不以第二套 UI 承载任务、核对或批准。
6. **单一调度与行动状态机**：不为邮件、课程、定时任务各造一套 scheduler、outbox 或 retry 逻辑。
7. **先模块化单包，后按安全边界部署**：代码初期不拆 monorepo；目标运行时可分四个 Node 进程。合成原型可同进程，但不得因此宣称安全隔离。
8. **有界并发替代全局单回合**：每会话一个活动 run，public workspace 写互斥，账户写派发串行；只读请求在明确预算内并行。

## 2. 目标进程与信任区

```text
┌──────────────────────── Public / Control Zone ────────────────────────┐
│ Feishu / public client                                                │
│       │                                                               │
│       ▼                                                               │
│ control-plane                                                         │
│  入站鉴权、lane 绑定、request/run、公开调度、delivery、状态安全投影     │
│       │ safe commands/status                 │ public prompt/events   │
│       ▼                                      ▼                        │
│ feishu delivery                      public-pi-runner                  │
│                                      Pi SDK + public ModelRuntime     │
│                                      public sessions + workspace tools│
└───────────────────────────────────────┬───────────────────────────────┘
                                        │ authenticated typed IPC
                                        │ safe refs/projections only
┌───────────────────────────────────────▼────────── Private Zone ───────┐
│ private-broker（受限 Windows 身份）                                    │
│  Account/Consent/Inbox/Commitment/Context/Action/Receipt              │
│  private domain DB + private object store + credential proxy          │
│  connectors + controlled browser adapters + action dispatcher         │
│       │ typed local semantic request             ▲                    │
│       ▼                                            │ local workbench   │
│ private-pi-runner                          local / paired PWA           │
│  Pi SDK + local-only ModelRuntime + in-memory sessions                │
│  no cloud provider / no generic shell / no arbitrary JS/MCP           │
└───────────────────────────────────────────────────────────────────────┘
```

### 2.1 部署单元

| 单元 | 初始职责 | 明确不能拥有 |
|---|---|---|
| `control-plane` | 入口认证、公开请求去重、run 协调、scheduler、delivery、Feishu 适配、safe status | private 原文、账户凭据、通用解引用能力、业务写批准 |
| `public-pi-runner` | public Pi 会话、公开模型、公开工作区工具、steer/follow-up/abort | private store/profile/IPC 宽泛读取、private provider、账户写许可 |
| `private-broker` | 私人领域状态、同意、账户、私密对象、行动台账、连接器、业务派发、工作台服务 | 任意模型自报权限、无约束 RPC、明文 fallback |
| `private-pi-runner` | private 本地语义推理、摘要、候选提取、本地草拟 | 云 provider、持久 public JSONL、通用 shell/文件/浏览器工具 |
| 本地模型进程 | 经独立验收的本地推理 | 遥测、远程加载/回退；localhost 名称本身不算证明 |

工作台首先由 private broker 在回环地址提供；手机阶段只增加指定私有覆盖网络接口，不开公网端口。Feishu gateway 初版可作为 control-plane 的适配器，不为它另造业务状态。

已配对手机的「设置与能力」由 private broker 根据组合根实际装配结果生成只读快照。它不探测远端、不解析凭据，也不把账号主体、端点、文件路径或设备节点带回手机。手机可管理设备偏好；账户、模型线路、系统权限、MCP 和 Skill 目录仍由电脑端控制面维护。

### 2.2 合成原型与目标边界的关系

早期测试可在单进程注入 fake broker/runner/store，以便验证领域和接口。这个阶段只证明模块契约，不证明：

- public 工具无法读取 private 文件；
- 子进程无法访问 private IPC 或外发；
- 云 SDK 没有收到 private 内容；
- 凭据和 WAL/temp/备份得到保护；
- 手机节点具有已配对设备身份。

这些必须在真实受限身份与网络配置下另行验收。未通过前只能使用合成数据。

## 3. 代码职责与依赖方向

首个代码批次使用单 npm 包，按实际切片逐步建立以下职责；不是一次创建全部空壳。

| 逻辑模块 | 拥有 | 依赖方向/限制 |
|---|---|---|
| `domain` | 实体、状态机、纯策略、版本冲突 | 不 import 任何外部 SDK/入口 |
| `contracts` | IPC/工具/持久化 schema、错误码、协议版本 | 无副作用；不读取环境 |
| `application` | Capture、Triage、Commitment、Context、Action、Account 用例 | 只依赖 ports、时钟、id、存储接口 |
| `ports` | Broker、Runner、Connector、Store、Notifier、Clock 等窄接口 | 不暴露实现专有类型给 domain |
| `adapters/pi` | public/private Pi session factory、事件映射、工具桥接 | 不拥有同意/账户/业务回执 |
| `adapters/connectors` | 具体 API/Browser/Computer Use 适配 | 不自行批准、学习或通知 |
| `infrastructure` | DB、对象存储、锁、IPC、迁移、delivery | 不包含业务决策 |
| `entries` | 四个部署单元的组合根和生命周期 | 配置注入，不让底层回读全局 |

禁止的快捷方式：

- `globalThis.app`、可变 service locator 或从 domain 回读 entrypoint；
- 为图方便让 connector 直接 import 云模型/Pi；
- 让 Feishu 卡片直接调用 connector send；
- 把 ActionPlan 的完整正文复制到 control-plane 事件或 Pi custom entry；
- 用 `privacy=true` 参数代替独立配置、进程和 ACL。

## 4. 核心数据流

### 4.1 public 请求

1. control-plane 验证入口和调用者，绑定 `lane=public`、origin、workspace 和 request id。
2. 对执行相关输入做请求去重；同 id 同内容返回原关联，同 id 异内容冲突。
3. public runner 使用显式 public ModelRuntime、ResourceLoader 和 SessionManager 创建/恢复会话。
4. `prompt()` 前订阅事件；delta 只用于 live view，`message_end` 更新权威消息，`agent_settled` 结束 run 自动工作。
5. 工具结果按 public 策略落 Pi session；业务状态仍由对应 owner 保存。
6. run settled 只说明 Pi 空闲，不直接生成“业务全部成功”。

### 4.2 private 请求

1. 工作台或 control-plane 在普通会话记录前绑定 private lane；来源、用途和设备身份由宿主验证。
2. private broker 保存原文引用与安全受理事实，不把原文传给 control-plane 日志。
3. 确定性处理优先；需语义时，broker 向 private runner 发送受保护的类型化请求。
4. private runner 用内存 Pi session 和本地 provider 完成推理；所有 tool/subscriber 输出留在 private zone。
5. broker 将结果写为候选收集项/事务/事实/草稿，向公共控制面仅返回安全状态和随机引用。
6. 私密原文由工作台查看；Pi 内存会话结束后不可从 public 历史恢复。

### 4.3 projection 请求

1. 用户在 private 端选择用途、字段、目标 provider 和期限。
2. broker 用确定性投影器生成最小字段集，显示完整投影内容；不是对全文跑一遍正则就放行。
3. 用户批准投影，生成新 `projection_id`、revision 和 `derived-restricted` 记录。
4. control-plane 创建全新 public Pi session，只接收该投影，不复制 private 历史、附件、工具结果或句柄解引用能力。
5. public 输出回到 private 时仍是外部不可信内容，不能自行修改原事实或权限。

### 4.4 外部写行动

1. 应用用例从已确认事务/用户请求创建类型化 ActionPlan。
2. connector 只做 prepare 所需读取，返回目标身份、对象版本和前置条件。
3. broker 渲染最终真实载荷，保存受保护计划与摘要；工作台预览。
4. 用户批准一个 revision；批准后任何账号、目标、正文、附件、公开范围或前置条件变化都使批准失效。
5. dispatcher 在账户写锁内重查主体、同意、版本和载荷，先事务落 `dispatch_intent`，再调用 connector。
6. connector 返回执行结果；独立 verifier 查询业务状态；delivery 发送安全通知。
7. 任一回执未知进入 `unknown`，后续只调用 reconcile；不自动重发或换通道。

## 5. 状态所有权与存储

### 5.1 权威状态

| 数据 | 所有者/存储 | 恢复方式 |
|---|---|---|
| public 对话树、压缩、model change | Pi public `SessionManager` / JSONL | Pi active branch + compaction 重建 |
| private 原文与附件 | private object store | 依保留策略读取；删除后引用失效，不从 public 历史重建 |
| 收集项、事务、个人事实 | private domain DB | 当前行状态 + revision + 审计记录 |
| 账户、同意、设备 | private registry DB | 当前版本与撤销状态；过期/撤销立即拒绝 |
| ActionPlan/Approval/Dispatch/Receipt | private action ledger | 状态机 + 持久意图 + reconcile |
| public/private run 安全关联 | control-plane run store / broker run store | request id、runner idle 状态和终态查询 |
| scheduler occurrence | control-plane scheduler store | occurrence id 去重；只生成工作请求 |
| private 安全待通知事实 | private broker NotificationOutbox | 与领域事务同库提交；control 持久化后幂等 relay/ack |
| delivery | control-plane delivery store | 逐接收人重试、ack、failed(dead letter)/overflow |
| 搜索/今日/统计 | 可重建投影 | 从权威状态重建，不独立授权 |

### 5.2 数据根

开发测试只使用临时目录。当前本机试用的主数据根为
`D:\pi-personal-agent\.private-data\personal-agent-bootstrap-20261124\data`。
数据库、WAL、Pi 会话检查点、附件和公开会话状态都以这里为权威位置：

- C 盘只保留程序、小型 Pi 模型/认证引用和 Windows 凭据管理器中的秘密；
- 配置中的 `data_root` 必须指向固定的 D 盘目录，public/private 配置使用同一数据根下的明确分区；
- 配置与凭据不写入普通 `.env`、命令行或模型可见环境；
- 备份先写到 D 盘独立目录并做 SQLite 完整性校验，保留和删除分别核对，不把 private 备份复制到普通开发目录。

数据库不默认等于加密。是否采用 SQLCipher/其他加密组件需在真实数据阶段单独评估 native dependency、key 持有、WAL/SHM/temp 和备份；独立 Windows 身份与 ACL 是主要访问边界。

### 5.3 事务边界

- 同一 private DB 内的领域变更、必要审计和需要通知的 NotificationOutbox 在一个事务提交；跨 control-plane 的接力用 delivery id 幂等，不假装有分布式事务。
- ActionPlan 的 dispatch intent 与前置版本复查在同一事务完成；提交成功后才允许外部调用。
- Pi JSONL 与 private DB 不做双写事务。请求关联保存稳定 id，崩溃后先查询两侧事实，不重放副作用。
- control-plane 与 broker 不追求分布式事务；用请求 id、状态查询、revision 和幂等只读 reconcile 协调。

### 5.4 大文件与会话内预览（设计）

手机会话继续从附件卡打开文件。原件保留在获准的电脑目录或私有文件存储中，请求只保存文件引用、版本、名称、类型和大小。浏览器按需取得预览。Pi 通过现有附件工具读取任务所需的页、行、文本段或图像。

- **支持直接打开电脑已有的大文件。** Pi 找到本机文件后，可以从原请求提供当前版本的预览链接。下载和媒体读取按区间传输。超过会话附件容量时也可用此入口。既有共享目录引用继续可打开。
- **按格式生成预览。** PDF 按页渲染，表格按工作表和行列取窗，文本按段读取，音视频用浏览器原生控件播放。对需要本地转换的格式，可按内容版本缓存预览页或索引。格式无法解析时，附件卡仍提供基本信息和原件下载。
- **分块表格复用普通表格预览。** 分块上传、答复结果和电脑共享的 CSV、TSV 使用同一解析器。手机预览和 Pi 的表格读取共用行号、列号和编码规则。逐块扫描保留跨块的字段状态，只保存选中的行列与表头。定位靠后的行会逐块扫描之前的行。
- **按条目查看 ZIP。** Pi 复用浏览预览的 ZIP 读取器，先获取目录，再按序号读取所需文字、图像、PDF 或 Office 文档。PDF 可指定页码，DOCX、XLSX 和 PPTX 可指定段落组、工作表或幻灯片。手机可以在工作台直接查看这些文档的分页或表格，再返回 ZIP 目录或下载原条目。用户也可请 Pi 把选中的单个原件附入答复，沿用私密结果的预览、下载和保留规则。手机分块上传和整机文件从原数据范围读，所选条目在内存解压。
- **长文本按偏移读取。** Pi 可以按字符续读，或用字节偏移直接打开 UTF-8 文件后段。分块附件与整机文件使用同一读取器，逐段解码并保留完整字符，电脑端仍验证文件版本。
- **再支持更大的手机上传和任务输出。** 分块写入私有文件存储，完成后核对长度与内容版本，再把文件引用登记到请求。沿用设备归属、任务遗忘和文件版本判断。按可用磁盘和格式确定容量，分别记录上传、预览和模型读取的预算。

手机请求使用原有附件选择器。文件超过 8 MiB 或普通文件合计超过 16 MiB 时，浏览器按 1 MiB 分块上传。每块先按声明的 SHA-256 校验，再把字节与进度一起写入私密 SQLite。断网重试先向宿主核对进度。刷新原页面后，同一设备可找回本次已暂存的附件；传完的直接引用，未传完的在重新选择原件并核对分块摘要后续传。刷新如果发现请求已受理，会打开原请求。请求受理和附件归属在同一事务提交，传完之前不会启动 Pi。

用户点发送后，分块上传流程先在宿主的私密库保存本次输入文字，关联同一设备、请求和原对话。浏览器的恢复链接仅保留请求标识。请求受理时清掉暂存文字，未发送的草稿有效期为最后一次保存后的 24 小时。清除原任务时，同一任务下暂存的续问文字和分块一并清理。

大结果沿用私密分块存储。宿主在生成或附回文件时逐块保存，完成后一次性把结果挂进原请求。失败、取消和重启发现中断时清理暂存。选择附回共享电脑文件时，宿主核对来源版本并保存当前版本的副本。HTTPS 按流返回下载内容，电脑端也可保存原件。PDF 和 XLSX 可按页或行列读取，DOCX 和 PPTX 按段或页读取文字。其他文件在缺少预览器时仍可下载。

获准电脑目录里的 PDF 和 XLSX 均支持最大 256 MiB 的原件。Pi 可读取 PDF 的指定页或 XLSX 的指定行列，也可在原请求提供从该位置进入的预览。手机按需请求页图或表格窗口，下载按区间传输。链接绑定原件版本，文件更新或移走后须重新查找。XLSX 按区间打开 ZIP，仅解析所选工作表和需要的共享字符串表。工作表流式扫描保留当前窗口、翻页位置和列范围，手机不下载整个工作簿。文件受保护或解析超出容量时，仍可从已登记链接下载原件。

旧共享文件引用继续按版本化电脑原件路由解析。宿主只保存共享根标识、相对路径、名称和来源版本；手机从原请求按当前类型进入文本、Markdown、Office、CSV、图片、音视频或 ZIP 预览，表单和二进制原件按单区间流式下载。格式无法安全解析时只提供基本信息与原件下载。预览器始终按需读取当前版本的小窗口，不把整份文件送入模型；原件更新或移动后旧引用失效，避免把历史链接静默指向另一份内容。新对话使用整机原生文件工具，不再同时向 Pi 暴露旧共享目录搜索和读取工具。

整机工作区沿用同一套原件路由和预览器。`attach_local_pc_file` 指定 `operation=open`，或原件超过会话附件上限时，宿主只在私密库登记本机路径、文件名与版本。应用正常打开原件时重新核对设备权限、请求归属与文件版本。手机只收到名称和原请求链接。原件删除、改版或对话遗忘后，需要按当前任务重新查找授权可读的文件。

用户提到以前打开过的电脑文件时，Pi 使用整机文件的当前对话历史工具查找同一设备已完成请求里的版本引用和页码或行列。读取时重新核对原对话是否遗忘及文件版本；旧的共享文件链接仍由宿主按原共享根解析。两套历史记录共用设备归属与遗忘规则，但新对话只收到整机文件工具面。

## 6. 并发与调度模型

### 6.1 run 并发

- 一个 Pi session 同时只有一个活动 run；活跃时输入必须明确 steer 或 follow-up。
- public workspace 的写 run 使用 workspace 锁；纯只读 run 可在有界并发池执行，但不得继承写 grant。
- private semantic run 按本地模型容量限制并发，默认 1；排队有界，超时返回可恢复状态。
- 取消通过 Pi `abort()`/runner 控制，表示停止本地协作，不撤销已发生的模型请求或外部效果。

初期可以配置全局 `maxConcurrentRuns=1` 作为保守上线参数，但架构不依赖进程全局可变回合状态，也不把它当永久限制。

### 6.2 领域与行动并发

- 收集项、事务、事实和计划使用 optimistic revision；冲突返回 `revision_conflict`，不最后写者覆盖。
- 同一账户的外部写派发串行；同一对象还需对象版本检查。不同账户并行也受全局动作预算限制。
- 一次性批准随所属 action 独占消费，不能复制给重试、子任务或兄弟工具。
- 锁顺序：`account dispatch lock → action transaction`；事务内不等待网络/用户/模型。外部调用在释放 DB 事务后执行，执行前锁只防本地并发，不能证明远端未执行。
- scheduler、interactive 和 recovery 都调用相同应用端口，不各自实现动作状态机。

### 6.3 调度

- occurrence id 由策略 id + 计划触发时刻生成，进程同一周期重启不重复入队。
- misfire 按模板定义：安全状态可补查，时效性摘要可跳过；外部写不因补跑自动执行。
- 每策略有读取范围、频率、每日预算、退避和静默时段；账户暂停/撤销立即使 occurrence 失效。
- 队列满时暂停新只读抓取并显示容量状态，不删除 unknown 行动或未决回执腾位。

## 7. 失败与恢复

### 7.1 请求受理

- request id 命名空间包含 lane、origin 和已验证 actor；不接受客户端自报身份。
- 同 id 同执行输入返回原关联，同 id 异输入冲突；无 id 的旧 public 客户端只提供有限去重承诺。
- 受理记录后、runner 开始前的崩溃显示 `interrupted/needs_review`，不自动重放可能包含工具的 prompt。
- private 请求摘要不得用低熵原文裸 hash 存公共去重表；private 去重记录留在 private zone。

### 7.2 Pi run 中断

- public session 中已提交的消息仍由 Pi 恢复；host 不直接修改消息数组伪造终态。
- `agent_end` 后可能有 retry/compaction/queued work，只有 `agent_settled` 用于 runner idle。
- host 崩溃后先读取 session/run 关联和最后权威消息；无法确定工具效果时将 run 标为 `needs_review + interrupted_needs_review`，不重新 prompt 整条任务。若关联外部写行动，ActionPlan/Receipt 独立标 `unknown` 并只 reconcile。
- private 内存语义上下文可丢失，但领域候选、事务和行动台账可恢复；界面明确“语义会话需重建”，不宣称原文从普通日志恢复。

### 7.3 行动中断

| 崩溃位置 | 恢复结论 | 允许动作 |
|---|---|---|
| dispatch intent 提交前 | 未授权派发 | 满足策略时可重新 prepare，不直接 execute 旧计划 |
| intent 提交后、connector 调用前 | 无法证明未执行 | 标 unknown，先查回执/对象状态 |
| connector 调用后、回执前 | 结果未知 | reconcile，禁止自动重发 |
| 执行成功、核验失败 | 已执行，核验不明/失败 | 重新观察或人工核对，不重执行 |
| 业务成功、通知失败 | 业务状态不变 | 只重试 delivery |

### 7.4 关闭与健康

- 每个 entrypoint 支持有界 shutdown：停止接新请求 → 请求取消/等待 → 停止 scheduler → 关闭 runner/session → 关闭 connector/browser → 关闭 DB/IPC。
- 不能在期限内停止时标 `degraded`，保留未决状态；不通过强杀后自动重放恢复。
- 健康检查分别报告受理、runner、scheduler、broker、connector、存储和 delivery，不用单一“进程存在”代替健康。

## 8. IPC 与接口边界

- public/control 与 private broker 之间优先 Windows named pipe 或等效本地认证 IPC；loopback TCP 本身不是认证。
- 协议携带 `protocol_version`、request id、deadline、调用者上下文和大小限制；服务端从 OS 通道获取身份，不信任自报 actor。
- 只暴露类型化方法，如 `inbox.get_safe_status`、`action.get_safe_status`、`account.pause`；不暴露通用 SQL、文件路径读取、JS、shell、任意 HTTP 或“按 handle 导出全部正文”。
- private runner IPC 与 public/control IPC 是不同通道和权限；private runner 的语义请求不能经 public runner 转发。
- 所有错误分安全 code 和 private detail ref。公共响应只含随机 id、状态、计数和明确允许的字段。
- schema 同时验证结构、长度、枚举、revision、期限和业务约束；TypeBox/Pi coercion 不是完整业务校验。

R5-a 已把上述约束落成类型化 envelope、两条单向通道、方法白名单、字节/deadline 上限、有界幂等缓存与四个部署单元组合根；传输仍是同进程内存实现，principal 由宿主构造。因此它只建立 R5-b 的接缝，不证明 named pipe、OS 身份、ACL、防火墙或网络隔离。真实拒绝矩阵与命令记录仍必须在 R5-b 逐项产生。

主机实测进一步限定了可选实现：Node 创建 named pipe 时默认 DACL 为 SYSTEM/Administrators/创建者完全控制、Everyone 与 ANONYMOUS 只读，且标准库只能把 DACL 放宽到 Everyone，不能限定两个 SID；因此跨身份双工管道需要自定义 DACL 助手。程序级防火墙规则不覆盖子进程，loopback 允许项也可能被本地代理用作出口。R5-b 的候选路线与破坏性评估见 [R5B_PERMISSION_RESEARCH.md](R5B_PERMISSION_RESEARCH.md)，优先评估专用 WSL2 发行版的 uid + Unix socket + nftables 方案。

详细实体与方法见 [数据与接口契约](DATA_AND_API_CONTRACTS.md)。

## 9. 通知与投递

- 需要通知的 private 领域变更、审计和 NotificationOutbox 在同一 DB 事务提交；outbox 只有安全模板、接收人引用、source revision 和 delivery id。私密正文在工作台重新授权查看，不从 outbox 解引用到飞书。
- relay 通过窄 IPC 拉取有界安全批次；control-plane 先按 delivery id 幂等持久化 Delivery，再 ack broker outbox。ack 前崩溃允许重复接力，但只有一条权威 Delivery。
- Delivery 记录 source ref、recipient、state、attempts、next retry、last error code 和过期状态。`delivering` 后崩溃且 provider ack 未持久化时转为 `retry_wait`，允许外部通知重复，不承诺 exactly-once。
- `failed` 就是 dead-letter 终态，不另设 `dead` 状态。手动重发只创建关联的新 Delivery，不调用业务 connector。
- 解绑/设备吊销使未发送通知立即 abandoned；重新绑定后由用户决定是否重发。
- 容量分条数、字节、保留期和 dead letter；溢出显示计数和安全来源引用，不静默裁掉 unknown 回执。

## 10. 架构中明确不采用的方案

| 方案 | 不采用原因 |
|---|---|
| 只启动一个 Pi CLI，把所有数据交给默认会话和工具 | 无法区分 public/private 会话、provider、资源和工具面 |
| Python 主程序通过 RPC 包 Pi | 当前无跨语言需求，增加生命周期与类型边界而不带来安全收益 |
| 只靠 Pi extension 做权限系统 | extension 与 Pi 同进程同权限，不能抵挡任意代码/OS 旁路 |
| private 原文先落普通 JSONL，再脱敏/截断 | 已产生持久和导出泄漏面，违背入口前分流 |
| 一个万能 `http_request`/`browser_eval` 连接器 | 无法稳定校验账号、对象、字段、批准和回执 |
| 全量 event sourcing + 分布式消息总线 | 单用户阶段增加第二真相与运维成本，无对应需求 |
| 全局所有工作单回合 | 没必要限制独立只读工作；应锁定真正的共享写资源 |
| unknown 后自动切换 API/Browser/Computer Use | 可能重复外部副作用，违反先核对原则 |

## 11. 架构验收门槛

1. domain 与 application 可在不导入 Pi/Feishu/真实 DB 的情况下测试。
2. private session factory 使用空资源发现、内存 SessionManager 和仅本地 ModelRuntime；无云 fallback。
3. public runner 在实际 OS 身份下不能读取 private store/profile/凭据，不能调用宽泛 private IPC。
4. 所有 private 模型、工具、日志和通知出口用 canary 捕获，且正向私密任务可完成。
5. 同一 ActionPlan 的预览、批准和派发来自同一规范化 revision；漂移派发 0 次。
6. 故障注入覆盖 intent 前后、回执丢失、核验失败、通知失败和重启；unknown 自动重发 0 次。
7. 不同会话只读 run 的有界并行不串 workspace、账户、grant 或私密上下文；写锁与版本冲突符合契约。
8. 关闭后无未登记 timer/watcher/子进程；无法关闭的资源被标记并阻止冲突的新执行。

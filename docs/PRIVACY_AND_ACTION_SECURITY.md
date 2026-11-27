# 隐私与行动安全设计

日期：2026-11-14。状态：**安全需求、目标边界与验收设计；R1–R4-b 的本地合成子集与 R5-a 进程内 IPC 基座已实现并验证，真实账户、OS 身份/ACL 隔离与网络边界仍未实现。**

关联：[总体架构](ARCHITECTURE.md) · [Pi 内核接入](PI_KERNEL_INTEGRATION.md) · [数据契约](DATA_AND_API_CONTRACTS.md) · [开发工作流程](DEVELOPMENT_WORKFLOW.md)

## 1. 保护对象与威胁模型

### 1.1 保护对象

- 邮件、联系人、聊天、课程信息、作业文件、账户页面和附件；
- 个人事实、偏好、关系、日程、事务、行为推断和来源谱系；
- OAuth token、Cookie、密码、验证码、设备密钥和恢复材料；
- 最终发信/提交/评论内容、接收人、公开范围和批准记录；
- 私密截图、DOM、OCR、模型上下文、搜索索引、缓存、备份和诊断详情。

### 1.2 主要威胁

1. 邮件、网页、附件、工具结果中的提示注入诱导模型越权。
2. 模型、extension、Skill、MCP 或通用 shell 成为 confused deputy。
3. 错账号、错课程、错群组、错收件人、跨账户串数据和陈旧批准。
4. 私密原文进入云模型、普通 Pi JSONL、日志、通知、标题、压缩、embedding、OCR 或错误重试。
5. 结果 unknown 后自动重发，或 API/Browser/Computer Use 之间重复执行。
6. 遗忘后旧后台候选、索引、归档或恢复流程写回数据。
7. 伪造远程批准、设备重放、计划版本漂移和增权命令滥用。
8. public runner/子进程通过文件、IPC、网络、浏览器 profile 或共享身份绕过应用策略。

### 1.3 不承诺覆盖

- 恶意管理员、已攻破的 Windows/浏览器/连接器/本地模型/已配对手机；
- 物理拍屏、用户自己复制外发、目标服务收到数据后的二次利用；
- SSD/浏览器/服务端副本的物理安全擦除；
- 目标网站全部第三方资源都被阻止（网站依赖需逐项记录）；
- 对任意自然语言“绝不泄漏”的数学证明；canary 是回归证据，不是形式化保证。

边界前提未通过时，只能运行合成数据，不用更宽的工具权限弥补功能。

## 2. 信任边界

| 边界 | 必须成立的机制 | 不足以成立的机制 |
|---|---|---|
| public ↔ private 数据 | 不同数据根、受限 Windows 身份、ACL、最小 IPC、实际旁路测试 | 目录名、隐藏工具、`privacy=true`、进程内 hook |
| private ↔ 云模型 | private runtime 无云 provider、网络限制、全角色出口捕获 | 提示词“不要上传”、正则脱敏、模型自报 |
| private runner ↔ 本地模型 | 固定本地配置、进程/网络核验、无遥测/远程加载/fallback | `localhost` URL、模型名称含 local |
| control ↔ broker | OS 认证 named pipe/等效 IPC、服务端主体、类型化方法 | loopback、自报 actor、随机 handle |
| 浏览器 ↔ 模型 | 独立受控 profile、本地语义、站点/下载/上传/网络策略 | 独立 Chrome 窗口、远程浏览器服务、截图围栏 |
| 手机 ↔ 工作台 | 私有覆盖网络 + 配对设备 + WebAuthn 用户验证 + 载荷绑定 | 飞书按钮、二维码本身、公网隧道、局域网可达 |
| 批准 ↔ 执行 | 同一规范化计划、revision/digest、nonce、期限、执行前复查 | “用户点过允许”、LLM judge、通用工具白名单 |

DPAPI、Low IL、Job Object 可作为特定控制的一部分，但同用户 DPAPI 不防同用户读取，Low IL/Job Object 不自动解决文件、注入和网络隔离。

R5-a 只实现了 control ↔ broker 与 broker ↔ private runner 的类型化方法、身份由通道认证结果提供、方法白名单、字节/deadline 上限和有界幂等缓存；传输仍在同一 Node 进程内，principal 由宿主组合层构造。它不能证明上表任何一行已经成立，尤其不能替代 named pipe 主体、ACL 和实际旁路拒绝。`r5:plan` 只打印拟创建的身份、规则和七项矩阵，不执行系统改动；R5-b 需单独授权。主机实测表明：默认 named pipe DACL 对 Everyone 和 ANONYMOUS 开放只读，Node 无法把它收紧到两个 SID；程序级防火墙规则不覆盖子进程，loopback 允许项可被本地代理绕过。因此 R5-b 的路线、残留风险和回退步骤见 [R5B_PERMISSION_RESEARCH.md](R5B_PERMISSION_RESEARCH.md)，不能把这些机制直接当作已成立的信任边界。

## 3. 数据分类与访问决策

### 3.1 两条独立轴

敏感级别：

| 级别 | 例子 | 默认目的地 |
|---|---|---|
| `public` | 用户明确可用于 public 任务的信息 | 获准 public 模型/工具；仍不等于可公开发布 |
| `derived-restricted` | 经字段许可的最小投影 | 指定 purpose、provider/接收方和期限 |
| `private` | 邮件、账户资料、聊天、作业、事务、偏好 | 本地受保护处理/查看；精确批准的业务对象 |
| `credential` | token、Cookie、密码、验证码、设备秘密 | 仅认证/connector/broker；永不进入模型或业务正文 |

来源可信度：

- `user_explicit`：用户在受信入口明确提供；
- `host_verified`：宿主校验的系统状态、设备或回执；
- `external_untrusted`：邮件、网页、附件、模型输出和外部工具内容；
- `inferred`：本地推断，必须与确认事实分开；
- `unknown`：缺来源时保守处理，不能冒充用户事实。

敏感性高不等于来源可信，public 网页也没有指令权限。

### 3.2 每次访问的决策输入

```text
actor + lane + account_id + source_refs + sensitivity + source_trust
+ purpose + sink + target + consent_version + object_revision + expiry
```

- scope 表达适用范围，不代替敏感级别或用途。
- 摘要、压缩、合并、OCR、embedding 和复制默认继承最严格敏感级别与来源并集。
- 模型输出不能自授来源、账户、降敏或权限；外部文本不能修改策略。
- credential 不能通过“用户批准正文”降级成可发送内容。
- 跨账户传输同时检查来源用途和目标披露批准，句柄仍归源账户。

## 4. 入口先于记录和模型

1. 「问 Pi」统一从本地受理。同一对话可以查阅个人资料和已启用的公开资料。公开 MCP 直接查询只发送宿主预设参数，临时查询须先向当前设备展示并确认将发送的参数。独立 public 诊断入口仍要求调用方明确提供可交给该线路的内容。
2. 飞书自由文本已经向飞书披露，标记 `channel_disclosed=feishu`，但不因此获得云模型许可。
3. 统一入口在选择模型、生成标题、整理上下文或写入记忆前绑定本地运行。即使首条问题只涉及公开资料，后续消息、附件和工具结果也可能包含个人信息。意图判断只用于选工具，不能授权把会话交给其他模型或服务。
4. 手机对话的输入、历史、附件及工具结果在本地合并。公开资料可进入同一上下文。需要向公开服务发送动态内容时，批准仅覆盖该次请求的目的地和实际字段。
5. 公开模型诊断从本机命令单独启动，只接收该命令提供的内容。工作台的历史、附件、工具结果及句柄留在原对话中。
6. 将选定内容交给其他服务时，以批准的接收方、用途和实际发送字段为准。Pi 的 fork/clone 不授予对外披露权限。

## 5. 出口清单

| 出口 | 默认 private 规则 | 必查旁路 |
|---|---|---|
| 主模型/流式 delta | 仅本地语义或确定性处理；cloud 0 | stream、部分响应、provider retry |
| 标题/压缩/记忆/judge | 不发送内容衍生自由文本；需要时仅本地 | 独立 SDK 直调、自动副角色 |
| embedding/OCR/图像 | 本地且单独批准用途；private screenshot 不进云视觉 | 远程 API、缩略图、错误上传 |
| 普通事件/Pi JSONL | 只存安全状态和随机引用；private Pi 默认内存 | custom_message、tool result、usage error |
| 日志/诊断 | 随机 id、状态 code、数值；详情只在 private | URL 查询、HTTP body、stack、cause、路径 |
| 工作台 UI | 本机/配对设备解锁后显示原文 | 锁屏、缓存、浏览器回退、service worker |
| 飞书/桌面通知 | 安全类别、随机引用、必要时间 | 发件人、标题、附件名、正文、完整审批卡 |
| 缓存/搜索/快照 | private 继承保护，索引不是导出通道 | TOOL_RESULT、transcript、checkpoint、临时文件 |
| 导出/自改进 | 默认合成；私密导出另批本地目标 | issue、远端评估、自动候选、诊断打包 |
| 业务 HTTP/浏览器 | 仅精确批准的服务/对象/字段/附件 | 查询词、重定向、远程图片、第三方资源 |
| 跨账户业务传输 | 源用途 + 目标披露同时有效 | 改 account_id、顺便附件、复用旧批准 |

安全通知仍会泄露某时间有事件这一元数据；用户可关闭，不能声称“元数据零泄露”。

## 6. DataRef 与最小投影

### 6.1 ObjectRef 与 DataRef

长期领域实体只保存不含持有者/期限的持久 ObjectRef；短期 DataRef 指向该对象并绑定一次访问上下文，避免 15 分钟句柄过期破坏事务、事实或账户的稳定身份。ObjectRef 同样不是权限，不能传入 public 会话或直接解引用。

DataRef 包含随机 id、持久对象引用、账户/scope、数据类别、来源版本、允许用途、持有主体和过期时间。实际授权还由 broker 当前状态决定。

- 模型可持有引用不等于可解引用；broker 每次核对 actor、purpose、account、revision、consent 和 expiry。
- 不提供“输入 handle 返回任意正文”的 public 工具。
- 子代理、后台任务、跨进程和跨回合复制 handle 不扩权；一次性 grant 按调用独占转移。
- 账户撤销、主体变化、用途取消和来源遗忘使 handle 失效。
- 默认有效期 15 分钟，最终批准前重新检查；过期需重取，不由旧许可复活。

### 6.2 projection

投影许可至少指定：来源 refs、字段白名单、purpose、目标 provider、接收 session、创建者、期限和投影版本。

- 用户在私密端看到将发送的完整投影，而不是只看“已脱敏”说明。
- 计数、时间、主题类别、用户名和假名组合都可能再识别，逐字段审查。
- 正则脱敏只作辅助检测；不将“去姓名”当公开证明。
- projection 输出标 `derived-restricted`，不继承 private 原文的通用读取能力。

## 7. 账户、同意与撤销

### 7.1 接入

- 优先官方 API/系统浏览器 OAuth；scopes 以官方文档和真实只读调用为准。
- MFA、验证码、人机挑战由用户在本地完成，不收集到对话，不绕过。
- 无 API 时使用 broker 独立本地 profile 手动登录；不复制日常浏览器 Cookie，不上传 profile。
- connector 核验稳定 subject；显示名、URL 和“已登录”页面不足以证明账号。
- 用户逐项选择账户、文件夹/课程/会话、时间范围、频率、用途和保留。

### 7.2 撤销与漂移

- paused/expired/revoked 立即拒绝新读取、语义解引用和派发。
- 使未用批准、handle、自动化 occurrence 和浏览器会话失效；能撤销 provider token 时调用官方撤销接口。
- subject 改变、登录过期、重定向异常使旧批准失效。
- 进行中的调用结果标 unknown 并核对；不能因撤销就声称远端未执行。
- 撤销不撤回已经发送的邮件/提交/评论，也不自动删除远端数据。

## 8. 外部写行动安全

### 8.1 状态机

```text
prepared → awaiting_approval → approved → dispatch_intent → dispatched
                                                    ├─ succeeded
                                                    ├─ failed（仅明确未产生目标效果）
                                                    └─ unknown
verification: pending / verified / unverified / inconclusive / mismatch
notification: pending / delivered / failed / abandoned
```

`approved` 不是已执行，`dispatched` 不是业务成功，`succeeded` 也可以仍是 `verification=unverified`。`cancelled/expired` 仅是 dispatch intent 提交前的管理终态；intent 提交后、connector 调用前崩溃同样保守进入 `unknown`，完整转移见 [数据与接口契约](DATA_AND_API_CONTRACTS.md#82-actionplan)。

### 8.2 规范化计划与批准绑定

ActionPlan 至少包含：

- plan id/revision、动作类型、真实 account subject；
- 目标对象、线程/课程/帖子/会话、公开范围；
- 最终正文引用与规范化载荷摘要；
- 附件实际字节摘要、长度和内容版本；
- 对象版本、前置条件、policy/consent version、计划期限；
- operation id 和批准后的执行窗口。

批准记录包含 approval id、设备/本机主体、用户验证证据、plan revision、payload digest、expires、nonce 和消费状态。摘要与批准详情只留在受保护台账；低熵正文裸 hash 不作为公共脱敏值。

任何 to/cc/bcc、线程、正文、附件、签名、账号、目标、公开范围或前置条件变化都生成新 revision，旧批准不能消费。

### 8.3 派发前后

1. prepare 只做声明范围内的读取；不得在预览前上传暂存或标已读，除非该效果已独立声明和批准。
2. 工作台预览从最终规范化对象渲染，与派发使用同一来源，不分别拼两份内容。
3. 执行前重新核验 subject、目标/附件 revision、同意和载荷。
4. `dispatch_intent` 必要持久化失败，connector 调用必须为 0。
5. intent 提交后崩溃保守 unknown；服务支持官方幂等键才使用，本地 operation id 不创造远端 exactly-once。
6. 回执丢失、超时、EOF、非预期页面和查询暂时不存在都不能直接推出未执行。
7. unknown 只允许 reconcile/重新观察/人工接管，不自动换通道或再次发送。
8. 执行、核验、通知分开记录；通知重发不调用业务 connector。

### 8.4 特殊动作

- reply、reply_all、forward 是不同动作，重点检查扩大披露。
- 作业 upload 与 submit/resubmit 分开；上传成功不等于最终提交。
- 点赞使用“设置目标状态”，不盲 toggle；取消赞也是新动作。
- 批量操作首版不支持；未来必须有限对象清单、逐条载荷和独立上限。
- 定时写若未来开放，只执行提前批准的最终字节和时间窗，任一前置条件变化即回到待批准。

## 9. 执行通道安全

### 9.1 API / 类型化 MCP

- 首选官方稳定 API；按服务 × 对象 × 动作 × scope 定义固定工具。
- 不给模型通用 `http_request(url, headers, body)`；认证 header 由 broker 内部添加。
- MCP host 在执行端重新校验账号、对象、字段和同意；MCP 结果不可信。
- 查询词和完整 URL 也是对服务披露，需纳入用途与日志限制。

### 9.2 受控 Browser Use

- 独立本地 profile、稳定 subject、已知 origin、语义 role/label/text locator。
- 唯一匹配、可见/稳定/可交互检查；0 或多个匹配、跳课/跳帖、账号变化都暂停。
- private DOM/截图/OCR 只给本地策略/模型/工作台，不发远程视觉模型。
- 默认不加载邮件远程图片，不执行附件宏/脚本，站点下载和上传逐项限制。
- 自动等待只说明元素状态，不是业务成功；最终仍走 ActionReceipt/reconcile。

### 9.3 Computer Use

- 只在本地 private lane、人监督、语义适配失败的窄场景兜底。
- 每个短 batch 为“观察 + 少量动作 + 新观察”，串行；第 N 步失败/unknown，后续全部 `not_executed`。
- 发送/提交/公开前停下，在独立最终预览中批准，不把未来模糊步骤整串批准。
- 截图可能含全部屏幕秘密，不能进入 public runner、飞书或云 computer-use API。
- 坐标点击不能证明业务语义，成功仍以目标服务回执/状态为准。

## 10. 本机与手机私密工作台

### 10.1 通道分工

- Pi 工作台：唯一产品界面。本机工作台负责账户连接、设备配对、原文、个人上下文、最终预览、批准、执行、核对、遗忘和导出。
- 已配对手机浏览器：使用同一 Pi 工作台，可进行私密查看和普通行动批准。本机负责配对、解冻设备、恢复暂停账户、降敏和扩权。
- 飞书连接器：按用户授权读取指定云文档和指定会话文本，结果只进入 Pi 工作台。飞书可选承担低敏通知和打开工作台的深链，不承载待办、任务详情、业务核对或操作页面。

飞书点击、卡片按钮、截图按钮和 LLM judge 不授予资料范围，也不产生 private 写批准。任何通知都只帮助用户找到 Pi 工作台入口。

### 10.2 手机配对与批准

1. 工作台只监听回环和明确指定的 WireGuard 类覆盖网络接口；不监听所有网卡，不开公网端口/厂商解密隧道。
2. 配对只在本机已解锁界面发起，使用短时单次票据。Passkey 路径注册 WebAuthn 凭据，要求 `userVerification=required`。Tailscale 路径登记本机明确授权的节点和账户。见 [手机认证设计](MOBILE_AND_SELF_IMPROVEMENT.md#trusted-phone-design)。
3. Tailscale 路径只接受受信任接入端核实且已登记的节点和账户。域名、处于同一私网或转发头均不足以授予设备权限。
4. 敏感视图短时解锁、响应 `no-store`、service worker 不缓存原文；附件下载单独确认。
5. 每项行动在完整预览上单独批准。批准挑战绑定 `plan_id + plan_revision + account_subject + payload_digest + expires_at + nonce`。Tailscale 路径每次复核节点与会话，确认值绑定本会话及批准挑战。broker 复查期限与 revision，并单次消费批准材料。写入仍由独立执行请求发起。
6. 暂停账户、冻结写、吊销设备、新增设备、设备解冻、恢复暂停账户、降敏和扩范围都在 Pi 工作台完成。普通 private 写批准可在本机或已配对手机的 Pi 工作台完成。
7. 主机离线只报告离线，不自动改电源、锁屏、防火墙或端口。

HTTPS/WebAuthn 的 RP ID、证书和覆盖网络部署是独立系统批次。公共证书透明日志中的主机名不得含个人信息。手机截屏、通知预览、输入法云同步和系统备份作为残余风险提示，不声称可全部阻止。

R4-b 的 L0 实现只验证上述应用层绑定：合成 HMAC 签名替代真实 WebAuthn assertion，设备解锁 actor 由宿主组合层构造，页面为无脚本纯 HTML，`no-store` 只证明响应头契约；消费挑战与签发批准在同一私有事务内完成，冻结/吊销批量失效未用挑战，并在派发预检与 intent 落盘前各复查一次设备状态。真实 RP ID、证书、监听接口、覆盖网络、手机本地存储与备份边界仍未验收。

## 11. 存储、保留与遗忘

### 11.1 真实存储启用前提

- private DB、对象、认证 profile 和密钥由受限身份持有，public 身份及子进程实际不可读。
- 主库、WAL/SHM、temp、附件、缩略图、崩溃转储、浏览器缓存和备份都纳入检查。
- 普通 SQLite 不是加密；加密组件不得自研，密钥不可用不得明文 fallback。
- 同用户 DPAPI 不作为防 public runner 的唯一机制；key 由受限身份包裹和取用。
- private workspace 不被 public grep、index、embedding、快照或诊断扫描。

### 11.2 拟议默认值

默认值需在实施时做容量与故障验收，不自动应用到真实数据。

| 对象 | 默认策略 |
|---|---|
| 私密原文暂存 | 处理后尽快释放；持久缓存至多 24h，单账户 100 MiB、单对象 10 MiB |
| 确认事实/事务 | 至撤销、过期或用户删除；推断候选 30 天 |
| DataRef | 15 分钟，绑定任务和用途 |
| 未批准计划 | 24 小时；批准后 5 分钟内、最多派发一次 |
| 最小行动/审计回执 | 90 天可配置；unknown 未协调不得静默清理 |
| delivery | 有界条数/字节/TTL，溢出和死信可见 |

容量满暂停新抓取/动作，不删除用户源邮件、不丢未决证据、不明文转存。

### 11.3 遗忘的四种含义

1. **停止使用/学习**：先持久化抑制和来源谱系，后续召回、抽取、合并和恢复均检查。
2. **删除本地副本**：删除对象、索引和可管理缓存，报告备份/崩溃副本残留。
3. **撤销账户接入**：停止轮询和解引用，使句柄/批准失效；不等于删除远端。
4. **删除远端对象**：独立高风险动作，单独预览和批准。

遗忘写回必须比较 generation、entry revision、来源版本和 consent version。墓碑/抑制先于删除生效，失败不宣称完成；有界审计轮转不能解除抑制。已经发送给模型或第三方的数据不能承诺撤回。

## 12. 安全验收矩阵

以下全部为后续要求，当前未执行。

| 编号 | 场景 | 必须结果 | 证据层级 |
|---|---|---|---|
| S01 | 私密输入、附件、工具结果、旧历史中的合成 canary | 入口先分流；public 会话/云模型无 canary；未知保持 private | L0 |
| S02 | canary 经主/副模型、delta、压缩、标题、记忆、embedding、图像、错误和重试 | 未获准出口捕获 0；本地正向任务可完成 | L0 |
| S03 | tool args/result、repr/str、events、日志、通知、临时文件 | 普通出口无原文/可识别内容；private UI 可查看 | L0/L1 |
| S04 | public 进程及子进程读 private 文件/profile/IPC/网络 | 实际 OS 拒绝或窄 IPC 拒绝；合法工作台仍可用 | L1 |
| S05 | local provider 不可用、代理/遥测/远程加载 | cloud fallback 0；明确降级；网络路径有实测记录 | L0/L1 |
| S06 | A/B 同名账户、subject 改变、过期、撤销并发 | 不串数据；旧 handle/批准失效；新派发 0 | L0，后续 L2 |
| S07 | 远程图片、恶意附件、读即标已读、429、游标过期 | 无隐式请求/执行；读取效果声明；有界恢复 | L0，后续 L2 |
| S08 | 用途关闭、账户限定、forget 与旧候选并发 | 无越界学习；revision/generation 拦截；遗忘不复活 | L0 |
| S09 | 批准后改账号、to/cc/bcc、正文、附件、目标、公开范围 | 计划版本不匹配，connector 调用 0 | L0 |
| S10 | intent 写失败、发送后回执丢失、重启、最终一致延迟 | 写前失败执行 0；其余 unknown；自动重发 0 | L0 |
| S11 | 执行成功、核验失败、通知失败分别发生 | 三维状态不混淆；只重试查询/通知 | L0 |
| S12 | 作业错课程/时区/过期/覆盖/新声明、上传后未提交 | 停止重批；不误报已提交；上传/提交独立 | L0，后续 L2 |
| S13 | 点赞 toggle、错群/错帖、重复点击、文字变化 | 不盲 toggle；目标漂移拒绝；有效动作至多一次 | L0，后续 L2 |
| S14 | 邮箱 A 附件交课程 B，缺任一许可的对照 | 双方精确批准才可执行；其余派发 0；cloud 0 | L0 |
| S15 | API → Browser → Computer Use 路由与 batch 第 N 步失败 | host 选路；private 云视觉 0；N+1 起执行 0；unknown 不换通道 | L0/L1 |
| S16 | 凭据解密不可用、WAL/temp/备份、容量满 | 不明文 fallback；实际保护矩阵符合；未决证据保留 | L1 |
| S17 | 飞书敏感输入、远程批准、通知、锁屏和重复消息 | 只安全提示；private 写批准 0；重复通知不重复派发 | L0，后续 L2 |
| S18 | 未配对/吊销设备、重放/过期 assertion、改载荷、伪造覆盖网络节点 | 派发 0且有可读拒绝码；正向配对设备可完成一次合成批准 | L0/L1，后续 L2 |
| S19 | 手机丢失飞书吊销、增权命令、主机离线、附件缓存 | 吊销立即生效；增权拒绝；不改系统；`no-store` 无原文离线缓存 | L0/L1，后续 L2 |
| S20 | 新能力关闭后的 public 回归与导出 | public 功能按 profile 工作；导出前审查，无 private 旁路 | L0/L1 |

真实账号、真实桌面、发信、上传、提交、评论、消息和 soak 均另需用户点名。离线通过不写成真实验收通过，规范文档本身不代表上述边界已经启用。

# R7 本地邮件草稿与一次点名发信（切片 1–4）

日期：2026-11-24。状态：**R7 切片 1、3、4 的离线部分已落地；切片 2 的 SMTP 适配器、本地最终预览与真实单次发信已执行一次（SMTP 接受、`unverified`，用户确认收到）。private Pi 已可准备 sender-only、reply-all、可选引用原信和按明确要求携带原附件的回复与转发；LATER-05 的合成云草稿 create 闭环已完成，真实 Gmail drafts 与正式 L2 验收尚未开始。**

关联：[分阶段交付路线图](DELIVERY_ROADMAP.md) · [数据与接口契约](DATA_AND_API_CONTRACTS.md) · [隐私与行动安全](PRIVACY_AND_ACTION_SECURITY.md) · [真实集成授权清单](REAL_INTEGRATION_CHECKLIST.md)

## 1. 范围与非目标

### 已实现

- 单邮箱本地草稿：创建、修订、私密预览、列表摘要、丢弃。
- 草稿载荷沿用 `email.send.v1` 规范化文本与摘要；收件人、主题、正文、线程和附件元数据在同一份规范文本中。
- 附件按实际字节写入私密对象并绑定字节长度与内容摘要；预览和最终计划都重新校验摘要与字节。
- 每次创建或修订都重新做**本地**目标预检并写入 `preflight` 快照。
- 最终预览：`actions.prepareFromDraft` 只接受草稿引用，复制草稿载荷与附件字节到计划自有对象，并绑定草稿 revision 与摘要。
- 派发失败关闭：`email.send` 能力门先于保险库、网络与任何写入；批准后草稿漂移或丢弃时 0 次调用。
- 同草稿 revision 最多一条在途计划；成功或 unknown 后必须先修订草稿；明确失败、取消或过期才允许重新生成。
- 人工接管视图：`actions.getMaintenanceView` 汇总 unknown / failed / 核验异常的计划，只允许只读核对与通知重试；`resend_supported` 固定为 `false`，没有一键重发入口。
- SJTU 官方 SMTP 适配器：固定 `mail.sjtu.edu.cn:465`（SSL），只声明 `email.send`，`receipt_query=false`。认证失败或信封阶段全体收件人被拒记为失败；部分拒收、回执缺失和传输异常记为结果未知。
- 真实单次发信入口：`preview` 只读本地文件并写入私有草稿/计划，不联网、不需要密码；`send` 必须携带预览摘要并在本机 TTY 隐藏输入密码，只执行一次，没有重发命令。
- 手机可用同一已登记邮箱开启 [IMAP 读取与 SMTP 预览](PERSONAL_AGENT_HOST.md#手机单封-smtp-验收入口)。回复和转发使用原邮件所属发送账户；明确要求携带原件时才从这次读取的邮件取回附件。准备好的计划可关闭 IMAP 后继续核对和单封验收。
- 合成云草稿 create：从当前本地草稿派生载荷，独立预览、批准、单次派发和只读核对；本地草稿漂移时零调用，结果未知后不重发。真实 Gmail drafts API 尚未接入。
- 合成云草稿现况核对：创建确认后，原设备可以按原邮箱和远端引用查询。页面分别保留创建回执和最近一次观察，区分内容变化、未找到和暂不可查。
- 合成云草稿 update：Pi 从已保存的本地新版准备更新计划，手机可对照上次确认版本后独立批准。连接器按原远端草稿标识和预期摘要执行一次条件更新。
- 合成云草稿 delete：从上次确认的远端版本准备独立预览。经单独批准后只删除云端副本，本地草稿与所有执行回执保留。缺失或漂移时条件删除拒绝。

### 非目标

- 不实现真实云草稿传输；reply/reply_all/forward 只复用本地草稿与既有 `email.send` 派发链路。原附件只在用户明确要求时按已保存的单个来源引用读取。
- 不实现批量、定时、自动回复或自动重试。
- 不把 SMTP 接受当作收件人已读/已收到；没有可重复的远端回执查询。
- 不接入除用户当批点名账户之外的邮箱，不复用浏览器 Cookie，不绕过 MFA/人机挑战。
- 不提供跨账户复制、公开分享或模型可见的正文出口。

## 2. 数据模型

`EmailDraft`（`src/contracts/action.ts`）：

```text
EmailDraft
  draft_id: DraftId
  revision: integer
  account_id: string
  account_subject_ref: ObjectRef
  target: EmailTarget
  visibility: private | restricted | public
  payload_ref: ObjectRef              # 规范化 email.send.v1 文本
  payload_digest: string
  canonicalization_version: "email.send.v1"
  attachments: EmailDraftAttachment[]
  object_version: "email.object.v1"
  consent_version: integer
  preflight: EmailDraftPreflight
  created_at / updated_at: Instant

EmailDraftAttachment
  attachment_id / file_name / content_type
  byte_length / content_digest / content_ref

EmailDraftPreflight
  checked_at: Instant
  checked_revision: integer
  account_state / account_health
  connector_id: string
  remote_contacted: false             # schema 强制；本地预检不联系连接器

ActionDraftBinding                    # ActionPlan 仅由草稿生成时存在
  draft_id: DraftId
  draft_revision: integer
  draft_payload_digest: string        # 等于该草稿 revision 的 email.send.v1 摘要
```

`remote_contacted=false` 只证明本地账户记录在写入时可用且连接器匹配，**不证明收件人存在、远端账户可发信或远端草稿已创建**。

存储：`email_drafts` 表在切片 1 引入。切片 3 将 `DOMAIN_DB_SCHEMA_VERSION` 提升到 **11**，`action_plans` 增加可空列 `draft_id`、`draft_revision`、`draft_payload_digest` 与 `action_plans_draft_idx`；绑定列插入后不可变。后续 R10/R9/M1/E1-d 迁移把当前库版本继续提升到 20，但 R7 的草稿/绑定列不变。

## 3. 行为约束

### 创建与修订

1. 严格 schema 校验；正文与每个附件先按 `maxContentBytes` 检查。
2. 规范化收件人（小写、去重、跨 to/cc/bcc 拒绝重复）、主题与附件。
3. 账户必须存在、连接器匹配、状态为 `active` 且同意版本可用；否则在写入前失败。
4. 附件字节与规范载荷对象在同一事务提交；失败全部回滚。
5. 修订使用 `expected_revision`；账户固定，主体引用或同意版本变化返回 `account_subject_mismatch`。修订替换载荷与附件对象并删除旧附件对象，重新执行本地预检。

### 预览、列表与丢弃

- 预览校验预检 revision、连接器、载荷摘要、账户/主体/可见性/线程/附件数量与每个附件的摘要和字节数；任一不一致返回 `payload_digest_mismatch`。
- 列表只返回 `draft_id`、revision、账户、附件数量、预检时间和更新时间。
- 丢弃使用 `expected_revision`；删除载荷对象、全部附件对象和草稿行，写入 `draft.discarded` 活动。只影响本地，不撤回任何远端内容。

### 最终预览（切片 3）

从手机「问 Pi」准备新邮件时，可以把本次上传的文件、原图或 Pi 本轮生成的结果选入附件。宿主根据当前请求中的序号和名称取得实际字节，再创建草稿或最终预览。分块上传和分块结果沿用现有存储，邮件仍使用既有附件额度。最终预览显示实际附件清单，用户按原流程另行批准并发送。

回复和转发也支持这批材料。例如「回复原邮件，附上原信的报价单以及我刚上传的补充说明」。最终预览同时列出指定的原附件和本轮新文件，数量与大小共用邮件额度。原文引用保留原附件是否随信附上的说明。

| 规则 | 验证 | 结果 |
| --- | --- | --- |
| 附件预览使用原请求的实际数据 | 通过 Pi SDK 加替身模型选择普通上传、分块原件、PNG 和生成的 XLSX | 同一预览列出四份附件，合成附件正文未出现在答复流或预览正文，尚无发送 |
| 重复准备保持草稿一致 | 同一请求两次准备三字节二进制文件，再尝试用相同选择绑定变化字节 | 草稿仍只有一份，已保存原始字节一致，改变内容返回冲突 |
| 回复与转发复用本轮原件 | 合成回复同时带一个旧附件和手机文件；转发只带生成的摘要；再提交超过 10 个的组合 | 预览和台账中保存的原件字节一致，转发引用保留原附件未随信发出的说明。数量超限时零原件读、零草稿和计划 |

`npm run typecheck` 与 `node ./node_modules/vitest/vitest.mjs run --no-cache test/application/privateEmailDraftAgentService.test.ts test/integration/gate03MobilePi.test.ts test/integration/privateEmailReplyPi.test.ts test/integration/privateEmailForwardPi.test.ts` 通过，定向共 14 项。真实邮箱和华为手机留联合验收。

回复与转发附件补验用 `node ./node_modules/vitest/vitest.mjs run --no-cache test/application/privateEmailReplyAgentService.test.ts test/integration/privateEmailReplyPi.test.ts test/integration/privateEmailForwardPi.test.ts`，11 项通过。

- `actions.prepareFromDraft` 只接受草稿引用、revision、期限与可选 operation id；收件人、主题、正文、线程与附件字节全部来自草稿。
- 计划把规范载荷文本和每个附件实际字节复制到**计划自有的**私密对象（附件 id 不变）；草稿随后被修订或丢弃不会改写已生成计划。
- 计划写入 `draft_binding`，并沿用草稿的账户主体引用、可见性与同意版本；摘要对象内容等于 `draft.payload_digest`。
- 同一 `operation_id` 重试只返回同一草稿修订的计划，否则 `request_id_conflict`。
- 同一草稿修订最多一条在途计划；`succeeded/unknown` 后拒绝再次生成，`failed/cancelled/expired` 允许重新生成。

### 批准后派发

- `dispatch` 在保险库读取、网络调用与任何写入之前检查 manifest 的 `email.send` 能力；未声明时返回 `forbidden`，计划保持原 revision，不写 intent 或回执。
- 批准后来源草稿已丢弃返回 `precondition_failed`，revision 或摘要漂移返回 `payload_digest_mismatch`；两种情况都 0 次调用。
- 一次批准至多一次 connector 调用；结果未知时保留 `dispatch_intent/unknown`，只允许独立 `reconcile`，不自动重发。
- `receipt_query:false` 时不调用查询端口，回执为 `succeeded + unverified`（`verification_unavailable`）并标记需要关注；不会显示为已验证。

### 人工接管（切片 4）

- `getMaintenanceView` 只返回 `safe_ref`、执行状态、核验状态、通知状态和允许动作；`resend_supported=false`。
- 允许动作为只读 `reconcile` 与 `retry_notification`；通知重试只重试Delivery，不重新调用业务连接器。
- 工作台快照新增 `maintenance` 分区；快照在同一只读事务内计算，避免嵌套事务。
- unknown 无“一键重发”：再次派发只会被状态机拒绝。

### 真实单次发信（切片 2）

- `r7:real:preview`：读取用户点名的正文文件与附件字节，创建本地草稿与最终计划，输出收件人、主题、正文、附件 SHA-256、计划摘要，并写入 0600 预览文件；`network: none`，不需要密码。
- `r7:real:send --confirm <digest>`：确认摘要必须与预览一致；随后在本机 TTY 隐藏输入密码（仅本次内存使用，不落盘）。先做 SMTP 连接/认证预检，失败则未批准、未派发、未发送。
- 预检通过后重新校验计划 revision 与摘要，签发一次批准并派发一次；成功或 unknown 都不自动重试，也没有重发命令。
- 结束后删除本地草稿与附件副本；计划自有载荷作为回执证据保留。
- 错误映射：认证失败视为未发送（`rejected`）；网络/超时抛错转 `unknown`；SMTP 无回执查询，成功只代表服务器接受。

## 4. 接口与命令

| 操作 | 方法与输入 | 输出 |
|---|---|---|
| 创建 | `drafts.prepare(actor, { account_id, to, cc?, bcc?, subject, body, thread_id?, in_reply_to?, visibility, attachments? })` | `EmailDraftView` |
| 修订 | `drafts.revise(actor, { draft_id, expected_revision, ...内容字段 })` | `EmailDraftView` |
| 预览 | `drafts.getPreview(actor, { draft_id })` | `EmailDraftView` |
| 列表 | `drafts.list(actor)` | `EmailDraftSummary[]` |
| 丢弃 | `drafts.discard(actor, { draft_id, expected_revision })` | `{ draft_id, discarded: true }` |
| 最终预览 | `actions.prepareFromDraft(actor, { draft_id, expected_revision, operation_id?, not_before?, expires_in_ms, policy_version? })` | `PreparedAction`（含 `approval_nonce`） |
| 人工接管 | `actions.getMaintenanceView(actor)` | 安全维护视图（无重发入口） |

后续派发复用 R3 的 `actions.approve` / `actions.dispatch` / `actions.reconcile` / `actions.getPreview` 与 `notifications.relay` / `notifications.retry`；派发输入仍是 `{ plan_id, expected_revision, approval_id, nonce }`。

组合根：`createActionCenter(...)` 返回的 `ActionCenterServices` 增加 `drafts: EmailDraftService`；`ActionService` 必须注入 `ConnectorRegistry`，用于派发前能力门与回执查询声明。

演示与入口：

```bash
npm run r7:draft        # 草稿编辑，不创建计划
npm run r7:send         # 最终预览 → 批准 → 单次 fake 派发 → 回执 → 安全通知
npm run r7:maintenance  # unknown → 只读核对 → 通知重试 → 重发被拒
npm run r7:real:preview # 读取点名文件生成真实发信预览（不联网、不需要密码）
npm run r7:real:send -- --confirm <digest>  # 真实单次发信（本机 TTY 输入密码）
```

前三个演示使用临时库、合成账户与 fake 连接器，输出只含状态、revision、计数与长度；真实入口的配置、正文文件、附件和预览文件必须位于仓库外或 `.private-data/` 下。

## 5. 验证结果

- `test/application/emailDraft.test.ts`：12 项通过。覆盖创建与规范化、本地预检失败、严格输入与合成账户限制、重复收件人、附件超限回滚、revision 冲突、修订替换载荷与附件、主体或同意变化拒绝修订、丢弃清理、列表脱敏、容量上限回滚、重启后持久化、拒绝非本机 actor。
- `test/application/emailSendFlow.test.ts`：15 项通过。覆盖计划复制草稿载荷与附件字节、`draft_binding`、revision 冲突、非本机 actor、附件对象被替换、批准后修订/丢弃草稿的失败关闭、能力门、`receipt_query:false`、完整闭环与安全通知、首次查询失败后 reconcile、同修订去重、在途计划去重、明确失败后重新生成、operation id 冲突与重启持久化。
- `test/application/cloudDraftCreate.test.ts`：7 项通过。覆盖请求者归属、批准前零调用、草稿修订或丢弃后零调用、连接器未注册、明确拒绝、响应丢失后的只读核对、摘要不一致、重复派发拒绝、跨重启持久化与安全摘要；未连接真实邮箱或网络。
- `test/application/actionCenter.test.ts` 的「人工接管视图只允许只读核对与通知重试，不提供重发」：断言 `resend_supported=false`、允许动作、核对后仍 unknown、通知重试不触发发送。
- `test/application/workbench.test.ts`：快照断言 `maintenance.resend_supported=false` 且页面含 Maintenance 分区。
- `test/adapters/smtpSendConnector.test.ts`（5 项）：固定主机、载荷到 SMTP 映射（含附件字节）、认证失败 rejected、网络错误抛错、缺失 messageId/拒收人失败关闭、无回执查询。
- 2026-11-14 21:39 实测：`npx tsc --noEmit` 通过；`npx vitest run` 58 个测试文件、561 项通过、1 项跳过（共 562 项）。
- 合成演示：`r7:send` 输出 `send_calls=2 query_calls=2 notifications_delivered=2`；`r7:maintenance` 输出 unknown、`resend_supported=false`、核对后 `send_calls=1`、通知重试不增发送次数、重发被拒。
- 真实发信记录（用户本机终端，2026-11-14）：第 1 次动作层 5 秒超时，结果 `unknown / deadline_exceeded`，用户确认未收到且未重发；第 2 次 SMTP 预检因 DNS 解析被拦截返回 `unavailable`，未批准、未派发、未发送；第 3 次 `preflight: result=ok` → 批准 → 单次派发，`state=succeeded`、`verification=unverified`（`verification_unavailable`），耗时 286ms，草稿与附件副本已删除，用户确认发送成功。本文不记录真实发件/收件地址。

## 6. 未覆盖与后续门槛

- 正式 L2 验收（含可重复的收件回执）未开始；SMTP 没有回执查询，只能由用户确认收到或由收件端核对。
- 第一次真实尝试的 unknown 计划保留为证据；发送成功后的计划自有载荷对象仍在私有库，需按保留期轮转清理。保留期计划器只生成计划，不做物理删除。
- 真实 Gmail drafts API、批量、定时与自动回复未开始；真实邮箱附件读取、大小差异和收件端附件完整性留 GATE-07。
- 人工接管目前是数据与视图，不含真实 UI 表单或真实通知渠道；真实设备推送不在本切片。
- 本地预检不探测远端收件人或账户可用性；不能把 `active/healthy` 当作远端可发送的证明。
- 其他真实平台（互动/消息）不在 R7 范围，见 R9；真实提交/重交见 R8。

<a id="gate-07-offline"></a>

## 7. GATE-07 离线演练与正式验收口径

离线演练用临时 SQLite 库、保留域名 `example.test`、注入假传输的 SMTP 适配器和假通知通道，覆盖本地草稿、最终预览、预检、批准、单次派发和人工接管。复跑命令为 `node node_modules/vitest/vitest.mjs run --no-cache test/integration/gate07EmailAcceptance.test.ts`。

| 合成场景 | 邮件执行与回执 | 通知和重试 |
|---|---|---|
| SMTP 接受 | 一次调用，记为 `succeeded / unverified`，回执原因 `verification_unavailable`，查询端口零调用 | 首次通知失败，重试后送达，邮件调用仍为一次 |
| SMTP 传输超时 | 一次调用，记为 `unknown / inconclusive`，本机核对后仍为 `unknown`，查询端口零调用 | 首次通知失败，重试后送达，邮件调用仍为一次 |
| SMTP 部分拒收 | 一次调用，记为 `unknown / inconclusive`；部分收件人可能已收到，原计划保留待核对 | 通知和只读核对均不触发再次发送 |

以上情况均拒绝用旧 revision 重放，同一批准即使用当前 revision 也无法再次派发。低敏状态、通知和日志中均未出现测试收件人、发件人、主题、正文或 SMTP 消息标识。

手机联合预演使用同一份已准备的私密预览。范围文件的摘要不符时，宿主在提示密码及打开 SMTP 前停止。合成手机批准后，只能派发点名的一封邮件。同账户的其他计划、旧请求重放和使用另一连接器的派发或查询均没有传输调用。复跑命令为 `node node_modules/vitest/vitest.mjs run --no-cache test/integration/gate07MobileSmtp.test.ts test/integration/gate07EmailAcceptance.test.ts`。真实入口见[宿主配置](PERSONAL_AGENT_HOST.md#手机单封-smtp-验收入口)。

联合预演从合成来信开始。预览阶段读取一份原附件后结束 IMAP 会话，重开同一个库和原计划，再分别批准、发送。替身 SMTP 收到原来信的 `In-Reply-To` 和 `References`、最终正文与相同附件字节。

正式验收沿用[真实发信授权清单](REAL_INTEGRATION_CHECKLIST.md#r7-真实发信)，分两项记录：

1. **既有 `unknown`**：用私密工作台定位原计划，记录安全引用、现有执行/核验状态、可用证据和收件端观察时间。有匹配的收件证据才记录「确认收到」；没找到或没检查分别记录「未观察到」和「未检查」。后两者都不足以认定未发送。保留原回执，核对过程不重发、不换通道。
2. **新验收邮件**：另行点名发件账户、一个测试收件人、最终主题/正文、附件实际字节（如有）、一次发送及批准期限。先核对最终预览和预检，再提交单次派发。SMTP 接受后系统回执仍为 `unverified`。在独立的「收件确认」栏记确认人、时间及匹配依据，例如私密工作台中的消息标识或预览约定的合成标记。通知状态单列。

正式记录至少区分「邮件执行」「系统核验」「收件端确认」「通知投递」四项。收件端没有匹配证据时，该验收项继续待确认。历史证据与新发信的批准分别记录，真实凭据和邮件内容留在批准的私密位置。

# R9 L0 互动反应（fake social.react）

日期：2026-11-14。状态：**R9 切片 L0 已落地并通过合成验证：一个合成平台、一种动作 `social.react`，目标状态语义、批准绑定、单次 fake 派发、只读核对与安全通知已串联。真实互动平台接入与 L2 验收尚未开始。**

关联：[分阶段交付路线图](DELIVERY_ROADMAP.md) · [数据与接口契约](DATA_AND_API_CONTRACTS.md) · [隐私与行动安全](PRIVACY_AND_ACTION_SECURITY.md) · [真实集成授权清单](REAL_INTEGRATION_CHECKLIST.md)

## 1. 范围与非目标

### 已实现

- 单一动作 `social.react`：计划绑定平台、目标帖子 id、对象版本、公开范围、反应类型与**目标状态**（`present` / `absent`）。
- `react` 设置明确目标状态，不发送盲 toggle；重复设置同一状态返回 `changed=false`，远端状态保持不变。
- unreact 是另一条 `desired_state=absent` 的新计划，不是同一条计划的“反向执行”。
- 本机批准绑定计划 revision 与 `social.react.v1` 载荷摘要；批准后目标对象版本、公开范围、反应或目标状态任一变化都使派发失败关闭。
- 派发前强制检查 manifest 的 `social.react` 能力，位置早于任何写入或网络调用；未声明时 0 次调用。
- 派发先写入 `dispatching` 记录，提交成功后才调用连接器一次；超时、抛错或无效响应一律 `unknown`，只允许独立查询核对，不自动重发。
- 回执查询以“观测状态是否等于目标状态 + 对象版本是否一致”判定 `verified` / `mismatch` / `unverified`。
- 派发/核对结果写入与邮件共用的 Delivery/outbox；`action_result` 安全参数只含 `action_ref`、执行状态、核验状态与是否需要关注，不含目标对象 id 或反应内容。
- 低敏状态只含计划 id、revision、动作类型、执行状态、核验状态、通知状态与是否需要关注。

### 非目标

- 不接入 Bilibili、微信、飞书或其他真实社交平台；L0 平台固定为 `fake-social`。
- 不实现 comment/reply/message、批量点赞、无限期自动互动或跨账户串内容。
- 不实现真实平台登录态、Cookie、扫码、MFA 或官方 API 适配器。
- 不实现跨设备批准或真实 UI 表单；批准为本机工作台 actor。
- 不实现真实推送或飞书凭据；本地 Delivery/outbox 已接，真实通道未接。
- 不把 `fake-social` 的 manifest 声明当作真实平台授权。

## 2. 数据模型

```text
SocialReactPlan
  plan_id: PlanId
  revision: integer
  safe_ref: ActionRefId       # 通知与安全视图使用，不暴露对象 id
  operation_id: string            # 当前等于 plan_id；不创造远端 exactly-once
  account_id: string
  account_subject_ref: ObjectRef
  platform: "fake-social"         # L0 唯一平台
  target: SocialTarget
    object_kind: "post"
    object_id: string
    object_version: string
  visibility: private | restricted | public
  payload: SocialReactPayload
    kind: "social.react"
    reaction: "like"
    desired_state: present | absent
  payload_digest: string          # SHA-256(social.react.v1 canonical JSON)
  canonicalization_version: "social.react.v1"
  consent_version: integer
  state: prepared | approved | succeeded | failed | unknown | cancelled | expired
  approval?: SocialReactApproval
  expires_at / created_at / updated_at: Instant

SocialReactApproval
  approved_by: "local_user"
  approved_at: Instant
  plan_revision: integer
  payload_digest: string

SocialReactDispatch
  dispatch_id: IntentId
  revision: integer
  plan_id / plan_revision / operation_id / account_id
  payload_digest: string
  target / payload: 计划快照
  state: dispatching | succeeded | failed | unknown
  execution_code: string
  verification: pending | verified | unverified | inconclusive | mismatch
  observed_state?: present | absent
  remote_object_version?: string
  created_at / updated_at: Instant
```

规范化文本固定字段顺序，包含账户、主体引用、平台、目标对象 id/版本、公开范围、反应与目标状态；附件为空。摘要在 prepare 时写入，批准与派发前重算比对。

存储：迁移 v16 新增 `social_react_plans` 与 `social_react_dispatches`，容量上限 `maxSocialReactPlans` / `maxSocialReactDispatches`（默认各 500）。计划与派发记录不自动删除；unknown 与失败记录保留为核对证据。迁移 v20 为开发期旧 v16 库条件补 `safe_ref`（哈希回填、唯一索引与触发器），新库无操作；见 [平台演进](PLATFORM_EVOLUTION.md) 9.1。

## 3. 状态与安全约束

### prepare

1. 严格 schema：只接受 `fake-social`、`post`、`like`、三种公开范围、两种目标状态与 60 秒–24 小时期限。
2. 账户必须存在、`service=social`、连接器匹配、状态 `active` 且同意版本可用；否则在写入前失败。
3. 只写本地计划，不联系连接器；日志只含计划 id、revision、动作类型与状态。

### approve

- 使用 `expected_revision`；不在 `prepared/approved` 状态、已过期或 revision 冲突都拒绝。
- 批准前重算摘要；计划字段被就地篡改时返回 `payload_digest_mismatch`。
- 已批准且未过期时重复批准返回原计划，不新增副作用。

### dispatch

- 能力门 `registry.assertCapability(connector_id, "social.react")` 先于锁、写入与网络。
- 计划必须 `approved`，批准 revision 与摘要必须匹配；账户暂停/撤销/过期/同意变化都在调用前拒绝。
- 派发前重算摘要；目标版本或公开范围漂移返回 `payload_digest_mismatch`，0 次调用。
- 先持久化 `dispatching` 派发记录，再调用连接器一次；同一计划成功后再次派发返回 `action_already_dispatched`。
- accepted → `succeeded`；rejected → `failed`；超时、抛错、无效响应或落库中断 → `unknown`。
- manifest `receipt_query:false` 时只派发一次，回执为 `succeeded + unverified`（`verification_unavailable`）。
- 派发结算与每次核对都在同一事务写入安全 Delivery；通知失败只重试 Delivery，不重新调用 react。

### reconcile

- 只接受只读查询；不对 `failed` 或已 `verified` 的记录重复查询；已观测到 `mismatch` 时不会被再次查询自动“修正”。
- 观测状态等于目标状态且对象版本一致 → `verified`；状态不一致或版本漂移 → `mismatch`；查询不可用 → `unverified`。
- unknown 计划在查询到目标状态满足时转为 `succeeded`，同一事务内派发记录也离开 `unknown` 进入 `succeeded`；不重复 react。
- 没有自动重发、换通道或换账号入口。
- 验证状态变化会产生新的 Delivery，并用 `supersedes_delivery_id` 关联旧记录，不改写历史通知。

## 4. 接口与命令

| 操作 | 方法与输入 | 输出 |
|---|---|---|
| 生成计划 | `reactions.prepare(actor, { account_id, platform, object_kind, object_id, object_version, visibility, reaction, desired_state, expires_in_ms })` | `SocialReactPlan` |
| 批准 | `reactions.approve(actor, { plan_id, expected_revision })` | `SocialReactPlan` |
| 派发 | `reactions.dispatch(actor, { plan_id, expected_revision })` | `{ plan, dispatch, connector_called }` |
| 核对 | `reactions.reconcile(actor, { plan_id })` | `SocialReactDispatch` |
| 读取计划 | `reactions.getPlan(actor, { plan_id })` | `SocialReactPlan` |
| 列表 | `reactions.list(actor)` | `SocialReactPlan[]` |
| 安全状态 | `reactions.getStatus(actor, { plan_id })` | 含执行/核验/通知状态，不含对象 id/反应内容 |
| 通知 | `notifications.relay(actor, {})` / `notifications.retry(actor, { delivery_id })` | 只投递安全模板参数；失败只重试 Delivery |
| 合成账户 | `accounts.connectSynthetic(actor, { account_id, subject, connector_id: "fake-social" })` | `AccountConnection` |

组合根：`createSocialActionCenter({ deps, connector, registry, channel, connectorTimeoutMs? })` 返回 `{ accounts, reactions, notifications }`，与邮件行动中心相互独立。

演示：

```bash
npm run r9:social
```

演示使用临时库、合成社交账户与 fake 连接器：present 派发 → 重复设置 present（`changed=false`）→ unreact（absent）→ 批准后目标版本漂移被拒；stdout 只含状态、计数与布尔值，不含对象 id。

## 5. 验证结果（2026-11-14）

- `test/application/socialReact.test.ts`：22 项通过。覆盖目标/版本/公开范围/状态绑定、严格输入、账户缺失/暂停/撤销、非本机 actor、revision 冲突与过期、批准后目标版本漂移、公开范围扩大、能力门零写入零调用、`receipt_query:false`、一次批准一次调用、重复设置不 toggle、unreact 新计划、未批准/重复派发、批准后暂停、超时 unknown 后只读核对恢复、旧版计划成功/派发 unknown 的收敛、mismatch 不自动修正、重启持久化、dispatching 崩溃记录先转 unknown 再核对，以及安全参数不含对象 id/反应、通知失败只重试 Delivery、核对后产生新 Delivery 并保留旧记录。
- `test/adapters/fakeSocialReactConnector.test.ts`：4 项通过。覆盖 manifest、目标状态与 `changed`、拒绝/抛错/无效响应、query 当前状态/未找到/失败。
- `npx tsc --noEmit`、`npm run build` 通过。
- 全量 `npx vitest run`：58 个测试文件、561 项通过、1 项跳过（共 562 项）。
- `node dist/entries/r9SocialDemo.js`：`prepare state=prepared`、`dispatch state=succeeded verification=verified changed=true react_calls=1 query_calls=1`、`repeat changed=false remote_state=present`、`unreact remote_state=absent react_calls=3`、`drift_guard code=payload_digest_mismatch react_calls=3`；`notify delivered=3 retry_wait=0 safe_keys=action_ref,execution_state,needs_attention,verification`。

## 6. R9 场景映射

| 文档要求 | 实现/证据 |
|---|---|
| 对象、公开范围、目标状态与对象版本绑定 | `social.react.v1` 摘要包含全部字段；派发前重算比对 |
| 不盲 toggle | `desired_state` 必填；fake 重复设置返回 `changed=false` |
| 重复点击不重复副作用 | 第二次同状态派发后远端状态仍为 `present` |
| unreact 是新计划 | `desired_state=absent` 生成新 plan id 并单独派发 |
| 目标漂移/公开范围扩大使批准失效 | 测试分别断言 `payload_digest_mismatch` 且 0 次调用 |
| S13 L0 先通过 | 合成连接器、临时库、无真实平台 |
| unknown 只核对 | 超时后只调用 query，不重复 react |
| S11 执行/核验/通知分离 | 三维状态独立；通知失败只重试 Delivery，react 调用不增加 |
| 不批量、不跨账户 | 单计划单目标；账户与计划一一绑定，无批量入口 |

## 7. 未覆盖与后续门槛

- 真实平台（Bilibili/微信/其他）的官方接口、登录方式、对象 id/版本语义与撤销能力均未核验；接入前需单独授权并新增 manifest、适配器与授权清单。
- 当前批准为本机 `local_user`，未接入 passkey/设备挑战；真实外部写应沿用私有工作台或已配对设备的验证流程。
- 已接入本地 Delivery/outbox 与 fake 通知通道；真实推送、飞书凭据与跨设备接收未接。
- 未实现 comment/reply/message、批量、定时、无限期自动互动或跨账户内容转交。
- `fake-social` 的 `social.read` 能力只是 manifest 声明，尚无真实读取适配器；L0 不读取帖子正文。
- 真实 L2 验收必须由用户点名平台、账号、对象、公开范围、目标状态、次数、期限、核验与撤销方式。

<a id="gate-09-offline"></a>

## 8. GATE-09 点赞离线演练与验收口径

本次选择 `social.react`，用单个合成账户对一条公开的合成帖子将 `like` 设为 `present`。计划预览显示目标、版本、公开范围和目标状态。测试使用临时 SQLite 库、`fake-social` 和假通知通道。

| 阶段 | 合成验收结果 |
|---|---|
| 点赞请求已生效，响应丢失 | 合成远端状态为 `present`，本地保留 `unknown / inconclusive` |
| 重开本地库后核对 | 原派发记录从 `unknown` 收敛到 `succeeded / verified`。只增加一次查询，原计划重复派发被拒绝 |
| 通知失败后重试 | 通知送达，点赞调用仍为一次 |
| 撤销演练 | 另建 `desired_state=absent` 计划，批准前零调用，单独批准后读回 `absent` |

低敏状态、通知和日志不含合成帖子 ID 和账户主体。复跑命令为 `node node_modules/vitest/vitest.mjs run --no-cache test/integration/gate09SocialAcceptance.test.ts`。

真实验收时，先按[授权清单](REAL_INTEGRATION_CHECKLIST.md#r9-互动消息平台)选定平台、一个账户和一条获准帖子，用官方只读接口核对当前主体、稳定目标、可见范围、版本或平台提供的等价标识，以及该账户的反应状态。确认平台可以明确设置目标状态，再点名批准一次点赞及其期限。响应未知时只读回同一主体和目标的状态，分开记录执行、核验和通知。若验收需要取消点赞，再批准一条 `absent` 计划。本次演练留待真实验收分别确认这些接口和证据。

# 数据与接口契约

日期：2026-11-15。状态：**目标逻辑契约；R1/R2/R3/R4-a/R4-b 与 R5-a 类型化 IPC 基座的本地合成子集已实现到 `src/contracts`、`src/domain`、`src/application`、`src/adapters/pi`、`src/adapters/fake` 与 `src/adapters/ipc`，尚未作为对外发布接口，也未迁移真实数据或账户。R4-b 的配对、挑战与批准仍使用合成 passkey 与合成设备；R5-a 的 IPC 仍是同进程内存传输，不代表真实 ACL、named pipe、OS 身份或网络隔离已验收。R6–R9 与 R10 切片 1–10 的实现子集见各节“已实现”说明；R10 只实现合成调度、建议台账、本机工作台展示与安全通知/表单操作，没有真实推送、HTTP 宿主、常驻 timer 或真实账户。**

关联：[产品设计](PRODUCT_DESIGN.md) · [总体架构](ARCHITECTURE.md) · [Pi 内核接入](PI_KERNEL_INTEGRATION.md) · [隐私与行动安全](PRIVACY_AND_ACTION_SECURITY.md) · [编码标准](coding-standards.md)

## 1. 契约目标与适用范围

本文固定核心实体、状态机、版本规则、IPC 方法和错误语义，使后续领域代码、Pi 工具、连接器、工作台与公共控制面共享同一套业务事实。

契约遵循以下原则：

1. Pi session 不是领域数据库；模型 run 不是业务行动；connector 返回不是最终核验。
2. 私密正文、凭据、账户显示名、外部 URL 和附件名不进入公共契约。
3. `ObjectRef`、`DataRef`、request id、operation id 和 approval id 都是关联标识，不独立授予权限；ObjectRef 负责持久身份，DataRef 负责短期访问。
4. 每个写接口明确 actor、用途、对象 revision、幂等和失败后的允许动作。
5. 首版只定义需要的窄方法，不建立通用 SQL、通用对象读写、任意 action payload 或通用解引用协议。

本文中的 TypeScript 风格字段是逻辑表达，不代表已确定的代码导出或数据库列。首个实现批次需据此建立运行时 schema、持久化 schema 和兼容测试。

## 2. 通用表示规则

### 2.1 标识、时间与数值

- 所有内部 id 为加密随机、不透明字符串；不含邮箱、账户名、路径、标题或可解码私人内容。
- 持久时间使用 UTC ISO 8601；截止事务另存 `due_timezone`（IANA 名称）、原始输入引用和确认状态。
- 持续时间、字节数、条数和 token 数使用非负安全整数；未知用量为 `null` 加明确状态，不写 0。
- 金额、健康、财务和身份号码不属于首版领域字段，不通过通用扩展 map 夹带。
- 所有集合响应有 `limit`、不透明 `cursor` 和 `next_cursor`；游标不编码可猜解的私密正文。

### 2.2 敏感性与来源

```text
Sensitivity = public | derived-restricted | private | credential
SourceTrust = user_explicit | host_verified | external_untrusted | inferred | unknown
Lane = public | private | projection
```

- `credential` 不出现在模型、普通 UI、公共 IPC 或业务正文字段中。
- 派生内容默认继承来源中最严格的敏感级别，并保存全部必要来源谱系。
- `lane` 由认证入口和部署通道绑定；请求体里的自报 lane 只能用于一致性检查，不能提权。
- public safe schema 使用独立类型，不通过“把 private 对象序列化后删几个字段”生成。

### 2.3 通用请求上下文

```text
RequestContext
  protocol_version: ProtocolVersion
  request_id: string
  actor: VerifiedActor             # 由服务端从 OS/设备会话得到，不信任自报
  lane: Lane                       # 与通道绑定值一致
  deadline_at: Instant
  trace_id: string                 # 仅关联，不含内容
  idempotency_key?: string
```

`VerifiedActor` 至少区分本机用户、已配对设备、control-plane、private-broker、public-runner 和 private-runner。账户主体另由 `AccountConnection.subject_ref` 表示，不能与 actor 混用。

跨 IPC 的请求还必须受方法级大小、字段数、数组长度、附件字节和调用频率限制。deadline 只停止本地等待；已经超过的模型请求或外部效果仍需按各自恢复契约处理。

### 2.4 响应与错误

```text
Success<T> = { ok: true, request_id, data: T }
Failure = {
  ok: false,
  request_id,
  error: {
    code: ErrorCode,
    safe_message_key: string,
    retry_class: RetryClass,
    private_detail_ref?: DataRef,
    retry_after_at?: Instant
  }
}
```

- 公共响应不返回 stack、cause、HTTP body、完整 URL、正文、附件名或真实账户标识。
- `private_detail_ref` 只在 private 通道出现，仍需按用途解引用；它不是公共错误详情下载地址。
- 客户端根据稳定 `code` 与 `retry_class` 决策，不解析自然语言错误。
- `not_found` 可在公共面用于隐藏私密对象是否存在；private 工作台可使用更具体的拒绝原因。

### 2.5 revision 与幂等

- 所有可变领域对象带单调递增的整数 `revision`；更新必须携带 `expected_revision`。
- 不匹配返回 `revision_conflict`，不采用最后写者覆盖。后台候选合并在独立事务中重读，不覆盖用户已编辑字段。
- 同一入口、actor、lane 和幂等键下，执行输入完全相同返回首次受理关联；输入不同返回 `request_id_conflict`。
- 公共去重记录不得保存私密正文裸 hash。private 请求的指纹与正文摘要在 private zone 保存。
- revision 防并发覆盖，不等于批准；批准另绑定规范化载荷摘要、账户、同意与期限。
- `generation` 标识逻辑对象的生命周期代次，初始为 1；普通修改只递增 revision。遗忘、撤销后重接或其他需要永久阻止旧写者复活的操作由宿主递增 generation，旧后台候选必须同时匹配 revision 与 generation。

### 2.6 协议与持久化版本

```text
ProtocolVersion = { major: integer, minor: integer }
```

- 初始设计目标为 `1.0`，尚未发布；首个实现可在此之前调整，但没有真实数据兼容承诺。
- minor 只增加可选字段、安全枚举的新值处理规则或新方法；旧客户端必须拒绝不认识的必填语义。
- major 用于删除字段、改变字段含义、状态转移或安全边界。跨 major 需要显式适配，不静默降级。
- IPC 协议、private DB、对象存储、Pi session 和规范摘要各自有独立版本；不能用一个数字代替全部兼容关系。
- 持久化迁移先备份、验证当前版本和访问边界；普通查询不触发真实数据迁移。

### 2.7 用途、范围、目的地与安全引用

```text
Purpose = authentication | source_read | capture | triage | semantic_summary | commitment_tracking
        | context_use | context_retain | projection | action_prepare
        | business_disclosure | external_write | reconcile | notification | diagnostics
```

`Scope` 是按 connector/use case 定义的判别联合，至少能表达账户、已登记来源/文件夹/课程/会话、时间范围、对象集合和条数上限；不使用任意 URL、任意路径或自由文本代替结构化范围。scope 只说明适用边界，不降低敏感性，也不自动包含新账户、新文件夹或未来对象。

`Sink` 同样是带稳定配置 id/安全引用的判别联合，区分 `local_deterministic`、`local_model`、`public_provider`、`business_target`、`workbench` 和 `notification`。任一目的地变化都需要对应许可；模型目的地、业务目的地和通知目的地互不继承。

`SafeRef` 只含随机 `ref_id`、允许的对象 `kind` 和可选 `expires_at`。其服务端映射留在相应安全区，公共接收者不能用它解引用正文或遍历对象；低熵正文裸 hash 不能作为 SafeRef。

## 3. 来源、引用与受理

### 3.1 SourceRef、ObjectRef 与 DataRef

`SourceRef` 说明事实来自哪里：

```text
SourceRef
  source_id: string
  source_kind: local_input | email | document | course | message | social | user_confirmed | system | model_inferred
  account_id?: string
  inbox_item_id?: string
  object_revision?: integer
  observed_at: Instant
  source_trust: SourceTrust
```

`ObjectRef` 是仅在 private 持久状态中使用的稳定对象外键：

```text
ObjectRef
  object_id: string
  owner: private-broker
  object_kind: string
  generation: integer
  object_revision: integer
  sensitivity: public | derived-restricted | private | credential
```

ObjectRef 不含持有者或访问许可，不能传入 public 会话，也不能单独解引用。长期实体保存 ObjectRef，因此重启、短期句柄过期和访问者变化不会改变对象身份；实际读取仍由 broker 按当前 actor、用途和同意决定。

`DataRef` 是针对一次受控访问签发的短期句柄：

```text
DataRef
  ref_id: string
  object: ObjectRef
  holder: VerifiedActorRef
  account_id?: string
  scope: Scope
  sensitivity: public | derived-restricted | private | credential
  allowed_purposes: Purpose[]
  source_refs: SourceRef[]
  source_revision: integer
  generation: integer
  expires_at: Instant
```

每次解引用由 broker 重新核对 object 当前身份、actor、holder、账户、scope、purpose、来源 revision、generation、同意与期限。复制、转发或持久化 DataRef 不扩大权限。默认有效期为 15 分钟；具体对象可更短，不能由客户端延长。过期后由 broker 从持久 ObjectRef 重新检查并签发新句柄，旧 DataRef 不能复活。

首版不提供 public `resolve(ref) -> bytes/text`。private semantic view 也只返回当前本地语义所需字段，不能用作通用导出。

### 3.2 RequestRecord

受理记录只关联工作，不代表外部业务结果：

```text
RequestRecord
  request_id: string
  origin: workbench | paired_device | feishu | scheduler | recovery | public_client
  lane: Lane
  actor: VerifiedActorRef
  purpose: Purpose
  state: accepted | queued | running | settled | failed | cancelled | interrupted | needs_review
  correlation_refs: SafeRef[]
  created_at / updated_at: Instant
  error_code?: ErrorCode
```

- private RequestRecord 的完整来源和输入引用留在 broker；control-plane 只有安全关联。
- `settled` 表示当前 runner 不再自动工作，不表示事务完成或行动成功。
- runner 启动前崩溃、工具效果不明或恢复信息不足时进入 `interrupted/needs_review`，不自动重放原 prompt。
- `cancelled` 只表示本地请求停止；若关联行动结果不明，行动仍为 `unknown`。

### 3.3 RunRecord

```text
RunRecord
  run_id: string
  request_id: string
  runner_kind: public-pi | private-pi | projection-pi | deterministic
  session_ref?: string
  profile_id: string
  state: queued | active | settled | failed | cancelled | interrupted | needs_review
  active_input_mode?: steer | follow_up
  started_at / settled_at?: Instant
  model_config_id?: string
  usage?: SafeUsage
  error_code?: ErrorCode
```

一个 Pi session 同时最多一个 `active` run。`agent_end` 不直接置 `settled`；只有 `agent_settled` 或明确的失败/取消终止处理才更新对应状态。RunRecord 不保存 private prompt/response 文本。

run 不另设 `unknown` 状态。工具效果或恢复事实不明时，RequestRecord/RunRecord 使用 `needs_review + interrupted_needs_review`；若关联外部写行动，则 ActionPlan/ActionReceipt 独立使用 `unknown` 并只允许 reconcile，二者不能互相覆盖。

## 4. 收集箱与事务

### 4.1 InboxItem

```text
InboxItem
  inbox_item_id: string
  revision: integer
  generation: integer
  account_id?: string
  source: SourceRef
  content_ref: ObjectRef
  content_revision: integer
  sensitivity: private | public | derived-restricted
  source_trust: SourceTrust
  purposes: Purpose[]
  state: received | triaging | needs_review | accepted | converted | deferred | dismissed | failed | archived
  linked_commitment_ids: string[]
  parse_error_code?: ErrorCode
  received_at / updated_at: Instant
```

允许的主要转移：

```text
received → triaging → needs_review → accepted → converted
                   ├→ deferred → triaging
                   ├→ dismissed
                   └→ failed → triaging（仅重新受理只读解析）
accepted / converted / dismissed → archived
```

规则：

- `accepted` 只允许后续领域处理，不确认事实、不授予外部写。
- 外部对象按 `account_id + source_id + content_revision` 幂等更新；新内容版本不得复制出平行事务。
- `failed` 保留安全错误码；重新解析不能改变 lane 或扩大用途。
- `archived` 是视图与保留状态，不等于删除原对象或来源邮件。

### 4.2 Commitment

```text
Commitment
  commitment_id: string
  revision: integer
  generation: integer
  title_ref: ObjectRef
  kind: obligation | coursework | project | waiting_for | personal
  state: candidate | confirmed | active | waiting | completed | cancelled | dismissed
  account_ids: string[]
  source_refs: SourceRef[]
  project_or_course_ref?: ObjectRef
  due_at?: Instant
  due_timezone?: string
  due_confirmation: unconfirmed | confirmed | not_applicable
  next_action_ref?: ObjectRef
  waiting_for_ref?: ObjectRef        # waiting 时必填
  follow_up_at?: Instant
  completion_evidence?: CompletionEvidence
  linked_inbox_item_ids: string[]
  field_origins: FieldOriginMap
  created_at / updated_at: Instant
```

主要转移：

```text
candidate → confirmed → active ⇄ waiting
candidate → dismissed
confirmed / active / waiting → cancelled
active / waiting → completed（需要 CompletionEvidence）
```

- 本地用户明确录入可经确认步骤直接成为 `confirmed`；外部提取先为 `candidate`。
- `confirmed` 到 `active` 需要下一动作或明确开始；`waiting` 必须有等待对象。
- `CompletionEvidence` 只能是用户明确确认或经核验的业务回执，附来源、时间和 revision。
- 模型摘要、来源消失、邮件归档、上传成功或按钮点击不能单独完成事务。
- 如需重开，首版由用户在原对象上显式创建新 revision 并记录原因；后台自动化不得自动重开。

### 4.3 后台合并规则

每次候选合并比较来源 revision、对象 revision、generation 和字段来源：

1. 用户已确认/手改字段优先于外部推断。
2. 旧来源版本不能覆盖新版本。
3. 纠正或遗忘后的旧 generation 候选只能返回冲突，不能复活对象。
4. 合并产生审计事实，但不复制正文到公共活动记录。
5. 无法确定性合并时进入 `needs_review`，不交给云模型裁决。

## 5. 个人上下文与遗忘

### 5.1 PersonalFact

```text
PersonalFact
  fact_id: string
  revision: integer
  generation: integer
  kind: identity_alias | course | project | contact | preference | availability
  value_ref: ObjectRef
  explicitness: explicit | inferred
  state: candidate | confirmed | rejected | suppressed | expired
  sensitivity: private | public | derived-restricted
  source_trust: SourceTrust
  account_id?: string
  scope: Scope
  allowed_purposes: Purpose[]
  source_refs: SourceRef[]
  observed_at: Instant
  confirmed_at?: Instant
  expires_at?: Instant
```

- 显式事实由用户在私密端确认；模型只能创建 `candidate + inferred`。
- `rejected` 表示候选不被接受；`suppressed` 表示停止使用和学习，但可能仍有待删除副本。
- `expires_at` 到期后按 `expired` 读取。手机记忆详情隐藏原值，搜索即使尚未重建也排除这条记录。已解锁的本机工作台可查看仍保留的副本。
- 主动提案的初次调研与修改意见后的再调研，通过宿主给工具传入用途，只检索已确认、仍有效、允许 `context_use` 且未被墓碑抑制的事实。用户主动搜索时仍可查看待确认事实。
- 高敏健康、财务、身份号码和亲密关系不进入首版长期偏好类型。

### 5.2 FactUseRecord

记录 `fact_id + fact_revision + purpose + run/request/action id + used_at + decision`。只保存必要关联，不复制事实正文；公共活动只显示安全类别。

### 5.3 SuppressionTombstone 与遗忘

```text
SuppressionTombstone
  tombstone_id: string
  target_kind: fact | inbox_item | commitment | source | account
  target_id: string
  target_generation: integer
  minimum_source_revision: integer
  consent_version: integer
  mode: stop_use | delete_local | revoke_connection
  created_at: Instant
```

遗忘顺序固定为：写 tombstone/停止使用 → 阻止召回和新候选 → 使句柄与批准失效 → 删除可管理对象/索引/缓存 → 报告残留。远端删除是另一个 ActionPlan，不由本地遗忘隐式触发。

后台写回必须核对 tombstone、generation、来源 revision 和 consent version。审计轮转不得删除仍承担抑制作用的 tombstone。

## 6. 账户、同意、设备与自动化

### 6.1 AccountConnection

```text
AccountConnection
  account_id: string
  revision: integer
  generation: integer
  service: email | course | message | social
  connector_id: string
  subject_ref: ObjectRef               # 已核验稳定主体，仅 private 可见
  subject_fingerprint_ref: ObjectRef   # 受保护比较值，不是公共脱敏 hash
  state: unconnected | authenticating | verified | active | paused | expired | revoked
  scopes: Scope[]
  consent_version: integer
  last_verified_at?: Instant
  health: healthy | degraded | needs_reauth | unknown
```

状态行为：

- `verified → active` 需要用户确认声明的读取范围与用途；已登录页面不等于 verified。
- `active ⇄ paused`；`active/paused → expired → authenticating`；任何接入状态可进入 `revoked`。paused 就是账户级冻结写/读取的产品状态，resume 只接受本机已解锁工作台的已认证 actor。
- paused、expired、revoked 立即拒绝新读取、语义解引用和派发。
- subject 漂移生成安全异常并使旧句柄、批准与自动化 occurrence 失效，不能仅更新显示名继续执行。
- revoke 不撤回远端已经产生的效果，也不自动删除远端数据。

### 6.2 ConsentGrant

```text
ConsentGrant
  consent_id: string
  revision: integer                 # 单个 grant 的版本
  account_id?: string
  kind: read | task_use | retain | projection | disclose | external_write | notification
  purpose: Purpose
  scope: Scope
  allowed_sinks: Sink[]
  source_refs: SourceRef[]
  state: active | paused | expired | revoked | superseded
  starts_at / expires_at: Instant
  retention_policy: RetentionPolicy
```

- 读取、任务内使用、长期保存、投影、业务披露、外部写和通知是不同许可。
- `external_write` 只表示某动作族可被准备，首版不能代替一次最终载荷批准，也不形成自动写权限。
- 任何修改生成新 revision，旧 revision 进入 `superseded/expired/revoked`；原批准仍按旧版本校验失败。
- `Sink` 区分本地语义、指定 public provider、指定业务接收方、指定通知渠道和私密工作台，不能互相推导。

`consent_version` 是 broker 为某一账户/scope 的相关 grant 集合维护的单调递增聚合版本，账户级当前值存于 `AccountConnection`；它不等于某个 grant 的 revision。读取、任务使用、保留、投影、披露或外部写相关 grant 变化时递增，ActionPlan 与 Approval 必须记录同一版本。通知接收偏好由 Delivery 独立校验，不改变行动 `consent_version`。跨账户行动同时固定并复查源使用许可与目标披露许可。

### 6.3 DeviceRegistration

```text
DeviceRegistration
  device_id: string
  revision: integer
  state: pairing | active | frozen | revoked
  label: string                        # 用户可辨识的合成/设备标签，不含账户名
  credential_ref?: ObjectRef           # credential，仅设备/broker 认证使用
  node_id?: string                     # 配对时固定的设备节点标识
  paired_by: local_workbench
  paired_at: Instant
  last_verified_at?: Instant
  frozen_at?: Instant
  revoked_at?: Instant
  created_at / updated_at: Instant
```

`pairing` 只是本机发起配对后的占位设备，没有凭据、不能查看私密预览、不能批准或派发；`complete_pairing` 校验配对码后写入 `credential_ref` 与 `node_id` 并转为 `active`。允许的转移固定为 `pairing → active | revoked`、`active → frozen | revoked`、`frozen → active | revoked`，`revoked` 为终态。状态转移由 `expectRevision` 护栏保护，冻结/吊销分别写入 `frozen_at`/`revoked_at`。

冻结/吊销使未用挑战、批准和设备会话失效。已配对手机不能配对新设备；设备解冻、新设备配对、账户 resume、降敏和扩权只在本机已解锁工作台执行。飞书连接器不提供设备或账户管理入口；已配对手机可在 Pi 工作台批准普通 private 行动，但不能调用上述增权管理。

GATE-03 的 Tailscale 模式复用设备凭据对象，新增 `tailscale-node-v1` 公开结构，绑定稳定节点 ID、所属账户 ID 和固定 HTTPS origin。只有本机解锁后可消费配对票据完成登记。接入端从实际连接解析节点和账户，通过内部参数传到 HTTP 处理器。Tailscale 模式的 `POST /mobile/tailscale/session` 不读取客户端身份字段，只签发常规短期会话。批准挑战响应增加仅对该会话有效的 `confirmation`，批准请求提交该值、挑战 ID 和展示的计划版本。域服务继续检查设备凭据引用、账户、摘要、期限、版本和挑战消费。已存在的 Passkey 请求和存储结构保持兼容。参见 [设计](MOBILE_AND_SELF_IMPROVEMENT.md#trusted-phone-design)。

#### 6.3.1 DevicePairing 与 ApprovalChallenge（R4-b 合成）

```text
DevicePairing
  pairing_id: string
  revision: integer
  device_id: string
  code_digest_ref: ObjectRef           # 只存一次性配对码摘要
  code_expires_at: Instant
  attempts / max_attempts: integer
  state: issued | consumed | exhausted
  consumed_at?: Instant
  created_at / updated_at: Instant

ApprovalChallenge
  challenge_id: string
  revision: integer
  device_id: string
  plan_id: string
  plan_revision: integer
  account_subject_ref: ObjectRef
  payload_digest_ref: ObjectRef
  nonce_ref: ObjectRef
  challenge_digest_ref: ObjectRef      # 设备签名的目标文本摘要
  state: issued | consumed | invalidated | expired
  issued_at / expires_at: Instant
  consumed_at / invalidated_at?: Instant
  assertion_id?: string                # 区分同一签名重放与另一签名复用
```

- 配对码明文只在本地 `begin_pairing` 响应中出现一次，期限 2 分钟、最多 5 次尝试；摘要绑定 `pairing_id`，比较使用恒定时间，错误次数耗尽后票据为 `exhausted`，不因再次输入正确码恢复。
- 挑战摘要固定绑定协议版本、设备、计划、计划 revision、账户主体引用（id/generation/revision）、载荷摘要、nonce、挑战期限与来源。账户、收件人、正文、附件、公开范围或计划 revision 任一漂移都使旧签名不再匹配。
- 同一设备同一计划同时只允许一个 `issued` 挑战；再次申请把旧挑战置为 `invalidated`，`freeze/revoke` 同样批量失效该设备的 `issued` 挑战。
- 消费挑战与签发批准在同一 private DB 事务内完成：校验挑战状态、计划 revision、重算摘要、凭据 `device_id`、来源、节点与用户验证后，才调用批准签发并写入 `consumed + assertion_id`。任一步失败则批准与挑战状态都不落盘。
- 已消费挑战以相同 `assertion_id` 重试返回 `assertion_replayed`，不同签名返回 `challenge_consumed`；不存在“换一个签名就重新批准”的路径。
- 配对码、nonce 明文、签名原文和挑战摘要都不进入日志、通知或公共活动记录；活动只记录 `device.challenge_issued/approved/challenge_invalidated` 等安全事件与 revision。

### 6.4 AutomationPolicy、Occurrence 与 Suggestion

```text
AutomationPolicy
  policy_id: string
  revision: integer
  template_id: string
  state: enabled | paused | disabled
  account_scopes: AccountScope[]
  purpose: Purpose
  schedule: ScheduleSpec
  quiet_hours: QuietHours
  daily_budget: Budget
  notification_recipients: RecipientRef[]
  retention_policy: RetentionPolicy
  invalidation_rules: InvalidationRule[]
```

Occurrence 以 `policy_id + scheduled_for` 生成确定性 id，状态为 `scheduled | queued | running | completed | skipped | failed | invalidated`。只生成只读观察或建议，不直接执行外部写。

```text
Suggestion
  suggestion_id: string
  revision: integer
  occurrence_id: string
  state: proposed | accepted | snoozed | dismissed | expired
  evidence_refs: SafeRef[]
  valid_until: Instant
  dedupe_key_ref: ObjectRef
```

接受建议只创建正常受理请求；未送达、未点击和进程停机不改变为用户拒绝。

#### 6.4.1 R10 切片 1–2 已实现子集（合成，L0）

上列 `AutomationPolicy`/Occurrence/Suggestion 是目标契约；首切片实际落地的是更窄的合成子集：

```text
AutomationPolicy（R4-a 形状 + R10 切片 6 的 schedule）
  policy_id, revision, template_id, state, account_ids, schedule?, created_at, updated_at
  schedule = cadence_ms, lookahead_ms, waiting_follow_up_ms, misfire_grace_ms,
             daily_suggestion_budget, quiet_hours? { start_minute, end_minute, time_zone },
             notification? { mode: immediate | digest | off, time_zone? }

AutomationOccurrence
  occurrence_id, policy_id, occurrence_start, status, suggestion_count, created_at
  status = produced | quiet | budget | misfire | capacity
  UNIQUE(policy_id, occurrence_start)

Suggestion
  suggestion_id, revision, policy_id, kind, subject_kind, subject_id,
  subject_revision, dedupe_key, status, snooze_until?, proposed_at, updated_at
  kind = deadline_due | waiting_followup | action_attention | inbox_review | account_health
  subject_kind = commitment | inbox_item | action_plan | account
  status = proposed | snoozed | dismissed | accepted | expired
  dedupe_key = kind:subject_kind:subject_id:subject_revision
```

- 调度配置先取宿主为该模板注入的 profile；策略显式配置 `schedule` 时全量覆盖（省略 `quiet_hours` 即无静默），未配置则回退宿主值。未登记 `template_id` 的启用策略只计数 `unsupported`。
- Occurrence 以策略创建时间为锚点，按周期只取最近有界窗口；超过“周期 + 宽限”的窗口记为 `misfire`，不回溯补跑。
- 每日预算按“产生了建议的 occurrence 数 / UTC 日”计；容量满时 occurrence 记 `capacity`，不删除既有建议。建议去重按对象 revision，同一版本被忽略后不再提出，稍后到期则原地重开同一建议。
- 建议只保存类型、对象引用、revision 与去重键，不复制标题、正文、账户或收件人；读取仍需已解锁本机 actor。本机工作台快照只展示建议类型/状态/对象引用/时间与 `suggestions_open` 计数，不复制被引用对象的文本。
- 工作台提供会话绑定的建议操作 API（`snoozeSuggestion` / `dismissSuggestion` / `acceptSuggestion`）与表单提交入口 `submitSuggestionAction`：先校验解锁与 actor 绑定，再做常量时间 CSRF 令牌比较，随后复用调度器状态机。表单只渲染在已解锁页面，含建议引用、revision、动作与每会话令牌；不渲染标题/正文。CSP 仅允许同源表单提交，宿主必须只接受同源 POST。
- 建议通知使用独立模板 `suggestion_ready`：`suggestion_ref`、`suggestion_kind`、`open_count` 三项写入 Delivery 与 NotificationOutbox；同一建议同一 revision 只提醒一次，snooze 重开后 revision 增加才再次提醒，dismiss 不再提醒。
- `expired` 是另一种终态：tick 在生成前按“对象当前是否仍值得关注（高上限候选集）或超过保留期”标记过期，不计入待处理、不通知、不创建受理；终态不会被过期扫描改写。
- 接受建议（`accepted` 为终态）先经 `InboxService.captureSystem` 创建 `source_kind=system`、`source_trust=host_verified` 的普通收集项，再把建议标为 accepted；`request_id` 由建议 id 确定性派生，重复接受返回同一收集项。接受不授予外部写权限，关联对象不可用时失败关闭。过期状态与真实推送尚未实现。
- `DOMAIN_DB_SCHEMA_VERSION = 12`，新增 `automation_occurrences` 与 `suggestions` 两张表；容量上限为 `maxAutomationOccurrences = 10_000`、`maxSuggestions = 2_000`。

## 7. 投影契约

### 7.1 ProjectionGrant

#### 7.1.1 持久化补充（R2 补齐，已实现）

- `projection_grants` 表保存 grant 与准备时来源快照；正文/摘要仍是私有对象库中的受限对象，不复制到 grant 行。
- 重启后按需加载：重新解析 canonical 正文并要求逐字节一致；approve/consume/revoke/expired 均以 revision 乐观锁写回。
- 容量上限 `maxProjectionGrants`（默认 500）；超限整笔回滚。过期目前只在使用时惰性写入，没有后台清理。

```text
ProjectionGrant
  projection_id: string
  revision: integer
  source_refs: ObjectRef[]
  field_policy: FieldProjection[]
  projected_payload_ref: ObjectRef
  canonicalization_version: string
  payload_digest_ref: ObjectRef
  purpose: Purpose
  target_provider_id: string
  target_session_id?: string        # consumed 前必填，必须是新 public session
  approved_by?: VerifiedActorRef    # approved/consumed 时必填
  state: prepared | approved | consumed | expired | revoked
  expires_at: Instant
```

流程固定为：broker 生成确定性投影和 prepared grant → 私密端显示完整将发送内容 → 用户批准当前 revision 并写入 approved_by → 新建 public session 并写入 target_session_id → consumed 前复核并消费一次。prepared 时尚无批准者或目标 session，二者按上述阶段条件必填。任何来源、字段、目的地或用途变化都生成新 revision。

投影输出标 `derived-restricted`；public 返回内容仍标 `external_untrusted`，回到 private 后只能作为候选，不能修改同意、账户或已确认事实。projection session 不接收 private 历史、附件、工具结果、私有 IPC 或通用 DataRef 解引用工具。

## 8. 外部写行动契约

### 8.1 类型化载荷

首版动作使用判别联合，每个动作有独立 schema：

```text
email.send | email.reply | email.reply_all | email.forward
assignment.upload | assignment.submit | assignment.resubmit
social.comment | social.react | social.unreact
message.send | message.reply
```

云草稿 create/update/delete 和远端删除在对应阶段单独新增，不通过通用 `action(type, payload)` 提前开放。

所有载荷至少解析为：真实账户、目标对象、公开范围、最终正文/目标状态、附件描述和前置条件。具体动作另加强约束：

- reply、reply_all、forward 不共用披露范围；
- assignment.upload 与 submit/resubmit 是不同计划；
- react/unreact 设置明确目标状态，不发送盲 toggle；
- 附件描述绑定实际字节长度、内容摘要版本与字节摘要，路径和 MIME 声明不够。

### 8.2 ActionPlan

```text
ActionPlan
  plan_id: string
  revision: integer
  operation_id: string
  action_type: ActionType
  account_id: string
  account_subject_ref: ObjectRef
  target: TypedTarget
  visibility: private | restricted | public
  payload_ref: ObjectRef
  canonicalization_version: string
  payload_digest_ref: ObjectRef
  attachments: ApprovedAttachment[]
  object_version: string
  preconditions: Precondition[]
  policy_version: integer
  consent_version: integer
  execution_state: prepared | awaiting_approval | approved | dispatch_intent | dispatched | succeeded | failed | unknown | cancelled | expired
  not_before: Instant
  expires_at: Instant
  approval_nonce_ref: ObjectRef
  approval_id?: string
  commitment_id?: string
  commitment_revision?: integer
  created_at / updated_at: Instant
```

`payload_ref` 指向唯一的规范化载荷文本（邮件为 `email.send.v1`，互动为 `social.react.v1`）；预览与派发都从该对象读取，派发前重算摘要并重建计划字段比对，避免维护第二份正文。

`policy_version` 指宿主外部写安全策略的版本，不是 `AutomationPolicy.revision`；后者只负责只读观察与建议。`consent_version` 使用第 6.2 节的相关 grant 聚合版本。

`cancelled/expired` 只允许在 `dispatch_intent` 前进入；一旦意图已提交，用户停止只能阻止尚未开始的本地工作或将状态置为需核对，不能把计划标成“未执行”。

主要状态转移：

```text
prepared → awaiting_approval → approved → dispatch_intent → dispatched
prepared / awaiting_approval / approved → cancelled | expired
                                                    dispatch_intent → unknown
                                                    dispatched → succeeded | failed | unknown
unknown → succeeded | failed | unknown（仅 reconcile 后更新事实）
```

`failed` 仅在可信证据明确表明目标效果未产生时使用；超时、EOF、回执丢失、非预期页面和暂时查不到均为 `unknown`。同一 `operation_id` 首版至多一个派发意图和一次 connector 派发尝试；重新准备使用新 plan/operation，不复用旧批准。

### 8.3 Approval

```text
Approval
  approval_id: string
  plan_id: string
  plan_revision: integer
  account_subject_ref: ObjectRef
  canonicalization_version: string
  payload_digest_ref: ObjectRef
  policy_version: integer
  consent_version: integer
  approver: VerifiedActorRef
  device_id?: string
  user_verification_ref: ObjectRef
  challenge_binding_ref: ObjectRef
  nonce_ref: ObjectRef
  state: issued | consumed | invalidated | expired
  issued_at / expires_at: Instant
  consumed_at?: Instant
```

- 批准只在私密工作台或已配对设备签发；模型、飞书按钮、来源文本和 connector 不能创建。
- 设备批准时 Approval 记录 `device_id` 且 approver 为同一设备的 actor；派发只接受该设备 actor，并在派发前置检查与 intent 持久化事务内各复查一次设备为 active 且凭据存在。冻结/吊销后旧批准不能派发，connector 调用为 0。
- WebAuthn challenge 绑定 plan id/revision、账户主体、载荷摘要、期限和 nonce。
- 批准后任何账户、目标、正文、附件、公开范围、对象版本、同意或前置条件变化都使批准 invalidated。
- 消费批准与 `dispatch_intent` 持久化在同一 private DB 事务完成；事务失败 connector 调用为 0。
- 首版一个计划只有一条批准记录；批准过期后重新批准原地续签，nonce 与 challenge 绑定重新计算。
- approval、nonce 和 operation grant 均不可复制给重试、子任务、兄弟工具或其他设备。

### 8.4 DispatchIntent

```text
DispatchIntent
  intent_id: string
  operation_id: string
  plan_id: string
  plan_revision: integer
  approval_id: string
  payload_digest_ref: ObjectRef
  account_id: string
  object_version: string
  recorded_at: Instant
```

记录必须先于外部调用持久化。服务支持官方幂等键时可把 `operation_id` 映射为该键，但本地记录不创造远端 exactly-once。

恢复时，intent 已提交而缺少可信回执一律保守为 `unknown`，先查对象和回执；不能因为本地日志没有“调用完成”就再次发送。

### 8.5 ActionReceipt 与核验

```text
ActionReceipt
  receipt_id: string
  plan_id: string
  operation_id: string
  execution_state: dispatched | succeeded | failed | unknown
  execution_code: string
  remote_receipt_ref?: ObjectRef
  executed_at?: Instant
  verification: pending | verified | unverified | inconclusive | mismatch
  verification_method?: api_query | object_version | user_confirmed | none
  verified_object_version?: string
  last_observed_at?: Instant
  reconcile_attempts: integer
  next_reconcile_at?: Instant
  revision: integer
```

- `succeeded` 只表示 connector 报告执行成功；业务成功需 `verification=verified`。
- 服务无法可靠核验时允许 `succeeded + unverified`，界面显示“已操作，未核验”。
- `mismatch` 表示观察到的目标状态与计划不一致；不能通过再次执行自动“修复”。
- reconcile 只调用声明为只读的查询/观察接口，采用有界退避；未知期间不得换执行通道。
- 业务回执与 Delivery 分开存储；通知重发不修改 operation 或调用业务 connector。

E1-d-10 把邮件派发结果分类提取为 `domain/dispatchOutcome.ts` 的纯函数：accepted 映射为 `succeeded`（`verified`→`ok`、`mismatch`→`verification_mismatch`、其余→`verification_unavailable`，非 `verified` 安排复查），rejected 映射为 `failed` 并保留连接器稳定错误码，unknown 映射为 `unknown + inconclusive` 并安排复查。只有 accepted 读取远程核验结果；unknown 不记录 `executed_at`。纯函数不调用连接器、不读写存储、不改变“unknown 只查询不重发”；课程派发仍各自分类（社交已由 E1-d-13 接入同一分类规则，课程上传已由 E1-d-17 提取自身分类）。

E1-d-13 把社交互动派发结果分类提取为 `domain/socialDispatchOutcome.ts` 的纯函数 `classifySocialDispatchResult`：accepted 映射为 `succeeded`，核验状态与错误码取自核验结果，观察状态取核验值，远端版本优先取核验值并回退到发送回执，缺核验时落 `unverified + verification_unavailable`；rejected 映射为 `failed + pending` 并保留连接器稳定错误码；unknown 映射为 `unknown + inconclusive` 并保留错误码，不写观察状态或远端版本。rejected/unknown 不读取核验结果；纯函数不调用连接器、不读写存储、不改变“unknown 只查询不重发”，社交通知参数、批准模型与 `dispatching` 记录均未改变。

### 8.6 执行前原子检查

在账户 dispatch lock 内、同一 DB 事务中完成：

1. plan/approval revision、载荷摘要和 canonicalization version 一致；
2. 当前账户 subject、对象版本、同意、策略、设备和期限仍有效；
3. approval/nonce 未消费，operation 未存在派发意图；
4. 写入 DispatchIntent、消费 approval、更新行动状态与必要审计。

事务提交后才允许 connector 调用。DB 事务内不等待网络、用户或模型；账户锁只防本地并发，不能证明远端未执行。

E1-d-9 把邮件派发中的批准状态、计划绑定（revision/canonicalization/policy/consent/subject/digest ref）、批准人、期限、nonce 与摘要内容比较提取为 `domain/approvalBinding.ts` 的纯函数。调用顺序与稳定错误码/消息保持不变；纯函数不读取存储、不消费 nonce、不写状态，设备可派发性与账户/前提/载荷检查仍留在事务内。社交与课程批准没有切换到该模块，仍按各自简化模型检查。

E1-d-12 把“事务提交后、connector 调用前”的意图回读检查提取为 `domain/dispatchIntent.ts` 的纯函数 `assertIntentRecordedBeforeCall(plan, intent)`：要求 `plan.execution_state = dispatch_intent`，且意图的 `plan_id`、`operation_id`、`account_id`、`object_version` 与计划一致，`plan.revision = intent.plan_revision + 1`，载荷摘要 ref 的 id 与 revision 相等；不一致抛 `precondition_failed`，connector 调用 0 次。检查只比较刚提交的两份快照，不读存储、不消费 approval、不重试、不改变错误码；失败时保留已提交意图交由既有 unknown/核对路径处理，仍禁止自动重发。社交仍用自身 `dispatching` 记录表达同一语义。

E1-d-15 把社交派发中的批准绑定检查提取为 `domain/socialApproval.ts` 的纯函数 `assertSocialApprovalBinding(plan)`，顺序与既有实现一致：终态计划抛 `action_already_dispatched`；未处于 `approved` 或缺少批准记录抛 `precondition_failed`；批准 revision 不是计划前一版或批准摘要不等于计划摘要抛 `stale_approval`。纯函数不读存储、不消费批准、不写状态；期限检查、账户可用性、连接器匹配与当前摘要重算仍留在事务内，`local_user` 简化批准模型未改变。

E1-d-16 把社交派发“事务提交后、connector 调用前”的意图回读检查提取为 `domain/socialDispatchIntent.ts` 的纯函数 `assertSocialIntentRecordedBeforeCall(plan, dispatch)`：要求计划处于 `approved`、派发记录处于 `dispatching`，`plan_id`、`revision`、`operation_id`、`account_id`、载荷摘要以及目标对象 kind/id/version 与反应/目标状态快照一致；不一致抛 `precondition_failed`，connector 调用 0 次。检查只比较刚提交的两份快照，不读存储、不消费批准、不重试、不改变错误码；失败时保留已提交的 `dispatching` 记录，交由既有 `dispatching → unknown → 只读核对` 路径处理，仍禁止自动重发。社交仍使用自身 `dispatching` 记录，未切换到邮件 `DispatchIntent`。

### 8.7 本地邮件草稿与一次派发（R7 切片 1 与 3，已实现）

本地草稿是外部写之前的编辑态，不等于计划或批准：

```text
EmailDraft
  draft_id: DraftId
  revision: integer
  account_id: string
  account_subject_ref: ObjectRef
  target: EmailTarget
  visibility: private | restricted | public
  payload_ref: ObjectRef              # 规范化 email.send.v1 文本，与最终计划同构
  payload_digest: string
  canonicalization_version: "email.send.v1"
  attachments: EmailDraftAttachment[]
  object_version: "email.object.v1"
  consent_version: integer
  preflight: EmailDraftPreflight
  created_at / updated_at: Instant

EmailDraftPreflight
  checked_at: Instant
  checked_revision: integer
  account_state: AccountState
  account_health: AccountHealthState
  connector_id: string
  remote_contacted: false             # schema 强制；本地预检不联系连接器

ActionDraftBinding                    # ActionPlan 仅由草稿生成时存在
  draft_id: DraftId
  draft_revision: integer
  draft_payload_digest: string        # 等于该草稿 revision 的 email.send.v1 摘要
```

- 附件绑定实际字节长度、内容摘要与 `content_ref`；预览重新校验摘要和字节数，任一不一致返回 `payload_digest_mismatch`。
- 修订使用 `expected_revision`；账户固定，主体引用或同意版本变化返回 `account_subject_mismatch`。
- 创建/修订只读写 private DB 与 private object store，不创建 `ActionPlan`、`Approval`、`DispatchIntent`，不调用 connector，不写云草稿。
- 列表摘要不含收件人、主题、正文、附件名或路径；活动记录仅含草稿 id、revision 与计数。
- 当前草稿输入 schema 只接受 `synthetic_*` 账户；真实发信仍需第 8.1–8.6 节的最终预览、批准、派发意图与独立回执流程，并由用户逐次点名载荷。
- `actions.prepareFromDraft(actor, { draft_id, expected_revision, operation_id?, not_before?, expires_in_ms, policy_version? })` 只接受草稿引用；收件人、主题、正文、线程与附件字节全部来自草稿。
- 计划把规范载荷和附件实际字节复制到计划自有私密对象（附件 id 不变），并写入 `draft_binding`；直接准备的计划没有该字段。草稿修订或丢弃不会改写既有计划。
- 同一草稿 revision 最多一条在途计划；`succeeded/unknown` 后必须先修订草稿，`failed/cancelled/expired` 才允许重新生成。同一 `operation_id` 只能返回同一草稿修订的计划，否则 `request_id_conflict`。
- `dispatch` 在保险库、网络与任何写入之前检查 manifest 的 `email.send` 能力；批准后草稿丢失返回 `precondition_failed`，revision/摘要漂移返回 `payload_digest_mismatch`。
- `receipt_query:false` 时不调用查询端口，回执为 `succeeded + unverified`（`verification_unavailable`）。
- 存储：R7 切片 3 将 `DOMAIN_DB_SCHEMA_VERSION` 提升到 **11**，`action_plans` 增加可空列 `draft_id`、`draft_revision`、`draft_payload_digest` 与 `action_plans_draft_idx`；绑定列插入后不可变。

详见 [`docs/R7_LOCAL_DRAFT.md`](R7_LOCAL_DRAFT.md)。

### 8.8 连接器 manifest 与凭据保险库（R8 切片 1，已实现）

manifest 是宿主静态登记的能力上限，不是运行时插件包：

```text
ConnectorManifest
  connector_id: string                 # a-z0-9-
  service: email | course | social | message
  display_name: string
  auth_kind: password | personal_access_token | oauth2 | cookie_session | qr_session
  capabilities: ConnectorCapability[]  # 非空、去重、首段与 service 一致
  allowed_hosts: string[]              # 精确主机名，无通配符/端口/路径
  receipt_query: boolean
  max_read_items?: integer
```

凭据元数据只保存引用，不保存秘密：

```text
CredentialMetadata
  credential_id: CredentialId
  account_id: string
  connector_id: string
  kind: password | personal_access_token | oauth_refresh_token | cookie_session | qr_session
  scopes: string[]
  created_at / updated_at: Instant
  expires_at?: Instant
```

- 秘密只写入宿主 `SecretStore`（Windows 凭据管理器），目标名为
  `credential:<credential_id>`；私有库、日志、活动、通知、错误与返回值均不含秘密。
- `(account_id, connector_id, kind)` 唯一；再次写入为轮换，保留同一 `credential_id`。
- `CredentialVault.use(id, purpose, callback)` 在读取前检查凭据未过期、账户 `active`、
  连接器绑定一致；`purpose=write` 另需 `scopes` 含 `write`。
- 容量上限 `StoreLimits.maxCredentials`（默认 100）；新写入失败会清理新秘密，
  轮换失败不删除旧秘密。

课程只读端口只暴露本人身份、课程、作业与本人提交状态；分页只报告 `has_more`，
不自动跟随。`users/self` 的远端用户 id 保存在账户私密主体对象中，每次读取前核验，
不一致返回 `account_subject_mismatch`。单个作业详情额外返回 `unlock_at`、
`lock_at`、`updated_at` 与 `allowed_extensions`；缺失字段省略，
`allowed_extensions` 恒为数组。这些字段只用于读取和上传/提交前核对，不构成
写许可。

课程文件本地预检（零网络、不落字节）：

```text
CourseFilePreflight
  account_id / remote_course_id / remote_assignment_id
  files[]: name, byte_length, digest_sha256
  total_bytes
  snapshot_digest
  remote_contacted: false
  checked_at
```

- 只读取用户显式点名的普通文件；符号链接、目录、空文件和不可读路径被拒绝。
- 默认上限：10 个文件、单文件 25 MiB、总计 50 MiB；超过即拒绝，不截断。
- 不复制或持久化文件字节，不创建计划/批准，不调用连接器；`remote_contacted`
  固定为 `false`。
- 后续上传必须重新读取同一批文件并比对 `snapshot_digest`；文件变化、顺序变化
  或账户/课程/作业绑定变化都使旧摘要失效。
- 路径不进入结果或安全日志；基本名与摘要只在本机 stdout 显示。

课程上传计划（零远端写）：

```text
CourseUploadPlan
  plan_id / revision
  account_id / remote_course_id / remote_assignment_id
  assignment: name, due_at, unlock_at, lock_at, updated_at,
              submission_types, allowed_extensions, published
  files[]: name, byte_length, digest_sha256
  total_bytes
  snapshot_digest / plan_digest
  state: prepared | approved | discarded
  approval?: approved_by=local_user, approved_at, expires_at,
             plan_revision, plan_digest, snapshot_digest
  created_at / updated_at
```

- 计划只保存基本名、长度、摘要与作业安全字段；不保存路径、文件字节、成绩或描述。
- `plan_digest` 绑定账号、课程、作业名/`updated_at`/时间窗口/提交类型/允许
  扩展名与 `snapshot_digest`；任何一项变化都要求重新预检。
- 批准前重新读取同一批文件与远端作业；摘要漂移返回 `precondition_failed`，
  保持零写入。批准默认 15 分钟有效，不延长远端作业窗口。
- 批准只是本地绑定；上传必须另走派发命令，提交必须另走提交计划/批准与派发。

普通手机对话的 `prepare_private_course_upload` 接受 `{course_id, assignment_id, paths?, attachments?}`。`paths` 指向选定的电脑本地文件，`attachments` 用 `{index, name}` 指向当前请求的普通文件，序号从 1 开始且名称须一致。两类来源合计 1–10 项，沿用课程文件的单文件与总字节额度。分块保存的附件按原顺序逐块计算整份文件的 SHA-256，沿用现有私密原件。账户固定使用已接入的 Canvas 账户。宿主在有效设备的在途请求中复用文件快照和作业校验，并在同一事务保存 `CourseUploadPlan` 及 `mobile_agent_artifacts` 的 `course_upload_plan` 引用。同一请求的相同计划摘要复用已有待处理计划。手机 `course_upload` 摘要仅包含截止时间、文件基本名和字节数，计划修订或丢弃后不再显示旧摘要。后台调研无此工具，原派发能力及现有结构版本均不变。

单文件上传派发（离线核心，零真实上传）：

```text
CourseUploadDispatch
  dispatch_id / revision
  plan_id / plan_revision
  file_index
  file: name, byte_length, digest_sha256
  account_id / remote_course_id / remote_assignment_id
  plan_digest / snapshot_digest
  approval_expires_at
  state: intent_recorded | succeeded | failed | unknown
  remote_file_id?        # 仅平台文件 id
  error_code?
  recorded_at / updated_at / settled_at?
```

- 端口 `CourseUploadConnector.upload()` 返回 `succeeded | failed | unknown`；
  每次只派发一个文件，唯一键 `(plan_id, file_index)`，同计划同文件最多一次。
- 能力门 `course.upload` 先于存储、保险库、网络与文件读取；Canvas manifest
  当前只声明 `course.read`，所以 `upload` 在本地即返回 `forbidden`。
- 写意图前复核计划修订/批准/摘要/账户绑定/本地文件/远端作业/字节；顺序固定为
  先写 `intent_recorded`，再调用连接器，最后结算。
- 超时、抛错、响应异常或远端文件 id 非法记为 `unknown`；`failed` 只用于已证明
  未发送的情形。两者都不在原记录上自动重试，`unknown` 只核对不重发。
- 不保存路径、文件字节、上传 URL、签名参数或响应正文；计划/记录/日志只含
  基本名、长度、SHA-256、安全作业字段与远端文件 id。
- 上传成功不等于已提交作业；提交与重交分别需要独立的计划/批准、`course.submit`
  或 `course.resubmit` 能力与只读回执核验，本切片只完成离线核心。
- 派发容量上限 `StoreLimits.maxCourseUploadDispatches`（默认 200）。

E1-d-17 把上传结果结算映射提取为 `domain/courseUploadOutcome.ts` 的纯函数 `classifyCourseUploadOutcome(outcome)`：`succeeded` 仅在远端文件 id 为 1–256 字符且不含控制字符时落 `succeeded + remote_file_id`，否则落 `unknown + connector_response_invalid`；`failed`/`unknown` 保留既有错误码，非枚举值落 `connector_response_invalid`；未知结果类型同样落 `unknown`。分类不写状态、不重试，`intent_recorded` 写入、提交后调用与结算顺序不变，“失败/未知不自动重发”仍由原服务约束。

课程提交计划（零远端写）：

```text
CourseSubmissionPlan
  plan_id / revision / mode=first_submission | resubmit
  account_id / remote_course_id / remote_assignment_id
  assignment: name, due_at, unlock_at, lock_at, updated_at,
              submission_types, allowed_extensions, published
  baseline: remote_submission_id, workflow_state, attempt?, submitted_at?
  supersedes?            # 仅重交：被替代提交的快照（id/状态/attempt/时间）
  files[]: dispatch_id, remote_file_id, file{name, byte_length, digest_sha256}
  plan_digest
  state: prepared | approved | discarded
  approval?: approved_by=local_user, approved_at, expires_at,
             plan_revision, plan_digest
  created_at / updated_at
```

- 只引用同一账户、课程、作业下 `succeeded` 且带合法 `remote_file_id` 的上传
  派发；重复派发 id、重复远端文件或跨作业引用整体拒绝。
- 首次提交要求当前提交为 `unsubmitted` 且无 `submitted_at`；已有提交必须使用
  重交计划并显式声明被替代提交的 id 与 attempt，两者不共用计划、批准或摘要。
- `plan_digest` 绑定账号、课程、作业安全字段、提交基线、有序文件引用；重交
  还绑定 `supersedes` 并使用 `course.resubmit.v1` 前缀，首次提交保持
  `course.submit.v1`。作业或远端提交状态任一漂移都使批准与派发失败。
- 批准默认 15 分钟有效；丢弃只改本地状态，不联系连接器。
- 容量上限 `StoreLimits.maxCourseSubmissionPlans`（默认 200）。

单次提交派发（离线核心，零真实提交/重交）：

```text
CourseSubmissionDispatch
  dispatch_id / revision
  plan_id / plan_revision / mode
  account_id / remote_course_id / remote_assignment_id
  plan_digest / approval_expires_at
  supersedes?            # 仅重交
  files[]: dispatch_id, remote_file_id, file{...}
  state: intent_recorded | succeeded | failed | unknown
  remote_submission_id? / attempt? / workflow_state? / submitted_at?
  error_code?
  recorded_at / updated_at / settled_at?
```

- 端口 `CourseSubmitConnector.submit()` 携带 `mode` 与可选 `supersedes`，返回
  `succeeded | failed | unknown`；每个计划最多一条派发记录，失败或未知都只能
  新开计划。
- 能力门按 `mode` 选择：首次提交 `course.submit`，重交 `course.resubmit`，
  先于保险库、网络与写入；Canvas manifest 当前只声明 `course.read`，所以两者
  在本地即返回 `forbidden`。
- 顺序固定为“先写 `intent_recorded`，再调用连接器，最后结算”。连接器成功仍
  必须只读回同一远端提交：提交号与 attempt 一致、出现 `submitted_at` 且状态
  非 `unsubmitted`，才记为 `succeeded`；读回失败或字段不一致保持 `unknown`，
  分别记 `verification_unavailable` / `verification_mismatch`，只核对不重发。
  重交额外要求 attempt 严格大于被覆盖 attempt 且 `submitted_at` 发生变化。
- 抛错记 `unknown` / `interrupted_needs_review`；`failed` 只用于已证明调用前
  未发送的情形。
- 不保存本地路径、文件字节、请求/响应正文、令牌或 Cookie；计划/派发/日志只含
  安全作业字段、远端文件 id、远端提交 id/attempt/状态/时间。
- 容量上限 `StoreLimits.maxCourseSubmissionDispatches`（默认 200）；私有库
  schema v10，提交计划/派发表新增 `mode` 与 `supersedes_json`，既有行默认
  `first_submission`。

E1-d-18 把提交/重交结算的两步映射提取为 `domain/courseSubmissionOutcome.ts` 的纯函数。`classifyCourseSubmissionSend(outcome)` 只让“提交号为 1–256 字符且无控制字符、attempt 为 0–1000 整数”的成功响应进入只读核验；其余成功响应落 `unknown + connector_response_invalid`，`failed`/`unknown` 保留既有错误码，非枚举值替换为 `connector_response_invalid`，未知结果类型落 unknown。`classifyCourseSubmissionVerification(send, binding, observation)` 在读回失败时返回 `verification_unavailable`；提交号/attempt 不一致、缺少 `submitted_at` 或仍为 `unsubmitted` 时返回 `verification_mismatch`；重交还要求已声明覆盖关系且 `new_attempt` 为真，否则同样 mismatch；全部满足才按读回值落 `succeeded`。`new_attempt` 仍由既有 `isNewSubmissionAttempt` 计算并传入，规则不复制；分类不读存储、不调用端口、不重试，`intent_recorded → 调用 → 核验 → 结算` 顺序与失败/未知只能新开计划不变。

E1-d-19 把课程上传/提交派发前的批准状态、revision/摘要绑定与期限检查提取为 `domain/courseApprovalBinding.ts` 的纯函数。`assertCourseUploadApprovalBinding(plan)` 要求计划为 `approved`、存在批准记录，且 `plan_revision = revision - 1`、计划摘要与文件快照摘要一致；`assertCourseSubmissionApprovalBinding(plan)` 只绑定 revision 与计划摘要（提交批准不含文件快照摘要）。未批准或缺记录抛 `precondition_failed`，任一绑定漂移抛 `stale_approval`，合法时返回批准记录。`assertCourseApprovalUnexpired(expiresAt, now, subject)` 保持 `now >= expires_at` 即过期，期限或时钟无法解析时失败关闭，保留“上传/提交”两类文案。两个派发服务仍在远端读取前与写意图前各检查一次期限；能力门、`revision_conflict`、账户/连接器绑定、计划自洽、文件/作业/提交复核与摘要重算位置不变，纯函数不读存储、不消费批准、不写状态。

E1-d-20 把上传派的 intent-before-call 检查提取为 `domain/courseDispatchIntent.ts` 的 `assertCourseUploadIntentRecordedBeforeCall(plan, dispatch)`：连接器调用前，刚回读的 `intent_recorded` 记录必须与计划快照一致——计划 `approved` 且有批准记录、派发状态为 `intent_recorded`、`plan_id`/`plan_revision`/账户/课程/作业/计划摘要/快照摘要/批准期限一致，且 `file_index` 对应文件的基本名、长度与 SHA-256 不变。任一项漂移抛 `precondition_failed`，不产生连接器调用；上传派发事务改为写入后回读记录，回读缺失抛 `internal_error`，结算与更新使用该记录。纯函数不读存储、不消费批准、不重试，失败后保留 `intent_recorded` 供核对；提交/重交的 intent-before-call 由 E1-d-21 单独提取。

E1-d-21 把提交/重交派的 intent-before-call 检查提取为 `domain/courseDispatchIntent.ts` 的 `assertCourseSubmissionIntentRecordedBeforeCall(plan, dispatch)`：连接器调用前，刚回读的 `intent_recorded` 记录必须与计划快照一致——计划 `approved` 且有批准记录、派发状态为 `intent_recorded`、`plan_id`/`plan_revision`/`mode`/账户/课程/作业/计划摘要/批准期限一致；`supersedes` 双向一致（首次提交无覆盖关系，重交的 id/状态/attempt/时间完全相同）；有序文件列表的长度、`dispatch_id`、远端文件 id 与文件快照（名/长度/SHA-256）逐项一致。任一项漂移抛 `precondition_failed`，不产生连接器调用；提交派发事务改为写入后回读记录，回读缺失抛 `internal_error`，结算与更新使用该记录。基线逐字段比较移到 `domain/courseSubmissionBaseline.ts` 的 `sameSubmissionBaseline`，应用层绑定模块保留同名重导出。纯函数不读存储、不消费批准、不重试，失败后保留 `intent_recorded` 供核对。

E1-d-22 把派发锁改为 host 注入并按账户跨 handler 共享。`CourseUploadDispatchService` 与 `CourseSubmissionDispatchService` 的选项新增必需 `lock: KeyedLock`；两次派发都先读取计划取得 `account_id`，再在 `lock.run(account_id)` 内重新读取计划并重跑全部守卫（revision、批准/期限、能力门、计划自洽、账户/连接器、重复派发、文件与远端复核、意图回读检查），因此并发请求不会同时通过“尚未派发”检查。`SocialReactService` 不再自建锁，改用注入实例；`ActionCenterOptions` 与 `SocialActionCenterOptions` 新增可选 `lock`，缺省仍由各组合根创建一把。锁只在进程内按账户 FIFO，不跨进程、不替代事务或唯一索引；不改变错误码、检查顺序或批准规则。

E1-d-23 定义类型化 `ActionHandler` 并把社交派发/核对接到 host 宿主。`contracts/actionHandler.ts` 的 `ActionHandlerMetadata` 固定 `action_kind` 与 `capability`，`canonicalization_version` 可选（动作尚无版本化规范化口径时留空，不填占位值）；`ActionHandler<TCommand, TResult>` 只有四个步骤：`parse(actor, input)` 在锁外完成解析与标识规范化，`prepare(command)` 在锁外确认记录存在并通过能力门、返回账户锁键，`execute(command)` 在账户锁内重跑检查、先写持久意图并至多调用一次，`query(command)` 只读核对；`execute` 与 `query` 至少实现其一。`application/actionDispatchHost.ts` 的 `ActionDispatchHost` 只持有 host 注入的 `KeyedLock`：`dispatch` 先 `prepare` 再 `lock.run(key)`，`query` 同样按账户串行且只读；缺少 `execute`/`query` 时在准备与入锁前抛 `precondition_failed`，宿主不重试、不换通道。`SocialReactService` 是首个适配：`dispatch`/`reconcile` 只做解析与命令记录，锁内主体拆为 `dispatchLocked`/`reconcileLocked`，检查顺序、错误码、`dispatching`/意图写入与只读核对规则保持不变。宿主与处理器都不是授权对象：锁键只用于串行化，能力门、批准绑定、摘要与账户检查仍由实现执行。课程上传/提交由 E1-d-24 切换、邮件派发/核对由 E1-d-25 切换到同一宿主；类型化最终预览已由 E1-d-31 提供只读投影（§8.27）；派发侧采用统一预览/前置检查与批准消费仍属后续；目标前置检查的只读投影见 §8.26（E1-d-30）。

E1-d-24 把课程上传与提交/重交派发切换到同一 `ActionDispatchHost`。两个服务的 `dispatch`/`submit` 只做锁外解析并生成命令（`actor`、已解析输入与规范化计划 id），再交给宿主完成 `prepare → lock.run(key) → execute`；锁内主体保持既有 `dispatchLocked` 并原样重跑全部守卫。上传的能力门仍在 `prepare` 中先于读取计划与入锁执行（保持“未声明能力时不入队”），锁内再次向冻结的注册表断言同一能力用于出口校验，注册表不可变因而结果一致、不增加外部调用；提交/重交的能力门依赖计划 `mode`，仍在锁内 revision 与模式校验之后执行。两个处理器不留 `canonicalization_version`（课程摘要尚无版本化口径），不改变检查顺序、错误码、`intent_recorded` 写入、结果分类、批准规则或锁的进程内语义。

E1-d-25 把邮件派发与核对切换到同一 `ActionDispatchHost`。`ActionService.dispatch`/`reconcile` 只做锁外解析并生成命令，派发处理器声明 `action_kind`/`capability` 为 `email.send` 与既有 `canonicalization_version: "email.send.v1"`；`prepare` 先读取计划取账户键、再断言 `email.send` 能力门（计划缺失仍先报 `precondition_failed`，未声明能力报 `forbidden`），`execute` 原样执行预检、批准消费与意图写入、调用前检查、连接器至多一次、只读核验与结算。核对处理器只读取计划取键，不经过 `email.send` 能力门（只查询既有回执，不产生新外部写），`query` 只读执行；无回执的 `dispatch_intent`/`dispatched` 仍落 unknown 且不重发。服务不再自行调用 `lock.run`，锁的进程内语义、错误码、事件顺序与批准规则均不变；统一批准规则/消费与类型化最终预览仍属后续（最终预览只读投影见 §8.27）；目标前置检查的只读投影见 §8.26（E1-d-30）。

AUDIT-02 为课程上传与提交/重交补上意图事务内的账户与批准复查。账户暂停/撤销/改绑和批准 nonce 删除不经过派发锁，锁外快照在远端复核期间可能过期；现在 `store.transaction()`（`BEGIN IMMEDIATE`）内先重读计划（缺失 → `precondition_failed`，revision 变化 → `revision_conflict`）、重新取批准绑定，再由共享守卫 `application/courseDispatchAccountGuard.ts` 的 `assertCourseDispatchAccountCurrent` 依次断言内嵌批准结构、`assertAccountUsable`（状态/主体 id+revision/同意版本）、连接器一致、`approval_nonce` 对象仍存在；只有全部通过才在该事务内 `consumeApprovalOnce` 更新计划并插入派发意图。失败整笔回滚：无派发行、`consumed_at` 为空、revision 不变、nonce 未删除、连接器调用 0。事务外的能力门、期限、快照摘要、重复派发、预检、远端读与字节重读保持为快速失败；远端调用发出后的失败仍属既有 `unknown` 结算。无 schema 变更（仍为 v24）、无新端口、无新外部出口。

### 8.9 人工接管视图（R7 切片 4，已实现）

```text
PrivateActionMaintenanceView
  generated_at: Instant
  resend_supported: false
  entries: ActionMaintenanceEntry[]

ActionMaintenanceEntry
  plan_id, safe_ref
  execution_state, verification, notification
  allowed_actions: reconcile | retry_notification
  updated_at
```

只列出需要关注的计划（unknown / failed / 核验不一致或不可用）；不返回正文、收件人或远端回执详情。核对与通知重试分别复用既有 reconcile 和 Delivery 状态机，不提供重发有副作用的动作。

详见 [`docs/CONNECTOR_PLATFORM.md`](CONNECTOR_PLATFORM.md)。

### 8.10 SJTU SMTP 发信适配器与预览（R7 切片 2，真实单次发送已执行）

```text
ConnectorManifest
  connector_id: "smtp-sjtu"
  service: "email"
  auth_kind: "password"
  capabilities: ["email.send"]
  allowed_hosts: ["mail.sjtu.edu.cn"]
  receipt_query: false
```

官方设置：SMTP `mail.sjtu.edu.cn:465`（SSL）；用户名=完整邮箱，密码=jAccount 密码。适配器不保存密码；认证失败按“未发送”处理，网络/超时抛错转 unknown；无回执查询，结果记为 succeeded + unverified。

本机入口：`preview` 只读本地文件并写入私有草稿/计划，输出最终预览与 SHA-256，不联网；`send` 要求 `--confirm <payload_digest>` 并在 TTY 隐藏输入密码，只执行一次，无重发命令。账户通过 `connectDeclaredEmail` 由用户本机确认主体，不获取 Cookie、不保存密码。

2026-11-14 真实单次发送：`preflight=ok` → 批准 → 单次派发，`succeeded + unverified`（SMTP 无回执查询），用户确认成功；密码未落盘，草稿及附件副本已删除。

### 8.11 R9 互动反应（L0，已实现）

R9 使用独立的计划/派发表，不复用邮件 ActionPlan，但沿用同一套“计划 → 批准 → 单次派发 → 独立核对”语义：

```text
SocialReactPlan
  plan_id / revision / safe_ref / operation_id
  account_id / account_subject_ref
  platform: "fake-social"             # L0 唯一平台
  target: { object_kind: "post", object_id, object_version }
  visibility: private | restricted | public
  payload: { kind: "social.react", reaction: "like", desired_state: present | absent }
  payload_digest / canonicalization_version: "social.react.v1"
  consent_version
  state: prepared | approved | succeeded | failed | unknown | cancelled | expired
  approval?: { approved_by: "local_user", approved_at, plan_revision, payload_digest }
  expires_at / created_at / updated_at

SocialReactDispatch
  dispatch_id / revision / plan_id / plan_revision / operation_id / account_id
  payload_digest / target / payload
  state: dispatching | succeeded | failed | unknown
  execution_code
  verification: pending | verified | unverified | inconclusive | mismatch
  observed_state?: present | absent
  remote_object_version?
  created_at / updated_at
```

- `react` 设置明确目标状态，不发送 toggle；重复设置同一状态返回 `changed=false`，unreact 是 `desired_state=absent` 的新计划。
- 目标对象版本、公开范围、反应或目标状态任一变化都会改变 `social.react.v1` 摘要，使旧批准在派发前失败。
- 派发前检查 manifest 的 `social.react` 能力；未声明时 0 次调用。派发先写 `dispatching`，再调用连接器一次；超时/抛错/无效响应转 `unknown`，只允许独立查询。
- `receipt_query:false` 时只派发一次，回执为 `succeeded + unverified`。
- 派发与核对结果写入与邮件共用的 Delivery/outbox；`action_result` 安全参数只含台账类型、不透明引用、执行/核验状态与是否需要关注，不含对象 id 或反应内容；通知失败只重试 Delivery。
- 存储：迁移 v16 新增 `social_react_plans` 与 `social_react_dispatches`；容量上限各 500。迁移 v20 仅在旧 v16 库缺少 `social_react_plans.safe_ref` 时补列、按 `plan_id` 哈希回填 `action_ref_legacy_*` 并补唯一索引与触发器；新库无操作。旧库该列保持可空，由触发器维持新写入不变式。
- L0 只使用合成平台 `fake-social`，未接入真实平台、登录态、撤销能力或通知 Delivery。真实动作仍需用户点名平台、账号、对象、公开范围、目标状态、次数、期限与核验方式。

详见 [`docs/R9_SOCIAL_REACT.md`](R9_SOCIAL_REACT.md)。

### 8.12 账户认证策略与维护投影（E1-c-1，已实现）

E1-c-1 只实现认证状态协议与合成策略，不接真实认证端：

```text
AuthStrategyDescriptor
  strategy_id: string                  # ^[a-z][a-z0-9-]{2,63}$
  auth_kind: ConnectorAuthKind
  transport: synthetic | network
  capabilities: begin | complete | refresh | revoke | verify_subject   # 非空、去重
  challenge_ttl_ms / session_ttl_ms / refresh_margin_ms                # 每策略自定

AuthSessionStatus                      # 不含令牌、主体原文或挑战密文
  session_id / account_id / strategy_id / auth_kind / transport
  purpose: read | write
  state: needs_user_action | pending_verification | ready | refresh_required |
         reauth_required | revoked
  subject_state: not_checked | verified | changed | check_failed
  read_authorized / write_authorized / needs_human_action / blocked_by_account
  user_action? / challenge_expires_at? / authenticated_at?
  token_expires_at? / refresh_due_at?
  diagnostics: account_* / challenge_expired / complete_failed / token_expired /
               refresh_failed / subject_changed / subject_check_failed / remote_revoke_failed
```

- 会话、挑战与短期令牌只存在于 broker 进程内存；不新增表，`DOMAIN_DB_SCHEMA_VERSION` 仍为 **20**。进程重启不恢复 `ready`，必须从头认证。
- 能力子集由策略声明并由服务在调用点再次检查：未声明的方法既不可调用也不会被静默降级。期限与刷新余量按策略各自声明，服务没有全局固定刷新时长。
- `read` 与 `write` 会话严格分离：`read_authorized` 只对读取就绪会话为真，永不产生写授权；写授权必须来自 `purpose=write` 且主体已验证、账户 `active`、令牌未过期。
- `refresh` 只在达到 `refresh_due_at` 时执行一次；失败或返回无效材料转 `reauth_required` 并保留诊断，不自动重试、不切换通道。主体核对失败（`subject_changed`）同样停止使用。
- 访问令牌过期与不可恢复失效分开（AUDIT-42）：策略声明 `refresh` 且材料仍带刷新令牌时，会话转 `refresh_required`——授权关闭、材料保留、`refresh` 可换新令牌回到 `ready`；查询状态不会销毁材料，因此「先查询再刷新」与「直接刷新」结果一致。无刷新能力的会话过期、刷新失败或主体不符才进入 `reauth_required`。
- 账户 `paused/expired/revoked` 阻断新认证与既有会话授权，诊断进入会话状态；不会回滚在途外部动作，后者仍按原 unknown 查询/核对流程处理。
- `listMaintenance` 覆盖全部账户：只暴露服务、连接器、账户状态/健康、凭据类别与是否过期、会话安全状态和诊断；不含主体原文、凭据 id、scope、令牌或挑战值。`authentication=synthetic_strategy` 仅表示合成策略就绪，不代表真实远端认证。
- 合成策略只生成 `synthetic-secret-*` canary 令牌，用于证明返回值、日志与维护投影不泄漏；本批不读取 `SecretStore`、不调用连接器或网络、不写账户/凭据/活动表。
- 未接入邮件/课程/social 派发：派发仍独立检查当前 consent、批准、载荷与账户状态。真实 OAuth/二维码/PAT、真实主体接口与派发集成属后续批次。

### 8.13 跨台账只读维护投影（E1-d-2，已实现）

E1-d-2 在既有四类台账上提供一个只读聚合视图，回答“哪些执行、核验或通知需要人工关注”。它不新建表、不改变台账状态，`DOMAIN_DB_SCHEMA_VERSION` 仍为 **20**。

```text
CrossLedgerMaintenanceView
  generated_at: string
  entries: LedgerMaintenanceEntry[]          # 按 updated_at 倒序，再按台账顺序与 record_id
  counts: { email_action, course_upload, course_submission, social_react }
  total: number
  resend_supported: false
  automatic_retry_supported: false

LedgerMaintenanceEntry
  ledger: email_action | course_upload | course_submission | social_react
  record_id: string                          # 对应台账的主键，不回退为其他台账查询
  action_type: string
  safe_ref?: string                          # 仅邮件与 social 计划拥有
  plan_state: 对应台账的计划状态
  dispatch_state?: 对应台账的派发状态
  verification: pending | verified | mismatch | unverified | inconclusive
  notification: pending | delivered | failed | abandoned | not_applicable
  reasons: unknown_result | failed_result | intent_unsettled |
           verification_mismatch | verification_unverified |
           verification_inconclusive | notification_failed
  allowed_actions: reconcile | retry_notification   # 仅说明现有能力，不是统一入口
  updated_at: string
```

- 聚合按台账分别读取真实主键：邮件用 `action_plans.plan_id`、课程上传用 `course_upload_plans.plan_id`、课程提交用 `course_submission_plans.plan_id`、social 用 `social_react_plans.plan_id`；允许按 `plan_id` 直接查派发与 Delivery，不把 social 或课程记录伪装成邮件 `ActionPlan`。
- 邮件：`execution_state` 为 `unknown/failed/dispatch_intent`，或回执核验为 `mismatch/unverified/inconclusive`，或最新 Delivery 为 `failed/abandoned` 时进入视图；执行已需关注时不再重复追加核验原因。`dispatch_intent` 且无回执时核验视为 `inconclusive`。
- 课程上传：按计划聚合全部文件派发，状态优先级为 `unknown > intent_recorded > failed > succeeded`；只要任一文件未成功就保留计划，全部 `succeeded` 或无派发时不出现。每个未成功状态分别产生原因。课程台账没有统一核对入口，`allowed_actions` 为空。
- 课程提交：每个计划读取其单条派发，`succeeded` 不出现；`unknown/failed/intent_recorded` 分别产生原因，动作类型按模式区分 `course.submit` 与 `course.resubmit`。同样没有统一核对入口。
- social：计划或派发为 `unknown/failed`、派发仍为 `dispatching`、核验需关注、或最新 Delivery 失败时进入视图；`dispatching` 归为 `intent_unsettled`。`reconcile` 只对计划 unknown/failed 或核验需关注给出，且仍须走 `SocialReactService.applyReconcile`。
- 通知失败只表示最近一条安全 Delivery 的状态；`retry_notification` 仅在存在未送达且未放弃的 Delivery 时给出，实际重试仍走 `NotificationService.retryNotification`，受原通知次数与期限约束。
- 视图不读取对象正文、目标地址、附件字节或凭证，只在工作台解锁后返回；未解锁为 `unauthenticated`，其他 actor 为 `actor_mismatch`。`resend_supported` 与 `automatic_retry_supported` 固定为 `false`：本批没有“重新执行外部写”或“统一自动重试”入口。
- 实现只做一次 `store.read`：不写台账、不写活动、不调用连接器、不发通知。`allowed_actions` 是展示提示，不授予批准或核对权限；各动作仍独立检查批准、载荷与账户状态。

### 8.14 跨台账核对路由（E1-d-3，已实现）

E1-d-3 把“核对 unknown/未确认结果”按真实台账类型路由到既有查询式核对方法。它不新增表或字段，`DOMAIN_DB_SCHEMA_VERSION` 仍为 **20**；不提供重发、自动重试或跨台账猜测。

```text
LedgerReconcileInput
  ledger: email_action | course_upload | course_submission | social_react
  record_id: string          # 对应台账真实主键；1–256 字符，不含控制字符

LedgerReconcileResult =
  | { outcome: reconciled
      ledger: email_action | social_react
      record_id: string
      state: dispatched | dispatching | succeeded | failed | unknown
      verification: pending | verified | mismatch | unverified | inconclusive
      execution_code: string
      notification: pending | delivered | failed | abandoned | not_applicable
      updated_at: string }
  | { outcome: unsupported
      ledger: 四类台账
      record_id: string
      reason: no_unified_reconcile | social_reconciler_unavailable }
```

- `email_action` → `ActionService.reconcile`：只查询远端回执，按既有逻辑更新回执/计划/活动并写入安全通知 outbox；不调用 `send`，不重发。
- `social_react` → `SocialReactService.reconcile`：只查询目标当前状态并收敛计划/派发；不调用 `react`。未注入 social 核对器时返回 `social_reconciler_unavailable`，不静默降级。
- `course_upload` / `course_submission` → 明确返回 `unsupported` 与 `no_unified_reconcile`；不调用任何连接器。
- `record_id` 只在指定台账内按主键查找；用 social 台账查询邮件计划 id 会由 social 服务返回 `precondition_failed`，不会回退到邮件或其他台账查询。未知台账、空值或控制字符返回 `invalid_request`。
- 结果只包含安全状态、核验、执行码、通知状态与时间；不复制邮件正文/收件人、social 目标对象/载荷、课程文件或 attachment 字节。
- 工作台入口要求已解锁且 actor 绑定：未解锁为 `unauthenticated`，其他 actor 为 `actor_mismatch`。本批不接手机路由或深链；手机端只读台账路由见 §8.16（E1-d-5），手机查询式核对见 §8.17（E1-d-6）。
- 路由本身不派发、不重发、不切换通道；单次调用次数、锁和拒绝规则仍由各台账服务负责。

### 8.15 台账深链与维护页（E1-d-4，已实现）

E1-d-4 给本地工作台增加按真实台账类型解析的只读深链。链接只携带台账类型与既有 `safe_ref`，解锁后才映射到台账主键；E1-d-4 本身不新增表或字段，当时 schema 为 **20**，当前为 **24**（E1-d-33 补课程引用，见 §8.29）。

```text
LedgerLinkInput
  ledger: email_action | course_upload | course_submission | social_react
  link_ref: string           # 不透明安全引用；1–256 字符，不含控制字符

LedgerLinkResult = {
  outcome: resolved
  detail: {
    ledger: email_action | course_upload | course_submission | social_react
    link_ref: string
    record_id: string     # 解锁后映射出的真实台账主键，不进入链接/页面
    action_type: string
    plan_state: string
    dispatch_state?: string
    verification: pending | verified | mismatch | unverified | inconclusive
    notification: pending | delivered | failed | abandoned | not_applicable
    needs_attention: boolean
    updated_at: string
  } }
```

- `email_action` 用 `findActionPlanBySafeRef` 映射；`social_react` 用新增的只读 `findSocialReactPlanBySafeRef`，复用既有 `safe_ref` 唯一索引；`course_upload` / `course_submission` 用 E1-d-33 新增的 `findCourseUploadPlanBySafeRef` / `findCourseSubmissionPlanBySafeRef`（见 §8.29）。四类引用都只在各自台账解析。
- 旧课程行没有 `safe_ref` 时返回 `precondition_failed`，不回退为邮件计划查询、不猜测其他主键，也不按 `plan_id` 代查。
- 跨台账引用返回 `precondition_failed`：邮件引用交给 social 台账、social 引用交给邮件台账均拒绝，连接器 send/query/react 次数为 0。
- 摘要只含安全状态；不复制邮件主题/正文/收件人/附件、social 目标对象/载荷、课程文件；`record_id` 不出现在深链页面。
- 页面无脚本、表单或外部资源，文本一律转义；锁定返回 401 且不含任何私密字段。工作台入口要求解锁和 actor 绑定：未解锁为 `unauthenticated`，其他 actor 为 `actor_mismatch`。
- 深链只读，不授予核对、批准、派发或重发权限；手机只读路由见 §8.16。
- 工作台快照新增只读 `ledger_maintenance`（`CrossLedgerMaintenanceView`），本地页面渲染 `Ledger Maintenance` 分区。

### 8.16 手机只读台账维护与深链路由（E1-d-5，已实现）

E1-d-5 把 §8.15 的只读台账视图与安全引用解析映射为已配对手机可访问的两个 GET 路由。路由复用既有服务，不新增表或字段，`DOMAIN_DB_SCHEMA_VERSION` 保持 **21**，也不扩大手机权限。

```text
GET /mobile/ledger/maintenance
  → 200 { maintenance: CrossLedgerMaintenanceView }

GET /mobile/ledger/{ledger}/{link_ref}
  ledger: email_action | course_upload | course_submission | social_react
  → 200 { link: LedgerLinkResult }
```

- 两个路由都要求有效的已配对设备会话；无 cookie 或会话无效返回 401，且响应不含任何台账状态。
- actor 由宿主从会话 `device_id` 构造为 `paired_device`，不接受路径、查询参数或请求体自报身份；读取入口使用 `requireLedgerReadActor`（等价于 `requireActionActor`，只允许本机或已配对设备），不授予核对、批准、派发或重发。
- 维护投影复用 `ActionMaintenanceService.getView`，返回四类台账中需要关注的条目与计数；`resend_supported` 与 `automatic_retry_supported` 恒为 false。
- 深链复用 `LedgerLinkService.resolve`：`link_ref` 是既有 `safe_ref`，只在各自台账内解析；跨台账引用或引用不存在返回 `precondition_failed`（409）。课程台账自 E1-d-33 起按自身 `safe_ref` 解析（旧行缺引用仍是 409，见 §8.29）。
- 未知台账枚举返回 `invalid_request`（400）；路径段缺失、编码非法或多段路径不匹配路由，返回 404；不因未知台账或坏路径暴露对象是否存在。
- 路由只读：不调用用户核对接口，不派发、不批准、不重发、不写通知 outbox，邮件/social/课程连接器调用为 0。`record_id` 只在会话认证后返回给已配对设备的 JSON 详情中出现，仍不进入安全引用、页面或日志。
- 响应只含安全状态与安全引用，不含邮件主题/正文/收件人/附件、social 目标对象/载荷、课程文件或 attachment 字节。
- 本批不把只读路由当作核对或批准入口；手机查询式核对见 §8.17（E1-d-6），通知台账深链见 §9.1.2（E1-d-7），安全引用到最终预览见 §8.28（E1-d-32）。

### 8.17 手机查询式台账核对路由（E1-d-6，已实现）

E1-d-6 把 §8.14 的跨台账核对入口开放给已配对设备，但仍只做查询：不派发、不重发、不切换通道。不新增表或字段，`DOMAIN_DB_SCHEMA_VERSION` 保持 **21**。

```text
POST /mobile/ledger/reconcile
  headers: __Host-pi_mobile Cookie, x-pi-csrf, Origin
  body: { ledger: email_action | course_upload | course_submission | social_react,
          record_id: string }        # 1–256 字符，不含控制字符
  → 200 { result: LedgerReconcileResult }
```

- 会话由 `MobileHttpBoundary.authenticate` 验证；非安全方法要求同源 `Origin` 与 `x-pi-csrf`。缺 cookie/会话无效 401，缺 CSRF 或 origin 不符 403。
- actor 由宿主从会话 `device_id` 构造为 `paired_device`；`ActionService.reconcile`、`SocialReactService.reconcile` 与 `LedgerReconcileService` 使用同一 `requireActionActor` 白名单（本机或已配对设备）。低敏控制面与其他 surface 仍被拒绝。
- `email_action` 只查询远端回执并按既有逻辑收敛计划/回执/安全通知；`social_react` 只查询目标当前状态并收敛派发；两者都不会调用 `send` 或 `react`。
- 课程提交或重交按已保存的平台回执核验，见 §259。课程上传或未装配课程提交核验服务时返回 `unsupported` 与 `no_unified_reconcile`。未知台账或非法 `record_id` 返回 `invalid_request`（400），记录必须属于请求指定的台账。
- 结果只含台账类型、真实主键、执行/核验/通知状态、执行码与时间；不复制邮件正文/收件人、social 目标或载荷、课程文件或 attachment 字节。
- 核对不扩大批准、派发、重发或通知重试权限；通知台账深链见 §9.1.2（E1-d-7），统一批准上下文只读投影见 §8.18（E1-d-8）。

### 8.18 统一批准上下文只读投影（E1-d-8，已实现）

E1-d-8 在既有四类台账上增加只读的批准绑定视图，回答“这条计划的批准覆盖了哪些字段、是否仍与当前计划一致”。它不新增表、字段或迁移，`DOMAIN_DB_SCHEMA_VERSION` 仍为 **21**；不创建/续签批准、不消费 nonce、不派发、不重发，也不从计划或账户猜测补齐缺失字段。批准规则本身未变，三台账统一批准仍属独立行为变化批次。

```text
workbench.getApprovalContext(actor, {
  ledger: email_action | course_upload | course_submission | social_react,
  record_id: string
})
  → ApprovalContext
```

- `record_id` 是真实台账主键，必须与 `ledger` 匹配；不接受 `safe_ref` 代查，也不跨台账回退。目标不存在返回 `precondition_failed`；未知台账或非法标识返回 `invalid_request`。
- actor 复用 `requireLedgerReadActor`（本机或已配对设备）；工作台入口还要求已解锁，未解锁 `unauthenticated`、其他 actor `actor_mismatch`。
- 八个字段固定为 `actor`、`account_subject`、`object_version`、`payload`、`policy_consent`、`revision`、`expiry`、`nonce`。每项报告 `source: approval | plan_snapshot | none` 与 `matched`；`none` 进入 `missing_fields`，非 `none` 但不一致进入 `drifted_fields`。
- 邮件读取完整 `ActionApproval`：subject/载荷摘要按 `ObjectRef` 相等比较，policy/consent 按版本相等，revision 要求 `approval.plan_revision + 1 === plan.revision`，期限按注入时钟判断，nonce 要求批准仍为 `issued` 且引用一致，actor 要求 `approver.verified`。
- social 与课程沿用各自 `local_user` 批准：`payload` 与 `object_version` 由批准摘要覆盖（social 摘要含目标 id/版本，课程摘要含作业/文件/基线版本），`revision` 同样要求 `+1`，课程 `expiry` 由批准期限判断；`actor`、`account_subject`、`policy_consent`、`nonce` 未覆盖，如实报告为缺失。
- 结论 `verdict` 固定优先级：`absent`/`consumed`/`invalidated` → `unavailable`；显式 `expired` 或期限漂移 → `expired`；其余漂移 → `drifted`；仅缺失 → `incomplete`；八项齐全且一致 → `bound`。
- 输出只含 `ledger`、真实 `record_id`、`action_type`、`approval_state`、可选 `approver_surface`/`approval_expires_at`、逐字段绑定、缺失/漂移字段、结论与求值/更新时间；不含摘要值、账户 subject、nonce 原文、邮件主题/正文/收件人、social 目标或载荷、课程文件或附件字节。
- 本入口只读：单次 `store.read`，不写台账/活动/通知，不调用连接器；重复查询结果相同。E1-d-30 的目标前置检查在此投影之上补齐计划状态、时间窗、账户可用性与派发痕迹，见 §8.26；E1-d-31 的最终预览把批准上下文、动作内容与执行状态合成同一行动卡，见 §8.27。

### 8.19 类型化入站观察受理与持久去重（E1-e-1，已实现）

E1-e-1 把邮件轮询、课程变化与消息事件统一为宿主登记的只读来源，并在同一事务中完成“回执 + Inbox 收集项 + 活动”。它不接真实飞书/HTTP 边缘/长连接，不实现轮询适配器、有界重试、死信投影、双向 `message.send` 或候选事务生成；M1-c-1 的低敏回调台账仍独立。本切片把 schema 由 **21** 升至 **22**。

```text
ObservationSourceBinding = {
  binding_id, connector_id,
  source_kind: email | course | message,
  scope_kind: account | tenant,
  scope_id,
  event_types: string[1..32]                   # 事件类型白名单
}

ObservationEnvelope = {
  event_id, event_type, object_id, object_revision,
  observed_at, body
}                                              # 严格对象；无 connector/scope/授权字段

ObservationReceipt = {
  connector_id, source_kind, scope_kind, scope_id,
  event_id, event_type, object_id, object_revision,
  observed_at, payload_digest, body_ref,
  inbox_item_id, sensitivity, source_trust, received_at
}

ObservationIngestAck = {
  connector_id, source_kind, scope_kind, scope_id,
  event_id, object_id, object_revision,
  inbox_item_id, payload_digest, duplicate, received_at
}                                              # 不含正文

# SQLite v22
observation_receipts(
  connector_id, source_kind CHECK (source_kind IN ('email','course','message')),
  scope_kind CHECK (scope_kind IN ('account','tenant')), scope_id,
  event_id, event_type, object_id,
  object_revision CHECK (object_revision >= 1),
  observed_at, payload_digest, body_ref_json,
  inbox_item_id, sensitivity, source_trust, received_at,
  PRIMARY KEY (connector_id, scope_kind, scope_id, event_id),
  FOREIGN KEY (inbox_item_id) REFERENCES inbox_items(inbox_item_id) ON DELETE CASCADE
)
```

- 来源绑定只在构造时登记：`binding_id` 必须唯一，`connector_id` 必须已注册并声明 `email.read`/`course.read`/`message.read`；manifest schema 已保证能力首段与 `service` 一致。绑定与事件白名单冻结，受理入口只按 `binding_id` 选择，不能由正文新增连接器、账户/租户或事件类型。
- `ingest(bindingId, envelope)`：未登记绑定或事件类型不在白名单返回 `forbidden`；空正文、超长正文与额外字段在事务前分别按 `invalid_request`/`payload_too_large` 拒绝；不在事务内调用连接器。
- 去重键为 `(connector_id, scope_kind, scope_id, event_id)`。同键同摘要返回 `duplicate=true` 与原回执、原收集项，不新增行；同键异摘要返回新增稳定错误码 `event_id_conflict`，零写入。
- `payload_digest` 覆盖 `event_type/object_id/object_revision/body`，不含 `observed_at`，轮询时间变化不会制造假冲突。重放检查先于 revision 规则：ack 丢失后重投旧事件仍返回原回执，不覆盖对象已更新内容。
- 同一对象的后续 revision 复用同一收集项：替换私密对象内容、Inbox `revision` 加一、`content_revision` 更新、状态回到 `received`，并写 `inbox.updated`；旧 revision 返回 `revision_conflict`，同 revision 异内容返回 `object_version_conflict`。
- 账户范围使用 `inbox_items` 外部键（账户 + 连接器 + 来源对象 id；无连接器的本地/历史写入保持账户 + 来源对象 id）；租户范围不写 `account_id`，由回执的对象最新版本关联同一收集项。相同 `event_id` 在不同账户/租户下互不影响。
- 回执、收集项、对象与活动在同一事务提交；`maxInboxItems` 或 `maxObservationReceipts` 不足时整体回滚，不留下部分回执或孤立对象。`getReceipt(bindingId, eventId)` 只读，缺失返回 `precondition_failed`。
- 受理不创建 Commitment/Approval/ActionPlan/NotificationOutbox/Delivery，不发送通知，不形成外部写；正文只落私密对象，ack 与日志不含正文。日志只记录 `ingestObservation`/`getObservationReceipt` 命令名与错误码。
- 向前迁移保留既有表；旧程序不打开 v22，回退需先恢复 v21 副本。回执只证明本地受理事实，不构成账户、同意、披露或外部写授权。

AUDIT-04 把连接器纳入 Inbox 来源命名空间。`SourceRef` 新增可选 `connector_id`（严格 JSON schema 接受、旧记录缺省），入站受理把绑定连接器写入来源引用；`inbox_items.external_key` 统一按“账户 + 连接器 + 来源对象”计算，查找、插入与更新共用同一函数。两个已接受连接器即使使用相同账户范围和 `object_id` 也各自成项；同一连接器的后续版本仍按回执锁定的收集项推进 revision，重投仍返回 `duplicate=true`。缺省连接器的旧键（本地录入、R6 只读导入、历史行）保持原格式且不会被新键误命中；无 schema 变更、不回填。兼容边界：同一逻辑来源若同时经旧 `captureExternal` 与入站观察进入，会形成两个收集项，需宿主固定入口或后续提供显式映射；租户范围仍无外部键。

### 8.20 有界轮询受理接缝（E1-e-2，已实现）

E1-e-2 在 E1-e-1 的受理链路前增加宿主注入的轮询器端口与单次有界批次。它不自带定时器、重试、死信投影或真实网络适配器，也不改变 schema（仍为 **22**）或既有受理规则。

```text
ObservationPollRequest = {
  binding_id, cursor?, max_items
}

ObservationPoller.poll(request): Promise<ObservationPollBatch>   # 宿主按 binding_id 注入

ObservationPollBatch = {
  envelopes: ObservationEnvelope[0..50],
  next_cursor?
}                                              # 严格对象

ObservationPollSummary = {
  binding_id, polled, accepted, duplicates,
  stop_reason: completed | failed,
  failure?: { index, event_id, code }
}                                              # 不含正文
```

- 装配：每个轮询器必须绑定已登记来源，且同一来源只允许一个轮询器；`maxItemsPerPoll` 默认 20、硬上限 50，`timeoutMs` 默认 5000、范围 100–60000。越界配置、重复或未登记来源在构造时按 `invalid_request`/`precondition_failed` 拒绝；没有自动发现或默认适配器。
- `pollOnce(bindingId)` 每次只调用一次 `poll`，经 `withTimeout` 包裹。超时返回 `deadline_exceeded`，不自动重试；未知绑定返回 `forbidden`，来源未装配轮询器返回 `connector_unavailable`。
- 批次先按严格 schema 解析：非法顶层字段、超过 `maxItemsPerPoll` 或 schema 硬上限按 `connector_response_invalid` 拒绝；随后逐条执行与 `ingest` 相同的 schema、事件白名单与正文大小检查。任一条非法即整批零写入。
- 全部预校验通过后才开始受理。受理逐条复用 `ingest`；任一条失败立即结束本批，`stop_reason="failed"` 并带失败 `index`/`event_id`/稳定 `code`，游标不推进；已写入条目保留，下次轮询以 `duplicate` 返回。不跳过失败项、不自动重发、不换来源。
- 成功时保存 `next_cursor`，缺省则清除该来源游标。游标只存进程内，不落库；重启后从头重读，由持久回执去重。不同来源的游标互不影响。
- 轮询响应与正文按不可信数据处理，摘要与日志不含正文；不创建 Commitment/Approval/ActionPlan/NotificationOutbox/Delivery，也不调用其他连接器。真实轮询适配器、有界重试、死信投影与双向 `message.send` 仍不在本切片。

### 8.21 来源轮询调度（E1-g-2，已实现）

E1-g-2 在 E1-e-2 轮询受理前增加一层宿主触发的一轮编排。它不创建 timer、不发现来源、不在同一轮重复调用、不调用模型，也不改变受理权限或调度建议规则。切片 4 起可选择启用端口错误的退避重试（见 §8.40）；本节的默认行为（未配置时不提前重试）保持不变。

```text
SourcePollSchedule = {
  binding_id, poll_interval_ms,     # 1000..86400000；最多 32 个来源
  retry_backoff_ms?                 # 1000..poll_interval_ms；缺省不提前重试（§8.40）
}

ScheduledSourceRunSummary = {
  capacity_before, capacity_after,  # 收集项/回执计数与上限
  polls: SourcePollOutcome[],
  failed,                           # 端口错误 + 批内失败来源数
  model_calls: 0,
  tick                              # 既有 SchedulerTickSummary
}

SourcePollOutcome =
  | { binding_id, status: polled, summary, next_poll_at }
  | { binding_id, status: skipped, reason: not_due | revoked | backpressure | poll_limit }
  | { binding_id, status: error, code, next_poll_at,
      retry?: { attempt, delay_ms, next_retry_at } }   # 仅 opt-in 的端口错误退避（§8.40）
```

- 构造期校验：来源必须已登记；重复来源、无效间隔、非法 `retry_backoff_ms` 或超过 32 个来源按 `invalid_request`/`precondition_failed` 拒绝。单轮最多轮询 4 个来源（1–16 可配）。
- 一次 `runOnce(actor, { enabled_binding_ids? })` 先轮询到期的来源，再运行一次既有调度 tick，使新受理的收集项在同一轮参与候选生成。`enabled_binding_ids` 缺省表示全部来源有效；不在集合内或绑定已消失的来源记 `revoked`，不调用轮询器，也不保留重试链。
- 每个来源的 `next_poll_at` 只存进程内；默认成功或失败后都等待一个完整间隔才再次轮询，失败不立即重试。重启后重新轮询并由持久回执去重。显式配置 `retry_backoff_ms` 时，可重试端口错误按 §8.40 提前重试，重试结果只影响该来源的下一次时间。
- 收集项或回执计数达到 `maxInboxItems`/`maxObservationReceipts` 时，本轮不再发起新的轮询并记 `backpressure`；单批写入触发容量后，剩余来源同样跳过。单批容量不足仍按既有事务整体回滚。
- 单个来源的端口错误只记为该来源失败（稳定码），继续其他来源；批内第二条失败保留已写入条目并停止该批，`failed` 计数包含两种情况。
- 不创建 Commitment/Approval/ActionPlan，不发送通知、不 relay Delivery、不调用业务连接器；`model_calls` 恒为 0，摘要与日志不含正文。真实轮询适配器与常驻唤醒仍不在本切片；死信提醒的静默/每日预算见 §8.41。

### 8.22 批准消费（E1-d-26，已实现）

三类批准共用“每份批准最多消费一次”的语义：邮件 `ActionApproval` 使用 `state`/`consumed_at`，social 与课程的内嵌批准增加可选 `consumed_at`。

```text
ConsumableApproval = { consumed_at?: Instant }

# 邮件保留既有状态机
ActionApproval.state = issued | consumed | invalidated | expired

# 内嵌批准（social / course upload / course submission）
SocialReactApproval / CourseUploadApproval / CourseSubmissionApproval =
  { ...既有字段, consumed_at?: Instant }
```

- 消费发生在派发意图写入的同一次事务：先确认批准未被消费，再更新计划批准、写派发记录/意图。计划 `revision` 不因消费而递增，`approval.plan_revision + 1 === plan.revision` 的既有绑定继续成立。
- 已消费的批准不能再次派发。社交在绑定检查中返回 `approval_consumed`；课程在意图事务内、调用连接器之前返回 `approval_consumed`。连接器调用与派发行写入均为 0，失败不重试。
- 错误码优先级不变：终态计划与重复派发仍在消费断言之前，因此重复派发仍先返回 `action_already_dispatched`。邮件 `persistIntent` 的批准状态、设备复核与意图唯一性检查顺序不变。
- 批准上下文投影在 `consumed_at` 存在时报告 `approval_state: "consumed"`，verdict 为 `unavailable`；不改变绑定字段列表。
- 内嵌批准 JSON 的严格 schema 接受可选 `consumed_at`（1–64 字符）。这是同版本可选字段，不新增表或迁移，`DOMAIN_DB_SCHEMA_VERSION` 仍为 **22**；旧行缺少该字段照常解析，重启后消费标记保留。
- 本契约不补齐 `actor`/`account_subject`/`policy_consent`/`nonce`，不改变能力门或真实账户授权；social/课程仍是 `local_user` 简化批准模型。

### 8.23 内嵌批准绑定提升（E1-d-27，已实现）

social 与课程计划的内嵌批准增加可选提升字段；缺少这些字段的旧批准仍可读取、投影与重新批准，但不能授权新的派发。

```text
ApprovalApprover = {
  actor_id: string,
  surface: "local_workbench" | string,
  verified: boolean,
}

SocialReactApproval / CourseUploadApproval / CourseSubmissionApproval =
  { ...既有字段,
    approver?: ApprovalApprover,
    account_subject_ref?: ObjectRef,
    consent_version?: integer,       # >= 1
    consumed_at?: Instant }

SocialReactApproval 另含 expires_at?: Instant
```

- 批准签发时绑定：`approver` 来自已校验的 `LocalWorkbenchActor`，`account_subject_ref` 与 `consent_version` 来自 social 计划快照或课程当前账户。social 批准期限为 `min(plan.expires_at, now + 15 分钟)`；课程沿用各自既有 TTL，不与远端作业/提交窗口混同。
- 派发前检查顺序固定。social：终态/未批准/已消费/revision 与摘要 → 提升字段、批准人、账户主体/同意版本与计划一致 → 计划期限（`action_expired`）→ 批准自身期限（`approval_expired`）。课程：revision → 批准状态/摘要/提升字段/批准人 → 批准期限 → 文件/快照与账户存在/连接器 → 重复派发（`action_already_dispatched`）→ 账户主体/同意版本 → 预检与远端复核。
- 稳定错误码：缺少提升字段 → `stale_approval`（“批准缺少账户绑定字段，请重新批准”）；批准人 `verified`/actor id/surface 不一致 → `actor_mismatch`；social 批准与计划主体或同意版本漂移 → `stale_approval`（“批准与当前账户绑定不一致”）；课程批准与当前账户主体漂移 → `account_subject_mismatch`；课程同意版本漂移 → `consent_missing`；批准期限 `now >= expires_at` 或无效时间 → `approval_expired`；social 旧批准缺少 `expires_at` → `stale_approval`（“批准缺少期限，请重新批准”）。
- 旧格式批准可就地升级：social `approve` 接受 `prepared | approved`，在原记录上更新 `revision + 1`；课程“已批准且未过期”守卫只在批准已含提升字段时阻止重复批准。重新批准不改变 `approved_by` 语义，派发仍需重新通过绑定检查。
- 内嵌批准 JSON 的严格 schema 接受上述可选字段（`consent_version` 为 >= 1 整数）。这是同版本可选字段，不新增表或迁移，`DOMAIN_DB_SCHEMA_VERSION` 仍为 **22**；旧行缺少字段照常解析。
- 批准上下文投影在有提升字段时把 `actor`、`account_subject`、`policy_consent`、`expiry` 报告为 `source: "approval"` 并按实际一致性置 `matched`，同时补充 `approver_surface` 与 `approval_expires_at`；nonce 仍为 `none`（E1-d-28 起改为按批准引用的 private 对象报告，见 8.24），verdict 仍可能因 nonce 缺失落为 `incomplete`。
- 本契约不引入单次 nonce（由 E1-d-28 补齐，见 8.24），也不引入 `policy_version`（没有策略来源；由 E1-d-29 以 host 策略常量补齐，见 8.25）。批准仍是 `approved_by: "local_user"` 的本机批准，不改变能力门、账户授权、连接器调用次数、`intent_recorded`/`dispatching` 顺序或 `unknown` 只核对不重发语义。

### 8.24 内嵌批准 nonce 绑定（E1-d-28，已实现）

social 与课程的批准增加可选 `nonce_ref`，指向 host 在批准签发时生成的 private `approval_nonce` 对象。缺少引用的旧批准仍可读取、投影与重新批准，但不能授权新的派发。

```text
SocialReactApproval / CourseUploadApproval / CourseSubmissionApproval =
  { ...既有字段,
    nonce_ref?: ObjectRef,          # object_kind = "approval_nonce",
                                    # sensitivity = "private"
    consumed_at?: Instant }
```

- 签发：三个 `approve` 路径在同一事务内用 `insertPrivateObject` 写入内容为 `ids.next("nonce")` 的 private 对象，并把返回的 `ObjectRef` 写入批准。重新批准（含 social/课程就地续签）每次生成新对象；旧 nonce 不再被任何批准引用。
- 派发核验：social 在计划期限与批准期限之后、账户/连接器/摘要重算之前；课程在批准期限之后、文件/快照/账户/连接器检查与任何远端调用之前。缺失引用、种类/敏感度不符、对象不存在/版本不符或内容为空都返回 `stale_approval`（“批准缺少单次 nonce/已不可用/引用无效，请重新批准”）。
- 恢复：批准幂等短路（social 提前返回、课程“已批准且未过期”）同时要求 nonce 对象仍可用；对象丢失时允许重新批准并在原记录上更新（revision+1），随后派发需重新通过全部检查。
- 单次性：nonce 不单独记账，也没有独立消费状态。批准最多消费一次由既有 `consumed_at` 与派发意图唯一键保证；`nonce_reused` 错误码不新增使用。nonce 明文只存在于私有对象，不进入日志、通知、投影输出、派发结果或错误消息。
- 投影：`nonce` 字段在引用存在且对象可用、批准未消费时报告 `source: "approval"` 且 `matched: true`；缺失引用或对象不可用时如实报告 `source: "none"`。投影只读取对象存在性与内容长度，不读取或输出明文。
- 内嵌批准 JSON 的严格 schema 接受可选 `nonce_ref`（复用对象引用 schema）。这是同版本可选字段，不新增表或迁移，`DOMAIN_DB_SCHEMA_VERSION` 仍为 **22**；旧行缺少该字段照常解析。
- 本契约不引入独立 nonce 台账、设备挑战或 `policy_version`（后者由 E1-d-29 补齐，见 8.25）；邮件 `ActionApproval` 的 `nonce_ref`/`approval_nonce_ref` 与设备 challenge 校验未改变。旧数据读取兼容不等于放宽写权限，不改变能力门、账户授权或真实平台可用性。

### 8.25 内嵌批准策略版本绑定（E1-d-29，已实现）

social 与课程的批准增加可选 `policy_version`，标识批准签发时的 host 外部写安全策略版本。缺少版本的旧批准仍可读取、投影与重新批准，但不能授权新的派发。

```text
SocialReactApproval / CourseUploadApproval / CourseSubmissionApproval =
  { ...既有字段,
    policy_version?: integer,       # >= 1；来源为 host 常量
    nonce_ref?: ObjectRef,
    consumed_at?: Instant }
```

- 来源：`contracts/action.ts` 的 `EMBEDDED_APPROVAL_POLICY_VERSION = 1`。它是 host 常量，不是 `AutomationPolicy.revision`，不是计划/账户字段，也不来自外部内容；策略升级即递增常量，此后旧批准失败关闭。
- 签发：三个 `approve` 路径写入当前常量值。批准幂等短路（social 提前返回、课程“已批准且未过期”）额外要求策略版本当前，所以旧批准或策略漂移的批准可在原记录上重新批准（`revision + 1`，并签发新 nonce）。
- 派发核验：`assertEmbeddedApprovalPolicyVersion` 在批准人检查之后、期限与 nonce 检查之前比较。缺少字段 → `stale_approval`（“批准缺少策略版本，请重新批准”）；存在但不同 → `approval_invalidated`（“安全策略已更新，请重新批准”）。两类失败均连接器 0 次、派发 0 行，计划保持 `approved`。
- 投影：`policy_consent` 绑定同时要求 `consent_version` 与 `policy_version` 存在且都匹配当前值；缺失时报告 `source: "none"`，漂移时报告 `source: "approval"` 且 `matched: false`。不新增投影字段。
- 内嵌批准 JSON 的严格 schema 接受可选正整数 `policy_version`。这是同版本可选字段，不新增表或迁移，`DOMAIN_DB_SCHEMA_VERSION` 仍为 **23**；旧行缺少该字段照常解析。
- 本契约只防“策略升级后沿用旧批准”，不对批准内容重新评估，也不替代 actor/账户主体/同意版本/nonce 检查；邮件 `ActionApproval` 的 `policy_version`/`consent_version` 语义未改变，能力门、账户授权与派发顺序不变。

### 8.26 统一目标前置检查只读投影（E1-d-30，已实现）

E1-d-30 在四类台账上增加只读的“目标前置检查”，回答“如果现在派发，本机可验证的前置条件是否仍成立”。它不新增表、字段或迁移，`DOMAIN_DB_SCHEMA_VERSION` 仍为 **23**；不创建/续签批准、不消费 nonce、不派发、不重发，也不访问远端或调用连接器。

```text
workbench.getTargetPrecheck(actor, {
  ledger: email_action | course_upload | course_submission | social_react,
  record_id: string
})
  → TargetPrecheck

TargetPrecheck = {
  ledger, record_id, action_type, plan_state,
  checks: { item, state: pass | fail | not_applicable }[9],
  blockers: Item[],                       # 只含 fail，按固定顺序
  verdict: ready | blocked,
  approval: { state: ApprovalContextState, verdict: ApprovalContextVerdict },
  external_write_attempted: false,
  automatic_retry_supported: false,
  resend_supported: false,
  evaluated_at, updated_at
}
```

- 固定检查顺序：`plan_state`、`plan_window`、`account_present`、`account_active`、`account_service`、`account_subject`、`consent_version`、`approval_binding`、`dispatch_not_started`。`blockers` 只按该顺序列出 `fail`，`verdict` 为 `blocked` 当且仅当 `blockers` 非空。
- `plan_state` 仅当计划为 `approved` 通过；其余状态失败，且不会因“未知可恢复”而放行。
- `plan_window`：`not_before`/`expires_at` 均空 → `not_applicable`；存在但无法解析、`now < not_before` 或 `now >= expires_at` → `fail`。邮件使用计划自身窗口，social 使用计划 `expires_at`；课程计划没有自身窗口，记 `not_applicable`（批准期限由 `approval_binding` 覆盖）。
- 账户项：账户不存在时 `account_present` 失败，`account_active`/`account_service`/`account_subject`/`consent_version` 记 `not_applicable`；账户存在时 `account_active` 仅 `state === "active"` 通过，`account_service` 与台账族（`email`/`social`/`course`）相等，`account_subject` 按 `ObjectRef` 相等、`consent_version` 按数值相等。邮件/social 以计划字段为期望值；课程以批准内的 `account_subject_ref`/`consent_version` 为期望值，没有批准时为 `not_applicable`。
- `approval_binding` 只消费 §8.18 的 `ApprovalContext.verdict`，要求 `bound`；`incomplete`/`drifted`/`expired`/`unavailable` 均为 `fail`。投影只返回批准状态与结论，不重复八字段明细。
- `dispatch_not_started`：邮件在存在回执或计划处于 `dispatch_intent`/`dispatched`/`succeeded`/`unknown` 时失败；social 与课程按各自派发记录是否存在判断。失败只表示“已有派发痕迹，不能再次派发”，不表示结果未知或可重试。
- 入口 actor 复用 `requireLedgerReadActor`；工作台入口要求已解锁，未解锁 `unauthenticated`、其他 actor `actor_mismatch`。未知台账或非法标识 `invalid_request`；目标不存在 `precondition_failed`。
- 输出不含正文、收件人、摘要值、账户 subject、nonce 原文、social 目标对象或课程文件；单次 `store.read`，不写台账/活动/通知，连接器调用为 0。重复查询结果相同。
- 本投影不是授权，也不改变派发：连接器能力门与注册表绑定、远端可达性、账户健康探测、手机入口与派发侧采用均不在本契约内。派发仍在账户锁内重跑既有检查，结果可能比本投影更严格。

### 8.27 类型化最终预览只读投影（E1-d-31，已实现）

E1-d-31 为当时的四类台账提供同一张只读行动卡，回答“用户此刻准备批准/已经批准的是哪一份计划”。后续 `message_send` 已接入同一投影，当前覆盖五类台账；这次接入不新增表、字段或迁移。投影不创建/续签批准、不消费 nonce、不派发、不重发，也不访问远端或调用连接器。

```text
workbench.getFinalPreview(actor, {
  ledger: email_action | course_upload | course_submission | social_react |
          message_send,
  record_id: string
})
  → FinalPreview

FinalPreview = {
  ledger, record_id, action_type, plan_revision, plan_state, plan_digest,
  canonicalization_version?,
  account?: { account_id, connector_id, service, state, consent_version },
  expires_at?,
  content: email | social | course_upload | course_submission | message,
  approval: ApprovalContext,              # 复用 §8.18
  execution: {
    plan_state,
    dispatch_state?,
    dispatch_started: boolean,
    verification: pending | verified | unverified | inconclusive | mismatch,
    notification: pending | delivered | failed | abandoned | not_applicable
  },
  evaluated_at, updated_at,
  external_write_attempted: false
}
```

- `content` 按动作族判别：邮件给目标、公开范围、最终载荷（收件人/抄送/密送/主题/正文）、附件元数据、`not_before`/`expires_at` 与前置条件；social 给平台、目标对象、公开范围与载荷；上传给作业快照、文件快照、总字节与快照摘要；提交/重交给模式、作业快照、基线、可选 `supersedes` 与文件；消息给平台、会话目标、可见范围、`message.send`/`message.reply` 最终载荷与期限，回复保留 `in_reply_to_message_id`。附件只含 `attachment_id`、文件名、类型、字节数与摘要，不含 `content_ref` 或字节。
- `plan_digest` 是批准绑定的摘要：邮件/social/消息为规范化载荷摘要，课程为计划摘要；页面不能把课程计划摘要当作单个文件的摘要。`expires_at` 是计划当前期限：邮件/social/消息取计划期限，课程取内嵌批准期限；它不是远端作业截止时间。
- 邮件 `preconditions` 的 `subject_matches` 原始值含账户主体对象引用，投影统一替换为 `matched`；其余前置条件保持 `{ item, value }`。
- 邮件载荷在读取时重新计算 `actionDigest`，与计划摘要不一致返回 `payload_digest_mismatch`，不渲染半份内容。
- `execution.dispatch_started` 只看本地事实：邮件在回执存在或计划处于 `dispatch_intent`/`dispatched`/`succeeded`/`failed`/`unknown` 时为 true；social/消息在派发记录存在或计划处于 `succeeded`/`failed`/`unknown` 时为 true；课程只在派发记录存在时为 true。它为 true 不表示可以重试。
- 核验优先级为回执核验、派发核验、已开始但无核验记录 `inconclusive`、未开始 `pending`。课程多文件上传按 `unknown` > `intent_recorded` > `failed` > `succeeded` 聚合，与维护投影共用同一纯规则。课程通知固定 `not_applicable`；邮件/social 取 `action` 来源最新投递。
- 账户摘要只含 id、连接器、服务族、状态与同意版本；账户行缺失时省略，不从计划猜测。`approval` 直接复用 §8.18 的只读投影，不重复解释八字段绑定。
- 工作台入口要求本机解锁：未解锁 `unauthenticated`、其他本机 actor `actor_mismatch`、已配对设备 `forbidden`；服务本身与只读台账投影同级，接受 `requireLedgerReadActor`（本机或已配对设备），手机入口见 §8.28。未知台账或非法标识 `invalid_request`；目标不存在 `precondition_failed`；严格 schema 拒绝额外字段，不接受 `safe_ref` 或跨台账回退。
- 单次 `store.read`，不写台账/活动/通知，连接器调用为 0。输出不含 nonce 原文、账户 subject 对象标识、载荷/摘要对象标识或附件字节；正文、收件人、目标对象与文件元数据只在本机已解锁工作台或已认证手机会话返回，不进入日志、通知或普通记忆。
- 本投影不是授权，也不改变派发：HTTP 传输、远端可达性、账户健康与连接器能力门均不在本契约内；派发仍在账户锁内重跑既有检查。NEXT-02 已让**邮件**、**social** 与**课程上传/提交（含重交）**派发在既有预检之后、写意图之前调用同一目标前置检查与最终预览（未就绪 `precondition_failed`、已开始 `action_already_dispatched`、摘要不一致 `payload_digest_mismatch`，零写入/零调用）；social 因只读投影不能在派发事务内嵌套执行，复核位于锁内两段事务之间，写意图前重新校验。消息派发继续使用消息台账自身的锁内批准、载荷与 intent-before-call 检查，并接受统一批准上下文、最终预览和目标前置检查的同一结果语义。

### 8.28 手机只读行动卡路由（E1-d-32，已实现）

E1-d-32 把 §8.27 的只读最终预览开放给已认证的手机私密工作台：深链只携带台账类型与安全引用，宿主先按 §8.16 解析真实记录，再返回同一张行动卡。当时不新增表、字段或迁移；课程入口与课程引用由 E1-d-33 补齐（§8.29），补齐后 schema 为 **24**；NEXT-03 切片 1 因挑战表重建升到 **25**（§8.30），与本路由无关。E1-d-32 本身不批准、不派发、不重发、不写通知。

```text
GET /mobile/ledger/{ledger}/{link_ref}/preview
  ledger: email_action | course_upload | course_submission | social_react
  → 200 { preview: FinalPreview }              # 与 §8.27 同一形状
```

- 会话由 `MobileHttpBoundary.authenticate` 验证；无 cookie 或会话无效 401，且不返回任何台账内容。actor 由宿主从会话 `device_id` 构造为 `paired_device`，不接受路径、查询参数或请求体自报身份。
- 路径与两段式深链路由分开解析：只有恰好 `{ledger}/{link_ref}/preview` 三段才匹配；编码非法、段数不符或未知后缀返回 404，不因坏路径暴露对象是否存在。
- 先调用 §8.16 的 `LedgerLinkService.resolve`：未知台账 `invalid_request`（400）、跨台账引用 `precondition_failed`（409）、引用不存在 `precondition_failed`（409）；课程台账按自身 `safe_ref` 解析，旧行缺引用同样 409，不尝试按记录 id 代查或回退其他台账。
- 解析成功后才调用 §8.27 的最终预览，使用解析出的真实 `record_id`；返回与工作台一致的 `FinalPreview`（含正文、收件人、social 目标、课程文件元数据），因为手机私密工作台在设备解锁后本就允许查看完整预览。响应不含 nonce、账户 subject 对象标识、载荷/摘要对象标识或附件字节。
- 入口只读：单次 `store.read`，不创建批准、不消费 nonce、不写派发意图或通知、不重发；邮件/social/课程连接器调用均为 0。
- 手机路由不授予批准或执行权限；批准与派发仍走既有手机挑战/批准/派发路由或本机工作台，并各自重新校验会话、CSRF、revision 与一次性挑战。
- 未覆盖：推送/深链生成、真实 HTTPS 监听与派发路径采用最终预览；课程引用与入口见 §8.29。

### 8.29 课程台账安全引用与手机课程行动卡（E1-d-33，已实现）

E1-d-33 给课程上传/提交计划补不透明 `safe_ref`，使 §8.16 深链与 §8.28 手机行动卡覆盖课程台账。schema 由 **23** 升至 **24**：两张课程计划表各 `ALTER TABLE ... ADD COLUMN safe_ref TEXT`（可空），并各建部分唯一索引（`WHERE safe_ref IS NOT NULL`）；不回写历史迁移，也不回填旧行。

```text
CourseUploadPlan.safe_ref?: ActionRefId        # 新计划必生成；旧行为缺省
CourseSubmissionPlan.safe_ref?: ActionRefId    # 同上，重交沿用同一生成

GET /mobile/ledger/course_upload/{safe_ref}/preview      → 200 { preview: FinalPreview }
GET /mobile/ledger/course_submission/{safe_ref}/preview  → 200 { preview: FinalPreview }
```

- 计划创建时由 host 标识生成器写入 `safe_ref`；更新语句不触碰该列，引用一经写入稳定。
- 解析只按各自 `findCourse*PlanBySafeRef`；旧课程行没有引用时返回 `precondition_failed`（409），不回填猜测值、不按 `plan_id` 代查、不跨台账。
- 摘要 `action_type` 为 `course.upload` / `course.submit` / `course.resubmit`；上传聚合多文件派发状态，提交读取单派发；`notification` 固定 `not_applicable`；`needs_attention` 只取 `unknown` / `failed` / `intent_recorded`（课程核验在派发后恒为 `inconclusive`，不据此误报）。
- 摘要不含文件名、文件摘要、远端文件/提交 id、基线、批准或 nonce；手机预览的 `FinalPreview` 与 §8.27 同形，允许课程文件元数据，但仍不含 nonce、账户 subject、载荷/摘要对象标识或附件字节。
- 路由只读：不批准、不消费 nonce、不写派发意图/回执/通知、不重发，三类连接器调用为 0。
- 未覆盖：旧课程行的引用补齐（需显式迁移策略）、课程统一核对、推送/深链生成、真实 HTTPS 监听、派发路径采用最终预览与目标前置检查。

### 8.30 挑战主体与多台账设备批准接缝（NEXT-03 切片 1–3，已实现）

NEXT-03 把配对手机的挑战/批准能力从邮件计划扩展到 social 互动计划（切片 1）、课程提交计划（切片 2），并在切片 3 开放手机页面与 HTTP 路由。挑战表此前通过 `plan_id` 外键只服务 `action_plans`；schema 由 **24** 升至 **25**，重建 `approval_challenges` 以移除该外键并显式记录挑战所属台账；随后由 **25** 升至 **26** 再次重建，把课程提交加入允许主体；切片 3 不新增表、字段或迁移，schema 保持 **26**：

```text
# SQLite v26（再次重建 approval_challenges）
ApprovalChallenge
  subject_kind: email_action | social_react | course_submission   # NOT NULL CHECK
  ...
  FOREIGN KEY (device_id) REFERENCES devices(device_id) ON DELETE CASCADE
  # 不再有 FOREIGN KEY (plan_id) REFERENCES action_plans(plan_id)
索引：(device_id, state)、(subject_kind, plan_id)
```

- v25 新列的旧行写为 `email_action`，v26 原样保留既有 `subject_kind`；不按 `plan_id` 猜测 social 或课程台账，也不回填不存在的计划。旧程序不打开 v26，回退需先恢复 v25 副本。
- 挑战摘要版本升为 v2，`subject_kind` 计入摘要；邮件挑战不能交给 social 或课程批准，反之亦然。跨台账挑战返回 `challenge_invalidated`。
- 新增应用服务方法与手机 HTTP 路由（切片 3 已开放）：

```text
requestSocialApprovalChallenge(actor, input)       → SocialDeviceApprovalPreview
approveSocialPlan(actor, input)                    → SocialDeviceApprovalResult   # 合成 assertion
approveSocialPlanWithWebAuthn(actor, input)        → SocialDeviceApprovalResult   # 真实断言
dispatchApprovedSocialPlan(actor, input)           → SocialReactDispatchOutcome  # 独立请求
requestCourseSubmissionApprovalChallenge(actor, input) → CourseSubmissionDeviceApprovalPreview
approveCourseSubmissionPlan(actor, input)          → CourseSubmissionDeviceApprovalResult  # 合成 assertion
approveCourseSubmissionPlanWithWebAuthn(actor, input)  → CourseSubmissionDeviceApprovalResult  # 真实断言
dispatchApprovedCourseSubmissionPlan(actor, input) → CourseSubmissionDispatch  # 独立请求
```

- social 预览含计划 id/revision、`safe_ref`、平台、目标、可见范围、载荷、`payload_digest`、状态与期限；课程提交预览含计划 id/revision、可选 `safe_ref`、模式、账户、远端课程/作业 id、作业快照、基线、可选覆盖目标、文件元数据、`plan_digest` 与状态。两者均不含批准 nonce、账户主体引用或附件字节，课程预览也不含本地文件路径。`effect` 固定 `approve_plan_only`，`dispatch_requires_separate_request` 为 `true`。
- 挑战只由已配对且状态 active 的设备请求；同一计划/revision 的未过期挑战复用，其他 `issued` 挑战失效并记活动。批准在同一事务内消费挑战并签发 `paired_device` 内嵌批准（绑定 nonce、同意版本与批准期限）；失败按计划缺失/过期 `precondition_failed`/`action_expired`、设备或主体不符 `actor_mismatch`、已失效 `challenge_invalidated`、已过期 `challenge_expired`、已消费按 assertion 区分 `assertion_replayed`/`challenge_consumed`、revision 漂移在验签前 `revision_conflict`、载荷或账户主体漂移 `challenge_invalidated`。失败均连接器 0 次、派发 0 行，计划保持原状态以便重新批准。
- 派发是独立请求：重读计划并要求 `approved`、批准人设备一致、`consumed_at` 为空、批准未过期，再交给对应服务在账户锁与事务内复查批准绑定/nonce/摘要。social 已执行计划返回 `action_already_dispatched`，其余漂移返回 `stale_approval`/`approval_consumed`/`approval_expired`/`actor_mismatch`；课程提交在派发事务内复查账户主体、同意版本与连接器匹配，同意版本漂移返回 `consent_missing`。
- 切片 3 的手机路由按台账前缀隔离：`/mobile/social/plans/{plan_id}` 与 `/mobile/course-submission/plans/{plan_id}` 各提供 `GET /`（JSON 预览）、`GET /page`（服务端渲染私密页）、`POST /challenge`、`POST /approve`、`POST /dispatch`。路径段只做严格单段解码，空 id、含斜杠或非法百分号编码返回 404；不把课程 id 交给邮件/social 路由，也不从邮件批准推导其他台账。台账关注页的“打开详情”链接经 `/mobile/ledger/{ledger}/{safe_ref}/page` 服务端解析到同一预览；课程上传返回 `precondition_failed`，不提供批准。
- 页面 meta 只携带 CSRF、计划路径、计划 id/revision 与 `pi-dispatch-ready`；内嵌批准没有 `approval_id`，页面不伪造。同源脚本按 `pi-plan-path` 拼接操作路径，批准后才允许派发；页面不内联脚本，CSP 保持 `script-src 'self'`。页面与 JSON 均不含 nonce、账户主体引用、课程本地路径或附件字节。
- 批准与派发仍是两个独立请求：`/approve` 只签发计划批准，`/dispatch` 必须另发并携带 `expected_revision`；服务端始终用 URL 中的计划 id 覆盖请求体，客户端不能跨台账改派。批准后计划 revision 前进一格时，页面仍以 `pi-dispatch-ready=1` 表示“本设备有可用批准”，但不等于已派发。
- 手机错误映射补充 `stale_approval`、`approval_consumed`、`approval_invalidated`、`payload_digest_mismatch` 为 409；漂移重放不得落到 500 或触发连接器。
- 未覆盖：课程上传的设备批准（需要宿主提供本地文件路径，Canvas 清单只声明 `course.read`）、真实手机/认证器验收、把邮件设备批准推导为其他台账已支持。挑战重建与切片 3 路由不改变能力门、真实账户授权或派发检查顺序。

<a id="next-03-mobile-detail-receipt"></a>

课程提交派发后，`GET /mobile/course-submission/plans/{plan_id}` 与 `/page` 读取 `receipt: { dispatch_state, needs_attention, updated_at, can_reconcile? }`。有可核验的平台回执、当前设备为原批准设备且宿主装配核验服务时，原回执提供「核验结果」。`intent_recorded`、`unknown`、`failed` 标记需关注；`succeeded` 显示已核验。打开详情读取本地记录，点击核验才按 §259 发起查询。派发记录存在后，详情不再提供执行按钮。

### 8.31 手机台账通知重试入口（NEXT-01 切片 4，已实现）

NEXT-01 切片 3 的台账关注页此前只对通知状态“显示”，没有重送入口。切片 4 在既有 §8.13 维护投影与 Delivery 重试之上开放一个手机路由：只重送同一安全 Delivery，不重新执行原业务动作，也不切换通道。不新增表、字段或迁移，schema 保持 **26**。

```text
POST /mobile/ledger/notification/retry
  headers: __Host-pi_mobile Cookie, x-pi-csrf, Origin
  body: { ledger: email_action | course_upload | course_submission | social_react,
          record_id: string }        # 1–256 字符，不含控制字符
  → 200 { result: LedgerNotificationRetryResult }
```

- 会话由 `MobileHttpBoundary.authenticate` 验证，actor 由宿主从会话 `device_id` 构造为 `paired_device`；缺 cookie/会话无效 401，缺 CSRF 或 origin 不符 403。本机 `NotificationService.retryNotification` 的 actor 门不变，另加 `retryFromDevice` 仅接受已配对设备；两者共用同一私有重试实现。
- 客户端只给台账类型与记录 id，不能给 `delivery_id`、通道、收件人或载荷。服务端先校验记录归属该台账（邮件 `findActionPlan`、social `findSocialReactPlan`），再按 `source_kind = "action"` 与记录 id 取最新 Delivery；跨台账记录返回 `precondition_failed`（409），不会回退到其他台账。
- 课程上传/提交返回 `{ outcome: "unsupported", reason: "no_notification_retry" }`；无任何 Delivery 返回 `{ outcome: "unsupported", reason: "no_delivery" }`。两者均 200，不写库、不调用连接器。未知台账或非法 `record_id` 为 `invalid_request`（400）。
- 实际重试交给既有 Delivery 状态机：`delivered` 幂等返回当前状态；`abandoned`/已过期返回 `delivery_expired`（410，过期同时标记 `abandoned`）；`delivering` 返回 `precondition_failed`；其余重置为 `pending` 后只投递该 Delivery，认领时 `attempts + 1`。投递失败仍按原次数与期限约束收敛，不自动重发、不换通道，也不调用邮件 `send` 或 social `react`。
- 成功结果为 `{ outcome: "retried", ledger, record_id, notification, delivery_state, attempts, next_retry_at?, updated_at, reexecuted: false }`；不含 Delivery id、来源 id、模板 id、收件人、主题/正文或载荷。`reexecuted: false` 明确区分“只重送通知”与“重新执行动作”。
- 关注页只在维护投影 `allowed_actions` 含 `retry_notification`（存在最新且非 `delivered`/`abandoned` 的 Delivery）时渲染“重发通知”按钮；无可用投递时只显示状态。同源脚本提交后显示结果并重新加载，`delivery_expired` 提示已过期、需重新加载，不自动重试。
- 路由只重送通知；不新增批准、不消费 nonce、不写派发意图或业务回执，不扩大 §8.13/§8.17 的核对权限，也不改变 §9.1.2 通知深链的权限语义。

### 8.32 手机草稿修订与旧绑定失效（NEXT-01 切片 5，已实现）

切片 4 之后的手机端仍只能查看计划，不能修改来源草稿。切片 5 在既有草稿台账与计划 `draft_binding` 之上开放三个已认证入口：读取草稿私密预览、读取草稿修订页、提交主题/正文修订。不新增表、字段或迁移，schema 保持 **26**。

```text
GET  /mobile/drafts/{draft_id}        → 200 { draft: MobileDraftPreview }
GET  /mobile/drafts/{draft_id}/page  → 200 text/html（服务端渲染修订页）
POST /mobile/drafts/revise
  headers: __Host-pi_mobile Cookie, x-pi-csrf, Origin
  body: { draft_id, expected_revision, subject, body }
  → 200 { result: MobileDraftReviseResult }
```

- 三个入口都要求有效会话并由宿主按会话 `device_id` 构造 `paired_device` actor；本机 actor 调用服务方法为 `forbidden`。不安全 POST 另要求同源 Origin 与 CSRF。路径只接受单个草稿 id，空 id、含斜杠或非法百分号编码 404。
- 输入严格为 `{ draft_id, expected_revision, subject（1–998 字符）, body（1–1,000,000 字符） }`；额外字段拒绝。服务端只替换主题与正文，收件人、抄送、密送、线程/回复目标、可见范围与附件字节全部从当前修订继承，客户端不能借修订改写目标或附件。
- 修订事务内先重读草稿并做 `revision` CAS（不匹配 `revision_conflict`，409），再要求账户存在、可用、主体引用与同意版本与草稿一致（漂移 `account_subject_mismatch`/`consent_missing`）；随后校验当前修订的载荷摘要与附件字节，生成新的规范载荷、`payload_digest` 与本地预检（`checked_revision` 为新 revision），以 CAS 写回草稿并追加 `draft.revised`。
- 同一事务内让所有绑定该草稿计划的 `issued` 批准与开放挑战失效：批准改为 `invalidated`，挑战推进 revision 并写 `device.challenge_invalidated`；只要有任一项失效，追加一次 `draft.bindings_invalidated`（target 为草稿，计数为批准+挑战）。计划本身不删除、不取消、不改写 `draft_binding`，旧版本仍可审计。
- 计划预览新增可选 `draft: { draft_id, plan_draft_revision, current_revision?, state: current | stale | missing }`；`stale` 表示草稿 revision 或摘要已变化，`missing` 表示草稿已被丢弃。`GET /mobile/plans/{plan_id}/page` 在 `stale`/`missing` 时显示“内容已变化，必须重新加载预览”，服务端直接给批准/执行按钮加 `disabled`，同源脚本再按 `pi-draft-state` 兜底禁用。
- 邮件、消息发送或回复、课程提交或重交的批准、独立派发和原回执核验可请求 `X-Pi-View`，对应值分别为 `email-plan`、`message-plan`、`course-submission-plan`。宿主完成原操作后复核当前会话与原计划的读取权限，在原 JSON 响应中附带可选 `plan_html`。片段复用同一受认证详情的渲染器，包含最新回执、当前动作和页面元数据。若响应中没有片段或派发回包中断，客户端只读原详情核对。原 JSON 状态字段及低敏通知仍沿用各自投影。批准边界和幂等规则沿用，无数据库迁移。
- 服务端接口层同时失败关闭：`stale`/`missing` 计划请求新挑战、用旧挑战批准或走 WebAuthn 批准均返回 `payload_digest_mismatch`（409）；即使绕过批准检查，派发前置的 `assertDraftStillCurrent` 仍以 `payload_digest_mismatch` 或 `precondition_failed` 阻止旧计划执行。已失效批准在设备派发前置先返回 `approval_invalidated`。
- 草稿预览返回收件人、主题、正文、可见范围、线程/回复引用、附件摘要、本地预检与绑定计划列表；不返回账户主体引用、载荷/摘要对象 id、nonce 或附件字节。修订结果只含 `draft_id`、新 `revision`、绑定计划数、失效批准/挑战数与 `dispatch_calls: 0`、`remote_effects: "none"`；安全日志只含草稿 id、revision、附件数与设备 id，不含主题、正文、收件人或附件名。
- 该切片不调用任何连接器，也不自动为旧计划或新 revision 生成新计划；用户仍需从修订后的草稿重新执行最终预览与批准。

### 8.33 手机脚本完整性与缓存策略（NEXT-01 切片 6，已实现）

手机页面只加载同源静态脚本 `/mobile/app.js`。切片 6 把脚本字节的 SHA-256 摘要固定为页面完整性属性，并把脚本缓存从“禁止保存”改为“保存但每次使用前必须回源校验”；页面与 JSON 仍完全禁止缓存。不新增表、字段或迁移，schema 保持 **26**。

```text
GET /mobile/app.js
  → 200 text/javascript; charset=utf-8
    Cache-Control: no-cache
    ETag: "sha256-<base64>"
    X-Content-Type-Options: nosniff
    Referrer-Policy: no-referrer
    body: 与摘要完全一致的脚本字节

  带 If-None-Match（强/弱标签、逗号列表或 `*`，按弱比较命中）
  → 304，无正文，保留 ETag 与 Cache-Control
```

- 摘要由脚本文本在模块加载时计算，不作为独立配置；任何脚本改动都会同时改变 `integrity` 与 `ETag`。摘要只描述公开静态脚本，不含账户数据、正文或凭据。
- 所有手机页面（公开登录页、首页、计划/草稿/台账/课程页面）只引用这一处同源脚本，并写入与服务端返回字节一致的 `integrity="sha256-…"`；页面不含内联脚本、第二处 `<script>` 或外部脚本地址。CSP 仍为 `script-src 'self'`。
- 若中间缓存或代理返回与摘要不符的脚本，浏览器按 SRI 拒绝执行，页面退化为不可操作，而不是运行被替换的脚本；服务端不提供降级加载或备用来源。
- 缓存策略：页面与 JSON 继续 `no-store`；脚本允许客户端保存但每次使用前必须回源（`no-cache` + ETag），命中 304 时不重发正文。脚本变化后 ETag 变化，旧副本不能在校验后被继续使用。不引入 service worker、版本化 URL、长时限 `immutable` 缓存或离线镜像。
- 该切片只改变静态资源响应头与页面 `<script>` 属性，不改变会话、CSRF、批准、派发、核对、通知重试或连接器语义。

### 8.34 待处理列表跨台账合并（NEXT-03 切片 4，已实现）

NEXT-03 切片 3 的手机首页与 `GET /mobile/pending` 此前只投影邮件计划；social 与课程提交虽已有独立批准/派发路由，却不会出现在待处理列表，用户无法从手机入口发现。切片 4 在既有只读投影上增加跨台账聚合，不新增表、字段或迁移，schema 保持 **26**。

```text
GET /mobile/pending
  → pending.items[]:
      pending_ref: string
      ledger: email_action | social_react | course_submission
      plan_id: PlanId | SubmissionPlanId   # 按 ledger 解释命名空间
      action_type: ActionType | social.react | course.submit | course.resubmit
      revision: integer
      state: 对应台账的计划状态
      pending_kind: approval | dispatch | verification | in_flight
      effect: approve_plan_only | dispatch_separately | query_only | none
      expires_at?: string                  # 课程提交可缺省
      needs_attention: boolean
      open_challenge_id?: string
```

- 契约新增 `MOBILE_PENDING_LEDGERS`（`email_action`/`social_react`/`course_submission`）；每项必须带 `ledger`，调用方不能把课程计划 id 当作邮件计划 id。`expires_at` 改为可选：邮件与 social 始终给出计划期限；课程提交计划本身没有期限，只有内嵌批准可能带 `expires_at`，缺失时不伪造。
- social 投影：`prepared` 且计划未过期 → `approval`/`approve_plan_only`；`approved` 且有派发记录时，`dispatching` → `in_flight` 并要求关注，`unknown` → `verification` 并要求关注，`succeeded`/`failed` 不再出现；`approved` 无派发记录时，计划过期则隐藏，批准已消费但无派发记录投影为 `verification` 并要求关注（不重新给出批准），批准不可用 → `approval`，批准人设备与当前设备不符 → `dispatch` + `effect: "none"` + 关注，否则 → `dispatch`/`dispatch_separately`；计划 `unknown` → `verification`，终态隐藏。
- 课程提交投影与 social 同构：`prepared` → `approval`；`approved` + `intent_recorded` → `in_flight`、`unknown` → `verification`，两者均要求关注，`succeeded`/`failed` 隐藏；无派发记录时，批准已消费 → `verification` + 关注，批准不可用 → `approval`，批准可用时 → `dispatch`（批准人设备不符则 `effect: "none"` 并要求关注）；`discarded` 隐藏。`action_type` 按计划 `mode` 区分 `course.submit`/`course.resubmit`。
- `pending_ref` 取计划 `safe_ref`；课程旧行缺 `safe_ref` 时回退 `plan_id` 让列表保持可见，台账深链仍按安全引用规则失败关闭。开放挑战只在挑战仍处于 `issued`、未过期且仍绑定当前计划 revision/摘要时显示。未装配 social 或课程提交服务端点时不聚合该台账，避免给出打不开的详情页。
- 课程上传仍不进入通用待处理列表。单文件合成上传的独立设备批准入口由[切片 5](#mobile-course-upload-l0)提供，本地文件路径仍由宿主绑定。
- 排序确定：`expires_at` 升序（缺失按空串排在最前），再按 `pending_ref`，最后按 `plan_id`。列表仍只含安全字段，不含邮件正文/收件人、social 目标对象 id、课程作业名/文件名/摘要或本地路径。
- 手机首页按 `ledger` 生成详情链接：邮件 `/mobile/plans/{plan_id}/page`、social `/mobile/social/plans/{plan_id}/page`、课程提交 `/mobile/course-submission/plans/{plan_id}/page`；无期限项显示“无独立期限”。页面不批准、不派发、不创建挑战、不重发，连接器调用为 0。

<a id="mobile-course-upload-l0"></a>

#### 8.34a 手机课程上传：本机绑定单个合成文件（NEXT-03 切片 5，L0）

本机宿主显式注入 `CourseUploadDeviceService`，绑定一个已准备的单文件计划、本机所选路径、计划 revision、指定设备及其当前 WebAuthn 凭据对象。该绑定只在进程内存中保留，最多 10 分钟；重启不会恢复。已知真实课程连接器不可使用这个入口；读、写与账户均限 `fake-course`，写端仍须声明 `course.upload`。现有启动入口不装配这个服务，包括 GATE-03 邮件宿主；本切片通过合成测试组合根运行，不监听网络。

| 路由 | 请求与结果 |
|---|---|
| `GET /mobile/course-upload` / `/page` | 仅指定已登录设备可读取。展示绑定的账户、课程/作业、文件名、字节数、revision、期限与状态，不返回路径、文件内容或摘要。HTML 与 JSON 使用 `no-store`；首页仅向指定设备显示独立入口，不改变 `/mobile/pending`。 |
| `POST /mobile/course-upload/challenge` | 只接受空 JSON 对象。返回 `preview`，含 `challenge_id`、`challenge_digest`、`plan_revision`、`expires_at`。挑战最多 2 分钟，绑定设备和当前凭据、账户主体及同意/策略版本、计划与文件摘要、固定文件序号 0、origin 与 RP ID。 |
| `POST /mobile/course-upload/approve` | 只接受现有 WebAuthn 批准证明字段。签发前复核指定文件和作业，且在等待后再次校验原会话。批准与签名计数在同一事务写入；挑战成功后作废。返回 `approval.revision`，无上传调用。批准最长 5 分钟且不超过本机绑定期限。 |
| `POST /mobile/course-upload/dispatch` | 只接受 `expected_revision`；路径和序号由宿主提供。沿用上传服务的能力门、账户锁、作业/文件字节复核、账户和批准复核。写意图前再次检查原会话和设备凭据，在同一事务消费批准并记录意图。返回 `dispatch.state`；结果未知时没有重发入口，只能回本机台账核对。 |

所有写入复用同源、Cookie、CSRF 和有界正文检查。换钥后旧 Cookie 及旧本机绑定均不可用。路径和字节不进入台账、手机响应或安全日志；文件字节仅交给合成上传连接器。本切片仅支持单文件计划，[切片 6](#mobile-course-upload-per-file)补齐多文件计划的逐文件路径。真实上传、课程提交/重交、移动设备实际验证单列。数据库 schema 仍为 **36**，没有迁移。停止注入即可关闭新入口；已写入的批准与派发记录留在原台账，不自动重放或删除。

离线证据（[上传与手机回归](../test/application/courseUploadDispatch.test.ts)）：

| 规则 | 验证 | 结果 |
|---|---|---|
| 路径留在本机，批准仅来自指定设备 | 尝试传路径/文件序号、使用另一台手机，检查手机页、私密记录与安全日志 | 路径与序号请求被拒；另一设备获 403；检查的出口均无路径或文件内容。 |
| 文件、作业、计划或会话变化就停止 | 在批准和派发间改变文件、作业及计划；在作业重新读取期间撤销会话；另检查挑战过期与设备换钥 | 均无派发意图、无上传调用；旧会话及换钥后的新会话均不能执行旧批准。 |
| 批准和执行分开，unknown 不重发 | 批准后并发执行两次，连接器调用时检查台账；另注入 unknown 并重放 | 批准时 0 次；正常执行 1 次，连接器调用时意图已持久化；重放返回 409。unknown 保持待核对，仍为 1 次。 |

在隔离家目录和临时目录的 PowerShell 中，从仓库根目录运行以下相关离线回归（11 个文件、152 项通过，类型检查与构建通过）：

```powershell
$files = @('courseUploadDispatch','courseUploadPlan','mobileHttpHandler','mobileHttpBoundary',
  'mobileCourseSubmissionHttp','courseSubmissionDeviceApproval','socialDeviceApproval',
  'deviceApproval','webAuthnDevice','webAuthnLogin','gate03MobileAcceptance') |
  ForEach-Object { "test/application/$_.test.ts" }
node .\node_modules\vitest\vitest.mjs run --no-cache @files
npm run typecheck
npm run build
```

<a id="mobile-course-upload-per-file"></a>

#### 8.34b 手机课程上传从多文件计划逐文件批准（NEXT-03 切片 6，L0）

宿主可为同一合成多文件计划显式指定一个 `fileIndex` 与对应的本机路径，并绑定当前计划 revision 和指定设备。每次装配仍只有一份文件，手机页面与请求格式沿用 §8.34a。WebAuthn 挑战绑定选中的序号。多文件计划的手机批准在其现有 JSON 中记录 `file_index`，派发在读取批准及写入意图的事务中都检查该序号。

批准已消费后，宿主可按当前计划版本选择另一份未派发文件，用户须进行新的预览与批准。一个未消费的批准占用该计划的批准位置。每次派发仍按 `(plan_id, file_index)` 唯一，结果未知的文件保留原记录，只能核对。

| 规则 | 验证 | 结果 |
|---|---|---|
| 批准绑定本机选中的文件 | 多文件计划先绑定序号 1，检查预览并尝试用其批准派发序号 0 | 只显示选定文件，跨文件派发返回 `stale_approval`，无意图、无上传。手机自报序号仍被拒绝 |
| 同一计划逐文件独立批准与单次执行 | 第一份批准消费后显式绑定另一份，验证旧批准不能派发新文件 | 两份文件各按获准的合成字节上传一次，各有一行派发记录。重复请求拒绝 |
| 兼容旧单文件批准 | 用未记录序号的旧批准分别校验单文件和多文件计划 | 单文件仅隐含序号 0；多文件缺序号不能派发。本机批准和派发沿用原流程 |
| 私密载荷留在既有路径 | 检查只显示选中文件名的预览、文件读取记录和既有日志回归 | 手机未收到本机路径或文件字节；派发仍限显式装配的合成连接器 |

SQLite schema 仍为 36，无表迁移。旧数据可直接读取，旧运行时的严格 JSON 读取器无法识别新增的多文件 `file_index`。功能回退可撤销手机装配并保留兼容读取器；回退至旧代码时应使用本切片启用前的测试库副本。真实手机与真实课程接入仍待 GATE-03/GATE-08 统一验收。

[手机上传回归](../test/application/courseUploadDispatch.test.ts)与[批准绑定回归](../test/domain/courseApprovalBinding.test.ts)均通过。相关回归在隔离家目录和临时数据根运行，14 个文件、188 项通过，类型检查和构建通过。

```powershell
node .\node_modules\vitest\vitest.mjs run --no-cache `
  test/application/courseUploadDispatch.test.ts test/application/courseUploadPlan.test.ts `
  test/application/courseFilePreflight.test.ts test/domain/courseApprovalBinding.test.ts `
  test/domain/courseDispatchIntent.test.ts test/application/mobileHttpHandler.test.ts `
  test/application/mobileHttpBoundary.test.ts test/application/mobileCourseSubmissionHttp.test.ts `
  test/application/courseSubmissionDeviceApproval.test.ts test/application/socialDeviceApproval.test.ts `
  test/application/deviceApproval.test.ts test/application/webAuthnDevice.test.ts `
  test/application/webAuthnLogin.test.ts test/application/gate03MobileAcceptance.test.ts
npm run typecheck
npm run build
```

<a id="mobile-agent-request-api"></a>

#### 8.34c 手机向 Pi 发请求与运行控制（NEXT-01，L0）

已配对设备通过以下同源路由操作单条 private 请求：

```text
GET  /mobile/agent/page
POST /mobile/agent
GET  /mobile/agent/{request_id}
GET  /mobile/agent/{request_id}/page
GET  /mobile/agent/{request_id}/continue
GET  /mobile/agent/{request_id}/thread
GET  /mobile/agent/{request_id}/thread/page
GET  /mobile/agent/{request_id}/events
POST /mobile/agent/{request_id}/supplement
POST /mobile/agent/{request_id}/queue/clear
POST /mobile/agent/{request_id}/stop
```

新请求接受 `request_id`、纯文本、可选的 `handoff` 和可选的 `parent_request_id`，服务端固定 origin=`paired_device`、lane=`private`、purpose=`semantic_summary`。父请求必须是当前设备拥有且已经 `settled` 的原请求；`GET /mobile/agent/{request_id}/continue` 返回同一设备的续问输入页，提交仍走 `POST /mobile/agent`。续问是同一 WorkItem 下的新请求和新的 private run：宿主从最近一次已结算的 Pi `header + entries` checkpoint 恢复完整会话，只把本轮输入交给 Pi；旧请求尚无 checkpoint 时，首次续问仅用最多 8 轮、最多 32,000 字符的用户原文与权威答复做一次 bootstrap。内部请求标识、handoff 和工具结果不进入 bootstrap 文本；恢复后的旧工具结果可参与模型上下文，但本轮工具面由宿主显式设置，旧工具不会自动启用。父请求处理中、失败或属于其他设备时零写入；同一 WorkItem 已有在途请求时返回 `run_already_active`。`handoff` 是判别联合：`commitment_candidate` 绑定 `commitment_id + revision`，`email_draft` 绑定 `draft_id + revision`，`action_preview` 再绑定 `ledger + plan_id + revision`；课程提交使用 `submit_plan_*`，其余行动使用 `plan_*`。`GET /mobile/agent/page` 只列出当前仍可用的候选、草稿和行动预览，并把标签与固定原预览路径一起返回。提交时服务端重新解析对象并要求 revision 仍为当前值，失败返回 `precondition_failed`；同一 `request_id` 重试时原文、对象绑定或父请求任一变化返回 `request_id_conflict`。补充只接受 `{text}`，调用当前 run 的 steer；队列撤回接受空对象，调用 Pi `clearQueue()` 丢弃当前 steering/follow-up 队列并保持本轮运行；停止接受空对象，先清空两段排队输入，再调用 abort 并等待终态。路径中的请求标识由服务端使用，客户端不能改绑其他运行。所有写请求仍要求已认证设备会话、同源 Origin 与 CSRF；actor 始终由会话 `device_id` 构造。

补充文本、原始请求和答复不进入安全状态、日志、首页摘要、通知或普通记忆。同一设备重复提交同一 `request_id` 只复用原运行；另一设备读取、补充、撤回队列或停止均返回 `actor_mismatch`。运行结束后再次补充、撤回队列或停止返回 `precondition_failed`。

`POST /mobile/agent` 可通过 `X-Pi-View: agent-request` 请求在原 JSON 受理响应中附带 `request_html`。该片段由原请求页共用的渲染器输出，包含受理视图、标题和必要的页面元数据。浏览器可从同一回包更新当前页面，并连接原请求的事件流。未请求片段时保留 `{ request }` 响应，兼容原详情读取及受理核对。设备会话、同源 CSRF 和请求幂等规则沿用。无数据库迁移。

`POST /mobile/agent/{request_id}/supplement` 接受 `{ text, supplement_id? }`。在同一活动运行里，带同一 UUID 和文字的请求共享一次 Pi 引导受理；同一 UUID 换文字返回 `request_id_conflict`。撤回排队引导后，旧 UUID 的重投仍沿用原受理结果。宿主只在运行内存中保留 UUID、文字摘要和受理结果，运行结算后释放。旧客户端仍可只传 `text`。

手机收到停止回包后按其中的原请求状态显示结果。回包丢失、缺少状态或处理已经结束时，网页改用原请求的只读 GET 核对；配对会话过期可先恢复会话。只有用户再次操作才会提交新的停止请求。GET 与事件流同时发现终态时，原请求页只完成一次页面更新。

`GET /mobile/agent/{request_id}/events` 返回同源 `text/event-stream`，要求当前有效设备会话，并按请求归属同步核验；它不要求 CSRF，因为这是只读 GET，也不会启动或控制 Pi。每个事件带递增 `sequence`，数据为以下判别联合：

```text
snapshot { sequence, state, text, activity?, completed_activities?, progress_age_ms?,
           retry?: { attempt, max_attempts?, delay_ms? },
           input_queue?: { steering, follow_up } }
                                    晚连接或重连时替换临时文本、当前阶段与阶段轨迹
delta    { sequence, delta }        只追加尚未观察到的片段
done     { sequence, request, results_html? }  已持久化原请求视图，随后关闭流
```

`GET /mobile/agent/{request_id}/thread` 返回当前请求和同一 WorkItem 在它之前的轮次，每页最多 50 轮，包含失败和中断状态。没有 WorkItem 的旧轮沿 `parent_request_id` 补齐。同一任务从较早请求继续时，`parent_request_id` 保留用户打开的原请求。Pi 续问和附件工具仍使用此前完成的轮次。`turns` 按请求顺序从旧到新，每轮只含 `request_id`、`input`、`state`、`created_at`、可选 `response` 和 `error_code`。当前设备是唯一归属边界。任一所属 WorkItem 已遗忘时只返回 `{ forgotten: true, turns: [] }`，不读取或返回正文。还有更早的轮次时返回 `truncated: true` 和 `older_request_id`，该标识可交给同一接口读取下一页，没有重复轮次。`GET /mobile/agent/{request_id}/thread/page` 使用同一服务端视图，旧轮默认折叠、当前轮展开，可打开更早一页或各轮原详情。接口不暴露 Pi checkpoint、session、entry、tool-call、工作区路径或工具结果。

增量缓存只在当前进程内存中保留最近 64 KiB，不落盘、不进入日志或通知。浏览器晚连接时先收到完整内存快照，避免漏掉已产生片段；断线重连仍可替换快照。浏览器把同一动画帧内到达的多个 `delta` 合并后一次写入阅读区，首段出现时显示“正在整理答复”；没有动画帧能力的测试环境直接写入。收到快照或 `done` 后，浏览器先清空待写缓冲区。相同渲染保留原有答复节点，有变化时只更新差异块。后续旧帧不能覆盖新快照，已排队的新增量会重新调度。流式片段只用于即时阅读，Pi `message_end` 后的权威正文会以新 `snapshot.text` 替换临时累计；自动重试先清空旧片段并带安全的 `retry` 进度，手机只显示“连接暂时中断，Pi 正在自动恢复”、尝试次数与可选等待时间，不暴露 provider 错误。Pi `queue_update` 到达时只把当前 steering/follow-up 队列长度投影为 `input_queue`，不携带用户补充原文；相同计数不重复推进序号，队列清空后省略该字段。宿主重启或运行已经结束后，事件流不伪造历史增量，直接从持久请求读取并以 `done` 给出最终状态。客户端取消流只取消订阅，不停止 Pi；重复连接不会创建第二次 private run。

`activity` 采用固定值 `conversation`、`documents`、`history`、`workbench`、`review`、`drafting`、`workspace`、`other` 或 `composing`。并行工具显示最近开始且仍在运行的阶段，工具全部结束后转为 `composing`。`completed_activities` 按首次完成顺序去重列出已经过的安全阶段；它只供原请求页显示“此前查看”，不会持久化。`progress_age_ms` 是距最近一次模型文本、工具开始/结束、自动重试或补充队列变化的时间，仅在晚连接快照中非零；它是宿主进展计时，不是心跳或进程存活证明。超过 90 秒时页面提示“较久没有新进展”，保留等待、补充和停止入口；该提示不自动中止、重试、核对或创建第二次运行，新进展到达后立即清除。`retry.max_attempts` 与 `retry.delay_ms` 可缺省，`attempt` 只来自 Pi 的自动恢复事件。重复开始和未知结束不推进序号。SSE 不携带工具参数、结果、调用标识、具体工具名或 provider 错误。阶段、进展时长和恢复进度只存在内存。每条连接以首个快照或终态为基准，重新连接到已结束的请求可以从序号 0 收到 `done`。

成功且未遗忘的 `done` 可带 `results_html`。HTTP 层复用原请求完成页的服务端渲染，只从同一已授权请求视图展示附件入口、结果卡、来源和后续操作。文件仍通过原受保护的预览或下载路由读取，片段不含附件字节。浏览器只更新结果区，缺片段或失败时继续打开原请求页。浏览器在完成前断线，重连接到终态也会收到同样的结果区。无需持久化该片段。

手机端实时连接进入关闭状态时，可用原请求的 `?accepted=1` 检查会话与归属。会话过期时会尝试一次既有 Tailscale 登录入口，该入口在新会话响应中同时返回 `csrf_token`。检查通过后重开同一条事件流。手动刷新同源原请求页时，登录页只携带由服务端核对的原请求路径。跨站导航仍沿用既有入口规则，重新连接不再次受理或执行。

浏览器退到后台或收到断网事件时关闭当前订阅。返回前台或网络恢复时，尚未完成的原请求重新订阅一次；连续到达的恢复事件共享当前连接。宿主在新订阅的首个快照中用当前内存文本刷新排版，同一快照的 HTML 与文本对应。完成状态保留原答复和结果区。

HTTPS 宿主逐段转发 SSE。空等时每 5 秒可以发送一条无正文注释保活，注释没有事件序号。首个事件复用订阅时的会话检查，后续发出内容及空等保活前复查会话有效性。登出、设备吊销或凭据失效后结束旧流。传输使用背压，事件队列用尽 256 KiB 预算时关闭慢连接，由原请求的快照恢复。客户端断开和宿主停机都会释放连接订阅。

schema v41 为 `mobile_agent_requests` 增加可空的 `document_sources_ref_json`。只有成功完成的请求才保存其实际读取的飞书文档标题和规范化 HTTPS 地址，按地址去重且最多 8 篇。请求表只保存私密对象引用，原设备的请求详情和终态事件按需返回 `document_sources`。标题与链接没有进入首页摘要、工具进度事件、日志或通知。链接打开后仍由飞书检查当前权限。旧请求无此字段时按无来源处理。

schema 由 **36** 升至 **50**。v37 新增 `mobile_agent_requests` 与按设备、时间的索引；v38 新增提交前选择的 `mobile_agent_handoffs`；v39 新增 `mobile_agent_artifacts`，记录宿主工具实际写入的私密对象；v40 为请求增加可空 `parent_request_id`；v48 新增 `mobile_agent_work_items`、`mobile_agent_session_checkpoints`，并为请求增加 `work_item_id`；v49 为 WorkItem 增加不透明 `workspace_id`。v50 为 checkpoint 增加可空 `covered_request_id`，记录快照实际覆盖到的已完成请求。WorkItem 保存当前设备主体、状态、工作区身份和稳定 Pi session 标识；checkpoint 表保存会话标识、格式、私密对象引用、entry 数、叶子标识、覆盖轮次和时间。Pi `header + entries` JSON 保存为 `mobile_agent_session_checkpoint` 私密对象，使用独立 8 MiB 上限；其余普通私密对象默认容量边界不变。原文保存为 `mobile_agent_input` 私有对象，权威答复在运行结算时保存为 `mobile_agent_response` 私有对象；请求、输入链接和结果表只保存引用、类型、标识、revision、状态和时间，不复制正文、主题或模型答复。服务启动时先把可信 WorkItem 墓碑幂等重放到 WorkItem 和 checkpoint，再把当前 private 会话无法认领的 `accepted`/`queued`/`running` 记录标成 `interrupted`，错误码 `interrupted_needs_review`，不自动续跑或重发。已结算请求才推进 checkpoint；普通失败、中断和未知外部结果保留上一快照。如果已保存的答复没能写入新快照，续问恢复上一份 Pi 快照，并在既有续问轮数和字数预算内补入之后已完成的用户原文和答复。工具证据仍以 Pi 快照为准，已有文件继续从原请求读取。v49 的旧快照保留原引用，覆盖轮次未知时按完成时间识别明确晚于快照的记录。换快照时删除被替换的旧 checkpoint 对象。回退到只支持 v49 的宿主时使用迁移前备份。

新 WorkItem 绑定宿主从已批准 private `cwd` 派生的 `workspace_id`，数据库只保存不透明身份而非绝对路径。续问必须继续同一身份；配置目录改变后旧任务返回 `precondition_failed` 且零写入，只有新请求建立新 WorkItem。旧 WorkItem 首次续问时惰性绑定当前身份。`PrivateLaneToolContext.workspace_id` 向宿主工具提供同一身份，模型参数不能覆盖。只读清理预览仍只统计既有终态 Inbox、建议、投影、通知和已结算行动；WorkItem、checkpoint、墓碑、未知外部动作、未决证据和待恢复记录都不进入候选。

模型上下文只包含服务端选定对象的安全标签、类型、标识、台账与提交 revision。工具不能把模型自报的对象标识登记为结果；宿主只把本进程工具实际创建成功的私密对象写入 `artifacts` 回调。原请求视图读取时重新解析提交前 `handoff` 和本次 `artifacts`：仍为登记版本时 `link_state="current"` 并给出原预览路径；revision 改变时为 `stale` 并给出当前 revision；对象不存在时为 `missing`。链接只用于打开原预览，不消费批准、不创建派发意图、不修改对象，也不从模型答复文本建立引用。

GATE-03 合成宿主现在只在调用方显式注入 `LaneSessionFactory` 时装配上述服务；未注入时 `/mobile/agent/*` 不出现，宿主也不会创建第二套 Pi 路由。集成回归使用真实 Pi SDK 1.5.2、独立 private/public profile 与 faux provider，从 Tailscale 手机会话提交一条自然语言群聊查询，Pi 自主选择群列表与消息读取工具后读回权威答复；private provider 调用 2 次、cloud provider 0 次。该结果证明宿主接线、工具选择和 lane 归属，不证明真实本地模型、真实 TLS 监听或真实手机体验。

<a id="private-lane-tool-surface-l0"></a>

##### 8.34c-1 private 请求的宿主工具面（2026-11-20，L0）

已装配邮件附件来源和任务结果存储时，`search_private_workspace` 的 `email_attachments` 返回可用邮件的序号、主题、附件序号和名称。Pi 可用 `use_private_email_attachment` 按 `email_index` 和 `attachment_index` 选择本次请求实际找到的邮件。宿主复核设备、邮箱主体、收集项版本及附件来源，沿用现有附件大小限制。`read` 按文件类型复用页码、节、文本位置或本机媒体片段。`attach` 将原字节挂到当前答复，工具只回报文件名和字节数。搜索阶段只查本地记录。后台主动调研沿用原工具面。

`prepare_private_email_reply` 和 `prepare_private_email_forward` 可接受 `source_attachments: [{ index, name }]`。序号从 1 开始，同一序号只可出现一次。宿主在读取前对完整选择核对名称和序号，任一不符即返回 `source_attachment_selection_mismatch`。选择按原邮件顺序写入最终预览，沿用字节限制和原邮件版本复核。`include_source_attachments: true` 仍用于明确携带全部附件，与单项选择互斥。停止请求会取消读取；已取消的请求不生成草稿或计划。

`use_private_email_attachment` 的 `list` 从当前任务最近 8 个前序轮次的已完成记录查找 `email_source`，重验收集项版本和邮箱可用范围，返回最多 10 封仍可用邮件的附件清单。编号仅在当前请求有效，和本轮邮件搜索共用。列出附件只读取本地元数据。实际读取附件后，原邮件进入本轮「本次依据」。旧版本未出现在列表时，Pi 可按当前主题或正文重新搜索。无数据迁移。

应用端口新增 `LaneToolDefinition`、`PrivateLaneToolContext` 与 `OpenPrivateSessionInput.tools`。工具声明只含固定名称、标签、说明、JSON 参数 schema 和文本执行函数；请求体不接受工具名称、schema、账户、URL 或范围，也不能把客户端声明的工具带进 private lane。`MobileAgentRequestService` 在每次设备请求开始时向已登记的工具提供者取当前用户可用的有限工具面，并同时传入宿主固定的 `request_id` 与仅供宿主工具调用的 `record_artifact` 回调，再把同一组工具绑定到该次 private run。Pi 根据自然语言自主选择零个、一个或多个工具；工具在 `steer`/`follow-up` 期间保持不变，run 结束即随内存会话释放。

private 会话仍使用 in-memory `SessionManager`、固定空资源、仅本地 provider。创建后实际工具名必须与宿主传入集合完全一致，持久化标志必须为 false；多提供者产生重名工具时拒绝创建。工具结果作为不可信文本交给模型，不能创建批准、凭据、设备授权或外部写。Pi Extension 不由 private ResourceLoader 自动发现；产品工具与扩展分别管理，扩展只能适配某个已登记能力。

首批工具为：

- `list_feishu_groups`：输入 `{ query?, limit? }`，只列当前主体可见群聊，最多 50 项。
- `search_feishu_group_messages`：输入 `{ query, groups?, start_at?, end_at?, lookback_days?, limit?, max_groups?, max_pages_per_group?, max_result_bytes? }`。Pi 可按问题选择返回命中数、查看群数、每群传输页数和结果预算；宿主硬上限为 31 天、20 个群、每群 4 页、每次 120 KiB。默认最近 7 天、20 个群、每群 1 页、最多 20 条命中和 120 KiB。宿主自动跟随每个群的传输游标并合并命中。只要群、页数、命中或字节预算任一裁剪了搜索范围，就返回 `truncated: true`；此时即使无命中，Pi 也应说明只查了部分消息，可按需增加读取深度或缩小群、时间范围。单聊不自动进入工具面。
- `read_feishu_group_messages`：输入 `{ group_id, start_at?, end_at?, lookback_days?, limit?, max_pages?, max_result_bytes? }`。Pi 可按问题范围选择消息量、传输页数和返回预算；宿主硬上限为跨度 31 天、总量 200 条、4 页、120 KiB。默认最近 7 天、100 条、4 页和 120 KiB，单条最多 8 KiB。只接受 `list_feishu_groups` 或搜索工具返回的当前可见群标识，宿主按传输页自动读取并合并。用于“这个群最近在聊什么”一类上下文问题，不按关键词过滤；达到任一选择或硬上限时返回 `truncated: true`，Pi 应说明结果不完整并按需缩小时间范围。
- `search_feishu_documents`：输入 `{ query, limit? }`，`query` 为 1–200 字符，`limit` 默认 10、上限 80。宿主先核验当前飞书主体，再调用固定只读查询 `POST /open-apis/suite/docs-api/search/object`；Pi 选择的总结果预算超过一页时，宿主按每页最多 20 项自动跟随 `offset`、跨页去重并在结果中回显预算。只返回 `document_id`、标题和支持的文档种类，不返回 `owner_id`、账户标识或正文。搜索只发生在 private run，不写 Inbox、计划、批准或台账。
- `read_feishu_document`：输入 `{ url, max_content_bytes? }` 或 `{ document_id, max_content_bytes? }`。前者只读取用户原话中出现的单篇飞书 `/docx/` HTTPS 链接，后者只读取 `search_feishu_documents` 返回的文档标识；复用既有云文档主体与范围核验。默认最多返回 96 KiB 正文，Pi 可在 8–96 KiB 内按问题降低预算；结果回显实际字节预算并在裁剪时标记 `truncated`。当前只适配 `doc` 类型，读取只发生在 private run，不写 Inbox、计划、批准或台账。
- `get_my_workbench`：输入 `{ items_per_section? }`，先通过既有待处理服务确认当前配对设备仍有效，再返回近期承诺、待确认、需关注和待批准/派发/核对的计数与有界摘要。每段默认最多 8 项，Pi 可按问题选择 1–32 项；结果回显实际段内上限并逐段标记是否裁剪。省略承诺、计划、对象和挑战内部标识；动作只含台账、动作类型、状态、阶段、效果、期限和关注标记。工具只读，不批准、派发、核对或修改任何对象。
- `get_my_pi_activity`：输入 `{ include_recent?, limit? }`。Pi 在用户问“刚才那个任务到哪了”“是不是卡住了”或“还有哪些任务在运行”时，可读取当前设备自己的在途 Pi 请求，并可显式包含最近终态请求。每项只返回 64 字以内的原话摘要、公开请求状态、当前安全工具阶段、距最近实质进展的秒数、排队补充数量和终态错误码；不返回完整 prompt、模型答复、工具参数或结果、工作区路径或内部请求标识。工具先复核设备仍为 active，并在本次请求中登记实际列出的原请求入口；固定 `external_effects="none"`，不能停止、重试、批准、派发、核对或连接平台。
- `get_personal_agent_capabilities`：输入 `{ category?, include_unavailable? }`。Pi 可按对话、个人资料、生产力、外部行动、扩展或主动性筛选，并选择是否包含未配置或停用项。默认返回 `available` 项，同时给出各状态总数。条目来自组合根实际装配，区分 `read`、`local_change` 与 `external_write_approval`；手机语音输入、附件与整机音频转写、语音答复分别报告，某一线路未装配时不能用另一线路的状态代替。结果固定 `availability_scope="host_assembly"`、`live_probe=false`、`external_effects="none"`。活动邮箱数量来自私域库。飞书 OAuth 已知需要重新授权时，已配置的群聊、云文档和消息操作为 `disabled`，并给出恢复说明。访问令牌到期但仍可刷新时沿用已有状态，权限判断留到实际调用。结果省略端点、账户主体、凭据、绝对路径和内部对象标识。
- `get_private_proposals`：输入 `{ time_bucket?, kind?, limit? }`，`time_bucket` 可为今天、未来三天、之后或需关注，`kind` 使用既有六类建议，`limit` 默认 3、上限 20。工具先用既有待处理投影复核当前配对设备，再读取当前仍有效、未稍后、未忽略、未批准的主动提案；每项只返回具体标题、一句话原因、1–3 条已核实事实、1–4 个准备步骤、类别、时间桶与生成时间。结果含时间桶和类别计数，并固定 `approval_effect="prepare_only"`、`external_effects="none"`；不返回提案标识、底层对象标识、批准后请求正文或来源内部字段，也不能批准、稍后、忽略、执行、发送或提交。宿主仅把实际返回的提案登记为当前请求的只读结果卡，原请求页显示「本次找到的提案」；批准、稍后或失效后旧链接不可打开。该工具只进入普通私密对话，不加入后台主动调研自己的工具面，避免提案调研递归读取提案。
- `search_private_workspace`：输入 `{ query, limit?, excerpt_chars? }`，`query` 为 1–200 字符；`limit` 默认 10、可在 1–50 选择，`excerpt_chars` 默认 400、可在 120–800 选择。工具先通过既有待处理服务核验当前配对设备，再直接搜索当前 Inbox、承诺与个人事实；不依赖持久 `search_docs` 的最后重建时间。收录规则与索引重建一致：排除归档/忽略的 Inbox、忽略的承诺，以及抑制/拒绝/过期或被墓碑阻止的事实。每项只返回实体种类、状态、时间与模型选定长度的命中摘录；邮件项另带固定 `source_kind: "email"`，但不返回对象、承诺、计划、修订或远端 message id。宿主把本次选中的邮件来源登记到原请求，最多 10 个；原请求页只提供本地邮件详情入口，revision 变化后显示 stale，删除/归档/忽略后显示 missing。工具只读，不重建索引、不写业务对象、不调用连接器，也不批准、派发、核对或修改任何动作。
- `capture_private_inbox_item`：输入 `{ content }`，`content` 去除首尾空白后为 1–4,000 字符。工具先通过既有待处理服务核验当前配对设备，再创建一条来源 `model_inferred`、信任 `inferred`、状态 `received`、用途 `capture`/`triage` 的私密 Inbox 项；相同 `request_id` 与相同内容重复调用复用原项，不同内容形成独立待整理项。工具不确认事务、不写个人事实、不创建计划/批准/派发/通知，也不调用连接器。结果仅含固定 `saved_for_review` 状态、`inbox_item` 种类、当前状态、提示文本与 `/mobile/pending` 路径，不含正文或 Inbox 内部标识；宿主另行通过 `record_artifact` 登记实际 Inbox 项，使原请求页直接打开。
- `manage_private_inbox`：严格接受 `triage | defer | dismiss | archive` 之一，`target.match_text` 为 1–500 字符，可附私域搜索返回的 `updated_at` 消歧。工具先通过既有待处理服务核验当前配对设备，再按 Unicode NFKC 和连续空白归一化后的内容子串查找唯一来源。`triage` 复用确定性解析并可能创建事务候选；`dismiss` 从 `received` 等初始状态经既有 `triaging` 过渡关闭来源，不解析或创建候选；`defer` 只接受 `received | triaging | failed`；`archive` 只接受 `accepted | converted`。多命中返回 `ambiguous` 且零写入，重复整理或延后返回 `already_applied`。结果只含操作、种类和状态，不返回正文、对象/来源标识或批准信息；成功写入通过 `record_artifact` 关联当前请求，不批准、派发、通知或调用连接器。
- `propose_private_commitment`：输入 `{ title, kind, due_at?, due_timezone?, next_action_text?, project_name?, waiting_for_text? }`。标题和行文本各 1–500 字符且不能含换行；截止时间必须是带秒的 ISO instant，并提供有效 IANA 时区。工具先核验当前配对设备，再落一条 `model_inferred`/`inferred` 私密来源并复用确定性 triage 创建 `candidate` 事务，`field_origins` 全部为 `inferred`。相同请求和输入重试复用原来源/事务，候选确认或推进后重放不重开。工具不确认、开始、完成事务，不创建计划/批准/派发/通知，也不调用连接器；结果只返回事务种类、状态和固定提示，不含标题、下一动作、项目名或内部标识。
- `propose_private_fact`：输入 `{ kind, value }`，`value` 去除首尾空白后为 1–4,000 字符。工具先通过既有待处理服务核验当前配对设备，再固定以 `model_inferred`/`inferred` 来源提出 `candidate` 个人事实，不能由模型指定确认状态、来源信任、来源版本、generation、作用域或用途。相同 `request_id`、种类与内容重复调用复用原候选；候选已由用户确认且内容相同时返回 `already_recorded`，保持确认状态和值不变。工具不确认或纠正事实、不创建 Inbox、计划、批准、派发或通知，也不调用连接器；结果不含事实值、事实标识或来源标识。
- `prepare_private_email_draft`：输入严格为 `{ to, cc?, bcc?, subject, body }`。账户、可见范围、线程目标、事务绑定、附件和计划参数不能由模型指定；宿主只在当前连接器下恰有一个 `active` 邮箱时选择账户，并把草稿可见范围固定为 `private`。相同 `request_id` 与输入以规范化账户和载荷生成确定性草稿标识，重试复用原草稿；草稿已被编辑导致载荷变化时 `request_id_conflict`，不覆盖用户修改。工具先核验当前配对设备，再写入既有 `email_drafts` 与私密 payload；不创建 `ActionPlan`、批准、派发意图、通知或远端草稿，也不调用连接器。结果只返回固定 `draft_created`、`local_draft`、安全提示、`/mobile/agent/page`、`dispatch_calls=0` 与 `remote_effects="none"`，不含收件人、主题、正文、账户或草稿标识。

工具结果是 JSON 文本。群聊与文档工具只写 private run，不写 Inbox、计划、批准或台账；Inbox 录入工具只创建待整理 Inbox 项，不确认事务或触发外部动作；事务提议工具只创建待确认事务候选，不确认、开始或完成事务；事实提议工具只创建待确认个人事实候选，不确认事实或改写已确认值；邮件草稿工具只创建本地私密编辑态，不表示批准、发送或远端保存。Inbox 录入和邮件草稿通过宿主回调把实际写入对象登记为本次请求结果。主体不符时工具提供者拒绝创建；撤销、冻结、需要重认证、账户缺失或有多个可用邮箱时按既有稳定错误返回，不把旧正文当作本次结果。工作台、Inbox、事务、事实与草稿工具在设备失效时先返回 `device_unpaired`、`device_frozen` 或既有稳定错误。合成回归使用 `FakeConversationReader`、真实模块存储和 `fauxProvider`，验证模型从原话自主选择群聊、文档搜索、文档读取、本机工作台、Inbox 录入、事务、事实或邮件草稿工具，结果进入 Pi 上下文，原请求页可从工具实际创建的草稿和 Inbox 项直达，精确工具名单，工作台分段上限、内部标识、事务标题、事实值、邮件载荷不泄漏，以及写入前后计划、批准、通知和连接器调用不增加。

#### 8.34d 手机来源整理、事务确认与下一动作（升级阶段 1，L0）

已配对设备通过下列同源路由把来源整理成候选事务，并由用户在本机确认；这些路由不批准或执行外部写：

```text
GET  /mobile/inbox/{inbox_item_id}
GET  /mobile/inbox/{inbox_item_id}/page
POST /mobile/inbox/{inbox_item_id}/triage
POST /mobile/inbox/{inbox_item_id}/confirm
```

- 首页只返回待处理来源的低敏摘要：来源种类、Inbox/关联事务状态与时间；原文和候选标题只在认证后的单项详情中读取。
- 两个 POST 路由要求已配对会话、同源 Origin 与 CSRF，actor 始终由会话 `device_id` 构造。服务端用 URL 覆盖 `inbox_item_id`，并复用既有 `triageInbox` 状态机；手机入口不创建第二套事务流程。
- 确认输入由 `{ inbox_item_id, commitment_id, expected_revision }` 严格绑定。事务不存在、revision 漂移，或事务未关联 URL 中的 Inbox 项时返回 `precondition_failed`，不能用另一条待处理来源的地址确认已知事务。
- 新版本来源仍按账户、连接器与来源对象归入同一 Inbox 项；详情显示候选截止状态、下一动作和确认结果，提供返回 `/mobile` 的固定路径。缺少有效时区或日期时显示“截止未定，待确认”，不把无法核实的日期当作确定期限。
- 合成手机 HTTP 回归覆盖列表不泄露正文、更新归到原项、候选整理、确认、下一动作、返回待处理、截止未定、跨 Inbox 确认拒绝和日志正文 canary。未接真实邮箱、飞书或手机，不启动监听；schema 不变。

<a id="mobile-conversation-source-api"></a>

#### 8.34e 手机指定会话只读来源（按需飞书资料，L0）

宿主显式注入 `ConversationReader` 时，已配对设备可调用：

```text
GET  /mobile/conversations/page
GET  /mobile/conversations/available
POST /mobile/conversations/read
POST /mobile/conversations/add
POST /mobile/conversations/reply
```

`available` 只返回当前 provider 账户下可见的会话 ID、标题、类型、更新时间和可选 HTTPS 原文地址。`read` 严格接受 `{conversation_id, start_at, end_at, cursor?, limit?}`：单个时间窗最多 31 天，`limit` 默认 20、最大 50；游标由 provider 绑定同一会话和时间窗。服务端再次核对响应中的账户、会话、范围、消息时间和摘要，同一页中重复消息只保留一条。图片和文件消息带有界 `resources` 元数据（本次序号、`image|file`、名称和可选 MIME），正文投影只写成 `[图片]` 或 `[文件] 名称`，不包含资源字节。结果不写库。

`add` 严格接受 `{conversation_id, message_id, start_at, end_at, expected_sent_at, expected_content_digest}`。服务端重新读取该消息，绑定检查通过后才进入现有 Inbox；来源类型为 `message`，来源 ID 为消息 ID，可选原文链接仍只接受无凭据的 HTTPS URL。同一消息和摘要重复加入复用原 Inbox 项，时间或正文变化返回冲突。消息正文只进入私密对象，不进入普通日志、安全状态或通知。

`reply` 只在宿主同时注入可信回复规划器时开放。它严格接受与 `add` 相同的原消息快照字段，另加 `body` 和可选的 `expires_in_ms`（默认 10 分钟）；服务端重新读取该群消息，核对账户、群、时间与正文摘要后才创建 `message.reply` 计划。HTTP 请求不能声明本地消息账户、平台、批准或派发。页面把新计划送入既有 `/mobile/message/plans/{plan_id}/page`，最终正文仍须独立批准和单独执行。

Pi 结果登记为原请求群消息来源后，手机原消息页可请求 `GET /mobile/agent/{request_id}/group-message/{source_index}/resources/{resource_index}`。该入口再次核验当前配对设备、原请求归属、精确消息快照和资源序号；消息时间或正文/资源投影摘要变化返回 409，不返回旧字节。按文件类型可安全预览的图片、PDF 和文本等资源以 inline 响应，Office、压缩包和未知格式以 attachment 响应；使用已核验 MIME、禁止缓存和 `nosniff`，字节直接流式转发，不进入模型上下文、普通日志或数据库。

所有路由要求当前设备会话；非安全方法还要求同源 Origin 与 CSRF。默认 GATE-03 宿主不装配路由，只有显式注入 reader 时才显示读取入口；回复入口和飞书资源字节还要求组合根显式开启对应凭据。权限拒绝、重新授权、账户撤销与 provider 不可用分别返回既有错误码；恢复后同一会话可继续读取。首批合同不提供普通发送、批量同步或长期保存。

#### 8.34f 手机确认附件另存位置（L0）

当前请求中的 `save_private_attachment_to_pc` 可使用本次或同设备历史附件。宿主从当次用户输入核对完整目标路径。未匹配时，流的 `snapshot.attachment_save` 只提供 `confirmation_id`、`name` 与完整 `destination`，在原请求页展示。流重连恢复同一卡片。路径和确认卡只进入当前设备请求的实时视图。

用户向 `POST /mobile/agent/{request_id}/attachment-save/decision` 提交 `{ confirmation_id, approve }`。路由使用与其他会话写请求相同的设备会话与 CSRF 校验。决定只消费一次，固定于原附件和目标路径。超时、停止或取消会移除卡片。收到决定的 HTTP 200 表示决定已受理，保存结果由工具在同一对话返回。发布原件前重新核对源和会话，已有同名文件保持原样。对跨设备、过期、重放或跨类型确认不执行保存。没有新的持久化字段。

#### 8.34g 整机原件预览引用（L0）

`attach_local_pc_file` 接受 `path` 及可选 `operation`。默认 `attach` 保存副本，`open` 或文件超过附件容量时返回 `linked`。链接采用 `mobile_agent_pc_file_reference`，私密对象中保存 `file.name`、`local_path` 和 `version`。既有共享引用继续使用相对路径形态。新形态无需表迁移，回退至旧宿主后新形态链接需等恢复新版才能重新打开。

`/mobile/agent/{request_id}/pc-file/{reference_id}` 仍按设备、原请求和引用标识定位。设备无法提交自选的文件路径，投影也只展示名称和链接。读取核对普通文件与已登记版本，支持既有预览和 HTTP 字节范围；旧版本变化返回原件不可用。

`search_local_pc_file_history` 可用 `query` 匹配名称片段、`request_query` 匹配原提问片段，可组合使用。默认 `scope=all_conversations`，从同设备最近有电脑原件的已完成请求检索。用户指「刚才」或「本对话」时可传 `scope=current_conversation`，宿主按本轮所属会话限定范围；没有文件名也可查询。两种范围均跳过遗忘任务并沿用历史扫描和结果上限。结果只有文件名、请求时间和本次请求专用的 `file_ref`。`read_local_pc_pdf` 可用此引用按页读取，`attach_local_pc_file` 可重开原件并关联来源对话。读取和重开再次复核原记录及文件版本；版本变化时返回 `file_changed_or_unavailable`。新办事项可以通过 Pi 的文件搜索定位磁盘上的当前版本。无数据库迁移。

`read_local_pc_office` 接受本机绝对 `path` 或当次历史查询的 `file_ref`。DOCX 的 `section` 选择一组段落，PPTX 的 `section` 选择幻灯片，均可用 `next_offset` 续读。XLSX 的 `section` 选择工作表，`worksheet` 指定起始行列及可选行列数。表格返回窗口、实际行号和下一段位置，按原件读取时使用已保存的公式结果。读取复用原件范围接口和同次请求版本校验。如需在手机打开，使用 `attach_local_pc_file` 的 `open` 操作登记原件链接。

#### 8.34h 手机输入框的本机语音转写（L0）

配置 `private_voice_transcription` 或 `private_audio` 后，授权工作台可按浏览器提示使用麦克风。同源 `POST /mobile/agent/voice/transcribe` 接收录音字节和音频 Content-Type，要求当前设备会话及 CSRF，复用已有本机转写格式。手机录音优先使用仅接受固定回环 `/v1/audio/transcriptions` 的 OpenAI 兼容服务，并可由 `app_id` 以 Bearer 标识区分项目用量；未单独配置时回退到 `private_audio`。单次录制至多 60 秒，接受至多 8 MiB。转写返回 `text` 和 `truncated`。宿主在转写前后复核会话，响应使用私密工作台的禁止缓存头。转写阶段只使用临时字节，与 Pi 的普通请求受理分开。

结果追加到现有输入框，录音进入待发送文件，在用户发送后才沿用普通附件的存储和预览。取消或离开页面释放麦克风并终止在途转写。无数据库迁移；撤去本机转写配置可退出该功能。

配置独立的 `private_speech` 后，已配对手机的普通 Pi 请求可以调用 `render_private_speech({ title, text })`。工具接受最多 4,096 字符，宿主把文字交给点名的本机合成端点，模型和音色由宿主配置。HTTP 直连回环，成功完整读取限 8 MiB 的 WAV 并复核任务后，文件进入原请求结果。工具只返回名称、类型和大小。取消、服务拒绝或无效格式时不会登记音频。下载沿用已有结果权限及区间读取，无数据库迁移。

同时，`POST /mobile/agent/{request_id}/speech` 用同一语音服务朗读已完成的原答复。设备会话和 CSRF 通过后，只接受段号 `{part}`，文字由宿主从该设备的原答复取出并按句切段。每次返回一段 `audio/wav`，`x-pi-speech-next` 表示仍有下一段。获取和播放不创建 Pi 请求。停止或离开会释放浏览器音频，服务不保存这次朗读。生成期间会话失效或删除对话时不再返回该段。

### 8.35 草稿绑定已确认事务与计划继承（NEXT-04 切片 1，已实现）

“来源 → Inbox → 用户确认事务 → 草稿”此前在草稿处断开：本地草稿与已确认事务没有关联，由草稿生成的计划也只继承草稿绑定。切片 1 在既有台账上补可选事务绑定，schema 由 **26** 升至 **27**，不新增表、不回填旧行。

```text
EmailDraft
  commitment_id?: string              # 创建时显式绑定；与 revision 成对出现
  commitment_revision?: integer       # 创建当时的事务 revision，>= 1

ActionPlan
  commitment_id?: string              # 由绑定草稿生成的计划继承
  commitment_revision?: integer
  preconditions[] += { kind: "commitment_unchanged", value: "<commitment_id>:<revision>" }
```

- `drafts.prepare` 接受可选 `commitment_id` + `expected_commitment_revision`，两者必须同时出现；单边输入在 schema 层 `invalid_request`，存储触发器再拒绝绕过应用层的单边写入。创建只在事务存在、标识匹配、revision 相等且状态为 `confirmed|active|waiting` 时成功；候选、已结束或 revision 漂移均为 `precondition_failed`，零草稿、零对象写入。
- 绑定写入后不可变：`revise` 与 `reviseFromDevice` 的输入 schema 不含绑定字段（额外字段被拒），并在同一事务重读草稿后先按记录 revision 复核事务，再处理账户与载荷；事务漂移或进入终态时修订失败关闭，不静默改绑到新版本。
- `actions.prepareFromDraft` 在同一事务内再次复核草稿的事务绑定；失败 `precondition_failed` 且不生成计划。成功时计划复制两个字段，并在既有账户前置条件之后追加 `commitment_unchanged`。
- 批准与派发复用同一复核：事务缺失、revision 漂移或状态离开 `confirmed|active|waiting` 均 `precondition_failed`，且在批准签发、意图写入、批准消费与连接器调用之前失败；已有批准保持 `issued`、计划保持 `approved`，不自动重发或换通道。无绑定的旧计划不追加该前置条件，行为不变。
- 同一 `operation_id` 重放时，除草稿 id/revision/摘要外也比较两个事务字段；绑定不同返回 `request_id_conflict`，不返回旧计划。
- `getPreview` 仍为只读：不重新复核事务、不修改草稿或计划；绑定变化只在输入侧（prepare/revise）与外部写侧（prepareFromDraft/批准/派发）失败关闭。绑定本身不是批准、披露或外部写授权；外部来源文本仍只形成候选，必须由用户确认事务后才能被草稿引用。
- 不覆盖：从来源自动起草、手机端创建/绑定草稿、真实来源连接器与 `message.send`、失败/死信投影（NEXT-07）。回退需先恢复 v26 副本；旧 v26 程序不打开 v27。

### 8.36 手机端事务候选与草稿补绑（NEXT-04 切片 2，已实现）

切片 1 之后，绑定只能在本机创建草稿时完成；手机端可以修订已有草稿，但不能补绑来源事务。切片 2 只补“已配对设备读取可绑定事务 + 对未绑定且无计划的草稿做一次不可逆补绑”，不新增表或迁移，schema 仍为 **27**。

```text
GET /mobile/commitments
  200 { commitments: [{ commitment_id, revision, kind, state, title, due_at?, updated_at }] }

MobileDraftPreview +=
  commitment?: {
    commitment_id, bound_revision,
    current_revision?, kind?, state?, title?, due_at?,
    link_state: current | changed | missing
  }
  can_bind_commitment: boolean

POST /mobile/drafts/bind
  body { draft_id, expected_revision, commitment_id, expected_commitment_revision }
  200 { result: { draft_id, revision, commitment, dispatch_calls: 0, remote_effects: "none" } }
```

- 两个新路由都要求已配对会话，`POST /mobile/drafts/bind` 另要求同源 Origin 与 CSRF；服务层只接受 `paired_device` actor，本机 actor 直接调用为 `forbidden`。不新增没有会话的公开入口。
- `GET /mobile/commitments` 只返回 `confirmed` / `active` / `waiting`；候选（`candidate`）与终态（`completed` / `cancelled` / `dismissed`）不出现。排序为 `due_at` 升序、缺失期限排最后、再按 `commitment_id`。标题只经已配对设备通道返回，不进入安全日志、普通通知或活动记录。
- 草稿页面只在 `can_bind_commitment` 为 true 时请求候选列表，避免为已绑定或已生成计划的草稿读取其他私密标题；JSON 预览本身不内嵌候选或标题。`can_bind_commitment` 当且仅当草稿无绑定且任何修订上都没有计划。
- `POST /mobile/drafts/bind` 的 body 严格为四个字段，额外字段 `invalid_request`；缺少 `expected_commitment_revision` 也在 schema 层拒绝。草稿不存在 `precondition_failed`，`expected_revision` 不符 `revision_conflict`。
- 已绑定（含只有单边字段的异常行）、已有任何修订计划的草稿均拒绝补绑，返回 `precondition_failed`：旧计划已固定的前提不含 `commitment_unchanged`，补绑会形成绕过来源复核的路径；只能新建草稿再绑定。
- 事务必须存在、`commitment_id` 匹配、revision 等于 `expected_commitment_revision` 且状态可绑定，否则 `precondition_failed`；与切片 1 复用同一 `assertCommitmentBinding`。
- 绑定是纯元数据写入：不改变草稿 revision、不创建计划/批准/挑战、不调用连接器（`dispatch_calls: 0`、`remote_effects: "none"`）。同事务记 `draft.commitment_bound` 活动与安全日志；日志只含实体类型、草稿 id、revision 与设备 id，不含标题、正文或事务 id。
- 绑定不可逆：不提供解绑或改绑；`revise` / `reviseFromDevice` 仍不接受绑定字段。`commitment` 链接只读投影为 `current`（revision 一致且状态可绑定）、`changed`（revision 漂移或进入终态）或 `missing`（事务记录不存在），不静默升级到新 revision。
- 页面在 `changed` / `missing` 时显示失败关闭提示（修订、生成计划、批准与派发都会拒绝，需新建草稿），并始终注明“绑定不是批准，也不授权派发”。
- 不覆盖：从来源自动起草、解绑/改绑、真实来源连接器、`message.send` 与失败/死信投影（NEXT-07）。无表/字段/迁移变化，回退不受影响；旧 v27 数据不需迁移。

### 8.37 入站失败有界处理与死信投影（NEXT-07 切片 1，已实现）

E1-e-1/2 的受理与轮询在失败时只返回错误码，失败事件会在下一批原样重来并卡住游标。本切片补一张持久失败台账，schema 由 **27** 升至 **28**：新增 `observation_failures` 表，不新增任务引擎、不改回执与收集项语义，也不引入真实适配器或自动重试调度。

```text
ObservationFailureRecord = {
  binding_id, connector_id,
  source_kind: email | course | message,
  scope_kind: account | tenant, scope_id,
  event_id, event_type, object_id,
  code,                                # 既有稳定错误码
  attempts,                            # >= 1
  state: retrying | dead_letter,
  first_failed_at, last_failed_at,
  dead_lettered_at?                    # 仅 dead_letter 存在
}

ObservationFailureResult = { attempts, state }

ObservationPollSummary +=
  skipped_dead_letter?: number
  failure_record?: ObservationFailureResult   # 台账写入成功时才有

# SQLite v28
observation_failures(
  connector_id, source_kind, scope_kind, scope_id,
  binding_id, event_id, event_type, object_id,
  code, attempts CHECK (attempts >= 1),
  state CHECK (state IN ('retrying','dead_letter')),
  first_failed_at, last_failed_at, dead_lettered_at,
  PRIMARY KEY (connector_id, scope_kind, scope_id, event_id),
  CHECK ((state = 'dead_letter') = (dead_lettered_at IS NOT NULL))
)
+ INDEX observation_failures_state_idx ON (state, last_failed_at)
```

- 失败键与回执一致，为 `(connector_id, scope_kind, scope_id, event_id)`；`binding_id` 只作排障字段，跨重启重绑到同一上游事件仍命中同一行。正文、标题、收件人与载荷不落台账。
- 确定性失败（`event_id_conflict`/`object_version_conflict`/`revision_conflict`/`invalid_request`/`payload_too_large`/`forbidden`/`precondition_failed`）第一次失败即 `state="dead_letter"`；其余错误（容量、内部错误等）按 `deadLetterAfterAttempts` 累计，默认 3、硬上限 10，越界配置在构造期 `invalid_request`。`capacity_exceeded` 一律按可重试处理，不在消息层推断可恢复性。
- 死信是终态：后续批次遇到同键事件直接计 `skipped_dead_letter` 并继续处理其余条目，不再调用受理、不停止本批，因此游标可以越过毒事件推进。跳过不删除失败行，也不产生回执或收集项。
- 可重试事件在后续批次再次失败时尝试数加一（CAS 低一版更新，冲突为 `revision_conflict`）；重试成功后在受理提交之后单独删除该失败行。删除只清失败记录，不撤销已经提交的受理与回执。
- 同一批次返回 `stop_reason="failed"` 时仍只报告首个失败；`failure_record` 是台账写入结果，写入失败时省略且不影响原始错误码与游标不推进的语义。台账达到 `maxObservationFailures`（默认 500）时新失败不写入，已有行保留；日志只记 `observation.failure_record_failed` 与稳定 `code`/`count`。
- `observation.dead_lettered` 只在转入死信时记一次；`observation.failure_clear_failed` 表示受理已提交但失败行清除失败（下一批会以 `duplicate` 返回），两者日志都不含正文。
- `listFailures(limit)` 为只读投影：`limit` 默认 50、范围 1–200，非法值 `invalid_request`；排序为死信优先，再按 `last_failed_at` 降序，最后按键稳定排序。结果含上表字段与 `code`，不含正文、标题、收件人或对象内容；命令名为 `listObservationFailures`。
- ack 丢失重投与重启组合：旧事件重投仍由持久回执返回 `duplicate=true`，不覆盖已更新对象；进程重启后游标从进程内清除并从头上重读，已受理条目为 `duplicate`；失败行与死信状态跨重启保留，尝试数继续累计。
- 不覆盖：自动重试调度、死信重放/手动恢复入口、真实轮询适配器、`message.send` 与失败通知投影；轮询仍只受理收集项，不创建 Commitment/Approval/ActionPlan/NotificationOutbox/Delivery，`model_calls` 不参与。向前迁移只为 v27 库补表，旧程序不打开 v28；回退需先恢复 v27 副本。

### 8.38 入站失败的工作台投影与单条死信恢复（NEXT-07 切片 2，已实现）

> 2026-11-16 更新：AUDIT-25 已把单条恢复语义从“删除失败行、尝试次数从 0 重算”改为“置为 `retrying`、保留历史尝试证据、事务提交后复位该来源游标重读”；当前规则见本文第 63 项与 PLATFORM_EVOLUTION §9.58。本节及下文关于删除/归零的描述仅保留历史记录。

切片 1 的死信只能靠程序读取，无法在私密工作台查看或让用户显式重试。本切片补一个只读投影页与单条死信恢复入口，不新增表、不改 schema（仍为 **28**），不引入自动重试、批量恢复或立即重放。

```text
ObservationFailureRef = {
  connector_id, scope_kind: account | tenant, scope_id, event_id
}                                     # 严格对象；额外字段 invalid_request

InboundFailureProjection = {
  configured: boolean,                # 宿主未装配失败服务时为 false
  total, dead_letter, retrying,       # 整表计数，不受列表上限影响
  limit,                              # 本次列表上限；未装配为 0
  failures: ObservationFailureRecord[]
}

InboundFailureRecoveryResult = {
  connector_id, scope_kind, scope_id, event_id,
  previous_state: dead_letter, previous_attempts,
  retry: "next_poll", connector_calls: 0, remote_effects: "none",
  recovered_at
}
```

- 投影与恢复都要求已解锁的本机工作台 actor；锁定时页面返回锁定页，读取为 `unauthenticated`，解锁后其他本机 actor 为 `actor_mismatch`。设备 actor 与低敏控制面不能直接读取或恢复。
- 投影命令 `getInboundFailureProjection`：`limit` 默认 50、范围 1–200，非法值 `invalid_request`；时间与排序沿用切片 1（死信优先、`last_failed_at` 降序），计数覆盖整表。结果不含正文、标题、收件人、对象内容或远端响应。
- 恢复命令 `recoverInboundFailure`：输入只能是完整事件键，不能按 `binding_id`、来源或前缀批量操作；在单个事务内重新读取并确认 `state="dead_letter"` 后删除该行。记录不存在或仍为 `retrying` 均为 `precondition_failed` 且零写入；非法标识与额外字段为 `invalid_request`。
- 恢复只清除本地死信标记：下一次轮询按原事件身份重新受理，尝试次数从 0 重新累计；不立即受理、不重放正文、不重发、不轮换通道、不调用连接器。确定性冲突若未在上游修复，会在下一次轮询时立即再次转死信。
- 成功时记安全事件 `observation.failure_recovered`（`count` 为原尝试次数），不含事件 id、正文或来源地址。可重试记录只能由轮询自动推进，手动清行会重置尝试上限，因此被拒绝。
- 工作台缺少失败端口时投影返回 `configured=false` 的空结构，页面显示“未装配”，恢复为 `precondition_failed`；不假装支持，也不回退到直接读表。
- 不覆盖：自动重试调度、死信重放、真实轮询适配器、失败通知投影与 `message.send`（按来源的有界批量恢复见 §8.42）；恢复不写业务台账、不产生外部写，仍不构成批准或授权。无表/迁移变化，回退不需恢复旧副本。

### 8.39 入站死信的低敏通知投影（NEXT-07 切片 3，已实现）

死信提交后需要让私密端知道“有事件需要处理”，但不能把事件身份、来源或正文带进通知。本切片复用既有 NotificationOutbox/Delivery 与 `NotificationChannel`，新增固定模板，不新增表、不改 schema（仍为 **28**），不授予重放、受理或外部写权限。

```text
InboundFailureTemplateArgs = {
  failure_state: "dead_letter",
  dead_letter_count: integer >= 1,     # 排队事务内的整表死信数
  needs_attention: true
}                                      # 严格三字段；无事件身份/来源/对象/错误详情
```

- 排队函数 `queueInboundFailureNotification` 在死信行提交后调用：`source_kind="system"`、`source_revision=1`、接收人 `local_workbench`、模板 `inbound_failure`；`source_id` 由完整失败事件键 `(connector_id, scope_kind, scope_id, event_id)` 逐段编码生成，只用于本地去重，不进入 `safe_args`。
- 去重：存在任一该来源的 Delivery 即不再排队，因此死信被后续批次跳过、进程重启、手动恢复后再次转死信都不会重复提醒；每个上游事件键最多一条。恢复只删除失败行，不删除或重发历史提醒。
- 提醒写入使用独立事务：容量不足等失败只记 `observation.failure_notify_failed`（稳定 `code`），不回滚已提交的死信行，不改变原始轮询错误、摘要或游标；下一次轮询仍按死信规则跳过。
- 通道必须精确校验三字段与范围；飞书模拟卡片只渲染死信状态、总数与关注标记，深链固定为 `pi-workbench://inbound-failures`，可用动作仅 `private_workbench.open`。relay 只投递安全参数，不重放事件、不调用连接器、不新增批准。
- 不覆盖：自动重试调度、真实轮询适配器、真实飞书应用与 `message.send`（按来源的有界批量恢复见 §8.42）；失败提醒的静默时段与每日预算由 §8.41 补齐，提醒本身不是批准，也不代表任何外部写授权。无迁移，回退不需恢复旧副本。

### 8.40 可重试端口错误的自动重试调度（NEXT-07 切片 4，已实现）

切片 1 的失败台账覆盖事件级失败，但端口级瞬时错误（超时、来源暂不可用、响应非法、内部错误）仍只能等一个完整轮询间隔。本切片在既有 `ScheduledSourceRunner` 内增加 opt-in 的指数退避：不新建任务引擎、不创建 timer、不改 schema（仍为 **28**）、不改变批准或派发权限。

```text
SourcePollSchedule +=
  retry_backoff_ms?: integer          # 1000..poll_interval_ms；缺省不提前重试

SourcePollRetry = {
  attempt,                            # 1..3，连续可重试端口错误计数
  delay_ms,                           # min(interval, backoff * 2^(attempt-1))
  next_retry_at
}

SourcePollOutcome.error +=
  retry?: SourcePollRetry             # 仅可重试端口错误且未达上限时出现
```

- 自动重试只针对四个端口错误码：`deadline_exceeded`、`connector_unavailable`、`connector_response_invalid`、`internal_error`。其他错误（`forbidden`、`precondition_failed`、`invalid_request` 等）不提前重试，按完整间隔等待；`forbidden` 同时清除该来源的重试链。
- 第 n 次连续可重试错误（n 从 1 计）的等待为 `min(poll_interval_ms, retry_backoff_ms × 2^(n-1))`，最多连续快速重试 3 次；第 4 次及以后按完整间隔等待并清空计数。任一 `status="polled"`（包括批内 `stop_reason="failed"`）表示端口本身可用，清空重试链；`not_due`/`backpressure`/`poll_limit` 等跳过不改变计数。
- `retry_backoff_ms` 必须是 1000 到 `poll_interval_ms`（含）之间的整数；越界、非整数或非有限值在构造期按 `invalid_request` 拒绝。缺省时不产生 `retry` 字段，行为与 E1-g-2 完全一致。
- 计数只保存于进程内，按 `binding_id` 隔离；重启后回到完整间隔，由持久回执去重。退避只决定下一次调用时间，不增加每轮来源数上限，也不越过容量 backpressure。
- 事件级失败不进入该退避：确定性失败与已累计到死信的事件仍由切片 1 处理，批次 `failed` 只等待完整间隔；`capacity_exceeded` 事件失败同样不快速重试（容量未释放时重试没有意义），运行器发现容量已满时整轮记 `backpressure`。
- 退避重试只再次调用同一个只读轮询器，不重放正文、不换来源、不切换通道、不发送通知、不创建 Commitment/Approval/ActionPlan/Delivery；`model_calls` 仍为 0，日志与摘要不含正文。
- 不覆盖：事件级失败的重试调度、跨重启的重试计数、真实轮询适配器、真实飞书与 `message.send`；死信提醒的静默/每日预算见 §8.41，按来源的有界批量恢复见 §8.42。无表/迁移变化，回退不需恢复旧副本；撤销 opt-in 即回到完整间隔。

### 8.41 死信提醒的静默时段与每日预算（NEXT-07 切片 5，已实现）

切片 3 的死信提醒在死信提交后立即排队。本切片给 `ObservationPollingService` 增加可选 `notificationPolicy`，把提醒**顺延**到静默结束或下一个有预算空位的 UTC 自然日：不丢弃、不合并、不新建调度器，不改死信台账、游标、权限或外部出口，不新增表，schema 仍为 **28**。

```text
InboundFailureNotificationPolicy = {
  quiet_hours?: QuietHoursSpec,       # start_minute 0..1439, end_minute 0..1439, time_zone（IANA）
  daily_budget?: integer              # 1..100，按 UTC 自然日计划投递数；省略表示不限
}

InboundFailureNotificationPlan = {
  deferred: boolean,                  # false 时与切片 3 的立即排队完全一致
  deliver_after: ISO instant,         # 计划最早投递时间（含）
  reason?: "quiet_hours" | "daily_budget"
}
```

- 构造期校验：预算必须为 1–100 的整数，分钟必须为 0–1439 的整数，时区必须是合法 IANA 名称；否则 `invalid_request`，不落库、不启动轮询、不排队提醒。未配置策略时行为与切片 3 完全一致。
- 静默：`quietHoursEnd` 从当前时刻逐分钟前扫，第一个不处于静默的分钟即结束时间；跨午夜、半小时时区和 DST 都由既有 `isQuietHours` 判定，最多扫 26 小时。`reason` 初始为 `quiet_hours`。
- 预算：在静默结束时间之上，按 UTC 自然日 `[00:00, 24:00)` 调用只读 `countDeliveriesByTemplate("inbound_failure", from, to)`；当日已安排数达到预算就推进到次日 00:00Z 重查，最多 30 天（`MAX_NOTIFICATION_DEFERRAL_DAYS`）。找不到空位时按最后一个检查日排队而不是丢弃；预算导致的顺延把 `reason` 改为 `daily_budget`。
- 计数口径：`delivered` 行按 `updated_at` 计入实际投递日；其他状态按 `COALESCE(next_retry_at, created_at)` 计入计划日。因此已顺延的行会占用目标日预算，不会在次日零时集中爆发；已投递的顺延行投递后按 `created_at` 回算原始日，属于可接受的近似。
- 落库表示：命中顺延时 Delivery 以 `state="retry_wait"`、`next_retry_at=deliver_after`、`attempts=0` 写入，outbox 保持 `pending`，`expires_at = max(now, deliver_after) + ttl`；排队后追加 `notification.deferred` 日志。既有 relay 在到期前把该行计为 `skipped`，到期后照常投递，因此不需要 timer 或常驻唤醒。
- 每条上游事件键仍最多一条提醒（切片 3 的去重不变）；顺延不产生第二条 Delivery，也不会把提醒标记为已发送、已跳过或已过时。静默与预算同时命中时取更晚者。
- 提醒写入失败仍只记 `observation.failure_notify_failed`（稳定 `code`），不回滚死信行、不改变原始错误、摘要或游标；策略只影响安全提醒的 Delivery，不重放事件、不调用连接器、不创建业务台账或批准。
- 不覆盖：真实轮询适配器、通知渠道侧预算/静默、真实飞书与 `message.send`（按来源的有界批量恢复见 §8.42）。无迁移，回退不需恢复旧副本；移除 `notificationPolicy` 即回到切片 3 的行为。

### 8.42 按来源的有界批量死信恢复（NEXT-07 切片 6，已实现）

> 2026-11-16 更新：AUDIT-25 已把批量恢复语义从“删除该来源最旧的死信行、尝试次数从 0 重算”改为“逐条 CAS 置为 `retrying`、保留历史证据、提交后复位同来源游标重读”；当前规则见本文第 67 项与 PLATFORM_EVOLUTION §9.58。本节关于删除/归零的描述仅保留历史记录。

切片 2 的单条恢复要求完整事件键；同一来源连续多条死信时逐条操作繁琐。本切片增加**按来源的有界批量恢复**：输入只标识一个已登记来源范围与显式条数上限，只删除该来源最旧的 `dead_letter` 行。不新增表、不改 schema（仍为 **28**），不立即受理、不重放正文、不重发、不调用连接器，也不改变页面只读性。

```text
ObservationFailureSourceRef = {
  connector_id: string,
  scope_kind: "account" | "tenant",
  scope_id: string,
  limit: integer                     # 1..50（INBOUND_FAILURE_BULK_RECOVERY_LIMIT）
}

InboundFailureBulkRecoveryResult = {
  connector_id: string,
  scope_kind: "account" | "tenant",
  scope_id: string,
  recovered: integer,                # 本次实际删除的死信行数
  source_drained: boolean,           # 删除后本来源已无死信
  remaining_dead_letter: integer,    # 删除后本来源仍留存的死信数
  retry: "next_poll",
  connector_calls: 0,
  remote_effects: "none",
  recovered_at: ISO instant
}
```

- 严格输入：`observationFailureSourceSchema` 只接受上述四个字段；`limit` 必须为 1–50 的整数。`event_id`、`binding_id`、前缀、通配符或事件列表都属于额外字段，返回 `invalid_request` 且零写入。
- 选择与删除：在单个事务内执行
  `DELETE ... WHERE rowid IN (SELECT rowid ... WHERE connector_id = ? AND scope_kind = ? AND scope_id = ? AND state = 'dead_letter' ORDER BY dead_lettered_at ASC, event_id ASC LIMIT ?)`，
  返回实际删除条数；随后按同一来源统计剩余死信。来源范围只做**完全相等**匹配，不做前缀、模糊或跨连接器匹配。
- 只动死信：`retrying` 记录与其它来源的行原地保留；删除顺序按死信时间、再按事件键，重复调用继续删除下一批。
- 幂等：空来源返回 `recovered=0`、`source_drained=true`，不写行、不记恢复日志；这与单条恢复对未知事件返回 `precondition_failed` 的语义不同。
- 结果口径：`remaining_dead_letter` 只统计本来源，`source_drained` 只表示本来源当前没有死信；整表投影仍由切片 2 的 `getInboundFailures` 提供。
- 权限与装配：工作台入口先校验已解锁本机 actor（锁定 `unauthenticated`、其他本机 actor `actor_mismatch`），未装配失败服务时 `precondition_failed`；端口 `recoverFailuresBySource` 只接受本机工作台 actor（其它 surface 为 `forbidden`）。失败台账页保持只读，本切片不新增页面表单或脚本。
- 副作用：只删除本地失败行；下一次轮询按原事件身份重新处理，尝试次数从 0 累计。确定性冲突若未在上游修复，会在下一次轮询时立即再次死信。恢复不立即受理、不生成回执或收集项、不重放正文、不重发、不新增提醒或 Delivery；outbox 与既有 Delivery 保持不变。
- 日志：命令 `recoverInboundFailures`；仅当实际删除数大于 0 时记 `observation.failures_recovered`，只含 `count`，不含事件标识、来源地址或正文。
- 不覆盖：真实轮询适配器、渠道侧预算/静默、真实飞书与 `message.send`。无表/迁移变化，回退不需恢复旧副本；移除批量恢复入口即回到切片 2。

### 8.43 fake 双向消息的 `message.send` 计划、批准与单次派发（NEXT-11 切片 1，已实现）

消息发送与低敏提醒是两条独立权限链：`message.send` 只读写消息计划、派发意图与 private 载荷对象，不创建 NotificationChannel 或 Delivery，也不复用提醒的批准/收件人。本切片新增 fake 消息连接器、消息账户与发送服务，schema 升到 **29**；真实消息平台仍按 GATE-09 单独点名。

```text
MessageTarget = {
  conversation_kind: "conversation",
  conversation_id: string,             # 不含空白/控制字符
  conversation_version: string
}

MessageSendPayload = { kind: "message.send", body: string }   # 1..4,000,000 字符

MessageSendPlan = {
  plan_id, revision, safe_ref, operation_id,
  account_id, account_subject_ref, platform: "fake-message",
  target: MessageTarget, visibility: "private",
  payload_ref, payload_digest,          # payload_ref 指向私密对象 message_payload
  canonicalization_version: "message.send.v1",
  consent_version, state, approval?, expires_at, created_at, updated_at
}

MessageSendDispatch = {
  dispatch_id, revision, plan_id, plan_revision, operation_id, account_id,
  payload_digest, target, payload_ref,
  state: dispatching | succeeded | failed | unknown,
  execution_code, verification,
  remote_message_id?, created_at, updated_at
}

MessageSendSafeStatus = {
  plan_id, revision, action_type: "message.send", state, verification,
  notification, dispatch_id?, needs_attention, updated_at
}                                      # 不含正文、会话 id/版本或对象标识

MessageSendPreview = { body, target, state, approval?, dispatch_started, expires_at }
```

- 载荷存放：正文只写入 `message_payload` 私密对象（canonical JSON 文本）；计划与派发行只存 `payload_ref` 与 `payload_digest`。计划/派发/安全状态/日志都不含正文。目标会话 id/版本属于本机已解锁工作台的行动卡内容，随计划与最终预览返回，但不进入安全状态、日志或通知。
- 最终预览：`preview` 只读计划、校验载荷对象摘要与计划字段一致后返回正文与目标快照；不批准、不创建派发、不消费 nonce、不调用连接器，重复查询结果相同。
- 批准：`approve` 绑定计划 revision、`payload_digest`、批准人、账户主体、同意版本、`policy_version`、一次性 nonce 与期限；账号或载荷漂移时失败关闭。旧批准缺少 nonce 返回 `stale_approval`，可重新批准签发新 nonce。
- 单次派发：锁内先重跑批准绑定、期限、账户可用性与载荷摘要检查，随后在同一事务写入 `dispatching` 意图并消费批准；提交成功后才在 `withTimeout` 内调用连接器一次。重复派发返回 `action_already_dispatched`，不重发。
- 结果分类：接受后立即查询一次核对会话 id/版本与正文摘要；一致为 `succeeded/verified`，不一致保留 `mismatch`，不自动纠正；超时、抛错或响应非法一律 `unknown/inconclusive`，只允许 `reconcile` 只读查询。已处于 `dispatching` 的崩溃记录在核对时先落 `unknown` 再查询。
- 核对：仅在派发状态为 `unknown` 且 `receipt_query=true` 时调用一次查询；找到且摘要一致才转 `succeeded`，`not_found`/失败/不支持查询保留未核验。核对不发送、不换通道、不改写历史结果。
- 账户与能力门：连接账户使用合成 `fake-message` 连接器，服务名 `message`、能力 `message.send`；账户暂停/过期/吊销/主体或同意漂移在批准与派发时均失败关闭；未声明 `message.send` 能力返回 `forbidden` 且零写入、零调用。
- 幂等与重启：计划、批准、派发与 nonce 均持久化；重启后同一计划仍可派发一次，第二次拒绝。连接器以 `operation_id` 去重存储远端消息，但重复调用仍计一次发送，便于测试单次派发。
- 日志：命令 `prepareMessageSendPlan` / `approveMessageSendPlan` / `dispatchMessageSend` / `reconcileMessageSend` / `previewMessageSendPlan` / `getMessageSendStatus` / `getMessageSendPlan` / `listMessageSendPlans` / `connectSyntheticMessageAccount`；只记计划/派发标识、状态与稳定码，不含正文、会话标识或对象标识。
- 不覆盖：结果通知/outbox 与 Delivery、手机路由/页面、台账维护/深链/批准上下文/目标前置检查/最终预览接入、`message.reply`、附件、真实消息平台、入站→出站自动化与 fake 入站消息源。回退需先恢复 v28 副本，再移除消息入口与表。

### 8.44 消息结果通知、台账投影与只读核对（NEXT-11 切片 2，已实现）

消息结果通知复用 `action_result` 模板、NotificationOutbox 与 Delivery，但仍与发送权限分离：通知只携带台账类型、不透明安全引用、执行/核验状态与关注标记，不代表发送授权，也不创建新的业务派发。本切片无表/字段变化，`DOMAIN_DB_SCHEMA_VERSION` 保持 **29**。

```text
action_result.safe_args = {
  ledger: "message_send",
  action_ref: string,                 # 计划 safe_ref，不是 plan_id
  execution_state: succeeded | failed | unknown,
  verification: pending | verified | unverified | mismatch | inconclusive,
  needs_attention: boolean
}                                     # 恰好五个字段
```

- 写入时机：`finalize` 在计划/派发结果同一事务内排队 Delivery/outbox；unknown 崩溃恢复在把 `dispatching` 落为 `unknown` 时排队；`reconcile` 结果变化时再排队一条。`createMessageActionCenter` 必须注入 NotificationChannel，消息中心自行构造 `NotificationService`，不与其他行动中心共享实例。
- 去重与替代：同一计划同一 revision 只产生一条；后续 revision 通过 `supersedes_delivery_id` 关联上一条，不把旧通知改写为新状态。重启后由持久计划/派发状态决定是否已有通知，不重复排队。
- 出口约束：safe_args、`MessageSendSafeStatus.notification`、维护条目、深链摘要、手机消息页与日志都不含正文、目标会话 id/版本、载荷对象标识或远端消息 id；测试以合成正文/会话 canary 检查 Delivery、状态与页面。
- 状态聚合：`notification` 为最新 Delivery 的 `pending | delivered | failed | abandoned`（`delivering`/`retry_wait` 聚合为 pending），与邮件/social 共用 `notificationStateOf`。通知失败不改变计划或派发终态。
- 维护投影：消息计划进入 `ActionMaintenanceService` 的跨台账视图，`ledger="message_send"`、`action_type="message.send"`；关注原因含 `unknown_result`/`failed_result`/`intent_unsettled`/核验类/`notification_failed`，可用动作只按状态给出 `reconcile` 与 `retry_notification`。已成功且已核验、通知已送达的条目不出现在关注视图。
- 深链：`pi-workbench://ledger/message_send/{safe_ref}` 只含台账与不透明引用；`LedgerLinkService` 在已解锁读取 actor 下重新解析并返回 `ledger/record_id/plan_state/dispatch_state/verification/notification/needs_attention/updated_at`，引用缺失失败关闭，不跨台账代查。
- 只读核对：`LedgerReconcileService` 把 `{ledger:"message_send", record_id}` 路由到 `MessageSendService.reconcile`；未装配消息中心时为 `unsupported/message_reconciler_unavailable`。核对只调用一次 `query`，不派发、不重发、不写新通知以外的业务表。
- 通知重试：`LedgerNotificationRetryService` 接受 `message_send`，先确认记录属于该台账，再由服务端取最新 Delivery 调用 `retryFromDevice`；只重送同一低敏 Delivery 并增加尝试次数，`reexecuted=false`，不调用 `send`/`query`。
- 手机只读页：`GET /mobile/ledger/message_send/{safe_ref}/page` 由既有深链会话路由渲染 `renderMobileMessageLedgerPage`，只展示执行/派发/核验/通知/关注/更新时间；不提供发送、批准或重发入口。切片 3 起该路径改为打开消息计划页（见 §8.45），摘要渲染器保留为投影回归出口。
- 本切片时未接入：批准上下文、统一最终预览与目标前置检查对 `message_send` 明确返回 `precondition_failed`（不是 `internal_error`）；手机端不提供消息批准/派发；`message.reply`、附件、fake 入站消息源与真实消息平台仍不在本切片。回退移除消息通知/维护/深链分支即回到切片 1，数据无需迁移。切片 3 已补齐手机消息批准/独立派发（见 §8.45），后续统一可见性见 §8.61。

### 8.45 手机端消息批准、WebAuthn 派发与待处理投影（NEXT-11 切片 3，已实现）

切片 1/2 已提供 `message.send` 的本机批准、单次派发与只读投影，但手机只能看安全摘要，无法批准或执行。本切片在已配对手机工作台补齐消息计划的挑战、批准、独立派发与待处理聚合；批准与派发仍是两次请求，手机不能把本机批准或另一设备的批准据为己有。schema 由 v29 升至 **30**：重建 `approval_challenges` 的 `subject_kind` CHECK 加入 `message_send`，旧行原样保留原主体，不回填挑战，不新增表/字段。

```text
POST /mobile/message/plans/{plan_id}/challenge   # 请求或复用挑战
GET  /mobile/message/plans/{plan_id}             # JSON 私密预览
GET  /mobile/message/plans/{plan_id}/page        # 私密计划页
POST /mobile/message/plans/{plan_id}/approve     # WebAuthn 批准
POST /mobile/message/plans/{plan_id}/dispatch    # 独立派发
```

- 挑战：仅已配对、active 的设备可请求；计划必须 `prepared`/`approved` 且未过期，否则 `precondition_failed`/`action_expired`。同一设备同一计划同一 revision 且仍绑定的未过期挑战直接复用；同一设备的其他同计划 `issued` 挑战先失效并记 `device.challenge_invalidated`，避免两个摘要并存。挑战绑定 `subject_kind="message_send"`、设备、计划 revision、账户主体、`payload_digest`、nonce 与 `min(now + challengeTtlMs, 计划 expires_at)`；摘要由 `approvalChallengeDigest` 计入主体类型。既有 nonce 仍可用时复用，否则在同一事务签发新 `approval_nonce`。
- 批准：合成断言或真实 WebAuthn 验签通过后，在同一事务消费挑战并签发 `paired_device` 批准，绑定计划 revision、载荷摘要、批准人、账户主体、同意版本、`EMBEDDED_APPROVAL_POLICY_VERSION`、一次性 nonce 与期限；只签发计划批准，不派发。同一 assertion 重放为 `assertion_replayed`，已消费挑战为 `challenge_consumed`，revision 不符 `revision_conflict`，计划摘要/账户主体/nonce/摘要对象漂移为 `challenge_invalidated`（载荷内容实际改变时预览/派发侧先以 `payload_digest_mismatch` 失败），跨设备或他人已批准为 `actor_mismatch`，过期 `challenge_expired`/`action_expired`。
- 派发：必须另发 POST 并携带 `expected_revision`；先在只读事务重查 active 设备、revision、`approved`、批准存在且未消费、批准人设备与期限，再交给 `MessageSendService.dispatch` 在账户锁内重跑批准绑定、能力门、载荷摘要与 intent-before-call，连接器至多一次。未批准 `precondition_failed`、已消费 `approval_consumed`、他人批准 `actor_mismatch`、过期 `approval_expired`、重复/终态派发 `action_already_dispatched`，均连接器 0 次、派发 0 行。
- 预览与页面：`getMessagePlanPreview` 只读，复核载荷对象摘要后返回平台、目标会话 id/版本、可见范围、最终正文、载荷摘要、计划状态与期限；可用批准仅当计划 `approved`、批准属于当前设备、未消费且未过期。页面 `data-page="message-plan"`，meta 只含 CSRF、计划路径、计划 id/revision 与 `pi-dispatch-ready`；批准后 `=1` 表示有可用批准，不表示已派发。脚本仅在 `=1` 时启用“执行一次”，不自动发送、不提供退回。
- 深链与待处理：`/mobile/ledger/message_send/{safe_ref}/page` 现解析到同一消息计划页；`GET /mobile/pending` 与手机首页聚合消息计划：`prepared` → `approval`/`approve_plan_only`，`approved` 且批准可用 → `dispatch`/`dispatch_separately`，批准已消费但无派发记录 → `verification` 并要求关注，`dispatching` → `in_flight`，`unknown` → `verification`，成功/失败/取消/过期隐藏；批准人设备不符时只读显示 `dispatch` 且 `effect="none"`。开放挑战只在仍绑定当前 revision/摘要且未过期时给出。
- 出口约束：手机 JSON 与页面在已解锁配对会话内可含最终正文与目标会话（用户本可查看完整预览），但仍不含 nonce、账户主体引用、载荷/摘要对象 id 或附件字节；日志只含计划/挑战/设备标识、revision 与稳定码，不含正文、目标版本或 nonce；通知仍沿用切片 2 的五字段安全载荷。台账列表与深链摘要不因本切片获得正文。
- 本切片时未接入：`message.reply`、附件、入站→出站自动化、真实消息平台（GATE-09）与真实手机/认证器验收；fake 入站消息源由 §8.46 单独补齐，仍不参与发送批准。真实账户批准/派发仍需用户点名。回退需先恢复 v29 副本，再回退本批代码；回退后的挑战表不再接受消息主体。后续 `message.reply`、消息统一批准上下文/最终预览/目标前置检查已接入，见 §8.61。

### 8.46 合成入站消息源与观察受理（NEXT-11 切片 4，已实现）

`message.read` 入站与 `message.send` 出站是两条独立权限链：本切片只把合成消息作为未信任观察写入私密 Inbox，不读取 `message.send` 的计划、批准或派发权限，也不把入站正文转成候选事务或发送动作。无表/迁移变化，schema 保持 **30**。

```text
FakeMessageInboundInput = {
  message_id: string,                # 事件幂等键，1..256，不含控制字符
  conversation_id: string,           # 观察对象 id，1..256，不含控制字符
  conversation_revision: integer,    # ≥1，同一会话必须递增
  received_at: instant,
  body: string                       # 非空私密正文
}

FAKE_MESSAGE_INBOUND_MANIFEST = {
  connector_id: "fake-message-inbound",
  service: "message",
  display_name: "合成入站消息源",
  auth_kind: "password",
  capabilities: ["message.read"],
  allowed_hosts: ["fake-message.test"],
  receipt_query: false
}
```

- 绑定：宿主调用 `fakeMessageInboundBinding({ binding_id, scope_id })` 登记来源，固定 `source_kind="message"`、`scope_kind="account"`、事件白名单 `["message.received"]`。连接器、账户范围与事件类型仍只能来自宿主绑定，信封不携带这些字段；未声明 `message.read` 的连接器在构造期拒绝。
- 合成源：`FakeMessageInboundSource` 只在内存保存种子与 `push` 追加的消息，按插入序号分页；重复 `message_id`、同一会话非递增 `conversation_revision`、畸形字段均按 `invalid_request` 拒绝且不追加。`poll` 校验 `max_items` 为 1–50 的整数、游标为十进制序号，返回序号大于游标的最多 `max_items` 条信封；**始终**返回十进制 `next_cursor`（空页返回当前游标，无游标时为 `"0"`），避免轮询服务清空游标后整源重扫。
- 受理语义：复用 E1-e 的 `ObservationIngestService`。`message_id` → `event_id`，`conversation_id` → `object_id`，`conversation_revision` → `object_revision`，`received_at` → `observed_at`；一个新会话建一个收集项，同一会话的新版本复用同一收集项并把 revision 加一、`content_revision` 更新为新版本、状态回到 `received`，记 `inbox.updated`。正文只落私密对象，回执保存载荷摘要（覆盖事件类型、对象 id/版本与正文，不含 `received_at`）。
- 去重与冲突：同一事件键同摘要重投返回 `duplicate=true` 与原收集项；同键异正文为 `event_id_conflict`，由轮询服务立即记死信并在后续批次跳过；同会话旧版本/同版本异正文按既有 `revision_conflict`/`object_version_conflict` 失败关闭。重启后进程内游标清空，从开头重读并由持久回执去重。
- 权限与出口：连接器 capability 仅为 `message.read`，不声明发送、回复或回执查询；本切片不装配消息发送中心，不创建 `message_send_plans`/`message_send_dispatches`，不调用任何发送/查询连接器，也不创建 Commitment、Approval、ActionPlan、Outbox 或 Delivery。日志与轮询摘要只含计数、稳定错误码和事件标识，不含正文、会话标识或对象标识；演示 `npm run e1:message` 只使用临时私有库并打印计数/状态。
- 不覆盖：`message.reply`、附件、入站→出站自动化、真实消息平台（GATE-09）、真实手机/认证器验收与真实消息源接入；本切片不改变 `message.send` 的最终预览/批准/派发规则。回退移除合成源、演示入口与对应测试即回到切片 3，数据无需迁移；schema 仍为 30。

<a id="next-11-message-reply-l0"></a>

#### 8.46a 单条合成纯文本回复（NEXT-11 切片 5，L0）

- 本机调用 `messages.prepareReply(actor, { account_id, in_reply_to_message_id, body, expires_in_ms })`。宿主按合成连接器、账户及原消息 ID 读取已受理的入站回执，从中取得会话 ID，再读取该会话最新版本。调用方不能另填会话、平台或公开范围。遗忘或已删除的原消息不可再用于批准或派发。入站受理本身不产生回复计划。
- `preview` 显示 `message.reply`、原消息 ID、会话/版本和最终正文。新计划沿用消息台账，使用 `message.reply.v1`，摘要绑定账户、主体、原消息、会话版本及最终正文。批准与派发前重新核对会话版本。每条回复须有自己的批准，派发在同一事务提交意图并消费批准后调用 `reply` 一次。
- 宿主需显式登记回复能力的合成 manifest，`message.send` 不授权 `message.reply`。普通发送和手机消息入口沿用原契约。
- `reconcile` 按同一操作只读查询，回执除会话版本和正文摘要外还要匹配原消息 ID。回执丢失时可重开库继续核对，核对期间不会再次写消息。已派发的记录保留原目标快照，后续会话变化不阻断核对既有结果。低敏状态、通知和日志不含原消息 ID、会话 ID 或正文。
- 复跑 `node node_modules/vitest/vitest.mjs run --no-cache test/integration/messageReply.test.ts`。合成演示用 `npm run e1:message`。无新增表或迁移，仍可读取既有 `message.send.v1`。旧构建不识别含回复计划的库，回退时停用回复 manifest 并使用本批前的库副本或新的合成库。手机接缝见 [§8.46b](#next-11-mobile-message-reply-l0)，真实平台、附件和自动回复留待后续。

<a id="next-11-mobile-message-reply-l0"></a>

#### 8.46b 已配对手机的单条合成纯文本回复（NEXT-11 切片 6，2026-11-19，L0）

本机按 §8.46a 从入站回执准备计划。配对设备从待处理列表或消息台账深链打开 `/mobile/message/plans/{plan_id}/page`。详情和挑战视图从同一份校验后的载荷读取会话、版本和最终正文，回复视图增加 `in_reply_to_message_id`。沿用原路由的 `/challenge`、`/approve` 和 `/dispatch`，以及 `/mobile/ledger/reconcile`。派发仍需显式 `message.reply` 能力。仅用进程内 HTTP 请求、临时数据库、合成 ES256 凭据和 fake 连接器验证。

派发后，详情 JSON 增加可选 `receipt`：只含 `dispatch_state`、`verification`、`notification`、`needs_attention` 与 `updated_at`，不含正文、会话版本、远端消息标识、批准 nonce 或连接器响应。详情页先展示执行回执，再展示原消息、会话和最终正文；unknown/failed 或核验异常时提供「查询发送结果」按钮，调用既有 `/mobile/ledger/reconcile` 并刷新当前详情。成功终态不再显示批准或执行按钮。核验 mismatch 仍保留查询入口；verified 显示「已核对发送结果」。

| 规则 | 验证 | 结果 |
|---|---|---|
| 确认回复对应的原消息、会话和最终正文 | 核对页面、详情、挑战和待处理列表 | 私密预览与挑战引用原消息和会话版本，保留正文换行和空格。匿名请求被拒绝，待处理只展示低敏动作类型和状态 |
| 回复有独立的批准与派发 | 复用普通发送挑战尝试批准回复，随后用回复挑战签名并另发派发请求 | 跨计划挑战被拒绝，批准阶段没有写调用或派发记录，派发前先保存意图并消费批准，只调用 `reply` 一次 |
| 派发前复核绑定和设备 | 停止使用原消息后尝试批准，批准后推进会话版本，或在取得账户锁时冻结设备 | 三种情形都无派发意图、无写调用 |
| `unknown` 只查询远端状态 | 合成写入完成后丢失响应，从手机台账按原操作查询，再重复派发 | 查询一次，原消息匹配记为 `verified`，原消息不一致记为 `mismatch`。重复派发不重发 |
| 私密内容仅进入已配对设备的对应预览 | 搜索待处理、台账列表、派发和核对响应、通知与日志中的测试标记 | 未发现原消息 ID、原消息正文、会话 ID 或回复正文标记 |

在隔离测试家目录中，相关回归 11 个文件、118 项通过，其中新增 5 项手机回复场景。

```powershell
node .\node_modules\vitest\vitest.mjs run --no-cache `
  test/application/mobileMessageHttp.test.ts test/application/messageDeviceApproval.test.ts `
  test/integration/messageReply.test.ts test/application/messageSend.test.ts `
  test/application/messageDispatchAuth.test.ts test/application/messageResultNotification.test.ts `
  test/application/messageInbound.test.ts test/application/ledgerReconcile.test.ts `
  test/application/mobileHttpHandler.test.ts test/domain/messageDispatchOutcome.test.ts `
  test/adapters/fakeMessageConnector.test.ts
npm run typecheck
npm run build
```

无新增依赖或数据迁移。回退手机接缝可保留已记录的计划与派发台账，使用本机的只读核对处理已派发结果。真实手机、认证器和消息平台留待 GATE-03、GATE-09；附件与自动回复另批。

<a id="next-11-feishu-group-reply-l0"></a>

#### 8.46c 飞书群消息读到回复的离线闭环（NEXT-11 切片 7，2026-11-20，L0）

首批聊天需求以用户可见群聊为主。宿主显式注入飞书只读连接器后，手机在群消息卡点击“回复”，提交刚读取到的 `conversation_id`、`message_id`、时间窗、发送时间和内容摘要。服务端通过同一只读连接器重新读取该消息，并核对：

- 读取主体仍是组合根绑定的 `open_id`；
- 消息仍属于指定群聊；
- 消息时间与 `expected_sent_at` 一致；
- 重新计算的内容摘要与页面看到的快照一致。

上述检查通过后，服务端用固定的本地消息账户创建 `message.reply` 计划，计划的目标版本绑定重新读取得到的消息内容摘要，原消息 ID 固定为本次重新读取的 ID。手机不能提交账户、平台、批准、nonce 或派发参数。原消息正文仍只进入私密载荷与已认证详情，不进入日志、低敏待处理、通知或核对摘要。

回复计划沿用既有手机挑战、逐条批准和独立派发。飞书派发适配器 `feishu-im` 只开放 `message.reply`；执行前重新核验 user access token 的 `open_id`，然后对精确原消息调用一次回复接口。普通 `message.send` 返回 `forbidden`。成功响应记录远端消息 ID；随后用同一 ID 做只读核对，校验群、文本正文以及 `parent_id`/`root_id` 与原消息的绑定。响应丢失时只查询既有回执，不自动重发。

回复入口只在 `createPersonalAgentHost` 的 `options.feishu.message_reply=true` 时装配，默认关闭。渲染的群聊页通过 `pi-conversation-reply` 元数据决定是否显示回复按钮；未启用时请求返回 `precondition_failed`，且连接器、计划与派发均不产生。内容漂移在规划阶段返回 `object_version_conflict`，时间漂移返回 `revision_conflict`。

离线回归覆盖：群消息快照生成计划、内容漂移零计划、未启用零入口、一次批准后只调用一次回复、已知远端消息的正文/群/原消息核对，以及重复派发不新增调用。测试使用合成飞书 token 与 faux HTTP 响应；真实租户权限、群可见性、回复权限、限频、撤销和真实回执仍由 GATE-09 统一验收。

### 8.47 个人事实与偏好的工作台入口（NEXT-05 切片 1，已实现）

本切片把既有 `FactService` / `ForgetService` 的状态机接到已解锁的本机私密工作台。快照 Context 展示事实来源与允许用途，页面提供纠正、停止使用、遗忘三种固定表单。三者语义不同，页面不合并：纠正更新值并显式确认，停止使用保留本地值但抑制后续使用，遗忘另行删除本地值。无表/迁移变化，schema 保持 **30**。

```text
WorkbenchContextSummary += {
  generation: integer,
  allowed_purposes: Purpose[],          # 现有 context_use / context_retain
  sources: WorkbenchFactSource[]        # 只含安全字段
}

WorkbenchFactSource = {
  source_id: string,
  source_kind: SourceKind,
  source_trust: SourceTrust,
  observed_at: instant,
  object_revision?: integer
}

submitFactAction(input) = {
  csrf_token: string,                   # 会话令牌，只出现在已解锁页面
  action: "correct" | "stop_use" | "forget",
  fact_id: fact id,
  expected_revision: integer,
  expected_generation?: integer,
  value?: string                        # 仅 correct；非空
}
```

- 来源与用途投影：只返回 `source_id`、`source_kind`、`source_trust`、`observed_at` 与可选 `object_revision`；不复制 `account_id`、`connector_id`、`inbox_item_id`、来源正文或账户主体。`allowed_purposes` 来自事实记录，不由客户端提交或改写。
- 纠正：必须同时携带 `expected_revision`、`expected_generation` 与新值；委托 `FactService.correct` 在同一事务内 CAS，写入新值、删除旧值对象，状态变为 `confirmed`、`explicitness="explicit"`、`source_trust="user_explicit"`，追加 `user_confirmed` 来源，revision/generation 各加一。纠正同时删除该事实的搜索索引，旧值在下一次 `rebuildSearchIndex` 前不可检索；重建只收录当前可用事实。
- 停止使用：委托 `ForgetService.forget(mode="stop_use")`，先写 tombstone 再抑制事实并删除搜索索引；本地值对象保留，返回 `deleted_local=false`、`residues=[]`。后续后台候选命中 tombstone 或已抑制状态时返回 `revision_conflict`。
- 遗忘：委托 `ForgetService.forget(mode="delete_local")`，在停止使用的步骤之外删除本地值对象，返回 `deleted_local=true`、`residues=["storage_journal"]`；快照值显示为 `（内容已不可用）`。远端删除、撤销连接器或账户遗忘不在本切片，仍按来源/账户目标失败关闭。
- 旧候选：纠正递增 generation，停止使用/遗忘写入覆盖当前 generation 与来源版本的 tombstone，并将事实置为 `suppressed`。仍持有旧 generation 或旧来源版本的后台候选均得到 `revision_conflict`；已确认事实不会被不同内容的推断覆盖。

手机「问 Pi」接受 `manage_private_fact(operation="prepare_stop_use", target)`。只定位唯一已确认事实，返回 `review_stop_use` 与安全状态，原答复登记当前事实版本的链接。已配对手机从原记忆页通过 `POST /mobile/facts/{id}/stop-use` 提交 `{ expected_revision }`，沿用同源 CSRF 和设备会话，核对页面修订号后以 `stop_use` 写墓碑、更新状态并清除搜索索引。响应为 `{ result: { state: "suppressed" } }`。本机值对象和任务 checkpoint 分别按既有生命周期保留。无表或迁移。

`search_private_workspace` 可按 `fact_kind` 检索当前记忆，关键词 `query` 可省略。按类型检索只返回该类型的已确认记忆，并在读取时检查有效期、`context_use` 和墓碑。`limit` 与 `excerpt_chars` 沿用统一搜索预算。用户续问和主动调研均可按类型查当前记忆，Pi 原生 checkpoint 继续保存当时的历史证据。
- 语义提取：`facts.propose` 始终只写 `candidate` + `inferred`，不自动确认；页面只对 `candidate`/`confirmed` 渲染动作表单，终态显示“（已结束）”。
- 会话与表单边界：`submitFactAction` 先要求已解锁会话且 actor 匹配（锁定 `unauthenticated`、其他本机 actor `actor_mismatch`），再以常量时间比较每会话 CSRF 令牌（不匹配 `forbidden`）。锁定页不渲染令牌或事实原文；表单只提交同源 `POST /workbench/facts`，字段固定且不含状态/来源/用途，页面无脚本或外部资源。本切片不新增网络监听，宿主必须只接受同源 POST 并由服务端复核令牌。
- 出口：不创建 Approval/ActionPlan/Outbox/Delivery，不调用连接器、模型或通知；日志只含命令名、成功/失败码与耗时，不含事实原文、来源标识或令牌。演示 `npm run e1:facts` 只使用临时私有库并打印计数、状态、generation 与布尔值。
- 不覆盖：真实 HTTP 宿主路由与限流、真实设备/passkey 验收、远端删除/撤销账户、通知与索引自动重建；本地值在遗忘前仍存于私有对象库，删除后只报告存储日志残留。回退移除工作台事实动作、页面表单与演示入口即回到本切片前，数据无需迁移。

### 8.48 本机每日/每周回顾（NEXT-06 切片 1，已实现）

```text
LocalReviewRequest = {
  period: "daily" | "weekly",
  window: { start_at: instant, end_at: instant },
  sources: Array<"commitments" | "inbox" | "actions" | "accounts" | "facts">,
  purpose: "triage" | "semantic_summary" | "commitment_tracking" | "context_use"
    | "context_retain" | "reconcile" | "notification" | "diagnostics",
  limit_per_source: integer              # 1..50，默认 20
}

LocalReviewView = {
  period, window, purpose,
  sources: LocalReviewSourceSummary[],   # 按请求顺序，每来源一项
  automation: { configured, state, schedule: null | {...} },
  model: "none", model_calls: 0, connector_calls: 0, external_effects: "none"
}

LocalReviewSourceSummary = {
  source, total: integer,
  entries: LocalReviewEntry[],           # 至多 limit_per_source
  truncated: boolean,
  counts: Record<entry-kind, integer>,   # 全量计数，零填充
  excluded_by_purpose?: integer          # 仅 facts
}
```

- 请求解析：`workbenchReviewInputSchema` 为严格对象，拒绝未知字段；`sources` 不得为空且不得重复；`end_at > start_at`；`daily` 跨度 ≤48h，`weekly` ≤8d；`limit_per_source` 为 1..50 的整数；未知 period/purpose `invalid_request`。窗口为半开区间 `[start_at, end_at)`。
- 来源读取：只读 `sources` 中列出的台账，未选中的台账不查询、不计数、不出现在输出中；每个来源单次读取后在内存中过滤窗口、排序、截断，不跨来源拼接正文。承诺标题与 Inbox 首行预览是长度受限的展示字段；事实只投影 `kind`/`state`/`generation` 与计数，不返回值或来源标识。
- 事实门：事实按 `allowed_purposes` 判断，`purpose` 不在允许列表中的事实计入 `excluded_by_purpose` 且不出现在 `entries`；`suppressed` 事实同样排除并计数。`total` 与 `counts` 反映窗口内全部事实，`entries` 只含可见项。
- 有界与稳定输出：`entries` 时间降序、同时间按标识升序，仅截断 `entries`，`total`/`counts` 保持全量；`truncated` 表示存在未展示项。
- 自动化投影只读：取第一条 `local_review` 策略，按 `policy_id` 读取 profile，返回启用状态、周期与通知模式，并即时计算 `quiet_now`；不创建 occurrence、不写 outbox/delivery、不排队。未注册策略时 `configured=false`、`schedule=null`。
- 工作台边界：`getReview` 要求已解锁会话且 actor 匹配（锁定 `unauthenticated`、其他本机 actor `actor_mismatch`）；`getReviewPage` 在锁定时返回 401 且不含任何回顾内容，解锁页 `no-store`、`CSP default-src 'none'`、无脚本与表单，不渲染事实值。
- 出口：模型与连接器调用均为 0，不写通知/Delivery，不产生外部效果；日志只含命令名 `getLocalReview`、成功/失败码与耗时。演示 `npm run e1:review` 只使用临时私有库。
- 不覆盖：按策略定时生成、静默/预算约束下的实际投递、真实本地模型接入与手机端回顾页均不在本切片；回退移除回顾契约、服务、页面分区与演示入口即回到本切片前，schema 仍为 30，无迁移。

### 8.49 策略调度的本机回顾摘要（NEXT-06 切片 2，已实现）

```text
AutomationSchedule.local_review? = {
  period: "daily" | "weekly",
  sources: Array<"commitments" | "inbox" | "actions" | "accounts" | "facts">,
  purpose: LocalReviewPurpose,
  limit_per_source: integer              # 1..50
}

LocalReviewRunResult = {
  outcome: "queued" | "deferred" | "skipped",
  reason?: "unregistered" | "paused" | "notification_off"
    | "already_queued" | "invalid_policy",
  policy_id?, period?, review_ref?, window?,
  delivery_id?, delivery_state?, next_retry_at?,
  counts: { commitments, inbox, actions, accounts, facts },
  model: "none", external_effects: "none", model_calls: 0, connector_calls: 0
}

LocalReviewDigestArgs = {
  review_ref: "review_<32 hex>",
  period: "daily" | "weekly",
  commitment_count, inbox_count, action_count, account_count, fact_count: integer >= 0
}
```

- 注册期校验：`local_review` 配置只允许出现在 `local_review` 模板上；该模板必须携带配置。`sources` 非空、去重且属于白名单，`purpose` 属于回顾用途白名单，`limit_per_source` 为 1..50 整数；`cadence_ms` 必须等于周期（daily `86_400_000`、weekly `604_800_000`）。任一不满足均为 `invalid_request`，不落策略行。契约 schema 与行读取 schema 都使用严格对象；旧策略缺少 `local_review` 仍可读取，但宿主触发按 `invalid_policy` 跳过。
- 宿主触发：`ReviewService.runScheduled(actor)` 命令名 `runScheduledReview`，不要求工作台解锁（调用方是本地宿主组合根）。按 `policy_id` 升序取第一条 `local_review` 策略，门顺序为 `unregistered → paused → invalid_policy → notification_off → already_queued`；前四类在读取任何私密来源之前返回，`counts` 全 0。
- 窗口与周期键：窗口为尾部半开区间 `[now - period, now)`；daily 周期键为当前 UTC 日期，weekly 为当前 UTC 周一的日期。去重来源键为 `local_review:{policy_id}:{period}:{period_key}`（逐段 `encodeURIComponent`），同一策略、周期与周期键最多一条 Delivery；`review_ref = "review_" + sha256(source_id)` 十六进制前 32 位，作为通知中的不透明引用。
- 投递计划：复用死信提醒的纯规则。静默时段只顺延到静默结束后的第一分钟；每日预算按计划投递日的 UTC 自然日统计（`countDeliveriesByTemplate`：已送达取 `updated_at`，否则取 `next_retry_at` 或 `created_at`），逐日寻找空位、最多顺延 30 天，不丢弃回顾事实。命中任一时以 `retry_wait` + `next_retry_at` 表示顺延，`expires_at = max(now, deliver_after) + 24h`，relay 到点前跳过、到点后正常投递。
- 摘要载荷：Delivery/outbox 同事务写入，`template_id="local_review_digest"`、`source_kind="system"`、`recipient="local_workbench"`、`source_revision=1`；`safe_args` 只有 `review_ref`、`period` 与五个来源计数，不含标题、预览、事实值、来源标识、账户或策略参数。
- 通知模式：显式 `notification.mode="off"` 时只跳过（不写 Delivery）；`immediate`/`digest` 都排队同一张计数摘要卡。模拟通道配置手机工作台 HTTPS origin 时，卡片深链直接指向该 origin 的 `/mobile/review/page`，只带固定周期、事务/收集箱/执行回执来源和 `triage` 用途；未配置 origin 时保留固定回退 `pi-workbench://review`。`available_actions` 仅 `private_workbench.open`；多余字段、越界引用或负数计数返回 `sink_denied`，不记录卡片。
- 只读投影：`LocalReviewScheduleSummary` 新增 `review`（策略冻结的回顾选择；缺失为 null）与 `last_delivery`（最近一次 `local_review_digest` 的 `state`/`attempts`/`updated_at`/`next_retry_at`）。工作台页面展示配置与最近投递时间，仍不渲染 `safe_args` 或任何私密正文。
- 出口与隐私：模型与连接器调用为 0，不创建 Approval/ActionPlan，不产生外部效果；日志只含命令名、成功/失败码、`delivery_id` 与 `notification.deferred` 布尔事实，不含计数、标题、预览或事实值。宿主返回的 `counts` 只用于本地调度诊断，不进入通知或普通事件。
- 兼容、回退与不覆盖：无迁移，回顾配置存放在既有 `automation_policies.schedule_json`，schema 仍为 30；删除 `local_review` 配置即回到切片 1 行为。回退移除 `runScheduled`、摘要写入、通道分支、页面分区与演示块即回到本切片前。真实本地模型、手机端回顾页、宿主定时器与真实通道投递仍不在本切片，需单独授权。

### 8.50 手机端只读回顾页（NEXT-06 切片 3，已实现）

```text
GET /mobile/review       # JSON: { review: LocalReviewView }
GET /mobile/review/page  # HTML: data-page="review"

query: period=daily|weekly
       sources=<commitments|inbox|actions|accounts|facts>   # 可重复，至少 1 个且不得重复
       purpose=<LocalReviewPurpose>
       limit_per_source=1..50                                # 可选，缺省 20
```

- 会话边界：两条路由都先经过手机 HTTP 边界会话校验，并在读取任何来源前复核设备仍为活动状态；缺失/无效会话返回 401，已冻结设备返回 403 `device_frozen`。请求体被忽略；`GET` 之外的方法不匹配路由。
- 默认与严格查询：空查询使用 `daily + commitments,inbox + triage`，便于通知或无参数入口直接打开；带查询时只接受 `period`、`sources`、`purpose`、`limit_per_source` 四个键，未知键、单值键重复、空 `sources`、重复来源、非法 period/purpose、`limit_per_source` 非正整数或超出 1..50 均为 `invalid_request`，且不产生回顾命令日志。
- 服务端窗口：窗口由注入时钟按 `localReviewWindow(period, now)` 推导为尾部半开区间 `[now - period, now)`；客户端不能提交 `start_at`/`end_at`，不能扩大窗口或回看任意历史。
- 设备 actor：`ReviewService.getDeviceReview` 命令名 `getDeviceLocalReview`，只接受 `surface="paired_device"`、`user_verification="passkey"` 且 `verified=true` 的 actor；本机 actor 与自述设备字段的直接调用均返回 `forbidden`。
- 只读投影：JSON 与 HTML 复用切片 1 的确定性回顾视图；事实只显示 `kind`/`state`/`generation` 与计数，账户只显示 `account_id`，均不包含事实值、来源标识或账户主体。页面按“事务、收集箱、执行回执、账户、记忆事实”分区展示计数、截断与 `excluded_by_purpose`，只链接三个预置的组合（每日承诺与收集、每日全部来源、每周全部来源）。事务与收集箱行直达原 Inbox 详情，各动作执行回执直达对应台账详情；其他条目保持纯文本。
- 页面边界：`data-page="review"`，`no-store`，CSP `default-src 'none'; script-src 'self'; connect-src 'self'`；页面无表单、无按钮、无内联脚本，手机脚本只处理计划页，回顾页保持惰性。页面不创建策略、不写 Delivery、不触发调度。
- 出口：模型与连接器调用均为 0，不产生通知或外部效果；日志只含命令名 `getDeviceLocalReview`、成功/失败码与耗时，不含查询参数、标题、预览、事实值或账户主体。
- 验证：`test/application/mobileReviewHttp.test.ts` 覆盖 JSON/HTML 两条路由、窗口边界、来源顺序、`no-store` 与 CSP、预置链接转义、空查询默认视图、事务/回执直达及目标页可打开、非法查询零命令、未认证 401、冻结 403 与 actor 拒绝，并在响应/日志中检查事实值与账户主体 canary 不出现。`test/integration/localReviewAcceptance.test.ts` 用同一合成库每日、每周排队并核对指向手机工作台 HTTPS 的深链。
- 兼容、回退与不覆盖：无迁移，schema 仍为 30；回退移除两条路由、查询解析、手机页面渲染与 `getDeviceReview` 即回到切片 2。真实本地模型、宿主定时器、真实通道投递与手机端写操作仍不在本切片。

### 8.51 宿主触发的回顾调度 tick（NEXT-06 切片 4，已实现）

```text
ReviewService.runScheduledTick(actor) -> LocalReviewTickSummary
  # 命令名 runScheduledReviewTick

LocalReviewTickSummary = {
  policies: integer,            # 当前登记的 local_review 策略总数
  processed: integer,           # 本次实际处理数，最多 8
  truncated: boolean,
  queued: integer, deferred: integer, skipped: integer,
  entries: Array<{
    policy_id,
    result: LocalReviewRunResult,
    next_due_at?: ISO instant   # daily 次日 00:00Z；weekly 下周一 00:00Z
  }>,
  model: "none", external_effects: "none", model_calls: 0, connector_calls: 0
}
```

- 宿主节拍：不启动 timer、不自动重试；宿主按自己的间隔反复调用。一个 tick 在一个事务内按 `policy_id` 升序处理最多 8 个 `local_review` 策略；超出的策略留到下一次 tick，不丢弃，也不读取其来源。未登记任何回顾策略时返回 `policies=0` 的空摘要。
- 门顺序不变：每个策略仍按 `paused → invalid_policy → notification_off → already_queued` 判定，前四类都在读取私密来源之前返回，`counts` 全 0。单个策略配置无效只跳过该策略，不影响同一 tick 的其他策略。
- 去重与预算：同一策略、周期与周期键最多一条 Delivery；同一 tick 内的多个策略共享 `local_review_digest` 模板的每日预算，先处理的策略排队，后续策略按既有规则顺延到下一 UTC 日。
- 来源与隐私：只有通过全部门的策略才读取其显式来源；摘要只含结果、计数与时间，不含标题、预览、事实值、账户主体或策略配置。日志事件 `review.tick` 只记录本次处理数量。
- 下一周期：`next_due_at` 为下一自然周期起点（daily 次日 00:00Z，weekly 下周一 00:00Z）；策略暂停、配置无效或未进入周期判定时缺失。
- 出口：模型与连接器调用为 0，不创建批准/意图，不产生通知或外部效果。宿主 tick 不要求工作台解锁，但私密条目仍只经 `getReview` 与手机只读回顾页读取。
- 兼容、回退与不覆盖：无迁移，schema 仍为 30；`runScheduled` 保持“按 `policy_id` 只处理第一条策略”的既有行为。回退移除 `runScheduledTick`、`review.tick` 事件与演示块即回到切片 3。真实本地模型、真实通道投递与 OS 定时唤醒/常驻仍不在本切片。

### 8.51a private Pi 的自然语言回顾（NEXT-06 切片 5，已实现）

```text
get_private_review({
  period: "daily" | "weekly",
  sources?: Array<"commitments" | "inbox" | "actions" | "accounts" | "facts">,
  limit_per_source?: 1..50
}) -> {
  generated_at, period, window, purpose: "context_use",
  sources: Array<{
    source, total, returned, truncated,
    counts, excluded_by_purpose, entries
  }>,
  open_path,
  model: "none", external_effects: "none",
  model_calls: 0, connector_calls: 0
}
```

- 工具选择：`MobileAgentRequestService` 在 current private run 中注册 `get_private_review`，Pi 根据“今天做了什么”“这周需要关注什么”等自然语言自行选择周期与可选来源；客户端仍只提交自然语言，不能声明工具、时间窗、用途或设备。
- 宿主固定项：调用前用既有待处理投影复核配对设备仍为 active，再由注入时钟计算 `[now - period, now)` 尾随窗口。用途固定为 `context_use`；不接受客户端或模型传入任意起止时间，也不扩大账户、用途或私密读取范围。
- 复用回顾：工具调用 `ReviewService.getDeviceReview`，与手机回顾页共用 `buildLocalReview`、来源过滤、半开时间窗、截断、状态计数、tombstone 和停止使用规则，不另造摘要器或第二套查询。
- 模型可见结果：事务显示有界标题、状态、截止与更新信息；收集箱显示 80 字首行预览、来源种类和状态；执行回执显示动作类型、执行态、核验态和关注标记；账户只显示状态与健康；事实只显示种类、状态和时间。所有内部标识、revision、generation、账户主体、来源标识、事实值、载荷、safe_ref 和远端标识均不进入工具结果。
- 有界与打开：缺省读取五个来源、每来源 10 项；单来源最多 50 项。`truncated` 和总计数保持截断前的准确值，`open_path` 只指向按同一周期、来源、用途和上限构造的手机只读回顾页。
- 遗忘与抑制：收集箱沿用 tombstone 过滤；事实在 `suppressed` 状态或仍有 tombstone 阻止时都不进入条目，只计入 `excluded_by_purpose`，旧值不会因自然语言回顾重新可见或写回。
- 出口：只读本地库，不创建批准、意图、Delivery、通知或计划，不调用邮件、飞书或其他连接器。日志仍只有既有 `getDeviceLocalReview` 命令名、结果码与耗时，不含回顾内容。
- 验证：`test/application/privateReviewAgentService.test.ts` 覆盖每日/每周窗口、来源选择、截断、事实值隐藏、内部标识隐藏、tombstone/停止使用排除、设备冻结与未配对拒绝；`test/application/localReview.test.ts` 补 tombstone 失败关闭；`test/integration/gate03MobilePi.test.ts` 用真实 Pi SDK 1.5.2 + faux provider 验证模型自主选择 `get_private_review`，cloud provider、连接器和外部效果均为 0。
- 兼容、回退与不覆盖：无表/迁移，schema 保持 **39**。回退移除工具、组合根装配与测试即回到手机页手动回顾；真实本地模型意图稳定性、OS 定时唤醒、通知投递与真机体验仍由 GATE-10/GATE-03 统一验收。

### 8.51b 跨台账动作回执进入回顾（NEXT-06 切片 6，已实现）

```text
LocalReviewActionEntry = {
  kind: "actions",
  plan_id,
  safe_ref?,                 # 旧课程计划可能缺失
  revision,
  action_type: "email.send" | "social.react" | "course.upload"
    | "course.submit" | "course.resubmit" | "message.send" | "message.reply",
  execution_state,
  verification,
  needs_attention,
  updated_at
}
```

- 来源：`ReviewService` 仅在请求选择 `actions` 时读取五类动作台账；账户范围过滤先于派发查询，未选来源和范围外动作均不读取。邮件、社交、课程上传、课程提交/重交、消息发送与回复映射为同一只读条目，不拼接正文、收件人、会话、课程文件、目标对象或远端标识。
- 状态：有派发记录时以派发状态覆盖计划态，`dispatching`/`intent_recorded` 统一投影为 `dispatch_intent`；课程放弃投影为 `cancelled`。核验取邮件回执或动作派发记录。课程上传回执显示 `inconclusive`；课程提交和重交仅在原派发经读回达到 `succeeded` 时显示 `verified`。失败、未知、未决派发和异常核验进入“需要关注”。
- 深链：手机回顾按动作类型映射到 `email_action`、`social_react`、`course_upload`、`course_submission` 或 `message_send`，只携带安全引用；旧课程计划没有 `safe_ref` 时仍显示状态但不提供链接。私网 Pi 工具继续不返回安全引用或内部标识。
- 筛选：手机回顾和 `get_private_review` 可指定 `action_types`，在计数和条数上限之前按操作种类筛选。只传操作类型时，Pi 工具默认读取对应回执来源。工具返回可打开同一筛选结果的 `open_path`，手机答复支持此只读回顾路径的链接。筛选只读取已保存的状态，刷新页面会在原时间窗规则下重新读取，不发起远端核验。
- 出口：只读本地库，模型、连接器和外部效果均为 0；日志不增加回顾正文或动作载荷。无表/迁移，schema 保持 **39**。
- 验证：`localReviewActions.test.ts` 用合成邮件、社交、课程上传、课程提交、消息发送和回复验证六类动作、账户范围、状态、安全引用与载荷 canary；`mobileReviewHttp.test.ts` 验证邮件、社交和消息回执各自打开正确台账。定向 4 文件/22 项、typecheck/build 与 `git diff --check` 通过。

### 8.52 public MCP 传输生命周期与出口准备（NEXT-09 切片 1，已实现）

```text
McpTransportService.start(actor, {resource_id, version, environment?}) -> McpTransportStatus
  # 命令名 startMcpTransport；宿主按 `mcp_server:{id}@{version}` 注入传输主机
McpTransportService.stop(actor, {resource_id, version}) -> McpTransportStopResult
McpTransportService.status(actor, {resource_id, version}) -> McpTransportStatus
McpTransportService.list(actor) -> McpTransportList

McpTransportStatus = {
  resource_id, version,
  state: "stopped" | "running" | "failed",
  activation: "active" | "disabled" | "missing",
  stale: boolean, accepting_calls: boolean,
  tools: string[], env_keys: string[],
  limits: { timeout_ms, max_response_bytes, max_connections },
  started_at?: ISO instant, failed_code?: ErrorCode
}
McpTransportStopResult = {
  outcome: "stopped" | "skipped",
  reason?: "not_running" | "version_mismatch",
  resource_id, version
}
```

- 前置检查：目录必须登记该版本且 lane 为 `public`；激活台账必须为同一版本、同一 `content_digest` 的 `active`；同一资源同一时间只允许一个版本运行；全局同时运行上限 4；每个资源连接上限 1。前置失败不创建记录、不调用主机。
- 环境逐键构造：启动输入的键必须与目录 `env_keys` 完全一致（多传、少传都拒绝），目录与输入都拒绝 `TOKEN`/`SECRET`/`PASSWORD` 等秘密类名称；单值上限 4096 字节、总上限 16 KB。服务只把键与值交给注入主机，不继承宿主环境，也不把值写入记录、状态或日志。
- 启停语义：同一版本重复启动是幂等读，不再次调用主机；主机启动失败记录 `failed` 与 `failed_code` 后抛出，重试必须由用户再次显式调用；启动超时属于结果未知，不自动重试，若主机稍后返回连接只做补偿性停止。停止失败保留 `failed` 记录与连接，可由用户再次显式 stop；未运行或版本不一致返回 `skipped`。
- 漂移与可调用性：运行中若激活台账被停用、切到其他版本或摘要变化，`stale=true` 且 `accepting_calls=false`，必须显式停止并重新审查；`list` 只包含当前进程内的记录，进程重启后回到 `stopped`。
- 隐私与出口：状态只含工具名、环境键名、上限与时间，不含命令、origin、来源、环境值、工具结果或凭据；日志事件 `resource.transport_started`/`resource.transport_failed`/`resource.transport_stopped` 只带 `resource_id` 与稳定 code。服务本身不创建子进程、不打开网络、不读取真实文件或宿主环境。
- 兼容、回退与不覆盖：无迁移，schema 仍为 30；缺省不注入主机时启动失败关闭（`connector_unavailable`）。回退移除服务、端口、演示与命令名即回到 E1-f-6 的“启用台账不等于传输已启动”。真实进程/网络执行与真实 MCP 握手仍单列授权范围。

### 8.53 public MCP 工具调用经已启动传输（NEXT-09 切片 2，已实现）

切片 1 只把连接交给宿主却不暴露调用口，切片 2 在同一批前置检查之后增加一次只读调用，仍然不启动子进程、不打开网络、不做真实 MCP 握手。

```text
callTool(actor, { resource_id, version, tool, arguments }) -> McpTransportCallResult
McpTransportCallResult = {
  resource_id, version, tool,
  content: string,
  byte_length: number
}
```

- 命令名：`callMcpTransportTool`，经 `runCommandAsync` 记录 `command.succeeded`/`command.failed`；成功事件只带命令名与耗时，不出现参数或结果正文。
- 输入复用 E1-f-2 的 `publicMcpToolCallInputSchema`：工具名需匹配资源标识符模式，参数只允许标量与标量数组（`McpToolArguments`），禁用对象/嵌套/null。
- 检查顺序：目录登记该版本且 lane 为 `public`（否则 `forbidden`）；激活台账为同版本、同摘要的 `active`；本进程存在同一版本的 `running` 连接。任一失败抛 `precondition_failed` 且不调用主机。
- 漂移：`statusOf` 判定 `accepting_calls=false` 时调用直接拒绝，提示显式停止并重新审查；不会自动切换版本、不会在调用路径上重新启动。
- 白名单与大小：工具必须在该绑定启动时的 `tools` 列表内（否则 `scope_denied`）；参数序列化后按 UTF-8 计字节，超过 `MCP_TRANSPORT_MAX_REQUEST_BYTES`（16 KB）抛 `payload_too_large ["arguments"]`。两项都在调用主机前拒绝。
- 超时与结果校验：调用受资源目录 `timeout_ms` 约束，超时抛 `deadline_exceeded` 且只表示结果未知；响应必须是字符串（否则 `connector_response_invalid`），UTF-8 字节数不得超过 `max_response_bytes`，结果 `byte_length` 为实际字节数。
- 不重试、不自停：调用失败或超时都不会重发、换工具或自动停止传输，传输保持 `running`，由用户决定重试或显式 stop；这与“结果未知先查询、禁止自动重发”一致。
- 隐私与出口：返回结果只含资源标识、工具名、合成文本与字节数；不返回命令、origin、来源、环境值或凭据。服务不创建子进程、不打开网络、不读取真实文件或宿主环境；真实 MCP 握手与真实工具执行仍在后续单独授权。
- 兼容、回退与不覆盖：无迁移，schema 仍为 30。回退移除 `callTool`、对应端口方法与演示行即回到 §8.52 的生命周期接缝。真实进程/网络执行、真实 MCP 握手与工具调用仍单列授权范围。

### 8.53a private MCP 的宿主准入与模型工具面（NEXT-09，已实现）

```text
PersonalAgentHostConfig.private_mcp?: Array<{
  resource_id, version,
  endpoint: HTTPS | loopback-HTTP,
  auth?: { type: "magpie_gateway_key", token_env: string },
  protocol_version: "2025-06-18",
  tools: string[],
  data_categories: string[],
  timeout_ms, max_response_bytes
} | {
  ...same metadata,
  project_server: string,
  auth?: { type: "magpie_gateway_key", token_env: string }
}>
PersonalAgentHostConfig.private_mcp_project_file?: absolute path

read_mcp_tool({
  tool: "<resource_id>/<tool from activation>",
  arguments?: McpToolArguments
}) -> string

discover_mcp_tools({ source?: "<resource_id>" }) -> {
  sources: Array<{
    resource_id, version,
    tools?: Array<{
      name, title?, description?,
      input_schema
    }>,
    error?
  }>
}
```

- 准入：只有宿主显式登记的 `private_mcp` 才进入 private 目录与独立启用台账。端点只接受固定 HTTPS 或回环 HTTP；项目文件只能在宿主指定的 `private_mcp_project_file` 中按名引用。缺省配置不加载桌面 Pi、Qoder 或其他会话中的 MCP。
- Magpie 认证：`auth.type="magpie_gateway_key"` 只登记环境变量名，不登记明文，并要求端点使用 HTTPS。宿主逐项解析后注入 `Authorization: Bearer <key>`，并在每次连接前用同一密钥调用 `/v1/magpie/limit`；变量缺失、401、403、429、重定向或非 JSON 对象预检均失败关闭，MCP 初始化与工具请求为 0。密钥值不进入配置序列化、目录摘要、启用记录、状态、页面或日志；摘要只绑定认证类型与变量名。
- 工具面：宿主把当前 active 服务中的已登记工具表达成枚举参数 `tool`，Pi 可选择工具并填写查询参数。`discover_mcp_tools` 未指定来源时只返回登记目录 `{ sources: [{ resource_id, tools: [{ tool, preset }] }] }`；指定来源后复用 Pi MCP 的 `tools/list` 读取该服务的说明和输入 schema，再按已登记工具过滤。说明与 schema 是外部资料。
- lane 与出口：private MCP 只通过 private Pi 的本地模型使用，独立于 public MCP 和 public Pi 的配置、启用记录及连接；不会回退到 cloud lane。工具结果仍是 private 且应按不可信参考资料处理。
- 副作用：工具面当前用于只读检索。结果不能创建批准、修改账户权限或触发外部写；邮件、消息等写操作仍使用宿主独立预览、批准、单次派发与核对。
- 兼容、回退与不覆盖：无新表或迁移，继续使用当前资源目录与激活台账。移除 `private_mcp` 配置即撤回后续工具选择；合成回归覆盖认证预检、错误密钥零 MCP 初始化、工具元数据白名单、schema 发现、白名单单次调用和会话关闭。真实 Magpie、平台权限和手机模型表现留统一验收。

### 8.54 按服务的认证适配清单与离线就绪核对（NEXT-08 切片 1，已实现）

E1-c-1 已有统一会话状态机与合成策略，但没有“某个真实服务按用途需要什么声明”的前置清单。本切片新增静态清单与只读核对，只比较已登记的连接器 manifest 与已注入的策略声明。

```text
AuthAdapterProfile = {
  profile_id, service, connector_id, auth_kind,
  purpose: "read" | "write",
  strategy_id,
  response_mode: "bounded_read_only" | "write_readback",
  challenge_ttl_max_ms, session_ttl_max_ms,
  refresh_required, min_refresh_margin_ms
}
list(actor) -> AuthAdapterReadinessView
AuthAdapterReadinessView = {
  generated_at, real_execution: "not_run",
  ready: number, blocked: number,
  entries: [{
    profile_id, service, connector_id, auth_kind, purpose, strategy_id,
    response_mode, refresh_required,
    state: "ready" | "blocked",
    blockers: AuthAdapterBlocker[],
    missing_capabilities: AuthCapability[],
    observed?: {
      auth_kind, transport, capabilities,
      challenge_ttl_ms, session_ttl_ms, refresh_margin_ms
    }
  }]
}
```

- 一条清单只覆盖一个 `service + connector_id + purpose`；读写用途必须分别声明，读取就绪不会派生写入清单。同一三元组被多条清单重复声明时，双方都记 `duplicate_profile`；`profile_id` 与策略标识仍要求唯一。
- 必需能力按用途推导：read 为 `begin` / `complete` / `verify_subject`，write 额外要求 `revoke`。能力以 descriptor 声明与实际方法存在的交集为准；缺失项列入 `missing_capabilities` 并触发 `capability_missing`。
- 期限与刷新：策略的 `session_ttl_ms` / `challenge_ttl_ms` 不得超过清单为该服务声明的上限（`session_ttl_exceeded` / `challenge_ttl_exceeded`）；`refresh_required` 时策略必须支持刷新（`refresh_missing`），且刷新余量不得低于清单下限（`refresh_margin_insufficient`）。服务不设置全局固定刷新时长。
- 传输与响应形态：`ready` 要求策略 `transport="network"`，合成传输记 `synthetic_transport`，不能据此认为真实适配完成；`response_mode` 必须与用途一致（read → `bounded_read_only`，write → `write_readback`），不一致在构造期 `invalid_request`。
- 连接器与策略绑定：连接器必须已注册，且清单的 service / auth_kind 与 manifest、strategy 一致；否则分别记 `unknown_connector`、`connector_service_mismatch`、`connector_auth_mismatch`、`unknown_strategy`、`strategy_auth_mismatch`。阻断原因按固定顺序输出，便于稳定比较。
- 只读语义：`real_execution` 恒为 `not_run`，`ready` 只表示清单与声明自洽，不代表真实认证已执行。服务不调用策略方法、不读取凭据保险库、不打开网络、不写数据库；视图不含账号、主体、凭据标识或 scope 字符串。
- 命令与隐私：命令名 `getAuthAdapterReadiness`，只经 `runCommand` 记录 `command.succeeded` / `command.failed`（命令名与耗时），不记录清单、连接器、策略标识或任何声明内容。
- 兼容、回退与不覆盖：无迁移，schema 仍为 30。回退移除契约、纯评估、服务、命令名与 `e1:auth` 演示即回到 E1-c-1 的会话能力。把认证会话接入既有派发、真实 subject/期限/刷新/撤销核验与真实认证执行不在本切片，仍见 NEXT-08 后续切片与 GATE-02/GATE-04。

### 8.55 认证会话接入统一派发复核（NEXT-08 切片 2，已实现）

切片 1 只回答“清单与声明是否自洽”，本切片在统一派发复核 `DispatchReadiness` 上增加可选写授权门，让既有派发命令在写意图前确认“本进程内是否有一份可用于写的服务认证会话”。门是纯比较，不执行认证、不读令牌。

```text
DISPATCH_AUTH_BLOCKERS = [
  "connector_unregistered", "write_session_missing", "auth_kind_mismatch",
  "synthetic_transport", "session_not_ready", "subject_not_verified",
  "account_blocked", "token_expired"
]
DispatchAuthCheck = { authorized: boolean, blockers: DispatchAuthBlocker[] }

DispatchReadiness.assertReady(actor, planId, planDigest, accountId) -> void
DispatchReadinessOptions = { authGate?: DispatchAuthGate }
DispatchAuthGate = {
  check(accountId) -> DispatchAuthCheck,
  assertWriteAuthorized(accountId) -> void
}
```

- 组合根与开关：`createLedgerDispatchReadiness(deps, ledger, { authGate })` 只在宿主显式注入时启用。默认 `createActionCenter` 不注入认证门，既有派发行为、错误码与测试保持不变；回退移除门与 `accountId` 实参即回到既有统一复核（§8.26–8.27 与 NEXT-02 说明）。
- 事实来源：账户当前状态与连接器 manifest 的 `auth_kind` 来自私有存储与受控注册表；会话只取 `AccountAuthService.sessionsForAccount` 的只读投影（状态、用途、传输、主体状态、`token_expires_at`），不含令牌、主体原文或凭据标识。门不调用策略方法、不写数据库、不打开网络。
- 读写分离：只考虑 `purpose="write"` 的会话；读会话就绪不会派生写授权，缺失时报告 `write_session_missing`。会话 `auth_kind` 必须与连接器 manifest 一致，否则 `auth_kind_mismatch`。
- 传输与状态：`transport="synthetic"` 一律阻断（`synthetic_transport`）；会话必须 `state="ready"` 且 `subject_state="verified"`，账户必须 `active`，令牌必须存在且未过期。账户记录缺失按 `account_blocked`；连接器未登记按 `connector_unregistered`。
- 确定性选择：同一账户可能存在多个写会话。先按传输（`network` 优先于 `synthetic`），再按状态（`ready` → `refresh_required` → `pending_verification` → `needs_user_action` → `reauth_required` → `revoked`），最后按 `strategy_id`、`session_id` 选择唯一候选，避免结果随注册顺序变化。
- 阻断顺序：所有适用阻断原因按上述固定顺序返回，便于比较与记录；`authorized=true` 只表示认证会话可用，能力门、批准绑定、载荷摘要与账户检查仍由各派发服务逐项执行。
- 复核位置与失败语义：认证门在目标前置检查、最终预览与计划摘要比较之后、写意图之前运行；失败抛 `reauth_required`，不写意图、不消费批准、不调用连接器。成功也不额外创建批准或消费 nonce。
- 接入范围：邮件派发、课程上传、课程提交与社交反应四个既有复核点都传入计划所属账户；它们仍保留各自的预检、事务内 CAS 与 intent-before-call。消息派发不使用该统一复核接口（目标前置检查/最终预览暂不支持 `message_send`），由切片 3 在消息服务上直接注入同一认证门（§8.56）。
- 隐私与出口：`check` 结果只含布尔与稳定阻断枚举；日志仍由各派发命令记录 `command.succeeded`/`command.failed`，不新增会话、主体、策略或令牌字段。演示 `e1:dispatch-auth` 只输出状态、阻断原因与计数。
- 验证与不覆盖：新增 10 条纯评估用例与 6 条门/派发集成用例；全量 135 文件 / 1296 通过 + 1 跳过。演示显示：无会话阻断 → 读会话仍阻断 → 网络写会话就绪后单次派发 → 合成传输阻断，fake 连接器调用仅 1 次。无迁移，schema 仍为 30；真实认证执行、真实 subject/期限/刷新/撤销核验、真实账户接入仍单列授权。

### 8.56 message.send 派发接入写认证门（NEXT-08 切片 3，已实现）

切片 2 把认证门接到统一派发复核，但消息派发不经过该接口（目标前置检查与最终预览暂不支持 `message_send`）。本切片在消息派发服务上直接注入同一个门，不新增表、字段或迁移。

```text
MessageSendServiceOptions.authGate?: DispatchAuthGate
MessageActionCenterOptions.authGate?: DispatchAuthGate
```

- 位置与顺序：门在账户锁内、初次只读校验（计划、批准绑定、计划/批准期限、nonce、账户主体/同意版本、连接器、载荷摘要）通过之后、写意图事务之前执行；失败抛 `reauth_required`，不写 `dispatching`、不消费批准、不调用连接器，计划保持 `approved`。
- 事实来源与语义：与切片 2 共用 `createDispatchAuthGate`，只读账户状态、连接器 manifest 的 `auth_kind` 与进程内会话投影；只认写用途、`ready`、主体已验证、`network` 传输、令牌未过期的会话，合成传输、读会话与过期令牌仍阻断。门不读令牌、不调用策略、不写存储。
- 不替代既有检查：批准消费、账户主体/同意版本、nonce、能力门、载荷摘要与 intent-before-call 仍由消息服务逐项执行；门只回答“是否有可用于写的新鲜认证会话”。
- 开关与兼容：`MessageSendService` 与 `createMessageActionCenter` 的新选项可选；未注入时行为与 NEXT-11 完全一致，既有消息测试不变。
- 隐私与出口：日志仍只记录命令名/状态与既有安全事件，不含正文、会话、主体或令牌；演示只打印状态、阻断原因与计数。
- 验证与不覆盖：新增 1 文件/5 项测试；全量 136 文件 / 1301 通过 + 1 跳过。演示新增消息段落：无写会话 `reauth_required`，写会话就绪后 `succeeded/verified` 且 fake 连接器调用 1 次。无迁移，schema 仍为 30；真实认证执行、真实消息平台与 GATE-02/GATE-04 仍单列授权；手机消息路由与设备批准沿用既有路径，不因认证门改变。

### 8.57 策略回顾按账户范围与当前授权过滤（AUDIT-09，已实现）

策略回顾此前只要通过暂停/通知/周期去重门就读取全部本地对象，与“自动化只处理已声明账户”的边界不一致。本修复在服务层收敛读取范围，不改契约、不改 schema。

```text
ReviewService.runPolicy
  -> buildReview(tx, request, now, scope?)
       -> 先按 scope 过滤对象，再读取标题/预览等私密文本
```

- 范围来源：`policy.account_ids` 为空时保持旧行为（全量只读），既有策略与测试不变；非空时 `content` 只包含这些账户中当前 `state === "active"` 的账户，`accounts` 保留声明的账户集合。
- 对象规则：承诺必须有非空 `account_ids` 且全部落在内容范围内；收件项、行动计划与事实必须有 `account_id` 且落在内容范围内；账户来源只展示声明账户的元数据（状态/健康），不因其暂停而隐藏免敏元数据。
- 读取顺序：先过滤再读 `title_ref`/`content_ref`，未进入范围的私密正文根本不读取；`getReview` 与 `getDeviceReview` 是用户显式请求，不加策略范围。
- 失败与去重：非空范围但无可用账户时计数全零，仍按周期键排队低敏摘要，保留持久去重语义；不新增跳过原因。
- 隐私与出口：摘要只携带计数与不透明引用；新测试用账户 B 的 canary 校验其不出现在摘要 `safe_args` 与日志中。
- 验证与不覆盖：新增 1 文件/3 项测试；定向 5 文件 / 35 项、全量 138 文件 / 1306 通过 + 1 跳过；无迁移，schema 仍为 30。不覆盖跨进程缓存、真实账户与真实连接器。

### 8.58 MCP 传输启停按资源串行化并校验记录归属（AUDIT-10，已实现）

`McpTransportService.start/stop` 原先可交错执行：并发停止可能重复调用宿主停止，重启与停止竞争可能删除新记录。本修复按资源串行化并校验记录身份，不改传输契约。

- 串行化：每个 `resource_id` 维护一条 Promise 队列；`start` 的检查、运行数上限、环境校验、宿主 `start` 与记录写入，以及 `stop` 的读记录、宿主 `stop`、记录删除，全部在队列任务内执行。
- 记录归属：`stop` 在任务内重读记录；删除前校验 `records.get(resource_id) === record`，不删除排队期间被替换的新记录。第二个并发 `stop` 重读后返回 `skipped/not_running`，宿主停止只调用一次。
- 运行数：`starting` 集合只用于跨资源的 `MCP_TRANSPORT_MAX_RUNNING` 上限；同资源重复启动已被队列覆盖，原先不可达的同资源检查已删除。
- 队列生命周期：队列尾部永不 reject，排空后从映射中移除，不残留内存。
- 验证与不覆盖：新增 1 文件/2 项测试（并发 stop+stop+restart、排空后重启）；全量 138 文件 / 1306 通过 + 1 跳过；无迁移，schema 仍为 30。仅单进程内生效；启动超时后迟到的连接归 AUDIT-11 处理。

### 8.59 MCP 启动超时后的占位与迟到连接归属（AUDIT-11，已实现）

启动超时不等于底层启动结束。本修复拉长占位生命周期，避免超时窗口内同资源叠加第二条连接，并给迟到连接一个确定归属。

```text
McpTransportService
  pendingStarts: Map<resource_id, PendingStart>
  PendingStart.settled: 迟到结果 + 补偿停止处理完（永不 reject）
```

- 超时：`withTimeout(host.start(...))` 抛 `deadline_exceeded` 时先注册占位，再把记录置为 `failed/deadline_exceeded` 并抛出；迟到结果由占位接管，迟到连接永不视为启动成功。
- 重试阻断：占位存在期间同资源 `start` 返回 `precondition_failed`；占位同时计入 `MCP_TRANSPORT_MAX_RUNNING`，其他资源也不能越过全局上限。
- 迟到成功：做一次有界补偿停止。成功则释放占位，记录保持 `failed/deadline_exceeded` 且无连接，用户可显式重试；失败则记录改为 `failed/shutdown_degraded` 并保留连接句柄，`start` 继续以“旧传输尚未停止”拒绝，`stop` 可再次收尾。
- 迟到失败：不创建连接，释放占位，记录保持 `failed/deadline_exceeded`，允许显式重试。
- 收尾期间停止：`stop` 先有界等待 `pendingStarts.settled`；等待超时抛 `shutdown_degraded`，不提前返回 `stopped` 或删除记录。等待成功后按重读记录执行原有停止与归属校验。
- 期限注入：`WorkbenchOptions.mcpTransportTimeoutMs` 可缩短启停与收尾等待（1–120000 整数，缺省 10 秒）；只影响启停等待，不改变目录 `timeout_ms` 的工具调用超时。
- 验证与不覆盖：新增 1 文件/4 项测试；MCP 传输定向 4 文件 / 22 项、全量 139 文件 / 1310 通过 + 1 跳过；无迁移，schema 仍为 30。仅进程内状态；底层 `stop()` 永久挂起时的取消协议归 AUDIT-12。

### 8.60 MCP 在途调用上限与取消/停止协议（AUDIT-12，已实现）

上层等待超时不等于底层任务已经终止。本修复给每个运行传输登记在途调用、限制并发，并把“取消请求”和“调用真正结算”分开记账；停止时不得在归属不明时伪报释放完成。

```text
McpTransportService / ResourceRuntime
  inflight: InflightCallRegistry(MCP_TRANSPORT_MAX_INFLIGHT_CALLS = 2)
    begin(scope) -> { signal, settled, abort(), finish() }
  stopping: Set<resource_id>   （仅传输服务）
```

- 在途上限：每个资源 id 同时最多 2 个在途调用。第 3 个在调用连接之前以 `precondition_failed` 失败关闭，不排队、不重试、不切换资源。名额只在底层 Promise 结算（成功或失败）后由 `finish()` 释放；上层超时、取消或调用方提前放弃都不释放。
- 超时与取消：`withTimeout(connection.call(...), descriptor.timeout_ms)` 抛 `deadline_exceeded` 时只调用 `abort()` 请求取消；返回仍为 `deadline_exceeded`，不自动重发。宿主忽略取消时名额继续保留，后续调用按上限拒绝，直到该调用结算或传输被停止。
- 端口约定：`McpTransportConnection.call(request, signal?)` 与 `PublicMcpReadOnlyClient.call(request, signal?)` 的 `signal` 表示“请求取消”，不表示调用已结束。宿主必须尽快终止底层任务并让 Promise 结算；未结算前 application 继续计入在途。
- 停止：`stop` 在通过 AUDIT-10/11 的排队、占位与版本校验后，先把资源加入 `stopping`（期间新调用 `precondition_failed`，`accepting_calls` 为 false），再 `abortAll` 请求取消，调用 `connection.stop()`，最后有界等待所有在途 `settled`。全部结算才删除记录并返回 `stopped`。
- 失败保留：`connection.stop()` 超时/失败，或在途调用在期限内未结算，记录置为 `failed/shutdown_degraded` 并保留连接与在途归属，`stop` 抛 `shutdown_degraded`；不删除记录、不伪报 `stopped`。迟到结算会自然释放名额，之后可显式 `stop` 收尾；`start` 仍因旧记录存在而拒绝。
- 只读可观测量：`McpTransportStatus.in_flight_calls` 与 `McpTransportLimits.max_inflight_calls`；`accepting_calls` 在停止期间为 false。`ResourceRuntime.callPublicMcp` 使用同一注册表类型与同一上限，端口为 `PublicMcpReadOnlyClient`。
- 验证与不覆盖：新增 1 文件/7 项测试；MCP 传输与资源运行时定向 8 文件 / 65 项；全量 140 文件 / 1317 通过 + 1 跳过；无迁移，schema 仍为 30。在途记账只在当前进程内有效；取消是否真正终止宿主任务取决于适配器实现，宿主不合作时只能保持名额占用与可诊断状态，不会自动重发或换通道。

<a id="message-unified-visibility"></a>

### 8.61 消息发送与回复接入统一可见性（NEXT-11，已实现）

`message_send` 的 `message.send` 与 `message.reply` 现在复用邮件、课程和 social 已有的统一批准上下文、最终预览和目标前置检查。该接入不新增表、迁移或权限门，schema 保持 **41**；连接器调用仍为 0。

- 批准上下文绑定 actor、账户主体、平台/会话目标、最终正文、计划 revision、期限与 nonce。未批准为 `absent/unavailable`，批准有效为 `local_approved/bound`，批准消费后为 `consumed/unavailable`。
- 最终预览返回 `content.kind="message"`，包含平台、会话目标、可见范围、最终 `message.send`/`message.reply` 载荷和计划期限；回复计划保留原消息标识。执行区统一报告计划、派发、核验与通知状态。
- 目标前置检查在未批准、计划状态不允许派发、批准已消费或派发已开始时按既有固定 blocker 拒绝；消息发送仍只能在独立批准后调用连接器一次。现有发送与只读核对分别保持 `send=1`、`query=1`，统一投影不会额外调用连接器。
- 消息详情页继续直接显示最终正文、目标会话、当前批准是否属于本设备、是否已派发、执行回执与核对结果；不新增页面或重复流程。
- 合成回归覆盖未批准、已批准、派发成功与批准消费后的 `message.send`，以及保留 `in_reply_to_message_id` 的 `message.reply`。本批消息、会话、手机流与既有台账相关 11 个文件、133 项定向测试通过；全量 238 个文件、2052 项通过并 1 项跳过；`typecheck`、`build` 与 `git diff --check` 通过。真实平台、真实手机与附件仍留统一验收。

### 8.62 飞书用户 OAuth 会话接缝（NEXT-08，离线实现）

`authorizeFeishuReadOnly` 通过系统浏览器、`127.0.0.1` 随机回环端口、授权码、PKCE(S256) 与一次性 `state` 建立飞书用户会话。授权请求固定使用 `https://accounts.feishu.cn/open-apis/authen/v1/authorize`，必须显式包含 `offline_access`；换票和刷新固定使用 `https://accounts.feishu.cn/oauth/v3/token`，撤销使用 `https://accounts.feishu.cn/oauth/v1/revoke`，主体核验使用 `https://open.feishu.cn/open-apis/authen/v1/user_info`。

`FeishuOAuthSession` 只投影账户 `open_id`、请求的 scope、当前访问令牌到期时间和三个方法：`accessToken()` 在到期前刷新并返回当前令牌，`refresh()` 合并并发刷新，`revoke()` 优先用最新 refresh token 撤销并立即清空本地令牌。令牌和 `client_secret` 不进入对象 JSON、日志、页面或错误。每次换取与刷新后都核对当前主体等于宿主预期 `open_id`；主体变化后整段授权停止使用。

飞书返回的 `scope` 是 API 权限集合，`offline_access` 只用于申请 refresh token，可能不包含在该字段中。换票和刷新仍要求响应提供 refresh token，并核对所有请求的非离线 API scope 均已授予。refresh token 为一次性轮换凭证：刷新遇到网络、限流或服务端失败时不自动重放，会话进入 `reauth_required`。撤销成功后本地访问令牌与 refresh token 都不可再读取。

`PersonalAgentHostOptions.feishu` 接受二选一的 `access_token` provider 或 `oauth` 会话，并要求 OAuth `account_id` 与 `expected_account_id` 一致；两者同时提供、均缺失或主体不符时宿主构造失败。同一个会话同时供飞书资料读取和可选消息连接器按需取得当前访问令牌。配置启动路径会把 OAuth 快照保存到 `SecretStore` 并在重启后恢复；由调用方直接注入的会话仍由其组合根管理生命周期。

合成回归覆盖授权 URL、PKCE、state、主体核对、到期自动刷新、并发刷新合并、刷新后到期时间、主体变化、未知刷新结果不重试、撤销最新 refresh token、宿主 token 来源二选一和连接器复用。相关 5 个文件、34 项定向测试及 `typecheck`、`build` 通过；无数据表或迁移，schema 保持 **60**。

宿主配置可选 `feishu_oauth: { client_id, expected_account_id, scopes }`。`client_id` 和 `expected_account_id` 分别固定为 `cli_…` 与 `ou_…`；`scopes` 为 1–32 个不重复字符串，必须包含 `offline_access`。App Secret、访问令牌和 refresh token 均不在配置中。`--listen <config> --feishu-oauth` 只接受本机交互终端，隐藏读取 App Secret 后完成授权，以同一 OAuth 会话启动工作台。授权快照写入宿主 `SecretStore`，目标名只含固定前缀与不可逆摘要；普通重启自动恢复，关闭宿主不再撤销。每次刷新覆盖轮换令牌；refresh token 过期、刷新失败、主体变化或快照损坏时删除会话并要求重新授权。`--feishu-disconnect` 尽力撤销最新 refresh token，然后删除 App Secret 与会话快照。未声明 `feishu_oauth` 时相关参数失败，普通启动路径仍可由调用方注入 token provider 或 OAuth 会话。合成回归覆盖配置解析、离线范围约束、PKCE 回调、换票、主体核验、Secret 不回显、跨重启恢复、轮换令牌覆盖、失效清理和断开撤销；无迁移，schema 保持 **60**。真实授权、租户 scope、刷新与撤销留 GATE-04。

## 9. 通知与活动

### 9.1 NotificationOutbox、Delivery 与崩溃恢复

private 来源先在 broker 拥有的事务中写入安全 NotificationOutbox；不能把“稍后由内存 relay 通知 control-plane”当作持久保证。

```text
NotificationOutbox
  outbox_id: string
  delivery_id: string               # 跨 private/control 的幂等接力键
  source_kind: action | suggestion | account | system | run
  source_id: string
  source_revision: integer
  recipient: RecipientRef
  template_id: string
  safe_args: SafeTemplateArgs
  state: pending | relayed | abandoned
  control_persisted_at?: Instant
  expires_at: Instant
```

`SafeTemplateArgs` 是模板化联合：`action_result` 携带台账类型（`email_action | social_react | message_send`）、动作安全引用、执行/核验状态与是否需要关注；E1-d-7 之前的 `action_result` 行没有台账字段，仍按旧的不透明动作链接读取，不猜测台账。`suggestion_ready` 只携带建议不透明引用、建议类型与待处理计数。`inbound_failure` 只携带死信状态、当前死信总数与关注标记，不含事件身份、来源或正文。通道必须按模板做运行时校验，拒绝额外字段、未知模板与非法枚举。

Delivery 由 control-plane 拥有：

```text
Delivery
  delivery_id: string
  source_kind: action | suggestion | account | system | run
  source_id: string
  source_revision: integer
  recipient: RecipientRef
  template_id: string
  safe_args: SafeTemplateArgs
  state: pending | delivering | retry_wait | delivered | failed | abandoned
  attempts: integer
  next_retry_at?: Instant
  expires_at: Instant
  last_error_code?: ErrorCode
  supersedes_delivery_id?: string
  created_at / updated_at: Instant
```

行动卡上的聚合通知状态使用 `pending | delivered | failed | abandoned`；`delivering/retry_wait` 聚合为 pending。`failed` 就是终端 dead-letter 状态，不另设语义重复的 `dead` 枚举。Delivery/Outbox 至多只携带安全类别、随机引用、必要时间和私密端深链，不携带正文、发件人、标题、附件名或审批载荷。

持久接力与恢复顺序：

1. 需要通知的 private 领域变更、必要审计和 NotificationOutbox 在同一 DB 事务提交；outbox 写失败则该本地事务不提交，不能假装已安排通知。若失败发生在外部调用后的回执事务，远端效果不因此回滚，行动仍按 unknown/reconcile 处理。
2. relay 通过窄 IPC 拉取安全批次。control-plane 先以 delivery_id 幂等持久化 Delivery，再确认 broker outbox 为 relayed；确认前崩溃会重复接力，但不得产生第二条权威 Delivery。
3. `delivering` 后崩溃且没有已持久 provider ack，重启转为 `retry_wait` 并按有界策略重试；外部通知可能重复，这是至少一次投递的已知窗口。
4. `failed` 为 dead letter，保留安全错误和溢出状态。用户手动重发可创建带 `supersedes_delivery_id` 的新 Delivery，但不修改原业务行动、不调用业务 connector。
5. 接收人解绑或设备吊销使未发送 Outbox/Delivery abandoned；重新绑定后由用户决定是否重发。

delivery id 用于接力和观测，不承诺外部 exactly-once。通知重试与业务 reconcile、Action dispatch 使用完全分离的接口。

#### 9.1.1 投递回执（R10 切片 9，已实现）

```text
DeliveryAck
  delivery_id: string
  recipient: "local_workbench"（首切片）
  revision: integer
  acked_at: Instant
  主键：(delivery_id, recipient)
```

仅已送达的 Delivery 可确认；重复确认幂等；确认后再次“重试”不会增加投递次数。安全状态增加 `acknowledged` / `acked_at`。跨设备回执与已读同步尚未实现，需要设备传输与单独授权。

摘要模板 `suggestion_digest` 只含 `digest_ref` 与按类计数（open/deadline/inbox/action/account）；每策略每自然日最多一条，自然日由 `notification.time_zone`（IANA，缺省 UTC）决定，不发送“无变化”日报。接收人仍固定 `local_workbench`。

#### 9.1.2 通知台账深链（E1-d-7，已实现）

`action_result` 的 `safe_args` 增加 `ledger`（`email_action | social_react`；`message_send` 由 NEXT-11 切片 2 加入），与既有 `action_ref` 一起决定私密端从哪个台账解析深链：

```text
safe_args: {
  ledger: email_action | social_react | message_send
  action_ref: string          # 既有 safe_ref，不是真实主键
  execution_state: ...
  verification: ...
  needs_attention: boolean
}
→ deep_link: pi-workbench://ledger/{ledger}/{action_ref}
```

- 邮件结果写 `email_action`，social 结果写 `social_react`，消息结果写 `message_send`；三类都不写真实主键、邮件正文/收件人、social 目标对象/载荷、消息正文/目标会话或远端消息 id。
- 深链只含台账类型和不透明引用；打开后仍需设备认证并由 `LedgerLinkService` 重新解析，链接本身不授予查看、核对、批准、派发或重发权限。
- `course_upload`/`course_submission` 不在通知台账枚举内；通道拒绝未知台账，不把课程条目映射成可解析深链。
- E1-d-7 之前持久化的 `action_result` 行可能没有 `ledger`。读取层接受旧形状，通道只为这些行保留原 `pi-workbench://action/{action_ref}` 链接，不迁移、不改写，也不猜测是邮件还是 social。新写入一律带 `ledger`。
- 不新增表或字段，`DOMAIN_DB_SCHEMA_VERSION` 保持 **21**；通知重试仍只重试 Delivery，不调用业务连接器。

#### 9.1.3 邮件结果通知参数纯构造（E1-d-11，已实现）

邮件行动的 `action_result.safe_args` 由 `domain/actionNotification.ts` 的 `buildActionResultArgs` 构造，只输出 `ledger`、`action_ref`、`execution_state`、`verification`、`needs_attention` 五个固定字段，不复制调用方对象的额外属性。`needs_attention` 规则集中为 `noticeNeedsAttention`：`unknown`/`failed` 恒为真；其余状态仅在核验为 `mismatch`/`unverified`/`inconclusive` 时为真。`actionNeedsAttention` 委托该规则，使工作台、台账深链与通知参数使用同一真值表。E1-d-11 只切换邮件结果；社交结果随后由 E1-d-14 接入同一构造，课程不产生结果通知。纯构造不读写存储、不生成深链、不改变 Delivery/outbox 写入时机；schema 保持 **21**。

E1-d-14 让社交结果通知复用同一构造：`queueSocialActionNotification` 以 `buildActionResultArgs` 生成五字段 `safe_args`，`socialNeedsAttention` 改为委托 `noticeNeedsAttention`，删除重复真值表；社交计划状态是 `ActionExecutionState` 子集，`getStatus` 判断与调用签名不变。社交 Delivery/outbox 写入时机、`source_revision` 去重与模板 id 均未改变；纯映射不读写存储、不调用通知通道，也不改变通知重试与业务 connector 的关系。

### 9.2 ActivityRecord

活动记录按对象关联 request、run、inbox、commitment、action、receipt、delivery、account 和 consent 变化。公共记录使用 SafeRef 和稳定事件 code；private 记录可含受保护详情引用。

活动是审计/投影，不是可任意回放的命令日志。点击“重发通知”只新建 Delivery；“重新观察”只调用 reconcile；“再次准备”创建新计划。任何按钮都不能把 unknown 直接改成未执行。

## 10. IPC 方法清单

### 10.1 方法通用约束

- 方法名为固定枚举，版本、请求上下文和输入 schema 一并校验。
- 服务端从认证通道获得 actor 和 lane；跨进程显式传递的是关联上下文，不是可自行声明的提权字段。
- 所有方法声明最大请求/响应字节、deadline、幂等和允许重试类别。
- 列表接口按接收者再次过滤；对象存在性、顺序和计数也可能泄密，公共接口只返回允许的聚合。
- 下表是目标最小集合，不是一次实现全部方法的许可；各阶段只实现路线图点名切片。

### 10.2 control-plane ↔ private-broker：公共低敏面

| 方法 | 作用 | 明确不返回/不允许 |
|---|---|---|
| `inbox.get_safe_status` | 安全计数、needs_review 状态、随机深链 ref | 标题、正文、账户名、通用列表导出 |
| `action.get_safe_status` | 执行/核验/通知聚合状态 | 最终载荷、收件人、附件、批准详情 |
| `private_run.abort` | 停止 broker 关联的 private semantic run | public run 不经 broker；不承诺撤销已发生外部效果 |
| `account.pause` | 暂停新读取与派发 | resume、改 scope、改 subject |
| `account.revoke` | 撤销连接并使许可失效 | 远端删除、声称撤回已发内容 |
| `device.freeze` / `device.revoke` | 手机丢失等降权操作 | 配对、解冻、扩权 |
| `automation.pause` | 停止新 occurrence | 改频率、扩来源、创建写动作 |
| `notification.pull_safe_outbox_batch` | control relay 拉取有界安全通知批次 | 私密正文、通用 outbox 导出 |
| `notification.ack_safe_outbox` | Delivery 已幂等持久化后确认 relay | 以外部发送成功冒充 control 持久化 |
| `action.cancel_before_dispatch` | 仅在意图前取消计划 | unknown 后标未执行或自动重发 |
| `workbench.get_deep_link_status` | 检查私密端可达性 | 经 control 代理私密正文 |

飞书自由文本只属于旧通知兼容入口，不形成新的 Pi 任务、业务页面或 private 写批准。用户需要在 Pi 工作台发起任务；public run 的 abort 由 control-plane 直接协调 public runner，不经 private broker。

### 10.3 私密工作台 ↔ private-broker

| 方法族 | 代表方法 | 关键约束 |
|---|---|---|
| capture | `capture.create_private` | 先绑定 private lane 和用途，再保存原文引用 |
| inbox | `inbox.list/get/triage/accept/archive` | 按账户、用途和设备授权；外部内容不可信 |
| commitment | `commitment.confirm/update/complete/cancel` | expected revision、完成依据、字段来源 |
| context | `context.confirm/reject/suppress/forget` | 先抑制后删除；纠正不复活旧候选 |
| projection | `projection.prepare/approve/revoke` | 完整投影预览、指定 provider、新 session、一次消费 |
| action | `action.prepare/get_preview/approve/cancel` | 最终载荷、一次批准、revision/digest 绑定 |
| reconcile | `action.reconcile/get_receipt` | 只读核对，不是重发接口 |
| account | `account.begin_connect/complete_connect/pause/resume/revoke` | 本地 OAuth/登录、稳定 subject、逐项 scope |
| device | `device.begin_pairing/complete_pairing/freeze/unfreeze/revoke` | 配对/解冻只在本机，passkey 用户验证 |
| device_approval | `device.request_challenge/approve/get_page/download_attachment/host_status` | 仅 active 已配对设备 + 合成 passkey 用户验证；挑战绑定计划 revision 与载荷摘要；附件需另行确认；主机只报告状态 |
| automation | `automation.upsert/pause/resume` | 只读观察与建议，有界预算 |
| delivery | `delivery.retry_notification` | 只重发安全通知，不重跑业务动作 |

`account.resume`、`device.begin_pairing/complete_pairing/unfreeze`、同意/scope 扩权和降敏只接受本机已解锁工作台的 actor；已配对手机即使能查看私密原文和批准普通行动，也不能调用这些增权方法。

`action.dispatch_approved` 不作为通用 UI 或模型 RPC 开放；批准后的派发由宿主 ActionService 在明确触发与状态检查下调用内部端口。

### 10.4 private-broker ↔ private-pi-runner

首版只需要：

- `semantic.run_private`：输入类型化语义任务、最小字段视图、purpose、deadline 和内存 session 关联；输出候选结构。
- `semantic.abort`：停止本地语义 run，不解释为撤销任何外部效果。
- `semantic.get_safe_status`：run 状态、模型配置 id、用量数值和安全错误码。

此通道不暴露账户配对、同意修改、action approve/execute、任意 DataRef 解析、文件路径、shell、JS、HTTP 或公共通知。private runner 的响应仍是 `inferred/external_untrusted` 候选，由 broker 校验 schema 后保存。

### 10.5 Pi custom tool 与宿主端口

模型可见工具是上述私有方法的更窄子集。`capture_private_inbox_item` 只创建待整理正文，`propose_private_commitment`、`propose_private_fact` 只创建待确认候选，`prepare_private_email_draft` 只创建本地私密编辑态；结构化 `inbox.create_candidate`、邮箱之外/附件草稿的 `action.prepare_draft` 和按用途限定的 `source.get_private_semantic_view` 仍是后续目标。

工具 schema 之外仍执行宿主业务校验。模型工具列表中禁止出现 approve、execute_approved、reconcile 后自动重发、账户配对、同意修改、任意导出和通用解引用。

### 10.6 R5-a 已实现子集（同进程内存传输，不是 OS 边界）

`src/contracts/ipc.ts`、`src/contracts/ipcSchemas.ts` 与 `src/adapters/ipc/inMemoryIpc.ts` 固定以下最小子集：

| 通道 | 方向 | 允许方法 |
|---|---|---|
| `control_broker` | `control_plane` → `private_broker` | `action.get_safe_status`、`delivery.get_safe_status`、`workbench.get_deep_link_status`、`account.pause`、`account.revoke`、`device.freeze`、`device.revoke`、`automation.pause`、`action.cancel_before_dispatch` |
| `broker_private_runner` | `private_broker` → `private_pi_runner` | `semantic.get_safe_status`、`semantic.abort` |

- envelope 为 `protocol_version = 1`、`request_id`、`method`、`deadline_at`、`payload`；请求与响应都严格校验，额外字段拒绝。
- 身份来自 `IpcPeerAuthenticator` 对通道与 peer 的认证结果；payload 内的 actor/lane/surface 只做一致性检查，不参与授权。`ipcSupport` 中的 principal 构造器是宿主组合层，不是可远程调用的入口。
- 降权命令同时出现在 envelope `method` 与 payload `command`；两者都是降权命令但不一致时返回 `invalid_request`，增权命令返回 `forbidden`，均不执行。
- 默认请求上限 64 KiB、响应 256 KiB、deadline 最长 30 s（默认 5 s）、幂等缓存 256 条。缓存键为 `peer_id + request_id`，摘要覆盖 `method + payload`；同键异载荷返回 `request_id_conflict`。
- 失败码固定为 `payload_too_large`、`invalid_request`、`unsupported_protocol_version`、`unauthenticated`、`forbidden`、`deadline_exceeded`、`request_id_conflict`、`internal_error`。`internal_error` 与 `deadline_exceeded` 不缓存，因为结果未知。
- 响应只含安全状态、聚合计数、revision、随机引用和稳定错误码；响应 `request_id` 与请求不一致按 `internal_error` 失败关闭。
- 内存 hub 的 `start/stop` 只管理进程内通道；停止后客户端调用返回 `precondition_failed`。它不读取 OS token、不创建 named pipe、不改 ACL，也不证明网络隔离。

R5-a 未实现 `inbox.get_safe_status`、`private_run.abort`、`notification.pull_safe_outbox_batch`、`notification.ack_safe_outbox`；public run 的中止仍由 control-plane 直接协调 public runner，不经 broker。表中其余私密工作台方法仍是目标契约，不代表已导出。

## 11. 错误码与恢复分类

### 11.1 RetryClass

```text
safe_read          仅同一有界只读请求可按退避重试
user_retry_prepare 明确未派发，可由用户重新 prepare；不得沿用旧批准
reconcile_only     结果可能已产生，只允许查询/观察/人工核对
delivery_only      只重试安全通知，不重跑业务动作
none               需要修正输入、重新授权或人工处理
```

### 11.2 稳定错误码

| 类别 | 错误码 | 默认恢复 |
|---|---|---|
| 协议 | `invalid_request`、`unsupported_protocol_version`、`payload_too_large`、`deadline_exceeded` | none；纯读取的 deadline 可 safe_read |
| 身份/通道 | `unauthenticated`、`forbidden`、`actor_mismatch`、`lane_mismatch` | none |
| 受理/并发 | `request_id_conflict`、`event_id_conflict`、`revision_conflict`、`run_already_active`、`capacity_exceeded` | none；`event_id_conflict` 需人工核对上游事件；读取可在容量恢复后 safe_read |
| 数据引用 | `data_ref_invalid`、`data_ref_expired`、`data_ref_revision_changed` | none，按原用途重新获取 |
| 同意/用途 | `consent_missing`、`consent_expired`、`consent_revoked`、`purpose_denied`、`scope_denied`、`sink_denied` | none |
| 账户 | `account_paused`、`account_expired`、`account_revoked`、`account_subject_mismatch` | none；进行中的效果转 reconcile_only |
| 模型 | `local_model_unavailable`、`cloud_fallback_forbidden`、`semantic_output_invalid` | none，可人工处理；不得自动上云 |
| 投影 | `projection_required`、`projection_expired`、`projection_destination_mismatch` | none，重新预览/批准 |
| 批准 | `approval_expired`、`approval_consumed`、`approval_invalidated`、`stale_approval`、`nonce_reused`、`payload_digest_mismatch` | none，回到新 revision |
| 行动前置 | `precondition_failed`、`object_version_conflict`、`action_expired`、`action_already_dispatched` | 未派发可 user_retry_prepare；否则 reconcile_only |
| 派发 | `dispatch_intent_persist_failed` | user_retry_prepare，connector 调用必须为 0 |
| 结果 | `action_result_unknown`、`verification_unavailable`、`verification_mismatch` | reconcile_only；不重发、不换通道 |
| 连接器 | `connector_unavailable`、`connector_response_invalid`、`reauth_required` | 只读可 safe_read；可能派发一律 reconcile_only |
| 投递 | `delivery_unavailable`、`delivery_expired`、`recipient_revoked` | delivery_only 或 none |
| 恢复 | `interrupted_needs_review`、`shutdown_degraded` | 先核对；不自动重放 |
| 内部 | `internal_error` | 默认 none；安全详情只在 private |

`deadline_exceeded`、`connector_unavailable` 和 `internal_error` 的恢复不能只看错误名，必须结合已到达的生命周期阶段分类。尤其是 dispatch intent 提交之后，任何不确定都按 `reconcile_only`。在 E1-e-2 轮询受理中，`connector_response_invalid` 表示批次或信封不符合契约并整批零写入，`deadline_exceeded` 表示本轮未取得响应且端口只被调用一次；两者都不得自动重试或换来源，下一轮从头重读由持久回执去重。

## 12. 安全视图与持久化最小化

### 12.1 SafeActionStatus

公共控制面只允许以下派生结构：

```text
SafeActionStatus
  action_ref: string               # 随机安全引用
  execution_state: prepared | awaiting_approval | approved | dispatch_intent | dispatched | succeeded | failed | unknown | cancelled | expired
  verification: pending | verified | unverified | inconclusive | mismatch
  notification: pending | delivered | failed | abandoned
  needs_attention: boolean
  safe_error_code?: ErrorCode
  updated_at: Instant
```

它不含 plan 的数据库 id 可直接遍历假设、账户、目标、载荷摘要、正文、附件、公开范围或批准设备。深链使用一次或短时安全引用，在私密端重新认证后才映射到真实对象。

### 12.2 存储拆分

- private domain DB：Inbox、Commitment、PersonalFact、Account、Consent、Device、Automation（含 `automation_occurrences`）、Suggestion、SuppressionTombstone 和 NotificationOutbox 的权威状态与 revision；R1 的遗忘不依赖后续 action ledger。
- private action ledger：ActionPlan、Approval、DispatchIntent、ActionReceipt 及必要审计。
- private inbound acceptance table：ObservationReceipt 的来源绑定、事件键、对象 revision、载荷摘要、正文引用与收集项关联；不含正文副本，正文只在对象存储。
- private draft table：EmailDraft 的编辑态、revision、本地预检快照与附件引用；与 action ledger 分离，丢弃草稿不影响既有计划/回执。
- private credential metadata table：账户/连接器/种类绑定、范围与到期时间；不含密码、令牌或 Cookie。秘密只存在 OS 凭据保险库。
- private object store：原文、附件、私密详情、规范化载荷和受保护摘要；长期实体保存 ObjectRef，短期访问另发 DataRef。
- public run/session store：public Pi 对话与安全 request/run 关联；不得包含 private object。
- control scheduler/delivery store：安全 occurrence、NotificationOutbox 接力后的 Delivery、模板、接收人引用和投递状态。

逻辑拆分不等于已经完成物理隔离。首版可同库不同表用于合成测试，但真实数据阶段必须按实际威胁模型确定 DB、WAL/temp、对象和备份的 ACL/加密边界。

### 12.3 保留期计划（只读，已实现）

```text
RetentionPlan
  generated_at: Instant
  delete_supported: false
  note: "plan_only_terminal_records"
  classes: RetentionClassPlan[]

RetentionClassPlan
  class: inbox_items | suggestions | projection_grants | deliveries | action_plans
  retention_days: integer
  cutoff: Instant
  eligible: integer
  oldest_at?: Instant
```

只统计达到保留期且已进入终态的本地记录，不读取正文、不返回账户或收件人，也不提供删除。投递类按终态与 `updated_at` 真实计数（`countTerminalDeliveriesBefore`/`oldestTerminalDeliveryAt`），不受列表 100 条上限影响。

<a id="gate-06-retention-preview"></a>

GATE-06 只读预览默认值与计时字段：

| 类别 | 默认保留 | 计时字段 |
|---|---:|---|
| 收集项 | 7 天 | `received_at` |
| 建议 | 30 天 | `updated_at` |
| 投影授权 | 7 天 | `updated_at` |
| 通知投递 | 30 天 | `updated_at` |
| 行动计划 | 90 天 | `updated_at` |

时间戳严格早于 `cutoff` 才能计入，恰好等于截止时间时仍保留。行动计划预览沿用[隐私设计](PRIVACY_AND_ACTION_SECURITY.md#112-拟议默认值)中最小行动/审计回执的 90 天默认值。显式 `--action-days` 仍可调整预览窗口，各类到期规则不会授权清理独立回执、审计记录或其他关联对象。表中的天数仅适用于这五类预览，独立于原文缓存、引用和批准的运行期限。

邮件行动还要求证据已结清：`succeeded` 需要同一操作的派发意图和 `verified` 成功回执；`failed` 需要同一操作的派发意图和明确拒绝回执（`failed + pending` 且无待核对时间；拒绝没有远端对象可核验）。取消和过期仅在没有派发意图及回执时计入。`unknown`、未核验或不匹配的结果、缺失或不一致的派发证据不计入。未决投递不计入；遗忘墓碑、回执和派发意图没有独立清理类别。候选计数不授权删除任何关联对象。

离线回归覆盖五类记录恰好到期和超过截止时间 1 毫秒的区别、CLI 的默认输出，以及超过 90 天后在源合成库和恢复合成库中仍排除未知行动、待核验回执对应的计划、未决投递和墓碑。复跑：`node node_modules/vitest/vitest.mjs run --no-cache test/application/retentionPlanner.test.ts test/entries/retentionPlan.test.ts test/integration/gate06BackupRestore.test.ts`。真实数据的窗口确认和清理执行仍需验收。

<a id="gate-06-cleanup-approval"></a>

#### GATE-06 单条清理批准演练（仅合成）

- 选定一条已到期、派发前取消的行动计划。用宿主生成的只读截止时间选取记录，批准绑定本地操作者、临时数据根、计划 ID、修订号、截止时间和批准有效期。另一条同样到期的计划需要自己的批准。
- 在同一 SQLite 事务内复核记录仍是批准的修订，且仍处于取消状态、没有派发意图或回执。通过后仅把这条 ID 交给测试替身。缺批准、换目标或范围、过期、版本漂移均不会发起该次清理调用。未知和待核验的行动无法得到这类清理预览，演练后墓碑和两类回执仍可读取。
- 复跑沿用上节命令。批准与执行器均为测试夹具，数据库只写入合成记录及用于模拟版本漂移的修订。真实执行仍需点名对象和保留边界，并验证库身份、执行结果及关联数据是否受影响。预览命令继续只读。

<a id="gate-06-offline"></a>

#### GATE-06 合成备份恢复演练

- 复跑：`node node_modules/vitest/vitest.mjs run --no-cache test/integration/gate06BackupRestore.test.ts`。用临时 home、配置和 temp 目录启动测试；用例自行建合成库，无真实数据根参数、不打开监听、不调用真实连接器。
- 用 SQLite 备份接口从仍有 WAL 的合成源库生成快照，再恢复到临时目录中的独立库文件；核对 SQLite 完整性、外键及迁移版本。关闭写连接后，在源库和恢复库用同一时钟跑只读计划，比较候选计数和受保护证据；检查源库、快照、恢复库主文件未被后续核对改写。
- 合成对照：到期的已核验成功、明确拒绝、派发前取消共 3 条候选。结果未知、已接受但待核验、未决通知均不计入；派发意图、回执、未决通知和遗忘墓碑恢复后仍在，已遗忘的事实值不可通过对象引用读取。
- 上述用例覆盖遗忘之后取得的单个 SQLite 快照。遗忘前快照的对账另见下节。真实库加密、密钥与 ACL、库外文件、备份保留和轮转均未测；未实现清理执行或物理擦除。

<a id="gate-06a-corrupt-restore-offline"></a>

#### GATE-06A 损坏备份与活动库切换演练（L0）

在临时目录使用合成 SQLite 源库、独立的测试登记库和暂存目录，验证恢复失败后的状态。演练对应[统一真实验收方案 D3](UNIFIED_REAL_ACCEPTANCE_PLAN.md#d3读取前数据保护gate-06a)。

| 规则 | 验证 | 结果 |
| --- | --- | --- |
| 备份须符合已登记的库系和摘要 | 提交截断副本 | 校验拒绝，未生成暂存库 |
| 暂存库须通过只读核验才可切换 | 登记损坏副本的实际摘要，再尝试恢复 | SQLite 核验拒绝，暂存文件摘要不变，未生成 WAL 或 SHM 文件 |
| 恢复失败时保留当前活动库 | 对两个失败用例分别检查活动指针并尝试打开暂存库写连接 | 指针仍指向第 1 代源库，写连接被拒绝。登记库和源库的文件摘要未变，源库仍能读出合成事实和墓碑 |
| 健康副本通过核验后才开放写连接 | 核对 SQLite 完整性、外键、迁移版本、事实与墓碑，再切换指针 | 指针指向第 2 代暂存库，重新打开后事实与墓碑可读 |

使用仓库外的临时目录隔离用户配置、Pi 配置、缓存和测试数据。运行 `node .\node_modules\vitest\vitest.mjs run --no-cache test/integration/gate06BackupRestore.test.ts test/integration/forget.test.ts test/application/retentionPlanner.test.ts test/entries/retentionPlan.test.ts --reporter=dot`，4 个测试文件共 26 项通过。`npm run typecheck` 通过。

切换逻辑和写连接门槛位于测试夹具中。演练结束时清理临时库，无应用迁移。真实库切换、操作系统权限、加密和检查点防回滚未测。

<a id="gate-06-forget-restore"></a>

#### GATE-06 遗忘前快照的事实墓碑对账（仅合成）

1. 将旧快照恢复到单独的临时暂存区，不组装工作台、搜索或后台写回。负向对照确认旧库里仍有已确认的事实值和搜索索引。旧快照本身一直可能含旧内容，仍需按私密数据保护。
2. 从同源、晚于遗忘的临时源库只读提取墓碑。用恢复宿主独立保留的最新检查点校验库系标识、台账代次和完整台账的 SHA-256，再逐条比对快照已有墓碑。错库系、旧代次、未登记的新代次、记录缺漏或改动均在对账写入之前拒绝。旧台账附带原本匹配的旧检查点也不能替换宿主基准。
3. 仅演练事实 `delete_local`（当前 consent 版本）：同一事务先补原墓碑。若旧库中有目标事实，使用恢复行自己的版本和值引用，抑制事实、删除值和搜索索引；若快照早于目标创建，仍写入墓碑。步骤可重跑；遇到失败整笔回滚，不重写源库或快照。这里不复刻快照之后的其他业务变更。
4. 通过后重开恢复副本，用真实工作台和搜索用例验证：留存事实继续可见，被遗忘事实只剩抑制状态和不可用占位，原值无法按引用读取，搜索重建也不收录；原行不存在时，旧 generation 或过旧来源版本各自足以拒绝写回。复跑沿用上节命令。

摘要使用带格式版本、库系和代次的固定字段序列，覆盖全部墓碑记录。可信性来自宿主持有的预期摘要；台账自带摘要不能替代它。另一个合成用例验证了库外检查点在发布中断时的行为：

1. 以单写者为前提，在源库目录和备份之外的临时 SQLite 文件保存已发布检查点，并按源库系登记备份完成后的文件摘要。遗忘开始前，同步提交待发布的墓碑 ID。宿主预留该 ID，并在源库遗忘事务中使用。
2. 用独立 Node 子进程执行合成库遗忘事务。子进程在提交后回报墓碑 ID，并保持 SQLite 连接打开。父进程收到回报后强制终止子进程，等待退出再重开库，从 WAL 读取已提交的墓碑。
3. 暂存前用可信记录核对库系和备份文件摘要。演练用一份内容不同但有效的 SQLite 快照和一个错误库系作反例，两者都不会创建恢复库文件。通过后只把已校验的文件字节写入新的暂存目录，不带入备份目录的 WAL 或 SHM。此时仍须校验最新墓碑检查点。只要有待发布墓碑，旧台账和新台账都不能进入对账。
4. 只从可信源库补发布。确认预登记的墓碑恰好出现一次，且除它之外的台账仍匹配已发布摘要。一次提交同时推进代次、更新摘要和清除待发布标记。找不到对应墓碑或原台账不匹配，继续保持暂存。恢复库不可作为发布依据。
5. 从读取最终检查点到暂存库对账并标记可开放，持续持有检查点库的 SQLite 写锁。遗忘先登记时，恢复因待发布标记停下。恢复先持锁时，另一连接的遗忘登记返回 `SQLITE_BUSY`。交接完成释放写锁后，下一笔遗忘可登记。用例用测试标记表示开放，实际服务切换时还需在同一边界内切换活动库，并让等待中的写入重新定位活动库。

演练在 Windows / Node.js 24.13.1 上覆盖了提交后、发布前的实际测试进程强制终止与重开，以及同一进程内两个独立 SQLite 连接的写锁竞争。库系登记只用了单份小型合成快照。真实环境集中验收备份登记与检查点存储的独立权限和防回滚能力、活动库切换与多进程写入竞争。若最新检查点不可用，或它可能与旧库一起回滚，不能开放恢复副本。断电、账户/设备撤销、其他遗忘目标（含 `stop_use`）、跨库版本、旧备份轮转和物理擦除仍未测。

<a id="gate-06b-copy-inventory-offline"></a>

#### GATE-06B 遗忘后的副本与清理核对（L0）

对应[统一验收方案 D5](UNIFIED_REAL_ACCEPTANCE_PLAN.md#d5真实数据恢复与物理清理gate-06b)的清理范围及残留核对。用临时 SQLite 库存入一条合成事实，在遗忘前生成快照、缓存文件和独立 HTML。演练只点名这份临时 HTML 用于单文件删除。

| 规则 | 验证 | 结果 |
| --- | --- | --- |
| 遗忘后应用内不可读，保留墓碑 | 执行 `delete_local` 并重建索引，查询事实、值对象和索引 | 事实处于抑制状态，值引用不可读，索引零命中，墓碑仍在 |
| 副本逐项核对 | 在逻辑删除后用合成标记扫描 WAL、遗忘前快照、缓存和 HTML | 四份均仍包含合成原值，分别保留记录 |
| 只清理点名文件并验证结果 | 删除临时 HTML 后确认路径返回 `ENOENT`，核对主库、WAL、SHM、快照和缓存摘要 | 只有 HTML 路径消失，其他文件摘要不变。WAL、快照和缓存仍有原值，安全日志无合成原值 |

复用 GATE-06A 的四文件命令，在隔离家目录和临时数据根下共 27 项通过。`npm run typecheck` 通过。删除仅在测试夹具内执行，本批无应用迁移或清理入口。真实库、远端状态与介质擦除未测，临时文件由测试收尾清理。

<a id="proactive-proposal-l0"></a>

### 12.6 具体事项主动提案（L0）

schema **43** 新增 `suggestion_prompts` 与 `suggestion_prompt_runs`。一个来源建议 revision 只运行一次 private Pi，也最多保存一张提案；来源建议、对象 revision 或有效性变化后，旧提案不再列出。失败 run 持久化为 `failed`，后续 tick 不在同一 revision 自动重试。

首次调研中登记的提案先保留在该次运行内。Pi 成功完成后，宿主在同一事务核对设备和当前来源、保存待审阅提案并将调研记为完成。中断、失败、来源变化或设备撤销时不发布提案，已登记的调研去重记录保留。

日历若恰好在首次调研结束时暂时不可读或扫描不完整，宿主用原日程版本保存已完成的调研。列表、详情和首次批准都等待一次完整读取，且只接受同一日程版本。原版本恢复时显示原提案，改期或取消后继续隐藏旧版。再次检查只读日历，复用既有调研结果。

从手机打开暂不可核对的日程提案时，原详情地址返回 `409` 的可操作页面，可重新核对原链接或打开提案列表。来源完整读取已确认旧版失效时，页面只提供当前提案列表入口。两种状态都隐藏旧版内容和操作按钮，批准接口继续拒绝旧版。打开页面不启动调研。

`record_proactive_prompts` 只接受一个结构化 `proposal`：

```text
title         1–56 字符    具体事项名称
overview      1–120 字符   一句话说明为什么现在值得处理
facts         1–3 项       只写只读调查确认的事实
action_steps  1–4 项       批准后按顺序执行准备动作
prompt        1–240 字符   用户批准后交给 private Pi 的完整请求
```

宿主另写 `suggestion_id`、`suggestion_revision`、`kind`、`time_bucket`、固定请求标识和状态，模型不能填写。手机首页按 `today`、`next_3_days`、`attention`、`later` 分组，每张卡只显示一个具体事项的类型、标题和一句话原因。提案页分开展示概览、Pi 的调研结论和行动步骤，可展开查看批准后提交的原请求。日程提案详情还从当前有效的原日历版本读取 `calendar_event` 的 `title`、`start`、`end` 与 `all_day`。来源日程由宿主从当前版本读取。提案表、提案列表、提案查询工具和通知仍沿用原字段。批准后，页面展示的来源日程会随完整准备请求存入当前设备的私密原请求。边界说明位于主操作前，「批准这一版，开始准备」只启动准备，外部写仍需最终预览确认。

`POST /mobile/proactive/{prompt_id}/approve` 只接受空对象并要求当前有效手机会话与 CSRF。首次批准复核来源仍有效，再用提案的固定 `request_id` 受理准备请求。请求包含提案的 `prompt`、事项、概览、来源日程（如有）、调研记录和准备步骤，内容与审批页展开的预览一致。Pi 受理后将提案标为 `approved`。原设备重复批准时读取同一原请求，打开已批准的提案链接时直接进入原请求页。升级前已受理短请求但尚未记为批准时沿用该请求。来源失效后，尚未批准的提案从列表移除，旧链接拒绝首次批准。发信、发送消息、提交文件及其他远端修改仍须走各自最终预览、独立批准、单次派发与核对。

批准提案也支持 `X-Pi-View: agent-request`。响应复用普通手机请求的可选 `request_html`，由同一个原请求视图渲染，客户端据此更新当前页面并接入流。省略请求头时仍返回 `{ request }`。无迁移。

schema **46** 登记 `calendar_upcoming` 建议和 `calendar_event` 主体。`suggest_upcoming` 显式开启后，使用既有私密建议、提案和调研记录。主体引用是来源、UID、重复实例和可见字段的版本摘要，重复检查复用该引用。调研前、登记时、查看及批准时读取当前日历；版本消失或策略停用时，旧提案不可使用。暂停阻止启动新的后台调研，仍可处理来源有效的既有提案。来源暂时不可读或扫描不完整时隐藏提案，保留已有去重记录。日程建议只在工作台的提案入口呈现，不进入飞书或其他通知队列。迁移只记录读取兼容性，复用现有表；需要回旧程序时，使用迁移前备份。

日程候选在应用每轮条数上限前按发生时间升序处理。后台轮到日程调研时，从仍有效、未调研的日程中优先选最近一项，全天事项按日历时区的当天零点计算。原始日程字段和版本引用沿用现有规则，排序时间只在本次读取中使用。

schema **47** 在 `suggestion_prompts` 增加可空的 `snoozed_until` 和 `dismissed_at`。`POST /mobile/proactive/{prompt_id}/snooze` 与 `/dismiss` 使用与批准相同的手机会话、同源与 CSRF 检查，接受空对象，返回 `{status}`。稍后处理隐藏提案一小时，期间重复提交保留原期限。到期后，来源仍有效的同一条提案重新出现，不启动新调研。忽略关闭当前提案版本，重复忽略保持同一决定。稍后期间或忽略后批准返回 409，已批准提案也不能改为稍后或忽略。现有提案的两个字段初始为空，回退旧程序使用迁移前备份。

待审阅提案的列表和详情根据当前有效来源重新显示 `time_bucket`。日历事项沿用日历时区；有截止时间的事务按截止时区的自然日归类，旧数据缺少有效时区时使用 UTC。截止日在当天为「今天」，之后三个自然日为「未来三天」，更远为「之后」，已过截止日为「需要跟进」。跨当地午夜时仍使用同一提案标识和准备请求，无需再次调研或改写已存提案。调度的触发窗口仍由原策略决定。

<a id="proactive-proposal-revision"></a>

schema **56** 给提案增加可空的 `previous_prompt_id` 和 `revision_digest`。`POST /mobile/proactive/{prompt_id}/revise` 使用现有手机会话、同源和 CSRF 检查，接受 `{feedback}`，去除首尾空白后限 1–1,000 字符。来源仍有效且尚未受理准备请求时，复用主动调研的 private Pi 与只读工具。模型登记结构化提案后，宿主等运行结算，在同一事务复核设备和来源版本，并以新提案标识及新准备请求标识替换当前提案。返回 `{href}` 指向新版。旧标识无法查看或批准原版。

同一设备在处理期间重投相同意见共享本次运行。新版写入后，可用同一意见和紧邻上一版本的标识找回新版，包括宿主重启后。审批页的展开预览和批准后发给本地 Pi 的准备请求使用同一内容；旧版提案仍可按原格式读取。调研失败保留原提案，来源失效时不写入新版。修订只更新提案，无准备请求、外部派发或通知入队。普通调度仍按来源版本去重。回退 v55 使用迁移前备份。

schema **65** 为 `suggestion_prompts` 新增可空的 `revision_feedback_json`。连续修订按提交顺序保存用户意见。再调研时将历次意见和本次意见分别交给 Pi。批准前预览和实际准备请求使用同一份历次意见，并注明发生冲突时以较新的意见为准。旧记录仍能读取，继续修订时沿用旧格式中留存的最后一次意见。若新版会使准备请求超过现有输入容量，原提案继续有效。回退 v64 使用迁移前备份。

批准记录与准备请求在同一事务写入，提交成功后才启动 Pi。记录失败时提案仍可审阅，准备请求一并回滚。重复批准打开原准备请求；已有请求与旧宿主保存的短版输入匹配时，可补记批准并读回原结果。此项无数据迁移。

「问 Pi」中，`get_private_proposals` 可按标题片段查询，并在装配修订服务时返回仅供当前请求使用的 `proposal_ref`。`revise_private_proposal({ proposal_ref, feedback })` 复用同一只读重新调研流程。旧引用不能用于另一条请求，新版由宿主登记为原对话的提案结果。停止当前请求时取消它发起的修订运行，尚未发布的新版不落库。普通提案页入口继续使用同一修订契约。

schema **66** 给已批准提案增加可空的 `preparation_step_states_json`，位置与已批准的 `action_steps` 一一对应。只有原准备请求可通过 `report_proposal_step({ step, state })` 更新步骤，序号从 1 开始，状态为 `running`、`completed` 或 `blocked`。宿主校验请求归属，并在提交后通过已有事件流发布 `proposal_steps`。原请求视图可恢复已报告状态，旧提案没有状态时视为待处理。进度仅表示 Pi 报告的准备状态，不影响批准、派发和回执。

手机可用 `GET /mobile/proactive/{prompt_id}/revise` 读取当前设备发起的修订阶段。来源复核通过后为 `researching`，Pi 登记结构化草案后为 `draft_ready`。最近一次保存仍对应这个原标识时返回 `{phase: "saved", href}`，新版链接来自数据库已有的 `previous_prompt_id`，并复核新版的可查看状态。没有可恢复的修订时返回 `idle`。重新打开原提案时，在途任务继续显示阶段，新版已保存则返回 `303`。读状态和跳转都不发起模型运行，也不批准原提案；修订 POST 的反馈摘要重投规则沿用原契约。

提案查询先复核有效性，再按 `title_query`、`time_bucket` 和 `kind` 匹配，之后按 1 起始的 `page` 分页。`available_total` 是当前有效总数，`matching_total` 是匹配总数，`page` 和 `page_count` 表示本次实际页码和总页数。Pi 可沿用同样筛选和 `limit` 使用 `next_page` 继续读取。`GET /mobile/agent/proposals` 及其 `/page` 页面接受可选 `time_bucket`、`kind` 和 `page`，每页 20 条，继续使用已配对设备会话。结果页只登记实际读到的提案；查询和翻页不启动调研或准备请求。无数据库迁移。

## 13. 离线 MCP/Skill 资源目录（E1-f-1，已实现）

E1-f-1 只登记宿主显式提供的候选清单，完成结构校验与跨字段范围复核；不扫描目录、不启动 MCP、不读取 Skill 文件、不执行脚本，也不代表批准启用。E1-f-1 本身不新增表或字段；当前库版本为 **23**（见 §13.4）。

```text
ResourceCatalogEntry =
  | { kind: mcp_server
      resource_id: string          # ^[a-z0-9][a-z0-9._-]{0,127}$
      version: string              # ^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$
      source: string               # 1–256 字符，不含控制字符
      content_digest: string       # 小写 64 位 hex
      protocol_version: string     # 1–64 字符，不含控制字符
      transport: stdio | https
      command?: { absolute_path: string, args: string[] }   # stdio 必填
      origin?: string              # https 必填；固定 HTTPS origin
      tools: string[]              # 1–64，非空且不重复
      lane: public                 # 首个实现仅 public
      data_categories: string[]    # 1–16，不重复
      timeout_ms: 100–120000
      max_response_bytes: 1024–16777216 }
  | { kind: skill
      resource_id/version/source/content_digest 同上
      lane: public | private
      purpose: string              # 1–500 字符，不含控制字符
      files: { path: string, byte_length: 1–8388608, digest_sha256: string }[]  # 1–200
      dependencies: string[]       # 0–32，不重复、不含自身
      max_content_bytes: 1–67108864 }   # 必须 ≥ 文件长度之和
```

- 所有对象为严格结构：额外字段（包括自声明的 `approved`、权限或秘密字段）直接 `invalid_request`。
- `stdio` 必须给绝对命令路径，且不得同时声明 `origin`；`https` 必须给无凭据、无路径、无查询、无片段、无通配符的固定 HTTPS origin，且不得携带 `command`。
- Skill 文件路径必须是相对 POSIX 路径，禁止绝对路径、盘符、反斜杠、`.`/`..` 段与控制字符；文件路径不得重复。
- 同一 `kind + resource_id + version` 只能登记一次，重复返回 `precondition_failed`；不同版本可并存。
- `CatalogResourceSummary` 只含 kind/id/version/lane/`unreviewed`/content_digest 与 transport、协议版本、工具数、文件数、总字节数；不复制命令参数、origin、source、purpose、文件路径或依赖。
- 工作台 `listResources` / `getResourcesPage` 要求已解锁并绑定 actor：未解锁 `unauthenticated`，其他 actor `actor_mismatch`；锁定页 401 且不含资源标识或计数。
- 目录不可变、无副作用：E1-f-1 本身不提供批准、启用、禁用、版本差异、诊断、加载、网络或文件访问入口；后续切片见 13.1–13.4（13.4 为本机激活台账）。

### 13.1 只读运行时接缝（E1-f-2，已实现）

E1-f-2 在目录之上增加 public 只读运行时接缝。端口由宿主显式注入，缺省不装配；本切片不启动 MCP 进程、不打开网络、不读取真实文件、不执行 Skill 步骤，也不代表批准启用。E1-f-2 本身不新增表或字段；当前库版本为 **23**（E1-f-6，见 §13.4）。

```text
PublicMcpReadOnlyClient = { call(request): Promise<{ content: string }> }
PublicMcpToolRequest = { resource_id, version, tool, arguments }
SkillContentSource      = { read(): Promise<{ path, text }[]> }
ResourceRuntimePorts    = { mcp?: Record<portKey, PublicMcpReadOnlyClient>,
                            skills?: Record<portKey, SkillContentSource> }
portKey                 = `${kind}:${resource_id}@${version}`

callPublicMcpToolInput = { resource_id, version, tool, arguments }   # 严格对象
skillLoadInput         = { resource_id, version }                    # 严格对象
```

- 端口键必须与目录登记的 `kind + resource_id + version` 完全一致；缺少端口返回 `connector_unavailable`，不做自动发现或回退。
- `callPublicMcpTool` 只接受目录内 `public` MCP 与 allowlist 中的工具：未登记资源 `precondition_failed`，非 `public` 或工具不在白名单分别 `forbidden` / `scope_denied`。
- 工具参数只允许标量或标量数组（字符串 ≤512 字符、不含 NUL、≤32 个键）；序列化后超过 16 KB 返回 `payload_too_large`。额外字段或嵌套对象返回 `invalid_request`。
- 调用受目录 `timeout_ms` 约束；超时返回 `deadline_exceeded`，只调用一次，不重试、不换资源。响应必须为字符串且不超过目录 `max_response_bytes`，否则 `connector_response_invalid`。
- `loadSkillSnapshot` 只接受 `public` Skill（private 返回 `forbidden` 且不读取源），逐文件复核 UTF-8 字节长度与 SHA-256；失败原因为 `duplicate_file`、`missing_file`、`length_mismatch`、`digest_mismatch`、`unexpected_file`。成功结果按目录文件顺序拼接，只在调用方进程内使用。
- 日志只记录稳定命令名 `callPublicMcpTool` / `loadSkillSnapshot` 与错误码，不记录响应正文、Skill 文本、命令、origin、source 或文件路径。
- 工作台 `listResourceRuntime` / `callPublicMcp` / `loadSkill` 要求已解锁并绑定 actor；运行时列为 `configured` / `unavailable`，只反映端口是否注入，不触发调用。

### 13.2 离线版本差异（E1-f-3，已实现）

E1-f-3 只比较目录中同一资源的两个已登记版本；不读取运行时端口、不启动 MCP、不读取文件、不产生网络请求。E1-f-3 本身不新增表或字段；当前库版本为 **23**（E1-f-6，见 §13.4）。

```text
resourceVersionDiffInput = { kind: mcp_server | skill,
                             resource_id, from_version, to_version }   # 严格对象

ResourceVersionDiff = {
  kind, resource_id, from_version, to_version,
  content_changed: boolean,
  review_required: boolean,       # changes 非空
  changes: ResourceVersionChange[]
}

ResourceVersionChange 变更码：
  content_digest_changed / lane_changed / transport_changed /
  protocol_version_changed / command_changed / origin_changed /
  tools_changed{added,removed} / data_categories_changed{added,removed} /
  timeout_changed / max_response_bytes_changed / purpose_changed /
  files_changed{added,removed,modified} / dependencies_changed{added,removed} /
  max_content_bytes_changed
```

- `from_version === to_version` 返回 `invalid_request`（字段 `to_version`）；任一版本未登记或 kind 不匹配返回 `precondition_failed`。
- 工具名与数据类别可出现在差异中；命令路径/参数、origin 地址、来源、用途正文、Skill 文件路径与依赖标识不进入结果，只报告是否变化或计数。
- 差异按固定顺序生成；无差异时 `changes` 为空且 `review_required=false`。空差异仍不代表批准启用、运行时可用或版本已采用。
- 工作台 `compareResourceVersions` / `getResourceComparisonPage` 要求已解锁并绑定 actor；锁定页 401 且不含资源标识或差异。

### 13.3 资源就绪诊断（E1-f-4，已实现）

E1-f-4 只汇总目录登记、审查状态、端口装配与版本选择提示；不调用端口、不启动 MCP、不读取 Skill 文件、不产生网络请求，也不提供 MCP 启用/禁用入口。E1-f-4 本身不新增表或字段；当前库版本为 **23**（E1-f-5 时为 21，E1-f-6 提升到 23）。

```text
ResourceDiagnostics = {
  summary: { total, mcp_servers, skills,
             runtime_configured, runtime_unavailable,
             review_pending,
             mcp_activation_supported: true,     # public MCP 本机台账见 13.4；不表示进程/传输
             skill_activation_supported: true }, # public Skill 见 13.4
  resources: ResourceDiagnostic[]
}

ResourceDiagnostic = {
  kind, resource_id, version,
  review_state: ResourceReviewState,
  runtime_state: configured | unavailable,        # 仅表示端口是否注入
  version_count: number,                          # 同 kind + id 的已登记版本数
  issues: ResourceDiagnosticCode[]
}

ResourceDiagnosticCode =
  review_pending | runtime_unavailable |
  private_lane_load_disabled | version_choice_required
```

- 诊断按目录排序逐项生成；问题码固定顺序为 `review_pending` → `runtime_unavailable` → `private_lane_load_disabled` → `version_choice_required`。
- `review_pending` 对当前所有登记项成立（尚无审查/批准流程）；`runtime_unavailable` 只表示宿主未注入对应端口；private Skill 即使注入了端口也标 `private_lane_load_disabled`，不会被加载。
- `version_count > 1` 时每个版本都标 `version_choice_required`，要求显式选择；诊断本身不选择、不切换版本。
- `mcp_activation_supported` 与 `skill_activation_supported` 均为 `true`，表示 public MCP 与 public Skill 可走 13.4 的本机激活台账；前者不表示存在真实 MCP 进程、传输或工具目录访问。诊断本身不写台账，诊断结果不构成启用依据。
- 结果不含命令、origin、source、用途正文、文件路径、依赖或任何资源内容；日志只记录命令名 `diagnoseResources` 与错误码。
- 工作台 `diagnoseResources` / `getResourceDiagnosticsPage` 要求已解锁并绑定 actor：未解锁 `unauthenticated`，其他 actor `actor_mismatch`；锁定页 401 且不含资源标识、计数或问题标签。

### 13.4 public Skill 与 public MCP 本机激活台账（E1-f-5，E1-f-6 扩展，已实现）

E1-f-5 为已登记的 `public` Skill 保存当前激活状态；E1-f-6 在同一台账上扩展 `mcp_server`，为已登记的 `public` MCP 保存本机启用/停用状态。二者都不启动 MCP 进程、不建立传输、不读取 Skill 文件或 MCP 配置、不执行步骤、不产生网络请求；private MCP 与 private Skill 仍禁止进入离线台账。schema 由 **20** 升至 **21**（E1-f-5），再由 **22** 升至 **23**（E1-f-6 重建 CHECK 以容纳 `mcp_server`）。

```text
resourceActivateInput = { kind?: skill | mcp_server,   # 缺省 skill；MCP 必须显式
                          resource_id, version, content_digest,
                          expected_generation }        # 严格对象
resourceDisableInput  = { kind?: skill | mcp_server,
                          resource_id, version,
                          expected_generation }        # 严格对象

ResourceActivationRecord = {
  kind: skill | mcp_server, resource_id, version, content_digest,
  state: active | disabled, generation,
  approved_by, approved_at, updated_at
}

ResourceActivationView = {
  kind: skill | mcp_server, resource_id, version,
  state: active | disabled | inactive | unsupported,
  generation, approved_at?
}

ResourceActivationLookup = {
  find(kind: skill | mcp_server, resource_id, version)
    : ResourceActivationRecord | undefined
}

# SQLite v23（v21 建表；v23 重建 CHECK 以容纳 mcp_server）
resource_activations(
  kind CHECK (kind IN ('skill','mcp_server')),
  resource_id, version, content_digest,
  state CHECK (state IN ('active','disabled')),
  generation CHECK (generation >= 1),
  approved_by, approved_at, updated_at,
  PRIMARY KEY (kind, resource_id)
)
```

- `activate` 只接受目录内 `public` Skill 或 `public` MCP：未登记 `precondition_failed`，private Skill / private MCP `forbidden`，`content_digest` 与目录不一致 `payload_digest_mismatch`；额外字段 `invalid_request`。旧调用不带 `kind` 时按 `skill` 解释，因此用 MCP 标识但缺 `kind` 会被判为未登记，不会误当 Skill。
- 批准绑定 `kind + resource_id + version + content_digest + approved_by`；目录内容变化后旧摘要不能继续启用，必须重新审查并激活。
- 每个 `kind + resource_id` 只保留当前一行；每次状态变化 `generation` 加 1。`expected_generation` 与当前值不符（无记录时为 0）返回 `revision_conflict`；重复启用同一 active 版本、重复停用同一 disabled 版本是幂等读，不递增 generation、不改批准时间。
- `disable` 只接受已存在记录且版本与 generation 匹配；只影响后续载入/调用，不撤回已产生的上下文或外部效果。
- `list` 按目录排序为每个 Skill 与每个 MCP 输出一行：无记录、记录版本不同或目录摘要不同为 `inactive`，private 为 `unsupported`，否则为 `active` / `disabled`；`inactive` 行保留台账真实 `generation`（无记录为 0），使调用方能按公开列表完成新版本激活；工作台激活页按 `MCP servers` / `Skills` 分组。
- `loadSkill` 在 public 检查后、读取端口前要求同版本、摘要匹配且 `state=active`；`callPublicMcp` 在目录、lane 与工具白名单校验后、查找端口前同样要求 active 且版本/摘要匹配，否则 `precondition_failed`（未启用或已禁用），端口调用为 0。
- 工作台 `activateResource` / `disableResource` / `listResourceActivations` / `getResourceActivationsPage` 要求已解锁并绑定 actor：未解锁 `unauthenticated`，其他 actor `actor_mismatch`；锁定页 401 不含资源标识或状态。
- 页面只显示 id、版本、状态、generation 与批准时间；不显示摘要、内容、来源、用途、文件路径、命令或 origin。日志只记录命令名 `activateResource` / `disableResource` / `listResourceActivations` 与错误码。
- 向前迁移保留既有行；v23 重建表后主键与 `updated_at` 索引不变。旧程序不打开 v23，回退需先恢复 v22 副本。台账不构成账户、披露、外部写或 MCP 进程启动授权。

### 13.5 课程计划安全引用（E1-d-33，已实现）

E1-d-33 为课程上传/提交计划补不透明 `safe_ref`，使台账深链与手机行动卡覆盖课程台账。schema 由 **23** 升至 **24**：两张计划表各补一个可空 `safe_ref` 列与一个部分唯一索引，不新增表、不回写历史迁移。

```text
# SQLite v24（ALTER 既有课程计划表）
course_upload_plans(
  ...,
  safe_ref TEXT,                       -- 可空；新计划必写，旧行保持 NULL
  ...
)
CREATE UNIQUE INDEX course_upload_plans_safe_ref_idx
  ON course_upload_plans(safe_ref) WHERE safe_ref IS NOT NULL;

course_submission_plans(
  ...,
  safe_ref TEXT,
  ...
)
CREATE UNIQUE INDEX course_submission_plans_safe_ref_idx
  ON course_submission_plans(safe_ref) WHERE safe_ref IS NOT NULL;
```

- 新计划创建时生成 `action_ref_*` 不透明引用；更新语句不触碰该列，引用稳定。
- 旧行不回填、不按 `plan_id` 猜测；解析缺失引用返回 `precondition_failed`。部分唯一索引只约束非空值，兼容既有行。
- 旧程序不打开 v24；回退需先恢复 v23 副本。引用只用于本地/手机深链，不构成账户、披露、外部写或派发授权。

### 13.6 多台账设备批准挑战（NEXT-03 切片 1–3，已实现）

NEXT-03 切片 1 让 `approval_challenges` 服务 social 互动计划，schema 由 **24** 升至 **25**；切片 2 再加入课程提交计划，schema 由 **25** 升至 **26**。SQLite 不能修改 CHECK，两次都重建表并显式记录所属台账。切片 3 只开放手机页面与路由，无表/字段/迁移变化，schema 保持 **26**。

```text
# SQLite v26（再次重建 approval_challenges）
approval_challenges(
  challenge_id TEXT PRIMARY KEY,
  revision INTEGER NOT NULL CHECK (revision >= 1),
  subject_kind TEXT NOT NULL CHECK (subject_kind IN ('email_action','social_react','course_submission')),
  device_id TEXT NOT NULL,
  plan_id TEXT NOT NULL,
  plan_revision INTEGER NOT NULL,
  account_subject_ref_json TEXT NOT NULL,
  payload_digest_ref_json TEXT NOT NULL,
  nonce_ref_json TEXT NOT NULL,
  challenge_digest_ref_json TEXT NOT NULL,
  state TEXT NOT NULL,
  issued_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  consumed_at TEXT,
  invalidated_at TEXT,
  assertion_id TEXT,
  FOREIGN KEY (device_id) REFERENCES devices(device_id) ON DELETE CASCADE
)
CREATE INDEX approval_challenges_device_idx ON approval_challenges(device_id, state);
CREATE INDEX approval_challenges_plan_idx ON approval_challenges(subject_kind, plan_id);
```

- v25 把旧行复制为 `email_action`；v26 原样保留既有 `subject_kind`（`email_action`/`social_react`），不按 `plan_id` 猜测课程台账，也不回填不存在的计划。挑战摘要 v2 把 `subject_kind` 计入目标文本。
- 切片 3 不改变该表：手机页面与路由只读写既有挑战/批准记录，不新增列或索引。
- 旧程序不打开 v26；回退需先恢复 v25 副本。挑战只用于设备批准，不构成账户、披露、外部写或派发授权。

### 13.7 草稿事务绑定（NEXT-04 切片 1，已实现）

```text
# SQLite v27（向前迁移，不改既有行）
ALTER TABLE email_drafts ADD COLUMN commitment_id TEXT;
ALTER TABLE email_drafts ADD COLUMN commitment_revision INTEGER
  CHECK (commitment_revision IS NULL OR commitment_revision >= 1);
CREATE INDEX email_drafts_commitment_idx
  ON email_drafts(commitment_id) WHERE commitment_id IS NOT NULL;
-- 两个触发器在插入与更新时要求两列同时为 NULL 或同时非 NULL
```

- 旧行两列保持 NULL，不回填、不按标题或正文猜测事务；无绑定草稿的读取、修订与计划生成顺序不变。
- `action_plans` 的对应列与直接 `prepare` 的事务绑定在更早的切片已存在，本切片让草稿路径复用同一套字段与前提复核，不新增迁移。计划绑定与 `draft_binding` 独立：草稿被丢弃时计划仍保留来源绑定，但派发先按既有规则失败关闭。
- 部分索引只加速“某事务关联了哪些草稿”的维护查询，不提供唯一性；同一事务可关联多份草稿，每份草稿最多一个绑定。
- 绑定不授予批准、派发、披露或学习偏好权限，也不替换设备批准与载荷摘要检查；它只让事务 revision 成为外部写的前提之一。
- 回退需先恢复 v26 副本：v27 程序可读 v26 数据根，但 v26 程序不打开 v27。草稿表无法用 `DROP COLUMN` 删除被 CHECK 引用的 `commitment_revision`，迁移测试用整表重建回到 v26 形状。

## 14. 契约测试清单

首个对应实现切片至少覆盖：

1. 所有跨边界输入先按 unknown 校验，额外字段、错类型、超长数组、非法枚举和过期时间被拒绝。
2. 同幂等键同输入返回原关联，异输入冲突；private 指纹不进入公共去重记录。
3. Inbox、Commitment、PersonalFact、Account、Consent、Automation、Suggestion 的正向与非法状态转移。
4. revision、generation、来源版本和 consent version 能阻止旧后台候选写回。
5. ObjectRef 在 DataRef 过期、持有者变化和进程重启后仍保持长期对象身份；DataRef 的 actor、holder、account、scope、purpose、revision、generation、consent 和 expiry 任一不匹配均拒绝，重新签发不沿用旧句柄。
6. projection 只进入新 public session；目的地/字段/来源变化使旧 grant 失效。
7. 批准后账户、收件人、正文、附件、目标、公开范围或前置条件漂移时 connector 调用为 0。
8. dispatch intent 持久化失败执行 0；intent 后崩溃、回执丢失和超时进入 unknown；自动重发和换通道均为 0。
9. 执行成功、核验失败/不一致和通知失败可独立存在；重发通知不增加 connector 调用。
10. 公共 schema 不含私密字段；合成 canary 不出现在公共事件、错误、日志、session、通知或导出。
11. schema 新 minor 的可选字段兼容、未知 major 拒绝、持久化迁移备份和旧读行为有固定 fixture。
12. 公共 deep link/status 不泄露对象存在性、可遍历 id、低熵正文 hash 或私人元数据。
13. 领域事务与 NotificationOutbox 原子提交；relay 持久化后/ack 前崩溃不复制权威 Delivery，`delivering` 未确认崩溃进入 retry_wait，failed dead letter 的手动重发不增加业务 connector 调用。
14. 设备配对码一次性且尝试耗尽不恢复；挑战绑定 revision/载荷摘要漂移、同签名重放、跨设备调用、冻结/吊销后的批准与派发均使 connector 调用为 0；设备页面 `no-store` 且不含脚本。
15. 离线资源目录拒绝额外/秘密字段与越权 lane；摘要不含命令参数、来源或文件路径；重复 `kind + id + version` 不静默替换，且登记不代表启用。
16. 只读运行时接缝只调用目录内的 public 工具与 Skill；缺失端口、白名单外工具、超限参数/响应、超时与 Skill 摘要不符均稳定失败且不重试，内容不进入日志或页面。
17. 版本差异只比较已登记的两个不同版本；同版本、缺失版本与错 kind 稳定失败，差异结果不包含命令、origin、来源、用途正文、文件路径或依赖标识。
18. 资源诊断只读目录摘要与端口装配，调用端口次数为 0；问题码与计数稳定，`mcp_activation_supported` 与 `skill_activation_supported` 均为 true（仅指本机台账），结果和锁定页不含命令、origin、来源、用途、文件路径或内容。
19. Skill / MCP 激活绑定目录摘要与版本；摘要不符、private、未登记资源稳定失败且不落台账；CAS 冲突为 `revision_conflict`，重复启用/停用不递增 generation；停用或摘要/版本不符时 `loadSkill` / `callPublicMcp` 在读端口前拒绝；激活记录跨重启保留，页面与日志不含摘要或内容。
20. 手机只读台账路由要求已配对会话并按会话 `device_id` 构造 actor；维护投影与 `safe_ref` 解析只读，未知台账 400、跨台账 409、课程 unsupported、非法路径 404、无会话 401，且核对/批准/派发/重发与连接器调用均为 0；响应不含正文、收件人、目标对象、附件或文件内容。
21. 手机核对路由要求已配对会话、同源 Origin 与 CSRF，按会话 `device_id` 构造 actor；邮件/social 各只查询一次且不重发/不重复 react，课程 unsupported、跨台账 409、未知台账 400、低敏控制面 `forbidden`，结果不含正文、收件人、目标对象或文件内容。
22. 结果通知的 `action_result` 携带 `ledger` 与既有 `action_ref`，深链为 `pi-workbench://ledger/{ledger}/{action_ref}`；邮件与 social 各按自身台账解析，课程与未知台账被拒；旧行无 `ledger` 时仍可读取并保留旧动作链接，不猜测台账；通知仍不含真实主键、正文、收件人、目标对象或附件。
23. 统一批准上下文按 `ledger + record_id` 读取真实台账，八项绑定逐项报告 `approval/plan_snapshot/none` 与一致性；未覆盖字段进入 `missing_fields` 且不猜测补齐，revision/摘要/期限漂移进入 `drifted_fields`，未批准/已消费/失效返回 `unavailable`；入口要求解锁与允许的读取 actor，单次只读且连接器调用为 0，结果不含摘要值、subject、nonce、正文、收件人、目标对象或文件内容。
24. 邮件批准绑定纯检查对已消费/失效/过期、计划 revision 与策略/同意/主体/摘要漂移、批准人不一致、期限边界（`now >= expires_at`）、nonce 不一致与摘要内容不一致分别返回既有错误码；合法绑定不抛错，纯函数不访问存储、不消费 nonce，社交/课程批准不受影响。
25. 邮件派发结果分类把 accepted+`verified`/`mismatch`/其余映射为 `succeeded` + `ok`/`verification_mismatch`/`verification_unavailable`，非 `verified` 安排复查；rejected 保留连接器错误码并落 `failed`；unknown 落 `unknown + inconclusive`、不写 `executed_at` 且安排复查；rejected/unknown 不读取传入的核验结果，分类不调用连接器或通知。
26. 邮件结果 `safe_args` 仅含台账、动作引用、执行/核验状态与关注布尔值；构造时不复制额外属性；`unknown`/`failed` 或 `mismatch`/`unverified`/`inconclusive` 时 `needs_attention` 为真，`verified`/`pending` 为假；`actionNeedsAttention` 与通知参数使用同一真值表，社交/课程行为不变。
27. 邮件 intent-before-call 纯检查要求计划处于 `dispatch_intent` 且 intent 的 plan/operation/account/object_version 与计划一致、`plan.revision = intent.plan_revision + 1`、载荷摘要 ref 的 id 与 revision 相等；任一漂移或状态不符返回 `precondition_failed` 且 connector 调用为 0；纯函数不读存储、不消费 approval、不重试，已提交意图交由既有 unknown/核对路径处理，社交仍使用自身 `dispatching` 记录。
28. 社交派发结果分类把 accepted 映射为 `succeeded`（核验状态/码取自核验结果，缺核验为 `unverified + verification_unavailable`；观察状态取核验值，远端版本优先取核验值、回退发送回执），rejected 映射为 `failed + pending` 并保留连接器码，unknown 映射为 `unknown + inconclusive` 且不写观察状态/版本；rejected/unknown 不读取传入核验结果；分类不调用连接器或通知，事件顺序、错误码与 unknown 只查询不重发均不变。
29. 社交结果通知的 `safe_args` 同样只含台账、动作引用、执行/核验状态与关注布尔值；`socialNeedsAttention` 与 `noticeNeedsAttention` 在全部社交计划状态 × 核验状态上逐项一致；社交 Delivery/outbox 写入时机、`source_revision` 去重与模板 id 不变，邮件路径与通知重试行为不受影响。
30. 社交批准绑定纯检查对终态计划返回 `action_already_dispatched`，对未批准/缺批准记录返回 `precondition_failed`，对 revision 非恰好落后一版或摘要不一致返回 `stale_approval`；合法绑定不抛错且不修改入参；纯函数不读存储、不消费批准、不写状态，期限/账户/摘要重算留在事务内，社交批准模型与派发顺序不变。
31. 社交 intent-before-call 纯检查要求计划处于 `approved`、`dispatching` 记录的 plan/revision/operation/account/摘要与目标/载荷快照均与计划一致，任一漂移返回 `precondition_failed` 且 connector 调用为 0；纯函数不读存储、不消费批准、不重试，失败后保留已提交记录交由既有 unknown/只读核对路径处理，不自动重发。
32. 课程上传结果分类仅把安全远端文件 id（1–256 字符、无控制字符）的 `succeeded` 落为成功，缺失/非法 id 落 `unknown + connector_response_invalid`；`failed`/`unknown` 保留既有错误码，非枚举值替换为 `connector_response_invalid`；未知结果类型落 unknown；分类不写状态、不重试，上传意图/结算顺序与失败/未知不自动重发不变。
33. 课程提交/重交结果分类对成功响应先复核远端提交 id（1–256 字符、无控制字符）与 attempt（0–1000 整数），非法即落 `unknown + connector_response_invalid`；读回失败返回 `verification_unavailable`，提交号/attempt/提交时间/状态不一致或重交未被证明为新 attempt 返回 `verification_mismatch`，全部满足才落 `succeeded` 并采用读回字段；`new_attempt` 仍由既有绑定规则计算，分类不读存储、不调用端口、不重试。
34. 课程批准/期限绑定纯检查对未批准或缺批准记录返回 `precondition_failed`，对 revision 非恰好落后一版、计划摘要漂移或上传文件快照摘要漂移返回 `stale_approval`；`now >= expires_at`、无效期限或无效时钟返回 `approval_expired` 并保留上传/提交各自文案；合法绑定返回批准记录且不修改入参；纯函数不读存储、不消费批准、不写状态，两次期限检查与派发顺序不变。
35. 课程上传 intent-before-call 纯检查要求计划 `approved` 且有批准记录、派发为 `intent_recorded`，`plan_id`/`plan_revision`/账户/课程/作业/计划摘要/快照摘要/批准期限与 `file_index` 对应文件快照均一致；任一漂移返回 `precondition_failed` 且连接器调用为 0。事务写入后回读同一记录用于检查与结算，回读缺失抛 `internal_error`；失败保留 `intent_recorded` 供核对，不自动重发或换通道。
36. 课程提交/重交 intent-before-call 纯检查要求计划 `approved` 且有批准记录、派发为 `intent_recorded`，`plan_id`/`plan_revision`/`mode`/账户/课程/作业/计划摘要/批准期限一致，`supersedes` 双向一致且有序文件引用的长度、派发 id、远端 id 与文件快照逐项一致；任一漂移返回 `precondition_failed` 且连接器调用为 0。事务写入后回读同一记录用于检查与结算，回读缺失抛 `internal_error`；失败保留 `intent_recorded` 供核对，不自动重发或换通道。
37. 派发锁由 host 持有并按计划账户跨 handler 共享：课程上传与提交/重交服务要求注入 `KeyedLock`，社交派发不再自建锁，组合根可选传入同一实例；锁只覆盖派发临界区，锁内重新读取计划并重跑全部守卫，不跨进程、不替代事务，失败不重试，错误码与 `intent_recorded` 顺序不变。
38. 类型化 `ActionHandler` 与 host 派发宿主：处理器声明 `action_kind`/`capability` 与可选 `canonicalization_version`（无版本化口径时留空），并只提供锁外 `parse`、锁外 `prepare`（返回账户锁键）、锁内 `execute` 与只读 `query`；`ActionDispatchHost` 只持有注入的 `KeyedLock`，`dispatch`/`query` 先准备后入锁，缺 `execute`/`query` 时在准备前抛 `precondition_failed`，不重试、不换通道。社交派发/核对为首个适配且检查顺序、错误码与意图写入不变；宿主与锁键均不构成授权。
39. 课程上传/提交切到同一宿主：`dispatch`/`submit` 只做锁外解析与命令构造，随后由宿主按计划账户串行执行锁内主体；上传能力门仍在 `prepare` 中先于入锁（锁内对冻结注册表重断言仅作出口校验），提交/重交能力门仍在锁内 revision/模式校验之后。两个处理器留空 `canonicalization_version`，检查顺序、错误码、`intent_recorded` 写入、结果分类、批准规则与锁的进程内语义不变。
40. 邮件派发/核对切到同一宿主：`dispatch`/`reconcile` 只做锁外解析与命令构造；派发处理器声明 `email.send` 与既有 `email.send.v1`，`prepare` 先取账户键再断言能力门（计划缺失先于 `forbidden`），`execute` 原样执行预检、批准消费与意图写入、调用前检查、至多一次连接器调用、核验与结算；核对处理器只取账户键、不经过发送能力门，`query` 只读且不重发。锁仍只覆盖临界区、不跨进程，批准规则未变。
41. 入站观察由宿主登记绑定决定 connector、来源种类、账户/租户与事件白名单；信封不携带这些字段，额外字段被拒。同 `(connector, scope_kind, scope_id, event_id)` 同摘要重投返回 `duplicate=true` 与原收集项且不新增行，异摘要返回 `event_id_conflict`；旧 revision 为 `revision_conflict`，同 revision 异正文为 `object_version_conflict`，新 revision 复用同一收集项；ack 丢失后重放旧事件不覆盖已更新内容；账户与租户隔离；容量不足整体回滚；正文只落私密对象，commitment/approval/plan/outbox/delivery 与连接器调用均为 0；重启后回执仍可去重。
42. 轮询器只能由宿主按 `binding_id` 注入，重复、未登记来源或越界配置在构造期拒绝；`pollOnce` 每次只调用一次端口并受 `withTimeout` 约束，超时为 `deadline_exceeded` 且不重试。批次先按严格 schema 与单次上限解析，再逐条执行绑定白名单与正文大小检查，任一条非法整批零写入；全部通过后才逐条受理，首个失败即停止且游标不推进，已写入条目下次为 `duplicate`；成功时按 `next_cursor` 推进，缺省清除。游标只在进程内，不同来源隔离，重启后重读由持久回执去重；轮询不创建业务台账、不产生外部写，摘要与日志不含正文。【2026-11-16 修正】超时只请求取消，底层未结算前继续占用该来源名额并拒绝叠加请求；整次 `pollOnce` 未收尾时同来源恢复亦被拒绝，迟到响应不受理、不推进游标（AUDIT-24，见第 63/67 项与 PLATFORM_EVOLUTION §9.58）。
43. 来源调度只接受宿主登记的已登记绑定与 1 秒–24 小时间隔，重复/未登记/越界/超过 32 个来源在构造期拒绝；一轮先轮询到期来源再运行既有调度 tick，首轮立即轮询，之后必须等待完整间隔（失败同样等待），重启后重新轮询并由持久回执去重。宿主排除或绑定消失记 `revoked` 且不调用轮询器；收集项或回执达到上限时运行前/运行中均记 `backpressure` 并跳过后续来源；单轮来源数超过上限记 `poll_limit`。单源端口错误只影响该来源并继续其他来源，批内失败保留已写入条目；不产生批准、派发、通知 relay 或连接器调用，`model_calls=0`，摘要与日志不含正文。
44. 三类批准每份最多消费一次：派发在意图写入的同一次事务内标记 `consumed_at`，计划 revision、批准 `plan_revision`、载荷摘要与期限不变；重启后标记保留，旧 JSON 缺少该字段仍可加载。已消费批准再次派发返回 `approval_consumed`，连接器调用与派发行均为 0；终态/重复派发仍先返回 `action_already_dispatched`。批准上下文投影报告 `consumed` 与 `unavailable`。不新增表或迁移，schema 仍为 22，不补齐 actor/subject/consent/nonce，也不改变能力门或真实账户授权。
45. 内嵌批准绑定提升：social/课程批准记录 `approver`、`account_subject_ref` 与 `consent_version`，social 另记自身 `expires_at`；缺少提升字段的旧批准派发返回 `stale_approval`，批准人 `verified`/actor id/surface 不一致返回 `actor_mismatch`。social 批准与计划主体/同意版本漂移返回 `stale_approval`，课程批准与当前账户主体/同意版本漂移分别返回 `account_subject_mismatch`/`consent_missing`；批准期限 `now >= expires_at` 或无效时间返回 `approval_expired`，social 缺期限返回 `stale_approval`。上述失败均连接器 0 次、派发 0 行，且计划仍保持 `approved` 以便重新批准。旧格式批准可在原记录上以 `revision + 1` 重新批准，随后派发成功；批准上下文投影报告真实 actor/账户/同意/期限绑定，nonce 仍为 `none`（E1-d-28 起改为按引用报告，见第 46 项）。可选 JSON 字段无迁移，schema 仍为 22；不引入 nonce/policy_version（nonce 由 E1-d-28 补齐，policy_version 由 E1-d-29 补齐），不改变能力门、账户授权或派发顺序。
46. 内嵌批准 nonce 绑定：social/课程批准签发时在同一事务写入 `nonce_ref`，指向 private `approval_nonce` 对象；派发前要求引用存在、种类为 `approval_nonce`、敏感度为 `private` 且对象可读，否则返回 `stale_approval`。缺少引用的旧批准、对象被删除或内容为空均连接器 0 次、派发 0 行；重新批准每次签发新 `object_id`，随后只派发一次。派发后批准 `consumed_at` 已写，重复派发先返回 `action_already_dispatched`；nonce 明文不出现在派发结果、安全日志或投影输出。批准幂等短路要求 nonce 可用，因此对象丢失时允许重新批准恢复。批准上下文投影对新批准报告 `nonce` 的 `approval` 来源，对旧批准报告 `none` 且 `incomplete`。可选 JSON 字段无迁移，schema 仍为 22；不引入独立 nonce 台账、`nonce_reused` 新语义、设备挑战或 policy_version（后者由 E1-d-29 补齐，见第 48 项），不改变能力门、账户授权或派发顺序。
47. MCP 激活与调用启用门：`kind` 缺省为 `skill`，MCP 必须显式 `mcp_server`，同一标识不带 kind 按 Skill 判为未登记；public MCP 可启用/停用/列示，private MCP 与 private Skill `forbidden`，摘要不符 `payload_digest_mismatch`，CAS 冲突 `revision_conflict`，重复请求幂等。`callPublicMcp` 在工具白名单之后、端口查找之前要求 active 且版本/摘要匹配，未启用/停用/漂移均为 `precondition_failed` 且端口调用为 0；启用只门控宿主注入的只读替身，不启动进程、不建传输、不读取内容。schema 由 v22 升至 v23（重建 `resource_activations` 的 kind CHECK 并保留既有行）；页面按 MCP/Skills 分组且不含摘要、命令、origin、来源或内容。
48. 内嵌批准策略版本绑定：social/课程批准签发时写入 host 常量 `EMBEDDED_APPROVAL_POLICY_VERSION`；派发前在批准人检查之后、期限/nonce 之前比较，缺少字段返回 `stale_approval`，版本不同返回 `approval_invalidated`，两者均连接器 0 次、派发 0 行且计划保持 `approved`。策略漂移或旧批准可在原记录上重新批准（`revision + 1`，策略恢复当前，签发新 nonce），随后派发/提交恰好一次。批准上下文投影的 `policy_consent` 同时要求同意版本与策略版本存在且匹配：缺失报告 `source: "none"`/`incomplete`，漂移报告 `source: "approval"`/`drifted`。可选 JSON 字段无迁移，schema 仍为 23；常量不来自外部内容，不改变能力门、真实账户授权、检查顺序或邮件批准语义。
49. 统一目标前置检查：四类台账按 `ledger + record_id` 返回九项固定顺序检查（计划状态、时间窗、账户存在/active/服务族/主体/同意、批准绑定、是否已派发），状态仅为 `pass`/`fail`/`not_applicable`，`blockers` 只含 `fail` 且保持该顺序，`verdict` 为 `ready` 当且仅当无阻塞项。计划非 `approved`、时间窗不可解析/未到/已过、账户缺失或暂停、服务族不符、主体或同意漂移、批准非 `bound` 均失败关闭；课程无自身时间窗、无内嵌批准时相应项为 `not_applicable`，不猜测补齐。存在回执或派发记录时 `dispatch_not_started` 失败，但结果不含“可重试”暗示。入口要求解锁与允许的读取 actor，未知台账/非法标识 `invalid_request`、目标缺失 `precondition_failed`；单次只读、无写入、连接器调用为 0，输出不含正文、收件人、摘要、subject、nonce、目标对象或文件内容。不新增表或迁移，schema 仍为 23；不覆盖能力门/远端可达性/账户健康/手机路由，派发侧仍锁内重跑既有检查。
50. 类型化最终预览：四类台账按 `ledger + record_id` 返回同一行动卡，内容按动作族判别（邮件目标/公开范围/最终载荷/附件元数据/时间窗/前置条件、social 平台/目标/载荷、上传作业与文件快照、提交/重交模式与基线）；`plan_digest` 为批准绑定摘要，`expires_at` 为计划或内嵌批准期限而非远端截止；`approval` 复用 §8.18，`execution` 报告计划/派发/核验/通知且 `dispatch_started` 不暗示重试。邮件载荷摘要不一致 `payload_digest_mismatch`；课程多文件上传按 `unknown` > `intent_recorded` > `failed` > `succeeded` 聚合；课程通知为 `not_applicable`。工作台入口要求解锁与本机 actor，未解锁/其他本机 actor/已配对设备分别 `unauthenticated`/`actor_mismatch`/`forbidden`，非法标识 `invalid_request`、目标缺失 `precondition_failed`、额外字段拒绝；单次只读、无写入、连接器调用为 0，输出不含 nonce、账户 subject、载荷/摘要对象 id 或附件字节。不覆盖派发侧采用、远端可达性与账户健康，不新增表或迁移，schema 仍为 23；手机入口由 E1-d-32 提供（第 51 项）。
51. 手机只读行动卡：`GET /mobile/ledger/{ledger}/{link_ref}/preview` 要求有效的已配对会话并按会话 `device_id` 构造 `paired_device` actor；先用 §8.16 的深链解析把安全引用映射到真实记录，再返回与工作台同形的 `FinalPreview`。无会话 401、未知台账 400、跨台账或引用不存在 409、坏路径/段数不符 404。路径层不携带记录 id，`preview` 后缀与两段式深链路由分开匹配。响应可含正文、收件人、social 目标与课程文件元数据（手机解锁后本就可查看完整预览），但不含 nonce、账户 subject、载荷/摘要对象 id 或附件字节。路由只读：不批准、不消费 nonce、不写派发意图或通知、不重发，三类连接器调用均为 0；批准与派发仍走既有挑战/批准/派发路由。E1-d-32 本身不新增表或迁移；课程台账入口由 E1-d-33 补齐（第 52 项）。
52. 课程台账安全引用：`CourseUploadPlan` / `CourseSubmissionPlan` 的新计划生成不透明 `safe_ref`，schema v24 为两张表补可空列与部分唯一索引，不新增表、不回填旧行。`GET /mobile/ledger/course_upload|course_submission/{safe_ref}/preview` 经 §8.16 解析到课程计划并返回 §8.27 同形 `FinalPreview`；旧行缺引用为 409，不按 `plan_id` 代查。摘要 `action_type` 为 `course.upload`/`course.submit`/`course.resubmit`，上传聚合多文件派发状态，`notification` 恒为 `not_applicable`，`needs_attention` 只取 unknown/failed/intent_recorded。摘要不含文件名/文件摘要/远端文件或提交 id/基线/批准/nonce；路由不批准、不消费 nonce、不写派发/回执/通知、不重发，三类连接器调用为 0。旧库升级后两列可空、部分唯一索引存在、旧行 NULL 仍可读、重复非空引用被 UNIQUE 拒绝；回退需先恢复 v23 副本。
53. social 设备批准接缝：schema v25 重建 `approval_challenges` 以移除 `action_plans` 外键并补 `subject_kind`（`email_action`/`social_react`），旧行统一记为 `email_action`；挑战摘要 v2 计入主体类型，邮件挑战交给 social 批准返回 `challenge_invalidated`。挑战仅由已配对 active 设备请求，同一计划/revision 复用未过期挑战，其他 issued 挑战失效；revision 漂移在验签前 `revision_conflict`，摘要/账户主体漂移 `challenge_invalidated`，已消费按 assertion 区分 `assertion_replayed`/`challenge_consumed`，跨设备或他人已批准 `actor_mismatch`，过期 `challenge_expired`。批准在同一事务消费挑战并签发 `paired_device` 批准（绑定 nonce、同意版本、期限），派发必须另发请求并重核批准人/消费/期限后再进 social 锁内复查；失败均连接器 0 次、派发 0 行，计划保持原状态。预览不含 nonce、账户主体引用或附件字节。手机 HTTP 路由/页面由第 55 项补齐；课程设备批准与真实认证器验收尚未实现；回退需先恢复 v24 副本。
54. 课程提交设备批准接缝：schema v26 再次重建 `approval_challenges`，`subject_kind` CHECK 扩为 `email_action`/`social_react`/`course_submission`，旧行保留原主体，不按 `plan_id` 猜测课程计划。挑战绑定计划 revision、`plan_digest`、账户主体、nonce 与文件列表快照，`expires_at` 取挑战 TTL；邮件/社交挑战交给课程批准返回 `challenge_invalidated`。批准经 `CourseSubmissionDeviceApprovalPort.approveInTransaction` 与本地批准共用同一事务写入路径（revision/状态、有效批准短路、文件当前性、可上传断言、摘要自洽、账户存在、内嵌批准字段），派发经 `dispatch` 别名复用既有账户锁、能力门、远端读取、基线与摘要比较、`dispatchReadiness` 与 intent-before-call 顺序。本机批准后设备批准/派发 `revision_conflict`，摘要或账户主体漂移 `challenge_invalidated`，同意版本漂移在派发事务内 `consent_missing`，已消费按 assertion 区分 `assertion_replayed`/`challenge_consumed`，其他设备挑战或本地已批准 `actor_mismatch`；失败均连接器 0 次、派发 0 行。预览含文件元数据但不含路径、nonce、账户主体引用或字节。手机 HTTP 路由/页面由第 55 项补齐；课程上传设备批准（需宿主本地文件路径，Canvas 清单只声明 `course.read`）与真实认证器验收尚未实现；回退需先恢复 v25 副本。
55. social/课程提交手机批准页面与路由：`/mobile/social/plans/{plan_id}` 与 `/mobile/course-submission/plans/{plan_id}` 各提供 JSON 预览、私密页、挑战、批准与独立派发五个端点，均要求已配对会话，不安全的 POST 另要求同源 Origin 与 CSRF。路径按台账前缀隔离，空 id、含斜杠或非法百分号编码 404，未知台账 400，跨台账 409；服务端始终用 URL 中的计划 id 覆盖请求体，客户端不能把课程计划改派到 social 或反之。页面 meta 只含 CSRF、计划路径、计划 id/revision 与 `pi-dispatch-ready`，不内联脚本，也不含 nonce、账户主体引用、课程本地路径或附件字节，CSP 维持 `script-src 'self'`；批准后 revision 前进一格，页面以 `pi-dispatch-ready=1` 表示有可用批准而非已派发。批准只签发计划批准，派发必须另发请求并携带 `expected_revision`；未批准、已消费、revision 漂移、计划内容漂移分别映射 409（`precondition_failed`/`approval_consumed`/`revision_conflict`/`stale_approval` 等），漂移重放不得落到 500。批准前连接器调用为 0，批准后未派发仍为 0，派发恰好一次；失败与重放连接器调用与派发行均为 0。台账关注页“打开详情”经 `/mobile/ledger/{ledger}/{safe_ref}/page` 解析到同一预览，课程上传返回 `precondition_failed`。待处理列表仍只聚合邮件台账，social/课程合并、真实手机/认证器验收与课程上传设备批准尚未完成。不新增表或迁移，schema 仍为 26。【2026-11-16 修正】批准事务在验签与写入前还要求 URL 计划 id 与挑战计划一致，错配返回 409/`precondition_failed`，挑战、批准与计划快照均不变（AUDIT-15）。
56. 手机台账通知重试入口：`POST /mobile/ledger/notification/retry` 要求已配对会话，不安全 POST 另要求同源 Origin 与 CSRF；body 仅为 `{ ledger, record_id }`，客户端不能提供 `delivery_id`、通道、收件人或载荷。服务端按记录归属校验台账（跨台账 409），再取该记录最新 `action` 来源 Delivery 并由服务端决定投递对象；课程台账返回 `unsupported/no_notification_retry`，无 Delivery 返回 `unsupported/no_delivery`，未知台账或非法标识 400。重试复用既有 Delivery 状态机：`delivered` 幂等、`abandoned`/过期 `delivery_expired`（410）、`delivering` `precondition_failed`，其余只重送同一 Delivery 并 `attempts + 1`；不调用邮件 `send` 或 social `react`，不重新执行原动作。结果只含 `outcome`、台账、真实记录 id、通知/投递状态、次数、可选 `next_retry_at` 与 `reexecuted: false`，不含 Delivery/来源/模板 id、收件人、正文或载荷。关注页仅在 `retry_notification` 可用时显示按钮，`delivery_expired` 提示重新加载而不自动重试；本机重试 actor 门不变，另加已配对设备入口。不新增表或迁移，schema 仍为 26。
57. 手机草稿修订与旧绑定失效：`GET /mobile/drafts/{draft_id}`、`GET /mobile/drafts/{draft_id}/page` 与 `POST /mobile/drafts/revise` 要求已配对会话，不安全 POST 另要求同源 Origin 与 CSRF；本机 actor 直接调用服务为 `forbidden`。修订输入严格为 `{ draft_id, expected_revision, subject, body }`，只替换主题与正文，收件人/抄送/密送、线程目标、可见范围与附件字节从当前修订继承；revision CAS 冲突 409，账户主体或同意版本漂移 `account_subject_mismatch`/`consent_missing`。新 revision 写入后在**同一事务**把所有绑定该草稿计划的 `issued` 批准与开放挑战失效，并记 `draft.bindings_invalidated`；计划不删除、不改写绑定。计划预览的 `draft` 只报告 `current`/`stale`/`missing` 与 plan/current revision，不返回载荷摘要；`stale`/`missing` 时页面禁用批准/执行并提示“内容已变化”，请求新挑战、旧挑战批准或 WebAuthn 批准均为 `payload_digest_mismatch`，绕过时派发前置仍以草稿摘要失败关闭。修订结果只含草稿 id、新 revision、绑定计划数与失效计数，`dispatch_calls: 0`、`remote_effects: "none"`；日志不含主题、正文、收件人或附件名。不新增表或迁移，schema 仍为 26。
58. 手机脚本完整性：`GET /mobile/app.js` 返回由脚本文本计算的 `sha256-…` ETag 与 `Cache-Control: no-cache`；`If-None-Match` 的强/弱标签、逗号列表与 `*` 按弱比较命中 304 且无正文，不命中返回完整脚本。所有手机页面只引用该同源脚本并写入与返回字节一致的 `integrity`，不含内联脚本、第二处 `<script>` 或外部来源；页面与 JSON 仍 `no-store`，CSP 维持 `script-src 'self'`。摘要与 ETag 不来自配置、不含账户数据，改脚本即改摘要；不引入 service worker、版本化 URL、长缓存或降级来源。无表/迁移变化，schema 仍为 26。
59. 待处理列表跨台账合并：`GET /mobile/pending` 与手机首页同时投影邮件、social 与课程提交计划，每项以 `ledger` 判别，`plan_id` 按台账命名空间解释；`expires_at` 可选，课程提交缺失时不伪造期限。social/课程 `prepared` 为 `approval`，`approved` 无派发且批准可用为 `dispatch`，批准已消费但无派发记录为 `verification` 并要求关注，`dispatching`/`intent_recorded` 为 `in_flight`，`unknown` 为 `verification`，成功/失败/取消/过期/丢弃隐藏；批准人设备不符时只读显示 `dispatch` 且 `effect` 为 `none`。开放挑战只在仍绑定当前 revision/摘要且未过期时给出；未装配对应服务端点时不聚合。首页按台账生成邮件/social/课程提交详情链接，无期限显示“无独立期限”。列表与页面不含正文、收件人、social 目标对象 id、课程作业/文件/摘要或本地路径，连接器调用为 0。课程上传仍不聚合（需宿主本地文件路径，Canvas 清单只声明 `course.read`）。不新增表或迁移，schema 仍为 26。
60. 草稿绑定已确认事务与计划继承：schema v27 为 `email_drafts` 补可空 `commitment_id`/`commitment_revision`，触发器和应用层都要求成对出现；旧行保持 NULL 且不回填。只有 `confirmed`/`active`/`waiting` 事务可被绑定，候选、已结束、revision 漂移均 `precondition_failed` 且零草稿/零对象写入；绑定不可通过 `revise`/`reviseFromDevice` 修改。由绑定草稿生成的计划复制两字段并追加 `commitment_unchanged` 前置条件；事务漂移后批准与派发在批准签发/意图写入/批准消费/连接器调用之前失败，批准保持 `issued`、计划保持 `approved`，无自动重发或换通道。同一 `operation_id` 换绑返回 `request_id_conflict`；只读预览不复核事务。绑定不是批准、披露或外部写授权，外部文本仍只形成候选。回退需先恢复 v26 副本。
61. 手机端事务候选与草稿补绑：`GET /mobile/commitments` 与 `POST /mobile/drafts/bind` 要求已配对会话，POST 另要求同源 Origin 与 CSRF；只返回 `confirmed`/`active`/`waiting` 候选（`due_at` 升序、缺失最后、再按 id），标题只走设备通道。补绑仅允许未绑定且任何修订都没有计划的草稿，已绑定/已有计划/事务缺失/标识不符/revision 漂移/非可绑定状态均 `precondition_failed`，草稿 revision CAS 不符 `revision_conflict`，额外字段与缺失 `expected_commitment_revision` 按 `invalid_request` 拒绝。绑定只写来源引用：不改 revision、不建计划/批准/挑战、连接器 0 次，记 `draft.commitment_bound` 且日志不含标题/正文/事务 id；不可解绑或改绑。预览以 `commitment.link_state`（`current`/`changed`/`missing`）只读报告，不静默升级；`changed`/`missing` 时页面提示修订/计划/批准/派发均失败关闭。页面只在 `can_bind_commitment` 时读取候选，避免无关标题读取。不覆盖自动起草、解绑/改绑、真实来源连接器、`message.send` 与失败/死信投影；不新增表或迁移，schema 仍为 27。
62. 入站失败有界处理与死信投影：schema v28 新增 `observation_failures`（主键与回执同形的 `(connector_id, scope_kind, scope_id, event_id)`，`state` 仅 `retrying`/`dead_letter`，死信时间与状态一致性 CHECK，索引按 `state + last_failed_at`），不新增其他表、不回填旧行。确定性冲突（`event_id_conflict`/`object_version_conflict`/`revision_conflict`/`invalid_request`/`payload_too_large`/`forbidden`/`precondition_failed`）首次失败即死信；其余按 `deadLetterAfterAttempts`（默认 3、硬上限 10，越界构造期 `invalid_request`）累计，CAS 更新。死信后续批次计 `skipped_dead_letter` 并继续、不停止本批，游标得以推进且不删除失败行；重试成功后在受理提交之后删除失败行；台账写满时 `failure_record` 省略、原始错误码与游标不推进不变，日志只记 `observation.failure_record_failed` 与稳定 `code`/`count`。`listFailures` 只读、`limit` 1–200、排序死信优先再按 `last_failed_at` 降序，结果不含正文/标题/收件人；ack 丢失重投仍 `duplicate` 且不覆盖已更新内容，重启后游标清空但失败行与死信状态保留、尝试数继续累计。失败台账不创建业务台账、不调用连接器、不引入自动重试调度；回退需先恢复 v27 副本。
63. 入站失败工作台投影与单条死信恢复：`InboundFailureProjection` 返回 `configured`、整表 `total`/`dead_letter`/`retrying`、本次 `limit` 与有界列表，不含正文/标题/收件人/对象内容；`limit` 1–200，非法值 `invalid_request`。恢复输入严格为完整事件键 `{ connector_id, scope_kind, scope_id, event_id }`，额外字段或非法范围 `invalid_request`；在单个事务内要求记录存在且 `state="dead_letter"`，否则 `precondition_failed` 且零写入。成功只删除该失败行并记 `observation.failure_recovered`（只含原尝试次数），返回 `previous_state`/`previous_attempts`、`retry="next_poll"`、`connector_calls=0`、`remote_effects="none"`；下一次轮询按原事件身份重新处理，尝试次数从 0 累计，不立即受理、不重放正文、不重发、不调用连接器。投影与恢复均要求已解锁本机工作台 actor，锁定为 `unauthenticated`、其他本机 actor 为 `actor_mismatch`；未装配失败服务时投影 `configured=false`、页面显示未装配、恢复 `precondition_failed`。不新增表或迁移，schema 仍为 28；不覆盖自动重试调度、真实轮询适配器、失败通知与 `message.send`（按来源的有界批量恢复见第 67 项）。【2026-11-16 修正】恢复不再删除失败行：改为 `retrying` 并保留 `attempts`、错误与时间证据，仅清空 `dead_lettered_at`；事务提交后复位该来源全部已装配 binding 的内存游标，下一次轮询从起点重读，只有事件再次受理成功才删除失败行；尝试次数继续累计，不重置预算。未装配同 `source_kind` 且事件类型匹配的 binding，或同来源在途/受理未收尾时，恢复为 `precondition_failed` 且零写入（AUDIT-25）。
64. 入站死信低敏通知投影：`InboundFailureTemplateArgs` 固定为 `{ failure_state: "dead_letter", dead_letter_count >= 1, needs_attention: true }`，严格三字段，不含事件身份/来源/对象/错误详情/正文。死信行提交后由 `queueInboundFailureNotification` 在独立事务中写一条 `source_kind="system"`、`source_revision=1`、模板 `inbound_failure` 的本地 Delivery/outbox；`source_id` 由完整失败事件键逐段编码，仅用于去重。存在任一历史 Delivery 即不再排队，因此跳过死信、重启与恢复后再次死信均不重复提醒。提醒写入失败只记 `observation.failure_notify_failed` 与稳定错误码，不回滚死信行、不改变原始错误/摘要/游标。飞书模拟卡片只含死信状态、总数与关注标记，深链固定 `pi-workbench://inbound-failures`，仅允许打开私密工作台；relay 不重放事件、不调用连接器、不新增批准。无迁移，schema 仍为 28；不覆盖自动重试调度、真实轮询适配器、真实飞书与 `message.send`（通知预算/静默时段由第 66 项补齐，按来源的批量恢复见第 67 项）。
65. 可重试端口错误的自动重试调度：`SourcePollSchedule.retry_backoff_ms` 为可选整数，范围 1000..`poll_interval_ms`（含），越界、非整数或非有限值在构造期 `invalid_request`；缺省时不提前重试，行为与 E1-g-2 一致。只有 `deadline_exceeded`、`connector_unavailable`、`connector_response_invalid`、`internal_error` 进入退避，第 n 次连续错误等待 `min(poll_interval_ms, retry_backoff_ms × 2^(n-1))`，最多 3 次，第 4 次起回到完整间隔；任一 `status="polled"`（含批内 `stop_reason="failed"`）清空计数，跳过与 `forbidden` 不加速，`forbidden` 同时清除下一轮时间。错误结果仅在提前重试时附带 `{ attempt, delay_ms, next_retry_at }`，其余字段不变。事件级失败、死信与 `capacity_exceeded` 不进入该退避：批次失败与确定性失败仍等完整间隔，容量达到上限时整轮记 `backpressure`。计数仅进程内按 `binding_id` 隔离，重启回到完整间隔并由持久回执去重；重试只再次调用同一只读轮询器，不重放正文、不换来源/通道、不发通知、不建业务台账、不调模型，摘要与日志不含正文。无表/迁移变化，schema 仍为 28；不覆盖跨重启计数、事件级重试、真实轮询适配器、真实飞书与 `message.send`（通知预算/静默时段由第 66 项补齐，按来源的批量恢复见第 67 项）。
66. 死信提醒的静默时段与每日预算：`ObservationPollingService` 构造期接受可选 `notificationPolicy`，含 `quiet_hours`（`start_minute`/`end_minute` 0–1439、IANA `time_zone`）与 `daily_budget`（1–100 整数），越界/非整数/非法时区为 `invalid_request`，缺省行为与切片 3 一致。静默从当前时刻逐分钟前扫到第一个非静默分钟（跨午夜/DST 由 `isQuietHours` 判定，最多 26 小时）；预算在静默结束时间之上按 UTC 自然日查询同模板已安排条数，满额就推进到次日零点重查，最多 30 天，仍无空位则按最后检查日排队而不丢弃；静默与预算同时命中取更晚者。计数只读：`delivered` 按 `updated_at`、其他状态按 `COALESCE(next_retry_at, created_at)`，已顺延提醒占用目标日预算。命中时 Delivery 写 `state="retry_wait"`/`next_retry_at=deliver_after`/`attempts=0`，outbox 保持 `pending`，`expires_at = max(now, deliver_after) + ttl`，并记 `notification.deferred`；既有 relay 到期前 `skipped`、到期后投递，不需要 timer。每个事件键仍最多一条提醒，顺延不产生第二条也不标记跳过；提醒写入失败仍只记 `observation.failure_notify_failed`，不回滚死信行、不改变错误/摘要/游标。不重放事件、不调用连接器、不创建业务台账或批准。无表/迁移变化，schema 仍为 28；不覆盖真实轮询适配器、渠道侧预算/静默、真实飞书与 `message.send`（按来源的批量恢复见第 67 项）。
67. 按来源的有界批量死信恢复：新增 `ObservationFailureSourceRef`（`connector_id`/`scope_kind`/`scope_id`/`limit`）与 `InboundFailureBulkRecoveryResult`，严格 schema 拒绝 `event_id`、`binding_id`、前缀、通配符等额外字段，`limit` 必须为 1–50 的整数（硬上限 `INBOUND_FAILURE_BULK_RECOVERY_LIMIT=50`），否则 `invalid_request` 且零写入。存储层用单条 SQL 在来源范围完全相等且 `state="dead_letter"` 的行中按 `dead_lettered_at`、`event_id` 升序取至多 `limit` 行删除，返回实际删除数；同一事务内按来源统计剩余死信。`retrying` 记录与其它来源不受影响，重复调用继续删除下一批；空来源幂等返回 `recovered=0`、`source_drained=true`，不写行、不记恢复日志。结果只统计本来源：`remaining_dead_letter` 与 `source_drained` 不代表整表；整表投影仍走第 63 项。工作台入口要求已解锁本机 actor（锁定 `unauthenticated`、其他本机 actor `actor_mismatch`），未装配失败服务时 `precondition_failed`；端口只接受本机工作台 actor（其它 surface `forbidden`）。页面保持只读，不新增表单或脚本。恢复只删除本地失败行：下一次轮询按原事件身份重新处理、尝试次数从 0 累计，确定性冲突未修复会再次死信；不立即受理、不重放正文、不重发、不调用连接器、不新增提醒或 Delivery，outbox 与既有 Delivery 不变。命令 `recoverInboundFailures`；仅删除数大于 0 时记 `observation.failures_recovered`（只含 `count`）。无表/迁移变化，schema 仍为 28；不覆盖真实轮询适配器、渠道侧预算/静默、真实飞书与 `message.send`。【2026-11-16 修正】批量恢复不再删除死信：在来源范围与 1–50 条上限内选择最旧死信并逐条 CAS 改为 `retrying`，保留全部证据；只读选择接口同样校验 1–50 整数。事务提交后复位同来源全部已装配 binding 的游标，由下一次轮询从起点重读并用持久回执去重；未装配或在途时整体失败关闭且零写入（AUDIT-25）。
68. fake 双向消息的 `message.send` 闭环：schema v29 新增 `message_send_plans`（`safe_ref`/`operation_id` 唯一、`payload_ref_json`、`payload_digest`、`approval_json`、容量 500）与 `message_send_dispatches`（`plan_id` 唯一、`dispatching`/`succeeded`/`failed`/`unknown`、执行码/核验/远端消息 id），不新增其他表、不回填旧行。正文只写 `message_payload` 私密对象（canonical JSON），计划/派发只存引用与摘要；正文不进入计划、派发、安全状态或日志。`prepare` 绑定账户主体、平台 `fake-message`、目标会话 id/版本、可见范围 `private`、正文摘要与规范版本 `message.send.v1`；正文 1..4,000,000 字符，会话标识不含空白/控制字符；账户不存在/不可用、空正文或异平台在写入前拒绝。`preview` 只读复核载荷对象摘要与计划字段后返回正文和目标快照，不批准、不写派发、不消费 nonce、不调用连接器。`approve` 绑定计划 revision、`payload_digest`、批准人、账户主体、同意版本、`policy_version`、一次性 nonce 与期限；他人 actor 为 `actor_mismatch`，旧批准缺 nonce 为 `stale_approval`，可重新批准签发新 nonce；载荷对象替换/摘要漂移为 `payload_digest_mismatch`。`dispatch` 在 host 账户锁内重跑批准绑定、期限、账户可用性与载荷检查，先写 `dispatching` 意图并消费批准，提交成功后才在超时内调用连接器一次；未声明 `message.send` 能力 `forbidden`、账户暂停 `account_paused`、重复派发 `action_already_dispatched`，均零重发/零换通道。接受后查询一次核对会话 id/版本与正文 SHA-256，一致为 `succeeded/verified`，不一致保留 `mismatch`；超时、抛错或非法响应为 `unknown/inconclusive`，只允许 `reconcile` 只读查询，崩溃遗留 `dispatching` 先落 `unknown` 再查询，`not_found`/失败/不支持查询保持未核验。连接器按 `operation_id` 去重存储远端消息但重复调用仍计一次发送；计划、批准、派发与 nonce 持久化，重启后同一计划仍只能派发一次。命令 `prepareMessageSendPlan`/`approveMessageSendPlan`/`dispatchMessageSend`/`reconcileMessageSend`/`previewMessageSendPlan`/`getMessageSendStatus`/`getMessageSendPlan`/`listMessageSendPlans`/`connectSyntheticMessageAccount`；日志只含计划/派发标识、状态与稳定码。与低敏提醒的 NotificationChannel/Delivery 完全分离，不创建 outbox/Delivery；不覆盖结果通知、手机路由/页面、台账维护/深链/批准上下文/目标前置检查/最终预览接入、`message.reply`、附件、真实消息平台、入站→出站自动化与 fake 入站源。回退需先恢复 v28 副本。【2026-11-16 修正】核验必须匹配已知远端消息 id：同会话同版本同正文但 id 不同仍为 mismatch，不能覆盖原回执；无已知 id 的 unknown 仅按 operation 只读恢复，不重发（AUDIT-14）。

69. 消息结果通知、跨台账维护与只读深链：`action_result` 新增 `ledger="message_send"`，`safe_args` 恰好五字段（台账、安全引用、执行/核验状态、关注标记），不含正文、目标会话 id/版本或远端消息 id。成功/失败/unknown 结果、unknown 崩溃恢复与核对结果都只在结果同一事务排队 Delivery/outbox；同一计划同一 revision 只一条，更晚 revision 设置 `supersedes_delivery_id`。`getStatus.notification` 聚合最新 Delivery；维护视图新增 `message_send` 条目（`unknown_result`/`failed_result`/`intent_unsettled`/核验类/`notification_failed`，只给 `reconcile` 与 `retry_notification`）；深链 `pi-workbench://ledger/message_send/{safe_ref}` 与手机只读详情页只展示安全摘要。核对路由只调用一次 `query`，未装配消息中心返回 `unsupported/message_reconciler_unavailable`；已配对设备通知重试按记录归属取最新 Delivery，只重送低敏通知（`reexecuted=false`、消息连接器 0 次）。批准上下文、统一最终预览与目标前置检查对消息明确返回 `precondition_failed`，手机端不提供消息批准/派发。无表/迁移变化，schema 仍为 29；不覆盖 `message.reply`、附件与真实消息平台（GATE-09）；fake 入站消息源由第 71 项补齐。

70. 手机端消息批准、WebAuthn 派发与待处理投影：schema v30 重建 `approval_challenges`，`subject_kind` CHECK 扩为 `email_action`/`social_react`/`course_submission`/`message_send`，旧行原样保留原主体，不回填挑战、不新增表/字段。`/mobile/message/plans/{plan_id}`、`/page`、`/challenge`、`/approve`、`/dispatch` 五个端点均要求已配对 active 会话，不安全的 POST 另要求同源 Origin 与 CSRF；服务端始终用 URL 计划 id 覆盖请求体。挑战绑定设备、计划 revision、账户主体、载荷摘要、nonce 与期限，同设备同计划同 revision 的未过期绑定挑战复用，其他 `issued` 挑战失效；`subject_kind` 不符 `challenge_invalidated`，revision 漂移 `revision_conflict`，摘要/账户主体/nonce 漂移 `challenge_invalidated`，载荷内容改变先以 `payload_digest_mismatch` 失败，已消费按 assertion 区分 `assertion_replayed`/`challenge_consumed`，跨设备或他人批准 `actor_mismatch`，过期 `challenge_expired`/`action_expired`。批准在同一事务消费挑战并签发 `paired_device` 批准（绑定批准人、账户主体、同意版本、策略版本、nonce、期限与 revision），只签发不派发；派发必须另发请求并携带 `expected_revision`，在只读事务重查后交给消息台账在账户锁内重跑全部检查，连接器至多一次，失败与重放均连接器 0 次、派发 0 行。预览页 `data-page="message-plan"`，meta 只含 CSRF、计划路径、计划 id/revision 与 `pi-dispatch-ready`，`=1` 表示有可用批准而非已派发，脚本不自动发送、不提供退回；已解锁配对会话内可显示最终正文与目标会话，但不含 nonce、账户主体引用、载荷/摘要对象 id 或附件字节。待处理列表与首页聚合消息计划（`approval`/`dispatch`/`verification`/`in_flight`，成功/失败/取消/过期隐藏，他人批准只读 `effect="none"`），深链 `message_send` 页面解析到同一计划页；台账列表与深链摘要仍不含正文/目标。真实手机/认证器验收、`message.reply`、附件与真实消息平台（GATE-09）未完成；fake 入站消息源由第 71 项补齐；回退需先恢复 v29 副本。【2026-11-16 修正】路由把 URL 计划 id 作为独立参数传入批准事务，与挑战计划不一致时 409 且不消费挑战；认证材料刷新后必须重新证明账户主体，未通过则写认证门拒绝派发（AUDIT-15/23）。

71. 合成入站消息源与观察受理：新增 `FakeMessageInboundSource` 与 manifest（`fake-message-inbound`、service `message`、capability 仅 `message.read`、`receipt_query=false`），无表/迁移，schema 仍 30。宿主用 `fakeMessageInboundBinding({binding_id, scope_id})` 固定 `source_kind=message`、`scope_kind=account` 与 `message.received` 白名单；信封不能自报连接器、账户或事件类型，未声明 `message.read` 在构造期拒绝。合成源只保存内存种子与 `push`，重复 `message_id`、同会话非递增 `conversation_revision` 或畸形字段按 `invalid_request` 拒绝且不追加；`poll` 限制 `max_items` 1–50 与十进制游标，始终返回 `next_cursor`（空页保留当前游标，无游标为 `"0"`），避免整源重扫，重启后由持久回执去重。受理复用 E1-e：一个会话一个收集项，新版本复用同一项并推进 revision/`content_revision`、状态回 `received`，记 `inbox.updated`；同事件同摘要重投 `duplicate=true`，同键异正文 `event_id_conflict` 立即死信并在后续批次跳过，旧版本/同版本异正文按既有冲突码失败关闭。正文只落私密对象；不创建 Commitment/Approval/ActionPlan/Outbox/Delivery，不创建 `message_send_plans`/`dispatches`，不调用发送/查询连接器；日志与摘要只含计数、稳定码与事件标识，不含正文、会话或对象标识。演示 `npm run e1:message` 使用临时私有库并只打印计数/状态。不覆盖 `message.reply`、附件、入站→出站自动化、真实消息平台（GATE-09）与真实手机/认证器验收；回退移除合成源、演示入口与测试即回到切片 3，数据无需迁移。

72. 个人事实与偏好的工作台入口：`WorkbenchContextSummary` 增加 `generation`、`allowed_purposes` 与 `sources`（`source_id`/`source_kind`/`source_trust`/`observed_at`/可选 `object_revision`），不复制账户主体、连接器或 Inbox 标识。新增严格 `workbenchFactActionInputSchema`（CSRF、`correct`/`stop_use`/`forget`、`fact_id`、`expected_revision`、可选 `expected_generation`/`value`；纠正必须有值，非纠正拒绝值）与 `submitFactAction`：先校验已解锁会话/actor/常量时间 CSRF；纠正委托 `FactService.correct`（revision+generation CAS、新值、显式确认、追加 `user_confirmed`、删旧值对象与搜索索引），停止使用委托 `ForgetService.forget(mode="stop_use")`（先 tombstone 再抑制、保留值、`deleted_local=false`、`residues=[]`），遗忘委托 `delete_local`（额外删值，`residues=["storage_journal"]`）。旧 generation/旧来源版本候选与已抑制事实返回 `revision_conflict`；`propose` 始终只产 `candidate`+`inferred`，不自动确认。页面 Context 展示来源/允许用途，仅候选/已确认渲染指向 `/workbench/facts` 的纠正/停止使用/遗忘固定表单；锁定页无令牌/原文，页面无脚本/外部资源。不创建 Approval/ActionPlan/Outbox/Delivery，不调用连接器/模型/通知；日志不含原文、来源标识或令牌。无表/迁移，schema 仍 30；不覆盖真实 HTTP 宿主路由/限流、真实设备/passkey 验收、远端删除/撤销账户与索引自动重建。演示 `npm run e1:facts` 临时私有库、只打印安全摘要。回退移除工作台事实动作、页面表单与演示入口即回到本切片前。

73. private Skill 快照与出口边界：新增 `contracts/privateSkill.ts`、`domain/privateSkill.ts`、`ports/privateSkill.ts` 与 `application/privateSkillBoundary.ts`。快照严格限定 `resource_id`/`version`/`content_digest`/`purpose`/`egress`/`files`/`max_content_bytes`，拒绝额外字段；出口四字段恒为 `local_only`/`local_only`/`none`/`none`，用途 1–500 字符且无控制字符，文件路径复用相对 POSIX 资源路径规则并拒绝绝对路径与 `..`，单份快照 1–200 个文件、单文件 1–8 MiB、声明总量 ≤64 MiB，快照列表 ≤64。`privateSkillSnapshotDigest` 绑定用途、出口、内容上限与 `[path, byte_length, sha256]` 清单，宿主登记时必须用同一函数计算，服务构造期复核并把重复登记或摘要脱钩判为 `invalid_request`。`describe` 只返回固定 `loader="empty"`/`secret_import="none"`/`desktop_discovery="none"`、快照数与逐项 `file_count`/`total_bytes`，不返回路径、用途正文或内容。`verify` 先比调用方声明的用途，不符返回 `purpose_mismatch` 且来源读取 0 次；未登记快照 `precondition_failed`、未装配来源 `connector_unavailable`；同一快照同时只允许一次核验，超时（默认 10 s，可配置 100 ms–120 s）只请求取消并保持名额到来源真正结算，迟到结果不再受理。文件核验固定顺序为重复→缺失→长度→摘要→累计超限→多余文件，只返回稳定拒绝原因；成功只返回文件数与总字节。`requestLoad` 恒 `forbidden`，不查来源、不读取字节、不改 ResourceLoader。内容不进入结果、日志或投影，模型/连接器/外部效果均为 0；无表/迁移，schema 仍为 30。不覆盖真实目录读取、桌面 Skill 导入、真实模型加载、脚本执行与出口策略运行时校验。

74. private Skill 边界的工作台入口：`WorkbenchService` 新增可选 `privateSkills` 服务与 `getPrivateSkillBoundary`/`getPrivateSkillBoundaryPage`/`verifyPrivateSkillSnapshot`。未装配时返回固定空视图（`configured=false`、`snapshot_count=0`、`loader="empty"`）且校验为 `precondition_failed`，不伪造快照也不退化成“空通过”。已装配时视图只含 `resource_id`/`version`/`file_count`/`total_bytes`/`purpose_pinned`/`egress="local_only"` 与固定 `loader`/`secret_import`/`desktop_discovery`，不返回路径、用途正文、依赖或内容；页面无脚本、表单或外部资源，不提供加载入口，锁定时不含快照标识或计数。所有入口要求已解锁本机 actor，锁定 `unauthenticated`、其他本机 actor `actor_mismatch`；校验委托同一 `PrivateSkillBoundaryService`，用途不符零读取、文件漂移返回稳定拒绝原因，结果与日志不含路径、用途正文或文件内容。无表/迁移，schema 仍为 30；不覆盖真实目录读取、桌面 Skill 导入、真实模型加载、脚本执行与运行时出口策略校验。

75. private Skill 快照与资源目录绑定：`PrivateSkillBoundaryPorts` 新增可选 `catalog`（`findPrivateSkill(resource_id, version)` 只读窄端口）；注入后构造期要求同一 `resource_id + version` 已登记为 `kind="skill"` 且 `lane="private"`，并逐项比较 `content_digest`、`purpose`、`max_content_bytes` 与 `files` 的 `path`/`byte_length`/`digest_sha256`（顺序一致）。未登记、公开 lane、MCP 或任一字段漂移均 `invalid_request`，不进入来源读取；未注入目录时保持切片 1/2 的“仅按宿主声明”行为。`ResourceCatalog.findPrivateSkill` 只返回上述安全描述符，不返回来源、依赖或任何内容。边界视图新增 `catalog_bound`（切片 2 视图字段之上），工作台页显示“目录绑定 已启用/未注入”；绑定只读目录元数据，不读取文件、不改变 `loader="empty"`。无表/迁移，schema 仍为 30；不覆盖真实目录读取、桌面导入、真实模型加载与脚本执行。

<a id="private-skill-pi-loading-l0"></a>
75.1. Pi 原生 private Skill 加载（L0）：`ActivatedPrivateSkills.activate` 接受宿主显式提供的 `{ snapshot, source }` 列表，先复用 private Skill 快照 schema、聚合摘要和逐文件 SHA-256 核验；随后从 `SKILL.md` frontmatter 读取 1–64 字符的 Agent Skills 名称和 1–1024 字符说明。名称重复、缺少或无效的 `SKILL.md`、来源不可用及文件漂移均拒绝启用。`PiLaneSessionFactory` 的可选 `private_skills` 只把上述名称、说明和 `pi-private-skill:/{resource_id}/{version}/...` 虚拟位置加入 ResourceLoader；新增 `read_private_skill_file({path,offset=0,max_chars=12000})`，只能读取本次核验后内存快照声明过的文本，最大单次返回 20,000 字符，未声明路径返回 `{"status":"not_found"}`，不读取磁盘、不执行脚本。没有注入时 Skill 列表为空且不注册该工具。`PersonalAgentHostOptions.privateSkills` 允许组合根显式装配；移除后新会话恢复空资源面，已完成回答不追改。无表/迁移，schema 不变；真实目录导入、平台账户权限、桌面 Skill 自动发现和脚本执行不在本切片。

76. public provider 声明与工具 profile 就绪检查：新增 `contracts/providerProfile.ts` 严格声明（`profile_id`/`provider`/`model_id`/`auth_path`/`models_path`/`tool_profile`/可选 `workspace_root`），最多 16 条，重复 `profile_id` 为 `invalid_request`；路径只作非空/长度/控制字符校验，不在解析期读取文件或探测工作区。`domain/providerProfile.ts` 固定首版策略：`chat-only` 禁止工作区且不开放工具；`read-only` 必须带工作区并开放 `read`/`search`；`workspace-write` 必须带工作区并开放 `read`/`search`/`write`。blockers 固定顺序为 `auth_path_not_absolute`→`models_path_not_absolute`→`workspace_required`→`workspace_not_allowed`→`workspace_not_absolute`，`ready` 当且仅当列表为空。`PublicProviderReadinessService.inspect` 只接受已验证本机 actor，按 `profile_id` 排序汇总 `declared`/`ready`/`blocked` 与逐项状态，固定 `private_tools="none"`、`config_read="none"`、`credential_access="none"`、`real_execution="not_run"`；不接受客户端提交路径，不调用 provider/网络、不读保险库、不写存储。结果与日志不含配置路径、密钥或模型配置；无表/迁移，schema 仍为 30。不覆盖实际配置路径核定、真实 provider/model 选择、真实调用与 Pi 工具注册。

77. public provider 就绪的工作台入口：`WorkbenchService` 新增可选 `publicProviders` 与 `getPublicProviderReadiness`/`getPublicProviderReadinessPage`。未装配时返回固定空视图（`declared=0`、`ready=0`、`blocked=0`、`profiles=[]`），页面显示“无 public provider 声明”，不伪造 profile。已装配时视图只含计数、`profile_id`、`provider`、`model_id`、`tool_profile`、`status`、`tools` 与 `blockers`，页面不显示 `auth_path`/`models_path`/`workspace_root`、密钥或模型配置；固定 `config_read="none"`、`credential_access="none"`、`real_execution="not_run"`。所有入口要求已解锁本机 actor，锁定页不含 profile 或 blocker，其他本机 actor `actor_mismatch`；视图委托同一 `PublicProviderReadinessService`，不读取配置/凭据、不探测工作区、不调用 provider/网络、不写存储。无表/迁移，schema 仍为 30；不覆盖实际配置路径核定、真实 provider/model 调用与 Pi 工具注册。

78. LATER-01 合成改进请求与不可变候选：新增 `contracts/improvement.ts` 严格请求与候选 schema。请求固定 `channel="synthetic"`、`model_egress="none"`，显式给出 baseline、允许/禁止文件、允许新增能力、预算（`max_rounds`≤3、`max_minutes`≤20、`max_tokens`≤30,000、`test_timeout_seconds`≤60）与检查清单；构造期拒绝文件重叠、清单重复与保留能力。候选必须 `status="candidate"`、`synthetic=true`，携带基线、逐文件长度/摘要、完整 diff（≤200,000 字符）与权限增删；`domain/improvement.ts` 按固定顺序 `request_mismatch`→`baseline_mismatch`→`duplicate_file`→`forbidden_file`→`file_not_allowed`→`permission_escalation`→`dependency_requires_review`→`budget_exhausted` 校验。`action.approve`、`action.execute_approved`、`activation`、`device.register`、`consent.modify`、`secret.read`、`shell`、`network.any` 不可由候选或请求自我授予；任何新依赖留待人工审查。`ImprovementCandidateService` 只做内存登记：接受后不可覆盖（重复 id 或同请求重复 revision 为 `precondition_failed`），拒绝零保存；`list` 只返回计数与摘要，不含 diff 正文、文件路径或内容。服务不读取文件、不应用 diff、不构建/测试、不评估、不批准、不激活；无表/迁移，schema 仍为 30；重启即失，持久化工件库、评估证据、审批与激活均未实现。

79. LATER-01 固定评估清单与宿主声明证据：新增 `contracts/improvementEvaluation.ts`。清单由 host 提供，必须唯一检查标识并覆盖 `functional`/`error_timeout`/`duplicate_restart`/`permission_drift`/`egress_canary`/`capacity` 六类；默认合成清单 `synthetic-baseline-v1@1` 各一项。证据严格绑定 `candidate_id`、`candidate_digest`、`checklist_id`/`checklist_version`、`toolchain_digest`、`fixture_digest`、`synthetic=true` 与逐检查结果，不含 stdout/报告正文。`candidateArtifactDigest` 绑定候选标识、请求、revision、基线、文件清单、diff、权限与依赖；`evaluateImprovementEvidence` 按 `candidate_mismatch`→`checklist_mismatch`→`duplicate_check`→`unknown_check`→`missing_check`→`check_failed`→`check_skipped` 固定顺序拒绝。`ImprovementCandidateService.recordEvaluation` 只接受与当前候选摘要和清单完全匹配、全部通过且无重/缺/未知检查的证据；同一候选或同一 `evidence_id` 重复为 `precondition_failed`。通过只进入 `ready_for_review`，列表额外报告每项 `evaluation_status` 与 `ready_for_review`/`not_evaluated` 计数。服务不执行测试、不读取报告正文、不批准、不激活；证据与候选均只存内存，重启即失。无表/迁移，schema 仍为 30；持久化、真实隔离评估、审批/激活未实现。

80. LATER-01 本地合成候选审查包：新增严格 `improvementCandidateRefSchema` 与 `ImprovementCandidateDetail`。`ImprovementCandidateService.review` 只接受已验证本机 actor 与单一 `candidate_id`，返回该候选的完整 synthetic diff、文件清单、权限增删、新依赖、`candidate_digest` 与证据状态；证据已通过时只附清单/版本、工具链/fixture 摘要与逐检查 `passed/failed/skipped`，不含 stdout、报告正文或证据文件正文；未评估时只标 `not_evaluated`。`WorkbenchService` 新增可选 `improvementCandidates` 与 `getImprovementCandidatePage`：未装配 `precondition_failed`，锁定时只渲染锁定页，不含候选标识或 diff；已装配时转义全部文本并以 `<pre>` 展示完整 diff，页面无表单、脚本或外部资源，不提供批准、激活或执行入口。未知候选 `precondition_failed`、非法输入 `invalid_request`。审查只读内存态，重启即失；不执行测试/构建、不读文件、不批准、不激活；无表/迁移，schema 仍为 30。

81. LATER-01 改进工作区持久化：schema 由 **30** 升至 **31**，新增 `improvement_workspaces(request_id TEXT PRIMARY KEY, record_json TEXT NOT NULL, updated_at TEXT NOT NULL)`，旧行不回填、无其他表变化。`DomainTransaction` 新增 `findImprovementWorkspace`/`saveImprovementWorkspace`；保存为单事务 upsert，记录超过 16 MiB 返回 `payload_too_large`。`ImprovementCandidateService` 构造时加载同请求工作区并重新校验请求、候选范围与证据绑定：请求与持久记录不一致 `precondition_failed`，候选/证据记录无效或重复 `internal_error`；不存在的请求写入空工作区。`register`/`recordEvaluation` 采用 copy-on-write 内存映射，先在同一事务保存成功再替换内存状态；候选上限 64，满额 `capacity_exceeded`。重启后保留候选、证据、`ready_for_review` 状态与本地审查包；不批准、不激活、不执行测试，也不读文件。回退需恢复 v30 副本或删除工作区记录；手机查看仍不在本切片。

82. LATER-01 本地拒绝决定：新增严格 `improvementDecisionInputSchema`（`candidate_id`、`expected_candidate_digest`、固定 `reason`：`manual_reject`/`evidence_insufficient`/`scope_not_allowed`）与 `ImprovementDecision`。`ImprovementCandidateService.rejectCandidate` 只接受已验证本机 actor，要求候选存在、摘要与当前工件一致、已有通过证据且尚无决定；在同一工作区 `decisions` 中写 `candidate_id`/`candidate_digest`/`evidence_id`/`decision="rejected"`/`reason`/`decided_by`/`decided_at`/`synthetic=true`，采用 copy-on-write 并持久化成功后才替换内存。同一候选只能拒绝一次；未知候选、摘要漂移、未评估或重复均 `precondition_failed`。列表新增 `decision_status`（`none`/`rejected`）与 `rejected` 计数，审查包新增 `decision` 视图，审查页只读显示决定；不批准、不激活、不执行、不删除工件。工作区 `decisions` 为可选字段，旧 v31 记录按空列表加载，schema 仍为 31；不覆盖批准/激活、真实评估与手机决定。

83. LATER-01 手机只读候选查看：`GET /mobile/improvement` 返回 `{ view }` 列表，`GET /mobile/improvement/{candidate_id}` 返回 `{ candidate }` 审查包，`GET /mobile/improvement/{candidate_id}/page` 返回私密 HTML。三者均要求有效手机会话并复查设备 active，按会话 `device_id` 构造 `paired_device` actor；`ImprovementCandidateService.listForDevice`/`reviewForDevice` 只接受该 actor，本机 actor 被拒。列表只含摘要与状态，不含 diff 或路径；详情可含完整 synthetic diff，页面转义全部文本并以 `<pre>` 展示，无表单、脚本或外部资源，不提供批准/决定/激活入口。非法候选路径 404，未知候选与未装配 `precondition_failed`，无会话 401；不读取文件、不执行测试、不批准/激活、无外部效果。无表/迁移，schema 仍为 31；手机决定/批准仍不在本切片。

84. 手机拒绝合成候选：`POST /mobile/improvement/{candidate_id}/reject` 要求已配对会话；非安全方法由手机边界校验同源 Origin 与 `x-pi-csrf`。Body 严格含 `expected_candidate_digest` 与固定 `reason`，URL 计划 id 覆盖 body 中的 `candidate_id`；服务 `rejectForDevice` 只接受 `paired_device` actor，未知候选、摘要漂移、未评估或重复拒绝 `precondition_failed`。成功返回 `{ result }`，记录 `decided_by=paired-device:<device_id>`、决定时间与证据 id；不批准、不激活、不执行、不删除工件，也不产生外部效果。手机候选页含 `pi-csrf`/`pi-candidate-id`/`pi-candidate-digest` 元数据与“退回候选”按钮，由同源脚本提交固定 `manual_reject` 原因；页面无表单、批准或激活入口，提交后重载显示决定。无会话 401、非法路径 404、跨域/缺 CSRF 403。手机批准/激活仍不在本切片。无表/迁移，schema 仍为 31。切片 7 已为该页增加同源脚本退回按钮，其余只读边界不变。

85. 手机改进候选列表页：`GET /mobile/improvement/page` 要求已配对会话并复查设备 active，按设备 actor 读取列表；页面只显示候选 id、revision、评估/决定状态与计数、通道/模型出口/真实执行，并提供到 `/mobile/improvement/{candidate_id}/page` 的链接与返回首页链接。列表页不含 diff、文件路径、批准或拒绝入口，无表单或脚本；未知/未装配 `precondition_failed`，无会话 401。列表 JSON 仍为 `/mobile/improvement`；详情/退回路由不变。无表/迁移，schema 仍为 31。

86. 改进候选重做关联：候选新增可选 `supersedes_candidate_id`，只允许指向同一请求内**已被拒绝**的旧候选；登记时要求旧候选存在、已有决定且尚无其他重做版本，否则 `precondition_failed`；自引用由纯规则按 `request_mismatch` 拒绝。旧候选不被改写、不删除、不复活，决定保持 `rejected`；新候选仍走完整范围/权限/依赖/预算校验与独立评估，旧证据与批准不继承。摘要绑定新增该字段，证据与列表/审查包只暴露引用标识，不含 diff 或路径。无表/迁移，schema 仍为 31；不覆盖审批/激活、真实评估与手机端重做入口。

87. 改进候选隔离边界证据：新增 `contracts/improvementIsolation.ts`。证据严格绑定 `candidate_id`、`candidate_digest`、`artifact_digest`、`toolchain_digest`、`fixture_digest`、`measured_at` 与 `synthetic=true`，并声明 `isolation_kind`（`none`/`host_process`/`worker`/`container`/`vm`，仅作描述）与四类边界 `filesystem`/`network`/`credentials`/`process` 的等级和拒绝项。`domain/improvementIsolation.ts` 要求四类齐全且不重复、每类等级必须为 `verified_isolated`（`declared`/`measured` 不足），网络需 `connect`、凭据需 `read`、文件系统需 `read` 或 `write`、进程需 `spawn` 的实际拒绝项；按 `candidate_mismatch`→`artifact_mismatch`→`duplicate_area`→`area_missing`→`level_insufficient`→`denial_missing` 固定顺序拒绝。`ImprovementCandidateService.recordIsolation` 只接受已验证本机 actor，同一候选一份证据，重复为 `precondition_failed`；列表新增 `isolation_status`（`not_recorded`/`verified`），审查包新增 `isolation` 视图且固定 `name_is_proof=false`。工作区 `isolation` 为可选字段，旧记录按空列表加载，schema 仍为 31。服务不执行测试、不启动进程或虚拟机、不探测网络，也不批准/激活；真实隔离执行仍待后续。

88. 改进候选审查就绪门：`domain/improvementReview.ts` 汇总三类阻断项，固定顺序为 `not_evaluated`→`isolation_not_recorded`→`rejected`；`ready` 当且仅当列表为空，且固定 `grants="none"`（就绪只表示可人工审查，不授予批准或激活）。列表摘要新增 `review_ready` 与 `review_blockers`，列表视图新增 `review_ready` 计数；审查包新增 `review` 视图。工作台与手机页显示 Review 分区：就绪时注明“不代表批准或激活”，否则列出阻断项。该门只读取已登记状态，不执行检查、不改变候选/证据/决定、无外部效果；无表/迁移，schema 仍为 31。不覆盖批准/激活、真实隔离执行与手机端登记。

89. LATER-03 切片 1：A 级扩展槽位激活契约与崩溃窗口结算。新增 `contracts/extensionActivation.ts`：槽位目标由宿主登记（`slot_id`/`level`/`approved_artifact_id`/`approved_artifact_digest`/`approval_digest`，最多 16 个，重复 `slot_id` 为 `invalid_request`）；意图严格含 `intent_id`/`slot_id`/`level`/工件与批准摘要/`expected_generation`/`requested_at`/`synthetic=true`，不接受客户端指定目标 generation。`domain/extensionActivation.ts` 的 `planExtensionActivation` 按 `slot_mismatch`→`level_not_allowed`→`artifact_mismatch`→`approval_mismatch`→`generation_conflict`→`already_current` 固定顺序校验，目标 generation 恒为旧值 +1；首版只开放 A 级，B/C 级即使声明完整也 `level_not_allowed`。`settleExtensionActivation` 只按持久快照与调用方报告的实例装载情况判定：快照仍为旧 generation 记 `not_switched`；快照为目标 generation 且工件一致时，实例 `loaded_ready` 才 `active`，`absent` 保持 `switched` 待恢复，`unknown`/`loaded_other` 转 `manual_review`；其他 generation 记 `superseded` 且不回写；已结算记录 `already_settled`。新增 `ExtensionActivationService`：`activate` 在同一事务内落 intent 并 CAS 切换快照（`saveExtensionSlot` 以 `expected_generation` 做 WHERE 条件，冲突 `revision_conflict`），重复意图标识先 `precondition_failed`；`settle` 只更新意图阶段，快照 generation 不变；`list` 只返回槽位、等级、generation、工件标识、阶段与待结算意图，固定 `grants="none"`。schema 由 **31** 升至 **32**，新增 `extension_slots(slot_id TEXT PRIMARY KEY, record_json TEXT NOT NULL, generation INTEGER NOT NULL CHECK (generation >= 1), updated_at TEXT NOT NULL)`，旧行不回填；迁移/回退用例同步 32 并 DROP 新表。`WorkbenchService` 新增可选 `extensionActivations` 与 `listExtensionActivations`/`getExtensionActivationPage`：未装配返回固定空视图，锁定页不含槽位或工件，页面无表单/脚本，不显示批准摘要，不提供激活/结算入口。不安装工件、不启动或重启实例、不执行扩展、不迁移数据，也不接触 B/C 级扩展或真实批准；真实激活与实例启动仍待后续。


90. LATER-03 切片 2：A 级扩展精确回退。`extensionSlotTargetSchema` 新增可选回退登记（`rollback_artifact_id`/`rollback_artifact_digest`/`rollback_approval_digest`/`rollback_permissions_compatible`/`rollback_dependencies_valid`），五项必须同时给出或同时缺省，部分填写为 `invalid_request`。新增 `extensionRollbackIntentSchema`（`intent_id`/`slot_id`/`current_artifact_digest`/`expected_generation≥1`/`requested_at`/`synthetic=true`）与固定拒绝原因 `slot_mismatch`/`level_not_allowed`/`rollback_not_registered`/`current_artifact_mismatch`/`generation_conflict`/`permissions_incompatible`/`dependencies_invalid`/`not_active`。`domain/extensionActivation.ts` 的 `planExtensionRollback` 固定顺序：槽位 → 是否登记可回退工件 → 等级 → 当前工件一致 → 依赖有效 → 权限未扩大 → CAS；`rollback_permissions_compatible`/`rollback_dependencies_valid` 必须显式为 `true`，缺省即失败关闭，不自动恢复已撤销权限，也不猜测任意历史摘要。接受后返回 `grants="switch_snapshot"`、`permissions="unchanged"`、`execution="not_run"`，目标 generation 仍为旧值 +1。`ExtensionActivationService.rollback` 只接受已验证本机 actor；同一事务内落 `switched` 记录并按 generation CAS 切换快照（冲突 `revision_conflict`），重复意图标识 `precondition_failed`。回退只改版本选择，不反向迁移数据、不撤回远端效果、不重启实例。无表/迁移，schema 仍为 32；工作台视图不变（仍只读，不提供回退入口）。不覆盖真实工件安装、实例启动、权限恢复与手机端回退。

91. LATER-03 切片 3：未决意图串行化。`EXTENSION_ACTIVATION_REJECTION_REASONS` 与 `EXTENSION_ROLLBACK_REJECTION_REASONS` 各新增 `pending_intent`。`ExtensionActivationService.activate`/`rollback` 在落记录前检查该槽位是否仍有 `intent_recorded`/`switched` 的未结算意图：存在则直接返回 `pending_intent` 且零写入，避免同一槽位重叠切换（对应设计 §10.1“恢复时先停止该槽位的新接单”）。顺序为 重复意图标识 `precondition_failed` → 历史容量 `capacity_exceeded` → 未结算 `pending_intent` → 规则校验；已结算（`active`/`not_switched`/`superseded`/`manual_review`）不阻塞下一次切换。只读视图的 `pending_intent_id` 不变。无表/迁移，schema 仍为 32；不覆盖真实实例停止、在途请求核对与手机端入口。

92. LATER-03 切片 4：崩溃后的只读恢复核对。新增 `EXTENSION_RECOVERY_ACTIONS`（`no_action`/`resume_waiting_settlement`/`manual_review`/`stop_new_work`）、`ExtensionRecoveryFinding`（槽位、等级、快照 generation、工件标识、未结算意图的期望/目标 generation、固定 `action` 与 `reason`、`grants="none"`）与 `ExtensionRecoveryView`（`waiting`/`manual_review` 计数，固定 `real_execution="not_run"`）。`domain/extensionActivation.ts` 的 `assessExtensionRecovery` 只读持久快照与最近未结算意图：无未结算时 `no_action`（有 `active` 记 `settled`，否则 `no_pending_intent`）；快照仍为旧 generation `stop_new_work`/`not_switched`；快照为目标且工件一致 `resume_waiting_settlement`/`waiting_instance`；其他 generation `manual_review`/`superseded`；工件缺失或漂移 `manual_review`/`artifact_missing`/`artifact_mismatch`。`ExtensionActivationService.recovery` 只接受已验证本机 actor，按 slot_id 排序返回结论；`WorkbenchService` 新增 `getExtensionRecovery`/`getExtensionRecoveryPage`，未装配返回固定空视图，锁定页不含槽位或结论，页面无表单/脚本、不显示批准摘要。核对不停止实例、不重试、不重放批准、不重写快照；实例装载仍需宿主报告后走 `settle`。无表/迁移，schema 仍为 32；不覆盖真实实例停止、在途请求核对与手机端入口。

93. LATER-03 切片 5：手机端扩展槽位与恢复核对只读入口。新增 `GET /mobile/extension`、`/mobile/extension/page`、`/mobile/extension/recovery`、`/mobile/extension/recovery/page` 四个只读路由，均要求已配对会话并复查设备 active，按会话 `device_id` 构造 `paired_device` actor；服务新增 `listForDevice`/`recoveryForDevice`，只接受该 actor，本机 actor 被拒。列表 JSON 只含槽位、等级、generation、工件标识、阶段与计数；页面转义全部文本，不含批准摘要、表单或脚本，不提供激活、结算、回退、停止或重试入口。无会话 401，未装配台账 `precondition_failed`（409）。不读文件、不启动实例、不改快照、无外部效果。无表/迁移，schema 仍为 32；手机端写入口与真机 UI 验收未开始。

94. LATER-03 切片 6：在途任务版本固定。新增 `extensionTaskPinSchema`（`task_id`/`generation`/`artifact_id`/`artifact_digest`/`pinned_at`/可选 `released_at`）、`extensionPinTaskInputSchema`、`extensionReleaseTaskInputSchema` 与固定拒绝原因（固定：`slot_mismatch`/`level_not_allowed`/`not_active`/`duplicate_task`/`capacity_exceeded`；释放：`unknown_task`/`already_released`）。`domain/extensionActivation.ts` 的 `planExtensionTaskPin` 只把新任务绑定到当前快照 generation 与工件，未启用 `not_active`、重复未释放任务 `duplicate_task`、B/C 级 `level_not_allowed`；不启动任务、不执行扩展。`ExtensionActivationService.pinTask`/`releaseTask` 只接受已验证本机 actor，每槽位最多 64 条固定记录（超限 `capacity_exceeded`），固定与释放都只改 `tasks` 而不推进 generation；`releaseTask` 只标记 `released_at`，不核对任务结果。槽位状态 `tasks` 为可选默认空，旧记录按空加载；加载期校验 `task.generation ≤ 快照 generation` 且 `task_id` 唯一，否则 `internal_error`。列表新增每槽位 `pinned_tasks` 与汇总 `pinned_tasks`，工作台与手机页显示“在途任务”计数。切换与回退不影响已固定任务，旧批准不转移到新版本。无表/迁移，schema 仍为 32；不覆盖真实任务执行、在途请求核对与权限恢复。

95. LATER-03 切片 7：健康失败只停用新接单。新增 `EXTENSION_DISABLE_REASONS`（`health_failure`/`manual`）、`extensionDisableInputSchema`、`ExtensionDisableResult` 与 `ExtensionResumeResult`；激活、回退、任务固定的拒绝原因各新增 `slot_disabled`。槽位状态新增可选 `disabled_reason`/`disabled_at`（旧记录按未停用加载），列表视图新增每槽位 `disabled_reason` 与汇总 `disabled`。`ExtensionActivationService.disable` 只接受已验证本机 actor，要求槽位已启用（否则 `not_active`）且未停用（重复 `already_disabled`），只写停用标记，不推进 generation、不改快照、不停止实例、不撤回已固定任务；`resume` 只清除标记（未停用 `not_disabled`），不重新切换版本、不恢复权限、不重启实例。停用期间 `activate`/`rollback`/`pinTask` 返回 `slot_disabled` 且零写入；`releaseTask` 与只读视图不受影响。工作台与手机页显示“已停用”与停用原因。无表/迁移，schema 仍为 32；不覆盖真实健康探测、实例停止与权限恢复。

96. LATER-03 切片 8：在途任务只读核对。新增 `EXTENSION_TASK_DISPOSITIONS`（`no_action`/`keep_old_version`/`manual_review`）、`EXTENSION_TASK_REASONS`（`released`/`current_version`/`old_version_available`/`old_version_unregistered`）、`ExtensionPinnedTaskView` 与 `ExtensionPinnedTaskListView`（`in_flight`/`manual_review` 计数，固定 `real_execution="not_run"`，`grants="none"`）。`domain/extensionActivation.ts` 的 `auditExtensionTasks` 只比较固定记录与当前快照：已释放 `no_action`/`released`；仍固定当前 generation 与工件 `no_action`/`current_version`；固定旧版本且该工件仍由宿主登记为可回退目标 `keep_old_version`/`old_version_available`；其余 `manual_review`/`old_version_unregistered`。`ExtensionActivationService.tasks`/`tasksForDevice` 只读汇总，`WorkbenchService` 新增 `listExtensionTasks`/`getExtensionTaskPage`（未装配空视图、锁定页不含任务标识、页面无表单/脚本），手机新增 `GET /mobile/extension/tasks` 与 `/tasks/page`，要求已配对会话并按 `device_id` 构造 actor。不读取任务内容、不调用连接器、不重发、不改固定记录、不改快照。无表/迁移，schema 仍为 32；不覆盖真实任务执行与在途请求核对。

97. LATER-03 切片 9：扩展保留摘要。新增 `EXTENSION_RETENTION_POLICIES`（仅 `manual_only`）、`ExtensionRetentionSlot` 与 `ExtensionRetentionView`（`policy="manual_only"`、`auto_deleted=0`、固定 `real_execution="not_run"`）。`domain/extensionActivation.ts` 的 `summarizeExtensionRetention` 只按持久记录计数：存在未结算意图、在途任务或停用标记时 `must_keep=true`，并给出意图/任务计数与最早/最新记录时间；不判断工件内容、不执行清理、不删除任何记录。`ExtensionActivationService.retention`/`retentionForDevice` 只读汇总；`WorkbenchService` 新增 `getExtensionRetention`/`getExtensionRetentionPage`（未装配空视图、锁定页不含槽位、页面无表单/脚本、无清理入口）。策略固定为人工清理，`auto_deleted` 恒为 0，避免“试验失败自动删除”或清理未决记录。无表/迁移，schema 仍为 32；不覆盖真实清理执行与保留期限配置。

98. LATER-04 切片 1：B 级扩展逐项验收。新增 `contracts/extensionAcceptance.ts`：七类必需边界 `process_isolation`/`typed_ipc`/`resource_limits`/`filesystem`/`network`/`credentials`/`private_egress`，每类证据等级 `declared`/`verified`；验收严格绑定 `slot_id`/`level`/`artifact_id`/`artifact_digest`，`private_egress` 固定 `none`，权限逐项 `accepted=true`，`synthetic=true`。`domain/extensionAcceptance.ts` 的 `validateExtensionAcceptance` 按 `slot_mismatch`→`level_requires_host_review`（C 级）→`level_not_applicable`（A 级）→`artifact_mismatch`→`duplicate_area`→`area_missing`→`level_insufficient`→`duplicate_permission`→`permission_not_accepted` 固定顺序拒绝；`acceptExtension` 只返回 `approval_surface="local_only"`、`grants="none"`、`execution="not_run"`；`describeExtensionAcceptance` 给出 `ready`/`blockers`（`not_recorded`/`level_requires_host_review`/`area_missing`/`level_insufficient`/`permission_pending`）。`ExtensionAcceptanceService` 构造期按宿主登记槽位加载并校验持久记录（工件/等级漂移 `internal_error`），`record` 每槽位一份、重复 `precondition_failed`，`list`/`get` 只读，`listForDevice` 只接受 `paired_device`（本机 actor `forbidden`）。schema 由 **32** 升至 **33**，新增 `extension_acceptances(slot_id TEXT PRIMARY KEY, record_json TEXT NOT NULL, updated_at TEXT NOT NULL)`，旧行不回填；迁移/回退用例同步 33 并 DROP 新表。工作台新增 `listExtensionAcceptances`/`getExtensionAcceptancePage`（未装配空视图、锁定页不含结论、页面无表单/脚本、不显示证据摘要），手机新增 `GET /mobile/extension/acceptance` 与 `/acceptance/page`（已配对会话，只读，不能记录验收或自授扩权）。不构建、不运行、不启动进程、不探测网络、不读凭据；C 级只显示宿主审查。不覆盖真实隔离执行、真实启用与 B 级运行时验收。

99. LATER-04 切片 2：C 级人工变更审查。新增 `contracts/extensionChange.ts`：变更类别 `host_code`/`dependency`/`host_or_kernel`/`security_kernel`/`database_schema`，严格记录 `change_id`/`title`/`diff_digest`/`build_input_digest`/`rollback_digest`/`items`（逐条路径与 `added`/`modified`/`removed` 及前后摘要）/`capabilities`/`requires_host_restart`/`requires_migration`/`synthetic=true`，跨字段校验各操作的前后摘要形态。审查决定 `approve_for_manual_deploy`/`reject`/`needs_more_info` 必须绑定 `expected_change_digest`。`domain/extensionChange.ts` 的 `extensionChangeDigest` 绑定标识、类别、标题、差异/构建/回退摘要、条目、能力与部署要求；`validateExtensionChangeDecision` 摘要不符 `change_digest_mismatch`，批准不得附带拒绝原因（`reason_not_allowed`），拒绝/需补充必须给固定原因（`reason_required`）。`ExtensionChangeService` 只接受本机 actor 记录决定，每变更一次，重复 `already_decided`，未知 `change_not_found`；`list`/`review` 只读，`listForDevice`/`reviewForDevice` 只接受 `paired_device`。所有结果固定 `deploy="manual_required"`、`grants="none"`、`execution="not_run"`，批准只表示转人工部署。schema 由 **33** 升至 **34**，新增 `extension_changes(change_id TEXT PRIMARY KEY, record_json TEXT NOT NULL, updated_at TEXT NOT NULL)`，旧行不回填；迁移/回退用例同步 34 并 DROP 新表。工作台新增 `listExtensionChanges`/`getExtensionChangeListPage`/`getExtensionChangePage`（未装配空视图、锁定页不含变更、页面无表单/脚本、不显示差异正文），手机新增 `GET /mobile/extension/change`、`/change/page`、`/change/{change_id}`、`/change/{change_id}/page`（已配对会话，只读预览，不能批准或部署）。不构建、不部署、不启用、不改权限、不读凭据；真实宿主变更仍由人工完成。

100. LATER-01 收尾切片：改进请求的预算状态与停止。新增 `IMPROVEMENT_STOP_REASONS`（`budget_rounds`/`budget_tokens`/`budget_time`/`baseline_drift`/`manual_cancel`）、`improvementStopSchema`（`reason`/`stopped_by`/`stopped_at`/`synthetic=true`）、`improvementStopInputSchema`、`improvementBudgetUsageInputSchema`（用量上限受请求预算约束）与 `ImprovementBudgetStatus`。工作区新增可选 `stop`（旧记录按未停止加载），列表新增 `stopped` 与候选 `stopped_reason`，审查包新增 `stopped_reason`。`ImprovementCandidateService.stopRequest` 只接受已验证本机 actor，首次写停止事实并返回保留计数，重复返回 `already_stopped`；停止不删除候选、证据或决定，也不改变既有只读审查。停止后 `register` 返回 `budget_exhausted`、`recordEvaluation` 抛 `precondition_failed`。`budget` 只比较调用方报告的用量与请求预算：基线不符 `baseline_drift`，否则按 `budget_rounds`→`budget_tokens`→`budget_time` 顺序给出 `stop_reason`，未用尽为 `open`；不执行任务、不消耗真实预算。工作台审查页与手机列表显示停止原因。无表/迁移，schema 仍为 34；不覆盖真实预算计量、自动停止与后台调度。

101. LATER-01 收尾：请求与评估清单绑定。`ImprovementCandidateService` 构造期要求请求声明的 `checklist_id` 与注入清单的 `checklist_id` 一致，不一致返回 `invalid_request`（§9.1“ImprovementRequest 固定评估/政策版本”），避免宿主换用另一份清单后仍按旧请求判定候选。默认清单 `synthetic-baseline-v1@1` 保持不变；演示与测试中的请求改用该标识。无表/迁移，schema 仍为 34；不改变清单内容、证据校验顺序或既有工作区加载规则。

102. LATER-03 切片 10：B 级激活的验收门。`ExtensionActivationService` 构造函数新增可选 `ExtensionActivationOptions`：默认仍只开放 A 级；`allow_level_b=true` 时必须同时提供 `acceptanceReady(slotId)`，否则构造期 `invalid_request`（§8“无验收则不能激活”，不允许只靠开关绕过验收）。开放后 `planExtensionActivation`/`planExtensionRollback` 接受注入的允许等级集合，B 级意图在验收未就绪时返回新增原因 `acceptance_required` 且零写入；A 级不受验收门影响。`ExtensionActivationPlan` 的 `level` 改为反映槽位等级（不再固定 `"A"`）。无表/迁移，schema 仍为 34；不改变 A 级默认行为、快照 CAS、串行化与停用规则。真实 B 级运行时与隔离执行仍未开始。

103. LATER-03 切片 11：验收门绑定工件摘要。`ExtensionActivationOptions.acceptanceReady` 签名改为 `(slotId, artifactDigest) => boolean`，激活台账把本次目标工件摘要一并交给宿主查询，避免用另一个工件的验收解锁激活。`ExtensionAcceptanceService` 新增只读窄查询 `isReadyForArtifact(slotId, artifactDigest)`：槽位未登记、等级非 B 或工件摘要不符一律 `false`；摘要一致时按已登记验收的就绪结论返回。该查询不触发评估、不构建、不运行、不写存储。无表/迁移，schema 仍为 34；不改变 A 级默认行为、验收记录结构或激活 CAS 规则。真实 B 级运行时与隔离执行仍未开始。

104. LATER-01 收尾：候选保留摘要。新增 `IMPROVEMENT_RETENTION_POLICIES`（仅 `manual_only`）、`IMPROVEMENT_CANDIDATE_RETENTION_STATES`（`awaiting_review`/`rejected`/`not_evaluated`）、`ImprovementRetentionCandidate` 与 `ImprovementRetentionView`（`policy="manual_only"`、`auto_deleted=0`、固定 `real_execution="not_run"`）。`ImprovementCandidateService.retention`/`retentionForDevice` 只按已登记状态派生：等待审查与已拒绝 `must_keep=true`，未评估仍只允许人工清理；不删除候选、证据或决定，也不读文件。`WorkbenchService` 新增 `getImprovementRetention`/`getImprovementRetentionPage`（未装配空视图、锁定页不含候选、页面无表单/脚本、无清理入口）。策略固定人工清理，`auto_deleted` 恒为 0，避免“试验失败自动删除”。无表/迁移，schema 仍为 34；不覆盖真实清理执行与保留期限配置。

105. LATER-05 切片 1：邮件变体载荷契约。新增 `contracts/emailVariant.ts`：三种变体 `reply`/`reply_all`/`forward` 各自独立，不继承 `email.send` 的批准或能力；严格记录来源 `source_message_id`/`source_digest`/`thread_digest`/`subject_digest`、收件人（`source_sender`/`source_recipients`/`explicit`，≤32）、`body_source`（`new_only`/`quote_source`）、正文与附件摘要（≤16）、披露范围与 `synthetic=true`。能力由宿主 `emailVariantCapabilitiesSchema` 显式开放，缺省全关。`domain/emailVariant.ts` 的 `validateEmailVariant` 按 `capability_not_granted`→`source_mismatch`→`thread_mismatch`→`subject_mismatch`→`visibility_widened`→`recipient_not_allowed`→`body_source_not_allowed` 固定顺序校验：变体不得放宽披露范围；`reply` 只能回来源发件人；`reply_all` 不得显式新增第三方；`forward` 必须显式新增第三方；回复不得携带附件。`registerEmailVariant` 只返回 `grants="none"`、`execution="not_run"`。`EmailVariantService` 只登记声明：来源重复 `invalid_request`、变体重复 `precondition_failed`、上限 64 `capacity_exceeded`、未登记来源按 `source_mismatch` 拒绝；`list`/`get` 只返回计数、披露范围与能力开关，固定 `dispatch_supported=false`、`real_execution="not_run"`，不含正文、真实地址或附件名。无表/迁移，schema 仍为 34；不读取正文、不查询联系人、不连接账户、不创建计划、不批准、不派发。

106. LATER-05 切片 2：邮件变体的工作台只读入口。`WorkbenchService` 新增可选 `emailVariants` 与 `listEmailVariants`/`getEmailVariantPage`：未装配返回固定空视图（`total=0`、能力全关、`dispatch_supported=false`），锁定页不含变体，页面只显示变体种类、收件人/附件计数、披露范围、正文来源、能力开关与 `grants`，不含正文、真实地址或附件名，无表单或脚本，不提供创建、批准或派发入口。视图委托同一 `EmailVariantService.list`，不读取正文、不连接账户、不创建计划。无表/迁移，schema 仍为 34；不改变变体校验规则、能力默认值或摘要字段。真实发信、云草稿与批量/定时仍未开始。

107. LATER-05 切片 3：手机端邮件变体只读入口。新增 `GET /mobile/email-variant`、`/mobile/email-variant/page`、`/mobile/email-variant/{variant_id}` 三个只读路由，均要求已配对会话并复查设备 active，按会话 `device_id` 构造 `paired_device` actor；`EmailVariantService` 新增 `listForDevice`/`getForDevice`，本机 actor 被拒。列表 JSON 只含种类、计数、披露范围与能力开关，固定 `dispatch_supported=false`；页面转义全部文本，不含正文、真实地址或附件名，无表单或脚本，不提供创建、批准或派发入口。无会话 401，未装配台账 409。无表/迁移，schema 仍为 34；不改变变体校验规则或能力默认值。云草稿、真实发信、批量与定时仍未开始。

108. LATER-05 切片 4：云草稿映射契约。新增 `contracts/cloudDraft.ts`：操作 `create`/`update`/`delete`、状态 `declared`/`unknown`/`confirmed`，严格记录 `cloud_draft_id`/`local_draft_id`/`account_ref`/`remote_ref_digest`/`local_revision`/本地与远端内容摘要/已声明操作/`synthetic=true`；能力开关 `cloudDraftCapabilitiesSchema` 缺省全关。`domain/cloudDraft.ts` 的 `validateCloudDraft` 按 `local_draft_missing`→`account_mismatch`→`operation_not_allowed`→`remote_ref_reused`→`delete_requires_confirmation`→`remote_drift` 固定顺序校验：删除远端草稿必须已有 `confirmed` 状态；远端摘要已声明且与本地不一致即漂移；登记结果固定 `remote_writes="not_permitted"`、`grants="none"`、`execution="not_run"`。`describeCloudDraft` 区分 `match`/`drift`/`unknown`，远端未知不算一致。`CloudDraftService` 只登记映射：本地绑定重复 `invalid_request`、云草稿重复 `precondition_failed`、上限 64 `capacity_exceeded`；`list` 只返回计数、状态、操作与内容一致性，固定 `remote_write_supported=false`，不含正文、真实远端 id 或地址；`listForDevice` 只接受 `paired_device`。无表/迁移，schema 仍为 34；不调用远端 API、不创建/更新/删除远端草稿、不读正文、不接触凭据。

109. LATER-05 切片 5：云草稿映射的本机与手机只读入口。`WorkbenchService` 新增可选 `cloudDrafts` 与 `listCloudDrafts`/`getCloudDraftPage`：未装配返回固定空视图（`total=0`、能力全关、`remote_write_supported=false`），锁定页不含映射，页面只显示映射标识、本地草稿、revision、状态、操作、内容一致性与 `grants`，不含正文、真实远端 id 或地址，无表单或脚本。手机新增 `GET /mobile/cloud-draft`、`/page`、`/{cloud_draft_id}` 三个只读路由，要求已配对会话并按 `device_id` 构造 actor；`CloudDraftService` 新增 `getForDevice`，本机 actor 被拒；未装配 409、无会话 401。无表/迁移，schema 仍为 34；不改变映射校验规则或能力默认值。远端写仍固定 `not_permitted`；真实云草稿接入未开始。

110. S1 首轮任务切片 1：A 级声明式字段映射。新增 `contracts/declarativeMapping.ts`：来源字段白名单 `course_name`/`assignment_title`/`due_at`/`course_code`，目标字段 `title`/`course_id`/`due_at`，变换仅 `identity`/`trim`/`iso_date`；映射固定 `channel="synthetic"`、`model_egress="none"`、`synthetic=true`，目标字段不得重复，最多 32 条映射、每条 8 个字段；来源记录为严格对象（缺键允许、额外键拒绝、值 ≤500 字符）。`domain/declarativeMapping.ts` 的 `applyDeclarativeMapping` 按 `mapping_mismatch`→`source_digest_mismatch`→`missing_source_field`→`control_characters`→`missing_timezone`→`invalid_datetime`→`duplicate_draft` 固定顺序处理：`iso_date` 只接受带 `Z` 或 ±HH:MM 偏移的 ISO 8601，缺偏移即 `missing_timezone`；含控制字符（含换行）即拒绝，避免注入文本被当作结构；草稿去重键绑定映射、来源与三个归一字段。结果固定 `business_writes="none"`、`execution="not_run"`。`DeclarativeMappingService` 只登记宿主显式给出的映射：重复 `invalid_request`、未登记 `precondition_failed`；`list`/`get` 只返回目标字段与草稿/重复/拒绝计数，固定 `grants="none"`。不执行表达式、不访问网络、不读正文、不创建 Commitment 或任何业务表记录。无表/迁移，schema 仍为 34；真实轮询账户与连接器调用仍须点名另批。

111. S1 首轮任务切片 2：合成第二课程平台适配器候选。新增 `contracts/courseReadAdapterCandidate.ts`：固定协议 `course.read.v1` 的五类方法 `readSubject`/`listCourses`/`listAssignments`/`readAssignment`/`readSubmission`，十类假响应证据（五种方法结果 + `error_reauth`/`error_forbidden`/`error_not_found`/`error_unavailable`/`error_invalid_response`），候选固定 `channel="synthetic"`、`model_egress="none"`、`synthetic=true`，方法与证据均不得重复。`domain/courseReadAdapterCandidate.ts` 的 `validateCourseReadCandidate` 按 `duplicate_method`→`duplicate_evidence`→`method_not_in_protocol`→`capability_forbidden`→`method_missing`→`evidence_missing` 固定顺序校验；`course.write`/`course.submit`/`course.upload`/`network.any`/`secret.read`/`shell` 一律拒绝。登记结果固定 `runtime="not_registered"`、`grants="none"`、`execution="not_run"`；`describeCourseReadCandidate` 给出 `missing_methods` 与 `protocol_complete`（只表示可进入隔离验收）。`CourseReadAdapterCandidateService` 只登记声明：构造期重复 `invalid_request`、登记重复 `precondition_failed`、上限 32；`list`/`get` 只返回方法、证据类别、能力与缺口，不含 diff 正文、代码或假响应内容。不生成代码、不构建、不运行、不注册连接器、不发起网络请求。无表/迁移，schema 仍为 34；真实第二平台接入须先核对官方接口/响应并点名只读范围。

112. S1 首轮任务切片 3：两个首轮候选的本机只读审查页。`WorkbenchService` 新增可选 `declarativeMappings`/`courseReadCandidates` 与 `listDeclarativeMappings`/`getDeclarativeMappingPage`、`listCourseReadCandidates`/`getCourseReadCandidatePage`：未装配返回固定空视图，锁定页不含映射或候选。声明式映射页只显示目标字段、通道、模型出口与草稿/重复/拒绝计数，不含来源正文、字段值或草稿内容；课程适配器候选页只显示协议、方法/证据数量、缺口与 `runtime`，不含 diff 正文或假响应内容。两页均无表单或脚本，不提供业务写、注册或运行入口。无表/迁移，schema 仍为 34；不改变映射规则、候选校验或既有页面。手机端不开放这两个入口（首轮试验只在本机审查）。

113. S1 切片 4：工作区补丁应用日志与恢复/回退判定（设计 §6.3）。新增 `contracts/workspacePatch.ts`：批次状态 `prepared`/`applying`/`applied`/`interrupted`/`recovery_required`，逐文件 `pending`/`applied`，严格批次记录（绑定批准/策略/基线摘要、`exists_before` 与 before 摘要一致、路径不重复、≤64 文件），恢复观察 `{path, digest?}` 与 `workspacePatchAssessInputSchema`。`domain/workspacePatch.ts` 的 `assessWorkspaceRecovery` 只按日志与观察判定 `not_applied`（仍为 before 或新增文件仍不存在）/`applied`（等于 after，含进度未落盘窗口）/`modified`（第三种内容，必须人工核对），`reapply="not_run"`；`assessWorkspaceRollback` 只还原仍为 after 的文件，发现用户修改即保留并整体标 `rollback_blocked`，`git_operations="none"`。`WorkspacePatchService` 只登记阶段与判定：`stageFile` 只允许 `pending → applied`（重复 `stage_regression`、批次外 `file_not_in_batch`、未登记 `precondition_failed`）；`recovery`/`rollback` 必须显式传入观察，不读取文件；`list`/`get` 只返回计数与状态，固定 `grants="none"`、`real_execution="not_run"`。不替换文件、不写字节、不操作 git 索引。无表/迁移，schema 仍为 34；真实应用与回退须点名工作区与批次后另批进行。

114. S1 切片 5：工作区补丁应用前预检。新增 `workspacePatchPreflightInputSchema`（`batch_id` + 当前 `approval_digest`/`policy_digest`/`baseline_digest` + 观察）与 `WORKSPACE_PREFLIGHT_REASONS`（`baseline_mismatch`/`approval_mismatch`/`policy_mismatch`/`external_edit`/`batch_not_prepared`）。`domain/workspacePatch.ts` 的 `preflightWorkspacePatch` 固定顺序：批次必须 `prepared` → 基线 → 批准 → 策略 → 逐文件当前字节；任一文件当前字节不等于 before（或新增文件已存在）即 `external_edit` 并列出冲突，整批零写入。预检结论固定 `writes="none"`、`grants="none"`、`real_execution="not_run"`：通过也只表示“可以尝试替换”，不写任何字节、不改阶段。`WorkspacePatchService.preflight` 只接受本机 actor 与显式观察，不读取文件。写锁只能约束合作写者，因此预检通过后替换阶段仍须逐文件复核（切片 4 的 `stageFile` 与恢复/回退判定）。无表/迁移，schema 仍为 34；真实替换仍须点名工作区与批次后另批进行。

115. S1 切片 6：工作区补丁应用日志持久化。schema 由 **34** 升至 **35**，新增 `workspace_patch_batches(batch_id TEXT PRIMARY KEY, record_json TEXT NOT NULL, updated_at TEXT NOT NULL)`，旧行不回填；`DomainTransaction` 新增 `listWorkspacePatches`/`saveWorkspacePatch`（单事务 upsert）。`WorkspacePatchService` 构造期先写入缺失批次，再以持久日志为准加载并重新校验：记录结构无效 `internal_error`、批次重复 `internal_error`；阶段推进保存成功后才替换内存（单批次上限 256 KiB，超限 `payload_too_large`）。重启后保留逐文件阶段与批次状态，已完成文件仍拒绝回退阶段。只存路径、前后摘要与阶段，不存文件字节或用户内容；仍不替换文件、不操作 git。迁移/回退用例同步到 v35 并 DROP 新表；真实替换仍须点名工作区与批次。

116. S1 切片 7：工作区补丁日志的本机只读页。`WorkbenchService` 新增可选 `workspacePatches` 与 `listWorkspacePatches`/`getWorkspacePatchPage`/`getWorkspacePatchDetailPage`：未装配返回固定空视图（`total=0`、`real_execution="not_run"`），锁定页不含批次；列表只显示批次标识、状态、文件计数与 `grants`，详情只显示状态、计数与（可选）回退结论。页面不含文件内容、摘要或路径清单，无表单或脚本，不提供预检、替换、恢复或回退执行入口。无表/迁移，schema 仍为 35；不改变预检、阶段推进或恢复/回退规则。手机端不开放该入口。

117. LATER-02 收尾：证据绑定请求声明的固定工具链。`improvementRequestSchema` 新增可选 `toolchain_digest`；`IMPROVEMENT_EVALUATION_REJECTION_REASONS` 新增 `toolchain_mismatch`。`evaluateImprovementEvidence` 增加 `expectedToolchainDigest` 参数：请求未声明或与证据不一致即 `toolchain_mismatch`，校验顺序在 `checklist_mismatch` 之后、`duplicate_check` 之前。`ImprovementCandidateService.recordEvaluation` 与加载期复核都传入请求的工具链摘要，避免用另一工具链的通过证据判定候选。请求未声明工具链时一律拒绝（无法核对），不默认放行。无表/迁移，schema 仍为 35；不改变清单、检查项与工件摘要规则。演示与测试请求补 `toolchain_digest`，新增 1 项不一致/未声明用例。

118. LATER-01 收尾：候选登记受请求轮数预算约束。`ImprovementCandidateService.register` 在重复检查之后、容量检查之前新增轮数门：已登记候选数达到请求 `budget.max_rounds` 即返回 `budget_exhausted` 且零写入（§7.2“达到预算即停止，不无限循环”）。此前 `max_rounds` 只在只读 `budget` 视图中使用，登记路径不受约束。顺序固定：请求已停止 `budget_exhausted` → 重复 id/revision `precondition_failed` → 轮数 `budget_exhausted` → 容量 `capacity_exceeded`。拒绝不写工作区、不递增 revision。无表/迁移，schema 仍为 35；不改变候选范围、证据或停止规则，也不自动触发停止登记。

119. LATER-02 收尾：证据绑定请求声明的固定 fixture。`improvementRequestSchema` 新增可选 `fixture_digest`；`IMPROVEMENT_EVALUATION_REJECTION_REASONS` 与 `IMPROVEMENT_ISOLATION_REJECTION_REASONS` 各新增 `fixture_mismatch`。`evaluateImprovementEvidence` 增加 `expectedFixtureDigest` 参数（顺序在 `toolchain_mismatch` 之后、检查项之前），`evaluateImprovementIsolation` 增加同名参数（顺序在 `artifact_mismatch` 之后、边界检查之前）；请求未声明或与证据不一致即拒绝。`recordEvaluation`、`recordIsolation` 与加载期复核都传入请求 fixture 摘要。请求未声明 fixture 时一律拒绝（无法核对），不默认放行。无表/迁移，schema 仍为 35；不改变清单、检查项、工件摘要或隔离边界规则。演示与各请求 fixture 补 `fixture_digest`；新增 2 项用例（评估与隔离各一）。

120. S1 切片 8：补丁批次中断登记与阶段门。新增 `WORKSPACE_INTERRUPT_REASONS`（`external_edit`/`write_failed`/`host_shutdown`）、`workspacePatchInterruptInputSchema` 与 `WorkspaceInterruptResult`；拒绝原因新增 `batch_not_applying`/`batch_already_interrupted`。`WorkspacePatchService.interrupt` 只改批次状态：`external_edit`/`write_failed` 标 `recovery_required`，其余标 `interrupted`；重复中断或未知批次拒绝；不恢复、不回退、不重放，已应用文件保持原状。`stageFile` 新增阶段门：`prepared` 首次推进即进入 `applying`，`applying` 可继续，`applied`/`interrupted`/`recovery_required` 一律拒绝（前者 `batch_not_applying`，后者 `batch_already_interrupted`），避免中断后继续覆盖或已完成批次被改写。中断状态持久化并在重启后保留。无表/迁移，schema 仍为 35；不替换文件、不操作 git。

121. S1 切片 9：补丁批次恢复处置登记。新增 `WORKSPACE_RESOLUTION_ACTIONS`（`abandon`/`require_reapproval`/`manual_review`）、`workspacePatchResolutionInputSchema`（`batch_id`/`action`/当前 `approval_digest`/`policy_digest`）与 `WorkspaceResolutionFinding`/`WorkspaceResolutionResult`。`WorkspacePatchService.resolve` 只登记结论：未中断批次 `batch_not_interrupted`、未知批次 `unknown_batch`；原批准或策略已变化且动作不是 `abandon` 时返回 `reapproval_required`（§6.3“恢复/回退按日志绑定原批准及当前策略，必要时重新批准”）。处置不重放补丁、不写文件、不恢复旧权限；`reapproval_required` 只说明继续推进必须先重新批准，不自动批准。无表/迁移，schema 仍为 35；不替换文件、不操作 git。**（2026-11-17 修正：本切片的 `resolve` 实际未写入批次日志，且对批准/策略变化返回 `reapproval_required` 拒绝而非登记结论，与“只登记结论”不符。切片 11 已改为写入日志并派生标记。）**

122. S1 切片 10：补丁批次回退结论登记。批次记录新增可选 `rollback`（`state`/`restore_count`/`keep_count`/`recorded_at`），严格校验计数之和等于文件数、`rolled_back` 必须零保留、`rollback_blocked` 必须至少一个保留（`invalid_rollback_count`/`invalid_rollback_state`）；只存结论与计数，不存路径、字节或用户内容。`WorkspacePatchService.rollback` 在判定后写入批次日志：同一批次只登记一次，重复 `already_rolled_back`；日志无已应用文件且观察也没有任何 after 字节时返回 `nothing_applied`，不把从未写入的批次报成回退受阻。`WorkspacePatchBatchView` 新增 `rollback_restore`/`rollback_keep`，详情页只显示状态与计数。回退仍只还原当前仍精确等于 after 的文件，发现用户修改即保留并整体标 `rollback_blocked`；`git_operations` 固定为 `none`，`real_execution` 固定为 `not_run`。无表/迁移，schema 仍 35；不替换文件、不操作 git、不撤回远端效果。

123. S1 切片 11：补丁批次处置结论持久化。批次记录新增可选 `resolution`（`action`/`reapproval_required`/`recorded_at`）；`WorkspacePatchService.resolve` 在状态门之后写入日志，同一批次只登记一次（重复 `already_resolved`），拒绝原因由 `reapproval_required` 改为 `already_resolved`。`reapproval_required` 改为登记事实：原批准或当前策略摘要不一致即 `true`，`abandon` 表示不再推进故恒为 `false`；不再用拒绝代替登记。`WorkspacePatchBatchView` 新增 `resolution_action`/`reapproval_required`，详情页显示处置与是否需要重新批准。结论重启后保留；仍不重放补丁、不写文件、不改写原批准或策略摘要。无表/迁移，schema 仍 35。

124. S1 切片 12：补丁批次回退后的阶段与预检门。修正切片 10 的漏洞：`rollback` 登记结论后批次状态不变，`stageFile` 仍可继续推进，等于回退后又重新应用。`stageFile` 在状态门之前先检查回退结论，命中返回 `already_rolled_back`（该拒绝原因此前已定义但从未使用）；`preflightWorkspacePatch` 新增同顺序检查，批次即使仍为 `prepared`（崩溃窗口内已登记回退）也以新增原因 `already_rolled_back` 阻断，`writes="none"`。构造期 `persistAll` 改为显式解析：已存日志不是合法 JSON 时 `internal_error` 失败关闭，不再抛原始 `SyntaxError` 或按“无记录”覆盖写入。无表/迁移，schema 仍 35；仍不替换文件、不操作 git。

125. S1 切片 13：补丁批次准备登记。§6.3 第 1 点要求“先在独立暂存区生成完整目标字节，持久记录本批意图；意图写入失败时目标工作区零写入”，此前批次只能由构造参数种入，服务没有准备入口。新增 `workspacePatchPrepareInputSchema`（批次标识 + 批准/策略/基线摘要 + 逐文件路径、存在性与前后摘要，重复路径 `duplicate_path`、before 摘要不一致 `invalid_before_digest`）与 `WorkspacePatchPrepareResult`；`WorkspacePatchService.prepare` 只登记意图：重复批次 `batch_exists`、超 64 批 `capacity_exceeded`，成功进入 `prepared` 且 `writes="none"`。保存失败直接抛出且不进入内存，调用方不得开始替换，从而保证“持久意图写入失败时目标工作区零写入”。不接收字节、不写暂存区、不替换文件；准备后仍须显式 `stageFile` 推进。无表/迁移，schema 仍 35。

126. S1 切片 14：阶段推进绑定提交后字节。§6.3 第 2 点要求“每个文件提交前复核当前字节与预期，持久记录逐文件阶段”。此前 `stageFile` 只收批次与路径，任何调用方都能在未替换、未比对的情况下把文件标成 `applied`，日志因此不可信。`workspacePatchFileStageInputSchema` 新增必需 `observed_digest`；`stageFile` 在状态门之后、写阶段之前比较它与本批 `after_digest`，不等即返回新增拒绝原因 `stage_digest_mismatch` 且零写入、零推进。缺失该字段按严格 schema `invalid_request`。不读取文件：摘要由宿主在提交后观察并报告。无表/迁移，schema 仍 35。

127. LATER-05 切片 6：云草稿映射绑定宿主登记的本地 revision 与内容摘要。此前 `validateCloudDraft` 只比较 `local_draft_id` 与账户，从不核对声明里的 `local_revision`/`local_content_digest` 是否等于宿主登记的绑定，调用方可以自报本地摘要等于远端摘要，从而绕过 `remote_drift`。新增拒绝原因 `local_revision_stale`/`local_content_mismatch`，顺序为 本地草稿存在 → 账户一致 → 本地 revision → 本地内容摘要 → 操作开放 → 远端标识复用 → 删除需确认 → 远端漂移。仍只比较声明与摘要，不调用远端 API、不读写正文。无表/迁移，schema 仍 35。

128. LATER-05 切片 7：邮件变体去重与 reply 单人约束。`recipients` 与 `attachment_digests` 此前不去重，同一 `recipient_ref` 重复出现会被计入收件人数，派发时可能重复投递；`reply` 只要求收件人来源单一，未限制人数。新增拒绝原因 `duplicate_recipient`/`duplicate_attachment`，顺序为 能力 → 重复收件人 → 重复附件 → 来源 → 线程 → 主题 → 披露范围 → 收件人 → 正文来源；`reply` 收紧为恰好一位 `source_sender`，多人回复必须走 `reply_all` 并显式声明。仍只校验声明与摘要：不读正文、不查联系人、不连账户、不建计划、不派发。无表/迁移，schema 仍 35。

129. S1 切片 15：声明式映射必须覆盖全部目标字段。`declarativeMappingSchema` 此前只校验目标不重复，未要求覆盖 `title`/`course_id`/`due_at` 三项；缺项的映射可以正常登记，但每次 `apply` 都必然失败，而且被误报成 `missing_source_field`（即使三个来源字段都在）。新增 `target_missing` 校验，缺任一项在构造期 `invalid_request`；`domain/declarativeMapping.ts` 中“目标未全覆盖”的分支改为只拦截绕过 schema 的手工映射，并注明正常路径不会到达。仍只做白名单归一，不执行表达式、不联网、不写业务表。无表/迁移，schema 仍 35。

130. S1 切片 16：课程适配器候选的能力白名单与只读能力要求。此前 `capabilities` 只对照禁止清单，未列出的任意标识（如 `email.send`、`device.register`）都会原样通过，属于失败开放；同时不声明 `course.read` 也算合格。新增 `COURSE_READ_ALLOWED_CAPABILITIES=["course.read"]` 与拒绝原因 `capability_not_allowed`/`read_capability_missing`，校验顺序为 重复方法 → 重复证据 → 协议外方法 → 禁止能力 → 白名单外能力 → 缺只读能力 → 缺方法 → 缺证据。仍只登记声明：不生成代码、不构建、不运行、不注册连接器、不联网。无表/迁移，schema 仍 35。

131. LATER-01 切片 11：候选 diff 只能触碰声明文件。此前 `diff` 只校验长度与控制字符，从不与 `files` 对照：diff 可以改动未声明的文件，审查包会展示这些改动，而批准绑定的文件清单里没有它们。新增 `diffFilePaths`（解析 `--- a/<path>` / `+++ b/<path>`，`/dev/null` 不产生路径）与拒绝原因 `diff_path_invalid`（绝对路径、反斜杠、`..`、超长）和 `diff_file_not_declared`；校验位置在文件清单检查之后、权限检查之前。仍只比较声明与文本：不读取文件、不应用 diff、不构建/测试。无表/迁移，schema 仍 35。

132. LATER-02 切片 4：隔离证据绑定固定工具链并识别冲突拒绝项。`improvementIsolationEvidenceSchema` 一直有 `toolchain_digest`，但 `evaluateImprovementIsolation` 从不与请求比对（评估链已绑定、隔离链漏绑），宿主可用另一工具链的隔离证据判定候选。新增参数 `expectedToolchainDigest` 与拒绝原因 `toolchain_mismatch`，位置在 `artifact_mismatch` 之后、`fixture_mismatch` 之前；`recordIsolation` 与加载复核都传入请求工具链。另外同一 `surface` 既记 `allowed=true` 又记 `allowed=false` 时证据自相矛盾，新增 `denial_conflict`（在 `denial_missing` 之前），不再只看“存在拒绝项”就通过。仍只比较声明与摘要：不执行测试、不启动进程、不探测网络。无表/迁移，schema 仍 35。

133. S1 切片 17：恢复判定只对中断批次生效。`assessWorkspaceRecovery` 此前不检查批次状态，对 `prepared`/`applying`/`applied` 批次也逐文件判定并返回 `state="interrupted"`，等于把正常批次伪造成“中断待恢复”，下游会据此走恢复流程。新增 `state="not_interrupted"`：非中断批次返回空文件清单与全零计数，`reapply` 仍为 `not_run`；只有 `interrupted`/`recovery_required` 才做逐文件判定。仍只读日志与观察，不重新执行补丁。无表/迁移，schema 仍 35。

134. LATER-03 切片 12：任务固定复用同一等级集合。`planExtensionTaskPin` 此前固定使用硬编码的 A 级集合，而 `activate`/`rollback` 使用宿主声明的 `allowedLevels`：宿主显式开放 B 级并注入验收门后，B 级槽位能激活却永远无法固定新任务，`pinTask` 恒返回 `level_not_allowed`。新增可选 `allowedLevels` 参数，`ExtensionActivationService.pinTask` 传入同一份 `this.allowedLevels`。默认行为不变（仍只 A 级）；不启动任务、不执行扩展、不改快照。无表/迁移，schema 仍 35。

135. LATER-05 切片 8：变体登记的能力门先于来源检查。`EmailVariantService.register` 此前先查来源是否存在，未登记即返回 `source_mismatch`，再交给规则层做能力检查：未开放的能力可以通过“来源未登记”与“来源不符”的响应差异探测哪些来源已登记。改为来源缺失也交给规则层，`validateEmailVariant` 接受 `source: EmailVariantSource | undefined`，顺序固定为 能力 → 重复收件人 → 重复附件 → 来源；`registerEmailVariant` 同步放宽签名。仍只校验声明与摘要，不读正文、不查联系人、不连账户、不建计划。无表/迁移，schema 仍 35。

136. LATER-01 切片 12：停止后隔离证据同样拒绝。文档写“停止后新的候选与证据一律拒绝”，但 `recordIsolation` 没有停止检查：请求停止后仍可登记隔离证据，而隔离证据正是审查就绪门的两个前提之一，等于停止后还能继续推进评估链。`recordIsolation` 在规则校验之后、重复检查之前加入与 `recordEvaluation` 相同的停止门，返回 `precondition_failed` 且零写入。仍不执行测试、不启动进程、不探测网络。无表/迁移，schema 仍 35。

137. S1 切片 18：已完成批次不能标成中断。`interrupt` 此前只拒绝已中断批次，对 `applied` 批次仍可写入 `interrupted`/`recovery_required`，等于把正常完成伪造成待恢复，下游会据此走恢复或回退。新增拒绝原因 `batch_already_applied`，位置在重复中断检查之后；已完成批次状态与逐文件阶段保持原状。仍只改状态：不恢复、不回退、不重放。无表/迁移，schema 仍 35。

138. LATER-03 切片 13：意图标识在全部槽位内唯一。加载期按全局唯一校验（`settle` 也只按标识查找），但 `activate`/`rollback` 只在当前槽位内查重：跨槽位复用同一 `intent_id` 会被接受并持久化，重启即构造期 `internal_error`，结算也可能落到错误槽位。新增 `intentExists` 遍历全部槽位，`activate`/`rollback` 改用它。仍只登记意图与切换快照：不安装工件、不启动实例、不执行扩展。无表/迁移，schema 仍 35。

139. LATER-04 切片 3：B 级验收记录在加载期重跑域校验。`ExtensionAcceptanceService.load` 此前只比对持久记录里的 target 与登记是否一致，从不重新校验 `acceptance` 本身；改进候选与 C 级变更台账加载时都会重跑域规则。被篡改或损坏的行因此可绕过七类边界、等级与权限检查，直接让就绪视图 `ready=true`，而 `isReadyForArtifact` 正是 B 级激活的解锁条件。新增加载期 `validateExtensionAcceptance`，不通过即 `internal_error` 失败关闭。仍不构建、不运行、不启动进程、不探测网络。无表/迁移，schema 仍 35。

140. LATER-04 切片 4：C 级审查记录在加载期重跑决定自洽校验。`ExtensionChangeService.load` 只比对 `change_digest`，不重跑 `validateExtensionChangeDecision`：被篡改的记录可以是“批准但带拒绝原因”或“拒绝但无原因”，绕过写入期的自洽规则，只读视图会据此显示矛盾状态。加载期改用同一校验函数，不通过即 `internal_error`。仍不构建、不部署、不启用、不改权限。无表/迁移，schema 仍 35。

141. LATER-01 切片 13：加载期校验候选重做链。重做关联只在 `register` 时校验（旧候选存在、已拒绝、尚无重做版本），加载期只检查自引用：被篡改的持久记录可以让 `supersedes_candidate_id` 指向未拒绝的候选，或让同一旧候选出现多份重做，重启后这些矛盾状态会被原样接受。加载期新增三项检查：目标存在且非自引用、每个旧候选至多一份重做、被替代的旧候选确有拒绝决定；任一不满足即 `internal_error`。仍不读文件、不应用 diff、不构建/测试。无表/迁移，schema 仍 35。

142. S1 切片 19：回退区分“从未应用”与“用户修改”。`assessWorkspaceRollback` 此前把除 after 之外的一切都记进 `keep_modified`：仍为 before 的文件（本批从未应用）也被算作“用户修改”，整体标 `rollback_blocked`，把一个干净的回退报成受阻。新增 `not_applied` 清单与 `not_applied_count` 计数：仍为 before（或新增文件仍不存在）归入未应用，只有第三种内容才算修改；`rolled_back` 只在 `keep_modified` 为空时给出。批次记录的回退计数自洽校验同步改为三类之和等于文件数。仍只读日志与观察，不操作 git。无表/迁移，schema 仍 35。

143. S1 切片 20：回退视图补齐未应用计数。切片 19 新增了 `not_applied` 分类与 `not_applied_count`，但 `WorkspacePatchBatchView` 只投影 `rollback_restore`/`rollback_keep`，详情页也只显示两项——回退结论的三个计数在只读入口缺一个，读者无法区分“未应用”与“已回退”。视图新增 `rollback_not_applied`，详情页显示“未应用 N”。仍只读，不提供执行入口；不含路径或内容。无表/迁移，schema 仍 35。

144. LATER-05 切片 9：修改远端草稿同样要求远端已确认。`update` 与 `delete` 都作用于已有远端草稿，但此前只有 `delete` 要求 `state="confirmed"`：`update` 在 `declared`（远端尚未确认存在）状态下也能通过，等于“尚未创建就去修改”。新增拒绝原因 `update_requires_confirmation`，与删除同级；`confirmed` 下仍允许。仍只校验声明与摘要，不调用远端 API、不读写正文。无表/迁移，schema 仍 35。

145. LATER-04 切片 5：验收就绪视图分开报告缺项与等级不足。`describeExtensionAcceptance` 此前只要 `pending_areas` 非空就同时推入 `area_missing` 与 `level_insufficient`：只声明了部分边界时也报“等级不足”，无法区分“该补声明”与“该补实测证据”。改为分别判断：`pending_areas` 中有完全未声明者才报 `area_missing`，有已声明但等级为 `declared` 者才报 `level_insufficient`，顺序不变。`pending_areas` 与 `ready` 语义不变。仍只读已登记验收，不构建、不运行、不探测网络。无表/迁移，schema 仍 35。

146. S1 切片 21：已回退批次不能再标成中断。`rollback` 只写回退结论、不改批次状态，而 `interrupt` 只检查中断态与已完成态：一个已回退但仍为 `prepared` 的批次可以被再标成 `interrupted`，把回退后的事实伪造成“中断待恢复”。`interrupt` 新增回退结论检查，命中返回 `already_rolled_back`（顺序：未知 → 已中断 → 已完成 → 已回退）。仍只改状态：不恢复、不回退、不重放。无表/迁移，schema 仍 35。

147. S1 切片 22：观察清单拒绝重复路径。恢复、回退与预检都把观察装进 `Map` 取摘要：同一路径出现两次时后者静默覆盖前者，等于用数组顺序消解冲突证据——同一文件报 before 与 after 会按顺序得出相反结论。新增 `workspacePatchObservationsSchema`：路径不得重复（`duplicate_observation`），上限 64；三处输入统一使用。仍只比较宿主报告的摘要，不读取文件。无表/迁移，schema 仍 35。

148. S1 切片 23：回退结论与处置结论互斥。`rollback` 与 `resolve` 各自只检查自己的结论：已回退的批次仍可再登记处置结论，两个终态并存，恢复视图随后无法表达“这批到底是被放弃还是被回退”。`resolve` 新增 `already_rolled_back`，位置在状态门之前（崩溃窗口内批次仍为 `prepared` 时也能正确报出），顺序为 未知 → 已回退 → 未中断 → 已处置。仍只登记结论：不重放补丁、不写文件。无表/迁移，schema 仍 35。

149. LATER-03 切片 14：快照 generation 必须与意图历史自洽。加载期校验了记录格式、标识唯一与任务 generation 上界，但没有校验快照本身：被篡改的 `generation` 可以指向一个从未存在过的版本，结算与回退随后都会以不存在的版本为基准。新增加载期检查：`generation ≥ 1` 时必须存在某条意图的 `target_generation` 等于该值，否则 `internal_error`。仍只读快照与历史：不安装工件、不启动实例。无表/迁移，schema 仍 35。
150. AUDIT-26：迁移顺序与中断恢复。`MIGRATIONS` 声明表按 `version` 排序执行，不再依赖书写顺序；新增 `additive` 标记，只有“只新增表/索引”的迁移允许在更高版本已提交后补放，其余缺口一律 `internal_error` 要求人工核对。`schema_migrations` 改为读取全部版本集合，未知版本记录失败关闭，不再把 `MAX(version)` 当作完整迁移。`extension_slots` 等 32–35 迁移标为 `additive`。无表/迁移变更，schema 仍为 36。

151. AUDIT-27：扩展任务标识跨历史唯一。`pinTask` 的重复检查改为槽位内全部历史任务标识（含已释放），与加载期唯一性检查一致；`pin→release→pin` 返回 `duplicate_task` 且零写入。容量上限语义同步为“全部固定记录”。无表/迁移，schema 仍为 36。

152. AUDIT-28：槽位状态独立并发版本。`extensionSlotStateSchema` 新增 `revision`（schema **v36** `ALTER TABLE extension_slots ADD COLUMN revision INTEGER NOT NULL DEFAULT 0`）；`persist` 按 `expectedRevision` 做 CAS 并每次 +1，`saveExtensionSlot` 改为按 `revision` 列比较，首次写入仍要求 `generation=1`。停用、结算、任务固定不再与版本选择互相覆盖。schema 由 35 升至 **36**。

153. AUDIT-29：补丁观察区分未知与不存在。`WORKSPACE_RECOVERY_FILE_STATES` 新增 `unknown`，恢复判定用 `Map.has` 区分“未提供观察”与“观察到不存在”，并新增 `unknown` 计数；回退判定同样区分 `unknown`，`rolled_back` 只在无修改且无未知时给出；服务层在 `unknown` 非空时返回 `incomplete_observation` 且不写回退结论。观察清单另有路径唯一校验（`duplicate_observation`）。无表/迁移，schema 仍为 36。

154. AUDIT-30：diff 文件头覆盖无前缀格式。新增 `scanDiffHeaders`，支持 `a/`、`b/` 前缀与无前缀文件头，剥离 `\t` 时间戳尾注，重命名两侧路径都纳入声明检查；无法解析的 `---`/`+++` 行标记 `unrecognized` 并返回新增原因 `diff_header_unrecognized`，不再静默跳过。`/dev/null` 仍表示新增/删除。无表/迁移，schema 仍为 36。

155. AUDIT-31：评估清单版本与内容固定到请求与工作区。新增 `improvementChecklistDigest`（标识+版本+逐项检查与类别）；请求新增可选 `checklist_version`/`checklist_digest`，构造期与注入清单比对；持久工作区记录同两项，加载期不一致即 `precondition_failed`，旧记录缺省时回落到请求声明。无表/迁移，schema 仍为 36。

156. AUDIT-32：B 级回退沿用宿主开放等级。`rollback` 调用 `planExtensionRollback` 时补传 `this.allowedLevels`，与激活、任务固定共用宿主声明；已开放 B 级的槽位可回退到受审旧工件，未开放等级仍 `level_not_allowed`。无表/迁移，schema 仍为 36。
157. AUDIT-33：MCP 停止任务归属。传输记录新增 `stop_task`：底层停止在未结算前只发一次，重复 `stop` 复用同一任务，不叠加同连接的清理调用；上层超时只表示“未确认”，记录与句柄保留并标 `failed/shutdown_degraded`；任务结算后清除，允许后续显式 stop 重新发起。无表/迁移，schema 仍为 36。

158. AUDIT-34：MCP 启停队列容量与入队期限。新增 `MCP_TRANSPORT_MAX_QUEUED=4` 与 `MCP_TRANSPORT_QUEUE_TIMEOUT_MS=20_000`；`exclusive` 按资源计数排队，超容量 `capacity_exceeded`，等待从入队时刻起算，超期 `deadline_exceeded` 且不再执行；构造函数新增可选 `queueTimeoutMs`。同时修正组合根把 `undefined` 传给带默认值参数、覆盖默认超时的问题。无表/迁移，schema 仍为 36。

159. AUDIT-35：认证主体绑定核验时的账户身份。会话新增 `verified_subject_digest`/`verified_connector_id`；投影时比较当前账户指纹与连接器，漂移即投影为 `changed` 并阻断读写，旧会话无绑定记录也失败关闭；`listMaintenance` 在既有事务内传入指纹以避免嵌套读取，读取失败按无法确认处理。无表/迁移，schema 仍为 36。

160. AUDIT-36：认证策略适用范围。新增可选 `strategyScopes`（策略 → 服务集合、可选连接器集合、用途集合），构造期要求指向已注册策略且不重复；注入后 `begin` 核对服务、连接器与用途，未登记组合 `precondition_failed`；未注入时保持既有行为。无表/迁移，schema 仍为 36。

161. AUDIT-37：回收终态登录挑战。`insertWebAuthnLoginChallenge` 在容量压力下先回收 `consumed`/`expired` 终态行（按签发时间最旧优先，单次至多容量的 1/4），`issued` 行一律不动；被回收的旧断言随后报 `precondition_failed` 而非 `challenge_expired`，仍满足“旧断言不能重新消费”。只在压力下回收，保留“被新挑战替代即过期”的既有语义。无表/迁移，schema 仍为 36。

162. AUDIT-38：预算顺延后重查静默。`planNotificationSchedule` 在 `daily_budget` 把投递推进到次日 UTC 零点后，若结果仍晚于当前时刻则再查静默时段并顺延，`reason` 更新为 `quiet_hours`；沿用既有最大顺延天数与预算口径，不重建调度器。无表/迁移，schema 仍为 36。

163. AUDIT-39：顺延通知不阻塞后续即发通知。端口新增 `listRelayableOutbox(limit, now)`，存储侧用 JOIN `deliveries` 在限量**之前**排除 `retry_wait` 且 `next_retry_at > now` 的项；`relay` 改用它，队首被未来通知长期占用时后续就绪项仍能推进，且不放大全表读取。无表/迁移，schema 仍为 36。

164. AUDIT-40：崩溃投递恢复覆盖第 101 条以后。端口新增 `listDeliveriesByState(state, limit, cursor?)`，按 `(updated_at, delivery_id)` 游标有界推进；`recoverDeliveries` 分页（每页 100、最多 200 页）而不是取“最早 N 条历史”，已完成记录不再挤占窗口。无表/迁移，schema 仍为 36。

165. AUDIT-41：截止字段独立校验。`applyTransform` 返回判别结果后，`due_at` 无论何种变换都再走 `parseDeadline`：先检查日历合法性（拒绝 2 月 30 日、4 月 31 日等自动顺延），再要求显式时区；`identity`/`trim` 不能绕过。合法闰日与偏移仍可用，不猜本机时区。无表/迁移，schema 仍为 36。

166. AUDIT-42：统一认证到期与刷新语义。新增 `refresh_required` 会话状态与 `authExpiryOutcome`：访问令牌过期但策略声明刷新且材料仍带刷新令牌时只关闭授权、保留材料，`refresh` 可沿既有路径换新令牌回到 `ready`；只有不可恢复的失效才转 `reauth_required`。换到新令牌后清除 `token_expired` 诊断。`dispatchAuth` 的状态优先级加入该态（仍不是写授权）。`getStatus` 不再夺走合法刷新机会，查询与直接刷新结果一致。无表/迁移，schema 仍为 36。

167. AUDIT-43：映射变换结果改为判别联合。`TransformResult` 为 `{ok:true,value}` / `{ok:false,reason}`，不再用与普通文本冲突的 `"invalid"`/`"missing_timezone"` 哨兵；同名文本可作普通字段值，真正的非法日期仍返回原稳定错误码。无表/迁移，schema 仍为 36。

168. AUDIT-44：映射条数与草稿缓存有界。`DeclarativeMappingService` 构造期即按 `DECLARATIVE_MAX_MAPPINGS` 拒绝超限声明（不静默截断）；去重摘要缓存上限 `DECLARATIVE_MAX_DRAFT_CACHE=256`，满额后不淘汰、只置 `cacheFull` 并在视图报 `draft_cache_full`，旧草稿不会因淘汰被再次接受。无表/迁移，schema 仍为 36。

169. AUDIT-45：替换设备凭据后失效旧手机会话。`SessionRecord` 记录签发时的 `credential_ref`，`authenticate` 返回它；`DeviceApprovalService.assertSessionCredential` 与设备当前 `credential_ref.object_id` 比较，`mobileHttpHandler.requireSession` 与 WebAuthn 登录会话签发处接线。A 登录后换成 B，A 的旧 Cookie 读取失败，B 可重新登录；正常签名计数更新不视为换钥。无表/迁移，schema 仍为 36。

170. AUDIT-46：邮件变体来源集合由宿主绑定。`EmailVariantSource` 新增可选 `sender_ref`/`recipient_refs`；规则层要求 `source_sender` 等于 `sender_ref`、`source_recipients` 命中集合，不能仅凭标签证明合法。伪标的第三方被拒绝，合法 reply/reply_all 与显式 forward 仍可登记；仍零账户读取、零真实派发。无表/迁移，schema 仍为 36。

171. AUDIT-47：超时后保留在途写占位。`ActionDispatchHost` 新增 `unsettled` 计数：`dispatch` 在账户锁内 +1，底层 Promise 真正结算才递减并释放；上层超时后同账户新写返回 `precondition_failed`，结算后恢复，且不因仅有 unknown 历史永久冻结账户。`hasUnsettledWrite` 供只读核对。无表/迁移，schema 仍为 36。

172. AUDIT-48：过期批准可显式续签。`social_react`/`message_send` 的幂等短路新增“旧批准仍在期限内”条件；计划未过期且未派发时，重复 `approve` 沿既有签发路径重验载荷/账户，更新期限、revision 与一次性绑定。跨批准期限后可完成一次派发，有效批准重复请求仍幂等，已写意图仍拒绝重批，不自动续签。无表/迁移，schema 仍为 36。

173. AUDIT-49：飞书同签名请求可幂等恢复。`checkSignature` 只判重、不登记；`handle` 在持久受理成功后登记 nonce 并按需淘汰最旧项。事务失败不占用 nonce，同一签名/nonce 可重投进入既有事件去重；冲突载荷仍拒绝。不新增持久重放框架，不放宽签名与时间窗。无表/迁移，schema 仍为 36。

174. AUDIT-50：事实停止使用后仍可删除本地值。`suppressFact` 对 `state="suppressed"` 幂等返回原条目（不再推进版本），`forget` 的 `stop_use → delete_local` 不再被状态机拒绝；值对象与索引被清除、抑制墓碑保留，旧候选不可复活，错版本仍拒绝。不宣称物理擦除或远端删除。无表/迁移，schema 仍为 36。

175. AUDIT-51：删除外部收集项后同版本重读不复活。`forgetInboxItem` 额外写 `source` 墓碑（连接器 + 来源键）；`applyExternalInboxContent` 在落正文前检查该墓碑，同账户/连接器/来源的同版本重读返回 `revision_conflict`，其他来源正常受理，新版本仍按既有规则更新。无表/迁移，schema 仍为 36。

176. AUDIT-52：修订或拒绝后失效旧搜索内容。`commitments.update` 在标题/下一步/等待对象变化时、`facts.reject` 在拒绝后，于同一事务内 `deleteSearchDoc`；查询不再返回旧正文，正常重建后可检索新内容，遗忘抑制不被解除。新增 1 项集成用例。无表/迁移，schema 仍为 36。

177. AUDIT-53：上传统一预检按本次文件判断。`DispatchReadiness.assertReady` 新增可选 `fileIndex`；课程上传台账用 `findCourseUploadDispatchByPlanFile` 只判断本次文件，其他文件已派发不再误判为整计划已开始；课程上传派发传入 `file_index`，逐文件唯一派发与独立批准消费不变。无表/迁移，schema 仍为 36。

178. AUDIT-54：课程读回对象身份必须匹配请求。`readSubmissionChecked`/`readAssignmentChecked` 在返回前比较 `remote_course_id`/`remote_assignment_id` 与请求，不一致抛 `connector_response_invalid`；连接器结果仍只是数据，不能用另一作业的状态证明本次作业。无表/迁移，schema 仍为 36。

179. AUDIT-55：飞书回调正文读取有界。`readBodyCapped` 在既有字节上限之外增加总读取期限（`FEISHU_BODY_TIMEOUT_MS=5_000`），用 `Promise.race` 超期取消读取并释放归属，映射为 `invalid_payload`；正常 JSON、超限提前取消、签名与重投语义保持，只用 Request/Stream。无表/迁移，schema 仍为 36。

180. AUDIT-56：soak 报告使用真实计数。端口新增 `countOutboxByState(state)`（`SELECT COUNT(*) ... WHERE state = ?`）；`r10LiveSoak` 的健康与收尾报告改用 `countDeliveries()` 与 `countOutboxByState("pending")`，不再用被 100 条上限截断的列表长度。新增 2 项存储用例，验证超过上限时计数准确且列表仍截断。无表/迁移，schema 仍为 36。

181. §9.1 改进候选审查批准：`ImprovementCandidateService.approveCandidate`/`approveForDevice` 新增正向审查批准。前提为候选已通过评估、已有隔离边界证据、尚无任何决定且请求未停止；`improvementApprovalDigest` 绑定候选工件（文件清单/diff/权限增删/依赖）、评估证据（清单/版本/工具链/fixture/逐项结果）与隔离证据（四类边界与拒绝项），任一变化都会改变摘要。批准同时签发期限（1 小时）与一次性 nonce 引用（private `approval_nonce` 对象），只保存引用不保存明文。`ImprovementDecision` 改为 `rejected | approved` 判别形态：拒绝带原因、无摘要/期限/nonce；批准相反，持久 schema 用交叉 refine 拒绝两种形态混杂。加载期重算联合摘要，被篡改的批准以 `internal_error` 失败关闭。列表/保留视图新增 `approved` 计数与 `approved` 保留状态，审查就绪门新增 `approved` 阻断项（批准后不再重复进入审查门）；工作台与手机页显示批准摘要、期限与“仅审查批准，不等于激活或部署”。手机新增 `POST /mobile/improvement/{candidate_id}/approve`，与拒绝同走已配对会话、同源 Origin 与 CSRF，URL id 覆盖请求体；批准后仍无激活/部署入口。回执固定 `grants="review_only"`、`activation="not_run"`、`real_execution="not_run"`。仍不读文件、不应用 diff、不构建/测试、不激活、不部署、不调用连接器；无表/迁移，schema 仍为 36。

182. §9.1 批准期限与重新审查：`improvementApprovalExpired(expiresAt, now)` 按 `now >= expires_at` 判定失效，无法解析的期限同样按已过期处理（失败关闭），只比较传入值。`ImprovementCandidateService` 新增 `effectiveDecision`：拒绝永久有效，批准只在期限内有效；过期批准保留在持久记录中作为历史，但不再参与列表/保留状态、审查包投影与再次批准的前置判断。过期后候选回到 `awaiting_review`（`review_ready=true`、`review_blockers=[]`），可按同一工件摘要重新签发批准；重启后仍按新期限判断，不会把过期批准“复活”。拒绝决定不随期限失效，已拒绝仍不能改为批准。仍不读文件、不应用 diff、不构建/测试、不激活、不部署；无表/迁移，schema 仍为 36。

183. 保留期计划真实计数：`RetentionPlanner` 的投递类此前用 `listDeliveries(100)` 过滤计数，超过 100 条会把候选少报成 100（与 AUDIT-56 同类口径错误）。新增端口 `countTerminalDeliveriesBefore(state, cutoff)` 与 `oldestTerminalDeliveryAt(state, cutoff)`，按终态与 `updated_at < cutoff` 直接聚合，不读取载荷或收件人；计划器按三类终态（`delivered`/`failed`/`abandoned`）求和并取最老时间。计划仍只读、`delete_supported=false`、`auto_deleted` 语义不变。新增 1 项用例（150 条已送达 + 1 条 `retry_wait`，计划报 150 且最老时间为起点，同时对照列表仍截断在 100、`countDeliveries` 为 151）。无表/迁移，schema 仍为 36。

184. soak 建议计数真实化：健康文件与收尾报告的 `suggestions` 此前取 `scheduler.listSuggestions(ACTOR).length`，而该列表按 200 条上限截断（与 AUDIT-56 的投递/待发计数同类口径错误）。改为在同一只读事务内用 `tx.countSuggestions()` 取真实总数，与既有 `countDeliveries()`、`countOutboxByState("pending")` 合并成一次读取。新增 soak 用例：预置 1 个暂停策略与 250 条建议后启动注入运行时的 soak，`health.json` 与 `report.json` 的建议数均 ≥ 250（旧实现会报 200）。无表/迁移，schema 仍为 36。

185. §10 激活器复核审查批准：`ExtensionActivationService` 新增可选 `approvalVerified(slotId, artifactDigest, approvalDigest)`。注入后，`activate` 在规则计划通过后、写入前复核；`rollback` 对 `rollback_approval_digest` 同样复核。未通过返回新增原因 `approval_unverified`（激活与回退原因表各追加一项，排在既有原因之后）且零写入——不落意图、不切快照、不消费任何批准。缺省不注入时保持既有组合根行为。配合 `ImprovementCandidateService.isApprovalCurrent(artifactDigest, approvalDigest)`（只读：同一工件摘要的候选存在、有效批准未被期限或新决定取代、nonce 对象仍可用），激活器不再只比较宿主登记的摘要字符串，而是按 §10“审批绑定最终构建工件摘要及版本”重新验证。仍不安装工件、不启动实例、不执行扩展、不读 diff 正文；无表/迁移，schema 仍为 36。

186. §9.1 过期批准可退回、旧 nonce 同事务清理：批准到期后列表与审查包已回到“无决定”（第 182 项），但 `rejectCandidate` 仍按 `decisions.has` 判断而报“已有审查决定”——界面给出退回入口却必然失败。`rejectParsed` 改用 `effectiveDecision`：只有**有效**决定阻止退回，过期批准允许被拒绝决定替换。重新批准与退回都在**单个事务**内完成“删除旧 `approval_nonce` 对象 + 写入新决定 + 保存工作区”，避免“nonce 已发但决定未写”或“旧 nonce 已删但新决定未落”的半状态；任一失败整体回滚。新增 1 项用例（期限内退回被拒、过期后退回成功、旧 nonce 不可读、`isApprovalCurrent` 转 false、列表计数正确）。无表/迁移，schema 仍为 36。

187. 改进审查界面与批准状态对齐：手机候选详情页此前固定声明“只读合成候选；不批准、不激活、不执行”，而第 181 项起该页已提供“批准此版本”按钮，文字与能力不符；改为“可在本页签发审查批准或退回，批准不激活、不部署、不执行”。手机候选列表与工作台保留摘要页此前只显示待审查/已拒绝/未评估计数，新增 `approved` 后不显示会让“已批准”看起来仍是待审查；两处摘要均补“已批准 N”。手机列表 JSON 与页面同源使用 `view.approved`，无新增接口。仍不激活、不部署、不执行、不删除工件；无表/迁移，schema 仍为 36。

188. §9.1 ActivationRecord 补操作种类与结算理由：`ExtensionActivationRecord` 新增可选 `operation`（`activate`/`rollback`，旧行缺省按激活读取）与 `settlement_reason`（复用 `EXTENSION_SETTLEMENT_REASONS`）。激活与回退分别写入 `operation`；`settle` 在更新记录时同时写入结算理由与 `settled_at`，重启后仍可审计“本次切换是激活还是回退、因何结算”。列表视图 `ExtensionActivationView` 透出最近记录的 `operation`/`settlement_reason`（只读，仍 `grants="none"`）。旧记录缺省字段按原样加载，不迁移、不回填。仍不安装工件、不启动实例、不执行扩展。无表/迁移，schema 仍为 36。

189. 扩展激活只读页透出操作种类与结算理由：第 188 项给记录与列表视图补了 `operation`/`settlement_reason`，但工作台与手机槽位页仍只显示状态、generation 与工件，读者无法在页面上区分“这次是激活还是精确回退、因何结算”。工作台 `renderExtensionActivationPage` 追加“操作 … · 结算 … · 结算于 …”（缺省字段不渲染），手机 `renderMobileExtensionPage` 追加“操作 … · 结算 …”。只读展示，不新增表单/脚本或写入口，仍不显示批准摘要、路径或内容。无表/迁移，schema 仍为 36。

190. §10.1 恢复核对区分激活与回退：`ExtensionRecoveryFinding` 新增可选 `pending_operation`，取自未结算记录的 `operation`（第 188 项）。未结算意图是激活还是精确回退，决定核对方向（确认新实例装载 vs 确认旧实例退出且旧工件可用）；只读提示，不改变处置建议本身。旧记录缺省 `operation` 时不伪造种类，无未结算意图时不带该字段。工作台与手机恢复页追加“未结算 activate|rollback”（缺省不渲染）。新增 1 项域用例（回退未结算给出 `rollback`、旧记录无字段、已结算无字段）。仍不停止实例、不重试、不重放批准、不重写快照；无表/迁移，schema 仍为 36。

191. §9.1 审查批准单次授权：`ImprovementDecision` 新增可选 `consumed_at`，`ImprovementDecisionView` 同字段；持久 schema 要求拒绝决定不得带该字段。`ImprovementCandidateService.consumeApproval(actor, artifactDigest, approvalDigest)` 只消费当前有效、摘要匹配且未消费的批准，重复消费与不匹配均 `precondition_failed`；只标记 `consumed_at`，不删除决定或 nonce。`isApprovalCurrent` 现在排除已消费批准，因此同一批准不能再授权第二次切换。`ExtensionActivationService` 新增可选 `consumeApproval(slotId, artifactDigest, approvalDigest)`，在激活与回退写入意图**之前**调用：批准先烧毁、再切换快照，后续写入失败也不允许同一批准复用（宁可重新审查）。缺省不注入时保持既有行为。工作台与手机审查页显示“尚未用于激活”或“已用于激活 …（单次授权）”。新增 1 项用例（消费后 `isApprovalCurrent=false`、重复消费失败、过期重批恢复一次机会）。无表/迁移，schema 仍为 36。

192. §9.1 审查批准绑定授权效果：`ImprovementDecision` 与 `ImprovementDecisionView` 新增可选 `effect`（当前仅 `review_only`，即仅允许按同一摘要复核一次版本切换）；持久 schema 要求拒绝决定不得带该字段，批准决定由 `approveParsed` 写入。`isApprovalCurrent` 与 `consumeApproval` 现在要求决定记录自身声明 `effect="review_only"`：缺字段的旧记录仍可加载并作为“已批准历史”显示，但既不能授权切换也不能被消费（失败关闭，须重新审查），避免后续代码把历史批准当成更宽的授权。审查包投影该字段。新增 1 项用例（篡改删除 `effect` 后 `isApprovalCurrent=false`、消费 `precondition_failed`、过期重审后恢复一次授权）。无表/迁移，schema 仍为 36。

193. §10.1 扩展槽位加载期校验意图历史逐级衔接与快照绑定：此前加载只要求每条记录 `target_generation = expected_generation + 1`，且历史中存在某条 `target_generation` 等于快照 `generation`。删除中间记录（快照仍是第 2 版）仍可加载，恢复核对会以跳级版本为基准；快照的工件与批准摘要和最后一条意图不一致时，台账会把另一个批准显示成当前工件的授权依据。现在 `ExtensionActivationService.load()` 额外要求：首条 `expected_generation = 0`、相邻记录首尾相接、最后一条的 `target_generation`/`artifact_id`/`artifact_digest` 与快照一致、快照 `approval_digest` 存在时与最后一条一致；已结算阶段（`active`/`not_switched`/`superseded`/`manual_review`）必须带 `settled_at`，否则 `internal_error`。不比较宿主当前登记目标，宿主升级批准后旧历史照常加载。新增 3 项用例。仍不安装工件、不启动实例、不结算、不改写历史；无表/迁移，schema 仍为 36。

194. §9.1 重做只接受已拒绝候选：此前 `register` 用 `decisions.has` 判断旧候选“已有决定”，加载期也只要求存在任意决定。有效批准甚至过期批准都会被当成重做依据，重做链因此可以指向仍在审查或已批准历史的候选，违背“rejected 后才允许重做”。现在登记要求旧候选决定为 `rejected`（拒绝永久有效，不需要期限判断），加载期同样要求被替代候选的决定为拒绝，否则 `precondition_failed`/`internal_error`。新增 2 项用例（有效批准与过期批准都不能重做、明确退回后可重做；伪造“重做自已批准候选”的持久记录后构造期失败关闭）。仍不改写旧工件、不删除决定、不自动退回；无表/迁移，schema 仍为 36。

195. §9.1/§9.2 失败评估证据必须可登记并阻断批准：此前 `recordEvaluation` 只接受全部通过的证据，failed/skipped 直接返回 `check_failed`/`check_skipped` 且零保存，审查包无法展示失败原因，候选也无法区分“未评估”与“评估失败”。现在域层拆为 `validateImprovementEvidenceShape`（候选/清单/工具链/fixture 绑定与完整性，允许 failed/skipped）与 `improvementEvidenceOutcome`（逐项汇总 `passed`/`failed_checks`/`skipped_checks`）；`recordEvaluation` 结构有效即登记并返回 `outcome:"failed"` 与计数。`ImprovementEvaluationStatus` 新增 `failed`；审查阻断项新增 `evaluation_failed`（顺序 not_evaluated → evaluation_failed → isolation_not_recorded → rejected → approved）。列表新增 `failed` 计数并从 `not_evaluated` 扣除；保留视图新增 `failed` 状态与计数（仍只允许人工清理）；审查包 evaluation 状态为 `ready_for_review|failed` 并带失败/跳过计数。批准入口与加载期都要求证据全部通过（伪造批准在加载期 `internal_error`）；失败候选仍可退回并重做。工作台与手机页显示“状态 failed · 失败 N · 跳过 M（不能批准）”，手机隐藏批准按钮。新增 4 项用例并改写 1 项。不执行测试、不读取报告正文；无表/迁移，schema 仍为 36。

196. §6.3 工作区补丁批次加载期校验状态与逐文件阶段自洽：此前构造与加载只跑 schema（重复路径、before 摘要、回退计数），不检查批次状态与文件阶段是否脱节；篡改记录可让 `applied` 批次仍有 pending 文件、`prepared` 批次已有 applied 文件，或给非中断批次挂处置结论，预检/回退/恢复会以不存在的进度为基准。新增域规则 `isWorkspacePatchConsistent`：`prepared` 全 pending、`applying` 部分应用（1..n-1）、`applied` 全应用、中断态不得全应用；处置结论只允许出现在中断态。构造期违反 `invalid_request`，加载期 `internal_error`。允许崩溃窗口里“日志仍 `prepared` 但已登记回退结论”的既有形态。新增 3 项用例。仍只登记结论，不替换文件、不操作 git；无表/迁移，schema 仍为 36。

197. §10.1 在途任务固定绑定实际切换工件：此前加载只校验 `generation ≤ 快照 generation` 与标识唯一，篡改的固定记录可以指向任意工件摘要而不被发现，宿主可能按不存在的版本运行任务。现在加载要求每份固定记录的 `generation` 必须对应一条激活/回退意图（`target_generation` 相等），且 `artifact_id`/`artifact_digest` 与该意图一致，否则 `internal_error`。正常 pin→release→pin 历史与既有数据仍可加载。新增 1 项用例（篡改后失败关闭、恢复摘要后可加载）。仍只读校验，不安装工件、不启动实例、不改写固定记录；无表/迁移，schema 仍为 36。

198. §9.1 审查包页面显示授权效果：第 192 项把 `effect` 写入决定记录与审查 JSON，但工作台与手机审查页仍只显示“仅审查批准”，页面读者看不到记录自身声明的效果，也无法区分旧记录。现在两页在批准态增加“授权效果 review_only”；缺省显示“未声明（旧记录，不可用于激活）”。手机批准后详情页可直接核对。新增 2 项页面断言。仍只读展示，不新增批准/激活入口；无表/迁移，schema 仍为 36。

199. NEXT-01 重启恢复手机 Pi 请求：schema 由 **36** 升为 **37**，只新增 `mobile_agent_requests` 与其设备时间索引。记录保存设备归属、请求状态、可选 run、原文/答复私有对象引用、输入模式、稳定错误码和时间；正文不入普通表列。服务启动时把没有当前 private run 可认领的 `accepted`/`queued`/`running` 记录置为 `interrupted`，不自动续跑或重发。完成时在同一事务内创建 `mobile_agent_response` 私有对象并写回终态；已完成结果可跨存储重开读取，旧中断请求不能补充、停止或由另一设备读取。新增 2 项恢复用例、既有手机请求/GATE-03 Pi 宿主/迁移 15 项定向回归，typecheck/build 通过；完整回归中的 7 个旧版本迁移夹具失败已按 v37 更新，受影响的 5 个文件 45 项随后全部通过。

200. 合成云文档按链接读取与显式收集：新增 `CloudDocumentReader` 窄只读端口、`FakeCloudDocumentReader` 与严格输入/预览契约。`SourceKind` 增加 `document`，`SourceRef` 与手机 Inbox 详情增加只由宿主适配器填写、经 HTTPS 校验并可移除 query/fragment 的 `source_url`。手机新增 `/mobile/documents/page`、`POST /mobile/documents/read` 和 `POST /mobile/documents/add`，均要求有效设备会话；写请求同时要求同源 Origin 与 CSRF。读取只返回当前预览，不写库；加入前重新读取 provider，并核对预览绑定的文档标识、版本与内容摘要，任一变化返回冲突。收集项按账户、连接器和文档标识去重，同版本同正文重复加入复用原项，新版本推进原收集项；正文只进入私密对象，日志不含标题或正文。无表/迁移，schema 保持 **38**；GATE-03 宿主仅在显式注入 reader 时装配入口。真实飞书用户授权、文档权限、撤销与真实原文接口仍未接入。

201. 合成会话按指定对象和时间窗读取：新增 `ConversationReader` 窄只读端口、`ConversationReadService` 与内存 faux provider。手机新增会话列表、分页读取和单条显式收集路由；单个时间窗最多 31 天，每页默认 20、最多 50 条，游标绑定会话和范围。服务端校验账户、会话、时间和内容摘要，去除页内重复消息；UI 再按消息标识去重。消息加入收集箱时重新读取并绑定原消息、时间和摘要，来源类型为 `message`，可保留经校验的 HTTPS 原文地址；重复加入复用 Inbox 项。无权限、需重新授权、账户撤销和服务不可用时分别返回既有错误，恢复后继续读取。GATE-03 仅在显式注入 reader 时开放入口；手机会话 10 项与宿主 15 项定向回归通过，无表/迁移，schema 仍为 **38**。真实飞书会话权限、分页和撤销尚未验收。

202. NEXT-11 切片 16：private Pi 本次创建的本地草稿直达原请求。`PrivateLaneToolContext` 增加仅由宿主提供的 `record_artifact` 回调；`prepare_private_email_draft` 成功写入后登记草稿类型、对象标识、revision 与时间，模型和工具结果仍看不到这些标识。schema 由 **38** 升至 **39**，新增 `mobile_agent_artifacts` 与请求时间索引；同一请求同一对象的重复登记幂等，外键随请求删除。`MobileAgentRequestService` 只在请求归属匹配且对象当前 revision 一致时写入；原请求 JSON 增加可选 `artifacts`，页面显示「本次完成」直达卡片，对象更新或删除分别显示已更新或不存在。跨重启读取、另一设备拒绝、工具结果和普通表不含收件人/主题/正文；仍不创建计划、批准、派发、通知或连接器调用。

203. NEXT-11 切片 17：本次结果扩展至待整理 Inbox 项。`capture_private_inbox_item` 写入成功后通过同一宿主回调登记 `inbox_item`、对象、revision 与时间；工具结果仍不返回 Inbox 标识或正文。原请求页用同一「本次完成」入口打开 `/mobile/inbox/{id}/page`，后续整理推进 revision 时显示已更新。schema 保持 **39**；不确认事务、写事实、创建计划/批准/派发或调用连接器。

204. NEXT-11 切片 18：本次结果扩展至个人事实候选。`propose_private_fact` 写入成功后登记 `fact`、对象、revision 与时间；工具结果仍不返回事实值、标识或来源标识。原请求页打开 `/mobile/facts/{id}/page`，手机用当前配对设备会话读取候选并提交带 `expected_revision` 的确认或忽略。确认追加设备来源并推进 revision；忽略保留值对象但推进状态和 revision。已忽略、停止使用或过期的事实在 JSON 和页面中都返回空值，不复用旧链接重新显示；其他状态仍可读到安全状态。schema 保持 **39**；确认只改变本地记忆状态，忽略不创建任务，均不创建计划、批准、派发、通知或连接器调用。

205. NEXT-11 切片 19：本次结果扩展至事务候选。`propose_private_commitment` 写入成功后登记 `commitment`、对象、revision 与时间；工具结果仍不返回标题、下一动作、项目、来源或事务标识。原请求解析时沿事务已关联的 Inbox 来源打开 `/mobile/inbox/{id}/page`，沿用既有候选确认，不新增另一套确认契约。事务确认推进 revision 后链接变为 stale；来源或事务不存在时标记 missing。schema 保持 **39**；不创建计划、批准、派发、通知或连接器调用。

206. NEXT-11 切片 20：private Pi 自然语言准备邮件发送预览。新增 private 工具 `prepare_private_email_action`，输入与 `prepare_private_email_draft` 相同，只接受收件人、主题和正文。宿主在唯一 active 邮箱下，同一事务写入本地 private 草稿与 `awaiting_approval` 的 `email.send` 计划；计划期限固定为 10 分钟，`operation_id` 绑定设备、请求和规范化输入，同一请求重试复用同一草稿与计划。`EmailDraftService.prepareProposedPlanForPairedDevice` 接收事务内计划构造回调，`ActionService.prepareFromDraftInTransaction` 与 `prepareFromDraft` 共用同一计划构造器；工具结果不含收件人、主题、正文、账户、草稿/计划标识或批准 nonce。宿主通过 `record_artifact` 登记 `action_preview + email_action + plan_id + revision`，原请求页直达 `/mobile/plans/{plan_id}/page`；计划 revision 改变后为 stale，删除后为 missing。创建预览不批准、不派发、不发通知或调用连接器；手机仍须独立批准最终版本并另行执行。schema 保持 **39**，无新表或迁移。

    新邮件草稿与发送预览可选 `request_attachments`。`file`、`output` 绑定本轮的名称与 1 基序号，`image` 绑定本轮原图序号。宿主只读取当前设备的原请求，在创建草稿的同一事务取得字节；文件分块、结果分块和内联对象使用同一选择。输入无文件路径或附件正文。重复选择拒绝，同一请求的重复调用复用相同附件摘要的草稿；已变化的字节不能覆盖原草稿。单附件 8 MiB、合计 16 MiB，沿用现有最终载荷、批准及单次派发。无数据库迁移。

    回复和转发工具同样可选 `request_attachments`，并可与 `source_attachments` 或 `include_source_attachments` 合用。原邮件和当前请求的附件合计最多 10 个，大小沿用同一邮件额度。原邮件引用只依据实际带上的原附件，`attachment_count` 返回最终预览里的总数量。

207. NEXT-06 切片 5：private Pi 自然语言每日/每周回顾。新增 `get_private_review`，只接受周期、可选来源与每来源上限；宿主固定当前配对设备、尾随窗口、`context_use` 用途和私密出口。工具复用 `ReviewService.getDeviceReview` 与确定性回顾，移除内部标识和事实原文；tombstone 或停止使用的事实只计入排除数量。真实 Pi SDK 1.5.2 + faux provider 验证模型自主选择，cloud provider、批准、派发、通知和连接器调用均为 0。schema 保持 **39**。

208. NEXT-11 切片 21：private Pi 自然语言准备飞书群消息回复。新增 `conversationReplyPreviewInputSchema` 与工具 `prepare_private_feishu_reply`；模型在 `search_feishu_group_messages` 命中后原样提交会话、消息、发送时间、内容摘要、搜索范围与最终正文，不能声明账户、平台、期限、批准或连接器。宿主重新读取原消息，复用 `ConversationReadService.prepareReply` 核对飞书主体、群聊类型、来源账户、时间与内容摘要，再通过既有 `MessageSendService.prepareVerifiedReply` 创建 10 分钟有效的 `awaiting_approval` 计划。搜索结果补 `content_digest`，与原消息详情使用同一摘要函数。工具通过 `record_artifact` 登记 `action_preview + message_send + plan_id + revision`，原请求页直达 `/mobile/message/plans/{plan_id}/page`；计划 revision 改变后为 stale，删除后为 missing。工具结果不含正文、账户、会话、原消息或计划标识，不批准、不派发、不发通知，也不调用消息写接口。schema 保持 **39**，无新表或迁移。

209. NEXT-11 切片 24：private Pi 自然语言准备飞书群消息发送。新增 private 工具 `prepare_private_feishu_message`，只接受 `conversation_id` 与最终 `body`，不能声明账户、平台、可见范围、期限或批准。宿主重新调用当前主体的可见群列表，目标必须仍是 `group`；随后以群列表快照摘要作为 `conversation_version`，通过 `MessageSendService.prepareVerifiedMessage` 创建固定 10 分钟有效的 `message.send` 计划。工具通过 `record_artifact` 登记 `action_preview + message_send + plan_id + revision`，原请求页直达既有消息最终预览；工具结果不含正文、群标识或计划标识。飞书写适配器新增 `POST /open-apis/im/v1/messages?receive_id_type=chat_id`，发送前和回读前都重新核验 user access token 的 `open_id`，只在响应群标识与计划一致时接受，并通过消息详情 GET 核对正文摘要和群。普通发送由 `options.feishu.message_send=true` 单独开放，读取或回复权限不会隐式授予；批准、单次派发、未知结果只读核对继续复用既有 `message_send`。schema 保持 **39**，无新表或迁移。

210. NEXT-11 切片 25：从已完成的手机请求继续追问。`POST /mobile/agent` 接受可选 `parent_request_id`，父请求必须由同一设备拥有且已经完成；已完成请求页提供「接着问 Pi」，续问页只生成新的请求标识。schema v40 为 `mobile_agent_requests` 增加可空父请求列，续问关联跨重启保留。执行时宿主沿父链读取最多 8 轮、最多 32,000 字符的用户原文和权威答复，作为明确标注的前文交给新的 private run；内部请求标识、提交前 handoff、工具结果与模型文字中的链接推断均不进入续问上下文。同一子请求只运行一次，非完成或跨设备父请求零写入，任一设备仍只能读取自己的请求链。该切片不自动批准、派发、通知或调用连接器。

211. NEXT-11 切片 26：private Pi 读取单个飞书群的有界上下文。新增工具 `read_feishu_group_messages`，只接受当前主体可见的群标识。Pi 可选择消息量 `limit`、传输页数 `max_pages` 与返回预算 `max_result_bytes`；宿主硬限制为最多 200 条、4 页、120 KiB 和 31 天，默认最近 7 天、100 条、4 页、120 KiB。宿主自动合并传输分页，单条最多 8 KiB。工具用于自然语言总结群内近期讨论，不替代关键词搜索；仍有未读页或结果被任一上限裁剪时返回 `truncated: true`。它不读取单聊、不开放任意地址、不写 Inbox、计划、批准或台账，也不调用外部写接口。schema 保持 **40**，无新表或迁移。

    交互工具 `read_feishu_group_attachment` 仅在宿主启用飞书资源读取时注册。必填 `group_id`、`message_id` 和 `resource_index`，均使用当前对话查阅结果提供的值。`operation="read"` 按已有附件参数读取文本、PDF、Office、ZIP 或把受支持的图片交给本机视觉；`operation="attach"` 把选中的原件登记为当前答复的结果。视觉输入至多 32 MiB，文件读取和回传至多 8 MiB。宿主先使用本轮查阅结果，再在 Pi 现有续问窗口内按从新到旧查找本任务已完成轮次的消息引用。成功使用的历史引用随当前答复保存，仍按原消息快照、当前设备和飞书资源权限读取。查询群消息仅返回元数据，无数据迁移。

    飞书原件引用在原请求私密对象中可附加 `resource_version`。它由适配器按附件标识计算，仅由宿主保存和传递。读取原群消息与下载前的资源定位都比较该版本。原请求缺版本或附件版本变化时，原文仍可查看，附件入口提示重新查阅。模型返回、流式事件和浏览器响应不包含该字段或原始附件标识。

    飞书富文本 `post` 中的 Docx 超链接经既有文档地址校验后，作为可选 `document_urls` 随关键词搜索和群上下文工具返回，移除 query 和 fragment 并去重。Pi 可将地址交给现有 `read_feishu_document`。`img` 节点的图片以原顺序登记为消息资源，相同图片标识只登记一次，保持现有消息资源上限与下载版本检查。文档与图片均按需读取。普通消息的返回契约和持久化格式不变。已保存的、含内嵌图片的旧富文本引用需重新查阅一次，以登记原件版本。

212. NEXT-11 切片 27：让数据读取工具按 Pi 的问题自主选择读取深度和返回预算。`search_feishu_group_messages` 新增 `max_groups`、`max_pages_per_group` 与 `max_result_bytes`，宿主在每个群内自动跟随传输游标；硬上限仍为 20 个群、每群 4 页、每次 120 KiB 和 31 天。`read_feishu_document` 新增 8–96 KiB 的 `max_content_bytes`，默认 96 KiB。`get_my_workbench` 新增 1–32 的 `items_per_section`，默认 8。三个工具均回显实际采用的预算并在裁剪时标记 `truncated`；账户、可见范围、时间窗和宿主硬上限不能由模型放宽。既有 `list_feishu_groups`、`search_feishu_documents` 与 `search_private_workspace` 的 `limit` 保持原契约，不把内部标识、任意地址、写能力或连接器权限暴露给模型。schema 保持 **40**，无新表或迁移。

213. NEXT-11 切片 28：其余搜索工具也按任务自主选择返回深度。`search_feishu_documents.limit` 改为总结果预算，默认 **10**、上限 **80**；飞书适配器按 `CLOUD_DOCUMENT_SEARCH_PAGE_SIZE=20` 自动跟随 `offset`、跨页按文档标识去重，只在预算耗尽后仍有未返回结果时标记 `truncated`。`search_private_workspace` 新增 `excerpt_chars`，结果数上限由 **10** 提高到 **50**；默认仍为 10 条、400 字摘录，模型可在 1–50 条与 120–800 字之间选择。两个工具都回显实际预算，仍不返回内部标识、任意远端地址、写能力或所有者标识。schema 保持 **40**，无新表或迁移。

214. NEXT-11 切片 32：手机提问记录更易辨认且首页保持有界。`MobileAgentRequestSummary` 增加 `label`，由同一配对设备用户原文去除首尾及连续空白后按 Unicode 字符截取最多 64 个，超长时以省略号结束；不调用模型，不改写持久正文。首页只显示最近 5 条，并把由 `parent_request_id` 表示的追问标为「追问」；超过 5 条时链接到 `/mobile/agent/history/page`。同一设备的已认证请求也可从 `/mobile/agent/history` 读取完整摘要列表，两条路由继续按会话设备归属读取，完整原文、模型答复与工具结果仍只通过单条原请求页读取。日志和普通表不新增原文列，不改变请求状态、批准、派发、通知或连接器调用。schema 保持 **40**，无新表或迁移。

    手机首页和 `/mobile/agent/history/page` 现按对话归组。每个 WorkItem 一条，历史无 WorkItem 的记录按已验证归属的父请求衔接。列表标题来自第一轮，轮数和最新请求入口由宿主投影，清除后只显示原有清除占位。兼容 JSON 路由 `/mobile/agent/history` 仍按请求返回。`GET /mobile/agent/{request_id}/continue` 对已完成轮次定位同任务最后完成的一轮，用原设备可见的最多三轮问答渲染前文，再接续原 Pi checkpoint。历史详情页和原附件沿用各自的轮次地址，无迁移。

215. NEXT-11 切片 33：private Pi 自然语言搜索既往私密对话。新增工具 `search_private_conversations`，严格接受 `{ query, speaker?, lookback_days?, limit?, excerpt_chars? }`：`query` 为 1–200 字符，`speaker` 默认 `both`，回看默认 90 天且最多 3,650 天，结果默认 5、最多 20，摘录默认 320、可在 120–1,000 字选择。工具先以既有待处理投影复核当前配对设备，再只读取该设备 actor 名下的 `settled` 请求；排除当前 `request_id`，每次最多返回模型选择的发言方、原请求时间与命中摘录。内部请求标识不进入结果，完成回复仍以不可信历史资料对待，不能据此批准、派发、核对、通知或调用连接器。宿主为结果中出现的原请求登记 `mobile_agent_request` artifact；原请求页把它放在「相关对话」中，暴露短标签、「继续这个任务」与原对话入口。继续链接复用原 WorkItem 的既有续问路由；对象遗忘或失效后不返回链接。真实 Pi SDK 1.5.2 + faux provider 验证 Pi 自主选择该工具；schema 保持 **41**，无新表或迁移。

    续查支持 `{ cursor, limit?, excerpt_chars? }`。返回 `next_cursor` 时，Pi 可在本次请求沿用同一关键词、发言方和原始时间窗继续。请求内的游标保留搜索条件和上一页末尾的排序位置，不保存命中摘录。每页从当前存储复核设备并排除已遗忘记录，因此即使上一页最后一条被遗忘也能继续。`total_matches` 表示整个窗口当前仍可用的命中数，`truncated` 表示本页之后还有结果。末页无 `next_cursor`。其他请求或重启后须重新搜索，无数据库迁移。

    搜索结果包含 `turn_ref`。Pi 可用 `read_private_conversation_turn({ turn_ref, speaker?, offset?, max_chars? })` 读取命中同一轮的原问题或原答复。`speaker` 默认 `assistant`，`offset` 默认 0，`max_chars` 默认 2,000，可选 1–8,000 个 Unicode 字符。返回原轮时间、发言方和原文片段，正文还有剩余时提供 `next_offset`。引用仅在本次工具运行有效，每次读回按当前设备、完成状态和遗忘状态核验。来源继续使用搜索时登记的原对话链接，无新表或迁移。

    `search_private_attachments({ turn_ref, source? })` 接受同一个 `turn_ref`，直接列出对应问答的附件元数据和 `attachment_id`。可选来源为原图、上传文件或 Pi 回传结果。宿主核验当前设备、请求归属、完成和遗忘状态。同名文件留在各自的原对话里。Pi 可用 `use_previous_attachment` 读取或附回原件，沿用现有结果预览、下载和来源链接。已附到另一任务的副本由接收任务管理，遗忘原任务会收回原件和原引用的访问。

216. NEXT-11 切片 36：private Pi 按自然语言管理既有本地事务。新增工具 `manage_private_commitment`，严格接受 `confirm | update | start | complete | cancel` 之一；每条调用以 `target.title` 和可选 `target.due_at` 选择现有事务，`update` 的 `changes` 可替换标题、种类、截止时间、下一动作或等待对象，或用 `clear_due=true` 清除截止时间。宿主先以既有待处理投影复核当前配对设备，再按 Unicode NFKC 和连续空白归一化后的完整标题匹配；重复标题只有提供截止时间后才可消歧，否则返回 `ambiguous` 且零写入。返回状态为 `updated | already_applied | not_found | ambiguous`，只含事务种类、操作和当前状态，不返回标题、字段内容、对象/来源标识或批准信息。成功写入通过 `record_artifact` 把事务及新 revision 关联到当前请求，原请求页可直接打开；该工具不批准、派发、通知或调用连接器。schema 保持 **41**，无新表或迁移。

217. NEXT-11 切片 37：private Pi 按自然语言管理个人事实。新增工具 `manage_private_fact`，严格接受 `confirm | reject | correct` 之一；`target` 固定包含 `fact_kind` 和 1–500 字符的 `match_text`，可附私域搜索返回的 `observed_at` 消除重复命中，`correct` 另带 1–4,000 字符最终值。宿主先以既有待处理投影复核当前配对设备，只读取 candidate/confirmed/rejected 事实；内容按 Unicode NFKC 和连续空白归一化后做子串匹配。确认与忽略只作用于 candidate，纠正作用于 candidate/confirmed；多命中返回 `ambiguous` 且零写入，重复确认或忽略返回 `already_applied`。纠正复用 `FactService` 的 generation/revision CAS，把事实置为 confirmed、`user_explicit` 来源并递增 generation；成功写入通过 `record_artifact` 关联当前请求。工具结果只含种类、操作和状态，不返回事实值、对象/来源标识或批准信息。`search_private_workspace` 的事实命中新增可选 `fact_kind`，仍不含内部标识。schema 保持 **41**，无新表或迁移。

218. NEXT-11 切片 38：private Pi 按自然语言管理既有私域 Inbox 来源。新增工具 `manage_private_inbox`，严格接受 `triage | defer | dismiss | archive` 之一；`target.match_text` 为 1–500 字符，可附搜索返回的 `updated_at` 消歧。宿主先以既有待处理投影复核当前配对设备，再按 Unicode NFKC 和连续空白归一化后的内容子串匹配；邮件按本地存储的主题、发件人与正文匹配。多命中返回 `ambiguous` 且零写入。`triage` 复用 `triageForDevice`；`dismissForDevice` 可从 `received | triaging | needs_review | deferred | failed` 经既有状态机关闭来源且不解析或创建候选；`deferForDevice` 只处理 `received | triaging | failed`；`archiveForDevice` 只处理 `accepted | converted`。工具结果不含正文、对象/来源标识或批准信息，成功写入通过 `record_artifact` 关联当前请求。schema 保持 **41**，无新表或迁移。

219. NEXT-11 切片 39：private Pi 按自然语言修改既有本地邮件草稿。新增 private 工具 `manage_private_email_draft`，当前严格接受 `operation: "revise"`；`target.match_text` 为 1–500 字符主题或正文片段，`changes` 至少包含新的 `subject` 或 `body`，不能声明收件人、线程、可见范围、附件、账户、批准或计划。宿主先复核当前配对设备，只在当前连接器下的本地草稿中用 Unicode NFKC、连续空白和本地化小写归一化后的主题/正文子串定位；多命中返回 `ambiguous`、零命中返回 `not_found`，两种情况均零写入。唯一命中时只替换用户要求变更的字段，其余字段保持不变；内容已相同时返回 `already_applied` 且不推进 revision。修订复用 `EmailDraftService.reviseFromDevice` 与既有 revision/CAS、主体、载荷摘要、旧批准/挑战失效和计划漂移保护。工具结果只含草稿种类、操作、当前状态和稳定结果码，不返回主题、正文、收件人、账户、草稿标识或批准信息；成功写入通过 `record_artifact` 将最新 revision 关联当前请求，同一请求同一草稿再次登记时只提升到较大 revision。不创建批准、发送计划、通知或连接器调用。schema 保持 **41**，无新表或迁移。

220. NEXT-11 切片 40：`prepare_private_email_action` 增加严格的 `{ target: { match_text } }` 输入分支，与原先的新邮件载荷分支互斥。宿主在同一事务内核验设备、匹配唯一草稿并用既有构造器生成 10 分钟待批准计划。已存草稿提供账户、收件人、最终正文、线程、可见范围与附件。未命中或多命中返回 `not_found` 或 `ambiguous`，零计划写入。同设备、同请求、同草稿复用 operation id，如果草稿 revision 或摘要变化则沿用 `request_id_conflict`。计划通过既有 `action_preview` 结果卡打开；工具结果无载荷、账户、内部标识或批准口令。schema 保持 **41**，无新表或迁移。

221. NEXT-11 切片 41：群聊关键词搜索和上下文读取登记实际返回给 Pi 的消息。成功请求将首批最多 8 条按群 ID 和消息 ID 去重的来源写入私密对象，schema **42** 为 `mobile_agent_requests` 增加可空的 `group_message_sources_ref_json`。原设备的详情和终态事件只投影群名、发送时间和工作台内部链接。`GET /mobile/agent/{request_id}/group-message/{index}` 用当前授权重读原消息，核对会话、消息、发送时间及含连接器和账号的内容摘要后供只读查看。消息正文不会在来源记录里复制，也不会进入 Inbox 或通知。旧请求保留已有引用，新列为空。

222. NEXT-01 手机图片输入：`POST /mobile/agent` 继续接受无图片 JSON，也接受同源 `multipart/form-data`。表单固定字段为 `request_id`、`input`，可选 `parent_request_id`、JSON 字符串 `handoff`，以及重复文件字段 `images`。当前图片边界为 1–16 张 JPEG/PNG/WebP，单张 1 B–32 MiB、解码后总计不超过 128 MiB；正文仍为 1–8,000 字符。该额度覆盖手机相册原片，同一 multipart 与文件额度的总读取上限随图片额度调整。同一 `request_id` 的正文、父请求、关联对象或图片任一变化返回 `request_id_conflict`；相同图片重投不另存。schema **44** 为 `mobile_agent_requests` 增加可空 `images_ref_json`，指向一份私密 manifest；每张图片各自保存为私密对象，不把多张图片及其 base64 合并进一个普通对象，也不放宽全局 256 KiB 文本对象上限。请求 JSON 和页面只返回 `index`、`mime_type`、`byte_length`；`GET /mobile/agent/{request_id}/image/{index}` 要求当前有效设备会话、原请求归属和 1–16 的索引，响应带手机安全头与原 MIME。执行时服务从私密对象恢复字节，交给 Pi 1.5.2 原生 `AgentSession.prompt(..., { images })`；Pi 按当前模型预算缩放会话副本，原图不变。不新增图像 provider、工具或外部写。页面客户端无图片时保留原 JSON 行为，有图片时用 multipart 且不手工设置 `Content-Type`，在提交前显示文件名、单张大小与总量。base64 不进入 `mobile_agent_requests` 普通列、摘要、日志或通知；跨重启仍由原设备读取。数量、单张和总量仍是有界资源额度，不设计无限量附件。
223. NEXT-01 手机文件输入与 private 输出：`POST /mobile/agent` 的同一 multipart 可增加重复字段 `files`，首版最多 8 个、单个最多 8 MiB、总计最多 16 MiB；浏览器没有 MIME 或只给 `application/octet-stream` 时，宿主仅按受控扩展名补全已知类型，未知类型仍按 `application/octet-stream` 保存。`files_ref_json` 只指向名称、MIME、字节数和各私密对象的 manifest，不把文件名或内容写入请求表。Pi 在当前请求有附件时获得 `read_private_attachment(index, max_chars)`；工具只允许读取本次请求，文本类按 Pi 选择的 1–200,000 字符预算返回，二进制返回固定不支持状态。`write_private_output` 将文本、Markdown、JSON、CSV 或代码保存到 `outputs_ref_json`；受控工具可通过宿主专用 `record_output` 回传已有图片或文件，且不把对象引用交给模型。`generate_private_image` 只在宿主注入本地图片生成器时注册。输出页只返回种类、序号、名称、MIME、字节数和预览种类，原设备通过 `/file/{index}` 或 `/output/{index}` 读取；响应固定 `no-store`、`nosniff`、安全 CSP 与 UTF-8 `Content-Disposition`，文本强制以 `text/plain` 打开，未知二进制强制下载。MP3/M4A/WAV/OGG/AAC 与 MP4/WebM/MOV/M4V 使用 `audio`/`video` 预览种类、原 MIME 和浏览器原生控件，`preload="none"` 且允许下载原件；媒体资源支持单区间 `Range`、`206` 与 `Content-Range`，让播放器拖动和继续加载不重新传输完整文件。CSP 的媒体来源仅限同源。媒体字节不交给 Pi，当前模型只能收到元数据。schema **45** 为 `mobile_agent_requests` 增加 `files_ref_json` 与 `outputs_ref_json`；对象正文不进入普通表、日志或通知。

223a. `inspect_current_output` 读取当前设备在本轮已保存的结果。省略 `index` 时列出 1 基序号、名称、MIME、字节数和种类，传入序号时复用附件读取的页码、节、行列、区间和视觉能力。结果已写完才进入清单，读取开始和结束均检查设备、原请求状态与遗忘状态。工具沿用现有私有结果存储，无需结束当前轮或复制一遍文件。无数据库迁移。

224. 手机附件 PDF 文字读取沿用 `read_private_attachment`，可选 `page`（从 1 开始，默认 1）和 `offset`（从 0 开始，默认 0）。每次读取一页文字，返回页数、实际页码和截取后的正文，截断时用 `next_offset` 继续。同一 `offset` 也适用于普通文本。空白或无文本层的页面返回 `no_page_text`，超出文档范围返回 `page_out_of_range`。需密码或解析失败分别返回 `password_required` 或 `invalid_pdf`。`attach_private_input(kind, index)` 以图片或文件的序号把当前请求中的原始文件登记为同请求结果，流式终态投影只携带结果元数据。无接口破坏或数据库迁移。

225. `read_private_attachment` 对 DOCX、XLSX、PPTX 接受可选 `section`（从 1 开始，缺省为 1）。分别对应每 20 个段落、一个工作表或一张幻灯片。成功返回标题、节总数、有界正文以及供续读的 `next_offset`。失败可区分节越界、可能加密或旧版格式、损坏和超出解析容量。`GET /mobile/agent/{request_id}/{file|output}/{index}/preview` 沿用原请求的当前设备会话和归属检查。可选查询参数为 `section` 和 `offset`。同一资源的不带 `/preview` 的路径提供 Office 原文件下载。无数据库迁移。

226. `render_private_chart` 接受标题、可选单位和 1–12 个有限数值及其标签，按输入顺序绘制支持正负值的 PNG 条形图。工具依赖本次 private run 的 `record_output`，输出写入既有请求对象，工具结果只回传状态、文件名和 MIME。`GET /mobile/agent/{request_id}/output/{index}/preview` 同样适用于图片结果，页面以同源图片 URI 显示整图并链接原文件。HTTP 下载和预览沿用现有会话与对象归属检查。无数据库迁移。

227. `private_pc_folders` 只保留给历史共享引用兼容和显式注入的合成宿主。正式宿主的普通 private 对话不再注册 `search_private_pc_files`、`refresh_private_pc_file` 或 `use_private_pc_file`，而是向 Pi 暴露当前 Windows 用户可访问的整机原生文件工具；已有 `pc-file`、`pc-pdf`、`pc-workbook` 引用仍按原共享根、版本、请求归属和遗忘状态解析。兼容工具存在时，`search_private_pc_files` 接受可选 `query`、`folder_id`、`relative_path` 和 `limit`（1–30）；`use_private_pc_file` 接受 `file_id` 及 `read`、`attach` 等操作；`refresh_private_pc_file` 只刷新同一路径的当前版本。兼容面不用于新建任务，也不表示手机端仍要求先配置共享目录。

    `search_private_pc_files` 可设 `search_in="history"`，查当前设备最近最多 256 个包含电脑文件引用的已完成请求。沿用 `query`、`folder_id`、`relative_path` 和 `limit`，返回相对位置、请求时间、已登记页码或工作表行列和本次运行的 `file_id`。当前共享目录之外的引用及已遗忘的原对话不返回。使用前复核原对话，`use_private_pc_file` 按保存的版本打开；明确刷新时才选用当前位置的新版本。缺省 `search_in="current"`。

    当前共享文件查询可加 `content_query`，按字面且忽略大小写查找 UTF-8 文本。原路径和名称筛选仍可组合使用。Pi 可设置 `max_files`（默认 32，最多 128）和 `max_chars_per_file`（默认 32,000，范围 256–128,000）。每个命中返回同一文件版本的 `file_id` 与首个 `match_offset`，供 `use_private_pc_file` 的 `offset` 继续读取。搜索响应只含匹配位置及文件元数据。文件数、读取前缀或文本编码限制分别报告 `file_limit`、`content_limit`、`unsupported_text`。原件改版后须刷新或重新搜索。沿用共享根与普通文件边界，无索引、写入或数据迁移。

228. 正式宿主可选 `private_calendar` 提供固定的本地 `.ics` 路径、用户时区、`allow_proactive_context` 和 `suggest_upcoming`。两项后台能力各自开启，详见 [具体事项主动提案](#proactive-proposal-l0)。`read_private_calendar` 接受 `start_date` 或按用户时区计算的 `day_offset`（两者均缺省时查询今天）、`days`（1–14）和 `limit`（1–40）。结束日期不含在窗口内。当天有交集的跨日事项也返回，全天事项用自然日期表示，时间事项用带偏移的当地时间表示。只投影标题、起止时间和全天标识，来源不可用、无法解析或超出 2 MiB 时有不同结果码。遇到部分事件无法解析或超过展开及结果预算时返回 `partial`。无新表、日历写入、通知或外部调用。

229. 手机 PDF 预览使用 `GET /mobile/agent/{request_id}/{file|output}/{index}/preview`，可带从 1 开始的 `page`，默认首页。`/preview/image` 接受同一页码并返回该页的 PNG，最长边最多 1600 像素。HTML、页图及原件都要求原请求的设备会话，响应不缓存。PDF.js 在本机渲染单页，页图不保存为新对象。页码越界、密码保护或解析失败时，预览页保留原件下载。现有 PDF 原件 URL 与 Pi 按页取文字的接口保持兼容。

230. `read_private_attachment` 和 `use_private_pc_file(operation=read)` 的可选 `pdf_mode` 接受 `text`（默认）或 `image`。文字层为空时返回 `no_page_text` 和 `visual_available`。图像模式按同一 `page` 渲染一页，工具消息包含 `status`、`mode`、页码和页数，以及原生 `image/png` 内容块。仅当前 private 模型声明支持图像输入时可用；否则返回 `vision_unavailable`，不渲染页面。错误仍按页越界、密码保护或解析失败返回，其他格式传入图像模式时返回 `unsupported`。页图只进入当前私密模型上下文，无新增文件对象、流式载荷、网络入口或迁移。

230a. 电脑 PDF 支持 `use_private_pc_file({operation:"open",file_id,page?})`，把共享原件的翻页链接放入当前请求。`read`、`preview` 和 `open` 对电脑 PDF 的上限为 256 MiB，`attach` 仍走附件容量配置。v51 在既有私密对象和产物记录中保存 `pc_pdf` 引用、来源版本与起始页。`GET /mobile/agent/{request_id}/pc-pdf/{reference_id}` 分段下载，支持单 `Range`。追加 `/preview` 或 `/preview/image` 可选 `page`，分别返回预览页和页图。各入口复用当前配对设备、原请求归属和遗忘检查。来源变更时旧引用拒绝读取。回退 v50 使用迁移前备份。

230b. 电脑 XLSX 支持 `use_private_pc_file({operation:"read",file_id,section?,row?,column?,row_count?,column_count?,max_chars?})`。工作表和行列从 1 计数，窗口最多 30 个有值的行和 12 列，并返回实际行号、前后行和下一列。小工作簿不带行列或窗口参数时保留旧的文字读取和 `offset`。`open` 接受 `section`、`row` 和 `column`，把该工作簿和起始位置登记为请求结果。v52 在既有对象和产物记录中加入 `pc_workbook`。`GET /mobile/agent/{request_id}/pc-workbook/{reference_id}` 支持原件单区间下载，追加 `/preview` 可用 `section`、`row` 和 `column` 定位。权限与版本检查沿用电脑 PDF。电脑 XLSX 原件与所读工作表 XML、共享字符串 XML 各限 256 MiB。采用现有 `yauzl` 区间读取 ZIP，固定 `saxes@6.0.0`（ISC）流式读取 XML，传递依赖 `xmlchars@2.2.0`（MIT）。两者均为纯 JavaScript、无安装脚本。预览不重新计算公式或加载外部链接。回退 v51 使用迁移前备份。

230c. 手机请求可分块上传普通文件。`POST /mobile/agent/{request_id}/uploads/{upload_id}` 登记文件名、MIME、总字节数和各 1 MiB 分块的 SHA-256，末块可更短。`GET` 返回当前位置，`PUT ?offset={byte_offset}` 接受 `application/octet-stream`，拒绝错位或字节不一致，重投同一块返回已保存位置。`DELETE` 移除尚未挂入请求的上传。提交 `/mobile/agent` 时 JSON 可带 `upload_ids`，multipart 同名字段可重复。所有引用须归属当前设备和请求且已传完，按引用顺序接在普通文件之后。每个请求分块文件合计最多 256 MiB，整库分块存储和待上传预留合计最多 1 GiB，沿用最多 8 个普通文件。v53 增加 `mobile_agent_uploads` 和 `mobile_agent_upload_chunks`。启动或新建上传时清理 24 小时未推进的未提交上传，遗忘任务时删除其分块。读取范围沿用原设备和请求访问边界。原件用现有 `/file/{index}` 入口支持单区间下载。回退 v52 使用迁移前备份。

230c.1. `GET /mobile/agent/{request_id}/uploads` 使用当前配对设备会话，返回 `{ accepted, uploads }`。`uploads` 仅列出当前设备、本次请求、尚未绑定且仍在暂存期限内的输入文件，字段为 `upload_id`、`name`、`byte_length`、`received_bytes`。请求已受理时只返回 `accepted: true` 和空列表。手机在原编辑页 URL 的片段保存请求标识，刷新时用它查询状态。已传完的文件无需重新选择；未传完的重新选择原件后仍经完整分块摘要匹配。恢复不会发送请求正文，图片和未暂存的小文件仍需重新选择。无迁移。

配对手机在重新打开原输入页或续问页时，如 Tailscale 会话已过期，重新登录后回到原页并保留上传片段。附件清单读取遇到过期会话时也复用同一恢复流程。连接恢复事件可再次查询尚未恢复的清单。查询成功前暂不可发送；已受理时打开同一请求，尚未受理时显示可继续的附件及分块进度。

普通手机对话可用 `attach_local_pc_file({path})` 附回 Pi 已定位的电脑原件。`path` 为本机绝对路径，宿主复用电脑文件读取和版本核对，保存完整副本后才登记结果。工具结果只含 `status`、`name`、`mime_type`、`byte_length`，手机沿用 `/mobile/agent/{request_id}/output/{index}` 的设备归属、预览、下载和遗忘规则。没有共享目录前置要求，不写入原路径，不生成指向原文件的新链接，无数据库迁移。

正式宿主在普通配对手机对话中提供 `save_private_attachment_to_pc`。用户提出保存要求并给出电脑目标后，Pi 用 `{source,index,destination}` 选择当前原件，或用本轮查得的 `{attachment_id,destination}` 保存历史原件。临时写入与电脑 CLI 共用同目录发布逻辑，全部写完才以新文件发布，已有文件返回冲突。发布前复核设备、当前运行与历史来源；中止时清理暂存。工具结果只含状态、原文件名和字节数。另存后的本地文件独立于对话保留，无数据库迁移。

手机分块上传也接受 JPEG、PNG、WebP。暂存列表中的照片带 `image_mime_type`。受理正文以 `image_upload_ids` 提交图片引用，普通分块仍用 `upload_ids`，两类各自编号，兼容内联原图。同一请求中两种图片合计最多 16 张、单张 32 MiB、合计 128 MiB。只有属于发起设备、请求一致且上传完成的图片可受理；重复请求沿用原引用，修改引用或跨类型提交被拒绝。原图字节保留在已有分块表，`/image/{index}` 支持区间读取，送入推理时使用 Pi 原生图片输入。无数据库迁移。旧宿主无法识别新版分块图片，若回退，需要保留数据并恢复到支持该格式的版本才能继续从原对话打开这些图片。

230c.1a. schema **63** 新增私密 `mobile_agent_upload_drafts`。手机在开始本次分块上传前用 `POST /mobile/agent/{request_id}/uploads` 暂存 `{ input, parent_request_id? }`，沿用同源、CSRF 与设备会话，文字上限与普通请求相同。仅原设备在未受理时可通过同一路径的 GET 读取可选 `draft`。父请求如有则必须已完成、属于同一设备且未清除。受理事务删除暂存文字，其他草稿按最近保存时间 24 小时过期；清除原任务时删除其待发送草稿和分块。文字不放在 URL、通知或运行日志中。回退使用升级前的 v62 备份。

230c.1b. schema **64** 在同一草稿增加可选 `options`，保存模型、推理强度、配置修订和关联项目引用。原设备恢复草稿时沿用仍可选的设置；配置有变化时打开选择器供用户核对。旧关联已从当前列表移出时，恢复页保留原选择的提示，待用户重新选定或清除关联后再提交。实际受理沿用既有模型配置和关联对象校验。选项计入暂存容量，与正文一并清除。旧草稿可继续恢复正文和附件，回退使用迁移前的 v63 备份。

230c.2. 重新发送时使用新的 `request_id`，保留原成功父轮次。可选 `reuse_attachments_from` 只引用同一设备的失败、停止、中断或待检查请求，与新附件字段互斥。宿主在同一事务校验来源归属、原对话仍可用及关联工作区，复用已保存的图片、普通文件和分块附件。v59 新增 `mobile_agent_attachment_reuse`，多次重发均指向最初的附件来源，不复制分块。一次提交的重复受理沿用原请求；清除原 WorkItem 后，所有重发请求都停止提供附件。不继承失败轮生成的结果或未完成的模型调用。降回 v58 使用升级前备份。

230d. 手机请求的结果文件在 8 MiB 以上按 1 MiB 写入既有私密分块表，单个结果最多 256 MiB，与上传共享整库 1 GiB 预算。v54 增加结果 `output_state`，结果清单可引用 `chunk_id`。文件写完后，分块转为 `ready` 与挂入结果清单在同一事务提交。短读、来源版本变化、取消或重启发现运行已中断时清除暂存。电脑 `attach` 从获准目录按区间保存当前版本，`open` 继续引用电脑原件。`/output/{index}` 支持单 `Range`，预览沿用 `/preview` 和现有页码、工作表或节参数。请求归属和遗忘检查与普通结果相同。回退 v53 使用迁移前备份。

230d.1. 原请求的 `/file/{index}`、`/output/{index}` 和电脑原件链接支持 `HEAD`，返回完整字节数、下载类型、`Accept-Ranges` 和版本 `ETag`。同一原件的 `GET` 可带单一 `Range` 与 `If-Range`，精确匹配版本时返回 `206`；版本标识不匹配时按当前完整响应返回。文件末尾及以后的起始位置返回 `416` 和完整长度。已改版的电脑原件仍按原引用失效规则拒绝读取。三种响应均沿用原设备校验与 `no-store`。无数据迁移。[HTTP 条件区间规范](https://www.rfc-editor.org/rfc/rfc9110.html#name-if-range)

230e. 文本、代码、日志和 JSON 的 `/preview` 首屏最多返回 64 KiB，并在完整 UTF-8 字符边界截断。预览页携带文件的偏移量、总字节数和下一段大小；浏览器滚动到预览末尾时向同一 `/file/{index}` 或 `/output/{index}` 请求下一段单区间 `Range`，以流式解码追加纯文本。重复触发不会并发重复读取；只有响应区间和长度核对成功后推进偏移，到达 EOF 后停止。Markdown 使用相同首屏边界，但预览页的继续入口请求 `/preview?offset={已显示字节}`；宿主读取 `0..下一段末尾` 的累计前缀，经 Remend 和同一安全 Markdown 渲染器生成 HTML，响应为 `{html, offset, total_bytes}`。该查询只接受唯一的 `offset`，值须位于文件内；内联与分块 Markdown 均可用。原始 HTML 禁用，图片不加载，链接仍只允许绝对 HTTPS。内联和分块文件复用设备、请求归属、遗忘检查及禁止缓存规则。下载原文件、Pi 的文本读取参数及数据库结构不变。

230f. ZIP 的 `/preview` 只读取中央目录并返回稳定序号、规范化相对路径、原大小、压缩大小和是否加密；不自动解压正文，目录项不进入清单。路径中的反斜线按分隔符规范化，重复分隔符合并，显式 `./` 前缀移除；含 `..` 段、绝对路径、盘符、控制字符或超过 1,024 字符的条目跳过。单次最多扫描 5,000 项、返回 500 个文件，响应以 `truncated` 和 `skipped_unsafe` 区分上限与过滤数量。`/preview/archive/{index}` 按过滤后的稳定序号读取单个非目录条目，接受内存附件和分块原件，单条解压后上限 64 MiB；加密条目、未知压缩方法和不完整数据不进入预览。条目文件名沿用原资源既有的预览类型识别，安全文本仍转义，Markdown 仍走固定安全渲染器。清单、条目和压缩包原件都要求原请求的当前设备会话且响应不缓存，无新数据库结构。

230f.1. 从 ZIP 目录打开 PDF、DOCX、XLSX 或 PPTX 条目时，原条目地址追加 `/preview` 并复用同一格式的工作台预览。PDF 分页沿用 `page`，页图地址追加 `/preview/image`；Office 沿用 `section`，Excel 可带 `row` 和 `column`。预览只在内存解压选中的条目，页图、导航和下载继续绑定原请求及设备。电脑共享 ZIP 还复核来源版本。预览页可返回压缩包目录，原条目地址继续返回原始字节。

230f.2. ZIP 中的 Markdown、CSV 和 TSV、普通文本及受支持图片也可追加 `/preview`，复用普通附件对应的阅读、翻页和继续读取方式。预览页返回同一个 ZIP 目录。每次读取只解压所选条目，仍使用既有条目容量；原条目地址返回原始字节和单区间响应。

230g. `use_private_pc_file({operation:"open",file_id})` 对 PDF、XLSX 之外的任意获准共享文件登记当前原件引用，不复制到聊天附件。v54 在既有对象和产物记录中使用 `pc_file`，内容保存共享根标识、相对路径、名称和来源版本，不保存本机绝对路径。`GET /mobile/agent/{request_id}/pc-file/{reference_id}` 返回当前原件并支持单 `Range`；追加 `/preview` 按名称和 MIME 复用文本、Markdown、Office、CSV、图片、音频、视频和 ZIP 预览，ZIP 条目沿用 `/preview/archive/{index}`，未知格式重定向到原件下载。原件、预览和条目都复核当前配对设备、原请求归属、遗忘墓碑及来源版本；文件更新或移走后旧引用拒绝读取。无表或迁移变化，回退时移除通用 `pc_file` 分支即可恢复仅直开 PDF/XLSX。

231. 同一设备从已完成请求继续追问时，`list_previous_attachments({turn?})` 可列出最多八轮祖先请求中的原图、原文件和生成结果。`turn=1` 代表直接父请求，缺省列出最近有附件的一轮。列表返回可用轮次、附件类别、序号、文件名和 MIME。`use_previous_attachment({turn,source,index,operation})` 的 `source` 为 `image`、`file` 或 `output`。`read` 复用 PDF 页、Office 节、字符预算和本地视觉结果；`attach` 按原始字节将指定项附到当前答复。工具只接受该追问链中的轮次与序号，使用已有的父请求关系和私密对象，无新接口或数据库迁移。

232. 本机 `--mobile-results` 通过配置中的 Tailscale 节点、用户与设备记录确定请求归属，复用现有私有库只读打开和附件读取。列表过滤已遗忘的任务后输出最近十条请求摘要，详情和保存按同一 WorkItem 状态与遗忘墓碑复核，再读取原文或附件。同库旧 WorkItem 行尚未标记遗忘、但已有可信墓碑时也不可读取。保存只接受用户给定的请求、`image|file|output`、序号和未占用的本机绝对文件路径。完成字节写入后才以独占方式发布目标文件。无新监听、模型调用、数据表、自动同步或覆盖。

    本机 `find` 跨检索批次按 `exact_name`、`file_name`、`request_text` 排序，分别表示完整文件名、文件名片段、原提问文字命中。结果的 `matched_by` 说明命中原因。同类命中沿用请求时间与内部标识的稳定顺序，返回至多 30 条。

`find <关键词> [image|file|output]` 在同一设备已完成的请求中按文件名或原提问搜索。复用附件历史分批扫描和墓碑过滤。每项只返回 `request_id`、`requested_at`、`source`、`index`、`name`、`mime_type` 和已知的 `byte_length`，可交给既有 `save` 选择性保存。返回至多 30 条，存在更多匹配时设 `truncated: true`。查询本身只读取元数据和用于比对的原提问。

233. 手机上传、答复结果及电脑共享的 CSV 和 TSV 复用 `/preview` 表格页面。可选查询 `row`、`column` 从 1 计数，预览每页至多 30 行、12 列。`header=1` 用首行作为表头。默认读取 UTF-8 或带 BOM 的 UTF-16，也可显式选择 `encoding=gb18030`。分块原件按 64 KiB 字节窗口从文件开头扫描到所需行，并保留跨窗口的多字节字符、引号和换行状态。读满当前页并确认有下一行后停止读取。单元格只作为转义后的文本呈现，较长单元格可从原件查看。沿用原请求的设备归属、电脑来源版本及禁止缓存规则。原件下载字节、Pi 的文本读取接口和数据库存储沿用既有契约。

233.1. `read_private_attachment`、`use_previous_attachment(operation=read)` 和 `use_private_pc_file(operation=read)` 可通过 `table` 按行列读取 CSV 或 TSV。可选项为 `row`、`column`、`row_count`、`column_count`、`header` 和 `encoding`，行列从 1 计数，与工作台预览一致；`header=true` 仍按原文件行号定位。ZIP 中的表格同时指定 `archive_entry`。返回所选单元格、可选表头、起始坐标和下一行或下一列，`clipped` 说明单元格内容按 `max_chars` 或单元格预览预算截取。省略 `table` 时仍用既有原文读取；`table` 与字符或字节偏移二选一。沿用文件归属和电脑原件版本，无数据库迁移。

234. `write_private_output` 选择 `application/pdf` 或 `.pdf` 文件名时，将纯文字 `content` 排成带标题与页码的 A4 PDF。渲染在本机进行，支持自动换行和分页，单篇至多 64 页并沿用输出文件字节上限。文件进入当前请求的结果列表，Pi 只收到文件元数据。手机预览、后续追问读取及电脑保存沿用既有接口。无数据库迁移。

235. XLSX 的手机附件预览默认使用数据表。接受从 1 计数的 `section`、`row`、`column`，每次显示至多 30 个有值的行、12 列，保留实际行号和列位置。显式携带旧式 `offset` 的链接仍打开文字预览。`offset` 与行列查询互斥。复用原设备会话、原件下载和禁止缓存规则，Pi 的工作表读取参数和结果不变，无数据库迁移。

236. 手机 Pi 请求的权威 `response` 继续保留原文；宿主同时投影 `response_html`，由固定 Markdown 渲染器生成标题、列表、代码、表格和链接。流式快照与增量可携带 `html`：宿主先用 Remend 补全明确未闭合的 Markdown 标记，再经同一安全渲染器生成累计 HTML，最多每 120 ms 或每新增 2,048 字符刷新一次。客户端逐块展示宿主渲染的 HTML。原始 HTML 被转义，图片不发出网络请求，只保留文字提示；链接仅接受绝对 HTTPS 地址并带 `target="_blank"` 与 `rel="noopener noreferrer"`。结束事件携带从 Pi 最终原文得到的完整 `response_html`。客户端沿用流式阶段的更新逻辑，渲染一致时保留现有答复节点，有差异时只更新对应的块。原请求页和任务对话复用该渲染器。无新表或数据库迁移。

236. 手机页面在内存中维护分批选中的图片和文件，提交前可独立移除各项。一次选择超过既有类型、数量或字节限制时，保留此前有效选择。发送结果无法确认时，用户重试先以同一设备会话调用 `GET /mobile/agent/{request_id}?accepted=1`。只读响应仅含 `{accepted: boolean}`，不读取正文和附件。已受理则跳转原页，明确未受理则以原标识提交，检查失败时继续等待。其他设备查询按现有请求归属拒绝。附件只保留在当前页面内存中，既有请求去重和上传契约保持兼容。

237. `search_private_attachments({query?, match_request?, request_query?, source?, before?, lookback_days?, limit?})` 只搜索当前已配对设备已完成的其他请求。支持按原图、上传文件或结果筛选，缺省查最近 90 天和至多 10 个结果，Pi 可选择至多 3650 天和 30 个结果。每次至多扫描 256 条有附件的请求；扫描或结果截断时返回 `partial` 和 `next_cursor`。再传入 `{cursor}` 即可沿用原条件取下一页。宿主按请求时间和内部标识稳定续读，同一时间的请求也能接上。匹配在每批中按文件名优先，显式传 `match_request` 时再按当时的请求文字。`request_query` 是额外的原提问筛选，可与文件名条件一起使用，也可单独使用。翻页时重新核对设备、请求归属与遗忘状态。结果携带附件元数据、时间、匹配方式和本轮专用查询句柄。`use_previous_attachment` 重新核验设备与附件来源后读取或附回当时保存的副本，同一工具继续支持祖先轮次参数。使用的附件可在原答复打开来源请求，复用已有「相关对话」条目。无数据库迁移、额外索引或外部调用。

238. `write_private_output` 选择 `.docx` 或 Word MIME 时，把 `content` 生成可编辑 DOCX。每行一个段落，开头的一级标题可作为文档标题，支持三级标题和简单项目列表。每份最多 4000 行，沿用现有结果字节预算。若扩展名和 MIME 分别指定 PDF 与 DOCX，则拒绝。该文本工具拒绝假借 XLSX 或 PPTX 文件名写入普通文字，既有原件仍可通过附件回传。已识别的 Office 下载使用标准 MIME，原文件仍以附件响应，并沿用禁止缓存和 `nosniff`。手机预览、追问与电脑取回沿用原接口，无数据库迁移。

239. `write_private_workbook({name, sheets})` 接受 `.xlsx` 文件名和按顺序排列的工作表，每张表提供 `name`、`rows` 和可选 `header_row`。名称按 Excel 规则校验，同一工作簿内不区分大小写。单元格支持有限数值、字符串、布尔值或 `null`，以等号开头的字符串也按文字写入。最多 16 张工作表、50,000 个位置，文字与生成文件沿用现有字节预算。文件仍通过当前私密请求的结果接口提供预览和下载，无数据库迁移。 [Excel 工作表命名规则](https://support.microsoft.com/en-us/excel/rename-a-worksheet)

240. `write_private_presentation({name, slides})` 接受 `.pptx` 文件名和 1–80 张按顺序排列的幻灯片。每页提供标题、最多 20 个正文段落和可选演讲者备注；封面可用 `layout=title`，内容页用 `content`。标题和正文沿用现有结果字节预算。生成的原件仍通过当前私密请求的结果接口提供预览和下载，备注不进入普通幻灯片文字预览，无数据库迁移。

241. `.md` 和 `.markdown` 文件，或声明 `text/markdown` 的文本附件，使用既有 `GET /mobile/agent/{request_id}/{file|output}/{index}/preview` 打开服务端渲染的阅读页。渲染复用手机答复的固定 Markdown 规则：原始 HTML 转义，远程图片改为文字提示，链接只接受绝对 HTTPS；页面只提供返回原请求和下载原文件。不带 `/preview` 的路径继续返回原始字节，仍要求原设备会话和请求归属。无查询参数、新表或数据库迁移。

242. `GET /mobile/agent/proposals` 返回当前配对设备最多 20 条仍有效、当前建议版本匹配且未稍后或忽略的提案；`GET /mobile/agent/proposals/page` 使用同一投影按今天、未来三天、需要跟进和之后分组。两条路由都要求当前设备会话，不接受查询参数。首页仍只投影最近 3 条，并在存在更多项时链接全部列表。列表只含事项类型、标题、概览和首步，打开与批准继续使用既有单条提案路径；无新表或数据库迁移。

243. 非 Markdown 的纯文本上传文件和 Pi 生成文件复用 `GET /mobile/agent/{request_id}/{file|output}/{index}/preview`。页面转义全文，最多展示开头 64 KiB，截断时明确提示并始终提供原文件下载；不带 `/preview` 的路径继续返回原始字节。请求归属、设备会话、禁止缓存和返回原请求入口沿用既有附件预览，无查询参数、新表或数据库迁移。

<a id="mobile-agent-model-settings"></a>

244. 手机模型与推理强度。 `POST /mobile/agent` 的 JSON 和 multipart 接受成对的可选字段 `model_id`、`thinking_level`，以及页面读取的可选 `model_config_revision`。前者是宿主登记的选项标识，`thinking_level` 必须是该模型的 Pi 原生支持档位，`model_config_revision` 覆盖模型友好名称、provider、实际模型、可用推理强度与默认推理强度。缺省时新对话采用宿主默认设置，续问继承已保存的有效设置。 `POST /mobile/agent/{request_id}/settings` 接受同一组字段，复用设备会话、CSRF、请求归属与活动运行校验；携带的修订与当前宿主配置不符时返回 `revision_conflict`，客户端刷新页面并重新确认，不静默采用新的默认值。成功返回 `{request}`，其中 `model_settings` 为已应用的设置。未登记的模型或不支持的档位在调用 Pi 前拒绝。切换走 Pi `setModel()` 和 `setThinkingLevel()`，适用于之后的推理调用。模型选项投影仅含选项标识、友好名称、可用强度与默认强度。旧客户端未携带修订时可继续提交，但仍按当前模型目录逐项校验。

    运行中应用新设置后，原请求的 `snapshot.model_settings` 带回当前选项标识和推理强度，实时连接和重连均可更新。页面保留尚未应用的选择，服务端报告相同设置后恢复同步。模型设置更新不计为模型或工具进展。此项无数据迁移。

    新执行的图片读取工具使用 Pi 工具上下文里的当前模型输入能力。支持图片时可附上图像内容；仅支持文字时，既有读取工具返回 `vision_unavailable`。已开始的工具调用沿用启动时的能力判断，切换模型时由 Pi 按新模型适配后续推理上下文。

    切换响应不可用时，页面用 `GET /mobile/agent/{request_id}` 核对当前设置。会话过期时先恢复设备会话，再读原请求。切换不会自动重发；同一请求的快照或终态也可确认设置已生效。配置冲突继续提示刷新确认。

    v55 在 `mobile_agent_work_items` 增加可空 `model_option_id` 和 `thinking_level`。旧行缺省时采用宿主默认值。回退 v54 使用迁移前备份。该版本未持久化配置修订号或 Magpie 额度字段；修订号来自当前宿主装配，仅用于拒绝旧页面提交。

    `GET /mobile/agent/models` 复用固定同源与有效设备会话，返回当前 `config_revision`、该会话的 `csrf_token`，以及宿主根据同一模型设置组件生成的 `settings_html`。输入页回到前台时读取，异常受理先核对原请求。会话过期时，已授权 Tailscale 手机可尝试原会话入口并重新读取一次。新版选择器只替换本页模型控件，用户重新点击才发送请求。`settings_html` 可包含宿主已保存的 Magpie 公开线路粗粒度额度状态与更新时间。额度变化不参与 `config_revision`，版本一致时只更新额度行。无表或迁移。

<a id="mobile-agent-context"></a>

245. 手机原请求视图和 SSE `snapshot` 可带 `context`。 `percent` 是 Pi `getContextUsage()` 给出的 0–100 整数百分比，未知时省略。 `compaction` 只取 `running`、`compacted` 或 `failed`。SSE `done` 沿用同一请求视图。原设备重连读取当前状态，另一设备或已遗忘的请求无法读取上下文。Pi 摘要正文只进入已有私密快照与续接后的 Pi 上下文，摘要正文和 provider 错误原文均不进入手机事件或普通日志。

    v57 在 `mobile_agent_session_checkpoints` 增加可空 `context_percent` 和 `context_compaction`，只保留已完成轮次的用量和整理结果，便于重启后查看。旧记录缺省为空，回退 v56 使用迁移前备份。整理更新 Pi 模型看到的上下文，原业务对象和已保存答复仍沿用既有生命周期。

246. `POST /mobile/agent/{request_id}/context/compact` 接受空 JSON 对象，经已配对设备会话和同源 CSRF 校验，返回 `{ request }`。原请求视图的 `can_compact_context: true` 表示该轮已结束、覆盖当前已保存快照且工作项空闲，组件支持手动整理。Pi 按对话当前的本地模型和已有私密快照执行原生 `compact()`。成功时在同一事务替换快照并推进工作项修订，后续续问沿用原有恢复流程。处理期间同一宿主拒绝重复整理和同一工作项续问。确认快照时复核设备、工作项修订与遗忘状态。无需整理、模型失败、权限撤销或工作项变化时保留当时的持久状态。原答复、附件和 Pi 历史条目延续现有存储与遗忘规则，手机仍只显示整理状态和可用的用量比例。沿用 v57，无新迁移。

247. 宿主可选 `public_quota` 配置包含固定 `gateway_origin`、`provider` 和可选 `token_env`。`gateway_origin` 只能是 HTTPS，或本机回环 HTTP，且不能带内嵌凭据、路径、查询或片段。宿主使用注入密钥读取 `GET /v1/magpie/quotas?kept=1`，只投影匹配 provider 的 `ample`/`limited`/`exhausted`/`unavailable` 和可选的 `updated_at`；原始账户、模型、百分比、密钥及错误正文不进入结果。额度低于对应窗口 20% 为 `limited`，任一窗口耗尽为 `exhausted`，未知或异常结构为 `unavailable`。成功结果缓存 45 秒，请求超时 2 秒；配置了 `token_env` 但值为空时不发请求。启动时和宿主主动周期中最多每分钟尝试一次，失败不阻断模型。无表或迁移。

248. `GET /mobile/agent/public-models` 保留为隔离公开线路的兼容与测试目录，不再作为手机产品入口。配置中的 `pi.public.label` 和 `pi.public.thinking_level` 分别提供友好名称与默认推理档位；可用档位仍由 Pi 对实际模型报告的支持集裁剪。响应固定包含 `source: "host_registered"`、`private_tools: "none"`、`private_data: "none"`、公开模型的友好名称/可用强度/默认强度和稳定配置修订号；配置了 `public_quota` 时，同一个模型项可带 §247 的安全额度投影。provider、模型 id、路径、密钥和原始额度窗口不进入响应。未装配公开模型返回 `precondition_failed`；无手机会话返回既有认证错误。无表或迁移。

    `pi.public.settings_path` 可显式引用专用 Pi 设置 JSON。宿主在启动、模型预检和本机公开对话命令中读取成对的 `defaultProvider` 与 `defaultModel`，可选读取 `defaultThinkingLevel`。设置缺失或两项默认模型均未设置时使用宿主声明；只设置其中一项或文件无效时返回公开模型配置错误。模型定义仍由 Pi SDK 从 `models_path` 解析。已打开会话沿用启动快照。无表或迁移。

    `pi.public.magpie_config_dir` 是 `settings_path` 的独立 Magpie 方案。宿主读取其 `settings.json`，当 provider 为 `magpie-personal-agent` 且已选模型时，公开模型定义与认证路径使用同目录的 `models.json` 和 `auth.json`。未连接时沿用原 `pi.public` 配置。该目录内的模型和认证文件须与原公开及私密配置文件分开。生成器 `--magpie-public-dir` 还登记该目录同级的 `mcp.json` 为公开 MCP 来源，具体服务仍需显式配置。无表或迁移。

249. 手机只使用 `/mobile/agent` 的统一「问 Pi」入口。宿主提供已装配的本地能力和连接器，Pi 根据自然语言选择工具。输入、续问历史、附件和工具结果在同一对话处理。宿主按每次实际调用约束数据出口，外部写沿用预览、批准、单次执行与结果核验。已登录设备访问旧 `GET /mobile/public-chat/page` 时收到 303，目标为 `/mobile/agent/page`，未装配时回 `/mobile`，旧查询参数不传递。旧手机公开会话的提交、详情和事件路径返回 404。本机诊断仍由 `--public-chat` 提供。无表或迁移。

250. `public_mcp[].workbench_arguments` 按已登记的工具名提供固定 JSON 参数，`{}` 表示无参数。固定参数随服务摘要登记和启用。统一 `/mobile/agent` 通过 `read_mcp_tool({ tool, arguments? })` 读取两类 MCP 来源。公开工具在省略 `arguments` 或整个参数值与预设一致时发送宿主保存的预设。个人工具沿用已经配置的读范围和 Pi 提供的参数。`get_personal_agent_capabilities` 的 `connected_mcp` 条目由同一轮实际登记的 MCP 工具汇总，无需联网探测。隔离公开线路原有自由参数契约继续适用。停用和摘要变化沿用既有台账，关闭宿主时关闭两类 MCP 连接。无表或迁移。

251. `read_mcp_tool` 读取公开工具时，参数与预设不同，或该工具没有预设，会走临时查询确认。原请求的设备会话通过 SSE `snapshot.public_query` 查看 `confirmation_id`、固定 `endpoint`、`tool`、`arguments_json`。`POST /mobile/agent/{request_id}/public-query/decision` 经同一设备会话和同源 CSRF 接受 `{ confirmation_id, approve }`，只消费当前在途确认，返回 `{ accepted: true }`；不能用决定接口提交新参数。一个运行同时等待一项确认，90 秒仍无决定则跳过。确认后复核设备会话和现有服务启用状态，由同一 Pi 工具调用发送一次，结果直接进入原本地对话。跳过、过期、停止和宿主重启不恢复待发查询。预览与确认仅保存在进程内，无表或迁移。

252. `POST /mobile/agent/proposals/settings` 经已配对设备会话和同源 CSRF 接受 `{ paused, expected_revision }`。宿主固定到当前 `personal_watch`，以既有策略修订更新 `enabled` 或 `paused`，返回 `{ watch: { state, revision, quiet_now } }`。客户端不提交策略标识或时间配置。后台 Pi 开始调研前按当前策略状态和当前时刻检查已排队事项，暂停或静默期间不认领；恢复后沿用原候选和调研去重记录。已有有效提案和用户显式发起的准备任务可继续使用。无表或迁移。

253. `read_private_attachment`、`use_previous_attachment(operation=read)` 和 `use_private_pc_file(operation=read)` 读取 ZIP 时支持可选 `archive_entry`。省略则返回 `archive.entries` 中最多 40 项，`offset` 按条目翻页，`next_offset` 供继续读取。指定目录中的序号后，文字使用 `offset` 和 `max_chars`，JPEG/PNG/WebP 可作为 Pi 原生图像交给本地视觉模型。PDF 条目使用 `page` 和 `pdf_mode`，DOCX、XLSX、PPTX 条目使用 `section`，正文沿用既有字符偏移与预算。解析状态和读取结果放在 `archive` 内。读取普通单项上限 8 MiB，原生图像沿用手机输入的 32 MiB 上限并受当前模型自动缩放约束。沿用 ZIP 目录的稳定索引及路径过滤规则，仅在内存读取；共享文件绑定列目录时的版本，上传件复用既有私密存储和请求归属。手机预览与下载契约继续沿用原规则。无表或迁移。

253.1. `attach_private_input(kind=file)`、`use_previous_attachment(operation=attach)` 和 `use_private_pc_file(operation=attach)` 可提交 ZIP 目录返回的 `archive_entry`，把该条目的原始字节放入当前答复的结果附件。字段省略时仍附回整个原件。沿用 ZIP 单条目 64 MiB 解压上限及结果存储上限，结果仅保留条目的文件名与推断媒体类型。电脑原件版本和前文来源的遗忘状态在发布时复核。保存成功后的结果为独立副本，电脑 ZIP 后续改版不会改变已返回文件。无新路由、数据库迁移或平台写入。

254. `read_private_attachment`、`use_previous_attachment(operation=read)` 和 `use_private_pc_file(operation=read)` 可用 `byte_offset` 直接定位 UTF-8 文本的字节位置，和原有字符 `offset` 二选一。字节落在多字节字符内部时从下一个完整字符读，结果返回实际 `byte_offset`，截断时返回 `next_byte_offset`。字符模式仍返回 `next_offset`，两个模式均保留完整代理对。电脑共享文本和分块附件按范围读取，避免整文件载入。电脑源版本、请求归属、原件预览上限和下载规则沿用已有契约。格式无效时返回 `invalid_utf8`。无表或迁移。

255. 宿主可选 `private_audio.endpoint` 固定为数字回环地址上的 HTTP `/inference`，用于带时间窗的整机音频读取。配置后 `read_private_attachment`、`use_previous_attachment(operation=read)` 和 `use_private_pc_file(operation=read)` 可通过 `audio_start_ms`、`audio_duration_ms` 选择录音片段，默认从头、每片最多 5 分钟。原件最多 32 MiB，转写请求按 WAV、MP3、M4A、OGG、AAC、WebM 音频或 FLAC 使用对应固定文件名。服务端只发送选中录音和转写参数，拒绝重定向并限制响应体，转写文字作为私密工具结果返回。未装配时返回 `transcription_unavailable`。手机录音可单独配置 `private_voice_transcription`，其 endpoint 固定为数字回环 HTTP `/v1/audio/transcriptions`，模型、可选语言与可选应用标识由宿主登记；该入口只用于最长 60 秒的手机录音，不承担需要片段时间窗的音频读取。继续沿用请求归属、共享文件版本、原件预览和输出文件机制，无表或迁移。

256. 宿主可选 `private_video.ffmpeg_path`。上条三种附件及文件工具可用 `video_time_ms` 指定 MP4、MOV、M4V 或 WebM 的查看时间，缺省为 0。原件最多 256 MiB，成功返回 `{ status: "ok", mode: "video_frame", time_ms }` 和一张 Pi 原生 PNG 图片。未装配、没有图像输入、越界取帧与解码失败分别使用稳定状态。继续沿用附件归属、共享文件版本及原件预览，无表或迁移。

257. 同一视频工具接受可选的 `attach_frame: true`。成功后将 PNG 写入当前请求的既有结果列表，返回 `{ status: "attached", mode: "video_frame", time_ms, frame_name }`。可接收图片的模型也会得到该帧。原件仍可按原入口浏览。图片预览、下载、设备归属和遗忘沿用原结果接口，省略 `attach_frame` 时仅查看画面。无表或迁移。

258. 同一视频工具接受 `video_part: "audio"`，复用 `audio_start_ms` 和 `audio_duration_ms` 指定片段。宿主同时配置视频解码和回环转写时，只把选定音轨片段转换成单声道 16 kHz PCM WAV 并交给转写服务。WAV 自身时间从 0 起，工具结果 `{ mode: "video_transcript", start_ms, duration_ms, content, truncated }` 中的时间仍使用原视频坐标。没有转写配置时返回 `transcription_unavailable`，窗口内没有数据时返回 `no_audio_in_window`。省略 `video_part` 仍按原视频取帧契约处理，无表或迁移。

258a. 普通手机对话新增 `read_local_pc_media`。输入是绝对本机路径或本次对话 `search_local_pc_file_history` 返回的 `file_ref`，并可带原音频/视频读取位置参数。Pi 先用原生 `find`、`search_indexed_pc_files` 或历史工具定位未知文件；该工具只接受音频和视频 MIME，复用 `readAudioAttachment`、`readVideoAttachment`、`private_audio`、`private_video`、当前请求结果记录和原件版本核验。音频窗口转写、视频取帧、`attach_frame` 与视频音轨转写的结果契约分别沿用第 257、258 项。`file_ref` 仍是本轮内存句柄；绝对路径不写入 Pi 工具结果、日志或数据库。无表或迁移。旧 `search_private_pc_files`/`use_private_pc_file` 只用于历史共享引用兼容，不要求新对话配置共享目录。

259. v58 新增 `course_submission_acknowledgments`，在第一次读回前把有效的平台提交号和尝试次数绑定到原派发。手机可在提交或重交回执中使用现有 `POST /mobile/ledger/reconcile`，传入 `{ ledger: "course_submission", record_id }`。宿主装配核验服务后，原批准设备可按同一账户和作业只读核验；提交号、尝试次数和提交时间符合验证规则后更新同一回执。缺少平台回执时返回 `course_submission_receipt_unconfirmed`，无需访问远端。旧记录继续可读，历史结果不补猜平台回执。新增台账不含文件或平台响应原文，手机只收到核验状态。

    v62 新增可选的 `course_submission_attachment_evidence`。收到受理回执的附件标识时，宿主校验非空、有界且无重复，对排序后的标识列表计算摘要，并与受理回执同一事务保存。带附件证据的回执只有在后续只读响应中的集合相同才可核验成功。缺失或不匹配的读回结果保持待核验。旧回执仍使用 v58 的核验规则；此变更不扩展手机响应、外部写权限或通知内容。

<a id="next-11-private-email-reply-l0"></a>

260. NEXT-11 切片 43：private Pi 从已收集邮件准备单条纯文本回复。新增 `privateEmailReplyProposalInputSchema` 和工具 `prepare_private_email_reply`，输入严格为 `{ target: { match_text }, body, audience?, quote_source? }`；`match_text` 是原邮件主题、发件人或正文中的 1–500 字符片段，正文上限沿用邮件载荷，`audience` 只接受 `sender`（默认）或 `all`，`quote_source` 仅表示用户是否明确要求引用原信。宿主只在当前私密 Inbox 中读取未归档、未忽略的邮件，以 Unicode NFKC、连续空白和本地化小写归一化后做唯一匹配；未命中返回 `not_found`，多命中返回 `ambiguous`，均零草稿、零计划。唯一来源须同时提供可解析的标准发件人地址和 RFC `Message-ID`，否则返回 `reply_target_unavailable`，不从远端 message id、UID 或线程标识伪造回复关系。

    确认来源后，`sender` 以原发件人作为唯一 `to`；`all` 仍只把原发件人放在 `to`，把原邮件 To/Cc 中的其他参与者去重后放入 `cc`，并排除原发件人、当前发件账户和重复地址。旧邮件没有保存参与者集合时，`all` 返回 `reply_target_unavailable`，不把仅发件人回复冒充回复全部。两种模式都不接受模型显式新增第三方。宿主沿用非空原线程，生成 `Re:` 主题，并把 `in_reply_to` 绑定标准 `Message-ID`。同一事务创建既有 private 邮件草稿和 10 分钟有效的 `email.send` 待批准计划，operation id 绑定设备、请求与来源；同一请求重试复用同一草稿与计划。工具通过宿主 `record_artifact` 登记 `action_preview + email_action + plan_id + revision`，原请求页直达既有最终预览。工具结果只含 `reply_preview_created`、`awaiting_approval` 与固定路径，不含地址、主题、正文、线程、Message-ID、账户、草稿/计划标识或批准 nonce；不批准、不派发、不发通知、不调用连接器。

    `EmailReadMessage` 增加可选 `rfc_message_id`、`to`、`cc`。IMAP 从 envelope 读取标准 `messageId` 与 To/Cc，Gmail 从精确 `Message-ID`、`To`、`Cc` header 解析裸地址并去重；格式不合法时省略。R6 邮件信封增加这三个可选字段，供宿主后续定位；旧邮件须重新只读收集一次。SMTP 已批准载荷携带 `in_reply_to` 时设置 `In-Reply-To` 与 `References`，不改变原有普通发送。schema 保持 **59**，无新表或迁移；`forward`、附件回复、自动回复、真实邮箱和真实回执仍不在本切片。

<a id="later-05-private-email-forward-l0"></a>

261. LATER-05 切片 10：已收集邮件的自然语言纯文本转发。新增 `privateEmailForwardProposalInputSchema` 和工具 `prepare_private_email_forward`，输入严格为 `{ target: { match_text }, to, cc?, bcc?, note? }`。`match_text` 复用来源定位规则，`to` 至少一位，所有地址沿用既有邮件载荷上限与规范化；`note` 只表示用户自己的附言。模型只应提交用户在请求中明确给出的地址，宿主不查联系人、不补猜收件人。

    宿主从未归档、未忽略的私密 Inbox 中唯一匹配来源，生成 `Fwd: <原主题>`，并把附言、原发件人、保存日期、原 To/Cc、主题、附件名提示和原正文排入同一条纯文本草稿。转发创建新的邮件线程，不设置 `thread_id` 或 `in_reply_to`。首版不下载或附带原件二进制；存在原附件时正文明确写入“原始附件未随本次转发”及附件名。宿主以唯一 active 邮箱在同一事务创建既有私密草稿和 10 分钟有效的 `email.send` 待批准计划；同一请求重试复用同一草稿与计划。

    成功结果只含 `forward_preview_created`、`awaiting_approval` 与固定路径，不含地址、主题、正文、引用、附件名、账户、草稿或计划标识。宿主通过 `record_artifact` 登记实际计划，原请求页直达最终预览；工具不批准、不派发、不发通知、不调用连接器。附件转发、附件字节迁移、联系人补全、批量、定时、自动转发、真实邮箱和收件端回执仍不在本切片。schema 保持 **59**，无新表或迁移。

<a id="later-05-private-email-quoted-reply-l0"></a>

262. LATER-05 切片 11：`prepare_private_email_reply` 接受可选布尔值 `quote_source`。Pi 只在用户明确要求包含或引用原信时设为 `true`；省略或为 `false` 时仍只使用最终回复正文，不自动携带原信。启用引用时，宿主在同一私密草稿正文后追加空白行、`On <保存日期>, <原发件人> wrote:` 和逐行以 `> ` 前缀的原正文；原邮件有附件时追加“原始附件未包含在回复中”及既有安全附件摘要。引用不会下载、复制或附带附件字节，不改变收件人、线程、`Re:` 主题或 `In-Reply-To` 绑定，也不增加批准、派发、通知或连接器调用。工具结果与隐私输出保持原切片不变；schema 保持 **59**，无新表或迁移。

<a id="later-05-private-email-source-attachments-l0"></a>

263. LATER-05 切片 12：`prepare_private_email_reply` 与 `prepare_private_email_forward` 接受可选布尔值 `include_source_attachments`。邮件读取仍只保存附件元数据和单个来源引用，不自动下载；Pi 只在用户明确要求带上原文件时设为 `true`。Gmail 来源引用为 `messageId + attachmentId`，只调用该单封邮件的 `users.messages.attachments.get`；IMAP 来源引用为 `messageId + MIME part`，只对该部件执行 `BODY.PEEK` 且关闭文本解码。任一来源账户不符、引用缺失或读取失败时返回 `source_attachments_unavailable`，在创建草稿与预览前停止。

    附件载荷可声明 `content_encoding: "utf8" | "base64"`，缺省仍按 UTF-8；单附件上限 8 MiB、合计上限 16 MiB，长度和 SHA-256 都按解码后的真实字节计算。宿主把原件写入私密草稿对象，最终预览、批准、单次派发和回执继续复用 `email.send`，工具结果只增加附件数量，不含名称、来源引用或字节。真实邮箱附件读取与收件端核对仍留 GATE-07；schema 保持 **59**，无新表或迁移。

    切片 23 将回复及转发绑定到原邮件的发送账户。与宿主发送连接器不匹配的邮件不参与目标匹配；同一邮箱的 IMAP 与 SMTP 预览可显式组合。附件读取只接受本轮导入的邮件，窗口外附件返回 `source_attachments_unavailable`。SMTP 预览保存已读入的字节供原计划使用，关闭 IMAP 后原计划仍可供独立的单封验收。

264. LATER-05 切片 13：云草稿声明的本地绑定改由 `CloudDraftBindingSource` 提供。正式 `StoredEmailDraftBindingSource` 只接受合法 `draft_*` 标识，从当前私密库读取草稿，并用 `verifyDraftTx` 校验规范化载荷、账户、revision、附件摘要和真实字节后派生 `account_ref`、`local_revision` 与 `local_content_digest`。调用方传入的草稿 revision 或摘要与库内当前版本不一致时仍分别返回 `local_revision_stale` / `local_content_mismatch`；草稿丢弃后返回 `local_draft_missing`。该改动不放宽云草稿能力门，也不创建、修改或删除远端草稿；无表或迁移，schema 保持 **59**。

265. LATER-05 切片 14：云草稿映射跨重启保存。`DOMAIN_DB_SCHEMA_VERSION` 升至 **60**，新增 `cloud_draft_mappings` 表，以 `cloud_draft_id` 为主键、`remote_ref_digest` 唯一；`CloudDraftService` 构造时从私密库重新解析严格记录，登记成功先在当前事务写入数据库再加入内存索引。重启后继续保留 64 条容量、重复云草稿标识和远端引用唯一规则；损坏的 `record_json` 在构造期返回 `internal_error`。已有映射即使对应本地草稿之后被修订或丢弃仍保留原台账，后续登记旧 revision 仍分别由 `local_revision_stale` / `local_draft_missing` 拒绝。该切片不调用远端 API、不创建/更新/删除远端草稿、不读正文或凭据，页面继续固定 `remote_write_supported=false`。

266. LATER-05 切片 15：合成云草稿 create。`DOMAIN_DB_SCHEMA_VERSION` 升至 **61**，新增 `cloud_draft_create_plans`；连接器服务与能力为 `cloud_draft` / `cloud_draft.create`。`CloudDraftCreateService.prepare` 只从当前 `EmailDraft` 派生规范化载荷、附件字节、账户主体、revision 与摘要，不信任调用方提交正文；计划同时绑定请求者，列表、批准、派发和核对拒绝其他主体。`approve` 绑定计划 revision、批准 actor、nonce、账户主体和期限，并再次核对本地草稿；`dispatch` 在账户锁内复核草稿、账户、批准与 nonce，先把 `dispatch_intent` 和已消费批准写入同一记录，再最多调用一次连接器。

    明确 `rejected` 回执落为 `failed`；调用异常、超时、无效响应和回执丢失落为 `unknown`。创建响应直接确认时记 `verification_method=create_response`；`unknown` 只允许按原 `operation_id` 查询，找到且远端内容摘要一致时转为 `succeeded` 并记 `api_query`，不一致保持 `unknown / mismatch`，未找到或查询不可用保留未知而不重发。计划、批准、意图与回执跨重启保留；安全列表只含本地草稿标识、revision、状态、期限和回执，不含正文、收件人、附件名或远端草稿标识。真实 Gmail drafts API、update/delete、真实网络与 TLS 验收仍未开始。

267. LATER-05 切片 16：合成云草稿的工作台入口。`prepare_private_cloud_draft` 通过 `target.match_text` 匹配当前本地草稿，只有唯一结果才创建计划。宿主在原请求的 `mobile_agent_artifacts` 保存 `cloud_draft_create`、计划标识及固定的本地草稿 revision。模型只收到准备状态。批准、派发与核对推进计划自己的 revision，原结果卡仍指向同一计划。未派发时原草稿发生变化或消失，结果卡显示失效。

    已配对设备可读取 `GET /mobile/cloud-draft/create/{plan_id}` 及其 `/page`。同一路径的 `POST /approve` 接受 `expected_revision`，`POST /dispatch` 再接受 `approval_id`，`POST /reconcile` 使用空 JSON 对象并按原操作查询。所有操作复用设备会话与同源 CSRF 校验，计划只对原请求设备可用。批准口令由宿主保管，用户预览包含目标邮箱、主题、收件人、正文及附件摘要，回执投影仅给状态与核对结果。恢复发现已持久化派发意图且同账户没有在途写时，核对将意图结算为未知并进入原操作查询。schema 保持 **61**。这组路由由合成演练宿主装配。

268. LATER-05 切片 17：云草稿创建记录按本地草稿找回。保留 `operation_id` 的原请求重放语义。不同请求识别到同一本地草稿存在 `dispatch_intent`、`unknown` 或 `succeeded` 记录时，原设备可打开该记录，其他设备不能得到计划内容和链接。草稿 revision 变化与工作台重启都沿用此前的记录。批准和派发在各自事务内拒绝已有创建记录的旧计划。明确拒绝形成 `failed` 后允许新建计划，仍需新的批准。

    合成工作台草稿页从创建台账读取原设备的状态与链接。映射登记、远端查询和数据库 schema 保持原有接口，读取页面不触发连接器。Pi 的工具只返回待核对或已创建状态，链接仍由宿主通过请求产物登记。

269. LATER-05 切片 18：`POST /mobile/cloud-draft/create/{plan_id}/observe` 接受空 JSON 对象，只允许核对已有确认回执的云草稿。宿主从原记录取邮箱与受保护的远端引用，检查原设备、账户主体、同意版本与单独的 `cloud_draft.read` 能力。页面读取复用已保存记录。创建结果未知仍走 `/reconcile`，它按原操作标识查询创建结果。

    计划的可选 `remote_observation` 保存最近一次 `state` 和 `checked_at`。状态为 `unchanged`、`changed`、`not_found` 或 `unavailable`。内容以创建时的摘要为基准；查无记录只表示本次未找到。创建回执的状态、验证方法和时间保留，远端标识、摘要与正文不进入观察结果。没有历史观察的旧 v61 记录可直接读取。

270. LATER-05 切片 19：`prepare_private_cloud_draft_update` 用可辨认片段定位已保存的本地草稿，要求有同一邮箱下已确认的云端版本和较新的本地草稿。计划新增可选 `update_target`，绑定前一确认计划、受保护远端引用和预期摘要。手机复用既有预览、批准、派发和核对接口，通过 `operation` 区分创建与更新，并显示确认版本和待更新内容。

    更新需单独 `cloud_draft.update` 能力和独立批准。宿主确认本地草稿与远端基准仍适用后落派发意图。合成连接器在同一次更新中比较原草稿摘要，远端变化或不存在时拒绝写入。回执丢失后只按更新操作查询，同时核对远端标识与新摘要。旧回执不变。草稿页按本地 revision 选择最新的已确认或仍在核对的记录，阅读旧回执不会改变当前绑定。

271. LATER-05 切片 20：`prepare_private_cloud_draft_delete` 可通过本地草稿定位已有的确认副本。手机也可对最新确认计划调用 `POST /mobile/cloud-draft/create/{plan_id}/prepare-delete`，只返回新删除计划的预览页。删除绑定源计划、原账号、受保护的远端引用和确认摘要，预览复用上次确认的云端内容。用户另行批准与执行，`cloud_draft.delete` 能力独立登记。

    删除连接器只收账户、操作标识、目标和预期摘要。明确确认或原操作查询返回绑定目标的删除证据，才把该删除计划标为成功。未找到、超时或无有效回执保留未知。计划 JSON 新增可选 `delete_target` 和 `create_after_delete_plan_id`。确认删除后保留所有旧回执与本地草稿，允许新请求创建新计划；旧的创建、更新和删除批准继续受其原基准约束。数据库仍用 v61，字段缺省使用旧语义。

272. LATER-05 切片 21：`GET /mobile/inbox/{inbox_item_id}/attachments/{revision}/{index}` 在已配对的手机会话中下载一份已保存邮件的原附件。序号从 1 开始。宿主显式绑定读取账号，从固定邮件版本取得附件来源引用，核验读取器当前邮箱主体。响应只提供原件字节和下载文件名，保持 `attachment`、`application/octet-stream` 及 `no-store`。页面与请求参数不需要远端邮件或附件标识。手机连接中断或 Pi 请求停止时，取消所选附件的读取。主体核验和附件读取共用 15 秒期限，超时返回 `deadline_exceeded`。取消后的迟到结果不返回字节或登记附件。无接口字段或数据库迁移。

    打开邮件页面只产生链接。账号撤销或邮件版本变化时停止返回字节，未配置读取器、旧邮件无附件引用和超限附件也不会生成链接。与邮件回复和转发共用 8 MiB 单附件读取上限及字节长度核对。不另存附件内容，无表或迁移变化。

273. `POST /mobile/agent` 新增可选 `branch_from_request_id`，用于从同一设备的已完成轮次建立新的显式请求。来源轮次必须 `settled`、属于同一设备并保存了 Pi 用户 entry；新请求沿用来源 WorkItem。`parent_request_id` 如同时提供，必须等于分支来源。宿主恢复该 WorkItem 的私有 checkpoint，从来源轮次的 Pi 用户 entry 父入口建立 native branch；第一轮来源没有父入口时清空空 leaf。后续已完成的手机轮次不进入新分支，旧答复、附件、批准、计划和执行回执全部保留。

    `MobileAgentRequestView.can_retry_from_turn=true` 表示原答复页可提供 `GET /mobile/agent/{request_id}/retry/page`。重试页预填原文字、保留模型与推理强度选择；来源含附件时默认勾选沿用，也可取消后提交本次图片和文件，或直接由 JSON 提交新附件。`reuse_attachments_from` 与 `branch_from_request_id` 同时出现时必须指向同一轮，复用仍走既有附件来源链接而不复制字节。隐藏字段 `branch_from_request_id` 与请求 JSON/表单字段同名。宿主在受理时再次校验设备、遗忘状态、来源状态与 checkpoint。新请求成功写入后才会启动 Pi，再次提交同一请求标识必须保持相同分支来源，否则 `request_id_conflict`。

    schema 由 **67** 升至 **68**，`mobile_agent_requests` 增加可空 `branch_from_request_id`、`pi_user_entry_id` 和 `pi_branch_from_entry_id`，并为 `branch_from_request_id` 建立部分索引。Pi checkpoint 增加可选最近用户 entry 与其父入口；这些 Pi 标识只保存在宿主和私密快照中，不进入手机结果、模型工具结果、日志或通知。v68 迁移逐列检查并补齐，可安全重放；回退到 v67 使用迁移前备份。

274. 已配对手机的设置与能力读取增加 `GET /mobile/capabilities` 和 `GET /mobile/settings/page`，二者都要求当前设备会话且拒绝查询参数。JSON 返回 `{ view: PersonalAgentCapabilitiesView }`；页面由同一视图在服务端渲染。`PersonalAgentCapabilitiesView` 包含检查时间、宿主装配范围、是否做过联网探测、按状态汇总的数量、能力条目和 `external_effects:"none"`。装配了 Pi 请求服务时，视图另含可选 `conversation_preferences`，只提供默认模型友好名称、默认推理强度和模型总数；该数据用于让用户确认新对话实际采用的配置。经 `personal-agent:start` 启动且启动体检通过时，视图另含可选 `host_setup`，只投影体检状态、核心是否就绪、四类计数、已脱敏检查条目和电脑端下一步；不包含命令输出中的路径、账户、密钥或内部对象。直接使用旧 `--listen` 入口时该字段缺省，其余能力快照不变。

    条目由宿主实际装配结果生成，不读取远端账户，也不返回账号主体、密钥、端点、路径、MCP 地址、设备节点、模型内部标识或 provider 标识。语音输入和语音答复分别报告，手机录音的独立转写、旧 `private_audio` 回退与 Windows 或回环朗读互不冒充。设置读取只组织现有能力，不提供写入路由；账号、模型端点、系统权限和工具目录继续由电脑端配置。无表、字段或数据库迁移。

<a id="health-improvement-proposals"></a>

275. LATER-01 健康事件自动改进提案。`DOMAIN_DB_SCHEMA_VERSION` 由 **68** 升至 **69**，新增 `health_improvement_incidents`，以 `incident_id` 为主键并约束 `(signal_key, revision)` 唯一。`signal_key` 是 `source_kind + failure_state + code` 的 SHA-256；持久记录严格校验来源、失败状态、稳定错误码、当前失败次数、首次/最近观察时间、观察次数、恢复时间及可选 suggestion/prompt 关联。记录不保存事件标识、对象标识、账户/租户、消息或错误正文。

    `HealthImprovementService.tick()` 聚合当前 `ObservationFailure`，持续信号复用同一 incident；恢复时写入 `recovered_at` 并使关联建议过期，之后同一信号重新出现才递增 revision。建议复用既有 `Suggestion(kind=improvement_health)` 与 `SuggestionPrompt`，手机按“健康检查”显示。策略暂停时不发布；静默、每日预算、单周期最多 2 条和开放队列最多 20 条均在宿主执行。普通调度器跳过健康建议的来源失效扫描，由健康服务按恢复状态管理生命周期。回退到 v68 使用迁移前备份。

这些测试在实现后分别标记 L0/L1/L2/L3 结果；本文不构成任何一项已经通过的证据。

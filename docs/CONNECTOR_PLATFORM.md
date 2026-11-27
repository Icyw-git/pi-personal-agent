# 连接器底座与 Canvas 接入（R8 切片 1–6）

日期：2026-11-14。状态：**Canvas 真实只读已由用户本人完成 `setup` 并确认课程读取正常；上传、提交与重交仅完成离线计划/批准与派发核心，使用合成连接器验证，零真实上传、零提交、零重交。**

本批交付“通用底座 + 一个只读课程连接器 + 本地文件预检 + 上传计划/批准 + 单文件派发核心 + 提交计划/批准与单次派发核心 + 重交计划/批准与单次派发核心”，不包含真实上传/提交/重交适配器、互动或消息发送。同一注册表也为 R7 的 `email.send` 派发提供能力门；目前只有合成邮件 manifest 声明该能力，真实邮件连接器仍只能只读或离线生成草稿。

关联：[交付路线图](DELIVERY_ROADMAP.md) · [数据与接口契约](DATA_AND_API_CONTRACTS.md) ·
[隐私与行动安全](PRIVACY_AND_ACTION_SECURITY.md)

## 1. 目标与非目标

目标：

- 用宿主受控的连接器 manifest、注册表与凭据保险库统一接入真实账户。
- 一次配置后不再重复输入密码/令牌；秘密只存在 Windows 凭据管理器。
- 先接上海交通大学 Canvas（`oc.sjtu.edu.cn`）的只读课程、作业与本人提交状态。
- 保持可扩展：新增平台只增加 manifest、窄端口适配器和入口命令，不改动领域层。

非目标：

- 不实现真实上传或提交适配器、重交、评论、点赞、私信或任何外部写；上传与提交
  只完成离线计划/批准与派发核心，连接器仍只声明 `course.read`。
- 不实现通用动态插件加载、第三方脚本目录、任意 JS/shell 连接器或浏览器 Cookie 复用。
- 不接 Bilibili 非官方 Cookie API，不接个人微信非官方自动化。
- 不声称 OS 级隔离；本批仍运行在普通 Windows 用户权限下。

## 2. 为什么不是“把任意脚本当插件”

连接器是宿主代码的一部分，而不是模型或用户可即时加载的扩展包。原因：

1. 能力必须可审查。manifest 在组合根静态登记，声明服务、能力、认证方式与允许主机；
   连接器不能自行申请新能力或新主机。
2. 秘密不能交给任意代码。连接器只能通过 `CredentialVault.use()` 在短回调内取得秘密，
   端口不提供明文导出、枚举或长期句柄。
3. 权限检查必须在 host/broker 代码里，不能放在 Skill、workflow 或提示词里。
4. 动态加载会让“批准的范围”和“实际执行的代码”脱钩；本阶段不做。

因此“可扩展”体现在稳定的契约与注册流程，而不是运行时加载第三方插件。

## 3. 分层与数据流

```
入口 CLI（r8Canvas）
  → ConnectorRegistry（manifest 校验、能力/主机闸门）
  → ConnectorAccountService（账户状态机、主体）
  → CredentialVaultService（秘密写入 OS 保险库；元数据写私有库）
  → CourseReadService（账户 active、远端主体一致）
  → CanvasReadConnector（GET-only、固定主机、Bearer 头）

入口 CLI（r8Canvas upload）
  → CourseUploadDispatchService（course.upload 能力门、计划/批准复核、
    本地预检与字节重读、意图先写）
  → CourseUploadConnector（当前为 fail-closed 占位，未启用真实上传）
```

- 契约：`src/contracts/credential.ts`、`src/contracts/connector.ts`。
- 端口：`src/ports/secretStore.ts`、`src/ports/credentialVault.ts`、
  `src/ports/courseReadConnector.ts`、`src/ports/courseUploadConnector.ts`、
  `src/ports/localFileSource.ts`。
- 应用：`credentialVault.ts`、`connectorRegistry.ts`、`connectorAccountService.ts`、
  `courseReadService.ts`、`courseUploadBinding.ts`、`courseUploadPlanService.ts`、
  `courseUploadDispatchService.ts`。
- 适配器：`src/adapters/canvas/`；OS 保险库：`src/infrastructure/credentials/`。

## 4. manifest 规则

`connectorManifestSchema` 是严格对象，额外字段被拒绝：

- `connector_id`：小写字母开头，仅允许 `a-z0-9-`。
- `service`：`email | course | social | message`。
- `capabilities`：必须非空、去重，且首段与 `service` 一致；例如课程连接器不能声明
  `email.send`。
- `allowed_hosts`：精确主机名，拒绝通配符、端口与路径。
- `auth_kind`：`password | personal_access_token | oauth2 | cookie_session | qr_session`。
- `receipt_query` 与 `max_read_items` 只描述能力上限，不授予权限。

注册表在有网络调用之前拒绝未知连接器、未声明能力和越界主机。

`email.send` 由行动中心在派发前显式调用 `assertCapability` 检查，位置早于保险库读取、网络调用与任何写入。只有 fake 邮件 manifest 声明该能力用于 L0 合成链路；真实邮件连接器尚未声明，因此真实发送在代码路径上被拒绝，而不是依赖 UI 或提示词约束。

`social.react` 采用同样规则：R9 的互动服务在派发前检查 manifest；目前只有合成社交连接器 `fake-social` 声明 `social.read` 与 `social.react`，真实互动平台尚未接入。未声明时计划保持 `approved`，不写派发记录、不调用网络。

`receipt_query` 决定派发后是否允许回执查询。为 `false` 时仍允许一次发送，但核验固定为 `unverified`（`verification_unavailable`）并标记需要关注，不会伪造远端对象或轮询未声明的能力。

## 5. 凭据保险库

秘密：

- 写入 `SecretStore`，Windows 下实现为 `@napi-rs/keyring` 的 `AsyncEntry`。
- 目标名称固定为 `credential:<credential_id>`，不包含账户名、邮箱、地址或秘密片段。
- 使用异步 API：同步 `Entry` 在生产探针中出现过删除后仍可读取；异步删除后必须读回确认。

元数据（私有 SQLite `credential_metadata` 表）：

- 只保存 `credential_id`、`account_id`、`connector_id`、`kind`、`scopes`、
  创建/更新时间与可选到期时间。
- 相同 `(account_id, connector_id, kind)` 再次写入视为轮换：保留原 `credential_id`，
  覆盖 OS 秘密并更新范围，不产生第二条记录。
- 容量上限 `StoreLimits.maxCredentials`（默认 100）。元数据写失败时，新秘密会被清理；
  轮换失败不删除旧秘密。

`use(credential_id, purpose, action)` 的约束：

- 先检查凭据未过期、账户为 `active`、连接器绑定一致。
- `purpose = write` 需要 `scopes` 含 `write`；Canvas 只申请 `read`。
- 秘密只出现在回调参数中，不进入返回值、对象、事件、错误或日志。

## 6. Canvas 只读连接器

固定配置：

| 项目 | 值 |
|---|---|
| connector_id | `canvas-readonly-v1` |
| 基础地址 | `https://oc.sjtu.edu.cn` |
| 认证 | Personal Access Token，`Authorization: Bearer` |
| 能力 | `course.read` |
| 允许主机 | `oc.sjtu.edu.cn` |
| 上传能力 | 未声明；`course.upload` 不授予，`upload` 在联网前失败关闭 |
| 提交能力 | 未声明；`course.submit` 不授予，`submit` 在联网前失败关闭 |
| 重交能力 | 未声明；`course.resubmit` 不授予，`resubmit` 在联网前失败关闭 |

只调用以下 GET：

- `/api/v1/users/self`：远端用户 id，用于账户主体核验。
- `/api/v1/courses?enrollment_state=active`：本人活动课程。
- `/api/v1/courses/:course_id/assignments`：作业列表。
- `/api/v1/courses/:course_id/assignments/:assignment_id`：单个作业详情，
  额外返回 `unlock_at`、`lock_at`、`updated_at` 与 `allowed_extensions`。
- `/api/v1/courses/:course_id/assignments/:assignment_id/submissions/self`：本人提交状态。

安全与稳定性约束：

- 令牌只放请求头；不进 URL、查询参数、日志或返回值。
- `redirect: "error"`，不跟随重定向到其他主机。
- 单次响应有字节上限；超限返回 `payload_too_large`。
- 429/5xx 最多重试一次；401 → `reauth_required`，403 → `forbidden`，
  404 → `precondition_failed`，结构不符 → `connector_response_invalid`。
- 缺省读取一页，并报告 `has_more`。显式设置 `max_pages` 后，最多读取 5 页并返回 100 条，默认条数 20。
- 根据 [Canvas 官方分页文档](https://developerdocs.instructure.com/services/canvas/basics/file.pagination)，适配器使用 `Link` 给出的下一页地址，保留不透明的分页值。只接受指向同一列表、保留原筛选条件的分页参数。无法续读或还有未返回内容时保持 `has_more=true`。下一页地址不进入 Pi 的工具结果。
- `assignment` 读取单个作业详情，额外返回 `unlock_at`、`lock_at`、`updated_at`
  与 `allowed_extensions`；缺失的可选字段省略，`allowed_extensions` 恒为数组。
  这些字段只用于读取和后续上传前核对，不代表平台接受任何文件。

账户主体：

- `setup` 先用令牌调用 `users/self`，得到远端用户 id。
- 账户 `subject_ref` 保存该 id（私密对象），读取前再次核验；不一致返回
  `account_subject_mismatch`，整批拒绝。
- 本地账户 id 固定为 `canvas-oc-sjtu`；不包含学号、邮箱或姓名。

<a id="course-mobile-read-offline"></a>

### 6.0 手机用自然语言查询课程（L0）

GATE-03 的独立合成宿主提供 `read_private_courses`。用户可以问「这门课的作业什么时候截止，我交了吗？」Pi 使用 `courses` 找课程，用 `assignments` 查作业和截止时间，用 `submission` 查本人提交状态。Pi 可设置返回条数和读取页数。结果中的 `has_more` 表示列表尚未读全。账户由宿主绑定，工具沿用 `CourseReadService`，无需新页面或数据迁移。

用户也可以问「期末报告要求是什么，可以提交 PDF 吗？」Pi 找到对应课程和作业后调用 `assignment`。详情包含截止、开放与锁定时间，以及平台声明的提交方式和文件扩展名。扩展名只适用于文件上传，空数组表示平台未列明。适配器将 Canvas 的作业说明转换为纯文本，只在此查询中返回。Pi 可按问题设置 `max_chars`，默认 4,000，范围 100–20,000。超出预算时标明 `instructions_truncated`；无可读说明时返回 `null`。附件和说明中的链接均不由本次查询读取。上传与提交仍使用原绑定、批准与核对流程。[Canvas 作业接口](https://developerdocs.instructure.com/services/canvas/resources/assignments)

| 规则 | 验证 | 结果 |
| --- | --- | --- |
| 只允许已配对且活动的设备读取 | 用活动设备读取，然后冻结同一设备并再次调用 | 正常读取成功，冻结后连接器调用数不增加 |
| 读取绑定原账户及远端主体 | 现有账户和主体反例与新增工具共同复用课程服务 | 暂停、撤销、错误主体和错误目标被拒 |
| 只读取平台状态 | Pi SDK 与替身模型从手机请求依次查询课程、作业和本人提交 | 首次查询使用合成平台，答复显示提交状态，不返回远端提交号，也没有派发 |
| 下一页仍限原名单和读取额度 | 合成分页覆盖跨页重复、停止请求、跨站和错课程地址、附带额外参数 | 去重后按条数返回。已停止或不符范围时，不发出下一页请求 |
| 说明只按单项查询返回 | 正式宿主与 Pi SDK 替身模型用第二页的课程继续定位作业，读取合成 HTML 说明 | 模型获得纯文本、提交格式和截断状态。脚本、链接地址和令牌未进入工具结果；写操作与云模型调用均为零 |

复跑命令为 `node ./node_modules/vitest/vitest.mjs run --no-cache test/integration/gate03MobilePi.test.ts test/application/courseRead.test.ts`，共 11 项通过。

分页验证用 `node ./node_modules/vitest/vitest.mjs run --no-cache test/adapters/canvasReadConnector.test.ts test/integration/personalAgentCanvas.test.ts`，共 21 项通过。合成替身使用了不透明页码，实际 Canvas 返回的分页链接留联合验收。

正式宿主也可以按[工作台 Canvas 接入](PERSONAL_AGENT_HOST.md#手机只读查询-canvas-课程)单独启用。合成回归使用同一 Canvas 适配器和内存凭据库，检查启动时零凭据读取、零 Canvas 请求，同主体读取和不同主体换令牌被拒。令牌只用于固定地址的 GET 请求鉴权，没有进入模型消息或手机流。实际账号、华为浏览器和实际模型选工具的效果留联合验收。

<a id="course-mobile-prepare-upload"></a>

### 从对话准备 Canvas 作业文件（L0）

已连接 Canvas 后，在「问 Pi」说明作业和要用的文件，例如「用这条消息里的附表和电脑上的本次报告.pdf，准备数据科学的期末报告提交预览」。Pi 可沿用课程查询和电脑文件查找，再用 `prepare_private_course_upload` 提供课号、作业号、本机路径或当轮附件的序号和名称。电脑文件和手机附件可合在同一份预览。准备沿用既有作业状态检查，宿主用已绑定的 Canvas 账户只读核对主体、开放窗口、提交方式、文件格式和大小。分块上传的附件逐块计算整份文件的摘要，不生成电脑副本。

准备成功后，「本次结果」显示作业、截止时间、文件名和大小。计划和原请求关联在同一个事务中保存。同轮重复准备相同作业与文件版本只保留一份计划。取消后或设备不再有效时停止保存。工具结果不包含路径、凭据、摘要或文件正文。后台提案调研仍只读，现有批准、上传和正式提交入口各自沿用原有条件。

| 规则 | 验证 | 结果 |
| --- | --- | --- |
| 文件与作业要求一致 | Pi SDK 加替身模型先试 `.txt`，再选择允许的 `.pdf` | 错误格式被拒，PDF 出现在原对话预览 |
| 重复准备保留同一份计划 | 同一轮连续提交两个等价工具调用 | 两次均返回准备完成，原请求只有一项预览 |
| 手机与电脑文件可一起准备 | 同时选电脑 PDF、手机小附件和分块附件，另试错配名称 | 一份预览包含三份正确文件，错配被拒，重开临时库后的摘要逐份匹配原件 |
| 准备不产生远端写操作 | 替身 Canvas 记录所有请求方法，检查模型输出与手机页面 | 只有 GET，凭据和文件字节未进入结果，公开模型调用为零 |

```powershell
node .\node_modules\vitest\vitest.mjs run --maxWorkers=1 test/integration/personalAgentCanvas.test.ts test/application/courseFilePreflight.test.ts test/application/courseUploadPlan.test.ts test/application/mobileCourseSubmissionHttp.test.ts test/application/mobileWorkspaceUi.test.ts test/integration/privatePcFiles.test.ts
npm run typecheck
```

初次接入的 55 项定向回归通过，目录联接用例因环境权限跳过。本轮增加手机附件后，使用上述 Canvas、文件预检和上传计划三个文件验证，19 项通过。无数据库结构迁移。用新版本生成预览后，如需回退到无法识别该结果类型的旧构建，沿用换版前已验证的备份。把手机附件交给后续上传派发、真实账号的写入和华为验收继续留 GATE-08。

### 6.1 课程文件本地预检（零网络）

`preflight` 只读取用户在命令行显式点名的本地文件，生成快照摘要，不复制字节、
不写入私有库、不创建计划或批准，也不联系 Canvas：

```text
CourseFilePreflight
  account_id / remote_course_id / remote_assignment_id
  files[]: name, byte_length, digest_sha256
  total_bytes
  snapshot_digest
  remote_contacted: false
  checked_at
```

- 只接受普通文件；符号链接、目录、空文件和不可读路径被拒绝。
- 默认最多 10 个文件、单文件 25 MiB、总计 50 MiB。
- 快照摘要绑定账户、课程、作业、文件顺序、基本名、字节数和 SHA-256；
  后续上传必须重新读取并比对同一摘要，文件变化即停止并重新预检。
- 只校验本地账户为 `active` 的课程账户；不调用 `users/self`，因此不证明远端
  主体、作业开放状态或文件类型被平台接受。
- 路径不进入结果或安全日志；文件基本名和摘要只在本机 stdout 显示。

### 6.2 上传计划与本地批准（零远端写）

`plan` 在预检基础上读取一次作业详情，生成绑定账号、作业版本与文件快照的
本地计划；`approve` 再次读取同一批文件与作业，摘要不一致即拒绝。这两条命令
本身不上传、不提交、不修改远端状态；上传只能走 6.4、提交只能走 6.5 的独立
派发命令，且当前能力未授予，会在本地失败关闭。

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

- 生成计划前要求：账户 `active`、远端主体与账户一致（`users/self`）、作业已发布、
  接受 `online_upload`、当前在 `unlock_at` 与 `lock_at` 之间；文件扩展名必须
  在作业的 `allowed_extensions` 内（列表为空时不限制）。
- `plan_digest` 覆盖账号、课程、作业名、`updated_at`、时间窗口、提交类型、
  允许扩展名与 `snapshot_digest`；作业或文件任一变化都使批准失败。
- 计划只存基本名、长度、摘要与安全作业字段；不存路径、文件字节、成绩或描述。
- 批准有独立期限（默认 15 分钟），只绑定本地计划修订；过期后需重新批准，
  但不会延长远端作业窗口。批准本身不执行上传。
- 丢弃只改本地状态，不联系连接器、不撤销任何远端内容。
- 计划容量上限 `StoreLimits.maxCourseUploadPlans`（默认 200）。

### 6.3 Canvas 文件上传接口核验（公开文档，未调用真实服务）

本切片只核对 Canvas 公开的上传协议，用合成连接器验证本地派发语义，未向
`oc.sjtu.edu.cn` 或任何上传主机发起写请求。公开文档描述的三步流程如下：

1. `POST /api/v1/courses/:course_id/files`：提交 `name`、`size` 等文件元数据，
   返回 `upload_url` 与 `upload_params`。
2. 向 `upload_url` 发送 `multipart/form-data` POST：逐项带上 `upload_params`，
   `file` 字段必须放在最后。
3. 上传主机返回 201，或返回 3XX 并在 `Location` 上完成后续 GET；最终取得含
   `id` 的文件对象。只有拿到合法远端文件 id 才算上传成功。

约束与未决项：

- `upload_url` 通常位于 Canvas 之外的主机；必须在真实探测确认后把**精确主机**
  加入 manifest 允许列表，拒绝通配符。不得向未声明主机发送令牌或文件字节。
- `upload_params` 是短期签名材料，与上传 URL 一样不进入日志、存储、错误或返回值。
- 3XX 只允许跳到允许列表内主机；不跟随任意重定向。请求发出后超时、断连或响应
  无法解析一律记为 `unknown`，只核对不重发。
- 上传成功不等于已提交作业；提交需要 `online_upload` submission 调用、远端文件
  id 和新的批准，属于后续切片。
- 截至本切片仍未验证：SJTU 实际返回的上传主机与重定向目标、课程文件端点是否
  适用于作业提交、成功状态是 201 还是 3XX、写范围（scope）要求，以及平台是否
  接受实际文件类型。真实上传前必须先用用户点名的对象做只读探测。

### 6.4 上传派发（离线核心，零真实上传）

`upload` 一次只派发一个文件，记录唯一键为 `(plan_id, file_index)`；同一计划
同一文件最多一次。失败或未知都不能在原记录上重试，必须重新预检、重新计划、
重新批准。上传成功也不代表作业已提交。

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
  remote_file_id?        # 仅平台文件 id；不含 URL、签名参数或响应正文
  error_code?
  recorded_at / updated_at / settled_at?
```

- 能力门先于一切：`registry.assertCapability(connector_id, "course.upload")` 在
  读取存储、保险库、网络和文件之前执行。Canvas manifest 目前只声明
  `course.read`，因此真实 `upload` 返回 `forbidden`；`check` 显示
  `upload_enabled=false`，`dispatches` 不联系远端。
- 写意图前依次复核：计划修订与 `approved` 状态、批准绑定 `plan_revision - 1`
  且摘要一致、批准未过期、文件序号有效、计划快照摘要自洽、账户存在且连接器
  匹配、没有同计划同文件的历史派发、本地重新预检与计划文件完全一致、远端作业
  仍可上传且 `plan_digest` 未变、文件字节的名称/长度/SHA-256 与批准一致，并在
  写意图前再次检查批准期限与作业窗口。
- 远端复核结束后，意图事务内再按当前台账复查一次（AUDIT-02）：重读计划与
  revision、批准绑定、账户状态/主体/同意版本、连接器匹配与批准 nonce 对象；
  通过后在同一 `BEGIN IMMEDIATE` 事务内消费批准并写意图。期间被暂停、撤销、
  改绑或删除 nonce 时整笔回滚，连接器调用为 0，不留下意图或已消费批准。
- 顺序固定为“先写 `intent_recorded`，再调用连接器，最后结算”。进程在两步之间
  退出时记录保持 `intent_recorded`，`dispatches` 标记 `needs_review=true`。
- 结算规则：连接器明确成功且远端文件 id 形状合法 → `succeeded`；调用前已证明
  未发送 → `failed`；超时、抛错、响应异常或 id 非法 → `unknown`。`unknown`
  只能核对，不自动重发、不换通道。
- 计划、记录与日志都不保存路径、文件字节、上传 URL、签名参数或响应正文；
  只保存基本名、长度、SHA-256、安全作业字段与远端文件 id。
- 派发记录容量上限 `StoreLimits.maxCourseUploadDispatches`（默认 200），
  私有库 schema v8。

### 6.5 提交计划与单次派发（离线核心，零真实提交）

提交只消费**已成功上传**的远端文件。首次提交只允许当前远端提交为
`unsubmitted` 的作业；已有提交必须走 6.6 的重交计划，两者不共用计划、批准、
能力或摘要前缀。

```text
CourseSubmissionPlan
  plan_id / revision / mode=first_submission
  account_id / remote_course_id / remote_assignment_id
  assignment: name, due_at, unlock_at, lock_at, updated_at,
              submission_types, allowed_extensions, published
  baseline: remote_submission_id, workflow_state,
            attempt?, submitted_at?
  supersedes?            # 仅重交计划存在，见 6.6
  files[]: dispatch_id, remote_file_id, file{name, byte_length, digest_sha256}
  plan_digest
  state: prepared | approved | discarded
  approval?: approved_by=local_user, approved_at, expires_at,
             plan_revision, plan_digest
  created_at / updated_at
```

- `submit-plan` 只接受同一账户、课程、作业下 `succeeded` 且带合法
  `remote_file_id` 的上传派发；重复派发 id、重复远端文件、跨作业引用整体拒绝。
- 当前提交必须同时满足 `workflow_state="unsubmitted"` 与
  `submitted_at` 缺失；提交基线（id/状态/attempt/时间）进入 `plan_digest`，
  远端一旦提交，批准与派发都会失败。
- `plan_digest` 还覆盖作业名、`updated_at`、时间窗口、提交类型、允许扩展名与
  有序文件引用；任何漂移都需要重新计划、重新批准。
- 批准有独立期限（默认 15 分钟），绑定计划修订与摘要；丢弃只改本地状态。
- 计划容量上限 `StoreLimits.maxCourseSubmissionPlans`（默认 200）。

```text
CourseSubmissionDispatch
  dispatch_id / revision
  plan_id / plan_revision / mode
  account_id / remote_course_id / remote_assignment_id
  plan_digest / approval_expires_at
  supersedes?            # 仅重交派发存在
  files[]: dispatch_id, remote_file_id, file{...}
  state: intent_recorded | succeeded | failed | unknown
  remote_submission_id? / attempt? / workflow_state? / submitted_at?
  error_code?
  recorded_at / updated_at / settled_at?
```

- 能力门 `registry.assertCapability(connector_id, "course.submit")` 在本地读取
  计划与模式后、保险库、网络与任何写入之前执行。Canvas manifest 目前只声明
  `course.read`，因此真实 `submit` 返回 `forbidden`；`check` 显示
  `submit_enabled=false`，`submissions` 不联网。
- 每个计划最多派发一次；失败或未知都只能新开计划，不在原记录上重发。
- 写意图前复核：计划修订、`approved` 状态、批准绑定与期限、计划摘要自洽、
  账户与连接器匹配、无历史派发、上传引用仍为同一成功记录、远端作业仍可上传、
  远端提交基线未变；写意图前再次检查批准期限与作业窗口。
- 顺序固定为“先写 `intent_recorded`，再调用连接器，最后结算”。连接器明确
  成功不等于提交已确认：必须用同一 actor 只读回提交，提交号与 attempt 一致、
  且出现 `submitted_at` 与非 `unsubmitted` 状态，才记为 `succeeded`。
  读回失败记 `verification_unavailable`，字段不一致记 `verification_mismatch`，
  两者都保持 `unknown`，只核对不重发。
- 连接器抛错一律记 `unknown` / `interrupted_needs_review`；只有明确证明调用前
  未发送才记 `failed`。
- 计划、派发与日志都不保存本地路径、文件字节、请求正文、响应正文、令牌或
  Cookie；只保存安全作业字段、远端文件 id、远端提交 id/attempt/状态/时间。
- 派发记录容量上限 `StoreLimits.maxCourseSubmissionDispatches`（默认 200），
  私有库 schema v10（v9 的提交表在本切片增加 `mode` 与 `supersedes_json`，
  既有行默认 `first_submission`）。

### 6.6 重交计划与单次派发（离线核心，零真实重交）

重交是单独需求：必须显式声明被替代的远端提交（`superseded_submission_id` +
`superseded_attempt`），使用独立能力 `course.resubmit`、独立计划与独立批准。
仅凭“远端已有提交”不会推断覆盖关系。

```text
CourseSubmissionPlan (mode=resubmit)
  ...同 6.5...
  mode: resubmit
  baseline: 当前已提交快照（id/状态/attempt/时间）
  supersedes: 被替代提交的快照，必须与显式声明一致
  plan_digest: course.resubmit.v1（额外覆盖 supersedes 字段）
```

- `resubmit-plan` 只接受同一账户、课程、作业下已成功上传的派发；远端当前必须
  已提交（`submitted_at` 存在、状态非 `unsubmitted`），且提交 id 与 attempt 与
  声明完全一致，否则整体拒绝。
- 首次提交继续使用 `course.submit.v1` 摘要前缀，既有计划不因本切片失效；重交
  使用 `course.resubmit.v1`，两种计划不可能互相冒充。`mode`、`supersedes` 写入
  后不可修改。
- 批准与派发必须走 `resubmit-plan` + `submit-approve` + `resubmit`；`submit` 命令
  带 `expected_mode=first_submission`，`resubmit` 带 `expected_mode=resubmit`，
  命令与计划模式不一致时零调用拒绝。
- 能力门按计划模式选择：首次提交要求 `course.submit`，重交要求
  `course.resubmit`。正式 Canvas 清单未声明提交或重交，因此真实
  `resubmit` 在保险库与网络之前返回 `forbidden`；`check` 显示
  `resubmit_enabled=false`。
- 重交成功判据比首次提交更严：读回必须同时满足提交号与 attempt 与连接器返回
  一致、状态非 `unsubmitted`、**attempt 严格大于被覆盖的 attempt**、且出现
  **新的 `submitted_at`**；任一不满足保持 `unknown`，只核对不重发。
- 每个重交计划最多派发一次。结果未知时先只读核对，不重放或换通道。若另行批准新尝试，须以最新读回重新确认覆盖关系并建立新计划。

<a id="gate-08-offline"></a>

### 6.7 GATE-08 接口核对与验收准备

Instructure 将取得上传文件 ID 和提交作业定义为两个步骤。[提交接口](https://developerdocs.instructure.com/services/canvas/resources/submissions#method.submissions.create)接受 `online_upload` 和已上传的 `submission[file_ids][]`。在授权的学生身份下，通过[单条提交读回](https://developerdocs.instructure.com/services/canvas/resources/submissions#method.submissions_api.show)核对目标、状态、提交 ID、`attempt` 和 `submitted_at`。项目当前只读连接器使用 `submissions/self`。公开文档的提交接口并未给重交提供单独的端点或项目审批所需的覆盖条件。项目继续分别校验 `course.submit` 与 `course.resubmit`，并在派发前复读批准的基线。

| 单独验收的动作 | 预览和批准 | 完成证据 |
|---|---|---|
| 首次提交 | 指定账户、课程、作业、未提交基线、最终文件字节及上传文件 ID、一次派发和期限 | 回读同一学生与作业，提交 ID 和 attempt 与响应一致，出现提交时间，并核对提交关联的文件 |
| 重交 | 另批同类信息，明确被替代的提交 ID、旧 attempt 和提交时间 | 除首次提交的核对项外，读回 attempt 严格增加且提交时间更新。提交 ID 可以沿用，仍须满足上述证据 |

合成回归用真实只读适配器解析注入的 Canvas 响应，然后走现有提交结算规则。覆盖首次提交、提交 ID 未变化但出现新 attempt 的重交、重交读回仍为旧 attempt 三条路径。最后一条保持 `unknown`。复跑：`node node_modules/vitest/vitest.mjs run --no-cache test/integration/gate08CanvasReadback.test.ts test/application/courseSubmission.test.ts test/application/courseResubmit.test.ts`。

当前真实 Canvas manifest 开放了已单独验收的上传能力，`course.submit` 与 `course.resubmit` 仍关闭。真实目标的重复提交语义、实际文件关联和回执留到统一验收。现有真实上传授权及文件 ID 不构成提交批准。

#### 首次提交请求与台账演练（L0）

`CanvasSubmissionConnector` 需要显式指定动作和注入传输，当前只在合成审批台账装配。按 [Canvas 提交接口](https://developerdocs.instructure.com/services/canvas/resources/submissions#method.submissions.create)，只向固定 Canvas 作业的提交端点发送 `online_upload` 和批准名单中的远端文件 ID。Canvas 上游会复制关联附件，所以响应里出现新的附件 ID 不能证明原件被替换。首次提交核对账号、作业、第一次尝试和附件数量，最终状态仍需独立读回。真实验收还要点名个人作业，核对实际文件关联和回执。[Canvas 提交实现](https://github.com/instructure/canvas-lms/blob/master/app/controllers/submissions_controller.rb#L285-L343)

| 规则 | 合成验证 | 结果 |
| --- | --- | --- |
| 批准并写入意图后才派发 | 调用前检查原台账和请求表单 | 持久意图先于唯一一次提交请求，表单只含提交类型和远端文件 ID |
| 平台受理后仍须读回 | 合成响应与随后读回的提交号和尝试次数一致 | 原台账收敛为成功 |
| 不明确时保留待核验 | 模拟断连、非本账号回执、附件数量不符和意外新尝试 | 原台账保持未知，重复提交零新增请求 |
| 重交单独验收 | 用配置为首次提交的适配器收到重交请求 | 在读取凭据或调用传输前拒绝 |

复跑使用 `node ./node_modules/vitest/vitest.mjs run --no-cache test/application/courseSubmission.test.ts test/application/courseResubmit.test.ts test/integration/gate08CanvasReadback.test.ts`，共 58 项通过。无需数据迁移。正式宿主仍保持提交能力关闭，放行前须核验当前部署的真实回执和附件关联。

#### 附件集合的独立读回

Canvas 会返回提交附件，并可从该次提交的只读回执读回附件。[Canvas 单次提交读回实现](https://github.com/instructure/canvas-lms/blob/master/app/controllers/submissions_api_controller.rb#L600-L626) · [Canvas 附件响应实现](https://github.com/instructure/canvas-lms/blob/master/lib/api/v1/submission.rb#L295-L319)

宿主在首次读回前，将 Canvas 受理响应中的附件 ID 按集合计算摘要，与原派发关联。v62 仅新增证据表，保留旧回执。已有附件证据时，后续读回须证明同一提交号、尝试次数和同一附件集合，才会完成核验。附件排列顺序无关，缺项或换项保持待核验。只读核对可在重启后继续，沿用原回执且不重复提交。

| 规则 | 合成验证 | 结果 |
| --- | --- | --- |
| 附件集合必须匹配 | 提交号和次数一致，读回不同附件 | 原回执保持待核验 |
| 证据跨重启 | 重开私有库后先读回不同附件，再读回正确附件 | 只有正确附件使原回执成功，提交请求累计一次 |
| 只读结果按需投影 | 用 Canvas 响应携带附件 URL 并打乱顺序 | 核验依旧成功，适配器不返回附件 URL |

这项证据确认同一提交所关联的平台附件，真实验收仍须核对它们与批准原件的对应关系和文件字节。回退到旧程序需使用升级前的备份，旧程序拒绝打开更高版本的数据根。

定向回归覆盖 `courseSubmissionOutcome.test.ts`、`courseSubmission.test.ts`、`courseResubmit.test.ts`、`mobileCourseSubmissionHttp.test.ts`、`gate08CanvasReadback.test.ts`、`canvasReadConnector.test.ts` 和 `migrationOrder.test.ts`，合计 106 项通过。

#### 重交请求与台账演练

合成重交单独启用 `course.resubmit`，获得独立批准。宿主派发前按原提交号、尝试次数和时间复核基线，然后才调用配置为重交的适配器。平台请求沿用官方的文件提交接口，覆盖关系留在本地批准和台账中。受理响应必须恰好是原尝试的下一次，独立读回还须确认提交时间实际晚于旧时间，并匹配已记录的附件集合。旧回执、不同格式表示的同一时间及意外跳号均保持待核验。

| 规则 | 合成验证 | 结果 |
| --- | --- | --- |
| 绑定原提交与版本 | 原提交在批准之后改变，或调用缺少原提交 | 零提交请求 |
| 平台受理后仍需核验 | 同一提交号返回下一次尝试及同一附件集合 | 只在读回新的提交时间后确认成功 |
| 不明结果只读核对 | 首次读回仍是旧尝试，随后读取新尝试 | 原回执从待核验转为成功，提交请求共一次 |

真实 Canvas 提交接口没有已知的条件覆盖参数。前置读回可以拒绝已经发生的变化，试验仍需选定单个个人作业并避开其他客户端的并行提交。当前未开启正式重交能力。

定向回归覆盖 `courseResubmit.test.ts`、`courseSubmission.test.ts`、`gate08CanvasReadback.test.ts` 和 `mobileCourseSubmissionHttp.test.ts`，合计 76 项通过。该切片无数据库迁移。

## 7. 命令

### 只读核对历史上传

```powershell
npm run r8:canvas -- dispatches
npm run r8:canvas -- verify-upload <upload_dispatch_id>
```

第一条只列出本地回执。第二条用于已批准的现场核对，按该账户现存的成功回执核验当前 Canvas 主体和原作业，再读取回执指向的文件。下载时流式计算字节数和 SHA-256，与当时的文件快照比较。成功报告返回课程、作业、文件标识和摘要，无需访问原电脑文件，未创建派发记录。

文件元数据使用 [Canvas Files API](https://developerdocs.instructure.com/services/canvas/resources/files#method.files.api_show)。令牌只发往 Canvas。服务把下载导向现有配置中的对象存储主机时，只发一次不带令牌的 GET。遇到其他主机、错误文件标识或字节不符时停止。该核对确认的是上传回执所指文件及其字节，作业是否已提交仍以独立提交回执为准。

| 规则 | 合成验证 | 结果 |
| --- | --- | --- |
| 只核对选中的上传回执 | 同一派发被另一账户引用，或文件元数据指向另一文件 | 越账户零请求，错文件未下载 |
| 下载只读且限定目的地 | 读取给定回执后分别跳向已知存储和未批准存储 | 已知存储只有不带令牌的 GET，未批准存储零请求 |
| 按文件字节核对 | 正确文件与同长度不同字节的合成响应 | 只有与原 SHA-256 一致才报告核验通过 |

定向回归覆盖 `gate08CanvasUploadEvidence.test.ts`、`canvasReadConnector.test.ts`、`courseRead.test.ts` 和 `gate08CanvasReadback.test.ts`，合计 35 项通过。无需数据迁移。真实下载地址与权限留到 GATE-08。

### 只读核对已提交的原件

```powershell
npm run r8:canvas -- submissions
npm run r8:canvas -- verify-submission-files <submit_dispatch_id>
```

第二条命令在现场单独获准后使用，要求点名的回执已经核验提交，并保存了受理时的附件集合。宿主使用原批准的账户主体，重新读取同一作业的本人提交。提交号、尝试次数、提交时间和附件集合全部匹配后，才下载该次提交下的平台附件。

Canvas 可以为附件创建副本。因此核对按文件大小与 SHA-256 对照批准的原件清单，不依赖文件名、附件顺序或上传阶段的文件 ID。每份原件只能匹配一次，支持内容相同但分别批准的两份文件。报告只显示核验结果和文件数，原台账保持不变。

| 规则 | 合成验证 | 结果 |
| --- | --- | --- |
| 同一提交才下载附件 | 当前尝试或附件集合变化 | 不发出任何文件下载请求 |
| 按批准的原件逐份比对 | Canvas 复制为不同 ID，响应顺序变化 | 完整匹配时核验通过 |
| 大小相同不代表内容相同 | 相同大小的副本返回不同字节 | 核验失败，原提交回执保持原状 |
| 缺少原附件证据不推断 | 读取旧版已完成回执 | 返回缺少证据，零平台请求 |

定向回归覆盖 `gate08CanvasSubmissionFiles.test.ts`、`gate08CanvasUploadEvidence.test.ts`、`gate08CanvasReadback.test.ts`、`courseRead.test.ts`、`courseSubmission.test.ts` 和 `courseResubmit.test.ts`，共 83 项通过。复用现有下载地址校验和流式哈希逻辑，无需数据迁移。真实 Canvas 下载兼容性、个人作业联调和批准原件核对留到 GATE-08。

### 提交前核对本地批准范围

在本机终端查阅已批准的首次提交或重交计划。命令使用只读数据连接，输出计划版本与摘要、账户主体、课程和作业、原提交状态、远端文件 ID、文件名、字节数、SHA-256 和批准截止时间。重交还显示要替代的提交 ID、尝试次数和提交时间。

```bash
npm run r8:canvas -- submission-scope <plan_id>
npm run r8:canvas -- submission-scope <plan_id> <plan_revision> <plan_digest>
```

第二条命令在现场复核记录的同一版本。版本或摘要有变化、批准过期、上传回执不再与快照一致或计划已经派发时，停止验收。终端输出含账户与文件详情，留在本机。命令不访问 Canvas 或凭据库，`remote_preflight=not_run` 表示远端主体、作业和提交基线仍待核验。正式首次提交和重交继续关闭。

### 其他命令

```bash
npm run r8:canvas:check            # 只校验路径/主机/能力，不联网、不提示秘密
npm run r8:canvas -- setup         # 本机 TTY 隐藏输入 PAT，验证后写入保险库
npm run r8:canvas -- status        # 账户状态与凭据元数据，不联网
npm run r8:canvas -- courses 20
npm run r8:canvas -- assignments <course_id> 20
npm run r8:canvas -- assignment <course_id> <assignment_id>
npm run r8:canvas -- submission <course_id> <assignment_id>
npm run r8:canvas -- preflight <course_id> <assignment_id> <file...>
npm run r8:canvas -- plan <course_id> <assignment_id> <file...>
npm run r8:canvas -- approve <plan_id> <revision> <file...>
npm run r8:canvas -- discard <plan_id> <revision>
npm run r8:canvas -- plans         # 只读本地计划摘要，不联网
npm run r8:canvas -- upload <plan_id> <revision> <file_index> <path>
npm run r8:canvas -- dispatches    # 只读本地派发记录，不联网
npm run r8:canvas -- submit-plan <course_id> <assignment_id> <upload_dispatch_id...>
npm run r8:canvas -- submit-approve <plan_id> <revision>
npm run r8:canvas -- submit-discard <plan_id> <revision>
npm run r8:canvas -- submit-plans  # 只读本地提交计划摘要，不联网
npm run r8:canvas -- submit <plan_id> <revision>
npm run r8:canvas -- resubmit-plan <course_id> <assignment_id> <superseded_submission_id> <superseded_attempt> <upload_dispatch_id...>
npm run r8:canvas -- resubmit <plan_id> <revision>
npm run r8:canvas -- submissions   # 只读本地提交派发记录，不联网
npm run r8:canvas -- remove-credential
npm run r8:canvas -- pause|resume|revoke
npm run r8:keyring:probe           # 仅合成目标：写入→读回→删除→确认不存在
```

`setup` 的令牌来源：

1. 浏览器登录 `https://oc.sjtu.edu.cn`。
2. 账户 → 设置（Settings）→ 新建访问令牌（New Access Token）。
3. 只勾选读取所需范围；复制令牌后在终端隐藏输入。
4. 令牌可随时在 Canvas 设置中撤销；撤销后本地下一次读取返回 `reauth_required`。

终端只输出 JSON 摘要；课程名、作业名与成绩属于私密数据，只在本机 stdout 显示，
不写入安全日志。

## 8. 验证结果

本批真实运行并通过：

- `npm run typecheck`
- `npm run build`
- 全量 `npx vitest run`：58 个文件、561 项通过、1 项跳过（共 562 项）。
- 新增测试：
  - `test/application/credentialVault.test.ts`（10）：秘密不进元数据/日志、轮换、
    过期、暂停、容量、清理、缺失秘密失败关闭、actor 闸门。
  - `test/application/connectorRegistry.test.ts`（6）：重复 id、未知连接器、
    未声明能力、越界主机、能力/服务不一致、通配符主机。
  - `test/application/courseRead.test.ts`（5）：主体核验、暂停/撤销、缺账户、
    非课程账户、输入上限。
  - `test/adapters/canvasReadConnector.test.ts`（15）：令牌只在头部、GET-only、
    不跟随重定向、分页只报告、作业详情映射（解锁/锁定/更新时间/允许扩展名）、
    错误映射、超时、超限、结构校验。
  - `test/application/courseFilePreflight.test.ts`（7）：快照确定性、文件变化、
    重复名、数量/单文件/总量上限、账户闸门、actor 与路径输入、日志不含路径。
  - `test/adapters/nodeLocalFileSource.test.ts`（5，1 项跳过）：长度与 SHA-256、
    文件变化、缺失/目录/空文件、单文件上限；符号链接用例因当前 Windows
    账户无法创建链接而跳过，该分支未在本机实测。
  - `test/application/courseUploadPlan.test.ts`（9）：计划摘要与存储、批准复读
    文件/作业、文件与作业漂移零写入、关闭/未发布/非上传/扩展名不符、批准过期
    后重批、丢弃零网络、actor/修订/计划不存在、暂停与主体不一致。
  - `test/application/courseUploadDispatch.test.ts`（16）：意图先于调用、成功
    结算、文件/作业漂移零网络零记录、批准过期、未批准计划、重复派发、超时与
    抛错记为 `unknown`、明确未发送的失败、非法远端 id、缺能力在预检与网络前
    拒绝、修订/文件序号/计划不存在、计划快照被篡改、暂停与主体不一致、字节
    漂移、重启后仍可读取；日志不含路径、计划摘要或文件字节。
  - `test/application/courseSubmission.test.ts`（19）：提交计划只引用成功上传、
    未成功/跨作业/重复引用拒绝、已有提交拒绝、批准摘要与期限、作业/基线漂移
    拒绝、丢弃零网络、意图先于调用、读回一致才成功、读回不一致/不可用保持
    `unknown`、抛错记 `interrupted_needs_review`、明确预发送失败、非法提交 id、
    能力门零读取零网络、未批准/过期/修订冲突、计划与上传引用漂移、重复派发、
    重启后可读；日志不含摘要、提交 id 或文件名。
  - `test/application/courseResubmit.test.ts`（12）：显式覆盖关系落盘、声明与
    远端 id/attempt 不一致拒绝、远端仍为 `unsubmitted` 拒绝、被覆盖提交在批准
    前变化拒绝、`course.resubmit` 能力门零读取零网络、`submit` 命令不能派发
    重交计划、意图记录 mode/supersedes 且读回新 attempt 才成功、读回仍是旧
    attempt 保持 `unknown`、attempt 增加但提交时间未变保持 `unknown`、批准后
    被覆盖提交漂移零调用、明确预发送失败不重试、重启后 mode/supersedes 可读；
    日志不含计划摘要、新旧提交 id 或文件名。
  - `test/application/emailSendFlow.test.ts`（15）：R7 切片 3 的草稿绑定、
    `email.send` 能力门（未声明时零写入零调用）、`receipt_query:false`、一次批准
    后的单次 fake 派发、独立查询与安全通知；日志不含收件人、主题、正文或附件名。
  - `test/application/socialReact.test.ts`（21）与
    `test/adapters/fakeSocialReactConnector.test.ts`（4）：R9 L0 的目标状态语义、
    `social.react` 能力门、单次派发、重复设置不 toggle、unreact 新计划、unknown
    只核对、重启持久化与安全通知；日志不含对象 id 或反应内容。
- `node dist/entries/r8KeyringProbe.js`：`ok=true`，读回一致，删除后不存在；
  运行前后 `cmdkey /list` 均无 `credential:probe` 残留。
- 惰性 CLI 探针：`r8:canvas check` 返回 `network_contacted=false`；
  `plans` 打开真实私有库（v6 → v7 迁移）并返回空列表；
  `discard upload_missing0001 1` 在联系连接器前返回 `precondition_failed`。
- `node dist/entries/r8Canvas.js check`：`network_contacted=false`、
  `secret_prompted=false`、`capabilities=["course.read"]`、
  `upload_enabled=false`、`submit_enabled=false`、`resubmit_enabled=false`。
- `node dist/entries/r8Canvas.js dispatches`：打开真实私有库（v7 → v8 迁移），
  返回空派发列表与 `remote_contacted=false`。
- `node dist/entries/r8Canvas.js upload upload_probe0001 1 0 <path>`：在保险库、
  网络和文件读取前返回 `forbidden`（连接器未声明 `course.upload`），退出码 1。
- `node dist/entries/r8Canvas.js submit-plans`：打开真实私有库（v9 → v10 迁移），
  返回空计划列表与 `remote_writes=false`；只读核对表结构确认
  `course_submission_plans` 已含 `mode`、`supersedes_json`。
- `node dist/entries/r8Canvas.js resubmit-plan 1001 7 sub-probe 1 upload_dispatch_probe0001`：
  在读取作业/联系网络前返回 `precondition_failed`（引用的上传派发不存在），
  不写计划、不联网。
- `node dist/entries/r8Canvas.js submissions`：返回空派发列表与
  `remote_contacted=false`。
- `node dist/entries/r8Canvas.js preflight 1001 7 <path>`：无账户时在读取文件前
  返回 `precondition_failed`；证明 CLI 接线与账户闸门，但未验证成功路径的
  真实文件读取（成功路径由合成测试覆盖）。

未验证：

- Canvas 真实只读已验证到“用户本人 `setup` + 课程读取正常”；作业详情、分页头、
  令牌撤销延迟与成绩读取尚未逐项核对。
- 未实现真实上传、提交或重交适配器，未向真实上传主机发送任何字节，也未向
  真实提交端点发送任何请求；6.3 的三步流程、上传主机允许列表、提交端点与
  成功判定都未实测。`submit` 与 `resubmit` 的 CLI 探针未执行（宿主权限分类器
  把这两个命令视为潜在真实提交并拦截）；能力门、覆盖关系与读回判据由
  `courseSubmission.test.ts` 与 `courseResubmit.test.ts` 的合成用例覆盖。
- 重交的“新 attempt”判据依赖平台真实返回的 attempt 语义；Canvas 重交是否
  总是增加 attempt 或更换提交 id 尚未实测。
- 文件预检未在真实 Windows 账户上验证符号链接拒绝分支，也未验证 25 MiB
  大文件的实际读取耗时。
- Windows 凭据管理器的当前用户隔离强度、备份/漫游行为与多用户场景未测试。
- 未接 Bilibili、微信、其他课程平台或真实邮件发信。

## 9. 其他平台的现状

- **Bilibili**：官方开放平台侧重账号绑定、公开用户信息、视频管理与数据；通用
  “点赞/评论”不在公开能力清单内。非官方 Cookie API 没有稳定契约，且可能触发
  账号风控，因此不接入。
- **微信**：个人微信没有官方统一 API；非官方自动化违反个人账号规则，存在封号风险。
  只考虑公众号/企业微信的官方接口，且需要单独 manifest 与授权。
- **SJTU IMAP**：没有已验证的应用专用密码或 IMAP OAuth。为避免每次输入密码，
  只能把 jAccount 密码存入 OS 保险库，风险高于 Canvas PAT；本批不做。

这些平台要接入时，按同一底座新增 manifest、端口适配器和入口，不修改领域层。
任何写能力（上传、提交、发消息、点赞）都必须另开批准与载荷绑定，不复用只读凭据的
“已读取”状态。

<a id="feishu-read-only-source"></a>

### 9.1 飞书群聊与云文档来源（只读与可选单条回复已离线实现，真实接入待验收）

飞书是 Pi 私密工作台的资料来源连接器，不是第二套产品界面。用户仍通过已授权的 Tailscale 桌面快捷入口打开 Pi 工作台，在「资料」中查看和管理已授权的聊天记录与云文档。既有测试机器人通知和回调属于可选兼容层，不能承载待办、详情、核对或批准流程；其应用凭据与资料读取权限也分别配置。

主路径是：工作台「连接与权限」完成账户和范围授权 → 用户在「问 Pi」中直接说出要找的聊天内容或云文档，也可以贴上一篇文档链接 → Pi 自主选择可见群列表、消息读取、文档搜索、单篇文档读取或澄清工具，并在答复中给出可信来源。工作台「资料」中的指定群聊和云文档预览保留为检查路径，可打开原文并显式把所需内容加入收集箱。飞书页面本身不形成 Pi 工作流的必需步骤。

| 首批能力 | 读取范围与验收 |
|---|---|
| 云文档 | 已配对用户在「问 Pi」中描述要找的文档，或用「资料」打开一篇有查看权限的新版云文档链接。Pi 可先搜索当前主体有权限访问的文档，再读取搜索结果中的 `doc`，也保留手动预览与显式加入收集箱路径。读取用飞书用户授权凭据核验主体与文档权限，答复或预览保留原文入口；无权限文档不进入结果或在读取前拒绝。见[云文档接口列表](https://open.feishu.cn/document/ukTMukTMukTM/uUDN04SN0QjL1QDN/docs)。 |
| 会话文本与资源 | 用户不选择群 ID 或时间窗；Pi 根据自然语言调用固定只读工具面。当前工具先按群列表和 `im/v1/messages` 有界读取文本、富文本文字以及图片/文件元数据，再由宿主匹配所需内容，不假设未核实的消息搜索端点。工具绑定当前主体、最多 20 个候选群、每群一页最多 50 条、最多 20 条结果和 120 KiB 总正文。资源字节只在用户打开原消息后按需读取。见[消息接口概述](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/im-v1)。 |

两种能力分开授权，可共用主体核验和撤销流程。首批按需读取文本、图片和文件元数据；群聊回复和普通文本发送分别只在宿主显式开启后装配，且每次写操作都要经过单独预览、批准和派发。消息资源字节从官方固定接口按需读取，需要组合根另行显式注入应用 token；未装配时元数据仍可见，但不提供下载。批量同步、长期保留、编辑文档与修改共享权限仍留待单独决定。接口主体与权限不符、授权过期或撤销时，停止读取或写操作并在工作台提示。实际权限以官方接口和租户策略为准。见[飞书访问凭证](https://open.feishu.cn/document/server-docs/api-call-guide/calling-process/get-access-token?lang=zh-CN)与[消息资源接口](https://open.feishu.cn/document/server-docs/im-v1/message/get-2)。

飞书富文本群消息中的 Docx 地址随查阅结果提供给 Pi。群聊授权用于查看消息链接，读取文档内容时仍使用现有 Docx 接口核验主体和权限。内嵌图片复用同一消息资源接口与附件版本绑定，下载由用户或 Pi 按需触发。群消息查阅期间只返回文档地址与图片元数据。见[飞书富文本结构](https://open.feishu.cn/document/server-docs/im-v1/message-content-description/create_json?lang=zh-CN)。

云文档已有官方只读适配器和合成接缝：Pi 可先调用固定查询 `suite/docs-api/search/object`，最多取得 20 个可见文档的标题、种类和标识，不返回所有者标识；随后可用标识读取 `doc`，或接受单篇飞书/Lark `/docx/` HTTPS 链接。每次调用先以 user access token 读取 `authen/v1/user_info` 并核对绑定的 `open_id`，读取正文时再取得文档元数据和 `raw_content`。返回提供方、账户、文档标识、版本、纯文本和原文入口；手机预览不写库，用户显式加入后才进入收集箱。旧预览在版本或正文变化时失效，同一文档的新版本推进原收集项。Wiki 链接、旧版文档和首版未适配的表格、幻灯片、多维表格、思维笔记、文件正文仍不在读取范围，避免把搜索命中的非 `doc` 类型误交给 Docx 接口。

指定会话已有官方只读适配器和合成接缝。真实适配器用同一主体调用群列表和 `im/v1/messages`，读取文本、富文本文字以及图片/文件元数据；每页最多 50 条、时间窗最多 31 天。群聊相关的 Pi 工具面只有 `list_feishu_groups` 与 `search_feishu_group_messages`，云文档另由 `search_feishu_documents` 和 `read_feishu_document` 处理；模型选择关键词、可见群过滤和默认最近 7 天范围，宿主复核输入与返回数量。工具结果作为不可信数据，不能授予批准或外部写。工作台首版以群聊为主：飞书群列表接口不返回单聊，单聊只有调用方获得并显式提供 `chat_id` 时才能读取。显式预览不写库，服务端与页面去除重复消息；用户对单条消息明确点击“加入收集箱”时，再读取消息详情并核对会话、时间与内容摘要，随后进入现有 Inbox。卡片、表情和其他未适配消息不进入首批正文；图片与文件只投影元数据，用户打开原消息后才用精确消息快照和固定资源接口取字节。无权限、需要重新授权、账户撤销和服务不可用分别显示。

资料适配器的普通读取只发出 `GET`；唯一 `POST` 是固定路径、固定字段的文档搜索查询，响应按只读元数据处理。可选写适配器 `feishu-im` 按宿主开关分别声明 `message.reply`、`message.send` 或两者：回复从当前用户可见群聊重新读取指定原消息，核对账户、群、时间与内容摘要后创建计划；普通发送在规划时重新列出可见群，只接受 `group`。计划页独立批准最终正文后，派发阶段重新核验当前 user access token 的 `open_id`；回复对精确原消息调用一次，普通发送使用固定 `chat_id` 发送接口并回读正文与群。发送附件、自动回复、转发和编辑保持关闭；接收到的消息资源可在精确消息核验后按需预览。正式宿主可用配置中的 `feishu_oauth` 和 `--feishu-oauth` 从本机终端隐藏输入 App Secret，启动时完成授权码 + PKCE 授权；也可显式注入已完成的 OAuth 会话或调用方自己的 token provider，并始终提供预期 `open_id`，OAuth 主体不符时宿主启动失败。消息回复与发送仍分别以 `options.feishu.message_reply=true`、`options.feishu.message_send=true` 开放；默认宿主不读环境变量、不发现令牌，也不伪造飞书能力。只读验收入口 `--feishu-read-only` 会在本机终端隐藏输入 user access token，并询问可选的应用 tenant token 供消息资源读取；JSON 配置本身不保存 App Secret 或这些令牌。

飞书用户 OAuth 的离线接缝使用系统浏览器、随机回环回调、PKCE(S256) 与一次性 `state`，固定授权、换票、刷新、主体核验和撤销端点，并显式请求 `offline_access`。首次授权与每次轮换后，App Secret 和令牌快照写入当前 Windows 用户的凭据管理器，普通重启自动恢复；JSON、SQLite、日志和页面不保存这些秘密。换取或刷新后都读取 `authen/v1/user_info` 核对绑定的 `open_id`。访问令牌到期前自动刷新，并发读取共用一次刷新；refresh token 过期、刷新失败或结果未知、主体变化或快照损坏时，删除保存会话并要求重新授权，不重放一次性 refresh token。`--feishu-disconnect` 先尽力撤销最新 refresh token，再删除 App Secret 与会话；远端撤销失败不阻止本地清除。`offline_access` 只用于申请离线授权，飞书返回的 API `scope` 可能不列出该值，因此以实际返回 refresh token 证明可刷新能力，并仍要求所有已请求 API scope 均已授予。真实飞书 OAuth 授权页、凭据、租户权限、刷新与撤销留 GATE-04 统一验收。

离线回归覆盖群消息内容漂移、未启用回复时零计划、发生一次批准的回复失败后不重发，以及只读回执与正文/群/原消息绑定。真实飞书群权限、回复权限、撤销、平台限频和真实回执仍须在 GATE-09 统一验收，不能由合成连接器结果推定。

待 GATE-06A 放行，按 GATE-04 点名一个测试账户、一篇测试文档和一个测试会话后，可合在一批执行真实只读验收。真实模型是否在具体请求中正确选择工具、真实聊天分页、群范围与撤销仍未执行，不能由合成回归推定通过。

## 10. 回退

- `remove-credential`：删除 OS 秘密与元数据；账户保留，读取返回 `reauth_required`。
- `revoke`：账户进入终态，所有读取与凭据使用被拒绝；再接入需新的账户。
- Canvas 端撤销令牌即可让本地凭据失效。
- 删除 `.private-data/r8/store` 会移除本地账户与凭据元数据；OS 保险库中的秘密需
  用 `remove-credential` 或 Windows 凭据管理器单独删除。

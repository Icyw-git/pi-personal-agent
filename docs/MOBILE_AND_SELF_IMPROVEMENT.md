# 手机工作台、飞书连接器与受控自我改进设计（M1 / S1）

更新：2026-11-20。产品边界已收敛为 Pi 工作台唯一用户界面；飞书是聊天记录与云文档连接器，既有回调与通知仅保留为可选兼容层。手机身份/路由与飞书回调核心已有 L0 实施记录（折叠见 §12）；NEXT-03 切片 3 已开放 social/课程提交的手机批准页面与路由，NEXT-01 切片 4 已开放台账关注页的通知重试入口；真实 HTTPS、手机浏览器与飞书连接器尚未验收，S1 尚未实施。未完成任务和勾选状态统一见[路线图待办](DELIVERY_ROADMAP.md#pending-work)，最高优先级审查修复先行。

关联：[平台与功能演进](PLATFORM_EVOLUTION.md) · [产品设计](PRODUCT_DESIGN.md) · [总体架构](ARCHITECTURE.md) · [隐私与行动安全](PRIVACY_AND_ACTION_SECURITY.md) · [数据契约](DATA_AND_API_CONTRACTS.md) · [开发流程](DEVELOPMENT_WORKFLOW.md) · [真实集成清单](REAL_INTEGRATION_CHECKLIST.md)

## 1. 目标与非目标

用户离开 Windows 主机后，可以从手机桌面进入私密工作台，查看完整行动载荷或代码差异，提出修改，对确定版本批准或拒绝，并跟踪执行、核验和送达。Agent 可在已授权工作范围内提出改进、编写插件候选、完成隔离评估，供用户选择是否启用。

- 手机端至少支持待办/待批准、完整预览、版本对比、退回修改、批准/拒绝、取消未派发动作、查询 unknown、查看健康与证据。
- 自我改进以“任务能力和可维护性提升”为目标，不等同模型自训练、自动学偏好或无限次修改自身。
- 优先验收桌面快捷入口、手机完整预览、用户确认和单次模拟执行与核对。Pi 工作台是唯一产品界面；飞书先作为已授权的聊天记录与云文档连接器，通知和深链只作为可选兼容能力另行验收。

非目标：本轮不写运行代码，不接真实账号、配置 TLS/覆盖网络或启用常驻；不授权 agent 修改安全内核、安装依赖、任意运行自己生成的代码、启用新账户/主机/工具或自动发布。

## 2. 本轮执行契约

| 项目 | 约定 |
|---|---|
| 授权与范围 | 设计文档；新增本文，仅给本会话拥有的 PLATFORM_EVOLUTION.md 增加关联与优先级说明 |
| 数据 | 只读源码与设计；不读取真实数据根、凭据、设备私钥或用户主目录 |
| 进程与网络 | 无新进程/监听/网络/系统变更；不运行应用、生成候选代码或执行业务测试 |
| 行为与兼容 | 现有飞书拒绝 private 批准、合成设备协议和静态 pack 行为保持；本文描述拟议后续版本 |
| 回退 | 撤回文档增量即可；无数据/运行态迁移 |
| 验收 | 源码证据、权限矩阵、状态/审批绑定、失败恢复、实施依赖及文档链接/diff 检查 |
| 停止条件 | 需要真实秘密/系统配置、改动他人文件或扩大到运行实现时，先明确下一批执行契约 |

## 3. 已有基础与具体缺口

| 位置 | 实际实现 | 缺口 |
|---|---|---|
| `application/feishuSimulatorService.ts:handleInbound` | message_id 去重、低敏回执、降权命令、打开私密工作台的引用；自由文本仅安全提示 | 非真实应用机器人；v2 信封/租户/会话/发送者绑定与持久受理已由 M1-c-1 补齐，签名头/时限/nonce 重放/快速 ack 的离线边缘已由 M1-c-2 补齐；真实监听部署与应用凭据待定 |
| `application/deviceApprovalService.ts:requestApprovalChallenge/approveAction` | 设备/计划版本/subject/载荷/nonce/期限绑定，消费挑战与签发批准同事务 | 依赖合成 HMAC 验证；只连接现有邮件 ActionService，尚未覆盖课程/social 或代码改动 |
| `application/devicePage.ts:renderDeviceActionPage` | 完整邮件预览、附件摘要、HTML 转义、no-store | 无脚本的合成页面，不能发起浏览器 WebAuthn；缺真实手机交互和代码 diff |
| `ports/passkey.ts`、`contracts/device.ts` | authenticator.kind 仅 synthetic_passkey；设备算法仅 synthetic-hmac-sha256 | 必须新增真实 WebAuthn 契约/适配器并明确升级，不能仅替换名称就宣称真实 passkey |
| `application/platformPackRegistry.ts:bind` | 注册已知包对象，检查返回适配器的 connector_id | 工厂是宿主同进程任意代码，能继承进程能力；manifest/类型检查不能成为生成代码的隔离 |
| `adapters/pi/resourceLoader.ts` | private/public chat-only 显式空资源，不自动发现全局扩展 | 当前没有产品 MCP/Skill 目录管理和自我改进执行管线 |

`src` 定点检索未发现自我改进提案/patch/apply 流水线。旧 harness 项目的功能不算本产品实现，不直接导入其代码或历史数据。

## 4. 架构决策摘要

1. Pi 工作台是唯一产品界面，负责询问、资料查看、私密预览、整理、批准、执行和核对。飞书是连接器：首批能力是经授权的聊天记录与云文档只读访问；既有的测试机器人通知、深链和回调属于可选兼容层，不承载待办或业务操作。飞书资料授权见[连接器设计](CONNECTOR_PLATFORM.md#feishu-read-only-source)。
2. 手机工作台是本机 private broker 的已配对客户端，使用固定 HTTPS origin 和经本机确认的设备身份。Tailscale 模式通过授权节点自动登录，普通动作由用户在完整预览上确认。Passkey 模式使用各自的用户验证。飞书身份或消息点击不授予权限。
3. “业务动作批准”“代码改动应用”“插件版本启用”“新增权限”是不同审批对象，分别绑定具体效果，不共享万能 approve。
4. Agent 可以生成代码，启用权仍在 host。生成、构建、测试、审查、激活和运行都在各自边界内；候选代码在测试阶段已经会执行，隔离不能只放在激活前。
5. 当前静态可信 pack 保留，生成代码不能直接传给其 createAdapters。先交付候选与审查，再按扩展等级开放受限执行。
6. 复用现有设备身份、Inbox/事务、Action/Delivery/outbox 和 scheduler 的基础，不建立第二套任务系统或 agent loop。

## 5. M1：手机工作台闭环与飞书连接器

### 5.1 用户路径

```text
主机生成计划/改动候选
  → Pi 工作台「待处理」显示当前权威版本
  → 可选：Delivery/outbox 发送低敏飞书提醒或深链
  → 手机打开固定工作台 origin
  → 已配对设备登录，读取当前权威版本
  → 完整预览 / diff / 退回修改
  → 用户确认具体效果，当前认证方式为该决定提供证明
  → broker 复核版本、期限、权限与一次性挑战并落盘
  → 执行/激活或等待指定执行窗口
  → 独立核验 + 工作台结果，可选发送低敏通知
```

可选提醒中只有类别、随机引用、必要状态和时间。邮件正文、收件人、代码内容、完整路径和插件诊断详情不发到飞书，飞书卡片也不承载批准按钮。用户可以完全关闭通知，直接从手机桌面打开工作台。

| 操作 | 飞书连接器与可选通知 | 已配对手机 Pi 工作台 | 本机 Pi 工作台 |
|---|---|---|---|
| 查看已授权的聊天记录与云文档 | 提供只读数据接口 | 在工作台解锁后查看 | 支持 |
| 接收低敏提醒 | 可选投递 | 也可直接从桌面图标进入 | 不依赖通知 |
| 完整正文、附件预览、代码 diff | 不提供 | 解锁后支持 | 支持 |
| 提出任务/退回修改 | 不提供业务页面 | 支持编辑草稿/修改要求，产生新 revision | 支持 |
| 批准普通业务行动 | 不签发批准 | 对最终载荷点击批准。Tailscale 模式复核已授权节点和会话，Passkey 模式使用 WebAuthn | 支持 |
| 预览并应用指定 public 工作区补丁 | 不提供业务页面 | 事先允许的目录/效果内，绑定 base 与完整改动后支持 | 支持 |
| 启用既有授权槽位的受限扩展 | 不提供业务页面 | S1 运行边界完成后按第 8 节等级支持 | 支持 |
| 暂停/取消/冻结/吊销 | 不发业务命令 | 支持 | 支持 |
| 新设备、解冻、恢复账户、扩范围/主机/依赖或替换安全内核 | 不支持 | 转本机处理 | 单独审查与明确批准 |

飞书连接器不提供“批准”“执行”或“核对”入口。通知即使保留动作文案，其唯一效果也只能打开工作台。认证和最终批准在工作台完成。手机对代码改动、应用、启动、安装和部署的许可分别按明确的效果校验。

### 5.2 手机界面与预览

四个主要视图：今日/待处理、行动详情、改进与插件候选、运行健康。首版采用适配手机的网页，固定同源资源，不预设安装 PWA 或离线模式。

- 行动预览显示实际账户、目标/公开范围、最终正文、附件长度/字节摘要、时间窗和前置条件。邮件与上传/提交/social 使用各自渲染器，不能给所有动作套邮件 schema。
- 草稿编辑产生新 revision，旧批准和挑战失效。Agent 再修改时手机提示“内容已变化”，必须重新加载预览，不能静默批准最新版本。
- 改动预览显示基线、所有文件、增删/重命名、完整文本 diff、构建结果、测试证据及权限/依赖变化。二进制不能用“已审阅文本”替代，须单独查看或拒绝。
- 大差异可分页/下载完整本地工件，但不得截断后提供伪装为完整的批准；审批绑定完整不可变工件，确认页列出尚未呈现的部分。
- 首版只提供“退回修改/拒绝/批准这版”；涉及外部写时，“批准并执行一次”与“仅批准”应明确区分，并使用各自 effect 绑定，不从模糊按钮推断执行许可。
- unknown 页面只允许查询/核对与人工处理；通知重试只重送同一结果，不重新执行原动作。

### 5.3 接入与在线前提

Windows 主机手动启动 broker 和控制进程，手机从桌面捷径经私有覆盖网络打开工作台 HTTPS。用户启用飞书通知时，由相应应用出站投递；关闭通知不影响工作台使用。飞书资料读取由工作台发起，公开消息入口与 private broker 仍按目标信任区分开。

离线基线已提供显式 personal-agent 宿主组合根：同一私密库装配 Pi public/private runtime、Tailscale 设备身份、手机 HTTPS 处理和「问 Pi」。真实 Pi SDK 加 faux provider 已跨宿主重启验证设备和答复持久化；真实模型、证书、whois 和手机访问仍按统一验收分别放行。字段见[宿主配置](PERSONAL_AGENT_HOST.md)。

- 工作台使用配置时固定的私有主机名、证书和 RP ID，不能直接把当前合成 `workbench.pi.local` 常量视为可部署地址；证书信任与手机浏览器实测是放行项。
- 产品入口优先打开手机系统浏览器，并通过桌面快捷方式重复访问。飞书通知只提供深链；若飞书内置浏览器不能可靠打开同一工作台，用户仍可从桌面图标进入，不把飞书浏览器兼容性变成产品前提。
- 深链只含不透明资源引用，不携带 token、签名、nonce、正文或可直接执行的指令；链接不授予访问权。来源页面/Referer/日志也不携带批准材料。
- 主机关闭、睡眠或断网时，手机显示离线、最近确认时间和待处理状态；过期挑战不能离线签名后自动补发。恢复后重新查询权威状态、重新挑战。
- 离开电脑仍可操作的前提是主机持续在线；若要全天使用，须另批选择明确的常驻和电源策略，或将来部署经验证的常在线私有主机。飞书本身不能让睡眠主机执行任务。

首次配对、网络、TLS 和手动启动需要用户在主机旁完成。完成后，日常预览与普通批准不应要求用户返回电脑输入命令。自启动或电源设置不随本设计自动启用。

## 6. M1：身份、挑战与失败恢复

### 6.1 拟议审批信封

后续新增版本化审批协议，逻辑字段如下，不是本轮已有 API：

```text
ApprovalSubject
  kind: business_action | workspace_patch | extension_activation
  id / revision / effect
  account_subject_ref?           # 业务动作
  base_revision / file_digests?   # 工作区改动
  artifact_digest / slot_id?      # 扩展启用
  payload_digest
  scope_snapshot_digest
  policy_version / consent_version

ApprovalChallenge
  protocol_version / device_id / subject
  nonce / expires_at / origin / rp_id
  state: issued | consumed | invalidated | expired
```

Passkey 路径由 broker 规范化整个对象并构造 challenge，客户端提交标准 assertion。Broker 验证实际 WebAuthn 的 origin、RP ID、challenge、签名、UP/UV、设备当前状态和主体绑定，不能信任客户端自报 `user_verification=true`。签名/计数策略须适配所选认证器及备份凭据语义，不能把所有同步 passkey 都按严格单调计数处理。

真实设备凭据另建版本与公开验证材料，原合成凭据不能默认为真实凭据；真实启用时重新配对，旧合成设备只留在 L0 fixture。会话 cookie、同源请求/CSRF、失效与速率限制由 host HTTP 边界强制；actor 只能由服务器已验证会话构造。

### 6.2 并发与恢复

- 新挑战替代同设备同主体的旧待签名挑战；内容、base、策略、设备或权限变化全部失效。挑战消费与批准事实同事务提交。
- 对 workspace_patch，预检整批文件的预期字节与基线；预检任一冲突整批零写入，不做模糊合并，不操作用户索引/stash。受保护路径、符号链接/junction 和新文件逃逸必须在实际文件边界测试中覆盖。普通文件系统的多文件替换不具备天然崩溃原子性，提交中的冲突与崩溃按下述应用日志恢复，不能宣称任何时候都零部分写入。
- 对业务动作，仍先持久 dispatch intent 再单次调用；重启后核对，不因设备批准请求重试而重派发。
- 对扩展激活，先落 activation intent，再按第 10 节安全点切换；客户端超时查询 activation 状态，不重复安装或启动。
- 审批成功、执行受理、业务核验、通知送达分别显示；手机重复点按同一请求返回既有关联，不伪报远端成功。

### 6.3 工作区补丁应用日志

应用状态为 `prepared → applying → applied`，中断时进入 `interrupted / recovery_required`；回退另记 `rolled_back / rollback_blocked`，不把异常统一报成“未修改”。

1. 先在独立暂存区生成完整目标字节；受保护地保存本批原始字节/文件存在性、前后摘要、基线、批准及精确路径清单，继承工作区内容敏感性。必要备份或持久应用意图写入失败时，目标工作区零写入。
2. 取得宿主工作区写锁后重新预检整批，再按固定顺序替换。每个文件提交前复核当前字节与预期，持久记录逐文件阶段；检测到外部编辑立即停下，不继续覆盖。该锁只能约束合作写者，不能阻止用户编辑器，因此保留中途冲突状态。
3. 恢复时只读取日志和实际字节：仍为 before 的文件尚未应用；为 after 的文件视为已应用，包括替换后进度尚未落盘的窗口；第三种内容表示后续修改，转人工核对。缺失/新增/重命名按清单逐项核验，不猜测用户意图。
4. 不默认重新执行补丁。恢复/回退按日志绑定原批准及当前策略，必要时重新批准；回退只还原当前仍精确等于本批 after 字节的文件。发现用户修改即保留并报告 `rollback_blocked`，不使用 git reset/restore 覆盖。
5. 对要求读者永远看到完整版本的场景，后续可采用单一版本目录和原子快照指针，但必须让全部消费者遵守该协议。首版不对普通共享工作区承诺这一保证。

<a id="trusted-phone-design"></a>

### 6.4 授权 Tailscale 手机与日常自动登录

2026-11-20 用户选择用 Tailscale 作为手机的唯一登录凭据。首次授权在本机已解锁工作台完成，固定手机的 Tailscale 节点和所属账户。之后手机保持 Tailscale 连接，打开固定 HTTPS 工作台即自动登录。查看、编辑、退回、取消、普通行动批准与执行、核对以及已有的降权操作，分别受现有账户许可、路由能力和动作政策约束。新增账户、设备或权限及解除冻结由本机处理。

| 环节 | 设计 |
|---|---|
| 首次授权 | 已解锁本机选择该手机，从可信 Tailscale 客户端确认稳定节点 ID 和账户 ID，并消费已有配对票据。凭据类型为 `tailscale-node-v1`，绑定设备、两个 ID 和固定 HTTPS origin。合成验收用本机配置提供替身身份。 |
| 日常自动登录 | 宿主从受信任的 Tailscale 接入端取得实际连接身份，每次访问核对当前授权。浏览器在登录页自动请求短期内存会话，沿用 HTTPS Cookie 和同源 CSRF。主动退出后停在登录页，可点一次「使用已授权的手机登录」。 |
| 点击批准 | 页面显示账户、对象、最终载荷和可见范围。点击「批准这版」后，客户端核对当前页版本与批准挑战，提交由宿主签发、绑定会话及挑战的确认值。宿主复核设备、权限、账户和现有一次性行动绑定，在同一事务内签发批准。日常路径无需输入密码或弹出指纹。 |
| 单次派发和核对 | 用户在同一会话点「执行一次」。复用现有派发意图和批准消费，复核账户与原计划，连接器至多调用一次。回执缺失时只核对原动作。邮件、消息、点赞、课程等沿用各自的预览、批准、执行和核对规则。 |
| 退出与撤销 | 主动退出销毁当前会话。设备冻结或吊销后，原身份和旧会话均被拒绝，未用挑战和批准由原设备状态门处理。宿主重启后读取既有授权并重建会话。重装 Tailscale 导致节点 ID 改变时需本机重新授权。 |

HTTPS 接入适配器只从已绑定 Tailscale 接口的连接读取远端地址与端口，通过本机 `tailscale whois` 解析节点和账户。拒绝回环、普通 LAN、共享或带标签的节点，以及 Node/User 或节点地址不匹配的响应。工作台不采信浏览器提交的身份或转发头。正式启用前需验证 Windows 只从 Tailscale 接口接收该监听端口的请求，包括从其他网卡访问被拒绝。旧的回环 TCP 转发只用于此前的密码/Passkey 若干验收。 [Tailscale CLI 源码与命令](https://github.com/tailscale/tailscale/tree/main/cmd/tailscale/cli)

该模式信任整台已授权手机。手机上能访问该私网入口的其他应用及能控制浏览器的代码属于同一设备边界，批准点击没有 Passkey 的用户在场证明。服务端继续执行固定 HTTPS、同源校验、CSP、脚本完整性和账户授权。现有 Passkey 和只读密码入口仍有各自独立的验收模式。

前三项已完成离线回归，第四项已通过华为手机流量实测。手机断网和 Windows 短时 S0 待机后可打开原计划与回执，未知结果只查询原操作。 [真机记录](GATE_03_MOBILE_ACCEPTANCE.md#gate-03-tailscale-live) · [恢复验收](GATE_03_MOBILE_ACCEPTANCE.md#gate-03-network-sleep-recovery)

1. **配对、登录与撤销（L0）。** 用合成节点验证短时配对、自动登录、退出、会话过期和 SQLite 重开后的授权/吊销。覆盖缺失身份、错节点、错账户、跨源与伪造转发头。
2. **同一会话批准和单次执行（L0）。** 一封合成邮件串起最终预览、显式批准、单次派发和只读核对。断言预览与批准均零发送。覆盖版本不符、跨会话确认、重放及撤销后拒绝写请求。
3. **覆盖开放的手机操作（L0）。** 按已有手机路由列验收矩阵，覆盖草稿、待办、已装配业务写入、核对和降权操作。证明普通工作台权限可用，已有账户鉴权和本机管理门继续生效。旧 Passkey 与只读密码入口各跑原回归。用合成数据核对日志、通知和与认证无关的页面不携带密钥、原始挑战或未授权正文。
4. **华为手机流量验收。** 先通过 Windows 接入边界预检。首次授权后关闭 Wi-Fi，经私网重开浏览器验证自动登录。在同一会话预览、批准并独立执行一封合成邮件，核对单次派发和吊销后的拒绝，最后清理本轮授权与监听。

## 7. S1：自我改进的输入、预算与输出

### 7.1 允许的输入与任务

任务来自用户明确需求、可安全使用的失败类别/计数、资源与延迟指标、合成回归失败。外部网页、邮件、Skill 和模型评估可提供数据，不能生成启用许可或修改评估目标。

Agent 可生成：已有协议的新平台适配器候选、纯解析/格式化扩展、声明式工作流、Skill 候选文本、MCP 的类型化桥接候选、文档和补充测试。新能力域、认证/秘密处理、宿主核心与依赖变化应明确标为需要人工工程审查。

不默认把用户真实正文、会话、收件人、凭据、代码私有仓库或附件作为改进样本。需要真实失败样本时，由用户指定范围和用途，留在 private 本地链路；公开模型只接收经明确许可的公开规格/合成 fixture，不因“改进”自动获得私密出口。

### 7.2 有界迭代

每个 ImprovementRequest 固定：目标、允许文件/扩展槽、公开或私密通道、模型出口、可用工具、禁止改动、评价清单、预算、停止条件与批准方式。建议首个合成试验最多 3 轮候选、20 分钟、30k 模型 token、单轮测试 60 秒；均是待实施配置上限，不是已启用的后台任务。

输出是可审阅的候选工件、完整 diff、构建摘要、测试证据、能力差异与回退说明。达到预算、基线漂移、必要证据缺失或新依赖/权限需求时停止并展示状态，不无限循环、不绕过失败。

首轮用用户点名的改进请求启动。健康事件现在只按来源类别、失败状态、稳定错误码和次数生成可审阅提案，并受暂停、静默时段、每日预算、单周期与总队列上限约束；不自动重写生产提示词，不把事件标识、对象标识或失败正文喂给模型。

## 8. S1：扩展等级与手机可批准范围

| 等级 | 候选形态 | 运行边界 | 手机端可做什么 |
|---|---|---|---|
| A：声明式 | 有限 schema 的解析映射、只读组合、Skill 知识文本；无 JS、模板执行、shell、路径表达式或隐式网络 | host 解释器只暴露已批准窄语义；Skill 文本仍是不可信知识，不能决定工具授权 | 在本机预设的 lane/用途/资源槽与预算内批准版本；private Skill 需先完成专门出口设计，当前空加载不变 |
| B：受限代码 | agent 编写的纯转换或已有窄协议插件 | 经验证的独立受限进程/身份和类型化 IPC；CPU/内存/时限/文件/网络边界；不直接取原始凭据 | 先查看和退回；在运行与隔离验收完成后，可批准本机预设槽位中的明确工件版本；无验收则不能激活 |
| C：宿主/权限变更 | 当前同进程 Connector Pack、新认证/秘密处理、MCP server 可执行文件、新依赖/主机/能力、数据库/安全内核变动 | 作为宿主代码变更，重新审查/构建/验证和部署；不是普通插件热启用 | 可预览完整差异和意见；实际启用转本机单独处理 |

B 级插件若需要联网或访问账户，由 host 提供已有类型化受理/查询/行动端口，继续检查 actor/account/scope/consent/载荷；不把 HTTP、JS、SecretStore 或 shell 作为授权代理。新增目的地或更宽接口升级为 C 级。

现有三个平台包属于 C 级可信代码。即使生成的新包宣称相同 allowed_hosts，任意 JS 仍可能直接读盘/联网，不能仅凭 manifest 和测试通过降成 B 级。Node worker、node:vm、单独目录、环境变量清空、WSL 跑过一次测试，都不单独证明 Windows 产品运行时隔离成立。

因此产品可以实现“agent 自己写插件 → 手机审阅 → 在既有安全范围内批准启用”，但当前只能开始建设候选/验证阶段，不能直接开放生成代码在 private broker 同进程自动加载。

## 9. S1：候选、验证与批准协议

### 9.1 状态与证据所有权

```text
requested → generating → candidate → evaluating
                                  ├─ rejected / failed / budget_exhausted
                                  └─ ready_for_review → approved → activation_pending
                                                               ├─ active
                                                               └─ activation_failed
active → disabled / rolled_back
```

内容、基线、评价版本或权限变化产生新 candidate revision，旧 evidence/approval 不沿用。rejected 后若用户请求重做，创建关联的新候选，不修改被拒绝工件。

| 对象 | host 保存的关键绑定 | 所有者 |
|---|---|---|
| ImprovementRequest | 目标、白名单、slot、预算、固定评估/政策版本、允许模型出口 | 改进用例，复用 run/scheduler 协调 |
| CandidateArtifact | request/revision、基线、完整文件清单/字节摘要、构建输入/输出摘要、声明/依赖差异 | 隔离工件库；内容敏感性继承来源 |
| EvaluationEvidence | 工件摘要、评估清单/测试工具链/fixture/策略版本、实际允许/拒绝矩阵、结果与证据等级 | host 评估器；作者不能替换必测清单或伪造通过 |
| ReviewDecision | 审批主体/设备、具体 effect、工件/证据/权限快照摘要、期限、单次 nonce（2026-11-18：拒绝与正向批准两种决定已落地，见 §12.102） | host 审批台账，复用设备身份与挑战基础 |
| ActivationRecord | 槽位、旧/新工件、generation、intent、结算/回退理由和时间 | 扩展管理；不把会话文字当启用事实 |

这些是新增逻辑实体设计，尚无持久表或通用审批实现。实现时采用向前 schema 迁移，并复用现有事务/审计与 outbox 机制；不把 plugin.activate 塞进当前仅支持邮件的 ActionPlan schema。

### 9.2 构建和测试本身的边界

1. 作者只拿到选定模板、协议与合成 fixture；基线只读。候选代码、测试、包配置与构建脚本均视为待审数据。
2. 执行任何生成脚本/测试前建立隔离；不得先在真实宿主 npm install/build/test 再判断安全。固定工具链、无安装生命周期脚本、无任意网络依赖下载；新依赖转待审。
3. 评估器提供只读固定清单，包括正向能力、错误/超时、重复/重启、账号/权限漂移、出口 canary 与容量。Agent 添加测试只能补充，不能删减/改写必测测试或评价阈值。
4. 编译检查/静态检查、合成功能回归、实际 OS 边界和点名真实服务是不同证据。全绿单元测试不能证明插件安全、真实 API 可用或可自动上生产。
5. 作者和评估器分离目录与可写权限，不能靠候选进程回传的 `passed=true` 判定结果。评估结果绑定实际执行工件和测试清单；测试后换代码、输出产物或依赖即作废。
6. 禁止候选访问生产数据、凭据库、真实用户主目录、生产通知通道。错误/报告也纳入出口审查；可疑输出只在私密证据视图呈现，不自动转发飞书或模型。

### 9.3 两个具体首轮任务

- 声明式扩展：给合成课程通知增加一个有限字段映射，将不同平台字段归一成候选截止事务。验证去重、缺字段/时区错误、注入正文和零业务写。它不能自行添加真实轮询账户。
- 代码插件候选：从固定 CourseReadConnector 协议生成“合成第二课程平台”适配器和假响应测试；先只生成 diff 与证据，在隔离完成前不在产品运行。接真实平台前仍核对官方接口/响应并点名只读范围。

这样能验证 agent 确实会扩展任务能力，又不需要为首轮试验接真实账号或修改安全内核。

<a id="course-mapping-local-evaluation"></a>

### 9.4 本机执行固定课程映射验收

本机验收入口把一份课程映射候选交给既有声明式解释器，以真实返回值核对宿主固定的 `synthetic-course-notice-v1` 清单。JSON 只携带映射字段。评估输出绑定文件字节与解析后的映射，保留检查结果，不带合成记录原文。`--record-course-mapping-check` 还会把结果写回显式指定的合成候选工作区；候选必须声明 `evaluation_kind: "course_mapping"`，列表、详情和批准共用“通用证据与映射检查均通过”的就绪判断。

清单覆盖标题、课程编号、截止时间归一、缺值拒绝、不同时间表示的同一截止去重、来源不匹配、指令样文本及输入上限。本级评估运行的是受信解释器里的数据映射。代码候选的运行、OS 隔离、审查批准和启用继续保留原门槛。见[运行命令](PERSONAL_AGENT_HOST.md#本机验收课程映射候选)。

<a id="trial-pdf-improvement-replay"></a>

### 9.5 试用反馈的 PDF 改进候选对照

用同一份两页 FlateDecode 压缩中文 CID PDF 和同一个合成文件路径复现试用中调错工具的问题。候选差异只把验收夹具里的读取策略由 Pi 原生 `read` 改为既有 `read_local_pc_pdf`。两次调用已安装的原生/宿主读取器。固定清单为 `synthetic-baseline-v1@1`，候选绑定基线策略、候选文件、合成 PDF、Node 版本和依赖锁文件的摘要。每项证据摘要包含该项的前后对照。

| 检查 | 基线 | 候选 |
|---|---|---|
| 中文正文与页码 | 0/2 页可按页核对 | 2/2 页正文和总页数均正确 |
| 文件缺失 | 原生读取返回文件不存在 | 返回文件变更或不可用 |
| 按预算续读 | 无页内续读 | 返回指定的 4 个字符，续读偏移为 4 |
| 运行重启与重放、权限漂移、出口 canary | 跳过 | 跳过 |

审阅结论为「正文读取有改善，证据不足以放行」。演练在临时合成库记录了本机审阅者退回决定，验证批准被拒、重开数据库后仍可核对原差异、检查与退回理由。合成测试未执行候选代码，无实际 OS 隔离证据。真实模型是否自主选择阅读器、试用配置的候选生成及上线效果仍待验。

复跑 `node .\node_modules\vitest\vitest.mjs run test/integration/improvementPcPdf.test.ts`。

## 10. S1：激活、版本、并发与回退

- 审批绑定最终构建工件摘要及版本，不只绑定源码 diff；激活器重算并验证工件、构建输入、证据和权限快照。防止审查后换包、改变入口或注入额外资源。
- 静态 C 级继续通过显式源码注册、重新构建与人工部署；当前 PlatformPackRegistry 不增加字符串路径动态 import。
- A/B 级按 slot 的 generation 做 CAS 切换，激活前先落 intent；只有新任务使用新快照。在途任务固定旧版本，任何旧批准不转移给新版本。
- 同账户外部写继续串行。存在 dispatching/unknown 的 connector 版本先保留 query/reconcile 能力，不能因新插件上线删除旧实现或自动重发。
- 健康失败只停用新接单并提示；已批准范围内回退可切回已审核且权限兼容的旧工件。旧版依赖失效或权限被撤销时保持禁用，不自动恢复旧权限。
- 代码回退不反向迁移数据库、不撤回已产生的远端效果。存在 schema/账户/认证变化的 C 级升级先备份与恢复演练，不能伪装成简单版本指针切换。
- 保留最小工件/评估/审批/激活证据及未决记录；候选清理使用独立保留策略，不因试验失败删除用户文件或未协调 unknown。

### 10.1 激活崩溃窗口的结算

ActivationRecord 记录 intent_id、预期旧 generation、目标 generation、工件摘要和阶段；受保护存储的 slot 快照是版本选择的权威状态，运行实例只报告该选择是否已装载就绪。CAS 切换快照与“已选择目标版本”的事实必须同事务提交，运行就绪是后续阶段。

恢复时先停止该槽位的新接单，再核对持久快照、工件和由宿主启动记录识别的实际进程版本：

- 快照仍为旧 generation：未持久切换，不标 active；记录为未切换/失败。是否重试需检查原批准仍有效及全部前置条件，不重放已失效批准。
- 快照为目标 generation 且工件一致：记录已切换；实例确实装载同一版本且就绪才补结算 active。实例缺失或状态不明则保持待恢复/禁用，先核对在途请求，不盲目启动第二实例。
- 快照为其他 generation：该 intent 已被后续操作取代，不回写旧版本。工件缺失/摘要异常或进程身份无法确认时转人工处理。

隔离插件的启动协议禁止初始化时发业务请求；真实业务调用仍由 host 持久请求/意图驱动。崩溃前已派发的请求按原台账核对，不因恢复实例或补写 active 记录而重做。无法确认旧实例退出或在途效果时保持停止新接单；C 级宿主更新由人工部署恢复，不套用 B 级自动装载协议。

## 11. 实施顺序与放行条件

用户离开电脑后的闭环升为近期主线，E1 的原分组不应机械地把手机排到全部资源管理之后。兼容与正确性缺陷仍是受影响模块的前置工作。

待办只在[路线图](DELIVERY_ROADMAP.md#pending-work)勾选，避免两份状态相互漂移：

- **手机功能：NEXT-01/NEXT-03。** 补可操作界面与剩余台账设备批准；完整预览、载荷/基线变化失效、重复请求不重复执行。NEXT-03 已完成后端接缝与手机入口：邮件、social 与课程提交均可由配对设备请求挑战、批准并另发派发请求（schema v26）；social/课程提交现有独立手机前缀路由、服务端私密页与台账详情入口，批准与派发仍是两个请求，漂移或重放不触发连接器。NEXT-01 切片 4 已让台账关注页重送失败通知：只重送同一 Delivery，课程台账与无投递保持不可用，过期 410，结果 `reexecuted: false`。NEXT-01 切片 5 已补草稿修订入口：已配对设备只改主题/正文产生新 revision，收件人/目标/可见范围/附件从原修订继承，旧批准与开放挑战在同一事务失效，旧计划显示“内容已变化”并在接口层拒绝新挑战/批准/派发。NEXT-01 切片 6 已补脚本完整性/缓存策略：页面 `integrity` 与服务端返回字节同摘要，脚本改为 `no-cache` + ETag 回源校验（命中 304 无正文），页面仍 `no-store`，仅保留一处同源脚本。NEXT-03 切片 4 已把待处理列表扩为邮件/social/课程提交三类：每项以 `ledger` 判别，按台账生成详情链接；课程提交无独立期限时不伪造，批准与派发仍分离，未装配台账不聚合。NEXT-04 切片 2 已补手机端来源事务：草稿页在未绑定且任何修订都无计划时，可从 `confirmed`/`active`/`waiting` 候选中补绑一次；绑定不改 revision、不建计划/批准/挑战、连接器 0 次，不可解绑或改绑，事务漂移只标 `changed` 并在修订/计划/批准/派发处失败关闭。课程上传的设备批准仍不提供（需宿主提供本地文件路径，Canvas 清单只声明 `course.read`），真实手机浏览器/认证器验收仍待补。
- **飞书与手机真实部署：GATE-02/GATE-03。** 先核验官方接口/SDK/只读响应，再点名应用、会话、主机、网络、证书与 RP ID；实测真实手机 WebAuthn、断网、重放和设备吊销。
- **候选与评估：LATER-01/LATER-02。** 合成输入、完整 diff、权限差异、固定评估与隔离证据；候选不能改生产或评估目标，失败停在候选。
- **扩展激活：LATER-03/LATER-04。** A 级先行，再评估 B 级；既有槽位、工件批准、CAS、版本固定、崩溃恢复与回退。C 级宿主/权限变更保留本机独立审查。

M1-a、M1-b-1–6、M1-c-1–2 的已有离线范围与证据见 §12 的折叠记录，不重复展开为待办。

M1-a 与 S1-a 可在各自独立文件上分批推进；它们共享审查界面和身份基础，不互相等待全部上线。新平台/宿主改动始终保留 C 级人工审查，不通过“自我改进”绕过。

## 12. 验收矩阵与本轮记录

以下为后续实现验收要求，**全部未在本轮运行**：

| 规则/场景 | 必须结果 | 证据目标 |
|---|---|---|
| 飞书被转发深链/伪造卡片或消息 | 不泄露私密内容、不签发批准；正常设备仍能打开预览 | L0，后续点名真实通道 |
| 手机完整预览、修改后旧批准、分页/二进制 | 看清完整审批对象；任何字节/基线/权限变化使旧挑战失效 | L0 + 真实手机 |
| WebAuthn origin/RP/UV/签名/nonce 错误、吊销设备 | 批准及派发 0；合法设备一次成功；同请求重试返回原关联 | L0 + 真实设备 |
| 主机睡眠/断网、批准/激活响应丢失、重启 | 显示离线/未知；恢复只查询，不自动重发或离线补批 | L0/L1 + 明确常驻试验 |
| 生成代码尝试读秘密/连外网/改测试或安装脚本 | 隔离拒绝、证据可见、无未授权出口，正向合成插件仍可运行 | L0 + 实际 OS 边界 |
| 源码/产物/测试后被替换、审批版本过期 | 激活 0；新版本重新评估和审批 | L0 |
| 跨文件冲突、symlink/junction、并发槽位变更 | 预检冲突整批零写入、无越界；中断部分进度可核对，恢复/回退不覆盖用户改动；CAS 冲突可恢复 | L0/L1 |
| 文件替换后进度未记、slot 切换后就绪未记时崩溃 | 依据字节与持久快照准确结算；不重复应用补丁、不盲目重启实例、不重派业务写 | L0/L1 |
| 已批准插件调用真实写、unknown 后换版本 | 仍经 host 业务批准和 intent；零自动重发 | L0，后续点名真实服务 |
| 新旧版本在途任务、故障回退、schema 升级 | 快照稳定，核对旧动作可用；不恢复撤销权限、不声称撤回远端效果 | L0/L1 |

<details>
<summary>展开 M1 / E1 手机相关的历史实施与验收记录</summary>

以下记录保留各批当时的证据等级和未测边界，不作为当前待办的完成证明。

### 12.1 M1-a 已实施记录（2026-11-14）

实现文件：

- `contracts/mobile.ts`：待处理项/效果/退回原因/预览与退回结果类型。
- `contracts/device.ts`：预览增加 `effect=approve_plan_only` 与 `dispatch_requires_separate_request`。
- `contracts/schemas.ts`：新增仅接受固定原因的退回输入 schema。
- `ports/domainStore.ts`、`infrastructure/sqlite/domainStore.ts`：新增按计划查询开放挑战，供退回跨设备失效使用；无 schema 迁移。
- `application/deviceApprovalService.ts`：`listPending`、`getPlanPreview`、`returnForRevision`、`dispatchApprovedPlan`、未过期挑战复用；执行接口由 host 取用计划 nonce，不向客户端索取或返回秘密；返回投影不包含正文。未注入主机探针时 `unknown`，不再默认 `reachable`；其他主体批准的计划显示 `effect=none`；页面只把当前 revision、未过期且仍绑定的挑战渲染为签名目标。
- `application/devicePage.ts`：页面明确“仅批准此版本，不会自动执行”。
- `application/actionService.ts` 未修改，复用既有 `cancelPlanInTransaction`；活动码与安全日志事件增加 `device.returned_for_revision`。
- `entries/mobileDemo.ts`：合成演示待处理、挑战复用、JSON 预览与退回。

行为边界：`listPending` 当前只投影现有邮件 `ActionPlan`。课程上传/提交和 social 仍使用各自台账，尚未进入统一手机列表；M1-a 不改变其批准或执行规则。“退回修改”只作废未派发计划并使所有设备上的同计划开放挑战失效，不自动编辑草稿、不撤回远端，已成功/unknown/已派发计划拒绝退回。批准仍只签发计划批准；`dispatchApprovedPlan` 是设备对同一批准的一次明确执行请求，仍经过 ActionService 的 revision、批准、账户、草稿、能力和载荷复核，不把 nonce 回传手机。

验证命令与结果（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- `npm test -- test/application/mobileApproval.test.ts test/application/deviceApproval.test.ts test/application/actionCenter.test.ts`：3 文件、68 项通过。
- `npm test`：62 文件、606 项通过、1 项跳过，共 607 项；新增 `mobileApproval.test.ts` 17 项。
- `node dist/entries/mobileDemo.js`：`pending items=1 approval=1 effect=approve_plan_only host=offline`、`challenge_reuse same=true digest_same=true`、`plan_preview effect=approve_plan_only separate=true`、`dispatch calls=1 state=succeeded verification=verified`、`return_for_revision state=cancelled reason=content calls_delta=0 effects=none`。
- `git diff --check`：通过（仅 Git 行尾转换提示）。

未覆盖：真实 WebAuthn/HTTPS/飞书应用机器人、真实手机浏览器、跨类型待处理合并的手机页面、通知深链的端到端唤起、断网/乱序恢复、S1 候选生成与隔离。M1-a 只证明 L0 合成契约，不证明真实设备或网络部署。跨四类台账的只读聚合已由 E1-d-2 在本地工作台实现，按真实台账路由的核对入口已由 E1-d-3 实现（邮件/social；课程明确 unsupported），E1-d-4 已增加本地只读台账深链与 `Ledger Maintenance` 页面分区（邮件/social 按各自 `safe_ref`，课程明确 unsupported）；E1-d-5 已把只读维护投影与深链映射为已配对手机的 GET 路由，E1-d-6 已增加手机查询式核对 POST 路由，E1-d-7 已让结果通知深链携带台账类型；真实客户端唤起与通知深链的端到端验收仍未实现。

### 12.2 M1-b-1 WebAuthn 断言验证核心（2026-11-14）

实现文件：

- `contracts/webauthn.ts`：标准 assertion、公开凭据和验证输入/结果契约；只保存公钥 JWK 与签名计数，不含私钥。
- `ports/webauthnVerifier.ts`：窄验证端口。
- `adapters/webauthn/webAuthnVerifier.ts`：`Es256WebAuthnVerifier` 使用 Node `crypto` 验证真实 ECDSA P-256/SHA-256 签名，检查 `clientDataJSON.type=webauthn.get`、challenge、origin、`crossOrigin`、RP ID hash、UP/UV、凭据 ID、DER 签名和签名计数。
- `contracts/errors.ts`：新增 `relying_party_mismatch` 与 `stale_assertion`。

行为边界：这是验证核心，不是完整设备登录。当前未解析 attestation/CBOR、未生成/保存浏览器注册凭据、未接入 `DeviceService`/`DeviceApprovalService`、未实现 HTTP session/CSRF/TLS，也未验证真实手机浏览器。现有合成 passkey 路径继续使用 `synthetic-hmac-sha256`，不能因为存在标准验证器就宣称真实 WebAuthn 已启用。签名计数策略为“双方 0 可接受，其余必须严格递增”，同步备份凭据的跨设备计数语义仍需在真实设备阶段验证。

验证命令与结果（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- `npm test -- test/adapters/webAuthnVerifier.test.ts`：11 项通过。
- `npm test`：63 文件、617 项通过、1 项跳过，共 618 项。
- 测试使用真实 P-256 密钥与 ECDSA 签名，覆盖 challenge/origin/RP/UP/UV/签名/凭据 ID/计数/格式错误；未启动浏览器或网络。

### 12.3 M1-b-2 WebAuthn 注册验证核心（2026-11-14）

实现文件：

- `contracts/webauthn.ts`：新增 `WebAuthnRegistrationResponse`、`WebAuthnRegistrationRequest`。
- `ports/webauthnVerifier.ts`：`verifyRegistration()` 返回公开凭据；不保存私钥。
- `adapters/webauthn/webAuthnVerifier.ts`：增加最小 CBOR 解码器、`attestationObject` 结构校验、authData 解析、COSE P-256 公钥到 JWK 转换；只接受 `fmt=none` 且 `attStmt` 为空的注册。
- `test/adapters/webAuthnRegistration.test.ts`：真实 P-256 密钥、CBOR 编码、注册后断言回归。

本切片同时修正 M1-b-1 审查发现的三处问题：断言拒绝 AT/扩展标志及非 37 字节 authData；base64url 只接受规范无填充形式；测试增加另一把合法 P-256 密钥签名、DER 内部字节篡改、creation 断言、credential origin 不符、超长 clientData 等用例，证明公钥绑定与 `verify` 布尔结果确实生效。

行为边界：`fmt=none` 没有厂商 attestation 信任链，注册响应本身不能证明设备品牌或硬件安全；必须在本机已授权配对会话中调用。当前未生成/保存设备注册 challenge、未实现设备重新配对持久化、未把真实凭据接入 `DeviceService`/`DeviceApprovalService`、未实现 HTTP session/CSRF/TLS，也未在真实手机浏览器上验证。断言 challenge 的单次消费与“消费挑战 + 签发批准同事务”仍由后续集成层保证；本验证器本身无状态。

验证命令与结果（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- `npm test -- test/adapters/webAuthnVerifier.test.ts test/adapters/webAuthnRegistration.test.ts`：2 文件、24 项通过（断言 15、注册 9）。
- `npm test`：64 文件、630 项通过、1 项跳过，共 631 项。

### 12.4 M1-b-3 WebAuthn 设备台账接入（2026-11-14）

实现文件：

- `contracts/device.ts`：新增一次性注册挑战、注册票据、注册完成和 `StoredWebAuthnCredential`；固定当前合成 origin 的 RP ID。
- `contracts/schemas.ts`：本机注册开始/完成与 WebAuthn 批准输入 schema。
- `ports/domainStore.ts`、`infrastructure/sqlite/domainStore.ts`、`rows.ts`：注册挑战查询/写入/更新/计数。
- `infrastructure/sqlite/migrations.ts`：schema v17 新增 `webauthn_registration_challenges`；`DOMAIN_DB_SCHEMA_VERSION=17`。
- `application/deviceService.ts`：`beginWebAuthnRegistration` / `completeWebAuthnRegistration`；注册只由本机已解锁 actor 发起，验证通过后替换设备公开凭据。
- `application/deviceApprovalService.ts`：`approveActionWithWebAuthn`；验证、公开签名计数更新、挑战消费与批准签发在同一事务内。
- `application/workbenchService.ts`、`application/services.ts`：只在宿主显式注入 `WebAuthnVerifier` 时启用真实路径；合成配对路径保持默认可用。
- `test/application/webAuthnDevice.test.ts`：注册、批准、执行、重放、错误 origin/RP/challenge、合成路径隔离、v16→v17 迁移。

行为边界：注册挑战和批准挑战都只在私有台账中；本机注册替换原合成凭据，旧合成批准路径随后以 `device_key_missing` 失败关闭。WebAuthn 批准使用已签发挑战摘要的 32 字节作为 challenge，clientDataJSON 中对应 base64url 字符串；设备私钥始终留在认证器。`fmt=none` 没有厂商 attestation 信任链，注册只证明响应符合协议且在已授权本机流程中完成。未实现 HTTP 会话/CSRF/TLS、真实浏览器/手机、固定部署 origin/RP 的证书配置，也未验证真实认证器的签名计数与 UV 行为；真实部署前需替换合成 origin/RP 并重新配对。

验证命令与结果（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- `npm test -- test/application/webAuthnDevice.test.ts`：6 项通过。
- `npm test`：65 文件、636 项通过、1 项跳过，共 637 项。

### 12.5 M1-b-4 HTTP 会话、CSRF 与 origin 核心（2026-11-14）

实现文件：

- `contracts/mobileHttp.ts`：固定 Cookie/CSRF/安全响应头常量、HTTPS origin 策略、会话票据/上下文。
- `application/mobileHttpBoundary.ts`：内存会话、随机 Cookie 令牌只存摘要、CSRF、same-origin、Fetch Metadata、过期/容量/设备撤销。
- `test/application/mobileHttpBoundary.test.ts`：7 项边界测试。

行为边界：

- 会话只在内存，宿主重启后需重新认证；不持久化 raw token，也不把 CSRF token 放进 Cookie。
- Cookie 固定 `__Host-pi_mobile`、`Secure`、`HttpOnly`、`SameSite=Strict`、`Path=/`、`Max-Age`，无 `Domain`。
- 所有请求 URL 必须是配置的纯 HTTPS origin；非安全方法还要求精确 `Origin` 和 `x-pi-csrf`；`Sec-Fetch-Site` 为 `cross-site`/`same-site` 时拒绝。存在 `Host` 头时必须与配置 host 一致。
- 容量满返回 `capacity_exceeded`，设备撤销只删除该设备的会话。
- 本切片**没有创建 HTTP 监听、没有 TLS 证书、没有真实浏览器验证，也没有把 `createSession` 接到真实 WebAuthn 登录 ceremony**；宿主必须只在设备验证/解锁成功后调用它。响应头中的 CSP/COOP/CORP 只是主机层契约，不能替代实际部署配置。

验证命令与结果（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- `npm test -- test/application/mobileHttpBoundary.test.ts`：7 项通过。
- `npm test`：66 文件、643 项通过、1 项跳过，共 644 项。

### 12.6 M1-b-5 WebAuthn 登录 ceremony（2026-11-15）

实现文件：

- `contracts/device.ts`：登录挑战/票据、2 分钟 TTL。
- `contracts/schemas.ts`：登录开始/完成输入 schema。
- `infrastructure/sqlite/migrations.ts`：schema v18 新增 `webauthn_login_challenges`；`DOMAIN_DB_SCHEMA_VERSION=18`。
- `ports/domainStore.ts`、`infrastructure/sqlite/domainStore.ts`、`rows.ts`：登录挑战持久化。
- `application/deviceCredential.ts`：抽出 WebAuthn 公开凭据解析，注册/批准/登录共用。
- `application/webAuthnLoginService.ts`：`begin` 签发一次性挑战；`complete` 验证断言、更新签名计数、消费挑战，事务提交后调用 `MobileHttpBoundary.createSession`。
- `application/services.ts`：`createMobileServices` 组合根；只创建认证核心与登录服务，不监听端口。
- `test/application/webAuthnLogin.test.ts`：6 项登录测试；`test/support/webAuthnTestKit.ts` 提供合成 CBOR/密钥 fixture。

行为边界：`begin` 是未认证入口，只返回随机挑战；宿主必须在外层做速率限制与请求大小限制。每设备只保留一个未过期登录挑战，旧挑战标记过期。验证成功、签名计数更新和挑战消费在同一事务；HTTP 会话在事务提交后创建，若容量在竞态中耗尽，挑战已消费且需重新登录。会话仍只存内存，重启后需重新登录。未实现真实 HTTPS 监听/证书、手机浏览器 WebAuthn、飞书入口，也未在真实认证器上验证 signCount/UV 行为。

验证命令与结果（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- `npm test -- test/application/webAuthnLogin.test.ts test/application/webAuthnDevice.test.ts test/application/mobileHttpBoundary.test.ts`：3 文件、19 项通过。
- `npm test`：67 文件、649 项通过、1 项跳过，共 650 项。

### 12.7 M1-b-6 HTTP 路由与 TLS 配置边界（2026-11-15）

实现文件：

- `application/mobileHttpHandler.ts`：标准 Request/Response 路由核心；登录开始/完成、待处理、计划只读预览、签发批准挑战、WebAuthn 批准、退回、执行和登出。
- `application/mobileTlsConfig.ts`：HTTPS origin、RP ID、loopback/RFC1918/ULA 绑定地址、端口和证书路径校验。
- `contracts/mobileHttp.ts`：`MobileTlsConfig`。
- `application/services.ts`：`createMobileHttpHandler` 组合根。
- `test/application/mobileHttpHandler.test.ts`（4 项）、`test/application/mobileTlsConfig.test.ts`（4 项）。

路由规则：公开登录请求仍要求固定 HTTPS origin 和非跨站 Fetch Metadata；登录完成签发 `__Host-` Cookie。受保护路由复用 M1-b-4 的会话、CSRF 和 origin 检查，并使用会话绑定的设备身份；不信任路径或请求体自报账号。JSON 上限 256 KiB，要求 `application/json`，错误只返回稳定 code。`GET /mobile/plans/:id` 只读预览；`POST /mobile/plans/:id/challenge` 才签发批准挑战；批准必须携带 WebAuthn 断言；执行仍是单独请求。登出只撤销当前会话。AUDIT-01 起，受保护路由还会按设备台账复查 active/frozen/revoked（见 §12.15）；登出例外。

行为边界：本切片**没有 Node `http`/`https` 服务器适配、没有读取证书/私钥、没有 bind 端口、没有 HSTS 或真实 TLS 握手，也没有手机浏览器验证**。TLS 配置校验不检查证书是否存在/有效，只防止明显错误和非私网绑定。`begin/login` 的速率限制仍未实现，宿主必须在外层加入。路由错误不会回显正文、challenge、签名或凭据。

验证命令与结果（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- `npm test -- test/application/mobileHttpHandler.test.ts test/application/mobileTlsConfig.test.ts test/application/mobileHttpBoundary.test.ts`：3 文件、15 项通过。
- `npm test`：69 文件、657 项通过、1 项跳过，共 658 项。

### 12.8 M1-c-1 飞书 v2 回调离线受理（2026-11-15）

实现文件：

- `contracts/feishuEvent.ts`：官方 v2 回调配置、纯解析结果与持久回执类型；回调字节上限 256 KiB。
- `adapters/feishu/feishuEventParser.ts`：不建立网络。校验 v1 URL challenge、v2 `schema`/`event_id`/`event_type`/`token`/`app_id`/`tenant_key`；接收者与会话白名单；支持 AES-256-CBC 加密信封（key=SHA256(Encrypt Key)，IV 为密文前 16 字节）。文本消息只产出 `safe_notice_only`，卡片值只接受精确的 `private_workbench.open` 形状；`action.approve`、未知动作与畸形值明确拒绝。正文不进入解析结果。
- `application/feishuInboundPolicy.ts`：模拟器与真实回调共用非命令处置，避免两套规则分叉。
- `application/feishuInboundService.ts`：只接受宿主构造的 `feishu_app` 控制面 actor；按 `event_id` 在事务内去重并写回执；重启后仍去重；白名单外或不支持的事件回 `ignored` 且不落库；回执读取同样限 `feishu_app`。
- `infrastructure/sqlite/migrations.ts`：schema v19 `feishu_inbound_events`；只存 `event_id`、`event_type`、`message_id`、结论、稳定错误码与不透明引用，新增 `maxFeishuEvents` 上限。
- `application/services.ts`：`createFeishuInboundService` 组合根。

行为边界：本切片**不是官方应用机器人**。没有 HTTP 路由、`X-Lark-Signature` 头校验、challenge 响应状态码、事件重投/超时处理、应用凭据、真实租户/会话、公网可达、监听、TLS、自启动或常驻（签名头、时限、重放与快速 ack 的离线边缘已由 M1-c-2 补齐，见 §12.14；真实监听与部署仍未实现）。文本中的降权命令不解析；降权仍只经模拟器与未来受控控制面。真实卡片生成器必须使用本切片定义的精确值形状。因为没有发出真实请求，飞书接口/SDK 的实际只读响应仍未核验；当前字段依据为公开 SDK 的 v2 `header` 与 `im.message.receive_v1`/`card.action.trigger` 信封。

验证命令与结果（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- `npm test -- test/adapters/feishuEventParser.test.ts test/application/feishuInbound.test.ts`：2 文件、19 项通过。
- `npm test -- test/application/webAuthnDevice.test.ts test/application/webAuthnLogin.test.ts test/application/feishuControlPlane.test.ts`：3 文件、31 项通过。
- `npm test`：71 文件、676 项通过、1 项跳过，共 677 项。

本轮静态结论：M1-a 手机闭环、M1-b-1/2/3 WebAuthn 与设备台账、M1-b-4 HTTP 认证、M1-b-5 登录 ceremony、M1-b-6 路由/TLS 配置边界、M1-c-1 飞书回调离线受理已落地；E1-d-2 已在本地工作台提供跨四类台账的只读聚合，E1-d-3 已提供按真实台账路由的核对入口（邮件/social，课程明确 unsupported），E1-d-4 已提供本地只读台账深链与维护页分区（不含正文/目标/附件），E1-d-5 已提供手机只读台账维护投影与 `safe_ref` 解析路由，E1-d-6 已提供手机查询式核对（邮件/social；课程 unsupported），E1-d-7 已提供按台账类型生成的通知深链，E1-d-8 已在本地工作台提供统一批准上下文只读投影（缺失与漂移如实报告，不统一批准规则），M1-c-2 已提供回调签名/时限/重放/快速 ack 的离线 HTTP 边缘；但真实 HTTPS 监听与证书部署、真实浏览器、飞书应用凭据与回调监听部署、代码 diff 和自我改进管线尚未实现；现有 pack 不是不可信代码沙箱。

| 本轮规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 离开电脑查看待处理且不泄露载荷 | `listPending` 与 `mobile.ts` | 新增测试与合成演示 | 通过 / L0；仅邮件计划，列表无正文；无探针时主机为 `unknown` |
| 明确批准效果、避免预览与执行混淆 | 预览类型、页面、JSON 预览与 `dispatchApprovedPlan` | 测试与页面检查 | 通过 / L0；执行仍是单独请求，nonce 不回传；其他主体批准显示 `effect=none` |
| 重复查看不换签名目标 | 未过期挑战复用 | 同挑战 id/digest 测试 | 通过 / L0；真实客户端刷新未测 |
| 页面不展示旧摘要 | `getActionPage` revision/期限/绑定筛选 | 本机取消后页面无旧摘要测试 | 通过 / L0；真实浏览器未测 |
| 退回修改零外部效果 | `returnForRevision`、跨设备挑战失效 | 取消、批准后派发拒绝、成功计划拒绝 | 通过 / L0；不自动编辑草稿、不撤回远端 |
| 标准 WebAuthn 断言不可伪造 | `Es256WebAuthnVerifier`、错误码 | 真实 P-256 签名与 15 项证明/故障测试 | 通过 / L0；未接注册/HTTP/真实浏览器 |
| fmt=none 注册与 COSE 公钥 | CBOR/authData/注册验证器 | 9 项注册测试与注册后断言回归 | 通过 / L0；无厂商 attestation、持久化与真实浏览器 |
| WebAuthn 注册/批准接入台账 | 注册挑战、凭据替换、同事务批准 | 6 项设备测试、v16→v17 迁移测试 | 通过 / L0；未接 HTTP/真实浏览器/证书 |
| HTTP 会话/CSRF/origin | `MobileHttpBoundary`、`__Host-` Cookie | 7 项边界测试 | 通过 / L0；无监听、TLS、真实浏览器 |
| WebAuthn 登录 ceremony | 登录挑战、断言验证、会话签发 | 6 项登录测试、v17→v18 迁移 | 通过 / L0；无限速/监听/TLS/真实浏览器 |
| HTTP 路由与 TLS 配置 | `MobileHttpHandler`、`assertMobileTlsConfig` | 4+4 项路由/配置测试 | 通过 / L0；无服务器适配、证书读取、bind、真实浏览器 |
| 飞书转发/伪造回调不泄露、不批准 | v2 信封、token/应用/租户/白名单、卡片精确值 | 10 项解析测试 | 通过 / L0；无 HTTP 边缘与签名头 |
| 飞书重投不重复执行、正文不落库 | `event_id` 事务去重、v19 回执表 | 9 项受理/迁移测试 | 通过 / L0；真实重投与常驻未测 |
| 飞书加密回调与错误密钥 | AES-256-CBC 解密、缺密钥拒绝 | 解析/受理测试 | 通过 / L0；未接真实 Encrypt Key |
| 模拟器/本机 actor 不能代用真实通道 | `feishu_app` 通道约束 | 受理测试 | 通过 / L0；边缘 actor 构造待部署 |
| agent 可生成但不自授启用权 | 本文第 7–10 节等级、工件/评估/批准绑定 | 独立只读设计审查 | 设计已补崩溃恢复；尚无运行实现 |
| 引用与格式准确 | 本文及 E1 文档 | 本地链接/源码路径存在性与空白检查 | 通过 |

### 12.9 E1-d-5 手机只读台账路由（2026-11-15）

实现文件：

- `application/support.ts`：新增 `requireLedgerReadActor`（等价 `requireActionActor`），显式表示只读台账入口，不授予核对、批准或派发。
- `application/actionMaintenanceService.ts`、`application/ledgerLinkService.ts`：读取入口改用 `requireLedgerReadActor`，其余行为不变。
- `application/mobileHttpHandler.ts`：新增 `MobileLedgerAccess` 窄接口与两个 GET 路由 `/mobile/ledger/maintenance`、`/mobile/ledger/{ledger}/{link_ref}`；actor 由会话 `device_id` 构造为 `paired_device`，不接受客户端自报身份。
- `application/services.ts`：共享 `ActionMaintenanceService`/`LedgerLinkService` 实例，向工作台和手机组装根同时注入该只读窄接口。
- `test/application/mobileHttpHandler.test.ts`：新增维护投影、安全引用解析、跨台账、课程 unsupported、未知台账、非法路径、无会话与连接器零调用测试。

行为边界：维护投影复用 `getView`，深链复用 `resolve`；跨台账返回 409、课程返回 `unsupported`、未知台账 400、非法路径 404、无会话 401。路由只读，不调用用户核对，不派发、不批准、不重发，连接器 send/query/react 调用为 0。响应不含邮件正文、收件人、social 目标对象/载荷、附件或文件内容；`record_id` 只在会话认证后返回给已配对设备的 JSON 详情中出现，不进入链接或页面。不新增 schema，`DOMAIN_DB_SCHEMA_VERSION` 仍为 **21**。手机查询式核对见 §12.10；通知深链不在本切片，现由 §12.11（E1-d-7）提供，只读路由仍不得顺带放开核对、批准或派发。

验证命令与结果（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- `npm test -- test/application/mobileHttpHandler.test.ts`：1 文件、5 项通过。
- `npm test`：82 文件、760 项通过、1 项跳过，共 761 项。
- `git diff --check`：通过（仅 Git 行尾转换提示）。

### 12.10 E1-d-6 手机查询式台账核对（2026-11-15）

实现文件：

- `application/actionService.ts`、`application/socialReactService.ts`：各自 `reconcile` 入口从仅本机放宽到 `requireActionActor`，允许本机或已配对设备触发查询式核对；仍只查询远端回执/目标状态，不调用 `send`/`react`。
- `application/ledgerReconcileService.ts`：统一入口改用 `requireActionActor`，与两个台账服务保持一致；课程台账继续返回 `unsupported`。
- `application/mobileHttpHandler.ts`：新增 `POST /mobile/ledger/reconcile`，沿用会话 cookie、同源 `Origin` 与 `x-pi-csrf` 校验；actor 由会话 `device_id` 构造为 `paired_device`。
- `application/services.ts`：把共享 `LedgerReconcileService` 注入 `mobileLedger.reconcile` 窄接口，与工作台共用同一实例。
- `test/application/ledgerReconcile.test.ts`、`test/application/mobileHttpHandler.test.ts`：覆盖已配对设备的邮件/social 查询、控制面 actor 拒绝、缺 CSRF、跨台账、课程 unsupported、未知台账与无会话。

行为边界：请求体为 `{ledger, record_id}`，`record_id` 必须是真实主键且属于请求的台账；跨台账引用返回 409 `precondition_failed`，未知台账 400 `invalid_request`。邮件核对只查询一次远端回执，social 核对只查询目标状态且不重复 react，核对本身不新增任何 `send`/`react` 调用。控制面 actor 仍被 `forbidden` 拒绝；手机核对不授予批准、重发或换通道。响应只含安全状态、`execution_code` 与 `record_id`，不含邮件正文/收件人/附件或 social 目标对象/载荷。不新增 schema，`DOMAIN_DB_SCHEMA_VERSION` 仍为 **21**。通知台账深链见 §12.11；统一批准上下文只在本地工作台只读投影（E1-d-8），不进入手机路由，批准规则仍未统一。

验证命令与结果（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- `npm test -- test/application/ledgerReconcile.test.ts test/application/mobileHttpHandler.test.ts`：2 文件、15 项通过。
- `npm test`：82 文件、763 项通过、1 项跳过，共 764 项。
- `git diff --check`：通过（仅 Git 行尾转换提示）。

### 12.11 E1-d-7 通知台账深链（2026-11-15）

实现文件：

- `contracts/action.ts`：新增通知台账枚举（`email_action`、`social_react`）；`ActionResultTemplateArgs` 增加 `ledger`，并保留 `LegacyActionResultTemplateArgs` 读取旧载荷。
- `application/notificationService.ts`：邮件与 social 结果分别写入自身台账类型；安全参数仍只有引用、执行/核验状态与是否需要关注。
- `infrastructure/sqlite/rows.ts`：`safe_args` 读取接受新旧两种形状；旧行不迁移、不改写，也不猜测台账。
- `adapters/fake/feishuSimulatorChannel.ts`、`contracts/feishu.ts`：新载荷生成 `pi-workbench://ledger/{ledger}/{action_ref}`，卡片增加可选 `ledger`；旧载荷保留原 `pi-workbench://action/{action_ref}`。
- `test/application/feishuControlPlane.test.ts`、`test/application/emailSendFlow.test.ts`、`test/application/socialReact.test.ts`：覆盖邮件/social 链接、旧载荷兼容、未知台账拒绝、canary 不泄漏与组合根实际通知载荷。

行为边界：深链只含台账类型与不透明 `safe_ref`；打开后仍需设备认证并重新解析，链接不授予查看、核对、批准、派发或重发权限。课程台账不在通知枚举内，未知台账、额外字段或非本机收件人返回 `sink_denied`。social 不再被当作邮件计划解析，邮件也不会借 social 链接跨台账查询。不新增 schema，`DOMAIN_DB_SCHEMA_VERSION` 仍为 **21**；通知重试仍只重试 Delivery，不调用业务连接器。真实客户端唤起端到端验收与统一批准规则仍未实现；E1-d-8 只提供本地工作台只读投影。

验证命令与结果（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- `npm test -- test/application/feishuControlPlane.test.ts test/application/emailSendFlow.test.ts test/application/socialReact.test.ts test/application/ledgerMaintenance.test.ts test/application/retentionPlanner.test.ts test/application/actionCenter.test.ts`：6 文件、102 项通过。
- `npm test`：82 文件、764 项通过、1 项跳过，共 765 项。
- `git diff --check`：通过（仅 Git 行尾转换提示）。

本轮实现只涉及 L0 合成数据与临时库，未运行真实账号、消息、上传、提交或常驻服务；历史 589 项通过不作为本批结果，M1-a 记录使用当时的 606 项，M1-b-1 后全量为 617 项，M1-b-2 后为 630 项，M1-b-3 后为 636 项，M1-b-4 后为 643 项，M1-b-5 后为 649 项，M1-b-6 后为 657 项，M1-c-1 后为 676 项，E1-d-1 后为 680 项，E1-c-1 后为 694 项，E1-d-2 后为 702 项通过，E1-d-3 后为 709 项通过，E1-d-5 后为 760 项通过（1 项跳过），E1-d-6 后为 763 项通过（1 项跳过），E1-d-7 后为 764 项通过（1 项跳过）。改动保留在工作区供审阅，未提交或推送。

### 12.12 E1-d-32 手机只读行动卡路由（2026-11-15）

实现文件：

- `application/finalPreviewService.ts`：入口由本机 `requireActor` 放宽为 `requireLedgerReadActor`（本机或已配对设备），与只读台账投影同级；服务本身仍只读。
- `application/mobileHttpHandler.ts`：新增 `GET /mobile/ledger/{ledger}/{link_ref}/preview`，独立解析三段式路径；先验证会话、按会话 `device_id` 构造 `paired_device` actor，再用既有 `LedgerLinkService.resolve` 把 `safe_ref` 映射到真实记录，最后调用同一 `FinalPreviewService`。当时课程台账返回 `{ unsupported }`，不按记录 id 代查；课程入口已由 E1-d-33 补齐（§12.13）。
- `application/services.ts`：`MobileLedgerAccess` 增加 `preview`，与工作台共用同一个最终预览服务实例。
- `test/application/mobileHttpHandler.test.ts`：新增 1 项覆盖邮件安全引用、课程 unsupported、跨台账 409、缺失引用 409、未知台账 400、坏路径 404、无会话 401、连接器 0 调用与私有引用不外泄。

行为边界：响应与工作台同一 `FinalPreview` 形状，可含正文、收件人、social 目标与课程文件元数据（设备解锁后本就可查看完整预览），但不含 nonce、账户 subject、载荷/摘要对象 id 或附件字节。路由只读：不批准、不消费 nonce、不写派发意图或通知、不重发，三类连接器调用为 0；批准与派发仍走既有挑战/批准/派发路由。课程台账还没有 `safe_ref` 方案，因此当时课程行动卡暂无手机入口（E1-d-33 已补齐，见 §12.13）；真实 HTTPS 监听、推送/深链生成与派发侧采用最终预览仍未实现。不新增表或迁移，`DOMAIN_DB_SCHEMA_VERSION` 当时为 **23**。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`、`npm run build`：通过。
- `npx vitest run test/application/mobileHttpHandler.test.ts test/application/finalPreview.test.ts`：2 文件、16 项通过。
- 定向回归（手机批准、HTTP 边界、深链、工作台、目标前置检查、批准上下文、维护投影、核对、WebAuthn 登录）：9 文件、95 项通过。
- `npm test`：107 文件、1037 项通过、1 项跳过，共 1038 项。本切片新增 1 项。

本轮仍只使用 L0 合成设备、邮件计划与 fake 连接器，未接真实手机、网络监听或真实账户；改动保留在工作区，未提交或推送。

### 12.13 E1-d-33 课程台账安全引用与手机课程行动卡（2026-11-15）

实现文件：

- `contracts/course.ts`、`contracts/maintenance.ts`：两类课程计划增加可选 `safe_ref`，维护条目带出该引用；删除 `unsupported` 深链结果，四类台账统一返回解析详情。
- `infrastructure/sqlite/migrations.ts`、`rows.ts`、`domainStore.ts`：schema **24** 为两张课程计划表补可空 `safe_ref` 与部分唯一索引；新增按引用只读查询，读写映射补该列，更新语句不触碰它。
- `application/courseUploadPlanService.ts`、`courseSubmissionPlanService.ts`：创建计划时生成不透明 `safe_ref`。
- `application/ledgerLinkService.ts`：课程上传/提交按自身 `safe_ref` 解析，上传聚合多文件派发状态，提交读取单派发；课程 `notification` 固定 `not_applicable`，`needs_attention` 只取 `unknown`/`failed`/`intent_recorded`。
- `application/workbenchPage.ts`、`mobileHttpHandler.ts`：移除课程 `unsupported` 分支，`GET /mobile/ledger/course_upload|course_submission/{safe_ref}/preview` 直接返回同一 `FinalPreview`。

行为边界：旧课程行没有 `safe_ref` 时返回 `precondition_failed`（409），不回填猜测值、不按 `plan_id` 代查；摘要不含文件名、文件摘要、远端文件/提交 id、基线、批准或 nonce。手机路由仍只读：不批准、不消费 nonce、不写派发意图/回执/通知、不重发，三类连接器调用为 0。schema 由 23 升至 24，旧程序不打开 v24，回退需先恢复 v23 副本。未覆盖：旧课程行补引用、课程统一核对、推送/深链生成、真实 HTTPS 监听与派发侧采用最终预览。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`、`npm run build`：通过。
- `npx vitest run test/application/ledgerLink.test.ts test/application/mobileHttpHandler.test.ts test/application/courseUploadPlan.test.ts test/application/courseSubmission.test.ts test/application/legacySocialSchema.test.ts`：5 文件、62 项通过。
- 迁移升级回归（飞书入站、观察受理、WebAuthn 设备/登录）：4 文件、33 项通过。
- `npm test`：107 文件、1042 项通过、1 项跳过，共 1043 项。本切片新增 5 项。

本轮仍只使用 L0 合成账户、课程计划、设备与 fake 连接器，未接真实账户、Canvas 或手机；改动保留在工作区，未提交或推送。

### 12.14 M1-c-2 飞书回调签名、时限、重放与快速 ack 的离线 HTTP 边缘（2026-11-15）

实现文件：

- `contracts/feishuEdge.ts`：固定路径 `/feishu/events`、三个 `X-Lark-*` 头名、5 分钟时钟偏差、512 条进程内 nonce 上限，以及拒绝原因到 HTTP 状态/错误码的固定映射（405/404/415/413/401/400/403/500）。
- `domain/feishuSignature.ts`：纯函数实现官方 v2 签名 `sha256(timestamp + nonce + Encrypt Key + body)`（十六进制、非 HMAC），常量时间比较、时间戳格式与窗口检查；不读取秘密、不发网络。
- `application/feishuHttpEdge.ts`：接受标准 `Request`、返回标准 `Response`，固定顺序校验方法 → 路径 → `application/json` → 声明与流式累计 256 KiB 上限（超限立即取消读取）→ 严格 UTF-8 解码 → 签名/时间窗/nonce → 交给 M1-c-1 解析与持久受理；URL verification 只回显 `challenge`，其余成功统一 `{code:0,msg:"success"}`。
- `application/services.ts`、`ports/logger.ts`：`createFeishuHttpEdge` 组合根与 `feishu.edge_rejected` 安全日志事件。
- `test/support/feishuEventKit.ts`、`test/application/feishuHttpEdge.test.ts`：合成签名头、URL challenge 与 17 项边缘测试。

行为边界：本切片**只提供进程内可调用的 HTTP 边缘处理器，不启动 Node `http`/`https` 监听、不 bind 端口、不读取证书/私钥、不访问网络**，也未接入真实飞书应用凭据、租户或公网。边缘 actor 固定由处理器构造为 `feishu-app-edge`/`control_plane`/`feishu_app`，不信任请求自报身份；它仍不签发批准、不写业务正文、不扩大私密权限。nonce 缓存为进程内 best-effort：窗口过后可再次使用，进程重启或横向多实例时不共享，不能替代持久幂等；`event_id` 持久去重仍由 M1-c-1 负责。未配置 Encrypt Key 时跳过签名头校验并回退 M1-c-1 的 Verification Token 信封校验；配置 Encrypt Key 后缺签名头/签名不符/时间戳越界/同 nonce 重放均拒绝。重复 nonce 检查先于容量淘汰，缓存已满时不会先删除正在重放的条目；签名头存在但格式非法回 `invalid_signature`，缺失才回 `signature_required`；本地时钟不可解析回 500 而不是伪装成过期请求。正文按块累计限额，超限在读取中取消，不会先缓冲完整超限正文。应答与日志只含状态/固定原因，不含正文、签名、nonce、Encrypt Key 或 challenge 之外的事件内容。不新增 schema，`DOMAIN_DB_SCHEMA_VERSION` 仍为 **24**。真实监听仍需外层速率限制、连接/请求超时与日志聚合，边缘本身不提供这些。

验证命令与结果（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- `npx vitest run test/application/feishuHttpEdge.test.ts`：1 文件、17 项通过。
- 定向回归（v2 解析、持久受理、控制面）：4 文件、56 项通过（含边缘 17 项）。
- `npm test`：108 文件、1059 项通过、1 项跳过，共 1060 项。本切片新增 17 项。

| 本轮规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 伪造/转发回调不能进入受理或回显 challenge | v2 SHA-256 拼接签名、常量时间比较、固定拒绝码 | 缺签名/错误签名仍 401 后再正确签名成功 | 通过 / L0；未接真实 Encrypt Key |
| 过期或未来请求不能重放 | 5 分钟窗口、前后越界都拒绝 | -301s 与 +301s 各 401 | 通过 / L0；窗口为本地策略 |
| 同窗口内 nonce 不能重复使用 | 进程内 nonce 缓存、窗口后释放；判重先于容量淘汰 | 重放 401，缓存满仍 401；时钟推进后同 nonce 可再用 | 通过 / L0；重启/多实例不共享 |
| 缺失头、格式错误与运行故障如实区分 | 缺失回 `signature_required`，非法时间戳/nonce 回 `invalid_signature`，时钟不可解析回 500 | 13 位时间戳头、坏时钟测试 | 通过 / L0；不掩盖真实故障 |
| 超大或非 JSON 请求不消耗解析/受理 | 声明与流式累计 256 KiB 限额、严格 UTF-8、媒体类型/方法/路径边界 | 413（含分块超限取消）/415/405/404/400 | 通过 / L0；无真实网关前置限制 |
| 加密事件只做低敏受理且不泄漏正文 | 原始正文交给既有解析器、URL challenge 回显 | 加密合成事件、canary、重复 event_id | 通过 / L0；真实重投与常驻未测 |
| 未配置 Encrypt Key 时仍校验来源 | 回退 Verification Token 信封校验 | 错误 token 403、正确 challenge 200 | 通过 / L0；生产需配置官方凭据 |

本轮仍只使用 L0 合成事件、合成 Encrypt Key 与临时库，未建监听、未访问网络、未读取证书、未使用真实飞书应用；真实监听/部署、应用凭据、公开 DNS/证书与真实重投仍需用户点名后单独验收。改动保留在工作区，未提交或推送。

### 12.15 AUDIT-01 手机旧会话设备状态复查（2026-11-15）

实现文件：

- `application/deviceApprovalService.ts`：新增只读 `assertSessionDeviceActive(deviceId)`，复用设备状态机 `requireActiveDevice`，对未配对、冻结、吊销与缺凭据分别失败关闭。
- `application/mobileHttpHandler.ts`：所有受保护路由在 Cookie/CSRF 认证后按设备台账复查状态；`/mobile/logout` 例外，只校验会话本身，使冻结设备仍能清除旧 Cookie。
- `test/application/mobileHttpHandler.test.ts`：新增冻结与吊销两项回归。

行为边界：本修复**每次请求只读复查设备状态**，不删除或解冻设备、不签发批准、不改 schema（`DOMAIN_DB_SCHEMA_VERSION` 仍为 **24**）。当时设备冻结/吊销复用了飞书兼容控制入口；当前产品路径改为 Pi 工作台，旧兼容入口不提供资料范围、业务页面或增权能力。`MobileHttpBoundary.revokeDevice` 仍未接线，本修复不依赖它。单次请求内认证与台账读取之间仍有毫秒级冻结竞态，彻底消除需要把复查下沉到各私密读取事务，列为后续范围。错误应答只含稳定 code，不回显正文、载荷摘要或设备凭据。

验证命令与结果（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- `npx vitest run test/application/mobileHttpHandler.test.ts`：1 文件、9 项通过（本切片新增 2 项）。
- 定向回归（手机路由/会话、设备批准、飞书控制面、最终预览、台账深链）：7 文件、93 项通过。
- `npm test`：108 文件、1061 项通过、1 项跳过，共 1062 项。

| 本轮规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 旧 Cookie 不能越过已冻结/吊销设备继续读私密 | 会话认证后按设备台账复查 | 冻结/吊销后访问维护、深链、行动卡均 403 | 通过 / L0；不依赖会话清理 |
| 错误输出不泄漏私密内容 | 仅返回稳定错误码，401/403 无正文 | 响应 JSON 不含正文 canary | 通过 / L0 |
| 冻结设备仍可清理旧 Cookie | 登出只校验会话本身 | 冻结后登出 200，随后访问 401 | 通过 / L0 |
| 正常设备读取路径不变 | 保留原会话/CSRF/origin 与 actor 检查 | 冻结前维护 200；既有台账/行动卡测试通过 | 通过 / L0；未接真实手机 |

本轮未启动监听、未访问网络、未使用真实设备或飞书凭据；改动保留在工作区，未提交或推送。

### 12.16 AUDIT-05 手机 HTTP 请求体流式限额与读取期限（2026-11-15）

实现文件：

- `application/mobileHttpHandler.ts`：`readJson` 改为按块累计读取（`ReadableStream` reader），超过 256 KiB 立即 `cancel()` 并返回 `payload_too_large`；同时以 `Promise.race` 施加读取期限（默认 5 秒，构造参数 `jsonReadDeadlineMs` 可在 1 毫秒–30 秒内调整），超时取消读取并返回 `deadline_exceeded`。`Content-Length` 只用于格式校验和快速拒绝，不再作为已读字节的信任来源；所有 `readJson` 调用点改为走实例方法。
- `application/services.ts`：`createMobileHttpHandler` 透传可选 `jsonReadDeadlineMs`；非法值在构造时以 `precondition_failed` 拒绝。
- 状态映射：`deadline_exceeded` → HTTP 408（此前落到通用 500）。

行为边界：只处理标准 `Request`/`Response`，不创建监听、TLS 或网络连接；错误应答仍只含稳定错误码，不回显正文。读取期限只约束请求体读取，不替代下游业务期限；慢速但合法的客户端在 5 秒内仍可完成登录/核对等请求。读取失败（流中断）统一归为 `invalid_request`，不再冒泡为 500。没有 schema 变更（仍为 **24**）、无新端口、无新增外部调用。未覆盖：请求头大小上限、下游处理期限、真实 HTTPS 监听与移动端慢网实测。

验证命令与结果（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npx vitest run test/application/mobileHttpHandler.test.ts`：1 文件、11 项通过（本切片新增 2 项）。
- 定向回归（手机路由、会话边界、飞书边缘）：3 文件、35 项通过。
- `npm run typecheck`：通过。
- `npm run build`：通过。
- `npm test`：108 文件、1073 项通过、1 项跳过，共 1074 项。

| 本轮规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 不信任声明长度 | 按块累计实际字节，`Content-Length` 仅快速拒绝 | 无长度、512 KiB 分块流 → 413 且提前取消 | 通过 / L0；读取器预取少量块 |
| 超限立即停止 | 超 256 KiB 调用 `cancel()` | `produced < 300`、`cancelled=true` | 通过 / L0 |
| 不结束的流有期限 | `Promise.race` + 定时器，超时取消 | 50 ms 期限 → 408 `deadline_exceeded` | 通过 / L0 |
| 正常请求不受影响 | 仅替换正文读取方式 | 登录、台账、行动卡等既有 9 项通过；超时后再次登录 200 | 通过 / L0 |
| 错误无正文 | 仍只返回稳定 code | 响应断言 | 通过 / L0 |
| 范围收敛 | 离线 Request/Stream，无监听/网络 | 定向 + 全量回归；schema 仍 24 | 通过 / L0 |

### 12.17 AUDIT-06 手机 TLS 绑定地址严格解析（2026-11-15）

实现文件：

- `application/mobileTlsConfig.ts`：`isPrivateBindHost` 先 `isIP` 判定字面量，IPv4 按 octet 检查 127/8、10/8、172.16/12、192.168/16；IPv6 经 `URL` 规范化为压缩形式，只放行 `::1` 与 fc00::/7，带 zone 的地址拒绝；`localhost` 大小写不敏感精确匹配。删除原有前缀正则。
- `test/application/mobileTlsConfig.test.ts`：通过与拒绝样例扩展。

行为边界：仅改地址判定；origin/RP/端口/证书路径顺序与 `invalid_request` 不变。未读取证书/私钥、未创建目录、未启动监听、未修改系统设置。IPv4-mapped IPv6、链路本地与文档地址拒绝；非压缩 loopback 经规范化接受。无 schema 变更、无新依赖。

验证命令与结果（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npx vitest run test/application/mobileTlsConfig.test.ts`：1 文件、5 项通过。
- `npm run typecheck`：通过。
- `npm run build`：通过。
- `npm test`：108 文件、1074 项通过、1 项跳过，共 1075 项。

| 本轮规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 先解析再判私网 | `isIP` + octet / 规范化 IPv6 | 域名与畸形 IP 拒绝 | 通过 / L0 |
| 不按前缀放行 | 删除前缀正则 | `10.example.com` 等全部拒绝 | 通过 / L0 |
| 合法私网仍通过 | RFC1918、loopback、ULA | 12 个通过样例 | 通过 / L0 |
| localhost 单独处理 | 精确匹配 | `localhost` 通过、相似域名拒绝 | 通过 / L0 |
| 无副作用 | 只读校验 | 未读证书、未监听 | 通过 / L0 |

### 12.18 NEXT-01 切片 1：手机只读首页与行动详情页（2026-11-15）

实现文件：

- `application/mobilePage.ts`（新增）：`renderMobileHomePage` 与 `renderMobilePlanPage` 复用 `workbenchPage` 的 `layout`/`escapeHtml`/`WORKBENCH_SAFE_HEADERS`。首页只列 `pending_ref`/`plan_id`/动作类型/revision/状态/效果/到期/关注标记，不含正文、收件人或附件；详情页显示账户安全引用、收件人、主题、正文、附件摘要、审批效果与待签名挑战，并注明执行需另一次明确请求。
- `application/mobileHttpHandler.ts`：新增 `GET /mobile` 与 `GET /mobile/plans/{id}/page`，均要求有效会话与设备台账复查，返回 `text/html`；不新增表单、脚本或写入。
- `test/application/mobileHttpHandler.test.ts`：新增 2 项页面测试。

行为边界：页面无脚本（CSP 仍 `default-src 'none'`）、无表单、无内联事件，不发起批准、退回、派发、核对或通知；所有私密文本经 HTML 转义。`/mobile` 不展示正文，正文只在详情页出现，与既有 JSON 预览同源敏感。页面不缓存（`no-store`），不引用外部资源；仍不提供 WebAuthn 客户端、草稿修订或版本变化提示，真实手机浏览器未验收。

验证命令与结果（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npx vitest run test/application/mobileHttpHandler.test.ts`：1 文件、13 项通过（本切片新增 2 项）。
- `npm run typecheck`：通过。
- `npm run build`：通过。
- `npm test`：108 文件、1081 项通过、1 项跳过，共 1082 项。

测试覆盖：登录后 `GET /mobile` 返回 200、`text/html`、CSP `default-src 'none'`，包含计划标识与 `approve_plan_only`，不含正文 canary；`GET /mobile/plans/{id}/page` 包含正文与“执行需另一次请求”提示、无 `<script`、连接器调用 0；无会话 401；含 `<script>`/`<b>` 的主题与正文被转义，无原始标签。

| 本轮规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 手机可见待处理与详情 | 两个服务端渲染路由 | 登录后 200；首页含标识、详情含正文 | 通过 / L0；无真实浏览器 |
| 首页不暴露正文 | 摘要字段白名单 | 首页不含正文 canary | 通过 / L0 |
| 页面无脚本 | 不改 CSP、无表单/内联事件 | CSP 断言、无 `<script` | 通过 / L0 |
| 私密文本转义 | 统一 `escapeHtml` | `<script>`/`<b>` 样例 | 通过 / L0 |
| 纯只读 | 复用待处理/计划预览 | 连接器 0；无批准/派发/通知写入 | 通过 / L0 |
| 设备与会话边界 | 复用 `requireSession` | 无会话 401；AUDIT-01 复查 | 通过 / L0 |

### 12.19 NEXT-01 切片 2：同源客户端与手机操作（2026-11-15）

实现文件：

- `application/mobileAppScript.ts`（新增）：同源脚本常量，提供设备登录（`/mobile/login/begin|complete` + WebAuthn 断言）、批准（申请挑战 → WebAuthn → `/approve`）、退回（固定原因枚举）、执行（`/dispatch`，另一次请求）与登出。只使用同源 `fetch`，不使用 `eval`/`Function`/外部主机；登录 challenge 按 base64url 解码，批准 challenge 摘要按十六进制解码，与既有验证器一致。
- `application/mobilePage.ts`：手机页面改用 `MOBILE_APP_HEADERS`（`script-src 'self'`、`connect-src 'self'`，其余 `default-src 'none'`）；新增公开登录页；首页显示 CSRF meta 与登出按钮；详情页显示 CSRF、计划标识/版本与本设备批准 meta，并提供批准/执行/退回按钮。
- `application/deviceApprovalService.ts`：`getPlanPreview` 增加可选 `approval` 投影（本设备、`issued`、未过期），仅用于页面显示“执行一次”；不签发或消费批准。
- `application/mobileHttpHandler.ts`：新增公开 `GET /mobile/login` 与静态 `GET /mobile/app.js`；登录页与脚本不要求会话，除 HTML/JS 外不返回任何账户数据。

行为边界：CSP 仅在手机页面允许同源脚本和同源连接，不引入内联脚本、外部资源、表单提交或 `unsafe-eval`。CSRF 令牌由服务端在已认证页面渲染，脚本只放入 `x-pi-csrf` 头；Origin 由浏览器自带。批准仍要求设备 WebAuthn 用户验证、挑战与计划版本绑定；执行仍需独立请求与批准 id；退回沿用既有固定原因与挑战失效逻辑。脚本不自动执行、不重试、不切换通道；unknown 仍只能核对。无 schema 变更（仍为 **24**）、无新依赖、无网络监听。

验证命令与结果（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npx vitest run test/application/mobileHttpHandler.test.ts test/application/mobileApproval.test.ts`：2 文件、47 项通过（本切片新增 2 项）。
- `npm run typecheck`：通过。
- `npm run build`：通过。
- `npm test`：108 文件、1083 项通过、1 项跳过，共 1084 项。

测试覆盖：公开登录页 200、HTML、CSP `default-src 'none'` + `script-src 'self'`，含设备标识输入与同源脚本，不含正文；`/mobile/app.js` 返回 `text/javascript`、`no-store`，包含登录/挑战/批准/执行/退回端点，不含 `eval(`、`new Function` 或正文 canary；已认证首页与详情页包含 CSRF/计划版本 meta 和脚本引用，详情页无内联脚本；设备批准后详情页出现 `pi-approval-id` 与“执行一次”，连接器调用仍为 0。

| 本轮规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 手机可登录 | 公开登录页 + 同源 WebAuthn 登录 | 登录页/脚本断言；既有登录用例 | 通过 / L0；真实浏览器未验收 |
| 页面可批准/退回/执行 | 同源脚本调用既有 JSON 路由 | 端点字符串 + 既有动作测试 | 通过 / L0；静态检查 |
| 批准需用户验证 | WebAuthn challenge 绑定 | 挑战 meta/既有验证器 | 通过 / L0 |
| 执行仍分离 | 批准后单独 `/dispatch` | 详情页审批 meta 与按钮 | 通过 / L0；连接器 0 |
| CSP 最小放宽 | 仅手机页 `script-src 'self'` | CSP 与无内联脚本断言 | 通过 / L0 |
| 无秘密进入页面/脚本 | CSRF 由已认证页面渲染 | 登录页/脚本无正文 canary | 通过 / L0 |

### 12.20 NEXT-01 切片 3：台账关注页与版本变化提示（2026-11-15）

实现文件：

- `application/mobilePage.ts`：新增 `renderMobileLedgerPage`，渲染跨台账关注项（台账/动作/计划状态/派发状态/核验/通知/原因/更新时间）；仅对 `allowed_actions` 含 `reconcile` 的条目生成“查询核对”按钮（`data-ledger`/`data-record`），课程与通知重试只显示状态；首页增加台账入口。
- `application/mobileHttpHandler.ts`：新增 `GET /mobile/ledger`，经 `requireSession` 后读取既有维护投影并返回 HTML。
- `application/mobileAppScript.ts`：新增 `POST /mobile/ledger/reconcile` 调用与按钮连接；错误处理把 `revision_conflict`、`challenge_invalidated/consumed`、`stale_approval`、`approval_consumed/invalidated/expired`、`action_expired` 统一提示“内容或批准已变化，必须重新加载预览后再操作”，并提供“重新加载”按钮；不自动重试、不静默批准最新版本。

行为边界：关注页只读调用既有 `ActionMaintenanceService` 投影，不重发、不派发、不调用连接器；核对只触发既有查询式 `LedgerReconcileService`（邮件/social），课程仍不可核对。通知重试未在本页开放。版本冲突提示以稳定错误码为准，页面不会自动刷新或重放动作。无 schema 变更（仍为 **24**）、无新依赖。

验证命令与结果（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npx vitest run test/application/mobileHttpHandler.test.ts`：1 文件、16 项通过（本切片新增 1 项）。
- `npm run typecheck`：通过。
- `npm run build`：通过。
- `npm test`：108 文件、1084 项通过、1 项跳过，共 1085 项。

测试覆盖：无关注项时页面显示空态；插入 unknown 邮件计划与回执后，页面显示 `unknown_result`、`data-ledger="email_action"`、`data-record` 与查询核对按钮，且含“不重新执行”说明；脚本含台账核对端点与版本冲突提示/重新加载文案；无会话 401，连接器调用 0。

| 本轮规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| unknown 可见且只核对 | 关注页 + 既有 reconcile | 空态与非空态页面断言 | 通过 / L0 |
| 不提供重发 | 只按 `allowed_actions` 生成按钮 | 课程/通知项无按钮 | 通过 / L0 |
| 版本变化必须重载 | 冲突错误码统一提示 + 重新加载 | 脚本文案断言 | 通过 / L0；不自动重试 |
| 私密内容最小化 | 只显示状态/原因/时间 | 页面不含正文 canary | 通过 / L0 |
| 纯只读/查询 | 复用维护与核对服务 | 连接器 0；无派发/通知重写 | 通过 / L0 |

### 12.21 NEXT-03 切片 3：social/课程提交手机批准路由与页面（2026-11-16）

实现文件：

- `application/mobileHttpHandler.ts`：新增 `SCOPED_PLAN_ROUTES`，`/mobile/social/plans/{plan_id}` 与 `/mobile/course-submission/plans/{plan_id}` 各提供 `GET /`（JSON 预览）、`GET /page`、`POST /challenge`、`POST /approve`、`POST /dispatch`。路径只接受严格单段 id，空 id、含斜杠或非法百分号编码 404；未知台账 400、跨台账 409；服务端始终用 URL 计划 id 覆盖请求体。新增 `/mobile/ledger/{ledger}/{safe_ref}/page` 详情入口，课程上传 `precondition_failed`。`statusFor` 把 `stale_approval`、`approval_consumed`、`approval_invalidated`、`payload_digest_mismatch` 归入 409。
- `application/mobilePage.ts`：新增 `renderMobileSocialPlanPage` 与 `renderMobileCourseSubmissionPlanPage`，私密页只显示安全字段与文件元数据，不含 nonce、账户主体引用、课程本地路径或附件字节；meta 为 `pi-csrf`、`pi-plan-path`、`pi-plan-id`、`pi-plan-revision`、`pi-dispatch-ready`，不伪造 `pi-approval-id`。
- `application/mobileAppScript.ts`：按 `pi-plan-path` 拼接挑战/批准/派发；social/课程页以 `pi-dispatch-ready` 决定派发按钮可用性；冲突码提示重新加载预览，不自动重试。
- `test/application/mobileCourseSubmissionHttp.test.ts`（新增 3 项）与 `test/application/mobileHttpHandler.test.ts`（social 设备批准路由）：用真实 `DeviceApprovalService` 和课程提交计划/派发服务 + fake 连接器装配 handler。

行为边界：批准前连接器调用 0；`/approve` 只签发计划批准，`/dispatch` 必须另发并携带 `expected_revision`，成功恰好一次连接器调用；旧 revision 重放 `revision_conflict`、当前 revision/已消费重放 `action_already_dispatched`/`approval_consumed`，摘要漂移 `stale_approval`，均派发 0 行且不触发连接器。页面不内联脚本，CSP 保持 `script-src 'self'`。待处理列表仍只聚合邮件台账；课程上传设备批准（需宿主本地文件路径，Canvas 清单只声明 `course.read`）与真实手机/认证器验收仍未完成。无表/字段/迁移变化，schema 仍为 **26**。

验证命令与结果（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npx vitest run test/application/mobileHttpHandler.test.ts test/application/mobileCourseSubmissionHttp.test.ts`：2 文件、21 项通过。
- `npm run typecheck`：通过。
- `npm run build`：通过。
- `npm test`：112 文件、1112 项通过、1 项跳过，共 1113 项。

| 本轮规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| social/课程提交可在手机预览与批准 | 两套前缀路由 + 私密页 | 真实设备批准服务集成用例 | 通过 / L0 |
| 批准与派发分离 | `/approve` 与 `/dispatch` 分开 | 两步用例 + 调用计数 | 通过 / L0 |
| 漂移/重放零派发 | 409 映射与绑定复查 | 摘要漂移、旧 revision、已消费重放 | 通过 / L0 |
| 跨台账不可改派 | URL 计划 id 覆盖请求体 | 路由隔离断言 | 通过 / L0 |
| 私密字段最小化 | 页面/JSON 安全字段 | canary 断言 | 通过 / L0；无真实浏览器 |

### 12.22 NEXT-01 切片 4：台账关注页通知重试入口（2026-11-16）

实现文件：

- `contracts/maintenance.ts`：新增 `LedgerNotificationRetryResult`，成功分支只含台账、真实记录 id、通知/投递状态、`attempts`、可选 `next_retry_at`、`updated_at` 与 `reexecuted: false`；不支持分支只含 `no_notification_retry`/`no_delivery`。
- `application/notificationService.ts`：本机 `retry` 的 actor 门不变，抽出私有 `retryDelivery`，新增 `retryFromDevice` 仅接受已配对设备，重试语义不变。
- `application/ledgerNotificationRetryService.ts`（新增）：严格 `{ ledger, record_id }`；先校验记录归属该台账，再由服务端按 `source_kind = "action"` 取最新 Delivery，客户端不能提供 `delivery_id`、通道或收件人。
- `application/services.ts`、`application/mobileHttpHandler.ts`：装配服务并新增 `POST /mobile/ledger/notification/retry`；actor 由会话 `device_id` 构造；`delivery_expired` 映射 410。
- `application/mobilePage.ts`、`application/mobileAppScript.ts`：维护投影允许时渲染“重发通知”按钮，提交后显示结果并重新加载；过期只提示重新加载，不自动重试。
- `test/application/mobileHttpHandler.test.ts`（新增 2 项）：覆盖 unsupported、canary、CSRF、幂等、跨台账/缺失 409、课程 unsupported、401/400、过期 410 与 social 重试。

行为边界：只重送同一安全 Delivery，不重新执行原动作，也不切换通道；邮件 `send` 与 social `react` 调用为 0。`delivered` 幂等、`abandoned`/过期 `delivery_expired`、`delivering` `precondition_failed`，其余重置为 `pending` 后投递一次并 `attempts + 1`。课程上传/提交无结果通知，不显示按钮。路由不新增批准、不消费 nonce、不写派发意图或业务回执；结果与页面不含 Delivery/来源/模板 id、收件人、正文或载荷。无表/字段/迁移变化，schema 仍为 **26**。

验证命令与结果（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npx vitest run test/application/mobileHttpHandler.test.ts`：1 文件、20 项通过。
- `npm run typecheck`：通过。
- `npm run build`：通过。
- `npm test`：112 文件、1114 项通过、1 项跳过，共 1115 项。

| 本轮规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| unknown 页可重送通知 | 台账重试路由 + 关注页按钮 | 集成用例 | 通过 / L0 |
| 只重送、不重执行 | 复用 Delivery 状态机 + `reexecuted: false` | 连接器调用计数 0 | 通过 / L0 |
| 不能跨台账或指定投递 | 归属校验 + 服务端取 Delivery | 409 断言 | 通过 / L0 |
| 过期/异常状态 | 410/409 映射与幂等 | 逐状态用例 | 通过 / L0 |
| 私密字段最小化 | 结果/页面安全字段 | canary 断言 | 通过 / L0；无真实浏览器 |

### 12.23 NEXT-01 切片 5：手机草稿修订与旧绑定失效（2026-11-16）

实现文件：

- `contracts/mobile.ts`：新增 `MobilePlanDraftLink`（`current`/`stale`/`missing`）、`MobileDraftPreview`（收件人、主题、正文、可见范围、线程、附件摘要、本地预检、绑定计划）与 `MobileDraftReviseResult`（新 revision、绑定计划数、失效批准/挑战数、`dispatch_calls: 0`、`remote_effects: "none"`）；`MobilePlanPreview` 增加可选 `draft`。
- `contracts/schemas.ts`：新增 `deviceDraftInputSchema` 与 `deviceDraftReviseInputSchema`（严格 `{ draft_id, expected_revision, subject, body }`）。
- `contracts/entities.ts`、`ports/logger.ts`：新增活动/安全日志事件 `draft.bindings_invalidated` 与命令名 `getDeviceDraftPreview`、`reviseDeviceDraft`。
- `application/emailDraftService.ts`：本机 `revise` 也调用同一失效逻辑；新增仅接受已配对设备的 `getDevicePreview`、`reviseFromDevice` 与私有 `invalidateBoundPlans`。设备修订重读草稿做 revision CAS、账户主体/同意校验、当前载荷与附件字节复核，只替换主题/正文并写回新 revision；同事务把绑定计划的 `issued` 批准改 `invalidated`、开放挑战推进 revision 并记 `device.challenge_invalidated`。
- `application/deviceApprovalService.ts`：计划预览解析 `draft` 状态；新挑战、普通批准与 WebAuthn 批准前调用 `assertDraftBindingCurrentForApproval`，草稿已修订或丢弃时 `payload_digest_mismatch`。
- `application/mobilePage.ts`、`application/mobileAppScript.ts`：计划页显示来源草稿状态与编辑入口，`stale`/`missing` 时服务端禁用批准/执行并提示“内容已变化”；新增草稿修订页（主题/正文输入，收件人/附件只读）与保存动作。
- `application/mobileHttpHandler.ts`、`application/services.ts`：新增 `GET /mobile/drafts/{id}`、`GET /mobile/drafts/{id}/page`、`POST /mobile/drafts/revise`，actor 由会话 `device_id` 构造，注入 `EmailDraftService`。
- `test/application/mobileHttpHandler.test.ts`（新增 3 项，原 20 项 → 23 项）：覆盖草稿 JSON/页面、修订后 revision 2、收件人与可见范围继承、开放挑战与已签发批准失效、旧计划 `stale`/按钮禁用、新挑战 409、旧挑战批准 409、派发前置失败关闭、`revision_conflict`、本机 actor `forbidden`、连接器 0 次与日志 canary。

行为边界：手机端只改主题与正文，不能改收件人、目标、可见范围或附件；修订不自动生成新计划，也不调用连接器。旧计划保留审计但失效，必须从新 revision 重新执行最终预览与批准；这是“不能静默批准最新版本”的接口级失败关闭，而不只是页面提示。不新增表/字段/迁移，schema 仍为 **26**。

验证命令与结果（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npx vitest run test/application/mobileHttpHandler.test.ts`：1 文件、23 项通过。
- `npx vitest run test/application/emailDraft.test.ts test/application/deviceApproval.test.ts test/application/mobileCourseSubmissionHttp.test.ts test/application/mobileApproval.test.ts`：4 文件、50 项通过。
- `npm run typecheck`：通过。
- `npm run build`：通过。
- `npm test`：112 文件、1117 项通过、1 项跳过，共 1118 项。

| 本轮规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 草稿可编辑并产生新 revision | 设备修订服务 + 修订页 | 集成用例 | 通过 / L0 |
| 只改主题/正文 | 继承收件人、目标、可见范围与附件 | JSON 断言 | 通过 / L0 |
| 旧批准与挑战失效 | 同事务失效 + `draft.bindings_invalidated` | 存储状态断言 | 通过 / L0 |
| 不能静默批准最新版本 | `draft` 状态 + 页面禁用 + 接口门 | 409 与 HTML 断言 | 通过 / L0；无真实浏览器 |
| 失败关闭 | 派发前草稿摘要复核 | `payload_digest_mismatch` 断言 | 通过 / L0 |
| 零外部效果 | 修订/失效均不调用连接器 | 连接器计数 0 | 通过 / L0 |
| 私密字段最小化 | 安全结果与日志 | canary 断言 | 通过 / L0 |

### 12.24 NEXT-01 切片 6：手机脚本完整性与缓存策略（2026-11-16）

实现文件：

- `application/mobileAppScript.ts`：按脚本文本计算 SHA-256，导出 `MOBILE_APP_SCRIPT_SRI`（`sha256-…`）、`MOBILE_APP_SCRIPT_ETAG`（带引号的同一摘要）与 `MOBILE_APP_CACHE_CONTROL = "no-cache"`；摘要不单独配置。
- `application/mobilePage.ts`：`appLayout` 在唯一同源脚本标签上写入 `integrity`，公开登录页与全部已认证手机页共用。
- `application/mobileHttpHandler.ts`：`/mobile/app.js` 改用专用响应构造器，返回 ETag、`no-cache`、`nosniff` 与 `Referrer-Policy`；新增 `If-None-Match` 弱比较（`W/`、逗号列表、`*`），命中时 304 且无正文。
- `test/application/mobileHttpHandler.test.ts`（新增 2 项，原 23 项 → 25 项）：摘要与返回字节一致、ETag 形状、304 各标签形式与不命中 200；登录页/首页/计划页只含一处同源脚本且完整性属性一致、无内联/外部脚本、页面仍 `no-store`、连接器 0 次。原有脚本断言更新为带 `integrity` 的标签与 `no-cache`。

行为边界：脚本仍是公开静态资源，摘要/ETag 不包含账户数据；页面本身仍 `no-store`，不引入 service worker、版本化 URL、长缓存或备用来源。SRI 不符时浏览器拒绝执行，页面退化为不可操作，而不是运行被替换的脚本。无表/字段/迁移变化，schema 仍为 **26**；会话、CSRF、批准、派发与连接器语义未变。

验证命令与结果（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npx vitest run test/application/mobileHttpHandler.test.ts`：1 文件、25 项通过。
- `npm run typecheck`：通过。
- `npm run build`：通过。
- `npm test`：112 文件、1119 项通过、1 项跳过，共 1120 项。

| 本轮规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 脚本不可被静默替换 | 页面 `integrity` 与返回字节同摘要 | 摘要重算 + HTML 断言 | 通过 / L0 |
| 必须回源校验 | `no-cache` + ETag + 304 | 条件请求用例 | 通过 / L0 |
| 页面不进入缓存 | 保持 `no-store` | 响应头断言 | 通过 / L0 |
| 仅同源一处脚本 | 登录/首页/计划页扫描 | 脚本计数与 src 断言 | 通过 / L0；无真实浏览器 |
| 无外部副作用 | 资源只读 | 连接器计数 0 | 通过 / L0 |
| 范围收敛 | 无表/迁移，schema 仍 26 | 迁移测试未改 | 通过 / L0 |

### 12.25 NEXT-03 切片 4：待处理列表跨台账合并（2026-11-16）

实现文件：

- `contracts/mobile.ts`：新增 `MOBILE_PENDING_LEDGERS`（`email_action`/`social_react`/`course_submission`）；`MobilePendingItem` 增加 `ledger`，`plan_id` 扩为 `PlanId | SubmissionPlanId`，`action_type` 扩为 `ActionType | social.react | course.submit | course.resubmit`，`state` 为三类计划状态并集；`expires_at` 改为可选。
- `application/deviceApprovalService.ts`：`listPending` 在同一只读事务内聚合三类计划，复用已列出的批准挑战判断开放挑战是否仍绑定当前 revision/摘要；新增 social 与课程提交的纯投影函数。`prepared` → `approval`；`approved` 无派发且批准可用 → `dispatch`，批准人设备不符 → `dispatch` + `effect: "none"` + 关注，批准已消费但无派发记录 → `verification` + 关注；`dispatching`/`intent_recorded` → `in_flight` + 关注；`unknown` → `verification` + 关注；成功/失败/取消/过期/丢弃隐藏。social 计划过期时隐藏待批准/待执行项；课程提交没有计划期限，内嵌批准过期时回到待批准。未装配对应服务端点时不聚合该台账。
- `application/mobilePage.ts`：首页按 `ledger` 生成邮件 `/mobile/plans/{id}/page`、social `/mobile/social/plans/{id}/page`、课程提交 `/mobile/course-submission/plans/{id}/page` 三类详情链接；无期限项显示“无独立期限”。
- 测试（4 项新增）：`socialDeviceApproval` +1（批准后改为独立派发、另一设备只读 `effect: "none"`）、`courseSubmissionDeviceApproval` +1（批准后显示派发、派发成功后不再出现）、`mobileHttpHandler` +1（邮件 + social 合并与两类链接）、`mobileCourseSubmissionHttp` +1（课程计划合并、无期限与课程链接）。

行为边界：排序按 `expires_at`（缺失最前）、`pending_ref`、`plan_id` 稳定确定。`pending_ref` 取计划 `safe_ref`，课程旧行缺 `safe_ref` 时回退 `plan_id` 保持列表可见，台账深链仍按安全引用失败关闭。列表与页面不含邮件正文/收件人、social 目标对象 id、课程作业名/文件名/摘要或本地路径。课程提交计划本身没有期限，只有内嵌批准可能带 `expires_at`，缺失时不伪造。课程上传仍不聚合：Canvas 清单只声明 `course.read`，上传还需宿主提供本地文件路径。待处理列表只读，不批准、不创建挑战、不派发、不重发；连接器调用为 0。无表/字段/迁移变化，schema 仍为 **26**。

验证命令与结果（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npx vitest run test/application/mobileHttpHandler.test.ts test/application/mobileCourseSubmissionHttp.test.ts test/application/socialDeviceApproval.test.ts test/application/courseSubmissionDeviceApproval.test.ts`：4 文件、49 项通过。
- `npm run typecheck`：通过。
- `npm run build`：通过。
- `npm test`：112 文件、1123 项通过、1 项跳过，共 1124 项。

| 本轮规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 手机入口发现 social/课程计划 | `ledger` 判别 + 三类投影 | JSON 待处理项断言 | 通过 / L0；无真实浏览器 |
| 批准与派发仍分离 | 批准后只显示 `dispatch`，不调用连接器 | 连接器计数 0 | 通过 / L0 |
| 期限语义不伪造 | 课程 `expires_at` 可缺省 | JSON 无该属性 + 页面“无独立期限” | 通过 / L0 |
| 不一致状态失败关闭 | 批准已消费但无派发 → `verification` + 关注 | 投影规则与类型检查 | 通过 / L0 |
| 隐私最小化 | 安全字段白名单 | 正文/对象 id/作业名/文件名 canary | 通过 / L0 |
| 未装配台账不误导 | 按服务端点存在性聚合 | 组合根未注入时不出现 | 通过 / L0 |
| 范围收敛 | 无表/迁移，schema 仍 26 | 迁移测试未改 | 通过 / L0 |

### 12.26 NEXT-04 切片 2：手机端事务候选与草稿补绑（2026-11-16）

实现文件：

- `contracts/mobile.ts`：新增 `MobileDraftCommitmentLink`（绑定 revision、可选当前 revision/kind/state/title/due_at 与 `link_state: current|changed|missing`）、`MobileCommitmentCandidate`（`confirmed`/`active`/`waiting`）与 `MobileDraftBindResult`；`MobileDraftPreview` 增加可选 `commitment` 与 `can_bind_commitment`。
- `contracts/schemas.ts`：新增严格 `deviceDraftBindInputSchema`（`draft_id`、`expected_revision`、`commitment_id`、`expected_commitment_revision`），额外字段与单边字段在 schema 层拒绝。
- `contracts/entities.ts`、`ports/logger.ts`：新增活动/安全日志事件 `draft.commitment_bound` 与命令名 `listMobileCommitmentCandidates`、`bindDeviceDraftCommitment`。
- `application/emailDraftService.ts`：新增 `listBindableCommitments` 与 `bindCommitmentFromDevice`；草稿预览增加计划计数、事务链接与 `can_bind_commitment`。绑定复用 `assertCommitmentBinding`，要求草稿未绑定且任何修订都没有计划；只写 `commitment_id`/`commitment_revision`，不推进 revision。
- `application/mobileHttpHandler.ts`：新增 `GET /mobile/commitments` 与 `POST /mobile/drafts/bind`，actor 由会话 `device_id` 构造；草稿页只在 `can_bind_commitment` 时读取候选，避免无关标题读取。
- `application/mobilePage.ts`、`application/mobileAppScript.ts`：草稿页显示绑定状态或候选下拉与“绑定来源事务”按钮；脚本只提交四个字段，成功后提示“revision 不变、未生成计划或批准”并重新加载。
- 测试：`test/application/emailDraft.test.ts` 新增 5 项（补绑与零副作用、已绑定/已有计划/版本冲突、候选与终态/漂移拒绝、非设备 actor、重启与 `changed`）；`test/application/mobileHttpHandler.test.ts` 新增 1 项（候选路由、页面、无 CSRF 403、补绑后不可再绑、计划/批准计数与 canary）。

行为边界：绑定是纯元数据写入，不改变草稿 revision、不创建计划/批准/挑战、不调用连接器。已绑定或已有计划（任何修订）的草稿拒绝补绑，因为旧计划固定的前提不含 `commitment_unchanged`，补绑会形成绕过来源复核的路径；只能新建草稿。绑定不可解绑或改绑；事务 revision 漂移或进入终态只把链接标为 `changed`，记录缺失标为 `missing`，不静默升级到新 revision，修订/计划/批准/派发在接口层失败关闭。标题只经已配对设备通道返回，日志不含标题、正文或事务 id；绑定不是批准、披露或外部写授权。未覆盖：从来源自动起草、解绑/改绑、真实来源连接器、`message.send` 与失败/死信投影（NEXT-07）。无表/字段/迁移变化，schema 仍为 **27**。

验证命令与结果（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npx vitest run test/application/emailDraft.test.ts`：1 文件、21 项通过。
- `npx vitest run test/application/mobileHttpHandler.test.ts`：1 文件、27 项通过。
- `npm run typecheck`：通过。
- `npm run build`：通过。
- `npm test`：112 文件、1135 项通过、1 项跳过，共 1136 项。

| 本轮规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 手机可补绑来源事务 | 候选只读路由 + 严格四字段绑定 | 集成用例 | 通过 / L0；无真实浏览器 |
| 不能绕过来源复核 | 仅未绑定且零计划可绑定 | 逐项 `precondition_failed` 断言 | 通过 / L0；只能新建草稿 |
| 绑定不可逆 | 无解绑/改绑入口，修订 schema 拒绝绑定字段 | 二次绑定 409、链接状态断言 | 通过 / L0；不静默升级 |
| 只写元数据 | 不改 revision，不建计划/批准/挑战 | revision 不变、计数 0、连接器 0 次 | 通过 / L0 |

### 12.27 LATER-01 切片 1：合成改进请求与不可变候选登记（2026-11-16）

实现文件：

- `contracts/improvement.ts`：严格 `ImprovementRequest`（`channel="synthetic"`、`model_egress="none"`、baseline、允许/禁止文件、允许新增能力、预算与检查清单）与 `ImprovementCandidate`（`status="candidate"`、`synthetic=true`、逐文件长度/摘要、diff、权限增删、新依赖）；预算上限同 §7.2，保留能力清单固定。
- `domain/improvement.ts`：请求范围自洽；候选按 `request_mismatch`→`baseline_mismatch`→`duplicate_file`→`forbidden_file`→`file_not_allowed`→`permission_escalation`→`dependency_requires_review`→`budget_exhausted` 固定顺序校验；审批/激活/秘密/宿主能力不可自授，新依赖转人工。
- `application/improvementCandidateService.ts`：内存登记，拒绝零保存，重复 id/revision 不覆盖；列表只返回计数与摘要。
- `entries/later01ImprovementDemo.ts`、`npm run later:improvement`：合成请求、接受/拒绝与零效果计数。
- 测试：`test/domain/improvement.test.ts` 5 项、`test/application/improvementCandidateService.test.ts` 4 项。

行为边界：只登记声明的候选；不读取候选文件、不应用 diff、不构建/测试、不评估、不批准、不激活，不接触真实账户或私密正文。候选不可自我授予审批/激活/秘密/宿主能力，新依赖留待审查；列表与日志不含 diff 正文、文件路径或内容。候选仅存内存，重启即失；持久化工件库、固定评估器/证据、审批/激活/回退、预算取消与手机查看均未开始。无表/迁移，schema 仍为 **30**。

验证结果（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：定向 2 文件/9 项；`npm run typecheck`、`npm run build` 通过；`npm test` 148 文件/1418 通过+1 跳过（1419）；`npm run later:improvement` 输出接受 1、`permission_escalation` 拒绝 1、`file_reads=0 builds=0 tests_run=0 evaluations=0 activations=0`。

| 本轮规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 只用合成输入 | 固定 `synthetic`/`model_egress=none` | schema 拒绝其他取值 | 通过 / L0 |
| 候选不可越权/越界 | 纯规则固定顺序 | 越权能力、禁止/未允许文件、新依赖拒绝 | 通过 / L0 |
| 不可变登记 | 内存 map + revision 键 | 重复 id/revision `precondition_failed`；拒绝零保存 | 通过 / 重启即失 |
| 摘要不泄露内容 | 列表只含计数 | 列表/日志不含 diff canary 或路径 | 通过 / L0 |

### 12.28 LATER-01 切片 2：固定评估清单与宿主声明证据（2026-11-16）

实现文件：

- `contracts/improvementEvaluation.ts`：六类必需检查（`functional`/`error_timeout`/`duplicate_restart`/`permission_drift`/`egress_canary`/`capacity`）、默认清单 `synthetic-baseline-v1@1`、证据 schema（绑定候选摘要/清单/工具链/fixture，不含 stdout）与固定拒绝原因。
- `domain/improvementEvaluation.ts`：`candidateArtifactDigest`、清单唯一/六类覆盖检查、证据按 `candidate_mismatch`→`checklist_mismatch`→`duplicate_check`→`unknown_check`→`missing_check`→`check_failed`→`check_skipped` 固定顺序校验。
- `application/improvementCandidateService.ts`：`recordEvaluation` 只接受完全匹配且全部通过的证据；同一候选或证据 id 重复 `precondition_failed`；列表增加 `evaluation_status` 与 `ready_for_review`/`not_evaluated` 计数。
- `entries/later01ImprovementDemo.ts`：演示登记通过证据并输出 `ready_for_review`。
- 测试：`test/domain/improvementEvaluation.test.ts` 4 项、`test/application/improvementEvaluation.test.ts` 3 项。

行为边界：通过只进入 `ready_for_review`，不批准、不激活；不执行测试、不读取 stdout/报告正文；失败/跳过/重复/未知/缺失检查一律拒绝；证据和候选均只存内存，重启即失。持久化、真实隔离评估、审批/激活/回退与手机查看未开始。无表/迁移，schema 仍为 **30**。

验证结果（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：定向 2 文件/7 项；`npm run typecheck`、`npm run build` 通过；`npm test` 150 文件/1425 通过+1 跳过（1426）；`npm run later:improvement` 输出 `ready_for_review passed=6 evidence_source=host_declared execution=not_run` 与 `evaluation_runs=0 evidence_recorded=1`。

| 本轮规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 清单不可被作者替换 | 六类清单 + 唯一检查 | 缺类/重复检查构造期拒绝 | 通过 / L0 |
| 证据绑定当前候选 | 工件摘要 + 清单/工具链/fixture | 改 diff/清单/摘要拒绝 | 通过 / L0 |
| 失败/跳过不得通过 | 固定顺序校验 | 逐原因断言 | 通过 / L0 |
| 只到审查 | `ready_for_review` | 无审批/激活；`execution=not_run` | 通过 / 内存态 |

### 12.29 LATER-01 切片 3：本地合成候选审查包与页面（2026-11-16）

实现文件：

- `contracts/improvement.ts`：新增 `improvementCandidateRefSchema` 与 `ImprovementCandidateDetail`（完整 synthetic diff、文件清单、权限/依赖、证据状态与逐检查结果）。
- `application/improvementCandidateService.ts`：`review` 返回审查包，未知候选/非法输入失败关闭。
- `application/workbenchService.ts`、`application/workbenchPage.ts`：可选 `improvementCandidates`、`getImprovementCandidatePage` 与转义 diff 的只读页。
- `application/services.ts`、`test/support/harness.ts`：组合根/夹具透传。
- 测试：`test/application/workbenchImprovement.test.ts` 3 项；`test/application/improvementCandidateService.test.ts` 增加审查包用例（共 5 项）。

行为边界：完整 diff 仅在本机解锁页展示；页面转义全部文本，无表单/脚本/外部资源，不提供批准、激活或执行入口；锁定页不含候选或 diff，未装配 `precondition_failed`。审查只读、内存态，重启即失；不执行测试/构建、不读文件、不批准/激活。持久化、真实隔离评估、审批/激活/回退与手机查看未开始。无表/迁移，schema 仍为 **30**。

验证结果（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：定向 2 文件/8 项；`npm run typecheck`、`npm run build` 通过；`npm test` 151 文件/1429 通过+1 跳过（1430）。

| 本轮规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 完整 diff 可审查 | 审查包 + 转义 `<pre>` | 页面含 synthetic diff canary | 通过 / 本机解锁 |
| 不提供批准/激活/执行 | 页面无表单/按钮/脚本 | 断言无 `<form`/`action.approve` | 通过 / L0 |
| 锁定/未装配失败关闭 | 锁定页 + `precondition_failed` | 锁定页无候选/diff | 通过 / L0 |

### 12.30 LATER-01 切片 4：改进工作区持久化（2026-11-16）

实现文件：

- `contracts/improvement.ts`：`improvementWorkspaceSchema`、候选/工作区上限。
- `ports/domainStore.ts`、`infrastructure/sqlite/domainStore.ts`：`findImprovementWorkspace`/`saveImprovementWorkspace` 与 16 MiB 上限。
- `infrastructure/sqlite/migrations.ts`、`contracts/common.ts`：schema v31。
- `application/improvementCandidateService.ts`：构造加载/校验；登记与证据 copy-on-write + 单事务保存。
- 测试：迁移/回退用例更新到 v31；`improvementCandidateService.test.ts` 增加重启加载与请求漂移（6 项）。

行为边界：只持久化合成请求、候选声明与宿主声明证据；加载时重新校验，请求漂移 `precondition_failed`、损坏/重复 `internal_error`；保存成功后才替换内存；工作区 16 MiB、候选 64。重启保留候选/证据/`ready_for_review` 与审查包；不批准、不激活、不执行测试。真实隔离评估、审批/激活/回退、手机查看与清理策略未开始。

验证结果（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：迁移/回退与改进用例 6 文件/45 项；`npm run typecheck`、`npm run build` 通过；`npm test` 151 文件/1430 通过+1 跳过（1431）；schema 31。

| 本轮规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 重启保留候选/证据 | schema v31 工作区表 | 关闭重开后列表/审查包一致 | 通过 / L0 |
| 请求不可漂移 | 加载时深比较 | 改 goal 后 `precondition_failed` | 通过 / L0 |
| 持久化失败不留半更新 | copy-on-write + 单事务 | 保存成功后才替换内存 | 通过 / L0 |
| 容量有界 | 16 MiB / 64 候选 | 超限失败关闭 | 通过 / L0 |

### 12.31 LATER-01 切片 5：本地拒绝决定（2026-11-16）

实现文件：

- `contracts/improvement.ts`：决定输入/记录/视图、固定原因、列表 `decision_status`/`rejected` 计数、工作区可选 `decisions`。
- `application/improvementCandidateService.ts`：`rejectCandidate`、加载/保存决定、详情/列表状态。
- `application/workbenchPage.ts`：Decision 分区。
- `entries/later01ImprovementDemo.ts`：演示拒绝决定。
- 测试：`improvementCandidateService.test.ts` 7 项、`workbenchImprovement.test.ts` 3 项。

行为边界：只拒绝已通过评估的候选，绑定摘要与证据；同一候选只能拒绝一次；未评估/漂移/重复 `precondition_failed`。只写负向决定，不批准/激活/执行/删除工件；要求本机 actor，手机端暂无决定入口。旧 v31 记录缺 `decisions` 按空加载，schema 仍 **31**。批准/激活、真实隔离评估与手机决定未开始。

验证结果（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：定向 3 文件/13 项；`npm run typecheck`、`npm run build` 通过；`npm test` 151 文件/1431 通过+1 跳过（1432）；演示 `decision: outcome=rejected reason=manual_reject ... real_execution=not_run`、`view: ready=0 rejected=1`。

| 本轮规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 只拒绝已评估候选 | 要求证据存在 | 未评估拒绝 `precondition_failed` | 通过 / L0 |
| 绑定当前工件 | 摘要 + 证据 id | 漂移/重复拒绝 | 通过 / L0 |
| 决定持久化 | 工作区 decisions | 重启后仍为 rejected | 通过 / L0 |
| 不批准/激活 | 仅负向决定 | 无审批/激活；`execution=not_run` | 通过 / L0 |

### 12.32 LATER-01 切片 6：手机只读候选查看（2026-11-16）

实现文件：

- `application/improvementCandidateService.ts`：`listForDevice`/`reviewForDevice`（仅 `paired_device` actor）。
- `application/mobileHttpHandler.ts`：`GET /mobile/improvement`、`/{candidate_id}`、`/{candidate_id}/page`；会话 + 设备 active 复查。
- `application/mobilePage.ts`：手机候选页，转义 diff，无表单/脚本。
- `application/services.ts`：`createMobileHttpHandler` 透传候选服务。
- 测试：`test/application/mobileImprovementHttp.test.ts` 3 项。

行为边界：列表只含摘要与状态，不含 diff/路径；详情与页面可展示完整 synthetic diff；页面无批准、决定或激活入口。无会话 401、非法路径 404、未知候选或未装配 `precondition_failed`。手机决定/批准、真实隔离评估与激活未开始。无表/迁移，schema 仍 **31**。

验证结果（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：定向 1 文件/3 项；`npm run typecheck`、`npm run build` 通过；`npm test` 152 文件/1434 通过+1 跳过（1435）。

| 本轮规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 手机只读查看 | 三个 GET 路由 + 设备 actor | 列表/详情/页面通过 | 通过 / L0 |
| 列表不泄露 diff | 仅摘要 | 列表 JSON 无 diff/路径 | 通过 / L0 |
| 详情/页可审查 diff | 转义 `<pre>` | 页面含 diff canary | 通过 / L0 |
| 无写入口 | 无表单/批准/决定/激活 | 断言无 `<form`/`action.approve` | 通过 / L0 |

### 12.33 LATER-01 切片 7：手机拒绝候选 JSON 入口（2026-11-16）

实现文件：

- `application/improvementCandidateService.ts`：`rejectForDevice` 与共享拒绝规则。
- `application/mobileHttpHandler.ts`：`POST /mobile/improvement/{candidate_id}/reject`，URL id 覆盖 body。
- `application/services.ts`：手机工厂透传。
- 测试：`test/application/mobileImprovementHttp.test.ts` 增至 4 项。

行为边界：要求已配对会话、设备 active、同源 Origin 与 `x-pi-csrf`；body 含摘要与固定原因，URL id 覆盖 body。只写负向决定，不批准/激活/执行/删除；未知/漂移/未评估/重复 `precondition_failed`，无会话 401、非法路径 404、缺 CSRF 403。页面含“退回候选”按钮，由同源脚本提交固定 `manual_reject`；无批准/激活按钮。手机批准/激活未开始。无表/迁移，schema 仍 **31**。

验证结果（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：定向 1 文件/4 项；`npm run typecheck`、`npm run build` 通过；`npm test` 152 文件/1435 通过+1 跳过（1436）。

| 本轮规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 手机退回候选 | POST 路由 + 设备 actor | 会话内返回 rejected | 通过 / API |
| CSRF/同源 | 复用手机边界 | 缺 CSRF/跨域 403 | 通过 / L0 |
| 摘要/证据绑定 | 共享拒绝规则 | 漂移/未评估/重复 409 | 通过 / L0 |
| 不批准/激活 | 仅负向决定 | 页面仅有退回按钮，无批准/激活 | 通过 / L0 |

### 12.34 LATER-01 切片 8：手机候选列表页（2026-11-16）

实现文件：

- `application/mobilePage.ts`：`renderMobileImprovementListPage`，只显示候选 id/revision/评估与决定状态、计数与通道/出口。
- `application/mobileHttpHandler.ts`：`GET /mobile/improvement/page`，在详情路由前匹配。
- 测试：`test/application/mobileImprovementHttp.test.ts` 扩展列表页断言。

行为边界：列表页只读，不含 diff、路径、批准或退回按钮，无表单/脚本；详情页承载退回按钮。要求会话与设备 active，未装配 `precondition_failed`，无会话 401。手机批准/激活、真实隔离评估与 UI 端到端验收未开始。无表/迁移，schema 仍 **31**。

验证结果（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：定向 1 文件/4 项；`npm run typecheck`、`npm run build` 通过；`npm test` 152 文件/1435 通过+1 跳过（1436）。

| 本轮规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 手机可导航候选 | 列表页 + 详情链接 | 页面含候选 id 与详情链接 | 通过 / L0 |
| 不泄露 diff/路径 | 只显示摘要 | 列表页不含 diff/路径 | 通过 / L0 |
| 会话与设备 | 复用会话/设备复查 | 无会话 401 | 通过 / L0 |
| 无写入口 | 页面无表单/按钮 | 断言无 `<form` | 通过 / L0 |

### 12.35 LATER-01 切片 9：改进候选重做关联（2026-11-16）

实现文件：

- `contracts/improvement.ts`：候选可选 `supersedes_candidate_id`，摘要/详情/列表视图暴露引用。
- `domain/improvement.ts`：自引用 `request_mismatch`。
- `domain/improvementEvaluation.ts`：工件摘要绑定该字段。
- `application/improvementCandidateService.ts`：要求旧候选存在、已拒绝且尚无重做版本。
- `application/workbenchPage.ts`、`application/mobilePage.ts`：显示“重做自 …”。
- 测试：`test/application/improvementCandidateService.test.ts` 增至 8 项。

行为边界：只关联不修改，旧候选保持 `rejected` 且证据不继承；同一旧候选只允许一个重做版本；未拒绝/不存在 `precondition_failed`，自引用 `request_mismatch`。新候选独立校验与评估。审批/激活、真实隔离评估与手机端重做入口未开始。无表/迁移，schema 仍 **31**。

验证结果（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：定向 5 文件/23 项；`npm run typecheck`、`npm run build` 通过；`npm test` 152 文件/1436 通过+1 跳过（1437）。

| 本轮规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 拒绝后可关联重做 | `supersedes_candidate_id` | 重做接受并显示引用 | 通过 / L0 |
| 不修改旧工件 | 只读引用 | 旧候选仍 `rejected` | 通过 / L0 |
| 只能关联已拒绝 | 登记期校验 | 未拒绝/不存在拒绝 | 通过 / L0 |
| 一份旧候选一次重做 | 唯一性检查 | 第二个重做拒绝 | 通过 / L0 |

### 12.36 LATER-02 切片 1：隔离边界证据登记（2026-11-17）

实现文件：

- `contracts/improvementIsolation.ts`：四类边界、证据等级、载体、拒绝项与严格证据 schema。
- `domain/improvementIsolation.ts`：工件摘要绑定与固定顺序校验。
- `application/improvementCandidateService.ts`：`recordIsolation`、加载/保存、`isolation_status` 与审查包 `isolation`。
- `application/workbenchPage.ts`、`application/mobilePage.ts`：Isolation 分区。
- `entries/later01ImprovementDemo.ts`：演示隔离证据。
- 测试：`test/domain/improvementIsolation.test.ts` 5 项、`test/application/improvementIsolation.test.ts` 3 项。

行为边界：四类边界必须齐全且每类 `verified_isolated`；网络需 `connect`、凭据需 `read`、文件系统需 `read`/`write`、进程需 `spawn` 的实际拒绝项。载体名称只作描述，`name_is_proof` 恒为 false；`worker`/`vm` 名称不能替代等级证据。每候选一份，重复 `precondition_failed`；候选/工件摘要漂移拒绝。不执行测试、不启动进程或虚拟机、不探测网络，也不批准/激活。工作区 `isolation` 可选默认空，schema 仍 **31**；真实隔离执行与手机端登记未开始。

验证结果（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：定向 2 文件/8 项；`npm run typecheck`、`npm run build` 通过；`npm test` 154 文件/1444 通过+1 跳过（1445）；演示 `isolation: outcome=verified kind=container ... name_is_proof=false execution=not_run`。

| 本轮规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 名称不等于隔离 | `name_is_proof=false` | worker/vm 名称不能绕过等级 | 通过 / L0 |
| 四类边界齐全 | 枚举 + 去重/缺项 | 缺项/重复拒绝 | 通过 / L0 |
| 必须实测拒绝项 | 按区域检查 | 缺拒绝项 `denial_missing` | 通过 / L0 |
| 绑定当前工件 | 摘要 + 工件摘要 | 漂移拒绝 | 通过 / L0 |
| 一份证据可持久化 | 每候选一份 + 工作区 | 重复拒绝；重启保留 | 通过 / L0 |

### 12.37 LATER-02 切片 2：审查就绪门（2026-11-17）

实现文件：

- `domain/improvementReview.ts`：固定顺序阻断项与就绪判定。
- `contracts/improvement.ts`：`review_ready`/`review_blockers`/`review` 与列表 `review_ready` 计数。
- `application/improvementCandidateService.ts`：摘要与审查包接入。
- `application/workbenchPage.ts`、`application/mobilePage.ts`：Review 分区。
- 测试：`test/domain/improvementReview.test.ts` 3 项。

行为边界：评估通过、隔离已记录且未被拒绝才就绪；阻断顺序 `not_evaluated`→`isolation_not_recorded`→`rejected`，固定 `grants="none"`。就绪只表示可人工审查，不批准、不激活、不执行；只读汇总，无外部效果。无表/迁移，schema 仍 **31**；批准/激活、真实隔离执行与手机端登记未开始。

验证结果（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：定向 5 文件/21 项；`npm run typecheck`、`npm run build` 通过；`npm test` 154 文件/1447 通过+1 跳过（1448）。

| 本轮规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 统一审查资格 | 纯规则门 | 阻断组合断言 | 通过 / L0 |
| 顺序固定 | 数组顺序 | 缺项组合 | 通过 / L0 |
| 就绪不等于授权 | `grants="none"` | 固定值断言 | 通过 / L0 |
| 已拒绝不可审查 | `rejected` 阻断 | 证据齐全仍不就绪 | 通过 / L0 |
| 私密标题最小化 | 仅设备通道返回，页面按需读取 | 日志/页面 canary 断言 | 通过 / L0 |
| 范围收敛 | 无表/迁移，schema 仍 27 | 迁移测试未改 | 通过 / L0 |

### 12.38 LATER-03 切片 1：A 级扩展槽位激活与崩溃窗口结算（2026-11-17）

实现文件：

- `contracts/extensionActivation.ts`：槽位目标、激活意图、激活记录、槽位状态与只读视图。
- `domain/extensionActivation.ts`：固定顺序计划与崩溃窗口结算纯规则。
- `application/extensionActivationService.ts`：同事务意图 + CAS 切换、按快照结算、只读列表。
- `ports/domainStore.ts`、`infrastructure/sqlite/domainStore.ts`、`migrations.ts`：v32 `extension_slots` 与 CAS 保存。
- `application/workbenchService.ts`、`workbenchPage.ts`：可选台账、只读列表与页面。
- `entries/later03ExtensionActivationDemo.ts`、`package.json` `later:extension`。
- 测试：`test/domain/extensionActivation.test.ts` 10 项、`test/application/extensionActivation.test.ts` 6 项、`test/application/workbenchExtensionActivation.test.ts` 2 项。

行为边界：首版只开放 A 级，B/C 级按 `level_not_allowed` 拒绝并保留人工审查；目标 generation 恒为旧值 +1，不接受客户端指定。激活在同一事务内落 intent 并按 generation CAS 切换快照，只授予 `switch_snapshot`；结算只读持久快照，实例 `loaded_ready` 才补写 `active`，`absent` 保持 `switched`，`unknown`/`loaded_other` 转 `manual_review`，其他 generation 记 `superseded` 不回写，已结算记录 `already_settled`。不安装工件、不启动或重启实例、不执行扩展、不迁移数据，也不接触真实批准。工作台页面只读，无表单/脚本，不显示批准摘要；未装配返回固定空视图。schema 由 **31** 升至 **32**；真实激活、实例启动与手机端入口未开始。

验证结果（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：定向 3 文件/18 项与迁移 5 文件/39 项通过；`npm run typecheck`、`npm run build` 通过；`npm test` 158 文件/1465 通过+1 跳过（1466）。

| 本轮规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 仅 A 级 | 允许等级集合 | B/C 意图拒绝 | 通过 / L0 |
| 目标版本不可自报 | 规则派生 +1 | 计划与 CAS 断言 | 通过 / L0 |
| 先意图后切换 | 同事务 intent + CAS | 冲突与重复意图断言 | 通过 / L0 |
| 快照为权威 | 结算只读快照 | 三分支结算断言 | 通过 / L0 |
| 实例未确认不标 active | 实例报告分支 | `absent` 保持 `switched` | 通过 / L0 |
| 无安装/启动/执行 | 无相关端口 | 演示 effects 全 0 | 通过 / L0 |

<a id="later-03-slot-write-failure-offline"></a>

### 12.38a LATER-03 A 级扩展槽位写入失败与重启恢复（2026-11-19，L0）

在临时 SQLite 中先将合成 A 级槽位设为第 1 代，再为新版候选签发一次性审查批准。沿用批准台账持久化消费，在随后独立的槽位事务中写入新版与切换意图，然后在提交前注入故障，触发 SQLite 回滚。

| 规则 | 验证 | 结果 |
|---|---|---|
| 快照与切换意图同事务提交 | 事务内确认已写入第 2 代及意图，再注入提交前故障 | 槽位原始记录保持一致，第 2 代快照与意图一并回滚 |
| 重开库以已提交快照为准 | 关闭并重开同一临时库，重建批准和激活服务，再登记一个合成任务 | 第 1 代仍为 `active`，无第 2 代待结算意图，新任务绑定第 1 代 |
| 已消费的批准无法重放 | 在批准原期限内用同一批准和意图重试，再推进时钟到期并重新签发批准 | 重试以 `approval_unverified` 拒绝，槽位不变；重新签发后，用新意图才可切换至第 2 代 |

在隔离测试家目录中运行，相关回归 8 个测试文件共 126 项通过，其中新增 1 项故障恢复演练。

```powershell
node .\node_modules\vitest\vitest.mjs run --no-cache `
  test/application/improvementApproval.test.ts test/application/improvementCandidateService.test.ts `
  test/application/extensionActivation.test.ts test/application/extensionAcceptance.test.ts `
  test/application/workbenchExtensionActivation.test.ts test/application/mobileExtensionHttp.test.ts `
  test/domain/extensionActivation.test.ts test/domain/improvementReview.test.ts
npm run typecheck
npm run build
```

本批只补测试和验收记录，回退无需数据迁移。实例就绪及任务绑定均使用合成声明，真实扩展装载、执行和隔离留到统一验收。

### 12.39 LATER-03 切片 2：A 级扩展精确回退（2026-11-17）

实现文件：

- `contracts/extensionActivation.ts`：可选回退登记（五项同进同退）、`extensionRollbackIntentSchema`、固定拒绝原因与回退结果。
- `domain/extensionActivation.ts`：`planExtensionRollback` 固定顺序与目标 generation 派生。
- `application/extensionActivationService.ts`：`rollback` 同事务落记录并按 generation CAS 切换快照。
- `entries/later03ExtensionActivationDemo.ts`：演示回退与回退冲突。
- 测试：`test/domain/extensionActivation.test.ts` 14 项、`test/application/extensionActivation.test.ts` 9 项、`test/application/workbenchExtensionActivation.test.ts` 2 项。

行为边界：只切回宿主重新登记的旧工件，未登记 `rollback_not_registered`；`rollback_permissions_compatible` 与 `rollback_dependencies_valid` 必须显式为 `true`，缺省或 false 分别 `permissions_incompatible`/`dependencies_invalid`，不自动恢复已撤销权限；当前工件摘要不符 `current_artifact_mismatch`，避免回退错版本；仍按 generation CAS，冲突 `revision_conflict`；只改版本选择，不反向迁移数据、不撤回远端效果、不重启实例、不执行扩展。工作台视图仍只读，不提供回退入口。无表/迁移，schema 仍 **32**；真实工件安装、实例启动、权限恢复与手机端回退未开始。

验证结果（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：定向 3 文件/25 项通过；`npm run typecheck`、`npm run build` 通过；`npm test` 158 文件/1472 通过+1 跳过（1473）。

| 本轮规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 只回退已登记旧工件 | 可选回退登记 | 未登记拒绝 | 通过 / L0 |
| 不恢复旧权限 | 显式兼容标志 | 缺省/false 拒绝 | 通过 / L0 |
| 依赖失效保持禁用 | 显式有效标志 | false 拒绝 | 通过 / L0 |
| 当前工件一致 | 摘要比较 | 不符拒绝 | 通过 / L0 |
| 仍按 CAS | 同事务切换 | 冲突与重复意图断言 | 通过 / L0 |
| 只改版本选择 | 无安装/进程/迁移 | 演示 `permissions_restored=0` | 通过 / L0 |

<a id="later-03-rollback-unsettled-reopen"></a>

### 12.39a LATER-03 精确回退提交后、就绪前的重启恢复（2026-11-19，L0）

在临时 SQLite 库中将合成任务固定到第 1 代，再提交精确回退，将已登记的旧工件选为第 2 代。提交后、实例就绪结算前重开库。用合成实例状态核对恢复方向、结算和任务版本绑定。

| 规则 | 验证 | 结果 |
|---|---|---|
| 已提交的回退继续结算原意图 | 重开库后查看恢复状态，再尝试登记另一条回退和固定新任务 | 仍为 `switched`，原回退意图等待实例就绪。重复回退与新任务均被拒绝，槽位持久记录无变化 |
| 目标版本就绪后结算一次 | 先报告实例缺失，再报告目标实例就绪，随后重复报告就绪 | 实例缺失时保持待结算，新任务仍被拒绝。就绪后第 2 代成为 `active`，重复结算被拒绝，generation 未再次推进 |
| 在途任务保留原版本，新任务使用当前已就绪版本 | 就绪后固定新任务，再重开同一数据库核对两条任务 | 原任务仍绑定第 1 代工件，新任务绑定第 2 代回退工件，两条记录均可只读查询 |

扩展既有回退用例。隔离测试家目录下，槽位定向 44 项通过，相关回归 8 个测试文件共 126 项通过。

```powershell
node .\node_modules\vitest\vitest.mjs run --no-cache `
  test/application/extensionActivation.test.ts test/application/improvementApproval.test.ts `
  test/application/improvementCandidateService.test.ts test/application/extensionAcceptance.test.ts `
  test/application/workbenchExtensionActivation.test.ts test/application/mobileExtensionHttp.test.ts `
  test/domain/extensionActivation.test.ts test/domain/improvementReview.test.ts
npm run typecheck
npm run build
```

本批只补测试和验收记录，回退无需数据迁移。真实实例身份、装载和旧任务的运行时核对留到统一验收。

<a id="later-03-rollback-instance-mismatch"></a>

### 12.39b LATER-03 精确回退实例版本不符后的人工核对（2026-11-19，L0）

在临时 SQLite 中将合成任务固定到第 1 代，再提交精确回退，将已登记的旧工件选为第 2 代。重新打开数据库后注入 `loaded_other`，模拟宿主报告实例装载了不同版本。再次重开库核对结算结果和任务绑定。

| 规则 | 验证 | 结果 |
|---|---|---|
| 实例版本不符转人工核对 | 在已提交的回退上报告 `loaded_other`，重开库后查询槽位和恢复状态 | 保留第 2 代选择与原回退意图，状态为 `manual_review`，原因是 `instance_version_unknown` |
| 等待人工核对时停止接单 | 尝试固定新任务，再对同一意图补报 `loaded_ready` | 分别返回 `not_active` 和 `already_settled`，槽位持久记录无变化 |
| 原在途任务保留固定版本 | 重开库后读取任务清单 | 仍只有原任务，绑定第 1 代工件及原摘要，只读查询不授予执行权限 |

在隔离测试家目录下，槽位定向 45 项通过，相关回归 8 个测试文件共 127 项通过。

```powershell
node .\node_modules\vitest\vitest.mjs run --no-cache `
  test/application/extensionActivation.test.ts test/application/improvementApproval.test.ts `
  test/application/improvementCandidateService.test.ts test/application/extensionAcceptance.test.ts `
  test/application/workbenchExtensionActivation.test.ts test/application/mobileExtensionHttp.test.ts `
  test/domain/extensionActivation.test.ts test/domain/improvementReview.test.ts
npm run typecheck
npm run build
```

本批只补测试和验收记录，回退无需数据迁移。实例报告和任务均为合成数据，真实实例身份、装载和在途任务核对留到统一验收。

<a id="later-03-concurrent-switch-and-approval"></a>

### 12.39c LATER-03 槽位意图与审查批准的并发写入（2026-11-19，L0）

激活和回退先从持久记录检查意图标识，再在槽位写入事务中复核。改进工作区保存时比对实例加载或最后提交的记录，批准核验在同一读事务检查工作区和 nonce。遇到 `revision_conflict` 需要重新加载工作区。

| 规则 | 验证 | 结果 |
|---|---|---|
| 整个扩展台账内意图标识唯一 | 两个服务实例在不同槽位使用同一标识，并在预检与提交之间插入另一笔切换 | 第二笔返回 `precondition_failed`。重开库后只加载和结算一个意图，另一槽位仍为第 0 代 |
| 审查批准只消费一次 | 两个实例读取同一批准，第一个实例消费后，由旧实例核验和消费 | 核验返回 false，重复消费返回 `revision_conflict` |
| 工作区写入保留其他实例已提交的事实 | 旧实例尝试停止请求，随后重开库读取决定并停止请求 | 旧实例写入冲突，重开后消费时间保留，使用最新记录可以停止请求 |

修复前，上述两个定向用例均复现失败。修复后，在隔离测试家目录下，相关回归 12 个测试文件共 145 项通过。全量回归 195 个测试文件，1815 项通过、1 项跳过。类型检查和构建均通过。

```powershell
node .\node_modules\vitest\vitest.mjs run --no-cache `
  test/application/extensionActivation.test.ts test/application/improvementApproval.test.ts `
  test/application/improvementCandidateService.test.ts test/application/extensionAcceptance.test.ts `
  test/application/workbenchExtensionActivation.test.ts test/application/mobileExtensionHttp.test.ts `
  test/domain/extensionActivation.test.ts test/domain/improvementReview.test.ts `
  test/application/improvementEvaluation.test.ts test/application/improvementIsolation.test.ts `
  test/application/workbenchImprovement.test.ts test/application/mobileImprovementHttp.test.ts --reporter=dot
node .\node_modules\vitest\vitest.mjs run --no-cache --reporter=dot
npm run typecheck
npm run build
```

槽位提交前若已消费审查批准，后续冲突仍会保留消费记录。再次切换需要重新审批。复用现有持久记录和事务，回退无需数据迁移。测试仅使用临时合成库和测试实例。真实工件装载、真实运行实例与 OS 隔离未测。

### 12.40 LATER-03 切片 3：未决意图串行化（2026-11-17）

实现文件：

- `contracts/extensionActivation.ts`：激活与回退拒绝原因新增 `pending_intent`。
- `application/extensionActivationService.ts`：`activate`/`rollback` 在规则校验前检查未结算意图，命中零写入返回 `pending_intent`。
- `entries/later03ExtensionActivationDemo.ts`：演示未结算阻塞与结算后再回退。
- 测试：`test/application/extensionActivation.test.ts` 10 项。

行为边界：对应 §10.1“恢复时先停止该槽位的新接单”。存在 `intent_recorded`/`switched` 意图时激活与回退都返回 `pending_intent` 且不写快照；已结算阶段不阻塞下一次切换。顺序为重复意图标识 `precondition_failed` → 历史容量 `capacity_exceeded` → `pending_intent` → 规则校验。不停止真实实例、不核对在途请求、不改变外部效果；工作台视图仍只读。无表/迁移，schema 仍 **32**；真实实例停止与在途核对、手机端入口未开始。

验证结果（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：定向 3 文件/26 项通过；`npm run typecheck`、`npm run build` 通过；`npm test` 158 文件/1473 通过+1 跳过（1474）。

| 本轮规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 未结算不重叠切换 | 服务前置检查 | 激活/回退均拒绝 | 通过 / L0 |
| 零写入 | 拒绝在持久化前 | 快照不变 | 通过 / L0 |
| 已结算不阻塞 | 待结算集合 | 结算后再切换成功 | 通过 / L0 |
| 顺序固定 | 前置检查顺序 | 逐项断言 | 通过 / L0 |
| 不停止真实实例 | 无进程端口 | 演示 effects 全 0 | 通过 / L0 |

### 12.41 LATER-03 切片 4：崩溃后的只读恢复核对（2026-11-17）

实现文件：

- `contracts/extensionActivation.ts`：`EXTENSION_RECOVERY_ACTIONS`、`ExtensionRecoveryFinding`、`ExtensionRecoveryView`。
- `domain/extensionActivation.ts`：`assessExtensionRecovery` 只读纯规则。
- `application/extensionActivationService.ts`：`recovery` 按 slot_id 排序汇总。
- `application/workbenchService.ts`、`workbenchPage.ts`：`getExtensionRecovery`/`getExtensionRecoveryPage` 与只读页。
- `entries/later03ExtensionActivationDemo.ts`：`recovery` 行。
- 测试：`test/domain/extensionActivation.test.ts` 18 项、`test/application/extensionActivation.test.ts` 13 项、`test/application/workbenchExtensionActivation.test.ts` 4 项。

行为边界：对应 §10.1“先停新接单，再核对持久快照、工件与实际实例版本”。核对只读快照与最近未结算意图：无未结算 `no_action`（有 active 记 `settled`）、旧 generation `stop_new_work`、目标 generation 且工件一致 `resume_waiting_settlement`、其他 generation 或工件缺失/漂移 `manual_review`；固定 `grants="none"`。不停止实例、不重试、不重放批准、不重写快照，实例装载仍由宿主报告后走 `settle`。工作台未装配返回空视图，锁定页不含结论，页面无表单/脚本。无表/迁移，schema 仍 **32**；真实实例停止、在途请求核对与手机端入口未开始。

验证结果（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：定向 3 文件/35 项通过；`npm run typecheck`、`npm run build` 通过；`npm test` 158 文件/1482 通过+1 跳过（1483）。

| 本轮规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 只读处置建议 | 固定 action 枚举 | 分支断言 | 通过 / L0 |
| 快照为权威 | generation + 工件摘要 | 三分支断言 | 通过 / L0 |
| 不猜测恢复 | 缺失/漂移转人工 | 两条拒绝原因 | 通过 / L0 |
| 不停止或重试 | 无进程/网络端口 | 页面与演示断言 | 通过 / L0 |
| 重启后可核对 | 持久状态重建 | `reopen()` 后一致 | 通过 / L0 |

### 12.42 LATER-03 切片 5：手机端扩展槽位与恢复核对只读入口（2026-11-17）

实现文件：

- `application/extensionActivationService.ts`：`listForDevice`/`recoveryForDevice` 只接受 `paired_device`。
- `application/mobileHttpHandler.ts`：`GET /mobile/extension`、`/page`、`/recovery`、`/recovery/page`。
- `application/mobilePage.ts`：槽位页与恢复核对页。
- `application/services.ts`：`createMobileHttpHandler` 可选 `extensionActivations`。
- 测试：`test/application/mobileExtensionHttp.test.ts` 2 项。

行为边界：四个路由均要求已配对会话并复查设备 active，按会话 `device_id` 构造 actor；只读展示槽位、generation、工件标识、阶段与恢复建议，不显示批准摘要，无表单/脚本，不提供激活、结算、回退、停止或重试入口。无会话 401、未装配 409。不读文件、不启动实例、不改快照、无外部效果。无表/迁移，schema 仍 **32**；手机端写入口与真机 UI 验收未开始。

验证结果（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：定向 4 文件/37 项通过；`npm run typecheck`、`npm run build` 通过；`npm test` 159 文件/1484 通过+1 跳过（1485）。

| 本轮规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 手机只读 | 四个 GET 路由 | 列表/页面/恢复断言 | 通过 / L0 |
| actor 由会话派生 | `paired_device` | 本机 actor 被拒 | 通过 / L0 |
| 不泄露批准摘要 | 视图不含摘要 | 响应体断言 | 通过 / L0 |
| 无写入口 | 无表单/脚本 | 断言无 `<form` | 通过 / L0 |
| 未装配失败关闭 | 409 | 独立 handler | 通过 / L0 |

### 12.43 LATER-03 切片 6：在途任务版本固定（2026-11-17）

实现文件：

- `contracts/extensionActivation.ts`：`extensionTaskPinSchema`、固定/释放输入与结果、槽位状态 `tasks`、列表 `pinned_tasks`。
- `domain/extensionActivation.ts`：`planExtensionTaskPin` 纯规则。
- `application/extensionActivationService.ts`：`pinTask`/`releaseTask`。
- `application/workbenchPage.ts`、`mobilePage.ts`：在途任务计数。
- `entries/later03ExtensionActivationDemo.ts`：`pin-task`/`release-task`。
- 测试：`test/domain/extensionActivation.test.ts` 20 项、`test/application/extensionActivation.test.ts` 16 项。

行为边界：对应 §10“只有新任务使用新快照；在途任务固定旧版本，任何旧批准不转移给新版本”。固定只把新任务绑定到当前快照 generation 与工件；未启用 `not_active`、重复未释放任务 `duplicate_task`、B/C 级 `level_not_allowed`、超 64 条 `capacity_exceeded`。固定与释放都不推进 generation，也不改写快照；释放只标记 `released_at`，不核对任务结果。槽位 `tasks` 可选默认空，旧记录按空加载，加载期校验 `generation ≤ 快照 generation` 与 `task_id` 唯一。无表/迁移，schema 仍 **32**；真实任务执行、在途请求核对与权限恢复未开始。

验证结果（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：定向 4 文件/42 项通过；`npm run typecheck`、`npm run build` 通过；`npm test` 159 文件/1489 通过+1 跳过（1490）。

| 本轮规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 新任务用新快照 | 绑定 generation | 切换前后断言 | 通过 / L0 |
| 在途任务固定旧版本 | 不改写固定记录 | 旧任务 generation 不变 | 通过 / L0 |
| 不推进 generation | 只改 tasks | 快照断言 | 通过 / L0 |
| 重复/未启用拒绝 | 固定原因枚举 | 两项断言 | 通过 / L0 |
| 可持久化 | 随槽位状态保存 | `reopen()` 后释放成功 | 通过 / L0 |

### 12.44 LATER-03 切片 7：健康失败只停用新接单（2026-11-17）

实现文件：

- `contracts/extensionActivation.ts`：`EXTENSION_DISABLE_REASONS`、停用/恢复结果、`slot_disabled` 拒绝原因、槽位与列表停用字段。
- `application/extensionActivationService.ts`：`disable`/`resume` 与三处前置拒绝。
- `application/workbenchPage.ts`、`mobilePage.ts`：显示已停用数量与原因。
- `entries/later03ExtensionActivationDemo.ts`：`disable`/`disabled-blocked`/`resume`。
- 测试：`test/application/extensionActivation.test.ts` 19 项。

行为边界：对应 §10“健康失败只停用新接单并提示”。`disable` 只写停用标记，不推进 generation、不改快照、不停止实例、不撤回已固定任务；停用期间 `activate`/`rollback`/`pinTask` 返回 `slot_disabled` 且零写入，`releaseTask` 与只读视图不受影响；`resume` 只清除标记，不重新切换版本、不恢复已撤销权限。未启用 `not_active`、重复停用 `already_disabled`、未停用恢复 `not_disabled`。工作台与手机页显示“已停用”与原因。无表/迁移，schema 仍 **32**；真实健康探测、实例停止与权限恢复未开始。

验证结果（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：定向 4 文件/45 项通过；`npm run typecheck`、`npm run build` 通过；`npm test` 159 文件/1492 通过+1 跳过（1493）。

| 本轮规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 只停新接单 | 标记 + 前置拒绝 | 三入口 `slot_disabled` | 通过 / L0 |
| 不改快照 | 不推进 generation | 快照断言 | 通过 / L0 |
| 不撤回在途任务 | 固定记录不改 | 停用后仍可释放 | 通过 / L0 |
| 恢复不扩权 | 只清除标记 | 版本/权限不变 | 通过 / L0 |
| 可持久化 | 随状态保存 | `reopen()` 后仍阻止 | 通过 / L0 |

### 12.45 LATER-03 切片 8：在途任务只读核对（2026-11-17）

实现文件：

- `contracts/extensionActivation.ts`：处置与原因枚举、`ExtensionPinnedTaskView`、`ExtensionPinnedTaskListView`。
- `domain/extensionActivation.ts`：`auditExtensionTasks` 纯规则。
- `application/extensionActivationService.ts`：`tasks`/`tasksForDevice`。
- `application/workbenchService.ts`、`workbenchPage.ts`：`listExtensionTasks`/`getExtensionTaskPage`。
- `application/mobileHttpHandler.ts`、`mobilePage.ts`：`GET /mobile/extension/tasks`、`/tasks/page`。
- `entries/later03ExtensionActivationDemo.ts`：`task-view`。
- 测试：领域 23 项、应用 22 项、工作台 4 项、手机 2 项。

行为边界：对应 §10“旧在途动作的只读核对保留”“不能因新插件上线删除旧实现”。核对只比较固定记录与当前快照：已释放 `released`、仍为当前版本 `current_version`、旧工件仍登记为可回退目标 `keep_old_version`、其余 `manual_review`；固定 `grants="none"`。不读取任务内容、不调用连接器、不重发、不改固定记录或快照。工作台未装配空视图、锁定页不含任务标识；手机两个 GET 路由要求已配对会话。无表/迁移，schema 仍 **32**；真实任务执行与在途请求核对未开始。

验证结果（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：定向 4 文件/51 项通过；`npm run typecheck`、`npm run build` 通过；`npm test` 159 文件/1498 通过+1 跳过（1499）。

| 本轮规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 旧在途可核对 | 只读视图 | 三分支断言 | 通过 / L0 |
| 不删除旧实现 | `keep_old_version` | 已登记回退断言 | 通过 / L0 |
| 不确定转人工 | `manual_review` | 未登记/漂移断言 | 通过 / L0 |
| 无外部效果 | 无连接器端口 | 页面与 effects 断言 | 通过 / L0 |
| 手机只读 | 两个 GET 路由 | 会话与 `<form` 断言 | 通过 / L0 |

### 12.46 LATER-03 切片 9：扩展保留摘要（2026-11-17）

实现文件：

- `contracts/extensionActivation.ts`：`EXTENSION_RETENTION_POLICIES`、`ExtensionRetentionSlot`、`ExtensionRetentionView`。
- `domain/extensionActivation.ts`：`summarizeExtensionRetention`。
- `application/extensionActivationService.ts`：`retention`/`retentionForDevice`。
- `application/workbenchService.ts`、`workbenchPage.ts`：`getExtensionRetention`/`getExtensionRetentionPage`。
- `entries/later03ExtensionActivationDemo.ts`：`retention`。
- 测试：领域 26 项、应用 25 项。

行为边界：对应 §10“保留最小工件/评估/审批/激活证据及未决记录；候选清理使用独立保留策略，不因试验失败删除”。摘要只按持久记录计数：未结算意图、在途任务或停用标记任一存在即 `must_keep=true`；策略固定 `manual_only`、`auto_deleted=0`，不提供自动清理或删除入口。工作台未装配空视图、锁定页不含槽位、页面无表单/脚本。无表/迁移，schema 仍 **32**；真实清理执行与保留期限配置未开始。

验证结果（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：定向 2 文件/51 项通过；`npm run typecheck`、`npm run build` 通过；`npm test` 159 文件/1504 通过+1 跳过（1505）。

| 本轮规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 保留未决记录 | `must_keep` | 三分支断言 | 通过 / L0 |
| 不因失败删除 | 固定策略 | 视图固定值 | 通过 / L0 |
| 只读 | 无清理入口 | 页面与命令断言 | 通过 / L0 |
| 计数可核对 | 意图/任务/时间 | 逐项断言 | 通过 / L0 |
| 未装配失败关闭 | 空视图 | 锁定页断言 | 通过 / L0 |

### 12.47 LATER-04 切片 1：B 级扩展逐项验收（2026-11-17）

实现文件：

- `contracts/extensionAcceptance.ts`：七类边界、证据等级、严格验收记录与只读视图。
- `domain/extensionAcceptance.ts`：固定顺序校验与就绪视图。
- `application/extensionAcceptanceService.ts`：`record`/`list`/`get`/`listForDevice`。
- `ports/domainStore.ts`、`infrastructure/sqlite/domainStore.ts`、`migrations.ts`：v33 `extension_acceptances`。
- `application/workbenchService.ts`、`workbenchPage.ts`：`listExtensionAcceptances`/`getExtensionAcceptancePage`。
- `application/mobileHttpHandler.ts`、`mobilePage.ts`：`GET /mobile/extension/acceptance`、`/acceptance/page`。
- `entries/later04AcceptanceDemo.ts`、`package.json` `later:acceptance`。
- 测试：领域 8 项、应用 6 项、手机 2 项。

行为边界：对应 §8 等级表与 §10/§11。B 级必须七类边界齐全且全部 `verified`（`declared` 不足），权限逐项显式通过；`private_egress` 固定 `none`；结果固定 `grants="none"`、`execution="not_run"`、`approval_surface="local_only"`，只到“可进入本机启用审查”。C 级 `level_requires_host_review` 保留本机独立审查，A 级 `level_not_applicable`。手机只能只读查看与退回，`listForDevice` 拒绝本机 actor，页面无表单/脚本、不显示证据摘要。不构建、不运行、不启动进程、不探测网络、不读凭据。schema 由 **32** 升至 **33**；真实隔离执行、真实启用与 B 级运行时验收未开始。

验证结果（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：定向 3 文件/16 项与迁移 5 文件/39 项通过；`npm run typecheck`、`npm run build` 通过；`npm test` 162 文件/1520 通过+1 跳过（1521）。

| 本轮规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| B 级逐项验收 | 七类边界 + 权限 | 缺项/重复/不足断言 | 通过 / L0 |
| 无验收不启用 | `grants="none"` | 固定值断言 | 通过 / L0 |
| C 级宿主审查 | `level_requires_host_review` | 记录/视图断言 | 通过 / L0 |
| 禁 private 出口 | 固定 `none` | schema/演示断言 | 通过 / L0 |
| 手机不能自授 | `local_only` + 只读 | 本机 actor 被拒 | 通过 / L0 |
| 可持久化 | v33 表 | 重启后就绪 | 通过 / L0 |

### 12.48 LATER-04 切片 2：C 级人工变更审查（2026-11-17）

实现文件：

- `contracts/extensionChange.ts`：变更类别、严格记录、审查决定与只读视图。
- `domain/extensionChange.ts`：`extensionChangeDigest` 与决定自洽校验。
- `application/extensionChangeService.ts`：`decide`/`list`/`review` 与设备只读。
- `ports/domainStore.ts`、`infrastructure/sqlite/domainStore.ts`、`migrations.ts`：v34 `extension_changes`。
- `application/workbenchService.ts`、`workbenchPage.ts`：列表页与审查包页。
- `application/mobileHttpHandler.ts`、`mobilePage.ts`：`GET /mobile/extension/change`、`/change/page`、`/change/{id}`、`/change/{id}/page`。
- `entries/later04ChangeDemo.ts`、`package.json` `later:change`。
- 测试：领域 4 项、应用 5 项、手机 2 项。

行为边界：对应 §8 等级表与 §11。C 级变更必须重新审查、构建、验证和部署；本切片只登记声明与审查意见，批准固定 `deploy="manual_required"`、`grants="none"`、`execution="not_run"`。决定必须绑定当前变更摘要：漂移 `change_digest_mismatch`，批准带原因 `reason_not_allowed`，拒绝/需补充缺原因 `reason_required`，重复 `already_decided`，未知 `change_not_found`。手机只能预览，`listForDevice`/`reviewForDevice` 拒绝本机 actor，页面无表单/脚本、不显示差异正文。不构建、不部署、不启用、不改权限。schema 由 **33** 升至 **34**；真实宿主变更与部署仍由人工完成。

验证结果（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：定向 3 文件/11 项与迁移 5 文件/39 项通过；`npm run typecheck`、`npm run build` 通过；`npm test` 165 文件/1531 通过+1 跳过（1532）。

| 本轮规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 批准只转人工部署 | 固定 `manual_required` | 决定/视图断言 | 通过 / L0 |
| 决定必须自洽 | 摘要 + 原因规则 | 三类断言 | 通过 / L0 |
| 每变更一次 | 重复拒绝 | `already_decided` | 通过 / L0 |
| 手机不能自授 | 只读 + `local_only` | 本机 actor 被拒 | 通过 / L0 |
| 不含差异正文 | 只存摘要/路径 | 页面断言 | 通过 / L0 |
| 可持久化 | v34 表 | 重启后保留 | 通过 / L0 |

### 12.49 LATER-01 收尾：改进请求的预算状态与停止（2026-11-17）

实现文件：

- `contracts/improvement.ts`：停止原因、停止记录、预算用量输入与 `ImprovementBudgetStatus`；工作区/列表/摘要/审查包新增停止字段。
- `application/improvementCandidateService.ts`：`stopRequest`/`budget` 与两处前置拒绝。
- `application/workbenchPage.ts`、`mobilePage.ts`：显示停止原因。
- `entries/later01ImprovementDemo.ts`：`budget`/`stopped`/`stopped-blocked`。
- 测试：`test/application/improvementCandidateService.test.ts` 12 项。

行为边界：对应 §7.2“达到预算、基线漂移、必要证据缺失或新依赖/权限需求时停止并展示状态，不无限循环”。`stopRequest` 首次写停止事实并返回保留计数，重复 `already_stopped`；停止不删除候选/证据/决定，既有只读审查不变；停止后 `register` 返回 `budget_exhausted`、`recordEvaluation` 抛 `precondition_failed`。`budget` 只比较调用方报告用量：基线不符 `baseline_drift`，否则轮数→token→时长固定顺序；不执行任务、不消耗真实预算。无表/迁移，schema 仍 **34**；真实预算计量、自动停止与后台调度未开始。

验证结果（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：定向 3 文件/19 项通过；`npm run typecheck`、`npm run build` 通过；`npm test` 165 文件/1535 通过+1 跳过（1536）。

| 本轮规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 达到预算即停止 | 只读预算状态 | 四类原因断言 | 通过 / L0 |
| 停止不删除 | 保留计数 | 1/1/1 断言 | 通过 / L0 |
| 停止后不再新增 | 前置拒绝 | 候选/证据断言 | 通过 / L0 |
| 重复停止幂等 | `already_stopped` | 二次调用 | 通过 / L0 |
| 可持久化 | 工作区 `stop` | 重启后仍拒绝 | 通过 / L0 |

### 12.50 LATER-01 收尾：请求与评估清单绑定（2026-11-17）

实现文件：

- `application/improvementCandidateService.ts`：构造期比对请求 `checklist_id` 与注入清单标识。
- `entries/later01ImprovementDemo.ts`、`test/application/improvementCandidateService.test.ts`、`test/domain/improvement.test.ts`：改用默认清单标识。
- 测试：新增 1 项绑定用例，`test/application/improvementCandidateService.test.ts` 共 13 项。

行为边界：对应 §9.1“ImprovementRequest 固定评估/政策版本”。请求声明的 `checklist_id` 与注入清单不一致时构造期返回 `invalid_request`，不登记任何候选；一致时行为不变，默认六类检查与证据校验顺序未改，既有工作区仍按原请求加载。无表/迁移，schema 仍 **34**；不覆盖清单版本升级策略与真实评估执行。

验证结果（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：定向 6 文件/30 项通过；`npm run typecheck`、`npm run build` 通过；`npm test` 165 文件/1536 通过+1 跳过（1537）。

| 本轮规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 请求固定清单 | 构造期比对 | 不符拒绝 | 通过 / L0 |
| 一致时不变 | 保持原路径 | 一致用例 | 通过 / L0 |
| 不改清单内容 | 仅加比对 | 既有用例全绿 | 通过 / L0 |

### 12.51 LATER-03 切片 10：B 级激活的验收门（2026-11-17）

实现文件：

- `domain/extensionActivation.ts`：允许等级集合参数；计划 `level` 反映槽位等级。
- `contracts/extensionActivation.ts`：新增 `acceptance_required` 拒绝原因。
- `application/extensionActivationService.ts`：`ExtensionActivationOptions` 与 B 级验收门。
- 测试：`test/domain/extensionActivation.test.ts` 29 项、`test/application/extensionActivation.test.ts` 29 项。

行为边界：对应 §8“无验收则不能激活”。默认仍只开放 A 级；宿主显式 `allow_level_b` 时必须注入 `acceptanceReady`，否则构造期 `invalid_request`；B 级验收未就绪返回 `acceptance_required` 且零写入；A 级不受验收门影响。无表/迁移，schema 仍 **34**；真实 B 级运行时、隔离执行与验收结果自动对接未开始。

验证结果（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：定向 4 文件/60 项通过；`npm run typecheck`、`npm run build` 通过；`npm test` 165 文件/1543 通过+1 跳过（1544）。

| 本轮规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 无验收不激活 | 验收门 | 未就绪拒绝 | 通过 / L0 |
| 不能绕过 | 构造期校验 | 缺门 `invalid_request` | 通过 / L0 |
| 默认仅 A 级 | 等级集合 | 默认拒绝 | 通过 / L0 |
| A 级不受影响 | 门只作用 B 级 | A 级成功 | 通过 / L0 |
| 零写入 | 拒绝在持久化前 | 快照不变 | 通过 / L0 |

### 12.52 LATER-03 切片 11：验收门绑定工件摘要（2026-11-17）

实现文件：

- `application/extensionActivationService.ts`：`acceptanceReady(slotId, artifactDigest)`。
- `application/extensionAcceptanceService.ts`：`isReadyForArtifact` 只读窄查询。
- 测试：`test/application/extensionActivation.test.ts` 31 项。

行为边界：切片 10 的验收门只按槽位查询，宿主若用另一工件的验收应答即可解锁本次激活；本切片把目标工件摘要传入查询，并给出验收台账侧实现：未登记槽位、等级非 B、工件摘要不符或验收未就绪一律 `false`。查询只读已登记验收，不触发评估、不构建、不运行、不写存储。无表/迁移，schema 仍 **34**；真实 B 级运行时与隔离执行未开始。

验证结果（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：定向 2 文件/37 项通过；`npm run typecheck`、`npm run build` 通过；`npm test` 165 文件/1545 通过+1 跳过（1546）。

| 本轮规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 验收绑定工件 | 查询带摘要 | 另一工件拒绝 | 通过 / L0 |
| 就绪才解锁 | 台账窄查询 | 记录前后对照 | 通过 / L0 |
| 未通过权限不放行 | 复用就绪视图 | 部分验收拒绝 | 通过 / L0 |
| 只读 | 无写路径 | 无副作用断言 | 通过 / L0 |

### 12.53 LATER-01 收尾：候选保留摘要（2026-11-17）

实现文件：

- `contracts/improvement.ts`：保留策略、候选保留状态与只读视图。
- `application/improvementCandidateService.ts`：`retention`/`retentionForDevice`。
- `application/workbenchService.ts`、`workbenchPage.ts`：`getImprovementRetention`/`getImprovementRetentionPage`。
- `entries/later01ImprovementDemo.ts`：`retention`。
- 测试：`test/application/improvementCandidateService.test.ts` 15 项。

行为边界：对应 §10“候选清理使用独立保留策略，不因试验失败删除用户文件或未协调 unknown”。摘要只按已登记状态派生：等待审查与已拒绝 `must_keep=true`，未评估仍只允许人工清理；策略固定 `manual_only`、`auto_deleted=0`；不删除候选/证据/决定，不读文件，页面无表单/脚本、无清理入口；`retentionForDevice` 拒绝本机 actor。无表/迁移，schema 仍 **34**；真实清理执行与保留期限配置未开始。

验证结果（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：定向 3 文件/24 项通过；`npm run typecheck`、`npm run build` 通过；`npm test` 165 文件/1549 通过+1 跳过（1550）。

| 本轮规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 不因失败删除 | 固定策略 | `auto_deleted=0` | 通过 / L0 |
| 未决必须保留 | `must_keep` | 状态对照 | 通过 / L0 |
| 只读 | 无清理入口 | 页面断言 | 通过 / L0 |
| 手机不能清理 | 设备只读 | 本机 actor 被拒 | 通过 / L0 |

### 12.54 LATER-05 切片 1：邮件变体载荷契约（2026-11-17）

实现文件：

- `contracts/emailVariant.ts`：变体种类、收件人/正文来源、严格记录、能力开关与只读视图。
- `domain/emailVariant.ts`：固定顺序校验与登记结果。
- `application/emailVariantService.ts`：`register`/`list`/`get`。
- `entries/later05EmailVariantDemo.ts`、`package.json` `later:email-variant`。
- 测试：领域 7 项、应用 3 项。

行为边界：对应 LATER-05 与 R7 §6。`reply`/`reply_all`/`forward` 各自独立，能力由宿主显式开放、缺省全关，不继承 `email.send`；变体披露范围不得放宽；`reply` 只回发件人、`reply_all` 不得新增第三方、`forward` 必须显式新增第三方；回复不得带附件。登记只返回 `grants="none"`、`execution="not_run"`，不读正文、不查联系人、不连账户、不建计划、不批准、不派发。列表不含正文、真实地址或附件名。无表/迁移，schema 仍 **34**；真实发信、云草稿与批量/定时未开始。

验证结果（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：定向 2 文件/10 项通过；`npm run typecheck`、`npm run build` 通过；`npm test` 167 文件/1559 通过+1 跳过（1560）。

| 本轮规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 能力不继承 | 独立开关 | 默认拒绝 | 通过 / L0 |
| 披露不放宽 | 等级比较 | `visibility_widened` | 通过 / L0 |
| 收件人语义分离 | 按种类校验 | 三类断言 | 通过 / L0 |
| 只登记不执行 | 无派发端口 | effects 全 0 | 通过 / L0 |
| 摘要不含正文 | 只含计数 | 列表断言 | 通过 / L0 |

### 12.55 LATER-05 切片 2：邮件变体的工作台只读入口（2026-11-17）

实现文件：

- `application/workbenchService.ts`：`emailVariants`、`listEmailVariants`/`getEmailVariantPage`、空视图。
- `application/workbenchPage.ts`：`renderEmailVariantPage`。
- `application/services.ts`、`test/support/harness.ts`：装配与测试入口。
- 测试：`test/application/emailVariant.test.ts` 5 项。

行为边界：工作台只读展示已登记变体与三个能力开关，固定 `dispatch_supported=false`、`real_execution="not_run"`；不创建计划、不批准、不派发；页面无表单/脚本，不含正文、真实地址或附件名；未装配返回固定空视图。无表/迁移，schema 仍 **34**；真实发信、云草稿与批量/定时未开始。

验证结果（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：定向 1 文件/5 项通过；`npm run typecheck`、`npm run build` 通过；`npm test` 167 文件/1561 通过+1 跳过（1562）。

| 本轮规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 只读核对 | 页面与视图 | 无表单/脚本断言 | 通过 / L0 |
| 能力可见 | 三个开关 | 开放/关闭断言 | 通过 / L0 |
| 不泄露正文 | 只含计数 | 视图断言 | 通过 / L0 |
| 未装配失败关闭 | 空视图 | 断言 | 通过 / L0 |

### 12.56 LATER-05 切片 3：手机端邮件变体只读入口（2026-11-17）

实现文件：

- `application/emailVariantService.ts`：`listForDevice`/`getForDevice`。
- `application/mobileHttpHandler.ts`：`GET /mobile/email-variant`、`/page`、`/{variant_id}`。
- `application/mobilePage.ts`：`renderMobileEmailVariantPage`。
- `application/services.ts`：`createMobileHttpHandler` 可选 `emailVariants`。
- 测试：`test/application/mobileEmailVariantHttp.test.ts` 2 项。

行为边界：三个路由均要求已配对会话并复查设备 active，按会话 `device_id` 构造 actor；只读展示种类、计数、披露范围与能力开关，固定 `dispatch_supported=false`，不含正文/地址/附件名，无表单或脚本，不提供创建、批准或派发入口；无会话 401、未装配 409。无表/迁移，schema 仍 **34**；云草稿、真实发信、批量与定时未开始。

验证结果（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：定向 2 文件/7 项通过；`npm run typecheck`、`npm run build` 通过；`npm test` 168 文件/1563 通过+1 跳过（1564）。

| 本轮规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 手机只读 | 三个 GET | 列表/页面/单条 | 通过 / L0 |
| actor 由会话派生 | `paired_device` | 本机 actor 被拒 | 通过 / L0 |
| 不泄露正文 | 只含计数 | 响应体断言 | 通过 / L0 |
| 无写入口 | 无表单/脚本 | 断言 | 通过 / L0 |
| 未装配失败关闭 | 409 | 独立 handler | 通过 / L0 |

### 12.57 LATER-05 切片 4：云草稿映射契约（2026-11-17）

实现文件：

- `contracts/cloudDraft.ts`：操作/状态、严格映射、能力开关与只读视图。
- `domain/cloudDraft.ts`：固定顺序校验与内容一致性判定。
- `application/cloudDraftService.ts`：`register`/`list`/`get`/`listForDevice`。
- `entries/later05CloudDraftDemo.ts`、`package.json` `later:cloud-draft`。
- 测试：领域 5 项、应用 4 项。

行为边界：对应 R7 非目标与 LATER-05。远端草稿 create/update/delete 都是外部副作用，本切片只登记映射声明：能力由宿主逐一开启、缺省全关；删除只在 `confirmed` 状态允许登记；远端摘要已声明且不一致即 `remote_drift`，未知不算一致；登记固定 `remote_writes="not_permitted"`、`grants="none"`、`execution="not_run"`。列表不含正文、真实远端 id 或地址，`listForDevice` 拒绝本机 actor。不调用远端 API、不创建/更新/删除、不读正文、不接触凭据。无表/迁移，schema 仍 **34**；真实云草稿接入未开始。

验证结果（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：定向 2 文件/9 项通过；`npm run typecheck`、`npm run build` 通过；`npm test` 170 文件/1572 通过+1 跳过（1573）。

| 本轮规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 远端写不开放 | 固定标记 | 断言 | 通过 / L0 |
| 能力不默认开 | 独立开关 | 默认拒绝 | 通过 / L0 |
| 删除需确认 | 状态门 | 拒绝原因 | 通过 / L0 |
| 漂移可见 | 摘要比较 | drift/unknown | 通过 / L0 |
| 不触碰远端 | 无远端端口 | effects 全 0 | 通过 / L0 |

### 12.58 LATER-05 切片 5：云草稿映射的本机与手机只读入口（2026-11-17）

实现文件：

- `application/workbenchService.ts`：`cloudDrafts`、`listCloudDrafts`/`getCloudDraftPage`、空视图。
- `application/workbenchPage.ts`：`renderCloudDraftPage`。
- `application/mobileHttpHandler.ts`、`mobilePage.ts`：`GET /mobile/cloud-draft`、`/page`、`/{cloud_draft_id}`。
- `application/cloudDraftService.ts`：`getForDevice`。
- `application/services.ts`、`test/support/harness.ts`：装配入口。
- 测试：`test/application/cloudDraft.test.ts` 7 项、`test/application/mobileCloudDraftHttp.test.ts` 2 项。

行为边界：两处入口均只读：不调用远端 API、不创建/更新/删除远端草稿；手机侧要求已配对会话并按 `device_id` 构造 actor，`listForDevice`/`getForDevice` 拒绝本机 actor；页面与视图只含映射摘要与计数，不含正文、真实远端 id 或地址，无表单/脚本；未装配时本机空视图、手机 409。无表/迁移，schema 仍 **34**；真实云草稿接入与远端确认未开始。

验证结果（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：定向 2 文件/9 项通过；`npm run typecheck`、`npm run build` 通过；`npm test` 171 文件/1577 通过+1 跳过（1578）。

| 本轮规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 本机只读 | 页面/视图 | 无表单断言 | 通过 / L0 |
| 手机只读 | 三个 GET | 401/会话断言 | 通过 / L0 |
| 不写远端 | 无远端端口 | 固定标记 | 通过 / L0 |
| 不泄露标识 | 只含摘要 | 响应体断言 | 通过 / L0 |
| 未装配失败关闭 | 空视图/409 | 断言 | 通过 / L0 |

### 12.59 S1 首轮任务切片 1：A 级声明式字段映射（2026-11-17）

实现文件：

- `contracts/declarativeMapping.ts`：字段白名单、三种变换、严格映射与来源记录、拒绝原因与只读视图。
- `domain/declarativeMapping.ts`：固定顺序应用、时间/时区校验、草稿去重摘要。
- `application/declarativeMappingService.ts`：`apply`/`list`/`get`。
- `entries/s1DeclarativeMappingDemo.ts`、`package.json` `s1:declarative`。
- 测试：领域 6 项、应用 4 项。

行为边界：对应 §9.3 第一个首轮任务与 §8 A 级约束。只做白名单字段归一（`identity`/`trim`/`iso_date`），不接受任意键、嵌套结构或模板；`iso_date` 只接受带 `Z`/±HH:MM 的 ISO 8601，缺偏移 `missing_timezone`；含控制字符（含换行）即拒绝，避免注入文本成为结构；草稿去重键绑定映射、来源与三个归一字段。结果固定 `business_writes="none"`、`execution="not_run"`，不创建 Commitment、不调用连接器、不访问网络、不读正文。无表/迁移，schema 仍 **34**；真实轮询账户与连接器调用仍须点名另批。

验证结果（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：定向 2 文件/10 项通过；`npm run typecheck`、`npm run build` 通过；`npm test` 173 文件/1587 通过+1 跳过（1588）。

| 本轮规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 白名单字段 | 枚举 + 严格对象 | 额外键拒绝 | 通过 / L0 |
| 去重 | 草稿摘要 | `duplicate_draft` | 通过 / L0 |
| 缺字段 | 固定顺序 | `missing_source_field` | 通过 / L0 |
| 时区错误 | 偏移校验 | 两种原因 | 通过 / L0 |
| 注入正文 | 控制字符拒绝 | `control_characters` | 通过 / L0 |
| 零业务写 | 无业务端口 | effects 全 0 | 通过 / L0 |

### 12.60 S1 首轮任务切片 2：合成第二课程平台适配器候选（2026-11-17）

实现文件：

- `contracts/courseReadAdapterCandidate.ts`：五类协议方法、十类证据、禁止能力、严格候选与只读视图。
- `domain/courseReadAdapterCandidate.ts`：固定顺序校验与只读摘要。
- `application/courseReadAdapterCandidateService.ts`：`register`/`list`/`get`。
- `entries/s1CourseAdapterDemo.ts`、`package.json` `s1:course-adapter`。
- 测试：领域 5 项、应用 3 项。

行为边界：对应 §9.3 第二个首轮任务。候选只实现 `course.read.v1` 五类只读方法，缺一 `method_missing`；`course.write`/`course.submit`/`course.upload`/`network.any`/`secret.read`/`shell` 一律 `capability_forbidden`；假响应证据需含五种方法结果与五类错误，缺一 `evidence_missing`。登记固定 `runtime="not_registered"`、`grants="none"`、`execution="not_run"`：不生成代码、不构建、不运行、不注册连接器、不发起网络请求；摘要不含 diff 正文或假响应内容。无表/迁移，schema 仍 **34**；真实第二平台接入须先核对官方接口/响应并点名只读范围。

验证结果（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：定向 2 文件/8 项通过；`npm run typecheck`、`npm run build` 通过；演示 `s1:course-adapter` 输出 `runtime=not_registered`、`method_missing`、`capability_forbidden`、`code_generated=0 builds=0 connector_registrations=0 network_calls=0`；全量 175 文件/1595 通过+1 跳过（1596）。

| 本轮规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 只用固定只读协议 | 方法白名单 | 协议外/缺方法 | 通过 / L0 |
| 写能力禁止 | 禁止集合 | 六类能力拒绝 | 通过 / L0 |
| 证据齐全 | 十类证据 | 缺错误证据拒绝 | 通过 / L0 |
| 不在产品运行 | `not_registered` | 视图断言 | 通过 / L0 |
| 不泄露代码 | 只含类别 | 摘要断言 | 通过 / L0 |

### 12.61 S1 首轮任务切片 3：两个首轮候选的本机只读审查页（2026-11-17）

实现文件：

- `application/workbenchService.ts`：`declarativeMappings`/`courseReadCandidates` 与四个只读方法、两个空视图。
- `application/workbenchPage.ts`：`renderDeclarativeMappingPage`、`renderCourseReadCandidatePage`。
- `application/services.ts`、`test/support/harness.ts`：装配与测试入口。
- 测试：`test/application/declarativeMapping.test.ts` 6 项、`test/application/courseReadAdapterCandidate.test.ts` 5 项。

行为边界：对应 §9.3“先只生成 diff 与证据”。两页只读：映射页只显示目标字段、通道、模型出口与草稿/重复/拒绝计数，不含来源正文、字段值或草稿内容；候选页只显示协议、方法/证据数量、缺口与 `runtime=not_registered`，不含 diff 正文或假响应内容。均无表单/脚本，不提供业务写、注册或运行入口；未装配空视图，锁定页不含标识；手机端不开放这两个入口。无表/迁移，schema 仍 **34**；真实第二平台接入与隔离验收未开始。

验证结果（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：定向 2 文件/11 项通过；`npm run typecheck`、`npm run build` 通过；`npm test` 175 文件/1599 通过+1 跳过（1600）。

| 本轮规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 本机审查面 | 两个只读页 | 页面断言 | 通过 / L0 |
| 不泄露内容 | 只含计数/缺口 | 无字段值与摘要 | 通过 / L0 |
| 无写入口 | 无表单/脚本 | 断言 | 通过 / L0 |
| 未装配失败关闭 | 空视图 | 断言 | 通过 / L0 |

### 12.62 S1 切片 4：工作区补丁应用日志与恢复/回退判定（2026-11-17）

实现文件：

- `contracts/workspacePatch.ts`：批次/文件/回退状态、严格批次与观察输入、只读视图。
- `domain/workspacePatch.ts`：`assessWorkspaceRecovery`/`assessWorkspaceRollback`。
- `application/workspacePatchService.ts`：`stageFile`/`recovery`/`rollback`/`list`/`get`。
- `entries/s1WorkspacePatchDemo.ts`、`package.json` `s1:workspace-patch`。
- 测试：领域 5 项、应用 4 项。

行为边界：对应 §6.3。恢复只按日志与调用方报告的观察判定：仍为 before（或新增文件不存在）`not_applied`、等于 after `applied`（含进度未落盘窗口）、第三种内容 `modified` 且必须人工核对，`reapply=not_run`。回退只还原仍为 after 的文件，发现用户修改即保留并整体 `rollback_blocked`，`git_operations=none`。阶段只前进，重复推进 `stage_regression`。不替换文件、不写字节、不操作 git 索引。无表/迁移，schema 仍 **34**；真实应用与回退须点名工作区与批次后另批进行。

验证结果（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：定向 2 文件/9 项通过；`npm run typecheck`、`npm run build` 通过；`npm test` 177 文件/1608 通过+1 跳过（1609）。

| 本轮规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 中断可核对 | 三态判定 | 三种观察 | 通过 / L0 |
| 不重放补丁 | `reapply=not_run` | 固定值 | 通过 / L0 |
| 回退只还原 after | 摘要比较 | restore/keep | 通过 / L0 |
| 不用 git 覆盖 | `git_operations=none` | 固定值 | 通过 / L0 |
| 阶段只前进 | 重复拒绝 | `stage_regression` | 通过 / L0 |

### 12.63 S1 切片 5：工作区补丁应用前预检（2026-11-17）

实现文件：

- `contracts/workspacePatch.ts`：预检输入、固定原因与结论。
- `domain/workspacePatch.ts`：`preflightWorkspacePatch`。
- `application/workspacePatchService.ts`：`preflight`。
- `entries/s1WorkspacePatchDemo.ts`：`preflight`/`preflight-ready`。
- 测试：领域 8 项、应用 5 项。

行为边界：对应 §6.3 第 1–2 点。固定顺序：批次必须 `prepared` → 基线 → 批准 → 策略 → 逐文件当前字节；任一文件当前字节不等于 before（或新增文件已存在）即 `external_edit` 并列出冲突，整批零写入。结论固定 `writes=none`、`grants=none`、`real_execution=not_run`，通过也只表示“可以尝试替换”，不写字节、不改阶段。写锁只能约束合作写者，替换阶段仍须逐文件复核。无表/迁移，schema 仍 **34**；真实替换须点名工作区与批次。

验证结果（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：定向 2 文件/13 项通过；`npm run typecheck`、`npm run build` 通过；`npm test` 177 文件/1612 通过+1 跳过（1613）。

| 本轮规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 冲突整批零写入 | blocked | 四种冲突 | 通过 / L0 |
| 外部编辑可见 | 冲突清单 | 断言 | 通过 / L0 |
| 顺序固定 | 逐项前置 | 分支断言 | 通过 / L0 |
| 不写字节 | `writes=none` | 固定值 | 通过 / L0 |
| 通过不改阶段 | 只读判定 | 仍 `prepared` | 通过 / L0 |

### 12.64 S1 切片 6：工作区补丁应用日志持久化（2026-11-17）

实现文件：

- `infrastructure/sqlite/migrations.ts`：v35 `workspace_patch_batches`。
- `ports/domainStore.ts`、`infrastructure/sqlite/domainStore.ts`：`listWorkspacePatches`/`saveWorkspacePatch`。
- `contracts/common.ts`：schema 35。
- `application/workspacePatchService.ts`：构造期写入缺失批次并以日志为准加载；阶段推进保存后才替换内存；单批次 256 KiB 上限。
- 测试：`test/application/workspacePatch.test.ts` 7 项，5 个迁移/回退用例同步 v35。

行为边界：对应 §6.3“持久记录逐文件阶段”。重启后以持久日志为准，保留逐文件阶段与批次状态，已完成文件仍拒绝回退阶段；记录无效或重复 `internal_error`，超限 `payload_too_large`。只存路径、前后摘要与阶段，不存文件字节或用户内容；仍不替换文件、不操作 git。schema 由 **34** 升至 **35**，旧行不回填；真实替换须点名工作区与批次。

验证结果（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：定向 2 文件/15 项与迁移 5 文件/39 项通过；`npm run typecheck`、`npm run build` 通过；`npm test` 177 文件/1614 通过+1 跳过（1615）。

| 本轮规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 阶段持久化 | v35 表 | 重启保留 | 通过 / L0 |
| 日志权威 | 加载覆盖 | 拒绝回退阶段 | 通过 / L0 |
| 损坏失败关闭 | 结构校验 | `internal_error` | 通过 / L0 |
| 不存正文 | 只含摘要 | 表结构 | 通过 / L0 |
| 迁移可回退 | 用例同步 | 39 项 | 通过 / L0 |

### 12.65 S1 切片 7：工作区补丁日志的本机只读页（2026-11-17）

实现文件：

- `application/workbenchService.ts`：`workspacePatches`、`listWorkspacePatches`/`getWorkspacePatchPage`/`getWorkspacePatchDetailPage`、空视图。
- `application/workbenchPage.ts`：`renderWorkspacePatchPage`、`renderWorkspacePatchDetailPage`。
- `application/services.ts`、`test/support/harness.ts`：装配与 `applyWorkspacePatches`。
- 测试：`test/application/workspacePatch.test.ts` 10 项。

行为边界：本机只读：不预检、不替换、不恢复、不回退；列表只显示批次标识、状态、文件计数与 `grants`，详情只显示状态、计数与（可选）回退结论；不含路径清单、摘要或文件内容，无表单/脚本；未装配空视图、详情 `precondition_failed`；手机端不开放。无表/迁移，schema 仍 **35**；真实替换须点名工作区与批次。

验证结果（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：定向 1 文件/10 项通过；`npm run typecheck`、`npm run build` 通过；`npm test` 177 文件/1617 通过+1 跳过（1618）。

| 本轮规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 只读审查 | 列表/详情 | 页面断言 | 通过 / L0 |
| 不泄露路径 | 只含计数 | 断言 | 通过 / L0 |
| 无执行入口 | 无表单/脚本 | 断言 | 通过 / L0 |
| 未装配失败关闭 | 空视图/409 语义 | 断言 | 通过 / L0 |

### 12.66 LATER-02 收尾：证据绑定固定工具链（2026-11-17）

实现文件：

- `contracts/improvement.ts`：请求可选 `toolchain_digest`。
- `contracts/improvementEvaluation.ts`：新增 `toolchain_mismatch`。
- `domain/improvementEvaluation.ts`：期望工具链参数与校验分支。
- `application/improvementCandidateService.ts`：登记与加载传入请求工具链。
- 测试：`test/domain/improvementEvaluation.test.ts` 5 项。

行为边界：对应 §9.2“固定工具链”。请求未声明或证据工具链不一致一律 `toolchain_mismatch`，校验顺序在 `checklist_mismatch` 之后、检查项之前；不默认放行。候选范围、清单内容与工件摘要规则不变。无表/迁移，schema 仍 **35**；真实工具链探测与构建环境固化未开始。

验证结果（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：定向 6 文件/34 项通过；`npm run typecheck`、`npm run build` 通过；`npm test` 177 文件/1618 通过+1 跳过（1619）。

| 本轮规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 工具链必须一致 | 期望值比对 | 不一致拒绝 | 通过 / L0 |
| 未声明不放行 | 缺省即拒绝 | 未声明用例 | 通过 / L0 |
| 顺序固定 | 分支位置 | 断言 | 通过 / L0 |
| 只影响证据 | 未改其他规则 | 既有全绿 | 通过 / L0 |

### 12.67 LATER-01 收尾：候选登记受轮数预算约束（2026-11-17）

实现文件：

- `application/improvementCandidateService.ts`：`register` 轮数门。
- 测试：`test/application/improvementCandidateService.test.ts` 18 项。

行为边界：对应 §7.2“达到预算即停止，不无限循环”。已登记候选数达到请求 `budget.max_rounds` 时 `register` 返回 `budget_exhausted` 且零写入、不递增 revision；顺序为 停止 → 重复 → 轮数 → 容量。只拒绝新候选，不写停止事实、不改变既有候选。无表/迁移，schema 仍 **35**；真实预算计量与自动停止未开始。

验证结果（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：定向 5 文件/31 项通过；`npm run typecheck`、`npm run build` 通过；`npm test` 177 文件/1619 通过+1 跳过（1620）。

| 本轮规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 达到预算停止 | 轮数门 | `max_rounds=1` 拒绝 | 通过 / L0 |
| 零写入 | 拒绝在持久化前 | 列表 1 条 | 通过 / L0 |
| 顺序固定 | 检查位置 | 停止/重复优先 | 通过 / L0 |
| 不自动停止 | 未写停止事实 | `stopped=none` | 通过 / L0 |

### 12.68 LATER-02 收尾：证据绑定固定 fixture（2026-11-17）

实现文件：

- `contracts/improvement.ts`：请求可选 `fixture_digest`。
- `contracts/improvementEvaluation.ts`、`improvementIsolation.ts`：新增 `fixture_mismatch`。
- `domain/improvementEvaluation.ts`、`improvementIsolation.ts`：期望 fixture 参数与校验分支。
- `application/improvementCandidateService.ts`：登记与加载传入请求 fixture。
- 测试：领域 12 项（评估 6、隔离 6）。

行为边界：对应 §9.2“固定工具链与 fixture”。请求未声明或证据 fixture 不一致一律 `fixture_mismatch`：评估链位置在 `toolchain_mismatch` 之后、检查项之前；隔离链在 `artifact_mismatch` 之后、边界检查之前。不默认放行；候选范围、清单内容与边界规则不变。无表/迁移，schema 仍 **35**；真实 fixture 固化与探测未开始。

验证结果（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：定向 7 文件/41 项通过；`npm run typecheck`、`npm run build` 通过；`npm test` 177 文件/1621 通过+1 跳过（1622）。

| 本轮规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| fixture 必须一致 | 期望值比对 | 不一致拒绝 | 通过 / L0 |
| 未声明不放行 | 缺省即拒绝 | 未声明用例 | 通过 / L0 |
| 两条链都校验 | 评估 + 隔离 | 各自用例 | 通过 / L0 |
| 只影响证据 | 未改其他规则 | 既有全绿 | 通过 / L0 |

### 12.69 S1 切片 8：补丁批次中断登记与阶段门（2026-11-17）

实现文件：

- `contracts/workspacePatch.ts`：中断原因、中断输入/结果、两个新拒绝原因。
- `application/workspacePatchService.ts`：`interrupt` 与 `stageFile` 阶段门。
- `entries/s1WorkspacePatchDemo.ts`：`interrupt`/`interrupt-blocked`。
- 测试：`test/application/workspacePatch.test.ts` 14 项。

行为边界：对应 §6.3“中断时进入 interrupted / recovery_required”。`external_edit`/`write_failed` 标 `recovery_required`，`host_shutdown` 标 `interrupted`；只改状态，不恢复、不回退、不重放，已应用文件保持原状。`stageFile` 阶段门：`prepared` 首次推进进入 `applying`，`applying` 可继续，`applied` 返回 `batch_not_applying`，中断态返回 `batch_already_interrupted`。重复中断与未知批次拒绝；状态持久化并在重启后保留。无表/迁移，schema 仍 **35**；不替换文件、不操作 git。

验证结果（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：定向 1 文件/14 项通过；`npm run typecheck`、`npm run build` 通过；`npm test` 177 文件/1625 通过+1 跳过（1626）。

| 本轮规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 中断可登记 | `interrupt` | 两态断言 | 通过 / L0 |
| 中断后停止替换 | 阶段门 | 拒绝原因 | 通过 / L0 |
| 已完成不可改写 | 阶段门 | 拒绝原因 | 通过 / L0 |
| 重复中断拒绝 | 状态检查 | 断言 | 通过 / L0 |
| 状态持久化 | 保存后替换 | 重启验证 | 通过 / L0 |

### 12.70 S1 切片 9：补丁批次恢复处置登记（2026-11-17）

实现文件：

- `contracts/workspacePatch.ts`：处置动作、输入与结果。
- `application/workspacePatchService.ts`：`resolve`。
- `entries/s1WorkspacePatchDemo.ts`：`resolve`/`resolve-stale`。
- 测试：`test/application/workspacePatch.test.ts` 17 项。

行为边界：对应 §6.3 第 3–4 点。`resolve` 只登记 `abandon`/`require_reapproval`/`manual_review` 结论：未中断 `batch_not_interrupted`、未知 `unknown_batch`；原批准或策略已变化且动作非 `abandon` 时 `reapproval_required`。不重放补丁、不写文件、不恢复旧权限、不自动批准。无表/迁移，schema 仍 **35**；不替换文件、不操作 git。

验证结果（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：定向 1 文件/17 项通过；`npm run typecheck`、`npm run build` 通过；`npm test` 177 文件/1628 通过+1 跳过（1629）。

| 本轮规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 恢复结论可登记 | `resolve` | 三动作 | 通过 / L0 |
| 变化需重批 | 摘要比对 | 拒绝原因 | 通过 / L0 |
| 放弃例外 | 分支 | 通过 | 通过 / L0 |
| 未中断不可处置 | 状态门 | 拒绝 | 通过 / L0 |

### 12.71 S1 切片 10：补丁批次回退结论登记（2026-11-17）

实现文件：

- `contracts/workspacePatch.ts`：可选 `rollback` 记录、两项自洽校验、`nothing_applied`。
- `application/workspacePatchService.ts`：`rollback` 写入结论与重复拒绝。
- `application/workbenchPage.ts`：详情页显示回退状态与计数。
- `entries/s1WorkspacePatchDemo.ts`：`rollback-again`/`rollback-view`。
- 测试：`test/application/workspacePatch.test.ts` 22 项。

行为边界：对应 §6.3 第 4 点。回退结论写入批次日志，同一批次只登记一次（重复 `already_rolled_back`）；日志无已应用文件且观察也无任何 after 字节时 `nothing_applied`，不把从未写入的批次报成回退受阻。只存状态与计数，不存路径、字节或内容；不替换文件、不操作 git、不撤回远端效果。无表/迁移，schema 仍 **35**。

验证结果（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：定向 1 文件/22 项通过；`npm run typecheck`、`npm run build` 通过；`npm test` 177 文件/1633 通过+1 跳过（1634）。

| 本轮规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 回退结论可查 | 批次 `rollback` | 视图与页面 | 通过 / L0 |
| 重复回退拒绝 | 日志检查 | 拒绝原因 | 通过 / L0 |
| 未写入不报受阻 | 观察比对 | `nothing_applied` | 通过 / L0 |
| 结论持久 | 保存后替换 | 重启后读取 | 通过 / L0 |

### 12.72 S1 切片 11：补丁批次处置结论持久化（2026-11-17）

实现文件：

- `contracts/workspacePatch.ts`：可选 `resolution` 记录、`already_resolved`、视图字段。
- `application/workspacePatchService.ts`：`resolve` 写入结论与重复拒绝。
- `application/workbenchPage.ts`：详情页显示处置与是否需要重新批准。
- `entries/s1WorkspacePatchDemo.ts`：`resolve-again`/`resolve-view`/`resolve-stale`。
- 测试：`test/application/workspacePatch.test.ts` 23 项。

行为边界：切片 9 的处置没有落日志，且用 `reapproval_required` 拒绝代替登记。本切片改为写入批次日志并只派生事实标记：批准或策略摘要不一致即 `true`，`abandon` 恒为 `false`；同一批次重复处置 `already_resolved`。不重放补丁、不写文件、不改写原批准或策略。无表/迁移，schema 仍 **35**。

验证结果（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：定向 1 文件/23 项通过；`npm run typecheck`、`npm run build` 通过；`npm test` 177 文件/1634 通过+1 跳过（1635）。

| 本轮规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 处置结论落日志 | 批次 `resolution` | 视图与重启 | 通过 / L0 |
| 变化只标记不拒绝 | 派生布尔 | 动作断言 | 通过 / L0 |
| 重复处置拒绝 | 日志检查 | `already_resolved` | 通过 / L0 |
### 12.73 S1 切片 12：补丁批次回退后的阶段与预检门（2026-11-17）

实现文件：

- `contracts/workspacePatch.ts`：预检原因 `already_rolled_back`。
- `application/workspacePatchService.ts`：`stageFile` 前置回退门；`persistAll` 显式解析。
- `domain/workspacePatch.ts`：预检回退门。
- `entries/s1WorkspacePatchDemo.ts`：`stage-after-rollback`。
- 测试：`test/application/workspacePatch.test.ts` 25 项。

行为边界：切片 10 登记回退结论后批次状态不变，`stageFile` 仍可推进，等于回退后重新应用。本切片在状态门之前先查回退结论并返回早已定义却未使用的 `already_rolled_back`；预检同样阻断，覆盖“批次仍 `prepared` 但已回退”的崩溃窗口。构造期改为显式解析已存日志，非 JSON 也 `internal_error`，不按空日志覆盖写入。无表/迁移，schema 仍 **35**。

验证结果（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：定向 1 文件/25 项通过；`npm run typecheck`、`npm run build` 通过；`npm test` 177 文件/1636 通过+1 跳过（1637）。

| 本轮规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 回退后停止替换 | 前置检查 | 拒绝原因 | 通过 / L0 |
| 崩溃窗口阻断预检 | 预检新增原因 | 零写入断言 | 通过 / L0 |
| 损坏日志失败关闭 | 显式解析 | 非 JSON 用例 | 通过 / L0 |
### 12.74 S1 切片 13：补丁批次准备登记（2026-11-17）

实现文件：

- `contracts/workspacePatch.ts`：准备输入/结果、逐文件声明、批次数上限。
- `application/workspacePatchService.ts`：`prepare`。
- `ports/logger.ts`：命令名。
- `entries/s1WorkspacePatchDemo.ts`：`prepare`/`prepare-again`。
- 测试：`test/application/workspacePatch.test.ts` 28 项。

行为边界：对应 §6.3 第 1 点。此前批次只能由构造参数种入，宿主必须自己拼 JSON 绕过校验。`prepare` 只登记路径、存在性与前后摘要，成功进入 `prepared` 且 `writes=none`；重复标识 `batch_exists`、超 64 批 `capacity_exceeded`；保存失败直接抛出且不进入内存，保证意图未持久化时不会开始替换。不接收字节、不写暂存区、不替换文件。无表/迁移，schema 仍 **35**。

验证结果（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：定向 1 文件/28 项通过；`npm run typecheck`、`npm run build` 通过；`npm test` 177 文件/1639 通过+1 跳过（1640）。

| 本轮规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 意图先持久化 | `prepare` | 视图与重启 | 通过 / L0 |
| 准备不写文件 | 固定 `writes=none` | 结果断言 | 通过 / L0 |
| 不覆盖既有批次 | `batch_exists` | 重复用例 | 通过 / L0 |
### 12.75 S1 切片 14：阶段推进绑定提交后字节（2026-11-17）

实现文件：

- `contracts/workspacePatch.ts`：阶段输入 `observed_digest`、拒绝原因 `stage_digest_mismatch`。
- `application/workspacePatchService.ts`：`stageFile` 摘要比较。
- `entries/s1WorkspacePatchDemo.ts`：`stage-mismatch`。
- 测试：`test/application/workspacePatch.test.ts` 29 项。

行为边界：对应 §6.3 第 2 点。此前 `stageFile` 不核对字节，任何调用方都能在未替换时标记 `applied`，恢复/回退判定会建立在不可信进度上。现在必须报告提交后摘要，等于本批 `after_digest` 才推进，否则 `stage_digest_mismatch` 且零写入。服务不读文件，摘要由宿主观察。无表/迁移，schema 仍 **35**。

验证结果（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：定向 1 文件/29 项通过；`npm run typecheck`、`npm run build` 通过；`npm test` 177 文件/1640 通过+1 跳过（1641）。

| 本轮规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 阶段绑定字节 | 必需 `observed_digest` | 不符拒绝 | 通过 / L0 |
| 不符零推进 | 提前返回 | 状态断言 | 通过 / L0 |
| 缺字段失败关闭 | 严格 schema | `invalid_request` | 通过 / L0 |
### 12.76 LATER-05 切片 6：云草稿绑定本地 revision 与内容摘要（2026-11-17）

实现文件：

- `contracts/cloudDraft.ts`：`local_revision_stale`/`local_content_mismatch`。
- `domain/cloudDraft.ts`：两项绑定比较。
- `entries/later05CloudDraftDemo.ts`：`revision-stale`/`local-digest-mismatch`。
- 测试：`test/domain/cloudDraft.test.ts` 6 项。

行为边界：此前映射登记从不核对声明的 `local_revision`/`local_content_digest` 是否等于宿主登记的绑定，调用方把本地摘要填成远端摘要即可绕过 `remote_drift`。现在两项必须一致，顺序在能力门与远端标识检查之前；仍只比较声明与摘要，不调用远端 API、不读正文。无表/迁移，schema 仍 **35**。

验证结果（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：定向 3 文件/15 项通过；`npm run typecheck`、`npm run build` 通过；`npm test` 177 文件/1641 通过+1 跳过（1642）。

| 本轮规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 本地 revision 绑定 | 新增比较 | 拒绝原因 | 通过 / L0 |
| 本地摘要绑定 | 新增比较 | 拒绝原因 | 通过 / L0 |
| 不能绕过漂移 | 顺序前置 | 用例 | 通过 / L0 |
### 12.77 LATER-05 切片 7：邮件变体去重与 reply 单人约束（2026-11-17）

实现文件：

- `contracts/emailVariant.ts`：`duplicate_recipient`/`duplicate_attachment`。
- `domain/emailVariant.ts`：两项去重与 `reply` 单人约束。
- `entries/later05EmailVariantDemo.ts`：`duplicate-blocked`。
- 测试：`test/domain/emailVariant.test.ts` 9 项。

行为边界：此前同一 `recipient_ref` 重复出现可通过校验并计入收件人数，开放派发后就是重复投递；`reply` 只校验来源集合单一，两位 `source_sender` 也能通过。现在能力门后先做收件人与附件去重，`reply` 收紧为恰好一位 `source_sender`，多人回复必须 `reply_all`。仍只校验声明与摘要。无表/迁移，schema 仍 **35**。

验证结果（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：定向 2 文件/14 项通过；`npm run typecheck`、`npm run build` 通过；`npm test` 177 文件/1643 通过+1 跳过（1644）。

| 本轮规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 收件人不得重复 | 前置去重 | 拒绝原因 | 通过 / L0 |
| 附件不得重复 | 前置去重 | 拒绝原因 | 通过 / L0 |
| reply 单人 | 收紧长度 | 两人用例 | 通过 / L0 |
### 12.78 S1 切片 15：声明式映射必须覆盖全部目标字段（2026-11-17）

实现文件：

- `contracts/declarativeMapping.ts`：`target_missing`。
- `domain/declarativeMapping.ts`：目标未覆盖分支说明。
- `entries/s1DeclarativeMappingDemo.ts`：`incomplete-mapping`。
- 测试：`test/application/declarativeMapping.test.ts` 7 项。

行为边界：此前缺目标字段的映射可以登记，但每次 `apply` 都必然失败，并被误报成 `missing_source_field`，把配置错误指向来源数据。现在构造期即 `invalid_request`。仍只做白名单归一，不执行表达式、不联网、不写业务表。无表/迁移，schema 仍 **35**。

验证结果（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：定向 2 文件/13 项通过；`npm run typecheck`、`npm run build` 通过；`npm test` 177 文件/1644 通过+1 跳过（1645）。

| 本轮规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 缺目标构造期拒绝 | `target_missing` | 两项用例 | 通过 / L0 |
### 12.79 S1 切片 16：课程适配器候选的能力白名单与只读能力要求（2026-11-17）

实现文件：

- `contracts/courseReadAdapterCandidate.ts`：`COURSE_READ_ALLOWED_CAPABILITIES`、`capability_not_allowed`/`read_capability_missing`。
- `domain/courseReadAdapterCandidate.ts`：白名单与只读能力检查。
- `entries/s1CourseAdapterDemo.ts`：`unlisted-blocked`/`read-missing-blocked`。
- 测试：`test/application/courseReadAdapterCandidate.test.ts` 6 项。

行为边界：此前只对照禁止清单，未列出的能力（如 `email.send`）会原样通过；不声明 `course.read` 也算合格。现在只有 `course.read` 可声明，写能力仍先报 `capability_forbidden`。仍不生成代码、不构建、不运行、不注册连接器。无表/迁移，schema 仍 **35**。

验证结果（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：定向 2 文件/11 项通过；`npm run typecheck`、`npm run build` 通过；`npm test` 177 文件/1645 通过+1 跳过（1646）。

| 本轮规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 能力失败关闭 | 白名单 | 拒绝原因 | 通过 / L0 |
| 只读能力必需 | 成员检查 | 拒绝原因 | 通过 / L0 |
### 12.80 LATER-01 切片 11：候选 diff 只能触碰声明文件（2026-11-17）

实现文件：

- `contracts/improvement.ts`：`diff_path_invalid`/`diff_file_not_declared`。
- `domain/improvement.ts`：`diffFilePaths` 与对照。
- `entries/later01ImprovementDemo.ts`：`diff-undeclared`。
- 测试：`test/domain/improvement.test.ts` 6 项；8 个文件 diff fixture 改用真实路径。

行为边界：此前 `diff` 只校验长度与控制字符，可以改动未声明文件，审查包展示的改动不在批准清单内。现在 diff 头部路径必须落在 `files` 里，越界路径（绝对/反斜杠/`..`）直接拒绝；`/dev/null` 允许表达新增与删除。仍不执行 diff、不读文件。无表/迁移，schema 仍 **35**。

验证结果（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：定向 8 文件/48 项与域 6 项通过；`npm run typecheck`、`npm run build` 通过；`npm test` 177 文件/1646 通过+1 跳过（1647）。

| 本轮规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| diff 不越声明清单 | 路径对照 | 拒绝原因 | 通过 / L0 |
| 越界路径拒绝 | 安全路径判定 | 拒绝原因 | 通过 / L0 |
### 12.81 LATER-02 切片 4：隔离证据绑定固定工具链并识别冲突拒绝项（2026-11-17）

实现文件：

- `contracts/improvementIsolation.ts`：`toolchain_mismatch`/`denial_conflict`。
- `domain/improvementIsolation.ts`：工具链比对与冲突检测。
- `application/improvementCandidateService.ts`：两处传入请求工具链。
- `entries/later01ImprovementDemo.ts`：`isolation-toolchain`。
- 测试：`test/domain/improvementIsolation.test.ts` 7 项。

行为边界：隔离证据里的 `toolchain_digest` 此前从不与请求比对，另一工具链的隔离结论也能登记；同一出口既允许又拒绝时会被当成通过。现在工具链必须一致（`toolchain_mismatch`），冲突记录 `denial_conflict`。仍不执行测试、不启动进程、不探测网络。无表/迁移，schema 仍 **35**。

验证结果（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：定向 3 文件/28 项通过；`npm run typecheck`、`npm run build` 通过；`npm test` 177 文件/1647 通过+1 跳过（1648）。

| 本轮规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 隔离绑定工具链 | 比对 | 拒绝原因 | 通过 / L0 |
| 冲突证据拒绝 | 冲突检测 | 拒绝原因 | 通过 / L0 |
### 12.82 S1 切片 17：恢复判定只对中断批次生效（2026-11-17）

实现文件：

- `contracts/workspacePatch.ts`：`state` 增加 `not_interrupted`。
- `domain/workspacePatch.ts`：非中断批次直接返回空判定。
- `entries/s1WorkspacePatchDemo.ts`：`recovery-not-interrupted`。
- 测试：`test/application/workspacePatch.test.ts` 30 项。

行为边界：此前对 `prepared`/`applying`/`applied` 批次也逐文件判定并返回 `interrupted`，把正常批次伪造成中断待恢复。现在非中断返回 `not_interrupted` 与空清单；只有 `interrupted`/`recovery_required` 才判定。仍只读日志与观察。无表/迁移，schema 仍 **35**。

验证结果（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：定向 1 文件/30 项通过；`npm run typecheck`、`npm run build` 通过；`npm test` 177 文件/1648 通过+1 跳过（1649）。

| 本轮规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 非中断不伪造恢复 | 前置检查 | 状态断言 | 通过 / L0 |
### 12.83 LATER-03 切片 12：任务固定复用同一等级集合（2026-11-17）

实现文件：

- `domain/extensionActivation.ts`：`planExtensionTaskPin` 可选 `allowedLevels`。
- `application/extensionActivationService.ts`：`pinTask` 传入。
- `entries/later03ExtensionActivationDemo.ts`：`level-b-switched`/`level-b-pin`。
- 测试：`test/application/extensionActivation.test.ts` 32 项。

行为边界：此前 `planExtensionTaskPin` 硬编码 A 级集合，B 级槽位激活成功后仍无法固定任务。现在固定与激活/回退共用宿主声明；未开放 B 级时行为不变。不启动任务、不执行扩展。无表/迁移，schema 仍 **35**。

验证结果（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：定向 2 文件/61 项通过；`npm run typecheck`、`npm run build` 通过；`npm test` 177 文件/1649 通过+1 跳过（1650）。

| 本轮规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 等级集合一致 | 共用参数 | B 级固定成功 | 通过 / L0 |
### 12.84 LATER-05 切片 8：变体登记的能力门先于来源检查（2026-11-17）

实现文件：

- `domain/emailVariant.ts`：可选来源参数，能力门最先。
- `application/emailVariantService.ts`：来源缺失交给规则层。
- 测试：`test/application/emailVariant.test.ts` 6 项。

行为边界：此前未登记来源直接 `source_mismatch`，能力未开放则是 `capability_not_granted`，调用方可据响应差异探测来源是否存在。现在能力未开放时一律先报能力原因。仍只校验声明与摘要。无表/迁移，schema 仍 **35**。

验证结果（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：定向 3 文件/16 项与台账 6 项通过；`npm run typecheck`、`npm run build` 通过；`npm test` 177 文件/1650 通过+1 跳过（1651）。

| 本轮规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 能力门先于来源 | 可选来源 | 两种来源同因 | 通过 / L0 |
### 12.85 LATER-01 切片 12：停止后隔离证据同样拒绝（2026-11-17）

实现文件：

- `application/improvementCandidateService.ts`：`recordIsolation` 停止门。
- `entries/later01ImprovementDemo.ts`：`isolation-after-stop`。
- 测试：`test/application/improvementCandidateService.test.ts` 18 项。

行为边界：文档写“停止后新的候选与证据一律拒绝”，但隔离证据此前没有停止门，而它正是审查就绪门的前提之一。现在与 `recordEvaluation` 一致，停止后 `precondition_failed` 且零写入。仍不执行测试、不启动进程。无表/迁移，schema 仍 **35**。

验证结果（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：定向 1 文件/18 项通过；`npm run typecheck`、`npm run build` 通过；`npm test` 177 文件/1650 通过+1 跳过（1651）。

| 本轮规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 停止后不再推进 | 停止门 | 拒绝原因 | 通过 / L0 |
### 12.86 S1 切片 18：已完成批次不能标成中断（2026-11-17）

实现文件：

- `contracts/workspacePatch.ts`：拒绝原因 `batch_already_applied`。
- `application/workspacePatchService.ts`：`interrupt` 已完成门。
- `entries/s1WorkspacePatchDemo.ts`：`interrupt-applied-blocked`。
- 测试：`test/application/workspacePatch.test.ts` 31 项。

行为边界：此前 `interrupt` 只拒绝已中断批次，全部文件 `applied` 的批次仍可被标成中断，把正常完成伪造成待恢复。现在返回 `batch_already_applied` 且状态不变。仍只改状态。无表/迁移，schema 仍 **35**。

验证结果（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：定向 1 文件/31 项通过；`npm run typecheck`、`npm run build` 通过；`npm test` 177 文件/1651 通过+1 跳过（1652）。

| 本轮规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 完成不伪造中断 | 已完成门 | 拒绝原因 | 通过 / L0 |
### 12.87 LATER-03 切片 13：意图标识在全部槽位内唯一（2026-11-17）

实现文件：

- `application/extensionActivationService.ts`：`intentExists` 与两处调用。
- `entries/later03ExtensionActivationDemo.ts`：`intent-cross-slot`。
- 测试：`test/application/extensionActivation.test.ts` 33 项。

行为边界：加载期按全局唯一校验，写入期只查当前槽位，跨槽位复用标识会写入成功但重启失败。现在 `activate`/`rollback` 都遍历全部槽位。仍不安装工件、不启动实例。无表/迁移，schema 仍 **35**。

验证结果（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：定向 1 文件/33 项通过；`npm run typecheck`、`npm run build` 通过；`npm test` 177 文件/1652 通过+1 跳过（1653）。

| 本轮规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 标识全局唯一 | `intentExists` | 跨槽位用例 | 通过 / L0 |
### 12.88 LATER-04 切片 3：B 级验收记录在加载期重跑域校验（2026-11-17）

实现文件：

- `application/extensionAcceptanceService.ts`：`load` 域校验。
- `entries/later04AcceptanceDemo.ts`：`tamper-blocked`。
- 测试：`test/application/extensionAcceptance.test.ts` 7 项。

行为边界：加载期只比对 target，不重跑验收规则；篡改行可绕过边界与权限检查直接 `ready=true`，而这是 B 级激活的唯一解锁条件。现在加载即校验，不通过 `internal_error`。仍不构建、不运行。无表/迁移，schema 仍 **35**。

验证结果（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：定向 1 文件/7 项通过；`npm run typecheck`、`npm run build` 通过；`npm test` 177 文件/1653 通过+1 跳过（1654）。

| 本轮规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 加载期重跑校验 | 域校验 | 篡改用例 | 通过 / L0 |
### 12.89 LATER-04 切片 4：C 级审查记录在加载期重跑决定自洽校验（2026-11-17）

实现文件：

- `application/extensionChangeService.ts`：`load` 增加自洽校验。
- `entries/later04ChangeDemo.ts`：`tamper-blocked`。
- 测试：`test/application/extensionChange.test.ts` 6 项。

行为边界：加载期只比对摘要，不重跑决定自洽规则，被篡改的记录可同时是“批准”与“拒绝原因”。现在与 `decide` 使用同一函数，不通过 `internal_error`。仍不构建、不部署。无表/迁移，schema 仍 **35**。

验证结果（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：定向 1 文件/6 项通过；`npm run typecheck`、`npm run build` 通过；`npm test` 177 文件/1654 通过+1 跳过（1655）。

| 本轮规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 加载期重跑自洽校验 | 复用函数 | 篡改用例 | 通过 / L0 |
### 12.90 LATER-01 切片 13：加载期校验候选重做链（2026-11-17）

实现文件：

- `application/improvementCandidateService.ts`：加载期三项检查。
- 测试：`test/application/improvementCandidateService.test.ts` 19 项。

行为边界：重做关联只在登记时校验，加载期只查自引用，被篡改记录可指向未拒绝候选或形成多份重做。现在加载期校验目标存在、至多一份重做、旧候选已拒绝，不通过 `internal_error`。仍不读文件、不应用 diff。无表/迁移，schema 仍 **35**。

验证结果（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：定向 1 文件/19 项通过；`npm run typecheck`、`npm run build` 通过；`npm test` 177 文件/1655 通过+1 跳过（1656）。

| 本轮规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 加载期校验重做链 | 三项检查 | 篡改用例 | 通过 / L0 |
### 12.91 S1 切片 19：回退区分“从未应用”与“用户修改”（2026-11-17）

实现文件：

- `contracts/workspacePatch.ts`：`not_applied`/`not_applied_count`。
- `domain/workspacePatch.ts`：三类分开判定。
- `application/workspacePatchService.ts`：`nothing_applied` 条件。
- `entries/s1WorkspacePatchDemo.ts`：`rollback` 行。
- 测试：`test/application/workspacePatch.test.ts` 32 项。

行为边界：此前仍为 before 的文件也被算作“用户修改”，干净回退被报成 `rollback_blocked`。现在未应用单列 `not_applied`，只有第三种内容才阻断；计数校验为三类之和。仍只读日志与观察。无表/迁移，schema 仍 **35**。

验证结果（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：定向 1 文件/32 项通过；`npm run typecheck`、`npm run build` 通过；`npm test` 177 文件/1656 通过+1 跳过（1657）。

| 本轮规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 未应用不报受阻 | 三类分开 | 用例 | 通过 / L0 |
### 12.92 S1 切片 20：回退视图补齐未应用计数（2026-11-17）

实现文件：

- `contracts/workspacePatch.ts`：`rollback_not_applied`。
- `application/workspacePatchService.ts`：视图投影。
- `application/workbenchPage.ts`：详情页显示。
- `entries/s1WorkspacePatchDemo.ts`：`rollback-view`。
- 测试：`test/application/workspacePatch.test.ts` 32 项。

行为边界：切片 19 拆出三类回退结论，但只读入口只投影两项。现在视图与详情页给出可还原/保留/未应用三项计数，仍不含路径或内容。无表/迁移，schema 仍 **35**。

验证结果（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：定向 1 文件/32 项通过；`npm run typecheck`、`npm run build` 通过；`npm test` 177 文件/1656 通过+1 跳过（1657）。

| 本轮规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 视图计数齐备 | 新增投影 | 页面断言 | 通过 / L0 |
### 12.93 LATER-05 切片 9：修改远端草稿同样要求远端已确认（2026-11-17）

实现文件：

- `contracts/cloudDraft.ts`：`update_requires_confirmation`。
- `domain/cloudDraft.ts`：`update` 与 `delete` 同级。
- `entries/later05CloudDraftDemo.ts`：`update-blocked`。
- 测试：`test/domain/cloudDraft.test.ts` 7 项。

行为边界：`update` 与 `delete` 都作用于已有远端草稿，但此前只有删除要求 `confirmed`，修改可在 `declared` 下通过。现在两者同级，仍只校验声明与摘要。无表/迁移，schema 仍 **35**。

验证结果（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：定向 3 文件/15 项与域 7 项通过；`npm run typecheck`、`npm run build` 通过；`npm test` 177 文件/1657 通过+1 跳过（1658）。

| 本轮规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 修改需远端确认 | 同级门 | 拒绝原因 | 通过 / L0 |
### 12.94 LATER-04 切片 5：验收就绪视图分开报告缺项与等级不足（2026-11-17）

实现文件：

- `domain/extensionAcceptance.ts`：分别判定两类 blocker。
- `entries/later04AcceptanceDemo.ts`：`blockers-split`。
- 测试：`test/domain/extensionAcceptance.test.ts` 9 项。

行为边界：此前只要还有待验收边界就同时报“缺项”与“等级不足”，七类都声明但一类等级不足时也会误报缺项。现在按是否声明、等级是否 verified 分别判定，顺序不变。仍不构建、不运行。无表/迁移，schema 仍 **35**。

验证结果（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：定向 2 文件/15 项与域 9 项通过；`npm run typecheck`、`npm run build` 通过；`npm test` 177 文件/1658 通过+1 跳过（1659）。

| 本轮规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 两类待办分开 | 分别判定 | 三组合用例 | 通过 / L0 |
### 12.95 S1 切片 21：已回退批次不能再标成中断（2026-11-17）

实现文件：

- `contracts/workspacePatch.ts`：`already_rolled_back`。
- `application/workspacePatchService.ts`：`interrupt` 回退门。
- `entries/s1WorkspacePatchDemo.ts`：`interrupt-after-rollback`。
- 测试：`test/application/workspacePatch.test.ts` 33 项。

行为边界：回退只写结论不改状态，`interrupt` 又不看结论，已回退的 `prepared` 批次可被再标成中断。现在返回 `already_rolled_back`，顺序为 未知 → 已中断 → 已完成 → 已回退。仍只改状态。无表/迁移，schema 仍 **35**。

验证结果（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：定向 1 文件/33 项通过；`npm run typecheck`、`npm run build` 通过；`npm test` 177 文件/1659 通过+1 跳过（1660）。

| 本轮规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 回退后不可标中断 | 新增检查 | 拒绝原因 | 通过 / L0 |
### 12.96 S1 切片 22：观察清单拒绝重复路径（2026-11-17）

实现文件：

- `contracts/workspacePatch.ts`：`workspacePatchObservationsSchema`。
- `entries/s1WorkspacePatchDemo.ts`：`observation-duplicate`。
- 测试：`test/application/workspacePatch.test.ts` 34 项。

行为边界：三处判定都把观察装进 `Map`，重复路径会让后者静默覆盖，同一文件报 before 与 after 会按顺序得出相反结论。现在路径必须唯一，否则 `invalid_request`。仍只比较宿主报告的摘要。无表/迁移，schema 仍 **35**。

验证结果（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：定向 1 文件/34 项通过；`npm run typecheck`、`npm run build` 通过；`npm test` 177 文件/1660 通过+1 跳过（1661）。

| 本轮规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 冲突证据不被顺序消解 | 去重校验 | 两处用例 | 通过 / L0 |
### 12.97 S1 切片 23：回退结论与处置结论互斥（2026-11-17）

实现文件：

- `contracts/workspacePatch.ts`：`already_rolled_back`。
- `application/workspacePatchService.ts`：`resolve` 回退门（状态门前）。
- `entries/s1WorkspacePatchDemo.ts`：`resolve-after-rollback`。
- 测试：`test/application/workspacePatch.test.ts` 35 项。

行为边界：两条终态此前互不感知，已回退的批次还能补登记处置结论。现在 `resolve` 先查回退结论，命中 `already_rolled_back`；崩溃窗口内也报同一原因。仍只登记结论。无表/迁移，schema 仍 **35**。

验证结果（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：定向 1 文件/35 项通过；`npm run typecheck`、`npm run build` 通过；`npm test` 177 文件/1661 通过+1 跳过（1662）。

| 本轮规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 终态互斥 | 新增检查 | 拒绝原因 | 通过 / L0 |
### 12.98 LATER-03 切片 14：快照 generation 必须与意图历史自洽（2026-11-17）

实现文件：

- `application/extensionActivationService.ts`：加载期一致性检查。
- `entries/later03ExtensionActivationDemo.ts`：`snapshot-drift-blocked`。
- 测试：`test/application/extensionActivation.test.ts` 34 项。

行为边界：加载期校验了结构与标识，但没校验快照 generation 是否由某次切换产生，篡改值会让结算与回退以不存在的版本为基准。现在 `generation ≥ 1` 必须有对应意图，否则 `internal_error`。仍不安装工件、不启动实例。无表/迁移，schema 仍 **35**。

验证结果（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：定向 1 文件/34 项通过；`npm run typecheck`、`npm run build` 通过；`npm test` 177 文件/1662 通过+1 跳过（1663）。

| 本轮规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 快照可追溯 | 一致性检查 | 篡改用例 | 通过 / L0 |
### 12.99 AUDIT-26–32：审查问题修复（2026-11-17）

实现文件：

- `infrastructure/sqlite/migrations.ts`：版本排序、`additive` 补放、缺口拒绝。
- `contracts/common.ts`：schema **36**。
- `application/extensionActivationService.ts`、`contracts/extensionActivation.ts`、`ports/domainStore.ts`、`infrastructure/sqlite/domainStore.ts`：任务标识全历史唯一、`revision` CAS。
- `contracts/workspacePatch.ts`、`domain/workspacePatch.ts`、`application/workspacePatchService.ts`：`unknown` 观察态与 `incomplete_observation`。
- `contracts/improvement.ts`、`domain/improvement.ts`、`contracts/improvementEvaluation.ts`、`application/improvementCandidateService.ts`：diff 头扫描与清单版本/摘要绑定。
- 测试：新增迁移 4 项，扩展激活 3 项、补丁 4 项、改进 2 项。

行为边界：只补审查指出的具体缺陷，不新增通用防御层、第二套调度器或假设性兜底。迁移缺口仍要求人工核对；观察缺失不再被当作“已确认不存在”；清单版本或内容变化必须走新请求/新候选。真实账户、网络、文件替换与常驻仍未开始。

验证结果（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：`npm run typecheck`、`npm run build` 通过；定向见各文件用例；`npm test` 178 文件/1674 通过+1 跳过（1675）。

| 本轮规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 迁移顺序与缺口 | 排序 + `additive` | 4 项用例 | 通过 / L0 |
| 身份唯一性一致 | 全历史唯一 | 复用用例 | 通过 / L0 |
| 状态并发 | `revision` CAS | 双实例 | 通过 / L0 |
| 观察不推断 | `unknown` | 缺观察 | 通过 / L0 |
| diff 头 | `scanDiffHeaders` | 无前缀 | 通过 / L0 |
| 清单绑定 | 版本+摘要 | 重启换清单 | 通过 / L0 |
| B 级回退 | 传等级集合 | 联动用例 | 通过 / L0 |
### 12.100 AUDIT-33–36：MCP 归属与认证绑定（2026-11-17）

实现文件：

- `application/mcpTransportService.ts`、`contracts/mcpTransport.ts`：停止任务复用、队列容量与入队期限。
- `application/services.ts`：超时参数显式展开。
- `application/accountAuthService.ts`：主体/连接器绑定、策略适用范围。
- 测试：`mcpTransportConcurrency.test.ts` +2、`accountAuth.test.ts` +2。

行为边界：停止超时只表示未确认，重复 stop 不叠加底层清理；排队有容量与入队起算的期限；核验后主体或连接器漂移即阻断；注入策略范围后未登记组合失败关闭。仍不启动真实子进程、不接真实认证。

验证结果（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：`npm run typecheck`、`npm run build` 通过；`npm test` 178 文件/1678 通过+1 跳过（1679）。

| 本轮规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 停止任务不叠加 | `stop_task` | 2 项用例 | 通过 / L0 |
| 队列有界 | 容量+期限 | 1 项用例 | 通过 / L0 |
| 主体绑定 | 指纹+连接器 | 1 项用例 | 通过 / L0 |
| 策略范围 | `strategyScopes` | 1 项用例 | 通过 / L0 |
</details>


### 12.101 AUDIT-37–56：手机边界与台账写前复核（2026-11-18）

实现文件：

- `application/mobileHttpBoundary.ts`、`contracts/mobileHttp.ts`、`application/mobileHttpHandler.ts`、`application/deviceApprovalService.ts`、`application/webAuthnLoginService.ts`：会话记录签发时的设备凭据，鉴权时与设备当前凭据比较；换钥后旧 Cookie 立即失效。
- `infrastructure/sqlite/domainStore.ts`：登录挑战终态回收、可处理通知查询、投递游标分页、按状态计数。
- `application/dispatchReadiness.ts`、`application/courseUploadDispatchService.ts`、`application/courseReadService.ts`：逐文件派发状态、读回对象身份匹配。
- `application/actionDispatchHost.ts`：未结算写占位，超时后同账户新写被拒绝。
- `application/feishuHttpEdge.ts`、`contracts/feishuEdge.ts`：受理后登记 nonce、正文总读取期限。
- 测试：新增 `outboxCounts.test.ts` 2 项；`accountAuth.test.ts` 21 项；`forget.test.ts` 9 项。

行为边界：换钥只使旧会话失效，不要求所有设备下线；终态挑战只在容量压力下回收，`issued` 不动；未来重试项在限量前排除；崩溃恢复按游标推进；飞书正文读取有总期限且超期取消；未知写结果先核对，不自动重发。仍不接真实手机、真实飞书或真实账户。

验证结果（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：`npm run typecheck`、`npm run build` 通过；定向认证 5 文件/54 项、设备与飞书 5 文件/57 项、邮件/社交/消息/遗忘 4 文件/91 项、课程与事实 5 文件/69 项、通知与映射 6 文件/34 项、计数 1 文件/2 项；`npm test` 179 文件/1698 通过+1 跳过（1699）；`git diff --check` 通过。

| 本轮规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 换钥失效旧会话 | 凭据绑定复核 | 替换凭据用例 | 通过 / L0 |
| 终态挑战可回收 | 压力下删终态 | 反复 begin 用例 | 通过 / L0 |
| 同签名可恢复 | 受理后登记 nonce | 失败重投用例 | 通过 / L0 |
| 正文读取有界 | 总读取期限 | 不结束流用例 | 通过 / L0 |
| 在途写不重叠 | 未结算计数 | 超时迟到用例 | 通过 / L0 |
| 上传按文件判断 | `fileIndex` | 两文件计划用例 | 通过 / L0 |
| 读回身份匹配 | 请求对象比较 | 错目标响应用例 | 通过 / L0 |
| soak 真实计数 | 按状态计数 | 新增存储用例 | 通过 / L0 |

### 12.102 LATER-01 切片：手机签发审查批准（2026-11-18）

实现文件：

- `application/improvementCandidateService.ts`：`approveForDevice` 只接受已配对设备 actor；批准绑定工件/证据/隔离联合摘要、1 小时期限与一次性 nonce。
- `application/mobileHttpHandler.ts`：新增 `POST /mobile/improvement/{candidate_id}/approve`，与拒绝同走已配对会话、同源 Origin 与 CSRF，URL id 覆盖请求体。
- `application/mobilePage.ts`、`application/mobileAppScript.ts`：详情页在无决定时同时提供“退回候选”和“批准此版本”，并注明两者都不激活、不部署。
- 测试：`mobileImprovementHttp.test.ts` 增至 5 项。

行为边界：批准仍要求评估通过 + 隔离证据已记录 + 无既有决定；摘要漂移与重复批准均 409。回执固定 `grants="review_only"`、`activation="not_run"`，手机端没有激活或部署入口。真实激活/部署、真实隔离执行与批准到期清理仍未开始。

验证结果（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：`npm run typecheck`、`npm run build` 通过；定向改进 5 文件/36 项、手机改进 1 文件/5 项；`npm test` 180 文件/1703 通过+1 跳过（1704）。无表/迁移，schema 仍为 36。

| 本轮规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 手机可签发审查批准 | `/approve` 路由 | 1 项 HTTP 用例 | 通过 / L0 |
| 重复批准失败关闭 | 既有决定检查 | 1 项断言 | 通过 / L0 |
| 摘要漂移失败关闭 | 摘要比对 | 1 项断言 | 通过 / L0 |
| 批准不激活 | 固定 `review_only` | 回执断言 | 通过 / L0 |

#### 12.102.1 批准到期后手机可重新审查（2026-11-18）

行为变化：过期批准不再计入 `approved`，候选在手机列表与详情页回到 `ready_for_review`，可再次 `POST /mobile/improvement/{id}/approve`；审查包不再显示过期的批准摘要与期限。拒绝决定永久有效，不能改判为批准。仍无激活/部署入口。

验证：定向手机改进 1 文件/5 项、改进 5 文件/37 项；`npm test` 180 文件/1705 通过+1 跳过（1706）。无表/迁移，schema 仍为 36。

#### 12.102.2 批准状态与页面文案对齐（2026-11-18）

行为变化：手机候选详情页此前固定写“不批准、不激活、不执行”，但自 §12.102 起该页已提供“批准此版本”按钮；文案改为“可在本页签发审查批准或退回，批准不激活、不部署、不执行”。手机候选列表与工作台保留摘要新增“已批准 N”，避免已批准候选看起来仍在待审查。

验证：定向手机改进 1 文件/5 项、工作台改进 1 文件/3 项；`npm test` 180 文件/1711 通过+1 跳过（1712）。无表/迁移，schema 仍为 36。

#### 12.103 扩展槽位页显示激活/回退种类与结算理由（2026-11-18）

行为变化：手机扩展槽位页此前只显示槽位、等级、generation、状态与工件，读者无法区分“本次是激活还是精确回退、因何结算”。现在追加“操作 activate|rollback · 结算 <reason>”（缺省字段不渲染）。工作台同一页还显示结算时间。仍只读：无表单、无脚本、无激活/结算/回退/停止入口，不显示批准摘要、路径或内容。

验证：定向 2 文件/6 项、激活 39 项；`npm test` 180 文件/1711 通过+1 跳过（1712）。无表/迁移，schema 仍为 36。

#### 12.104 恢复页区分未结算的激活与回退（2026-11-18）

行为变化：手机扩展恢复页在存在未结算意图时追加“未结算 activate|rollback”，帮助判断该核对“新实例是否装载”还是“旧实例是否退出、旧工件是否可用”。旧记录缺省 `operation` 时不显示该项，无未结算意图时也不显示。仍只读：不停止实例、不重试、不重放批准、不重写快照。

验证：定向域 30 项、应用激活 39 项；`npm test` 180 文件/1712 通过+1 跳过（1713）。无表/迁移，schema 仍为 36。

#### 12.105 审查批准单次授权（2026-11-18）

行为变化：批准页与审查包显示“尚未用于激活”或“已用于激活 <时间>（单次授权）”。激活器在写意图前先消费批准：一个批准只授权一次版本切换，切换失败也不会被复用，必须重新审查；过期后重新批准会重置为可再用一次。

验证：定向批准 9 项、激活 39 项；`npm test` 180 文件/1713 通过+1 跳过（1714）。无表/迁移，schema 仍为 36。

#### 12.106 审查批准记录声明授权效果（2026-11-18）

行为变化：批准决定自身记录 `effect="review_only"`（仅审查授权，允许按同一摘要复核一次切换），不再只靠回执字段表达授权范围；审查包透出该字段。缺该字段的旧决定仍显示为已批准历史，但激活复核与消费一律失败关闭，须等期限过后重新审查。手机端仍无激活/部署入口。

验证：定向批准 10 项、激活 39 项、手机改进 5 项；`npm test` 180 文件/1714 通过+1 跳过（1715）。无表/迁移，schema 仍为 36。

#### 12.107 扩展槽位加载期校验意图历史（2026-11-18）

行为变化：扩展槽位加载时逐级核对意图历史（首条从 0 起、相邻首尾相接），并要求快照的工件与批准摘要来自最后一条意图、已结算阶段必须带结算时间；被删改过的历史不再加载成“看起来正常”的台账，而是失败关闭。不比较宿主当前登记目标，宿主升级批准后旧历史照常读取。手机扩展页只读投影不变。

验证：定向扩展 4 文件/78 项；`npm test` 180 文件/1717 通过+1 跳过（1718）。无表/迁移，schema 仍为 36。

#### 12.108 重做只接受已拒绝候选（2026-11-18）

行为变化：候选重做登记与加载都要求被替代候选的决定是“拒绝”。有效批准或已过期批准不再构成重做依据——过期批准回到待审查后，须先明确退回才能生成重做版本；伪造的重做链在加载期失败关闭。手机端仍只读候选与决定，不提供重做入口。

验证：定向改进候选 22 项、批准 10 项；`npm test` 180 文件/1719 通过+1 跳过（1720）。无表/迁移，schema 仍为 36。

#### 12.109 失败评估证据可登记并阻断批准（2026-11-18）

行为变化：评估证据里存在 failed/skipped 检查时，证据照样登记并返回 `failed` 与计数，候选进入 `failed` 状态：手机列表摘要新增“评估失败 N”，详情页显示“状态 failed · 失败 N · 跳过 M（不能批准）”，并隐藏批准按钮（只保留退回）。批准接口与重启加载都要求证据全部通过，失败证据不能签发审查批准；失败候选退回后仍可登记重做版本。

验证：定向 6 文件/46 项；`npm test` 180 文件/1723 通过+1 跳过（1724）。无表/迁移，schema 仍为 36。

#### 12.110 工作区补丁批次加载期校验状态与阶段自洽（2026-11-18）

行为变化：补丁批次的构造与加载都要求批次状态与逐文件阶段自洽——`applied` 必须全部应用、`prepared` 必须全未应用、`applying` 必须是部分应用、中断态不得全部应用，处置结论只允许出现在中断态。篡改记录不再被加载成“看起来正常”的台账；崩溃窗口里“日志仍 `prepared` 但已登记回退结论”的既有形态保持合法。仍只登记结论，不替换文件、不操作 git。

验证：定向补丁台账 40 项；`npm test` 180 文件/1726 通过+1 跳过（1727）。无表/迁移，schema 仍为 36。

#### 12.111 在途任务固定绑定实际切换工件（2026-11-18）

行为变化：扩展槽位加载时，每份在途任务固定记录的 generation 必须对应一条激活/回退意图，且工件标识与摘要要与该次切换一致；篡改的固定记录不再被加载，避免宿主按不存在的版本运行任务。只读校验，不改写固定记录或快照。

验证：定向扩展 3 文件/49 项；`npm test` 180 文件/1727 通过+1 跳过（1728）。无表/迁移，schema 仍为 36。

#### 12.112 审查包页面显示授权效果（2026-11-18）

行为变化：手机与工作台审查页在批准态显示“授权效果 review_only”，与决定记录保持一致；缺该字段的旧记录显示“未声明（旧记录，不可用于激活）”。仍无批准/激活/部署入口。

验证：定向 2 文件/11 项；`npm test` 180 文件/1728 通过+1 跳过（1729）。无表/迁移，schema 仍为 36。

<a id="later-01-health-proposals"></a>

#### 12.113 LATER-01 健康事件自动改进提案（2026-11-27）

行为变化：宿主每次主动周期在普通建议调度后聚合当前观察失败。聚合键固定为 `source_kind + failure_state + error code`，持久记录只保存这三项、次数、时间、revision 与提案关联；事件标识、对象标识、账户、消息正文和原始错误均不进入健康改进记录或手机响应。

提案复用既有 `Suggestion`、`SuggestionPrompt` 与手机“健康检查”标签。持续故障重复 tick 或重启只返回 `already_proposed`；故障恢复后原提案过期，同一类别再次出现才新建下一 revision。策略暂停时不发布，静默时段和每日预算顺延；单周期最多新增 2 条，开放健康提案最多 20 条。健康提案的生命周期由健康服务负责，普通调度器的来源失效扫描不会误收。

本轮仍只提案，不生成代码候选、不修改配置或权限、不连接真实平台、不发送通知。schema 由 **68** 升至 **69**，新增 `health_improvement_incidents`。定向回归覆盖持续故障去重、跨重启、恢复与新 revision、静默顺延、预算/容量、手机可见和普通调度不误过期，共 5 个文件 70 项通过；按本轮小改动约定未重复运行全量。真实平台健康事件和统一常驻验收仍待后续批次。

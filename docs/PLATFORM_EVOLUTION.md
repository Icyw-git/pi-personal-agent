# 平台扩展与个人助理功能演进设计（E1）

更新：2026-11-16。E1 的已实施切片与验证记录按分组折叠保留；未完成工作统一维护在[路线图待办](DELIVERY_ROADMAP.md#pending-work)，审查修复优先。离线接缝可用不代表真实认证、MCP/Skill 传输、手机部署或生产常驻已经验收。

<details>
<summary>展开既有切片进展与完整边界说明</summary>

日期：2026-11-16。状态：**整体演进设计；E1-a 静态可信平台包、E1-b 本机接入状态查询、E1-c-1 账户认证策略协议与合成刷新/撤销、E1-d-1 旧 v16 `safe_ref` 修复与 social 核对一致性、E1-d-2 跨台账只读维护投影、E1-d-3 跨台账核对路由、E1-d-4 台账深链与维护页、E1-d-5 手机只读台账深链与维护投影路由、E1-d-6 手机查询式台账核对、E1-d-7 通知台账深链、E1-d-8 统一批准上下文只读投影、E1-d-9 邮件批准绑定纯检查、E1-d-10 邮件派发结果分类、E1-d-11 邮件结果通知安全参数、E1-d-12 邮件 intent-before-call 纯检查、E1-d-13 社交派发结果分类、E1-d-14 社交结果通知安全参数、E1-d-15 社交批准绑定纯检查、E1-d-16 社交 intent-before-call 纯检查、E1-d-17 课程上传结果分类、E1-d-18 课程提交/重交结果分类、E1-d-19 课程批准/期限绑定纯检查、E1-d-20 课程上传 intent-before-call 纯检查、E1-d-21 课程提交/重交 intent-before-call 纯检查、E1-d-22 跨 handler 共享账户派发锁、E1-d-23 类型化 ActionHandler 契约与 host 派发宿主（社交首个适配）、E1-d-24 课程上传/提交切换到类型化宿主、E1-d-25 邮件派发/核对切换到类型化宿主、E1-e-1 类型化入站来源绑定与持久去重、E1-e-2 宿主注入的有界轮询受理接缝、E1-f-1 离线 MCP/Skill 目录清单与校验、E1-f-2 public 只读 MCP 与合成知识 Skill 的离线运行时接缝、E1-f-3 离线版本差异、E1-f-4 资源就绪诊断、E1-f-5 public Skill 本机激活台账、E1-f-6 public MCP 本机启用/停用台账与 `callPublicMcp` 启用门、NEXT-09 切片 1/2 public MCP 传输显式启停与只读工具调用接缝、NEXT-08 切片 1 按服务的认证适配清单与离线就绪核对、NEXT-08 切片 2 认证会话接入统一派发复核、NEXT-08 切片 3 消息派发接入写认证门、M1-a 手机闭环、M1-b-1/2/3 WebAuthn 注册/断言/台账、M1-b-4 HTTP 认证、M1-b-5 登录 ceremony、M1-b-6 路由/TLS 配置、M1-c-1 飞书 v2 回调离线受理、M1-c-2 飞书回调签名/时限/重放/快速 ack 离线 HTTP 边缘、E1-g-1 live soak 计时接缝与单实例证据策略、E1-g-2 宿主触发的来源轮询调度与容量 backpressure、E1-d-26 三类批准统一消费（邮件与 social/课程内嵌批准在意图写入时同事务标记 `consumed_at`）、E1-d-27 内嵌批准绑定提升（批准人、账户主体、同意版本，social 另加批准自身期限）、E1-d-28 内嵌批准单次 nonce 绑定（批准签发时写入 private `approval_nonce` 引用，派发前核验存在性，旧批准失败关闭并可重新批准）、E1-d-29 内嵌批准 `policy_version` 绑定（host 外部写安全策略常量，缺失按旧批准拒绝，策略漂移返回 `approval_invalidated`）、E1-d-30 统一目标前置检查（四类台账只读投影，九项固定检查与固定顺序 blockers；不访问远端、不调用连接器、不写台账）、E1-d-31 类型化最终预览（四类台账统一只读行动卡，复用批准上下文与既有执行记录；不访问远端、不调用连接器、不创建批准、不写意图）、E1-d-32 手机只读行动卡路由（安全引用映射到同一最终预览，不批准、不派发、不写通知、不调用连接器）、E1-d-33 课程台账安全引用与手机课程行动卡（schema v24）已实施并通过 L0，NEXT-03 切片 1 social 与切片 2 课程提交的设备批准与独立派发后端接缝（schema v25/v26）已实施并通过 L0。E1-c 的真实策略验收、E1-d 的每动作共享接缝（统一批准上下文已由 E1-d-8 提供只读投影，邮件批准绑定检查已由 E1-d-9 提取，邮件结果分类已由 E1-d-10 提取，邮件结果通知参数已由 E1-d-11 提取，社交结果分类已由 E1-d-13 提取，社交结果通知参数已由 E1-d-14 接入共享构造，社交批准绑定检查已由 E1-d-15 提取，社交 intent-before-call 检查已由 E1-d-16 提取，课程批准/期限绑定检查已由 E1-d-19 提取，课程上传 intent-before-call 检查已由 E1-d-20 提取，课程提交/重交 intent-before-call 检查已由 E1-d-21 提取，批准绑定提升已由 E1-d-27 实施、内嵌批准 nonce 绑定已由 E1-d-28 实施、内嵌批准 `policy_version` 绑定已由 E1-d-29 实施、统一目标前置检查已由 E1-d-30 提供只读投影、类型化最终预览已由 E1-d-31 提供只读投影并已由 E1-d-32 开放到已认证手机、课程手机入口已由 E1-d-33 补齐）、E1-e 其余条目（真实飞书接入、真实轮询适配器与双向消息）、E1-f 其余条目（真实进程/网络适配器、private Skill 加载与真实 MCP 传输）、E1-g 其余条目（真实定时唤醒/常驻、长时资源与真实投递）、真实 HTTPS 监听/证书、飞书应用凭据/真实回调监听部署与 S1 为后续设计，不能据此宣称真实 WebAuthn/飞书、入站消息、MCP/Skill 启动、MCP 启用、private Skill 或真实内容加载、自我改进或生产常驻已经实现；E1-f-5 只登记 public Skill 的本机激活状态并门控合成知识载入，E1-f-6 只登记 public MCP 的本机启用状态并门控宿主注入的只读调用（不启动进程、不建连接、不读取内容、不改变 private Skill 加载），E1-d-5 只提供手机只读台账视图；E1-d-6 额外提供手机查询式核对，但仍不提供批准或重发；E1-d-7 只让通知深链携带台账类型，E1-d-8 只报告批准字段覆盖与漂移，E1-d-13 只提取社交派发结果映射且不改变社交批准模型，E1-d-14 只让社交结果通知复用同一安全参数构造，E1-d-15 只提取社交派发批准绑定检查且不改变其简化批准模型，E1-d-16 只提取社交派发意图回读检查且不改变其 `dispatching` 流程，E1-d-17 只提取课程上传结果分类且不改变上传意图/结算顺序，E1-d-18 只提取课程提交/重交结果与核验映射且不改变 `intent_recorded` 流程，E1-d-19 只提取课程批准/期限绑定检查且不改变批准规则、错误码或检查顺序，E1-d-20 只提取课程上传意图回读检查且不改变 `intent_recorded` 流程，E1-d-21 只提取课程提交/重交意图回读检查且不改变其 `intent_recorded` 流程，E1-d-22 只把 host 账户锁按计划账户注入课程上传/提交与社交派发且不改变检查顺序、错误码或批准规则，E1-d-23 只引入类型化处理器契约并把社交派发/核对接到 host 宿主、未改变检查顺序、错误码或批准模型，E1-d-24 只把课程上传/提交派发接到同一宿主且能力门与锁内检查顺序不变，E1-d-25 只把邮件派发/核对接到同一宿主且 `email.send` 能力门、批准消费与锁内检查顺序不变，E1-d-26 只统一批准消费时机且不提升批准模型，E1-d-27 只补齐内嵌批准的 actor/账户主体/同意版本（social 另加批准期限）且不引入 nonce/policy_version、不改变能力门或真实账户授权，E1-d-28 只让内嵌批准在签发时引用 host 生成的 private `approval_nonce` 对象并在派发前核验可用性，不单独维护 nonce 台账、不新增 `nonce_reused`、不引入 policy_version、不改变能力门或真实账户授权，E1-d-29 只要求内嵌批准携带当前 host 外部写策略版本并按缺失/漂移失败关闭（策略检查置于批准人之后、期限与 nonce 之前），不改变能力门、真实账户授权或派发顺序，E1-d-30 只提供本机解锁工作台的只读目标前置检查（单次读取、九项固定顺序、无连接器调用、无写入、未接入派发路径或手机路由），E1-d-31 只提供四类台账共用的只读最终预览（单次读取、复用批准上下文与既有执行记录、无连接器调用、无写入、未接入派发路径），E1-d-32 只把该预览经安全引用开放给已认证手机会话（复用既有深链解析与最终预览服务、无批准/派发/通知写入、无连接器调用；课程台账的手机入口由 E1-d-33 补齐），E1-d-33 只给课程上传/提交计划增加不透明 `safe_ref` 并让手机深链解析到既有最终预览（schema v24 只补可空列与部分唯一索引，旧行保持 NULL 并失败关闭，不回填猜测引用；无批准/派发/通知/nonce 写入、无连接器调用），NEXT-03 切片 1 只把 social 台账接入既有设备身份/用户验证/期限/一次性挑战并增加独立派发接缝（schema v25 重建 `approval_challenges` 以移除 `action_plans` 外键并补 `subject_kind`，旧行统一记为 `email_action`；挑战摘要绑定台账类型，邮件/社交挑战不能互用；不新增手机 HTTP 路由或页面，不提供课程设备批准，不从邮件设备批准推导其他台账已支持，也不改变能力门、真实账户授权或派发检查顺序），NEXT-03 切片 2 只把课程提交计划接入同一设备身份/用户验证/期限/一次性挑战并增加独立派发接缝（schema v26 再次重建 `approval_challenges` 以把 `subject_kind` 扩到 `course_submission`，旧行保留原主体；挑战绑定计划 revision、`plan_digest`、账户主体、nonce 与文件列表快照；批准与本机批准共用同一事务写入路径，派发复用既有账户锁/能力门/远端读取/基线比较/意图顺序；不新增手机 HTTP 路由或页面，不提供课程上传设备批准，不从邮件或 social 设备批准推导其他台账已支持，也不改变能力门、真实账户授权或派发检查顺序），M1-c-2 只提供进程内可调用的飞书回调边缘（v2 签名、5 分钟时间窗、进程内 nonce、大小/媒体类型/方法/路径边界与快速 ack），不启动监听、不 bind、不读证书、不接真实应用凭据、不签发批准；其 nonce 缓存不跨进程/重启且不能替代 `event_id` 持久去重，不改变能力门、派发检查或真实账户授权，E1-e-1 只提供宿主登记的来源绑定、同事务 Inbox 受理与持久去重且不接真实飞书/轮询/双向消息、不创建事务/批准/派发，E1-e-2 只提供宿主注入轮询器的单次有界受理接缝（整批预校验、失败停止、进程内游标）且不改接收理权限、不创建事务/批准/派发，E1-g-1 只给 live soak 运行器注入可替换运行时并补单实例/证据策略（默认仍是系统实现，仅覆盖计时、信号、RSS 与落盘），不开启真实常驻、定时唤醒、监听或推送，E1-g-2 只把宿主登记的已批准来源频率接到既有轮询与调度 tick（单向只读、无定时器、无模型、失败不自动重试），仍不覆盖真实轮询适配器、真实通知/推送或常驻，均不改变批准或派发权限。**

</details>

关联：[产品设计](PRODUCT_DESIGN.md) · [总体架构](ARCHITECTURE.md) · [连接器历史设计](CONNECTOR_PLATFORM.md) · [数据与接口契约](DATA_AND_API_CONTRACTS.md) · [隐私与行动安全](PRIVACY_AND_ACTION_SECURITY.md) · [开发工作流程](DEVELOPMENT_WORKFLOW.md) · [交付路线图](DELIVERY_ROADMAP.md)

## 1. 目标与非目标

目标：在已有个人助理闭环上完善平台接入、账户维护、行动恢复、消息受理、工具与知识资源管理及运行健康。平台扩展采用可审查、版本化、显式注册的包，减少组合根重复接线；功能演进仍围绕“输入 → 收集箱 → 事务 → 行动 → 回执/通知”，不以插件数量作为完成标准。

- 已有能力域的新平台：增加平台包、对应窄端口适配器和组合根注册，复用领域用例。
- 新能力域：先补 host 侧版本化协议、批准规则、预览和验收，再让平台包实现；不能用任意 payload 避开设计。
- 用户能区分已注册能力、账户连接状态、凭据元数据、真实认证、业务核验和通知送达。
- MCP 是执行传输，Skill 是知识资源；二者分别管理，不能授予账号或批准权限。

非目标：本批不安装第三方包、不实现热加载/脚本扫描、不更换 Pi/provider/提示词、不接真实飞书、不发消息或提交作业、不读真实凭据、不启动服务或改变系统设置。后续功能分期交付，不在本批建立所有空接口。

## 2. 本批执行契约

| 项目 | 约定 |
|---|---|
| 授权与等级 | 架构文档及离线实现；验证为 L0，真实集成和部署需单独点名 |
| 修改白名单 | 新增 `contracts/platform.ts`、`ports/platformPack.ts`、`application/platformPackRegistry.ts`、`application/platformStatusService.ts`；新增 Canvas/SMTP/fake-email 的平台包及对应测试；最小修改干净的 `connectorRegistry.ts`、`r8Canvas.ts`、`r7RealSend.ts`、`r7SendDemo.ts`；新增本文并在干净的总体架构文档增加引用 |
| 已有工作 | R9/R10、通知、迁移及路线图等已有改动保留，本批不覆盖、不操作索引 |
| 数据与权限 | 包只保存静态非秘密元数据；状态查询仅本机 actor，可读取指定 store 的账户/凭据元数据，不解引用 subject，不调用 SecretStore，不生成授权 |
| 进程与网络 | 无新增进程/监听/网络目的地；工厂只构造适配器，调用方法才可能联网。SMTP transport 仍由原入口在既有时机注入 |
| 旧 → 新 | 平台声明和工厂集中注册；已有服务 API、connector_id、manifest 内容、计划摘要、事件和 SQLite schema 保持；新增 `r8:canvas platforms` 本地查询 |
| 行为增强 | 注册后的 manifest 深度冻结，防止调用方修改能力数组；此前依赖运行时修改声明的调用会失败，需改为启动时显式选择声明 |
| 兼容与回退 | 不迁移数据；恢复入口旧构造方式即可移除平台包接线；已发生外部效果不能靠代码回退 |
| 验收 | 非法版本/重复包/重复 connector/错工厂返回值拒绝；注册零工厂调用；包隔离；状态查询错 actor、过期、撤销与无秘密出口；现有能力回归 |
| 停止条件 | 工作区文件归属冲突、能力或主机变化、真实凭据访问、需要数据迁移时停止该扩围并先记录依据 |

## 3. 当前进展与证据边界

当前 Git 基准为 `c8a70e7`，另有尚未提交的 R9/R10 等工作。旧设计文档的页首状态仍有早期描述，下表依据当前源码和已记录验收整理，不复制其中“无应用代码”“零真实上传”等过期结论。

| 能力 | 当前进展 | 仍需完善 |
|---|---|---|
| 领域与 Pi | 收集箱、事务、事实/遗忘、今日投影、public/private/projection、显式空 ResourceLoader | 工作台尚非生产宿主；完整本地模型与 Windows OS 边界需独立验收 |
| 工作台与设备 | Pi 本机/手机工作台、飞书资料连接器接缝、可选通知兼容层、已配对设备的合成挑战和批准 | 真实 WebAuthn、证书、移动访问、缓存及部署边界；飞书真实只读资料 |
| 邮件 | Gmail 离线只读、SJTU IMAP 点名只读、草稿/最终预览/派发/核对/通知；跨邮件/课程/social 的只读维护投影；曾完成一次点名 SMTP 发送，SMTP 接受与用户确认分别记录 | 长期认证维护、公共生命周期复用 |
| Canvas | 真实主体/课程读取；文件预检、上传计划/批准/派发；完成一次点名单文件真实上传 | 未真实提交/重交；二者维持独立能力和批准，不因上传已成功而开放 |
| 互动 | fake `social.react` 的目标状态、一次派发、核对和安全通知 | 仍仅 L0；批准与设备绑定、远端目标版本及恢复状态一致性需先补齐 |
| 调度 | occurrence 去重、建议、静默/预算、snooze/dismiss、摘要、安全通知与保留期只读计划；E1-g-2 宿主触发的一轮来源轮询与 tick 联动（频率、撤销、容量 backpressure） | 真实轮询适配器、真实通知、运行健康告警 |
| soak | 注入时钟的 7 天模拟；60 秒本机清醒测试；24 小时尝试中途停止，不能算有效 24h；E1-g-1 注入运行时覆盖睡眠后 deadline、gap 停止、关闭落盘失败、单实例与证据保留 | 真实定时唤醒/跨睡眠恢复、长时 RSS/句柄、真实投递与常驻 |
| 扩展管理 | ConnectorRegistry、CredentialVault、窄端口、离线 MCP/Skill 目录清单与校验（E1-f-1）、public 只读运行时接缝（E1-f-2）、离线版本差异（E1-f-3）、资源就绪诊断（E1-f-4）、public Skill 激活台账（E1-f-5）、public MCP 本机启用/停用台账与调用启用门（E1-f-6）、public 传输显式启停与只读工具调用接缝（NEXT-09 切片 1/2） | 仍无真实 MCP 进程、网络传输或 Skill 文件读取；运行时端口只接受宿主注入的内存替身；MCP 启用只门控宿主注入的只读替身调用，传输与调用同样只经 fake 宿主，不启动进程；Skill 激活只登记状态与门控合成知识载入 |

上述真实动作是历史授权的验收，不是后续重复执行许可。历史全量结果是 58 文件、561 通过、1 跳过；本批结果须重新运行后填入第 14 节。

### 3.1 从实际调用链发现的缺口

- `application/services.ts:createActionCenter` 仍依赖 `EmailConnector`；`contracts/action.ts` 的动作载荷仍是邮件。课程和 social 分别有计划、批准、意图和恢复实现，不能把名字通用当作引擎已统一。
- `entries/r8Canvas.ts` 重复构造读/上传适配器；`r7RealSend.ts` 各自拼 manifest 与 SMTP；认证策略、连接器和业务服务的组合缺少平台级所有者。
- `application/connectorRegistry.ts` 的能力/主机检查可以复用，但原 `require/list` 返回的对象可被运行时修改。manifest 声明不是 OS 网络拦截，实际适配器仍须执行出口规则。
- `adapters/pi/resourceLoader.ts` 的 Skill/extension 返回空；这是既有约束，不能为了接入平台打开全局扫描。
- 现有 R9 工作曾在 schema v16 内追加 `safe_ref`。旧 v16 数据根可能缺列；E1-d-1 已用迁移 v20 做条件补列、回填与不变式，并以最小旧库 fixture 验证。生产数据根仍未打开验证；已发布的 v16 迁移不回写。

## 4. 架构决策摘要

1. 先单包静态注册平台包，包工厂使用类型化依赖和返回值；不扫描目录、运行 npm 安装或动态 import 用户路径。
2. 平台包拥有声明与适配器构造；host 拥有 actor/account/consent、预览、批准、台账、调度和通知。包不是新的授权主体。
3. 保留 `ConnectorRegistry` 作为既有服务的能力门；平台注册表聚合其声明，业务服务不回读全局 registry。
4. 分阶段共享行动协议与纯辅助逻辑，保留邮件字节、上传文件、提交覆盖关系、互动目标状态各自的类型和验证。
5. 一个 pack 可包含多个 connector，账户继续绑定稳定 connector_id。包升级不意味着账户重新授权或批准自动继承。
6. 认证、入站、行动、通知通道、MCP 与 Skill 是不同扩展点；不使用万能 `execute(name, payload)`。
7. 运行时资源由组合根显式 start/stop；本批包工厂无连接、定时器或秘密读取，故不创建空的生命周期框架。

## 5. 分层与状态所有权

```text
组合根：选择审查过的包 + 固定版本 + 注入运行依赖
  → PlatformPackRegistry：包兼容性/唯一性/元数据快照
    → ConnectorRegistry：既有能力与主机上限
    → 类型化适配器工厂：Canvas read/upload、SMTP email 等
      → 既有业务服务：账户、读、草稿、批准、派发、核对

本机平台状态查询 → 账户及凭据元数据投影（不读取秘密、不联网）
后续入站来源 → 受理/去重 → Inbox → 事务/草稿 → 同一行动边界
后续 MCP bridge → 窄类型端口；Skill → 审核过的知识上下文
```

| 状态 | 所有者 | 包可做什么 |
|---|---|---|
| 包/协议版本与 connector 声明 | host 静态组合根与 registry | 提供审查过的 descriptor 和惰性工厂 |
| 账户/主体/同意/凭据元数据 | private store + account/vault 用例 | 通过已有窄接口使用，不自授 scopes |
| 密码/token | OS SecretStore，经 vault 限定作用域 | 仅获准适配器方法短时使用；不放 descriptor |
| 计划/批准/意图/回执 | 现有业务台账 | 返回业务结果，不自行消费批准或通知 |
| occurrence/Delivery/outbox | 现有 scheduler/notification | 复用，不新增第二套 retry/outbox |
| MCP/Skill 审核与启用快照 | 后续 host 资源管理 | 不能由外部内容或模型自行改写 |

## 6. E1-a：平台包契约与注册（本批）

`PlatformPackDescriptor` 为严格对象：`pack_id`、三段数字 `version`、`host_api_version=1`、`credential_storage=vault|ephemeral|none`、非空 `connectors[]`。connector 继续使用现有严格 manifest schema，禁止未知字段、通配主机和跨 service 能力。

`PlatformPack<Dependencies, Adapters>` 由 descriptor 与同步 `createAdapters(dependencies)` 构成。Adapters 是具备 `connector_id` 的命名适配器集合，保留实际窄端口类型和必要诊断方法；没有任意 JS/SQL/shell 或载荷透传协议。

注册流程：

1. `definePlatformPack` 校验 descriptor，复制并冻结嵌套声明；不调用工厂。
2. 组合根显式选择包；registry 再校验版本、包 id 和 connector id 全局唯一。相同 id 的两个版本不能同时激活，避免解析歧义。
3. `bind(pack, dependencies)` 仅接受本 registry 登记的同一包对象；工厂每次显式调用，不缓存带账户凭据的实例。
4. 返回集合须非空且每个适配器的 connector_id 属于该包；错绑定拒绝。工厂为受信宿主代码，这些检查不能隔离恶意工厂或撤回它已做的效果。
5. 构造后仍由既有服务检查账户和批准；声明能力不保证每个能力都有可直接调用的工厂方法，也不保证远端可用。

首批包：`canvas-sjtu`、`smtp-sjtu`、`fake-email`。Canvas 继续沿用 `canvas-readonly-v1` 标识及当前已存在的 `course.read/course.upload`；SMTP 保持 `email.send` 且无回执查询。fake-email 保留合成回执能力。旧端口/manifest 导出继续可用，未迁移的入口仍可直接使用 ConnectorRegistry。

新增平台流程：先确认同能力域的窄端口 → 核对官方只读接口/响应 → 编写 manifest + adapter + inert pack factory → 在指定组合根显式选择 → 合成正向/故障/出口测试 → 单独点名真实只读验收 → 再讨论独立写能力。新增平台不需要修改 registry 的 switch 或引入包路径执行。

## 7. E1-b：本机平台状态查询（本批新增功能）

新增 `PlatformStatusService.list(actor)`，结果按当前 registry 和当前数据根投影，不跨根搜索，不复制另一套账户真相。每个平台包含包版本、connector 声明以及已连接账户的状态、健康字段和凭据元数据状态。

- `vault`：按账户、connector 和 auth_kind 匹配凭据种类，区分 `missing / metadata_expired / metadata_present`；仅有效元数据的 read/write scope 计入布尔提示。
- `ephemeral`：显示 `runtime_required`，例如 SMTP 仍需本机运行时认证，不把无持久化密码误报为已认证。
- `none`：显示 `not_required`，只用于合成/无凭据包。
- `authentication` 与 `remote_subject` 恒标记 `not_checked`。保险库实体可能已被外部删除，远端令牌可能已撤销，均不能由元数据推断健康。
- 不输出 subject、正文、凭据 id/内容、过期 token、原始 scope 字符串或其他 private 对象；结果仅用于本机管理，不自动转发飞书。

`r8:canvas platforms` 展示 Canvas 当前数据根的该投影并在 finally 关闭 store；与其他现有本地查询一样会走 store 的常规打开路径，不将它描述为“绝不迁移”的原始数据库只读工具。本批只用临时 store 测试，不执行该命令访问真实数据根。

## 8. E1-c：账户维护与认证策略（后续）

不把 password、PAT、OAuth、二维码与浏览器会话硬套同一登录步骤。共用的是类型化状态协议：需要用户操作/待验证/可用/需重新认证/已撤销；具体 begin/complete/refresh/revoke/verifySubject 由每种策略实现支持子集。

- 统一账户维护投影：主体是否核对、凭据元数据、最近认证、需人工动作和只读诊断；不展示秘密。
- 缓存短期 token 的所有者为 broker 认证会话；按实际服务 expire 与安全余量刷新，失败保留 reauth_required，不全局设固定“30 分钟”。
- 同一账户可配置不同用途的凭据，但不能凭读取成功开放写；派发仍检查当前 consent 与已批准载荷。
- 首个真实新服务选飞书自建应用机器人，接口和 SDK 版本须先核验；App Secret/tenant token 不进入包描述、Skill 或通用 MCP 配置。
- 暂停/撤销停止新任务；在途动作保留 unknown 协调。进程内对象销毁不证明秘密内存物理擦除。

验收：合成 refresh/过期/撤销、subject 改变、同账户不同 scope、认证失败不读秘密、不触发外部写；真实验收单列。

后续任务：见路线图 **NEXT-08**（真实适配准备与派发接缝）、**GATE-02/GATE-04**（点名真实接入），不重复维护勾选状态。**NEXT-08 切片 1** 已补按服务的认证适配清单与离线就绪核对（§10.22），**切片 2** 已把认证会话接入统一派发复核（§10.23），**切片 3** 已让 `message.send` 派发在消息服务上直接注入同一认证门（§10.24，默认组合不注入），三者都只检查声明/进程内会话，不代表真实认证已执行。正式宿主还可用配置中的 `feishu_oauth` 和 `--feishu-oauth` 启动 PKCE 授权，App Secret 从本机隐藏输入，授权快照写入 Windows 凭据管理器并在普通重启后恢复；合成回环回归通过，真实授权仍待 GATE-04。

<details>
<summary>展开 E1-c 已实施记录与验收证据</summary>

### 8.1 E1-c-1：账户认证策略协议与合成刷新/撤销（2026-11-15，已实施）

实现文件：

- `contracts/auth.ts`：五种会话状态、能力子集、读写用途、主体核对状态、稳定诊断与维护视图；视图不含令牌、主体原文或凭据标识。
- `ports/authStrategy.ts` + `adapters/fake/fakeAuthStrategy.ts`：策略端口与合成密码/OAuth 策略；令牌为 `synthetic-secret-*` canary，只用于证明不泄漏。
- `domain/authSession.ts`：期限、刷新余量、读写用途授权与账户阻断的纯判定。
- `application/accountAuthService.ts`：begin → complete → verifySubject → ready；refresh 失败/过期/主体改变转 reauth_required；revoke 终态；账户维护投影。
- `application/services.ts` 增加 `createAccountAuthService`；`contracts/ids.ts` 增加 `auth_session` 标识。

行为边界：

- 会话与短期令牌只保存在 broker 进程内存；本批不新增表，schema 仍为 v20。进程重启后不会恢复 ready，必须重新认证。
- 每个策略声明自己的 challenge/session 期限和 refresh 余量（合成密码 4 小时且无刷新；合成 OAuth 15 分钟、余量 3 分钟），服务没有全局固定刷新时长。
- `read` 与 `write` 会话按用途严格分离；读取就绪不产生写授权。账户暂停/过期/撤销会阻断新认证与已有会话授权，但不回滚在途外部动作；后者仍按原 unknown 查询/核对流程处理。
- 本批不读取 SecretStore、不调用连接器或网络、不写账户/凭据/活动表；维护投影的 `authentication` 只在合成策略就绪时显示 `synthetic_strategy`，不代表真实远端认证。
- 未接入现有邮件/课程/social 派发；派发仍检查当前 consent、批准、载荷与账户状态。真实验证单列。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- `npm test -- test/application/accountAuth.test.ts test/adapters/fakeAuthStrategy.test.ts`：2 文件、14 项通过。
- `npm test`：74 文件、694 项通过、1 项跳过，共 695 项。
- `git diff --check`：通过（仅有既存行尾转换提示）。

| 规则/需求 | 实际文件与符号 | 验证方式 | 结果/等级 | 未覆盖或刻意未做 |
|---|---|---|---|---|
| 统一状态协议与策略能力子集 | `contracts/auth.ts`、`ports/authStrategy.ts`、`AccountAuthService` | 重复策略/缺实现拒绝；三步状态迁移 | 通过 / L0 | 真实 OAuth/二维码/PAT 策略 |
| 按服务期限与余量刷新 | `domain/authSession.ts`、`FakeAuthStrategy` | 11 分钟不刷新、12 分钟刷新一次、15 分钟过期 | 通过 / L0 | 真实服务 `expires_in` 核验 |
| refresh 失败保留 reauth_required | `AccountAuthService.refresh` | 失败注入后状态与诊断；再次 refresh 拒绝 | 通过 / L0 | 远端 refresh token 轮换撤销 |
| subject 改变停止使用 | `verifySubject` 与指纹比较 | 合成主体切换后 `subject_changed`、授权清零 | 通过 / L0 | 真实远端 subject 接口 |
| 同账户读写隔离 | `authAuthorization`、维护投影 | 读就绪写 false，写就绪读 false | 通过 / L0 | 派发侧接入认证会话 |
| 暂停/撤销停止新任务 | `assertAccountActive`、状态投影 | pause/resume/revoke 后的授权与错误码 | 通过 / L0 | 在途 unknown 的真实协调演练 |
| 秘密不进入视图/日志/数据库 | 进程内 `material`、canary 令牌 | 返回值/日志无 `synthetic-secret`；对象/活动计数不变；fetch 未调用 | 通过 / L0 | 内存转储/进程崩溃核验、物理擦除 |
| 维护投影不展示敏感元数据 | `AccountAuthMaintenanceEntry` | 凭据类别/过期可见；凭据 id、scope、主体不可见 | 通过 / L0 | 真实凭据库与 UI |

</details>

## 9. E1-d：行动与工作台功能完善（后续优先）

未完成部分见[统一功能待办](DELIVERY_ROADMAP.md#pending-work)：**NEXT-03** 的 social、课程提交与[单文件合成课程上传设备批准](DATA_AND_API_CONTRACTS.md#mobile-course-upload-l0)均有离线证据，真实手机与课程接入仍待验收。**NEXT-02** 四类台账派发侧已接入统一最终预览与目标前置检查；**NEXT-05** 事实与偏好的工作台入口已完成离线 L0 切片（§10.15，schema 仍 30），剩余边界为宿主同源 POST 路由、真实设备/passkey 验收与远端删除/撤销；**NEXT-06** 本机回顾已完成确定性 L0 切片（§10.16）、策略调度的计数摘要投递（§10.17）、手机端只读回顾页（§10.18）与宿主触发的有界调度 tick（§10.19，schema 仍 30），剩余边界为真实本地模型、OS 定时唤醒与真实通道投递（tick 本身由宿主按节拍调用，不内置 timer）；**NEXT-09** public MCP 传输生命周期与只读工具调用已完成离线接缝（§10.20、§10.21，schema 仍 30），剩余边界为真实进程/网络执行、真实 MCP 握手与真实工具调用；**NEXT-08** 按服务的认证适配清单与离线就绪核对已完成切片 1（§10.22），认证会话接入统一派发复核已完成切片 2（§10.23，schema 仍 30，默认组合不注入门），`message.send` 派发接入同一认证门已完成切片 3（§10.24，消息服务可选注入、门在只读校验后与意图事务前运行，schema 仍 30），剩余边界为真实策略核验与真实认证执行。先完成最高优先级审查修复；共享接缝保持每动作独立 schema、权限和错误码。

<details>
<summary>展开 E1-d 设计分解、已实施切片与验收证据</summary>

先补现有差异，再抽共用执行步骤。不能直接把三种台账搬到一个通用 JSON 表。

1. 用旧 store fixture 解决 v16 兼容问题；检查 social 的 unknown 核对后 plan/dispatch 状态一致性。（E1-d-1 已实施，见 9.1）
2. 统一批准上下文要求：actor、账户 subject、对象版本、最终载荷、policy/consent、revision、期限和单次 nonce。social 的 local_user 简化模型不能直接开放真实平台；手机入口只复用已验证的设备协议。（E1-d-8 已实施只读投影：按台账报告八类字段的来源、缺失与漂移，不补写、不放宽；E1-d-27 已把内嵌批准的 actor/账户主体/同意版本与 social 批准期限纳入派发检查，单次 nonce 已由 E1-d-28 以批准绑定的 private 对象引纳入（§9.28），`policy_version` 已由 E1-d-29 以 host 策略常量纳入（§9.29））
3. 提取纯的期限/绑定检查、intent-before-call、结果分类和安全通知参数构造；每次只切换一个用例，保留事件顺序和错误码。（E1-d-9 已对邮件派发提取批准状态/绑定/批准人/期限/nonce/摘要纯检查并保持错误码；E1-d-10 已提取邮件派发结果分类；E1-d-11 已提取邮件结果通知安全参数与关注规则；E1-d-12 已把 intent-before-call 提取为邮件调用前的纯检查；E1-d-13 已提取社交派发结果分类；E1-d-14 已让社交结果通知复用同一安全参数构造；E1-d-15 已提取社交批准绑定纯检查；E1-d-16 已提取社交 intent-before-call 纯检查；E1-d-17 已提取课程上传结果分类；E1-d-18 已提取课程提交/重交结果与核验映射；E1-d-19 已提取课程上传/提交批准状态、revision/摘要与期限纯检查；E1-d-20 已提取课程上传 intent-before-call 纯检查；E1-d-21 已提取课程提交/重交 intent-before-call 纯检查；其余共享接缝仍属后续）
4. 增加类型化 `ActionHandler`：各动作保留 codec/canonicalization、最终预览、目标前置检查、execute/query；host 负责锁、批准消费和持久意图。锁按账户跨 handler 共享，不在各中心创建互不相识的锁。（E1-d-22 已把 host 账户锁注入课程上传、提交/重交与社交派发；邮件原本已由组合根注入；E1-d-23 已定义类型化 `ActionHandler` 契约与 host 派发宿主，并先切换社交派发/核对；E1-d-24 已把课程上传与提交/重交切换到同一宿主；E1-d-25 已把邮件派发/核对切换到同一宿主；最终预览已由 E1-d-31 提供四类台账共用的只读投影（§9.31），派发路径尚未采用；手机只读行动卡路由已由 E1-d-32 提供（§9.32）；目标前置检查已由 E1-d-30 提供只读投影（§9.30），派发路径尚未采用；批准消费已由 E1-d-26 以共享规则统一；内嵌批准绑定提升已由 E1-d-27 实施；内嵌批准 nonce 绑定已由 E1-d-28 实施；内嵌批准 `policy_version` 绑定已由 E1-d-29 实施）
5. 工作台提供跨邮件/课程/social 的维护投影，执行/核验/通知分列，支持“核对 unknown”但不提供自动重发。深链映射到真实台账类型，避免把 social 当作邮件 action_plan 查询。（E1-d-2 已实现只读聚合视图，E1-d-3 已实现按真实台账路由的核对入口，E1-d-4 已实现本地台账深链与维护页，E1-d-5 已实现手机只读维护投影与深链路由，E1-d-6 已实现手机查询式核对，E1-d-7 已让结果通知深链携带台账类型，E1-d-8 已提供统一批准上下文只读投影，见 9.2–9.8；统一批准规则仍属后续）

验收：相同计划最多一次调用、写意图失败零调用、unknown 只 query、跨 handler 同账户串行、正文/附件字节/覆盖关系与旧实现一致、旧计划重启恢复。批准规则提升属于行为变化批次，纯提取与其分开。

### 9.1 E1-d-1：旧 v16 `safe_ref` 修复与 social 核对一致性（2026-11-15，已实施）

实现文件：

- `infrastructure/sqlite/migrations.ts` 迁移 v20：仅当 `social_react_plans` 缺少 `safe_ref` 时补可空列，按内部 `plan_id` 的 SHA-256 前 32 位回填 `action_ref_legacy_*`，再补唯一索引与插入/更新触发器；新库或已修复库无操作，不回写历史迁移。
- `contracts/common.ts`：`DOMAIN_DB_SCHEMA_VERSION = 20`。
- `application/socialReactService.ts:applyReconcile`：核对结果为 `verified` 且计划为 `succeeded` 时，派发记录同时离开 `unknown` 进入 `succeeded`，不再出现计划成功、派发未知的矛盾台账。
- `test/application/legacySocialSchema.test.ts`（3 项）与 `test/application/socialReact.test.ts` 的一致性回归。

行为边界：SQLite 不能给既有表补 `NOT NULL`，旧库列保持可空，由触发器拒绝空引用；新库仍使用 v16 原始约束。回填只使用内部标识哈希，不读取正文或远端对象。迁移只修复结构，不重发、不重算摘要、不清理 `unknown`，也不替代生产库副本恢复演练。测试使用最小旧库 fixture，未打开真实数据根。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- `npm test -- test/application/legacySocialSchema.test.ts test/application/socialReact.test.ts`：2 文件、25 项通过。
- `npm test -- test/application/webAuthnDevice.test.ts test/application/webAuthnLogin.test.ts test/application/feishuInbound.test.ts`：3 文件、21 项通过（迁移测试已提升到 v20）。
- `npm test`：72 文件、680 项通过、1 项跳过，共 681 项。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 旧 v16 缺列可直接打开 | v20 条件补列与回填 | 旧库 fixture 打开并读取 2 条计划 | 通过 / L0；生产库未打开 |
| 回填稳定且不重复 | `plan_id` 哈希生成 `action_ref_legacy_*` | 重启前后一致与唯一冲突测试 | 通过 / L0 |
| 旧库继续拒绝空引用 | 插入/更新触发器 | NULL 更新被拒绝 | 通过 / L0；列本身仍可空 |
| 新库约束不回退 | 有列时 v20 无操作 | PRAGMA 检查 NOT NULL 且无触发器 | 通过 / L0 |
| 计划与派发结论一致 | `applyReconcile` 同步派发状态 | unknown→verified 与旧不一致 fixture 回归 | 通过 / L0；不自动重发 |
| 迁移可前进 | v20 只加不减 | WebAuthn/飞书迁移测试升至 v20 | 通过 / L0 |

### 9.2 E1-d-2：跨台账只读维护投影（2026-11-15，已实施）

实现文件：

- `contracts/maintenance.ts`：`ActionLedgerKind`、`LedgerMaintenanceEntry`、`LedgerAttentionReason`、`CrossLedgerMaintenanceView`；固定 `resend_supported` 与 `automatic_retry_supported` 为 `false`。
- `application/actionMaintenanceService.ts`：一次只读事务内分别读取邮件、课程上传、课程提交与 social 台账，按计划主键聚合并排序；邮件/social 关联最新 Delivery，课程上传按文件派发取最严重状态。
- `application/workbenchService.ts:getLedgerMaintenance`：要求工作台已解锁并绑定 actor；`services.ts` 组合根注入。
- `ports/logger.ts`：新增命令名 `getLedgerMaintenance`。
- `test/application/ledgerMaintenance.test.ts`（8 项）。

行为边界：

- 只读：不新增表或字段，`DOMAIN_DB_SCHEMA_VERSION` 仍为 **20**；不写台账/活动、不调用连接器、不发通知、不读取对象正文。
- 执行、核验、通知分列；原因包括 `unknown_result`、`failed_result`、`intent_unsettled`、`verification_*` 与 `notification_failed`。
- 每个条目保留真实台账主键：课程与 social 按各自 `plan_id` 查派发，不冒充邮件 `action_plan`。
- 课程上传按文件最严重状态聚合（`unknown > intent_recorded > failed > succeeded`），全部成功不出现；课程提交读取单条派发。
- `allowed_actions` 仅为能力提示：邮件/social 可提示 `reconcile` 与 `retry_notification`，课程为空；本批没有统一核对/重发入口，也没有自动重试。
- 未解锁返回 `unauthenticated`，其他 actor 返回 `actor_mismatch`；本批不提供深链或手机页面。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- `npm test -- test/application/ledgerMaintenance.test.ts`：1 文件、8 项通过。
- `npm test`：75 文件、702 项通过、1 项跳过，共 703 项。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 跨四类台账合并 | `ActionMaintenanceService.viewInTransaction` | 空库、邮件、课程上传/提交、social 各用例 | 通过 / L0；未见真实数据根 |
| 执行/核验/通知分列 | 条目字段与原因列表 | unknown+通知失败、成功+未核验 | 通过 / L0 |
| 课程多文件聚合 | 最严重状态与逐原因 | unknown+failed+succeeded 及全成功 | 通过 / L0；无统一核对入口 |
| 不冒充邮件台账 | 课程/social 使用自身 plan_id | social 条目 ledger/action_type 断言 | 通过 / L0；深链未实现 |
| 不重发/不自动重试 | 固定 false 与空能力提示 | 返回标志、原因与 allowed_actions | 通过 / L0；核对仍走各服务 |
| 只读且不泄漏正文 | 单次 `store.read` | canary 不在视图/日志；台账/活动/连接器计数不变 | 通过 / L0；生产库未打开 |
| 工作台解锁门 | `getLedgerMaintenance` | 未解锁、解锁后、错 actor | 通过 / L0；手机路由未接 |

### 9.3 E1-d-3：跨台账核对路由（2026-11-15，已实施）

实现文件：

- `contracts/maintenance.ts`：`LedgerReconcileInput`、`LedgerReconcileState`、`LedgerReconcileResult`、`LedgerReconcileUnsupportedReason`。
- `application/ledgerReconcileService.ts`：按显式 ledger 路由；邮件调用 `ActionService.reconcile`，social 调用 `SocialReactService.reconcile`，课程上传/提交返回 `unsupported`。`record_id` 严格校验 1–256 字符且不含控制字符。
- `application/workbenchService.ts:reconcileLedgerItem`：要求工作台已解锁并绑定 actor；`services.ts` 组合根注入邮件核对器，可选注入 social 核对器。
- `ports/logger.ts`：新增命令名 `reconcileLedgerItem`。
- `test/application/ledgerReconcile.test.ts`（7 项）；`test/support/harness.ts` 增加合成 social 中心与连接器装配。

行为边界：

- 只把 unknown/未确认记录路由到既有核对方法，不派发、不重发、不切换通道；邮件回执与 social 目标状态各由原服务查询并按其原有事务更新本地记录。
- 不新增表或字段，`DOMAIN_DB_SCHEMA_VERSION` 仍为 **20**；课程台账没有统一核对方法，明确返回 `no_unified_reconcile`，不调用任何连接器。
- 不跨台账借 id：social 台账不查询邮件计划，邮件台账也不查询 social；主键只在指定台账内解析。
- social 核对器未注入时返回 `social_reconciler_unavailable`，不静默降级为其他台账或不完整成功。
- 结果只含安全状态、核验、执行码、通知状态与时间；不复制邮件正文/收件人、social 目标对象/载荷、课程文件或附件字节。
- 未解锁返回 `unauthenticated`，其他 actor 返回 `actor_mismatch`；不提供手机路由、深链、自动重试或重发。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- `npm test -- test/application/ledgerReconcile.test.ts`：1 文件、7 项通过。
- `npm test`：76 文件、709 项通过、1 项跳过，共 710 项。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 按真实台账核对 | 显式 ledger switch | 邮件 unknown → reconciled/succeeded | 通过 / L0；各服务独立事务 |
| unknown 只查询 | 路由到既有 reconcile | 邮件/社交 query 各 1 次 | 通过 / L0；不自动重发 |
| social 不重复 react | 不调用 react 入口 | `reactCount` 保持 1、query 1 | 通过 / L0；目标状态查询 |
| 课程明确不支持 | `no_unified_reconcile` | 上传/提交两项均 unsupported，连接器计数 0 | 通过 / L0；无统一核对方法 |
| 不跨台账借 id | 不捕获后回退其他台账 | social 台账查邮件 id → `precondition_failed`，查询 0 | 通过 / L0 |
| 缺少 social 核对器 | `social_reconciler_unavailable` | 直接构造无 social 的路由器 | 通过 / L0；不静默降级 |
| 输入严格 | 1–256 字符、拒绝控制字符 | 未知 ledger 与控制字符 → `invalid_request` | 通过 / L0 |
| 解锁与 actor 绑定 | `reconcileLedgerItem` 前置检查 | 未解锁 → `unauthenticated`；错 actor → `actor_mismatch` | 通过 / L0；手机路由未接 |
| 结果不泄漏正文/目标 | 仅返回安全状态字段 | 精确字段集与目标 id canary 断言 | 通过 / L0 |
| 无 schema 变化 | 无新表/字段 | 类型检查、构建与全量回归 | 通过 / L0；未打开生产库 |

### 9.4 E1-d-4：台账深链与维护页（2026-11-15，已实施）

实现文件：

- `contracts/maintenance.ts`：`LedgerLinkInput`、`LedgerLinkSummary`、`LedgerLinkResult`、`LedgerLinkUnsupportedReason`（E1-d-33 已移除 unsupported 分支）；摘要只含安全状态，不含正文、目标对象、附件或批准材料。
- `contracts/schemas.ts`：`workbenchLedgerLinkInputSchema`（台账枚举 + 1–256 字符、拒绝控制字符的引用）。
- `ports/domainStore.ts` 与 SQLite 实现：新增只读 `findSocialReactPlanBySafeRef`，复用既有 `safe_ref` 唯一索引，不新增 schema。
- `application/ledgerLinkService.ts`：解锁后按显式台账把不透明引用映射到真实记录；邮件用 `findActionPlanBySafeRef`，social 用 `findSocialReactPlanBySafeRef`；课程上传/提交当时明确 `course_ledger_has_no_safe_ref`（E1-d-33 起改为按自身引用解析，见 §9.33）。
- `application/workbenchPage.ts`：快照新增 `ledger_maintenance` 分区（`Ledger Maintenance`），新增 `renderLedgerLinkPage`；页面仍无脚本、表单或外部资源，文本一律转义。
- `application/workbenchService.ts`：新增 `resolveLedgerLink` 与 `getLedgerLinkPage`，均要求工作台已解锁并绑定 actor；`services.ts` 组合根注入。
- `ports/logger.ts`：新增命令名 `resolveWorkbenchLedgerLink`。
- `test/application/ledgerLink.test.ts`（9 项）。

行为边界：

- 深链只携带 `ledger` + `link_ref`；真实 `record_id` 只在解锁后由服务映射返回，不写入链接、页面或日志。
- 只读：不核对、不批准、不派发、不重发、不发通知；不新增表或字段，`DOMAIN_DB_SCHEMA_VERSION` 仍为 **20**。
- 台账身份显式：邮件引用不会在 social 台账解析，反之亦然；跨台账引用返回 `precondition_failed`，连接器查询次数为 0。
- 课程台账没有安全引用，明确返回 `unsupported`，不猜测其他台账、不回退为邮件计划查询。（E1-d-33 已为课程计划补 `safe_ref`，现由同一路由解析到课程最终预览，见 §9.33。）
- 页面只显示台账、安全引用、动作类型、计划/派发状态、核验、通知、关注标记与时间；不显示邮件主题/正文/收件人、social 目标对象/载荷、课程文件或附件字节。
- 未解锁返回 `unauthenticated` 或只返回锁定页；其他 actor 返回 `actor_mismatch`；不提供手机路由。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- `npm test -- test/application/ledgerLink.test.ts`：1 文件、9 项通过。
- `npm test`：77 文件、718 项通过、1 项跳过，共 719 项。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 深链映射到真实台账 | 显式 ledger + 各自 safe_ref 查询 | 邮件/social 引用各自解析到对应 plan_id | 通过 / L0；不跨台账 |
| 引用不含私密内容 | 链接仅 `ledger` + `link_ref` | 摘要字段集与正文/收件人/目标 canary 断言 | 通过 / L0 |
| 不跨台账借引用 | 邮件引用在 social、social 引用在邮件均拒绝 | 两向查询 → `precondition_failed`，连接器 0 | 通过 / L0 |
| 课程明确 unsupported | `course_ledger_has_no_safe_ref` | 上传/提交两项均 unsupported，连接器 0 | 通过 / L0；无 safe_ref（E1-d-33 起改为可解析） |
| 只读且无副作用 | 单次 `store.read` | 连接器 send/query/react 均为 0 | 通过 / L0；不核对不重发 |
| 页面不泄漏私密字段 | 安全摘要渲染与转义 | 锁定 401、解锁 200；正文/收件人/plan_id 不在页面 | 通过 / L0 |
| 维护页可见 | 快照 `ledger_maintenance` 分区 | unknown 邮件进入视图，页面含 `Ledger Maintenance` | 通过 / L0 |
| 输入严格 | 台账枚举 + 1–256 字符、拒绝控制字符 | 未知台账与控制字符 → `invalid_request` | 通过 / L0 |
| 解锁与 actor 绑定 | `resolveLedgerLink`/页面前置检查 | 未解锁 → `unauthenticated`；错 actor → `actor_mismatch` | 通过 / L0；手机路由未接 |
| 无 schema 变化 | 复用 `safe_ref` 唯一索引 | 类型检查、构建与全量回归 | 通过 / L0；未打开生产库 |

### 9.5 E1-d-5：手机只读台账深链与维护投影路由（2026-11-15，已实施）

实现文件：

- `application/support.ts`：新增 `requireLedgerReadActor`，只读台账允许本机或已验证的已配对设备 actor；不授予核对、批准或派发。
- `application/actionMaintenanceService.ts` / `application/ledgerLinkService.ts`：`getView` 与 `resolve` 改用只读 actor 检查，投影与摘要字段不变。
- `application/mobileHttpHandler.ts`：新增 `MobileLedgerAccess` 窄接口与两条只读路由；会话由 `MobileHttpBoundary` 验证，设备 actor 由宿主按会话 `device_id` 构造，不读取路径或请求体自报身份。
- `application/services.ts`：组合根复用同一 `ActionMaintenanceService` / `LedgerLinkService`，向手机处理器注入 `mobileLedger`。
- `test/application/mobileHttpHandler.test.ts`：新增 1 项路由测试；既有测试同步注入窄接口。

路由与行为：

- `GET /mobile/ledger/maintenance`：返回 `CrossLedgerMaintenanceView`，仍固定 `resend_supported=false`、`automatic_retry_supported=false`；只含安全状态。
- `GET /mobile/ledger/{ledger}/{link_ref}`：按显式台账解析 `safe_ref` 并返回 `LedgerLinkResult`；课程台账当时返回 `unsupported` 与 `course_ledger_has_no_safe_ref`。（E1-d-33 起课程台账按自身 `safe_ref` 解析，不再返回 `unsupported`。）
- 两条路由都要求有效手机会话；未认证返回 401。跨台账引用返回 `precondition_failed`，未知台账返回 `invalid_request`，畸形路径返回 404。
- 只读：不核对 unknown、不批准、不派发、不重发、不发通知、不调用连接器；不新增表或字段，schema 仍为 **21**。
- 响应与日志不含邮件正文/收件人、social 目标、课程文件或附件；`record_id` 只在认证后映射返回，不进入深链本身。
- 手机核对、统一批准上下文不在本切片；E1-d-6 另行提供手机查询式核对，E1-d-7 另行提供通知台账深链，E1-d-8 另行提供本地只读批准上下文（§9.8），本切片不改变任何写权限。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- `npm test -- test/application/mobileHttpHandler.test.ts`：1 文件、5 项通过。
- `npm test`：82 文件、760 项通过、1 项跳过，共 761 项。本切片新增 1 项。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 手机可见跨台账维护摘要 | `GET /mobile/ledger/maintenance` | 认证后返回 1 条 `dispatch_intent` 邮件，计数器与固定标志正确 | 通过 / L0；只读 |
| 深链按真实台账解析 | `GET /mobile/ledger/{ledger}/{ref}` + 既有服务 | 邮件 safe_ref 解析到 plan_id；课程 unsupported（E1-d-33 起可解析） | 通过 / L0；不跨台账 |
| 不跨台账借引用 | 复用 E1-d-4 路由 | 邮件引用交 social → 409 `precondition_failed` | 通过 / L0；连接器 0 |
| 身份只来自已验证会话 | 会话 `device_id` → `pairedDeviceActor` | 无 Cookie → 401；路径不参与身份 | 通过 / L0；构造器不接受客户端 actor |
| 输入与路径严格 | 既有 schema + 路径解码 | 未知台账 → 400；畸形百分号路径 → 404 | 通过 / L0 |
| 不泄漏私密载荷 | 安全摘要 + 转义 JSON | 正文 canary 不在维护视图或深链响应 | 通过 / L0；页面/日志未变 |
| 只读无外部效果 | 仅调用只读服务 | send/query 计数均为 0 | 通过 / L0；不核对不重发 |
| 无 schema 变化 | 复用现有台账与 safe_ref | 类型检查、构建与全量回归 | 通过 / L0；未打开生产库 |

### 9.6 E1-d-6：手机查询式台账核对（2026-11-15，已实施）

实现文件：

- `application/support.ts`：沿用 `requireActionActor`，核对与派发采用同一类 actor 白名单（本机或已配对设备），不新增自报身份入口。
- `application/actionService.ts` / `application/socialReactService.ts`：`reconcile` 的 actor 检查从仅本机改为允许本机或已配对设备；方法体仍只查询远端、更新回执/派发与安全通知，不调用 `send`/`react`。
- `application/ledgerReconcileService.ts`：统一核对入口接受同一 actor 白名单，台账隔离与 unsupported 语义不变。
- `application/mobileHttpHandler.ts`：`MobileLedgerAccess` 增加 `reconcile`；新增 `POST /mobile/ledger/reconcile`，会话由 `MobileHttpBoundary` 验证（含同源 Origin 与 CSRF），设备 actor 由会话 `device_id` 构造。
- `application/services.ts`：共享同一个 `LedgerReconcileService`，同时供工作台与手机窄接口使用。
- `test/application/mobileHttpHandler.test.ts`、`test/application/ledgerReconcile.test.ts`：新增手机路由与 device actor 核对测试。

路由与行为：

- `POST /mobile/ledger/reconcile`，请求体 `{ ledger, record_id }`；`record_id` 来自已认证维护视图或深链详情，长度 1–256 且拒绝控制字符。
- 邮件走 `ActionService.reconcile`，social 走 `SocialReactService.reconcile`；两者都只查询既有台账，按原逻辑更新回执/派发与安全通知，不重发、不换通道。
- 课程上传/提交明确 `unsupported` 与 `no_unified_reconcile`；跨台账 id 返回 `precondition_failed`；未知台账或非法输入 `invalid_request`；未认证 401、缺 CSRF/错 origin 403。
- 低敏控制面 actor 仍被拒绝；手机路由不能用路径或请求体自报 actor。
- 结果只含台账类型、真实主键、执行/核验/通知状态、执行码与时间；不含邮件正文/收件人、social 目标或载荷、课程文件。
- 不新增表或字段，schema 仍为 **21**；不改变批准、派发、重发或通知重试规则。通知深链见 §9.7；统一批准上下文只读投影见 §9.8；内嵌批准绑定提升见 §9.27；内嵌批准 nonce 绑定见 §9.28。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- `npm test -- test/application/ledgerReconcile.test.ts test/application/mobileHttpHandler.test.ts`：2 文件、15 项通过。
- `npm test`：82 文件、763 项通过、1 项跳过，共 764 项。本切片新增 3 项。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 手机可核对 unknown 而不重发 | `POST /mobile/ledger/reconcile` + 既有 reconcile | 邮件 dispatch_intent → 1 次 query、0 次 send，结果 `unknown/unverified` | 通过 / L0 |
| social 只查询目标状态 | social reconcile actor 放宽 | 设备 actor 核对 social → 1 次 query、react 仍为 1，结果不含目标 id | 通过 / L0 |
| 身份仍来自已验证会话 | 会话 `device_id` → `pairedDeviceActor` | 无 Cookie 401；路由不接受客户端 actor | 通过 / L0 |
| CSRF 与同源 | 复用 `MobileHttpBoundary.authenticate` | 缺 CSRF 403、缺 origin 403 | 通过 / L0；无监听/TLS |
| 不跨台账借 id | 复用 E1-d-3 路由 | 邮件 id 交 social → 409，social query 0 | 通过 / L0 |
| 课程保持 unsupported | 既有台账判断 | `course_upload` → `no_unified_reconcile`，连接器 0 | 通过 / L0 |
| 低敏控制面不能核对 | 统一 actor 白名单 | `control_plane` actor → `forbidden`，连接器 0 | 通过 / L0 |
| 无 schema/权限扩张到写 | 只复用查询式核对 | 类型检查、构建、全量回归 | 通过 / L0；不批准不派发 |

### 9.7 E1-d-7：通知台账深链（2026-11-15，已实施）

实现文件：

- `contracts/action.ts`：新增 `ACTION_NOTIFICATION_LEDGERS`（`email_action`、`social_react`）；新的 `ActionResultTemplateArgs` 携带 `ledger + action_ref + 执行/核验状态`，并保留 `LegacyActionResultTemplateArgs` 供旧载荷读取。
- `application/notificationService.ts`：邮件结果写 `ledger: "email_action"`，social 结果写 `ledger: "social_react"`；字段仍只有安全引用与状态，不含真实主键、正文、收件人、目标对象或载荷。
- `infrastructure/sqlite/rows.ts`：`safe_args` 读取接受新旧两种 `action_result` 形状，旧行不迁移、不改写，也不猜测台账。
- `adapters/fake/feishuSimulatorChannel.ts`、`contracts/feishu.ts`：按 `ledger` 生成 `pi-workbench://ledger/{ledger}/{action_ref}`；旧载荷继续生成原 `pi-workbench://action/{action_ref}`，卡片增加可选 `ledger` 字段。
- `test/application/feishuControlPlane.test.ts`、`test/application/emailSendFlow.test.ts`、`test/application/socialReact.test.ts`：覆盖邮件/social 台账链接、旧载荷兼容、未知台账拒绝与 canary 不泄漏。

行为边界：深链只含台账类型和不透明 `safe_ref`；私密端打开后仍需设备认证并重新解析，链接本身不授予查看、核对、批准或派发权限。`course_upload`/`course_submission` 不在通知台账枚举内，不能借通知链接进入课程台账；未知台账、额外字段或非本机收件人仍返回 `sink_denied`。旧 `action_result` 行保留旧链接而不猜测邮件或 social，避免把 social 引用当邮件计划解析。不新增表或字段，schema 仍为 **21**；通知重试仍只重试 Delivery，不重发业务动作。统一批准上下文只读投影见 §9.8；内嵌批准绑定提升见 §9.27；内嵌批准 nonce 绑定见 §9.28。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- `npm test -- test/application/feishuControlPlane.test.ts test/application/emailSendFlow.test.ts test/application/socialReact.test.ts test/application/ledgerMaintenance.test.ts test/application/retentionPlanner.test.ts test/application/actionCenter.test.ts`：6 文件、102 项通过。
- `npm test`：82 文件、764 项通过、1 项跳过，共 765 项。本切片新增 1 项。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 通知能按真实台账打开 | `action_result` 增加 `ledger` | 邮件 → `pi-workbench://ledger/email_action/...` | 通过 / L0 |
| social 不再伪装成邮件动作 | social 结果写 `social_react` | social → `pi-workbench://ledger/social_react/...` | 通过 / L0 |
| 旧通知仍可读取 | 存储 union + 旧链接 | 无 `ledger` 行投递成功且不猜台账 | 通过 / L0 |
| 不扩到课程台账 | 枚举只含邮件/social | `course_upload` 载荷 → `sink_denied` | 通过 / L0 |
| 不泄漏私密载荷 | 仍只写安全引用与状态 | 通知序列化不含主题/正文 canary 或目标 id | 通过 / L0 |
| 不扩写权限 | 仅改链接与安全参数 | 不新增批准、派发或重发入口；全量回归 | 通过 / L0 |

### 9.8 E1-d-8：统一批准上下文只读投影（2026-11-15，已实施）

实现文件：

- `contracts/approvalContext.ts`：定义八个绑定字段（`actor`、`account_subject`、`object_version`、`payload`、`policy_consent`、`revision`、`expiry`、`nonce`）、字段来源（`approval | plan_snapshot | none`）、上下文状态、五种结论（`bound | incomplete | drifted | expired | unavailable`）与只读查询输入。`record_id` 使用真实台账主键，不接受 `safe_ref` 代查。
- `contracts/schemas.ts`：新增 `workbenchApprovalContextInputSchema`（严格对象：`ledger` + `record_id`）。
- `application/approvalContextService.ts`：在单次 `store.read` 内按台账读取既有计划/批准，逐字段报告“由批准覆盖 / 由计划快照覆盖 / 未绑定”以及是否仍与当前计划一致。邮件读取 `ActionApproval` 的 subject、载荷摘要、policy/consent、revision、期限与 nonce 绑定；social 与课程读取各自 `local_user` 批准中的摘要与 revision，并把批准未覆盖的字段如实标为缺失。
- `application/workbenchService.ts`、`application/services.ts`：新增 `getApprovalContext(actor, input)` 只读入口，要求工作台已解锁并复用 `requireLedgerReadActor`（本机或已配对设备）；服务由组合根显式注入。
- `ports/logger.ts`：登记命令名 `getApprovalContext`。
- `test/application/approvalContext.test.ts`：10 项，覆盖四类台账的完整绑定、revision 漂移、过期/已消费、未批准、重交动作类型、输入/身份边界与重复读取。

行为边界：本切片只回答“批准绑定了什么、是否漂移”，不创建批准、不消费 nonce、不派发、不重发、不切换通道，也不从计划或账户猜测补齐缺失字段。邮件仍走完整 `ActionApproval` 绑定；social 与课程仍沿用各自 `local_user` 简化模型，`actor`、`account_subject`、`policy_consent`、`nonce` 等未覆盖字段报告为 `incomplete`，不会因投影而获得真实平台写权限。结论按固定优先级：缺失/已消费/失效 → `unavailable`，显式过期或期限漂移 → `expired`，其余漂移 → `drifted`，仅缺失 → `incomplete`，八项齐全且一致 → `bound`。输出不含摘要值、账户 subject、nonce 原文、邮件主题/正文/收件人、social 目标对象或课程文件。不新增表或字段，schema 仍为 **21**；E1-d-27 已让 social/课程批准携带批准人、账户主体与同意版本（social 另加批准期限），投影随之报告这些字段（§9.27）；E1-d-28 起 nonce 按批准引用的 private 对象与可用性报告 `approval` 来源，缺失时仍为 `none`（§9.28）；三台账的批准消费已由 E1-d-26 统一（§9.26）；E1-d-29 起 `policy_consent` 还要求批准绑定当前 host 策略版本（§9.29）。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- `npm test -- test/application/approvalContext.test.ts test/application/ledgerLink.test.ts test/application/workbench.test.ts test/application/mobileHttpHandler.test.ts test/application/actionCenter.test.ts`：5 文件、71 项通过。
- `npm test`：83 文件、774 项通过、1 项跳过，共 775 项。本切片新增 1 文件、10 项。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 按台账报告八类批准绑定 | `ApprovalContextService.resolve` 四分支 | 邮件完整绑定 → `bound` 且八项均有来源 | 通过 / L0 |
| 不把缺失字段猜成已绑定 | `none` 来源 + `incomplete` | social/课程未覆盖字段列入 `missing_fields` | 通过 / L0 |
| 漂移可识别 | revision/摘要/期限逐项比较 | 计划 revision 3 vs 批准 1 → `drifted`；旧期限 → `expired` | 通过 / L0 |
| 未批准/已消费/失效不冒充可用 | 状态映射到 `unavailable` | 无批准、`consumed` 批准 → `unavailable` | 通过 / L0 |
| 课程重交动作类型正确 | 按 `mode` 区分 | 重交计划 → `course.resubmit` | 通过 / L0 |
| 只读、零外部副作用 | 单次 `store.read` | 重复查询结果相同、批准未变、连接器调用为 0 | 通过 / L0 |
| 不泄漏私密载荷 | 仅输出字段名/状态/动作类型/时间 | 断言无主题、正文、收件人、目标 id、摘要值 | 通过 / L0 |
| 不扩大身份与权限 | `requireLedgerReadActor` + 解锁门 | 未解锁 `unauthenticated`、其他 actor `actor_mismatch`；不新增批准/派发入口 | 通过 / L0 |

### 9.9 E1-d-9：邮件批准绑定纯检查（2026-11-15，已实施）

实现文件：

- `domain/approvalBinding.ts`：新增 `objectRefsEqual` 与六个纯检查——批准状态到 `approval_consumed`/`approval_invalidated`/`approval_expired` 的映射、计划绑定（`plan_revision + 1`、canonicalization/policy/consent、账户 subject 与载荷摘要引用）、批准人 id/surface、期限边界、nonce、批准摘要内容。函数只比较传入值并抛出既有错误码，不读取存储、不消费 nonce、不写状态。
- `application/actionService.ts`：`preflightDispatch` 按原顺序调用上述纯检查，替换内联的 switch 与比较；设备可派发性、计划期限、账户/前提、载荷规范化与摘要重算仍在事务内原位置执行。
- `application/approvalContextService.ts`：邮件绑定投影改用共享 `objectRefsEqual`，避免同一比较规则出现两份实现。
- `test/domain/approvalBinding.test.ts`：11 项，覆盖引用 id/revision、四种批准状态、计划 revision/policy/consent/subject/digest 漂移、批准人、期限精确边界、nonce 与摘要内容。

行为边界：本切片是纯提取，不改变任何批准规则、错误优先级、nonce 消费时机或事务顺序；`emailSendFlow`、`deviceApproval`、`mobileApproval` 与 `approvalContext` 回归保持通过。社交与课程批准没有切换到该模块，仍由各自服务按简化模型检查；`intent-before-call` 和其余用例仍属后续（结果分类已由 E1-d-10、安全通知参数已由 E1-d-11 完成）。不新增表或字段，schema 仍为 **21**；不新增批准、派发、重发或身份入口。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- `npm test -- test/domain/approvalBinding.test.ts test/application/emailSendFlow.test.ts test/application/emailDraft.test.ts test/application/deviceApproval.test.ts test/application/mobileApproval.test.ts test/application/approvalContext.test.ts test/application/actionCenter.test.ts`：7 文件、116 项通过。
- `npm test`：84 文件、785 项通过、1 项跳过，共 786 项。本切片新增 1 文件、11 项。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 批准状态保持既有错误码 | `assertApprovalUsableState` | 消费/失效/过期分别断言 | 通过 / L0 |
| 计划绑定与摘要引用一致 | `assertApprovalMatchesPlan` | revision/policy/consent/subject/digest 逐项漂移 | 通过 / L0 |
| 批准人必须同一 actor | `assertApprovalApprovedBy` | 错 id、错 surface → `actor_mismatch` | 通过 / L0 |
| 期限边界不漂移 | `assertApprovalUnexpired` | `now == expires_at` → `approval_expired` | 通过 / L0 |
| nonce 与摘要内容不回退 | `assertApprovalNonceMatches`、`assertApprovalDigestMatches` | 不一致 → 既有错误码 | 通过 / L0 |
| 纯函数无副作用 | 不接收 store/tx | 只传值；派发回归连接器调用不变 | 通过 / L0 |
| 派发行为等价 | 原顺序替换内联检查 | 邮件/设备/手机批准定向回归 116 项 | 通过 / L0 |
| 不扩大规则与权限 | 仅邮件接入；社交/课程未切换 | 无新表/字段、无新入口；全量回归 | 通过 / L0 |

### 9.10 E1-d-10：邮件派发结果分类（2026-11-15，已实施）

实现文件：

- `domain/dispatchOutcome.ts`：新增 `classifyDispatchResult`，把连接器结果（accepted/rejected/unknown）与远程核验（verified/mismatch/unverified/pending）映射为回执执行状态、执行码、核验状态与方法、观察时间、下次核对时间、计划活动码与核验活动码。accepted → `succeeded`（`verified`→`ok`、`mismatch`→`verification_mismatch`、其余→`verification_unavailable`，非 `verified` 安排复查）；rejected → `failed` 并保留连接器稳定错误码；unknown → `unknown + inconclusive` 并安排复查，不写 `executed_at`。
- `application/actionService.ts`：`finalizeDispatch` 先调用纯分类，再在同一事务内生成回执、推进计划状态、排队安全通知并写活动/日志；`remote_receipt_ref` 仍只在 accepted 且连接器给出引用时写入，`callConnector` 的返回类型改用共享结构。通知排队、事件顺序、错误码与 `action_already_dispatched` 回读分支不变。
- `test/domain/dispatchOutcome.test.ts`：9 项，覆盖 verified/mismatch/unverified/pending、缺少远端版本、注入时钟与复查延迟、rejected 忽略核验输入、unknown 不记录执行时间、非法连接器响应。

行为边界：纯提取不改变“unknown 只查询不重发”、回执与 Delivery 分离、通知重发不调用业务 connector；课程派发仍各自分类（社交已由 E1-d-13 接入同一分类规则，课程上传已由 E1-d-17 提取自身分类）。不新增表或字段，schema 仍为 **21**；不新增派发、重发或通知重试入口。`intent-before-call` 已由 E1-d-12 对邮件派发、E1-d-16 对社交派发完成（安全通知参数由 E1-d-11 完成）；课程及其余用例仍属后续。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run build`：通过（`tsc -p tsconfig.build.json`）。
- `npx tsc -p tsconfig.json --noEmit`：通过。
- `npx vitest run test/domain/dispatchOutcome.test.ts test/domain/approvalBinding.test.ts test/application/emailSendFlow.test.ts test/application/emailDraft.test.ts test/application/deviceApproval.test.ts test/application/mobileApproval.test.ts test/application/actionCenter.test.ts`：7 文件、115 项通过。
- `npm test`：85 文件、794 项通过、1 项跳过，共 795 项。本切片新增 1 文件、9 项。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| accepted 的执行码由核验决定 | `classifyDispatchResult` | `verified`→`ok`、`mismatch`→`verification_mismatch`、其余→`verification_unavailable` | 通过 / L0 |
| 非 verified 仍需复查 | 返回 `nextReconcileAt` | verified 无复查时间；mismatch/unverified/pending 有 | 通过 / L0 |
| rejected 保留连接器错误码 | 执行码取 `outcome.code` | 断言 `object_version_conflict` 原样落回执 | 通过 / L0 |
| unknown 不冒充已执行 | `inconclusive`，无 `executed_at` | 断言字段缺失并安排复查 | 通过 / L0 |
| 核验输入不串分支 | 仅 accepted 读取 | rejected/unknown 传入 verified 仍得到 pending/inconclusive | 通过 / L0 |
| 活动与日志类别一致 | 共用 `activityCode`/`verificationActivityCode` | 邮件/手机/设备派发回归 | 通过 / L0 |
| 事务与通知顺序不变 | 分类后才进入原事务 | 回执/计划/通知/活动写入位置未变 | 通过 / L0 |
| 不扩大规则与权限 | 仅邮件接入；无新入口 | 无新表/字段；全量 794 项通过 | 通过 / L0 |

### 9.11 E1-d-11：邮件结果通知安全参数（2026-11-15，已实施）

实现文件：

- `domain/actionNotification.ts`：新增 `buildActionResultArgs` 与 `noticeNeedsAttention`。前者只输出 `ledger`、`action_ref`、`execution_state`、`verification`、`needs_attention` 五个固定字段，不复制调用方对象的额外属性；后者集中关注规则：`unknown`/`failed` 恒为真，其余状态仅在核验为 `mismatch`/`unverified`/`inconclusive` 时为真。
- `application/notificationService.ts`：邮件 `safeArgs` 改用纯构造；`actionNeedsAttention` 委托同一规则，使通知参数、工作台与台账深链的“需关注”口径一致。`queueActionNotification` 的 Delivery/outbox 写入时机不变。
- `test/domain/actionNotification.test.ts`：6 项，覆盖固定字段、拒绝复制额外属性、social 台账形状、`unknown`/`failed` 恒关注、成功但未确认的三种核验、`verified`/`pending` 不关注。

行为边界：本切片只切换邮件结果通知；social 随后由 E1-d-14 接入同一构造，课程不产生结果通知。不生成深链、不读写存储、不调用通知通道，也不改变通知重试与业务 connector 的关系。不新增表或字段，schema 仍为 **21**；`intent-before-call` 与其余用例仍属后续。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run build`：通过（`tsc -p tsconfig.build.json`）。
- `npm run typecheck`：通过。
- `npx vitest run test/domain/actionNotification.test.ts test/application/emailSendFlow.test.ts test/application/actionCenter.test.ts test/application/socialReact.test.ts test/application/ledgerLink.test.ts test/application/workbench.test.ts`：6 文件、99 项通过。
- `npm test`：86 文件、800 项通过、1 项跳过，共 801 项。本切片新增 1 文件、6 项。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 通知参数只含安全字段 | `buildActionResultArgs` | 五字段精确相等；额外属性不复制 | 通过 / L0 |
| `unknown`/`failed` 必须关注 | `noticeNeedsAttention` | 两种状态均返回真 | 通过 / L0 |
| 成功但未确认需关注 | 同一规则 | `mismatch`/`unverified`/`inconclusive` → 真 | 通过 / L0 |
| 已核验/待核验不打扰 | 同一规则 | `verified`/`pending` → 假 | 通过 / L0 |
| 工作台/深链/通知口径一致 | `actionNeedsAttention` 委托 | 邮件、行动中心、台账深链、工作台回归 | 通过 / L0 |
| 写入时机不变 | 仅替换参数构造 | Delivery/outbox 与通知重试回归 | 通过 / L0 |
| 不扩大范围 | 仅邮件结果通知 | 社交/课程未切换；无新表/字段/入口 | 通过 / L0 |

### 9.12 E1-d-12：邮件 intent-before-call 纯检查（2026-11-15，已实施）

实现文件：

- `domain/dispatchIntent.ts`：新增 `assertIntentRecordedBeforeCall`，在连接器调用前比较已提交 `DispatchIntent` 与计划快照——计划必须处于 `dispatch_intent`，`plan_id`/`operation_id`/`account_id`/`object_version` 一致，意图 revision 恰为计划 revision 的前一版，载荷摘要引用 id/revision 不变。只比较传入值并抛出既有 `precondition_failed`，不读存储、不消费批准、不写状态。
- `application/actionService.ts`：`persistIntent` 同时返回事务内写入的 intent 与推进后的 plan；`dispatch` 在两者之间插入纯检查，通过后才调用连接器。成功路径、超时、结果分类与 `finalizeDispatch` 均未改变。
- `test/domain/dispatchIntent.test.ts`：7 项，覆盖匹配快照、非 `dispatch_intent` 状态、计划/操作漂移、revision 偏移、账户/对象版本漂移、摘要引用 id 与 revision 漂移。

行为边界：检查失败发生在意图已提交之后，因此不产生外部调用；已提交的 intent 由既有恢复/核对路径落为 unknown 并只做查询，不自动重发或换通道。检查不新增表或字段，schema 仍为 **21**；社交派发仍使用自身 `dispatching` 记录，未切换到本模块。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run build`：通过（`tsc -p tsconfig.build.json`）。
- `npm run typecheck`：通过。
- `npx vitest run test/domain/dispatchIntent.test.ts test/application/emailSendFlow.test.ts test/application/emailDraft.test.ts test/application/deviceApproval.test.ts test/application/mobileApproval.test.ts test/application/actionCenter.test.ts`：6 文件、101 项通过。
- `npm test`：87 文件、806 项通过、1 项跳过，共 807 项。本切片新增 1 文件、7 项。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 意图先落盘才允许调用 | 顺序仍为 persist → 检查 → call | 邮件派发回归连接器调用次数不变 | 通过 / L0 |
| 计划状态必须是 `dispatch_intent` | 纯检查拒绝其他状态 | approved/succeeded/unknown → `precondition_failed` | 通过 / L0 |
| 意图绑定不可漂移 | 比较计划/操作/账户/对象版本 | 任一项漂移均拒绝 | 通过 / L0 |
| revision 关系固定 | `intent.plan_revision + 1 === plan.revision` | 相等、落后两版均拒绝 | 通过 / L0 |
| 载荷摘要引用一致 | id 与 revision 同时比较 | 两种漂移均拒绝 | 通过 / L0 |
| 失败不产生外部写 | 检查位于调用前 | 失败路径零连接器调用；恢复走核对 | 通过 / L0 |
| 不扩大范围 | 仅邮件派发 | 社交仍用自身 dispatching；无新表/字段/入口 | 通过 / L0 |

### 9.13 E1-d-13：社交派发结果分类（2026-11-15，已实施）

实现文件：

- `domain/socialDispatchOutcome.ts`：新增纯函数 `classifySocialDispatchResult`。accepted → `succeeded`，核验状态与错误码取自核验结果，缺失时按“已操作、未核验”落 `unverified + verification_unavailable`；观察状态取核验值，远端版本优先取核验值并回退到发送回执。rejected → `failed + pending` 并保留连接器错误码；unknown → `unknown + inconclusive` 并保留错误码。rejected/unknown 不读取核验结果，unknown 不写观察状态或远端版本。
- `application/socialReactService.ts`：删除本地分类分支与重复的发送/核验结果接口，改用领域模块类型；`finalize` 在事务内先分类再按原顺序更新派发、计划、通知、活动与日志。状态机断言、事件顺序、错误码、`connector_called` 及事务异常落 `action_result_unknown` 的处理均未改变。
- `test/domain/socialDispatchOutcome.test.ts`：8 项，覆盖 verified/mismatch/unverified/缺核验、版本回退、rejected 与 unknown 忽略核验、异常响应仍为 unknown。

行为边界：纯提取不改变“unknown 只查询不重发”、社交通知参数（`socialNeedsAttention` 随后由 E1-d-14 委托共享规则）或社交批准模型；社交仍使用自身 `dispatching` 记录。课程派发仍各自分类。不新增表或字段，schema 仍为 **21**；不新增派发、重发或通知重试入口。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run build`：通过（`tsc -p tsconfig.build.json`）。
- `npm run typecheck`：通过。
- `npx vitest run test/domain/socialDispatchOutcome.test.ts test/application/socialReact.test.ts test/application/ledgerReconcile.test.ts test/application/ledgerMaintenance.test.ts test/application/actionCenter.test.ts`：5 文件、81 项通过。
- `npm test`：88 文件、814 项通过、1 项跳过，共 815 项。本切片新增 1 文件、8 项。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| accepted 落 succeeded | 核验存在时采用核验状态与错误码 | verified/mismatch/unverified 分类测试 | 通过 / L0 |
| 已操作未核验不当作失败 | 缺核验 → `succeeded + unverified` | `undefined` 核验测试 | 通过 / L0 |
| 远端版本来源可追溯 | 优先核验值，回退发送回执，皆无则不写 | 两种来源与缺省测试 | 通过 / L0 |
| rejected 保留稳定错误码 | `failed + pending + 连接器码` | 忽略传入核验结果 | 通过 / L0 |
| unknown 只查询不重发 | `unknown + inconclusive`，不写观察状态/版本 | 社交核对路径回归不变 | 通过 / L0 |
| 事件顺序与错误码不变 | 仅替换分类分支 | socialReact/台账/工作台回归 | 通过 / L0 |

### 9.14 E1-d-14：社交结果通知安全参数（2026-11-15，已实施）

实现文件：

- `domain/social.ts`：`socialNeedsAttention` 改为委托 `noticeNeedsAttention`，删除重复的关注真值表；社交计划状态是 `ActionExecutionState` 子集，函数签名与 `getStatus` 调用点不变。
- `application/notificationService.ts`：`queueSocialActionNotification` 的 `safe_args` 改用 `buildActionResultArgs`，固定五个安全字段并统一关注规则；删除内联构造与 `socialNeedsAttention` 导入。Delivery/outbox 写入时机、`source_revision` 去重与模板 id 均未改变。
- `test/domain/actionNotification.test.ts`：新增 2 项（共 8 项），穷举社交计划状态 × 核验状态，断言 `socialNeedsAttention` 与共享规则逐项一致，并保留高关注/不关注的代表性断言。

行为边界：本切片只切换社交结果通知；邮件路径已由 E1-d-11 使用同一构造，课程不产生结果通知。不生成深链、不读写存储、不调用通知通道，也不改变通知重试与业务 connector 的关系。不新增表或字段，schema 仍为 **21**。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run build`：通过（`tsc -p tsconfig.build.json`）。
- `npm run typecheck`：通过。
- `npx vitest run test/domain/actionNotification.test.ts test/application/socialReact.test.ts test/application/emailSendFlow.test.ts test/application/actionCenter.test.ts test/application/ledgerLink.test.ts test/domain/socialDispatchOutcome.test.ts`：6 文件、95 项通过。
- `npm test`：88 文件、816 项通过、1 项跳过，共 817 项。本切片在既有文件新增 2 项。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 通知参数只含安全字段 | 社交改用 `buildActionResultArgs` | 社交通知 `safe_args` 五字段精确回归 | 通过 / L0 |
| 两条台账关注口径一致 | `socialNeedsAttention` 委托共享规则 | 全状态 × 核验穷举等价 | 通过 / L0 |
| 写入时机与去重不变 | 仅替换参数构造 | socialReact 通知、去重与重试回归 | 通过 / L0 |
| 不扩大范围 | 仅社交结果通知 | 邮件路径未改；无新表/字段/入口 | 通过 / L0 |

### 9.15 E1-d-15：社交批准绑定纯检查（2026-11-15，已实施）

实现文件：

- `domain/socialApproval.ts`：新增 `assertSocialApprovalBinding(plan)`，按既有顺序检查：终态（`succeeded`/`failed`/`unknown`）→ `action_already_dispatched`；未处于 `approved` 或缺少批准记录 → `precondition_failed`；批准 revision 不是计划前一版或批准摘要不等于计划摘要 → `stale_approval`。只比较传入值，不读存储、不消费批准、不写状态。
- `application/socialReactService.ts`：派发事务内改用该纯检查，删除内联分支；期限检查、账户可用性、连接器匹配与当前摘要重算仍留在事务内且顺序不变。`local_user` 简化批准模型未改变。
- `test/domain/socialApproval.test.ts`：6 项，覆盖合法绑定、终态优先、未批准/缺记录、revision 偏移、摘要漂移与不修改入参。

行为边界：纯提取不改变错误码、检查顺序或社交批准模型，也不把 social 提升为邮件同等绑定；期限与账户检查仍在事务内。不新增表或字段，schema 仍为 **21**。E1-d-27 已把批准人、账户主体、同意版本与 social 批准自身期限纳入绑定检查（§9.27），E1-d-28 已把批准引用的 private nonce 对象纳入派发前核验（§9.28），E1-d-29 已把当前 host 策略版本纳入绑定（§9.29）。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run build`：通过（`tsc -p tsconfig.build.json`）。
- `npm run typecheck`：通过。
- `npx vitest run test/domain/socialApproval.test.ts test/application/socialReact.test.ts test/application/ledgerReconcile.test.ts test/application/approvalContext.test.ts test/application/actionCenter.test.ts`：5 文件、81 项通过。
- `npm test`：89 文件、822 项通过、1 项跳过，共 823 项。本切片新增 1 文件、6 项。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 终态拒绝再次派发 | 终态优先抛 `action_already_dispatched` | 三种终态测试 | 通过 / L0 |
| 未批准不得派发 | 状态与批准记录检查 | `prepared` 与缺记录均失败 | 通过 / L0 |
| revision 恰好落后一版 | `approval.plan_revision + 1 === plan.revision` | 相等与落后两版均 `stale_approval` | 通过 / L0 |
| 摘要漂移即旧批准 | 比较计划与批准摘要 | 两侧漂移均 `stale_approval` | 通过 / L0 |
| 顺序与错误码不变 | 只替换内联分支 | socialReact/核对/批准上下文回归 | 通过 / L0 |
| 不扩大范围 | 期限/账户/摘要重算仍留在事务内 | 社交仍用 `local_user`；无新表/字段/入口 | 通过 / L0 |

### 9.16 E1-d-16：社交 intent-before-call 纯检查（2026-11-15，已实施）

实现文件：

- `domain/socialDispatchIntent.ts`：新增 `assertSocialIntentRecordedBeforeCall(plan, dispatch)`，在连接器调用前比较已提交的 `dispatching` 记录与计划快照——计划必须处于 `approved`、派发记录必须处于 `dispatching`，`plan_id`/`revision`/`operation_id`/`account_id`/载荷摘要一致，目标对象的 kind/id/version 与反应/目标状态快照不变。只比较传入值并抛出既有 `precondition_failed`，不读存储、不消费批准、不写状态。
- `application/socialReactService.ts`：在 preflight 事务提交与 `callConnector` 之间插入纯检查；成功路径、超时、核验与 `finalize` 均未改变。
- `test/domain/socialDispatchIntent.test.ts`：7 项，覆盖匹配快照、计划非 `approved`、派发非 `dispatching`、计划/操作漂移、revision 偏移、账户/摘要漂移、目标/载荷漂移。

行为边界：检查失败发生在 `dispatching` 记录已提交之后，因此不产生外部调用；既有核对路径先把 `dispatching` 落为 `unknown` 再只读查询，不自动重发或换通道。社交仍使用自身 `dispatching` 记录，未切换到邮件 `DispatchIntent`；批准模型、期限、账户与摘要重算均未改变。不新增表或字段，schema 仍为 **21**。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run build`：通过（`tsc -p tsconfig.build.json`）。
- `npm run typecheck`：通过。
- `npx vitest run test/domain/socialDispatchIntent.test.ts test/domain/socialApproval.test.ts test/application/socialReact.test.ts test/application/ledgerReconcile.test.ts test/application/actionCenter.test.ts`：5 文件、78 项通过。
- `npm test`：90 文件、829 项通过、1 项跳过，共 830 项。本切片新增 1 文件、7 项。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 意图先落盘才允许调用 | 顺序仍为 preflight 事务 → 检查 → call | socialReact 派发回归连接器调用次数不变 | 通过 / L0 |
| 计划必须处于 `approved` | 纯检查拒绝其他状态 | prepared/succeeded/unknown → `precondition_failed` | 通过 / L0 |
| 派发记录必须是 `dispatching` | 纯检查拒绝终态记录 | succeeded/failed/unknown → `precondition_failed` | 通过 / L0 |
| 意图绑定不可漂移 | 比较计划/操作/账户/摘要 | 任一项漂移均拒绝 | 通过 / L0 |
| 快照不可漂移 | 比较目标 id/版本与反应/目标状态 | 目标与载荷漂移均拒绝 | 通过 / L0 |
| 失败不产生外部写 | 检查位于调用前 | 失败路径零连接器调用；恢复走 unknown/核对 | 通过 / L0 |
| 不扩大范围 | 仅社交派发 | 仍用自身 `dispatching`；无新表/字段/入口 | 通过 / L0 |

### 9.17 E1-d-17：课程上传结果分类（2026-11-15，已实施）

实现文件：

- `domain/courseUploadOutcome.ts`：新增纯函数 `classifyCourseUploadOutcome(outcome)`。`succeeded` 仅在远端文件 id 为 1–256 字符且不含控制字符时落 `succeeded + remote_file_id`，否则按不可信响应落 `unknown + connector_response_invalid`；`failed`/`unknown` 保留既有错误码，非枚举值落 `connector_response_invalid`；未知结果类型同样落 `unknown`。只做映射，不读存储、不调用连接器、不写状态。
- `application/courseUploadDispatchService.ts`：`settle` 改用共享分类，删除本地 switch 与重复的响应校验辅助；`intent_recorded` 写入、提交后调用、结算更新与错误码均未改变。
- `test/domain/courseUploadOutcome.test.ts`：7 项，覆盖成功/缺失/非法文件 id、已知与未知错误码、未知结果类型与不修改入参。

行为边界：纯提取不改变“失败或未知不在原记录上自动重发”、`failed` 仅用于已证明未发送、`unknown` 只核对不重发的规则；不产生通知，也不改变上传计划、批准、日期窗口或能力门。不新增表或字段，schema 仍为 **21**。课程提交/重交的结果与核验映射随后由 E1-d-18 单独提取。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run build`：通过（`tsc -p tsconfig.build.json`）。
- `npm run typecheck`：通过。
- `npx vitest run test/domain/courseUploadOutcome.test.ts test/application/courseUploadDispatch.test.ts test/application/courseUploadPlan.test.ts test/application/courseSubmission.test.ts test/application/courseResubmit.test.ts`：5 文件、63 项通过。
- `npm test`：91 文件、836 项通过、1 项跳过，共 837 项。本切片新增 1 文件、7 项。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 成功必须有可安全持久化的文件 id | 校验 1–256 字符、无控制字符 | 缺失/空/控制字符/超长/非字符串 | 通过 / L0 |
| 成功但响应异常不冒充成功 | 非法 id → `unknown + connector_response_invalid` | 分类测试与既有上传派发回归 | 通过 / L0 |
| failed/unknown 保留稳定错误码 | 已知码透传，未知码替换 | 两类结果各测已知/未知码 | 通过 / L0 |
| 未知结果类型保守落 unknown | 默认分支保留 | `kind: "weird"` | 通过 / L0 |
| 意图/结算顺序不变 | 仅替换映射 | 上传派发 16 项回归 | 通过 / L0 |
| 不扩大范围 | 仅上传结算 | 不重试、不通知；无新表/字段/入口 | 通过 / L0 |

### 9.18 E1-d-18：课程提交/重交结果分类（2026-11-15，已实施）

实现文件：

- `domain/courseSubmissionOutcome.ts`：新增两个纯函数。`classifyCourseSubmissionSend(outcome)` 仅在远端提交 id 为 1–256 字符且无控制字符、attempt 为 0–1000 整数时返回“需要核验”，否则落 `unknown + connector_response_invalid`；`failed`/`unknown` 保留既有错误码，非枚举值替换为 `connector_response_invalid`，未知结果类型落 unknown。`classifyCourseSubmissionVerification(send, binding, observation)` 在读回失败时返回 `verification_unavailable`；提交号/attempt/提交时间/状态不一致，或重交未被证明为新 attempt 时返回 `verification_mismatch`；全部满足才按读回值落 `succeeded`。
- `application/courseSubmissionDispatchService.ts`：`settle` 改用共享发送分类，成功分支继续只读回一次提交并交给共享核验分类；`new_attempt` 仍由既有 `isNewSubmissionAttempt` 计算后传入，规则不复制。`intent_recorded` 写入、调用、结算与错误码均未改变。
- `test/domain/courseSubmissionOutcome.test.ts`：9 项，覆盖成功响应形状、已知/未知错误码、未知结果类型、读回失败、四类不一致、重交覆盖关系与新 attempt、不修改入参。

行为边界：纯提取不改变“每次计划最多派发一次、失败或未知只能新开计划、调用成功不等于已提交”的规则；不产生通知，也不改变批准、摘要、窗口、能力门或读回顺序。不新增表或字段，schema 仍为 **21**。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run build`：通过（`tsc -p tsconfig.build.json`）。
- `npm run typecheck`：通过。
- `npx vitest run test/domain/courseSubmissionOutcome.test.ts test/application/courseSubmission.test.ts test/application/courseResubmit.test.ts`：3 文件、40 项通过。
- `npm test`：92 文件、845 项通过、1 项跳过，共 846 项。本切片新增 1 文件、9 项。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 成功响应先复核形状 | id 长度/控制字符与 attempt 整数范围 | 非法 id/attempt 分类测试 | 通过 / L0 |
| 读回失败不冒充成功 | `verification_unavailable` | 观察缺失测试 | 通过 / L0 |
| 提交号/attempt/时间/状态必须一致 | 共享核验分类 | 四类不一致各测 | 通过 / L0 |
| 重交必须证明是新 attempt | binding 传入 `supersedes_declared`/`new_attempt` | 缺覆盖关系与假 new attempt 均 mismatch | 通过 / L0 |
| 成功采用读回字段 | 提交号/attempt/状态/时间取自观察 | 成功分类断言 | 通过 / L0 |
| 顺序与错误码不变 | 仅替换结算映射 | 提交 19 项、重交 12 项回归 | 通过 / L0 |
| 不扩大范围 | 仅提交/重交结算 | 不重试、不通知；无新表/字段/入口 | 通过 / L0 |

### 9.19 E1-d-19：课程批准/期限绑定纯检查（2026-11-15，已实施）

实现文件：

- `domain/courseApprovalBinding.ts`：新增 `assertCourseUploadApprovalBinding(plan)` 与 `assertCourseSubmissionApprovalBinding(plan)`。上传要求计划为 `approved`、存在批准记录，且 `plan_revision = revision - 1`、计划摘要与文件快照摘要都一致；提交批准不含文件快照摘要，只绑定 revision 与计划摘要。未批准或缺记录抛 `precondition_failed`，任一绑定漂移抛 `stale_approval`；合法时返回已校验的批准记录，调用方无需再次窄化即可读取期限。`assertCourseApprovalUnexpired(expiresAt, now, subject)` 保持 `now >= expires_at` 即过期，期限或时钟无法解析时同样失败关闭，并按“上传/提交”保留既有文案。
- `application/courseUploadDispatchService.ts`、`application/courseSubmissionDispatchService.ts`：派发前的状态/绑定检查与两次期限检查（远端读取前、写意图前）改用共享纯函数；能力门、`revision_conflict`、账户/连接器绑定、计划自洽、本地文件或远端作业/提交复核与摘要重算仍在原位置执行，`intent_recorded` 写入、连接器调用与结算顺序未变。
- `test/domain/courseApprovalBinding.test.ts`：11 项，覆盖两类计划的合法绑定、未批准/缺批准、revision 偏移、计划/快照摘要漂移、期限精确边界、无效期限/时钟、按主题区分的过期文案，以及不修改入参。

行为边界：纯提取不改变批准规则、错误码、检查顺序或期限长度；批准仍是本地 `local_user` 绑定，不消费批准、不延长期限、不产生外部调用。课程没有像邮件那样接入统一 `approvalBinding.ts`；E1-d-27 已把批准人、账户主体与同意版本纳入课程派发检查（§9.27），E1-d-28 已把批准引用的 private nonce 对象纳入派发前核验（§9.28），E1-d-29 已把当前 host 策略版本纳入绑定（§9.29）。不新增表或字段，schema 仍为 **21**。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过（`tsc -p tsconfig.build.json`）。
- `npx vitest run test/domain/courseApprovalBinding.test.ts test/application/courseUploadDispatch.test.ts test/application/courseUploadPlan.test.ts test/application/courseSubmission.test.ts test/application/courseResubmit.test.ts`：5 文件、67 项通过。
- `npm test`：93 文件、856 项通过、1 项跳过，共 857 项。本切片新增 1 文件、11 项。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 未批准或缺批准记录拒绝 | 两个绑定函数共用状态检查 | `prepared`/`discarded`/缺记录 → `precondition_failed` | 通过 / L0 |
| 批准必须恰好落后一版 | 比较 `plan_revision + 1` 与 `revision` | revision 1/3 均拒绝 | 通过 / L0 |
| 上传绑定文件快照 | 额外比较 `snapshot_digest` | 计划或批准侧漂移 → `stale_approval` | 通过 / L0 |
| 提交只绑定计划摘要 | 提交函数不读取快照字段 | revision/摘要漂移 → `stale_approval` | 通过 / L0 |
| 期限边界与文案不变 | 共享 `assertCourseApprovalUnexpired` | `now == expires_at` 过期；上传/提交文案分别断言 | 通过 / L0 |
| 无效时间失败关闭 | 期限或时钟解析失败按过期 | 非法期限/时钟 → `approval_expired` | 通过 / L0 |
| 检查顺序与写入不变 | 仅替换检查实现 | 上传 16 项、上传计划 9 项、提交 19 项、重交 12 项回归 | 通过 / L0 |
| 不扩大规则与权限 | 仅课程派发接入 | 不消费批准、不重试；无新表/字段/入口 | 通过 / L0 |

### 9.20 E1-d-20：课程上传 intent-before-call 纯检查（2026-11-15，已实施）

实现文件：

- `domain/courseDispatchIntent.ts`：新增 `assertCourseUploadIntentRecordedBeforeCall(plan, dispatch)`，在连接器调用前比较刚回读的 `intent_recorded` 记录与上传计划快照——计划必须处于 `approved` 且带批准记录，派发记录必须为 `intent_recorded`，`plan_id`/`plan_revision`/账户/课程/作业/计划摘要/文件快照摘要/批准期限一致，且 `file_index` 指向的文件名、长度与 SHA-256 不变。只比较传入值并抛出既有 `precondition_failed`，不读存储、不消费批准、不写状态。
- `application/courseUploadDispatchService.ts`：意图事务改为写入后回读同一记录；回读缺失抛 `internal_error`，存在则先做纯检查再调用连接器；结算与更新改用回读记录。能力门、文件/作业复核、`intent_recorded` 状态与结算映射均未改变。
- `test/domain/courseDispatchIntent.test.ts`：7 项，覆盖匹配快照、计划未批准/缺批准、派发非 `intent_recorded`、计划/revision/账户/课程/作业漂移、摘要/快照/期限漂移、文件序号越界与文件快照变化、不修改入参。

行为边界：检查失败发生在 `intent_recorded` 已提交之后，因此不产生外部调用；该记录保留供核对，不自动重发。没有把上传与提交合并成一个通用意图类型，提交/重交的 intent-before-call 由 E1-d-21 单独提取。不新增表或字段，schema 仍为 **21**。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过（`tsc -p tsconfig.build.json`）。
- `npx vitest run test/domain/courseDispatchIntent.test.ts test/application/courseUploadDispatch.test.ts test/application/courseUploadPlan.test.ts`：3 文件、32 项通过。
- `npm test`：94 文件、863 项通过、1 项跳过，共 864 项。本切片新增 1 文件、7 项。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 意图先落盘才允许调用 | 事务内写入后回读 | 上传派发回归连接器调用次数与结果不变 | 通过 / L0 |
| 计划必须 `approved` 且有批准 | 纯检查拒绝其他状态 | prepared/discarded/缺批准 → `precondition_failed` | 通过 / L0 |
| 派发记录必须是 `intent_recorded` | 纯检查拒绝终态记录 | succeeded/failed/unknown → `precondition_failed` | 通过 / L0 |
| 计划与账户绑定不可漂移 | 比较 plan/revision/account/course/assignment | 逐项漂移均拒绝 | 通过 / L0 |
| 摘要与期限不可漂移 | 比较计划摘要、快照摘要、批准期限 | 三项漂移均拒绝 | 通过 / L0 |
| 文件引用不可漂移 | `file_index` 对应文件名/长度/摘要 | 越界与三项文件变化均拒绝 | 通过 / L0 |
| 回读记录作为结算依据 | `settle`/update 改用回读记录 | 上传 16 项回归 | 通过 / L0 |
| 不扩大范围 | 仅上传派发 | 不重试、不通知；无新表/字段/入口 | 通过 / L0 |

### 9.21 E1-d-21：课程提交/重交 intent-before-call 纯检查（2026-11-15，已实施）

实现文件：

- `domain/courseSubmissionBaseline.ts`：新增 `sameSubmissionBaseline(left, right)`，逐字段比较远端提交 id、workflow 状态、attempt 与提交时间。纯函数不读存储、不访问网络；`application/courseSubmissionBinding.ts` 继续重导出同一函数，计划与派发调用点无需改动。
- `domain/courseDispatchIntent.ts`：新增 `assertCourseSubmissionIntentRecordedBeforeCall(plan, dispatch)`，在连接器调用前比较刚回读的 `intent_recorded` 记录与提交/重交计划快照——计划必须处于 `approved` 且带批准记录，派发记录必须为 `intent_recorded`，`plan_id`/`plan_revision`/`mode`/账户/课程/作业/计划摘要/批准期限一致；`supersedes` 必须双向一致（首次提交无覆盖关系，重交的 id/状态/attempt/时间完全相同）；有序文件列表的长度、`dispatch_id`、远端文件 id 与文件快照（名/长度/SHA-256）逐项一致。任一项漂移抛既有 `precondition_failed`，只比较传入值，不读存储、不消费批准、不写状态。
- `application/courseSubmissionDispatchService.ts`：意图事务改为写入后回读同一记录；回读缺失抛 `internal_error`，存在则先做纯检查再调用连接器；结算与更新改用回读记录。能力门、`revision_conflict`、计划自洽、上传文件/作业/提交复核、基线比较与摘要重算仍在原位置执行，`intent_recorded` 状态与结算映射未变。
- `test/domain/courseSubmissionDispatchIntent.test.ts`：10 项，覆盖首次提交与重交的合法意图、计划未批准/缺批准、派发非 `intent_recorded`、模式/计划/revision/账户/课程/作业漂移、摘要/期限漂移、覆盖关系双向不一致、文件引用变化与顺序交换、不修改入参。

行为边界：检查失败发生在 `intent_recorded` 已提交之后，不产生外部调用；记录保留供核对，不自动重发或换通道。`sameSubmissionBaseline` 只是把原应用层比较迁到 domain 并保留重导出，不改变计划/派发前的基线错误码与文案。没有合并上传与提交的意图类型，统一批准规则与类型化 `ActionHandler` 仍属后续行为变化批次。不新增表或字段，schema 仍为 **21**。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过（`tsc -p tsconfig.build.json`）。
- `npx vitest run test/domain/courseSubmissionDispatchIntent.test.ts test/domain/courseDispatchIntent.test.ts test/application/courseSubmission.test.ts test/application/courseResubmit.test.ts`：4 文件、48 项通过。
- `npm test`：95 文件、873 项通过、1 项跳过，共 874 项。本切片新增 1 文件、10 项。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 意图先落盘才允许调用 | 事务内写入后回读 | 提交/重交回归连接器调用次数与结果不变 | 通过 / L0 |
| 计划必须 `approved` 且有批准 | 纯检查拒绝其他状态 | prepared/discarded/缺批准 → `precondition_failed` | 通过 / L0 |
| 派发记录必须是 `intent_recorded` | 纯检查拒绝终态记录 | succeeded/failed/unknown → `precondition_failed` | 通过 / L0 |
| 模式与目标不可漂移 | 比较 mode/plan/revision/account/course/assignment | 逐项漂移均拒绝 | 通过 / L0 |
| 摘要与期限不可漂移 | 比较计划摘要与批准期限 | 两项漂移均拒绝 | 通过 / L0 |
| 覆盖关系双向一致 | 首次提交拒绝 `supersedes`；重交比较 id/状态/attempt/时间 | 缺少、多出、id/attempt/时间漂移均拒绝 | 通过 / L0 |
| 有序文件引用不可漂移 | 逐项比较长度、派发 id、远端 id、文件名/长度/摘要 | 缺项、增项、改字段与交换顺序均拒绝 | 通过 / L0 |
| 回读记录作为结算依据 | `settle`/update 改用回读记录 | 提交 19 项、重交 12 项回归 | 通过 / L0 |

### 9.22 E1-d-22：跨 handler 共享账户派发锁（2026-11-15，已实施）

实现文件：

- `application/keyedLock.ts`：既有 `KeyedLock.run(key, action)` 保持进程内按账户 FIFO 串行，不跨进程、不替代事务。
- `application/courseUploadDispatchService.ts`：选项新增必需的 `lock: KeyedLock`。派发顺序改为“能力门 → 读取计划取账户 → `lock.run(account_id)` → 锁内重新读取并复核”；锁内步骤仍是 revision、批准/期限、文件序号与快照、账户/连接器、重复派发、本地预检、远端作业复核、字节重读、`intent_recorded` 写入与回读、调用前意图检查、连接器调用、结算。外层读取只用于取锁键，所有守卫在锁内重跑。
- `application/courseSubmissionDispatchService.ts`：同样新增必需 `lock`；锁内重新读取计划后执行 revision/模式/能力门/批准与期限/自洽摘要/账户/重复派发/文件引用/远端作业与提交/基线/摘要重算/期限重检/意图写入与回读/调用前检查/连接器调用/只读核验/结算。
- `application/socialReactService.ts`：不再自建 `new KeyedLock()`，改为使用注入的 `lock`；`dispatch` 与 `reconcile` 的锁键仍是计划账户 id。
- `application/services.ts`、`application/socialServices.ts`：`ActionCenterOptions` / `SocialActionCenterOptions` 新增可选 `lock`；缺省仍由各组合根创建一把锁，调用方传入同一实例时同账户跨 handler 串行。邮件 `ActionService` 原本就由 host 注入锁。
- `entries/r8Canvas.ts`：模块级 `ACCOUNT_LOCK` 同时传给上传与提交/重交派发服务。
- `test/application/actionAccountLock.test.ts`：6 项，覆盖同键 FIFO 串行、不同键并行、失败释放队列，课程上传与提交共用同一实例时的同账户排队（并发峰值 1、两次都在锁内以 `revision_conflict` 结束）、能力门先于入队，以及社交组合根把注入锁用于计划账户。

行为边界：锁只覆盖派发临界区，不包住 `prepare`/`approve`/只读查询；它不是分布式锁、不跨进程、不替代事务或唯一索引。锁内失败不会产生重试；`intent_recorded`、unknown 只核对等规则不变。`KeyedLock` 只是 host 侧进程内约束，多进程或多主机部署仍需数据库/外部协调，本批不声称具备。不新增表或字段，schema 仍为 **21**。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过（`tsc -p tsconfig.build.json`）。
- `npx vitest run test/application/actionAccountLock.test.ts test/application/courseUploadDispatch.test.ts test/application/courseSubmission.test.ts test/application/courseResubmit.test.ts test/application/socialReact.test.ts test/application/actionCenter.test.ts`：6 文件、108 项通过。
- `npm test`：96 文件、879 项通过、1 项跳过，共 880 项。本切片新增 1 文件、6 项。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 锁由 host 持有 | 课程两个派发服务改为必需注入 `lock` | 缺锁无法通过类型检查 | 通过 / L0 |
| 同账户跨 handler 串行 | 上传与提交共用同一实例 | 持锁时两者排队，并发峰值 1 | 通过 / L0 |
| 同键 FIFO、失败释放 | 复用 `KeyedLock` | 顺序、失败后继续、不同键并行三项 | 通过 / L0 |
| 所有守卫仍在锁内 | 锁内重新读取计划并重跑检查 | 上传 16 项、提交 19 项、重交 12 项回归 | 通过 / L0 |
| 能力门顺序不变 | 上传在入队前、提交在锁内 revision 之后 | 只读能力 manifest → `forbidden`，锁为空 | 通过 / L0 |
| 社交不再自建锁 | `SocialReactService` 使用注入实例 | 组合根注入锁后按计划账户入队 | 通过 / L0 |
| 不扩大权限或副作用 | 仅接线与包装 | 不重试、不新增外部调用；schema 仍 21 | 通过 / L0 |

### 9.23 E1-d-23：类型化 ActionHandler 契约与 host 派发宿主（2026-11-15，已实施）

实现文件：

- `contracts/actionHandler.ts`：新增 `ActionHandlerMetadata`（`action_kind`、`capability`、`canonicalization_version`）与 `ActionHandler<TCommand, TResult>`。处理器只有四个分离步骤：`parse`（锁外解析与标识规范化）、`prepare`（锁外只读准备并返回账户锁键，含能力门）、`execute`（锁内执行：先写持久意图、至多调用一次）、`query`（只读核对）；`execute` 与 `query` 至少实现其一，接口本身不做权限判断。
- `application/actionDispatchHost.ts`：`ActionDispatchHost` 只持有 host 注入的 `KeyedLock`。`dispatch` 先做锁外准备，再按处理器返回的账户键入锁执行；`query` 同样按账户串行且只读。缺少 `execute`/`query` 时以 `precondition_failed` 明确拒绝，且发生在准备与入锁之前；宿主不重试、不换通道。
- `application/socialReactService.ts`：首个适配。派发与核对各实现一个 `ActionHandler`；`dispatch`/`reconcile` 只做解析与命令记录，随后交给宿主；原锁内主体拆为 `dispatchLocked`/`reconcileLocked`，检查顺序、错误码、意图写入、连接器调用与只读核对逐行保留，服务内不再自建锁。
- `test/application/actionDispatchHost.test.ts`：6 项，覆盖锁外准备、锁内执行、同键串行与失败释放队列、不同键并行、缺少 `execute`/`query` 时明确拒绝且不进入临界区，以及核对在账户锁内只读执行。

行为边界：本切片只引入契约并把社交用例接到宿主；课程上传/提交与邮件派发仍直接使用注入锁，行为不变。`ActionHandler` 不是授权对象——锁键只用于串行化，能力门、批准绑定、载荷摘要与账户检查仍由处理器在锁内重跑。类型化的“最终预览”已由 E1-d-31 提供本机工作台只读投影（不接入派发路径，§9.31）；目标前置检查已由 E1-d-30 提供本机工作台只读投影（不接入派发路径，§9.30）；批准消费已由 E1-d-26 统一（§9.26）。不新增表或字段，schema 仍为 **21**。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过（`tsc -p tsconfig.build.json`）。
- `npx vitest run test/application/actionDispatchHost.test.ts test/application/socialReact.test.ts test/application/actionAccountLock.test.ts test/application/ledgerReconcile.test.ts test/application/actionCenter.test.ts`：5 文件、77 项通过。
- `npm test`：97 文件、885 项通过、1 项跳过，共 886 项。本切片新增 1 文件、6 项。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 动作步骤类型化 | `ActionHandler` 的 `parse`/`prepare`/`execute`/`query` | 契约实现与类型检查 | 通过 / L0；接口不含权限判断 |
| host 持有锁 | `ActionDispatchHost` 只接收 `KeyedLock` | 宿主 6 项测试 | 通过 / L0；处理器不自建锁 |
| 锁外准备、锁内执行 | `dispatch` 先 `prepare` 再 `lock.run` | 事件顺序与 `lock.keys` 断言 | 通过 / L0；准备时无临界区记录 |
| 同键串行、失败释放 | 复用 `KeyedLock` | 并发峰值 1、失败后第二个派发成功、`pendingKeys` 归零 | 通过 / L0；不跨进程 |
| 不同键并行 | 键来自处理器 | 两个账户并发峰值为 2 | 通过 / L0 |
| 不支持的操作明确拒绝 | 缺 `execute`/`query` 抛 `precondition_failed` | 准备与 `lock.keys` 均未发生 | 通过 / L0；不兜底重发 |
| 社交行为不变 | 主体拆为 `dispatchLocked`/`reconcileLocked` | 社交 22 项、台账核对 10 项、行动中心 33 项回归 | 通过 / L0；错误码与事件顺序不变 |

### 9.24 E1-d-24：课程上传/提交切换到类型化宿主（2026-11-15，已实施）

实现文件：

- `contracts/actionHandler.ts`：`canonicalization_version` 改为可选。动作有版本化规范化时必须填写；课程计划/快照摘要目前尚未版本化，处理器留空而不是填占位值——这是已知缺口，不是新口径。
- `application/courseUploadDispatchService.ts`：实现 `ActionHandler<UploadDispatchCommand, CourseUploadDispatch>`。`parse` 做 actor 校验、schema 解析与上传计划 id 规范化；`prepare` 先过 `course.upload` 能力门、再读取计划并返回账户锁键（能力门仍在锁外、任何读取与网络之前）；`execute` 进入锁内主体。锁内重新取冻结 manifest 供出口校验，注册表不可变因此结果与锁外一致。
- `application/courseSubmissionDispatchService.ts`：实现 `ActionHandler<SubmitCommand, CourseSubmissionDispatch>`。`parse` 做 actor 校验、schema 解析与提交计划 id 规范化；`prepare` 只读取计划取账户键；`execute` 保持原顺序——revision、`expected_mode`、按模式能力门（`course.submit`/`course.resubmit`）、批准/期限、自洽摘要、账户/连接器、重复派发、文件与远端复核、意图写入与回读、调用前检查、连接器调用、只读核验、结算。
- `test/application/actionAccountLock.test.ts`：新增 1 项，验证提交能力门仍在锁内：未声明 `course.submit` 时按账户入队后返回 `forbidden`，并发峰值为 1，零连接器调用。

行为边界：两个服务不再直接调用 `KeyedLock.run`，改由 host 宿主统一获取账户锁；`prepare` 的锁外读取只用于取锁键，不能代替锁内复核。上传能力门仍在入锁之前（保持 E1-d-22 的先行拒绝），提交能力门仍在锁内 revision/模式之后。错误码、事件顺序、`intent_recorded` 写入与结算、`unknown` 只核对不重发均未改变；邮件派发仍直接使用注入锁。不新增表或字段，schema 仍为 **21**。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过（`tsc -p tsconfig.build.json`）。
- `npx vitest run test/application/courseUploadDispatch.test.ts test/application/courseSubmission.test.ts test/application/courseResubmit.test.ts test/application/actionAccountLock.test.ts test/application/actionDispatchHost.test.ts`：5 文件、60 项通过。
- `npm test`：97 文件、886 项通过、1 项跳过，共 887 项。本切片新增 1 项（复用既有文件）。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 课程派发经 host 宿主 | 两个服务实现 `ActionHandler`，不再直接 `lock.run` | 上传 16、提交 19、重交 12 项回归 | 通过 / L0；锁键仍为计划账户 |
| 上传能力门先于入锁 | `prepare` 先断言 `course.upload` 再读计划 | E1-d-22 的 `forbidden` + 锁为空用例 | 通过 / L0 |
| 提交能力门仍在锁内 | `execute` 内按模式断言 | 新增用例：入队后 `forbidden`，峰值 1 | 通过 / L0；顺序未变 |
| 锁内复核不省略 | 锁内重读计划并重跑全部守卫 | 三个课程测试文件回归 | 通过 / L0 |
| 错误码与意图顺序不变 | 主体代码原样迁入 `execute` | revision/批准/意图相关断言 | 通过 / L0 |
| 不伪造规范化版本 | `canonicalization_version` 可选，课程留空 | 类型检查 | 通过 / L0；课程摘要版本化仍属缺口 |
| 不扩大权限或副作用 | 仅接线 | 不重试、无新增外部调用；schema 仍 21 | 通过 / L0 |

### 9.25 E1-d-25：邮件派发/核对切换到类型化宿主（2026-11-15，已实施）

实现文件：

- `application/actionService.ts`：`ActionService` 实现两个 `ActionHandler<命令, 结果>`。派发处理器声明 `action_kind: "email.send"`、`capability: "email.send"` 与真实的 `canonicalization_version: "email.send.v1"`；`parse` 做 actor 校验与 schema 解析，`prepare` 先读取计划取账户键、再断言 `email.send` 能力门（与旧顺序一致：计划缺失先报 `precondition_failed`，未声明能力报 `forbidden`），`execute` 进入原锁内主体。核对处理器只读取计划取键，不经过 `email.send` 能力门（它只查询既有回执，不产生新外部写），`query` 只读执行。服务不再自行调用 `lock.run`，改由 `ActionDispatchHost` 统一获取账户锁。
- 锁内主体逐行迁入 `dispatchLocked`/`reconcileLocked`：预检（revision、重复派发、批准状态/绑定/批准人/设备、计划期限/期限、nonce、账户同意、承诺、canonical 载荷与摘要）、`persistIntent`（消费批准、写意图、`dispatch_intent`）、`assertIntentRecordedBeforeCall`、连接器至多一次、只读核验与结算；核对仍只查询并把无回执的 `dispatch_intent`/`dispatched` 落为 unknown，不重发、不换通道。
- `test/application/actionAccountLock.test.ts`：新增 2 项——注入锁后邮件派发与核对都按计划账户进入临界区（峰值 1、发送 1 次）；未声明 `email.send` 时在入锁前返回 `forbidden`，锁为空且零发送。

行为边界：能力门、批准消费时机、错误码、事件顺序、`intent_recorded` 写入与结算、`unknown` 只核对不重发均未改变；`email.send.v1` 是既有规范化版本，不是本切片新造。邮件仍是唯一未统一批准规则的动作族——本切片只换派发宿主，统一批准规则仍属后续行为变化批次；类型化的最终预览已由 E1-d-31 提供只读投影（§9.31）；目标前置检查已由 E1-d-30 提供只读投影（§9.30）；批准消费已由 E1-d-26 以同一规则统一（§9.26）。不新增表或字段，schema 仍为 **21**。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过（`tsc -p tsconfig.build.json`）。
- `npx vitest run test/application/actionCenter.test.ts test/application/emailSendFlow.test.ts test/application/deviceApproval.test.ts test/application/mobileApproval.test.ts test/application/actionAccountLock.test.ts test/application/actionDispatchHost.test.ts`：6 文件、98 项通过。
- `npm test`：97 文件、888 项通过、1 项跳过，共 889 项。本切片新增 2 项（复用既有文件）。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 邮件派发经 host 宿主 | `dispatch` 只解析命令，锁由 `ActionDispatchHost` 获取 | 手机/本机批准派发回归 50 项 | 通过 / L0；锁键仍为计划账户 |
| 能力门先于锁且零调用 | `prepare` 读计划后断言 `email.send` | 新增用例：`forbidden`、锁为空、发送 0 | 通过 / L0 |
| 锁内主体不省略 | 预检、意图写入、调用前检查、核验与结算原样迁入 `execute` | `actionCenter` 33 项、`emailSendFlow` 15 项回归 | 通过 / L0；顺序与错误码不变 |
| 核对按账户串行且只读 | `query` 经同一宿主，不经过发送能力门 | 新增派发后核对用例（两次入锁、峰值 1） | 通过 / L0；不重发 |
| 规范化版本真实存在 | 处理器声明 `email.send.v1` | 类型检查与既有版本断言 | 通过 / L0；未新造版本 |
| 不扩大权限或副作用 | 仅接线 | 无新增外部调用；schema 仍 21 | 通过 / L0 |

### 9.26 E1-d-26：三类批准统一消费（2026-11-15，已实施）

实现文件：

- `domain/approvalConsumption.ts`（新增）：共享“每份批准最多消费一次”的纯规则。`isApprovalConsumed`/`assertApprovalNotConsumed` 只读取可选 `consumed_at`；`consumeApprovalOnce` 返回带 `consumed_at` 的副本且不改原对象；`consumeIssuedApproval` 只接受 `ActionApproval.state === "issued"`，其余状态返回既有 `approval_consumed`。两者都不修改 `plan_revision`、载荷摘要、nonce 或期限。
- `contracts/social.ts`、`contracts/course.ts`：`SocialReactApproval`、`CourseUploadApproval`、`CourseSubmissionApproval` 增加可选 `consumed_at`；邮件 `ActionApproval` 沿用既有 `state`/`consumed_at`。
- `infrastructure/sqlite/rows.ts`：三份内嵌批准 JSON 的严格 schema 接受可选 `consumed_at`（1–64 字符）；不新增表或迁移，schema 仍为 **22**，旧行缺少该字段照常解析。
- `domain/socialApproval.ts`：在终态检查之后、revision/摘要比较之前断言批准未被消费；已消费的 `approved` 计划返回 `approval_consumed`。
- `application/socialReactService.ts`、`courseUploadDispatchService.ts`、`courseSubmissionDispatchService.ts`：在写派发意图的同一事务内用 `consumeApprovalOnce` 更新计划批准，再写派发记录；计划 `revision` 原样传回 `updateXxxPlan`，因此不产生“消费即修订”副作用。
- `application/actionService.ts`：`persistIntent` 保留原有状态检查、设备复核与意图唯一性检查的顺序，仅把消费记录改由 `consumeIssuedApproval` 构造。
- `application/approvalContextService.ts`：social/课程投影按 `consumed_at` 报告 `approval_state: "consumed"`，verdict 经既有优先级落为 `unavailable`；绑定字段列表与 `approver_surface`/期限行为不变。

测试：新增 `test/domain/approvalConsumption.test.ts`（3 项）；`socialReact.test.ts` +2、`courseUploadDispatch.test.ts` +2、`courseSubmission.test.ts` +2、`emailSendFlow.test.ts` +2、`approvalContext.test.ts` +1，共 12 项。覆盖：派发后批准带 `consumed_at` 且批准修订/摘要/期限不变、重启后仍可读；已消费批准（或被人为改回 `approved` 的计划）拒绝派发、连接器 0 次且无派发行；投影报告 `consumed`/`unavailable`；旧批准 JSON 无 `consumed_at` 仍可加载。

行为边界：本切片只统一“消费一次”的时机与规则，不提升批准模型。social 与课程仍是 `local_user` 简化为——`actor`、`account_subject`、`policy_consent`、`nonce` 等字段没有补齐，真实平台写权限仍被能力门与真实账户授权挡在外面；邮件的批准状态机、设备复核与 nonce 校验未改变。消费与意图写入同事务，连接器调用次数、`intent_recorded`/`dispatching` 顺序、`unknown` 只核对不重发、错误码优先级（课程重复派发仍先报 `action_already_dispatched`）均保持不变。消费失败不会回滚已完成的远端调用；它只阻止在“意图尚未写入”时发起新调用。不新增表或字段，`DOMAIN_DB_SCHEMA_VERSION` 仍为 **22**。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 每份批准最多消费一次 | 新增共享纯规则；邮件与内嵌批准共用语义 | `approvalConsumption` 3 项；重复消费返回 `approval_consumed` | 通过 / L0 |
| 消费与意图同事务 | 三个派发服务在同一事务内更新计划批准并写派发记录 | 派发后读取计划：`consumed_at` 已写，派发记录同时存在 | 通过 / L0 |
| 消费不增加修订 | 计划更新沿用原 `revision` | 三条派发路径断言批准 `plan_revision`/摘要/期限不变 | 通过 / L0 |
| 已消费批准零调用 | 社交在绑定阶段拒绝；课程在意图事务内拒绝 | 合成篡改用例：`approval_consumed`，连接器 0 次、派发 0 行 | 通过 / L0 |
| 错误码优先级不变 | 终态/重复派发检查仍在消费断言之前 | 既有重复派发用例仍为 `action_already_dispatched` | 通过 / L0 |
| 投影如实报告消费 | 内嵌批准按 `consumed_at` 报告 `consumed` | `approvalContext` 新增 social/上传/提交用例，verdict 为 `unavailable` | 通过 / L0 |
| 旧数据兼容 | 可选 JSON 字段，无迁移 | 既有重启用例 + 新增 `reopen` 断言 | 通过 / L0；schema 仍 22 |
| 不扩大批准权限 | 未补 actor/subject/consent/nonce，未改能力门 | 类型检查与既有真实账户边界用例 | 通过 / L0；批准规则提升已由 E1-d-27 继续（§9.27） |

### 9.27 E1-d-27：内嵌批准绑定提升（2026-11-15，已实施）

实现文件：

- `contracts/social.ts`、`contracts/course.ts`：`SocialReactApproval`、`CourseUploadApproval`、`CourseSubmissionApproval` 增加可选 `approver`（复用 `ApprovalApprover` 结构）、`account_subject_ref` 与 `consent_version`；social 批准另加可选 `expires_at`。字段可选只为兼容旧行；缺少提升字段的批准不能授权新派发。
- `domain/embeddedApprovalBinding.ts`（新增）：三类内嵌批准共享的提升绑定规则。`hasRaisedEmbeddedApproval`/`assertRaisedEmbeddedApproval` 要求三项字段齐全，否则 `stale_approval`（“批准缺少账户绑定字段，请重新批准”）；`assertEmbeddedApprovalApprover` 要求批准人 `verified === true` 且 actor id/surface 与派发 actor 一致，否则 `actor_mismatch`；`assertEmbeddedApprovalMatchesPlan` 比较 social 批准与计划快照的账户主体/同意版本；`assertEmbeddedApprovalMatchesAccount` 比较课程批准与当前账户主体/同意版本；`assertEmbeddedApprovalUnexpired` 只比较批准自身期限，`now >= expires_at` 或无效时间失败关闭。纯函数：不读存储、不消费批准、不写状态。
- `domain/socialApproval.ts`：`assertSocialApprovalBinding(plan, actor)` 在终态/未批准/已消费/revision 与摘要之后，要求批准已提升、批准人与 actor 一致、账户主体与同意版本与计划一致；新增 `assertSocialApprovalUnexpired(approval, now)`，旧批准缺少期限按 `stale_approval` 拒绝。
- `domain/courseApprovalBinding.ts`：上传/提交绑定函数接收 actor，在原有状态、revision 与摘要检查之后要求批准已提升且批准人一致；新增 `assertCourseApprovalAccountBinding(approval, account)`，课程计划不保存账户主体快照，因此批准记录与当前账户逐项比较：主体不一致 → `account_subject_mismatch`，同意版本不一致 → `consent_missing`。
- `application/socialReactService.ts`：批准允许 `prepared | approved`，重新批准旧格式批准时在原记录上更新（revision+1，状态仍为 `approved`）；签发批准时写入 `approver`（来自已校验 actor）、`account_subject_ref` 与 `consent_version`（来自计划），并把自身期限设为 `min(plan.expires_at, now + 15 分钟)`。派发先做绑定检查，再判计划期限（`action_expired`），最后判批准期限（`approval_expired`），顺序固定。
- `application/courseUploadPlanService.ts`、`courseSubmissionPlanService.ts`：签发的批准写入 `approver`、`account_subject_ref` 与 `consent_version`；“已批准且未过期”守卫只在批准已提升时阻止重复批准，因此旧格式批准可在原记录上升级。课程批准期限沿用既有 TTL，不与远端作业窗口混同。
- `application/courseUploadDispatchService.ts`、`courseSubmissionDispatchService.ts`：批准绑定检查接收 actor；账户主体/同意版本绑定放在重复派发检查之后、本地预检与远端读取之前，保持 `action_already_dispatched` 的既有优先级。
- `infrastructure/sqlite/rows.ts`：三份内嵌批准 JSON 的严格 schema 接受可选 `approver`、`account_subject_ref`、`consent_version` 与 social `expires_at`。不新增表或迁移，`DOMAIN_DB_SCHEMA_VERSION` 仍为 **22**；旧行照常解析。
- `application/approvalContextService.ts`：social/课程投影在有提升字段时报告 `actor`、`account_subject`、`policy_consent`、`expiry` 的真实来源与一致性，并补充 `approver_surface`/`approval_expires_at`；nonce 仍报告 `none`，因此 verdict 仍可能因 nonce 缺失落为 `incomplete`。

测试：新增/更新共 27 项。覆盖：批准记录绑定批准人、账户主体、同意版本与期限（social 期限不超过 15 分钟且不晚于计划期限）；其他 actor 派发 → `actor_mismatch` 且连接器 0 次；social 计划同意版本漂移 → `stale_approval`；批准自身期限已到 → `approval_expired` 且计划仍为 `approved`；课程账户主体漂移 → `account_subject_mismatch`；课程同意版本漂移 → `consent_missing`；旧格式批准派发 → `stale_approval`，重新批准后仅在原记录上更新并可成功派发/提交；批准上下文投影报告真实绑定且 nonce 仍缺失。

行为边界：本切片只把“批准人、账户主体、同意版本（social 另加批准期限）”纳入内嵌批准与派发检查，不引入单次 nonce（缺少设备挑战接缝；后续由 E1-d-28 以批准绑定的 private 对象引补上，见 §9.28）与 `policy_version`（缺少策略来源；后续由 E1-d-29 以 host 策略常量纳入，见 §9.29）。批准仍标记 `approved_by: "local_user"`，真实平台写权限仍由能力门与账户授权阻挡；邮件的 `ActionApproval` 状态机、设备复核与 nonce 校验未改变。检查顺序保持：social 终态/未批准/已消费/revision/摘要 → 提升字段/批准人/计划一致 → 计划期限 → 批准期限；课程 revision → 批准状态/摘要/提升字段/批准人 → 批准期限 → 文件/快照 → 账户存在/连接器 → 重复派发 → 账户主体/同意 → 预检与远端复核。连接器调用次数、`intent_recorded`/`dispatching` 顺序、`unknown` 只核对不重发、消费与意图同事务均不变。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过（`tsc -p tsconfig.build.json`）。
- `npx vitest run test/application/courseUploadDispatch.test.ts test/application/courseSubmission.test.ts test/application/socialReact.test.ts test/application/courseResubmit.test.ts test/application/approvalContext.test.ts test/application/legacySocialSchema.test.ts test/domain/socialApproval.test.ts test/domain/courseApprovalBinding.test.ts`：8 文件、133 项通过。
- `npm test`：101 文件、963 项通过、1 项跳过，共 964 项。本切片新增 27 项（含改写既有测试文件的用例）。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 批准必须绑定批准人 | 批准记录写入 `approver`，派发要求 actor 与 surface 一致 | 其他 actor → `actor_mismatch`；连接器 0 次、派发 0 行 | 通过 / L0 |
| 批准绑定账户主体 | social 对比计划快照；课程对比当前账户 | 计划/账户主体漂移 → `stale_approval`/`account_subject_mismatch` | 通过 / L0；课程无主体快照 |
| 批准绑定同意版本 | 签发时记录计划/账户同意版本并在派发前比较 | 同意漂移 → `stale_approval`/`consent_missing` | 通过 / L0 |
| social 批准自身期限 | 默认 `min(计划期限, now+15min)`；独立于计划期限 | 批准期限到 → `approval_expired`，计划仍 `approved` | 通过 / L0；缺期限按旧批准拒绝 |
| 旧批准不能授权新派发 | 缺提升字段 → `stale_approval` | 注入旧格式批准后派发失败、零调用 | 通过 / L0；读取兼容不变 |
| 旧批准可就地升级 | social/课程重新批准在原记录上更新 revision+1 | 重新批准后派发成功、连接器 1 次 | 通过 / L0；状态仍为 `approved` |
| 错误码顺序不变 | 计划过期、重复派发、消费检查保持原优先级 | 既有 social/课程/邮件回归 | 通过 / L0 |
| 投影如实报告绑定 | 有提升字段时报告真实来源与一致性 | 投影测试：`approver_surface`、`approval_expires_at`、nonce 仍 `none` | 通过 / L0；verdict 仍可能为 `incomplete` |
| 旧数据兼容 | 可选 JSON 字段，无迁移 | 旧行加载、重启与 legacy social schema 用例 | 通过 / L0；schema 仍 22 |
| 不扩大权限 | 未引入 nonce/policy_version，未改能力门 | 类型检查与既有真实账户边界用例 | 通过 / L0 |

### 9.28 E1-d-28：内嵌批准单次 nonce 绑定（2026-11-15，已实施）

实现文件：

- `contracts/social.ts`、`contracts/course.ts`：`SocialReactApproval`、`CourseUploadApproval`、`CourseSubmissionApproval` 增加可选 `nonce_ref: ObjectRef`。字段可选只为兼容旧行；缺少引用的批准不能授权新派发。对象必须是 `approval_nonce` 种类且 `sensitivity: "private"`。
- `infrastructure/sqlite/rows.ts`：三份内嵌批准 JSON 的严格 schema 接受可选 `nonce_ref`（复用 `objectRefJsonSchema`）。不新增表或迁移，`DOMAIN_DB_SCHEMA_VERSION` 仍为 **22**；旧行照常解析。
- `domain/embeddedApprovalBinding.ts`：新增 `EmbeddedApprovalNonceFields`、`NoncedEmbeddedApproval`、`hasEmbeddedApprovalNonce` 与 `assertEmbeddedApprovalNonce`。缺少引用 → `stale_approval`（“批准缺少单次 nonce，请重新批准”）；种类或敏感度不符 → `stale_approval`（“批准 nonce 引用无效，请重新批准”）。纯函数：不读存储、不消费批准、不写状态。
- `application/approvalNonce.ts`（新增）：`issueEmbeddedApprovalNonce` 在批准事务内用 `insertPrivateObject` 写入 `approval_nonce` 对象（内容为 `ids.next("nonce")`）并返回引用；`assertIssuedEmbeddedApprovalNonce` 在派发事务内读取该对象，缺失/版本不符/内容为空 → `stale_approval`（“批准 nonce 已不可用/引用无效，请重新批准”）；`isEmbeddedApprovalNonceAvailable` 供只读投影使用，批准已消费或对象不可用时返回 `false`，不读取明文。
- `application/socialReactService.ts`：批准签发时在同一事务写入 `nonce_ref`；批准幂等短路同时要求提升字段齐全与 nonce 对象可用；派发在批准期限检查之后、账户/连接器/摘要重算之前核验 nonce。
- `application/courseUploadPlanService.ts`、`courseSubmissionPlanService.ts`：批准与 nonce 对象在同一事务签发；“已批准且未过期”短路要求 nonce 对象仍可用，因此 nonce 对象丢失时允许重新批准恢复。
- `application/courseUploadDispatchService.ts`、`courseSubmissionDispatchService.ts`：在批准期限检查之后、文件/快照/账户/连接器检查与任何远端调用之前核验 nonce。
- `application/approvalContextService.ts`：social/课程投影按批准引用与对象可用性报告 `nonce` 的 `approval`/`none` 来源与一致性；不读取 nonce 明文。
- `domain/socialApproval.ts`：仅更新注释，说明 nonce 由服务在派发前核验；绑定纯函数不读存储。

nonce 不单独记账，也不消费 nonce 对象自身：单次性由批准的一次性消费（`consumed_at`）与派发意图唯一键共同保证。重新批准（含 social/课程就地续签）每次签发新的 nonce 对象，旧 nonce 不再被任何批准引用。nonce 明文只留在私有对象中，不进入日志、通知、投影输出、派发结果或错误消息。

测试：新增 10 项。覆盖：批准签发 `approval_nonce`/`private` 引用且对象内容非空；派发恰好消费一次，重复派发为 `action_already_dispatched` 且连接器仍 1 次；派发结果与安全日志不含 nonce 明文；删除 nonce 对象后派发 → `stale_approval`、连接器 0 次、派发 0 行，重新批准签发新 `object_id` 后可派发一次（social/上传/提交三路径）；缺少 `nonce_ref` 的旧批准 → `stale_approval`、零调用，重新批准后成功；重启后 nonce 引用持久且仍只派发一次；投影对新批准报告 `bound`，对旧批准如实报告 `nonce` 缺失且 `incomplete`；课程上传批准严格结构测试单独断言 `nonce_ref` 形状。

行为边界：本切片只把“批准签发的 private nonce 引用”纳入内嵌批准与派发检查。不引入独立 nonce 台账、schema 迁移、`nonce_reused` 错误码的新使用或设备挑战；`policy_version` 随后由 E1-d-29 以 host 策略常量纳入（§9.29）；邮件 `ActionApproval` 的 `nonce_ref`/`approval_nonce_ref` 与设备 challenge 校验未改变。单次性不等同于“nonce 值全局不可重复”：host 只保证每个批准引用一个 private 对象，且批准最多消费一次。检查顺序保持：social 终态/未批准/已消费/revision/摘要 → 提升字段/批准人/计划一致 → 计划期限 → 批准期限 → nonce 可用性 → 账户/连接器/摘要重算 → 意图事务（消费）→ 连接器；课程 revision → 批准状态/摘要/提升字段/批准人 → 批准期限 → nonce 可用性 → 文件/快照 → 账户存在/连接器 → 重复派发 → 账户主体/同意 → 预检与远端复核 → 意图事务 → 连接器。能力门、真实账户授权、`unknown` 只核对不重发、消费与意图同事务均不变。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过（`tsc -p tsconfig.build.json`）。
- `npx vitest run test/domain/embeddedApprovalNonce.test.ts test/application/approvalContext.test.ts test/application/courseUploadPlan.test.ts test/application/courseUploadDispatch.test.ts test/application/courseSubmission.test.ts test/application/socialReact.test.ts`：6 文件、109 项通过。
- `npm test`：102 文件、973 项通过、1 项跳过，共 974 项。本切片新增 10 项并新增 1 个测试文件。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 批准签发绑定 nonce | 三个签发路径在同一事务写入 private `approval_nonce` 引用 | 断言种类/敏感度/世代与对象非空；重启后引用不变 | 通过 / L0 |
| 派发前核验 nonce | 三类派发在批准期限后读取对象 | 删除对象 → `stale_approval`、连接器 0 次、派发 0 行 | 通过 / L0 |
| 每份批准最多一次 | 不单独消费 nonce；沿用 `consumed_at` 与意图唯一键 | 派发后 `consumed_at` 已写；重复派发 `action_already_dispatched` | 通过 / L0 |
| 重新批准签发新 nonce | 每次批准生成新对象，旧引用不再被使用 | 重新批准 `object_id` 不同，随后派发成功一次 | 通过 / L0 |
| 旧批准失败关闭 | 缺 `nonce_ref` → `stale_approval` | 注入旧批准：零调用、零派发行；重新批准后成功 | 通过 / L0 |
| 丢失 nonce 可恢复 | 批准短路要求 nonce 可用 | 删除对象后重新批准成功（revision+1） | 通过 / L0 |
| 不泄漏 nonce 明文 | 只投影引用与可用性 | 派发结果与安全日志不含明文；投影只报来源 | 通过 / L0 |
| 旧数据兼容 | 三份 JSON 可选字段，无迁移 | 旧行加载、重启用例 | 通过 / L0；schema 仍 22 |
| 不扩大权限 | 无台账/无 `nonce_reused` 新语义/无 policy_version，能力门不变 | 类型检查与既有真实账户边界用例 | 通过 / L0 |

### 9.29 E1-d-29：内嵌批准 `policy_version` 绑定（2026-11-15，已实施）

实现文件：

- `contracts/action.ts`：新增 `EMBEDDED_APPROVAL_POLICY_VERSION = 1`，表示 host 外部写安全策略的版本。它是 host 常量而非 `AutomationPolicy.revision`，也不来自外部数据或计划内容；策略升级即递增该常量，此后旧批准失败关闭，需要重新批准。
- `contracts/social.ts`、`contracts/course.ts`：`SocialReactApproval`、`CourseUploadApproval`、`CourseSubmissionApproval` 增加可选 `policy_version`。字段可选只为兼容旧行；缺少版本的批准按旧批准拒绝，不能授权新派发。
- `infrastructure/sqlite/rows.ts`：三份内嵌批准 JSON 的严格 schema 接受可选正整数 `policy_version`。不新增表或迁移，`DOMAIN_DB_SCHEMA_VERSION` 仍为 **23**；旧行照常解析。
- `domain/embeddedApprovalBinding.ts`：新增 `EmbeddedApprovalPolicyFields`、`PolicyBoundEmbeddedApproval`、`isEmbeddedApprovalPolicyCurrent` 与 `assertEmbeddedApprovalPolicyVersion`。缺失 → `stale_approval`（“批准缺少策略版本，请重新批准”）；存在但不同 → `approval_invalidated`（“安全策略已更新，请重新批准”）。错误码区分旧批准与策略漂移，便于工作台给出不同提示。纯函数：不读存储、不消费批准、不写状态。
- `domain/socialApproval.ts`、`domain/courseApprovalBinding.ts`：在批准人检查之后比较策略版本（social 还需先通过账户主体/同意版本与计划一致检查），期限检查仍在其后；既有错误码与优先级不变。
- `application/socialReactService.ts`、`courseUploadPlanService.ts`、`courseSubmissionPlanService.ts`：签发批准时写入当前策略版本；“已批准”幂等短路额外要求策略版本当前，因此旧批准或策略漂移的批准可在原记录上重新批准（revision+1，并签发新 nonce）。
- `application/approvalContextService.ts`：`policy_consent` 绑定同时要求同意版本与策略版本存在且都匹配；不新增投影字段，来源仍为 `approval`/`none`。

行为边界：本切片只回答“批准是否由当前 host 外部写策略签发”，不改变能力门、真实账户授权、nonce 语义、派发意图/结算顺序或 `unknown` 只核对不重发。策略版本只防“策略升级后沿用旧批准”，不等于对批准内容重新评估，也不替代 actor/账户主体/同意版本/nonce 检查。检查顺序：social 终态/未批准/已消费/revision/摘要 → 提升字段/批准人/计划一致 → 策略版本 → 计划期限 → 批准期限 → nonce 可用性 → 账户/连接器/摘要重算；课程 revision → 批准状态/摘要/提升字段/批准人 → 策略版本 → 批准期限 → nonce 可用性 → 文件/快照 → 账户存在/连接器 → 重复派发 → 账户主体/同意 → 预检与远端复核。邮件 `ActionApproval` 的策略/期限字段与设备复核未改变。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过（`tsc -p tsconfig.build.json`）。
- `npx vitest run test/domain/embeddedApprovalPolicy.test.ts test/domain/socialApproval.test.ts test/domain/courseApprovalBinding.test.ts test/application/socialReact.test.ts test/application/courseUploadPlan.test.ts test/application/courseUploadDispatch.test.ts test/application/courseSubmission.test.ts test/application/approvalContext.test.ts`：8 文件、154 项通过。
- `npm test`：103 文件、996 项通过、1 项跳过，共 997 项。本切片新增 20 项并新增 1 个测试文件。

测试覆盖：批准签发写入当前策略版本；social/上传/提交策略漂移 → `approval_invalidated`、连接器 0 次、派发 0 行，重新批准（revision+1、策略当前、新 nonce）后可派发/提交一次；缺少策略版本的旧批准 → `stale_approval`、零调用，重新批准后成功；领域纯函数对缺失/漂移分别返回稳定错误码；投影对旧批准报告 `policy_consent` 缺失（`incomplete`），对漂移报告 `policy_consent` 漂移（`drifted`）；上传批准严格结构测试断言 `policy_version` 形状。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 批准绑定策略版本 | 三个签发路径写入 host 策略常量 | 断言批准携带当前版本；旧批准缺字段被拒 | 通过 / L0 |
| 策略漂移失败关闭 | 派发前比较常量 | 注入 `policy_version + 1` → `approval_invalidated`、0 调用、0 派发行 | 通过 / L0；连接器未被调用 |
| 旧批准不能授权新派发 | 缺 `policy_version` → `stale_approval` | 移除字段后派发失败、零调用 | 通过 / L0；读取兼容不变 |
| 漂移/旧批准可就地恢复 | 幂等短路要求策略当前；重新批准 revision+1 并换新 nonce | 重新批准后派发/提交恰好一次 | 通过 / L0 |
| 投影如实报告 | `policy_consent` 同时要求同意与策略匹配 | 缺失 → `incomplete`；漂移 → `drifted`，绑定来源正确 | 通过 / L0；不新增字段 |
| 错误码与顺序不变 | 策略检查置于批准人之后、期限/nonce 之前 | 既有 social/课程/邮件回归 | 通过 / L0 |
| 旧数据兼容 | 可选 JSON 字段，无迁移 | 旧行加载、重启与 legacy 用例 | 通过 / L0；schema 仍 23 |
| 不扩大权限 | 常量不来自外部；未改能力门/真实账户授权 | 类型检查与既有真实账户边界用例 | 通过 / L0 |

### 9.30 E1-d-30：统一目标前置检查（只读）（2026-11-15，已实施）

实现文件：

- `contracts/targetPrecheck.ts`：新增 `TargetPrecheck`、`TargetPrecheckInput` 与三个固定枚举。九项检查按固定顺序为 `plan_state`、`plan_window`、`account_present`、`account_active`、`account_service`、`account_subject`、`consent_version`、`approval_binding`、`dispatch_not_started`；每项状态为 `pass | fail | not_applicable`，结论为 `ready | blocked`，`blockers` 只按该顺序列出 `fail` 项。
- `contracts/schemas.ts`：新增严格输入 `{ ledger, record_id }`，与批准上下文同形；不接受 `safe_ref`，不跨台账回退。
- `domain/targetPrecheck.ts`：纯评估器。时间窗在 `notBefore`/`expiresAt` 均为空时记 `not_applicable`；任一存在但无法解析、`now < notBefore` 或 `now >= expiresAt` 记 `fail`。账户不存在时 `account_present` 失败，其余账户项记 `not_applicable`；账户存在但非 `active`、服务族不符、主体 `ObjectRef` 不等或同意版本不等分别失败。缺少本地可比较字段时记 `not_applicable`，不从计划或账户猜测补齐。
- `application/targetPrecheckService.ts`：四类台账各自读取真实计划并组装事实。邮件用 `execution_state`、`not_before`/`expires_at`、计划主体/同意版本与回执或 `dispatch_intent/dispatched/succeeded/unknown` 判断已派发；social 用 `state`、`expires_at`、派发记录；课程上传/提交用 `state` 与派发记录，主体/同意版本只取内嵌批准，课程计划没有可比较的自身时间窗时 `plan_window` 为 `not_applicable`。`approval_binding` 只消费 E1-d-8 的结论，要求 `verdict === "bound"`；不重复展开八字段。
- `application/workbenchService.ts`、`application/services.ts`：新增 `getTargetPrecheck(actor, input)`，沿用 `requireUnlocked`，由组合根注入服务。`application/approvalContextService.ts` 与四类派发路径未改。
- `ports/logger.ts`：新增命令名 `getTargetPrecheck`。

行为边界：本切片只回答“本机现在能验证的派发前置条件是否仍成立”，不是授权，也不改变派发。结果不含正文、收件人、摘要值、账户 subject、nonce 原文、social 目标对象或课程文件；入口只做单次 `store.read`，不调用任何连接器、不创建/续签批准、不消费 nonce、不写意图或活动。未覆盖：连接器能力门与注册表绑定、远端作业/对象存在性与可达性、账户健康探测、手机入口与 HTTP 路由、派发路径采用本投影（派发仍在账户锁内重跑全部既有检查，可能比本投影更严格）。课程计划没有自身时间窗，批准期限由 `approval_binding` 覆盖；`account_subject`/`consent_version` 在没有内嵌批准时为 `not_applicable`。实际邮件计划在派发后离开 `approved`，因此 `dispatch_not_started` 与 `approval_binding` 会同时阻塞；这是如实报告，不表示可以重试。不新增表或字段，`DOMAIN_DB_SCHEMA_VERSION` 仍为 **23**。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过（`tsc -p tsconfig.build.json`）。
- `npx vitest run test/application/targetPrecheck.test.ts test/domain/targetPrecheck.test.ts`：2 文件、19 项通过。
- `npx vitest run test/application/actionCenter.test.ts test/application/socialReact.test.ts test/application/courseUploadPlan.test.ts test/application/courseUploadDispatch.test.ts test/application/courseSubmission.test.ts test/application/courseResubmit.test.ts test/application/approvalContext.test.ts test/application/workbench.test.ts test/application/ledgerLink.test.ts`：9 文件、185 项通过。
- `npm test`：105 文件、1015 项通过、1 项跳过，共 1016 项。本切片新增 2 个测试文件、19 项。

测试覆盖：九项固定顺序与全通过 `ready`；未批准计划只阻塞 `plan_state`/`approval_binding`；已批准后 `ready`，派发一次后 `dispatch_not_started`（并连带 `plan_state`/`approval_binding`）且发送次数仍为 1；账户暂停只阻塞 `account_active`；未来 `notBefore`、已过 `expiresAt`、不可解析时间与空时间窗分别覆盖；账户缺失、服务族不符、主体漂移、同意版本漂移；课程无批准时主体/同意为 `not_applicable`；上传/提交/重交的动作名；提交计划与重交计划 `ready`；账户主体漂移同时阻塞 `account_subject` 与 `approval_binding`（批准上下文如实报告 `drifted`）；未解锁、其他 actor、缺失目标分别返回 `unauthenticated`/`actor_mismatch`/`precondition_failed`；输出不含主题、正文、收件人、subject 对象 id 或摘要对象 id；邮件连接器与社交连接器调用均为 0。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 四类台账统一只读入口 | 新契约 + 四类快照 + 纯评估器 | 2 文件 19 项覆盖四类台账 | 通过 / L0 |
| 固定检查与 blockers 顺序 | 九项固定枚举，评估器按序过滤 `fail` | 全通过/多阻塞用例逐项比对 | 通过 / L0；顺序不随输入变化 |
| 时间窗失败关闭 | 不可解析、未到、已过均 `fail` | 未来 `notBefore`、过去 `expiresAt`、坏时间戳 | 通过 / L0；空窗为 `not_applicable` |
| 账户可用性与绑定 | 存在/active/服务族/主体/同意五类检查 | 缺失、暂停、服务不符、主体与同意漂移 | 通过 / L0；缺字段不猜测 |
| 批准绑定概括 | 只消费 `ApprovalContext.verdict` | 未批准 `unavailable`、漂移 `drifted` | 通过 / L0；不重复八字段分析 |
| 已派发不暗示可重试 | 回执/执行状态/派发记录 → `dispatch_not_started` | 邮件派发后检查与发送次数 | 通过 / L0；发送仍为 1 次 |
| 纯只读 | 单次读事务，无写、无连接器调用 | 连接器 0 次；既有回归 | 通过 / L0；不出现在手机路由 |
| 不改变派发行为 | 未接入派发路径；派发仍锁内重跑 | 定向 9 文件 185 项 + 全量 | 通过 / L0；派发可能更严格 |
| 数据兼容 | 无表/字段/迁移 | 全量回归 | 通过 / L0；schema 仍 23 |

### 9.31 E1-d-31：类型化最终预览（只读行动卡）（2026-11-15，已实施）

实现文件：

- `contracts/finalPreview.ts`：新增 `FinalPreview`、`FinalPreviewInput`、四类判别内容与固定枚举。头部固定为 `ledger`、`record_id`、`action_type`、`plan_revision`、`plan_state`、`plan_digest`、可选 `canonicalization_version`/`account`/`expires_at`、`content`、`approval`、`execution`、`evaluated_at`、`updated_at` 与固定 `external_write_attempted: false`。`content` 按动作族分别携带邮件目标/公开范围/最终载荷/附件元数据/时间窗/前置条件、social 平台/目标/公开范围/载荷、上传作业快照与文件快照、提交/重交模式、基线与文件。附件只给 `attachment_id`/文件名/类型/字节数/摘要，不含 `content_ref` 或字节。邮件 `preconditions` 中 `subject_matches` 的原始值含账户主体对象引用，统一降为 `matched`。
- `domain/finalPreview.ts`：`summarizeFinalPreviewExecution` 纯函数。邮件在 `dispatch_intent`/`dispatched`/`succeeded`/`failed`/`unknown` 或存在回执时视为已开始；social 在 `succeeded`/`failed`/`unknown` 或存在派发记录时视为已开始；课程只在存在派发记录时视为已开始。核验优先级为回执核验、派发核验、已开始 `inconclusive`、未开始 `pending`。`dispatch_started` 不表示可重试。
- `domain/courseDispatchAggregate.ts`：把课程上传多文件派发的聚合规则从维护投影中提取为纯函数（`unknown` > `intent_recorded` > `failed` > `succeeded`），维护投影与最终预览共用；原有行为不变。
- `contracts/schemas.ts`：新增严格输入 `{ ledger, record_id }`，与批准上下文/目标前置检查同形；不接受 `safe_ref`，不跨台账回退。
- `application/finalPreviewService.ts`：四类台账各自读取真实计划并组装快照。邮件校验 `actionDigest(载荷) === 计划摘要`，不一致返回 `payload_digest_mismatch`；`plan_digest` 为批准绑定的载荷摘要，`expires_at` 为计划期限；通知取 `action` 来源最新投递。social 的 `plan_digest` 为 `payload_digest`，执行状态取派发记录的 `state`/`verification`。课程上传的 `plan_digest` 为计划摘要、`expires_at` 为内嵌批准期限，多文件派发用共享聚合；提交/重交按 `mode` 返回 `course.submit`/`course.resubmit`，重交保留 `supersedes`。课程通知固定 `not_applicable`。账户摘要只含 id/连接器/服务族/状态/同意版本；账户行缺失时省略，不从计划猜测。`approval` 直接复用 E1-d-8 的只读投影，在读取事务外调用。
- `application/workbenchService.ts`、`application/services.ts`：新增 `getFinalPreview(actor, input)`，沿用 `requireUnlocked`，由组合根注入服务。`ports/logger.ts` 新增命令名 `getFinalPreview`。

行为边界：本切片只回答“用户此刻准备批准/已经批准的是哪一份计划”，不是授权，也不接入派发路径。入口只接受本机工作台 actor；服务本身再次拒绝非本机 actor。单次 `store.read`，不调用任何连接器、不创建/续签批准、不消费 nonce、不写意图或活动，重复查询结果相同。输出不含 nonce 原文、账户 subject 对象标识、载荷/摘要对象标识或附件字节；正文、收件人、目标对象与文件元数据属于本机已解锁工作台的行动卡内容，不进入日志、通知或普通记忆。未覆盖：手机行动卡路由与 HTTP 传输、派发路径采用统一预览、远端可达性/账户健康/连接器能力门、批准创建与重新批准、消息发送类 `message.send`。不新增表或字段，`DOMAIN_DB_SCHEMA_VERSION` 仍为 **23**。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过（`tsc -p tsconfig.build.json`）。
- `npx vitest run test/domain/finalPreview.test.ts test/application/finalPreview.test.ts`：2 文件、21 项通过（11 项纯规则 + 10 项四类台账与入口边界）。
- `npx vitest run test/application/ledgerMaintenance.test.ts test/application/workbench.test.ts test/application/targetPrecheck.test.ts test/application/approvalContext.test.ts test/application/emailSendFlow.test.ts test/application/socialReact.test.ts test/application/courseUploadPlan.test.ts test/application/courseUploadDispatch.test.ts test/application/courseSubmission.test.ts test/application/courseResubmit.test.ts`：10 文件、178 项通过。
- `npm test`：107 文件、1036 项通过、1 项跳过，共 1037 项。本切片新增 2 个测试文件、21 项。

测试覆盖：邮件未批准时完整内容 + `pending` 执行状态；批准后 `issued/bound`，派发一次后 `succeeded`、`dispatch_started`、回执核验与发送次数仍为 1；输出不含 nonce、subject 对象 id、载荷/摘要对象 id；载荷摘要被篡改时 `payload_digest_mismatch` 且连接器 0 次；social 未批准/批准/派发后的内容、摘要与执行状态，派发核验取实际记录；上传计划文件快照、批准期限、`intent_recorded` → `inconclusive`；首次提交与重交动作名及 `supersedes`；提交派发意图不改写 `external_write_attempted`；未解锁/其他本机 actor/已配对设备/缺失目标分别失败关闭；未知台账、`safe_ref` 代查与额外字段按严格 schema 拒绝。纯规则覆盖派发开始判定、核验优先级、通知透传与上传聚合优先级。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 四类台账统一行动卡 | 新契约 + 四类快照 + 判别内容 | 2 文件 21 项覆盖四类台账 | 通过 / L0 |
| 复用既有批准与执行语义 | 内嵌 E1-d-8 投影；回执/派发/通知只读 | 批准前后与派发后状态断言 | 通过 / L0；不重复解释绑定 |
| 摘要一致性失败关闭 | 邮件重建摘要并比较计划摘要 | 篡改摘要用例 | 通过 / L0；连接器 0 次 |
| 不暗示可重试 | `dispatch_started` 只描述事实 | 邮件/social/课程派发后断言 | 通过 / L0；无重发入口 |
| 私有引用不进入行动卡 | 主体/摘要对象 id 与 nonce 不输出；前置条件降值 | 序列化断言 | 通过 / L0；正文仅本机返回 |
| 纯只读 | 单次读事务，无写、无连接器调用 | 连接器 0 次；定向 10 文件 178 项 + 全量 | 通过 / L0；不入手机路由 |
| 不改变派发行为 | 未接入派发路径；派发仍锁内重跑 | 邮件/social 派发路径回归 | 通过 / L0；检查仍可能更严格 |
| 课程派发聚合复用 | 提取纯函数，维护投影委托 | 维护投影与预览用例 | 通过 / L0；优先级不变 |
| 数据兼容 | 无表/字段/迁移 | 全量回归 | 通过 / L0；schema 仍 23 |

### 9.32 E1-d-32：手机只读行动卡路由（2026-11-15，已实施）

实现文件：

- `application/finalPreviewService.ts`：入口由 `requireActor` 放宽为 `requireLedgerReadActor`（本机或已配对设备），与只读台账投影同级；服务仍只读且不改变任何批准/派发规则。工作台入口 `getFinalPreview` 继续先 `requireUnlocked`，已配对设备从工作台调用仍在解锁前失败。
- `application/mobileHttpHandler.ts`：新增 `GET /mobile/ledger/{ledger}/{link_ref}/preview` 与独立的三段式路径解析（只有恰好 `{ledger}/{link_ref}/preview` 才匹配，避免把 `preview` 当作安全引用）。路由先 `requireSession`，按会话 `device_id` 构造 `paired_device` actor，再调用 `LedgerLinkService.resolve`；解析成功后才按真实 `record_id` 调用最终预览。课程台账返回 `{ unsupported }` 且不按记录 id 代查。
- `application/services.ts`：`MobileLedgerAccess` 增加 `preview`，组合根注入同一个 `FinalPreviewService` 实例。
- 无新增契约字段、表或迁移；`DOMAIN_DB_SCHEMA_VERSION` 仍为 **23**。

行为边界：深链只携带台账类型与不透明 `safe_ref`，真实记录 id 只在会话认证后出现；响应与工作台同一 `FinalPreview` 形状（含正文、收件人、social 目标与课程文件元数据），因为手机私密工作台在设备解锁后本就允许查看完整预览，但仍不含 nonce、账户 subject、载荷/摘要对象标识或附件字节。路由只读：不批准、不消费 nonce、不写派发意图或通知、不重发，三类连接器调用为 0；批准与派发仍走既有手机挑战/批准/派发路由。未覆盖：课程行动卡的手机入口（课程台账还没有 `safe_ref` 方案）、推送/深链生成、真实 HTTPS 监听、派发路径采用最终预览与目标前置检查。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过（`tsc -p tsconfig.build.json`）。
- `npx vitest run test/application/mobileHttpHandler.test.ts test/application/finalPreview.test.ts`：2 文件、16 项通过。
- `npx vitest run test/application/mobileApproval.test.ts test/application/mobileHttpBoundary.test.ts test/application/ledgerLink.test.ts test/application/workbench.test.ts test/application/targetPrecheck.test.ts test/application/approvalContext.test.ts test/application/ledgerMaintenance.test.ts test/application/ledgerReconcile.test.ts test/application/webAuthnLogin.test.ts`：9 文件、95 项通过。
- `npm test`：107 文件、1037 项通过、1 项跳过，共 1038 项。本切片新增 1 项。

测试覆盖：已认证手机会话经邮件 `safe_ref` 返回完整行动卡（内容、批准上下文、`pending` 执行状态与 `external_write_attempted: false`），且序列化结果不含 nonce、账户 subject 与载荷/摘要对象 id；课程台账返回 `unsupported`；跨台账引用与不存在的引用均为 409；未知台账 400；坏编码路径 404；无会话 401；邮件/social/课程连接器调用均为 0。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 手机可查看同一行动卡 | 新增三段式 GET 路由 + 组合根注入 | 邮件安全引用返回同一形状 | 通过 / L0；复用 E1-d-31 服务 |
| 深链不携带真实记录 id | 路由只接收 `safe_ref`，服务端解析 | 路径与响应断言 | 通过 / L0；记录 id 只在认证后 JSON |
| 会话与身份绑定 | `requireSession` + 会话 `device_id` 构造 actor | 无会话 401；不允许自报身份 | 通过 / L0；不新增认证路径 |
| 台账不混用 | 复用深链解析；课程 `unsupported` | 跨台账 409、课程 unsupported | 通过 / L0；不按 record_id 代查 |
| 路径边界 | 独立三段式解析 | 未知台账 400、坏编码 404、多段不匹配 | 通过 / L0；不暴露存在性 |
| 私有引用不外泄 | 响应不含 nonce/subject/摘要对象 id | 序列化断言 | 通过 / L0；正文按设计可返回 |
| 纯只读 | 单次读取；不批准/不派发/不重发 | 连接器 0 次；定向 9 文件 95 项 + 全量 | 通过 / L0；批准仍走独立路由 |
| 不改变派发行为 | 仅放宽只读入口 actor | 工作台入口与派发回归 | 通过 / L0；锁内检查不变 |
| 数据兼容 | 无表/字段/迁移 | 全量回归 | 通过 / L0；schema 仍 23 |

### 9.33 E1-d-33：课程台账安全引用与手机课程行动卡（2026-11-15，已实施）

实现文件：

- `contracts/course.ts`：`CourseUploadPlan` 与 `CourseSubmissionPlan` 新增可选 `safe_ref`（`ActionRefId`），新计划创建时生成，旧行保持缺省。
- `contracts/maintenance.ts`：`LedgerMaintenanceEntry` 增加 `safe_ref`；删除 `LedgerLinkUnsupportedReason` / `LedgerLinkUnsupportedResult`，`LedgerLinkResult` 只剩 `resolved`，四类台账统一用不透明安全引用。
- `infrastructure/sqlite/migrations.ts`：schema **24** 对两张课程计划表 `ALTER TABLE ... ADD COLUMN safe_ref TEXT`（可空），并各建部分唯一索引 `course_upload_plans_safe_ref_idx` / `course_submission_plans_safe_ref_idx`（`WHERE safe_ref IS NOT NULL`）；不改写历史迁移。
- `infrastructure/sqlite/rows.ts` / `domainStore.ts`：课程计划读写补 `safe_ref`；新增只读 `findCourseUploadPlanBySafeRef`、`findCourseSubmissionPlanBySafeRef`；更新语句不触碰 `safe_ref`。
- `application/courseUploadPlanService.ts` / `courseSubmissionPlanService.ts`：创建计划时用 host 标识生成器写入不透明 `safe_ref`；重交沿用同一生成。
- `application/ledgerLinkService.ts`：`course_upload` / `course_submission` 按各自 `safe_ref` 解析；上传聚合多文件派发状态，提交读取单派发；摘要 `action_type` 为 `course.upload` / `course.submit` / `course.resubmit`，`notification` 固定 `not_applicable`，`needs_attention` 只取 `unknown` / `failed` / `intent_recorded`（课程核验在派发后恒为 `inconclusive`，不据此误报关注）。
- `application/workbenchPage.ts` / `mobileHttpHandler.ts`：移除课程 `unsupported` 分支；深链预览路由直接按解析出的真实 `record_id` 返回 `FinalPreview`。
- `application/actionMaintenanceService.ts`：课程上传/提交条目带出 `safe_ref`，使关注项可深链。

行为边界：`safe_ref` 只用于本地/手机深链解析，不含账户、远端课程或文件信息；摘要不含文件名、文件摘要、远端文件/提交 id、基线、批准或 nonce。旧课程行没有 `safe_ref` 时解析返回 `precondition_failed`（HTTP 409），不回填猜测值、不按 `plan_id` 代查；新计划不受影响。路由保持只读：不批准、不消费 nonce、不写派发意图/回执/通知、不重发，邮件/social/课程连接器调用均为 0。未覆盖：历史课程行补引用（需要显式迁移策略）、推送/深链生成、派发路径采用最终预览与目标前置检查、课程统一核对。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过（`tsc -p tsconfig.build.json`）。
- `npx vitest run test/application/ledgerLink.test.ts test/application/mobileHttpHandler.test.ts test/application/courseUploadPlan.test.ts test/application/courseSubmission.test.ts test/application/legacySocialSchema.test.ts`：5 文件、62 项通过。
- `npx vitest run test/application/feishuInbound.test.ts test/application/observationIngest.test.ts test/application/webAuthnDevice.test.ts test/application/webAuthnLogin.test.ts`：4 文件、33 项通过（迁移测试已回退并重放 v24）。
- `npm test`：107 文件、1042 项通过、1 项跳过，共 1043 项。本切片新增 5 项。

测试覆盖：课程上传与提交的新安全引用分别映射到自身计划并返回安全摘要；上传摘要不含文件名/摘要/远端 id；提交摘要不含基线/远端文件 id；unknown 上传派发 → `dispatch_state=unknown`、`verification=inconclusive`、`needs_attention=true`，维护投影同样给出课程关注项且 `notification=not_applicable`；旧行缺 `safe_ref` 时两类课程台账均 409；手机经 `GET /mobile/ledger/course_upload|course_submission/{safe_ref}/preview` 返回课程行动卡，旧引用 409，三类连接器计数为 0；v23 旧库升级到 v24 后两列可空、部分唯一索引存在、旧行 NULL、第二个 NULL 允许、重复非空引用被 UNIQUE 拒绝；新库仍为带触发器语义的 v24 形态。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 课程计划有稳定安全引用 | 两类计划创建时生成 `safe_ref`，存储新增列 | 计划创建断言 + 重启后解析 | 通过 / L0；不进入页面/链接的明文 id |
| 旧库向前迁移 | v24 补可空列 + 部分唯一索引 | v23 fixture 升级；列 `notnull=0`、索引 unique/partial | 通过 / L0；不回填、不改历史迁移 |
| 旧行失败关闭 | 缺引用 → `precondition_failed` | 两类课程台账 409 | 通过 / L0；不按 plan_id 代查 |
| 深链解析四类台账 | 课程按自身 `safe_ref` 解析 | 上传/提交安全引用映射成功 | 通过 / L0；不跨台账 |
| 摘要不泄漏私密内容 | 只返回安全状态字段 | 文件名/摘要/远端 id/基线 canary 断言 | 通过 / L0 |
| 关注语义与维护投影一致 | 仅 unknown/failed/intent_recorded 触发 | unknown 派发 → needs_attention | 通过 / L0；不因 inconclusive 误报 |
| 手机课程行动卡 | 移除 unsupported，复用最终预览 | 两类课程预览 200，旧引用 409 | 通过 / L0；仍为只读 |
| 纯只读 | 单次读取；不批准/不派发/不写通知 | 连接器 0；全量回归 | 通过 / L0；不消费 nonce |
| 数据兼容 | schema 23 → 24，仅课程两列与索引 | 旧库升级 + 新库形态 + 全量回归 | 通过 / L0；回退需先恢复 v23 副本 |

### 9.34 AUDIT-02：课程派发意图事务内复查账户与批准（2026-11-15，已实施）

问题：两个课程派发服务在账户 `KeyedLock` 内完成本地预检与远端复核，但账户暂停/撤销/改绑并不经过该锁；截至意图事务前仍沿用锁外读到的账户与批准快照。远端复核等待越长，窗口越大——期间被暂停的账户仍会写意图并调用连接器。

实现文件：

- `application/courseDispatchAccountGuard.ts`（新增）：`assertCourseDispatchAccountCurrent(tx, check)` 在一个已开启的事务里依次执行 `assertRaisedEmbeddedApproval` → `assertAccountUsable(tx.findAccount(...), subject_ref, consent_version)` → 连接器 id 匹配 → `assertIssuedEmbeddedApprovalNonce(tx, approval)`。连接器不匹配文案由调用方传入，保持上传/提交既有对外措辞。
- `application/courseUploadDispatchService.ts` / `courseSubmissionDispatchService.ts`：意图事务改为先重读计划（不存在 → `precondition_failed`，revision 变化 → `revision_conflict`），重新取该计划上的批准绑定，再调用共享守卫；通过后在同一事务内 `consumeApprovalOnce` 更新计划并插入派发意图。事务外的能力门、期限、快照摘要、重复派发、预检、远端读与字节重读保持不变，作为快速失败。
- 两个服务共用同一守卫，避免上传与提交的复查顺序、错误码或 nonce 校验出现分叉。

行为边界：`BEGIN IMMEDIATE` 在事务开始即取写锁，守卫读取与意图写入之间没有其他写事务可提交，因此“复查通过”与“意图落库”是同一原子步骤。失败事务整笔回滚：不新增派发行、不改计划 revision、不写 `consumed_at`、不删除 nonce 对象、连接器调用为 0。错误优先级为“计划缺失/改版 → 批准绑定 → 账户状态/主体/同意 → 连接器 → nonce”，与既有失败关闭语义一致；远端调用已经发出后的失败仍按既有 `unknown` 结算，不属于本修复范围。本切片不改 schema（仍为 **24**）、不加端口、不新增外部调用。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过（`tsc -p tsconfig.build.json`）。
- `npx vitest run test/application/courseUploadDispatch.test.ts test/application/courseSubmission.test.ts`：2 文件、66 项通过（本切片新增 8 项）。
- 定向回归（课程上传/提交/重交派发、上传计划、账户锁、派发宿主、最终预览、目标前置检查）：8 文件、122 项通过。
- `npm test`：108 文件、1069 项通过、1 项跳过，共 1070 项。

测试覆盖：在远端 `readAssignment` / `readSubmission` 上挂 promise 门闩，等请求进入后修改台账再放行——暂停 → `account_paused`；吊销 → `account_revoked`；主体改绑 → `account_subject_mismatch`；同意版本漂移 → `consent_missing`；删除批准 nonce 对象 → `stale_approval`；丢弃计划 → `revision_conflict`。每例都断言连接器调用 0 次、派发行 0 条、计划批准 `consumed_at` 仍为空。正常派发路径（含 nonce 重签后单次提交）回归不变。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 意图前账户状态必须是最新 | 事务内 `assertAccountUsable` | 远端读阻塞期间暂停/吊销 → 对应错误码 | 通过 / L0；零连接器调用 |
| 主体与同意版本不可漂移 | 复用内嵌批准的主体/同意绑定 | 改绑 → `account_subject_mismatch`；同意 +1 → `consent_missing` | 通过 / L0 |
| nonce 可用性与意图同事务 | `assertIssuedEmbeddedApprovalNonce` 入事务 | 事务外删除 nonce → `stale_approval` | 通过 / L0；不重签、不派发 |
| 批准消费不遗留 | 守卫通过后才 `consumeApprovalOnce` | 失败后 `consumed_at` 为空、revision 不变 | 通过 / L0；整笔回滚 |
| 计划改版以冲突拒绝 | 事务内重读并比对 revision | 远端读期间 `plans.discard` → `revision_conflict` | 通过 / L0；回滚无残留 |
| 正常派发不受影响 | 守卫只做读取与校验 | 上传/提交/重交定向 + 全量回归 | 通过 / L0 |
| 范围收敛 | 无 schema、无新端口、无新出口 | 全量回归；schema 仍 24 | 通过 / L0 |

### 9.35 AUDIT-03：清理测试与文档中的真实个人信息（2026-11-15，已实施）

问题：R7 真实发信切片把真实发件地址、个人收件地址、带姓名的主题、附件名与文件摘要写进了 SMTP 适配器测试和路线图记录。测试本可用合成值覆盖同一行为，文档只需要证明“谁批准了什么范围的单次发送”，不需要复述身份。

实现文件：

- `test/adapters/smtpSendConnector.test.ts`：默认请求的收件人改为 `recipient@example.edu`，主题改为 `合成主题：报告提交`；三处 `from` 与映射断言改为 `sender@example.edu` / `recipient@example.edu` / `合成主题：报告提交`。附件仍为通用 `report.txt` 与合成字节，认证失败、缺 messageId、拒收、预检与无回执查询等分支不变；不新增断言，测试数仍为 6。
- `docs/DELIVERY_ROADMAP.md` R7 切片 2 记录：批准段落改为“发件为已在本机确认的账户主体、收件地址由用户指定（仅保存在私有配置与本机审批记录，不进入文档）、附件为用户指定的一份文本报告（字节数与 SHA-256 仅记录在私有计划中）”，保留次数、期限、失败即停、unknown 只核对、发送后删除载荷与 4A 凭据语义。
- 未改动：`canvasUploadConnector.test.ts` 的 `社会实践报告.txt` 只是通用主题占位、不含姓名，不构成个人信息；`r7RealSend` 入口不内置地址；`.private-data` 与 `.env` 未读取、未扫描。

行为边界：本切片只修改测试字面量与普通文档，不改适配器、契约、存储或派发逻辑；没有读取任何真实凭据、私有配置或邮箱内容，也没有联系真实 SMTP。当前工作树清理不等于历史清理：`git log -S` 仍能在 `bdf5450`（SMTP 测试）与 `3cbbfd3`（R7 记录）找到原文，改写历史需要单独授权并处理共享分支与远端副本；本次未执行 `filter-repo`、`rebase` 或任何重写。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npx vitest run test/adapters/smtpSendConnector.test.ts`：1 文件、6 项通过。
- `npm run typecheck`：通过。
- `npm run build`：通过（`tsc -p tsconfig.build.json`）。
- `npm test`：108 文件、1069 项通过、1 项跳过，共 1070 项（测试数不变）。
- 残留扫描（`src/`、`test/`、`docs/`，排除 `.git`、`node_modules`、`.private-data`、`artifacts`）：已知地址、姓名、主题与个人邮箱域名均无命中。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 测试不再含真实身份 | 收发件与主题改合成值 | 定向 6 项 + 断言复核 | 通过 / L0；用例语义不变 |
| 文档不再复述身份 | 批准段落改为角色化描述 | 对已知字符串扫描 | 通过 / L0；保留发送范围与结果 |
| 行为不受影响 | 仅改测试字面量与文档 | 全量回归 108/1069 | 通过 / L0 |
| 历史残留可追溯 | 未重写历史 | `git log -S` 定位 `bdf5450`、`3cbbfd3` | 仅报告 / 未执行；改写需单独授权 |
| 范围收敛 | 不读私有配置、不联网 | 无新端口/依赖/外部调用 | 通过 / L0 |

### 9.36 AUDIT-04：统一入站回执与 Inbox 的来源隔离键（2026-11-15，已实施）

问题：受理回执按 `connector + scope + event/object` 去重，而 Inbox 首次写入后的查找只按 `account_id + source_id`。两个已登记的连接器若读取同一账户下的同名对象，后者的第一条事件会把前者的收集项当成“同一对象”，表现为错误复用、版本冲突或覆盖，连接器边界在 Inbox 层丢失。

实现文件：

- `contracts/common.ts`：`SourceRef` 新增可选 `connector_id`，只用于来源命名空间，不具授权含义；本地录入、R6 只读导入与历史记录保持缺省。
- `infrastructure/sqlite/rows.ts`：`sourceRefJsonSchema` 接受可选 `connector_id`（1–256 字符），旧 JSON 继续可读。
- `application/observationIngestService.ts`：受理时把绑定连接器写入 `source.connector_id`；账户、租户范围与来源种类仍只来自宿主绑定。
- `application/inboxService.ts` / `ports/domainStore.ts` / `infrastructure/sqlite/domainStore.ts`：外部键统一为 `account + connector + source`，查找、插入与更新共用 `inboxExternalKey`；连接器缺省时使用旧的 `account + source` 键，保持本地/历史写入兼容。

行为边界：`connector_id` 只出现在 Inbox `source_json` 与派生的 `external_key`，不写日志、通知、摘要或手机投影；不同连接器即使账户与对象 id 相同也各自成项。同一连接器的后续版本仍按回执锁定的收集项更新 revision，重投按事件摘要返回 `duplicate=true`；账户/租户范围的回执隔离不变。没有 schema 变更（仍为 **24**）：`inbox_items.external_key` 列与部分唯一索引沿用，旧行不回填、不改键。兼容性：同一逻辑来源若同时经旧 `captureExternal`（无连接器）与入站观察进入，会得到两个收集项；这是显式命名空间差异，需宿主选定入口或后续提供映射，本切片不自动合并。租户范围没有 `account_id`，仍不参与外部键。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npx vitest run test/application/observationIngest.test.ts`：1 文件、14 项通过（新增 2 项）。
- 相关回归 `observationPolling`、`scheduledSourceRunner`、`r6View`、`integration/loop`：4 文件、33 项通过。
- `npm run typecheck`：通过。
- `npm run build`：通过（`tsc -p tsconfig.build.json`）。
- `npm test`：108 文件、1071 项通过、1 项跳过，共 1072 项。

测试覆盖：两个连接器（`obs-email`、`obs-message`）登记同一 `account` scope 并投递同一 `object_id`，生成两个独立收集项、正文各自保真；邮件版本 2 只推进邮件项 revision，消息项保持 revision=1、内容不变；重投旧事件返回原文收集项且 `duplicate=true`，收集项/回执/对象计数不变；`findInboxItemByExternalKey` 在缺省连接器或错误连接器时不命中新键。既有首投、重投、revision 乱序、账户/租户隔离、容量回滚与 v21→v24 迁移测试全部通过。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 跨连接器不覆盖 | 外部键加入连接器段 | 两连接器同账户同对象 → 两项 | 通过 / L0 |
| 同连接器版本更新 | 回执锁定收集项后更新 | revision 2 只推进对应项 | 通过 / L0 |
| 重投仍幂等 | 回执摘要比较前置 | 重投 → duplicate、计数不变 | 通过 / L0 |
| 旧键兼容 | 缺省连接器沿用旧键 | 旧键查找、R6 导入回归 | 通过 / L0；不回填 |
| 账户/租户隔离 | 回执与键均含范围 | 既有隔离用例 + 定向回归 | 通过 / L0 |
| 范围收敛 | 无 schema、无新端口、无外部调用 | 全量回归；schema 仍 24 | 通过 / L0 |

### 9.37 AUDIT-05：手机 HTTP 请求体流式限额与读取期限（2026-11-15，已实施）

问题：手机路由的 `readJson` 先 `await request.text()` 完整缓冲，再按实际长度检查上限。声明 `Content-Length` 可以省略或伪造，分块正文仍会被完整读入内存；不结束的流还会让请求一直挂着。大小校验因此发生在资源已经消耗之后。

实现文件：

- `application/mobileHttpHandler.ts`：新增 `readBodyCapped(request, deadlineMs)`，用 `ReadableStream` reader 逐块累计字节，超过 256 KiB 立即 `reader.cancel()` 并抛 `payload_too_large`；读取与 `Promise.race` 的期限竞争，超时取消读取并抛 `deadline_exceeded`。读到末尾后按 UTF-8 解码再解析 JSON；`Content-Length` 只校验格式并在声明超限时快速拒绝。读取中断（非 `AppError`）统一转为 `invalid_request`。
- `application/services.ts`：`createMobileHttpHandler` 增加可选 `jsonReadDeadlineMs`，默认 5 秒、允许 1 毫秒–30 秒；非法值构造即失败。
- 状态映射：`deadline_exceeded` → 408，不再落 500。

行为边界：全程只使用离线 `Request`/`ReadableStream`，不启动监听、TLS 或网络；读取期限只覆盖请求体，不覆盖下游业务处理。错误应答仍只含稳定错误码，不含正文。超限判定以实际读取字节为准，声明的 `Content-Length` 不是信任依据；少量读取器预取可能使已拉取字节略高于上限，但不会完整缓冲超限正文。中途取消读取后未读的正文不再消费。无 schema 变更（仍为 **24**）、无新端口、无外部调用。未覆盖：请求头大小上限、下游处理期限、真实慢网与分块实测。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npx vitest run test/application/mobileHttpHandler.test.ts`：1 文件、11 项通过（新增 2 项）。
- 定向回归 `mobileHttpHandler`、`mobileHttpBoundary`、`feishuHttpEdge`：3 文件、35 项通过。
- `npm run typecheck`：通过。
- `npm run build`：通过（`tsc -p tsconfig.build.json`）。
- `npm test`：108 文件、1073 项通过、1 项跳过，共 1074 项。

测试覆盖：无 `Content-Length` 的 512 KiB 分块流在 256 KiB 上限处提前停止并取消，响应 413，已产生块数远小于总量；不结束的流在 50 ms 期限后返回 408 `deadline_exceeded` 并取消，随后同一 handler 的正常登录请求仍返回 200；既有登录、台账、行动卡、超限声明长度与认证/CSRF 用例全部通过。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 实际字节而非声明长度 | reader 分块累计 | 无长度分块流 → 413 | 通过 / L0 |
| 超限提前停止 | 超限即 `cancel()` | 产生块数远低于总量 | 通过 / L0；少量预取 |
| 不结束流有期限 | 读取与定时器竞争 | 50 ms → 408 | 通过 / L0 |
| 正常路径不变 | 仅替换正文读取 | 既有 9 项路由测试 + 超时后登录 200 | 通过 / L0 |
| 错误无正文 | 稳定 code | 响应断言 | 通过 / L0 |
| 范围收敛 | 离线流，无监听 | 全量回归；schema 仍 24 | 通过 / L0 |

### 9.38 AUDIT-06：手机 TLS 绑定地址严格解析（2026-11-15，已实施）

问题：`assertPrivateBindHost` 用字符串前缀判断私有地址（`^10\.`、`^192\.168\.`、`^f[cd]..:`），`10.example.com`、`192.168.evil.test`、`fc.example.com` 这类域名都会被误放行；IPv4 也没有按 octet 解析，前导零或超界写法可能依赖底层解析差异。

实现文件：

- `application/mobileTlsConfig.ts`：`isPrivateBindHost` 改为严格判定——先 `isIP(host)` 确认字面量；IPv4 按四段数值检查 127.0.0.0/8、10/8、172.16/12、192.168/16；IPv6 经 `URL` 规范化为压缩形式后，只放行 `::1` 与 fc00::/7（首段 0xfc00–0xfdff），带 zone（`%`）的地址拒绝；`localhost` 大小写不敏感精确匹配。任何域名（包括形似私有地址的域名、`localhost.`、`localhost.example.com`）都不再通过前缀规则进入。
- `test/application/mobileTlsConfig.test.ts`：扩展通过与拒绝样例。

行为边界：本切片只修改地址判定，origin/RP/端口/证书路径校验顺序与错误码不变；不读取证书或私钥、不创建目录、不启动监听、不修改系统设置。IPv4-mapped IPv6（`::ffff:127.0.0.1`）与链路本地 `fe80::/10`、文档地址 `2001:db8::/32` 均拒绝；非压缩形式的 `0:0:0:0:0:0:0:1` 经规范化后作为 loopback 接受。无 schema 变更（仍为 **24**）、无新依赖、无外部调用。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npx vitest run test/application/mobileTlsConfig.test.ts`：1 文件、5 项通过（新增 1 项拒绝集合，扩展通过与拒绝列表）。
- `npm run typecheck`：通过。
- `npm run build`：通过（`tsc -p tsconfig.build.json`）。
- `npm test`：108 文件、1074 项通过、1 项跳过，共 1075 项。

测试覆盖：127/8（含 127.0.0.2）、10/8、172.16–172.31、192.168/16、fc00::1、fd12::、fdff:ffff::1、`::1` 与非压缩 loopback 均通过；`10.example.com`、`192.168.evil.test`、`172.16.example.com`、`fc.example.com`、`fd00.example.test`、`localhost.example.com`、`localhost.`、`010.0.0.1`、`127.1`、`127.0.0.1.5`、`256.1.1.1`、带空白的地址、`fe80::1`、`2001:db8::1`、`::ffff:127.0.0.1`、`fd00::1%eth0`、`0.0.0.0`、`::`、`8.8.8.8`、`172.32.0.1` 均返回 `invalid_request`。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 先解析再判私网 | `isIP` + octet / 规范化 IPv6 | 域名与畸形 IP 拒绝 | 通过 / L0 |
| 不按前缀放行 | 删除前缀正则 | 形似私有地址的域名全部拒绝 | 通过 / L0 |
| 合法私网仍通过 | 127/8、10/8、172.16/12、192.168/16、ULA | 12 个通过样例 | 通过 / L0 |
| localhost 单独处理 | 大小写不敏感精确匹配 | `localhost` 通过、相似域名拒绝 | 通过 / L0 |
| 无副作用 | 只读校验 | 未读证书、未监听、未改系统 | 通过 / L0 |

### 9.39 AUDIT-07：资源激活的 generation 投影与 CAS（2026-11-15，已实施）

问题：`ResourceActivationService.list()` 在记录版本或目录摘要与当前目录不一致时返回 `state=inactive` 且 `generation=0`，而 `activate` 仍要求 `expected_generation` 等于台账中真实 generation。目录从 v1 切到 v2 后，列表只给出 0、台账实际为 1，调用方无法完成任何合法激活，只能得到 `revision_conflict`；摘要漂移同样如此。

实现文件：

- `application/resourceActivation.ts`：`list()` 的 `inactive` 分支改为 `generation: record?.generation ?? 0`，`state` 仍固定为 `inactive`，独立表达“该目录版本未激活”；`activate` 的 CAS 校验与 `saveResourceActivation` 的 generation WHERE 条件不变。
- `test/application/resourceActivation.test.ts`：更新 MCP 版本/摘要切换的既有断言，新增两项 AUDIT-07 用例。

行为边界：列表现在同时给出“当前目录版本未激活”和“台账真实 CAS generation”，调用方据此可用 `expected_generation` 完成新版本激活；旧版本不会因为台账仍指向它而自动对当前目录生效，运行时 `loadSkill`/`callPublicMcp` 仍要求版本与摘要同时匹配。摘要变化必须用当前目录摘要重新激活，旧摘要仍返回 `payload_digest_mismatch`。停用仍要求版本与 generation 匹配：目录切换后带新版本号的停用会 `revision_conflict`，旧记录只能按其存储版本停用。无 schema 变更（仍为 **24**）、无新字段、无外部调用。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npx vitest run test/application/resourceActivation.test.ts test/application/resourceRuntime.test.ts test/application/resourceCatalog.test.ts test/application/resourceDiagnostics.test.ts`：4 文件、40 项通过（新增 2 项）。
- `npm run typecheck`：通过。
- `npm run build`：通过（`tsc -p tsconfig.build.json`）。
- `npm test`：108 文件、1076 项通过、1 项跳过，共 1077 项。

测试覆盖：台账保留 v1 激活、目录只剩 v2 时，列表返回 v2 `inactive` 且 generation 为 1；v1 载入失败且端口调用为 0；带 v2 版本号的停用与 `expected_generation=0` 的激活都返回 `revision_conflict`；按列表 generation 激活 v2 后 generation 为 2、状态 active、可正常载入，列表与批准时间一致。摘要漂移时列表给出真实 generation，旧摘要激活被 `payload_digest_mismatch` 拒绝，按当前摘要重新批准后 generation 递增并可载入。MCP 版本切换同摘要变化用例同步断言真实 generation。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 列表保留真实 generation | `inactive` 行使用台账 generation | v1 激活、目录 v2 → inactive generation 1 | 通过 / L0 |
| 公开列表可完成激活 | 不再把 CAS 期待值投影成 0 | 按列表 generation 激活 v2 成功 | 通过 / L0 |
| 摘要变化需重新批准 | 目录摘要比较保留 | 旧摘要 `payload_digest_mismatch`，新摘要成功 | 通过 / L0 |
| 旧版本不自动启用 | 运行时版本 + 摘要双匹配 | 旧 v1 载入 precondition_failed、端口 0 | 通过 / L0 |
| 停用与并发冲突 | CAS/版本校验不变 | 新版本停用、旧 generation 激活均冲突 | 通过 / L0 |
| 范围收敛 | 无 schema/字段 | 全量回归；schema 仍 24 | 通过 / L0 |

### 9.40 AUDIT-08：soak 单实例原子占位与失败释放（2026-11-15，已实施）

问题：`runLiveSoak` 先 `assertNoRunningSoak`（存在则读 pid、判断存活、普通删除），再打开数据库、初始化服务，最后普通写 `soak.pid`。两个进程可以同时通过“无存活 pid”检查，在初始化窗口内都进入运行；后写者覆盖占位，退出清理也可能与初始化失败路径交错。初始化失败时占位尚未写入，无法表达“本次已取得运行权”。

实现文件：

- `ports/soakRuntime.ts` / `infrastructure/systemSoakRuntime.ts`：新增 `createFileExclusive(path, content)`，以 `wx` 语义原子创建，已存在返回 `false`，其他 I/O 错误照常抛出。
- `entries/r10LiveSoak.ts`：新增并导出 `acquireSoakInstanceLock(runtime, pidPath, ownPid)`，在打开数据库与初始化之前取得占位；存活持有者（包括本进程 pid）直接 `soak already running`；陈旧或损坏占位在二次确认内容未变后删除并重试，最多 3 次，持续争用以 `soak instance lock contention` 失败关闭。初始化包在 try/catch 中，失败经 `releaseSoakInstanceLock` 只删除内容仍等于本进程 pid 的文件；停止信号、定时器注册与主循环移入同一 try/finally，任何早期异常都不会遗留占位。
- `test/entries/r10LiveSoak.test.ts`：fake 运行时补齐原子创建；新增 3 项测试并更新既有单实例用例。

行为边界：占位只由原子创建取得，不再有“检查→初始化→普通写”的窗口；健康与报告仍写不同文件，运行中的第二实例在初始化前失败，不会覆盖已有 `health.json`/`report.json`。占位回收在二次读取与删除之间仍有极窄竞争窗口（未引入租约或文件锁），也不对 NFS 等跨主机文件系统作保证。无 schema 变更（仍为 **24**）、无新进程/监听/网络/常驻行为；测试全部使用临时目录与注入运行时，不启动真实长时 soak。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npx vitest run test/entries/r10LiveSoak.test.ts`：1 文件、11 项通过（新增 3 项）。
- `npm run typecheck`：通过。
- `npm run build`：通过（`tsc -p tsconfig.build.json`）。
- `npm test`：108 文件、1079 项通过、1 项跳过，共 1080 项。

测试覆盖：占位已由存活 pid 1111 持有时，2222 与同一 pid 1111 都被拒绝且文件不变；持有者标记死亡后 2222 原子替换成功；无法解析的损坏占位被删除并重新取得；运行中第二实例被拒后 `soak.pid` 与 `health.json` 内容保持不变，首个实例停止后占位删除；私有库路径被目录占用导致初始化失败时，占位被释放且无 report/health 写入。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 原子取得运行权 | 初始化前 `wx` 创建占位 | 存活持有者并发/同 pid 均拒绝 | 通过 / L0 |
| 陈旧占位安全替换 | 二次确认后删除并重试 | 死亡 pid、损坏内容均可重新取得 | 通过 / L0；有界 3 次 |
| 初始化失败释放 | try/catch 只删自有占位 | 库打开失败 → 占位不存在、无 report | 通过 / L0 |
| 关闭故障不误删 | 内容等于本进程才删除 | 既有覆盖 pid 用例保持 9999 | 通过 / L0 |
| 健康/报告不互相覆盖 | 第二实例初始化前失败 | 运行中拒绝后两文件字节不变 | 通过 / L0 |
| 范围收敛 | 无 schema/常驻/网络 | 全量回归；schema 仍 24 | 通过 / L0 |

### 9.41 NEXT-01 切片 1：手机只读首页与行动详情页（2026-11-15，已实施）

背景：手机 JSON 路由已经覆盖登录、待处理、计划预览、挑战、批准、退回、执行与台账核对，但手机浏览器没有可导航的页面；产品设计要求手机网页承载预览与操作，纯 JSON 不算可用界面。

实现文件：

- `application/mobilePage.ts`（新增）：`renderMobileHomePage` 渲染待处理摘要（标识、动作类型、revision、状态、kind/effect、到期、关注与未签名挑战），不包含正文、收件人或附件；`renderMobilePlanPage` 显示账户安全引用、收件人/抄送/密送、主题、正文、附件摘要、审批效果（仅批准、执行需另一次请求）、计划期限与待签名挑战。复用 `workbenchPage` 的 `layout`/`escapeHtml`/`WORKBENCH_SAFE_HEADERS`。
- `application/mobileHttpHandler.ts`：`GET /mobile` 与 `GET /mobile/plans/{id}/page` 两个 HTML 路由，均经 `requireSession`（Cookie/CSRF/origin + AUDIT-01 设备台账复查），返回 `text/html`；无表单、无脚本、无写入。
- `test/application/mobileHttpHandler.test.ts`：新增 2 项页面测试。

行为边界：页面继承 `default-src 'none'`、`no-store`、`nosniff`、`frame-ancestors 'none'`，不引用外部资源，不发起批准/退回/派发/核对/通知，连接器调用为 0。首页与详情页复用既有服务读取，不新增数据出口；所有私密文本经 HTML 转义。行动仍需既有 JSON 路由与设备用户验证，页面不授予任何操作权。未覆盖：同源 WebAuthn 客户端、页面上的退回/批准/执行/unknown 核对、草稿修订与版本变化提示、真实手机浏览器与 HTTPS 部署。无 schema 变更（仍为 **24**）、无新依赖。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npx vitest run test/application/mobileHttpHandler.test.ts`：1 文件、13 项通过（新增 2 项）。
- `npm run typecheck`：通过。
- `npm run build`：通过（`tsc -p tsconfig.build.json`）。
- `npm test`：108 文件、1081 项通过、1 项跳过，共 1082 项。

测试覆盖：登录后首页 200、`text/html`、CSP 无脚本，含计划标识与 `approve_plan_only`，不含正文 canary；详情页含正文与“执行需另一次请求”，无 `<script`，连接器 0 调用；无会话 401；含 `<script>`/`<b>` 的主题和正文被转义，无原始标签。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 手机可导航待处理与详情 | 两个服务端渲染 HTML 路由 | 登录后 200、内容断言 | 通过 / L0；无真实浏览器 |
| 首页不暴露正文 | 摘要字段白名单 | 首页无正文 canary | 通过 / L0 |
| 页面无脚本 | 保持 CSP、无表单/内联事件 | CSP 与 `<script` 断言 | 通过 / L0 |
| 私密文本转义 | 统一 `escapeHtml` | 恶意标签样例 | 通过 / L0 |
| 纯只读 | 复用待处理/计划预览 | 连接器 0；无批准/派发/通知写入 | 通过 / L0 |
| 设备与会话边界 | 复用 `requireSession` | 无会话 401；设备复查沿用 AUDIT-01 | 通过 / L0 |

### 9.42 NEXT-01 切片 2：同源客户端与手机操作（2026-11-15，已实施）

背景：切片 1 只提供无脚本的只读页面，手机仍无法在浏览器内登录或执行批准、退回与派发。本切片补同源客户端，同时保持最小 CSP 与既有授权规则。

实现文件：

- `application/mobileAppScript.ts`（新增）：同源脚本常量。登录：`POST /mobile/login/begin` → `navigator.credentials.get`（base64url challenge）→ `/mobile/login/complete`；批准：`POST .../challenge` → WebAuthn（十六进制摘要按字节解码）→ `POST .../approve`；退回：`POST .../return`（固定原因）；执行：`POST .../dispatch`（另一次请求、使用页面提供的批准 id）；登出：`POST /mobile/logout`。只调用同源端点，不使用 `eval`/`Function`。
- `application/mobilePage.ts`：`MOBILE_APP_HEADERS` 将手机页 CSP 放宽为 `script-src 'self'` 与 `connect-src 'self'`，其余仍 `default-src 'none'`；新增公开登录页；已认证页面渲染 CSRF、计划 id/revision 与批准 id 的 meta；详情页提供批准/执行/退回按钮与状态区。
- `application/deviceApprovalService.ts`：`getPlanPreview` 增加可选 `approval`（同设备、`issued`、未过期），仅用于显示“执行一次”；不签发、不消费、不改变派发检查。
- `application/mobileHttpHandler.ts`：新增公开 `GET /mobile/login` 和 `GET /mobile/app.js`；脚本响应为 `text/javascript`、`no-store`、`nosniff`。

行为边界：脚本不内联、不引用外部资源、不提交表单；CSRF 令牌只在已认证页面的 meta 中出现，脚本将其放入 `x-pi-csrf` 头，Origin 由浏览器携带。批准仍要求挑战、计划版本、设备凭据与 WebAuthn 用户验证；执行仍是独立请求且必须携带批准 id；退回仍作废挑战。页面不自动执行、不重试、不换通道。无 schema 变更（仍为 **24**）、无新依赖、无监听或网络访问；真实手机浏览器与认证器未验收。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npx vitest run test/application/mobileHttpHandler.test.ts test/application/mobileApproval.test.ts`：2 文件、47 项通过（新增 2 项）。
- `npm run typecheck`：通过。
- `npm run build`：通过（`tsc -p tsconfig.build.json`）。
- `npm test`：108 文件、1083 项通过、1 项跳过，共 1084 项。

测试覆盖：登录页公开可达、CSP 含 `script-src 'self'`、无正文；脚本含登录/挑战/批准/执行/退回端点且无 `eval`/`Function`；首页/详情页含 CSRF 与计划版本 meta、详情页无内联脚本；设备批准后详情页出现批准 id 与执行按钮，连接器调用为 0。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 浏览器内登录 | 公开登录页 + WebAuthn 脚本 | 页面/脚本断言与既有登录测试 | 通过 / L0；真实浏览器未验收 |
| 批准/退回/执行可操作 | 同源脚本调用既有路由 | 端点断言 + 既有动作测试 | 通过 / L0；静态检查 |
| 批准仍需用户验证 | 挑战与版本绑定不变 | 既有验证器用例 | 通过 / L0 |
| 执行独立 | 批准后单独 `/dispatch` | 页面批准 meta 与按钮 | 通过 / L0；连接器 0 |
| CSP 最小放宽 | 仅手机页允许同源脚本/连接 | CSP 与无内联脚本断言 | 通过 / L0 |
| 无秘密进入页面/脚本 | CSRF 仅已认证页面渲染 | 登录页/脚本无正文 canary | 通过 / L0 |

### 9.43 NEXT-01 切片 3：台账关注页与版本变化提示（2026-11-15，已实施）

背景：手机已能查看行动卡并执行批准/退回/派发，但没有 unknown/失败台账的页面入口；批准或执行遇到版本/批准变化时，脚本只显示通用错误，用户可能重复点按或误以为可以静默批准最新版本。

实现文件：

- `application/mobilePage.ts`：`renderMobileLedgerPage` 渲染跨台账关注项（台账、动作、计划/派发状态、核验、通知、原因、更新时间）；仅当 `allowed_actions` 包含 `reconcile` 时生成“查询核对”按钮，课程与通知重试只显示状态；首页增加台账入口。
- `application/mobileHttpHandler.ts`：新增 `GET /mobile/ledger`（要求会话），读取既有维护投影并返回 HTML。
- `application/mobileAppScript.ts`：连接核对按钮，调用 `POST /mobile/ledger/reconcile` 并显示结果；错误处理把 `revision_conflict`、`challenge_invalidated/consumed`、`stale_approval`、`approval_consumed/invalidated/expired`、`action_expired` 统一提示“内容或批准已变化，必须重新加载预览后再操作”，并提供“重新加载”按钮；不自动重试、不静默批准最新版本。

行为边界：关注页与核对只复用既有维护/核对服务，不重发、不派发、不调用连接器；课程仍无可核对动作，通知重试未在本页开放。版本冲突提示以稳定错误码为准，页面不会自动刷新或重放动作；核对结果只显示状态码与核验状态，不含正文。无 schema 变更（仍为 **24**）、无新依赖。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npx vitest run test/application/mobileHttpHandler.test.ts`：1 文件、16 项通过（新增 1 项）。
- `npm run typecheck`：通过。
- `npm run build`：通过（`tsc -p tsconfig.build.json`）。
- `npm test`：108 文件、1084 项通过、1 项跳过，共 1085 项。

测试覆盖：空维护视图显示“当前没有需要关注的记录”；插入 unknown 邮件计划与回执后，页面显示 `unknown_result`、`email_action`、记录主键与查询核对按钮，并含“不重新执行”说明；脚本含 `/mobile/ledger/reconcile`、版本冲突提示与重新加载文案；无会话 401，连接器 0 调用。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| unknown 可见且只核对 | 关注页 + 既有 reconcile | 空态/非空态页面断言 | 通过 / L0 |
| 不提供重发 | 按 `allowed_actions` 生成按钮 | 课程/通知项无按钮 | 通过 / L0 |
| 版本变化必须重载 | 冲突码统一提示 + 重新加载 | 脚本文案断言 | 通过 / L0；不自动重试 |
| 私密内容最小化 | 只显示状态/原因/时间 | 页面无正文 canary | 通过 / L0 |
| 纯只读/查询 | 复用维护与核对服务 | 连接器 0；无派发/通知重写 | 通过 / L0 |

### 9.44 NEXT-02 切片 1：邮件派发接入统一预览与前置检查（2026-11-15，已实施）

背景：E1-d-30/31 已提供只读的目标前置检查与最终预览，但派发路径仍只跑各自的旧检查；没有保证“用户看到的最终卡片”与“实际派发依据”使用同一组投影。

实现文件：

- `application/actionService.ts`：新增可选 `EmailDispatchReadiness` 与 `dispatchReadiness` 选项。`dispatchLocked` 在账户锁内、既有 `preflightDispatch` 之后、`persistIntent` 之前调用 `assertReady(actor, plan_id, digestText)`；失败时不写意图、不消费批准、不调用连接器。顺序与错误优先级保持：能力门（prepare）→ 锁 → 既有预检 → 统一复核 → 意图 → intent-before-call → 单次调用。
- `application/services.ts`：`createActionCenter` 默认构造同一 `ApprovalContextService` + `TargetPrecheckService` + `FinalPreviewService`，实现复核：前置检查 `verdict !== ready` → `precondition_failed`；最终预览 `execution.dispatch_started` → `action_already_dispatched`；`plan_digest !== digestText` → `payload_digest_mismatch`。两次只读，不产生写入或外部调用。
- `test/application/emailDispatchReadiness.test.ts`（新增）：注入 stub 复核，验证失败关闭与顺序。

行为边界：该复核是**附加**门，不替代既有预检与事务内 CAS；事务仍重读计划 revision、批准状态与 intent 唯一性。失败后批准保持 `issued`、计划保持 `approved`、无 intent 行，移除复核后可正常派发一次。未切换 social 与课程（上传/提交/重交），这些仍只跑各自预检。无 schema 变更（仍为 **24**）、无新依赖、无网络调用。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npx vitest run test/application/emailDispatchReadiness.test.ts`：1 文件、3 项通过。
- 定向回归 `actionCenter`、`emailSendFlow`、`mobileApproval`：3 文件、67 项通过。
- `npm run typecheck`：通过。
- `npm run build`：通过（`tsc -p tsconfig.build.json`）。
- `npm test`：109 文件、1087 项通过、1 项跳过，共 1088 项。

测试覆盖：复核被调用且抛 `precondition_failed` 时，连接器 0 调用、计划仍 `approved`、无 intent，随后无复核派发成功一次；`payload_digest_mismatch` 与 `action_already_dispatched` 同样零调用。既有邮件派发、设备批准、工作台用例在默认复核下全部通过。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 派发采用同一投影 | 锁内 preflight 后调用统一复核 | stub 复核断言 + 默认路径回归 | 通过 / L0 |
| 失败零写入/零调用 | 复核在 persistIntent 前 | 失败后无 intent、批准未消费、连接器 0 | 通过 / L0 |
| 摘要/已派发/未就绪 | 三类错误码映射 | stub 三种失败 | 通过 / L0 |
| 顺序不变 | 能力门→锁→预检→复核→意图→调用 | 既有顺序用例与代码定位 | 通过 / L0 |
| 范围收敛 | 邮件先行 | social/课程未切换 | 部分 / L0 |

### 9.45 NEXT-02 切片 2：课程上传/提交派发接入统一复核（2026-11-15，已实施）

背景：邮件已接入统一目标前置检查与最终预览，但课程上传/提交（含重交）仍只跑各自预检；需要给这两个台账同一道派发前复核。

实现文件：

- `application/dispatchReadiness.ts`（新增）：共享 `DispatchReadiness` 与 `createLedgerDispatchReadiness(deps, ledger)`，组合同一 `ApprovalContextService` + `TargetPrecheckService` + `FinalPreviewService`；未就绪 → `precondition_failed`，`execution.dispatch_started` → `action_already_dispatched`，`plan_digest` 不一致 → `payload_digest_mismatch`。只读，不写意图、不消费批准、不调用连接器。
- `application/actionService.ts` / `application/services.ts`：邮件改用共享类型与工厂（行为不变）。
- `application/courseUploadDispatchService.ts`：新增可选 `dispatchReadiness`；在远端作业复核、字节重读与最后期限/窗口检查之后、写意图之前调用，传入计划摘要。
- `application/courseSubmissionDispatchService.ts`：同一可选复核；在远端提交状态复核、最后期限/窗口检查之后、写意图之前调用。重交共用该服务，因此一并覆盖。
- `entries/r8Canvas.ts`：上传与提交服务分别注入 `course_upload` / `course_submission` 复核。

行为边界：复核是附加门，不替代各服务既有预检、账户锁与 AUDIT-02 意图事务内复查；失败时零意图、零批准消费、零连接器调用，计划保持 `approved`，之后仍可正常派发。课程能力门顺序、批准绑定、远端读取与 intent-before-call 均不变。social 派发尚未切换。无 schema 变更（仍为 **24**）、无新依赖、无网络调用。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npx vitest run test/application/courseUploadDispatch.test.ts test/application/courseSubmission.test.ts test/application/emailDispatchReadiness.test.ts`：3 文件、71 项通过（新增 2 项）。
- `npm run typecheck`：通过。
- `npm run build`：通过（`tsc -p tsconfig.build.json`）。
- `npm test`：109 文件、1089 项通过、1 项跳过，共 1090 项。

测试覆盖：上传/提交 stub 复核被调用并收到计划摘要，抛 `precondition_failed` 后连接器 0 调用、无派发行、批准 `consumed_at` 未设置；既有课程派发、AUDIT-02 barrier 与邮件复核用例全部通过。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 课程派发采用同一投影 | 上传/提交在写意图前调用共享复核 | stub 复核断言 + 既有回归 | 通过 / L0 |
| 失败零写入/零调用 | 复核位于 intent 事务之前 | 无派发行、批准未消费、连接器 0 | 通过 / L0 |
| 顺序不变 | 远端复核→期限/窗口→复核→意图 | 既有顺序用例 | 通过 / L0 |
| 重交覆盖 | 共用提交服务 | 提交服务测试 | 通过 / L0 |
| 范围收敛 | 邮件+课程已切换 | social 未切换 | 部分 / L0 |

### 9.46 NEXT-02 切片 3：social 派发接入统一复核（2026-11-15，已实施）

背景：邮件与课程已接入统一目标前置检查/最终预览，social 派发仍只跑自身校验；四类台账中只剩它未采用同一投影。

实现文件：

- `application/socialReactService.ts`：新增可选 `dispatchReadiness`。原锁内单一事务拆为两段：第一段只读事务重跑计划/批准/期限/nonce/账户/连接器与摘要检查，并写计划过期状态；随后在事务外调用 `assertReady(actor, plan_id, payload_digest)`；第二段事务再次执行同一校验后写 intent、消费批准并更新计划（服务只读不能在派发事务内嵌套执行）。第二段发现期限已到时提交过期状态并抛 `action_expired`，不写派发记录。
- `application/socialServices.ts`：`createSocialActionCenter` 默认注入 `createLedgerDispatchReadiness(options.deps, "social_react")`，与邮件/课程共用同一 `DispatchReadiness` 实现。
- `test/application/socialReact.test.ts`：新增 stub 复核用例，断言收到计划 id 与 `payload_digest`、抛 `precondition_failed` 后连接器 0 调用、无派发记录、计划保持 `approved` 且批准 `consumed_at` 未设置。

行为边界：复核是附加门，不替代锁内既有检查、AUDIT 事务内复查或 intent 唯一性；能力门（prepare）仍在锁前，锁、批准绑定、摘要比较和 intent-before-call 顺序不变。失败零意图、零批准消费、零连接器调用。无 schema 变更（仍为 **24**）、无新依赖、无网络调用。四类台账（邮件、social、课程上传、提交/重交）派发侧均已采用同一最终预览与目标前置检查。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npx vitest run test/application/socialReact.test.ts`：1 文件、37 项通过（新增 1 项；默认复核下既有 36 项仍通过）。
- `npm run typecheck`：通过。
- `npm run build`：通过（`tsc -p tsconfig.build.json`）。
- `npm test`：109 文件、1090 项通过、1 项跳过，共 1091 项。

测试覆盖：stub 复核被调用一次并收到批准绑定的计划摘要；失败后连接器 `react`/`query` 均在 0，`countSocialReactDispatches` 为 0，计划 revision/状态不变、批准未消费。既有批准漂移、能力门、unknown 只核对、重启持久化与通知用例在默认复核下全部通过。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| social 采用同一投影 | 锁内两段事务之间调用共享复核 | stub 复核断言 + 默认路径回归 | 通过 / L0 |
| 失败零写入/零调用 | 复核在写意图事务之前 | 无派发行、批准未消费、连接器 0 | 通过 / L0 |
| 顺序不变 | 能力门→锁→只读校验→复核→重新校验+意图→单次调用 | 既有顺序用例与代码定位 | 通过 / L0 |
| 只读不得嵌套事务 | 复核放在两个事务之间 | 类型检查 + 全量回归 | 通过 / L0 |
| 范围收敛 | 四类台账全部切换 | 邮件/课程/social 注入测试 | 通过 / L0 |

### 9.47 NEXT-03 切片 1：social 设备批准与独立派发接缝（2026-11-16，已实施）

背景：邮件计划已支持配对手机的挑战/批准/派发，social 台账仍只能在本机批准。直接复用邮件挑战会跨台账借用签名目标，派发侧也没有独立于本机批准的设备核验。

实现文件：

- `infrastructure/sqlite/migrations.ts`：schema 由 **24** 升至 **25**。SQLite 不能删除外键，迁移重建 `approval_challenges`：新增 `subject_kind TEXT NOT NULL CHECK (subject_kind IN ('email_action', 'social_react'))`，保留 `device_id` 外键并去掉指向 `action_plans` 的外键；旧行明确复制为 `email_action`，不按 `plan_id` 猜测其他台账。索引改为 `(device_id, state)` 与 `(subject_kind, plan_id)`。旧程序不打开 v25，回退需先恢复 v24 副本。
- `contracts/device.ts`、`contracts/schemas.ts`：新增 `APPROVAL_SUBJECT_KINDS` / `ApprovalSubjectKind` 与 `ApprovalChallenge.subject_kind`；挑战摘要版本升为 v2 并把主体类型计入摘要。新增 `SocialDeviceApprovalView`（计划 id/revision/`safe_ref`/平台/目标/可见范围/载荷/`payload_digest`/状态/期限）、`SocialDeviceApprovalPreview`（挑战 id、主体类型、计划、挑战摘要、期限、origin、仅批准、派发需另发请求）与 `SocialDeviceApprovalResult`（计划、revision、批准/期限时间、批准设备 id）；均不含 nonce 明文、账户主体引用或附件字节。
- `application/deviceApprovalService.ts`：新增 `requestSocialApprovalChallenge`、`approveSocialPlan`（合成 assertion）、`approveSocialPlanWithWebAuthn` 与 `dispatchApprovedSocialPlan`。挑战复用同一设备身份、origin、用户验证、期限与一次性消费；`expires_at` 取挑战 TTL 与计划期限的较早者。批准在同一事务内消费挑战并签发内嵌 social 批准（批准人 = `paired_device`、绑定挑战 nonce、同意版本与批准期限）。派发前重读计划并逐项核验：状态、revision、批准人设备、`consumed_at`、批准期限；随后交给 social 服务的账户锁与事务内复查。
- `application/socialReactService.ts`、`application/services.ts`：新增 `SocialDeviceApprovalPort`（`approveInTransaction`）；`createWorkbenchServices` 的 `social` 选项类型扩展为 `SocialLedgerReconciler & SocialDeviceApprovalPort`，只有显式注入时才装配设备批准接缝。
- `test/application/socialDeviceApproval.test.ts`（新增 7 项）：挑战绑定与重复请求复用、合成批准与单次派发、本机批准后设备批准/派发均 `revision_conflict`、载荷摘要漂移 `challenge_invalidated`、同 assertion 重放 `assertion_replayed`、第二台设备使用他人挑战 `actor_mismatch`、邮件挑战不能用于 social、WebAuthn 注册后批准并推进 sign count。
- `test/support/migration.ts`（新增）与四个迁移测试：因 SQLite 不能原地删除外键/CHECK，新增测试专用 `downgradeApprovalChallengesToV24`，在重放 v25 前把挑战表降回 v24 形态；`legacySocialSchema.test.ts` 的 v16/v23 fixture 补最小 `devices` / `approval_challenges` 形态，并断言旧挑战回填为 `email_action`。

行为边界：挑战仅由已配对且 active 的设备请求；同一计划/ revision 的未过期挑战复用，其他 issued 挑战失效并记活动。revision 漂移在验签前返回 `revision_conflict`；载荷摘要或账户主体漂移、挑战主体不符返回 `challenge_invalidated`；已消费挑战按 assertion 区分 `assertion_replayed` 与 `challenge_consumed`；其他设备的挑战或已由其他主体批准的计划返回 `actor_mismatch`。失败路径连接器调用与派发行均为 0，计划保持原状态以便重新批准。设备批准只签发计划批准，执行必须由同一设备另发派发请求；派发仍重新校验批准消费、期限与 social 服务内的账户/批准/nonce 绑定。本切片不新增手机 HTTP 路由或页面、不提供课程设备批准、不改能力门或真实账户授权，也不把邮件设备批准当作其他台账已支持的证据。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npx vitest run test/application/socialDeviceApproval.test.ts`：1 文件、7 项通过。
- `npx vitest run test/application/socialReact.test.ts test/application/deviceApproval.test.ts`：2 文件、55 项通过。
- 迁移相关四文件（`feishuInbound`、`observationIngest`、`webAuthnDevice`、`webAuthnLogin`）：4 文件、35 项通过；`legacySocialSchema` 4 项通过。
- `npm run typecheck`：通过。
- `npm run build`：通过（`tsc -p tsconfig.build.json`）。
- `npm test`：110 文件、1097 项通过、1 项跳过，共 1098 项。

测试覆盖：挑战主体/计划/revision/摘要与账户主体绑定；重复请求复用同一挑战；批准消费一次性且设备派发恰好一次；本机批准后旧设备挑战与派发均为 `revision_conflict` 且连接器 0；摘要漂移后 `challenge_invalidated` 且计划仍为 `prepared`；同一 assertion 重放停止；跨设备挑战拒绝；跨台账（邮件）挑战拒绝；真实 WebAuthn 断言路径批准成功且 sign count 前进。旧库升级后 v25 表存在 `subject_kind`、旧挑战为 `email_action`、课程 v24 索引与 social `safe_ref` 行为不变。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 复用设备身份/用户验证/期限/一次性挑战 | 复用既有配对、挑战、assertion 与 WebAuthn 验证路径 | 合成 assertion + WebAuthn 用例 | 通过 / L0 |
| 挑战不得跨台账 | 主体类型入库并计入 v2 摘要 | 邮件挑战被 social 批准拒绝 | 通过 / L0 |
| 漂移后零派发 | revision/摘要/主体/设备/期限逐项核验 | 漂移用例断言连接器 0、派发行 0 | 通过 / L0 |
| 批准与执行分离 | 设备批准只签发批准，派发另发请求 | 两步用例：批准后计划 `approved`，派发后 `succeeded` | 通过 / L0 |
| 旧数据兼容 | v25 重建表，旧挑战记为 `email_action` | v16/v23 fixture 迁移与回填断言 | 通过 / L0 |
| 范围收敛 | 仅 social 后端接缝 | 无 UI/路由/课程改动 | 通过 / L0 |

### 9.48 NEXT-03 切片 2：课程提交设备批准与独立派发接缝（2026-11-16，已实施）

背景：邮件与 social 计划已支持配对手机批准，课程提交计划仍只能在本机工作台批准。切片 2 让课程提交复用同一设备身份、用户验证、期限与一次性挑战，派发仍是独立请求。课程上传不在本切片：上传需要宿主提供本地文件路径，Canvas 清单当前只声明 `course.read`。

实现文件：

- `infrastructure/sqlite/migrations.ts`：schema 由 **25** 升至 **26**。SQLite 不能修改 CHECK，再次重建 `approval_challenges`，`subject_kind` CHECK 扩为 `('email_action','social_react','course_submission')`；旧行原样复制（既有 `email_action`/`social_react` 不变），索引不变。旧程序不打开 v26，回退需先恢复 v25 副本。
- `contracts/device.ts`、`contracts/schemas.ts`：`ApprovalSubjectKind` 增加 `course_submission`；新增 `CourseSubmissionDeviceApprovalView`（计划 id/revision、可选 `safe_ref`、模式、账户、远端课程/作业 id、作业快照、基线、可选覆盖目标、文件元数据、`plan_digest`、状态）、`CourseSubmissionDeviceApprovalPreview` 与 `CourseSubmissionDeviceApprovalResult`；挑战输入只接受 `submit_plan_*` 引用，派发输入带 `expected_revision`。
- `application/courseSubmissionPlanService.ts`：新增 `CourseSubmissionDeviceApprovalPort`（`approveInTransaction(tx, binding)`），不暴露连接器、注册表或锁；`approve()` 拆为远端预检 + 事务内 `approveInTransaction`，设备批准与本地批准走同一写入路径（revision/状态、有效批准短路、文件当前性、可上传断言、摘要自洽、账户存在、内嵌批准字段与 nonce）。
- `application/courseSubmissionDispatchService.ts`：新增 `dispatch(actor, input)` 别名，转调既有 `submit`，保留账户锁、能力门、批准绑定、远端读取、基线与摘要比较、`dispatchReadiness`、意图事务与 intent-before-call 顺序。
- `application/deviceApprovalService.ts`：新增 `requestCourseSubmissionApprovalChallenge`、`approveCourseSubmissionPlan`（合成 assertion）、`approveCourseSubmissionPlanWithWebAuthn` 与 `dispatchApprovedCourseSubmissionPlan`。挑战绑定计划 revision、`plan_digest`、账户主体、nonce 与文件列表快照；`expires_at` 取挑战 TTL（提交计划没有自身期限）。派发前重读计划与批准，核验状态、revision、批准设备、`consumed_at` 与批准期限，再交给提交服务。
- `application/services.ts`：`createWorkbenchServices` 新增可选 `courseSubmission` 端口，仅在显式注入时装配设备批准接缝（现有入口未注入，保持离线）。
- `test/application/courseSubmissionDeviceApproval.test.ts`（新增 10 项）：挑战绑定与重复请求复用、设备批准后单次派发、本机批准后设备批准/派发 `revision_conflict`、摘要漂移、账户主体漂移、同意版本漂移、同 assertion 重放、跨设备、跨台账（邮件）拒绝、WebAuthn 路径。
- `test/support/migration.ts` 与五个迁移测试：`downgradeApprovalChallengesToV24` 把表回退到 v24 形状以便重放 25–26；四个重放测试的 `schema_migrations` 删除列表加入 26，`feishuInbound` 的版本断言改为 26。

行为边界：挑战仅由已配对且 active 的设备请求；同一计划/revision 的未过期挑战复用，其他 `issued` 课程挑战失效。revision 漂移在验签前返回 `revision_conflict`；摘要或账户主体漂移、跨台账挑战返回 `challenge_invalidated`；已消费按 assertion 区分 `assertion_replayed`/`challenge_consumed`；其他设备挑战或已由本地主体批准的计划返回 `actor_mismatch`。失败路径连接器调用与派发行均为 0，计划保持原状态。设备批准只签发计划批准，执行必须由同一设备另发派发请求；派发仍重新核验批准恰好落后一个 revision、账户主体、nonce、策略版本与能力门，同意版本漂移在派发事务内返回 `consent_missing`。本切片不新增手机 HTTP 路由或页面、不提供课程上传设备批准、不改能力门或真实账户授权。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npx vitest run test/application/courseSubmissionDeviceApproval.test.ts`：1 文件、10 项通过。
- 迁移相关四文件（`feishuInbound`、`observationIngest`、`webAuthnDevice`、`webAuthnLogin`）：4 文件、35 项通过。
- `npm run typecheck`：通过。
- `npm run build`：通过（`tsc -p tsconfig.build.json`）。
- `npm test`：111 文件、1107 项通过、1 项跳过，共 1108 项。

测试覆盖：挑战主体/计划/revision/摘要/账户主体/文件列表绑定；重复请求复用同一挑战；批准消费一次性且设备派发恰好一次；本机批准后设备批准与派发均为 `revision_conflict` 且连接器 0；摘要漂移与账户主体漂移后 `challenge_invalidated` 且计划仍为 `prepared`；同意版本漂移在派发时 `consent_missing`；同一 assertion 重放停止；跨设备挑战拒绝；跨台账（邮件）挑战拒绝；真实 WebAuthn 断言路径批准成功并可派发一次。v24 库重放至 v26 后挑战表存在、旧主体保留、版本断言为 26。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 复用设备身份/用户验证/期限/一次性挑战 | 课程提交挑战复用既有配对、挑战、assertion 与 WebAuthn 路径 | 合成 assertion + WebAuthn 用例 | 通过 / L0 |
| 挑战不得跨台账 | v26 CHECK 加入 `course_submission` | 邮件挑战批准课程被拒 | 通过 / L0 |
| 漂移后零派发 | revision/摘要/主体/设备/期限/同意版本逐项核验 | 漂移用例断言连接器 0、派发行 0 | 通过 / L0 |
| 批准与执行分离 | 设备批准只签发批准，派发另发请求 | 两步用例：批准后 `approved`，派发后 `succeeded` | 通过 / L0 |
| 已上传≠已提交 | 派发仍读远端作业/提交并比较基线/摘要 | 既有提交用例回归 + 设备路径 | 通过 / L0 |
| 旧数据兼容 | v26 重建表，旧行保留原主体 | v24→v26 重放与版本断言 | 通过 / L0 |
| 范围收敛 | 仅课程提交后端接缝 | 无 UI/路由/上传改动 | 通过 / L0 |

### 9.49 NEXT-03 切片 3：social/课程提交的设备批准手机路由与页面（2026-11-16，已实施）

背景：切片 1–2 已让 social 与课程提交计划支持设备批准，但没有手机入口，配对设备只能批准邮件计划。切片 3 开放两套互不混用的手机路由与私密页，批准与派发仍是两个独立请求；不新增表、字段或迁移，schema 保持 **26**。

实现文件：

- `application/mobileHttpHandler.ts`：新增 `SCOPED_PLAN_ROUTES`，按 `/mobile/social/plans/{plan_id}` 与 `/mobile/course-submission/plans/{plan_id}` 前缀分别提供 `GET /`（JSON 预览）、`GET /page`、`POST /challenge`、`POST /approve`、`POST /dispatch`。路径段只做严格单段解码，空 id、含斜杠或非法百分号编码落到 404；未知台账 400、跨台账 409。批准与派发在服务端始终用 URL 中的计划 id 覆盖请求体，客户端不能把课程计划改派到 social 或反之。台账关注页新增 `/mobile/ledger/{ledger}/{safe_ref}/page` 服务端详情入口，课程上传返回 `precondition_failed`。
- `application/mobilePage.ts`：新增 `renderMobileSocialPlanPage` 与 `renderMobileCourseSubmissionPlanPage`。页面只含安全字段（计划 id/revision、平台/目标/载荷、课程作业快照/基线/文件元数据/`plan_digest`），不含 nonce、账户主体引用、课程本地路径或附件字节；meta 只携带 `pi-csrf`、`pi-plan-path`、`pi-plan-id`、`pi-plan-revision` 与 `pi-dispatch-ready`，不伪造 `pi-approval-id`。
- `application/mobileAppScript.ts`：同源脚本优先读取 `pi-plan-path`，按该路径拼接挑战/批准/派发；social 与课程页以 `pi-dispatch-ready` 判断是否有本设备可用批准，未就绪时禁用派发按钮；冲突码列表补充 `stale_approval`、`approval_consumed`、`approval_invalidated`，提示重新加载预览。
- `application/mobileHttpHandler.ts`（错误映射）：`stale_approval`、`approval_consumed`、`approval_invalidated`、`payload_digest_mismatch` 归入 409，漂移重放不再落到 500。
- `test/application/mobileCourseSubmissionHttp.test.ts`（新增 3 项）：用真实 `DeviceApprovalService` + `CourseSubmissionPlanService`/`DispatchService` 与 fake 连接器装配手机 handler，覆盖“预览/批准/独立派发恰好一次”“批准后计划摘要漂移零派发 + 台账详情页可打开”“未登录 401、缺 CSRF 403”。
- `test/application/mobileHttpHandler.test.ts`：补齐 social 设备批准路由用例，并修正派发后重放的断言：旧 revision 先由 CAS 返回 `revision_conflict`，当前 revision 重放返回 `action_already_dispatched`，连接器调用保持 1 次。

行为边界：批准前连接器调用为 0；`/approve` 只签发计划批准并使 revision 前进一格，页面以 `pi-dispatch-ready=1` 表示“本设备有可用批准”，不等于已派发；`/dispatch` 必须另发并携带 `expected_revision`，成功时恰好一次连接器调用。批准消费、revision 漂移、计划摘要/账户主体漂移与重放分别映射 409（`precondition_failed`/`approval_consumed`/`revision_conflict`/`stale_approval`/`challenge_invalidated` 等），失败与重放连接器调用及派发行均为 0。页面不内联脚本，CSP 维持 `script-src 'self'`。待处理列表仍只聚合邮件台账；课程上传设备批准（需宿主本地文件路径，Canvas 清单只声明 `course.read`）与真实手机/认证器验收仍待补。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npx vitest run test/application/mobileHttpHandler.test.ts test/application/mobileCourseSubmissionHttp.test.ts`：2 文件、21 项通过。
- `npm run typecheck`：通过。
- `npm run build`：通过（`tsc -p tsconfig.build.json`）。
- `npm test`：112 文件、1112 项通过、1 项跳过，共 1113 项。

测试覆盖：social/课程页面与 JSON 只含安全字段且无内联脚本；批准前 0 次连接器调用；WebAuthn 批准后 revision 前进且未派发仍为 0；独立派发恰好一次并在读回后落 `succeeded`；旧 revision 重放 `revision_conflict`、当前 revision 重放 `action_already_dispatched`/`approval_consumed` 且调用数不变；计划摘要漂移 `stale_approval` 零派发；台账安全引用可打开课程提交详情页；未登录 401、缺 CSRF 403。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 手机可预览/批准/reject social 与课程提交计划 | 两套前缀路由 + 服务端渲染页 | 真实设备批准服务 + fake 连接器集成用例 | 通过 / L0 |
| 批准与派发分离 | `/approve` 只签发批准，`/dispatch` 另发并带 `expected_revision` | 两步用例 + 调用计数 | 通过 / L0 |
| 漂移后零派发 | 摘要漂移、旧 revision 重放、已消费重放 | 409 断言 + 连接器/派发计数 0/1 | 通过 / L0 |
| 跨台账不可改派 | 服务端用 URL 计划 id 覆盖请求体 | 路由隔离断言 | 通过 / L0 |
| 私密字段不外泄 | 页面/JSON 不含 nonce、subject、路径、字节 | canary 断言 | 通过 / L0 |
| 错误映射 | approval 类漂移归 409 | 集成用例状态码断言 | 通过 / L0 |
| 范围收敛 | 无表/字段/迁移，schema 仍 26 | 迁移测试未改 | 通过 / L0 |

<a id="next-03-mobile-resubmit-offline"></a>

### 9.49a NEXT-03 合成手机重交验收（2026-11-19，L0）

复用课程提交的手机路由和 `prepareResubmit`。在临时数据库登记一条已上传文件记录，用合成作业和已提交记录准备重交。测试连接器只声明 `course.read` 和 `course.resubmit`。测试通过进程内 HTTP 请求和合成 ES256 凭据完成设备登录、预览、批准与独立派发。

| 规则 | 验证 | 结果 |
|---|---|---|
| 明示重交的覆盖关系 | 核对手机 HTML 和挑战视图 | 显示 `course.resubmit`、被替代的提交及轮次和时间、选中文件与摘要 |
| 批准与派发独立，先记意图再写 | 验证设备签名，随后另发派发请求 | 批准后零写调用、零派发记录。调用连接器时已有意图，且载荷带重交模式、覆盖关系和批准文件 |
| 批准绑定远端提交基线 | 批准后用同一提交号推进远端轮次 | 返回 409 `precondition_failed`，批准记录保持原样，零写调用、零派发记录 |
| 根据读回结算，禁止重复派发 | 写连接器均返回成功，读取连接器分别返回新轮次和原轮次，再用当前版本重复派发 | 读回新轮次和新提交时间后记 `succeeded`，只读回原轮次记 `unknown`。两种结果都只调用一次写连接器 |
| 保持低敏出口 | 检查日志、手机派发响应和通知队列 | 日志和派发响应无提交 ID，通知队列零新增 |

在隔离测试家目录和临时数据库中复跑下列命令。8 个测试文件共 154 项通过，其中手机课程提交套件新增 3 个重交场景。

```powershell
node .\node_modules\vitest\vitest.mjs run --no-cache `
  test/application/mobileCourseSubmissionHttp.test.ts test/application/courseSubmissionDeviceApproval.test.ts `
  test/application/courseSubmission.test.ts test/application/courseResubmit.test.ts `
  test/application/courseUploadDispatch.test.ts test/application/socialDeviceApproval.test.ts `
  test/application/mobileHttpHandler.test.ts test/integration/gate08CanvasReadback.test.ts
npm run typecheck
npm run build
```

本批仅增加测试和验收记录，回退无需数据或配置迁移。真实手机、认证器和课程平台留待 GATE-03 与 GATE-08 验收。

### 9.50 NEXT-01 切片 4：手机台账通知重试入口（2026-11-16，已实施）

背景：切片 3 的台账关注页只显示通知状态，`unknown` 页仍无法重送失败通知。切片 4 在既有维护投影与 Delivery 状态机之上开放 `POST /mobile/ledger/notification/retry`：只重送同一安全 Delivery，不重新执行原业务动作，也不切换通道。不新增表、字段或迁移，schema 保持 **26**。

实现文件：

- `contracts/maintenance.ts`：新增 `LedgerNotificationRetriedResult`（`outcome: "retried"`、台账、真实记录 id、通知/投递状态、`attempts`、可选 `next_retry_at`、`updated_at`、`reexecuted: false`）与 `LedgerNotificationRetryUnsupportedResult`（`no_notification_retry`/`no_delivery`），并联合为 `LedgerNotificationRetryResult`。
- `application/notificationService.ts`：本机 `retry` 的 actor 门保持不变，抽出私有 `retryDelivery`，新增 `retryFromDevice` 仅接受已配对设备；两者重试语义完全一致。
- `application/ledgerNotificationRetryService.ts`（新增）：严格 `{ ledger, record_id }` 输入；先校验记录归属该台账（邮件 `findActionPlan`、social `findSocialReactPlan`），再取 `source_kind = "action"` 的最新 Delivery；课程台账 `unsupported/no_notification_retry`，无 Delivery `no_delivery`；随后由服务端用该 Delivery 调用 `retryFromDevice`，客户端不能指定投递对象。
- `application/services.ts`：在 `createWorkbenchServices` 装配服务并注入手机台账访问。
- `application/mobileHttpHandler.ts`：新增路由，actor 从会话 `device_id` 构造；`delivery_expired` 与批准类过期一并映射 410，漂移重放不落 500。
- `application/mobilePage.ts`：关注页只在 `allowed_actions` 含 `retry_notification` 时渲染“重发通知”按钮，否则只显示状态。
- `application/mobileAppScript.ts`：按钮提交 `{ ledger, record_id }` 后显示“已重送/未重发”并重新加载；`delivery_expired` 提示已过期需重新加载，不自动重试。
- `test/application/mobileHttpHandler.test.ts`（新增 2 项）：覆盖 unsupported、页面按钮与 canary、缺 CSRF 403、重送恰好一次且连接器 0、重复重试幂等、跨台账/缺失记录 409、课程 unsupported、未知台账 400、未登录 401、过期 410 且落 `abandoned`、social 重试。

行为边界：路由只重送通知，不新增批准、不消费 nonce、不写派发意图或业务回执，不扩大 §8.13/§8.17 的核对权限；`delivered` 幂等、`abandoned`/过期 `delivery_expired`、`delivering` `precondition_failed`，其余重置为 `pending` 后只投递同一 Delivery，认领时 `attempts + 1`。邮件 `send` 与 social `react` 调用为 0；结果不含 Delivery/来源/模板 id、收件人、正文或载荷。课程上传/提交无结果通知，不提供按钮；真实手机/认证器验收与草稿修订入口仍待补。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npx vitest run test/application/mobileHttpHandler.test.ts`：1 文件、20 项通过。
- `npm run typecheck`：通过。
- `npm run build`：通过（`tsc -p tsconfig.build.json`）。
- `npm test`：112 文件、1114 项通过、1 项跳过，共 1115 项。

测试覆盖：无 Delivery 时 `unsupported/no_delivery` 且页面无按钮；页面按钮存在但无 Delivery/通知 id/正文 canary；缺 CSRF 403；重送恰好一次、连接器调用 0、`reexecuted: false` 且 `attempts` 前进；重复重试幂等；跨台账与缺失记录 409；课程台账 `no_notification_retry`；未知台账 400；未登录 401；过期 410 且存储为 `abandoned`、通道 0；social 通知可重试且邮件/social 连接器均未被业务调用。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| unknown 页可重送通知 | 台账重试路由 + 页面按钮 | 集成用例 | 通过 / L0 |
| 只重送、不重执行 | 复用 Delivery 状态机，`reexecuted: false` | 连接器调用计数 0 + 结果断言 | 通过 / L0 |
| 不能跨台账/指定投递 | 记录归属校验 + 服务端取 Delivery | 跨台账 409、缺失 409 | 通过 / L0 |
| 私密字段不外泄 | 结果/页面只含安全字段 | canary 断言 | 通过 / L0 |
| 状态与期限 | delivered 幂等、expired 410、delivering 409 | 逐状态用例 | 通过 / L0 |
| 范围收敛 | 无表/字段/迁移，schema 仍 26 | 迁移测试未改 | 通过 / L0 |

### 9.51 NEXT-01 切片 5：手机草稿修订与旧绑定失效（2026-11-16，已实施）

背景：切片 1–4 已能查看、批准、退回与重送通知，但手机端不能修改来源草稿；用户只能回到本机重新起草。切片 5 在既有 `EmailDraftService` 与计划 `draft_binding` 之上开放已配对设备的草稿预览、修订页与修订提交。不新增表、字段或迁移，schema 保持 **26**。

实现文件：

- `contracts/mobile.ts`：新增 `MobilePlanDraftLink`（`current`/`stale`/`missing`，含 plan/current revision）、`MobileDraftPreview` 与 `MobileDraftReviseResult`；计划预览增加可选 `draft`。
- `contracts/schemas.ts`：`deviceDraftInputSchema` 与严格 `deviceDraftReviseInputSchema`（仅 `draft_id`、`expected_revision`、`subject`、`body`）。
- `contracts/entities.ts`、`ports/logger.ts`：活动/日志事件 `draft.bindings_invalidated`，命令名 `getDeviceDraftPreview`/`reviseDeviceDraft`。
- `application/emailDraftService.ts`：本机 `revise` 与设备 `reviseFromDevice` 共用 `invalidateBoundPlans`；设备路径只接受 `paired_device`，做 revision CAS、账户主体/同意校验、当前载荷与附件字节复核，只替换主题/正文，新 revision 的预检 `checked_revision` 同步前进。
- `application/deviceApprovalService.ts`：`getPlanPreview` 解析草稿状态；新挑战、普通批准与 WebAuthn 批准前拒绝 `stale`/`missing` 计划（`payload_digest_mismatch`）。
- `application/mobilePage.ts`、`application/mobileAppScript.ts`：计划页显示草稿状态与编辑入口；`stale`/`missing` 时服务端禁用批准/执行并提示必须重新加载；新增草稿修订页与同源保存按钮。
- `application/mobileHttpHandler.ts`、`application/services.ts`：新增 `GET /mobile/drafts/{id}`、`GET /mobile/drafts/{id}/page`、`POST /mobile/drafts/revise`，由会话 `device_id` 构造 actor，CSRF/Origin 规则不变。
- `test/application/mobileHttpHandler.test.ts`：新增 3 项，覆盖修订继承、失效、页面禁用、接口与派发失败关闭、revision 冲突与 actor 门。

行为边界：修订不调用连接器、不生成新计划、不改写旧计划的 `draft_binding`；收件人、目标、可见范围与附件只能从当前修订继承，手机端不能借修订扩大目标或替换附件。旧批准与开放挑战在同一修订事务内失效；即使客户端绕过页面，旧计划也不能获得新挑战或批准，派发前置仍复核草稿摘要。预览与结果不返回账户主体引用、载荷/摘要对象 id、nonce 或附件字节，安全日志只含草稿 id、revision、附件数与设备 id。真实手机浏览器/认证器验收、脚本完整性与缓存策略仍待补。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npx vitest run test/application/mobileHttpHandler.test.ts`：1 文件、23 项通过。
- `npx vitest run test/application/emailDraft.test.ts test/application/deviceApproval.test.ts test/application/mobileCourseSubmissionHttp.test.ts test/application/mobileApproval.test.ts`：4 文件、50 项通过。
- `npm run typecheck`：通过。
- `npm run build`：通过（`tsc -p tsconfig.build.json`）。
- `npm test`：112 文件、1117 项通过、1 项跳过，共 1118 项。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 手机可修订草稿 | 设备预览/修订服务 + 页面 | 集成用例 | 通过 / L0 |
| 修订产生新 revision | CAS 写回 + 新摘要/预检 | revision 断言 | 通过 / L0 |
| 旧批准和挑战失效 | 同事务失效 + 活动记录 | 存储状态断言 | 通过 / L0 |
| 不静默批准新版本 | 草稿状态链接 + 禁用 + 接口门 | HTML/409 断言 | 通过 / L0 |
| 旧计划失败关闭 | 派发前置草稿摘要复核 | `payload_digest_mismatch` | 通过 / L0 |
| 零外部效果 | 不调用连接器、不生成计划 | 连接器计数 0 | 通过 / L0 |
| 隐私最小化 | 预览/结果/日志白名单 | canary 断言 | 通过 / L0 |
| 范围收敛 | 无表/字段/迁移，schema 仍 26 | 迁移测试未改 | 通过 / L0 |

### 9.52 NEXT-01 切片 6：手机脚本完整性与缓存策略（2026-11-16，已实施）

背景：手机页面的同源脚本此前以 `no-store` 返回，页面也没有完整性属性；浏览器无法区分正常脚本与被中间缓存/代理替换的副本。切片 6 在不引入 service worker、版本化 URL 或长缓存的前提下补上 SRI 与回源校验。不新增表、字段或迁移，schema 保持 **26**。

实现文件：

- `application/mobileAppScript.ts`：按脚本文本计算 SHA-256，导出 SRI（`sha256-…`）、ETag（带引号的同一摘要）与 `no-cache` 常量；摘要由内容派生，不是独立配置。
- `application/mobilePage.ts`：手机页面唯一脚本标签写入 `integrity`；登录页与已认证页共用同一布局。
- `application/mobileHttpHandler.ts`：`/mobile/app.js` 返回 ETag + `no-cache` + `nosniff` + `Referrer-Policy`；`If-None-Match` 按 RFC 9110 弱比较（`W/`、列表、`*`），命中 304 且无正文。
- `test/application/mobileHttpHandler.test.ts`（+2，23 → 25 项）：摘要与返回字节一致、ETag 形状、304 各形式与不命中 200；登录/首页/计划页只含一处同源脚本且完整性一致、页面 `no-store`、连接器 0 次；原脚本断言同步更新。

行为边界：页面与 JSON 仍 `no-store`；脚本允许保存但每次必须回源校验，脚本变化会改变 ETag 与 SRI，旧副本不能在校验后被继续使用。SRI 不符时浏览器拒绝执行，页面退化为不可操作，不提供降级来源或备用地址。摘要/ETag 不含账户数据；会话、CSRF、批准、派发、核对、通知重试与连接器语义全部不变。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：`npx vitest run test/application/mobileHttpHandler.test.ts` 25 项通过；`npm run typecheck`、`npm run build` 通过；`npm test` 112 文件、1119 项通过、1 项跳过，共 1120 项。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 脚本不可被静默替换 | 页面 SRI + 内容派生摘要 | 摘要重算与 HTML 断言 | 通过 / L0 |
| 缓存必须回源 | `no-cache` + ETag + 304 | 条件请求用例 | 通过 / L0 |
| 页面不缓存 | 保持 `no-store` | 响应头断言 | 通过 / L0 |
| 仅同源一处脚本 | 三页扫描 | 脚本计数与 src 断言 | 通过 / L0；无真实浏览器 |
| 范围收敛 | 无表/迁移，schema 仍 26 | 迁移测试未改 | 通过 / L0 |

### 9.53 NEXT-03 切片 4：待处理列表跨台账合并（2026-11-16，已实施）

背景：切片 3 已为 social 与课程提交开放独立批准/派发路由，但手机首页与 `GET /mobile/pending` 仍只投影邮件计划，用户无法从待处理列表发现另外两类计划。切片 4 在既有只读投影上增加跨台账聚合，不新增表、字段或迁移，schema 保持 **26**。

实现文件：

- `contracts/mobile.ts`：新增 `MOBILE_PENDING_LEDGERS`；`MobilePendingItem` 增加 `ledger` 判别字段，扩宽 `plan_id`/`action_type`/`state` 类型，`expires_at` 改为可选。
- `application/deviceApprovalService.ts`：`listPending` 在同一只读事务内聚合邮件、social 与课程提交计划。`prepared` → `approval`；`approved` 无派发且批准可用 → `dispatch`，批准人设备不符 → 只读 `dispatch` + `effect: "none"` + 关注，批准已消费但无派发记录 → `verification` + 关注；`dispatching`/`intent_recorded` → `in_flight` + 关注；`unknown` → `verification` + 关注；终态与丢弃隐藏。开放挑战只在仍绑定当前 revision/摘要且未过期时给出。未装配对应服务端点时不聚合该台账。
- `application/mobilePage.ts`：首页按台账生成邮件、social、课程提交三类详情链接；课程提交无独立期限时显示“无独立期限”。
- 测试（+4）：社交与课程设备批准各 +1（批准后改为独立派发、另一设备只读、派发成功后消失），手机 HTTP 合并用例 +2（邮件 + social 与课程提交，链接与隐私 canary）。

行为边界：`pending_ref` 取计划 `safe_ref`，课程旧行缺 `safe_ref` 时回退 `plan_id` 保持列表可见，台账深链仍按安全引用失败关闭。排序按 `expires_at`（缺失最前）、`pending_ref`、`plan_id` 稳定确定。列表与页面不含正文、收件人、social 目标对象 id、课程作业/文件名/摘要或本地路径；列表只读，不批准、不创建挑战、不派发、不重发，连接器调用为 0。课程上传仍不聚合：Canvas 清单只声明 `course.read`，上传还需宿主本地文件路径。真实手机浏览器/认证器验收仍待补。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：定向 4 文件、49 项通过；`npm run typecheck`、`npm run build` 通过；`npm test` 112 文件、1123 项通过、1 项跳过，共 1124 项。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 跨台账可见 | `ledger` 判别 + 三类投影 | JSON 待处理项断言 | 通过 / L0；无真实浏览器 |
| 批准与派发分离 | 批准后只显示 `dispatch` | 连接器计数 0 | 通过 / L0 |
| 期限语义准确 | 课程 `expires_at` 可缺省 | JSON 无属性 + 页面文案 | 通过 / L0 |
| 不一致状态失败关闭 | 已消费无派发 → `verification` | 投影规则与类型检查 | 通过 / L0 |
| 隐私最小化 | 安全字段白名单 | canary 断言 | 通过 / L0 |
| 范围收敛 | 无表/迁移，schema 仍 26 | 迁移测试未改 | 通过 / L0 |

### 9.54 AUDIT-09：策略回顾按账户范围与当前授权过滤（2026-11-16，已实施）

问题：`runScheduled` / `runScheduledTick` 读取承诺、收集项、行动、账户与事实时不使用 `policy.account_ids`；绑定账户 A 的策略会把所有账户的记录计入摘要，且 `readObjectText` 在账户过滤之前执行。账户暂停、过期或撤销后仍会读取其内容生成摘要。

实现文件：

- `application/reviewService.ts`：新增内部范围 `ReviewAccountScope`（`accounts` 为策略声明账户，`content` 只含其中当前 `state === "active"` 的账户）；`runPolicy` 在通过全部前置门后、读取来源前调用 `reviewScope`，`buildReview` 接收可选范围并在读取标题/预览之前过滤五类来源。承诺要求 `account_ids` 非空且全部命中内容范围；收集项、行动与事实按 `account_id` 命中；账户来源只展示策略声明账户的状态元数据。`account_ids` 为空的旧策略返回 `undefined`，保持原有全量只读；非空但没有可用账户时得到空集合，计数为零并照常排队本周期摘要，不绕过周期去重。
- `test/application/localReviewAccountScope.test.ts`（新增 3 项）：A/B 两账户各建承诺、收集项、行动与事实，绑定 A 的策略计数各为 1，未限定的显式 `getReview` 仍可见 2 条 B 记录；A 暂停 → 内容计数 0、恢复 → 重新计入、撤销 → 内容计数 0；空 `account_ids` 的旧策略仍统计 A/B 全部条目。
- 未改 `contracts/review.ts`、`domain/review.ts` 与存储：范围裁剪属于调度策略的执行边界，显式解锁的 `getReview` / `getDeviceReview` 仍是请求方自选来源的只读视图。

行为边界：过滤在私密对象读取之前完成；未绑定账户的承诺、收集项与事实在限定范围时失败关闭（不猜测归属）；多账户承诺必须所有绑定账户都在范围内；账户来源保留声明账户的 `account_id`/状态/健康元数据，但不读取其内容；摘要载荷仍只有计数与不透明引用。无 schema 变更（仍为 **30**）、无新端口、无网络或连接器调用。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：`npx vitest run test/application/localReviewAccountScope.test.ts` 3 项通过；定向回顾/MCP 5 文件、35 项通过；`npm run typecheck`、`npm run build` 通过；`npm test` 138 文件、1306 项通过、1 项跳过，共 1307 项。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 不跨账户扩权 | 读取前按策略账户裁剪 | A/B 隔离计数与显式回顾对照 | 通过 / L0 |
| 撤销后不读内容 | 内容范围只含 `active` | 暂停/恢复/撤销三阶段计数 | 通过 / L0 |
| 旧策略兼容 | 空 `account_ids` 保持全量 | 双账户旧策略计数 2 | 通过 / L0 |
| 读取顺序 | 先过滤再 `readObjectText` | 代码路径与 canary 断言 | 通过 / L0；无真实账户 |
| 范围收敛 | 无契约/存储变更，schema 仍 30 | 全量回归 | 通过 / L0 |
| 通知最小化 | 摘要仍只含计数 | safe_args 与日志 canary | 通过 / L0 |

### 9.55 AUDIT-10：MCP 启停按资源串行化并校验记录归属（2026-11-16，已实施）

问题：`stop` 在入口读取记录，等待 `connection.stop()` 后按资源 id 无条件删除。两个并发 stop 会重复停止同一连接；若首个 stop 完成、新的 start 建立新连接后旧 stop 才返回，会把新记录删除，留下无法显式停止的孤儿连接。

实现文件：

- `application/mcpTransportService.ts`：新增按资源的 Promise 队列与 `exclusive(resourceId, task)`；`start` 与 `stop` 的完整状态检查、计数占位与主机等待都在队列内执行，排队者在轮到时重新读取记录。`stop` 在队列内重读：记录不存在 → `skipped not_running`，版本不符 → `skipped version_mismatch`；删除前校验 `records.get(id) === record`，只清理本次停止持有的记录。任务失败不影响队列尾部，队列排空后自动清理。
- `test/application/mcpTransportConcurrency.test.ts`（新增 2 项，可控停止门）：首个 stop 挂起时第二个 stop 与 restart 排队；放行后首个 `stopped`、第二个 `skipped not_running` 且连接停止只调用 1 次；restart 建立的新连接状态为 `running`、`accepting_calls` 为真，并可再次显式停止。停止完成后队列清空，仍能重新启动。
- 既有幂等启动、多版本互斥、启动失败重试与停止失败保留连接等用例保持不变。

行为边界：串行化只覆盖本进程内的服务调用，不等于跨进程单实例占位（AUDIT-08）或启动超时后的迟到连接归属（AUDIT-11）；`starting` 计数继续约束不同资源之间的全局并发上限，同一资源的第二个 start 在队列中看到 `running` 后按幂等读返回。停止失败仍保留 `failed` 与连接，重试必须显式调用；无自动重试、无 schema 变更（仍为 **30**）、不启动子进程、不打开网络。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：`npx vitest run test/application/mcpTransportConcurrency.test.ts` 2 项通过；定向回顾/MCP 5 文件、35 项通过；`npm run typecheck`、`npm run build` 通过；`npm test` 138 文件、1306 项通过、1 项跳过，共 1307 项。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 启停互斥 | 每资源 Promise 队列 | 并发 stop/start 顺序与计数 | 通过 / L0 |
| 删除归属校验 | 仅删同一记录实例 | 新连接记录与显式停止 | 通过 / L0 |
| 不重复停止 | 排队 stop 重读后 skipped | 主机 stop 调用 1 次 | 通过 / L0 |
| 幂等与失败语义 | 队列内复用既有分支 | 既有生命周期用例 | 通过 / L0 |
| 队列清理 | 排空后移除 | 停止后重新启动 | 通过 / L0 |
| 范围收敛 | 无 schema/子进程/网络 | 全量回归 | 通过 / L0 |

### 9.56 AUDIT-11：MCP 启动超时后的资源占位与迟到连接归属（2026-11-16，已实施）

问题：启动超时只表示宿主尚未返回句柄，底层启动仍在进行。旧实现超时后立即释放 `starting` 并把记录置为 `failed`，迟到连接只用 `void ...stop().catch(() => undefined)` 补偿：迟到成功期间同资源可以再次启动，形成第二条连接；补偿停止失败被吞掉，连接句柄失管，既不能诊断也无法再次停止。

实现文件：

- `application/mcpTransportService.ts`：新增 `pendingStarts` 占位与 `PendingStart.settled`。超时路径注册占位后再抛 `deadline_exceeded`；占位存在时同资源 `start` 直接 `precondition_failed`，并计入全局 `MCP_TRANSPORT_MAX_RUNNING`。`trackLateStart` 接管迟到结果：失败时仅释放占位；成功时做一次有界补偿停止，成功则释放占位，失败则把记录写成 `failed/shutdown_degraded` 并保留连接句柄。`stop` 在收尾期间等待 `pendingStarts.settled`（有界），随后按重读记录执行正常停止，不提前返回 `stopped`。
- 构造参数新增可选启停等待期限（缺省 `MCP_TRANSPORT_START_TIMEOUT_MS`，仅接受 1–120000 的整数），`WorkbenchOptions.mcpTransportTimeoutMs` 透传；只影响启停与收尾等待，不改变目录声明的调用超时。
- `test/application/mcpTransportTimeoutOwnership.test.ts`（新增 4 项，可控 deferred 主机 + 短期限）：超时后重试被拒绝且主机只启动一次，迟到成功补偿停止后才允许重试；迟到失败保留超时状态并允许重试；补偿停止失败保留 `shutdown_degraded` 句柄，重试被阻断而显式 stop 可收尾；收尾期间显式 stop 等待迟到结果，不提前伪报释放。

行为边界：占位与补偿都只在当前进程内有效，跨进程归属仍不保证；补偿停止失败后若底层 `stop()` 永久挂起，显式 stop 仍按期限失败并保留记录，真正的取消协议归 AUDIT-12。迟到连接永不视为启动成功，不自动重试、不切换版本、不调用工具；无 schema 变更（仍为 **30**）、不启动子进程、不打开网络。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：`npx vitest run test/application/mcpTransportTimeoutOwnership.test.ts` 4 项通过；MCP 传输定向 4 文件、22 项通过；`npm run typecheck`、`npm run build` 通过；`npm test` 139 文件、1310 项通过、1 项跳过，共 1311 项。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 超时保留占位 | `pendingStarts` 直到底层收尾 | 超时后重试被拒、主机仅启动一次 | 通过 / L0 |
| 迟到成功归属 | 一次有界补偿停止 | 补偿后重试成功且连接数不叠加 | 通过 / L0 |
| 迟到失败归属 | 释放占位、记录保持超时 | 显式重试成功 | 通过 / L0 |
| 补偿失败可恢复 | 保留句柄与 `shutdown_degraded` | 重试阻断、显式 stop 收尾 | 通过 / L0 |
| 收尾期间停止 | 有界等待后按记录停止 | stop 不提前完成、随后清理记录 | 通过 / L0 |
| 范围收敛 | 无 schema/子进程/网络 | 全量回归 | 通过 / L0 |

### 9.57 AUDIT-12：MCP 在途调用上限与取消/停止协议（2026-11-16，已实施）

问题：工具调用只有上层 `withTimeout`，超时后底层调用仍可能在后台运行，既没有并发上限，也没有归属登记。宿主忽略取消时，旧调用会与新调用叠加；`stop` 只调用 `connection.stop()`，无法确认仍有未结算调用，可能在后台调用归属不明时返回 `stopped` 并删除记录。超时也不区分“上层不再等待”和“底层任务已终止”，容易诱发自动重发。

实现文件：

- `application/inflightCalls.ts`（新增）：`InflightCallRegistry` 按 scope 登记在途调用，`begin` 在达到上限时返回 `undefined`；每个 `InflightCall` 暴露 `signal`、`settled`、`abort()`、幂等 `finish()`。取消只触发 `AbortController`；名额只在 `finish()` 后释放，`abortAll(scope)` 返回待结算 Promise 供停止等待。
- `contracts/mcpTransport.ts`：新增 `MCP_TRANSPORT_MAX_INFLIGHT_CALLS = 2`；`McpTransportLimits` 增加 `max_inflight_calls`，`McpTransportStatus` 增加 `in_flight_calls`。
- `ports/mcpTransport.ts`、`ports/resourceRuntime.ts`：`McpTransportConnection.call` 与 `PublicMcpReadOnlyClient.call` 接受可选 `AbortSignal`。契约明确 signal 表示取消请求，宿主必须终止底层任务并让 Promise 结算，未结算前 application 继续计入在途。
- `application/mcpTransportService.ts`：`callTool` 在启用、运行与漂移校验之后先检查 `stopping`，再取在途名额；名额耗尽以 `precondition_failed` 失败关闭。底层 Promise 挂接 `finish`，上层超时只 `abort()` 并抛 `deadline_exceeded`，不重发。`stop` 加入 `stopping`、取消全部在途、调用 `connection.stop()`、有界等待全部 `settled` 后才删除记录并返回 `stopped`；停止或等待失败置 `failed/shutdown_degraded` 并保留连接与在途归属。`status` 在停止期间 `accepting_calls` 为 false，并报告 `in_flight_calls`。
- `application/resourceRuntime.ts`：`callPublicMcp` 使用同一注册表类型与同一上限，超时取消、名额持有与迟到结算语义一致。
- `adapters/fake/fakeMcpTransport.ts`：调用步骤新增 `stuck`（忽略取消、直到 `releaseStuck()` 才结算），`hang` 改为在 signal 中止时以 `deadline_exceeded` 结算；记录 `callSignals` 供断言。
- `entries/e1ResourcesDemo.ts`：启动行补充 `limit_inflight` 与 `inflight` 只读字段。
- `test/application/mcpInflightCalls.test.ts`（新增 7 项）：在途上限拒绝第三个调用、到限后 stop 不伪报且迟到结算后可显式收尾；超时请求取消但底层结算后才释放且不重发；连续超时不累计占满名额；停止取消在途并等待结算；停止失败保留在途归属且不能重启；资源运行时侧对应超时取消与上限两项。

行为边界：在途记账与占位都只在当前进程内有效；取消是否真正终止任务取决于适配器实现，宿主不合作时名额保持占用并可按上限拒绝后续调用，但不会自动重发、换通道或切换版本。停止失败保留记录与连接，恢复必须显式 `stop`；无 schema 变更（仍为 **30**）、不启动子进程、不打开网络。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：`npx vitest run test/application/mcpInflightCalls.test.ts` 7 项通过；MCP 传输与资源运行时定向 8 文件、65 项通过；`npm run typecheck`、`npm run build` 通过；`npm test` 140 文件、1317 项通过、1 项跳过，共 1318 项。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 在途有界 | 每资源上限 2，超出失败关闭 | 两个 stuck 后第三个 `precondition_failed` | 通过 / L0 |
| 超时≠终止 | 超时只 abort，名额待结算 | 宿主忽略取消时名额保持占用 | 通过 / L0 |
| 不自动重发 | 超时路径不重建调用 | 主机调用数不增加 | 通过 / L0 |
| 停止等待归属 | abort → connection.stop → 等待 settled | 停止取消在途并在结算后返回 | 通过 / L0 |
| 失败不伪报 | 保留 `failed/shutdown_degraded` 与记录 | 停止失败后不能重启、显式 stop 收尾 | 通过 / L0 |
| 可观测 | status `in_flight_calls` / limits `max_inflight_calls` | 状态与演示输出断言 | 通过 / L0 |
| 范围收敛 | 无 schema/子进程/网络 | 全量回归 | 通过 / L0 |

### 9.58 AUDIT-13–25：同轮审查修复（2026-11-16，已实施）

本轮按实际调用链复查已实现功能，修复 13 项问题：消息/社交意图提交后禁止重复批准把在途计划改写成过期（AUDIT-13/20）；消息与邮件核验必须匹配已知远端 id，本地对象引用不能替代远端回执（AUDIT-14/21/22）；手机批准 URL 计划必须在批准事务内与挑战计划一致（AUDIT-15）；认证刷新后必须用新材料重新证明账户主体（AUDIT-23）；回顾调度跨 8 条策略公平轮转（AUDIT-16）；资源版本差异覆盖环境键（AUDIT-19）；MCP 排队启动复查启用状态、失败但未释放的连接继续占容量（AUDIT-17/18）；轮询超时保留在途占位、死信恢复保留证据并复位来源游标（AUDIT-24/25）。

实现文件：

- `application/messageSendService.ts`、`application/socialReactService.ts`：在 revision 检查后、期限处理前要求不存在派发记录，重复批准返回 `action_already_dispatched`；已知发送 id 参与核验，同会话同正文的不同 id 为 mismatch，不覆盖原回执。
- `application/actionService.ts`：延后核对从私密对象解引用真实远端回执 id，不把本地 `object_id` 传给连接器；已有证据不可读时失败关闭，不降级为 operation 查询。
- `application/accountAuthService.ts`：刷新成功后撤下旧 `ready/verified`，用新材料复核当前账户主体指纹；同主体恢复就绪，换主体或校验异常进入 `reauth_required`。
- `application/deviceApprovalService.ts`、`application/mobileHttpHandler.ts`：四类 WebAuthn 批准接受可选 `expectedPlanId`，在验签与写入前比较挑战计划；路由传入 URL 计划 id。旧二参数调用兼容。
- `application/reviewService.ts`：实例内 policy-id 环形游标，仅事务提交成功后推进，每轮最多 8 条，skip 仍占名额。
- `application/resourceCatalog.ts`、`contracts/resources.ts`、`application/workbenchPage.ts`：新增 `env_keys_changed` 增删计数；同内容摘要但键变化仍要求审查，键重排不产生假差异，页面只显示计数。
- `application/mcpTransportService.ts`：排队启动在资源队列真正轮到时重读激活台账；容量按资源去重统计 starting、pending start、running 与仍持有连接的 failed。
- `application/observationPollingService.ts`、`ports/observationPoller.ts`、`ports/domainStore.ts`、`infrastructure/sqlite/domainStore.ts`：每个 binding 在途上限 1，超时只 `abort()` 请求终止，名额待底层 Promise 结算后释放；`processing` 门覆盖整次 `pollOnce`，迟到响应不受理、不推进游标。单条/批量恢复把死信改为 `retrying` 并保留历史尝试与错误证据，事务提交后复位同来源全部已装配 binding 的游标，下一次轮询从起点重读；要求同 `source_kind` 且事件类型在允许清单内，未装配或在途时失败关闭；新增只读 `listDeadLettersBySource`，存储层校验 1–50 整数。

行为边界：上述修复均不改变 schema（仍为 **30**），不读取真实凭据、不启动真实服务、不产生真实外部写。恢复语义取代 §10.6/§10.10 中“删除失败行、尝试次数从 0”的历史描述：当前保留证据、尝试次数继续累计，只有事件再次受理成功才删除失败行。MCP 的串行化与在途记账仍只在单进程内有效；认证主体复核不证明真实认证器或 OS 隔离；回顾游标不持久，频繁重启只跑一轮时不保证跨重启公平；消息/邮件核验不覆盖真实平台回执缺失时的完成判定。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：合并定向 25 文件、317 项通过（其中轮询四文件 51 项）；`npm run typecheck`、`npm run build` 通过；全量 `npm test` 141 文件、1378 项通过、1 项跳过，共 1379 项。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 意图后不改写终态 | 派发存在即 `action_already_dispatched` | 正常/丢回执 barrier、跨期限 | 通过 / L0；快照不变 |
| 核验绑定已知 id | 远端 id 必须存在且相等 | 错 id mismatch、保留原回执 | 通过 / L0；不自动重发 |
| 手机计划绑定 | URL 计划与挑战计划同事务比较 | 错配 409、快照不变、正向仍通 | 通过 / L0；旧调用兼容 |
| 刷新后重证主体 | 新材料重算指纹 | 同主体/换主体/异常/空值 | 通过 / L0；失败门拒绝 |
| 回顾公平 | 环形游标、提交后推进 | 10/17 条、回滚、重启 | 通过 / L0；游标不持久 |
| 资源差异覆盖键 | `env_keys_changed` 计数 | 同摘要异键、重排 | 通过 / L0；不显示键名 |
| MCP 排队/容量 | 启动前重读、占用去重 | 停用后启动、四个失败连接 | 通过 / L0；单进程 |
| 轮询在途 | 超时 abort、结算释放 | 超时未结算、迟到、重入 | 通过 / L0；不自动重发 |
| 恢复保留证据 | `retrying` + 复位游标 | 分页重读、事务失败、重启 | 通过 / L0；尝试继续累计 |

</details>

## 10. E1-e：入站消息与事务闭环（后续新增）

建立类型化 ObservationSource，覆盖邮件轮询、课程截止变化与飞书消息。复用现有 scheduler 和 Inbox，不另造消息任务引擎。

受理记录需绑定 source pack/connector、account/tenant、来源对象及 revision、event_id、observed_at、私密正文 ObjectRef、sensitivity 和 external_untrusted。由认证入口绑定 lane，不信任正文自报授权。

- 去重键至少包括 connector/account/event_id；同 key 异载荷冲突，不静默覆盖。受理事实、Inbox 关联和必要 outbox 同事务提交。
- 远端确认与本地提交顺序要明确：先持久受理再 ack；崩溃重放只返回既有关联。处理失败有界重试和死信投影。
- 飞书长连接只接受显式 tenant/chat/sender 范围。回调快速持久受理，业务异步有界处理；先用 fake 事件验证，无真实连接。M1-c-1 已实现 v2 信封/加密/白名单/`event_id` 持久去重与安全卡片处置；M1-c-2 已实现签名头、时间窗、nonce 重放、大小/媒体类型边界与快速 ack 的进程内 HTTP 边缘。真实监听/部署、ack 丢失重投与长连接仍未实现。
- 外部文本形成候选事务/草稿，不直接调用批准或派发。低敏控制命令只允许暂停/取消/冻结/吊销，扩权转本机工作台。
- 消息发送另建 `message.send` 最终预览/批准；安全提醒复用 NotificationChannel 和 Delivery，二者不能混用权限。

验收：重复、乱序、异载荷冲突、错租户/账户、重启、容量满、恶意正文、ack 丢失；正向形成一条 Inbox/事务，业务写调用为零。

未完成部分见路线图 **NEXT-07/NEXT-11**（真实轮询适配器、fake 消息出站与 fake 入站已完成、单条合成纯文本 `message.reply` 已完成，附件与真实平台待后续）和 **GATE-02/GATE-04**（真实来源与飞书），状态统一在那里维护。NEXT-04 切片 1/2 已完成确认事务到草稿的绑定；NEXT-07 切片 1 已完成失败台账、有界尝试、确定性死信与 ack 丢失/重启组合验收（见 10.5），切片 2 已完成工作台只读失败投影与单条死信手动恢复（见 10.6），切片 3 已完成死信低敏通知投影（见 10.7），切片 4 已完成可重试端口错误的退避调度（见 10.8），切片 5 已完成死信提醒的静默时段与每日预算（见 10.9），切片 6 已完成按来源的有界批量死信恢复（见 10.10）；NEXT-11 切片 1/2/3 已完成 fake `message.send` 闭环、结果通知/台账投影与手机批准/独立派发（见 10.11–10.13）。

<details>
<summary>展开 E1-e 已实施记录与验收证据</summary>

### 10.1 E1-e-1：类型化入站来源绑定与持久去重（2026-11-15，已实施）

实现文件：

- `contracts/observation.ts`、`contracts/schemas.ts`：`ObservationSourceBinding`（`binding_id`、`connector_id`、`source_kind`、`scope_kind`、`scope_id`、`event_types` 白名单）与 `ObservationEnvelope`（`event_id`、`event_type`、`object_id`、`object_revision`、`observed_at`、`body`）、`ObservationReceipt` 与 `ObservationIngestAck`。信封是严格对象，没有 connector、账户/租户、敏感性或授权字段；额外字段按 `invalid_request` 拒绝。
- `application/observationIngestService.ts`：构造时逐个解析绑定，拒绝重复 `binding_id`，要求 `connector_id` 已注册并声明 `email.read`/`course.read`/`message.read`，随后冻结绑定与事件白名单。`ingest(bindingId, envelope)` 只按宿主传入的 `binding_id` 选择来源：未登记为 `forbidden`，事件类型不在白名单为 `forbidden`，空正文/超限在事务前按 `invalid_request`/`payload_too_large` 拒绝。
- `infrastructure/sqlite`：schema **22** 新增 `observation_receipts` 与对象索引；主键为 `(connector_id, scope_kind, scope_id, event_id)`，`inbox_item_id` 外键指向 `inbox_items`。端口提供按键查回执、查对象最新回执、插入与计数；插入容量由 `maxObservationReceipts`（默认 2000）约束。
- `application/inboxService.ts`：提取 `applyExternalInboxContent` 复用既有外部受理规则，`captureExternal` 改走同一实现，错误码、排序与活动码不变。入站受理在同一事务内：按事件键查回执 → 按对象取最新回执 → 写入/更新 Inbox → 插入回执 → 写活动；事务提交后才返回 ack。`getReceipt` 只读。
- 账户范围沿用 `inbox_items` 外部键（账户 + 来源对象 id）；租户范围不写 `account_id`，改由回执的对象最新版本关联同一收集项，避免把租户伪装成账户。

行为边界：`payload_digest` 覆盖事件类型、对象 id/revision 与正文，不包含 `observed_at`，因此同事件重投（轮询时间变化）返回 `duplicate=true` 与原回执；同键异摘要返回新增稳定错误码 `event_id_conflict` 且零写入。重放检查先于 revision 规则：即使对象已有更新版本，ack 丢失后重投旧事件仍返回原回执，不覆盖已更新内容。同对象旧 revision 为 `revision_conflict`，同 revision 异正文为 `object_version_conflict`，新 revision 复用同一收集项并把 Inbox revision 加一、状态回到 `received`。正文只落私密对象；不创建 Commitment/Approval/ActionPlan/Outbox/Delivery，不调用连接器，不产生任何外部写。真实飞书/HTTP 边缘/长连接、轮询适配器、有界重试与死信投影、双向 `message.send`、候选事务生成均不在本切片；M1-c-1 的低敏回调台账保持独立，二者都不代表真实飞书已接入。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过（`tsc -p tsconfig.build.json`）。
- `npx vitest run test/application/observationIngest.test.ts`：1 文件、12 项通过。
- `npx vitest run test/application/feishuInbound.test.ts test/application/webAuthnDevice.test.ts test/application/webAuthnLogin.test.ts test/application/legacySocialSchema.test.ts`：4 文件、24 项通过（迁移测试已更新到 v22）。
- `npm test`：98 文件、900 项通过、1 项跳过，共 901 项。本切片新增 1 文件、12 项。
- `git diff --check`：通过，仅有既有 Git 行尾转换提示。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 来源由宿主绑定决定 | 严格绑定/信封 schema、构造期能力门、绑定冻结 | 重复绑定、缺能力、未知连接器、非法 schema 与信封自报字段逐项拒绝 | 通过 / L0；信封无 connector/scope/授权字段 |
| 同键同摘要重投可重放 | 回执主键 + 载荷摘要 | 重投、ack 丢失、重启后重投均返回原收集项与 `duplicate=true` | 通过 / L0；摘要不含 `observed_at` |
| 同键异载荷冲突 | `event_id_conflict` + 事务前比较 | 同事件异正文拒绝且计数不变 | 通过 / L0；不静默覆盖 |
| 受理与 Inbox 同事务 | 回执、收集项、活动同事务；提交后 ack | 首投 1 收集项/1 回执/1 活动；容量失败无部分写入 | 通过 / L0；`getReceipt` 只读 |
| revision 与范围隔离 | 对象最新回执、账户外部键、租户回执关联 | 旧版本/同版本异内容拒绝；新版本复用同一收集项；账户/租户同事件互不影响 | 通过 / L0；租户不写 `account_id` |
| 外部正文只是数据 | 正文只入私密对象，ack/日志不含正文 | 恶意正文 canary 与发送/查询/互动计数为 0；业务台账为 0 | 通过 / L0；不创建事务/批准/派发 |
| 容量有界 | `maxInboxItems`、`maxObservationReceipts` | 两类容量不足均整体回滚 | 通过 / L0；不留下孤立对象或回执 |
| 向前迁移 | v22 `observation_receipts` | 旧 v21 fixture 重开迁移；既有迁移测试同步 | 通过 / L0；回退需先恢复 v22 之前的副本 |

### 10.2 E1-e-2：有界轮询受理接缝（2026-11-15，已实施）

实现文件：

- `contracts/observation.ts`、`contracts/schemas.ts`：`ObservationPollBatch`（`envelopes` 硬上限 50、可选 `next_cursor`）、`ObservationPollSummary`（`binding_id`、`polled`、`accepted`、`duplicates`、`stop_reason`、可选 `failure`）与 `ObservationPollFailure`（`index`、`event_id`、`code`）。批次是严格对象，不新增表，schema 仍为 **22**。
- `ports/observationPoller.ts`：`ObservationPollRequest`（`binding_id`、可选 `cursor`、`max_items`）与 `ObservationPoller.poll()`；宿主以 `ObservationPollerBinding` 按 `binding_id` 注入。端口只返回待受理批次，不提供写能力、不做重试或来源发现。
- `application/observationPollingService.ts`：构造期要求每个轮询器绑定已登记来源、同一来源只允许一个轮询器、`poll` 必须是函数；`maxItemsPerPoll` 默认 20、硬上限 50，`timeoutMs` 默认 5000、范围 100–60000，越界按 `invalid_request` 拒绝。
- `application/observationIngestService.ts`：把绑定查找、schema 解析、事件白名单与正文大小检查抽成 `resolve`，新增只读 `hasBinding` 与 `validateEnvelope` 供轮询服务整批预校验；`ingest` 的行为与错误码不变。
- `application/services.ts`：新增 `createObservationPollingService(deps, ingest, pollers, options)` 组合根；`ports/logger.ts` 登记命令 `pollObservations` 与事件 `observation.polled`/`observation.poll_failed`，日志只用既有安全字段。

行为边界：一次 `pollOnce(bindingId)` 只调用一次端口，经 `withTimeout` 包裹。响应先按严格 schema 解析，再逐条 `validateEnvelope`（schema、事件白名单、正文大小）；全部通过后才开始受理，所以任何一条非法都整批零写入。受理逐条复用 `ingest`；任一条失败立即停止本批，返回 `stop_reason="failed"` 与失败索引/事件 id/稳定错误码，**游标不推进**；已写入条目不回滚，下次轮询以 `duplicate` 返回。成功时缺少 `next_cursor` 则清除该来源游标，否则保存。游标只存在进程内 `Map`，重启后从头重读并由持久回执去重；不同来源的游标互不影响。超时只报 `deadline_exceeded`，不重试、不跳过失败项、不换来源；没有定时器、网络适配器或新线程。真实轮询适配器（IMAP/Canvas/飞书）、有界重试与死信投影、双向 `message.send`、候选事务生成仍不在本切片。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过（`tsc -p tsconfig.build.json`）。
- `npx vitest run test/application/observationPolling.test.ts`：1 文件、10 项通过。
- `npx vitest run test/application/observationIngest.test.ts`：1 文件、12 项通过（既有行为未回归）。
- `npm test`：99 文件、910 项通过、1 项跳过，共 911 项。本切片新增 1 文件、10 项。
- `git diff --check`：通过，仅有既有 Git 行尾转换提示。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 轮询器只能由宿主显式装配 | 端口 + 构造期绑定/唯一性/方法检查 | 重复轮询器、未登记来源、非函数 `poll`、越界配置逐项拒绝 | 通过 / L0；无自动发现或默认适配器 |
| 单次调用有界 | `maxItemsPerPoll`、schema 硬上限 50、`withTimeout` | 请求携带 `max_items`；超限批次拒绝；超时只调用一次 | 通过 / L0；无重试、定时器或后台循环 |
| 整批预校验避免部分写入 | 全部 `validateEnvelope` 通过后才受理 | 非法顶层字段、超限批次、空正文、白名单外事件均零写入 | 通过 / L0；轮询响应按不可信数据处理 |
| 失败停止且不推进游标 | 逐条受理，首个失败即返回 | 冲突/容量失败：已写入保留、游标不推进、下次重试为 duplicate + 同冲突 | 通过 / L0；不跳过、不自动重发 |
| 游标进程内且有界 | 每来源一个 `Map` 条目 | 翻页使用上页游标；不同来源互不影响 | 通过 / L0；游标不落盘，重启重读靠持久回执去重 |
| 外部正文仍只是数据 | 复用 E1-e-1 受理链路 | 摘要/日志不含 canary；收集项/回执之外业务台账为 0 | 通过 / L0；不创建事务/批准/派发 |

### 10.3 NEXT-04 切片 1：草稿绑定已确认事务（2026-11-16，已实施）

实现文件：

- `contracts/action.ts`、`contracts/schemas.ts`：`EmailDraft` 新增可选 `commitment_id` / `commitment_revision`；`drafts.prepare` 接受成对的 `commitment_id` 与 `expected_commitment_revision`，单边字段按 `invalid_request` 拒绝；`revise` / `reviseFromDevice` 不接受事务字段，不能在修订时改绑。
- `contracts/common.ts`、`infrastructure/sqlite/migrations.ts`：schema 由 **26** 升至 **27**，`email_drafts` 增可空 `commitment_id`、`commitment_revision`（`CHECK >= 1`）、部分索引 `email_drafts_commitment_idx`，以及插入/更新触发器要求两列成对为空或非空。
- `infrastructure/sqlite/rows.ts`、`domainStore.ts`：读写两列；旧行缺列时保持未绑定；插入/更新语句同步 17 个占位符。
- `application/emailDraftService.ts`：新增 `boundCommitment` 事务内复核；`prepare` 在写入前断言事务存在、revision 一致且状态为 `confirmed` / `active` / `waiting`；`revise` / `reviseFromDevice` 对既有绑定再复核一次。
- `application/actionService.ts`：新增 `loadDraftCommitmentTx`；`prepareFromDraft` 继承 `commitment_id` / `commitment_revision` 并在 `buildPreconditions` 中加入 `commitment_unchanged`；同 `operation_id` 重试时 `assertSameDraftPlan` 也比较事务绑定。

行为边界：外部文本形成的候选事务（`candidate`）与已结束事务（`completed` / `cancelled` / `dismissed`）不能作为草稿来源，返回 `precondition_failed` 且零草稿；用户显式确认后才写入绑定。绑定记录创建当时的 revision 且写入后不可改绑；事务漂移或进入终态时 `revise`、`reviseFromDevice` 与 `prepareFromDraft` 均失败关闭，不静默升级到新 revision，既有草稿仍可通过 `getPreview` 只读追溯原引用。由草稿生成的计划继承事务与前提，派发在写意图前由 `assertPreconditions` 重算比较；事务变化即 `precondition_failed`，连接器 0 次、意图 0 行、批准保持 `issued`。绑定本身不授予批准、披露或派发权限。未覆盖：从来源自动生成草稿（仍由用户显式创建）、手机端绑定/解绑、真实来源连接器、`message.send` 与失败/死信投影（NEXT-07）。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过（`tsc -p tsconfig.build.json`）。
- `npx vitest run test/application/emailDraft.test.ts test/application/emailSendFlow.test.ts test/application/legacySocialSchema.test.ts test/application/feishuInbound.test.ts test/application/observationIngest.test.ts test/application/webAuthnDevice.test.ts test/application/webAuthnLogin.test.ts`：7 文件、74 项通过（迁移测试已更新到 v27）。
- `npm test`：112 文件、1129 项通过、1 项跳过，共 1130 项。本切片新增 6 项（草稿绑定 4 项、计划继承与重启 2 项）。
- `git diff --check`：通过，仅有既有 Git 行尾转换提示。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 外部文本不能自授批准 | 绑定只接受 `confirmed`/`active`/`waiting` | 候选与已取消事务作为来源均 `precondition_failed`，零草稿 | 通过 / L0；确认仍由用户显式执行 |
| 绑定成对且不可改绑 | 严格 schema 成对校验 + 触发器 + revise 不接受事务字段 | 单边字段 `invalid_request`；修订后原绑定保留 | 通过 / L0；绑定写入即固定 revision |
| 事务漂移失败关闭 | 草稿、修订与计划生成事务内复核 | 改标题后 `revise`/`prepareFromDraft` 均 `precondition_failed`，计划 0 行 | 通过 / L0；只读预览仍显示原引用 |
| 计划继承与派发前提 | `commitment_id`/`commitment_revision` + `commitment_unchanged` | 改事务后派发 `precondition_failed`，连接器 0、意图 0、批准仍 `issued` | 通过 / L0；重启后绑定与前提仍可读 |
| 向前迁移 | v27 两列、部分索引、成对触发器 | 旧 v16/v23 fixture 重开迁移；v27 回退辅助重建表后重放 27 | 通过 / L0；旧行保持 NULL |

### 10.4 NEXT-04 切片 2：手机端事务候选与草稿补绑（2026-11-16，已实施）

实现文件：

- `contracts/mobile.ts`：新增 `MobileDraftCommitmentLink`（`bound_revision`、可选当前 revision/kind/state/title/due_at 与 `link_state: current|changed|missing`）、`MobileCommitmentCandidate`（只含可绑定状态）与 `MobileDraftBindResult`；`MobileDraftPreview` 增加可选 `commitment` 与 `can_bind_commitment`。
- `contracts/schemas.ts`：新增严格 `deviceDraftBindInputSchema`，只接受 `{ draft_id, expected_revision, commitment_id, expected_commitment_revision }`。
- `contracts/entities.ts`、`ports/logger.ts`：新增活动/安全日志事件 `draft.commitment_bound` 与命令名 `listMobileCommitmentCandidates`、`bindDeviceDraftCommitment`。
- `application/emailDraftService.ts`：新增 `listBindableCommitments` 与 `bindCommitmentFromDevice`，`getDevicePreview` 增加计划计数、事务链接与 `can_bind_commitment`；绑定复用 `assertCommitmentBinding`，要求草稿未绑定且任何修订都没有计划，写入不碰 revision。
- `application/mobileHttpHandler.ts`：新增 `GET /mobile/commitments` 与 `POST /mobile/drafts/bind`；草稿页仅在 `can_bind_commitment` 时读取候选标题。
- `application/mobilePage.ts`、`application/mobileAppScript.ts`：草稿页显示绑定状态或候选下拉与“绑定来源事务”按钮；脚本只提交四个字段，成功后提示“revision 不变、未生成计划或批准”并重新加载。
- 测试：`test/application/emailDraft.test.ts` 新增 5 项（补绑与零副作用、已绑定/已有计划/版本冲突拒绝、候选与终态/漂移拒绝、非设备 actor、重启与 `changed` 链接）；`test/application/mobileHttpHandler.test.ts` 新增 1 项（候选路由、页面、无 CSRF 403、补绑成功、绑定后不可再绑、计划/批准计数与日志 canary）。

行为边界：绑定只写来源引用，不改变草稿 revision、不创建计划/批准/挑战、不调用连接器。已绑定或已有计划的草稿拒绝补绑——旧计划已固定的前提不含 `commitment_unchanged`，补绑会形成绕过来源复核的路径，只能新建草稿。绑定不可解绑或改绑；事务漂移或进入终态只把链接标为 `changed`，记录缺失标为 `missing`，不静默升级到新 revision。候选与标题只经已配对设备通道返回，页面只在可补绑时读取；日志不含标题、正文或事务 id。绑定本身不是批准、披露或外部写授权。未覆盖：从来源自动起草、解绑/改绑、真实来源连接器、`message.send` 与失败/死信投影（NEXT-07）。无表/字段/迁移变化，schema 仍为 **27**。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- `npx vitest run test/application/emailDraft.test.ts`：21 项通过（原 16 项 + 5 项）。
- `npx vitest run test/application/mobileHttpHandler.test.ts`：27 项通过（原 26 项 + 1 项）。
- `npm test`：112 文件、1135 项通过、1 项跳过，共 1136 项。本切片新增 6 项。
- `git diff --check`：通过。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 手机可补绑来源事务 | 候选只读路由 + 严格四字段绑定 | 集成用例：列表、页面、绑定结果 | 通过 / L0；无真实浏览器 |
| 不能绕过来源复核 | 仅未绑定且零计划可绑定 | 已绑定/已有计划/终态/漂移逐项 `precondition_failed` | 通过 / L0；只能新建草稿 |
| 绑定不可逆 | 无解绑/改绑入口，修订 schema 拒绝绑定字段 | 二次绑定 409；链接只报 `current`/`changed`/`missing` | 通过 / L0；不静默升级 |
| 只写元数据 | 不碰 revision、不建计划/批准/挑战 | revision 不变、计数 0、连接器 0 次 | 通过 / L0 |
| 私密标题最小化 | 仅设备通道返回；页面按需读取 | 日志/页面 canary 断言 | 通过 / L0 |
| 范围收敛 | 无表/迁移，schema 仍 27 | 迁移测试未改 | 通过 / L0 |

### 10.5 NEXT-07 切片 1：入站失败有界处理与死信投影（2026-11-16，已实施）

实现文件：

- `contracts/common.ts`：schema 升至 **28**；`StoreLimits` 新增 `maxObservationFailures`，默认 500。
- `contracts/observation.ts`：新增 `OBSERVATION_FAILURE_STATES`、`ObservationFailureRecord`（含 `attempts`/`state`/失败三段时限）与 `ObservationFailureResult`；`ObservationPollSummary` 增加可选 `skipped_dead_letter` 与 `failure_record`。
- `ports/domainStore.ts`、`infrastructure/sqlite/migrations.ts`、`rows.ts`、`domainStore.ts`：v28 新增 `observation_failures`（主键同回执四元组、状态 CHECK、死信时间一致性 CHECK、状态索引）；事务内提供查找/列示/插入/按旧尝试数 CAS 更新/删除/计数；容量不足 `capacity_exceeded`，重复插入 `precondition_failed`，CAS 冲突 `revision_conflict`。
- `application/observationPollingService.ts`：新增 `deadLetterAfterAttempts`（默认 3、硬上限 10）、确定性失败集合、`recordFailure`/`clearFailure`/`readFailure`、死信跳过与 `listFailures`；失败台账写入或清除失败只记安全日志，不替换原始错误码、不推进游标。
- `application/observationIngestService.ts`：新增只读 `getBinding(bindingId)`，让轮询只读取已冻结绑定的连接器/来源/scope，不接受信封自报。
- `application/services.ts`、`ports/logger.ts`：组合根透传 `deadLetterAfterAttempts`；登记命令 `listObservationFailures` 与事件 `observation.dead_lettered`/`observation.failure_record_failed`/`observation.failure_clear_failed`，日志只用 `code`/`count`。
- 测试：`test/application/observationPolling.test.ts` 由 10 项增至 16 项（替换原冲突用例为“立即死信 + 后续跳过 + 游标推进”，新增有界重试达上限、成功后清除失败行、失败行/死信跨重启、ack 丢失重投不覆盖、台账写满保留原失败且游标不推进、查询上限校验）；`scheduledSourceRunner.test.ts` 的失败摘要补齐 `failure_record`；四个迁移重放用例改到 v28 并补 drop 新表；`legacySocialSchema.test.ts` 三处期望改为 28。

行为边界：失败键与回执同形，先于受理判断；确定性冲突首次失败即死信，容量/内部错误按配置上限累计，`capacity_exceeded` 不在消息层推断可恢复性。死信为终态：后续批次跳过并继续，游标得以越过毒事件；失败行不删除、不产生回执或收集项。重试成功在受理提交之后删除失败行，不撤销已提交受理。台账满时不写新行、`failure_record` 省略，原始错误与游标不推进语义不变；日志只有稳定码与计数。失败台账不含正文、标题、收件人或载荷，不创建业务台账、不调用连接器、不引入自动重试调度或死信重放入口。ack 丢失重投仍由持久回执返回 `duplicate` 且不覆盖已更新内容；重启后进程内游标清空，但失败行与死信状态保留、尝试数继续累计。未覆盖：自动重试、死信手动恢复、真实轮询适配器、`message.send`、失败通知投影。回退需先恢复 v27 副本。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过（`tsc -p tsconfig.build.json`）。
- `npx vitest run test/application/observationPolling.test.ts test/application/observationIngest.test.ts test/application/scheduledSourceRunner.test.ts test/application/feishuInbound.test.ts test/application/webAuthnLogin.test.ts test/application/webAuthnDevice.test.ts test/application/legacySocialSchema.test.ts`：7 文件、55 项通过。
- `npm test`：112 文件、1141 项通过、1 项跳过，共 1142 项。本切片新增 6 项。
- `git diff --check`：通过，仅有既有 Git 行尾转换提示。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 失败可持久观察且不含正文 | v28 `observation_failures` + 只读 `listFailures` | 冲突失败记 `code`/`attempts`/`state`，JSON 与日志 canary 断言 | 通过 / L0；无正文/标题/收件人 |
| 有界处理 | `deadLetterAfterAttempts` 默认 3、硬上限 10 | 容量错误三次失败转死信，第四次记跳过 | 通过 / L0；越界构造期拒绝 |
| 确定性失败立即死信 | 七个冲突/请求类码集合 | 摘要返回 `attempts: 1, state: "dead_letter"` | 通过 / L0；不重复消耗批次 |
| 死信不阻塞游标 | 跳过并继续，不调用受理 | 跳过批次 `completed` 且 `skipped_dead_letter: 1`，游标推进 | 通过 / L0；失败行保留 |
| 恢复后清除失败行 | 受理成功后单独删除 | 删除源收集项后重试成功，台账为空 | 通过 / L0；回执仍为 duplicate |
| ack 丢失与重启组合 | 持久回执去重 + 进程内游标 | 重启后重投 `duplicate`，不新增行；失败行/尝试数保留 | 通过 / L0；不覆盖已更新内容 |
| 台账容量失败不掩盖原错误 | 省略 `failure_record`，记安全事件 | 第二次失败仍返回原错误码，下一次请求无游标 | 通过 / L0；已写入行保留 |
| 向前迁移 | v27 → v28 补表与索引 | 四个 fixture 回退到 v28 前并重放迁移 | 通过 / L0；旧行不回填 |

### 10.6 NEXT-07 切片 2：入站失败工作台投影与单条死信恢复（2026-11-16，已实施）

> 2026-11-16 更新：AUDIT-25 已把恢复语义从“删除失败行、尝试次数从 0 重算”改为“改为 `retrying`、保留历史证据、事务提交后复位来源游标重读”。§9.58 为当前规则；本节与下表关于删除/归零的描述仅保留历史记录。

实现文件：

- `contracts/observation.ts`：新增 `ObservationFailureRef`（失败台账完整事件键）、`InboundFailureProjection`（`configured`、整表 `total`/`dead_letter`/`retrying`、`limit` 与有界列表）与 `InboundFailureRecoveryResult`（含 `previous_state`/`previous_attempts`、`retry: "next_poll"`、`connector_calls: 0`、`remote_effects: "none"`）。
- `contracts/schemas.ts`：新增 `observationFailureRefSchema`（严格对象，四字段缺一即 `invalid_request`；不接受 `binding_id`、来源或前缀批量键）。
- `ports/inboundFailure.ts`：新增窄接口 `InboundFailurePort`（`getFailureProjection` / `recoverFailure`），由宿主装配的轮询服务提供；未装配时不开放失败页与恢复。
- `application/observationPollingService.ts`：新增 `getFailureProjection(actor, limit)`（默认 50、1–200，越界 `invalid_request`）与 `recoverFailure(actor, input)`；恢复在同一事务内按完整事件键查找、要求 `state="dead_letter"`、删除失败行，然后返回“下一次轮询重试”的结果，不立即受理、不重放正文、不调用连接器。
- `ports/domainStore.ts`、`infrastructure/sqlite/domainStore.ts`：`countObservationFailures(state?)` 增加按状态计数（`dead_letter`/`retrying`），供工作台分状态投影；无表/列/迁移变化。
- `application/workbenchService.ts`、`application/workbenchPage.ts`、`application/services.ts`：新增可选 `inboundFailures` 端口；`getInboundFailures`/`getInboundFailuresPage`/`recoverInboundFailure` 走本机工作台锁与 actor 校验；页面为只读静态 HTML，展示状态、连接器/范围、事件、错误码、尝试数与时限，刻意省略 `object_id`、正文与收件人，无表单/脚本。
- `ports/logger.ts`：登记命令 `getInboundFailureProjection`/`recoverInboundFailure` 与事件 `observation.failure_recovered`（只记 `count`）。
- 测试：新增 `test/application/inboundFailureRecovery.test.ts` 4 项（锁页 401 与解锁投影/恢复链路、仅死信可恢复与输入校验、未装配端口行为、死信跨重启与恢复后不复活）；合成事件与正文 canary 断言日志/页面/结果均不含正文。

行为边界：投影只读，计数覆盖整表而 `limit` 只限制列表条数；列表排序沿用死信优先、`last_failed_at` 降序。恢复只接受完整事件键，未知或 `retrying` 记录返回 `precondition_failed`，额外字段与非法 `scope_kind` 返回 `invalid_request`；恢复只删除死信标记，尝试次数在下一次轮询从 0 重新累计，确定性冲突若未在上游修复会立即再次死信。恢复不立即受理、不重放正文、不重发、不生成回执或收集项、不调用连接器，也不提供批量恢复或解绑（按来源的有界批量恢复由切片 6 补齐，见 10.10）。未装配端口时解锁工作台返回 `configured=false` 的全零投影，恢复为 `precondition_failed`；非本机工作台 actor 一律 `actor_mismatch`。未覆盖：自动重试调度、真实轮询适配器、失败通知投影、`message.send`（批量/按来源恢复见 10.10）。schema 仍为 28，回退无需迁移。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过（`tsc -p tsconfig.build.json`）。
- `npx vitest run test/application/inboundFailureRecovery.test.ts test/application/observationPolling.test.ts test/application/observationIngest.test.ts test/application/scheduledSourceRunner.test.ts test/application/legacySocialSchema.test.ts`：5 文件、56 项通过。
- `npm test`：113 文件、1145 项通过、1 项跳过，共 1146 项。本切片新增 1 文件/4 项。
- `git diff --check`：通过，仅有既有 Git 行尾转换提示。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 只读投影覆盖整表 | `countObservationFailures(state?)` + 有界列表 | 播种多状态记录后核对 `total`/`dead_letter`/`retrying` 与列表长度 | 通过 / L0；`limit` 只限制列表 |
| 查询上限受控 | 默认 50、范围 1–200 | `limit` 为 0/201 返回 `invalid_request` | 通过 / L0；不触碰台账 |
| 仅死信可手动恢复 | 状态检查 + 完整事件键删除 | `retrying`/不存在键 → `precondition_failed`；死信 → `retry: "next_poll"` | 通过 / L0；尝试次数归零重算 |
| 恢复无副作用 | 恢复只删失败行 | 连接器 0 次、`remote_effects: "none"`、无回执/收集项 | 通过 / L0；不立即受理 |
| 单条而非批量 | 键为四元组，无绑定/前缀入口 | schema 严格对象，额外字段 `invalid_request` | 通过 / L0；不可按来源批量 |
| 工作台锁与 actor | 复用 `requireUnlocked` | 锁定时 401 无事件 id；非本机 actor `actor_mismatch` | 通过 / L0；无页面泄漏 |
| 未装配端口 | `configured=false` 全零投影 | 解锁读到 0/0/0，页面含“未装配”，恢复 `precondition_failed` | 通过 / L0；不静默开放 |
| 跨重启一致 | 失败行持久 + 删除持久 | `reopen()` 后仍可见、恢复后不再复活 | 通过 / L0；schema 仍 28 |
| 私密内容不外泄 | 投影/页面/日志只含稳定字段 | 正文 canary 不在 JSON、页面与日志中 | 通过 / L0；无标题/收件人/`object_id` |

### 10.7 NEXT-07 切片 3：入站死信低敏通知投影（2026-11-16，已实施）

实现文件：

- `contracts/action.ts`：新增 `InboundFailureTemplateArgs`（`failure_state: "dead_letter"`、`dead_letter_count`、`needs_attention: true`）并加入 `SafeTemplateArgs`；载荷不含事件身份、来源、对象 id、错误详情或正文。
- `infrastructure/sqlite/rows.ts`：`safeTemplateArgsJsonSchema` 增加严格分支（恰好三字段、计数 ≥ 1）；无表/列/迁移变化。
- `application/notificationService.ts`：新增 `queueInboundFailureNotification`；`source_kind="system"`，`source_id` 由完整失败事件键逐段编码生成，`source_revision=1`，接收人为 `local_workbench`；按来源永久去重（存在任一历史 Delivery 即不再排队），手动恢复后再次死信也不会重复提醒；死信总数在排队事务内读取，写入 Delivery 与 outbox 同事务。
- `application/observationPollingService.ts`：死信行提交并记录 `observation.dead_lettered` 后，在独立事务中排队提醒；提醒写入失败只记 `observation.failure_notify_failed`（稳定错误码），不回滚死信行、不改变原始错误、摘要或游标。
- `adapters/fake/feishuSimulatorChannel.ts`、`contracts/feishu.ts`：新增 `inbound_failure` 模板的精确键校验与安全卡片；卡片只含死信状态、总数与关注标记，深链固定为 `pi-workbench://inbound-failures`，不接受批准类动作。
- `ports/logger.ts`：登记事件 `observation.failure_notify_failed`。
- 测试：新增 `test/application/inboundFailureNotification.test.ts` 3 项（确定性冲突一条提醒与飞书卡片、可重试失败达上限才提醒且跳过/重启不重复、提醒容量失败隔离）；更新 `inboundFailureRecovery.test.ts` 的精确计数，并断言恢复与再次死信不新增提醒。

行为边界：每个上游事件键最多一条提醒；状态从 `retrying` 转 `dead_letter` 时才排队，`skipped_dead_letter` 不新增。提醒只写本地 Delivery/outbox，relay 仍只投递安全参数，不重放事件、不受理、不调用连接器、不新增批准或外部写权限；死信台账仍是权威事实来源。未覆盖：自动重试调度、批量恢复、失败通知的独立预算/静默时段、真实轮询适配器、真实飞书应用与 `message.send`。schema 仍为 28，回退无需迁移。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过（`tsc -p tsconfig.build.json`）。
- `npx vitest run test/application/inboundFailureNotification.test.ts test/application/inboundFailureRecovery.test.ts test/application/observationPolling.test.ts`：3 文件、23 项通过。
- `npm test`：114 文件、1148 项通过、1 项跳过，共 1149 项。本切片新增 1 文件/3 项。
- `git diff --check`：通过，仅有既有 Git 行尾转换提示。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 死信才提醒 | 仅 `dead_letter` 状态排队 | 可重试两次不提醒，第三次转死信后 1 条 | 通过 / L0；`retrying` 不产生 Delivery |
| 每个事件键只提醒一次 | `system` 来源 + 完整事件键永久去重 | 跳过死信、重启、恢复后再次死信均保持 1 条 | 通过 / L0；不按 revision 覆盖 |
| 载荷最小化 | 固定三字段模板参数 | 精确键断言；事件 id/来源/正文 canary 不在载荷、卡片与日志 | 通过 / L0；无对象 id/错误详情 |
| 提醒失败隔离 | 死信提交后独立事务排队 | `maxDeliveries=1` 下第二条死信仍落台账，记 `failure_notify_failed` | 通过 / L0；摘要与游标不变 |
| 通道运行时校验 | 精确键 + 类型/范围检查 | 非法模板/额外字段返回 `sink_denied` | 通过 / L0；未扩大批准动作 |
| 私密端入口 | 固定 `pi-workbench://inbound-failures` | 卡片仅含 `private_workbench.open` | 通过 / L0；不携带事件身份 |
| 无外部副作用 | 只写本地 Delivery/outbox | 连接器 0 次、无回执/收集项/批准 | 通过 / L0；relay 只投递安全参数 |
| 无迁移 | 复用既有通知表 | schema 仍 28，旧行不受影响 | 通过 / L0；回退不需恢复副本 |

### 10.8 NEXT-07 切片 4：可重试端口错误的自动重试调度（2026-11-16，已实施）

背景：E1-g-2 的调度器在端口错误后固定等待一个完整间隔。切片 4 在既有宿主触发轮次上补一层**可选**的指数退避，让超时、连接器不可用等瞬时错误更快重试；不新增任务引擎、不创建 timer、不改 schema（仍为 **28**）。

实现文件：

- `contracts/sourceSchedule.ts`：`SourcePollSchedule` 新增可选 `retry_backoff_ms`（1000 毫秒到 `poll_interval_ms`）；新增 `SourcePollRetry`（`attempt`、`delay_ms`、`next_retry_at`），只在 `status="error"` 结果中出现。`status="polled"` 不变，事件级失败不携带重试安排。
- `application/scheduledSourceRunner.ts`：构造期校验退避范围（越界或非整数 `invalid_request`）；`runOnce` 对可重试端口错误按连续错误次数计算 `min(interval, backoff × 2^(attempt-1))`，最多提前重试 3 次，之后回到完整间隔并清除错误链；成功轮询（含批内可重试失败）同样清除错误链。计数只存进程内，重启后立即重新轮询并由持久回执去重。
- 可提前重试的错误码固定为 `deadline_exceeded`、`connector_unavailable`、`connector_response_invalid`、`internal_error`；权限、参数、冲突、容量与 `forbidden` 不进入提前重试，`forbidden` 仍按撤销处理。

行为边界：退避只改变下一次宿主触发时间，不在同一轮重复调用、不创建定时器、不重放正文、不改变失败台账。事件级死信仍为终态，不会被自动重试；可重试事件仍由下一次正常轮询重试，容量 backpressure 优先于提前重试。未配置 `retry_backoff_ms` 时行为与 E1-g-2 完全一致。未覆盖：真实轮询适配器、常驻唤醒、批量恢复、真实飞书与 `message.send`；死信提醒的静默/预算联动已由切片 5 补齐（见 10.9）。schema 仍为 28，回退无需迁移。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过（`tsc -p tsconfig.build.json`）。
- `npx vitest run test/application/sourceRetryScheduling.test.ts`：1 文件、5 项通过。
- 定向 `sourceRetryScheduling`、`scheduledSourceRunner`、`observationPolling`、`observationIngest`、`inboundFailureNotification`、`inboundFailureRecovery`：5 文件、45 项通过。
- `npm test`：115 文件、1153 项通过、1 项跳过，共 1154 项。本切片新增 1 文件/5 项。
- `git diff --check`：通过，仅有既有 Git 行尾转换提示。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 指数退避与封顶 | `min(interval, backoff × 2^(attempt-1))` | 5 秒基础退避依次为 5/10/20 秒，再回到 60 秒间隔 | 通过 / L0；不超过轮询间隔 |
| 快速重试有界 | 每条错误链最多 3 次 | 第 4 次连续错误直接等待完整间隔 | 通过 / L0；计数仅进程内 |
| 成功清除错误链 | 成功轮询删除计数 | 成功后下一次错误从 `attempt=1`、5 秒开始 | 通过 / L0；批内失败也视为连接成功 |
| 只重试可恢复错误 | 固定四码允许清单 | `precondition_failed` 不提前重试、等完整间隔 | 通过 / L0；`forbidden` 仍撤销 |
| 死信不自动重试 | 退避只在 `status="error"` 出现 | 确定性冲突死信后 5 秒仍 `not_due` | 通过 / L0；终态不变 |
| 未配置保持旧行为 | `retry_backoff_ms` 可选 | 端口错误后等满 60 秒，结果无 `retry` | 通过 / L0；既有 8 项调度测试不变 |
| 有界配置 | 1000–interval 且为整数 | 999、60001、1500.5 均 `invalid_request` | 通过 / L0；不落库、不启动轮询 |
| 无正文/外部副作用 | 只含绑定、稳定码与时间 | 日志与结果不含正文 canary；连接器调用仍由既有轮询器计数 | 通过 / L0；无 schema/权限变化 |

### 10.9 NEXT-07 切片 5：死信提醒的静默时段与每日预算（2026-11-16，已实施）

背景：切片 3 的死信提醒在死信提交后立即排队，可能在深夜打扰或一天内集中多条。切片 5 在既有 `ObservationPollingService` 上增加一个**可选** `notificationPolicy`：静默时段与每 UTC 日预算都只把提醒**顺延**到更晚的计划投递时间，不丢弃、不合并、不新建调度器；不改变死信台账、游标、权限或外部出口；schema 仍为 **28**。

实现文件：

- `contracts/observation.ts`：新增 `InboundFailureNotificationPolicy`——可选 `quiet_hours`（复用 `QuietHoursSpec` 的 `start_minute`/`end_minute`/`time_zone`）与可选 `daily_budget`（1–100）。
- `domain/inboundFailureNotification.ts`：纯时间规则，不读时钟/网络/数据库。`assertInboundFailureNotificationPolicy` 在构造期拒绝非整数或越界预算、越界分钟和非法时区（`invalid_request`）；`quietHoursEnd` 逐分钟前扫静默结束（跨午夜、半小时时区与 DST 均交给 `isQuietHours` 判定），最多 26 小时；`planInboundFailureNotification` 先应用静默结束，再按 UTC 自然日预算逐日寻找空位（最多 30 天），返回 `deferred`/`deliver_after`/`reason`。找不到空位时按最后一个检查日排队而不是丢弃——极端积压下宁可在同一天多提醒，也不静默丢失死信事实。
- `ports/domainStore.ts`、`infrastructure/sqlite/domainStore.ts`：新增只读 `countDeliveriesByTemplate(templateId, from, to)`。`delivered` 按 `updated_at` 计入实际投递日，其他状态按 `COALESCE(next_retry_at, created_at)` 计入计划日，因此已顺延的提醒会占用目标日预算，不会在次日零时集中爆发。
- `application/notificationService.ts`：`queueInboundFailureNotification` 新增 `options.policy`；命中时 Delivery 以 `state="retry_wait"`、`next_retry_at=deliver_after`、`attempts=0` 写入，outbox 保持 `pending`，`expires_at = max(now, deliver_after) + ttl`；排队后追加 `notification.deferred` 日志。
- `application/observationPollingService.ts`、`application/services.ts`：构造期接受并校验 `notificationPolicy`，死信提醒排队时透传；未配置时行为与切片 3 完全一致。
- `ports/logger.ts`：登记事件 `notification.deferred`。
- 测试：新增 `test/domain/inboundFailureNotification.test.ts` 5 项（跨午夜静默结束、预算跨日顺延、静默+预算、30 天上限、无策略立即排队、非法策略）与 `test/application/inboundFailureNotificationPolicy.test.ts` 4 项（静默顺延 + 重启保留 + 到期投递、预算把 3 条死信分摊到 3 天、无策略旧行为、非法策略构造函数拒绝）。

行为边界：策略只改变 Delivery 的 `next_retry_at`；relay 在到期前把该行计为 `skipped`，到期后照常投递，因此不需要新 scheduler、timer 或常驻唤醒。静默与预算同时命中时取更晚者，`reason` 记为 `daily_budget`。每条死信仍最多一条提醒（切片 3 的按事件键永久去重不变），顺延不会产生第二条 Delivery。预算统计是近似：已投递的顺延行投递后按 `created_at` 回算原始日，可能让原日看起来多一条，但不引入新表或第二套台账。提醒写入失败仍只记 `observation.failure_notify_failed`，不影响死信行、摘要或游标。未覆盖：真实轮询适配器、通知渠道侧预算/静默、真实飞书与 `message.send`（批量/按来源恢复由切片 6 补齐，见 10.10）。schema 仍为 28，回退无需迁移。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过（`tsc -p tsconfig.build.json`）。
- `npx vitest run test/domain/inboundFailureNotification.test.ts test/application/inboundFailureNotificationPolicy.test.ts test/application/inboundFailureNotification.test.ts test/application/observationPolling.test.ts`：4 文件、28 项通过。
- `npm test`：117 文件、1162 项通过、1 项跳过，共 1163 项。本切片新增 2 文件/9 项。
- `git diff --check`：通过，仅有既有 Git 行尾转换提示。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 静默时段只顺延 | `quietHoursEnd` 前扫 + `retry_wait` | 15:00Z 命中静默 → `next_retry_at 23:00Z`，到期前 `skipped` | 通过 / L0；跨午夜与 IANA 时区 |
| 每日预算按 UTC 日 | `utcDayBounds` + `countDeliveriesByTemplate` | 预算 1、3 条死信 → Nov16/17/18 各一条 | 通过 / L0；已顺延行占用目标日 |
| 顺延不丢弃 | 找不到空位仍排队 | 预算检查最多 30 天，第 30 次后按最后检查日 | 通过 / L0；不标记跳过/过时 |
| 静默+预算叠加 | 先静默结束再查预算 | Nov16 静默中 + 当日满 → Nov17 00:00Z | 通过 / L0；`reason="daily_budget"` |
| 无策略保持旧行为 | `notificationPolicy` 可选 | 直接 `pending`、无 `next_retry_at`、无 deferred 日志 | 通过 / L0；切片 3 的 3 项测试不变 |
| 重启保留顺延 | `next_retry_at` 落库 | `reopen()` 后仍 `retry_wait`，到期才投递 | 通过 / L0；无内存状态 |
| 有界配置 | 预算整数 1–100、分钟 0–1439、合法时区 | 0/101/1.5、1440、`Mars/Olympus` 均 `invalid_request` | 通过 / L0；构造函数拒绝 |
| 无正文/外部副作用 | 只写本地 Delivery/outbox | 载荷仍固定三字段，连接器 0 次，日志无正文 | 通过 / L0；schema 仍 28 |

### 10.10 NEXT-07 切片 6：按来源的有界批量死信恢复（2026-11-16，已实施）

> 2026-11-16 更新：AUDIT-25 已把批量恢复从“删除最旧死信行、尝试次数从 0 累计”改为“改为 `retrying`、保留全部证据、事务提交后复位同来源游标重读”。§9.58 为当前规则；本节关于删除/归零的描述仅保留历史记录。

背景：切片 2 只支持按完整事件键恢复单条死信；同一来源连续出现多条死信时，逐条恢复既繁琐也容易遗漏。切片 6 在工作台 API 上增加**按来源的有界批量恢复**：输入只标识一个已登记来源范围并显式给出单次条数上限，只删除该来源最旧的 `dead_letter` 行；不立即受理、不重放正文、不重发、不调用连接器；不改变页面只读性、游标、权限或外部出口；schema 仍为 **28**。

实现文件：

- `contracts/observation.ts`：新增硬上限常量 `INBOUND_FAILURE_BULK_RECOVERY_LIMIT = 50`、严格输入 `ObservationFailureSourceRef`（`connector_id`、`scope_kind`、`scope_id`、`limit`）与结果 `InboundFailureBulkRecoveryResult`（含 `recovered`、`source_drained`、来源内 `remaining_dead_letter`、`retry="next_poll"`、`connector_calls=0`、`remote_effects="none"`）。
- `contracts/schemas.ts`：新增 `observationFailureSourceSchema`；`limit` 必须是 1–50 的整数。`event_id`、`binding_id`、前缀或通配符都属于额外字段，被 strict object 拒绝（`invalid_request`）。
- `ports/domainStore.ts`、`infrastructure/sqlite/domainStore.ts`：新增 `deleteDeadLettersBySource(connectorId, scopeKind, scopeId, limit)`——单条 SQL 用 `rowid IN (SELECT ... WHERE 完全相等的来源范围 AND state='dead_letter' ORDER BY dead_lettered_at ASC, event_id ASC LIMIT ?)` 选中后删除，返回实际删除数；新增 `countObservationFailuresBySource(...)` 统计来源内（可限定状态）的记录数。
- `application/observationPollingService.ts`：新增 `recoverFailuresBySource`。`requireActor` 后严格解析输入，在**一个事务**内删除并统计该来源剩余死信；仅当实际删除数大于 0 时记录 `observation.failures_recovered`（只含条数）。
- `ports/inboundFailure.ts`、`application/workbenchService.ts`：端口增加 `recoverFailuresBySource`，工作台增加 `recoverInboundFailures`——解锁与 actor 身份先校验，未装配失败服务时 `precondition_failed`；失败台账页保持只读，不新增表单。
- `ports/logger.ts`：登记命令 `recoverInboundFailures` 与事件 `observation.failures_recovered`。
- 测试：新增 `test/application/inboundFailureBulkRecovery.test.ts` 5 项，覆盖来源内最旧优先与上限、其它来源与 `retrying` 不受影响、来源内剩余计数、幂等空来源、严格输入/锁/actor/未装配、重启持久性与零外部写。

行为边界：来源范围只做完全相等匹配（连接器 + 范围种类 + 范围标识），不支持 `binding_id`、事件列表、前缀或跨来源；单次最多 50 条，调用方必须显式给出 `limit`。只删除 `dead_letter`，可重试记录与其它来源原地保留；删除顺序按死信时间与事件键，重复调用继续推进下一批。空来源重复调用是幂等的（`recovered=0`、`source_drained=true`），与单条恢复对未知事件返回 `precondition_failed` 的语义不同。`remaining_dead_letter` 只统计本来源，不代表整表；`source_drained` 只说明本来源当前没有死信。恢复仍不立即受理、不生成回执或收集项、不重放正文、不重发、不新增提醒或 Delivery；确定性冲突若未在上游修复，会在下一次轮询时立即再次死信。未覆盖：真实轮询适配器、渠道侧预算/静默、真实飞书与 `message.send`。schema 仍为 28，回退无需迁移。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过（`tsc -p tsconfig.build.json`）。
- `npx vitest run test/application/inboundFailureBulkRecovery.test.ts test/application/inboundFailureRecovery.test.ts test/application/inboundFailureNotification.test.ts test/application/inboundFailureNotificationPolicy.test.ts test/application/observationPolling.test.ts`：5 文件、32 项通过。
- `npm test`：118 文件、1167 项通过、1 项跳过，共 1168 项。本切片新增 1 文件/5 项。
- `git diff --check`：通过，仅有既有 Git 行尾转换提示。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 按来源精确选择 | 三段键完全相等 + `dead_letter` | 本来源 3 条死信删除，其它来源行保留 | 通过 / L0；无前缀/通配 |
| 最旧优先与有界 | `ORDER BY dead_lettered_at, event_id LIMIT` | `limit=2` 删除最早两条，最新一条留待再次调用 | 通过 / L0；单次硬上限 50 |
| 可重试记录不动 | 删除条件只含死信状态 | `retrying` 行保留原尝试次数与状态 | 通过 / L0；不触发自动重试 |
| 结果只统计本来源 | `countObservationFailuresBySource` | 删除后 `remaining_dead_letter`/`source_drained` 只反映本来源 | 通过 / L0；整表仍可读 |
| 幂等与重复调用 | 空来源返回 0/已排空 | 第三次调用 `recovered=0`，不新增日志 | 通过 / L0；不误报失败 |
| 严格输入 | strict schema + `limit` 1–50 整数 | 0/51/1.5/"2"/缺 limit/额外 `event_id`/`binding_id`/非法 `scope_kind` 均 `invalid_request` | 通过 / L0；零写入 |
| 锁与 actor 边界 | 工作台 `requireUnlocked`；端口 `requireActor` | 锁定 `unauthenticated`、他人 actor `actor_mismatch`、控制面 `forbidden` | 通过 / L0；未装配 `precondition_failed` |
| 重启持久与零外部写 | 只删本地台账行 | `reopen()` 后剩余数不变；连接器 0 次、通知/outbox 不变、日志无正文 | 通过 / L0；schema 仍 28 |

### 10.11 NEXT-11 切片 1：fake 双向消息的 `message.send` 闭环（2026-11-16，已实施）

背景：NEXT-07 已把入站故障、死信与低敏提醒闭合，但出站消息仍缺独立动作。安全提醒复用 NotificationChannel/Delivery，不能与用户消息共用权限。本切片建立**独立的 `message.send` 计划 → 本机批准 → 单次派发 → 只读核对**闭环：正文只落私密对象，计划/派发只存载荷引用与摘要；真实消息平台不在本切片，按 GATE-09 另行点名。schema 升到 **29**。

实现文件：

- `contracts/message.ts`：`MESSAGE_SEND_CANONICALIZATION_VERSION="message.send.v1"`、平台 `fake-message`、可见范围 `private`、计划/派发状态枚举、`MessageTarget`、`MessageSendPayload`、批准/计划/派发/安全状态/最终预览类型。
- `ports/messageSendConnector.ts`、`adapters/fake/fakeMessageConnector.ts`：`send`/`query` 端口与合成连接器；manifest 只声明 `message.send`，`receipt_query=true`；支持接受、拒绝、抛错、挂起、非法响应与查询 found/not_found/failed；按 `operation_id` 去重存储远端消息并统计发送/查询次数与并发峰值。
- `domain/message.ts`、`messageApproval.ts`、`messageDispatchIntent.ts`、`messageDispatchOutcome.ts`：canonical JSON 与 `messageSendDigest`、正文 `sha256`、标识校验、状态迁移表、批准绑定纯检查（终态/未批准/已消费/revision 或摘要漂移/批准人/账户主体/策略/期限）与派发结果分类。
- `infrastructure/sqlite/migrations.ts`、`rows.ts`、`ports/domainStore.ts`：schema v29 新增 `message_send_plans`（`safe_ref`/`operation_id` 唯一、`payload_ref_json`、`payload_digest`、`approval_json`、容量上限 500）与 `message_send_dispatches`（主键、`plan_id` 唯一、意图/核验状态），向前迁移不回填。
- `application/messageSendService.ts`、`messageAccountService.ts`、`messageBinding.ts`、`messageServices.ts`：计划、批准、派发、核对、最终预览、安全状态与合成账户；载荷校验在批准/预览/核对/两轮派发检查中读取私密对象、重算摘要并比对账户/平台/目标字段。
- `ports/logger.ts`：登记 9 个命令名，日志只含计划/派发标识、状态与稳定码。
- 测试：新增 `test/adapters/fakeMessageConnector.test.ts` 4 项与 `test/application/messageSend.test.ts` 19 项，覆盖私密载荷与出口、最终预览、严格输入、批准绑定与漂移、actor/能力门、账户暂停、单次派发与并发、重复派发、拒绝/无查询/摘要不一致、超时 unknown 与只读恢复、崩溃后 `dispatching` 恢复、旧批准缺 nonce、nonce 对象缺失、重启持久。

行为边界：计划绑定账户、账户主体、平台、目标会话 id/版本、可见范围、最终正文摘要与规范版本；批准另绑批准人、同意版本、`policy_version`、一次性 nonce 与期限。派发在 host 账户锁内重跑全部检查，先提交 `dispatching` 意图并消费批准，提交成功后才调用连接器一次；重复派发 `action_already_dispatched`，不重发、不换通道。接受后查询一次核对会话与正文摘要，一致才 `verified`，不一致保留 `mismatch`；超时、抛错、非法响应为 `unknown/inconclusive`，只允许 `reconcile` 查询，崩溃记录先落 `unknown` 再查询。正文只存 `message_payload` 私密对象；计划/派发/安全状态/日志不含正文；会话标识随计划与最终预览返回，属本机已解锁工作台行动卡内容，不进入安全状态、日志或通知。本服务不创建 NotificationChannel/Delivery，低敏提醒链路完全不变。未覆盖：结果通知/outbox 与 Delivery、手机路由/页面、台账维护/深链/批准上下文/目标前置检查/最终预览接入、`message.reply`、附件、真实消息平台、入站→出站自动化与 fake 入站消息源。回退需先恢复 v28 副本。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过（`tsc -p tsconfig.build.json`）。
- `npx vitest run test/adapters/fakeMessageConnector.test.ts test/application/messageSend.test.ts`：2 文件、23 项通过。
- `npm test`：120 文件、1190 项通过、1 项跳过，共 1191 项。本切片新增 2 文件/23 项。
- `git diff --check`：通过，仅有既有 Git 行尾转换提示。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 正文只落私密对象 | `message_payload` + 计划仅存 `payload_ref`/摘要 | 计划、安全状态、日志均不含正文；对象内容含正文 | 通过 / L0；会话标识不进安全状态 |
| 独立最终预览 | `preview` 只读并复核私有载荷 | 返回正文/目标，零批准/零派发/零调用 | 通过 / L0；重复查询一致 |
| 批准绑定 | revision/摘要/批准人/主体/同意/策略/nonce/期限 | 他人 actor `actor_mismatch`；目标或对象替换 `payload_digest_mismatch`；缺 nonce `stale_approval` | 通过 / L0；均零调用 |
| 能力门与账户 | `registry.assertCapability` + `assertAccountUsable` | 缺 `message.send` `forbidden`；账户暂停 `account_paused` | 通过 / L0；零写入/零调用 |
| 单次派发与并发 | 锁内写意图、消费批准、一次 `send` | `sendCount=1`、`maxConcurrentSends=1`；重复派发 `action_already_dispatched` | 通过 / L0；不自动重发 |
| 结果分类 | 接受后查询会话与正文摘要 | 摘要一致 `verified`；不一致 `mismatch`；拒绝 `failed` 不查询；无查询能力 `unverified` | 通过 / L0；结果不覆盖 |
| unknown 只读核对 | `reconcile` 单次 `query` | 超时 1 次发送；正确回执转 `succeeded`；崩溃后先 `unknown` 再查询 | 通过 / L0；共 2 次查询、仍 1 次发送 |
| 重启与持久 | 计划/批准/派发/nonce 落库 | `reopen()` 后计划在列、批准有效、派发一次后拒绝 | 通过 / L0；schema 29 |

</details>

### 10.12 NEXT-11 切片 2：消息结果通知、跨台账维护与只读深链（2026-11-16，已实施）

背景：切片 1 的 `message.send` 已有计划/批准/单次派发/只读核对，但结果只停留在计划与派发行，手机与维护视图看不到，也没有低敏通知。本切片把 `message.send` 接入既有 `action_result` 提醒、台账维护投影、深链、核对路由与通知重试，并新增手机只读详情页；**不改变 schema（仍为 29）**，不创建/修改任何消息记录，不调用真实消息平台。

实现文件：

- `src/contracts/action.ts`、`src/contracts/maintenance.ts`：`ACTION_NOTIFICATION_LEDGERS` 与 `ACTION_LEDGER_KINDS` 增加 `message_send`，`action_result` 的 `ledger` 枚举随之扩展；飞书模拟器沿用共享枚举，未另改校验。
- `src/application/notificationService.ts`：新增 `queueMessageActionNotification`，只接受恰好五个安全字段（`ledger`、`action_ref`、`execution_state`、`verification`、`needs_attention`），在结果同一事务写 Delivery/outbox；按 `(source_kind="action", plan_id, revision)` 去重，同一计划同一 revision 只一条，更晚 revision 设 `supersedes_delivery_id`。
- `src/application/messageSendService.ts`、`messageServices.ts`：`finalize`、`applyReconcile`、`markDispatchUnknown` 在结果提交处排队通知；`getStatus.notification` 聚合最新 Delivery；组合根把 `NotificationService` 注入消息服务，通知渠道仍与派发连接器分离。
- `src/application/actionMaintenanceService.ts`：维护视图新增 `message_send` 条目，只给 `unknown_result`/`failed_result`/`intent_unsettled`/核验类/`notification_failed`，允许 `reconcile` 与 `retry_notification`。
- `src/application/ledgerLinkService.ts`：深链 `pi-workbench://ledger/message_send/{safe_ref}` 解析为聚合摘要（计划/派发/核验/通知/关注/更新时间），缺引用 `precondition_failed`。
- `src/application/ledgerReconcileService.ts`：核对路由只调用一次 `query`；未装配消息核对时返回 `unsupported/message_reconciler_unavailable`。
- `src/application/ledgerNotificationRetryService.ts`：已配对设备通知重试按记录归属取最新 Delivery，只重送低敏通知，结果 `reexecuted=false`，消息连接器 0 次。
- `src/application/mobilePage.ts`、`mobileHttpHandler.ts`：新增只读详情页 `renderMobileMessageLedgerPage`，走既有 `/mobile/ledger/{ledger}/{safe_ref}/page` 路径；页面不含正文、目标会话 id/版本或远端消息 id，也不提供发送/批准/重发入口。
- `src/application/approvalContextService.ts`、`finalPreviewService.ts`、`targetPrecheckService.ts`：本切片时对 `message_send` 显式返回 `precondition_failed`，不落入 `internal_error`；手机消息批准/派发由后续切片补齐。消息发送与回复现已接入这些统一投影，见 §10.151。
- 测试：新增 `test/application/messageResultNotification.test.ts` 6 项，覆盖成功/拒绝/unknown 三类结果通知、去重与 supersede、维护/深链/核对/通知重试、未装配核对与缺失引用失败关闭、手机只读页私密字段不外泄。

行为边界：通知与结果同一事务，失败只影响通知状态，不回滚结果；通知载荷不含正文、目标会话与远端消息 id。核对只查询既有结果、不重发、不换通道；通知重试只重送低敏投递，不触发消息连接器。深链与手机页只展示安全摘要。未覆盖：手机端消息批准/派发、`message.reply`、附件、fake 入站消息源与真实消息平台（GATE-09）。无表/迁移变化，回退只需回退本批代码与文档。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过（`tsc -p tsconfig.build.json`）。
- `npx vitest run test/application/messageResultNotification.test.ts test/application/messageSend.test.ts test/application/ledgerMaintenance.test.ts`：3 文件、33 项通过。
- `npx vitest run`：121 文件、1196 项通过、1 项跳过，共 1197 项。本切片新增 1 文件/6 项。
- `git diff --check`：通过，仅有既有 Git 行尾转换提示。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 结果通知与结果同事务 | `queueMessageActionNotification` 在 finalize/reconcile/unknown 处写 Delivery/outbox | 成功/失败/unknown 各恰好一条 Delivery，`send` 仍 1 次 | 通过 / L0；通知失败不回滚结果 |
| 通知载荷最小化 | 恰好五个安全字段 | 序列化 Delivery/状态/日志不含正文、会话 id/版本、远端消息 id | 通过 / L0；`action_ref` 为 safe_ref |
| 去重与 supersede | `(source_kind, plan_id, revision)` + `supersedes_delivery_id` | unknown→核对后两条 Delivery，最新 revision 指向旧的 | 通过 / L0；同 revision 不重复 |
| 维护投影 | `message_send` 条目与计数 | failed/unknown/通知失败分别给出原因与允许动作 | 通过 / L0；只给 reconcile/retry_notification |
| 深链与只读详情页 | `resolveMessage` + `renderMobileMessageLedgerPage` | 摘要匹配；缺失引用 `precondition_failed`；页面无私密字段与控制 | 通过 / L0；无发送/批准入口 |
| 核对只读 | `reconcile` 单次 `query` | unknown 经核对转 succeeded/verified，发送仍 1 次 | 通过 / L0；未装配返回 `unsupported` |
| 通知重试不重发 | 已配对设备按记录归属取最新 Delivery | 通道尝试 2 次、消息连接器 1 次，`reexecuted=false` | 通过 / L0；他人/错误记录 `precondition_failed` |
| 未接入面失败关闭 | 批准上下文/最终预览/目标前置返回 `precondition_failed` | 类型穷尽 + 显式分支（本切片未新增行为测试） | 通过 / L0；未做行为级验证 |
| 无 schema 变化 | 不新增表/字段/迁移 | 全量回归与构建 | 通过 / L0；schema 仍 29 |

### 10.13 NEXT-11 切片 3：手机端消息批准与独立派发（2026-11-16，已实施）

背景：切片 1/2 的 `message.send` 只有本机批准与只读投影，手机无法批准或执行。本切片把消息计划接入已配对手机工作台的挑战/WebAuthn 批准/独立派发/待处理聚合；**批准与派发仍是两次请求**，连接器仍为 fake-message，`message.reply`、附件、入站源与真实平台不在范围内。schema 由 v29 升至 **30**：重建 `approval_challenges`，`subject_kind` CHECK 加入 `message_send`，旧行原样保留，不回填挑战。

实现文件：

- `src/infrastructure/sqlite/migrations.ts`：v30 重建 `approval_challenges`（四个主体类型），保留 device/plan 索引，无其他表/字段变化。
- `src/contracts/device.ts`、`src/contracts/schemas.ts`：消息计划预览、挑战、批准与派发输入/结果契约，严格 schema 只接受 `plan_id`/`expected_revision`/断言字段。
- `src/application/deviceApprovalService.ts`：`requestMessageApprovalChallenge`（复用同 revision 绑定挑战、失效其他 `issued`、复用或签发 nonce、计入主体类型的挑战摘要）、`approveMessagePlan`/`approveMessagePlanWithWebAuthn`（同一事务消费挑战并签发 `paired_device` 批准）、`dispatchApprovedMessagePlan`（只读预检后交给 `MessageSendService.dispatch`）、`getMessagePlanPreview`、`listPending` 消息项，以及 `openMessageChallenge`/`messageChallengeStillBound` 绑定复核。
- `src/application/messageSendService.ts`：沿用既有 `MessageDeviceApprovalPort` 实现，本切片未改派发核心；账户锁、能力门、载荷摘要、intent-before-call 与单次连接器调用顺序不变。
- `src/application/mobileHttpHandler.ts`：新增 `/mobile/message/plans/{plan_id}`、`/page`、`/challenge`、`/approve`、`/dispatch` 五端点，服务端用 URL 计划 id 覆盖请求体；`/mobile/ledger/message_send/{safe_ref}/page` 改渲染消息计划页。
- `src/application/mobilePage.ts`、`mobileAppScript.ts`：`renderMobileMessagePlanPage`（平台/目标会话/最终正文/载荷摘要/批准摘要，meta 含 CSRF、计划路径、id/revision、`pi-dispatch-ready`）；脚本仅在 `pi-dispatch-ready=1` 时启用“执行一次”，不自动发送。
- `src/application/services.ts`：设备批准服务注入消息接缝；`src/ports/logger.ts` 注册 5 个消息设备命令名。
- 测试：新增 `test/application/messageDeviceApproval.test.ts` 11 项与 `test/application/mobileMessageHttp.test.ts` 4 项，覆盖挑战复用/失效、批准后恰好一次派发、revision/摘要/账户主体/同意漂移零派发、assertion 重放、跨设备/本机批准 `actor_mismatch`、跨台账挑战 `challenge_invalidated`、待处理投影、401/403/CSRF、重放 409 与正文 canary 不外泄。

行为边界：手机不能凭 URL 或请求体切换台账；批准只签发计划批准，派发必须另行请求并重跑全部检查；任何漂移都在连接器调用与派发意图之前失败关闭。已解锁配对会话内页面可显示最终正文与目标会话（用户本可查看完整预览），但不含 nonce、账户主体引用、载荷/摘要对象 id 或附件字节；日志只含标识、revision 与稳定码。未覆盖：真实手机/认证器验收、`message.reply`、附件、入站→出站自动化与真实消息平台（GATE-09）；fake 入站消息源由 10.14 补齐。回退需先恢复 v29 副本。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过（`tsc -p tsconfig.build.json`）。
- `npx vitest run test/application/messageDeviceApproval.test.ts test/application/mobileMessageHttp.test.ts`：2 文件、15 项通过。
- `npx vitest run`：123 文件、1211 项通过、1 项跳过，共 1212 项。本切片新增 2 文件/15 项。
- `git diff --check`：通过，仅有既有 Git 行尾转换提示。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 挑战只由已配对设备请求 | 会话派生 actor、active 设备、CSRF/Origin | 匿名 401、无 CSRF 403、冻结设备拒绝 | 通过 / L0；客户端不能自报设备 |
| 挑战绑定计划 revision/摘要/账户/nonce | 摘要计入主体类型；绑定对象复核 | revision 漂移 `revision_conflict`；摘要/主体漂移 `challenge_invalidated`；载荷改变 `payload_digest_mismatch` | 通过 / L0；失败均零连接器 |
| 挑战消费与批准同事务 | `approveMessagePlan`/WebAuthn 版本 | 批准后 revision 前进；重放 `assertion_replayed`；跨设备/他人 `actor_mismatch` | 通过 / L0；只签发不派发 |
| 独立派发与单次连接器 | URL id 覆盖 body，`expected_revision`，复用消息台账锁内检查 | 批准前 0 次、批准后未派发 0 次、派发恰好 1 次；重放 `action_already_dispatched` 无额外调用 | 通过 / L0；不自动重发/换通道 |
| 待处理与深链 | 消息计划聚合与计划页 | `prepared→approval`、`approved→dispatch`、成功后隐藏、他人批准 `effect="none"`；列表无正文/目标 | 通过 / L0；课程上传仍不聚合 |
| 出口最小化 | 页面/JSON 私密字段白名单 | 正文 canary 仅在配对页；nonce/账户主体/对象 id/附件字节缺席 | 通过 / L0；日志/通知不含正文 |
| schema v30 | 重建挑战 CHECK | 旧行保留原主体、四类主体可写、全量回归 | 通过 / L0；需 v29 副本回退 |

### 10.14 NEXT-11 切片 4：合成入站消息源与观察受理（2026-11-16，已实施）

背景：切片 1–3 只覆盖 fake `message.send` 出站，`message.read` 入站仍缺一个可轮询来源。本切片新增内存合成入站消息源，复用既有 `ObservationPollingService` → `ObservationIngestService` → 私密 Inbox 链路，补齐 fake 双向消息的入站半边；不新增表或迁移，schema 保持 **30**。`message.read` 与 `message.send` 仍是两条独立权限链：入站正文只形成未信任收集项，不读取发送计划/批准，也不生成候选事务或出站动作。`message.reply`、附件、入站→出站自动化与真实消息平台（GATE-09）不在范围。

实现文件：

- `src/adapters/fake/fakeMessageInboundSource.ts`：`FAKE_MESSAGE_INBOUND_MANIFEST`（service `message`、capability 仅 `message.read`、`receipt_query=false`）、严格 `FakeMessageInboundInput` schema、`FakeMessageInboundSource`（内存种子/`push`、插入序分页、十进制游标、输入一致性校验）与 `fakeMessageInboundBinding({binding_id, scope_id})`（固定 `source_kind=message`、`scope_kind=account`、白名单 `message.received`）。
- `src/entries/e1MessageDemo.ts`、`package.json`：`e1:message` 演示入口，临时私有库，展示分页、会话更新、重启重投去重与零业务台账。
- `test/application/messageInbound.test.ts`：6 项 L0 测试。

行为边界：

- 来源由宿主绑定：信封只含 `event_id`/`event_type`/`object_id`/`object_revision`/`observed_at`/`body`，不能自报连接器、账户或事件类型；未声明 `message.read` 的连接器在构造期拒绝，白名单外事件在受理前失败关闭。
- 合成源一致性：重复 `message_id`、同一会话非递增 `conversation_revision`、畸形字段、非法 `max_items`（1–50）或游标都按 `invalid_request` 拒绝且不追加/不写入。`poll` 始终返回十进制 `next_cursor`（空页保留当前游标，无游标为 `"0"`），避免轮询服务清空游标后整源重扫。
- 受理语义沿用 E1-e：一个会话一个收集项；新版本复用同一项并推进 revision/`content_revision`、状态回 `received`，记 `inbox.updated`；同事件同摘要重投 `duplicate=true`，同键异正文 `event_id_conflict` 立即死信并被后续批次跳过；旧版本/同版本异正文按既有冲突码失败关闭。重启后游标消失，从开头重读并由持久回执去重。
- 出口最小化：正文只落私密对象；不创建 Commitment/Approval/ActionPlan/Outbox/Delivery，不创建 `message_send_plans`/`message_send_dispatches`，不调用发送/查询连接器。日志、轮询摘要与演示输出只含计数、稳定码与事件标识，不含正文、会话或对象标识。
- 无表/迁移变化；回退移除合成源、演示入口与对应测试即回到切片 3，数据无需迁移。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过（`tsc -p tsconfig.build.json`）。
- `npx vitest run test/application/messageInbound.test.ts`：1 文件、6 项通过。
- `npx vitest run test/application/observationIngest.test.ts test/application/observationPolling.test.ts test/application/messageSend.test.ts`：3 文件、49 项通过。
- `npm test`：124 文件、1217 项通过、1 项跳过，共 1218 项。本切片新增 1 文件/6 项。
- `npm run e1:message`：分页 `2/1/0`、会话更新后 `max_inbox_revision=3`；重启重投 `duplicates=4`；`ledger: inbox=2 receipts=4 objects=2 commitments=0 approvals=0 plans=0 message_plans=0 message_dispatches=0 outbox=0 deliveries=0`；`external_effects=none`。
- `git diff --check`：通过，仅有既有 Git 行尾转换提示。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 入站与出站权限分离 | manifest 仅 `message.read`，未装配发送中心 | capability 断言、消息计划/派发计数 0、连接器调用 0 | 通过 / L0；不使用 `message.send` 批准 |
| 来源由宿主绑定 | 绑定固定 source_kind/scope/事件白名单 | 白名单外事件 `forbidden`；未知绑定/未装配轮询器失败关闭 | 通过 / L0；信封不能自报范围 |
| 会话新版本复用收集项 | 沿用 E1-e revision 规则 | 3 事件 → 2 收集项；同一会话 revision/content_revision 前进，活动 `inbox.updated` | 通过 / L0；正文只落私密对象 |
| 有界游标与重启重投 | 插入序十进游标、空页保留游标 | 翻页 `2/1`、空页 `0` 两次不重扫；重启 `duplicates=4`，收集项/回执不增 | 通过 / L0；游标不落盘 |
| 冲突死信与跳过 | 复用轮询失败台账 | 同键异正文 `event_id_conflict` 死信；下一批 `skipped_dead_letter=1` | 通过 / L0；不自动重试/不重放正文 |
| 来源输入一致性 | 严格 schema + 重复/倒退检查 | 重复 id、非递增 revision、额外字段、非法游标/上限均 `invalid_request` 且零写入 | 通过 / L0；不产生部分追加 |
| 隐私最小化 | 日志/摘要/演示白名单 | 正文 canary 不在日志与摘要；无会话/对象标识 | 通过 / L0；无真实账户或网络 |

### 10.14a NEXT-11 切片 5：本机单条合成纯文本回复（2026-11-19，已实施）

从用户选中的已受理入站消息发起 `message.reply`，宿主按账户和原消息回执确定会话，预览和摘要绑定原消息、会话版本与最终正文。复用消息台账的独立批准、先写意图再派发和只读核对。合成回复能力由宿主显式登记，普通发送能力不覆盖回复。详情见[回复契约与复跑方法](DATA_AND_API_CONTRACTS.md#next-11-message-reply-l0)。真实平台、附件、手机回复与自动回复另批。

### 10.15 NEXT-05 切片 1：个人事实与偏好的工作台入口（2026-11-16，已实施）

背景：事实域已有候选、确认、纠正、抑制与 tombstone 规则，但本机工作台只展示事实值，未展示来源/允许用途，也没有纠正、停止使用、遗忘入口；用户无法在不接触数据库的情况下确认“这条偏好从哪来、能用来做什么、如何停止使用或删除”。本切片把这些既有状态机接到已解锁的私密工作台，不新增表或迁移，schema 保持 **30**。三种动作语义不同：纠正更新值并显式确认；停止使用保留本地值但抑制后续使用；遗忘进一步删除本地值。工作台不重写状态机，也不产生任何外部效果。

实现文件：

- `src/contracts/workbench.ts`：`WorkbenchContextSummary` 增加 `generation`、`allowed_purposes` 与 `sources`；新增 `WorkbenchFactSource`（只含 `source_id`/`source_kind`/`source_trust`/`observed_at`/可选 `object_revision`）、`WORKBENCH_FACT_ACTIONS` 与 `WorkbenchFactActionResult`。
- `src/contracts/schemas.ts`：新增严格 `workbenchFactActionInputSchema`（CSRF、动作、`fact_id`、`expected_revision`、可选 `expected_generation`/`value`）；纠正必须有值，非纠正拒绝值，`fact_id`/revision 沿用既有实体与 revision schema。
- `src/application/workbenchService.ts`：注入 `FactService`/`ForgetService`，新增 `submitFactAction` 与 `readFactSummary`；`contextSummary` 输出 generation、允许用途与来源安全摘要。动作只在已解锁、actor 匹配且 CSRF 常量时间比较通过后执行。
- `src/application/workbenchPage.ts`：Context 展示范围、来源、允许用途；仅 `candidate`/`confirmed` 渲染纠正/停止使用/遗忘三个固定同源表单，终态显示“（已结束）”；页面仍无脚本或外部资源。
- `src/application/services.ts`、`src/ports/logger.ts`：组合根接入事实/遗忘服务，新增命令名 `updateWorkbenchFact`。
- `src/application/factService.ts`：纠正成功后删除该事实的搜索索引，避免旧值在索引重建前继续可检索；重建只收录当前可用事实。
- `src/entries/e1FactsDemo.ts`、`package.json`：`e1:facts` 离线演示，临时私有库，只打印计数、状态、generation 与布尔值。
- `test/application/workbenchFacts.test.ts`：6 项 L0 测试。

行为边界：

- 来源/用途投影：不复制 `account_id`、`connector_id`、`inbox_item_id`、来源正文或账户主体；允许用途完全来自事实记录，客户端不能自报或改写。
- 纠正：委托 `FactService.correct` 在同一事务内校验 revision/generation，写入新值并删除旧值对象，状态变为 `confirmed`、显式确认、追加 `user_confirmed` 来源，revision/generation 各加一；旧 generation 或旧来源版本的后台候选得到 `revision_conflict`，已确认事实不会被不同内容的推断覆盖。
- 停止使用：委托 `ForgetService.forget(mode="stop_use")`，先写 tombstone 再抑制事实并删除搜索索引，本地值保留，返回 `deleted_local=false`、`residues=[]`。之后候选同样被 tombstone/generation 与 `suppressed` 状态阻断。
- 遗忘：委托 `delete_local`，在停止使用之外删除本地值对象，返回 `deleted_local=true`、`residues=["storage_journal"]`；快照值显示为“（内容已不可用）”。远端删除、撤销连接器或账户遗忘仍不在范围。
- 会话与表单边界：锁定 `unauthenticated`、其他本机 actor `actor_mismatch`、错误令牌 `forbidden`、纠正缺少 generation `invalid_request`；锁定页不渲染令牌或事实原文。表单只提交固定字段，状态/来源/用途不能由客户端提交；本切片不新增网络监听，宿主必须只接受同源 POST 并由服务端复核令牌。
- 语义提取：`facts.propose` 始终只写 `candidate` + `inferred`，不自动确认；页面只对候选/已确认显示动作，终态显示已结束。
- 出口与副作用：不创建 Approval/ActionPlan/Outbox/Delivery，不调用连接器、模型或通知；日志只含命令名、成功/失败码与耗时，演示输出不含事实原文、来源标识或 CSRF 令牌。本地值在遗忘前仍存于私有对象库，删除后只报告存储日志残留。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过（`tsc -p tsconfig.build.json`）。
- `npx vitest run test/application/workbench.test.ts test/application/workbenchFacts.test.ts test/domain/fact.test.ts`：3 文件、30 项通过。
- `npm test`：125 文件、1223 项通过、1 项跳过，共 1224 项。本切片新增 1 文件/6 项。
- `npm run e1:facts`：候选 3 条均为 `candidate`/`inferred`；纠正后 `confirmed`、generation 2、来源 `user_confirmed`，旧候选 `revision_conflict`；停止使用后 `suppressed`、本地值保留，旧候选 `revision_conflict`；遗忘后 `suppressed`、`deleted_local=true`、`residues=storage_journal`、值已清除，旧候选 `revision_conflict`；锁定页 401 且无令牌。
- `git diff --check`：通过，仅有既有 Git 行尾转换提示。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 展示来源与允许用途 | 快照增加 sources/allowed_purposes | 来源字段、用途数组与账户 canary 不在摘要 | 通过 / L0；不含账户/连接器/Inbox 标识 |
| 纠正重置旧候选 | FactService generation+revision CAS | 纠正后 generation+1；旧 generation 与新 generation 异内容候选均冲突 | 通过 / L0；已确认事实不被推断覆盖 |
| 停止使用与遗忘分离 | stop_use 保留值；delete_local 删值 | `deleted_local`/`residues` 与快照值断言 | 通过 / L0；均先写 tombstone |
| 旧候选不复活 | tombstone/generation + suppressed 状态 | 三种动作后旧候选均 `revision_conflict` | 通过 / L0；拒绝发生在写入前 |
| 语义提取只产候选 | 复用 propose，不自动确认 | 状态/显式性/用途断言；同版本同内容幂等 | 通过 / L0；无模型调用 |
| 工作台写边界 | 锁定/actor/CSRF/字段固定 | 401、`actor_mismatch`、`forbidden`、缺 generation `invalid_request` | 通过 / L0；锁定页无令牌/原文 |
| 旧值搜索出口 | correct 删除事实搜索索引 | 重建索引后纠正，旧值查询为空；再次重建只见新值 | 通过 / L0；不自动重建 |
| 无外部效果 | 无 Approval/Plan/Outbox/Delivery/连接器 | 命令与演示输出、既有台账计数 | 通过 / L0；日志无原文/来源/令牌 |

### 10.16 NEXT-06 切片 1：确定性本机每日/每周回顾（2026-11-16，已实施）

背景：既有调度器、自动化策略与四类台账已经能回答“有什么在等待”，但缺少一个由用户显式限定来源、用途和时间窗的本机回顾投影。本切片只做确定性读取：不调用模型或连接器，不创建通知、批准、派发或外部写；没有获准本地模型时，结果完全由本地台账、状态与固定排序生成。无表/迁移变化，schema 保持 **30**。

实现文件：

- `src/contracts/review.ts`：`LOCAL_REVIEW_PERIODS`（daily/weekly）、`LOCAL_REVIEW_SOURCES`（commitments/inbox/actions/accounts/facts）、`LOCAL_REVIEW_PURPOSES`、`MAX_LOCAL_REVIEW_SPAN_MS`（daily 48h、weekly 8d）、`LOCAL_REVIEW_DEFAULT_LIMIT=20`、`LOCAL_REVIEW_MAX_LIMIT=50`；`LocalReviewRequest`/`LocalReviewWindow`、五类条目与 `LocalReviewEntry` 联合、`LocalReviewSourceSummary`、`LocalReviewScheduleSummary`、`LocalReviewAutomation` 与 `LocalReviewView`。
- `src/contracts/schemas.ts`：新增严格 `workbenchReviewInputSchema`；拒绝重复/空来源、非正时间窗、超周期跨度、未知用途与越界上限，时间窗为半开区间 `[start_at, end_at)`。
- `src/domain/review.ts`：纯函数 `buildLocalReview`/`buildLocalReviewAutomation`/`assertLocalReviewRequest`。事实必须自身 `allowed_purposes` 包含请求用途，`suppressed` 事实或用途不符只累计 `excluded_by_purpose`；标题/预览分别有界到 200/80 字符；计数按固定枚举顺序零值补齐，不受 `limit_per_source` 截断影响；排序统一为时间倒序再主键升序。
- `src/application/reviewService.ts`：`ReviewService.getReview` 先校验 actor 与严格输入，再在单个只读事务中仅查询被选中的来源；标题/预览通过对象引用读取，事实值不读取。始终读取自动化策略用于只读投影。
- `src/application/services.ts`、`src/application/workbenchService.ts`：组合根注入 `review`；新增 `getReview`（要求已解锁并绑定 actor）与 `getReviewPage`（锁定直接返回 401 锁页）。
- `src/application/workbenchPage.ts`：新增 `renderReviewPage`，展示周期/窗口/用途、确定性范围、自动化只读投影与各来源计数/条目；页面无脚本、无表单、无外部资源，所有文本转义。
- `src/ports/logger.ts`：新增命令名 `getLocalReview`。
- `src/entries/e1ReviewDemo.ts`、`package.json`：`e1:review` 离线演示，临时私有库，只打印计数、状态与布尔值。
- `test/application/localReview.test.ts`：10 项 L0 测试。

行为边界：

- 显式选择：回顾请求必须给出周期、时间窗、至少一个来源、用途和每来源上限；未选择的来源完全不读取，也不出现在视图。每日窗口最多 48 小时、每周最多 8 天；开始时刻包含、结束时刻排除。
- 事实用途门：事实必须自身允许请求用途；`semantic_summary` 等未授予用途会被排除并计数，`context_use` 可见。`suppressed` 事实同样排除并计数；事实值、来源标识与账户主体不进入视图。
- 有界与稳定：标题、收集项预览有界；`total` 与状态计数反映全部命中，`entries` 只保留前 `limit_per_source` 条并标记 `truncated`。同时间条目按主键升序，重复查询结果稳定。
- 自动化投影：按 `policy_id` 选择第一条 `local_review` 策略，复用 `profileForPolicy`；报告 `configured`/`state`、周期、每日预算、静默时段与 `quiet_now`、通知模式。未登记时 `state="unregistered"` 且 `schedule=null`。本切片不创建 occurrence、不排队、不投递。
- 工作台边界：锁定页 401 且不含回顾内容；直接 `getReview` 为 `unauthenticated`，其他本机 actor 为 `actor_mismatch`；页面 `Cache-Control: no-store`，无脚本或写表单。
- 无外部效果：视图固定 `model="none"`、`external_effects="none"`、`model_calls=0`、`connector_calls=0`；不读取真实账户、不联网、不调用模型；日志只含命令名、成功/失败码与耗时，不含标题、预览或事实值。
- 不覆盖：按自动化策略定时生成、静默/预算投递、真实本地模型摘要、手机端回顾页、跨来源语义摘要与通知。回退移除回顾契约、服务、工作台入口与演示即可回到本切片前，数据无需迁移。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过（`tsc -p tsconfig.build.json`）。
- `npx vitest run test/application/localReview.test.ts`：1 文件、10 项通过。
- `npm test`：126 文件、1233 项通过、1 项跳过，共 1234 项。本切片新增 1 文件/10 项。
- `npm run e1:review`：锁定页 401 且无泄漏；`daily` 来源计数 `commitments:1,inbox:2,facts:1`、`model=none`、模型/连接器调用 0、外部效果 none；自动化 `configured=true`、预算 2、通知 off；`semantic_summary` 排除 1 条事实；`limit=1` 时 `total=2`、`entries=1`、`truncated=true`；非法窗口与重复来源均为 `invalid_request`；解锁页 200、含范围与 Automation、无脚本；锁定后回到 401。
- `git diff --check`：通过，仅有既有 Git 行尾转换提示。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 显式来源/用途/时间窗 | 严格 `workbenchReviewInputSchema` + 纯构建 | 来源子集、重复/空来源、半开边界、48h/8d 上限 | 通过 / L0；未选来源不读取 |
| 事实用途与抑制 | `allowed_purposes` 检查与 `suppressed` 排除 | `context_use` 可见、`semantic_summary` 排除计数、停止使用排除 | 通过 / L0；事实值不入视图 |
| 有界与稳定 | `limit_per_source`、截断标记、固定排序 | 3 条限制 2 条，`total`/计数仍为 3；同时间按主键 | 通过 / L0；默认 20/上限 50 |
| 沿用预算/静默/暂停 | `buildLocalReviewAutomation` 只读投影 | 未登记 `unregistered`；登记后预算/静默/`quiet_now`/通知模式 | 通过 / L0；不排队、不投递 |
| 工作台私密边界 | 解锁检查 + 无脚本只读页 | 锁定 401/`unauthenticated`、他人 `actor_mismatch`、页面无脚本与写表单 | 通过 / L0；无新增网络入口 |
| 无模型/连接器/外部效果 | 固定常量与只读事务 | `model_calls=0`、`connector_calls=0`、`external_effects="none"`；日志无内容 | 通过 / L0；真实模型需单独授权 |
| 兼容与回退 | 无表/迁移，新增独立契约与服务 | schema 仍 30；全量 126 文件回归 | 通过 / 回退移除新入口即可 |

### 10.17 NEXT-06 切片 2：策略调度的确定性回顾摘要（2026-11-16，已实施）

背景：切片 1 能按需生成回顾，但还没有“按已登记策略、在静默/预算约束下、每个周期最多一次”的确定性摘要投递。本切片由宿主显式触发（不启动定时器、不自动重试），复用既有 Delivery/outbox 与 NEXT-07 的静默/预算纯规则，只排队低敏计数摘要；仍不调用模型/连接器，不产生外部效果。回顾配置存放在既有 `automation_policies.schedule_json`，无表/迁移变化，schema 保持 **30**。

实现文件：

- `src/contracts/review.ts`：`LocalReviewPolicyConfig`、`LOCAL_REVIEW_DIGEST_TEMPLATE_ID="local_review_digest"`、`LOCAL_REVIEW_DEEP_LINK="pi-workbench://review"`、`LocalReviewDigestArgs`、运行结果/跳过原因枚举、`LocalReviewSourceTotals`、`LocalReviewRunResult`、`LocalReviewDeliverySummary`；`LocalReviewScheduleSummary` 新增 `review` 与 `last_delivery`。
- `src/contracts/entities.ts`、`src/contracts/schemas.ts`、`src/infrastructure/sqlite/rows.ts`：`AutomationSchedule.local_review` 为可选严格配置；契约解析与行读取两侧同构校验（来源非空/去重/白名单、用途白名单、上限 1..50），旧策略缺少该字段仍可读取。
- `src/contracts/action.ts`：`LocalReviewDigestArgs` 并入 `SafeTemplateArgs` 联合。
- `src/contracts/feishu.ts`、`src/adapters/fake/feishuSimulatorChannel.ts`：`local_review_digest` 精确字段校验（引用格式、周期枚举、五个非负整数计数）；卡片只含计数与固定深链，动作仅 `private_workbench.open`。
- `src/domain/reviewSchedule.ts`：周期窗口 `[now-period, now)`、周期键（daily UTC 日期 / weekly 本 UTC 周一）、去重来源键与 `review_ref`、注册期校验 `assertAutomationScheduleForTemplate`、投递计划 `planLocalReviewDelivery`（委托 `planInboundFailureNotification`）与 `buildLocalReviewDigestArgs`。
- `src/domain/review.ts`：自动化投影增加 `review` 与 `last_delivery`；`LOCAL_REVIEW_TEMPLATE_ID` 改为从 `reviewSchedule` 导入，去除重复定义。
- `src/application/automationService.ts`：注册时执行模板级校验，`local_review` 必须携带配置且 `cadence_ms` 与周期一致；其他模板拒绝回顾配置。
- `src/application/notificationService.ts`：`queueLocalReviewNotification` 在同一事务内写 Delivery 与 outbox；静默/预算命中时写 `retry_wait` + `next_retry_at`，保留期延伸到计划投递之后。
- `src/application/reviewService.ts`：新增 `runScheduled`；门顺序 `unregistered → paused → invalid_policy → notification_off → already_queued`，前四类不读私密来源；通过后复用 `buildReview` 得到计数并排队摘要。
- `src/ports/domainStore.ts`、`src/infrastructure/sqlite/domainStore.ts`：新增 `findLatestDeliveryByTemplate` 供只读投影取最近摘要。
- `src/application/workbenchPage.ts`：Automation 分区展示回顾配置、通知模式语义与最近投递状态/计划时间，固定说明“摘要深链不含标题、预览或事实值”。
- `src/ports/logger.ts`：新增命令名 `runScheduledReview`。
- `src/entries/e1ReviewDemo.ts`：`e1:review` 增加登记、锁定宿主触发、静默顺延、relay 到点投递与重复跳过证据；`test/application/localReviewSchedule.test.ts` 9 项；`test/application/localReview.test.ts` 登记用例补上回顾配置。

行为边界：

- 注册期冻结：回顾周期、来源子集、用途与每来源上限写入策略；运行期不接受客户端临时指定来源或扩大用途。非法注册（缺配置、cadence 与周期不一致、重复/空/未知来源、越界上限、把回顾配置挂到其他模板）一律 `invalid_request`，不落策略行。
- 宿主触发与去重：`runScheduled` 不要求解锁；同策略、同周期、同周期键最多一条 Delivery，重复触发返回 `already_queued` 且计数归零；下一周期使用新的周期键可再次排队。暂停、关闭通知或非法配置只跳过并报告原因。
- 静默与预算：静默只顺延到结束后第一分钟；每日预算按计划投递日的 UTC 自然日统计，逐日顺延最多 30 天，不丢弃；顺延期间 relay 跳过、到期后正常投递，重启后由持久 Delivery 恢复。
- 私密边界：摘要载荷只有不透明 `review_ref`、周期与五个来源计数；标题、预览、事实值、来源标识与账户不进入 Delivery、outbox、通道卡片或日志。前四类跳过路径完全不读取来源正文。
- 无外部效果：模型与连接器调用为 0，不创建批准/意图/外部写；通道只生成私密工作台深链与计数卡片；宿主运行期间工作台可保持锁定，锁定页仍为 401 且不含回顾内容。
- 不覆盖：真实本地模型摘要、手机端回顾页、宿主定时器/自动重试与真实通道投递仍不在本切片，需要单独授权。回退移除 `runScheduled`、摘要写入、通道分支、页面分区与演示块即回到切片 1 行为，无数据迁移。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过（`tsc -p tsconfig.build.json`）。
- `npx vitest run test/application/localReviewSchedule.test.ts test/application/localReview.test.ts`：2 文件、19 项通过。
- `npm test`：127 文件、1242 项通过、1 项跳过，共 1243 项。本切片新增 1 文件/9 项，并更新回顾登记用例。
- `npm run e1:review`：`scheduled_first outcome=deferred`（静默顺延）、计数 `commitments:1,inbox:2,facts:1`、`model=none`/`effects=none`；锁定页 401 且宿主仍能触发；到点前 relay `skipped=1`，到点后 `delivered=1`、卡片模板 `local_review_digest`、`counts_only=true`、深链 `pi-workbench://review`；重复触发 `already_queued`。
- `git diff --check`：通过，仅有既有 Git 行尾转换提示。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 回顾配置随策略冻结 | `schedule.local_review` + 严格 schema | 契约/行读取双向解析；旧策略仍可读 | 通过 / L0；无迁移，schema 30 |
| 注册期拒绝非法配置 | `assertAutomationScheduleForTemplate` | 缺配置、cadence 错配、重复/空来源、上限 0/51、错模板 | 通过 / L0；不落策略行 |
| 每周期最多一条摘要 | 周期键 + 来源键 + 事务内复查 | 同周期重复 `already_queued`；下一周期再次排队；周日键去重 | 通过 / L0；无并发第二写 |
| 静默/预算只顺延 | 复用死信提醒纯规则 | 静默 `retry_wait`→到点 relay 投递；预算顺延到下一 UTC 日 | 通过 / L0；不丢弃、不新建第二条 |
| 低敏摘要载荷 | 全新 `local_review_digest` 模板 | 计数卡/参数键精确；canary 不进入参数、卡片或日志 | 通过 / L0；仅固定深链 |
| 工作台只读投影与锁定边界 | `review`/`last_delivery` + 页面分区 | 锁定 401；宿主锁定下仍触发；解锁页展示配置与最近投递 | 通过 / L0；不渲染 safe_args |
| 无模型/连接器/外部效果 | 固定常量与纯读取 | `model_calls=0`、`connector_calls=0`、`external_effects="none"` | 通过 / L0；真实模型需单独授权 |
| 兼容与回退 | 删除配置即回到切片 1 | 全量 127 文件回归；schema 仍 30 | 通过 / 回退移除新入口即可 |

### 10.18 NEXT-06 切片 3：手机端只读回顾页（2026-11-16，已实施）

背景：切片 1 的回顾只在已解锁本机工作台可见，切片 2 的摘要卡只带计数与固定深链。配对手机此前点开 `pi-workbench://review` 没有对应页面。本切片开放两条只读手机路由：`GET /mobile/review` 返回 JSON 视图，`GET /mobile/review/page` 返回私密页面；窗口由服务端注入时钟推导，客户端只能选择周期、来源、用途与每来源上限。不新增契约、表、字段或迁移，schema 保持 **30**。

实现文件：

- `src/application/mobileHttpHandler.ts`：`MobileHttpHandlerOptions` 新增 `clock` 与 `review`；严格查询解析只接受 `period`、`sources`、`purpose`、`limit_per_source`，拒绝未知键、重复单值键、空/重复来源、非法枚举与非正整数上限；两条路由先 `requireSession` + 设备活动状态复核，再以 `pairedDeviceActor(makeDeviceId(...))` 调用 `review.getDeviceReview`。
- `src/application/mobilePage.ts`：新增 `renderMobileReviewPage` 与三个预置组合（每日承诺与收集、每日全部来源、每周全部来源）；首页加入回顾入口；页面 `data-page="review"`，无表单、按钮与内联脚本，展示来源计数、截断、`excluded_by_purpose`、自动化状态/最近投递与固定说明。
- `src/application/workbenchPage.ts`：导出 `REVIEW_SOURCE_LABELS` 与 `describeReviewEntry`，本机页与手机页共用同一确定性条目渲染，避免两套格式漂移。
- `src/application/reviewService.ts`：新增 `getDeviceReview`，以 `requirePairedDeviceActor` 校验 `surface="paired_device"`、`user_verification="passkey"`、`verified=true`；与 `getReview` 共用 `readReview`。
- `src/application/services.ts`：`createMobileHttpHandler` 透传 `review`；`src/ports/logger.ts` 新增命令名 `getDeviceLocalReview`。
- `test/application/mobileReviewHttp.test.ts`（5 项）；`test/application/mobileHttpHandler.test.ts`、`mobileMessageHttp.test.ts`、`mobileCourseSubmissionHttp.test.ts` 的构造补上 `review`。

行为边界：

- 会话与状态：缺失/无效会话 401；会话通过后、读取来源前复核设备仍活动，冻结设备 403 `device_frozen`；请求体被忽略，仅 `GET` 命中路由。
- 服务端窗口：`localReviewWindow(period, now)` 生成尾部半开区间 `[now - period, now)`；客户端不能提交 `start_at`/`end_at`，不能回看任意历史或扩大窗口。
- 严格查询：任何非法参数返回 `invalid_request`，且不产生 `getDeviceLocalReview` 命令日志；JSON 与 HTML 共用同一解析，页面不会因参数错误渲染部分内容。
- 私密投影：JSON/HTML 复用切片 1 视图；事实只显示 `kind`/`state`/`generation`，账户只显示 `account_id`，均不含事实值、来源标识或账户主体；页面只链接预置组合，不提供任意查询表单。
- 无外部效果：模型/连接器调用为 0，不写 Delivery、不创建策略、不触发调度；日志只含命令名、成功/失败码与耗时，不含查询参数或私密正文。
- 不覆盖：真实本地模型摘要、宿主定时器/自动重试、真实通道投递与手机端任何写操作仍不在本切片。回退移除两条路由、查询解析、手机页面与 `getDeviceReview` 即回到切片 2，无数据迁移。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npx vitest run test/application/mobileReviewHttp.test.ts test/application/mobileHttpHandler.test.ts test/application/mobileMessageHttp.test.ts test/application/mobileCourseSubmissionHttp.test.ts`：4 文件、40 项通过。
- `npm test`：128 文件、1247 项通过、1 项跳过，共 1248 项；本切片新增 1 文件/5 项。
- `git diff --check`：通过，仅有既有 Git 行尾转换提示。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 仅配对设备可读 | 会话 + 设备活动复核 + `getDeviceReview` | 未认证 401；冻结 403；本机 actor 与自述设备字段被拒 | 通过 / L0；无本机越权 |
| 客户端不能定窗口 | `localReviewWindow(period, now)` | 断言 daily/weekly 窗口边界；`start_at`/`end_at` 非法键被拒 | 通过 / L0；尾部半开区间 |
| 查询严格 | 单值键/重复键/枚举/上限校验 | 未知键、缺 purpose/sources、重复、limit 0/abc/51 均 400 | 通过 / L0；零命令日志 |
| 只读且无写入 | 复用切片 1 视图与条目渲染 | 无交付、无策略行、无派发；`model_calls=0`/`connector_calls=0` | 通过 / L0；页面无表单/脚本 |
| 私密内容不外泄 | 事实/账户投影限制 + 日志白名单 | 事实值与账户主体 canary 不在 JSON/HTML/日志 | 通过 / L0；仅 `account_id` |
| 页面安全头 | `appLayout` + 手机 CSP | `no-store`、CSP、`data-page="review"`；无内联脚本 | 通过 / L0；app.js 对 review 惰性 |
| 兼容与回退 | 无契约/存储变化 | 全量 128 文件回归；schema 仍 30 | 通过 / 回退移除新入口即可 |

### 10.19 NEXT-06 切片 4：宿主触发的回顾调度循环（2026-11-16，已实施）

背景：切片 2 的 `runScheduled` 每次只处理一个 `local_review` 策略，宿主若登记了多条策略需要自己遍历并处理去重。本切片新增一个有界 tick：宿主按自己的节拍调用一次，服务在一个事务内按 `policy_id` 升序处理至多 8 条策略，逐条保留原有门顺序与持久周期去重，并返回每条的结果与下一自然周期起点。不启动 timer、不自动重试、不做指数退避，也不新增契约以外的表、字段或迁移，schema 保持 **30**。

实现文件：

- `src/contracts/review.ts`：新增 `LOCAL_REVIEW_MAX_POLICIES_PER_TICK = 8`、`LocalReviewTickEntry`（`policy_id`、`result`、可选 `next_due_at`）与 `LocalReviewTickSummary`（`policies`/`processed`/`truncated`/`queued`/`deferred`/`skipped`/`entries` 及固定的 `model`/`external_effects`/`model_calls`/`connector_calls`）。
- `src/domain/reviewSchedule.ts`：新增 `nextLocalReviewPeriodStart(period, now)`，daily 取次日 UTC 零点、weekly 取下周一 UTC 零点。
- `src/application/reviewService.ts`：抽出 `reviewPolicies`（过滤 `local_review` 模板并按 `policy_id` 升序）与 `runPolicy`（原 `runScheduled` 的单策略门顺序与排队逻辑原样搬移），新增 `runScheduledTick` 与 `runTick`；`runScheduled` 改用同一组私有方法，保持单策略语义。
- `src/ports/logger.ts`：新增命令名 `runScheduledReviewTick` 与固定事件 `review.tick`（只带 `count`）。
- `src/entries/e1ReviewDemo.ts`：新增 `scheduled_tick` 演示行。
- `test/application/localReviewTick.test.ts`（5 项）。

行为边界：

- 有界与截断：每 tick 至多处理 8 条策略，超出部分记入 `truncated=true` 并留到下一次 tick，不丢弃也不读取其来源。
- 门顺序不变：逐条仍是 `unregistered → paused → invalid_policy → notification_off → already_queued`；前四道门在读取任何私密来源前返回，暂停策略不带 `next_due_at`。
- 去重不变：同一策略同一周期仍由 `local_review:{policy}:{period}:{key}` 持久来源键去重，重复 tick 只报告 `already_queued`，不产生第二条 Delivery。
- 共享预算：多条策略仍共享同一 `local_review_digest` 模板的每日预算与静默时段，顺延到下一 UTC 日/静默结束，不丢弃。
- 摘要隐私：tick 摘要只含结果、计数、时间与不透明引用，不含回顾正文、来源标题或策略配置；日志同一约束。
- 无外部效果：不启动 timer、不自动重试、不做模型/连接器调用（`model_calls=0`、`connector_calls=0`、`external_effects="none"`）；不要求工作台解锁；配对设备 actor 仍被拒。
- 不覆盖：真实本地模型摘要、OS 定时唤醒、真实通道投递仍不在本切片。回退移除 tick 入口与两个辅助方法即回到切片 2/3 行为，无数据迁移。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- `npx vitest run test/application/localReviewTick.test.ts test/application/localReviewSchedule.test.ts`：2 文件、14 项通过。
- `npm test`：129 文件、1252 项通过、1 项跳过，共 1253 项；本切片新增 1 文件/5 项。
- `node dist/entries/e1ReviewDemo.js`：`scheduled_tick policies=1 processed=1 queued=0 deferred=0 skipped=1 truncated=false next_due_at=2026-11-17T00:00:00.000Z`。
- `git diff --check`：通过，仅有既有 Git 行尾转换提示。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 一次 tick 处理多条策略 | `runScheduledTick` + `reviewPolicies` 升序 | daily+weekly 同时排队，`next_due_at` 分别为次日/下周一零点 | 通过 / L0；顺序稳定 |
| 有界不丢失 | `LOCAL_REVIEW_MAX_POLICIES_PER_TICK` | 10 条策略 → `policies=10`/`processed=8`/`truncated=true`，剩余留待下轮 | 通过 / L0；无丢弃 |
| 门顺序与去重不变 | 复用 `runPolicy` 与持久来源键 | 重复 tick 全部 `already_queued`，无新 Delivery；暂停/关闭各返回对应原因 | 通过 / L0；单策略入口保持 |
| 共享预算与顺延 | 复用 `planLocalReviewDelivery` | 3 条策略在预算 5 下顺延到下一 UTC 日 | 通过 / L0；不丢弃 |
| 私密内容不外泄 | 摘要只含计数/时间/引用 | canary 不在摘要与 `review.tick` 日志 | 通过 / L0；无正文 |
| 无 timer/模型/连接器 | 固定常量，无调度器 | `model_calls=0`、`connector_calls=0`、`external_effects="none"` | 通过 / L0；真实模型需单独授权 |
| 兼容与回退 | 无契约外表/字段/迁移 | 全量 129 文件回归；schema 仍 30 | 通过 / 回退移除 tick 入口即可 |

<a id="next-06-review-offline"></a>

### 10.19a NEXT-06 每日与每周回顾离线闭环（2026-11-19，L0）

复用本机工作台、回顾调度轮次、持久通知队列和飞书模拟通道。用固定时钟在同一临时 SQLite 登记每日、每周和一条在调度前已暂停的回顾策略。每日、每周策略都选私密收集箱，静默设为 UTC 21:00–22:00，同一模板每日预算为一条。

| 规则 | 验证 | 结果 |
|---|---|---|
| 每日与每周采用各自窗口 | 两条合成收集项均在周窗口，只有较新一条在日窗口 | 每日摘要计数为 1，每周为 2，窗口分别为过去 24 小时与 7 天 |
| 暂停后不生成摘要 | 用模拟控制面的现有命令暂停第三条策略，再执行调度轮次 | 返回 `paused`，只为其余两条策略生成投递记录；重开库后暂停依旧生效 |
| 静默顺延与共享预算 | 在静默开始时同时触发，再逐步拨到静默结束和次日零点 | 每日摘要在静默结束后模拟投递，每周摘要因同一日预算已占用而顺延到次日；到期前没有通道调用 |
| 重启去重且新周期继续生成 | 在两个摘要均待投递时重开 SQLite 并重建服务，重复调度，然后跨到下一日与下一周 | 同周期均为 `already_queued`，通知队列保持两条并各投递一次。跨周期产生两个新记录，按已用预算继续顺延 |
| 只有低敏摘要出队 | 核对模拟通道、通知记录、调度摘要与日志 | 模型调用为零，模拟卡片展示计数和私密入口，各检查出口均无合成原文 |

[集成测试](../test/integration/localReviewAcceptance.test.ts)通过。相关回归在隔离家目录与临时数据根运行，9 个文件、104 项通过，`npm run typecheck` 通过。

```powershell
node .\node_modules\vitest\vitest.mjs run --no-cache `
  test/integration/localReviewAcceptance.test.ts test/application/localReview.test.ts `
  test/application/localReviewAccountScope.test.ts test/application/localReviewSchedule.test.ts `
  test/application/localReviewTick.test.ts test/application/mobileReviewHttp.test.ts `
  test/application/inboundFailureNotificationPolicy.test.ts test/application/feishuControlPlane.test.ts `
  test/application/scheduler.test.ts
npm run typecheck
```

改动限于测试与验收记录，无运行时变更或迁移。回退可移除本次集成测试与勾选记录。真实本地模型、系统定时唤醒和真实通道投递留待统一验收。

### 10.20 NEXT-09 切片 1：public MCP 传输生命周期与出口准备（2026-11-16，已实施）

背景：E1-f-5 的启用台账只记录“用户批准并启用某版本”，并不代表子进程已启动、连接已建立。本切片补一层显式、受控、可诊断的 public MCP 传输生命周期接缝：`start`/`stop`/`status`/`list` 四个命令加一个 `McpTransportHost` 端口，宿主负责真正的进程、命令、origin 与网络，应用层只按版本与摘要登记状态。不启动真实子进程、不发起网络、不读取宿主环境，也不把任何秘密值写入记录、状态、事件或日志；schema 保持 **30**。

实现文件：

- `src/contracts/resources.ts`：新增 `MCP_ENV_KEY_PATTERN`、`FORBIDDEN_ENV_KEY_PARTS`、`isForbiddenEnvKey` 与 `mcpEnvKeySchema`；`mcpServerSchema` 增加可选 `env_keys`（最多 32 个、去重、拒绝疑似秘密键名）；`McpRuntimeDescriptor` 增加 `env_keys`。
- `src/contracts/mcpTransport.ts`（新）：`MCP_TRANSPORT_MAX_RUNNING = 4`、单资源连接数 1、启动超时 10 s、单值 4096 字节、环境总量 16 KB；`mcpTransportStartInputSchema`（严格 `resource_id`/`version`/可选 `environment`，键须匹配模式，值 1..4096 且不含 NUL/CR/LF）、`mcpTransportRefInputSchema`、`McpTransportStatus`（含 `activation`、`stale`、`accepting_calls`、`tools`、`env_keys`、`limits`）、`McpTransportList`、`McpTransportStopResult`。
- `src/ports/mcpTransport.ts`（新）：`McpTransportStartConfig`、`McpTransportConnection`、`McpTransportHost`、`McpTransportHosts` 及 `mcpTransportKey(descriptor)`。
- `src/application/mcpTransportService.ts`（新）：`start` 依次校验目录条目（缺失 → `precondition_failed`）、lane 为 public（否则 `forbidden`）、启用台账 active 且摘要一致（否则 `precondition_failed`）、同版本幂等、残留连接需先停、全局并发上限；环境键集合须与目录 `env_keys` 精确相等；再经 `runCommandAsync` + `withTimeout` 调用宿主。`stop` 按版本匹配，失败保留 failed 记录并以 `shutdown_degraded` 报错，成功删除记录。`status`/`list` 只读，`stale` 由 `findCurrent` 复核启用漂移，`accepting_calls = running && !stale`。
- `src/application/resourceCatalog.ts`：校验 `env_keys` 重复，冻结并透传 `env_keys`。
- `src/application/resourceActivation.ts` 与 `src/ports/resourceRuntime.ts`：新增 `findCurrent(kind, resource_id)`，供传输层识别版本/摘要已漂移。
- `src/adapters/fake/fakeMcpTransport.ts`（新）：可编排 started/failed/hang 与 stop 步骤，记录 `configs`、`stopCount`。
- `src/application/services.ts`、`test/support/harness.ts`：注入 `McpTransportHosts`，暴露 `workbench.mcpTransports`。
- `src/ports/logger.ts`：命令名 `startMcpTransport`/`stopMcpTransport`/`getMcpTransportStatus`/`listMcpTransports`，事件 `resource.transport_started`/`resource.transport_failed`/`resource.transport_stopped`，白名单字段 `resource_id`。
- `src/entries/e1ResourcesDemo.ts`（新）与 `package.json` 的 `e1:resources` 脚本。
- `test/application/mcpTransportLifecycle.test.ts`（8 项）。

行为边界：

- 台账不等于已启动：只有 `start` 成功后才进入 `running`；`activation` 缺失/禁用/版本或摘要漂移只影响 `stale` 与 `accepting_calls`，不自动停止传输。
- 显式启停：`start` 对同版本重复调用幂等返回既有状态；失败记录 `failed` + `failed_code` 后抛出，重试须再次显式 `start`；`stop` 未运行或版本不符返回 `skipped`，失败保留连接供再次 `stop`。
- 环境逐键构造：只把目录声明的 `env_keys` 与本次提供的值按集合精确比对后交给宿主，应用层不保存值；键名含 `TOKEN`/`SECRET`/`PASSWORD`/`API_KEY`/`COOKIE`/`CREDENTIAL`/`PRIVATE_KEY` 等在目录校验期即拒。
- 上限有界：全局最多 4 个运行中传输（含在途 `start`），单资源 1 条连接，启动超时按 `deadline_exceeded` 记失败并补偿停止迟到连接，不重试、不换 server 重发。
- 无外部效果：不启动子进程、不发起网络、不读写宿主环境，不调用模型/连接器；记录进程内存在，重启即为 `stopped`；日志只带资源 id 与固定事件，不含环境值或工具输出。
- 不覆盖：真实进程/网络执行与真实 MCP 握手仍需单独授权与验收。回退移除四个命令、宿主端口、演示块与测试即回到 E1-f-5，无数据迁移。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- `npx vitest run test/application/mcpTransportLifecycle.test.ts`：1 文件、8 项通过。
- `npm test`：130 文件、1260 项通过、1 项跳过，共 1261 项；本切片新增 1 文件/8 项。
- `node dist/entries/e1ResourcesDemo.js`：`started state=running activation=active stale=false accepting=true host_calls=1 limit_connections=1`；`disabled_stale activation=disabled stale=true accepting=false`；`stopped outcome=stopped host_stops=1 running=0 max_running=4`。
- `git diff --check`：通过，仅有既有 Git 行尾转换提示。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 启用台账不等于进程已启动 | `McpTransportService.start` 与独立状态记录 | 未启用启动 → `precondition_failed`；启用后 `running` | 通过 / L0；无自动启动 |
| 启停显式且可诊断 | `start`/`stop`/`status`/`list` | 幂等启动宿主仅调 1 次；禁用后 `stale`，停止后 `stopped` | 通过 / L0；真实进程另行授权 |
| 环境逐键构造 | `env_keys` + 精确集合比对 + 键名黑名单 | 缺键/多键 → `invalid_request ["environment"]`；值不入状态/日志 | 通过 / L0；无宿主环境继承 |
| 版本固定与漂移 | `findCurrent` + 摘要比对 | 版本不符拒绝启动；禁用/摘要漂移 → `stale=true` | 通过 / L0；不自动换版本 |
| 上限有界 | 运行 4、单资源 1、启动 10 s、16 KB 环境 | 第 5 个启动被拒；hang 记 `deadline_exceeded` 并补偿停止 | 通过 / L0；不重试 |
| 失败语义 | failed 记录 + `shutdown_degraded` | 启动失败先记录再抛出；停止失败保留连接二次停止成功 | 通过 / L0；未知结果需核对 |
| 无进程/网络/模型 | 仅端口与 fake 宿主 | demo 与测试均为 fake；`model_calls=0`、无子进程/网络 | 通过 / L0；真实执行单列 |
| 兼容与回退 | 无契约外表/字段/迁移 | 全量 130 文件回归；schema 仍 30 | 通过 / 回退移除新入口即可 |

### 10.21 NEXT-09 切片 2：public MCP 工具调用经已启动传输（2026-11-16，已实施）

背景：切片 1 只把宿主连接登记为 `running`，没有任何调用口，无法证明“已启动”可被安全使用。本切片给同一连接增加一次受控的只读工具调用：只经运行中、未漂移的 public 传输，只允许目录白名单内的工具，参数与响应都有字节上限，超时只表示结果未知且不重试、不自动停止。仍不启动子进程、不打开网络、不做真实 MCP 握手；schema 保持 **30**。

实现文件：

- `src/contracts/mcpTransport.ts`：新增 `MCP_TRANSPORT_MAX_REQUEST_BYTES = 16 * 1024`；`mcpTransportCallInputSchema` 复用 E1-f-2 的 `publicMcpToolCallInputSchema`（工具名 + 标量/标量数组参数），`McpTransportCallResult` 复用 `PublicMcpToolResult`（资源标识、版本、工具、`content`、`byte_length`）。
- `src/ports/mcpTransport.ts`：新增 `McpTransportCallRequest`/`McpTransportCallResponse`，`McpTransportConnection` 增加 `call(request)`。
- `src/application/mcpTransportService.ts`：新增 `callTool(actor, input)`，依次校验目录条目、public lane、激活台账 active 且摘要一致、本进程同版本 `running` 连接、`accepting_calls`、工具白名单、参数 16 KB 上限；再经 `runCommandAsync("callMcpTransportTool")` + `withTimeout(…, timeout_ms)` 调用连接，校验响应为字符串且不超过 `max_response_bytes`。
- `src/adapters/fake/fakeMcpTransport.ts`：连接实现 `call`，可编排 `content`/`failed`/`hang`/`invalid` 步骤，记录 `calls`，默认返回合成文本。
- `src/ports/logger.ts`：命令名 `callMcpTransportTool`；日志字段仍只有既有白名单，不含参数或结果正文。
- `src/entries/e1ResourcesDemo.ts`：新增 `call_ok`、`call_tool_denied`、`call_stale`、`call_stopped` 四行，后者单独证明重新激活台账不会恢复已停止的传输。
- `test/application/mcpTransportCall.test.ts`（新，8 项）。

行为边界：

- 只经已启动传输：未启用、版本/摘要漂移、未启动或已停止时不调用主机，统一 `precondition_failed`；不会在调用路径上自动 `start` 或切换版本。
- 白名单与大小：工具不在启动绑定的 `tools` 内抛 `scope_denied`；参数序列化按 UTF-8 计字节，超过 16 KB 抛 `payload_too_large ["arguments"]`。两项都在调用主机前拒绝。
- 超时与响应：调用受目录 `timeout_ms` 约束，超时抛 `deadline_exceeded` 且状态仍为 `running`；响应非字符串或超过 `max_response_bytes` 抛 `connector_response_invalid`，传输不被自动停止。
- 不重试：失败、超时、非法响应都不重发、不换工具、不切换 transport；由用户决定重试或显式 `stop`。
- 隐私：结果只含资源标识、工具名、内容与字节数；不返回命令、origin、来源、环境值或凭据；日志仅记录命令名与耗时。
- 不覆盖：真实进程/网络执行、真实 MCP 握手与真实工具调用仍需单独授权与验收。回退移除 `callTool`、端口方法与演示行即回到切片 1，无数据迁移。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- `npx vitest run test/application/mcpTransportCall.test.ts test/application/mcpTransportLifecycle.test.ts`：2 文件、16 项通过。
- `npm test`：131 文件、1268 项通过、1 项跳过，共 1269 项；本切片新增 1 文件/8 项。
- `node dist/entries/e1ResourcesDemo.js`：`call_ok: tool=list_items bytes=21 host_tool_calls=1`；`call_tool_denied: scope_denied host_tool_calls=1`；`call_stale: precondition_failed host_tool_calls=1`；`call_stopped: precondition_failed host_tool_calls=1`。
- `git diff --check`：通过，仅有既有 Git 行尾转换提示。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 仅经运行中、未漂移的传输 | `callTool` 复核目录/台账/`running`/`accepting_calls` | 未启动、版本不符、禁用漂移、停止后再激活均拒绝，主机调用 0 次 | 通过 / L0；不自动启动 |
| 工具白名单 | 启动绑定的 `tools` 列表 | 非白名单工具 → `scope_denied`，主机调用 0 次 | 通过 / L0；无目录自动发现 |
| 参数有界 | `MCP_TRANSPORT_MAX_REQUEST_BYTES` = 16 KB | 32×512 字符参数 → `payload_too_large ["arguments"]` | 通过 / L0；主机调用 0 次 |
| 超时即未知 | `withTimeout(…, timeout_ms)` | `timeout_ms=100` + hang → `deadline_exceeded`，状态仍 running | 通过 / L0；不重试、不自停 |
| 响应校验 | 字符串 + `max_response_bytes` | 非字符串/超限 → `connector_response_invalid`，传输仍可调用 | 通过 / L0；失败关闭单次调用 |
| 结果与日志不泄漏 | 结果白名单字段 + 既有命令日志 | 输出 canary 不在日志；参数/结果不入日志 | 通过 / L0；无命令/origin/环境值 |
| 无进程/网络/模型 | 仍只走注入的 fake 宿主 | demo 与测试均为 fake；无子进程/网络/模型调用 | 通过 / L0；真实执行单列 |
| 兼容与回退 | 无迁移、无契约外表 | 全量 131 文件回归；schema 仍 30 | 通过 / 回退移除调用入口即可 |

<a id="next-09-synthetic-stdio"></a>

### 10.21a NEXT-09 切片 3：仓库内合成 stdio 联调（2026-11-19，已验证）

复用 `McpTransportService` 和已有的资源目录、启用台账与测试工作台。测试宿主用 Node 的绝对路径启动仓库内固定脚本，以换行分隔的 JSON-RPC 消息完成 `initialize`、`notifications/initialized` 和单一只读工具 `read_status` 的 `tools/call`。协议固定为合成条目已声明的 2025-06-18。超时后发送 `notifications/cancelled`，用同一管道的后续 `ping` 确认夹具已处理通知，再释放在途名额。显式停止关闭 stdin，等待子进程退出。参见 [stdio 传输](https://modelcontextprotocol.io/specification/2025-06-18/basic/transports)、[生命周期](https://modelcontextprotocol.io/specification/2025-06-18/basic/lifecycle)和[取消通知](https://modelcontextprotocol.io/specification/2025-06-18/basic/utilities/cancellation)。

| 规则 | 验证 | 结果 |
|---|---|---|
| 显式启停、固定资源版本与摘要 | 未启用时启动被拒绝，启用后显式启动，核对握手与进程退出状态 | 通过。仅一个子进程，退出码为 0，停止后拒绝调用 |
| 只调用白名单里的只读工具 | 先请求未声明工具，再调用 `read_status` 读取合成状态和子进程调用计数 | 通过。首次读回计数为 1，未声明工具未到达子进程 |
| 超时取消，无自动重试 | 夹具挂起第二次调用，取消后显式发起第三次查询，核对在途与子进程计数 | 通过。`deadline_exceeded`，取消一次、待处理归零、同一连接仍可用 |
| 应用按声明构造环境 | 启动前拒绝额外键，检查子进程收到声明值、父进程专用测试键缺席，核对日志 | 通过。日志未出现合成环境值 |
| Windows 子进程的实际环境 | 首轮逐键对比发现额外键。复测用合成 `USERNAME` 验证 libuv 可从父进程补值 | 应用层白名单通过，Windows 进程级精确白名单未达成。预期补入集合以 [libuv 1.51.0 的 Windows 实现](https://github.com/libuv/libuv/blob/v1.51.0/src/win/process.c#L48-L60)为依据 |

验证使用 Node.js 24.13.1，父进程测试配置和数据库指向临时目录。

- `node .\node_modules\vitest\vitest.mjs run --no-cache test/integration/mcpStdioAcceptance.test.ts`，1 项通过。
- `node .\node_modules\vitest\vitest.mjs run --no-cache test/integration/mcpStdioAcceptance.test.ts test/application/mcpTransport test/application/mcpInflightCalls.test.ts test/application/resourceCatalog.test.ts test/application/resourceActivation.test.ts test/application/resourceRuntime.test.ts`，9 个文件、70 项通过。
- `npm run typecheck` 通过。

宿主和服务脚本只在测试目录中。无依赖、配置或数据迁移，回退时移除 `test/integration/mcpStdioAcceptance.test.ts`、`test/support/mcpStdioFixture.mjs` 与本切片记录。真实进程身份、ACL、网络出口、第三方 MCP 和模型接入均未测。统一验收时，先点名 public 只读服务与工具并固定命令、版本和摘要，再实测进程身份、环境和出口，最后用已获准的服务核对握手、响应和退出。

<a id="next-09-windows-fixture-env"></a>

### 10.21b NEXT-09 切片 4：Windows 合成子进程最小环境（2026-11-19，已验证）

在同一合成 stdio 宿主中给 Windows 子进程构造独立的 `spawn.env`。对 libuv 会从父进程补入的键显式传空值，仅保留子进程启动需要的 `SYSTEMROOT` 和资源声明的合成输入。单独的启动探针显示，清空 `SYSTEMROOT` 会导致本机 Node.js 24.13.1 初始化失败。键名匹配与补值规则见 [libuv 实现](https://github.com/libuv/libuv/blob/v1.51.0/src/win/process.c#L658-L722)。

| 规则 | 验证 | 结果 |
|---|---|---|
| 子进程只收到必要的非空值 | 完成 MCP 握手和读取，只返回键名与声明的合成值 | 只有 `SYSTEMROOT` 与合成键有值。其余指定系统键为空 |
| 子进程环境独立于父进程 | 停止子进程后复查父进程的 `PATH`、`USERNAME`、`SYSTEMROOT` | 三项保持原值。原联调用例也取消了对测试进程 `USERNAME` 的临时替换 |
| 子进程按协议完成生命周期 | 同一合成脚本完成只读调用、关闭 stdin 后退出 | 正常退出，退出码为 0 |

- `node .\node_modules\vitest\vitest.mjs run --no-cache test/integration/mcpStdioAcceptance.test.ts`，2 项通过。
- `node .\node_modules\vitest\vitest.mjs run --no-cache test/integration/mcpStdioAcceptance.test.ts test/application/mcpTransport test/application/mcpInflightCalls.test.ts test/application/resourceCatalog.test.ts test/application/resourceActivation.test.ts test/application/resourceRuntime.test.ts`，9 个文件、71 项通过。
- `npm run typecheck` 通过。

改动限于合成宿主测试和夹具，无系统或用户环境设置写入，无依赖或数据迁移。回退时移除该用例和相关报告字段即可。真实服务的必要环境键、进程身份、文件权限和网络出口待统一验收。

<a id="next-09-synthetic-https"></a>

### 10.21c NEXT-09 合成 public MCP HTTPS 验收（2026-11-19，L0）

在临时库登记同一 public MCP 资源的两个版本。每个注入宿主从其登记版本取得固定 HTTPS origin，并用进程内 `Request` 和 `Response` 将调用交给合成连接。仅批准和启动第一个版本。使用测试计时器验证超时取消。

| 规则 | 验证 | 结果 |
|---|---|---|
| 固定 HTTPS origin 与资源版本 | 在启动与调用输入里尝试指定另一个 origin，请求未启用版本，并在批准工具的参数里传入另一个 origin | 顶层地址覆盖与未启用版本被拒绝。启动绑定已批准版本、摘要和工具。工具参数仍作为数据传递，所有请求都只指向已批准版本对应的固定地址 |
| 只调用白名单中的工具 | 分别调用 `read_status` 和未声明的工具 | 前者返回合成内容，后者返回 `scope_denied`，未到达替身 |
| 超时取消且不自动重试 | 挂起一次调用，推进测试计时器，再发起下一次明确调用 | 返回 `deadline_exceeded`，取消到达 HTTP 请求和底层替身。结算后在途归零，同一连接可继续使用，没有补发超时请求 |
| 停用立即阻断调用 | 先停用资源，再显式停止传输，分别尝试调用 | 停用后连接不可调用，显式停止只调用一次，两个阶段都无新增请求 |
| 状态与日志保持低敏 | 检查传输状态和日志 | 未出现合成 origin 或工具结果标记 |

隔离测试家目录中，9 个测试文件共 70 项通过，其中新增 1 项合成 HTTPS 联调。

```powershell
node .\node_modules\vitest\vitest.mjs run --no-cache `
  test/integration/mcpHttpsAcceptance.test.ts test/application/mcpTransport `
  test/application/mcpInflightCalls.test.ts test/application/resourceCatalog.test.ts `
  test/application/resourceActivation.test.ts test/application/resourceRuntime.test.ts
npm run typecheck
npm run build
```

本批只增加测试和验收记录，回退无需数据迁移。合成 MCP 握手见 [§10.21d](#next-09-synthetic-https-handshake)，合成重定向验收见 [§10.21e](#next-09-synthetic-https-redirect)。真实网络、TLS、重定向及与真实服务握手留待统一验收。

<a id="next-09-synthetic-https-handshake"></a>

### 10.21d NEXT-09 合成 public MCP HTTPS 握手（2026-11-19，L0）

在合成 HTTPS 宿主中用进程内 `Request` 和 `Response` 交换 JSON-RPC `initialize`、`notifications/initialized` 与 `tools/call`。资源登记固定协议版本 `2025-06-18`。模拟服务可返回匹配版本或另一个版本，验证宿主对响应版本的判断。

| 规则 | 验证 | 结果 |
|---|---|---|
| 版本匹配才完成初始化 | 服务返回登记版本，检查初始化消息顺序、后续请求的 `MCP-Protocol-Version` 和工具调用 | 先完成 `initialize`，再发送 `notifications/initialized`。随后传输进入 `running`，可调用白名单中的 `read_status` |
| 版本不符拒绝启动与调用 | 服务返回 `2025-03-26`，继续请求启动及已列入白名单的工具 | 启动返回 `connector_response_invalid`，传输状态为 `failed`，`accepting_calls=false`。只收到 `initialize`，未发送初始化完成通知，底层工具调用为零 |

在隔离测试家目录中运行，HTTPS 定向 2 项通过，相关回归 10 个测试文件共 73 项通过。

```powershell
node .\node_modules\vitest\vitest.mjs run --no-cache `
  test/integration/mcpHttpsAcceptance.test.ts test/integration/mcpStdioAcceptance.test.ts `
  test/application/mcpTransport test/application/mcpInflightCalls.test.ts `
  test/application/resourceCatalog.test.ts test/application/resourceActivation.test.ts `
  test/application/resourceRuntime.test.ts
npm run typecheck
npm run build
```

本批只更新合成测试宿主和证据记录，回退无需数据迁移。真实网络、TLS 和真实服务握手留到统一验收。

<a id="next-09-synthetic-https-redirect"></a>

### 10.21e NEXT-09 合成 public MCP HTTPS 跨 origin 重定向（2026-11-19，L0）

复用合成 HTTPS 握手夹具。宿主用 `redirect: "manual"` 构造请求，收到 3xx 后在读取响应正文之前返回 `scope_denied`。用进程内 `Response.redirect` 返回指向另一个合成 origin 的 `Location`，以夹具记录的完整请求序列核对去向。

| 规则 | 验证 | 结果 |
|---|---|---|
| 初始化期间的跨 origin 重定向被拒绝 | `initialize` 返回 307，再尝试调用白名单工具 | 启动失败，状态为 `failed`，后续工具调用被拒绝；仅向原地址发起一次初始化，目标收到零请求 |
| 工具调用期间的跨 origin 重定向被拒绝 | 正常初始化后，`tools/call` 返回 308 | 该次调用返回 `scope_denied`，底层工具调用为零，在途归零并可显式停止；所有请求留在原地址，目标收到零请求 |
| 重定向目标不进入安全日志 | 检查两场景命令日志 | 未出现 `Location` 中的目标地址 |

在隔离测试家目录中运行，HTTPS 定向 4 项通过，相关回归 10 个测试文件共 75 项通过。

```powershell
node .\node_modules\vitest\vitest.mjs run --no-cache `
  test/integration/mcpHttpsAcceptance.test.ts test/integration/mcpStdioAcceptance.test.ts `
  test/application/mcpTransport test/application/mcpInflightCalls.test.ts `
  test/application/resourceCatalog.test.ts test/application/resourceActivation.test.ts `
  test/application/resourceRuntime.test.ts
npm run typecheck
npm run build
```

本批只更新合成宿主与验收记录，回退无需数据迁移。本机 TLS 和真实 HTTP 客户端的重定向行为见下一节，正式网络出口留到统一验收。

<a id="next-09-loopback-https"></a>

### 10.21f NEXT-09 Windows 回环 HTTPS 联合验收（2026-11-20）

在 Windows 上用 Node.js `v24.13.1` 临时监听两个 `127.0.0.1` 端口。客户端用已安装的 Undici `8.12.3`，将测试域名显式解析到回环地址，信任范围限于该客户端。沿用仓库的合成证书和应用层 `McpTransportService`，由一次性 HTTPS 夹具实现测试端到端传输。

| 规则 | 现场验证 | 结果 |
|---|---|---|
| 校验证书和主机名 | 分别通过可信测试证书、空信任链、错误证书主机名连接 | 正常连接协商 TLS 1.3。其余两次在 TLS 阶段拒绝，服务收到零 HTTP 请求 |
| 固定 origin、协议版本和工具白名单 | 核对初始化及后续协议头；另让服务返回不匹配的版本，尝试调用未列工具及指定其他 origin | 正常完成 `2025-06-18` 握手并读取合成状态。版本不匹配仅发出初始化请求，未列工具和替换 origin 均未发请求 |
| 跨 origin 重定向不跟随 | 初始化返回 307，工具调用返回 308，均指向另一个回环端口 | 两次都返回 `scope_denied`。目标端口记录零 TLS 握手、零 HTTP 请求 |
| 超时取消、停用与停止 | 留置一次工具响应，随后显式停用并停止传输 | 超时请求只发一次，服务观察到未完成响应的连接关闭，在途计数归零。停用后和停止后均无新请求 |
| 清理并复核 | 关闭测试客户端和两个监听，再连接原端口并复查进程 | 两端均返回 `ECONNREFUSED`，未发现测试监听或进程残留。临时脚本、库和隔离家目录已删除 |

两端合计只有原端点的 8 条 HTTP 请求，测试域名和合成返回值均未出现在应用安全日志。现场以隔离目录运行 `node --experimental-transform-types .private-data/next09-tls-a73f04/accept.mjs`，退出码 0。另复跑上一节的 Vitest 命令，10 个文件、75 项通过。无生产代码、依赖或系统证书库改动。正式 HTTPS 宿主、真实服务和部署网络出口仍待验收。

<a id="next-09-pi-https-host"></a>

### 10.21g NEXT-09 使用 Pi 原生 public MCP HTTPS 宿主（2026-11-21，L0）

`createPiMcpHttpsHost` 接入现有 `McpTransportHost` 端口。固定地址由组合根提供，必须属于目录登记的 HTTPS origin，启动绑定同一资源、版本和摘要。握手、请求关联、JSON/SSE 解析和会话关闭由 Pi 的 `McpClient` 与 `StreamableHttpTransport` 处理。`@earendil-works/pi-mcp` 原已随 Pi 1.5.2 锁定，此次显式声明同一版本。启停权限、工具白名单和结果大小继续由 `McpTransportService` 执行，结果仍为纯文本。

| 规则 | 合成验证 | 结果 |
|---|---|---|
| 使用已启用的固定版本和地址 | 注入跨 origin 地址或不符摘要，未启用时启动，再比较匹配和不匹配的握手 | 地址、摘要和启用状态不符时零请求。固定版本可调用，协议不符时不确认初始化，零工具调用 |
| 请求只到固定地址 | 初始化收到 307，工具调用收到 308，尝试调用未列工具 | 重定向拒绝，目标零请求。工具白名单继续生效 |
| 单次取消并等待本地收尾 | 模拟底层收到取消后延迟结算，再经同一连接读取 SSE | 原请求中止并发出取消通知，在途数结算后归零。后续请求仍能读取，结果到达后关闭本地 SSE 流 |
| 停止后拒绝调用 | 禁用资源并停止已初始化的会话 | 停用后零工具请求，停止时向固定地址关闭 MCP 会话 |

传输只对明确注入的资源可用。本批用进程内合成 `fetch` 替换原测试的手写客户端。无监听、默认配置、Magpie 或桌面 Pi 配置改动。真实服务、部署 TLS/出口和 Magpie 项目联动未测。无数据迁移，移除适配器与同版直接依赖声明即可回退。

本批复用 §10.21e 的回归命令，10 个文件、76 项通过，`npm run typecheck` 和 `npm run build` 通过。

<a id="next-09-public-mcp-host-config"></a>

### 10.21h NEXT-09 显式 public MCP 配置与本机终端入口（2026-11-21，L0）

工作台宿主装配 `public_mcp` 中点名的 HTTPS 服务，沿用同一资源目录和启停台账。终端可列示、启用、调用及停用。启用摘要覆盖资源版本、完整地址和其他声明参数。使用 `call` 时才建立连接，通过 Pi 1.5.2 MCP 适配器向已启用、已登记工具发送一次请求，然后关闭会话。

| 规则 | 验证 | 结果 |
|---|---|---|
| 配置限于明确登记的 public HTTPS | 合成配置试用 HTTP、带凭据和查询参数的地址及 `lane: private` | 配置校验拒绝。旧配置仍可启动，不自动加载任何 MCP |
| 只有已启用配置与工具才调用 | 跨命令重开库，检查未启用、未列工具、同 origin 路径变化、正常工具 | 三种拒绝均零请求。正常调用一次并关闭 MCP 会话 |
| 撤回原版本停止后续调用 | 从配置移除该服务后撤回，随后使用原配置尝试调用 | 已撤回，后续零请求 |

用进程内合成响应执行，未读平台凭据、未开监听。无表或迁移，关闭本批能力可移除 `public_mcp` 配置项。public Pi 自主工具调用、Magpie 项目导入和真实服务验收待续。命令与示例见 [宿主说明](PERSONAL_AGENT_HOST.md#本机-public-mcp)。

定向回归 8 个文件、38 项通过。`npm run typecheck` 和 `npm run build` 通过。构建产物的 `--public-mcp` 入口使用临时配置与进程内合成响应走通 `list`、`enable`、`call`、`disable`。

```powershell
node .\node_modules\vitest\vitest.mjs run --no-cache `
  test/integration/personalAgentPublicMcp.test.ts test/integration/personalAgentHost.test.ts `
  test/integration/personalAgentModelPreflight.test.ts test/integration/mcpHttpsAcceptance.test.ts `
  test/application/mcpTransport
```

<a id="next-09-public-mcp-conversation"></a>

### 10.21i NEXT-09 本机 public Pi 对话使用 public MCP（2026-11-21，L0）

`personal-agent:public-chat` 复用 Pi 的 public 会话创建、恢复和宿主工具注册。每次开始时按当前资源启用台账生成可选工具，Pi 根据请求决定是否调用。参数复用已有的标量和标量数组契约。同一次提问内连接按需创建、复用，退出时由本机命令统一关闭。手机私密会话仍使用现有宿主工具。

| 规则 | 验证 | 结果 |
|---|---|---|
| 有需要时才连公开来源 | 不用工具的首问，继续原 Pi 会话后选择已启用工具两次 | 首问零连接。后续两个工具结果进入 Pi，同一连接握手一次、关闭一次 |
| 工具范围以当前启用状态为准 | 同轮尝试未列工具，再停用资源并恢复原会话 | 两次尝试均在本机失败，对 MCP 服务零请求 |
| 通用请求不构造私密或手机环境 | 使用临时目录运行命令并检查私密工作目录 | 未创建私密工作目录，无手机监听 |

验收使用真实 Pi SDK 和合成模型、合成 HTTPS 服务。模型自主选择意图的真实表现、部署出口和第三方服务留待统一验收。无表或迁移，停用资源即可撤回后续工具调用。见 [宿主说明](PERSONAL_AGENT_HOST.md#本机通用对话)。

定向回归 7 个文件、20 项通过，`npm run typecheck` 和 `npm run build` 通过。构建产物通过合成 OpenAI 兼容流式响应和 MCP 响应，验证请求包含工具声明、读取结果进入模型以及 `--session` 恢复。

```powershell
node .\node_modules\vitest\vitest.mjs run --no-cache `
  test/integration/personalAgentPublicMcp.test.ts test/integration/publicProviderChatOnly.test.ts `
  test/integration/publicProviderReadOnly.test.ts test/integration/publicProviderWorkspaceWrite.test.ts `
  test/integration/personalAgentHost.test.ts test/integration/mcpHttpsAcceptance.test.ts `
  test/application/mcpTransportCall.test.ts
```

<a id="next-09-project-mcp-config"></a>

### 10.21j NEXT-09 引用 Magpie 管理的 Pi 项目 MCP（2026-11-21，L0）

工作台可以从指定项目 `mcp.json` 的 `mcpServers` 中按名读取 HTTPS 地址。格式校验复用 Pi 1.5.2 MCP 配置解析器。工作台继续保存协议版本、工具白名单、预算和启用记录。源服务器名及完整规范化地址进入批准摘要。文件每次本机命令读取一次，本机配置不必另外维护同一地址。见 [Magpie 项目资源](https://github.com/yetone/magpie/blob/main/docs/subsystems/library.md)。

| 规则 | 合成验证 | 结果 |
|---|---|---|
| 仅使用所选项目服务 | 让同一项目文件含所选 HTTPS 服务和另一个 stdio 条目 | 只连接所选地址，其他条目未进入目录，源文件内容保持一致 |
| 源项目停用和变更影响后续调用 | 禁用所选条目、变更路径、删除项目文件后分别调用 | 停用、路径变更未启用及文件缺失时均无请求。显式启用变更后只向新地址请求 |
| 本轮公开链路只接受无认证 HTTPS | 用带合成认证头的服务声明替换所选条目 | 该项不可用，输出未泄漏认证头，直接配置的其他 MCP 仍可列示 |
| 兼容已有直接配置 | 检查旧直接条目的批准摘要，在源文件缺失后撤回曾启用的项目服务 | 直接条目摘要保持兼容，项目批准仍可撤回 |

本机 Magpie 可以识别项目管理命令，实际仓库尚未登记为 Magpie 项目。仅用临时合成项目文件和进程内响应验证。Magpie 配置、桌面 Pi 配置和真实服务均未修改，无监听、依赖升级或数据库迁移。移除项目引用即可回到原有直接配置。见 [宿主说明](PERSONAL_AGENT_HOST.md#引用-magpie-管理的项目-mcp)。

定向回归 6 个文件、40 项通过。`npm run typecheck`、`npm run build` 通过。

```powershell
node .\node_modules\vitest\vitest.mjs run --no-cache `
  test/integration/personalAgentPublicMcp.test.ts test/integration/personalAgentHost.test.ts `
  test/integration/personalAgentModelPreflight.test.ts test/integration/mcpHttpsAcceptance.test.ts `
  test/application/resourceCatalog.test.ts test/application/resourceActivation.test.ts
```

<a id="next-09-private-mcp"></a>

### 10.21k NEXT-09 private Pi 使用宿主准入的 private MCP（2026-11-21，L0）

private Pi 现在可以接入宿主显式配置的私密 MCP。`private_mcp` 与 `public_mcp` 分开维护目录、启用台账和传输；服务地址接受固定 HTTPS，或本机 Magpie 使用的回环 HTTP。宿主启动时启用当前配置，并把已激活服务中的白名单工具交给 `read_private_mcp`。模型仍只接收用户自然语言，自主选择是否调用及选择哪个已登记工具。

| 规则 | 合成验证 | 结果 |
|---|---|---|
| 只接入显式私密配置 | 直接配置回环 Magpie 路径，并另用项目文件按名引用同一服务 | 目录、摘要和工具面只包含显式配置项；普通 HTTP 非回环地址被拒绝 |
| 模型自主选择但不可绕过白名单 | 真实 Pi SDK 1.5.2 + faux provider 发起自然语言请求，同时尝试未列工具 | Pi 调用一次已列工具；未列工具在参数枚举校验失败，MCP 服务只收到一次合法调用 |
| private 数据不进入公共 lane | 检查 private/public model runtime 调用次数并关闭宿主 | private 模型完成两轮工具循环，cloud provider 调用 0 次，结束时关闭 MCP 会话 |
| 结果按不可信资料处理 | 合成工具返回私密文本，模型只得到参考资料能力 | 不产生批准、账户权限或外部动作；工具正文不进入进度事件 |

实现复用 Pi 1.5.2 的 MCP 客户端与项目配置解析，没有另写 MCP 协议。私密 Pi 仍使用空 ResourceLoader，不自动发现桌面 Extensions、Skills、项目 `.pi` 或 Qoder 工具；只有宿主声明的 `private_mcp` 转化为固定 custom tool。真实 Magpie、带认证网关、平台权限和手机本地模型按统一验收补测。

同一批资源与宿主回归最终为 8 个文件、68 项通过，覆盖 private MCP、public MCP、传输生命周期、真实 Pi SDK 手机请求和工具阶段映射。

Node.js 24.13.1 下全量 `npm test -- --testTimeout=20000` 为 235 个文件、2046 项通过、1 项跳过；`npm run typecheck`、`npm run build` 与 `git diff --check` 通过。默认期限的全量运行曾有一个既有 Windows 脚本测试因并行负载超时，该文件单独复跑 23 项通过。

```powershell
node .\node_modules\vitest\vitest.mjs run --no-cache `
  test/integration/personalAgentPrivateMcp.test.ts `
  test/application/resourceCatalog.test.ts `
  test/application/resourceActivation.test.ts `
  test/application/mcpTransportLifecycle.test.ts `
  test/integration/personalAgentPublicMcp.test.ts `
  test/integration/gate03MobilePi.test.ts `
  test/adapters/piEvents.test.ts `
  test/application/mobileAgentRequestHttp.test.ts
```

<a id="next-09-authenticated-magpie-gateway"></a>

### 10.21l NEXT-09 带认证的 Magpie 网关（2026-11-21，L0）

[Magpie 文档](https://github.com/yetone/magpie/blob/main/docs/reference.md)确认远端 MCP 路由器使用 `/mcp/magpie/hub` 或 `/mcp/magpie/hub/{agent}`，远端调用以 `Authorization: Bearer <gateway-key>` 认证，并可用 `GET /v1/magpie/limit` 读取当前密钥自身的限制。本切片复用 Pi 1.5.2 的 `StreamableHttpTransport` 固定 header 与 `McpClient` 握手，没有另写协议。

`private_mcp` 的直连或项目服务声明可增加 `auth: { type: "magpie_gateway_key", token_env: "MAGPIE_GATEWAY_KEY" }`，且只适用于 HTTPS 端点。宿主只保存变量名并从显式 secret resolver 取一次值，注入 `Authorization` header；资源摘要绑定认证类型与变量名，不绑定密钥正文。每次启动先以 10 秒期限请求网关 `/v1/magpie/limit`，只接受同 origin、无重定向的 JSON 对象响应。变量缺失、401、403、429、重定向、不可达或无效响应均失败关闭，MCP `initialize` 与 `tools/call` 都不发生。

| 规则 | 合成验证 | 结果 |
|---|---|---|
| 密钥只在宿主内存解析 | 配置序列化后检查本地 canary | JSON 只有 `MAGPIE_GATEWAY_KEY` 变量名，不含合成密钥 |
| 预检先于 MCP | 缺失变量与撤销密钥各执行一次启动 | 缺失变量零请求；撤销密钥只请求 `/v1/magpie/limit`，MCP 初始化与工具调用为 0 |
| 认证贯穿连接 | 正确密钥完成预检、初始化，再由真实 Pi SDK 1.5.2 + faux provider 自主选择一次白名单工具并 DELETE 关闭 | 每个请求均携带同一 Bearer header，工具只调用一次，cloud provider 调用 0 次 |
| 本地和远端权限共同生效 | 本地目录只登记 `search_group_messages` | 未列工具仍在本机拒绝；网关密钥自己的服务/工具限制继续由 Magpie 执行 |

本轮无表、迁移或依赖升级，不启动监听、不连接真实 Magpie、不读取真实密钥。真实网关、Tailscale/证书、密钥轮换和手机模型表现按统一验收补测。验证命令与结果：

```powershell
npm run typecheck
node .\node_modules\vitest\vitest.mjs run --no-cache `
  test/integration/personalAgentPrivateMcp.test.ts
```

`typecheck`、`build` 与 `git diff --check` 通过；定向文件 3 项通过。Node.js 24.13.1 下全量 `npm test -- --testTimeout=20000` 为 235 个文件、2047 项通过、1 项跳过。

<a id="mcp-agent-tool-discovery-offline"></a>

### 10.21m NEXT-09 MCP 工具说明与输入 schema 发现（2026-11-21，L0）

此前的 `read_private_mcp` / `read_public_mcp` 已允许 Pi 自主选择宿主准入的工具并填写参数，但模型只看到 `resource_id/tool` 枚举，复杂工具的说明和输入 schema 留在 MCP 服务端，容易产生错误猜测。本切片复用 Pi MCP 客户端已有的分页 `tools/list` 与 `normalizeMcpInputSchema`，没有新增第二套 MCP 协议或工具目录。

当前 active 资源存在时，模型工具面增加 `discover_public_mcp_tools` 或无参数 `discover_private_mcp_tools`。工具启动相应传输，读取实际工具元数据后再次按启动白名单过滤，只返回 `{name,title?,description?,input_schema}`；单个来源失败只记录稳定错误码，其他已准入来源仍可发现。输入 schema 规范化为带 `properties` 的对象 schema，结果整体受资源 `max_response_bytes` 限制。说明和 schema 仍作为外部不可信参考资料，不能授予批准、账户权限或外部写。

| 规则 | 合成验证 | 结果 |
|---|---|---|
| 模型能看到真实参数契约 | 合成 MCP 同时返回允许工具和未登记删除工具，真实 Pi SDK 1.5.2 + faux provider 先调用发现、再调用允许工具 | 发现结果含允许工具说明与 query/limit schema，不含未登记删除工具；随后单次调用成功 |
| 白名单不因远端列表扩大 | MCP `tools/list` 返回额外工具 | 宿主连接层与服务层均按启动白名单过滤，额外工具仍无法调用 |
| 认证贯穿发现 | 带 Magpie Bearer 的合成网关执行预检、初始化、`tools/list`、调用与关闭 | 每个请求均携同一认证 header，cloud provider 调用 0 次 |
| 发现本身无业务副作用 | 使用真实临时 SQLite 与手机请求链路 | 不写 Inbox、计划、批准或台账，不调用真实平台；schema 保持 **41** |

回退可移除发现工具和连接端口的可选 `listTools`，保留已配置 MCP 的直接调用行为。无迁移，不启动监听，不连接真实 Magpie。定向验证：

```powershell
npm run typecheck
node .\node_modules\vitest\vitest.mjs run --no-cache `
  test/integration/personalAgentPrivateMcp.test.ts `
  test/integration/personalAgentPublicMcp.test.ts `
  test/application/mcpTransportLifecycle.test.ts `
  test/application/mcpTransportCall.test.ts
```

结果：`typecheck`、`build`、`git diff --check` 通过；定向 4 个文件、25 项通过；Node.js 24.13.1 全量 235 个文件、2047 项通过、1 项跳过。真实 Magpie 工具说明、平台权限、网关额度与手机模型表现仍按统一验收补测。

### 10.22 NEXT-08 切片 1：按服务的认证适配清单与离线就绪核对（2026-11-16，已实施）

背景：E1-c-1 已能运行合成认证会话，但真实服务接入前缺少“该服务按读/写用途需要哪些策略声明”的前置清单；直接接真实网络会把清单错误与真实认证混在一起。本切片新增宿主静态声明 + 纯评估 + 只读核对，只比较已登记的连接器 manifest 与已注入的策略声明，不调用策略方法、不读凭据、不打开网络、不写数据库；schema 保持 **30**。

实现文件：

- `src/contracts/authAdapter.ts`：`AuthAdapterProfile` 严格 schema（service/connector/auth_kind/purpose/strategy、`bounded_read_only` 或 `write_readback`、challenge/session 上限、`refresh_required` 与最小刷新余量）；`AUTH_ADAPTER_BLOCKERS` 固定顺序；`AuthAdapterReadinessView` 固定 `real_execution="not_run"`。响应形态与用途不一致、刷新余量不自洽在构造期 `invalid_request`。
- `src/domain/authAdapter.ts`：按用途推导必需能力（read：begin/complete/verify_subject；write 另加 revoke）、比较 descriptor/effective capability、TTL 上限、刷新能力与余量、传输与重复清单，输出稳定 blockers 与 `missing_capabilities`。
- `src/application/authAdapterReadinessService.ts`：构造期校验清单与策略标识唯一；`list(actor)` 仅本机已解锁工作台可读，按 service/connector/purpose/profile 排序，返回 ready/blocked 计数；能力以声明与实际方法的交集为准。
- `src/application/connectorRegistry.ts`：新增只读 `find`，让就绪核对区分“未注册”与抛错，不改变 `require`/`assertCapability`/`assertHost`。
- `src/application/services.ts`：`createAuthAdapterReadinessService`。
- `src/ports/logger.ts`：命令名 `getAuthAdapterReadiness`，只记录命令与耗时。
- `src/entries/e1AuthDemo.ts` + `npm run e1:auth`：合成清单演示。
- `test/domain/authAdapter.test.ts`（7 项）、`test/application/authAdapterReadiness.test.ts`（5 项）。

行为边界：

- 只做声明核对：`ready` 只表示清单与当前策略声明自洽；`synthetic_transport` 使任何合成策略都不能被报告为真实适配就绪。`real_execution` 恒为 `not_run`。
- 读写分离：一条清单只覆盖一个用途；同一 `service + connector_id + purpose` 重复声明时双方记 `duplicate_profile`，不能用读取清单代表写入能力。
- 能力/期限/刷新：缺失必需能力记 `capability_missing`；`refresh_required` 时缺 `refresh` 记 `refresh_missing`，余量低于清单下限记 `refresh_margin_insufficient`；策略 TTL 超过服务上限记 `session_ttl_exceeded` / `challenge_ttl_exceeded`。服务不设全局固定刷新时长。
- 绑定一致性：连接器未注册、service/auth_kind 漂移、策略未注册或 auth_kind 漂移分别给出稳定 blocker；检查顺序固定，便于比较。
- 隐私与出口：视图不含账号、主体、凭据标识、scope 或策略方法；服务不读 SecretStore、不调用连接器/网络/模型，不写账户/凭据/活动/Delivery；测试中策略计数器全为 0。
- 不覆盖：把认证会话接入邮件/课程/social/message 派发、按真实服务核验 subject/期限/刷新/撤销、真实认证执行仍待后续切片与 GATE-02/GATE-04；本批不新增表或迁移。回退移除新契约/评估/服务/命令名/演示即可回到 E1-c-1。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- `npm test -- test/domain/authAdapter.test.ts test/application/authAdapterReadiness.test.ts`：2 文件、12 项通过。
- `npm test`：133 文件、1280 项通过、1 项跳过，共 1281 项；本切片新增 2 文件/12 项。
- `npm run e1:auth`：`summary: ready=1 blocked=3 real_execution=not_run`；`adapter: course-read-v1 … blockers=unknown_connector`；`email-read-v1 … state=ready`；`email-write-v1 … blockers=synthetic_transport`；`social-read-v1 … blockers=capability_missing missing=verify_subject`；`strategy_calls: total=0`；`store_counts: accounts=0 credentials=0`；`invalid_profile: invalid_request`。
- `git diff --check`：通过，仅有既有 Git 行尾转换提示。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 按服务与用途分别声明 | `AuthAdapterProfile` + 三元组重复检测 | 读写分离；重复三元组双方 `duplicate_profile` | 通过 / L0；不自动推导写入能力 |
| 必需能力按用途 | `requiredAuthAdapterCapabilities` + 声明/实现交集 | 读缺 `verify_subject`、写缺 `revoke` → `capability_missing` | 通过 / L0；不调用策略方法 |
| 期限由服务给出 | challenge/session 上限 + 清单最小刷新余量 | TTL 越界、缺刷新、余量不足分别阻断 | 通过 / L0；无全局固定时长 |
| 合成不等于真实就绪 | `transport !== "network"` | 合成策略写/读清单均 `synthetic_transport` | 通过 / L0；真实执行单列 |
| 绑定一致性 | 注册表 `find` + 策略映射 | 未注册连接器/策略、service/auth_kind 漂移均有稳定 blocker | 通过 / L0；不改注册表权限入口 |
| 只读与隐私 | 仅比较声明；`runCommand` 日志 | 策略计数 0；日志无连接器/策略标识；无账号/凭据读写 | 通过 / L0；真实认证另授权 |
| 兼容与回退 | 无迁移、无新表 | 全量 133 文件回归；schema 仍 30 | 通过 / 回退移除新入口即可 |

### 10.23 NEXT-08 切片 2：认证会话接入统一派发复核（2026-11-16，已实施）

背景：切片 1 只提供静态适配清单，派发仍不知道“本进程是否有一份可用于写的服务认证会话”。本切片在既有 `DispatchReadiness` 上增加可选写授权门：在目标前置检查、最终预览与摘要比较之后、写意图之前，比较账户状态、连接器 `auth_kind` 与 `AccountAuthService` 的只读会话投影。门不执行认证、不读令牌、不调用策略、不写数据库；默认组合不注入，既有派发行为不变；schema 保持 **30**。

实现文件：

- `src/contracts/dispatchAuth.ts`：固定顺序的 `DISPATCH_AUTH_BLOCKERS`（未登记连接器 → 缺写会话 → 认证方式不符 → 合成传输 → 会话未就绪 → 主体未核对 → 账户阻断 → 令牌过期）与 `DispatchAuthCheck`。
- `src/domain/dispatchAuth.ts`：纯评估。只考虑 `purpose="write"`；多候选按传输（network 优先）、状态（ready → pending → needs_user_action → reauth_required → revoked）、`strategy_id`、`session_id` 确定性选择。
- `src/application/dispatchAuthGate.ts`：`createDispatchAuthGate({ deps, registry, auth })`；账户缺失直接报告 `account_blocked`，不调用会话来源；`assertWriteAuthorized` 未授权时统一抛 `reauth_required`。
- `src/application/accountAuthService.ts`：新增只读 `sessionsForAccount(accountId)`，复用既有投影，不返回令牌、主体原文或凭据标识。
- `src/application/dispatchReadiness.ts`：`assertReady` 增加 `accountId`，新增可选 `authGate`；门在摘要一致之后执行。
- 四个派发复核点传入计划账户：`actionService`（邮件）、`courseUploadDispatchService`、`courseSubmissionDispatchService`、`socialReactService`；各自预检、事务内 CAS 与 intent-before-call 不变。
- `src/application/services.ts`：`createDispatchAuthGate`；`package.json` 新增 `e1:dispatch-auth`；`src/entries/e1DispatchAuthDemo.ts` 演示。
- `test/domain/dispatchAuth.test.ts`（10 项）、`test/application/dispatchAuthGate.test.ts`（6 项）。

行为边界：

- 读写分离：读会话就绪不会派生写授权，缺写会话语义为 `write_session_missing`；会话 `auth_kind` 必须与 manifest 一致，否则 `auth_kind_mismatch`。
- 合成与真实：`transport="synthetic"` 一律阻断，即使状态 ready、主体已核对；`authorized=true` 只表示认证会话可用，不代表真实远端认证已发生。
- 失败关闭：认证门失败抛 `reauth_required`，不写意图、不消费批准、不调用连接器；成功也不创建批准或消费 nonce。门不替代各台账的能力门、批准绑定、载荷摘要与账户检查。
- 期限与主体：令牌必须存在且未过期（会话服务已把过期会话降为 `reauth_required` 并清除令牌，因此同时报告 `session_not_ready` 与 `token_expired`）；主体必须 `verified`。
- 确定性：阻断顺序固定；候选选择不依赖注册或插入顺序，避免同一状态下结果漂移。
- 隐私与出口：`check` 只含布尔与枚举；新增命令不产生新日志字段，派发日志仍只记录命令名、台账标识与稳定 code；演示不打印令牌、主体、收件人或正文。
- 不覆盖：真实认证执行、真实 subject/期限/刷新/撤销核验、把门设为默认强制、消息派发接入该复核接口，均不在本切片；本批无迁移、无新表。回退移除门、`accountId` 实参与演示即回到 §8.26–8.27 描述的既有统一复核。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过（随演示脚本）。
- `npx vitest run test/domain/dispatchAuth.test.ts test/application/dispatchAuthGate.test.ts test/application/emailDispatchReadiness.test.ts`：3 文件、19 项通过。
- `npm test`：135 文件、1296 项通过、1 项跳过，共 1297 项；本切片新增 2 文件/16 项。
- `npm run e1:dispatch-auth`：`check_before_auth: authorized=false blockers=write_session_missing`；`dispatch_without_session: reauth_required`；`check_read_only: authorized=false blockers=write_session_missing`；`check_write: authorized=true blockers=none`；`dispatch: state=succeeded calls=1`；`check_synthetic: authorized=false blockers=synthetic_transport`；`dispatch_synthetic_transport: reauth_required`；`store_counts: plans=2 receipts=1`。
- `git diff --check`：通过，仅有既有 Git 行尾转换提示。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 写派发前确认认证会话 | 可选 `authGate` + `assertReady(..., accountId)` | 无会话派发 `reauth_required`、0 调用、批准未消费 | 通过 / L0；默认不注入 |
| 读不派生写 | 只筛选 `purpose="write"` | 读会话 ready 后仍 `write_session_missing` | 通过 / L0 |
| 合成传输不得授权 | `transport` 检查 | 合成写会话 ready 仍 `synthetic_transport` | 通过 / L0 |
| 期限/主体/账户一致 | 会话投影 + 账户状态 | 过期/未核对/暂停分别阻断且顺序固定 | 通过 / L0；过期同时报未就绪 |
| 候选确定性 | 传输 → 状态 → 策略 → 会话排序 | 多候选正反插入顺序结果一致 | 通过 / L0 |
| 零写入与统一错误 | 门在写意图前执行 | 阻断后计划仍 approved、无意图、连接器 0 次 | 通过 / L0 |
| 兼容与回退 | 无迁移、无新表 | 全量 135 文件回归；schema 仍 30 | 通过 / 回退移除门与实参即可 |

### 10.24 NEXT-08 切片 3：message.send 派发接入写认证门（2026-11-16，已实施）

背景：切片 2 把认证门接到四类台账的统一派发复核，但 `message.send` 不使用该复核接口（目标前置检查与最终预览暂不支持 `message_send`），消息派发因此缺少同一写授权检查。本切片在 `MessageSendService` 上直接注入同一个 `DispatchAuthGate`，在只读校验完成后、派发意图事务写入前确认写会话；默认组合不注入，既有消息派发行为不变；schema 保持 **30**。

实现文件：

- `src/application/messageSendService.ts`：`MessageSendServiceOptions` 新增可选 `authGate`；`dispatchLocked` 在计划/批准/账户/载荷只读校验与期限检查之后、意图事务之前调用 `assertWriteAuthorized(initial.plan.account_id)`；失败抛 `reauth_required`，不消费批准、不写派发记录、不调用连接器；事务内仍重读计划与批准。
- `src/application/messageServices.ts`：`createMessageActionCenter` 选项新增可选 `authGate` 并按缺省条件展开传递，不注入时不向 `MessageSendService` 传该字段。
- `src/entries/e1DispatchAuthDemo.ts`：演示同时接入 fake 消息连接器与 `createMessageActionCenter`，新增合成消息账户与 `message.send` 场景（认证前阻断 → 写会话就绪后单次派发），输出仍只含状态、阻断原因与计数。
- `test/application/messageDispatchAuth.test.ts`（5 项）。

行为边界：

- 门位置与失败语义：与四类台账一致，门只做纯比较；失败发生在意图事务之前，计划仍 `approved`、批准 `consumed_at` 为空、无派发行、连接器 `sendCount=0`。
- 复用同一评估：只接受 `purpose="write"`、`transport="network"`、`state="ready"`、`subject_state="verified"`、账户 `active` 且令牌未过期的会话；读会话、合成传输、未核对主体、暂停账户与过期令牌均阻断，阻断原因与顺序沿用 `DISPATCH_AUTH_BLOCKERS`。
- 不替代既有检查：能力门、计划/批准绑定、单次 nonce、账户主体与同意版本、载荷摘要、intent-before-call 与结果分类仍由消息派发逐项执行；门成功也不创建批准或消费 nonce。
- 兼容与回退：默认 `createMessageActionCenter` 不注入门，既有派发、核对、通知与手机消息批准路径不变；回退移除选项、传递与调用即回到切片 1–4 的消息派发语义。
- 不覆盖：真实认证执行、真实消息平台、消息派发改用统一 `DispatchReadiness`、把门设为默认强制均不在本切片；本批无迁移、无新表，手机消息端批准与派发链路不变。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过（随演示脚本）。
- `npm test -- test/application/messageDispatchAuth.test.ts`：1 文件、5 项通过。
- `npm test`：136 文件、1301 项通过、1 项跳过，共 1302 项；本切片新增 1 文件/5 项。
- `npm run e1:dispatch-auth`：`message_check_before_auth: authorized=false blockers=write_session_missing`；`message_dispatch_without_session: reauth_required`；`message_write_session: ready`；`message_check_write: authorized=true blockers=none`；`message_dispatch: state=succeeded verification=verified calls=1`；`strategy_calls: begin_complete_verify=12 refresh=0 revoke=0`；`store_counts: plans=2 message_plans=1 receipts=1`。
- `git diff --check`：通过，仅有既有 Git 行尾转换提示。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 消息写派发前确认认证会话 | 可选 `authGate` + 意图事务前调用 | 无写会话派发 `reauth_required`、`sendCount=0`、批准未消费 | 通过 / L0；默认不注入 |
| 读不派生写、合成不授权 | 复用 `evaluateDispatchAuth` | 只读会话仍阻断；合成写会话仍 `synthetic_transport` | 通过 / L0 |
| 期限/主体/账户一致 | 会话投影 + 账户状态 | 过期会话报 `session_not_ready` + `token_expired`，零派发 | 通过 / L0 |
| 零写入与统一错误 | 门在意图事务前执行 | 计划仍 `approved`、无派发行、批准未消费 | 通过 / L0 |
| 成功路径单次调用 | 门通过后既有派发流程 | 就绪后一次成功、重复派发拒绝、`calls=1` | 通过 / L0 |
| 兼容与回退 | 可选选项 + 条件展开 | 不注入门的消息组合根行为与测试不变 | 通过 / 回退移除选项与调用即可 |

<a id="next-08-reply-auth-offline"></a>

### 10.24a NEXT-08 合成消息回复的写认证生命周期（2026-11-19，L0）

用同一条已批准的 `message.reply` 验证共享派发门。内存策略声明测试用的网络会话形状，认证与消息连接器调用均在进程内完成。策略范围绑定消息服务、连接器及读写用途。

| 规则 | 验证 | 结果 |
|---|---|---|
| 读会话、过期或主体变化不授予写权限 | 分别用读会话、过期写会话、刷新后主体已改变的写会话派发 | 均为 `reauth_required`，原批准未消费、无派发记录、连接器调用为零 |
| 刷新重新确认主体，撤销立即阻断 | 正常刷新后核对主体；模拟远端撤销失败 | 刷新后通过认证门；撤销失败有诊断，本地会话仍撤销，批准保留 |
| 重新认证后按原批准单次回复 | 建立并核验新的写会话，使用原计划与批准 | 只调用一次回复连接器，普通发送为零，核验为 `verified`，日志未出现合成令牌 |

新增覆盖位于[合成回复集成测试](../test/integration/messageReply.test.ts)。复跑命令见 [§10.29a](#next-12-chat-only-offline)。无运行时变更或迁移；可移除本次测试和勾选记录回退。真实服务的主体、刷新及撤销行为等待 GATE-02/GATE-04 验收。

<a id="next-08-read-auth-offline"></a>

### 10.24b NEXT-08 合成来源的只读认证生命周期（2026-11-19，L0）

在 GATE-04 的同一个 `message.read` 合成来源上，显式装配 `ObservationReadAuthGate`。每次发起轮询前核对来源绑定的账户、连接器和服务，再用当前认证会话的 `read_authorized`、传输类型与 manifest 的认证方式判定。合成策略在内存中模拟符合网络传输要求的会话，未使用真实凭据。未装配此门的来源沿用原宿主约定。

通用连接器账户的主体指纹包含连接器标识，邮件等专用账户已有仅含主体的指纹。主体核验兼容这两种现有格式，包含连接器的格式始终使用当前账户绑定的连接器。账户记录与指纹无需回填。

| 规则 | 验证 | 结果 |
|---|---|---|
| 读取用途和主体须匹配 | 到期轮次分别安排只写的有效会话、主体不符的读会话、尚未核验的读会话 | 均为 `reauth_required`，没有触及来源或写入回执。主体核验通过后首条消息入箱 |
| 过期先停止，恢复前重新核验主体 | 用注入时钟使读会话到期，再显式刷新，核对主体核验调用次数与轮询游标 | 过期轮次零调用，未自动刷新。刷新再次核验主体后，下一到期轮次从原游标继续，第二条消息入箱 |
| 撤销后停止读取 | 撤销就绪的读会话，保留待取合成消息，再到期触发轮询 | 无来源调用、无新增回执或失败台账；已撤销会话无法用刷新恢复 |
| 秘密和正文留在私密边界 | 检查轮次摘要和安全日志 | 未出现合成令牌、账号主体或消息正文 |

[GATE-04 集成用例](../test/integration/gate04ReadOnlyPollingAcceptance.test.ts)通过。隔离测试家目录与数据根下，相关回归 11 个文件、110 项通过，类型检查和构建通过。

```powershell
node .\node_modules\vitest\vitest.mjs run --no-cache `
  test/integration/gate04ReadOnlyPollingAcceptance.test.ts test/application/accountAuth.test.ts `
  test/application/authAdapterReadiness.test.ts test/application/dispatchAuthGate.test.ts `
  test/application/messageDispatchAuth.test.ts test/integration/messageReply.test.ts `
  test/application/observationPolling.test.ts test/application/observationIngest.test.ts `
  test/application/scheduledSourceRunner.test.ts test/application/sourceRetryScheduling.test.ts `
  test/application/messageInbound.test.ts
npm run typecheck
npm run build
```

检查范围是轮询发起前的认证状态，既有频率、背压和入站去重保持原语义。无依赖或数据迁移。合成装配可撤下以回退本切片；真实账户的主体证明、令牌刷新、撤销与只读响应仍留到 GATE-04 统一验收。

<a id="next-08-course-write-auth-offline"></a>

### 10.24c NEXT-08 合成课程提交与重交的写认证（2026-11-19，L0）

分别装配 `course.submit` 和 `course.resubmit` 的合成连接器，通过 `createLedgerDispatchReadiness` 将既有写认证门接到课程派发。准备、批准、派发和读回使用临时数据库、注入时钟与进程内替身。认证门在既有模拟作业和提交基线复核之后、消费批准和写入派发意图之前运行。

| 规则 | 验证 | 结果 |
|---|---|---|
| 写会话需单独核验主体 | 先用有效只读会话，再完成写认证但暂不核验主体 | 派发均返回 `reauth_required`，批准原样保留，派发记录和写调用为零 |
| 过期、主体变化和撤销停止派发 | 将时钟拨到令牌到期点，刷新时返回不同主体，再建立并撤销已验证的写会话 | 三种状态均返回 `reauth_required`，派发记录和写调用为零 |
| 写会话与逐计划批准都必需 | 重新核验同一主体，用有效写会话派发另一份未批准计划 | 返回 `precondition_failed`，派发记录和写调用为零 |
| 恢复写权限后原批准只派发一次 | 派发原计划并读回对应新轮次，再重复请求 | 连接器调用时批准已消费、意图已记录。首次提交和重交分别在对应轮次结算成功，各写一次，重放无新增调用 |
| 令牌不进入写请求或日志 | 检查 fake 写连接器请求和安全日志 | 未出现合成认证令牌标记 |

在隔离测试家目录中运行，9 个测试文件共 118 项通过，其中新增 2 个课程认证场景。

```powershell
node .\node_modules\vitest\vitest.mjs run --no-cache `
  test/application/courseResubmit.test.ts test/application/courseSubmission.test.ts `
  test/application/courseSubmissionDeviceApproval.test.ts test/application/mobileCourseSubmissionHttp.test.ts `
  test/application/dispatchAuthGate.test.ts test/application/accountAuth.test.ts `
  test/domain/dispatchAuth.test.ts test/application/emailDispatchReadiness.test.ts `
  test/integration/gate08CanvasReadback.test.ts
npm run typecheck
npm run build
```

本批只补测试和验收记录，回退无需数据迁移。真实账户认证和课程写入留待统一验收。

<a id="next-08-course-upload-write-auth-offline"></a>

### 10.24d NEXT-08 合成课程单文件上传的写认证（2026-11-19，L0）

用 `NodeLocalFileSource` 预检临时目录中的单个合成文本文件，准备并批准 `course.upload`。通过 `createLedgerDispatchReadiness` 给 `CourseUploadDispatchService` 接入既有写认证门，用临时数据库、测试时钟和进程内认证、课程及上传替身验证。写认证复核位于作业和文件字节复核之后、消费批准与写入派发意图之前。

| 规则 | 验证 | 结果 |
|---|---|---|
| 只读会话与未经核验的写会话不能上传 | 用已核验的只读会话派发，再只完成写认证，暂不核验主体 | 均返回 `reauth_required`，原批准保持未消费，派发记录和上传调用为零 |
| 过期、主体不符和撤销停止派发 | 到达令牌过期时刻，刷新时换主体，再撤销一份已核验的写会话 | 三种状态都返回 `reauth_required`，原批准保持未消费，派发记录和上传调用为零 |
| 恢复同一主体后按原批准上传一次 | 核验新写会话，派发原计划中的文件，再提交同一请求 | 调用时意图已落库且批准已消费，上传端收到与批准一致的文件快照和字节，只产生一条成功回执，重放无新增调用 |
| 认证令牌与私密文件信息留在各自边界 | 检查上传请求和安全日志 | 上传请求无认证令牌标记，日志无合成令牌、文件路径或正文 |

在隔离测试家目录中运行，8 个测试文件共 126 项通过，其中新增 1 项单文件上传认证验收。

```powershell
node .\node_modules\vitest\vitest.mjs run --no-cache `
  test/application/courseUploadDispatch.test.ts test/application/courseUploadPlan.test.ts `
  test/application/courseFilePreflight.test.ts test/application/courseResubmit.test.ts `
  test/application/accountAuth.test.ts test/application/dispatchAuthGate.test.ts `
  test/domain/dispatchAuth.test.ts test/domain/courseUploadOutcome.test.ts
npm run typecheck
npm run build
```

本批只补测试和验收记录，回退无需数据迁移。真实账户认证与平台上传留待统一验收。

<a id="next-08-social-like-write-auth-offline"></a>

### 10.24e NEXT-08 合成点赞的写认证（2026-11-19，L0）

在临时数据库准备并批准一条 `social.react`，将合成帖子的 `like` 设置为 `present`。通过 `createLedgerDispatchReadiness` 将既有写认证门注入 `SocialReactService`，用测试时钟与进程内认证、互动和通知替身验证。写认证复核在派发意图事务之前运行。

| 规则 | 验证 | 结果 |
|---|---|---|
| 需要已核验主体的写会话 | 分别使用已核验的只读会话、未核验主体的新写会话 | 返回 `reauth_required`，原批准保持未消费。无派发记录、点赞调用或读回调用 |
| 过期、主体不符和撤销阻断点赞 | 将时钟拨到令牌过期点，刷新时返回另一主体，再撤销一份已核验的写会话 | 三种情况均返回 `reauth_required`，原批准保持未消费，合成帖子保持未点赞 |
| 恢复同一主体的有效写会话后只执行一次 | 核验同一主体的新写会话，派发原计划并用当前版本重复请求 | 首次调用时意图已落库且批准已消费。只写一次并读回 `present`，核验结果为 `verified`，重放无新增派发 |
| 安全出口只包含必要信息 | 检查替身写请求、通知和安全日志 | 合成令牌未进入写请求，通知与日志未出现主体、帖子 ID 或令牌标记 |

在隔离测试家目录中运行，9 个测试文件共 113 项通过，其中新增 1 项点赞写认证验收。

```powershell
node .\node_modules\vitest\vitest.mjs run --no-cache `
  test/application/socialReact.test.ts test/application/socialDeviceApproval.test.ts `
  test/integration/gate09SocialAcceptance.test.ts test/application/accountAuth.test.ts `
  test/application/dispatchAuthGate.test.ts test/domain/dispatchAuth.test.ts `
  test/domain/socialDispatchIntent.test.ts test/domain/socialDispatchOutcome.test.ts `
  test/adapters/fakeSocialReactConnector.test.ts
npm run typecheck
npm run build
```

本批只补测试和验收记录，回退无需数据迁移。真实认证与平台点赞留到 GATE-09 统一验收。

<a id="next-08-email-send-write-auth-offline"></a>

### 10.24f NEXT-08 合成邮件发送的写认证（2026-11-19，L0）

在临时数据库准备并批准一封 `email.send`。通过 `createLedgerDispatchReadiness` 将既有写认证门注入 `ActionService`，使用测试时钟、进程内认证替身、合成邮件连接器和模拟通知通道。认证复核在消费批准与写入派发意图之前运行。

| 规则 | 验证 | 结果 |
|---|---|---|
| 写会话须核验主体 | 分别用已核验的只读会话和未核验主体的写会话尝试派发 | 均返回 `reauth_required`，原批准保持未消费，派发记录、发信和回执查询均为零 |
| 过期、主体不符和撤销阻断发信 | 将时钟拨到令牌到期点，刷新时返回不同主体，再撤销一份已核验的写会话 | 三种情况均返回 `reauth_required`，原计划与批准保持原样，无回执或通知 |
| 恢复同一主体后只发送一次 | 核验同一主体的新写会话，派发原邮件，用当前版本重复请求 | 发信时意图已落库且批准已消费，收件人、主题和正文与批准一致。替身发信一次、查询一次，核验为 `verified`，重复请求不发信 |
| 令牌和邮件私密内容留在相应边界 | 检查替身发信请求、通知与安全日志 | 发信请求无令牌标记，通知与日志无令牌、账户主体、收件人、主题或正文 |

在隔离测试家目录中运行，8 个测试文件共 115 项通过，其中新增 1 项邮件发送写认证验收。

```powershell
node .\node_modules\vitest\vitest.mjs run --no-cache `
  test/application/emailDispatchReadiness.test.ts test/application/emailSendFlow.test.ts `
  test/application/actionCenter.test.ts test/application/accountAuth.test.ts `
  test/application/dispatchAuthGate.test.ts test/domain/dispatchAuth.test.ts `
  test/adapters/smtpSendConnector.test.ts test/integration/gate07EmailAcceptance.test.ts
npm run typecheck
npm run build
```

本批只补测试和验收记录，回退无需数据迁移。真实邮箱认证、发信及收件确认留到 GATE-07 统一验收。

<a id="next-08-message-send-write-auth-offline"></a>

### 10.24g NEXT-08 合成普通消息发送的写认证（2026-11-19，L0）

通过 `createMessageActionCenter` 注入既有写认证门，用同一条已批准的 `message.send` 验证认证生命周期。使用临时数据库、测试时钟和进程内认证、消息及通知替身。认证复核在写入派发意图和消费批准之前运行。

| 规则 | 验证 | 结果 |
|---|---|---|
| 需要当前主体已核验的写会话 | 分别在没有会话、只有已核验读会话、新写会话尚未核验时派发 | 均为 `reauth_required`，原计划和批准保持原样，无派发记录、消息发送、回执查询或结果通知 |
| 令牌过期、主体不符和撤销阻断发送 | 将时钟拨到令牌到期点，另建写会话并核验出不同主体，再撤销一份已核验的写会话 | 均为 `reauth_required`，发送与查询调用保持为零，原批准未消费 |
| 恢复同一主体后按原批准只发一次 | 核验同一主体的新写会话，派发原计划，再用当前版本重复请求 | 调用时意图已落库、批准已消费。普通发送一次，目标会话和正文与批准一致，回执查询一次并得到 `verified`，重复派发拒绝 |
| 令牌与私密消息留在对应边界 | 检查替身发送请求、模拟通知和安全日志 | 发送请求无令牌标记，通知和日志无令牌、主体、会话 ID 或正文 |

在隔离测试家目录中运行，9 个测试文件共 106 项通过。既有 `message.send` 认证测试扩展为同一计划的完整生命周期用例。

```powershell
node .\node_modules\vitest\vitest.mjs run --no-cache `
  test/application/messageDispatchAuth.test.ts test/application/messageSend.test.ts `
  test/application/messageResultNotification.test.ts test/application/messageDeviceApproval.test.ts `
  test/application/mobileMessageHttp.test.ts test/integration/messageReply.test.ts `
  test/application/accountAuth.test.ts test/application/dispatchAuthGate.test.ts `
  test/domain/dispatchAuth.test.ts
npm run typecheck
npm run build
```

本批只补测试和验收记录，回退无需数据迁移。真实账户认证及平台消息发送留到 GATE-09 统一验收。

### 10.25 NEXT-10 切片 1：private Skill 快照与出口边界（2026-11-16，已实施）

背景：E1-f 已登记 private Skill 元数据，但此前没有任何“内容如何被读取与校验”的离线边界；直接读取目录或导入桌面 Skill 会把用途、出口与内容副本交给未受控路径。本切片只固定快照、用途与出口，并对来源字节做逐文件核验；`private ResourceLoader` 仍为空，真实目录、桌面导入与模型加载都不在本切片范围内。schema 保持 **30**，无表/迁移。

实现文件：

- `src/contracts/privateSkill.ts`：快照/核验/载入严格 schema 与固定常量（快照 ≤64、每份 1–200 文件、单文件 ≤8 MiB、声明总量 ≤64 MiB、读取期限 100 ms–120 s）；出口四字段恒为 `local_only`/`local_only`/`none`/`none`；固定拒绝原因与只含计数的结果/视图类型。
- `src/domain/privateSkill.ts`：`privateSkillSnapshotDigest` 把用途、出口、内容上限与文件清单绑定为 SHA-256；`verifyPrivateSkillFiles` 按重复→缺失→长度→摘要→累计超限→多余文件固定顺序检查。
- `src/ports/privateSkill.ts`：只读 `PrivateSkillContentSource`（返回路径与文本）与按 `resource_id@version` 查找的来源表；端口不提供目录遍历、写入或执行能力。
- `src/application/privateSkillBoundary.ts`：构造期解析并复核快照；`describe` 输出固定出口语义与计数；`verify` 做用途门、来源门、单快照在途限制、超时取消与文件核验；`requestLoad` 恒 `forbidden`。
- `src/ports/logger.ts`：新增命令名 `verifyPrivateSkillSnapshot`、`requestPrivateSkillLoad`。
- `src/entries/e1PrivateSkillDemo.ts` 与 `package.json` 的 `e1:private-skill`：临时私有库、合成快照与内存文本源，只打印状态、计数与固定枚举。
- `test/application/privateSkillBoundary.test.ts`（13 项）。

行为边界：

- 快照固定：宿主登记什么就核验什么；用途、出口、上限或文件清单任一变化都会得到不同摘要，构造期发现重复登记或摘要脱钩即拒绝，不会“边读边升级”。
- 用途先于读取：声明用途与登记不符时零读取返回 `purpose_mismatch`；未登记/未装配失败关闭；请求载入恒为 `forbidden`，不因核验成功而改变 loader。
- 出口固定：视图只报告 `loader="empty"`、`secret_import="none"`、`desktop_discovery="none"` 与 `egress="local_only"`；不声明模型、工具结果或网络可用。
- 有界与在途：超时只请求取消，名额保留到来源真正结算；迟到结果不受理；同一快照不叠加核验。
- 内容不出边界：结果只含文件数与总字节，日志只含命令名/耗时；路径、用途正文与文件内容不进入结果、日志或投影。
- 不覆盖：真实目录读取、桌面 Skill 导入、真实模型加载、脚本执行、运行时出口策略校验与真实来源连接器均未开始。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- `npm test -- test/application/privateSkillBoundary.test.ts`：1 文件、13 项通过。
- `npm test`：142 文件、1391 项通过、1 项跳过，共 1392 项；本切片新增 1 文件/13 项。
- `npm run e1:private-skill`：`boundary: snapshots=1 loader=empty secret_import=none desktop_discovery=none`；`summary: files=2 bytes=68 egress=local_only`；`purpose_mismatch: outcome=rejected reads=0`；`verified: outcome=verified files=2 reads=1`；`load_forbidden: forbidden reads=1 loader=empty`；`effects: model_calls=0 connector_calls=0 external_effects=none secret_import=none`。
- `git diff --check`：通过（仅有既有 Git 行尾转换提示）。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 快照内容/用途/出口固定 | 严格 schema + 摘要绑定 + 构造期复核 | 重复登记、摘要脱钩、放宽出口、额外字段、绝对路径、`../` 均拒绝 | 通过 / L0 |
| 用途不符不得读取 | `verify` 先比对 purpose | `purpose_mismatch` 且 `reads=0` | 通过 / L0 |
| 逐文件字节一致 | 纯规则固定检查顺序 | 重复/缺失/长度/摘要/超限/多余六类拒绝原因 | 通过 / L0 |
| 超时不叠加、迟到不受理 | 在途登记 + `withTimeout` + abort | 公开调用超时后名额仍占用，来源结算后才释放 | 通过 / L0 |
| loader 恒为空 | `requestLoad` 固定抛 `forbidden` | 核验成功后仍 `forbidden`、`loader=empty` | 通过 / L0 |
| 内容不出边界 | 结果只含计数，日志只含命令/耗时 | 结果与日志均不含 canary 正文、路径或用途 | 通过 / L0 |
| 无迁移、无外部效果 | 未新增表/迁移 | schema 仍 30；`model_calls=0 connector_calls=0 external_effects=none` | 通过 / 回退移除新服务与演示入口即可 |

### 10.26 NEXT-10 切片 2：private Skill 边界接入工作台（2026-11-16，已实施）

背景：切片 1 的 `PrivateSkillBoundaryService` 只存在于演示与测试，尚未进入工作台；资源页可以看到 private Skill 元数据，但没有任何只读边界视图，也没有受限的本机校验入口。本切片把服务作为可选依赖注入工作台，提供只读视图、锁定页与本机校验委托；未装配时明确失败关闭，不伪造快照，也不改变 `private ResourceLoader` 始终为空。schema 保持 **30**，无表/迁移。

实现文件：

- `src/application/workbenchService.ts`：新增可选 `privateSkills`；`getPrivateSkillBoundary` 只返回计数与固定出口，未装配返回固定空视图；`getPrivateSkillBoundaryPage` 锁定时只渲染锁定页；`verifyPrivateSkillSnapshot` 要求已解锁本机 actor 并委托同一服务，未装配 `precondition_failed`。
- `src/application/workbenchPage.ts`：新增只读 `renderPrivateSkillBoundaryPage`；无脚本、表单或外部资源，不显示路径、用途正文或内容。
- `src/application/services.ts`、`test/support/harness.ts`：组合根与测试夹具透传可选服务；缺省行为不变。
- `src/ports/logger.ts`：新增命令名 `getPrivateSkillBoundary`。
- `test/application/workbenchPrivateSkill.test.ts`（4 项）。

行为边界：

- 失败关闭：未装配时视图 `configured=false`、零快照、`loader="empty"`，校验 `precondition_failed`；不会把“没有配置”当成校验通过。
- 只读最小面：视图只含资源标识、版本、文件数、总字节、用途固定与 `egress="local_only"`；不返回路径、用途正文、依赖或内容，页面不提供加载入口。
- 访问控制：所有入口要求已解锁本机 actor；锁定 `unauthenticated`，其他本机 actor `actor_mismatch`；锁定页不含快照标识或计数。
- 校验语义沿用切片 1：用途不符零读取，文件漂移返回稳定原因，超时只取消且名额保留到来源结算；结果与日志不含路径、用途正文或内容。
- 不覆盖：真实目录读取、桌面 Skill 导入、真实模型加载、脚本执行、运行时出口策略校验与手机端入口均未开始。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- `npm test -- test/application/workbenchPrivateSkill.test.ts`：1 文件、4 项通过。
- `npm test`：143 文件、1395 项通过、1 项跳过，共 1396 项；本切片新增 1 文件/4 项。
- `git diff --check`：通过（仅有既有 Git 行尾转换提示）。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 未装配不得空通过 | 固定空视图 + `precondition_failed` | `configured=false`、零快照、校验拒绝 | 通过 / L0 |
| 只读边界不输出内容 | 视图/页面仅计数与固定枚举 | 页面与日志不含用途、路径、canary 正文 | 通过 / L0 |
| 锁定与 actor 隔离 | `requireUnlocked` + 页面锁定分支 | 锁定页无标识/计数；他人 actor `actor_mismatch` | 通过 / L0 |
| 校验沿用切片 1 语义 | 工作台委托同一服务 | 用途不符 `reads=0`；漂移返回稳定原因 | 通过 / L0 |
| 无迁移、无外部效果 | 未新增表/迁移 | schema 仍 30；不读目录、不调连接器/模型 | 通过 / 回退移除选项与页面即可 |

### 10.27 NEXT-10 切片 3：private Skill 快照与资源目录绑定（2026-11-16，已实施）

背景：切片 1/2 只按宿主传入的快照做摘要与字节核验，快照没有与 E1-f 的离线资源目录绑定；同一 `resource_id + version` 即使未登记、登记为 public 或 MCP，也能被当作 private Skill 快照接受。本切片增加可选只读目录端口：注入目录时，快照必须与已登记的 private Skill 逐项一致；未注入时保持原行为。schema 保持 **30**，无表/迁移。

实现文件：

- `src/ports/privateSkill.ts`：新增 `PrivateSkillCatalogDescriptor` 与 `PrivateSkillCatalogPort`，只回答“该版本是否登记为 private Skill”；不提供扫描、公开条目或内容读取。
- `src/application/resourceCatalog.ts`：新增 `findPrivateSkill`，仅当同一 `kind + resource_id + version` 已登记且 `lane="private"` 时返回摘要、用途、上限与文件清单，不返回来源、依赖或内容。
- `src/application/privateSkillBoundary.ts`：构造期在摘要自洽之后复核目录绑定；逐项比较摘要、用途、上限与文件清单；视图新增 `catalog_bound`。
- `src/application/workbenchPage.ts`：边界页显示“目录绑定 已启用/未注入”。
- `src/entries/e1PrivateSkillDemo.ts`：演示登记合成 private Skill 目录并输出 `catalog_bound=true`。
- `test/application/privateSkillBoundary.test.ts`（15 项，本切片新增 2 项）、`test/application/workbenchPrivateSkill.test.ts`（4 项联动断言）。

行为边界：

- 绑定失败关闭：未登记、public lane、MCP 或摘要/用途/上限/文件任一漂移都在构造期 `invalid_request`，不会进入来源读取。
- 目录描述符最小化：只含资源标识、版本、摘要、用途、上限与逐文件长度/摘要；来源、依赖、路径内容不进入视图、页面或日志。
- 兼容：未注入目录时行为与切片 1/2 一致；目录绑定不读取文件、不改变 loader，也不代表允许加载。
- 不覆盖：真实目录读取、桌面 Skill 导入、真实模型加载、脚本执行与运行时出口策略校验均未开始。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- 定向：`privateSkillBoundary.test.ts` 15 项、`workbenchPrivateSkill.test.ts` 4 项，共 2 文件/19 项通过。
- `npm test`：143 文件、1397 项通过、1 项跳过，共 1398 项；本切片新增 2 项。
- `npm run e1:private-skill`：`boundary: snapshots=1 catalog_bound=true loader=empty secret_import=none desktop_discovery=none`；`verified: outcome=verified files=2 reads=1`；`load_forbidden: forbidden`；`effects: model_calls=0 connector_calls=0 external_effects=none`。
- `git diff --check`：通过（仅有既有 Git 行尾转换提示）。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 快照必须对应已登记 private Skill | 可选目录端口 + 构造期复核 | 未登记/public/MCP 均 `invalid_request` | 通过 / L0 |
| 目录与快照逐项一致 | 摘要+用途+上限+文件比较 | 用途、上限、字节长度漂移均拒绝 | 通过 / L0 |
| 目录描述符不泄露内容 | `findPrivateSkill` 最小字段 | 视图/页面/日志不含路径、用途正文或 canary | 通过 / L0 |
| 兼容未注入目录 | `catalog` 可选 | 原切片 1/2 测试全部通过 | 通过 / 回退移除端口即可 |
| 无迁移、无外部效果 | 未新增表/迁移 | schema 仍 30；不读文件、不调连接器/模型 | 通过 / L0 |

### 10.27a NEXT-10 切片 4：Pi 原生加载已核验 private Skill（2026-11-22，已实施）

背景：此前 private Skill 已完成快照、摘要、用途和目录绑定，但 ResourceLoader 仍固定为空，无法复用 Pi 原生的按说明选择 Skill、按需读取 `SKILL.md` 的能力。本切片增加显式宿主装配，只开放经完整快照核验的文本知识文件，不新增第二套 Skill 工作流。

实现文件：

- `src/adapters/pi/privateSkills.ts`：新增 `ActivatedPrivateSkills.activate`。输入为宿主显式提供的快照和内容来源；复用快照摘要与逐文件 SHA-256 核验，解析 `SKILL.md` frontmatter 的名称和说明，拒绝无效元数据、来源不可用、摘要漂移与重复名称。
- `src/adapters/pi/resourceLoader.ts`：默认空资源行为不变；仅在注入 descriptors 时追加 Pi Agent Skills 元数据。
- `src/adapters/pi/factory.ts`：`PiPrivateProfileOptions.private_skills` 把已启用 Skill descriptors 交给 Pi，并注册 `read_private_skill_file`。该工具只查本次核验后的内存路径表，支持有界分页读取，未声明路径返回 `not_found`。
- `src/entries/personalAgentHost.ts`：`PersonalAgentHostOptions.privateSkills` 允许组合根显式传入已启用快照；未传入时不发现任何 Skill。
- `test/adapters/privatePiSkills.test.ts`：使用真实 Pi SDK 1.5.2 + faux local provider 验证描述符与正文按需分离、Pi 自主选择、私密 lane 不上云、未声明路径和字节漂移拒绝。

行为边界：

- Skill 只提供文本知识、术语、步骤和参考文件；账号、能力、批准、派发、隔离和未知结果恢复仍由宿主工具与行动协议负责。
- Pi 系统提示只先获得名称、说明与虚拟位置；正文在任务匹配后才进入本次本地模型上下文。
- 新工具不接受真实文件系统路径、脚本、URL 或目录扫描，只读取启用时按清单核验过的内存文件。
- 移除 `privateSkills` 后新建会话恢复空 Skill 列表和无读取工具；已提交回答不追改。
- 不覆盖真实目录导入、桌面/全局 Skill 自动发现、脚本或二进制资产执行，也不替代统一真实手机与平台验收。

验证：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- 定向：`privatePiSkills.test.ts` 与 `piSessions.test.ts`，共 2 文件/10 项通过。
- `npm test`：246 文件、2102 项通过、2 项跳过，共 2104 项。
- 合成流程：faux local provider 首轮只看到 `meeting-notes` 元数据和虚拟位置，随后自主调用 `read_private_skill_file` 读取参考文件；faux cloud 调用为 0。
- `git diff --check`：通过（仅既有 Git 行尾转换提示）。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 默认资源面不变 | 空 Skill 列表、无读取工具 | 原有 private zero-tool 回归通过 | 通过 / L0 |
| 只加载已核验快照 | 激活时复核摘要与文件字节 | 修改参考文件后拒绝启用 | 通过 / L0 |
| 按需而非预载正文 | descriptors + 固定读取工具 | 首轮上下文无正文 canary，工具结果才有 | 通过 / L0 |
| 路径不出登记范围 | 虚拟路径 map | `../secret.md` 返回 `not_found` | 通过 / L0 |
| private 出口不扩散 | 同一 private session + faux providers | local 调用 1，cloud 调用 0 | 通过 / L0 |
| 无持久迁移 | 仅内存资源装配 | 无 schema/表变化；移除选项即回退 | 通过 / 回退移除选项即可 |

### 10.28 NEXT-12 切片 1：public provider 声明与工具 profile 就绪检查（2026-11-16，已实施）

背景：Pi 内核已支持显式 `authPath`/`modelsPath`，但应用侧没有固定的 public provider 声明格式，也没有首版工具 profile 的离线策略；直接读取用户配置或默认发现私人文件会扩大权限。本切片只定义声明、固定工具面与只读就绪检查，不读取配置文件、不选择真实模型、不调用 provider。schema 保持 **30**，无表/迁移。

实现文件：

- `src/contracts/providerProfile.ts`：严格声明 schema、三种工具 profile、固定 blocker 与就绪结果类型。
- `src/domain/providerProfile.ts`：`chat-only`/`read-only`/`workspace-write` 的固定工具类别与工作区约束；路径绝对性只做语法判断。
- `src/application/publicProviderReadiness.ts`：解析并拒绝重复 profile，按 `profile_id` 稳定排序汇总；结果只含状态、工具类别、blocker 与固定事实。
- `src/entries/e1ProviderDemo.ts` 与 `npm run e1:provider`：临时私有库与合成声明，只打印计数、状态与 blocker。
- `src/ports/logger.ts`：新增命令名 `getPublicProviderReadiness`。
- `test/domain/providerProfile.test.ts`（6 项）、`test/application/publicProviderReadiness.test.ts`（3 项）。

行为边界：

- 声明显式：profile 标识、provider、模型、auth/models 路径、工具 profile 与可选工作区逐字段出现；额外字段与重复 profile 拒绝，不自动发现私人配置。
- 工具面固定：`chat-only` 无工具且禁止工作区；`read-only` 与 `workspace-write` 必须显式工作区，分别开放只读与工作区写类别；结果不表示已注册或已启用。
- 只读就绪：不读取 auth/models 文件、不探测工作区、不访问保险库或网络；`config_read`/`credential_access` 恒为 `none`，`real_execution` 恒为 `not_run`。
- 不泄露路径：结果与日志不含配置路径、密钥或模型配置；调用方仍须是已验证本机 actor。
- 不覆盖：实际 authPath/modelsPath 与 provider/model 的核定、真实 provider 调用、Pi 工具注册与运行时禁用清单仍待后续。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- 定向：2 文件、9 项通过。
- `npm test`：145 文件、1406 项通过、1 项跳过，共 1407 项；本切片新增 2 文件/9 项。
- `npm run e1:provider`：`readiness: declared=4 ready=1 blocked=3`；`ready: profile=public-ready provider=synthetic-public model=synthetic-model tool_profile=workspace-write tools=read,search,write workspace_scoped=true`；三个 blocked profile 分别报告 `workspace_not_allowed`、`workspace_required`、`auth_path_not_absolute`；`effects: config_read=none credential_access=none real_execution=not_run provider_calls=0`。
- `git diff --check`：通过（仅有既有 Git 行尾转换提示）。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 显式声明、不自动发现 | 严格 schema + 重复拒绝 | 额外字段/重复 profile/非法枚举拒绝 | 通过 / L0 |
| 首版工具 profile 固定 | 纯策略表 | 三种 profile 的工具类别与工作区约束逐项断言 | 通过 / L0 |
| 路径只做语法判断 | `isAbsoluteConfigPath` | 盘符/UNC/POSIX 接受；相对路径按固定顺序报告 | 通过 / 不访问文件系统 |
| 不读取配置或凭据 | 服务只解析声明 | `config_read=none`、`credential_access=none`、`provider_calls=0` | 通过 / L0 |
| 结果不回显路径 | 只返回 profile 标识与状态 | 结果/日志不含 auth/models/workspace canary | 通过 / L0 |
| 无迁移、无外部效果 | 未新增表/迁移 | schema 仍 30；不调用 provider/网络 | 通过 / 回退移除声明与服务即可 |

### 10.29 NEXT-12 切片 2：public provider 就绪接入工作台（2026-11-16，已实施）

背景：切片 1 的就绪服务只有调用方与演示入口，工作台看不到声明状态；但配置路径属于部署信息，不能直接展示。本切片提供只读页面：显示 profile 标识、provider/model、工具 profile、状态与 blocker，不显示 auth/models 路径或工作区；未装配时明确“无声明”，锁定页不含 profile。schema 保持 **30**，无表/迁移。

实现文件：

- `src/application/workbenchService.ts`：新增可选 `publicProviders`、`getPublicProviderReadiness` 与 `getPublicProviderReadinessPage`；未装配返回固定空视图，锁定只渲染锁定页。
- `src/application/workbenchPage.ts`：新增只读 `renderPublicProviderReadinessPage`，无脚本/表单/外部资源。
- `src/application/services.ts`、`test/support/harness.ts`：组合根与测试夹具透传可选服务。
- `test/application/workbenchProviderReadiness.test.ts`（3 项）。

行为边界：

- 失败关闭：未装配时零 profile，页面显示“无 public provider 声明”；不把“没有配置”当成就绪。
- 最小展示：只含 profile 标识、provider/model、工具 profile、状态、工具类别与 blocker；路径、密钥与模型配置不进入页面或日志。
- 访问控制：要求已解锁本机 actor；锁定页不含 profile，其他本机 actor `actor_mismatch`。
- 只读：委托切片 1 服务，不读取 auth/models 文件、不探测工作区、不调用 provider/网络。
- 不覆盖：实际配置路径、provider/model 与 Pi 工具注册仍未核定；本切片不创建 runtime。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- 定向：1 文件/3 项通过。
- `npm test`：146 文件、1409 项通过、1 项跳过，共 1410 项；本切片新增 1 文件/3 项。
- `git diff --check`：通过（仅有既有 Git 行尾转换提示）。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 未装配不得伪造 profile | 固定空视图 + 页面提示 | `declared=0`、页面“无声明” | 通过 / L0 |
| 路径与密钥不进入页面 | 最小视图 + 渲染器 | 页面/日志不含 auth/models/workspace canary | 通过 / L0 |
| 锁定与 actor 隔离 | `requireUnlocked` + 锁定页 | 锁定页无 profile；他人 actor `actor_mismatch` | 通过 / L0 |
| 只读就绪 | 委托切片 1 服务 | 不读文件、不探测工作区、不调用 provider | 通过 / L0 |
| 无迁移、无外部效果 | 未新增表/迁移 | schema 仍 30 | 通过 / 回退移除选项与页面即可 |

<a id="next-12-chat-only-offline"></a>

### 10.29a NEXT-12 合成 `chat-only` 会话离线核对（2026-11-19，L0）

使用已有就绪服务检查显式声明，再在测试组合根中用它提供的临时路径创建 Pi SDK 的独立 public/private runtime。两侧使用独立的空认证与模型文件。

| 规则 | 验证 | 结果 |
|---|---|---|
| 声明就绪和会话工具注册一致 | 检查 `chat-only` 就绪投影与 public 会话实际工具名 | 两者均为空；就绪投影无路径 |
| public 只使用选定 provider/model | 发送一条合成对话并检查 SDK 会话与替身调用计数 | provider、model 与声明一致，指定 faux provider 一次，private provider 零次；private 会话仍为内存且无工具 |

新增[集成测试](../test/integration/publicProviderChatOnly.test.ts)。相关回归在临时测试家目录和数据根运行，11 个文件、74 项通过，`npm run typecheck` 通过。

```powershell
node .\node_modules\vitest\vitest.mjs run --no-cache test/integration/messageReply.test.ts test/application/accountAuth.test.ts test/application/dispatchAuthGate.test.ts test/application/messageDispatchAuth.test.ts test/integration/publicProviderChatOnly.test.ts test/integration/piLane.test.ts test/application/publicProviderReadiness.test.ts test/application/workbenchProviderReadiness.test.ts test/domain/providerProfile.test.ts test/scripts/r5Plan.test.ts test/scripts/r5bWindowsMatrix.test.ts
```

无生产装配、依赖或数据迁移。回退可移除新测试和勾选记录。真实配置路径、provider/model 选择和非 `chat-only` 工具注册仍需按实际部署核定。

<a id="next-12-read-only-offline"></a>

### 10.29b NEXT-12 合成 `read-only` 工具与工作区范围（2026-11-19，L0）

Pi public 工厂只在显式选择 `read-only` 时装配 `read` 与 `search`，并用 SDK 的精确工具允许列表。两者都按宿主提供的绝对 `workspace_root` 解析，对请求目标做目录归属和规范路径检查。`read` 读取不超过 64 KiB 的常规 UTF-8 文本；`search` 在选定目录中按字面量匹配，最多走访 1,000 个目录项、返回 40 条匹配，不启动外部命令。

| 规则 | 验证 | 结果 |
|---|---|---|
| public 只开放声明的工具 | 用临时配置与 faux provider 建立会话，检查实际工具名并执行两种调用 | 仅 `read`、`search`，与就绪声明一致；同工厂 private 会话无工具 |
| 读取和搜索以工作区为起点 | 将会话 `cwd` 与批准目录分开，在批准目录内读取文件和搜索 | 返回指定目录的合成文本及相对位置，两份合成文件内容均保持原样 |
| 工作区外的数据不可读取 | 向两个工具传入区外的合成路径，再模拟路径解析后指向区外 | 各请求均报告范围错误，结果中没有区外合成正文。Windows 测试权限拒绝创建实际目录链接，解析后越界使用替身验证 |

[集成测试](../test/integration/publicProviderReadOnly.test.ts)通过。相关回归在隔离测试家目录与临时工作区运行，6 个文件、16 项通过，类型检查和构建通过。

```powershell
node .\node_modules\vitest\vitest.mjs run --no-cache `
  test/integration/publicProviderReadOnly.test.ts test/integration/publicProviderChatOnly.test.ts `
  test/integration/piLane.test.ts test/application/publicProviderReadiness.test.ts `
  test/application/workbenchProviderReadiness.test.ts test/domain/providerProfile.test.ts
npm run typecheck
npm run build
```

既有调用默认仍采用 `chat-only`。功能可回退到该 profile，无依赖、配置文件格式或数据迁移。此批证明合成环境中的会话工具和路径限制，Windows 实际目录链接、真实 provider 与实际部署工作区留到统一验收。

<a id="next-12-workspace-write-offline"></a>

### 10.29c NEXT-12 合成 `workspace-write` 工具与工作区范围（2026-11-19，L0）

Pi public 工厂按显式 profile 注册 `read`、`search`、`write`。三者使用同一 `workspace_root`。写入支持在已有目录中新建文本或整体替换已有的普通文本文件，内容上限为 64 KiB。工具先核对目标路径与其父目录的归属，再在同目录写入临时文件，完成后替换目标。会话内的写入调用按顺序执行。

| 规则 | 验证 | 结果 |
|---|---|---|
| 只开放声明的三种工具 | 用临时配置与 faux provider 建立 Pi 会话，核对工具名称，复跑只读与无工具配置 | `workspace-write` 只开放 `read`、`search`、`write`，private 会话保持无工具 |
| 指定目录内可新建和修改 | 新建 UTF-8 文件，将另一份文件替换为更短的文本，随后经工具读取与搜索 | 两个文件内容准确，替换无旧尾部残留，搜索返回新文件 |
| 区外写入受限 | 尝试在相邻临时目录新建与覆盖，再用替身让工作区内的父目录解析到区外 | 均返回范围错误，区外没有新增文件，原文件内容保持原样 |
| 替换失败保留原文件 | 模拟最终替换失败，检查原文件和目标目录 | 原文件内容保持完整，临时文件已清理 |

[集成测试](../test/integration/publicProviderWorkspaceWrite.test.ts)通过。相关回归在隔离测试家目录和临时工作区运行，7 个文件、17 项通过，类型检查与构建通过。

```powershell
node .\node_modules\vitest\vitest.mjs run --no-cache `
  test/integration/publicProviderWorkspaceWrite.test.ts test/integration/publicProviderReadOnly.test.ts `
  test/integration/publicProviderChatOnly.test.ts test/integration/piLane.test.ts `
  test/application/publicProviderReadiness.test.ts test/application/workbenchProviderReadiness.test.ts `
  test/domain/providerProfile.test.ts
npm run typecheck
npm run build
```

既有调用默认仍是 `chat-only`。回退时可切回 `read-only`，保留已完成的用户文件写入。无新依赖或数据迁移。真实 provider、实际部署工作区与 Windows 目录链接留待统一验收；本批区外路径验证限于应用工具层和受控的合成环境。

<a id="proactive-proposal-offline"></a>

### 10.29d 具体事项主动提案与审批页（2026-11-22，L0）

持久宿主在 `--listen` 启动路径登记可暂停的 `personal_watch` 策略，并每 60 秒调用既有调度器和主动调研服务；测试与 `--check` 不启动定时器。候选来自临近截止、等待回复、待整理来源、执行核对和账户异常。private Pi 只得到工作台、回顾、请求历史、群聊和云文档的只读工具，再通过 `record_proactive_prompts` 登记一个具体事项的结构化提案。

| 规则 | 验证 | 结果 |
|---|---|---|
| 每个具体事项一张提案 | 同一建议 revision 只允许一次调研和一个登记对象 | 通过 / L0；避免同一事项占满首页 |
| 审批信息准确分开 | 模型只提交标题、一句话概览、1–3 条事实、1–4 个步骤和批准后请求，宿主保存并渲染 | 通过 / L0；自由文本不再把事实与步骤混成一段 |
| 批准不等于外部写 | 批准只以固定请求标识启动 private Pi 准备；发信、发送、提交仍进入各自最终预览 | 通过 / L0；工具与批准路由无外部写 |
| 幂等与失效 | 重复批准返回原请求；来源 revision 变化或删除后隐藏并拒绝旧提案 | 通过 / L0；不自动重试失败 revision |
| 手机阅读 | 首页按时间分组，卡片只显示类型、事项和一句话原因；提案页显示「事项概览」「已核实」「行动计划」，边界说明位于「批准这一版，开始准备」之前 | 通过 / 合成页面；真实华为手机留统一验收 |

schema **43** 新增 `suggestion_prompts` 与 `suggestion_prompt_runs`。定向回归使用临时 SQLite、合成 Inbox、调度器、private Pi 替身和手机 HTTP 页面，覆盖结构化保存、单事项限制、批准幂等、任意文本拒绝、失败不重试与来源失效；typecheck、build 与 `git diff --check` 通过，全量 240 个测试文件、2080 项通过、1 项跳过。真实本地模型、真实日程或消息来源和真机体验仍留统一验收。

### 10.30 LATER-01 切片 1：合成改进请求与不可变候选登记（2026-11-16，已实施）

背景：S1 设计要求候选阶段只用合成输入、完整 diff/权限差异与固定评估，候选不能改生产或评估目标。本切片先落地“请求 + 不可变候选登记 + 只读审查摘要”，明确不读取/应用候选、不构建/测试、不评估、不批准、不激活；候选只存内存，重启即失。schema 保持 **30**，无表/迁移。

实现文件：

- `src/contracts/improvement.ts`：请求/候选严格 schema、预算上限、保留能力、固定拒绝原因与安全摘要类型。
- `src/domain/improvement.ts`：请求范围自洽与候选固定顺序校验；新依赖、越权能力、越界文件、基线/请求漂移与超预算均拒绝。
- `src/application/improvementCandidateService.ts`：内存登记与只读列表；拒绝零保存，重复 id/revision 不覆盖。
- `src/entries/later01ImprovementDemo.ts` 与 `npm run later:improvement`：合成请求、接受/拒绝候选与零效果计数。
- `src/ports/logger.ts`：新增命令名 `registerImprovementCandidate`、`listImprovementCandidates`。
- `test/domain/improvement.test.ts`（5 项）、`test/application/improvementCandidateService.test.ts`（4 项）。

行为边界：

- 合成限定：请求 `channel="synthetic"`、`model_egress="none"`；候选 `synthetic=true`。不接受真实正文、账户或模型出口。
- 不可自我授权：候选新增能力必须在请求允许列表内，且保留审批/激活/秘密/宿主能力一律拒绝；新依赖转人工审查。
- 不可变登记：接受后不覆盖；拒绝只返回固定原因且零保存；列表不含 diff 正文、文件路径或内容。
- 零执行：不读文件、不应用 diff、不构建/测试、不评估、不批准、不激活；内存态重启即失。
- 不覆盖：持久化工件库、固定评估器/证据、审批/激活/回退与手机查看均未开始。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- 定向：2 文件/9 项通过。
- `npm test`：148 文件、1418 项通过、1 项跳过，共 1419 项；本切片新增 2 文件/9 项。
- `npm run later:improvement`：`request: id=synthetic-course-notice-map channel=synthetic model_egress=none allowed_files=1 max_rounds=3`；`accepted: candidate=candidate-ok revision=1 files=1 bytes=120 diff_lines=4 permissions=0/0 deps=0 real_execution=not_run`；`rejected: candidate=candidate-escalates reason=permission_escalation`；`view: candidates=1 ... real_execution=not_run`；`effects: file_reads=0 diff_applied=0 builds=0 tests_run=0 evaluations=0 approvals=0 activations=0`。
- `git diff --check`：通过（仅有既有 Git 行尾转换提示）。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 只接受合成请求/候选 | 固定 `synthetic`/`none` 字段 | 非合成或模型出口被 schema 拒绝 | 通过 / L0 |
| 候选不可越权/越界/加依赖 | 纯规则固定顺序 | 越权能力、禁止/未允许文件、新依赖均拒绝 | 通过 / L0 |
| 不可变登记 | 内存 map + revision 键 | 重复 id/revision `precondition_failed`；拒绝零保存 | 通过 / L0 |
| 摘要不泄露内容 | 列表只含计数 | 列表/日志不含 diff canary 或文件路径 | 通过 / L0 |
| 零执行、零外部效果 | 未接入构建/评估/审批 | `file_reads=0 builds=0 tests_run=0 evaluations=0 activations=0` | 通过 / 持久化与评估未开始 |

### 10.31 LATER-01 切片 2：固定评估清单与宿主声明证据（2026-11-16，已实施）

背景：切片 1 只登记候选，无法区分“已评估且可审查”和“未评估”。本切片引入 host 固定清单与声明证据：证据必须绑定当前候选工件摘要、同一清单/版本、工具链与 fixture，并覆盖六类必需检查；失败、跳过、重复、未知或缺项均拒绝。服务仍不执行测试、不读取报告正文、不批准/激活。schema 保持 **30**，无表/迁移。

实现文件：

- `src/contracts/improvementEvaluation.ts`：六类清单、默认合成清单、证据 schema、固定拒绝原因与 `ready_for_review` 结果类型。
- `src/domain/improvementEvaluation.ts`：候选工件摘要、清单自洽检查与证据固定顺序校验。
- `src/application/improvementCandidateService.ts`：`recordEvaluation`、每候选一份证据、列表 `evaluation_status` 与计数。
- `src/entries/later01ImprovementDemo.ts`：登记通过证据并输出 `ready_for_review` 与零执行计数。
- `src/ports/logger.ts`：新增命令名 `recordImprovementEvaluation`。
- `test/domain/improvementEvaluation.test.ts`（4 项）、`test/application/improvementEvaluation.test.ts`（3 项）。

行为边界：

- 清单固定：六类检查缺一不可，检查标识唯一；作者不能替换清单或删除必测项。
- 证据绑定：候选摘要、清单/版本、工具链与 fixture 摘要全部匹配才接受；换候选、换清单或改 diff 后证据作废。
- 失败关闭：失败/跳过/重复/未知/缺失检查均拒绝；同一候选或证据 id 重复不覆盖。
- 仅到审查：通过只写 `ready_for_review`，不创建批准、不激活、不修改生产或评估目标。
- 零执行：不运行测试、不读取 stdout/报告正文；证据只存内存，重启即失。
- 不覆盖：持久化、真实隔离评估、审批/激活/回退与手机查看均未开始。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- 定向：2 文件/7 项通过。
- `npm test`：150 文件、1425 项通过、1 项跳过，共 1426 项；本切片新增 2 文件/7 项。
- `npm run later:improvement`：`evaluation: outcome=ready_for_review passed=6 checklist=synthetic-baseline-v1@1 evidence_source=host_declared execution=not_run`；`view: ... ready=1 not_evaluated=0 ...`；`effects: file_reads=0 diff_applied=0 builds=0 tests_run=0 evaluation_runs=0 evidence_recorded=1 approvals=0 activations=0`。
- `git diff --check`：通过（仅有既有 Git 行尾转换提示）。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 固定清单不可被作者替换 | 六类清单 + 唯一检查 | 缺类/重复检查构造期拒绝 | 通过 / L0 |
| 证据绑定当前候选 | 工件摘要 + 清单/工具链/fixture | 改 diff/清单/摘要均拒绝 | 通过 / L0 |
| 失败/跳过/缺项不得通过 | 固定顺序校验 | `check_failed`/`check_skipped`/`missing_check` 等 | 通过 / L0 |
| 只到审查、不批准/激活 | `ready_for_review` 状态 | 无审批/激活行；`execution=not_run` | 通过 / 内存态 |
| 重复证据不覆盖 | 每候选一份 + id 集合 | 重复 `precondition_failed` | 通过 / L0 |

### 10.32 LATER-01 切片 3：本地合成候选审查包与页面（2026-11-16，已实施）

背景：切片 1/2 只有列表与计数，无法查看具体候选的完整 diff 和证据。本切片提供本地只读审查包与解锁页面：完整 synthetic diff、文件清单、权限差异、依赖与证据状态；不批准、不激活、不执行。schema 保持 **30**，无表/迁移。

实现文件：

- `src/contracts/improvement.ts`：新增 `improvementCandidateRefSchema` 与 `ImprovementCandidateDetail`。
- `src/application/improvementCandidateService.ts`：`review` 返回完整审查包，未知候选/非法输入失败关闭。
- `src/application/workbenchService.ts`、`workbenchPage.ts`：可选 `improvementCandidates`、`getImprovementCandidatePage` 与转义 diff 的只读页。
- `src/application/services.ts`、`test/support/harness.ts`：组合根与测试夹具透传。
- `test/application/workbenchImprovement.test.ts`（3 项）与 `improvementCandidateService.test.ts` 增加审查包用例（共 5 项）。

行为边界：

- 只读审查：完整 diff 仅在本机解锁页展示；页面无表单/脚本/外部资源，不提供批准、激活或执行入口。
- 访问控制：未装配 `precondition_failed`，锁定页不含候选或 diff；未知候选、非法输入失败关闭。
- 内容边界：只含 synthetic diff、文件摘要、权限/依赖与证据结果；不含 stdout、报告正文或证据文件正文。
- 零执行：不构建/测试、不读文件、不批准/激活；候选/证据仍只存内存。
- 不覆盖：持久化、真实隔离评估、审批/激活/回退与手机查看均未开始。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- 定向：`workbenchImprovement.test.ts` 3 项、`improvementCandidateService.test.ts` 5 项，共 2 文件/8 项。
- `npm test`：151 文件、1429 项通过、1 项跳过，共 1430 项；本切片新增 1 文件/4 项。
- `git diff --check`：通过（仅有既有 Git 行尾转换提示）。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 完整 diff 可审查 | 审查包 + `<pre>` 转义 | 页面含 synthetic diff canary | 通过 / 本机解锁 |
| 不提供批准/激活/执行 | 页面无表单/按钮/脚本 | 断言无 `<form`、`action.approve`、`activation_pending` | 通过 / L0 |
| 锁定与未装配失败关闭 | 锁定页 + `precondition_failed` | 锁定页无候选/diff；未装配拒绝 | 通过 / L0 |
| 内容边界 | 只含 diff/摘要/检查结果 | 不含 stdout/报告正文；日志无 diff | 通过 / 内存态 |
| 无迁移、无外部效果 | 未新增表/迁移 | schema 仍 30；不读文件/不执行 | 通过 / 回退移除页面即可 |

### 10.33 LATER-01 切片 4：改进工作区持久化（2026-11-16，已实施）

背景：切片 1–3 的候选、证据与审查页只在内存中，重启即失，无法作为可审查工件。本切片用 schema v31 的单一工作区表持久化请求、候选与证据，并在构造时重新校验；登记与证据保存采用 copy-on-write，持久化失败不改变内存状态。仍不批准、不激活、不执行测试。

实现文件：

- `src/contracts/improvement.ts`：`improvementWorkspaceSchema`、候选/工作区上限。
- `src/ports/domainStore.ts`、`src/infrastructure/sqlite/domainStore.ts`：`findImprovementWorkspace` / `saveImprovementWorkspace` 与 16 MiB 上限。
- `src/infrastructure/sqlite/migrations.ts`、`src/contracts/common.ts`：schema v31。
- `src/application/improvementCandidateService.ts`：构造加载/校验；登记与证据 copy-on-write + 单事务保存。
- 测试：迁移/回退用例更新到 v31；`improvementCandidateService.test.ts` 增加重启加载与请求漂移用例（6 项）。

行为边界：

- 持久内容：只存合成请求、候选声明与宿主声明证据；不存真实正文、账户、stdout 或报告。
- 重新校验：加载时重新解析并校验候选/证据；请求漂移 `precondition_failed`，损坏/重复 `internal_error`。
- 原子性：先保存后替换内存；失败不产生半更新。
- 上限：工作区 16 MiB、候选 64；超限失败关闭。
- 不覆盖：真实隔离评估、审批/激活/回退、手机查看与清理策略均未开始。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- 定向：迁移/回退与改进用例 6 文件/45 项通过；候选服务 6 项。
- `npm test`：151 文件、1430 项通过、1 项跳过，共 1431 项；本切片新增 1 项。
- `git diff --check`：通过（仅有既有 Git 行尾转换提示）。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 重启保留候选/证据 | schema v31 工作区表 | 关闭重开后列表/审查包一致 | 通过 / L0 |
| 请求不可漂移 | 加载时深比较请求 | 改 goal 后构造 `precondition_failed` | 通过 / L0 |
| 损坏记录失败关闭 | 重新 schema/规则校验 | 无效候选/证据 `internal_error` | 通过 / L0 |
| 持久化失败不留半更新 | copy-on-write + 单事务 | 保存成功后才替换内存 | 通过 / L0 |
| 容量有界 | 16 MiB / 64 候选 | 超限 `payload_too_large`/`capacity_exceeded` | 通过 / L0 |

### 10.34 LATER-01 切片 5：本地拒绝决定（2026-11-16，已实施）

背景：持久化后仍缺少审查的负向分支。本切片允许本机审查者拒绝一个已通过评估的候选，决定绑定当前工件摘要与证据并持久化；这是负向决定，不授予批准/激活权，也不删除候选或证据。schema 保持 **31**，工作区 `decisions` 为可选字段。

实现文件：

- `src/contracts/improvement.ts`：决定输入/记录/视图、固定原因、列表 `decision_status` 与 `rejected` 计数、工作区可选 `decisions`。
- `src/application/improvementCandidateService.ts`：`rejectCandidate`、加载/保存决定、详情/列表/页面状态。
- `src/application/workbenchPage.ts`：Decision 分区。
- `src/entries/later01ImprovementDemo.ts`：演示拒绝并输出决定。
- `src/ports/logger.ts`：新增命令名 `rejectImprovementCandidate`。
- 测试：`improvementCandidateService.test.ts` 7 项、`workbenchImprovement.test.ts` 3 项。

行为边界：

- 负向决定：只写 `rejected`；不批准、不激活、不执行、不删除工件，也不产生外部效果。
- 绑定当前工件：`expected_candidate_digest` 与证据必须匹配；未评估、摘要漂移或重复拒绝均 `precondition_failed`。
- 一次决定：同一候选只能拒绝一次；旧 v31 工作区缺 `decisions` 时按空列表加载。
- 只本机：要求已验证本机 actor，手机端暂无决定入口。
- 不覆盖：批准/激活、真实隔离评估与手机决定仍待后续。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- 定向：`improvementCandidateService.test.ts` 7 项、`workbenchImprovement.test.ts` 3 项、`improvementEvaluation.test.ts` 3 项，共 3 文件/13 项。
- `npm test`：151 文件、1431 项通过、1 项跳过，共 1432 项；本切片新增 1 项。
- `npm run later:improvement`：`decision: outcome=rejected reason=manual_reject decided_by=demo-later01-workbench real_execution=not_run`；`view: ... ready=0 rejected=1 not_evaluated=0 ...`；`effects: ... approvals=0 activations=0`。
- `git diff --check`：通过（仅有既有 Git 行尾转换提示）。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 只拒绝已评估候选 | 要求证据存在 | 未评估拒绝 `precondition_failed` | 通过 / L0 |
| 决定绑定当前工件 | 摘要 + 证据 id | 摘要漂移/重复拒绝拒绝 | 通过 / L0 |
| 决定持久化 | 工作区 decisions + copy-on-write | 重启后仍为 rejected | 通过 / L0 |
| 不批准/激活/执行 | 仅写负向决定 | `real_execution=not_run`、无审批/激活 | 通过 / L0 |
| 兼容旧记录 | `decisions` 可选默认空 | v31 旧记录加载为空 | 通过 / schema 31 |

### 10.35 LATER-01 切片 6：手机只读候选查看（2026-11-16，已实施）

背景：候选与证据已持久化，但只能在桌面审查。本切片增加已配对手机的只读候选列表、详情与页面；复用会话设备状态复查与 `paired_device` actor，不提供批准、决定或激活。schema 保持 **31**。

实现文件：

- `src/application/improvementCandidateService.ts`：新增 `listForDevice`/`reviewForDevice`（仅 `paired_device` actor）并复用列表/详情构建。
- `src/application/mobileHttpHandler.ts`：新增 `/mobile/improvement`、`/{candidate_id}` 与 `/{candidate_id}/page` 三个 GET 路由；未装配 `precondition_failed`，非法路径 404。
- `src/application/mobilePage.ts`：手机候选页，转义 diff，无表单/脚本/外部资源。
- `src/application/services.ts`：`createMobileHttpHandler` 透传可选候选服务。
- `test/application/mobileImprovementHttp.test.ts`（3 项）。

行为边界：

- 只读：列表/详情/页面均不写候选、证据或决定，不批准/激活/执行。
- 会话与设备：要求有效会话并复查设备 active；actor 由宿主按 `device_id` 构造。
- 展示：列表不含 diff/路径；详情与页可展示完整 synthetic diff；页面无批准/决定入口。
- 失败关闭：无会话 401、非法路径 404、未知候选/未装配 `precondition_failed`。
- 不覆盖：手机决定/批准、真实隔离评估与激活仍待后续。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- 定向：1 文件/3 项通过。
- `npm test`：152 文件、1434 项通过、1 项跳过，共 1435 项；本切片新增 1 文件/3 项。
- `git diff --check`：通过（仅有既有 Git 行尾转换提示）。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 手机只读查看 | 三个 GET 路由 + 设备 actor | 列表/详情/页面通过 | 通过 / L0 |
| 列表不泄露 diff | 只返回摘要 | 列表 JSON 无 diff/路径 | 通过 / L0 |
| 详情/页可审查 diff | 转义 `<pre>` | 页面含 synthetic diff canary | 通过 / L0 |
| 无写入口 | 无表单/批准/决定/激活 | 页面无 `<form`/`action.approve` | 通过 / L0 |
| 会话与失败关闭 | 会话 + 设备复查 | 无会话 401、非法路径 404、未知 409 | 通过 / L0 |

### 10.36 LATER-01 切片 7：手机拒绝候选（2026-11-16，已实施）

背景：手机已能查看候选，但还不能退回。本切片增加拒绝 JSON 路由与页面按钮，复用已配对会话、设备 actor 与 CSRF 边界；只写负向决定，不批准/激活。schema 保持 **31**。

实现文件：

- `src/application/improvementCandidateService.ts`：`rejectForDevice` 与共享拒绝逻辑。
- `src/application/mobileHttpHandler.ts`：`POST /mobile/improvement/{candidate_id}/reject`，URL id 覆盖 body。
- `src/application/services.ts`：手机工厂透传。
- `test/application/mobileImprovementHttp.test.ts`：新增拒绝、重复、摘要漂移用例（共 4 项）。

行为边界：

- 仅负向：写 `rejected` 决定，绑定摘要与证据；不批准/激活/执行/删除。
- 会话与 CSRF：要求有效会话、设备 active、同源 Origin 与 `x-pi-csrf`。
- 失败关闭：未知候选、摘要漂移、未评估、重复拒绝 `precondition_failed`；无会话 401、非法路径 404、缺 CSRF 403。
- 页面按钮：手机候选页写入 CSRF/候选 id/摘要元数据，同源脚本提交固定 `manual_reject`；页面无表单、批准或激活入口，提交后重载显示决定。
- 不覆盖：手机批准/激活未开始。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- 定向：1 文件/4 项通过。
- `npm test`：152 文件、1435 项通过、1 项跳过，共 1436 项；本切片新增 1 项。
- `git diff --check`：通过（仅有既有 Git 行尾转换提示）。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 手机可退回候选 | POST 拒绝路由 + 设备 actor | 已配对会话返回 rejected | 通过 / API |
| CSRF/同源 | 复用手机边界 | 缺 CSRF/跨域 403 | 通过 / L0 |
| 绑定摘要与证据 | 共享拒绝规则 | 漂移/未评估/重复 409 | 通过 / L0 |
| 不批准/激活 | 仅负向决定 | 无外部效果；页面无批准/激活按钮 | 通过 / L0 |

### 10.37 LATER-01 切片 8：手机候选列表页（2026-11-16，已实施）

背景：手机已有列表 JSON、详情页与退回入口，但缺少可导航的列表页面。本切片增加只读列表页，展示候选状态与详情链接；不增加批准或拒绝入口。schema 保持 **31**。

实现文件：

- `src/application/mobilePage.ts`：`renderMobileImprovementListPage`，只显示 id/revision/评估/决定状态与计数，链接详情页与首页。
- `src/application/mobileHttpHandler.ts`：`GET /mobile/improvement/page`，在通用详情路由之前匹配，要求会话与设备 active。
- `test/application/mobileImprovementHttp.test.ts`：扩展断言列表页可打开、含详情链接、无 diff/表单。

行为边界：

- 只读导航：列表页不含 diff、路径、批准或退回按钮；详情页仍承载退回按钮。
- 会话与设备：要求有效会话并复查设备 active；未装配 `precondition_failed`。
- 失败关闭：无会话 401；列表页不改变任何候选/证据/决定状态。
- 不覆盖：手机批准/激活、真实隔离评估与 UI 端到端验收仍待后续。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- 定向：`mobileImprovementHttp.test.ts` 1 文件/4 项通过。
- `npm test`：152 文件、1435 项通过、1 项跳过，共 1436 项。
- `git diff --check`：通过（仅有既有 Git 行尾转换提示）。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 手机可导航候选 | 列表页 + 详情链接 | 页面含候选 id 与详情链接 | 通过 / L0 |
| 不泄露 diff/路径 | 只显示摘要 | 列表页不含 diff/路径 | 通过 / L0 |
| 会话与设备 | 复用会话/设备复查 | 无会话 401 | 通过 / L0 |
| 无写入口 | 页面无表单/按钮 | 断言无 `<form` | 通过 / L0 |

### 10.38 LATER-01 切片 9：改进候选重做关联（2026-11-16，已实施）

背景：设计规定“rejected 后若用户请求重做，创建关联的新候选，不修改被拒绝工件”。此前只能新建无关联候选。本切片允许新候选声明 `supersedes_candidate_id` 指向同一请求内已拒绝的旧候选；旧工件保持不变，新候选独立校验与评估。schema 保持 **31**。

实现文件：

- `src/contracts/improvement.ts`：候选可选 `supersedes_candidate_id`，摘要/详情/列表视图暴露该引用。
- `src/domain/improvement.ts`：自引用按 `request_mismatch` 拒绝。
- `src/domain/improvementEvaluation.ts`：工件摘要绑定该字段，避免关联变化复用旧证据。
- `src/application/improvementCandidateService.ts`：登记时要求旧候选存在、已拒绝且尚无重做版本。
- `src/application/workbenchPage.ts`、`mobilePage.ts`：显示“重做自 …”。
- `test/application/improvementCandidateService.test.ts`：新增重做用例（共 8 项）。

行为边界：

- 只关联不修改：旧候选保持 `rejected`，不删除、不改写、不复活；旧证据不继承。
- 一次性：同一旧候选只允许一个重做版本；未拒绝或不存在均 `precondition_failed`。
- 独立校验：新候选仍走范围/权限/依赖/预算与独立评估；自引用 `request_mismatch`。
- 不覆盖：审批/激活、真实隔离评估与手机端重做入口未开始。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- 定向：5 文件/23 项通过。
- `npm test`：152 文件、1436 项通过、1 项跳过，共 1437 项。
- `git diff --check`：通过（仅有既有 Git 行尾转换提示）。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 拒绝后可关联重做 | `supersedes_candidate_id` | 重做候选接受并显示引用 | 通过 / L0 |
| 不修改旧工件 | 只读引用 | 旧候选仍 `rejected` | 通过 / L0 |
| 只能关联已拒绝 | 登记期校验 | 未拒绝/不存在 `precondition_failed` | 通过 / L0 |
| 一份旧候选一次重做 | 唯一性检查 | 第二个重做 `precondition_failed` | 通过 / L0 |
| 摘要绑定关联 | 工件摘要含该字段 | 改关联使旧证据失效 | 通过 / L0 |

### 10.39 LATER-02 切片 1：隔离边界证据登记（2026-11-17，已实施）

背景：S1-b 要求“保存工件和实际 OS/网络边界证据，不把 worker/VM 名称当作隔离证明”。本切片只登记宿主实测声明：四类边界齐全且每类达到 `verified_isolated`，网络/凭据/文件系统/进程给出实际拒绝项；载体名称仅作描述，不参与判定。不执行测试、不启动进程或虚拟机、不探测网络。schema 保持 **31**。

实现文件：

- `src/contracts/improvementIsolation.ts`：边界区域、证据等级、载体、拒绝项、严格证据 schema、固定拒绝原因与视图。
- `src/domain/improvementIsolation.ts`：摘要绑定与固定顺序校验。
- `src/application/improvementCandidateService.ts`：`recordIsolation`、加载/保存、列表 `isolation_status`、审查包 `isolation`。
- `src/application/workbenchPage.ts`、`mobilePage.ts`：Isolation 分区。
- `src/entries/later01ImprovementDemo.ts`：演示登记隔离证据。
- `src/ports/logger.ts`：新增命令名 `recordImprovementIsolation`。
- 测试：`test/domain/improvementIsolation.test.ts`（5 项）、`test/application/improvementIsolation.test.ts`（3 项）。

行为边界：

- 名称不是证明：`isolation_kind` 只作描述，`name_is_proof` 恒为 false；等级不足即拒绝。
- 必须实测拒绝项：网络需 `connect`、凭据需 `read`、文件系统需 `read`/`write`、进程需 `spawn` 的 `allowed=false`。
- 绑定当前工件：候选摘要与工件摘要都必须匹配；四类边界缺一不可、不得重复。
- 一份证据：同一候选只允许一份；重复 `precondition_failed`，拒绝不保存。
- 零执行：不跑测试、不启动进程/虚拟机、不探测网络，也不批准/激活。
- 不覆盖：真实隔离执行、审批/激活与手机端登记入口未开始。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- 定向：2 文件/8 项通过。
- `npm test`：154 文件、1444 项通过、1 项跳过，共 1445 项。
- `npm run later:improvement`：`isolation: outcome=verified kind=container areas=filesystem,network,credentials,process name_is_proof=false execution=not_run`。
- `git diff --check`：通过（仅有既有 Git 行尾转换提示）。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 名称不等于隔离 | `name_is_proof=false` + 等级要求 | worker/vm 名称不能绕过 `level_insufficient` | 通过 / L0 |
| 四类边界齐全 | 区域枚举 + 去重/缺项校验 | 缺项/重复按固定原因拒绝 | 通过 / L0 |
| 必须实测拒绝项 | 按区域检查 `allowed=false` | 网络/凭据缺拒绝项 `denial_missing` | 通过 / L0 |
| 绑定当前工件 | 摘要 + 工件摘要 | 漂移 `candidate_mismatch`/`artifact_mismatch` | 通过 / L0 |
| 一份证据、可持久化 | 每候选一份 + 工作区保存 | 重复拒绝；重启后仍 `verified` | 通过 / L0 |

### 10.40 LATER-02 切片 2：审查就绪门（2026-11-17，已实施）

背景：评估与隔离证据分别登记后，缺少统一判定“能否进入人工审查”的入口。本切片增加纯规则门：评估通过、隔离证据已记录且未被拒绝才算就绪；门只授予审查资格，固定 `grants="none"`，不批准也不激活。schema 保持 **31**。

实现文件：

- `src/domain/improvementReview.ts`：固定顺序阻断项与就绪判定。
- `src/contracts/improvement.ts`：`review_ready`/`review_blockers`/`review` 视图与列表 `review_ready` 计数。
- `src/application/improvementCandidateService.ts`：摘要与审查包接入该门。
- `src/application/workbenchPage.ts`、`mobilePage.ts`：Review 分区。
- `test/domain/improvementReview.test.ts`（3 项）与隔离用例断言。

行为边界：

- 只授予审查：`grants="none"`；就绪不等于批准、激活或可执行。
- 固定顺序：未评估 → 隔离未记录 → 已拒绝；已拒绝候选即使证据齐全也不就绪。
- 只读汇总：不执行检查、不改状态、无外部效果。
- 不覆盖：批准/激活、真实隔离执行与手机端登记入口未开始。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- 定向：5 文件/21 项通过。
- `npm test`：154 文件、1447 项通过、1 项跳过，共 1448 项。
- `git diff --check`：通过（仅有既有 Git 行尾转换提示）。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 统一审查资格判定 | 纯规则门 | 三类阻断组合逐项断言 | 通过 / L0 |
| 顺序固定 | 数组顺序 | 缺项组合返回固定顺序 | 通过 / L0 |
| 就绪不等于授权 | `grants="none"` | 视图固定值 | 通过 / L0 |
| 已拒绝不可审查 | `rejected` 阻断 | 证据齐全仍 `ready=false` | 通过 / L0 |

### 10.41 LATER-03 切片 1：A 级扩展槽位激活与崩溃窗口结算（2026-11-17，已实施）

背景：LATER-01/LATER-02 已覆盖候选、评估、隔离与审查资格，但“把已批准工件切换到槽位并确认实例就绪”仍缺契约。本切片只实现 A 级（声明式）扩展的离线台账：先落激活意图，再按 generation 做 CAS 切换持久快照，实例就绪由独立结算补写。schema 由 **31** 升至 **32**。

实现文件：

- `src/contracts/extensionActivation.ts`：槽位目标、激活意图、激活记录、槽位状态、结算输入与只读视图的严格 schema。
- `src/domain/extensionActivation.ts`：`planExtensionActivation` 固定顺序校验并派生目标 generation；`settleExtensionActivation` 按快照与实例报告结算。
- `src/application/extensionActivationService.ts`：`activate`/`settle`/`list`/`get`，构造期加载并重新校验持久状态。
- `src/ports/domainStore.ts`、`src/infrastructure/sqlite/domainStore.ts`、`migrations.ts`：`listExtensionSlots`/`saveExtensionSlot` 与 v32 表。
- `src/application/workbenchService.ts`、`workbenchPage.ts`：可选 `extensionActivations`、只读列表与页面。
- `src/entries/later03ExtensionActivationDemo.ts`、`package.json` `later:extension`。
- 测试：`test/domain/extensionActivation.test.ts`（10 项）、`test/application/extensionActivation.test.ts`（6 项）、`test/application/workbenchExtensionActivation.test.ts`（2 项）。

行为边界：

- 只开放 A 级：B/C 级槽位即使声明完整也按 `level_not_allowed` 拒绝，宿主/权限变更仍走人工审查。
- 意图不授予执行：接受只表示快照已选择目标版本，返回 `grants="switch_snapshot"`、`execution="not_run"`；不安装工件、不启动实例。
- 快照是权威：结算只读持久快照，实例报告缺失保持 `switched`，无法确认或装载其他版本转 `manual_review`，不盲目启动第二实例。
- 不回写旧版本：快照为其他 generation 时记 `superseded`；已结算记录再次结算返回 `already_settled`。
- 只读页面：不含批准摘要、无表单/脚本，不提供激活或结算入口。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- 定向：3 文件/18 项通过；迁移与回退用例 5 文件/39 项通过。
- `npm test`：158 文件、1465 项通过、1 项跳过，共 1466 项。
- 演示 `npm run later:extension`：`generation=0->1`、B 级 `level_not_allowed`、旧 generation `generation_conflict`、`absent` 保持 `switched`、`loaded_ready` 结算 `active`、`artifacts_installed=0 instances_started=0 extensions_executed=0`。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 只开放 A 级 | 允许等级集合 | B/C 意图 `level_not_allowed` | 通过 / L0 |
| 目标 generation 不可自报 | 规则派生旧值 +1 | 计划输出与 CAS 断言 | 通过 / L0 |
| 先落意图再切换 | 同事务 intent + CAS | 冲突 `revision_conflict`；重复意图 `precondition_failed` | 通过 / L0 |
| 快照为权威 | 结算只读持久状态 | 旧/新/其他 generation 三分支 | 通过 / L0 |
| 实例未确认不标 active | 实例报告分支 | `absent` 保持 `switched` | 通过 / L0 |
| 不安装/不启动/不执行 | 服务无安装与进程端口 | 演示 effects 全 0 | 通过 / L0 |

### 10.42 LATER-03 切片 2：A 级扩展精确回退（2026-11-17，已实施）

背景：切片 1 已能把已批准工件切到槽位并结算实例就绪，但“新版本不健康时切回旧工件”仍缺规则。本切片只实现 A 级的离线精确回退：只切回宿主显式重新登记、权限未扩大且依赖仍有效的旧工件，并继续按 generation 做 CAS。schema 保持 **32**。

实现文件：

- `src/contracts/extensionActivation.ts`：槽位目标新增可选回退登记、`extensionRollbackIntentSchema`、固定拒绝原因与回退结果。
- `src/domain/extensionActivation.ts`：`planExtensionRollback` 固定顺序校验与目标 generation 派生。
- `src/application/extensionActivationService.ts`：`rollback` 同事务落记录并按 generation CAS 切换快照。
- `src/entries/later03ExtensionActivationDemo.ts`：演示回退与回退冲突。
- 测试：`test/domain/extensionActivation.test.ts`（+4 项）、`test/application/extensionActivation.test.ts`（+3 项）。

行为边界：

- 只切回已登记旧工件：未登记 `rollback_not_registered`，不接受任意历史摘要。
- 不恢复权限：`rollback_permissions_compatible` 必须显式为 `true`，否则 `permissions_incompatible`；不自动恢复已撤销权限。
- 依赖失效保持禁用：`rollback_dependencies_valid` 缺省或 `false` 时 `dependencies_invalid`。
- 当前工件必须一致：`current_artifact_digest` 不符 `current_artifact_mismatch`，避免回退错版本。
- 只改版本选择：不反向迁移数据、不撤回远端效果、不重启实例、不执行扩展。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- 定向：3 文件/25 项通过。
- `npm test`：158 文件、1472 项通过、1 项跳过，共 1473 项。
- 演示 `npm run later:extension`：回退 `generation=1->2`、`permissions=unchanged`、二次回退 `current_artifact_mismatch`、`permissions_restored=0`。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 只回退已登记旧工件 | 可选回退登记 | 未登记 `rollback_not_registered` | 通过 / L0 |
| 不恢复旧权限 | 显式兼容标志 | 缺省/false `permissions_incompatible` | 通过 / L0 |
| 依赖失效保持禁用 | 显式有效标志 | false `dependencies_invalid` | 通过 / L0 |
| 当前工件必须一致 | 摘要比较 | 不符 `current_artifact_mismatch` | 通过 / L0 |
| 仍按 generation CAS | 同事务切换 | 冲突 `revision_conflict`；重复意图拒绝 | 通过 / L0 |
| 只改版本选择 | 无安装/进程/迁移 | 演示 `permissions_restored=0` | 通过 / L0 |

### 10.43 LATER-03 切片 3：未决意图串行化（2026-11-17，已实施）

背景：§10.1 要求崩溃恢复时先停止槽位新接单。切片 1/2 已允许同一槽位连续激活与回退，但若上一意图尚未结算，再次切换会让“在途请求属于哪一版本”不可判定。本切片只增加一条串行化规则：存在未结算意图时拒绝新的激活与回退。schema 保持 **32**。

实现文件：

- `src/contracts/extensionActivation.ts`：激活与回退拒绝原因各新增 `pending_intent`。
- `src/application/extensionActivationService.ts`：`activate`/`rollback` 在规则校验前检查未结算意图，命中则零写入返回 `pending_intent`。
- `src/entries/later03ExtensionActivationDemo.ts`：演示 `pending-blocked` 与回退结算后再回退。
- 测试：`test/application/extensionActivation.test.ts` 新增 1 项并调整 CAS 用例为先结算。

行为边界：

- 只停新接单：已有未结算意图不被改写、不被删除，仍需按快照结算。
- 不阻塞已结算：`active`/`not_switched`/`superseded`/`manual_review` 均不阻止下一次切换。
- 顺序固定：重复意图标识 `precondition_failed` → 历史容量 `capacity_exceeded` → `pending_intent` → 规则校验。
- 无真实停止：不停止实例、不核对在途请求、不改变外部效果。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- 定向：3 文件/26 项通过。
- `npm test`：158 文件、1473 项通过、1 项跳过，共 1474 项。
- 演示：`pending-blocked: reason=pending_intent`、回退结算 `active` 后再次回退按 `current_artifact_mismatch` 拒绝。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 未结算不重叠切换 | 服务前置检查 | 激活与回退均 `pending_intent` | 通过 / L0 |
| 零写入 | 拒绝在 persist 之前 | 快照 generation 与阶段不变 | 通过 / L0 |
| 已结算不阻塞 | 仅检查待结算集合 | 结算后再次切换成功 | 通过 / L0 |
| 顺序固定 | 前置检查顺序 | 重复/容量/未结算依次断言 | 通过 / L0 |
| 不停止真实实例 | 无进程端口 | 演示 effects 全 0 | 通过 / L0 |

### 10.44 LATER-03 切片 4：崩溃后的只读恢复核对（2026-11-17，已实施）

背景：§10.1 要求恢复时先停新接单，再核对持久快照、工件与实例版本。切片 3 只做了串行化，缺少“重启后该做什么”的只读结论。本切片增加 `recovery` 核对：按快照与最近未结算意图给出固定处置建议，不执行停止、重试或切换。schema 保持 **32**。

实现文件：

- `src/contracts/extensionActivation.ts`：`EXTENSION_RECOVERY_ACTIONS`、`ExtensionRecoveryFinding`、`ExtensionRecoveryView`。
- `src/domain/extensionActivation.ts`：`assessExtensionRecovery` 纯规则。
- `src/application/extensionActivationService.ts`：`recovery` 只读汇总。
- `src/application/workbenchService.ts`、`workbenchPage.ts`：`getExtensionRecovery`/`getExtensionRecoveryPage` 与只读页。
- `src/entries/later03ExtensionActivationDemo.ts`：`recovery` 行。
- 测试：`test/domain/extensionActivation.test.ts`（+4 项）、`test/application/extensionActivation.test.ts`（+3 项）、`test/application/workbenchExtensionActivation.test.ts`（+2 项）。

行为边界：

- 只读结论：`grants="none"`，不停止实例、不重试、不重放批准、不重写快照。
- 快照为权威：旧 generation 建议停止新接单；目标 generation 且工件一致才建议等待结算；其他 generation 转人工。
- 工件缺失或漂移转人工：不猜测恢复目标，也不自动补写 active。
- 实例装载仍需报告：核对不推断实例版本，须由宿主报告后走 `settle`。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- 定向：3 文件/35 项通过。
- `npm test`：158 文件、1482 项通过、1 项跳过，共 1483 项。
- 演示：`recovery: waiting=0 manual_review=0 action=no_action reason=settled grants=none`。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 只读处置建议 | 固定 action 枚举 | 各分支断言 | 通过 / L0 |
| 快照为权威 | 比较 generation 与工件摘要 | 旧/新/其他 generation | 通过 / L0 |
| 不猜测恢复 | 缺失/漂移转人工 | `artifact_missing`/`artifact_mismatch` | 通过 / L0 |
| 不执行停止或重试 | 无进程/网络端口 | 页面无表单/脚本；演示 effects 全 0 | 通过 / L0 |
| 重启后仍可核对 | 从持久状态重建 | `reopen()` 后结论一致 | 通过 / L0 |

### 10.45 LATER-03 切片 5：手机端扩展槽位与恢复核对只读入口（2026-11-17，已实施）

背景：切片 1–4 已覆盖激活、回退、串行化与恢复核对，但结论只在本机工作台可见。本切片把同一只读视图开放到已配对手机，仍不提供任何写入口。schema 保持 **32**。

实现文件：

- `src/application/extensionActivationService.ts`：`listForDevice`/`recoveryForDevice` 只接受 `paired_device` actor。
- `src/application/mobileHttpHandler.ts`：四个只读 GET 路由，要求会话并复查设备 active。
- `src/application/mobilePage.ts`：槽位页与恢复核对页，无表单/脚本。
- `src/application/services.ts`：`createMobileHttpHandler` 新增可选 `extensionActivations`。
- 测试：`test/application/mobileExtensionHttp.test.ts`（2 项）。

行为边界：

- 只读：不激活、不结算、不回退、不停止实例、不重试。
- actor 由会话派生：按 `device_id` 构造 `paired_device`，本机 actor 不能冒用。
- 不含批准摘要：列表与页面都不显示 `approval_digest`，也不含表单或脚本。
- 未装配失败关闭：`precondition_failed`（409），无会话 401。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- 定向：4 文件/37 项通过。
- `npm test`：159 文件、1484 项通过、1 项跳过，共 1485 项。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 手机只读 | 四个 GET 路由 | 列表/页面/恢复断言 | 通过 / L0 |
| actor 由会话派生 | `paired_device` 构造 | 本机 actor 被拒 | 通过 / L0 |
| 不泄露批准摘要 | 视图不含摘要 | 响应体不含批准值 | 通过 / L0 |
| 无写入口 | 无表单/脚本 | 断言无 `<form` | 通过 / L0 |
| 未装配失败关闭 | 409 | 独立 handler 断言 | 通过 / L0 |

### 10.46 LATER-03 切片 6：在途任务版本固定（2026-11-17，已实施）

背景：§10 要求“只有新任务使用新快照；在途任务固定旧版本，任何旧批准不转移给新版本”。切片 1–5 已有快照切换、回退、串行化与恢复核对，但没有把“任务属于哪个版本”落成可查事实。本切片增加在途任务固定记录。schema 保持 **32**。

实现文件：

- `src/contracts/extensionActivation.ts`：`extensionTaskPinSchema`、固定/释放输入、固定拒绝原因与结果；槽位状态新增 `tasks`；列表新增 `pinned_tasks`。
- `src/domain/extensionActivation.ts`：`planExtensionTaskPin` 纯规则。
- `src/application/extensionActivationService.ts`：`pinTask`/`releaseTask`，只改固定记录不推进 generation。
- `src/application/workbenchPage.ts`、`mobilePage.ts`：显示在途任务计数。
- `src/entries/later03ExtensionActivationDemo.ts`：`pin-task`/`release-task` 行。
- 测试：`test/domain/extensionActivation.test.ts`（+2 项）、`test/application/extensionActivation.test.ts`（+3 项）。

行为边界：

- 只记录版本绑定：不启动任务、不执行扩展、不迁移数据。
- 不推进 generation：固定与释放只改 `tasks`，快照与意图历史不变。
- 旧任务不受切换影响：切换后旧固定记录保持原 generation，新任务绑定新快照。
- 释放不核对结果：只标记 `released_at`，重复释放 `already_released`。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- 定向：4 文件/42 项通过。
- `npm test`：159 文件、1489 项通过、1 项跳过，共 1490 项。
- 演示：`pin-task: generation=2`、`release-task: generation=2`、`view: pinned_tasks=0`。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 新任务用新快照 | 固定记录绑定 generation | 切换前后 pin 断言 | 通过 / L0 |
| 在途任务固定旧版本 | 固定记录不随切换改写 | 旧任务仍 generation 1 | 通过 / L0 |
| 不推进 generation | 固定/释放不改快照 | 快照断言 | 通过 / L0 |
| 重复与未启用拒绝 | 固定原因枚举 | `duplicate_task`/`not_active` | 通过 / L0 |
| 可持久化 | `tasks` 随槽位状态 | `reopen()` 后仍可释放 | 通过 / L0 |

### 10.47 LATER-03 切片 7：健康失败只停用新接单（2026-11-17，已实施）

背景：§10 要求“健康失败只停用新接单并提示；已批准范围内回退可切回已审核且权限兼容的旧工件”。切片 1–6 已有切换、回退、串行化、恢复核对与任务固定，但缺少“停用新接单”的显式状态。本切片增加停用标记。schema 保持 **32**。

实现文件：

- `src/contracts/extensionActivation.ts`：`EXTENSION_DISABLE_REASONS`、停用输入/结果、恢复结果；三处拒绝原因新增 `slot_disabled`；槽位状态与列表新增停用字段。
- `src/application/extensionActivationService.ts`：`disable`/`resume`，停用期间 `activate`/`rollback`/`pinTask` 前置拒绝。
- `src/application/workbenchPage.ts`、`mobilePage.ts`：显示已停用数量与原因。
- `src/entries/later03ExtensionActivationDemo.ts`：`disable`/`disabled-blocked`/`resume` 行。
- 测试：`test/application/extensionActivation.test.ts`（+3 项）。

行为边界：

- 只停新接单：不推进 generation、不改快照、不停止实例。
- 不撤回已固定任务：在途任务仍按原 generation 运行，`releaseTask` 不受影响。
- 恢复不扩权：`resume` 只清除标记，不重新切换版本、不恢复已撤销权限。
- 失败关闭：未启用 `not_active`、重复停用 `already_disabled`、未停用恢复 `not_disabled`。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- 定向：4 文件/45 项通过。
- `npm test`：159 文件、1492 项通过、1 项跳过，共 1493 项。
- 演示：`disable: reason=health_failure`、`disabled-blocked: reason=slot_disabled`、`resume: generation=2`、`view: disabled=0`。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 只停新接单 | 停用标记 + 三处前置拒绝 | 激活/回退/固定均 `slot_disabled` | 通过 / L0 |
| 不改快照 | 停用/恢复不推进 generation | generation 与工件不变 | 通过 / L0 |
| 不撤回在途任务 | 固定记录不改 | 停用后仍可释放 | 通过 / L0 |
| 恢复不扩权 | 只清除标记 | 版本与权限不变 | 通过 / L0 |
| 可持久化 | 随槽位状态保存 | `reopen()` 后仍阻止新接单 | 通过 / L0 |

### 10.48 LATER-03 切片 8：在途任务只读核对（2026-11-17，已实施）

背景：§10 要求“旧在途动作的只读核对保留”“不能因新插件上线删除旧实现”。切片 6 记录了任务固定的版本，但没有可读结论说明旧任务还能否继续。本切片增加只读核对。schema 保持 **32**。

实现文件：

- `src/contracts/extensionActivation.ts`：`EXTENSION_TASK_DISPOSITIONS`、`EXTENSION_TASK_REASONS`、`ExtensionPinnedTaskView`、`ExtensionPinnedTaskListView`。
- `src/domain/extensionActivation.ts`：`auditExtensionTasks` 纯规则。
- `src/application/extensionActivationService.ts`：`tasks`/`tasksForDevice`。
- `src/application/workbenchService.ts`、`workbenchPage.ts`：`listExtensionTasks`/`getExtensionTaskPage` 与只读页。
- `src/application/mobileHttpHandler.ts`、`mobilePage.ts`：`GET /mobile/extension/tasks`、`/tasks/page`。
- `src/entries/later03ExtensionActivationDemo.ts`：`task-view` 行。
- 测试：`test/domain/extensionActivation.test.ts`（+3 项）、`test/application/extensionActivation.test.ts`（+3 项），并扩展手机路由断言。

行为边界：

- 只读比较：不读取任务内容、不调用连接器、不重发、不改固定记录或快照。
- 旧版本保留：固定旧工件且宿主仍登记为可回退目标时给 `keep_old_version`，不自动删除旧实现。
- 不确定转人工：旧工件未登记或摘要漂移给 `manual_review`，不猜测可用性。
- 释放后不再提示：已释放任务只标 `released`，不计入在途。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- 定向：4 文件/51 项通过。
- `npm test`：159 文件、1498 项通过、1 项跳过，共 1499 项。
- 演示：`task-view: tasks=1 in_flight=0 manual_review=0 disposition=no_action reason=released grants=none`。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 旧在途可核对 | 只读视图 | 当前/旧/已释放三分支 | 通过 / L0 |
| 不删除旧实现 | `keep_old_version` 建议 | 已登记回退工件断言 | 通过 / L0 |
| 不确定转人工 | `manual_review` | 未登记与漂移断言 | 通过 / L0 |
| 无外部效果 | 无连接器/进程端口 | 页面无表单；演示 effects 全 0 | 通过 / L0 |
| 手机只读 | 两个 GET 路由 | 会话与 `<form` 断言 | 通过 / L0 |

### 10.49 LATER-03 切片 9：扩展保留摘要（2026-11-17，已实施）

背景：§10 要求“保留最小工件/评估/审批/激活证据及未决记录；候选清理使用独立保留策略，不因试验失败删除”。切片 1–8 已把证据写入槽位状态，但缺少可读的保留结论。本切片增加只读保留摘要。schema 保持 **32**。

实现文件：

- `src/contracts/extensionActivation.ts`：`EXTENSION_RETENTION_POLICIES`、`ExtensionRetentionSlot`、`ExtensionRetentionView`。
- `src/domain/extensionActivation.ts`：`summarizeExtensionRetention` 纯规则。
- `src/application/extensionActivationService.ts`：`retention`/`retentionForDevice`。
- `src/application/workbenchService.ts`、`workbenchPage.ts`：`getExtensionRetention`/`getExtensionRetentionPage` 与只读页。
- `src/entries/later03ExtensionActivationDemo.ts`：`retention` 行。
- 测试：`test/domain/extensionActivation.test.ts`（+3 项）、`test/application/extensionActivation.test.ts`（+3 项）。

行为边界：

- 只读计数：不判断工件内容、不执行清理、不删除记录。
- 未决必须保留：未结算意图、在途任务或停用标记任一存在即 `must_keep`。
- 策略固定：`policy="manual_only"`、`auto_deleted=0`，不提供自动清理。
- 无写入口：页面无表单/脚本，不提供清理或删除。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- 定向：2 文件/51 项通过。
- `npm test`：159 文件、1504 项通过、1 项跳过，共 1505 项。
- 演示：`retention: intents=2 unsettled=0 in_flight=0 must_keep=false policy=manual_only auto_deleted=0`。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 保留未决记录 | `must_keep` 规则 | 未结算/在途/停用三分支 | 通过 / L0 |
| 不因失败删除 | 固定策略与 0 自动删除 | 视图固定值断言 | 通过 / L0 |
| 只读 | 无清理入口 | 页面无表单；无写命令 | 通过 / L0 |
| 计数可核对 | 意图/任务/时间 | 逐项断言 | 通过 / L0 |
| 未装配失败关闭 | 固定空视图 | 锁定页与空视图断言 | 通过 / L0 |

### 10.50 LATER-04 切片 1：B 级扩展逐项验收（2026-11-17，已实施）

背景：§8 等级表要求 B 级“在运行与隔离验收完成后，可批准本机预设槽位中的明确工件版本；无验收则不能激活”，并禁止手机自授扩权。LATER-03 只覆盖 A 级。本切片补 B 级的离线验收台账。schema 由 **32** 升至 **33**。

实现文件：

- `src/contracts/extensionAcceptance.ts`：七类边界、证据等级、严格验收记录与只读视图。
- `src/domain/extensionAcceptance.ts`：固定顺序校验、登记结果与就绪视图。
- `src/application/extensionAcceptanceService.ts`：`record`/`list`/`get`/`listForDevice` 与持久化。
- `src/ports/domainStore.ts`、`infrastructure/sqlite/domainStore.ts`、`migrations.ts`：`listExtensionAcceptances`/`saveExtensionAcceptance` 与 v33 表。
- `src/application/workbenchService.ts`、`workbenchPage.ts`：`listExtensionAcceptances`/`getExtensionAcceptancePage`。
- `src/application/mobileHttpHandler.ts`、`mobilePage.ts`：`GET /mobile/extension/acceptance`、`/acceptance/page`。
- `src/entries/later04AcceptanceDemo.ts`、`package.json` `later:acceptance`。
- 测试：`test/domain/extensionAcceptance.test.ts`（8 项）、`test/application/extensionAcceptance.test.ts`（6 项）、`test/application/mobileExtensionAcceptanceHttp.test.ts`（2 项）。

行为边界：

- 只验收不启用：结果固定 `grants="none"`、`execution="not_run"`，`approval_surface="local_only"`。
- C 级不进入验收：`level_requires_host_review`，只显示宿主审查；A 级 `level_not_applicable`。
- 无 private 出口：`private_egress` 固定 `none`，不允许 B 级自行声明私密出口。
- 边界必须实测：七类齐全且全部 `verified`，`declared` 不足；权限逐项 `true`。
- 手机只读：`listForDevice` 只接受 `paired_device`，页面无表单/脚本、不显示证据摘要。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- 定向：3 文件/16 项通过；迁移与回退 5 文件/39 项通过。
- `npm test`：162 文件、1520 项通过、1 项跳过，共 1521 项。
- 演示 `npm run later:acceptance`：`areas=7 permissions=1 egress=none approval_surface=local_only`、C 级 `level_requires_host_review`、`builds=0 processes_started=0 network_probes=0 credentials_read=0`。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| B 级逐项验收 | 七类边界 + 逐项权限 | 缺项/重复/不足断言 | 通过 / L0 |
| 无验收不启用 | `grants="none"` | 视图固定值 | 通过 / L0 |
| C 级转宿主审查 | `level_requires_host_review` | 记录与视图断言 | 通过 / L0 |
| 禁止 private 出口 | 固定 `none` | schema 与演示断言 | 通过 / L0 |
| 手机不能自授 | `local_only` + 只读路由 | 本机 actor 被拒；无表单 | 通过 / L0 |
| 可持久化 | v33 `extension_acceptances` | 重启后仍就绪 | 通过 / L0 |

### 10.51 LATER-04 切片 2：C 级人工变更审查（2026-11-17，已实施）

背景：§8 等级表规定 C 级“可预览完整差异和意见；实际启用转本机单独处理”，§11 要求宿主、依赖、主机或安全内核变更保留本机独立审查、手机不能自授扩权。本切片补 C 级的离线审查台账。schema 由 **33** 升至 **34**。

实现文件：

- `src/contracts/extensionChange.ts`：变更类别、严格记录、审查决定与只读视图。
- `src/domain/extensionChange.ts`：`extensionChangeDigest` 与决定自洽校验。
- `src/application/extensionChangeService.ts`：`decide`/`list`/`review`/`listForDevice`/`reviewForDevice`。
- `src/ports/domainStore.ts`、`infrastructure/sqlite/domainStore.ts`、`migrations.ts`：`listExtensionChanges`/`saveExtensionChange` 与 v34 表。
- `src/application/workbenchService.ts`、`workbenchPage.ts`：列表页与审查包页。
- `src/application/mobileHttpHandler.ts`、`mobilePage.ts`：四个只读手机路由。
- `src/entries/later04ChangeDemo.ts`、`package.json` `later:change`。
- 测试：`test/domain/extensionChange.test.ts`（4 项）、`test/application/extensionChange.test.ts`（5 项）、`test/application/mobileExtensionChangeHttp.test.ts`（2 项）。

行为边界：

- 批准不等于启用：结果固定 `deploy="manual_required"`、`grants="none"`、`execution="not_run"`。
- 决定必须自洽：摘要漂移 `change_digest_mismatch`；批准带原因 `reason_not_allowed`；拒绝/需补充缺原因 `reason_required`。
- 每变更一次：重复决定 `already_decided`，未知 `change_not_found`。
- 手机只能预览：`listForDevice`/`reviewForDevice` 只接受 `paired_device`，页面无表单/脚本、不显示差异正文。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- 定向：3 文件/11 项通过；迁移与回退 5 文件/39 项通过。
- `npm test`：165 文件、1531 项通过、1 项跳过，共 1532 项。
- 演示 `npm run later:change`：`approved deploy=manual_required grants=none`、`needs-info reason=insufficient_evidence`、`duplicate-blocked reason=already_decided`、`builds=0 deploys=0 host_restarts=0 migrations=0`。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 批准只转人工部署 | 固定 `manual_required` | 决定与视图断言 | 通过 / L0 |
| 决定必须自洽 | 摘要 + 原因规则 | 三类不自洽断言 | 通过 / L0 |
| 每变更一次 | 重复拒绝 | `already_decided` | 通过 / L0 |
| 手机不能自授 | `local_only` + 只读路由 | 本机 actor 被拒；无表单 | 通过 / L0 |
| 不含差异正文 | 只存摘要与路径 | 页面与列表断言 | 通过 / L0 |
| 可持久化 | v34 `extension_changes` | 重启后保留决定 | 通过 / L0 |

### 10.52 LATER-01 收尾：改进请求的预算状态与停止（2026-11-17，已实施）

背景：§7.2 要求“达到预算、基线漂移、必要证据缺失或新依赖/权限需求时停止并展示状态，不无限循环”。LATER-01 已覆盖候选、评估、隔离、决定、重做与审查门，但缺少请求级停止与预算状态。本切片补齐。schema 保持 **34**。

实现文件：

- `src/contracts/improvement.ts`：`IMPROVEMENT_STOP_REASONS`、`improvementStopSchema`、预算用量输入与 `ImprovementBudgetStatus`；工作区/列表/摘要/审查包新增停止字段。
- `src/application/improvementCandidateService.ts`：`stopRequest`/`budget`，停止后 `register` 与 `recordEvaluation` 前置拒绝；加载期校验停止记录。
- `src/application/workbenchPage.ts`、`mobilePage.ts`：显示停止原因与请求状态。
- `src/entries/later01ImprovementDemo.ts`：`budget`/`stopped`/`stopped-blocked` 行。
- 测试：`test/application/improvementCandidateService.test.ts`（+4 项）。

行为边界：

- 停止不删除：候选、证据与决定全部保留，既有只读审查不受影响。
- 停止后不再新增：`register` 返回 `budget_exhausted`，`recordEvaluation` 抛 `precondition_failed`。
- 预算只读：只比较调用方报告的用量，不执行任务、不消耗真实预算。
- 原因固定：基线漂移优先，其次轮数、token、时长。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- 定向：3 文件/19 项通过。
- `npm test`：165 文件、1535 项通过、1 项跳过，共 1536 项。
- 演示 `npm run later:improvement`：`budget: state=stop reason=budget_rounds`、`stopped: preserved=1/1/1`、`stopped-blocked: reason=budget_exhausted`、`view: stopped=budget_rounds`。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 达到预算即停止 | 只读预算状态 | 四类原因断言 | 通过 / L0 |
| 停止不删除 | 保留计数 | 1/1/1 断言 | 通过 / L0 |
| 停止后不再新增 | 前置拒绝 | 候选与证据断言 | 通过 / L0 |
| 重复停止幂等 | `already_stopped` | 二次调用断言 | 通过 / L0 |
| 可持久化 | 工作区 `stop` | 重启后仍拒绝 | 通过 / L0 |

### 10.53 LATER-01 收尾：请求与评估清单绑定（2026-11-17，已实施）

背景：§9.1 要求 ImprovementRequest 固定评估/政策版本。此前服务只校验注入清单自身六类覆盖，未比对请求声明的 `checklist_id`，宿主换清单后可能按另一份清单判定同一请求。本切片补绑定校验。schema 保持 **34**。

实现文件：

- `src/application/improvementCandidateService.ts`：构造期比对 `request.checklist_id` 与注入清单 `checklist_id`，不一致 `invalid_request`。
- `src/entries/later01ImprovementDemo.ts`、`test/application/improvementCandidateService.test.ts`、`test/domain/improvement.test.ts`：请求标识改用默认清单 `synthetic-baseline-v1`。
- 测试：新增 1 项绑定用例。

行为边界：

- 失败关闭：清单标识不符直接拒绝构造，不进入候选登记。
- 不改变清单内容：默认六类检查与证据校验顺序保持不变。
- 不迁移数据：既有工作区仍按原请求加载。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- 定向：6 文件/30 项通过。
- `npm test`：165 文件、1536 项通过、1 项跳过，共 1537 项。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 请求固定清单 | 构造期比对标识 | 不符 `invalid_request` | 通过 / L0 |
| 一致时正常构造 | 保持原路径 | 一致用例成功 | 通过 / L0 |
| 不改清单内容 | 仅加比对 | 既有 30 项仍通过 | 通过 / L0 |

### 10.54 LATER-03 切片 10：B 级激活的验收门（2026-11-17，已实施）

背景：§8 等级表规定 B 级“在运行与隔离验收完成后，可批准本机预设槽位中的明确工件版本；无验收则不能激活”。LATER-04 切片 1 已登记 B 级验收，但激活台账仍只开放 A 级，两者没有连起来。本切片补验收门。schema 保持 **34**。

实现文件：

- `src/domain/extensionActivation.ts`：`planExtensionActivation`/`planExtensionRollback` 接受允许等级集合参数（默认仅 A）；计划 `level` 反映槽位等级。
- `src/contracts/extensionActivation.ts`：激活拒绝原因新增 `acceptance_required`。
- `src/application/extensionActivationService.ts`：`ExtensionActivationOptions`（`allow_level_b`、`acceptanceReady`），开放 B 级缺验收门即构造期失败；B 级激活前查验收门。
- 测试：`test/domain/extensionActivation.test.ts`（+3 项）、`test/application/extensionActivation.test.ts`（+4 项）。

行为边界：

- 默认不变：未显式开放时 B 级仍 `level_not_allowed`。
- 不允许绕过验收：`allow_level_b` 单独存在即构造期 `invalid_request`。
- 验收未就绪零写入：返回 `acceptance_required`，快照 generation 不变。
- A 级不受影响：验收门只作用于 B 级。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- 定向：4 文件/60 项通过。
- `npm test`：165 文件、1543 项通过、1 项跳过，共 1544 项。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 无验收不激活 | 验收门查询 | 未就绪 `acceptance_required` | 通过 / L0 |
| 不能绕过验收 | 构造期校验 | 缺门 `invalid_request` | 通过 / L0 |
| 默认仅 A 级 | 允许等级集合 | 默认 `level_not_allowed` | 通过 / L0 |
| A 级不受影响 | 门只作用 B 级 | A 级照常切换 | 通过 / L0 |
| 零写入 | 拒绝在持久化前 | 快照不变 | 通过 / L0 |

### 10.55 LATER-03 切片 11：验收门绑定工件摘要（2026-11-17，已实施）

背景：切片 10 的验收门只按槽位查询，宿主若用另一工件的验收记录应答，就能解锁本次激活。本切片把目标工件摘要传入查询，并给出验收台账侧的窄查询实现。schema 保持 **34**。

实现文件：

- `src/application/extensionActivationService.ts`：`acceptanceReady(slotId, artifactDigest)`。
- `src/application/extensionAcceptanceService.ts`：`isReadyForArtifact(slotId, artifactDigest)` 只读窄查询。
- 测试：`test/application/extensionActivation.test.ts`（+2 项联动用例）。

行为边界：

- 工件必须一致：摘要不符即 `false`，不因同槽位其他工件已验收而放行。
- 只读：查询不触发评估、不构建、不运行、不写存储。
- 失败关闭：未登记槽位、非 B 级、验收未就绪均为 `false`。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- 定向：2 文件/37 项通过。
- `npm test`：165 文件、1545 项通过、1 项跳过，共 1546 项。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 验收绑定工件 | 查询带摘要 | 另一工件 `false` | 通过 / L0 |
| 就绪才解锁 | 台账窄查询 | 记录前后对照 | 通过 / L0 |
| 未通过权限不放行 | 复用就绪视图 | 部分验收 `false` | 通过 / L0 |
| 只读 | 无写路径 | 无评估/构建/存储调用 | 通过 / L0 |

### 10.56 LATER-01 收尾：候选保留摘要（2026-11-17，已实施）

背景：§10 要求“候选清理使用独立保留策略，不因试验失败删除用户文件或未协调 unknown”。LATER-03 已有扩展槽位保留摘要，改进候选侧仍缺同类只读结论。本切片补齐。schema 保持 **34**。

实现文件：

- `src/contracts/improvement.ts`：保留策略、候选保留状态、`ImprovementRetentionCandidate`/`ImprovementRetentionView`。
- `src/application/improvementCandidateService.ts`：`retention`/`retentionForDevice`。
- `src/application/workbenchService.ts`、`workbenchPage.ts`：`getImprovementRetention`/`getImprovementRetentionPage` 与只读页。
- `src/entries/later01ImprovementDemo.ts`：`retention` 行。
- 测试：`test/application/improvementCandidateService.test.ts`（+4 项）。

行为边界：

- 只读计数：不删除候选、证据或决定，不读文件、不执行清理。
- 未决必须保留：等待审查与已拒绝候选 `must_keep=true`；未评估仍只允许人工清理。
- 策略固定：`policy="manual_only"`、`auto_deleted=0`。
- 手机只读：`retentionForDevice` 拒绝本机 actor。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- 定向：3 文件/24 项通过。
- `npm test`：165 文件、1549 项通过、1 项跳过，共 1550 项。
- 演示：`retention: total=1 awaiting=0 rejected=1 not_evaluated=0 policy=manual_only auto_deleted=0`。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 不因失败删除 | 固定策略 | `auto_deleted=0` | 通过 / L0 |
| 未决必须保留 | `must_keep` | 状态前后对照 | 通过 / L0 |
| 只读 | 无清理入口 | 页面无表单 | 通过 / L0 |
| 手机不能清理 | 设备只读 | 本机 actor 被拒 | 通过 / L0 |

### 10.57 LATER-05 切片 1：邮件变体载荷契约（2026-11-17，已实施）

背景：R7 §6 把云草稿与 reply/reply_all/forward 列为未开始；路线图 LATER-05 要求各动作分别定义载荷、披露范围、能力与验收，不随 `email.send` 自动开放。本切片只做离线载荷契约。schema 保持 **34**。

实现文件：

- `src/contracts/emailVariant.ts`：变体种类、收件人来源、正文来源、严格记录、能力开关与只读视图。
- `src/domain/emailVariant.ts`：固定顺序校验与登记结果。
- `src/application/emailVariantService.ts`：`register`/`list`/`get`。
- `src/entries/later05EmailVariantDemo.ts`、`package.json` `later:email-variant`。
- 测试：`test/domain/emailVariant.test.ts`（7 项）、`test/application/emailVariant.test.ts`（3 项）。

行为边界：

- 能力不继承：三种变体各自需要宿主显式开放，缺省全关。
- 披露不放宽：变体 visibility 不得比来源更宽。
- 收件人语义分开：`reply` 只回发件人、`reply_all` 不得新增第三方、`forward` 必须显式新增第三方。
- 只登记声明：不读正文、不查联系人、不连账户、不建计划、不批准、不派发。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- 定向：2 文件/10 项通过。
- `npm test`：167 文件、1559 项通过、1 项跳过，共 1560 项。
- 演示 `npm run later:email-variant`：默认 `capability_not_granted`、`reply` 接受、`forward` 未开放被拒、`visibility_widened`、`dispatch_supported=false`、`body_reads=0 contacts_queried=0 plans_created=0 sends=0`。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 能力不随 send 开放 | 独立能力开关 | 默认全关拒绝 | 通过 / L0 |
| 披露不得放宽 | 可见性等级比较 | 放宽 `visibility_widened` | 通过 / L0 |
| 收件人语义分离 | 按种类校验 | reply/reply_all/forward 断言 | 通过 / L0 |
| 只登记不执行 | 无计划/派发端口 | 演示 effects 全 0 | 通过 / L0 |
| 摘要不含正文 | 视图只含计数 | 列表断言 | 通过 / L0 |

### 10.58 LATER-05 切片 2：邮件变体的工作台只读入口（2026-11-17，已实施）

背景：切片 1 只提供台账与演示，宿主尚无本机只读视图核对已登记变体与能力开关。本切片接入工作台。schema 保持 **34**。

实现文件：

- `src/application/workbenchService.ts`：可选 `emailVariants`、`listEmailVariants`/`getEmailVariantPage`、空视图常量。
- `src/application/workbenchPage.ts`：`renderEmailVariantPage`。
- `src/application/services.ts`、`test/support/harness.ts`：装配与测试入口。
- 测试：`test/application/emailVariant.test.ts`（+2 项）。

行为边界：

- 只读：不创建计划、不批准、不派发，页面无表单/脚本。
- 不泄露正文：只显示计数、披露范围与能力开关，不含地址或附件名。
- 未装配失败关闭：固定空视图，不伪造变体。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- 定向：1 文件/5 项通过。
- `npm test`：167 文件、1561 项通过、1 项跳过，共 1562 项。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 只读核对 | 页面与视图 | 断言无 `<form`/`<script` | 通过 / L0 |
| 能力可见 | 显示三个开关 | 开放/关闭断言 | 通过 / L0 |
| 不泄露正文 | 只含计数 | 视图断言 | 通过 / L0 |
| 未装配失败关闭 | 固定空视图 | 空视图断言 | 通过 / L0 |

### 10.59 LATER-05 切片 3：手机端邮件变体只读入口（2026-11-17，已实施）

背景：切片 1/2 只在本机提供台账与页面；手机端尚无只读核对入口。本切片补三个只读路由，仍不提供任何写入口。schema 保持 **34**。

实现文件：

- `src/application/emailVariantService.ts`：`listForDevice`/`getForDevice`，`list`/`get` 复用同一只读路径。
- `src/application/mobileHttpHandler.ts`：`GET /mobile/email-variant`、`/page`、`/{variant_id}`。
- `src/application/mobilePage.ts`：`renderMobileEmailVariantPage`。
- `src/application/services.ts`：`createMobileHttpHandler` 新增可选 `emailVariants`。
- 测试：`test/application/mobileEmailVariantHttp.test.ts`（2 项）。

行为边界：

- 只读：不创建计划、不批准、不派发。
- actor 由会话派生：本机 actor 不能冒用。
- 不泄露正文：只含计数、披露范围与能力开关。
- 未装配失败关闭：409，无会话 401。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- 定向：2 文件/7 项通过。
- `npm test`：168 文件、1563 项通过、1 项跳过，共 1564 项。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 手机只读 | 三个 GET 路由 | 列表/页面/单条断言 | 通过 / L0 |
| actor 由会话派生 | `paired_device` | 本机 actor 被拒 | 通过 / L0 |
| 不泄露正文 | 只含计数 | 响应体断言 | 通过 / L0 |
| 无写入口 | 无表单/脚本 | 断言无 `<form` | 通过 / L0 |
| 未装配失败关闭 | 409 | 独立 handler | 通过 / L0 |

### 10.60 LATER-05 切片 4：云草稿映射契约（2026-11-17，已实施）

背景：R7 明确未实现云草稿 create/update/delete 与远端草稿删除。远端草稿是外部副作用，需要先有“声明 + 能力 + 漂移判定”的离线契约。本切片补契约与台账。schema 保持 **34**。

实现文件：

- `src/contracts/cloudDraft.ts`：操作、状态、严格映射、能力开关与只读视图。
- `src/domain/cloudDraft.ts`：固定顺序校验、登记结果与内容一致性判定。
- `src/application/cloudDraftService.ts`：`register`/`list`/`get`/`listForDevice`。
- `src/entries/later05CloudDraftDemo.ts`、`package.json` `later:cloud-draft`。
- 测试：`test/domain/cloudDraft.test.ts`（5 项）、`test/application/cloudDraft.test.ts`（4 项）。

行为边界：

- 远端写始终不允许：`remote_writes="not_permitted"`、`remote_write_supported=false`。
- 能力不默认开放：三种操作需宿主逐一开启。
- 删除必须已确认：`delete` 只在 `confirmed` 状态下允许登记。
- 漂移可见：远端摘要已声明且不一致即 `remote_drift`；未知不算一致。
- 不触碰远端：不调用 API、不创建/更新/删除、不读正文、不接触凭据。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- 定向：2 文件/9 项通过。
- `npm test`：170 文件、1572 项通过、1 项跳过，共 1573 项。
- 演示 `npm run later:cloud-draft`：默认 `operation_not_allowed`、`remote_writes=not_permitted`、删除未开放被拒、`remote_drift`、`remote_calls=0 remote_creates=0 remote_deletes=0`。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 远端写不开放 | 固定标记 | 视图与登记断言 | 通过 / L0 |
| 能力不默认开 | 独立开关 | 默认拒绝 | 通过 / L0 |
| 删除需确认 | 状态门 | `delete_requires_confirmation` | 通过 / L0 |
| 漂移可见 | 摘要比较 | `remote_drift`/`drift` | 通过 / L0 |
| 不触碰远端 | 无远端端口 | 演示 effects 全 0 | 通过 / L0 |

### 10.61 LATER-05 切片 5：云草稿映射的本机与手机只读入口（2026-11-17，已实施）

背景：切片 4 只有台账与演示，宿主与手机缺少只读核对视图。本切片接入两处只读入口，仍不开放任何远端写。schema 保持 **34**。

实现文件：

- `src/application/workbenchService.ts`：可选 `cloudDrafts`、`listCloudDrafts`/`getCloudDraftPage`、空视图常量。
- `src/application/workbenchPage.ts`：`renderCloudDraftPage`。
- `src/application/mobileHttpHandler.ts`、`mobilePage.ts`：三个只读手机路由与页面。
- `src/application/cloudDraftService.ts`：`getForDevice`。
- `src/application/services.ts`、`test/support/harness.ts`：装配与测试入口。
- 测试：`test/application/cloudDraft.test.ts`（+3 项）、`test/application/mobileCloudDraftHttp.test.ts`（2 项）。

行为边界：

- 只读：不调用远端 API、不创建/更新/删除远端草稿。
- 手机不能写：`listForDevice`/`getForDevice` 只接受 `paired_device`。
- 不泄露远端标识：页面与视图只含摘要与计数。
- 未装配失败关闭：空视图、手机 409。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- 定向：2 文件/9 项通过。
- `npm test`：171 文件、1577 项通过、1 项跳过，共 1578 项。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 本机只读 | 页面与视图 | 无表单断言 | 通过 / L0 |
| 手机只读 | 三个 GET | 会话与 401 断言 | 通过 / L0 |
| 不写远端 | 无远端端口 | `remote_write_supported=false` | 通过 / L0 |
| 不泄露标识 | 只含摘要 | 响应体断言 | 通过 / L0 |
| 未装配失败关闭 | 空视图/409 | 断言 | 通过 / L0 |

### 10.62 S1 首轮任务切片 1：A 级声明式字段映射（2026-11-17，已实施）

背景：§9.3 要求用一个声明式扩展验证 agent 确实能扩展任务能力：把合成课程通知归一成候选截止草稿，验证去重、缺字段、时区错误、注入正文与零业务写。本切片实现该解释器。schema 保持 **34**。

实现文件：

- `src/contracts/declarativeMapping.ts`：来源/目标字段白名单、三种变换、严格映射与来源记录、固定拒绝原因与只读视图。
- `src/domain/declarativeMapping.ts`：固定顺序应用规则、时间与时区校验、草稿去重摘要。
- `src/application/declarativeMappingService.ts`：`apply`/`list`/`get`。
- `src/entries/s1DeclarativeMappingDemo.ts`、`package.json` `s1:declarative`。
- 测试：`test/domain/declarativeMapping.test.ts`（6 项）、`test/application/declarativeMapping.test.ts`（4 项）。

行为边界：

- 只有白名单：不接受任意键名、嵌套结构或模板；额外键 `invalid_request`。
- 时区必须明确：缺偏移 `missing_timezone`，非法时间 `invalid_datetime`。
- 注入不改变结构：含控制字符（含换行）直接拒绝。
- 零业务写：不创建 Commitment、不调用连接器、不访问网络、不读正文。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- 定向：2 文件/10 项通过。
- `npm test`：173 文件、1587 项通过、1 项跳过，共 1588 项。
- 演示 `npm run s1:declarative`：`draft`（`due=2026-11-20T15:59:00.000Z`）、`duplicate_draft`、`missing_timezone`、`missing_source_field`、`control_characters`、`business_writes=none`、`commits=0 commitments_created=0 connector_calls=0 network_calls=0`。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 白名单字段 | 枚举 + 严格对象 | 额外键 `invalid_request` | 通过 / L0 |
| 去重 | 草稿摘要 | `duplicate_draft` | 通过 / L0 |
| 缺字段 | 固定顺序 | `missing_source_field` | 通过 / L0 |
| 时区错误 | 偏移校验 | `missing_timezone`/`invalid_datetime` | 通过 / L0 |
| 注入正文 | 控制字符拒绝 | `control_characters` | 通过 / L0 |
| 零业务写 | 无业务端口 | 演示 effects 全 0 | 通过 / L0 |

### 10.63 S1 首轮任务切片 2：合成第二课程平台适配器候选（2026-11-17，已实施）

背景：§9.3 第二个首轮任务是“从固定 CourseReadConnector 协议生成合成第二课程平台适配器和假响应测试；先只生成 diff 与证据，在隔离完成前不在产品运行”。本切片先落候选与证据的离线契约，避免直接生成可执行代码。schema 保持 **34**。

实现文件：

- `src/contracts/courseReadAdapterCandidate.ts`：五类协议方法、十类证据、禁止能力、严格候选与只读视图。
- `src/domain/courseReadAdapterCandidate.ts`：固定顺序校验与只读摘要。
- `src/application/courseReadAdapterCandidateService.ts`：`register`/`list`/`get`。
- `src/entries/s1CourseAdapterDemo.ts`、`package.json` `s1:course-adapter`。
- 测试：`test/domain/courseReadAdapterCandidate.test.ts`（5 项）、`test/application/courseReadAdapterCandidate.test.ts`（3 项）。

行为边界：

- 只读协议：方法必须落在 `course.read.v1` 五类内，缺一即 `method_missing`。
- 写能力禁止：提交/上传/任意网络/秘密/宿主 shell 一律拒绝。
- 证据必须齐全：五种方法结果 + 五类错误响应，缺一即 `evidence_missing`。
- 不注册运行：`runtime="not_registered"`，不生成代码、不构建、不联网。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- 定向：2 文件/8 项通过。
- 演示 `npm run s1:course-adapter`：`accepted`（`methods=5 evidence=10 runtime=not_registered`）、`method_missing`、`capability_forbidden`、`code_generated=0 builds=0 connector_registrations=0 network_calls=0`；全量 175 文件/1595 通过+1 跳过（1596），typecheck/build 通过。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 只用固定只读协议 | 方法白名单 | 协议外/缺方法拒绝 | 通过 / L0 |
| 写能力禁止 | 禁止能力集合 | 六类能力拒绝 | 通过 / L0 |
| 假响应证据齐全 | 十类证据 | 缺错误证据拒绝 | 通过 / L0 |
| 不在产品运行 | 固定 `not_registered` | 视图断言 | 通过 / L0 |
| 不泄露代码 | 只含方法/证据类别 | 摘要不含 diff | 通过 / L0 |

### 10.64 S1 首轮任务切片 3：两个首轮候选的本机只读审查页（2026-11-17，已实施）

背景：切片 1/2 只有服务与演示，宿主缺少本机审查面。§9.3 要求先看 diff 与证据再决定，因此补两个只读页。schema 保持 **34**。

实现文件：

- `src/application/workbenchService.ts`：可选 `declarativeMappings`/`courseReadCandidates` 与四个只读方法、两个空视图常量。
- `src/application/workbenchPage.ts`：`renderDeclarativeMappingPage`、`renderCourseReadCandidatePage`。
- `src/application/services.ts`、`test/support/harness.ts`：装配与测试入口。
- 测试：`test/application/declarativeMapping.test.ts`（+2 项）、`test/application/courseReadAdapterCandidate.test.ts`（+2 项）。

行为边界：

- 只读：不执行映射写业务表、不注册连接器、不运行候选。
- 不泄露内容：映射页不含字段值或草稿正文；候选页不含 diff 或假响应。
- 未装配失败关闭：固定空视图，锁定页不含标识。
- 手机不开放：首轮试验只在本机审查。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- 定向：2 文件/11 项通过。
- `npm test`：175 文件、1599 项通过、1 项跳过，共 1600 项。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 本机审查面 | 两个只读页 | 页面断言 | 通过 / L0 |
| 不泄露内容 | 只含计数/缺口 | 不含字段值与摘要 | 通过 / L0 |
| 无写入口 | 无表单/脚本 | 断言 | 通过 / L0 |
| 未装配失败关闭 | 空视图 | 断言 | 通过 / L0 |

### 10.65 S1 切片 4：工作区补丁应用日志与恢复/回退判定（2026-11-17，已实施）

背景：§6.3 要求补丁应用有持久日志、中断可核对、回退只还原仍为 after 的文件。此前只有设计描述。本切片落离线契约与台账。schema 保持 **34**。

实现文件：

- `src/contracts/workspacePatch.ts`：批次/文件/回退状态、严格批次与观察输入、只读视图。
- `src/domain/workspacePatch.ts`：`assessWorkspaceRecovery`/`assessWorkspaceRollback`。
- `src/application/workspacePatchService.ts`：`stageFile`/`recovery`/`rollback`/`list`/`get`。
- `src/entries/s1WorkspacePatchDemo.ts`、`package.json` `s1:workspace-patch`。
- 测试：`test/domain/workspacePatch.test.ts`（5 项）、`test/application/workspacePatch.test.ts`（4 项）。

行为边界：

- 只判定不写入：不替换文件、不写字节、不操作 git 索引。
- 恢复不猜意图：第三种内容标 `modified` 并要求人工核对，`reapply=not_run`。
- 回退失败可见：发现用户修改即保留并整体 `rollback_blocked`。
- 阶段只前进：`pending → applied`，重复推进 `stage_regression`。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- 定向：2 文件/9 项通过。
- `npm test`：177 文件、1608 项通过、1 项跳过，共 1609 项。
- 演示 `npm run s1:workspace-patch`：`stage`、`stage_regression`、`recovery modified=1`、`rollback_blocked`、`files_replaced=0 bytes_written=0 git_operations=0`。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 中断可核对 | 三态判定 | 三种观察断言 | 通过 / L0 |
| 不重放补丁 | `reapply=not_run` | 固定值断言 | 通过 / L0 |
| 回退只还原 after | 摘要比较 | `restore`/`keep_modified` | 通过 / L0 |
| 不用 git 覆盖 | `git_operations=none` | 固定值断言 | 通过 / L0 |
| 阶段只前进 | 重复拒绝 | `stage_regression` | 通过 / L0 |

### 10.66 S1 切片 5：工作区补丁应用前预检（2026-11-17，已实施）

背景：§6.3 第 1–2 点要求“预检任一冲突整批零写入”“检测到外部编辑立即停下，不继续覆盖”。切片 4 只有阶段与恢复/回退，缺少替换前的预检。本切片补齐。schema 保持 **34**。

实现文件：

- `src/contracts/workspacePatch.ts`：预检输入、固定原因与预检结论。
- `src/domain/workspacePatch.ts`：`preflightWorkspacePatch` 固定顺序判定。
- `src/application/workspacePatchService.ts`：`preflight`。
- `src/entries/s1WorkspacePatchDemo.ts`：`preflight`/`preflight-ready` 行。
- 测试：`test/domain/workspacePatch.test.ts`（+3 项）、`test/application/workspacePatch.test.ts`（+1 项）。

行为边界：

- 整批零写入：任一冲突即 blocked，不写字节、不改阶段。
- 顺序固定：批次状态 → 基线 → 批准 → 策略 → 逐文件字节。
- 外部编辑可见：冲突文件逐个列出。
- 通过不等于已写入：预检通过仍需逐文件复核与阶段登记。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- 定向：2 文件/13 项通过。
- `npm test`：177 文件、1612 项通过、1 项跳过，共 1613 项。
- 演示 `npm run s1:workspace-patch`：`preflight`（`external_edit conflicts=src/a.ts writes=none`）、`preflight-ready`（`outcome=ready writes=none`）、`preflight_writes=0`。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 冲突整批零写入 | blocked 结论 | 四种冲突断言 | 通过 / L0 |
| 外部编辑可见 | 冲突清单 | `conflicts` 断言 | 通过 / L0 |
| 顺序固定 | 逐项前置 | 各分支断言 | 通过 / L0 |
| 不写字节 | 固定 `writes=none` | 固定值断言 | 通过 / L0 |
| 通过不改阶段 | 只读判定 | 批次仍 `prepared` | 通过 / L0 |

### 10.67 S1 切片 6：工作区补丁应用日志持久化（2026-11-17，已实施）

背景：§6.3 第 2 点要求“持久记录逐文件阶段”。切片 4/5 只有内存态日志，重启即失，无法在崩溃后核对。本切片落持久表。schema 由 **34** 升至 **35**。

实现文件：

- `src/infrastructure/sqlite/migrations.ts`：v35 `workspace_patch_batches`。
- `src/ports/domainStore.ts`、`infrastructure/sqlite/domainStore.ts`：`listWorkspacePatches`/`saveWorkspacePatch`。
- `src/contracts/common.ts`：schema 版本 35。
- `src/application/workspacePatchService.ts`：构造期写入缺失批次并以日志为准加载；阶段推进保存成功后才替换内存；单批次 256 KiB 上限。
- 测试：`test/application/workspacePatch.test.ts`（+2 项），5 个迁移/回退用例同步 v35。

行为边界：

- 日志权威：重启后以持久记录为准，保留进度与阶段。
- 失败关闭：记录无效或重复 `internal_error`；超限 `payload_too_large`。
- 只存摘要：路径、前后摘要与阶段，不存文件字节或用户内容。
- 仍不写入工作区：不替换文件、不操作 git。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- 定向：2 文件/15 项通过；迁移与回退 5 文件/39 项通过。
- `npm test`：177 文件、1614 项通过、1 项跳过，共 1615 项。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 阶段持久化 | v35 表 + upsert | 重启后阶段保留 | 通过 / L0 |
| 日志权威 | 加载覆盖内存 | 已完成文件仍拒绝回退 | 通过 / L0 |
| 损坏失败关闭 | 结构校验 | `internal_error` | 通过 / L0 |
| 不存正文 | 只含摘要与阶段 | 表结构断言 | 通过 / L0 |
| 迁移可回退 | 迁移用例同步 | 5 文件/39 项 | 通过 / L0 |

### 10.68 S1 切片 7：工作区补丁日志的本机只读页（2026-11-17，已实施）

背景：切片 4–6 已有判定、预检与持久日志，但宿主缺少可读入口。本切片补本机只读页，仍不提供执行入口。schema 保持 **35**。

实现文件：

- `src/application/workbenchService.ts`：可选 `workspacePatches`、三个只读方法与空视图常量。
- `src/application/workbenchPage.ts`：`renderWorkspacePatchPage`、`renderWorkspacePatchDetailPage`。
- `src/application/services.ts`、`test/support/harness.ts`：装配与测试入口。
- 测试：`test/application/workspacePatch.test.ts`（+3 项）。

行为边界：

- 只读：不预检、不替换、不恢复、不回退。
- 不泄露路径：页面只含计数与状态，不含路径清单或摘要。
- 未装配失败关闭：空视图；详情未装配 `precondition_failed`。
- 手机不开放：补丁日志只在本机审查。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- 定向：1 文件/10 项通过。
- `npm test`：177 文件、1617 项通过、1 项跳过，共 1618 项。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 只读审查 | 列表与详情 | 页面断言 | 通过 / L0 |
| 不泄露路径 | 只含计数 | 不含路径/摘要 | 通过 / L0 |
| 无执行入口 | 无表单/脚本 | 断言 | 通过 / L0 |
| 未装配失败关闭 | 空视图/`precondition_failed` | 断言 | 通过 / L0 |

### 10.69 LATER-02 收尾：证据绑定固定工具链（2026-11-17，已实施）

背景：§9.2 要求“固定工具链”，但此前证据只校验候选摘要与清单，任意 `toolchain_digest` 都能通过。本切片把请求声明的工具链纳入校验。schema 保持 **35**。

实现文件：

- `src/contracts/improvement.ts`：请求新增可选 `toolchain_digest`。
- `src/contracts/improvementEvaluation.ts`：新增拒绝原因 `toolchain_mismatch`。
- `src/domain/improvementEvaluation.ts`：`evaluateImprovementEvidence` 新增期望工具链参数与校验分支。
- `src/application/improvementCandidateService.ts`：登记与加载都传入请求工具链。
- 测试：`test/domain/improvementEvaluation.test.ts`（+1 项），各请求 fixture 补 `toolchain_digest`。

行为边界：

- 未声明即拒绝：请求无 `toolchain_digest` 时证据一律 `toolchain_mismatch`，不默认放行。
- 顺序固定：`candidate_mismatch` → `checklist_mismatch` → `toolchain_mismatch` → 检查项。
- 只影响证据：候选范围、清单内容与工件摘要规则不变。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- 定向：6 文件/34 项通过。
- `npm test`：177 文件、1618 项通过、1 项跳过，共 1619 项。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 工具链必须一致 | 期望值比对 | 不一致拒绝 | 通过 / L0 |
| 未声明不放行 | 缺省即拒绝 | 未声明用例 | 通过 / L0 |
| 顺序固定 | 分支位置 | 清单后、检查前 | 通过 / L0 |
| 只影响证据 | 未改候选/清单规则 | 既有 34 项全绿 | 通过 / L0 |

### 10.70 LATER-01 收尾：候选登记受轮数预算约束（2026-11-17，已实施）

背景：§7.2 要求达到预算即停止。此前 `max_rounds` 只在只读 `budget` 视图中使用，登记路径可无限追加候选（仅受 64 条上限）。本切片把轮数预算接到登记。schema 保持 **35**。

实现文件：

- `src/application/improvementCandidateService.ts`：`register` 增加轮数门。
- `src/entries/later01ImprovementDemo.ts`：保持原输出（演示本身不超预算）。
- 测试：`test/application/improvementCandidateService.test.ts`（+1 项）。

行为边界：

- 达到轮数即拒绝：`budget_exhausted`，零写入、不递增 revision。
- 顺序固定：停止 → 重复 → 轮数 → 容量。
- 不自动停止：只拒绝新候选，不写停止事实，也不改变既有候选。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- 定向：5 文件/31 项通过。
- `npm test`：177 文件、1619 项通过、1 项跳过，共 1620 项。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 达到预算停止 | 登记轮数门 | `max_rounds=1` 后拒绝 | 通过 / L0 |
| 零写入 | 拒绝在持久化前 | 列表仍 1 条 | 通过 / L0 |
| 顺序固定 | 检查位置 | 停止/重复优先 | 通过 / L0 |
| 不自动停止 | 未写停止事实 | 视图 `stopped=none` | 通过 / L0 |

### 10.71 LATER-02 收尾：证据绑定固定 fixture（2026-11-17，已实施）

背景：§9.2 要求固定工具链与 fixture。上一片只绑定了工具链，评估与隔离证据仍可携带任意 `fixture_digest`。本切片把请求声明的 fixture 纳入两条校验链。schema 保持 **35**。

实现文件：

- `src/contracts/improvement.ts`：请求新增可选 `fixture_digest`。
- `src/contracts/improvementEvaluation.ts`、`improvementIsolation.ts`：各新增拒绝原因 `fixture_mismatch`。
- `src/domain/improvementEvaluation.ts`、`improvementIsolation.ts`：新增期望 fixture 参数与校验分支。
- `src/application/improvementCandidateService.ts`：登记与加载都传入请求 fixture。
- 测试：领域 +2 项，各请求 fixture 补 `fixture_digest`。

行为边界：

- 未声明即拒绝：请求无 `fixture_digest` 时评估与隔离证据都失败关闭。
- 顺序固定：评估在工具链之后、检查项之前；隔离在工件摘要之后、边界检查之前。
- 只影响证据：候选范围、清单内容与边界规则不变。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- 定向：7 文件/41 项通过。
- `npm test`：177 文件、1621 项通过、1 项跳过，共 1622 项。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| fixture 必须一致 | 期望值比对 | 不一致拒绝 | 通过 / L0 |
| 未声明不放行 | 缺省即拒绝 | 未声明用例 | 通过 / L0 |
| 两条链都校验 | 评估 + 隔离 | 各自用例 | 通过 / L0 |
| 只影响证据 | 未改其他规则 | 既有 41 项全绿 | 通过 / L0 |

### 10.72 S1 切片 8：补丁批次中断登记与阶段门（2026-11-17，已实施）

背景：§6.3 规定中断进入 `interrupted`/`recovery_required`。此前服务只能产生 `applying`/`applied`，中断态只能由宿主直接写入，且中断后仍可继续推进阶段。本切片补中断入口与阶段门。schema 保持 **35**。

实现文件：

- `src/contracts/workspacePatch.ts`：中断原因、中断输入与结果；两个新拒绝原因。
- `src/application/workspacePatchService.ts`：`interrupt` 与 `stageFile` 阶段门。
- `src/entries/s1WorkspacePatchDemo.ts`：`interrupt`/`interrupt-blocked` 行，演示批次从 `prepared` 开始。
- 测试：`test/application/workspacePatch.test.ts`（+4 项）。

行为边界：

- 只改状态：中断不恢复、不回退、不重放，已应用文件保持原状。
- 中断后停止替换：`stageFile` 返回 `batch_already_interrupted`。
- 已完成批次不可改写：`applied` 返回 `batch_not_applying`。
- 状态持久化：重启后仍阻止推进。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- 定向：1 文件/14 项通过。
- `npm test`：177 文件、1625 项通过、1 项跳过，共 1626 项。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 中断可登记 | `interrupt` | 两种状态断言 | 通过 / L0 |
| 中断后停止替换 | 阶段门 | `batch_already_interrupted` | 通过 / L0 |
| 已完成不可改写 | 阶段门 | `batch_not_applying` | 通过 / L0 |
| 重复中断拒绝 | 状态检查 | 断言 | 通过 / L0 |
| 状态持久化 | 保存后替换 | 重启后仍阻止 | 通过 / L0 |

### 10.73 S1 切片 9：补丁批次恢复处置登记（2026-11-17，已实施）

背景：§6.3 第 3–4 点要求恢复/回退绑定原批准与当前策略，必要时重新批准。切片 8 只能登记中断，缺少“接下来怎么办”的结论。本切片补处置登记。schema 保持 **35**。

实现文件：

- `src/contracts/workspacePatch.ts`：处置动作、输入与结果。
- `src/application/workspacePatchService.ts`：`resolve`。
- `src/entries/s1WorkspacePatchDemo.ts`：`resolve`/`resolve-stale` 行。
- 测试：`test/application/workspacePatch.test.ts`（+3 项）。

行为边界：

- 只登记结论：不重放补丁、不写文件、不恢复旧权限。
- 批准/策略变化必须重新批准：非 `abandon` 动作返回 `reapproval_required`。**（2026-11-17 修正：实际实现是拒绝而不是登记，且未写日志；见 §10.75。）**
- 状态门：只有 `interrupted`/`recovery_required` 可处置。
- 不自动批准：`reapproval_required` 只说明需要重新批准。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- 定向：1 文件/17 项通过。
- `npm test`：177 文件、1628 项通过、1 项跳过，共 1629 项。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 恢复结论可登记 | `resolve` | 三种动作断言 | 通过 / L0 |
| 批准/策略变化需重批 | 摘要比对 | `reapproval_required` | 通过 / L0 |
| 放弃不受影响 | 例外分支 | `abandon` 通过 | 通过 / L0 |
| 未中断不可处置 | 状态门 | `batch_not_interrupted` | 通过 / L0 |

### 10.74 S1 切片 10：补丁批次回退结论登记（2026-11-17，已实施）

背景：§6.3 第 4 点要求“回退另记 `rolled_back`/`rollback_blocked`，不把异常统一报成‘未修改’”。切片 4 的 `rollback` 只返回判定，不落日志，`rollback_state` 在视图里始终为空，重启即失。本切片补结论登记。schema 保持 **35**。

实现文件：

- `src/contracts/workspacePatch.ts`：批次可选 `rollback` 记录与两项自洽校验；视图新增回退计数；新增拒绝原因 `nothing_applied`。
- `src/application/workspacePatchService.ts`：`rollback` 写入结论、重复拒绝、从未写入拒绝；`view` 投影计数。
- `src/application/workbenchPage.ts`：详情页显示回退状态与可还原/保留计数。
- `src/entries/s1WorkspacePatchDemo.ts`：`rollback-again`/`rollback-view` 行。
- 测试：`test/application/workspacePatch.test.ts`（+5 项）。

行为边界：

- 只记结论：回退不替换文件、不操作 git、不撤回远端效果、不恢复已撤销权限。
- 一次一结论：同一批次重复回退 `already_rolled_back`，不让过期观察覆盖上一次结果。
- 不虚报受阻：从未写入的批次返回 `nothing_applied`，不标 `rollback_blocked`。
- 结论持久：重启后仍显示状态与计数，且仍拒绝重复回退。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- 定向：1 文件/22 项通过。
- `npm test`：177 文件、1633 项通过、1 项跳过，共 1634 项。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 回退结论可查 | 批次 `rollback` | 视图与详情页断言 | 通过 / L0 |
| 重复回退拒绝 | 日志检查 | `already_rolled_back` | 通过 / L0 |
| 未写入不报受阻 | 观察与日志比对 | `nothing_applied` | 通过 / L0 |
| 计数自洽 | 两项 refine | 构造期拒绝 | 通过 / L0 |
| 结论持久 | 保存后替换 | 重启后仍可读 | 通过 / L0 |

### 10.75 S1 切片 11：补丁批次处置结论持久化（2026-11-17，已实施）

背景：切片 9 的 `resolve` 声称“只登记结论”，实际既不写批次日志也不在视图暴露，重启即失；且对批准/策略变化返回 `reapproval_required` 拒绝，等于用失败代替登记。本切片把处置结论真正落到日志，并把该判定改为事实标记。schema 保持 **35**。

实现文件：

- `src/contracts/workspacePatch.ts`：批次可选 `resolution` 记录；拒绝原因 `reapproval_required` 换成 `already_resolved`；视图新增 `resolution_action`/`reapproval_required`。
- `src/application/workspacePatchService.ts`：`resolve` 写入结论、重复拒绝、派生 `reapproval_required`；`freezeBatch` 同步冻结；`view` 投影。
- `src/application/workbenchPage.ts`：详情页显示处置动作与是否需要重新批准。
- `src/entries/s1WorkspacePatchDemo.ts`：`resolve-again`/`resolve-view`/`resolve-stale` 行。
- 测试：`test/application/workspacePatch.test.ts`（+1 项，改写 2 项）。

行为边界：

- 登记而非拒绝：批准/策略变化只让 `reapproval_required=true`，处置本身仍然成立。
- 放弃不需要重批：`abandon` 表示不再推进，`reapproval_required` 恒为 `false`。
- 一次一结论：同一批次重复处置 `already_resolved`，不让后续结论覆盖已定事实。
- 不改写批准：只记录摘要比对结果，不修改原批准、策略或阶段。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- 定向：1 文件/23 项通过。
- `npm test`：177 文件、1634 项通过、1 项跳过，共 1635 项。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 处置结论落日志 | 批次 `resolution` | 视图与重启断言 | 通过 / L0 |
| 变化只标记不拒绝 | 派生布尔 | 两种动作断言 | 通过 / L0 |
| 放弃不需重批 | 分支 | `abandon` 断言 | 通过 / L0 |
| 重复处置拒绝 | 日志检查 | `already_resolved` | 通过 / L0 |
### 10.76 S1 切片 12：补丁批次回退后的阶段与预检门（2026-11-17，已实施）

背景：切片 10 只把回退结论写入日志，批次状态仍停在 `interrupted` 之外的原值，`stageFile` 的状态门不认识回退结论；`already_rolled_back` 在切片 4 就定义了却从未被返回。另外构造期 `persistAll` 直接 `JSON.parse` 已存日志，损坏时抛原始 `SyntaxError` 而不是失败关闭。schema 保持 **35**。

实现文件：

- `src/contracts/workspacePatch.ts`：预检原因新增 `already_rolled_back`。
- `src/application/workspacePatchService.ts`：`stageFile` 先查回退结论；`persistAll` 显式解析并失败关闭。
- `src/domain/workspacePatch.ts`：预检在批次状态后检查回退结论。
- `src/entries/s1WorkspacePatchDemo.ts`：`stage-after-rollback` 行。
- 测试：`test/application/workspacePatch.test.ts`（+2 项）。

行为边界：

- 回退后停止替换：`stageFile` 返回 `already_rolled_back`，不因批次状态仍是 `interrupted` 而放行。
- 崩溃窗口也阻断：批次仍 `prepared` 但已登记回退时，预检 `already_rolled_back`、零写入。
- 损坏日志失败关闭：非 JSON 与结构无效一样是 `internal_error`，不按空日志覆盖。
- 不改变回退判定：仍只还原当前等于 after 的文件，`git_operations` 仍为 `none`。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- 定向：1 文件/25 项通过。
- `npm test`：177 文件、1636 项通过、1 项跳过，共 1637 项。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 回退后停止替换 | `stageFile` 前置检查 | `already_rolled_back` | 通过 / L0 |
| 崩溃窗口阻断预检 | 预检新增原因 | `prepared` + 回退结论 | 通过 / L0 |
| 损坏日志失败关闭 | `persistAll` 显式解析 | 非 JSON 用例 | 通过 / L0 |
### 10.77 S1 切片 13：补丁批次准备登记（2026-11-17，已实施）

背景：§6.3 第 1 点要求先把本批意图持久化，写入失败时目标工作区零写入。此前批次只能由构造参数种入，服务没有准备入口，宿主只能自己拼 JSON 调存储，绕过校验与容量上限。schema 保持 **35**。

实现文件：

- `src/contracts/workspacePatch.ts`：准备输入/结果、逐文件声明 schema、`WORKSPACE_PATCH_MAX_BATCHES`。
- `src/application/workspacePatchService.ts`：`prepare` 登记意图、两项失败关闭、保存失败抛出。
- `src/ports/logger.ts`：命令名 `prepareWorkspacePatch`。
- `src/entries/s1WorkspacePatchDemo.ts`：`prepare`/`prepare-again` 行。
- 测试：`test/application/workspacePatch.test.ts`（+3 项）。

行为边界：

- 只登记意图：不接收字节、不写暂存区、不替换文件，`writes` 恒为 `none`。
- 保存失败即止：`persistBatch` 抛错时不进入内存，调用方不得开始替换。
- 准备不等于推进：批次进入 `prepared`，仍需显式 `stageFile`。
- 不覆盖既有批次：重复标识 `batch_exists`，超限 `capacity_exceeded`。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- 定向：1 文件/28 项通过。
- `npm test`：177 文件、1639 项通过、1 项跳过，共 1640 项。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 意图先持久化 | `prepare` | 视图与重启断言 | 通过 / L0 |
| 准备不写文件 | 固定 `writes=none` | 结果断言 | 通过 / L0 |
| 准备不等于推进 | 仍走 `stageFile` | 阶段断言 | 通过 / L0 |
| 不覆盖既有批次 | `batch_exists` | 重复用例 | 通过 / L0 |
| 非法输入零落库 | schema 校验 | `invalid_request` | 通过 / L0 |
### 10.78 S1 切片 14：阶段推进绑定提交后字节（2026-11-17，已实施）

背景：§6.3 第 2 点要求提交前复核当前字节并持久记录阶段。此前 `stageFile` 只接收批次与路径，服务无法区分“已替换”与“尚未替换”，任何调用方都能直接把文件标成 `applied`，使恢复/回退判定建立在不可信的进度上。schema 保持 **35**。

实现文件：

- `src/contracts/workspacePatch.ts`：阶段输入新增必需 `observed_digest`；拒绝原因新增 `stage_digest_mismatch`。
- `src/application/workspacePatchService.ts`：`stageFile` 在状态门之后比较摘要。
- `src/entries/s1WorkspacePatchDemo.ts`：`stage-mismatch` 行；其余阶段调用补 `observed_digest`。
- 测试：`test/application/workspacePatch.test.ts`（+1 项，全部阶段调用补字段）。

行为边界：

- 摘要不符即拒绝：`stage_digest_mismatch`，批次仍 `prepared`、`applied_files` 不变。
- 不读文件：摘要由宿主观察后报告，服务只比较。
- 缺字段失败关闭：严格 schema 拒绝，不接受“默认已替换”。
- 顺序不变：批次外 → 回退结论 → 状态门 → 重复阶段 → 摘要。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- 定向：1 文件/29 项通过。
- `npm test`：177 文件、1640 项通过、1 项跳过，共 1641 项。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 阶段绑定字节 | 必需 `observed_digest` | 不符拒绝用例 | 通过 / L0 |
| 不符零推进 | 提前返回 | 批次仍 `prepared` | 通过 / L0 |
| 缺字段失败关闭 | 严格 schema | `invalid_request` | 通过 / L0 |
### 10.79 LATER-05 切片 6：云草稿绑定本地 revision 与内容摘要（2026-11-17，已实施）

背景：LATER-05 的云草稿映射登记要求“本地草稿与远端草稿一一对应，远端被其他客户端修改要能识别”。但 `validateCloudDraft` 只比较 `local_draft_id` 与 `account_ref`，声明里的 `local_revision` 与 `local_content_digest` 从未与宿主登记的绑定比较：调用方只要把 `local_content_digest` 填成远端摘要，`remote_drift` 就永远不会触发。schema 保持 **35**。

实现文件：

- `src/contracts/cloudDraft.ts`：拒绝原因新增 `local_revision_stale`/`local_content_mismatch`。
- `src/domain/cloudDraft.ts`：`validateCloudDraft` 增加两项绑定比较。
- `src/entries/later05CloudDraftDemo.ts`：`revision-stale`/`local-digest-mismatch` 行。
- 测试：`test/domain/cloudDraft.test.ts`（+1 项）。

行为边界：

- 本地 revision 过期即拒绝：`local_revision_stale`，不登记。
- 本地摘要必须等于绑定：否则 `local_content_mismatch`，自报相同摘要无法绕过漂移判定。
- 顺序固定：绑定检查在能力门与远端标识检查之前，避免被更宽泛的原因掩盖。
- 仍不接触远端：只比较声明与摘要，不调用 API、不读正文。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- 定向：3 文件/15 项通过。
- `npm test`：177 文件、1641 项通过、1 项跳过，共 1642 项。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 本地 revision 绑定 | 新增比较 | `local_revision_stale` | 通过 / L0 |
| 本地摘要绑定 | 新增比较 | `local_content_mismatch` | 通过 / L0 |
| 不能绕过漂移判定 | 顺序前置 | 自报相同摘要用例 | 通过 / L0 |
### 10.80 LATER-05 切片 7：邮件变体去重与 reply 单人约束（2026-11-17，已实施）

背景：LATER-05 的变体载荷要求“每个动作独立定义载荷与披露范围”。但 `recipients` 与 `attachment_digests` 都没有去重：同一 `recipient_ref` 出现两次会通过校验并被计入 `recipient_count`，一旦开放派发就是重复投递；`reply` 只校验收件人来源集合单一，两位都是 `source_sender` 也能通过。schema 保持 **35**。

实现文件：

- `src/contracts/emailVariant.ts`：拒绝原因新增 `duplicate_recipient`/`duplicate_attachment`。
- `src/domain/emailVariant.ts`：能力门后先做两项去重；`reply` 收紧为恰好一位 `source_sender`。
- `src/entries/later05EmailVariantDemo.ts`：`duplicate-blocked` 行。
- 测试：`test/domain/emailVariant.test.ts`（+2 项）。

行为边界：

- 重复即拒绝：同一 `recipient_ref` 或同一附件摘要出现两次，`duplicate_recipient`/`duplicate_attachment`。
- 顺序前置：去重先于来源比对，避免被更具体的原因掩盖。
- 回复只回一人：`reply` 恰好一位 `source_sender`，多人回复必须 `reply_all`。
- 仍不接触真实内容：只比较声明与摘要。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- 定向：2 文件/14 项通过。
- `npm test`：177 文件、1643 项通过、1 项跳过，共 1644 项。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 收件人不得重复 | 前置去重 | `duplicate_recipient` | 通过 / L0 |
| 附件不得重复 | 前置去重 | `duplicate_attachment` | 通过 / L0 |
| reply 单人 | 收紧长度 | 两人用例 | 通过 / L0 |
### 10.81 S1 切片 15：声明式映射必须覆盖全部目标字段（2026-11-17，已实施）

背景：A 级声明式映射的产物是固定三字段草稿（`title`/`course_id`/`due_at`）。`declarativeMappingSchema` 只校验目标不重复，未要求覆盖三项：缺项的映射能正常登记，之后每次 `apply` 都在最后一步失败，且错误被报成 `missing_source_field`——即使来源记录三个字段都在，诊断指向错误位置。schema 保持 **35**。

实现文件：

- `src/contracts/declarativeMapping.ts`：新增 `target_missing` 校验。
- `src/domain/declarativeMapping.ts`：目标未覆盖分支改为拦截手工映射并注明正常路径不可达。
- `src/entries/s1DeclarativeMappingDemo.ts`：`incomplete-mapping` 行。
- 测试：`test/application/declarativeMapping.test.ts`（+1 项，覆盖缺目标与目标重复）。

行为边界：

- 缺目标即拒绝：构造期 `invalid_request`，不进入台账。
- 诊断准确：不再让运行期以 `missing_source_field` 掩盖配置错误。
- 仍不执行表达式：只有 `identity`/`trim`/`iso_date` 三种变换。
- 不写业务表：`business_writes` 恒为 `none`。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- 定向：2 文件/13 项通过。
- `npm test`：177 文件、1644 项通过、1 项跳过，共 1645 项。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 缺目标构造期拒绝 | `target_missing` | 两项用例 | 通过 / L0 |
| 诊断不再错位 | 分支注释与守卫 | 演示输出 | 通过 / L0 |
### 10.82 S1 切片 16：课程适配器候选的能力白名单与只读能力要求（2026-11-17，已实施）

背景：首轮任务的第二平台适配器候选只允许只读能力。但校验只对照禁止清单，未列出的任意标识都会通过：候选声明 `email.send` 或 `device.register` 也能登记，等于给候选开了未审查的能力；同时完全不声明 `course.read` 也算合格。schema 保持 **35**。

实现文件：

- `src/contracts/courseReadAdapterCandidate.ts`：白名单常量与两项拒绝原因。
- `src/domain/courseReadAdapterCandidate.ts`：禁止清单 → 白名单 → 必须含 `course.read`。
- `src/entries/s1CourseAdapterDemo.ts`：`unlisted-blocked`/`read-missing-blocked` 行。
- 测试：`test/application/courseReadAdapterCandidate.test.ts`（+1 项）。

行为边界：

- 白名单而非黑名单：只有 `course.read` 可声明，其余一律 `capability_not_allowed`。
- 只读能力必须有：缺 `course.read` 返回 `read_capability_missing`。
- 禁止清单优先：写能力仍报 `capability_forbidden`，不被白名单原因掩盖。
- 仍不运行：登记固定 `runtime=not_registered`、`grants=none`、`execution=not_run`。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- 定向：2 文件/11 项通过。
- `npm test`：177 文件、1645 项通过、1 项跳过，共 1646 项。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 能力失败关闭 | 白名单校验 | `capability_not_allowed` | 通过 / L0 |
| 只读能力必需 | 成员检查 | `read_capability_missing` | 通过 / L0 |
| 写能力原因不变 | 顺序保持 | `capability_forbidden` | 通过 / L0 |
### 10.83 LATER-01 切片 11：候选 diff 只能触碰声明文件（2026-11-17，已实施）

背景：§9.1 规定候选的 `files` 是批准与审查的绑定对象，§9.3 要求审查看到完整 diff。但 `diff` 只校验长度与控制字符，从不与 `files` 对照：候选可以声明一个文件、在 diff 里改另一个文件，审查包展示的改动不在批准清单内，等于审查与批准看的不是同一批文件。schema 保持 **35**。

实现文件：

- `src/contracts/improvement.ts`：拒绝原因新增 `diff_path_invalid`/`diff_file_not_declared`。
- `src/domain/improvement.ts`：新增 `diffFilePaths` 与路径对照。
- `src/entries/later01ImprovementDemo.ts`：`diff-undeclared` 行；demo diff 改用真实路径。
- 测试：`test/domain/improvement.test.ts`（+1 项）；8 个测试文件的 diff fixture 改为真实路径。

行为边界：

- diff 路径必须在声明清单内：否则 `diff_file_not_declared`。
- 越界路径拒绝：绝对路径、反斜杠、`..`、超长 → `diff_path_invalid`。
- 新增/删除可用 `/dev/null`：不额外要求路径，但仍受文件清单约束。
- 仍不执行 diff：只解析头部路径，不读取文件、不构建/测试。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- 定向：8 文件/48 项 + 域 1 文件/6 项通过。
- `npm test`：177 文件、1646 项通过、1 项跳过，共 1647 项。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| diff 不越声明清单 | 路径对照 | `diff_file_not_declared` | 通过 / L0 |
| 越界路径拒绝 | 安全相对路径判定 | `diff_path_invalid` | 通过 / L0 |
| 新增文件可表达 | `/dev/null` 例外 | accepted 用例 | 通过 / L0 |
### 10.84 LATER-02 切片 4：隔离证据绑定固定工具链并识别冲突拒绝项（2026-11-17，已实施）

背景：§9.2 要求证据绑定实际执行工件、测试工具链与 fixture。评估链已按请求工具链校验，隔离链却只校验 fixture：隔离证据里的 `toolchain_digest` 是摆设，用另一工具链测得的隔离结论也能登记。同时“同一出口既允许又拒绝”的冲突记录会被当成通过，因为判定只看是否存在拒绝项。schema 保持 **35**。

实现文件：

- `src/contracts/improvementIsolation.ts`：拒绝原因新增 `toolchain_mismatch`/`denial_conflict`。
- `src/domain/improvementIsolation.ts`：新增工具链比对与冲突检测。
- `src/application/improvementCandidateService.ts`：`recordIsolation` 与加载复核传入请求工具链。
- `src/entries/later01ImprovementDemo.ts`：`isolation-toolchain` 行。
- 测试：`test/domain/improvementIsolation.test.ts`（改写 1 项、新增 1 项）。

行为边界：

- 工具链必须一致：请求未声明或与证据不同即 `toolchain_mismatch`。
- 冲突证据拒绝：同一出口两条相反结论 → `denial_conflict`，不当作隔离证明。
- 顺序固定：工件 → 工具链 → fixture → 重复 → 缺失 → 等级 → 冲突 → 缺拒绝项。
- 仍不执行：不启动进程/虚拟机、不探测网络、不读凭据。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- 定向：3 文件/28 项通过。
- `npm test`：177 文件、1647 项通过、1 项跳过，共 1648 项。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 隔离绑定工具链 | 新增参数与比对 | `toolchain_mismatch` | 通过 / L0 |
| 冲突证据拒绝 | 逐出口冲突检测 | `denial_conflict` | 通过 / L0 |
| 加载复核同步 | 两处传入 | 重启用例 | 通过 / L0 |
### 10.85 S1 切片 17：恢复判定只对中断批次生效（2026-11-17，已实施）

背景：§6.3 第 3 点描述的是“中断后如何核对”，但 `assessWorkspaceRecovery` 不检查批次状态：对正常推进中的批次也逐文件判定并返回 `state="interrupted"`。这会把 `prepared`/`applying` 批次伪造成“中断待恢复”，下游若据此走恢复或回退流程，就会对从未中断的批次动手。schema 保持 **35**。

实现文件：

- `src/contracts/workspacePatch.ts`：`WorkspaceRecoveryFinding.state` 增加 `not_interrupted`。
- `src/domain/workspacePatch.ts`：非中断批次直接返回空判定。
- `src/entries/s1WorkspacePatchDemo.ts`：`recovery-not-interrupted` 行。
- 测试：`test/application/workspacePatch.test.ts`（+1 项）。

行为边界：

- 非中断不判定：`prepared`/`applying`/`applied` 返回 `not_interrupted`、空文件清单、全零计数。
- 中断才判定：`interrupted`/`recovery_required` 行为不变。
- 仍只读：不重放补丁、不改阶段、不读文件。
- 不改变回退：`rollback` 的判定与门保持不变。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- 定向：1 文件/30 项通过。
- `npm test`：177 文件、1648 项通过、1 项跳过，共 1649 项。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 非中断不伪造恢复 | 状态前置检查 | `not_interrupted` | 通过 / L0 |
| 中断判定不变 | 分支保持 | 既有用例 | 通过 / L0 |
### 10.86 LATER-03 切片 12：任务固定复用同一等级集合（2026-11-17，已实施）

背景：§10 要求“只有新任务使用新快照”。`activate` 与 `rollback` 都接受宿主声明的等级集合（默认 A，显式开放 B 并注入验收门后为 A+B），但 `planExtensionTaskPin` 用硬编码常量：B 级槽位激活成功后，`pinTask` 恒返回 `level_not_allowed`，新任务无法固定到刚切换的快照。schema 保持 **35**。

实现文件：

- `src/domain/extensionActivation.ts`：`planExtensionTaskPin` 新增可选 `allowedLevels`。
- `src/application/extensionActivationService.ts`：`pinTask` 传入 `this.allowedLevels`。
- `src/entries/later03ExtensionActivationDemo.ts`：`level-b-switched`/`level-b-pin` 行。
- 测试：`test/application/extensionActivation.test.ts`（+1 项）。

行为边界：

- 等级集合一致：激活、回退、固定任务共用宿主声明。
- 默认不变：未开放 B 级时仍 `level_not_allowed`。
- 只登记绑定：不启动任务、不执行扩展、不改快照或 generation。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- 定向：2 文件/61 项通过。
- `npm test`：177 文件、1649 项通过、1 项跳过，共 1650 项。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 等级集合一致 | 共用 `allowedLevels` | B 级激活后固定成功 | 通过 / L0 |
| 默认仍只 A 级 | 缺省参数 | `level_not_allowed` | 通过 / L0 |
### 10.87 LATER-05 切片 8：变体登记的能力门先于来源检查（2026-11-17，已实施）

背景：§8 等级表要求“未开放的能力即使登记也保持禁用”。但 `EmailVariantService.register` 先查来源：未登记来源直接 `source_mismatch`，已登记但能力未开放则 `capability_not_granted`。调用方据此可区分“来源是否存在”，在能力尚未开放时就探测来源清单。schema 保持 **35**。

实现文件：

- `src/domain/emailVariant.ts`：`validateEmailVariant`/`registerEmailVariant` 接受可选来源，能力门最先判定。
- `src/application/emailVariantService.ts`：来源缺失也交给规则层。
- 测试：`test/application/emailVariant.test.ts`（+1 项）。

行为边界：

- 能力门最前：未开放时一律 `capability_not_granted`，与来源是否存在无关。
- 顺序不变：能力 → 重复收件人 → 重复附件 → 来源 → 线程 → 主题 → 披露 → 收件人 → 正文来源。
- 仍不接触真实内容：只比较声明与摘要。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- 定向：3 文件/16 项 + 台账 1 文件/6 项通过。
- `npm test`：177 文件、1650 项通过、1 项跳过，共 1651 项。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 能力门先于来源 | 规则层接受可选来源 | 两种来源同一原因 | 通过 / L0 |
### 10.88 LATER-01 切片 12：停止后隔离证据同样拒绝（2026-11-17，已实施）

背景：§7.2 要求达到预算或外部前提失效时停止并展示状态。`stopRequest` 之后 `register` 与 `recordEvaluation` 都拒绝，但 `recordIsolation` 没有停止门：隔离证据是审查就绪门的两个前提之一，停止后仍能登记，等于把已停止的请求继续推进到“可审查”。schema 保持 **35**。

实现文件：

- `src/application/improvementCandidateService.ts`：`recordIsolation` 加入停止门。
- `src/entries/later01ImprovementDemo.ts`：`isolation-after-stop` 行。
- 测试：`test/application/improvementCandidateService.test.ts`（扩展 1 项）。

行为边界：

- 停止后拒绝：`precondition_failed`，零写入，隔离视图仍 `not_recorded`。
- 顺序一致：规则校验 → 停止门 → 重复检查，与 `recordEvaluation` 相同。
- 只读不受影响：已登记候选、证据、决定与视图仍可审查。
- 仍不执行：不启动进程/虚拟机、不探测网络。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- 定向：1 文件/18 项通过。
- `npm test`：177 文件、1650 项通过、1 项跳过，共 1651 项。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 停止后不再推进 | 停止门 | `precondition_failed` | 通过 / L0 |
| 零写入 | 提前抛出 | 隔离视图仍空 | 通过 / L0 |
### 10.89 S1 切片 18：已完成批次不能标成中断（2026-11-17，已实施）

背景：§6.3 规定“中断时进入 `interrupted`/`recovery_required`”。但 `interrupt` 只拒绝已中断的批次：一个全部文件 `applied` 的批次仍可被标成中断，把正常完成伪造成待恢复。恢复判定与处置登记都以该状态为前提，下游会据此对已完成批次动手。schema 保持 **35**。

实现文件：

- `src/contracts/workspacePatch.ts`：`WorkspaceInterruptResult` 拒绝原因新增 `batch_already_applied`。
- `src/application/workspacePatchService.ts`：`interrupt` 增加已完成门。
- `src/entries/s1WorkspacePatchDemo.ts`：`batch-done` 批次与 `interrupt-applied-blocked` 行。
- 测试：`test/application/workspacePatch.test.ts`（+1 项）。

行为边界：

- 已完成不可改写：`applied` → `batch_already_applied`，状态与阶段不变。
- 顺序固定：未知 → 已中断 → 已完成。
- 仍只改状态：不恢复、不回退、不重放。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- 定向：1 文件/31 项通过。
- `npm test`：177 文件、1651 项通过、1 项跳过，共 1652 项。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 完成不伪造中断 | 已完成门 | `batch_already_applied` | 通过 / L0 |
| 状态不被改写 | 提前返回 | 断言仍 `applied` | 通过 / L0 |
### 10.90 LATER-03 切片 13：意图标识在全部槽位内唯一（2026-11-17，已实施）

背景：§10.1 的结算按 `intent_id` 定位记录。构造期加载按全局唯一校验，`settle` 也遍历所有槽位查找，但 `activate`/`rollback` 只查当前槽位：跨槽位复用同一标识会被接受并落盘，下次启动直接 `internal_error`，且结算可能命中另一槽位的同名记录。schema 保持 **35**。

实现文件：

- `src/application/extensionActivationService.ts`：新增 `intentExists`，`activate`/`rollback` 改用它。
- `src/entries/later03ExtensionActivationDemo.ts`：`intent-cross-slot` 行。
- 测试：`test/application/extensionActivation.test.ts`（+1 项）。

行为边界：

- 全局唯一：任何槽位已有该标识即 `precondition_failed`，零写入。
- 写入与加载一致：不会再产生“写入成功、重启失败”的记录。
- 结算不串槽：标识唯一后 `settle` 不会命中错误槽位。
- 仍不执行：不安装工件、不启动实例、不执行扩展。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- 定向：1 文件/33 项通过。
- `npm test`：177 文件、1652 项通过、1 项跳过，共 1653 项。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 标识全局唯一 | `intentExists` | 跨槽位用例 | 通过 / L0 |
| 重启可加载 | 写入期与加载期一致 | 重启用例 | 通过 / L0 |
### 10.91 LATER-04 切片 3：B 级验收记录在加载期重跑域校验（2026-11-17，已实施）

背景：§8 规定“无验收则不能激活”。验收台账的 `isReadyForArtifact` 是 B 级激活唯一的解锁条件。但构造期加载只比对 target 与登记是否一致，不重跑 `validateExtensionAcceptance`：一条被篡改的记录（例如只剩 `filesystem: declared` 且权限为空）会被原样载入，`ready` 直接为 true。改进候选与 C 级变更台账都在加载期重跑域规则，这里漏了。schema 保持 **35**。

实现文件：

- `src/application/extensionAcceptanceService.ts`：`load` 增加域校验。
- `src/entries/later04AcceptanceDemo.ts`：`tamper-blocked` 行。
- 测试：`test/application/extensionAcceptance.test.ts`（+1 项）。

行为边界：

- 加载即校验：记录不满足边界/等级/权限要求 → `internal_error`，不进入台账。
- 与写入一致：`record` 与 `load` 用同一规则，不存在“写入通过、重启放行”。
- 仍不执行：不构建、不运行、不启动进程、不探测网络。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- 定向：1 文件/7 项通过。
- `npm test`：177 文件、1653 项通过、1 项跳过，共 1654 项。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 加载期重跑校验 | 新增域校验 | 篡改用例 | 通过 / L0 |
| 不能绕过就绪门 | 失败关闭 | `internal_error` | 通过 / L0 |
### 10.92 LATER-04 切片 4：C 级审查记录在加载期重跑决定自洽校验（2026-11-17，已实施）

背景：§11 要求 C 级变更“保留本机独立审查”。`decide` 会校验决定自洽（批准不得带拒绝原因、拒绝/需补充必须给原因），但 `load` 只比对 `change_digest`：被篡改的记录能同时是“批准”与“拒绝原因”，只读审查包与列表会显示这种矛盾状态，且重启后仍保留。schema 保持 **35**。

实现文件：

- `src/application/extensionChangeService.ts`：`load` 增加 `validateExtensionChangeDecision`。
- `src/entries/later04ChangeDemo.ts`：`tamper-blocked` 行。
- 测试：`test/application/extensionChange.test.ts`（+1 项）。

行为边界：

- 加载即校验：与 `decide` 使用同一函数，不通过 `internal_error`。
- 状态不矛盾：不会出现“批准 + 拒绝原因”或“拒绝 + 无原因”。
- 仍不执行：不构建、不部署、不启用、不改权限。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- 定向：1 文件/6 项通过。
- `npm test`：177 文件、1654 项通过、1 项跳过，共 1655 项。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 加载期重跑自洽校验 | 复用同一函数 | 篡改用例 | 通过 / L0 |
| 状态不矛盾 | 失败关闭 | `internal_error` | 通过 / L0 |
### 10.93 LATER-01 切片 13：加载期校验候选重做链（2026-11-17，已实施）

背景：§9.1 规定“rejected 后若用户请求重做，创建关联的新候选，不修改被拒绝工件”。`register` 会校验旧候选已拒绝且尚无重做版本，但加载期只查自引用：被篡改的记录可以让重做指向未拒绝的候选，或让同一旧候选有多份重做，重启后矛盾状态被原样接受。schema 保持 **35**。

实现文件：

- `src/application/improvementCandidateService.ts`：加载期重做链校验。
- 测试：`test/application/improvementCandidateService.test.ts`（+1 项）。

行为边界：

- 目标必须存在：`supersedes_candidate_id` 指向未知或自身 → `internal_error`。
- 至多一份重做：同一旧候选出现第二个重做 → `internal_error`。
- 旧候选必须已拒绝：无拒绝决定 → `internal_error`。
- 仍不执行：不读文件、不应用 diff、不构建/测试。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- 定向：1 文件/19 项通过。
- `npm test`：177 文件、1655 项通过、1 项跳过，共 1656 项。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 加载期校验重做链 | 三项检查 | 篡改用例 | 通过 / L0 |
| 不产生矛盾状态 | 失败关闭 | `internal_error` | 通过 / L0 |
### 10.94 S1 切片 19：回退区分“从未应用”与“用户修改”（2026-11-17，已实施）

背景：§6.3 第 4 点规定“回退只还原当前仍精确等于本批 after 字节的文件；发现用户修改即保留并报告 `rollback_blocked`”。但判定把“仍为 before”与“第三种内容”合并：本批从未应用到某文件时也被记成用户修改，整体 `rollback_blocked`，干净回退被报成受阻。schema 保持 **35**。

实现文件：

- `src/contracts/workspacePatch.ts`：`WorkspaceRollbackFinding`/`WorkspaceRollbackResult` 新增 `not_applied`；回退记录新增 `not_applied_count` 并调整自洽校验。
- `src/domain/workspacePatch.ts`：`assessWorkspaceRollback` 三类分开。
- `src/application/workspacePatchService.ts`：`nothing_applied` 门增加“无用户修改”条件。
- `src/entries/s1WorkspacePatchDemo.ts`：`rollback` 行输出 `not_applied`。
- 测试：`test/application/workspacePatch.test.ts`（+1 项）。

行为边界：

- 未应用不算修改：仍为 before → `not_applied`，不影响 `rolled_back`。
- 只有真修改才阻断：第三种内容 → `keep_modified` 且 `rollback_blocked`。
- 计数自洽：三类之和等于文件数，否则构造期 `invalid_rollback_count`。
- 仍不执行：只读日志与观察，不操作 git、不撤回远端效果。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- 定向：1 文件/32 项通过。
- `npm test`：177 文件、1656 项通过、1 项跳过，共 1657 项。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 未应用不报受阻 | 三类分开 | `rolled_back` 用例 | 通过 / L0 |
| 真修改仍阻断 | 保持分支 | 既有用例 | 通过 / L0 |
| 计数自洽 | 三类求和 | 构造期校验 | 通过 / L0 |
### 10.95 S1 切片 20：回退视图补齐未应用计数（2026-11-17，已实施）

背景：切片 19 把回退结论拆成 restore / keep / not_applied 三类，但只读入口只投影前两项：视图与详情页无法表达“有多少文件本批从未应用”。读者会把 `rolled_back` 与“全部文件都处理过”混为一谈。schema 保持 **35**。

实现文件：

- `src/contracts/workspacePatch.ts`：`WorkspacePatchBatchView` 新增 `rollback_not_applied`。
- `src/application/workspacePatchService.ts`：`view` 投影该计数。
- `src/application/workbenchPage.ts`：详情页显示“未应用 N”。
- `src/entries/s1WorkspacePatchDemo.ts`：`rollback-view` 输出该计数。
- 测试：`test/application/workspacePatch.test.ts`（扩展 1 项断言）。

行为边界：

- 三个计数齐备：可还原 / 保留 / 未应用，与回退结论一一对应。
- 仍只读：不含路径、摘要或内容，不提供回退执行入口。
- 不改变判定：仅投影已登记的计数。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- 定向：1 文件/32 项通过。
- `npm test`：177 文件、1656 项通过、1 项跳过，共 1657 项。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 视图计数齐备 | 新增投影 | 详情页断言 | 通过 / L0 |
| 仍只读 | 无新入口 | 页面断言 | 通过 / L0 |
### 10.96 LATER-05 切片 9：修改远端草稿同样要求远端已确认（2026-11-17，已实施）

背景：§6 规定远端草稿的每个操作都是独立副作用。`delete` 已有“必须 `confirmed`”的门，但 `update` 没有：`declared` 状态（远端尚未确认存在）下也能登记修改，等于对一个可能不存在的远端对象安排写入。schema 保持 **35**。

实现文件：

- `src/contracts/cloudDraft.ts`：拒绝原因新增 `update_requires_confirmation`。
- `src/domain/cloudDraft.ts`：`update` 与 `delete` 同级要求 `confirmed`。
- `src/entries/later05CloudDraftDemo.ts`：`update-blocked` 行（开放 update 能力后仍被拒）。
- 测试：`test/domain/cloudDraft.test.ts`（+1 项）。

行为边界：

- 修改需确认：`update` + `declared` → `update_requires_confirmation`。
- 确认后允许：`update` + `confirmed` → 通过（仍 `not_permitted` 远端写）。
- 不改变创建：`create` 仍可在 `declared` 登记。
- 仍不接触远端：只比较声明与摘要。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- 定向：3 文件/15 项 + 域 1 文件/7 项通过。
- `npm test`：177 文件、1657 项通过、1 项跳过，共 1658 项。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 修改需远端确认 | 新增同级门 | `update_requires_confirmation` | 通过 / L0 |
| 确认后仍可登记 | 分支保持 | `confirmed` 用例 | 通过 / L0 |
### 10.97 LATER-04 切片 5：验收就绪视图分开报告缺项与等级不足（2026-11-17，已实施）

背景：§8 要求 B 级“七类边界齐全且全部 `verified`”。就绪视图此前只要还有待验收边界，就同时给出 `area_missing` 与 `level_insufficient`：七类都声明、只有一类是 `declared` 时也会报“缺项”，读者无法判断该补声明还是补实测证据。schema 保持 **35**。

实现文件：

- `src/domain/extensionAcceptance.ts`：`describeExtensionAcceptance` 按“是否声明”与“等级是否 verified”分别判定。
- `src/entries/later04AcceptanceDemo.ts`：`blockers-split` 行。
- 测试：`test/domain/extensionAcceptance.test.ts`（+1 项，覆盖只缺项、只等级不足、两者兼有）。

行为边界：

- 诊断准确：未声明 → `area_missing`；已声明但等级不足 → `level_insufficient`。
- 顺序不变：`area_missing` 先于 `level_insufficient`，`permission_pending` 最后。
- 语义不变：`pending_areas` 仍列出全部未 verified 的边界，`ready` 仍要求 blockers 为空。
- 仍不执行：不构建、不运行、不启动进程、不探测网络。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- 定向：2 文件/15 项 + 域 1 文件/9 项通过。
- `npm test`：177 文件、1658 项通过、1 项跳过，共 1659 项。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 两类待办分开 | 分别判定 | 三种组合用例 | 通过 / L0 |
| 语义不变 | 未改 `ready` | 既有用例 | 通过 / L0 |
### 10.98 S1 切片 21：已回退批次不能再标成中断（2026-11-17，已实施）

背景：§6.3 规定回退另记结论、不把异常统一报成“未修改”。但回退只写结论、不改批次状态，`interrupt` 又不看回退结论：一个已回退仍为 `prepared` 的批次能被再标成中断，恢复判定随后会把“已回退”当作“中断待恢复”。schema 保持 **35**。

实现文件：

- `src/contracts/workspacePatch.ts`：中断拒绝原因新增 `already_rolled_back`。
- `src/application/workspacePatchService.ts`：`interrupt` 增加回退结论检查。
- `src/entries/s1WorkspacePatchDemo.ts`：`interrupt-after-rollback` 行。
- 测试：`test/application/workspacePatch.test.ts`（+1 项）。

行为边界：

- 已回退不可改写：命中回退结论 → `already_rolled_back`，状态不变。
- 顺序固定：未知 → 已中断 → 已完成 → 已回退。
- 仍只改状态：不恢复、不回退、不重放。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- 定向：1 文件/33 项通过。
- `npm test`：177 文件、1659 项通过、1 项跳过，共 1660 项。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 回退后不可标中断 | 新增检查 | `already_rolled_back` | 通过 / L0 |
| 顺序固定 | 状态门扩展 | 既有用例 | 通过 / L0 |
### 10.99 S1 切片 22：观察清单拒绝重复路径（2026-11-17，已实施）

背景：§6.3 第 3 点要求“恢复时只读取日志和实际字节”，判定必须建立在唯一观察上。但恢复、回退与预检都把观察装进 `Map`：同一路径出现两次时后者静默覆盖，同一文件报 before 与 after 会按数组顺序得出相反结论，冲突证据被当成确定事实。schema 保持 **35**。

实现文件：

- `src/contracts/workspacePatch.ts`：新增 `workspacePatchObservationsSchema`，三处输入统一使用。
- `src/entries/s1WorkspacePatchDemo.ts`：`observation-duplicate` 行。
- 测试：`test/application/workspacePatch.test.ts`（+1 项，覆盖恢复与预检）。

行为边界：

- 重复即拒绝：同一路径出现两次 → `invalid_request`，不进入判定。
- 上限统一：观察条数上限与批次文件上限一致（64）。
- 仍不读文件：只比较宿主报告的摘要。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- 定向：1 文件/34 项通过。
- `npm test`：177 文件、1660 项通过、1 项跳过，共 1661 项。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 冲突证据不被顺序消解 | 路径去重校验 | 两处用例 | 通过 / L0 |
| 上限一致 | 共用 schema | 类型检查 | 通过 / L0 |
### 10.100 S1 切片 23：回退结论与处置结论互斥（2026-11-17，已实施）

背景：§6.3 第 4 点规定回退另记结论，第 3–4 点规定恢复处置另记结论。两条终态此前互不感知：已回退的批次还能补登记“放弃/需重批/转人工”，同一批次同时持有两个互相矛盾的结论。schema 保持 **35**。

实现文件：

- `src/contracts/workspacePatch.ts`：处置拒绝原因新增 `already_rolled_back`。
- `src/application/workspacePatchService.ts`：`resolve` 增加回退结论检查（在状态门之前）。
- `src/entries/s1WorkspacePatchDemo.ts`：`resolve-after-rollback` 行。
- 测试：`test/application/workspacePatch.test.ts`（+1 项）。

行为边界：

- 终态互斥：已回退 → `already_rolled_back`，不写处置。
- 顺序固定：未知 → 已回退 → 未中断 → 已处置。
- 崩溃窗口也正确：回退后仍为 `prepared` 时报回退原因而非“未中断”。
- 仍只登记：不重放补丁、不写文件、不恢复旧权限。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- 定向：1 文件/35 项通过。
- `npm test`：177 文件、1661 项通过、1 项跳过，共 1662 项。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 终态互斥 | 新增检查 | `already_rolled_back` | 通过 / L0 |
| 顺序与崩溃窗口 | 状态门前 | 演示与用例 | 通过 / L0 |
### 10.101 LATER-03 切片 14：快照 generation 必须与意图历史自洽（2026-11-17，已实施）

背景：§10.1 规定“受保护存储的 slot 快照是版本选择的权威状态”。加载期校验了记录结构、意图标识唯一、`target = expected + 1` 与任务 generation 上界，却没有校验快照 generation 本身是否由某次切换产生：被篡改的值会让结算、回退与在途核对都建立在不存在的版本上。schema 保持 **35**。

实现文件：

- `src/application/extensionActivationService.ts`：加载期增加快照与历史的一致性检查。
- `src/entries/later03ExtensionActivationDemo.ts`：`snapshot-drift-blocked` 行。
- 测试：`test/application/extensionActivation.test.ts`（+1 项）。

行为边界：

- 快照必须可追溯：`generation ≥ 1` 时须有对应意图的 `target_generation`。
- 初始态不受影响：`generation = 0` 无历史仍合法。
- 失败关闭：不自洽即 `internal_error`，不按缺失历史猜测。
- 仍不执行：不安装工件、不启动实例、不执行扩展。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- 定向：1 文件/34 项通过。
- `npm test`：177 文件、1662 项通过、1 项跳过，共 1663 项。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 快照可追溯 | 新增一致性检查 | 篡改用例 | 通过 / L0 |
| 初始态仍合法 | 仅约束 ≥1 | 既有用例 | 通过 / L0 |
### 10.102 AUDIT-26–32：审查问题修复（2026-11-17，已实施）

背景：2026-11-17 的静态调用链审查列出 9 项待修复问题，本轮处理其中 7 项（AUDIT-26–32），AUDIT-33/34 仍待修复。全部改动都附带实际运行的定向与全量结果，不以类型检查或历史测试数作为证据。

实现文件：

- `src/infrastructure/sqlite/migrations.ts`：迁移按版本排序、`additive` 补放规则、缺口与未知版本失败关闭。
- `src/contracts/common.ts`：`DOMAIN_DB_SCHEMA_VERSION` 由 35 升至 **36**。
- `src/application/extensionActivationService.ts`：任务标识跨历史唯一、`revision` CAS、回退传 `allowedLevels`。
- `src/contracts/extensionActivation.ts`：槽位状态新增 `revision`。
- `src/ports/domainStore.ts`、`src/infrastructure/sqlite/domainStore.ts`：`saveExtensionSlot` 改按 `revision` 比较并维护该列。
- `src/contracts/workspacePatch.ts`、`src/domain/workspacePatch.ts`、`src/application/workspacePatchService.ts`：`unknown` 文件态与 `incomplete_observation`。
- `src/contracts/improvement.ts`、`src/domain/improvement.ts`：`scanDiffHeaders`、`diff_header_unrecognized`、清单版本/摘要绑定。
- `src/contracts/improvementEvaluation.ts`：`improvementChecklistDigest`。
- `src/application/improvementCandidateService.ts`：清单摘要写入工作区并在加载期核对。
- 测试：新增 `test/infrastructure/migrationOrder.test.ts` 4 项，扩展激活 3 项、补丁 4 项、改进 2 项；旧库 fixture 改为写入完整迁移记录。

行为边界：

- 迁移只前进：缺口只允许补放 `additive` 迁移，其余失败关闭并留待人工核对。
- 身份规则统一：任务标识、意图标识、观察路径在写入与加载两处使用同一唯一性。
- 并发控制分离：`revision` 管状态写入，`generation` 只管版本选择。
- 观察不推断：缺少观察即 `unknown`，不当作已确认不存在。
- 清单不可静默替换：版本或内容变化都要求新请求/新候选。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- 定向：迁移 4 项、激活 37 项、补丁 37 项（应用层）与 9 项（域）、改进 20 项与 7 项（域）。
- `npm test`：178 文件、1674 项通过、1 项跳过，共 1675 项。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 迁移严格递增且缺口可辨 | 排序 + `additive` | 4 项迁移用例 | 通过 / L0 |
| 任务标识写入=加载 | 全历史唯一 | 复用标识用例 | 通过 / L0 |
| 状态并发不覆盖 | `revision` CAS | 双实例用例 | 通过 / L0 |
| 观察不推断 | `unknown` + 拒绝 | 缺观察用例 | 通过 / L0 |
| diff 头不可绕过 | `scanDiffHeaders` | 无前缀/空头用例 | 通过 / L0 |
| 清单不可静默替换 | 版本+摘要 | 重启换清单用例 | 通过 / L0 |
| B 级回退可用 | 传 `allowedLevels` | 服务层联动用例 | 通过 / L0 |
### 10.103 AUDIT-33–36：MCP 归属与认证绑定（2026-11-17，已实施）

背景：继续处理审查清单中的 AUDIT-33–36。前两项是 MCP 传输的停止归属与排队边界，后两项是认证会话的主体绑定与策略适用范围。AUDIT-37–56 仍待处理。

实现文件：

- `src/application/mcpTransportService.ts`：`stop_task` 复用与清除、`exclusive` 容量与入队期限。
- `src/contracts/mcpTransport.ts`：`MCP_TRANSPORT_MAX_QUEUED`、`MCP_TRANSPORT_QUEUE_TIMEOUT_MS`。
- `src/application/services.ts`：显式展开超时参数，避免 `undefined` 覆盖默认值。
- `src/application/accountAuthService.ts`：`verified_subject_digest`/`verified_connector_id`、`strategyScopes`、`assertStrategyScope`。
- 测试：`mcpTransportConcurrency.test.ts` +2 项、`accountAuth.test.ts` +2 项。

行为边界：

- 停止任务只发一次：超时只表示未确认，归属与句柄保留。
- 队列有界：容量与入队期限都显式，不以 N 倍完整期限作为单请求上限。
- 主体绑定：核验后主体或连接器变化即要求重新核验。
- 策略范围：注入后未登记的服务/连接器/用途组合失败关闭。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- 定向：MCP 5 文件/33 项、认证 2 文件/32 项通过。
- `npm test`：178 文件、1678 项通过、1 项跳过，共 1679 项。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 停止任务不叠加 | `stop_task` | 2 项用例 | 通过 / L0 |
| 队列有界 | 容量 + 入队期限 | 1 项用例 | 通过 / L0 |
| 主体绑定 | 指纹 + 连接器 | 1 项用例 | 通过 / L0 |
| 策略范围 | `strategyScopes` | 1 项用例 | 通过 / L0 |

### 10.104 AUDIT-37–56：登录挑战回收、通知排队、认证到期与写前复核（2026-11-18，已实施）

背景：继续处理审查清单中的 AUDIT-37–56 共 20 项。范围横跨设备登录挑战的终态回收、通知排期与队列推进、认证到期与刷新语义、声明式映射校验、设备凭据换钥、邮件变体来源绑定、写派发占位、批准续签、飞书回调边界、遗忘与搜索失效、课程读回身份与 soak 计数。全部为离线 L0：不连真实账户、不派发真实写、不启动真实监听或长时 soak。

实现文件：

- `src/infrastructure/sqlite/domainStore.ts`：`reclaimTerminalLoginChallenges`、`listRelayableOutbox`、`listDeliveriesByState`、`countOutboxByState`。
- `src/ports/domainStore.ts`：上述三个只读端口与计数签名。
- `src/application/notificationService.ts`：`relay` 改用可处理项查询；`recoverDeliveries` 分页推进。
- `src/domain/inboundFailureNotification.ts`：预算顺延后重查静默。
- `src/contracts/auth.ts`、`src/domain/authSession.ts`、`src/domain/dispatchAuth.ts`、`src/application/accountAuthService.ts`：`refresh_required` 状态、`authExpiryOutcome`、刷新后清除到期诊断、派发状态优先级。
- `src/domain/declarativeMapping.ts`、`src/contracts/declarativeMapping.ts`、`src/application/declarativeMappingService.ts`：`TransformResult` 判别联合、`parseDeadline`、条数上限与草稿缓存容量。
- `src/application/mobileHttpBoundary.ts`、`src/contracts/mobileHttp.ts`、`src/application/deviceApprovalService.ts`、`src/application/mobileHttpHandler.ts`、`src/application/webAuthnLoginService.ts`：会话凭据绑定与鉴权复核。
- `src/contracts/emailVariant.ts`、`src/domain/emailVariant.ts`：来源发件人/收件人集合校验。
- `src/application/actionDispatchHost.ts`：未结算写占位。
- `src/application/socialReactService.ts`、`src/application/messageSendService.ts`：批准有效期条件。
- `src/application/feishuHttpEdge.ts`、`src/contracts/feishuEdge.ts`：受理后登记 nonce、正文总读取期限。
- `src/domain/fact.ts`、`src/application/forgetService.ts`、`src/application/inboxService.ts`、`src/application/commitmentService.ts`、`src/application/factService.ts`：抑制幂等、来源墓碑、搜索索引同事务失效。
- `src/application/dispatchReadiness.ts`、`src/application/courseUploadDispatchService.ts`、`src/application/courseReadService.ts`：逐文件派发状态、读回身份匹配。
- `src/entries/r10LiveSoak.ts`：健康与收尾报告改用真实计数。
- 测试：新增 `test/infrastructure/outboxCounts.test.ts` 2 项；`accountAuth.test.ts` 由 19 项增至 21 项；`forget.test.ts` 增至 9 项。

行为边界：

- 终态回收只在容量压力下发生：`issued` 挑战不动，“被新挑战替代即过期”的语义保留。
- 排队先筛后排：未来重试项在限量前排除，既不提前发送也不阻塞后续。
- 恢复按游标推进：不以“最早 N 条历史”代表未决记录。
- 到期与失效分离：可刷新的过期只关闭授权，查询不再夺走刷新机会。
- 观察不推断：读回对象身份不符即失败关闭，不用他对象状态证明本次。
- 外部副作用仍须显式批准：本轮不改能力门、批准绑定、intent-before-call 或真实通道。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- 定向：认证 5 文件/54 项；设备与飞书 5 文件/57 项；邮件/社交/消息/遗忘 4 文件/91 项；课程与事实 5 文件/69 项；通知与映射 6 文件/34 项；新增计数 1 文件/2 项。
- `npm test`：179 文件、1698 项通过、1 项跳过，共 1699 项。
- `git diff --check`：通过（仅 CRLF 提示）。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 终态挑战可回收 | 压力下删终态行 | 反复 begin 用例 | 通过 / L0 |
| 预算后仍守静默 | 重查静默并顺延 | 策略组合用例 | 通过 / L0 |
| 未来项不阻塞队列 | 限量前筛选 | 队首占用用例 | 通过 / L0 |
| 恢复覆盖 101+ | 游标分页 | 崩溃恢复用例 | 通过 / L0 |
| 截止字段独立校验 | `parseDeadline` | 非法日期用例 | 通过 / L0 |
| 查询不改刷新机会 | `refresh_required` | 顺序一致性用例 | 通过 / L0 |
| 变换结果可判别 | 判别联合 | 同名文本用例 | 通过 / L0 |
| 映射与缓存有界 | 构造期上限 + 满额 | 边界用例 | 通过 / L0 |
| 换钥失效旧会话 | 凭据绑定复核 | 替换凭据用例 | 通过 / L0 |
| 变体来源由宿主绑定 | 发件人/收件人集合 | 伪标用例 | 通过 / L0 |
| 在途写不重叠 | 未结算计数 | 超时迟到用例 | 通过 / L0 |
| 过期批准可续签 | 期限条件 + 重签 | 跨期派发用例 | 通过 / L0 |
| 同签名可恢复 | 受理后登记 nonce | 失败重投用例 | 通过 / L0 |
| 抑制后可删本地值 | 幂等抑制 | 串联删除用例 | 通过 / L0 |
| 删除后不复活 | 来源墓碑 | 同版本重读用例 | 通过 / L0 |
| 旧索引及时失效 | 同事务删索引 | 新增集成用例 | 通过 / L0 |
| 上传按文件判断 | `fileIndex` | 两文件计划用例 | 通过 / L0 |
| 读回身份匹配 | 请求对象比较 | 错目标响应用例 | 通过 / L0 |
| 正文读取有界 | 总读取期限 | 不结束流用例 | 通过 / L0 |
| soak 真实计数 | 按状态计数 | 新增存储用例 | 通过 / L0 |

未覆盖（均需点名对象与效果后另行授权）：真实账户与连接器、真实隔离执行、真实工件安装与实例启停、真实替换/回退、真实云草稿与发信、飞书与手机真机验收、真实长时 soak。本轮无表/迁移，schema 仍为 36。

### 10.105 LATER-01 切片：改进候选的正向审查批准（2026-11-18，已实施）

背景：§9.1 把 `ReviewDecision` 定义为“审批主体/设备、具体 effect、工件/证据/权限快照摘要、期限、单次 nonce”，但 LATER-01 此前只实现 `rejected`，激活侧的 `approval_digest` 一直没有可绑定对象。本切片补齐正向审查批准，仍不激活、不部署。

实现文件：

- `src/contracts/improvement.ts`：`ImprovementDecision` 改为 `rejected | approved`；新增 `improvementApprovalInputSchema`、`ImprovementApprovalResult`、列表/保留视图 `approved` 计数、保留状态 `approved`、审查阻断项 `approved`；持久 decisions 用交叉 refine 拒绝形态混杂。
- `src/domain/improvementReview.ts`：`improvementApprovalDigest` 绑定候选工件、评估证据与隔离证据；`evaluateImprovementReview` 新增 `approved` 输入。
- `src/application/improvementCandidateService.ts`：`approveCandidate`/`approveForDevice`/`approveParsed`，签发期限与 nonce，加载期重算摘要。
- `src/application/workbenchPage.ts`、`src/application/mobilePage.ts`、`src/application/mobileAppScript.ts`、`src/application/mobileHttpHandler.ts`：展示批准并新增 `POST /mobile/improvement/{id}/approve`。
- `src/entries/later01ImprovementDemo.ts`：新增 `approval` 与 `approval-duplicate` 输出。
- 测试：新增 `test/application/improvementApproval.test.ts` 4 项；`mobileImprovementHttp.test.ts` 增至 5 项。

行为边界：

- 批准前提固定：已评估 + 已记录隔离 + 无既有决定 + 请求未停止。
- 摘要不可脱钩：候选、证据或隔离任一项变化都改变摘要，旧批准失效。
- 期限与 nonce 显式：批准 1 小时到期；nonce 只存 private 对象引用，明文不入结果、日志或列表。
- 批准不等于激活：回执固定 `grants="review_only"`、`activation="not_run"`；无激活/部署入口。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`、`npm run build`：通过。
- 定向：改进 5 文件/36 项、手机改进 1 文件/5 项通过。
- `npm test`：180 文件、1703 项通过、1 项跳过，共 1704 项。
- 演示 `npm run later:improvement`：`approval: outcome=approved … grants=review_only activation=not_run`、`approval-duplicate: code=precondition_failed`、`approvals=1 activations=0`。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 批准需评估与隔离 | 前提检查 | 2 项用例 | 通过 / L0 |
| 摘要绑定工件/证据/隔离 | `improvementApprovalDigest` | 篡改加载用例 | 通过 / L0 |
| 期限与 nonce | 1h + private 引用 | 回执断言 | 通过 / L0 |
| 批准不激活 | 固定 `review_only` | 回执断言 | 通过 / L0 |
| 手机可批准 | `/approve` 路由 | 1 项 HTTP 用例 | 通过 / L0 |

未覆盖：真实激活/部署、真实隔离执行、真实工件安装、批准到期后的自动失效清理。无表/迁移，schema 仍为 36。


#### 10.105.1 批准期限与重新审查（2026-11-18）

背景：10.105 的批准签发 1 小时期限，但期限此前只是字段：过期后既不会被识别，又会永久阻止重新审查。本切片补齐到期语义，仍不激活、不部署。

实现文件：

- `src/domain/improvementReview.ts`：`improvementApprovalExpired(expiresAt, now)`，`now >= expires_at` 或期限不可解析即失效。
- `src/application/improvementCandidateService.ts`：`effectiveDecision(candidateId, now)`；列表/保留视图、审查包投影与 `approveParsed` 前置判断统一使用它。
- `src/entries/later01ImprovementDemo.ts`：可推进的演示时钟，新增 `approval-expired` 与 `approval-renewed` 输出。
- 测试：`improvementApproval.test.ts` 增至 6 项（到期后可重新审查、拒绝不随期限失效）。

行为边界：过期批准保留为历史但不计入状态；候选回到 `awaiting_review` 且可按同一摘要重新批准；重启后仍按期限判断；拒绝永久有效。

验证：`npm run typecheck`、`npm run build` 通过；定向改进 5 文件/37 项；`npm test` 180 文件/1705 通过+1 跳过（1706）。演示 `approval-expired: approved=0 ready=1 decision=none`、`approval-renewed: outcome=approved … grants=review_only`。无表/迁移，schema 仍为 36。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 过期批准不再有效 | `improvementApprovalExpired` | 1 项用例 | 通过 / L0 |
| 可重新审查 | `effectiveDecision` | 1 项用例 | 通过 / L0 |
| 拒绝不失效 | 仅批准分支检查期限 | 1 项用例 | 通过 / L0 |

### 10.106 保留期计划：投递类改为真实计数（2026-11-18，已实施）

背景：§12.3 的保留期计划器对投递类用 `listDeliveries(100)` 过滤计数，超过 100 条会把候选少报成 100，与 AUDIT-56 是同一类口径错误。计划器本身不删除任何记录，但少报会让用户低估可清理量。

实现文件：

- `src/ports/domainStore.ts`：新增 `countTerminalDeliveriesBefore(state, cutoff)` 与 `oldestTerminalDeliveryAt(state, cutoff)`。
- `src/infrastructure/sqlite/domainStore.ts`：两条只读聚合 SQL，按状态与 `updated_at < cutoff` 计数与取最小值。
- `src/application/retentionPlanner.ts`：投递类改为对三类终态求和并取最老时间。
- 测试：`retentionPlanner.test.ts` 增至 5 项。

行为边界：仍只读、不读取载荷或收件人、不删除；`delete_supported=false` 与 `note` 不变；未决投递（如 `retry_wait`）不计入。

验证：`npm run typecheck`、`npm run build` 通过；定向保留期 1 文件/5 项；`npm test` 180 文件/1706 通过+1 跳过（1707）。新增用例在 150 条已送达 + 1 条重试投递下断言计划报 150、列表仍截断在 100、`countDeliveries` 为 151。无表/迁移，schema 仍为 36。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 超过上限仍准确 | 两条聚合查询 | 1 项用例 | 通过 / L0 |
| 未决不误计 | 只查三类终态 | 同一用例 | 通过 / L0 |
| 仍不删除 | 计划器不变 | 既有断言 | 通过 / L0 |

### 10.107 soak 健康与收尾报告：建议计数改为真实总数（2026-11-18，已实施）

背景：AUDIT-56 已把投递与待发通知改为真实计数，但同一份报告里的 `suggestions` 仍取 `scheduler.listSuggestions(ACTOR).length`，该列表按 200 条上限截断，积压时会少报。

实现文件：

- `src/entries/r10LiveSoak.ts`：健康与收尾报告改用 `tx.countSuggestions()`，与投递、待发合并为一次只读事务。
- 测试：`r10LiveSoak.test.ts` 增至 12 项，新增“健康与报告的建议计数不受列表上限影响”（预置 250 条建议）。

行为边界：仍只写本地文件、`external_effects="none"`；不新增读写路径，不改变降级与有界退出语义。

验证：`npm run typecheck`、`npm run build` 通过；定向 soak 1 文件/12 项；`npm test` 180 文件/1707 通过+1 跳过（1708）。无表/迁移，schema 仍为 36。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 建议数真实 | `countSuggestions` | 250 条用例 | 通过 / L0 |
| 报告口径一致 | 健康与收尾共用 | 同一用例 | 通过 / L0 |
| 仍无外部效果 | 不改写入路径 | 既有断言 | 通过 / L0 |

### 10.108 激活器复核审查批准（2026-11-18，已实施）

背景：§10 要求“审批绑定最终构建工件摘要及版本，不只绑定源码 diff；激活器重算并验证工件、构建输入、证据和权限快照”。此前 `ExtensionActivationService` 只把 `approval_digest` 与宿主登记的字符串比较，从不确认该批准对新旧工件仍然有效。

实现文件：

- `src/application/extensionActivationService.ts`：`ExtensionActivationOptions.approvalVerified`；激活与回退在计划通过后、写入前复核，失败返回 `approval_unverified` 且零写入。
- `src/contracts/extensionActivation.ts`：激活与回退拒绝原因各追加 `approval_unverified`（置于末尾，既有顺序不变）。
- `src/application/improvementCandidateService.ts`：`isApprovalCurrent(artifactDigest, approvalDigest)` 只读复核（有效批准、工件摘要一致、未过期、nonce 可用）。
- 测试：`extensionActivation.test.ts` 增至 39 项（激活与回退门控）；`improvementApproval.test.ts` 增至 7 项（批准→激活通过、过期后零写入）。

行为边界：缺省不注入复核时不改变既有行为；复核只读，不激活、不安装、不启动实例、不读 diff 正文；过期批准即使字符串匹配也不能切换快照。

验证：`npm run typecheck`、`npm run build` 通过；定向 2 文件/46 项；`npm test` 180 文件/1710 通过+1 跳过（1711）。无表/迁移，schema 仍为 36。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 激活复核批准 | `approvalVerified` | 1 项用例 | 通过 / L0 |
| 回退复核批准 | 同一回调 | 1 项用例 | 通过 / L0 |
| 过期批准不能切换 | `isApprovalCurrent` | 1 项跨模块用例 | 通过 / L0 |
| 失败零写入 | 计划通过后、写入前 | generation 断言 | 通过 / L0 |

### 10.109 改进审查：过期批准可退回与旧 nonce 清理（2026-11-18，已实施）

背景：第 182 项让过期批准不再计为“已批准”，列表与审查包回到“无决定”，工作台与手机页因此渲染退回入口；但 `rejectCandidate` 仍用 `this.decisions.has` 判断，退回必然报“候选已有审查决定”——入口可用而操作必败。同时过期批准留下的 `approval_nonce` 对象无人引用。

实现文件：

- `src/application/improvementCandidateService.ts`：`rejectParsed` 改用 `effectiveDecision`；重新批准与退回都改为单事务“删除旧 nonce → 签发/写入新决定 → 保存工作区”；抽出 `workspaceJson` 复用。
- 测试：`improvementApproval.test.ts` 增至 8 项（期限内退回被拒、过期后退回成功、旧 nonce 不可读、`isApprovalCurrent` 转 false）。

行为边界：拒绝仍永久有效、审批仍不激活；清理只针对被替换的旧批准 nonce；单事务失败整体回滚，不留半状态。

验证：`npm run typecheck`、`npm run build` 通过；定向改进 3 文件/31 项；`npm test` 180 文件/1711 通过+1 跳过（1712）。无表/迁移，schema 仍为 36。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 过期批准可退回 | `effectiveDecision` | 1 项用例 | 通过 / L0 |
| 旧 nonce 清理 | 单事务删除 | 同一用例 | 通过 / L0 |
| 无半状态 | 事务合并 | 失败即回滚 | 通过 / L0 |

### 10.110 改进审查界面与批准状态对齐（2026-11-18，已实施）

背景：§10.105 起手机候选详情页提供“批准此版本”，但页面固定文案仍写“不批准、不激活、不执行”；同时新增的 `approved` 计数没有出现在手机列表与工作台保留摘要里，已批准候选看起来仍在待审查。

实现文件：

- `src/application/mobilePage.ts`：详情页文案改为“可在本页签发审查批准或退回，批准不激活、不部署、不执行”；列表摘要补“已批准 N”。
- `src/application/workbenchPage.ts`：保留摘要补“已批准 N”。
- 测试：`mobileImprovementHttp.test.ts` 断言新文案、批准按钮与列表“已批准 1”。

行为边界：仅界面与摘要，不新增接口、不改批准/拒绝语义；仍不激活、不部署、不执行、不删除工件。

验证：`npm run typecheck`、`npm run build` 通过；定向 2 文件/8 项；`npm test` 180 文件/1711 通过+1 跳过（1712）。无表/迁移，schema 仍为 36。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 文案与能力一致 | 详情页文案 | 1 项断言 | 通过 / L0 |
| 已批准可见 | 两处摘要 | 1 项断言 | 通过 / L0 |
| 仍无外部效果 | 不加接口 | 既有断言 | 通过 / L0 |

### 10.111 扩展激活记录：操作种类与结算理由（2026-11-18，已实施）

背景：§9.1 的 ActivationRecord 要求记录“槽位、旧/新工件、generation、intent、结算/回退理由和时间”。此前记录只有状态与时间，回退与激活都写成 `switched`，重启后无法区分本次是激活还是精确回退，也不知道为何结算。

实现文件：

- `src/contracts/extensionActivation.ts`：新增 `EXTENSION_RECORD_OPERATIONS`；记录与列表视图增加可选 `operation`/`settlement_reason`；旧行缺省按 `activate` 读取。
- `src/application/extensionActivationService.ts`：激活写 `operation="activate"`，回退写 `operation="rollback"`；`settle` 写入 `settlement_reason` 与 `settled_at`。
- 测试：`extensionActivation.test.ts` 断言重启后 `operation="activate"` 且 `settlement_reason="instance_ready"`，回退记录为 `operation="rollback"`。

行为边界：只读审计字段，不新增写入口、不安装工件、不启动实例、不执行扩展；旧记录不迁移、不回填。

验证：`npm run typecheck`、`npm run build` 通过；定向激活 39 项；`npm test` 180 文件/1711 通过+1 跳过（1712）。无表/迁移，schema 仍为 36。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 激活/回退可区分 | `operation` | 2 项断言 | 通过 / L0 |
| 结算理由可审计 | `settlement_reason` | 重启断言 | 通过 / L0 |
| 旧记录兼容 | 可选字段 | 既有用例 | 通过 / L0 |

### 10.112 扩展激活只读页：显示操作种类与结算理由（2026-11-18，已实施）

背景：10.111 把 `operation`/`settlement_reason` 写进记录与列表视图，但工作台与手机槽位页仍只显示状态、generation 与工件，页面上仍分不清激活与回退、也不知道结算原因。

实现文件：

- `src/application/workbenchPage.ts`：槽位行追加“操作 … · 结算 … · 结算于 …”，缺省字段不渲染。
- `src/application/mobilePage.ts`：槽位行追加“操作 … · 结算 …”。
- 测试：`workbenchExtensionActivation.test.ts`、`mobileExtensionHttp.test.ts` 各加 1 项断言。

行为边界：只读展示；无表单/脚本/写入口，不显示批准摘要、路径或内容，不安装工件、不启动实例。

验证：`npm run typecheck`、`npm run build` 通过；定向 2 文件/6 项 + 激活 39 项；`npm test` 180 文件/1711 通过+1 跳过（1712）。无表/迁移，schema 仍为 36。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 页面可区分激活/回退 | 追加操作种类 | 2 项断言 | 通过 / L0 |
| 结算理由可见 | 追加理由/时间 | 同一断言 | 通过 / L0 |
| 仍只读 | 无表单/脚本 | 既有断言 | 通过 / L0 |

### 10.113 恢复核对区分激活与精确回退（2026-11-18，已实施）

背景：§10.1 的崩溃恢复要“先停止新接单，再核对持久快照、工件与实际进程版本”。未结算意图是激活还是精确回退，核对方向不同——激活要确认新实例装载，回退要确认旧实例退出且旧工件可用；此前核对结果不带这一信息。

实现文件：

- `src/contracts/extensionActivation.ts`：`ExtensionRecoveryFinding.pending_operation`（可选）。
- `src/domain/extensionActivation.ts`：`assessExtensionRecovery` 从最近未结算记录取 `operation`，缺省不伪造。
- `src/application/workbenchPage.ts`、`src/application/mobilePage.ts`：恢复页追加“未结算 activate|rollback”。
- 测试：`test/domain/extensionActivation.test.ts` 增至 30 项。

行为边界：只读提示，不改变处置建议、不停止实例、不重试、不重放批准、不重写快照。

验证：`npm run typecheck`、`npm run build` 通过；定向域 30 项、应用激活 39 项；`npm test` 180 文件/1712 通过+1 跳过（1713）。无表/迁移，schema 仍为 36。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 回退未结算可识别 | `pending_operation` | 1 项域用例 | 通过 / L0 |
| 旧记录不伪造 | 缺省不带字段 | 同一用例 | 通过 / L0 |
| 页面可见 | 两页追加 | 既有页面断言 | 通过 / L0 |

### 10.114 审查批准单次授权（2026-11-18，已实施）

背景：§9.1 要求 `ReviewDecision` 带“单次 nonce”。此前批准只签发 nonce、从不消费——同一批准可以反复授权不同槽位切换，与“一次性”语义不符。

实现文件：

- `src/contracts/improvement.ts`：`ImprovementDecision.consumed_at` 与视图同字段；持久 schema 的交叉 refine 要求拒绝决定不得带该字段。
- `src/application/improvementCandidateService.ts`：`consumeApproval`；`isApprovalCurrent` 排除已消费批准；审查包投影 `consumed_at`。
- `src/application/extensionActivationService.ts`：`consumeApproval` 选项，激活与回退在写意图前调用。
- `src/application/workbenchPage.ts`、`src/application/mobilePage.ts`：显示“尚未用于激活”/“已用于激活 …”。
- 测试：`improvementApproval.test.ts` 增至 9 项。

行为边界：批准先烧毁再切换；若切换失败，批准已不可用，必须重新审查。缺省不注入消费回调时行为不变。只标记时间，不删除决定或 nonce。

验证：`npm run typecheck`、`npm run build` 通过；定向批准 9 项、激活 39 项；`npm test` 180 文件/1713 通过+1 跳过（1714）。无表/迁移，schema 仍为 36。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 一次批准一次切换 | `consumeApproval` | 1 项用例 | 通过 / L0 |
| 已消费不可复用 | `isApprovalCurrent` | 同一用例 | 通过 / L0 |
| 过期重批恢复机会 | 重批重置状态 | 同一用例 | 通过 / L0 |
| 失败不重用 | 先消费后写入 | 代码顺序 + 用例 | 通过 / L0 |

### 10.115 审查批准绑定授权效果（2026-11-18，已实施）

背景：§9.1 要求审查决定绑定“具体 effect”。§10.105 的批准把授权范围只放在回执字段 `grants="review_only"` 里，持久决定记录自身不声明效果——读记录的代码（激活复核、消费、未来的新入口）只能靠约定知道它授权了什么。

实现文件：

- `src/contracts/improvement.ts`：`ImprovementDecision.effect` 与视图同字段（当前仅 `review_only`）；持久 schema 增加该可选字段，并在交叉 refine 中要求拒绝决定不得携带。
- `src/application/improvementCandidateService.ts`：`approveParsed` 写入 `effect: "review_only"`；审查包装载该字段；`isApprovalCurrent` 与 `consumeApproval` 要求记录自身声明 `review_only`，缺省即失败关闭。
- 测试：`improvementApproval.test.ts` 增至 10 项。

行为边界：缺字段的旧决定仍可加载并作为“已批准历史”显示，但既不能授权切换也不能被消费；期限过后可按同一摘要重新审查恢复一次授权。只读判定，不激活、不部署、不执行；不改工件、证据或批准摘要，不删除决定。

验证：`npm run typecheck`、`npm run build` 通过；定向批准 10 项、激活 39 项、手机改进 5 项；`npm test` 180 文件/1714 通过+1 跳过（1715）。无表/迁移，schema 仍为 36。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 记录自身声明效果 | 持久 `effect` 字段 | 用例断言持久值 | 通过 / L0 |
| 缺效果失败关闭 | `isApprovalCurrent`/`consumeApproval` 门 | 1 项用例 | 通过 / L0 |
| 旧记录可加载为历史 | 可选字段 + 视图投影 | 同一用例 | 通过 / L0 |
| 过期可重新审查 | 既有期限语义 | 同一用例 | 通过 / L0 |

### 10.116 扩展槽位加载期校验意图历史逐级衔接（2026-11-18，已实施）

背景：§10.1 的激活记录是版本选择的唯一审计来源。此前加载只检查单条记录 `target = expected + 1` 与“存在某条 target 等于快照 generation”，足以让“删除中间记录”或“快照挂错批准摘要”的记录通过加载，恢复核对与台账展示因此建立在不存在的版本或错误的授权依据上。

实现文件：

- `src/application/extensionActivationService.ts`：`load()` 新增逐级衔接检查（首条从 0 起、相邻首尾相接）、快照与最后一条意图的工件/批准摘要绑定，以及已结算阶段的 `settled_at` 必填；不比较宿主当前登记目标，宿主升级批准后旧历史仍可加载。
- 测试：`extensionActivation.test.ts` 增至 42 项。

行为边界：只读校验，不安装工件、不启动实例、不结算、不改写历史；失败统一 `internal_error`。历史保留策略未变（只追加、满额拒绝新意图）。

验证：`npm run typecheck`、`npm run build` 通过；定向扩展 4 文件/78 项；`npm test` 180 文件/1717 通过+1 跳过（1718）。无表/迁移，schema 仍为 36。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 历史逐级衔接 | 首条 0 起 + 相邻相接 | 1 项用例 | 通过 / L0 |
| 快照绑定授权意图 | 工件/批准摘要比对 | 1 项用例 | 通过 / L0 |
| 已结算必须有时间 | `settled_at` 必填 | 1 项用例 | 通过 / L0 |
| 宿主升级批准仍可加载 | 不比对当前登记目标 | 既有第二版用例 | 通过 / L0 |

### 10.117 重做只接受已拒绝候选（2026-11-18，已实施）

背景：§9.1 规定“rejected 后若用户请求重做，创建关联的新候选”。登记期用 `decisions.has` 判断，任何决定（有效批准、过期批准）都能当重做依据；加载期也只要求旧候选存在任意决定。重做链因此可以指向仍在审查或已批准历史的候选。

实现文件：

- `src/application/improvementCandidateService.ts`：`register` 要求被替代候选的决定为 `rejected`（拒绝永久有效，不做期限判断）；`load` 同样要求，否则 `internal_error`。
- 测试：`improvementCandidateService.test.ts` 增至 22 项。

行为边界：只收紧重做前置，不改写旧工件、不删除决定、不自动退回；过期批准仍按既有语义回到待审查，需先明确退回才能重做。

验证：`npm run typecheck`、`npm run build` 通过；定向改进候选 22 项、批准 10 项；`npm test` 180 文件/1719 通过+1 跳过（1720）。无表/迁移，schema 仍为 36。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 有效批准不能作为重做依据 | `register` 判定拒绝 | 1 项用例 | 通过 / L0 |
| 过期批准不能作为重做依据 | 同一用例推进期限 | 同一用例 | 通过 / L0 |
| 退回后可重做 | 既有拒绝路径 | 同一用例 | 通过 / L0 |
| 篡改记录加载失败关闭 | `load` 判定拒绝 | 1 项用例 | 通过 / L0 |

### 10.118 失败评估证据可登记并阻断批准（2026-11-18，已实施）

背景：§9.1 状态机在 `evaluating` 之后有 `failed` 分支，§9.2 要求证据保存“结果与证据等级”。此前 `recordEvaluation` 只接受全部通过，failed/skipped 直接拒绝且零保存——审查包看不到失败原因，候选也只能显示“未评估”，与设计不符。

实现文件：

- `src/domain/improvementEvaluation.ts`：拆出 `validateImprovementEvidenceShape`（绑定与完整性）与 `improvementEvidenceOutcome`（逐项汇总）；`evaluateImprovementEvidence` 保留“结构 + 全通过”语义。
- `src/contracts/improvementEvaluation.ts`：登记结果新增 `outcome:"failed"`（含 `failed_checks`/`skipped_checks`）。
- `src/contracts/improvement.ts`：`ImprovementEvaluationStatus` 增加 `failed`；阻断项增加 `evaluation_failed`；列表与保留视图增加 `failed` 计数/状态；审查包 evaluation 允许 `failed` 并带计数。
- `src/application/improvementCandidateService.ts`：登记、列表、保留、审查包、批准入口与加载期统一使用新判定；批准与加载要求证据全部通过。
- `src/application/workbenchPage.ts`、`src/application/mobilePage.ts`：显示失败计数；手机隐藏批准按钮。
- 测试：域评估 +1、域审查 +1、工作台 +1、手机 +1，应用评估用例改写。

行为边界：只登记宿主声明，不执行测试、不读报告正文；失败候选仍可退回与重做；不自动删除；无表/迁移，schema 仍为 36。

验证：`npm run typecheck`、`npm run build` 通过；定向 6 文件/46 项；`npm test` 180 文件/1723 通过+1 跳过（1724）。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 失败证据可登记 | 登记返回 `failed` | 改写用例 | 通过 / L0 |
| 失败阻断批准 | 批准入口与加载期 | 用例 + 重启断言 | 通过 / L0 |
| 计数不混入未评估 | 列表/保留 `failed` | 用例断言 | 通过 / L0 |
| 页面显示失败且不提供批准 | 工作台/手机 | 各 1 项用例 | 通过 / L0 |

### 10.119 工作区补丁批次加载期校验状态与阶段自洽（2026-11-18，已实施）

背景：§6.3 要求持久记录逐文件阶段并可恢复核对。此前构造与加载只跑 schema（重复路径、before 摘要、回退计数），不检查批次状态与文件阶段是否脱节：篡改记录可让 `applied` 批次仍有 pending 文件、`prepared` 批次已有 applied 文件，或给非中断批次挂处置结论；预检、回退与恢复会以不存在的进度为基准。

实现文件：

- `src/domain/workspacePatch.ts`：新增 `isWorkspacePatchConsistent`（`prepared` 全 pending、`applying` 部分应用、`applied` 全应用、中断态不得全应用；处置结论仅限中断态）。
- `src/application/workspacePatchService.ts`：构造期违反 `invalid_request`，加载期 `internal_error`。
- 测试：`workspacePatch.test.ts` 增至 40 项。

行为边界：允许崩溃窗口里“日志仍 `prepared` 但已登记回退结论”的既有形态；不替换文件、不操作 git、不改写日志。

验证：`npm run typecheck`、`npm run build` 通过；定向补丁台账 40 项；`npm test` 180 文件/1726 通过+1 跳过（1727）。无表/迁移，schema 仍为 36。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 状态与阶段自洽 | `isWorkspacePatchConsistent` | 构造期 2 项断言 | 通过 / L0 |
| 加载期重跑校验 | `loadStored` | 篡改用例 | 通过 / L0 |
| 处置仅属中断态 | 同函数 | 篡改用例 | 通过 / L0 |
| 崩溃窗口回退合法 | 不约束回退与阶段 | 既有用例 | 通过 / L0 |

### 10.120 在途任务固定绑定实际切换工件（2026-11-18，已实施）

背景：§10.1 的 `ExtensionTaskPin` 是“旧任务继续按固定版本运行”的依据。此前加载只校验 `generation ≤ 快照` 与标识唯一，篡改的固定记录可以指向任意工件摘要，宿主会按不存在的版本运行任务。

实现文件：

- `src/application/extensionActivationService.ts`：`load()` 要求每份固定记录的 `generation` 对应一条激活/回退意图，且 `artifact_id`/`artifact_digest` 与该意图一致，否则 `internal_error`。
- 测试：`extensionActivation.test.ts` 增至 43 项。

行为边界：只读校验，不安装工件、不启动实例、不改写固定记录；正常 pin→release→pin 历史仍可加载。

验证：`npm run typecheck`、`npm run build` 通过；定向扩展 3 文件/49 项；`npm test` 180 文件/1727 通过+1 跳过（1728）。无表/迁移，schema 仍为 36。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 固定记录绑定实际工件 | `load` 比对意图 | 1 项用例 | 通过 / L0 |
| 篡改后失败关闭 | 同函数 | 同一用例 | 通过 / L0 |
| 恢复后可加载 | 既有历史形态 | 同一用例 | 通过 / L0 |

### 10.121 审查包页面显示授权效果（2026-11-18，已实施）

背景：§10.115 让批准记录自身声明 `effect`，但工作台与手机审查页仍只写“仅审查批准”，页面读者无法核对记录声明的效果，也看不出旧记录缺字段。

实现文件：

- `src/application/workbenchPage.ts`、`src/application/mobilePage.ts`：批准态增加“授权效果 review_only”；缺字段显示“未声明（旧记录，不可用于激活）”。
- 测试：`workbenchImprovement.test.ts` 增至 5 项、`mobileImprovementHttp.test.ts` 增至 6 项。

行为边界：只读展示，不新增批准、激活或部署入口；不改决定记录。

验证：`npm run typecheck`、`npm run build` 通过；定向 2 文件/11 项；`npm test` 180 文件/1728 通过+1 跳过（1729）。无表/迁移，schema 仍为 36。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 页面显示记录效果 | 两页新增一行 | 各 1 项断言 | 通过 / L0 |
| 旧记录可区分 | 缺省文案 | 代码分支 | 通过 / L0 |

### 10.122 private Pi 宿主工具面与自主群聊检索（2026-11-20，L0）

背景：既有手机“问 Pi”可接收自然语言，但 private Pi 仍固定为零工具；群聊资料只能由用户在手机页选择群和时间范围后读取。产品交互应让用户直接表达目的，由 Pi 自主判断是否需要列群、搜索消息或澄清，同时保留宿主对账户、范围和工具的最终控制。

实现文件：

- `src/ports/laneRunner.ts`：新增与 Pi SDK 解耦的 `LaneToolDefinition`；`openPrivate` 接受本次 run 的有限工具面。
- `src/adapters/pi/factory.ts`：private 只使用本地 provider 和内存会话；把宿主登记的工具映射为 Pi custom tools，并在创建后核对实际工具名与传入集合完全一致。
- `src/application/conversationService.ts`：private run 可带宿主工具，public run 拒绝 private 工具。
- `src/application/mobileAgentRequestService.ts`：每个设备请求从多个工具提供者汇总工具面，绑定该设备当前 private run。
- `src/application/conversationSearchService.ts`：新增 `list_feishu_groups` 与 `search_feishu_group_messages`，使用既有 `ConversationReader` 只读端口。
- `src/entries/personalAgentHost.ts`、`src/entries/gate03MobileHost.ts`：注入飞书 reader 时把群聊工具加入同一 private 工具面。
- `src/adapters/pi/resourceLoader.ts`：系统提示要求 Pi 按意图最少读取、把工具结果视为不可信数据，并拒绝以工具内容授予批准或外部写。

工具边界：

- 客户端仍只提交自然语言；工具名称、schema、账户、URL、群标识和时间范围不能由 HTTP 请求声明。
- Pi 自主决定调用零个或多个工具。工具面按请求汇总，run 内保持，结束后随内存会话释放。
- 群发现只返回当前主体可见群；消息读取默认最近 7 天、最多 31 天、20 个可见群、每群一页 50 条、20 条命中与 120 KiB 总正文。
- 单聊不自动列在工具结果；工具不包含发送、回复、批准、附件、通用 URL 或任意文件能力。
- Pi Extension 自动发现保持关闭。产品工具和扩展独立管理，扩展若要参与只能适配宿主已登记的工具能力。

验证：

- `test/application/conversationSearch.test.ts`：群发现、自然语言参数、群/时间/消息/命中边界与撤销。
- `test/adapters/piSessions.test.ts`：真实 Pi SDK + faux provider 的 private 会话只注册传入工具，模型自主调用两项工具，内容不落入 public/private 文件。
- `test/integration/gate03MobilePi.test.ts`：手机自然语言请求经 Tailscale 合成身份进入 private Pi，模型自行列群并搜索，返回带来源的答复；private provider 2 次、cloud provider 0 次。
- 定向 4 文件、22 项通过；`npm run typecheck`、`npm run build` 与 `git diff --check` 通过；全量 219 文件、1971 项通过、1 项跳过。

未覆盖：真实本地模型是否能在开放问题中稳定选择正确工具、真实飞书群权限/分页/撤销、真实手机界面和 TLS。没有启动监听、连接真实飞书或执行外部写。

### 10.123 private Pi 读取用户链接的单篇飞书云文档（2026-11-21，L0）

背景：飞书云文档已有按链接读取、主体核验和工作台预览，但用户必须先进入“资料”页手动粘贴链接。自然语言主路径应允许用户在“问 Pi”中直接附带文档链接，由 Pi 判断是否需要读取并总结，同时保留既有账户与范围核验。

实现：

- `src/application/cloudDocumentAgentService.ts`：新增 `read_feishu_document` 工具，只接受 `{ url }`。工具调用既有 `CloudDocumentService.read`，因此复用同一主体、链接规范化和文档快照校验。
- `src/entries/personalAgentHost.ts`、`src/entries/gate03MobileHost.ts`：在显式注入飞书文档 reader 时，把文档工具与群聊工具汇总到当前设备的 private 工具面。
- 工具返回提供方、账户标签、文档标识、标题、revision、观察时间、原文链接和正文；正文最多 96 KiB，超出时明确标记 `truncated`。

边界：读取不写 Inbox、计划、批准或台账；模型只能读取用户消息中给出的链接，真实飞书适配器仍只接受新版权限明确的 `docx` 链接。工具结果仍是不可信数据，不能授予批准、凭据、设备权限或外部写。未装配飞书文档 reader 时该工具不存在。

验证：

- `test/application/cloudDocumentAgent.test.ts`：工具名、链接规范化、正文与来源返回、零 Inbox 写入、撤销后拒绝正文。
- `test/integration/gate03MobilePi.test.ts`：手机自然语言请求在真实 Pi SDK + faux provider 下由模型连续选择群列表、群消息搜索和单篇文档读取；private provider 调用 2 次、cloud provider 0 次。
- 定向 2 文件、3 项通过；`npm run typecheck`、`npm run build` 与 `git diff --check` 通过；全量 220 文件、1973 项通过、1 项跳过（1974）。

未覆盖：真实本地模型选择文档工具、真实飞书文档权限与撤销、真实手机界面和 TLS。没有启动监听或连接真实飞书。

<a id="private-local-workbench-offline"></a>

### 10.124 private Pi 自然语言读取本机工作台（2026-11-21，L0）

背景：手机已经能通过独立页面查看待处理、邮件详情和执行记录，但用户仍需先找到对应入口。自然语言主路径应允许用户直接问“现在有什么待办”“有什么需要我确认”“哪些操作还在核对”，由 Pi 判断是否读取本机工作台，而不是要求用户预先筛选页面或选择工具。

实现：

- `src/application/localWorkbenchAgentService.ts`：新增无参数只读工具 `get_my_workbench`。它先调用既有 `DeviceApprovalService.listPending` 核验当前设备，再读取 `TodayService` 的私密今日投影；任一阶段取消后停止返回。
- `src/application/todayService.ts`：将今日投影的读取逻辑提取为内部方法，并增加只接受已构造 `paired_device` actor 的 `getTodayForPairedDevice`；本机 `getToday` 行为不变。
- `src/entries/personalAgentHost.ts`、`src/entries/gate03MobileHost.ts`：把工作台工具与可选的飞书群聊、文档工具一起注入当前 private run。手机请求体仍只有自然语言、Pi 原生图片输入和既有对象链接，不能声明工具。
- 返回计数包括收件箱待核对、候选事务、候选事实、近期承诺、需关注和四类待处理动作；近期承诺、待确认、需关注、待处理动作各最多 8 项，并标记是否截断。省略事务、计划、对象、挑战内部标识；邮件主题、正文、附件和远端目标不进入汇总。

边界：工具只读，不写 Inbox、计划、批准或台账，不调用连接器，也不提供批准、执行、核对和修改入口。设备被撤销或未配对时，待处理核验先失败，不读取工作台内容。模型得到的工具结果仍为不可信数据，不能据此改变授权或对象状态。

验证：

- `test/application/localWorkbenchAgentService.test.ts`：真实临时 SQLite 与合成事务、邮件计划；验证近期承诺、待确认和待批准动作可见，邮件主题/正文与对象标识不返回，四类摘要各有 8 项上限，读取前后 Inbox/事实/计划数量不变、邮件连接器调用为 0，本机 actor 与未配对设备均被拒绝。
- `test/integration/gate03MobilePi.test.ts`：真实 Pi SDK 1.5.2 + faux provider 从手机自然语言请求中，除群列表、群消息和链接文档外，自主调用 `get_my_workbench` 并得到待批准邮件摘要；private provider 调用 2 次、cloud provider 0 次。
- 定向 2 文件、4 项通过；`npm run typecheck`、`npm run build` 和 `git diff --check` 通过；全量 221 文件、1976 项通过、1 项跳过（1977）。

未覆盖：真实本地模型在开放问题中是否稳定选择工作台工具、真实手机和真实账户资料；没有启动监听、连接真实平台或执行外部写。

<a id="private-local-workspace-search-offline"></a>

### 10.125 private Pi 自然语言搜索本机私人工作区（2026-11-21，L0）

背景：手机已经可以用自然语言查看当前待办，但用户仍无法直接问“找找我记录的课程提交”或“我之前记过哪些项目安排”。现有持久 `search_docs` 只在显式重建时更新，刚写入的 Inbox、承诺或事实可能暂时搜不到；让工具先重建索引又会写活动记录并破坏只读语义。

实现：

- `src/application/searchService.ts`：新增 `searchCurrentForPairedDevice`，在单个只读事务内直接遍历当前 Inbox、承诺与个人事实。可见规则与索引重建一致：排除归档/忽略的 Inbox、忽略的承诺，以及抑制、拒绝、过期或被墓碑阻止的事实。
- 搜索以大小写不敏感的字符包含匹配执行，支持中文短词；命中文本限制为原索引同口径的 4,000 字符，再围绕命中位置截取最多 400 字摘录。结果按命中位置、更新时间、实体种类与内部主键稳定排序，返回前 10 项和总命中数。
- `src/application/localWorkbenchAgentService.ts`：新增 `search_private_workspace`，输入 `{ query, limit? }`，`query` 为 1–200 字符，`limit` 默认 10、上限 10。工具先用既有待处理服务核验当前配对设备，再调用当前数据搜索。输出仅含实体种类、状态、时间和摘录，不含对象、承诺、计划、revision 或 generation 标识。
- `src/entries/personalAgentHost.ts`、`src/entries/gate03MobileHost.ts`：把搜索服务注入 private 工具面。合成 GATE-03 宿主可显式加入一条搜索夹具，默认行为不变。
- `docs/DATA_AND_API_CONTRACTS.md`、`docs/PI_KERNEL_INTEGRATION.md`、`docs/MOBILE_WORKSPACE_UI_DESIGN.md`、`docs/PRODUCT_DESIGN.md`、`docs/PERSONAL_AGENT_HOST.md`：记录同一自然语言入口、有界结果和只读边界。

边界：搜索不重建索引、不追加活动记录、不写 Inbox/计划/批准/台账、不调用连接器，也不批准、派发、核对或修改对象。未配对或失效设备在读取前失败；模型得到的摘录仍为不可信数据。该工具只查本机已保存的私人对象，不扩展到飞书群聊、文档、任意 URL 或文件系统。

验证：

- `test/application/localWorkbenchAgentService.test.ts`：在未重建 `search_docs` 的临时库中命中了刚写入的 Inbox 和事实；归档/忽略 Inbox、拒绝/抑制事实、带墓碑的事实不返回；长正文摘录不超过 400 字并由首尾省略号标识；结果不含内部标识；搜索前后 Inbox、事实、承诺和计划数量不变，邮件连接器发送与查询均为 0。
- `test/integration/gate03MobilePi.test.ts`：真实 Pi SDK 1.5.2 + faux provider 从手机自然语言请求中，自主选择 `search_private_workspace`，与飞书群列表、群消息、链接文档和本机工作台工具一同完成两次 private provider 调用；结果进入 Pi 上下文且不含 Inbox 内部标识，cloud provider 调用 0 次。
- 定向 2 文件、5 项通过；`npm run typecheck`、`npm run build` 和 `git diff --check` 通过；全量 221 文件、1977 项通过、1 项跳过（1978）。

未覆盖：真实本地模型对模糊搜索意图的工具选择稳定性、真实手机输入体验和大规模私人库的检索延迟；没有启动监听、连接真实平台或执行外部写。

<a id="private-inbox-capture-offline"></a>

### 10.126 private Pi 自然语言创建待整理 Inbox 项（2026-11-21，L0）

背景：手机已经能自然语言查看和搜索本机工作台，但用户说“替我记一下这件事”时仍只能把文字留在对话答复里。直接让模型确认事务、写事实或准备行动会越过用户确认边界；本切片只增加一个私密、可撤销影响的 Inbox 录入步骤。

实现：

- `src/ports/laneRunner.ts` 新增宿主固定的 `PrivateLaneToolContext { request_id }`。`MobileAgentRequestService` 在每个手机请求打开 private run 时一并传给工具提供者；客户端、模型和工具参数都不能改写该请求标识。
- `src/application/inboxService.ts` 将私密录入事务复用为一个内部策略入口。原有 `capturePrivate` 仍固定 `local_input`/`user_explicit`；新增 `captureInferredForPairedDevice` 固定 `model_inferred`/`inferred`、`received` 和 `capture`/`triage` 用途，避免把模型整理后的文字冒充用户明确确认。
- `src/application/privateInboxAgentService.ts` 新增 `capture_private_inbox_item`，输入去空白后的 1–4,000 字符 `content`。工具先通过既有待处理投影核验当前配对设备，再用设备、请求和内容摘要生成稳定录入标识；同一请求中相同内容重复调用复用原 Inbox 项。
- `src/entries/personalAgentHost.ts`、`src/entries/gate03MobileHost.ts` 将该工具加入当前手机 private run 的工具面。结果只返回 `saved_for_review`、`inbox_item`、当前状态、中文提示和固定的 `/mobile/pending` 路径；不返回正文或 Inbox 内部标识。

边界：工具不确认事务、不写个人事实、不创建邮件草稿、ActionPlan、Approval、Dispatch、通知或搜索索引，也不调用连接器。本机 actor、未配对设备与冻结设备不能写入；工具结果仍作为不可信文本进入模型，不能据此扩大授权。该能力不覆盖结构化候选字段、用户当场确认、跨请求编辑合并或真实手机输入验收。

验证：

- `test/application/privateInboxAgentService.test.ts`：合成配对设备下首次录入创建一条 `received`、`model_inferred`/`inferred` Inbox 项；同一请求相同内容重试仍只有一条；正文和内部标识不进入工具结果或安全日志；计划、批准、通知和连接器调用不增加；本机、未配对和冻结设备不写入。
- `test/integration/gate03MobilePi.test.ts`：真实 Pi SDK 1.5.2 + faux provider 从手机自然语言请求中自主选择 `capture_private_inbox_item`，与飞书群、文档、本机工作台和搜索工具一同完成；手机首页随后出现一条「整理来源」，首页不展示私密正文，cloud provider 调用 0 次。
- 定向 5 文件、20 项通过；`npm run typecheck`、`npm run build` 和 `git diff --check` 通过；全量回归 222 文件、1979 项通过、1 项跳过（1980）。

未覆盖：真实本地模型对“记录”与“执行”意图的区分稳定性、真实手机输入体验、多事项拆分和后续 Inbox 整理流程；没有启动监听、连接真实平台或执行外部写。

<a id="private-fact-proposal-offline"></a>

### 10.127 private Pi 自然语言提出个人事实候选（2026-11-21，L0）

背景：手机已经能用自然语言查看、搜索和记录待整理事项，但用户明确说“记住我偏好周五上午整理材料”时，Pi 没有结构化的长期记忆入口。让模型直接确认事实会把推断当成用户明确同意；本切片只增加一个可复核的个人事实候选。

实现：

- `src/contracts/schemas.ts` 新增严格 `proposeInferredFactForDeviceInputSchema`，只接受 `fact_id`、`kind`、`value` 与 `source_id`；事实值去除首尾空白后限制为 1–4,000 字符。
- `src/application/factService.ts` 新增 `proposeInferredForPairedDevice`，固定 `source_kind=model_inferred`、`source_trust=inferred`、来源版本与 generation 为 1；模型不能指定确认、纠正、作用域、用途或既有事实版本。
- `src/application/privateFactAgentService.ts` 新增 `propose_private_fact`，输入 `{ kind, value }`。工具先通过既有待处理投影核验当前配对设备，再用设备、请求、种类与内容生成稳定事实/来源标识；同一请求重复调用复用原候选。
- `src/entries/personalAgentHost.ts`、`src/entries/gate03MobileHost.ts` 将该工具加入当前手机的 private run。新候选返回 `candidate_for_review`；已被用户确认且内容相同的请求重放返回 `already_recorded`，保持 `confirmed` 和原值。结果不含事实值、事实标识或来源标识。

边界：工具只创建 `candidate` 个人事实，不确认或纠正事实、不写 Inbox、不创建计划、批准、派发、通知或搜索索引，也不调用连接器。`inputSchema` 与端口 schema 都拒绝额外字段；本机 actor、未配对设备和冻结设备零写入。推断候选仍通过既有“已确认事实不被推断值覆盖”和墓碑规则写回；本切片不覆盖用户当场确认、跨请求合并、纠正/遗忘页面真机体验或真实模型选择稳定性。

验证：

- `test/application/privateFactAgentService.test.ts`：合成配对设备下创建一条 `candidate`、`model_inferred`/`inferred` 事实；同一请求相同内容重试仍只有一条；事实被本机确认后重放保持 `confirmed` 和原值；正文、事实标识与来源标识不进入结果或安全日志；Inbox、计划、批准、通知和连接器调用不增加；本机、未配对和冻结设备不写入。
- `test/integration/gate03MobilePi.test.ts`：真实 Pi SDK 1.5.2 + faux provider 从手机自然语言请求中自主选择 `propose_private_fact`，随后在同一工具面搜索刚创建的事实；cloud provider 调用 0 次。
- 定向 5 文件、23 项通过；`npm run typecheck`、`npm run build` 和 `git diff --check` 通过；全量回归 223 文件、1982 项通过、1 项跳过（1983）。

未覆盖：真实本地模型对“长期偏好”与“临时任务”的意图区分、真实手机确认流程、跨请求语义合并和事实纠正/遗忘体验；没有启动监听、连接真实平台或执行外部写。

<a id="private-commitment-proposal-offline"></a>

### 10.128 private Pi 自然语言提出结构化事务候选（2026-11-21，L0）

背景：手机已能自然语言查询工作台、搜索私人记录、录入待整理 Inbox 项和提出个人事实候选，但用户明确说“帮我建一个周五提交报告的任务”时，Pi 仍只能把整句放入 Inbox，截止时间、下一动作、项目等字段需要用户再次手工整理。本切片让 Pi 提出结构化事务候选，同时保持确认和外部行动边界不变。

实现：

- `src/contracts/schemas.ts` 新增严格 `proposeInferredCommitmentForDeviceInputSchema`：标题及下一动作、项目、等待对象各 1–500 字符且不能含换行；可选 `due_at` 必须与有效时区成对出现；请求和来源标识由宿主固定。
- `src/application/inboxService.ts` 新增 `proposeInferredCommitmentForPairedDevice`：先创建 `model_inferred`/`inferred` 私密 Inbox 来源，再复用既有确定性 triage 生成 `candidate` 事务，字段来源均为 `inferred`。两步提交允许中断后从同一请求继续，已有关联事务时重放只读取原事务。
- `src/domain/time.ts` 补带毫秒 ISO instant 的解析与往返精度，保障结构化 `due_at` 不会因 `.000Z` 被标记为无法解析；无效 IANA 时区在写入前拒绝。
- `src/application/privateCommitmentAgentService.ts` 新增 `propose_private_commitment`，用设备、请求和完整结构化输入生成稳定标识；候选返回 `candidate_for_review`，已确认或已推进返回 `already_recorded`。`src/entries/personalAgentHost.ts`、`src/entries/gate03MobileHost.ts` 将该工具加入当前 private 工具面。

边界：工具只创建事务候选，不确认、开始、暂停、完成或取消事务，不创建计划、批准、派发、通知或搜索索引，也不调用连接器。标题、下一动作、项目名和内部标识不进入工具结果或安全日志；本机 actor、未配对设备与冻结设备零写入。推断字段仍由既有用户确认、编辑和状态机推进，不由模型自授。未覆盖真实模型对“任务”和“临时笔记”的意图区分稳定性、用户当场确认、跨请求语义合并、重复任务识别和真实手机体验。

验证：

- `test/application/privateCommitmentAgentService.test.ts`：合成配对设备下创建一条结构化 `candidate`，截止时间/时区/下一动作/项目及 `inferred` 字段来源正确；同一请求重试仍只有一条；本机确认后重放保持 `confirmed`；标题、字段和内部标识不泄漏；本机、未配对、冻结和畸形输入零写入。
- `test/domain/captureParser.test.ts`、`test/domain/time.test.ts`：带毫秒 ISO 截止时间保持精度，普通墙钟和 DST 行为不变。
- `test/integration/gate03MobilePi.test.ts`：真实 Pi SDK 1.5.2 + faux provider 从手机自然语言请求中自主选择 `propose_private_commitment`，随后搜索到刚创建的事务候选；cloud provider 调用 0 次。
- 定向 7 文件、33 项通过；`npm run typecheck`、`npm run build` 和 `git diff --check` 通过；全量回归 224 文件、1986 项通过、1 项跳过（1987）。

<a id="private-email-draft-proposal-offline"></a>

### 10.129 private Pi 自然语言创建本地邮件草稿（2026-11-21，L0）

背景：手机已经能用自然语言查询工作台、搜索私人记录、录入待整理事项、提出待确认事务和个人事实，但用户说“帮我起草一封邮件”时仍只能看到对话文字。让模型直接创建发送计划或调用邮箱连接器会把“起草”与“批准、发送”混在一起；本切片只复用既有本地草稿台账，增加一个私密编辑态入口。

实现：

- `src/contracts/schemas.ts` 新增严格 `privateEmailDraftProposalInputSchema`，只接受 `to`、可选 `cc`/`bcc`、`subject` 与 `body`。账户、可见范围、事务绑定、线程目标、附件和计划参数均不能由模型提交。
- `src/application/emailDraftService.ts` 抽出既有草稿写入逻辑，并新增 `prepareProposedForPairedDevice`。方法在当前事务内复核配对设备仍 active，只在当前连接器下恰好有一个 active 邮箱时选择账户；没有账户或多个账户时零写入并要求本机明确账户。草稿可见范围固定为 `private`，不读取或修改既有草稿。
- 工具以设备、宿主固定 `request_id`、账户和规范化输入生成稳定 `draft_agent_…` 标识。同一请求重试复用原草稿；若用户已经编辑草稿导致载荷变化，重复请求返回 `request_id_conflict`，不覆盖用户修改。写入仍复用既有 `email_drafts`、私密 payload、本地预检与 `draft.prepared` 活动，不新增表或迁移，schema 保持 **38**。
- `src/application/privateEmailDraftAgentService.ts` 新增 `prepare_private_email_draft`。工具先解析严格输入并通过既有待处理投影核验设备，再调用草稿服务。结果只返回 `draft_created`、`local_draft`、安全提示、`/mobile/agent/page`、`dispatch_calls: 0` 和 `remote_effects: "none"`；收件人、主题、正文、账户和草稿标识不进入模型结果。
- `src/entries/personalAgentHost.ts`、`src/entries/gate03MobileHost.ts` 将工具加入当前 private run。现有 `GET /mobile/agent/page` 继续列出草稿安全标签和原修订路径，用户可从同一「问 Pi」选择页进入后续处理。

边界：工具只写本地草稿，不创建 `ActionPlan`、批准、挑战、派发意图、Delivery、通知或远端草稿，不调用邮件连接器，也不把草稿描述成已发送。模型不能指定账户或可见范围；本机 actor、未配对设备、冻结设备和畸形输入零写入。该能力不覆盖附件、线程回复、账户选择 UI、自然语言把草稿直接生成计划、真实邮箱、真实模型意图稳定性或手机真机体验。

验证：

- `test/application/privateEmailDraftAgentService.test.ts`：合成配对设备与唯一 fake 邮箱下创建一份 private 草稿；同一请求重试仍只有一份；收件人、主题、正文、账户和草稿标识不进入工具结果或安全日志；计划、批准、Delivery 和连接器调用不增加。没有账户、多个 active 账户、本机 actor、未配对设备、冻结设备和畸形地址均零写入。
- `test/integration/gate03MobilePi.test.ts`：真实 Pi SDK 1.5.2 + faux provider 从手机自然语言请求中自主选择 `prepare_private_email_draft`；工具返回固定安全状态，随后 `/mobile/agent/page` 显示新草稿的仅私密标签，cloud provider 调用 0 次。
- `npm run typecheck`、`npm run build` 和定向 2 文件、4 项回归通过；全量回归 225 文件、1989 项通过、1 项跳过（1990）。

未覆盖：真实邮箱账户选择、附件与回复范围、真实模型对“起草”和“发送”意图的区分稳定性、手机真机体验以及从自然语言草稿直接生成最终计划的交互；没有启动监听、连接真实平台或执行外部写。

<a id="private-agent-created-artifact-offline"></a>

### 10.130 private Pi 创建结果直达原请求（2026-11-21，L0）

背景：切片 15 已能让 private Pi 自主创建本地草稿，但工具结果为了不向模型暴露内部标识，只返回固定「问 Pi」入口；用户完成请求后还要回到选择页寻找刚创建的草稿。把对象 ID 交给模型既扩大泄漏面，也无法证明答复文字引用的对象确实是本次工具写入。

实现：

- `PrivateLaneToolContext` 增加宿主专用 `record_artifact` 回调。`prepare_private_email_draft` 只在草稿写入成功后登记 `{ kind: "email_draft", object_id, revision }`；该登记不进入工具返回值，模型不能提交对象标识。
- `MobileAgentRequestService` 为每次 run 构造固定请求归属的回调。登记时核对请求属于当前设备、对象仍为当前 revision，再写入独立结果表；同一请求同一对象的重复登记幂等。模型答复文字不参与关联推断。
- `mobile_agent_artifacts` 保存请求、对象种类、对象标识、revision、台账与时间，不保存收件人、主题、正文或账户。schema 由 **38** 升至 **39**，外键随原请求删除。
- 原请求 JSON 增加可选 `artifacts`。页面在答复下方显示「本次完成」，current 对象直接打开草稿预览，更新或删除分别显示明确状态；提交前用户选择的「相关项目」继续独立展示。
- 结果链接跨存储重开保留。另一台设备仍不能读取原请求或本次创建对象；对象其他入口仍沿用既有设备会话、草稿预览与行动批准边界。

验证：

- `test/application/privateEmailDraftAgentService.test.ts`：工具两次重试仍创建一份草稿，宿主回调两次得到同一对象与 revision；工具结果不包含收件人、主题、正文、账户或草稿标识。
- `test/application/mobileAgentRequestPersistence.test.ts`：同一请求登记结果后关闭并重开存储，仍解析为 current 草稿直达链接；普通请求、提交前链接与结果表不含标题或正文。
- `test/integration/gate03MobilePi.test.ts`：真实 Pi SDK 1.5.2 + faux provider 自主调用草稿工具后，原请求 JSON 和 HTML 出现「本次完成」直达卡片；cloud provider 调用 0 次。
- `test/infrastructure/migrationOrder.test.ts` 及既有旧版本夹具：v37–39 可从较早数据根补齐，表与索引完整。

边界：本切片当时只登记邮件草稿；后续切片已通过同一结构加入待整理 Inbox 项、事实候选、事务候选与邮件行动预览。该链接不是批准、计划或发送状态，不创建派发意图、通知或连接器调用，也不把模型文字或日志变成对象引用。

### 10.131 private Pi 创建的待整理事项直达原请求（2026-11-21，L0）

`MobileAgentArtifactRef` 与提交前选择的 `MobileAgentHandoffRef` 分开建模，新增 `inbox_item` 结果类型。`capture_private_inbox_item` 成功创建待整理项后，只在宿主回调中登记对象标识和 revision；工具返回仍只有安全状态、固定提示和 `/mobile/pending`。

原请求页读取时重新查询 Inbox 项：revision 未变时直接打开 `/mobile/inbox/{id}/page`，整理或确认推进 revision 后显示已更新，对象不存在时显示缺失。登记复用 v39 的 `mobile_agent_artifacts`，不新增表或迁移，不保存正文；同一请求同一对象的重复登记仍由主键幂等。

验证：

- `privateInboxAgentService.test.ts`：同一工具调用重试只创建一项，宿主两次收到相同对象和 revision；工具结果、安全日志不含正文或 Inbox 标识。
- `mobileAgentRequestPersistence.test.ts`：Inbox 结果跨存储重开可读为 current，整理推进 revision 后解析为 stale 并给出当前 revision。
- `gate03MobilePi.test.ts`：真实 Pi SDK 1.5.2 + faux provider 自主调用 Inbox 与草稿工具后，原请求 JSON 同时包含两类本次结果，HTML 可直接打开对应详情。

<a id="private-agent-fact-review-offline"></a>

### 10.132 private Pi 创建的事实候选可审阅（2026-11-21，L0）

`propose_private_fact` 成功写入候选后，通过宿主专用 `record_artifact` 登记 `fact`、对象标识和 revision；工具结果仍只返回固定状态、事实种类和操作提示，不把事实值、标识或来源标识交给模型。原请求页的「本次完成」用现有结果表直达 `/mobile/facts/{id}/page`，不新增迁移或正文副本。

手机事实页只允许当前有效配对设备读取。候选显示事实种类、值和允许用途；用户可确认记住或忽略。确认追加 `paired-device:<device_id>` 的 `user_confirmed`/`user_explicit` 来源并推进 revision；忽略保留私密值对象但推进状态和 revision。两种操作都要求原 revision，旧页面不能覆盖新状态。已忽略、停止使用或过期的事实即使通过旧链接直接打开也只显示状态说明，不重新显示原值；已停止使用的事实沿用墓碑和版本规则。

验证覆盖工具实际登记、跨重启读取、原请求链接从 current 变为 stale、设备确认来源、手机确认/忽略、旧 revision 拒绝、忽略后值仍保留，以及拒绝和停止使用后的页面不显示值。确认只改变本地记忆状态，忽略不创建任务，均不创建计划、批准、派发、通知或连接器调用。

<a id="private-agent-commitment-artifact-offline"></a>

### 10.133 private Pi 创建的事务候选直达原请求（2026-11-21，L0）

`propose_private_commitment` 成功写入候选后，通过宿主专用 `record_artifact` 登记 `commitment`、事务标识和 revision。工具输出仍只包含安全状态、事务种类与固定提示，不把标题、下一动作、项目、来源或内部标识交给模型。

原请求页读取结果时沿事务已有的 `linked_inbox_item_ids` 找到来源详情，直接打开 `/mobile/inbox/{id}/page`。该页已经提供候选标题、截止时间、下一动作与「确认此事务」；本切片复用同一状态机和手机设备确认入口，不另建事务页面。确认推进 revision 后，原请求中的「本次完成」显示事务候选已更新；来源详情或关联缺失时显示不可用。

验证覆盖工具重放仍登记同一事务、结果跨存储重开、原请求直达 Inbox 详情、当前 revision 与确认后 stale 状态，以及工具结果和日志不含标题、下一动作、项目、来源或事务标识。结果链接不是计划或批准，不执行外部动作。

<a id="private-email-action-preview-offline"></a>

### 10.134 private Pi 自然语言准备邮件发送预览（2026-11-21，L0）

背景：草稿工具解决了“先写一封邮件”，但用户明确说“准备好一封待我审阅的邮件”时，仍需在工作台另选草稿、重新生成最终预览。本切片让 Pi 在自然语言请求中一次准备草稿和待批准计划，同时保留手机上的独立批准与单独执行。

实现：

- `prepare_private_email_action` 复用草稿工具相同的严格收件人、主题和正文输入。宿主只接受当前连接器下唯一 active 邮箱，固定 private 可见范围；模型不能选择账户、事务、附件、计划参数或批准口令。
- `EmailDraftService.prepareProposedPlanForPairedDevice` 在写入草稿的同一事务中调用宿主注入的计划构造回调。`ActionService.prepareFromDraftInTransaction` 与既有 `prepareFromDraft` 共用同一私有构造器，计划始终从已验证草稿载荷、附件字节、账户主体和事务绑定生成，避免两套校验或构造逻辑分叉。
- 计划固定进入 `awaiting_approval`，当前期限为 **10 分钟**，`operation_id` 由设备、请求和规范化输入确定。同一请求重试复用同一草稿与计划；已编辑草稿导致内容变化时返回 `request_id_conflict`。
- 工具结果只返回 `approval_preview_created`、`awaiting_approval`、固定提示和 `/mobile/agent/page`，不含收件人、主题、正文、账户、草稿或计划标识，也不含批准 nonce。宿主仅在写入成功后通过 `record_artifact` 登记 `{ kind: "action_preview", ledger: "email_action", plan_id, revision }`，原请求页可直达计划预览。
- 计划批准后，原请求中的结果链接变为 stale；计划不存在时变为 missing。该链接只打开预览，不自动批准、派发或核对。
- 本切片不新增表或迁移，schema 保持 **39**；只复用草稿、行动、结果关联和既有活动事件。

边界：创建发送预览不等于批准或执行。手机仍需打开计划、独立批准最终版本，再另行触发一次派发；执行结果未知时只进入既有只读核对，不自动重发。本切片不装配真实邮箱、不发送邮件、不发通知、不调用连接器，也不把“已准备”表述成“已发送”。

验证：

- `test/application/privateEmailDraftAgentService.test.ts`：合成配对设备与唯一 fake 邮箱下只创建一份草稿和一个 `awaiting_approval` 计划；同一请求重试仍为一份，工具输出、日志和宿主登记不含载荷、计划标识、账户或 nonce；批准、Delivery 和连接器调用均不增加。
- `test/application/mobileAgentRequestPersistence.test.ts`：动作预览结果跨重启保留；计划批准或取消推进 revision 后显示 stale，计划删除后显示 missing；普通表与请求 JSON 不包含批准 nonce。
- `test/integration/gate03MobilePi.test.ts`：真实 Pi SDK 1.5.2 + faux provider 从手机自然语言请求中自主选择 `prepare_private_email_action`；原请求 JSON 和 HTML 直达计划预览，计划保持 `awaiting_approval`，cloud provider、批准、发送与核对调用均为 0。
- 定向回归同时覆盖既有 `prepareFromDraft`、手机计划批准与邮件发送流程；类型检查、构建、全量回归和 `git diff --check` 结果见本批交付记录。

未覆盖：真实本地模型对“起草”与“准备批准”的意图区分稳定性、真实邮箱账户选择、附件、真实手机和真实发送；这些仍留统一验收。

<a id="private-email-source-artifact-offline"></a>

### 10.135 Pi 搜索命中的本地邮件可回到原详情（2026-11-21，L0）

背景：R6 已把授权窗口内的邮件正文保存为私密 Inbox 来源，`search_private_workspace` 也能从当前数据中找到它们，但回答只含摘录。用户从自然语言答复回到原请求后，仍无法确认命中的是哪一封邮件或查看完整本地正文。

实现：

- `src/application/storedEmail.ts` 统一读取 R6 保存的纯文本邮件信封，提取主题、发件人、正文和附件元数据；旧的非邮件内容继续按原文显示。
- `src/application/searchService.ts` 对邮件来源以主题、发件人和正文执行同一有界搜索，并给内部结果附加对象与 revision 定位。模型可见结果只增加固定 `source_kind: "email"`，不含 Inbox 标识、revision、远端 message id 或完整信封。
- `search_private_workspace` 在搜索成功后通过宿主专用 `record_artifact` 登记实际命中的邮件来源。每次请求最多保留 10 个不同来源，模型不能提交或扩写关联。
- 原请求 JSON 的 `artifacts` 同时承载创建结果和只读来源。页面将邮件来源单独显示为「参考邮件」，链接直接打开 `/mobile/inbox/{id}/page`；邮件详情显示主题、发件人、纯文本正文与附件名称，不展示远端 message id。
- 结果跨存储重开保留。邮件整理或更新推进 revision 后显示「原邮件记录已更新」，删除、归档或忽略后显示「原邮件记录已不可用」，都不回退到旧内容。

边界：来源登记只提供本地原详情入口，不批准、派发、核对或修改邮件，不调用连接器，也不创建计划、通知或外部效果。它不把搜索结果变成用户确认的事实，不覆盖真实邮箱刷新、附件下载或远端打开邮件。数据库结构沿用 v39，`mobile_agent_artifacts` 新增的读取来源类型由新版严格读取器解释，不需要改表。

验证：

- `test/application/mobileAgentRequestPersistence.test.ts`：合成邮件来源跨存储重开保持 current；Inbox revision 推进后变为 stale 且不给旧链接；删除后变为 missing。
- `test/integration/personalAgentHost.test.ts`：真实 Pi SDK 1.5.2 + faux provider 从手机自然语言请求中自主调用 `search_private_workspace`，工具结果含邮件摘录但不含 Inbox 标识或远端 message id；原请求 HTML 显示「参考邮件」，重启后可打开本地主题、发件人与正文，cloud provider 调用 0 次。
- `test/integration/gate03MobilePi.test.ts`、`test/application/privateEmailDraftAgentService.test.ts`、`test/infrastructure/migrationOrder.test.ts` 与定向持久化回归共同验证既有 Pi 工具面、创建结果和 v39 迁移未回退。

未覆盖：真实本地模型对“查询已收集邮件”和“检查远端邮箱”的措辞区分稳定性、真实手机长列表体验与大规模邮件库搜索延迟；没有启动监听、连接真实邮箱或执行外部动作。

<a id="mobile-agent-result-action-clarity-offline"></a>

### 10.135 原请求结果卡与邮件批准阶段说明（2026-11-21，L0）

原请求的「本次完成」由纯链接列表改为宿主结果卡。每张卡显示对象种类、这次保存了什么，以及打开后的下一步；邮件行动预览固定写“最终内容已准备，尚未批准或执行”。对象 revision 变化或删除后，卡片分别显示“内容已更新”和“对象已删除”，保留原答复与历史语义，不自动跳到新对象。

邮件行动页增加「检查内容 → 批准版本 → 单独发送」三步状态。待批准时第二步为当前步骤，批准后第三步为当前步骤，标题明确写“内容已批准，尚未发送”，按钮写“发送这封邮件”。草稿失效时三步不再冒充可继续批准，页面只说明需要从最新草稿重新准备。360 CSS 像素以下操作区纵向排列，避免批准与发送按钮并排造成误触。

本切片只改页面结构、文案和样式；批准令牌、计划 revision、派发意图、unknown 核对与连接器调用不变，无 schema 或迁移。验证使用生产页面渲染与合成请求/计划，覆盖本次结果卡的“尚未执行”文案、批准前后步骤状态、窄屏纵向布局和减少动态效果规则；真实华为手机复验仍并入升级阶段 1 的统一验收。

<a id="mobile-home-visual-system-offline"></a>

### 10.136 首页信息层级与共享视觉令牌（2026-11-21，L0）

首页从多个同形卡片改为一条清楚的行动路径：先显示任务概览，再用深莓色「问 Pi」区域承接自然语言入口，之后依次显示最近提问、整理来源、待决定、待核对和处理中。每个分组只包一层边界，行内仍只显示动作、状态和有效期；没有待办时给出明确的空状态，而不是只留下一句技术性说明。页面标题改为“今天，先处理重要的。”，帮助用户在打开工作台后先认出当前任务。

### 10.136a private Pi 自然语言每日/每周回顾（2026-11-21，L0）

背景：手机已经有每日/每周回顾页，但用户仍需自己找到入口、选择周期和来源。自然语言主路径应允许用户直接问“今天做了什么”“这周哪些事需要关注”，由 private Pi 判断是否需要读取回顾。

实现：

- 新增 `get_private_review`，输入仅含 `daily|weekly`、可选来源和可选每来源上限。当前配对设备、尾随时窗、`context_use` 用途与私密出口均由宿主固定；模型与客户端不能指定起止时间或扩权。
- 工具复用 `ReviewService.getDeviceReview` 与既有 `buildLocalReview`，不另造摘要器。返回事务标题、收集箱首行、动作执行态与核验态、账户状态和事实元数据，并对每来源独立截断。
- 工具结果移除内部对象标识、revision、generation、账户主体、来源标识、事实值、载荷、safe_ref 与远端标识；`open_path` 只指向同一周期/来源/用途的手机只读回顾页。
- 回顾层补 tombstone 的事实过滤：已被抑制的事实不进入条目，只保留排除计数；收集箱继续沿用既有 tombstone 过滤，旧内容不会经自然语言入口重新可见。
- `gate03MobileHost` 与常驻宿主都装配同一工具；不新增表、迁移、批准、计划、通知或连接器调用，schema 保持 **39**。

验证：

- `test/application/privateReviewAgentService.test.ts`：每日/每周窗口、来源过滤、有界截断、标识和事实值隐藏、tombstone/停止使用排除、设备未配对/冻结拒绝。
- `test/application/localReview.test.ts`：tombstone 事实不展示但计入排除数。
- `test/integration/gate03MobilePi.test.ts`：真实 Pi SDK 1.5.2 + faux provider 从手机自然语言请求中自主选择 `get_private_review`；cloud provider、连接器和外部效果为 0。
- 定向 9 文件 48 项通过；全量 227 文件 2003 项通过、1 项跳过；`npm run typecheck`、`npm run build` 与 `git diff --check` 通过。

未覆盖：真实本地模型对“今天发生了什么”和“任意历史查询”的意图边界、OS 定时唤醒、真实通知投递与华为真机体验；没有启动监听、连接真实账户或执行外部动作。

共享样式定义暖灰纸面、近白阅读面、深色正文、莓紫操作色和各自独立的状态色。输入与次级按钮使用 9 像素圆角，阅读面和分组使用 14 像素圆角；主操作至少 48 CSS 像素高。首页只在首次进入时让标题、主入口和分组做一次 280 毫秒的轻微上移淡入，按压反馈 170 毫秒；减少动态效果时全部取消。提高对比度时加深边界与次要文字，360 CSS 像素以下缩短横向留白并让操作纵向排列。

本切片不改变工具选择、请求状态、批准、派发、核对、数据或网络出口，无 schema 或迁移。验证覆盖生产首页、自然语言请求和 GATE-03 合成页面；真实华为手机的字体、触控与系统动效偏好仍并入统一真机验收。


<a id="mobile-agent-compose-offline"></a>

### 10.137 简化「问 Pi」输入和结果阅读（2026-11-21，L0）

输入页把可换行的输入框和发送按钮放在同一块区域。已有项目可关联时，用户可以展开选择。请求反馈靠近对应按钮。结果页先给出答复和结果卡，原文可展开回读。请求失败时可以在原页修改并发起新请求。改动只涉及页面和样式，回退本批提交即可恢复原页面，无数据迁移。

- `npm run typecheck`、`npm run build` 通过。
- `node ./node_modules/vitest/vitest.mjs run --no-cache test/application/mobileAgentRequestHttp.test.ts test/application/mobileAgentRequestPersistence.test.ts test/integration/gate03MobilePi.test.ts test/application/mobileHttpHandler.test.ts` 覆盖同一请求重投、可选关联、答复与结果顺序，4 文件、54 项通过。
- 浏览器直接载入生产渲染函数生成的合成 HTML。输入、处理中、完成、失败在 320、390、768 CSS 像素与两档字号下共 24 组无横向溢出。检查了键盘展开、焦点和按钮触控尺寸。华为系统键盘和实际触控留到统一真机验收。

<a id="private-feishu-reply-agent-offline"></a>

### 10.138 private Pi 自然语言准备飞书群消息回复（2026-11-21，L0）

背景：飞书群消息已经能被 Pi 自主搜索，但用户要求回复一条消息时，模型没有安全的预览入口。若让模型直接调用回复连接器，会把“准备内容”和“批准、发送”混在一起；若要求用户先手填群和消息标识，又违背自然语言主路径。

实现：

- 群消息搜索命中增加与原消息详情共用的 `content_digest`。新增 private 工具 `prepare_private_feishu_reply`，只接受会话、原消息、发送时间、内容摘要、搜索范围和最终正文。
- 宿主用同一 reader 重新读取原消息，核对飞书主体、群聊类型、来源账户、时间窗、精确发送时间和内容摘要；通过后才复用既有 `MessageSendService.prepareVerifiedReply` 创建 `message.reply` 计划。
- 计划固定为 `awaiting_approval`，有效 10 分钟。模型不能声明账户、平台、期限、批准或连接器；工具不批准、不派发、不发通知，也不调用飞书写接口。
- 工具结果只含固定状态和安全提示，不含正文、账户、会话、原消息或计划标识。宿主通过 `record_artifact` 登记实际计划，原请求页的「本次完成」直达 `/mobile/message/plans/{plan_id}/page`；计划 revision 变化后显示已更新，删除后显示不可用。
- schema 保持 **39**，无新表或迁移。

验证：

- `test/application/privateConversationReplyAgentService.test.ts`：搜索命中后可创建一个回复计划，正文与原消息摘要正确绑定；工具重放不新增计划，来源内容变化返回冲突，连接器回复、发送、查询和通知调用均为 0。
- `test/application/conversationSearch.test.ts`、`test/application/mobileConversationHttp.test.ts`：搜索结果摘要、手机消息详情与既有回复入口未回退。
- `test/integration/personalAgentHost.test.ts`：真实 Pi SDK 1.5.2 + faux provider 自主选择“搜索群消息 → 准备回复预览”，原请求结果跨宿主重启仍可直达计划页；cloud provider 和飞书写请求为 0。
- 定向 5 文件、20 项通过；`npm run typecheck`、`npm run build`、`git diff --check` 通过；全量 228 文件、2005 项通过、1 项跳过。

未覆盖：真实飞书账户主体、群权限与回复接口、真实 Pi 模型对“回复”和“只分析”的意图稳定性、手机真机批准体验；这些留统一验收，没有启动监听或产生外部写。

<a id="private-feishu-document-search-offline"></a>

### 10.139 private Pi 自然语言搜索飞书云文档（2026-11-21，L0）

背景：private Pi 已能读取用户贴出的单篇 Docx，但用户仍要先自己去飞书找到并复制链接。产品主路径要求用户只描述要找的内容，由 Pi 判断是否搜索文档、读取命中、继续搜索或澄清。

实现：

- `CloudDocumentReader` 增加有界 `searchDocuments({ query, limit })`。`FakeCloudDocumentReader` 只在内存合成标题和正文中匹配，`FeishuReadConnector` 使用官方固定查询 `POST /open-apis/suite/docs-api/search/object`。
- 搜索请求体固定为 `search_key`、1–20 的 `count`、`offset=0`、空 `owner_ids` 和 `chat_ids`，以及六类官方文档类型；适配器不提供任意路径、任意 POST、所有者过滤或账户参数。
- 每次搜索先调用 `authen/v1/user_info` 核验绑定的 `open_id`。响应只保留 `docs_token`、`docs_type` 和截断到 256 字符的标题；`owner_id` 与其他响应字段不进入 listing 或工具结果。
- private 工具 `search_feishu_documents` 只接受 1–200 字符查询和最多 20 条结果。`read_feishu_document` 新增 `document_id` 输入，可读取搜索结果中的 `doc`；用户直接贴 `/docx/` 链接的旧路径保持不变。
- 搜索与读取都要求当前配对设备。结果只进入当前 private run，不写 Inbox、计划、批准、台账、通知或请求结果；没有 schema 或迁移变化，schema 保持 **39**。

验证：

- `test/adapters/feishuReadConnector.test.ts`：固定 POST 路径与请求体、主体核验、搜索结果最小化、按搜索标识读取 Docx，以及 redirect/错误映射未回退。
- `test/application/cloudDocumentAgent.test.ts`：Pi 工具先搜索再读取，结果不含所有者标识，读取与搜索均不创建 Inbox。
- `test/integration/gate03MobilePi.test.ts`：真实 Pi SDK 1.5.2 + faux provider 从自然语言“找一下 GATE-03 项目资料”自主选择搜索和读取，private provider 调用 2 次、cloud provider 0 次。
- 相关定向回归 7 个文件、24 项通过；`npm run typecheck`、`npm run build`、`git diff --check` 通过。
- 全量 228 个测试文件、2007 项通过、1 项跳过。

未覆盖：真实飞书搜索接口响应、租户权限、搜索索引延迟、撤销和真实模型意图稳定性；这些留 GATE-04 统一验收，没有连接真实飞书或启动监听。

<a id="private-feishu-message-agent-offline"></a>

### 10.140 private Pi 自然语言准备飞书群消息发送（2026-11-21，L0）

背景：Pi 已能发现群聊、搜索消息和准备回复，但用户要求“向项目群发送……”时仍没有自然语言入口。让模型直接发送会绕过手机最终预览与单独批准；要求用户先填群 ID 又违背自然语言主路径。

实现：

- 新增 private 工具 `prepare_private_feishu_message`。模型先用 `list_feishu_groups` 或 `search_feishu_group_messages` 找到目标群，再提交 `conversation_id` 与最终 `body`；工具不接受账户、平台、可见范围、期限或批准。
- `ConversationReadService.prepareMessage` 重新列出当前飞书主体可见的群聊，目标必须是 `group`。群列表快照生成不透明 `conversation_version`，再通过 `MessageSendService.prepareVerifiedMessage` 创建固定 10 分钟有效的 `message.send` 计划。
- 工具结果只含固定安全状态，不含正文、群标识或计划标识。宿主登记 `action_preview + message_send`，原请求页的「本次完成」直达既有消息最终预览；手机仍须独立批准，并另发一次执行请求。
- `FeishuMessageConnector.send` 使用固定 `POST /open-apis/im/v1/messages?receive_id_type=chat_id`，发送前与回读前核验 token 主体，响应群必须与计划一致，随后用消息详情 GET 核对正文摘要。普通发送只由 `options.feishu.message_send=true` 开放，读取与回复开关不会隐式授权。
- 计划、批准、单次派发、未知结果只读核对和低敏通知复用既有 `message_send`，没有新增任务链路。schema 保持 **39**，无新表或迁移。

验证：

- `test/application/privateFeishuMessageAgentService.test.ts`：可见群创建一条待批准计划，正文和快照版本绑定；直接会话、不可见群和模型自报账户均拒绝，计划、发送、回复、查询和通知为 0；未装配发送能力时工具为空。
- `test/adapters/feishuMessageConnector.test.ts`：普通发送先核验主体，只向批准群发送一次；主体不符与超长正文在写请求前拒绝。
- `test/integration/feishuMessageSend.test.ts`：完整计划、批准、单次派发与回读得到 `verified`；重复派发不再调用连接器，日志不含正文、群或远端消息标识。
- `test/integration/feishuMessageSendAgent.test.ts`：真实 Pi SDK 1.5.2 + faux provider 自主选择“列群 → 准备消息预览”，原请求结果直达手机计划页；准备阶段飞书写请求为 0，cloud provider 与真实外部效果为 0。
- 相关定向回归 8 个文件、21 项通过；`npm run typecheck`、`npm run build`、`git diff --check` 通过。全量 231 个测试文件、2014 项通过、1 项跳过。

未覆盖：真实飞书写接口、用户对群的发送权限、平台限频、真实模型意图稳定性与华为手机批准体验；这些留 GATE-09 统一验收，本切片没有连接真实飞书、启动监听或发送外部消息。

<a id="mobile-agent-streaming-offline"></a>

### 10.141 「问 Pi」实时答复流（2026-11-21，L0）

背景：手机原请求页此前只在消息结束后读取权威答复，用户等待期间必须反复刷新，现有 `LaneRuntimeEvent.delta` 也没有用于手机。直接把增量写入数据库会扩大私密正文的持久面，另建通知或任务链又会让一次请求产生第二套运行状态。

实现：

- `MobileAgentRequestAccess` 新增只读 `subscribe`，只接受当前设备拥有且原文已经持久受理的请求；订阅不会创建 Pi run。
- Pi 开始新一条 assistant 消息时发出 `message_started`，服务端清空当前临时文本并向订阅者发送空 `snapshot`，避免工具调用前后的两段输出被拼接。`MobileAgentRequestService` 把随后同一 private run 的 `onDelta` 写入当前进程内存，按请求维护递增 `sequence` 与最近 64 KiB。晚连接或重连先收到 `snapshot` 替换临时文本，随后收到 `delta`；运行结束后写入持久答复并以 `done` 返回权威视图。
- 新增 `GET /mobile/agent/{request_id}/events` 同源 SSE。开始流前复用有效设备会话、冻结/撤销/换钥检查与请求归属；GET 不需要 CSRF。客户端取消、页面离开或网络断开只取消订阅，不中止 Pi。
- 原请求页用 `EventSource` 显示临时答复。`done` 到达后用持久 `response` 替换；普通完成且无结果卡时留在原页，有「本次完成」、相关项目或失败重试内容时自动载入完整页面，避免手工刷新。
- 增量文本不写普通表、私有对象、日志、通知或安全事件；没有新表、迁移或 schema 变化，schema 保持 **39**。

验证：

- `test/application/mobileAgentRequestHttp.test.ts`：合成页面验证晚连接快照、增量追加、终态替换与无意义刷新；SSE 验证序号、持久答复、结束后重连直接读取 `done`，同一请求仍只有 1 次 private run；另一设备订阅返回 `actor_mismatch`。
- `test/application/mobileAgentRequestPersistence.test.ts`、`test/integration/gate03MobilePi.test.ts`：既有持久恢复、Pi 工具选择与原请求页面未回退。
- 定向 3 个文件、22 项通过；`npm run typecheck`、`npm run build` 通过；全量 231 个文件、2016 项通过、1 项跳过。

未覆盖：真实 Huawei EventSource 重连、代理缓冲与长连接、真实本地模型增量时序和断网恢复；这些留 GATE-03 合并真机验收。没有启动监听、连接真实账户或产生外部动作。

补验手机退到后台、断网及回到原请求。浏览器只关闭实时订阅，返回前台且原请求未完成时重新连接。首个快照刷新尚未排版的最新 Markdown。

| 规则 | 验证 | 结果 |
| --- | --- | --- |
| 同一请求只恢复一条订阅 | 合成浏览器交错发送可见性、网络和缓存返回事件 | 旧事件不能覆盖答复；完成后保持原结果，本轮恢复只读事件流 |
| 首个快照显示当时已产生的答复 | 两段增量在同一排版节奏内到达，第二段后立即重订阅 | 首个快照文本和 HTML 都包含第二段 |

`npm run typecheck` 与 `node ./node_modules/vitest/vitest.mjs run --no-cache test/application/mobileAgentRequestHttp.test.ts test/application/mobileAgentWatchdogScript.test.ts test/application/mobileAgentStreamFollowScript.test.ts test/integration/gate03MobilePi.test.ts` 通过，定向共 62 项。无接口或数据迁移，华为浏览器留 GATE-03。

<a id="mobile-agent-continuation-offline"></a>

### 10.142 从已完成的「问 Pi」请求继续追问（2026-11-21，L0）

背景：实时答复完成后，用户若想补充目标或继续追问，只能重新进入输入页并重复上一轮上下文。直接把旧请求重新置为运行中会破坏一个请求对应一次运行的状态；把内部对象或请求标识交给模型则会扩大泄漏面，也不能保证后续工具仍围绕用户真正看到的内容工作。

实现：

- `POST /mobile/agent` 新增可选 `parent_request_id`。新请求只接受同一设备拥有且已经 `settled` 的父请求；父请求处理中、失败或属于另一设备时零写入。已完成请求页提供「接着问 Pi」，`GET /mobile/agent/{request_id}/continue` 生成新的请求标识和独立输入页。
- 续问仍是新的 `mobile_agent_requests` 记录、新的 private run 和原来的宿主工具面。执行前，宿主沿父链读取最多 8 轮、最多 32,000 字符的用户原文与权威答复，作为明确分隔的 `<previous-private-conversation>` 放在当前输入之前；内部请求标识、handoff、artifact 与工具结果不进入前文。
- schema 由 **39** 升至 **40**，请求表新增可空 `parent_request_id`。父关联跨重启保留；同一子请求并发重投仍只打开一个 private session，改父、改文或改对象均返回 `request_id_conflict`。
- 续问不复制前文到普通表，也不新增批准、派发、通知或连接器调用。父请求与子请求各自保留原文、权威答复、状态和结果卡；页面只提供原设备可读的「上一轮」链接。

验证：

- `test/application/mobileAgentRequestHttp.test.ts`：从手机页面打开续问页，提交带父标识的新请求；页面显示「查看上一轮对话」，JSON 保留父关联，private 输入含上一轮原文与答复但不含两个请求标识，重复提交仍只有 2 次 private session。
- `test/application/mobileAgentRequestPersistence.test.ts`：父请求跨运行重开后可继续；孙请求读取两级前文；另一设备不能挂接父请求；处理中请求不能提前续问。普通表仍不含原文或答复 canary。
- `test/infrastructure/migrationOrder.test.ts`：全新库执行到 v40，较早手机请求数据根重放后仍含 `parent_request_id`。
- 相关 9 个测试文件 75 项定向回归通过；全量 231 个测试文件、2019 项通过、1 项跳过，typecheck/build 与 `git diff --check` 通过。

未覆盖：真实本地模型对续问上下文的稳定理解和华为手机长对话体验；留 GATE-03 合并验收。没有启动监听、连接真实账户或产生外部动作。

<a id="private-feishu-group-context-offline"></a>

### 10.143 private Pi 读取单个飞书群的有界上下文（2026-11-21，L0）

背景：已有的群列表与关键词搜索适合“找某句话”，但用户也会问“这个群最近在聊什么”。只靠关键词工具，模型无法完成没有指定词语的上下文总结，也不能在命中后读取同一群的其他相关消息。

实现：

- `ConversationSearchService` 新增 private 工具 `read_feishu_group_messages`。模型先从 `list_feishu_groups` 或 `search_feishu_group_messages` 取得当前主体可见的群标识，再通过一次工具调用读取单群文本；单聊和未出现在当前列表中的群均拒绝。Pi 可按问题选择 `limit`、`max_pages` 与 `max_result_bytes`，宿主仍固定硬上限；随后自动跟随传输分页并合并为一次结果，达到任一上限才标记 `truncated`。
- 读取默认最近 7 天、100 条、4 页和 120 KiB；显式时间窗最多 31 天，宿主硬上限为 200 条、4 页和 120 KiB，单条最多 8 KiB。页数、消息数或字节预算裁剪结果时工具标记 `truncated: true`，模型必须说明结果不完整。
- 工具只调用既有 `ConversationReader` 的列表与单群读取，不扫描所有群、不开放任意 URL，不写 Inbox、计划、批准、通知或台账，也不提供发送、回复、附件或外部写能力。schema 保持 **40**，无新表或迁移。

验证：

- `test/application/conversationSearch.test.ts`：群发现、关键词搜索和上下文读取同时暴露；55 条消息在两个模型选定页内自动合并，限制为 1 页时返回前 50 条并标记部分结果；单聊标识被拒绝，主体撤销后不返回聊天内容。
- `test/adapters/piSessions.test.ts`：真实 Pi SDK 1.5.2 的 private session 诊断只注册宿主提供的三个群聊工具，Pi Extension 自动发现仍关闭。
- `test/integration/gate03MobilePi.test.ts`：真实 Pi SDK 1.5.2 + faux provider 从手机自然语言请求中自主调用 `read_feishu_group_messages`，读取结果进入最终答复；cloud provider 和飞书写调用均为 0。
- 相关 4 个测试文件 16 项定向回归通过；全量 231 个测试文件、2021 项通过、1 项跳过，typecheck/build 与 `git diff --check` 通过。

未覆盖：真实飞书群分页顺序、权限撤销与繁忙群的一页信息量；留 GATE-04 统一验收。没有启动监听、连接真实账户或产生外部动作。

<a id="private-feishu-group-resources-offline"></a>

### 10.143a 飞书群聊图片和文件按需读取（2026-11-24，L0）

背景：群聊文本已经能作为 Pi 的只读上下文，但用户问“群里的截图/附件是什么”或需要核对原图、原文件时，结果仍无法落到原消息。若把所有附件自动下载并塞入模型上下文，会增加无关数据、模型出口和持久化面。

实现：

- 会话消息新增有界 `resources` 投影，只含本次序号、`image|file`、名称和可选 MIME。图片正文显示为 `[图片]`，文件显示为文件名；资源身份进入消息摘要，字节不进入 Pi 工具结果或普通数据库。
- 飞书适配器解析 `image` 与 `file` 消息，并在用户打开原请求群消息时重新读取精确消息、核对会话、时间和摘要，再用固定官方资源路径和 `type=image|file` 读取原件。用户 token 负责主体和消息核验，资源字节使用组合根显式注入的应用 token；未装配应用 token 时仍可看元数据，但不下载。
- 手机新增原请求资源路由。响应沿用当前配对设备、原请求归属、禁止缓存、`nosniff`、MIME 与安全的 inline/attachment 规则；消息变化后旧资源链接返回冲突。文件流直接转发，不写入模型上下文或数据库。

验证：

- `test/adapters/feishuReadConnector.test.ts`：图片先读取元数据，再从固定资源接口取得 PNG 响应头中的 MIME 与字节；用户 token 和资源 token 分别使用。
- `test/application/mobileConversationHttp.test.ts`：合成图片资源可按精确快照读取；消息正文变化后旧快照冲突，不返回旧字节。
- `test/integration/gate03MobilePi.test.ts`：手机真实 Pi SDK + faux provider 请求打开群消息来源，页面显示文件入口，资源路由返回合成原件。
- `test/application/conversationSearch.test.ts`：Pi 工具结果保留资源元数据但不获得字节，群聊搜索与上下文预算保持。
- 4 个文件 33 项定向回归与 `typecheck` 通过；无表或迁移。真实租户资源权限、飞书限频和华为浏览器留 GATE-04。

<a id="agent-read-budgets-offline"></a>

### 10.144 Pi 自主选择数据读取深度与返回预算（2026-11-21，L0）

背景：群聊、云文档和工作台工具已经让 Pi 按自然语言选择能力，但部分工具仍固定只读一页或固定返回条数。模型知道用户是在问“最近发生了什么”还是“找很早以前的一条记录”，却无法据此调整读取深度；让用户先填页数、字节数或栏目数量又会破坏自然语言交互。

实现：

- `search_feishu_group_messages` 新增 `max_groups`、`max_pages_per_group` 与 `max_result_bytes`。默认仍为最近 7 天、20 个群、每群 1 页、20 条命中和 120 KiB；Pi 可按问题最多选择 20 个群、每群 4 页和 120 KiB。宿主在每个群内自动跟随传输游标，结果回显扫描群数、扫描消息数、读取页数和实际预算。
- `read_feishu_document` 新增 `max_content_bytes`。默认 96 KiB，Pi 可在 8–96 KiB 内降低正文预算；工具继续在 UTF-8 字符边界裁剪并回显预算与 `truncated`。
- `get_my_workbench` 新增 `items_per_section`。默认每段 8 项，Pi 可在 1–32 项内选择；已有逐段裁剪标记保留，并回显实际段内上限。
- 账户、当前主体、可见群或文档范围、最多 31 天的时间窗、平台总页数与字节硬上限仍由宿主固定。工具不新增搜索任意地址、内部标识、审批、派发、通知或连接器写能力。schema 保持 **40**，无新表或迁移。

验证：

- `test/application/conversationSearch.test.ts`：55 条命中由两个模型选定页自动合并，群数与页数选择反映在实际读取；8 KiB 结果预算裁剪 JSON 并标记部分结果。
- `test/application/cloudDocumentAgent.test.ts`：合成长文按 8 KiB 预算在 UTF-8 边界裁剪，回显实际预算和 `truncated`。
- `test/application/localWorkbenchAgentService.test.ts`：默认保持每段 8 项，Pi 可选择每段 4 项且仍不暴露内部标识。
- `test/integration/gate03MobilePi.test.ts`：真实 Pi SDK 1.5.2 + faux provider 的工具选择与手机原请求闭环未回退。
- 相关 4 个测试文件 16 项定向回归通过；全量 231 个测试文件、2023 项通过、1 项跳过，typecheck/build 与 `git diff --check` 通过。

未覆盖：真实飞书深层分页的响应时序、真实文档大小分布与真实模型对预算参数的取舍；留 GATE-04/GATE-09 统一验收。没有启动监听、连接真实账户或产生外部动作。

<a id="remaining-agent-search-budgets-offline"></a>

### 10.145 其余搜索工具按任务选择返回深度（2026-11-21，L0）

背景：上一批已经让群聊搜索、文档正文和工作台快照按问题选择读取预算，但文档搜索仍固定只看第一页，私人工作区搜索仍固定最多 10 条和 400 字摘录。模型知道用户是在做宽泛盘点还是精确回看时，却无法把判断传给工具。

实现：

- `search_feishu_documents.limit` 现在是总结果预算，默认 10、上限 80。飞书适配器按每页最多 20 项自动发送同一种固定只读查询，使用 `offset` 推进，并按 `document_id` 跨页去重；达到预算时再以响应 `has_more` 决定是否标记部分结果。结果回显 `limits.results`。
- `search_private_workspace` 的结果上限从 10 提高到 50，并新增 `excerpt_chars`。默认仍为 10 条、400 字，Pi 可在 1–50 条与 120–800 字之间选择；搜索直接在当前私密对象上执行，不为加深结果而改变索引或缓存。
- 账户主体、可见文档、本地对象收录规则、最多 80 项和 800 字摘录仍由宿主固定。工具不新增所有者标识、内部对象标识、任意远端地址、审批、派发、通知或连接器写能力。schema 保持 **40**，无新表或迁移。

验证：

- `test/adapters/feishuReadConnector.test.ts`：25 项结果由 `count=20, offset=0` 与 `count=5, offset=20` 两页组成，验证固定只读请求体、跨页合并与预算回显。
- `test/application/cloudDocumentAgent.test.ts`：Pi 选择 25 条结果时工具返回 25 条完整标题，搜索结果仍不进入 Inbox。
- `test/application/localWorkbenchAgentService.test.ts`：默认预算保持 10 条/400 字，模型选择 1 条/120 字后长命中摘录按新预算缩短，内部标识、墓碑与已失效事实仍不返回。
- `test/integration/gate03MobilePi.test.ts` 与 `test/integration/personalAgentHost.test.ts`：真实 Pi SDK 1.5.2 + faux provider 的手机工具面与原请求闭环未回退。
- 相关 5 个测试文件 19 项定向回归通过；全量 231 个测试文件、2025 项通过、1 项跳过，typecheck/build 与 `git diff --check` 通过。

未覆盖：真实飞书文档搜索的跨页顺序、偏移语义与权限撤销；留 GATE-04 统一验收。没有启动监听、连接真实账户或产生外部动作。

<a id="mobile-agent-tool-progress-offline"></a>

### 10.146 手机实时显示受控工具阶段（2026-11-21，L0）

背景：手机原请求页已经能流式显示答复，但群聊搜索、文档读取或工作台查询耗时时，页面只显示“Pi 正在工作”，用户无法判断请求是在读取资料还是已经卡住。直接转发 Pi 工具事件会把参数、中间结果、结果正文和调用标识带出 private run；另建任务状态或持久日志又会扩大私密正文和运行元数据的面。

实现：

- Pi 适配器消费 `tool_execution_start` 与 `tool_execution_end`，只把已知宿主工具名映射为 `conversation`、`documents`、`workbench`、`review`、`drafting`、`workspace` 或 `other`。`tool_execution_update`、工具参数、局部结果、最终结果和错误正文全部丢弃。
- lane 事件只携带受控阶段与仅在本机内存用于配对开始/结束的调用标识；应用层不记录、不写数据库、不通知。手机流不暴露调用标识，快照只增加可选的 `activity`。
- `MobileAgentRequestService` 按请求维护仍在运行的工具；开始、结束、未知结束和重复开始分别更新或忽略。每次变化发送带递增序号的内存快照，晚连接和断线重连立即取得当前阶段；并行工具按开始顺序回到最近仍在运行的阶段，全部结束后显示“正在整理答复”。
- 原请求页参考 Pi 交互模式根据事件更新同一视图。查阅、整理与重连使用同一状态行。最终 `done` 以权威答复替换临时文本，并在原处提供「接着问 Pi」。本批没有新表或迁移，schema 保持 **40**。

验证：

- `test/adapters/piEvents.test.ts`：群聊工具开始/结束映射到固定阶段，参数、增量结果和最终结果 canary 不进入 lane 事件；未知工具只得到 `other`。
- `test/application/mobileAgentRequestHttp.test.ts`：晚连接和断线后重连取得当前阶段。并行工具结束后回到仍在执行的阶段，重复事件不推进序号，两次连接只使用一个 private run。浏览器在工具结束后显示「正在整理答复」，完成后重连可接收序号为 0 的权威答复。
- `test/application/conversation.test.ts` 与 `test/integration/gate03MobilePi.test.ts`：真实 Pi SDK 1.5.2 搭配 faux provider，手机流实际收到群聊、文档、工作区阶段和最终答复，原始工具调用标识、工具名和合成源消息标识均未出现在流中。云 provider 调用为 0。
- 加入状态流后，Node.js 24.13.1 下 `npm test -- --no-cache` 通过 231 个文件，2028 项通过、1 项跳过。合并网页交互后在同一版本执行以下 6 个文件，81 项通过。类型检查、构建和差异格式检查通过。

```powershell
node .\node_modules\vitest\vitest.mjs run --no-cache test/adapters/piEvents.test.ts test/application/conversation.test.ts test/application/mobileAgentRequestHttp.test.ts test/application/mobileAgentRequestPersistence.test.ts test/integration/gate03MobilePi.test.ts test/application/mobileHttpHandler.test.ts
npm run typecheck
npm run build
git diff --check
```

未覆盖：真实华为浏览器的重连、代理缓冲和真实本地模型的长工具调用时序，留 GATE-03 合并验收。没有启动监听、连接真实账户、读取真实资料或产生外部动作。回退只涉及本批的事件、页面和样式，无数据迁移。

<a id="mobile-agent-document-sources-offline"></a>

### 10.147 手机上查看问答的原文入口（2026-11-21，L0）

Pi 完成一次文档读取后，宿主可在原请求下方展示「查阅的文档」。只登记实际成功读取的文档，搜索命中、用户输入和模型答复文字都不会创建入口。每个已完成请求最多记录 8 个不同地址，私密对象只保存标题和规范化的原文地址。更早的 v40 请求没有来源字段，升级后照常读取。群聊连接器目前只返回可用的群与消息依据，不构造群聊跳转链接。

| 规则 | 验证 | 结果 |
|---|---|---|
| 显示实际读取的来源 | 真实 Pi SDK 搭配合成模型和飞书读取器 | 手机事件结束后可打开「查阅的文档」原文链接 |
| 同一来源去重，并按请求归属保留 | 两次登记同一地址，关闭并重开临时库 | 只保留一条。原设备可读，其他设备被拒 |
| 标题和地址只进私密对象 | 查看请求表和普通日志，核对工具进度与首页摘要 | 请求表没有标题或地址，首页摘要及工具进度保持仅有既定的状态字段 |

Node.js 24.13.1 下 10 个文件、83 项通过，包含旧版 SQLite 迁移、请求页面与真实 Pi SDK 的合成数据回归。

```powershell
node .\node_modules\vitest\vitest.mjs run --no-cache test/application/cloudDocumentAgent.test.ts test/integration/gate03MobilePi.test.ts test/application/mobileAgentRequestHttp.test.ts test/application/mobileAgentRequestPersistence.test.ts test/infrastructure/migrationOrder.test.ts test/application/feishuInbound.test.ts test/application/observationIngest.test.ts test/application/webAuthnDevice.test.ts test/application/webAuthnLogin.test.ts test/application/legacySocialSchema.test.ts
npm run typecheck
npm run build
git diff --check
```

未接真实飞书账号或启动监听。真机跳转和当前飞书权限仍待 GATE-03 与 GATE-04 合并验收。若需回退到 v40 程序，应使用升级前的库副本。

### 10.148 手机宿主的模型定义预检（2026-11-21，L0）

宿主通过 `personal-agent:check-models` 复用 Pi SDK 的模型目录与错误报告。预检使用空凭据存储，实际启动沿用既有显式凭据与模型配置。在打开私密库之前，宿主确认两个模型可解析，并校验同机部署的私密模型目标地址为回环地址。检查只报告配置类型和原因代码。

| 规则 | 合成验证 | 结果 |
|---|---|---|
| 复用 Pi 解析模型 | 使用锁定 SDK 加载两份合成模型配置 | 有效定义可解析，错误模型名与格式错误分开报告 |
| 预检无需凭据和服务 | 使用空凭据存储及网络替身 | 零模型请求，未建凭据文件和数据目录 |
| 私密模型静态配置限制在本机 | 把私密定义指向保留测试域名，分别走预检和启动入口 | 两条路径均在打开库之前拒绝 |

Node.js 24.13.1 下 4 个文件、7 项通过，覆盖现有宿主接线、合成飞书与 SMTP。没有依赖或数据库迁移。实际凭据、推理、进程边界与网络出口仍待 D1。

```powershell
node .\node_modules\vitest\vitest.mjs run --no-cache test/integration/personalAgentModelPreflight.test.ts test/integration/personalAgentHost.test.ts test/integration/feishuMessageSendAgent.test.ts test/integration/gate07MobileSmtp.test.ts
npm run typecheck
npm run build
git diff --check
```

<a id="mobile-request-label-offline"></a>

### 10.149 手机提问记录更易辨认且首页保持有界（2026-11-21，L0）

首页此前把每条自然语言请求都显示为「Pi 请求」，用户只能逐条打开才能找到原问题，而且全部历史会不断拉长首页。现在 `MobileAgentRequestSummary` 增加 `label`，由宿主把当前配对设备的用户原文合并连续空白后按 Unicode 字符截取为最多 64 个；超长内容用省略号收束且不会拆开代理对。首页只列最近 5 条，追问带「追问」标识，更多记录链接到 `/mobile/agent/history/page`；`GET /mobile/agent/history` 提供同一设备可见的完整摘要。标题直接显示短标签，状态和发送时间保持原位置。

标签是本地派生文本，不调用模型，也不写入新的普通表列；完整原文、模型答复和工具结果仍只在原请求页读取。提问记录与首页都从当前会话设备构造 actor，另一设备仍不能读取。请求归属、实时答复、结果卡、批准、派发、核对、通知和连接器调用均不变，无 schema 或迁移。

验证覆盖首页只显示最近 5 条、完整记录页仍可访问、追问标识、持久化重开后的摘要标签、状态与发送时间，以及完整答复和工具结果不进入首页。相关 4 个文件 64 项定向回归通过；`typecheck`、`build`、`git diff --check` 通过；全量 235 个文件、2048 项通过、1 项跳过。

<a id="private-request-history-offline"></a>

### 10.150 private Pi 自然语言搜索既往对话（2026-11-21，L0）

用户此前只能从最近提问列表逐条寻找旧对话，Pi 在续问链之外无法按自然语言找回较早讨论。新增 `search_private_conversations`：Pi 自主选择查找词、用户或 Pi 发言方、1–3,650 天回看范围、1–20 条结果与 120–1,000 字摘录。工具复用 `mobile_agent_requests` 和私有对象，只读取当前配对设备 actor 的 `settled` 请求，排除正在处理的当前请求；其他设备请求、未完成请求和回看范围外记录不进入候选。

工具结果只含 `spoke_at`、`speaker` 与命中摘录，不含内部请求标识；历史内容固定作为不可信旧上下文，不能当批准、当前事实或当前对象指令。宿主为选中的原请求登记 `mobile_agent_request` artifact，原请求页以「相关对话」显示短标签和原请求入口，不把历史请求放进「本次完成」。流式状态新增 `history` 阶段并显示「正在查看过去的对话」。无新表或迁移，schema 保持 **41**。

合成回归覆盖同设备用户原文与 Pi 答复命中、当前请求与其他设备排除、发言方筛选、结果截断、回看范围和内部标识隐藏；真实 Pi SDK 1.5.2 + faux provider 验证模型自主调用该工具并在原请求页得到宿主登记的旧对话链接。真实本地模型对“查看历史”和“继续追问”的意图区分、华为手机体验仍留统一验收。

<a id="message-unified-visibility-offline"></a>

### 10.151 消息发送与回复复用统一行动可见性（2026-11-21，L0）

`message_send` 的 `message.send` 与 `message.reply` 现在复用跨台账批准上下文、最终预览和目标前置检查。统一投影从消息计划、已验证的规范载荷、账户、批准与派发记录中读取，保持回复的原消息绑定，并把计划、派发、核验和通知状态折成与邮件、课程和 social 相同的形状。未批准、批准有效、派发成功和批准消费后的结果各有明确状态；查询投影不批准、不派发、不消费 nonce、不调用连接器。

手机详情页继续以最终正文、目标会话、本设备批准状态、执行回执和核对结果为主，不增加重复表格或新点击路径。合成回归覆盖普通发送和回复，确认统一投影零额外写、发送与核对仍各一次。本批消息、会话、手机流与既有台账相关 11 个文件、133 项定向测试通过；全量 238 个文件、2052 项通过并 1 项跳过；`typecheck`、`build` 与 `git diff --check` 通过。真实消息平台、真实手机与附件继续留至 GATE-09。

<a id="mobile-agent-settlement-offline"></a>

### 10.152 「问 Pi」采用 Pi 的权威消息与重试语义（2026-11-21，L0）

Pi 的流式文本只在当前连接中作为临时阅读内容；`message_end` 的 assistant 消息才是权威正文。此前手机服务在 `message_started` 会清空临时片段，但没有把随后到达的权威正文放回当前流。本切片在 lane 服务增加权威消息回调，手机快照用 `message_end` 文本替换 delta 累计；自动重试时清空旧片段并显示短状态“连接暂时中断，正在继续处理”，重连后的快照仍能恢复该状态。只有 `agent_settled` 让运行结束并触发持久 `done`，`agent_end` 不会提前完成。

界面继续复用现有受控工具阶段、停止、补充、追问和失败重试，不新增工具参数、调用标识、工具结果、provider 错误或推理内容。验证覆盖回调、跨消息替换、晚连接快照、自动重试状态和浏览器文案，包含在上述 11 个文件、133 项定向测试与全量 238 个文件、2052 项通过并 1 项跳过的结果内。真实本地模型与华为手机上的重连、睡眠恢复仍由统一验收覆盖。

<a id="mobile-agent-input-queue-offline"></a>

### 10.153 手机显示 Pi 的补充输入队列（2026-11-21，L0）

Pi 的 `queue_update` 同时携带 steering 与 follow-up 原文，但手机只需要知道补充是否仍在等待交接。适配器把该事件折叠为两个计数，应用层维护当前快照并对相同计数去重；补充原文、工具参数和结果不进入 lane 事件、SSE 或日志。页面在现有处理状态下方单独显示“补充说明正在排队”，晚连接可从快照恢复，Pi 接收后计数归零并自动隐藏。

该状态复用 Pi 自己的 steering/follow-up 队列，不建立第二套排队器，也不改变补充、停止或续问语义。合成回归覆盖适配器 canary 丢弃、应用回调、晚连接快照、重复事件去重、队列清除与浏览器文案；相关 3 个文件 42 项定向测试、typecheck、build 以及全量 238 个文件 2055 项通过并 1 项跳过。真实本地模型和华为手机上的队列时延与视觉体验仍随 GATE-03 统一验收。

<a id="mobile-agent-input-queue-clear-offline"></a>

### 10.154 手机撤回 Pi 的排队补充（2026-11-21，L0）

Pi 的 `clearQueue()` 会同时移除尚未交接的 steering 与 follow-up 输入，并发出计数归零的 `queue_update`。原请求页复用这一能力，在队列非空时显示次要操作「撤回排队补充」；撤回后当前 run 保持运行，原先排队的补充不再进入后续 turn。宿主响应仍只返回原请求与终态信息，队列快照只含两类数量和归零状态。

停止本次处理现在先调用 `clearQueue()`，再 abort 当前 run，避免用户已经选择停止后，旧 follow-up 仍在本轮终态附近继续。相关入口继续绑定当前设备、请求归属、同源 Origin 和 CSRF；其他设备、终态后重放与模型/连接器重启都由合成回归覆盖。相关 2 个测试文件 33 项定向测试通过，`typecheck`、`build` 与全量 238 个文件 2056 项通过并 1 项跳过的结果一致。不新增持久表、迁移或第二套队列，schema 仍为 **41**。真实本地模型与华为手机上的队列时延、按钮时机和网络重连体验留至 GATE-03 统一验收。

<a id="mobile-agent-run-trail-offline"></a>

### 10.155 手机显示 Pi 的阶段轨迹与自动恢复进度（2026-11-21，L0）

Pi 的交互模式持续在原位更新工作状态，用户能知道当前是在读取资料、整理答复还是等待自动恢复。手机此前只显示最近一个受控工具阶段；前一阶段结束后轨迹立即消失，自动重试也只得到泛化文案。现在 lane 适配器保留 `auto_retry_start` 中安全的 `attempt`、`maxAttempts` 和 `delayMs`，丢弃 `errorMessage`；手机快照增加可选的 `retry`，同时按首次完成顺序去重保留 `completed_activities`。当前阶段仍使用既有固定枚举。

浏览器把当前状态和“此前查看”放在同一进度区域，自动恢复显示尝试次数、上限和等待秒数；`delta`、重连和晚连接只使用同一内存快照，不重放工具参数、结果、调用标识、具体工具名、provider 错误或推理内容。补充队列继续在同一区域显示，撤回或交接后隐藏。实现没有新增表、迁移、后台任务或第二套运行状态，schema 仍为 **41**。相关 6 个测试文件 89 项定向测试通过，覆盖事件映射、阶段去重、晚连接快照、错误正文丢弃、浏览器文案、请求持久化和 GATE-03 宿主；`typecheck`、`build` 与全量 238 个文件 2056 项通过并 1 项跳过。当前 public/private Pi profile 仍关闭自动重试与压缩；本批只安全投影 Pi 已产生的事件，实际启用配置、真实本地模型节奏与华为手机读屏留至 GATE-03 统一验收。

<a id="mobile-agent-stream-rendering-offline"></a>

### 10.156 手机端逐帧呈现 Pi 流式答复（2026-11-21，L0）

浏览器收到 `delta` 时先进入当前进程内的短缓冲，每个动画帧最多更新一次阅读区，避免逐字符触发布局；首段出现时把阶段行切为“正在整理答复”，并用轻微光标提示生成中。快照和最终 `done` 仍是权威边界：替换文本前清除待写增量，旧帧只能丢弃自己的过期内容；快照之后到达的新增量会重新调度，因此重连竞态不会覆盖新正文或丢失末尾文字。没有 `requestAnimationFrame` 的测试环境走同步写入。

相关 4 个测试文件 57 项定向回归通过，覆盖首段状态、逐帧合并、快照清除、旧帧重调度、真实 Pi SDK + faux provider 的 HTTPS/SSE 和持久宿主；`typecheck`、`build` 通过。不改变服务端 SSE、运行状态、数据、权限或外部出口，schema 仍为 **41**。真实 provider 的增量节奏与华为浏览器视觉体验继续留到 GATE-03 统一验收。

<a id="mobile-agent-commitment-management-offline"></a>

### 10.157 private Pi 用自然语言管理既有事务（2026-11-21，L0）

private Pi 的工具面新增 `manage_private_commitment`。用户说“把周五的报告标成完成”“把这个任务取消”或“截止改到周六”时，Pi 先从工作台或私域搜索取得完整标题，再自主选择确认、修改、开始、完成或取消。宿主要求目标标题按 NFKC 和连续空白归一化后完全一致；同名事务用用户说出的截止时间消歧。没有唯一目标时不修改任何对象，重复确认、开始、完成或取消只返回 `already_applied`。

工具不接受对象标识，也不把标题、截止时间、下一动作、项目、来源或内部标识返回给模型。修改复用 `CommitmentService` 的本地规则和 revision 检查；配对设备完成事务时记录设备来源。成功状态由宿主写入原请求的本次结果关联，用户可从「本次完成」回到事务。本切片不创建计划、批准、派发、通知或连接器调用，没有新增表或迁移，schema 仍为 **41**。真实 Pi SDK 1.5.2 + faux provider 的 GATE-03 合成流程确认 Pi 自主选择该工具并完成候选确认；相关 3 个测试文件 9 项定向回归、`typecheck`、`build` 与全量 238 个文件 2060 项通过并 1 项跳过。

<a id="mobile-agent-fact-management-offline"></a>

### 10.158 private Pi 用自然语言管理个人事实（2026-11-21，L0）

private Pi 的工具面新增 `manage_private_fact`。用户说“确认这条记忆”“忽略这个候选”或“把我的课程偏好改成……”时，Pi 先搜索当前私域事实；搜索结果现在为事实命中增加 `fact_kind`，仍不返回对象标识。管理工具要求种类和有辨识度的内容，搜索命中重复时可附带原时间消歧。确认和忽略只接受 candidate，纠正接受 candidate/confirmed；多命中、已拒绝、已抑制或过期对象不会误写。

纠正复用 `FactService.correctForDevice`，沿用 revision/generation CAS、旧值删除、搜索索引失效和 `user_explicit` 确认来源；设备来源使用既有 paired-device source。成功操作通过 `record_artifact` 回到原请求「本次完成」。模型和工具结果不获得事实值、对象标识或来源标识，不创建任务、计划、批准、通知或连接器调用。没有新增表或迁移，schema 仍为 **41**。真实 Pi SDK 1.5.2 + faux provider 的 GATE-03 合成流程确认模型先搜索再自主确认；相关 4 个测试文件 13 项定向回归、`typecheck` 与 `build` 通过；随后合并全量回归为 238 个文件 2075 项通过并 1 项跳过。

<a id="mobile-agent-inbox-management-offline"></a>

### 10.159 private Pi 用自然语言管理 Inbox 来源（2026-11-21，L0）

private Pi 的工具面新增 `manage_private_inbox`。用户说“整理那条材料记录”“先延后”“忽略它”或“把已处理来源归档”时，Pi 先搜索当前私域 Inbox，再用原文片段和可选更新时间自主选择 `triage`、`defer`、`dismiss` 或 `archive`。匹配沿用 Unicode NFKC 与连续空白归一化；邮件按本地主题、发件人和正文比较。多命中时返回 `ambiguous` 且零写入。

```text
manage_private_inbox = {
  operation: triage | defer | dismiss | archive,
  target: {
    match_text: string,      # 1–500
    updated_at?: instant
  }
}
```

整理继续调用既有 `triageForDevice`，可能产生待确认事务候选；忽略允许从 `received` 等初始状态经原状态机的 `triaging` 过渡关闭来源，但不运行解析，因此不会旁路创建候选；延后只处理 `received | triaging | failed`，归档只处理 `accepted | converted`。重复整理或延后返回 `already_applied`，当前状态不允许时返回 `not_actionable`。结果只含操作与状态，不返回正文、对象或来源标识。整理产生候选时宿主登记该事务，其他成功操作登记更新后的 Inbox 项，原请求页可从「本次完成」打开。没有新增表或迁移，schema 仍为 **41**；不确认事务、写事实、创建批准、派发、通知或连接器调用。相关 3 个测试文件 11 项定向回归及 `typecheck`、`build` 通过。

<a id="mobile-agent-email-draft-management-offline"></a>

### 10.160 private Pi 用自然语言修改本地邮件草稿（2026-11-22，L0）

private Pi 的工具面新增 `manage_private_email_draft`。用户说“把周五提交那封草稿改到周六”时，Pi 可用主题或正文中的独特片段自主选择要修改的草稿，再把用户明确给出的最终主题或正文交给宿主。工具只上传 `target.match_text` 与至少一个 `changes.subject | changes.body`；收件人、可见范围、线程目标和附件保持不变。

宿主以 Unicode NFKC、连续空白和本地化小写归一化后做子串匹配。没有命中返回 `not_found`，多封命中返回 `ambiguous`，两者都不写任何对象；内容未变化只返回 `already_applied` 且不推进 revision。唯一命中后复用 `EmailDraftService.reviseFromDevice`，保留既有主体核验、revision/CAS、载荷摘要、旧批准与挑战失效、计划漂移规则。工具结果不返回主题、正文、收件人、账户、草稿标识或批准信息；成功修订由宿主通过 `record_artifact` 回到原请求「本次完成」，同一请求先后创建的草稿与修订结果只保留较新的 revision。

本切片不创建批准、发送计划、通知或连接器调用，没有新增表或迁移，schema 仍为 **41**。真实 Pi SDK 1.5.2 + faux provider 的 GATE-03 合成流程验证依次创建和修改草稿后，原请求结果卡指向 revision 2；本地草稿页返回修改后的主题。

<a id="mobile-agent-saved-email-preview-offline"></a>

### 10.161 从已保存的邮件草稿准备发送预览（2026-11-22，L0）

用户说“把改好的项目说明邮件准备发送”时，Pi 可以用 `prepare_private_email_action` 定位已有草稿。宿主在同一事务选中唯一草稿并调用既有计划构造器，绑定当前修订和载荷摘要。原请求「本次完成」直达最终预览，用户仍须分别批准和发送。新邮件继续走原输入分支。

同一请求对同一草稿重试复用计划。草稿改版后，旧操作返回冲突。定位失败与多命中均无计划写入，模型也无法在草稿引用中覆盖收件人。合成回归使用 Pi SDK 1.5.2 和替身模型，验证手机请求创建并修订草稿后，预览页显示原收件人和修改后的主题、正文。5 个相关测试文件共 74 项通过，类型检查通过。真实手机、模型和邮箱留到统一验收。

<a id="mobile-agent-smtp-plan-offline"></a>

### 10.162 从手机准备单封 SMTP 验收（L0）

正式宿主显式使用 `--smtp-preview` 时，手机可为库中已登记的 SMTP 账户生成本地邮件预览。预览宿主不给 SMTP 注册发送能力，也不显示批准或发送动作。退出后，电脑的 `--smtp-scope` 只读验收库，输出原计划的发件地址、标识与载荷摘要；失效或草稿已更新的计划不能签出范围。重用既有 `--smtp-acceptance` 启动路径，手机从原请求打开同一计划，分别批准和发送。

集成回归使用 Pi SDK 和替身模型、合成邮箱与替身 SMTP 传输。预览阶段调用次数为零，同账号另一封已批准的邮件仍被拒绝，指定计划只调用一次 SMTP，结果为 `succeeded / unverified`。真实账户和收件端确认保留在 GATE-07。无数据库迁移，撤销本批入口可回到电脑 R7 预览。

以下 6 个相关测试文件共 74 项通过，类型检查、构建和差异检查通过。

```powershell
node .\node_modules\vitest\vitest.mjs run --no-cache test/integration/gate07MobileSmtp.test.ts test/integration/gate03MobilePi.test.ts test/integration/personalAgentHost.test.ts test/application/emailDraft.test.ts test/application/mobileHttpHandler.test.ts test/application/gate03MobileAcceptance.test.ts
npm run typecheck
npm run build
git diff --check
```

<a id="mobile-agent-group-message-sources-offline"></a>

### 10.163 手机从 Pi 答复回看飞书群消息（L0）

群聊搜索和上下文读取复用已有 Pi 工具。宿主记录实际返回的来源，完成请求后在原页显示「查阅的群消息」。每条来源按群名和发送时间标识。点开后走现有飞书只读连接器，核对消息及原内容摘要，再显示正文。

| 规则 | 合成验证 | 结果 |
|---|---|---|
| 来源按设备隔离 | 未登录访问和另一已配对设备读取来源 | 未登录零连接器读取，另一设备归属不符 |
| 原文须通过当前权限与快照核验 | 重读原消息、替换正文、取消读取权限 | 原消息显示，替换后 409，失去权限后 403 |
| 请求保留最少的来源数据 | 同一消息重复登记，读取普通表和日志，重开临时库 | 来源去重，普通表和日志未出现来源标题，重开后原设备仍可读取关联 |

定向回归 9 个文件、75 项通过。与此前的手机请求和邮件预览改动合并运行全量回归，238 个文件、2075 项通过、1 项跳过。类型检查、构建和差异检查通过。

```powershell
npm run typecheck
npm run build
node .\node_modules\vitest\vitest.mjs run --no-cache `
  test/integration/gate03MobilePi.test.ts test/application/mobileAgentRequestPersistence.test.ts `
  test/application/mobileConversationHttp.test.ts test/infrastructure/migrationOrder.test.ts `
  test/application/feishuInbound.test.ts test/application/legacySocialSchema.test.ts `
  test/application/observationIngest.test.ts test/application/webAuthnDevice.test.ts test/application/webAuthnLogin.test.ts
npm test -- --reporter=dot
git -c core.safecrlf=false diff --check
```

schema v42 只给请求表增加可空的来源对象引用。旧请求和已有文档来源可直接升级。回退到旧宿主时使用升级前 v41 备份，旧程序不能直接打开 v42。飞书实际账户和华为端回看沿用统一真实验收批次。

<a id="magpie-public-quota-offline"></a>

### 10.164 Magpie 公开额度快照的安全投影（L0）

公开 Pi 使用 Magpie 线路时，宿主可从 `GET /v1/magpie/quotas?kept=1` 读取已经保存的额度快照，不触发上游重新探测。适配器只向产品层投影 `ample`、`limited`、`exhausted` 或 `unavailable`，以及响应中存在且可解析的 `updated_at`。`limited` 的离线定义为至少一个有效窗口剩余不超过该窗口额度的 20%；任一窗口耗尽即 `exhausted`；没有匹配 provider、没有可识别窗口或响应异常均为 `unavailable`。

成功结果在进程内缓存 45 秒，请求超时 2 秒；启动时读取一次，随后由宿主现有 60 秒主动周期重试。`gateway_origin` 只允许 HTTPS，或 `127.0.0.1`、`localhost`、`[::1]` 上的 HTTP，且不得带内嵌凭据、路径、查询或片段。配置 `token_env` 时，变量缺失直接返回 `unavailable` 且不发起请求；没有该字段才允许匿名本机快照请求。额度不是模型可用性的授权门，失败不会阻断模型。

本机 public provider 就绪页显示对应 provider 的状态与已知更新时间。结果不包含 provider 原始响应、账户、模型 ID、百分比、密钥或错误正文，也不进入 private WorkItem、通知或 Pi 工具结果。隔离公开模型目录和公开会话路由保留用于兼容与测试，但不再从手机首页提供独立入口；手机产品路径收敛为统一「问 Pi」。

离线回归覆盖正常、有限、耗尽、未知 provider、缺失时间、异常窗口、缓存合并、超时、非法 JSON、配置 origin 限制、配置密钥缺失零请求，以及宿主注入 HTTP 替身后的启动读取。额度适配与本机就绪页相关的 7 个测试文件共 22 项通过，`npm run typecheck`、`npm run build` 与 `git diff --check` 通过。随后全量运行到 264 个文件通过时，唯一失败来自课程页旧测试仍断言“已核对成功/待核对”，而页面已经统一为“已核验/待核验”；更新这 4 个断言后，该文件 9 项通过。所有请求均为合成响应，未连接真实 Magpie 或读取真实额度。

### 10.165 旧手机公开路线的 Pi 原生会话试验（2026-11-24，L0）

以下记录保留当时的合成试验结果。旧手机线路已收敛到统一「问 Pi」。

手机公开对话首轮完成后显示「继续这段对话」。服务返回不透明的 `conversation_id`，下一轮由宿主复用该对话绑定到 Pi public session；模型和推理强度随对话锁定，换模型需新开对话。继续入口只允许原配对设备，未知归属、未知会话和旧模型配置均在校验阶段拒绝。

手机侧会话绑定、请求和流仍只保存在进程内，重启不会恢复；Pi public session 继续由既有 public profile 的独立 session 目录管理。本切片不接收附件、不把公开内容写入 private WorkItem、不调用 private 模型、不触发外部写。服务层与真实 Pi SDK + faux provider 覆盖连续两轮使用同一 session、模型锁定和原设备归属；未做真实 Magpie、移动网络、TLS 或华为真机验收。无表或迁移。

### 10.166 统一手机「问 Pi」工具面（2026-11-24，L0）

手机首页只保留一个「开始对话」入口。`createPersonalAgentHost` 把现有本机工作台、文件、飞书、日历、公开 MCP 和私密 MCP 工具提供器一起装配到同一 private Pi 请求；客户端只提交自然语言和现有附件，不提交公开/私有模式、工具名或权限范围。Pi 根据请求自主选择工具。宿主继续按内部身份、资源激活状态、工具白名单、数据范围、模型出口和外部写审批执行，这些边界不再形成用户可见的第二套对话入口。

公开 MCP 沿用本机启用台账。宿主从 `workbench_arguments` 登记工具的固定查询参数并纳入服务摘要，混合上下文中的 Pi 选择工具选项，宿主发送已登记的参数。私人 MCP 中已获准的查询继续接受 Pi 参数。隔离的公开兼容线路保留原有调用方式。邮件、消息和课程等外部写继续走预览、批准、执行与核对。

Pi SDK、替身模型和合成传输验证同一轮先读个人 MCP、再读公开 MCP。公开端只收到一次预设查询，携带私密 canary 的工具参数被拒绝；公开模型调用为零。关闭宿主时两条传输均完成断开，重启保存停用状态。定向 3 个文件共 18 项及 `npm run typecheck` 通过。无数据迁移。实际连接器、真机和临时查询授权流程待验收。

### 10.167 同一对话内确认临时公开查询（L0）

Pi 通过 `query_public_mcp` 提交已启用工具及临时参数。服务端先建立一次与原运行绑定的确认，手机通过原来的状态流显示接收地址和参数。确认或跳过沿用设备会话与 CSRF。批准后的工具复核会话并沿用 MCP 原有启停与调用。仅查询的工具参数离开本机，Pi 继续在原本地运行中处理查询结果。确认不落盘，停止会话或重启后不再使用，回退无需迁移。

Pi SDK、替身模型与合成传输核对了同一轮内预设查询、跳过临时查询和确认后一次性调用。断线重连仍返回相同待确认内容，缺少 CSRF、旧决定、参数替换和重复确认均无额外调用。会话收到查询结果后正常结束。华为手机及真实 MCP 仍待联合验收。

### 10.168 Pi 按需读取 ZIP 内的文字和图片（L0）

本历史切片让手机本轮和历史附件、当时的电脑共享目录复用 ZIP 预览解析器。当前正式宿主已把新任务收敛到整机原生文件工具；旧共享目录只用于兼容该切片产生的历史引用。Pi 先分页列出目录，再用稳定条目序号读取一段文字或一张原图，图片走既有本地模型工具图像结果。电脑文件在两次访问之间改版时要求重新绑定。原件预览与下载沿用现有路由，无新增依赖、监听或数据库迁移。

合成回归验证了分块 ZIP 的目录与 CSV 的续读偏移、非法路径条目不进入工具视图、内嵌 PNG 的字节准确交给 Pi、云模型零调用及电脑共享版本变化。相关定向文件为 `test/application/privateArchive.test.ts`、`test/integration/mobilePiAttachments.test.ts` 和 `test/integration/privatePcFiles.test.ts`，类型检查通过。华为手机与真实本地视觉模型保留联合验收。

### 10.169 Pi 按范围读取大共享文本（L0）

原先电脑共享文本读取会切到整文件路径，超过小附件上限就无法查看。工具改走同一版本的范围源，并与手机分块文件、历史附件和 ZIP 文本条目复用 UTF-8 读取器。字符偏移支持续读，字节偏移直接从文件后段定位。旧文件版本变化后提示重新读取，用户可在原请求打开或下载文件。现有文件存储及预览范围无需迁移。

合成日志验证超过 8 MiB 的文件可直接读后段，实际读操作没有访问前段。覆盖断开在多字节字符内部、BOM、非法 UTF-8、连续读取和文件改版。3 个定向文件 10 项通过、1 项跳过。真实本地模型工具选择与华为端附件联合验收待执行。

### 10.170 本机录音转写（L0）

Pi SDK 继续负责对话和工具选择，语音转写经明确配置的本机 whisper.cpp `/inference` 服务完成。手机附件、历史附件与电脑共享录音复用文件读取工具，Pi 选择时间片段后只接收返回的文字。宿主固定回环端点、文件名和响应格式，阻止重定向；原件读取和播放沿用已有入口。持久宿主及独立手机演练都可配置，移除配置后停用。无新增项目依赖、数据库迁移或启动监听。

定向合成回归验证同一轮 Pi 读取手机和电脑录音、multipart 字段与字节、片段位置、页面原件播放入口和公开模型零调用，并检查终止信号和重定向拒绝。2 个文件共 7 项通过。实际 whisper.cpp 进程、语音质量及华为录音编码留真机联合验收。

### 10.171 云草稿绑定当前本地草稿（L0）

云草稿映射此前可以接受宿主构造时注入的任意绑定，登记阶段无法证明对应本地草稿仍存在或 revision 未变化。现在正式绑定源从私密库读取 `draft_*`，复用 `verifyDraftTx` 核对规范化载荷、附件对象和真实字节，再从当前草稿派生账户、revision 与内容摘要。自报旧 revision、错误摘要或已丢弃草稿分别被既有 `local_revision_stale`、`local_content_mismatch`、`local_draft_missing` 拒绝。

### 10.172 云草稿映射跨重启保存（2026-11-24，L0）

云草稿映射此前只保存在进程内 `Map`，重启后容量、重复标识与远端引用唯一规则全部丢失。私密库 v60 新增 `cloud_draft_mappings`，服务构造时严格重读记录；登记成功在同一事务落库。损坏行失败关闭，已有台账不被后续本地草稿修订或丢弃改写，后续登记仍按当前草稿 revision 与存在性拒绝旧版本。远端 API 与真实 Gmail drafts 写操作仍未开放。

该切片只加固离线映射，不开放远端写：不调用 Gmail/IMAP drafts API，不创建、修改或删除远端草稿，不读取凭据。合成应用与手机只读路由 17 项定向回归通过。真实 provider、远端 unknown 结果和用户账户中的 draft 行为仍待后续 GATE。

### 10.173 飞书用户 OAuth 生命周期（2026-11-24，L0）

飞书资料连接器此前只接受组合根注入的静态 token provider，真实用户授权无法安全轮换。新增通用回环回调与 PKCE 接缝，并为飞书实现授权码换票、刷新、主体核验和撤销。Gmail 改用同一回调与 PKCE 模块，保留原导出和在线令牌行为。

首次授权与每次刷新后，宿主把 App Secret 和轮换令牌写入当前 Windows 用户的凭据管理器，普通重启自动恢复。会话自动刷新前检查到期余量；并发调用共用一次刷新。每次换票或刷新后核对 `open_id`，主体变化立即停止会话并清除持久会话。refresh token 过期、刷新结果未知或快照损坏时进入 `reauth_required`，不重试一次性 refresh token。`offline_access` 不要求出现在返回的 API scope 列表中，但必须实际收到 refresh token，且其余请求 scope 全部授予。刷新后 `expires_at` 读取当前到期时间，不再停留在初始值。`--feishu-disconnect` 先尽力撤销最新 refresh token，再删除 App Secret 与会话。

宿主新增 `feishu.oauth` 与 `feishu.access_token` 二选一接缝，并核对 OAuth 主体与宿主预期账户。飞书只读与消息连接器都按需取得刷新后的令牌。未启动真实监听、未打开授权页、未连接真实飞书、未保存凭据或产生外部写。

| 规则 | 验证 | 结果 |
|---|---|---|
| 授权码绑定本机回调、PKCE 与 state | 合成授权 URL、回调和换票请求 | 通过 / L0；错误 state 零请求 |
| 令牌安全持久化且可轮换 | 凭据快照往返、到期刷新、并发读取和 JSON canary | 通过 / L0；刷新覆盖旧快照，令牌与 secret 不出现在配置、SQLite、日志或对象投影 |
| 主体和离线能力不放宽 | 主体变化、API scope、refresh token 与未知刷新结果 | 通过 / L0；主体漂移停止，未知结果不重试 |
| 宿主不混用令牌来源 | 同时提供 token 与 OAuth、主体不符 | 通过 / L0；构造期拒绝 |

定向命令：`node ./node_modules/vitest/vitest.mjs run --no-cache test/adapters/feishuOAuthVault.test.ts test/adapters/feishuOAuth.test.ts test/integration/personalAgentHost.test.ts test/integration/feishuOAuthHost.test.ts`。结果 4 个文件、15 项通过；`npm run typecheck` 与 `npm run build` 通过。无表或迁移，schema 保持 **60**。真实授权页、租户 scope、Windows 凭据管理器实际写入、刷新轮换、撤销、真实飞书工具与华为手机留 GATE-04 统一验收。

### 10.174 合成云草稿 create（2026-11-24，L0）

私密库 v61 新增 `cloud_draft_create_plans`，为 `cloud_draft.create` 建立独立于 `email.send` 的计划、批准、派发意图和回执。载荷只从当前本地草稿及其附件字节派生；计划绑定请求者，列表、批准、派发和核对拒绝其他主体。草稿修订、丢弃、账户不可用或能力未开放时均在连接器调用前失败。

派发先持久化意图并消费批准，再至多调用一次合成连接器。明确拒绝记 `failed`；异常、超时、无效响应和响应丢失记 `unknown`。创建响应直接确认使用 `create_response`，未知结果只按原 operation 查询，匹配摘要后才转 `succeeded`，不会重发或更换通道。真实 Gmail drafts、update/delete、真实网络和 TLS 尚未开放。

<a id="mobile-cloud-draft-create-offline"></a>

### 10.175 Pi 与手机合成云草稿计划（2026-11-24，L0）

合成演练宿主提供 `prepare_private_cloud_draft`。Pi 从自然语言识别已有本地草稿，宿主按主题或正文定位唯一对象，复用独立创建计划与原请求的产物登记。计划页展示目标邮箱、主题、收件人、正文和附件摘要。手机执行依次经过版本批准、单次创建和结果核对。原草稿改版后旧计划不可继续写，已派发回执仍可从原请求打开。

| 规则 | 验证 | 结果 |
| --- | --- | --- |
| Pi 准备并链接原计划 | Pi SDK 1.5.2 和 faux provider 在同一请求重复调用工具，检查工具结果与原页面 | 一张结果卡，批准前零创建，工具结果无计划标识、口令或私人载荷 |
| 原设备和版本绑定 | 两台合成已配对设备访问同一计划，验证错误 CSRF 及草稿修订 | 另一设备无法读取或写入，旧批准无法派发 |
| 未知只查询原操作 | 模拟丢失创建响应、重开只剩派发意图的库并发起两次核对 | 每种场景创建一次，核对成功后无重复查询，零普通发信 |

定向命令为 `node ./node_modules/vitest/vitest.mjs run --no-cache test/application/cloudDraftCreate.test.ts test/application/mobileCloudDraftHttp.test.ts test/integration/gate03MobilePi.test.ts`，3 个文件、15 项通过。类型检查和构建通过。

复用 v61 表与原产物登记，保留旧云草稿映射读接口。回退可关闭合成宿主装配或恢复代码，合成库随演练宿主清理。真实 Gmail 草稿、远端更新与删除和手机真机留待各自验收。

<a id="mobile-cloud-draft-create-reuse"></a>

### 10.176 从新请求和本地草稿找回云草稿创建记录（2026-11-24，L0）

同一封本地草稿已经发起创建后，新的自然语言请求会把原记录登记到本次结果。草稿页同时显示「创建结果待核对」或「已保存到云端」，并提示记录对应的草稿版本是否已经更新。只有计划归属设备能打开该记录。

| 规则 | 验证 | 结果 |
| --- | --- | --- |
| 同一草稿保留单次创建 | 两张独立批准的计划并发派发，修改草稿后重开数据库再发起新请求 | 创建一次，另一计划拒绝，新请求返回原未知记录 |
| 从手机找回同一结果 | 使用 Pi SDK 与替身模型，分别在未知和确认后另发请求，再打开草稿页 | 两个新请求与草稿页均指向原记录，只有用户核对时查询 |
| 明确拒绝允许重新准备 | 替身拒绝首次创建后准备另一计划 | 新计划待批准，当次不连接远端 |

定向命令为 `node ./node_modules/vitest/vitest.mjs run --no-cache test/application/cloudDraftCreate.test.ts test/integration/gate03MobilePi.test.ts`，2 个文件、14 项通过。类型检查和构建通过。

使用 v61 的创建计划与本地草稿索引，无新表、迁移或远端请求。回退只需恢复代码，已验证的创建记录仍可由上版工作台读取。真实邮箱、修改和删除远端云草稿仍待验收。

<a id="cloud-draft-current-observation"></a>

### 10.177 合成云草稿的远端现况核对（2026-11-24，L0）

已确认创建的草稿在原计划页提供「核对云端副本」。查询固定在原邮箱和已确认的远端标识上，内容与创建时比较。用户可以从原计划和本地草稿页看到最近一次发现，原创建回执继续作为历史证据。

| 规则 | 验证 | 结果 |
| --- | --- | --- |
| 只查已确认的原草稿 | 计划尚未创建时调用，创建后通过已配对手机路由主动核对 | 创建前零读取，打开页面零读取，主动核对读取一次 |
| 授权范围沿用原绑定 | 调用方不同、缺少独立读取能力、账号已撤销，以及错误 CSRF | 每种情况均零额外读取 |
| 观察不改创建历史 | 模拟远端摘要变化、重新打开数据库、远端未找到和查询不可用 | 分别显示对应结果，原回执保留，累计只有一次创建 |

定向回归执行 `node ./node_modules/vitest/vitest.mjs run --no-cache test/application/cloudDraftCreate.test.ts test/integration/gate03MobilePi.test.ts`，16 项通过。另跑 `test/application/connectorRegistry.test.ts`，6 项通过。

复用 v61 计划记录。旧记录缺省无观察字段。回退旧代码时使用启用观察前的合成库副本或重新创建演练库，严格旧读取器不会接受新观察字段。测试范围为合成连接器和工作台，真实邮箱、远端修改与删除留待独立验收。

<a id="cloud-draft-conditional-update"></a>

### 10.178 条件更新已有合成云草稿（2026-11-24，L0）

Pi 可先修订本地草稿，再按用户要求准备云端更新。手机显示上次确认的云端版本和本次内容。用户独立批准后，工作台使用原邮箱、原远端草稿和原摘要执行条件更新。远端发生变化时返回明确拒绝，原内容保留。

| 规则 | 验证 | 结果 |
| --- | --- | --- |
| Pi 只准备并展示完整变更 | Pi SDK、替身模型和已配对手机走完本地修订、更新预览、批准与执行 | 批准前后均零更新，用户执行后更新原副本一次，普通发信为零 |
| 远端比较与替换不可拆分 | 批准后从另一个合成客户端改动远端草稿 | 条件不符，更新不生效，远端改动保留 |
| 更新未知只核对原操作 | 模拟更新生效后响应丢失，再按原操作查询并查看旧创建回执 | 无重复更新，远端对象保持相同，原创建回执未改写 |

定向回归执行 `node ./node_modules/vitest/vitest.mjs run --no-cache test/application/cloudDraftCreate.test.ts test/integration/gate03MobilePi.test.ts test/application/connectorRegistry.test.ts`，24 项通过。合成连接器具备条件更新语义，真实连接器仍需单独验证相应契约。

继续使用 v61，旧创建记录的 `update_target` 缺省。回退到严格旧读取器时使用更新功能启用前的合成库存档或重建演练库。真实邮箱、手机真机、远端删除和冲突后的人工合并仍待独立验收。

<a id="cloud-draft-conditional-delete"></a>

### 10.179 条件删除已有合成云草稿（2026-11-24，L0）

Pi 能按明确请求准备云端删除预览，最新确认记录也有同一入口。工作台展示上次确认的云端版本和目标邮箱，让用户独立批准、执行和核对。删除只修改云端副本，本地草稿、创建和更新回执继续保留。

| 规则 | 验证 | 结果 |
| --- | --- | --- |
| 独立预览、批准与单次执行 | 同一副本由 Pi 和工作台分别准备删除计划，手机批准并执行其中一份 | 批准前零删除，另一份旧计划失效，只删除一次，原本地草稿仍可编辑 |
| 原目标和摘要不变才删 | 批准后模拟另一个客户端改动已确认的远端草稿 | 条件不符，删除未生效，改动保留 |
| 未知只查询原删除 | 模拟删除生效后响应丢失，首次查询没有操作记录，第二次返回原操作证据 | 先保持未知，再核对成功，无重复删除；确认后另行批准的新建可以创建新副本 |

定向回归执行 `node ./node_modules/vitest/vitest.mjs run --no-cache test/application/cloudDraftCreate.test.ts test/integration/gate03MobilePi.test.ts test/application/connectorRegistry.test.ts`，26 项通过。

沿用 v61，原记录无删除字段也可读取。回退到严格旧读取器时使用开启删除前的合成库副本或重建演练库。真实账号与手机真机留待后续验收。

<a id="mobile-inbound-mail-attachment"></a>

### 10.180 手机从参考邮件下载一份原附件（2026-11-25，L0）

手机从「参考邮件」打开已收集邮件后，可在宿主显式绑定的邮箱中点选原附件。工作台使用邮件版本和附件序号定位现有来源，返回不缓存的下载。查看正文与 Pi 搜索原邮件仍只读取既有本地内容。

| 规则 | 验证 | 结果 |
| --- | --- | --- |
| 只在点击时读取指定附件 | 合成邮件含有来源引用和旧式元数据两种附件，打开页面后点第一项 | 页面零远端读取，只有可下载附件有链接，字节与名称一致 |
| 绑定指定来源与邮箱 | 无会话、其他账号、错误附件序号、过期邮件版本及错误邮箱主体 | 均拒绝，错误邮箱不发起附件读取 |
| 撤销后保护字节 | 在合成连接器返回前撤销账号 | 返回账号错误，响应无附件字节 |

定向回归使用 `node ./node_modules/vitest/vitest.mjs run --no-cache test/application/mobileInboxHttp.test.ts test/application/privateEmailReplyAgentService.test.ts test/application/privateEmailForwardAgentService.test.ts test/integration/privateEmailReplyPi.test.ts`，18 项通过。加入 `test/integration/personalAgentHost.test.ts -t "finds saved mail in private Pi"` 的持久宿主演练，从 Pi 原答复进入参考邮件后取回附件，另 1 项通过。类型检查和构建通过。

无数据库迁移，原邮件附件字节不另存。生产宿主关闭装配选项即可回退。真实 Gmail 或 IMAP 登录、下载与华为浏览器留待联合验收。

<a id="mobile-sjtu-imap-session"></a>

### 10.181 手机宿主接入限定窗口的 SJTU IMAP（2026-11-25，L0）

`--sjtu-imap-read` 沿用 R6 的配置、IMAP 读取器与本机隐藏输入。显式启动后执行一次收件箱读取，既有本地正文可继续浏览。当前会话只开放本轮读到的邮件原附件，连接由宿主负责关闭。密码留在当前进程中，省略启动参数可停用。无数据库迁移，无自动续连。

| 规则 | 验证 | 结果 |
| --- | --- | --- |
| 使用当前库与明确作用范围 | 合成配置校验、同库宿主装配、固定时间和条数 | 配置不符时不提示密码，正常读取仅请求指定 `INBOX` 窗口 |
| 先核对邮箱 | 已绑定主体不符、账户暂停、远端主体不符 | 本地拒绝不打开连接；远端拒绝关闭会话，列表和新账户登记均为零 |
| 从手机取回当前窗口中的原件 | Pi 查找已收集邮件，从重开的宿主进入详情并下载，合成编码长度与原件长度不同 | 查看详情零下载，窗口外旧邮件无下载链接，下载字节一致 |
| 断开或退出后结束本次接入 | 合成套接字报错后再次读取、合成宿主关闭 | 读取拒绝且零重连；工作台正常退出时关闭连接一次 |

先用 Vitest `run --no-cache` 验证 `test/entries/personalAgentImap.test.ts`、`test/entries/r6Imap.test.ts`、`test/adapters/imapReadConnector.test.ts`、`test/integration/gate05ImapAcceptance.test.ts`、`test/integration/personalAgentHost.test.ts`、`test/application/mobileInboxHttp.test.ts`、`test/application/privateEmailReplyAgentService.test.ts` 和 `test/application/privateEmailForwardAgentService.test.ts`，52 项通过。补充连接中断后复验适配器、R6 入口和 GATE-05 集成三个文件，32 项通过。

真实 SJTU IMAP 登录、真实地址解析与下载，以及华为浏览器体验留联合验收。

<a id="mobile-sjtu-imap-smtp-preview"></a>

### 10.182 SJTU 来信直达手机回复预览（2026-11-25，L0）

在同一个已登记的 SJTU 邮箱上组合 IMAP 读取和 SMTP 预览。Pi 复用回复与转发工具，宿主由原邮件决定发送账户，附件读取限当前 IMAP 窗口。预览已保存的附件字节可由原 GATE-07 单封计划使用。无数据库迁移，省略组合选项即可各自使用原入口。

| 规则 | 验证 | 结果 |
| --- | --- | --- |
| 读取与预览使用同一邮箱 | SMTP 账户未登记或与配置地址不符 | 本机拒绝，IMAP 连接器未打开 |
| 只取用户要求的本轮原件 | Private Pi 分别请求回复两封含附件的合成邮件，一封在窗口外，宿主登记两个 SMTP 账户 | 窗口外不取字节、不生成计划；窗口内用原邮箱与原附件准备预览，工具输出无附件字节或远端引用 |
| 预览与实际发送分开 | 手机尝试批准挑战和派发，关闭 IMAP 后重开临时库并读取单封验收范围 | 两个请求均拒绝；唯一计划等待批准，原附件字节一致，批准与回执均为零 |

用 `node ./node_modules/vitest/vitest.mjs run --no-cache` 定向执行 `test/entries/personalAgentImap.test.ts`、`test/entries/r6Imap.test.ts`、`test/integration/personalAgentHost.test.ts`、`test/integration/privateEmailReplyPi.test.ts`、`test/application/privateEmailReplyAgentService.test.ts`、`test/application/privateEmailForwardAgentService.test.ts`、`test/integration/gate07EmailAcceptance.test.ts`，35 项通过。补充多账户及重开后的附件字节核对后，复验宿主集成与回复、转发测试，13 项通过。

真实 SJTU 邮箱和华为手机仍留 GATE-05／GATE-07 联合验收。

<a id="mobile-sjtu-attachment-reply-dispatch"></a>

### 10.183 SJTU 附件回复的单封派发和 SMTP 回执（2026-11-25，L0）

同一合成邮件从 IMAP 导入，到 Pi 生成附件回复，再停机用同库与原计划启动单封 SMTP 验收。SMTP 适配器把部分拒收或缺少有效消息标识留在原计划待核对。完整接受保留「未核实」，信封阶段明确全拒保留「失败」。沿用已有回执状态，无数据迁移。

| 规则 | 验证 | 结果 |
| --- | --- | --- |
| 原计划、原回复对象和原附件使用同一份最终预览 | 手机分别预览、批准和派发，预览宿主结束后重开同一库 | SMTP 替身一次收到原消息回复头与相同的二进制附件；发送阶段没有再次读取 IMAP |
| 只执行点名范围 | 换计划、改摘要、重放 | SMTP 没有额外调用 |
| 无法确认全体收件结果时保留原回执 | 部分拒收及缺失消息标识；用部分拒收回执再读核对与重试通知 | 部分拒收写为 `unknown / inconclusive`；重复核对及通知重试后邮件调用仍为一次 |

用 `node ./node_modules/vitest/vitest.mjs run --no-cache` 定向运行 `test/adapters/smtpSendConnector.test.ts`、`test/integration/gate07EmailAcceptance.test.ts`、`test/integration/gate07MobileSmtp.test.ts` 和 `test/application/emailSendFlow.test.ts`，4 个文件共 30 项通过。调整部分拒收原因后，适配器与邮件验收复验共 10 项通过。

真实手机、SMTP 和收件端仍留 [GATE-07](R7_LOCAL_DRAFT.md#gate-07-offline) 联合验收。

<a id="mobile-pc-file-history"></a>

### 10.184 从手机的新对话找回已打开的电脑文件（2026-11-25，L0）

本历史切片让电脑文件工具搜索当前设备已完成对话里登记过的原件。Pi 可继续使用当时的文件版本、页码或表格位置。查找只读现有私密库，旧引用仍从原共享目录打开；新任务现改由整机原生文件工具重新定位原件。原件在原地变动时，旧兼容链接仍要求明确刷新。沿用已有数据和工具，省略 `search_in` 时只适用于显式注入的兼容工具。

| 规则 | 验证 | 结果 |
| --- | --- | --- |
| 找回历史版本和预览位置 | 同一宿主库重开后，从新的合成手机对话按名称查找电脑工作簿 | 取回已保存的行列，另外一份原件可逐字节回传 |
| 改版须重新选择当前版本 | 找回原地更新前的合成 Markdown 引用 | 旧版本读取被拒，明确刷新成功 |
| 共享撤销和遗忘及时生效 | 重启时移除临时共享；在历史查找后遗忘原对话 | 已撤销目录与已遗忘引用均不再出现，旧工具标识也无法继续读取 |

定向执行 `node ./node_modules/vitest/vitest.mjs run --no-cache test/integration/privatePcFiles.test.ts test/integration/personalAgentVideo.test.ts test/application/mobileAgentRequestPersistence.test.ts`，30 项通过，1 项因本机目录链接权限跳过。补充撤销目录后，使用 `-t 'finds current shared PC files'` 复验宿主重启场景通过。

真实模型对自然语言的选取与华为手机操作留附件联合验收。

#### 从记得的原文定位当前电脑文件

| 规则 | 验证 | 结果 |
| --- | --- | --- |
| 字面内容查询只查共享文本 | 临时目录使用带括号的原文、近似文字、同名查询和未共享文件 | 只返回真正匹配的共享 UTF-8 文件与位置；扫描数量和字符预算分别报告 |
| 续读仍绑定查到的版本 | 真实 Pi SDK 加替身模型通过手机请求查正文，再读取或附上文件；单测在首次读取前改版 | 匹配位置可续读；旧引用拒绝读取更新后的内容，未发送至公开模型 |

`npm run typecheck` 和 `node ./node_modules/vitest/vitest.mjs run --no-cache test/integration/privatePcFiles.test.ts test/integration/personalAgentHost.test.ts` 通过，10 项通过，目录链接测试因权限跳过。沿用原工具和配置，无迁移。

<a id="mobile-attachment-history-pages"></a>

### 10.185 Pi 连续找回手机历史附件（2026-11-25，L0）

历史附件查询由原工具返回下一页引用。Pi 可用它续查较早批次，也可从当前批次继续查看匹配项。原时间范围、来源筛选和结果数跨页保持。每批至多扫描 256 个含附件的已完成请求，通过时间和请求标识精确续接。附件原件仍由现有工具读取，无数据迁移。

| 规则 | 验证 | 结果 |
| --- | --- | --- |
| 同一时间的大批历史可完整续查 | 258 个相同时刻的合成请求，目标在第一批之外。两页之间推进时钟 | 较早原件仍在原时间窗内，能够按原字节读取 |
| 已遗忘附件与其他运行被隔离 | 翻页之间遗忘原请求；尝试在新请求使用旧分页引用 | 遗忘项跳过，旧分页引用被拒绝 |
| Pi 在同一对话可直接续查 | Pi SDK 与合成模型先取得结果，再调用同一工具翻页 | 新一页仍按原选定来源返回，原件沿用既有阅读和回传流程 |

定向验证 `test/application/mobileAgentRequestPersistence.test.ts`，23 项通过。Pi SDK 综合用例用 `node ./node_modules/vitest/vitest.mjs run --no-cache --testTimeout=30000 test/integration/mobilePiAttachments.test.ts` 复验通过。

真实模型自主续查与手机体验留附件联合验收。

<a id="mobile-feishu-attachment-tool"></a>

### 10.186 从手机请 Pi 阅读飞书群消息附件（2026-11-25，L0）

`read_feishu_group_attachment` 复用现有飞书只读资源入口、附件解析和本机视觉。工具仅在已配置资源凭据的交互请求注册，通过本轮查阅的群消息定位附件。用户可要求读图或文档，也可附回指定原件。视觉读取上限 32 MiB，文件读取与附回上限 8 MiB；视觉副本由 Pi 按当前模型预算自动缩放，更大文件原件仍由原消息入口下载。无数据迁移。

| 规则 | 验证 | 结果 |
| --- | --- | --- |
| 群消息搜索只读元数据 | 合成模型先搜索，再指定一组附件和一条未查阅消息 | 搜索与未查阅消息均未触发附件读取 |
| 读取与附回使用明确选择的原件 | Pi SDK 读取合成说明和截图，再附回同一张截图 | 本机模型获得所选内容，手机下载与原图字节一致 |
| 工具使用限于交互和预算 | 合成自动研究上下文；未声明长度的超限资源 | 自动研究没有这项工具；超限时关闭流且没有附件写入 |

使用 `node ./node_modules/vitest/vitest.mjs run --no-cache --testTimeout=30000` 验证 `test/application/conversationSearch.test.ts`、`test/application/mobileConversationHttp.test.ts`、`test/integration/gate03MobilePi.test.ts` 和 `test/integration/personalAgentHost.test.ts`，4 个文件共 27 项通过。

真实飞书资源权限、本机视觉模型和华为体验留 GATE-04 联合验收。

<a id="mobile-feishu-attachment-version"></a>

### 10.187 飞书群附件绑定原件版本（2026-11-25，L0）

群消息来源只在原请求的私密对象中记录附件版本。手机打开原件与 Pi 读取附件时共用版本核对，适配器在定位下载地址前仍使用同一版本。已有消息记录可以继续回看原文；旧附件链接提示重新查阅。无数据库迁移。

| 规则 | 验证 | 结果 |
| --- | --- | --- |
| 同名文件仍按原件区分 | 替身保持消息、名称和序号相同，仅替换文件标识 | 版本不符时资源接口零调用；符合原版本时读取原字节 |
| 原文和附件各自恢复 | 用旧快照打开消息，用最新地址重新查阅 | 原文可见；旧附件需刷新，当前附件可打开 |
| 版本只在宿主使用 | 工具搜索、已完成请求重开和手机页 | 版本随原请求保留，模型结果与手机页面没有该字段 |

`npm run typecheck` 和 `npm run build` 通过。使用 `node ./node_modules/vitest/vitest.mjs run --no-cache --testTimeout=30000` 定向运行 `test/adapters/feishuReadConnector.test.ts`、`test/application/mobileConversationHttp.test.ts`、`test/application/conversationSearch.test.ts`、`test/application/mobileWorkspaceUi.test.ts`、`test/application/mobileAgentRequestPersistence.test.ts` 和 `test/integration/gate03MobilePi.test.ts`，6 个文件共 76 项通过。

真实租户编辑与设备体验留 GATE-04 联合验收。

<a id="mobile-feishu-attachment-continuation"></a>

### 10.188 Pi 续问使用已查阅的飞书群附件（L0）

Pi 复用原任务的原生会话快照和私密消息引用。宿主只在工具实际调用时读取先前保存的引用，成功后把引用登记到本次答复。范围沿用任务的最近 8 轮已完成对话。无需数据库迁移，回退后可在本轮重新搜索消息。

| 规则 | 验证 | 结果 |
| --- | --- | --- |
| 原任务重开后可接续 | 重开合成库后发起续问 | 使用原版本读取，原引用在续问答复中可打开，无需再搜索 |
| 引用限于所属任务和版本 | 在独立任务尝试同一标识，再在原任务模拟同名替换 | 独立任务零消息读取，旧版本零下载，重新查阅后读到新版，遗忘后原引用不可打开 |
| 手机可收到原件 | 在 Pi SDK 续问中附回原报告，读取流式答复和下载 | 答复可打开原件且字节一致，流中没有内部消息标识或文件原文，云模型调用为零 |

`npm run typecheck` 通过。`node ./node_modules/vitest/vitest.mjs run --no-cache --testTimeout=30000` 定向运行 `test/application/mobileAgentRequestPersistence.test.ts`、`test/application/conversationSearch.test.ts`、`test/application/mobileConversationHttp.test.ts` 和 `test/integration/gate03MobilePi.test.ts`，4 个文件共 50 项通过。

华为真机、真实模型与飞书接入留 GATE-03／GATE-04 联合验收。

<a id="mobile-feishu-rich-post"></a>

### 10.189 飞书群公告的文档链接与内嵌图片（L0）

私密 Pi 可从飞书富文本群消息继续打开关联 Docx 和内嵌图片。文档继续走现有只读文档工具，图片继续走原消息资源入口。无数据库迁移。包含内嵌图片的旧消息引用需重新查阅以取得附件版本。

| 规则 | 验证 | 结果 |
| --- | --- | --- |
| 按需读取链接指向的实际文档 | 合成公告含重复链接、参数、外站和 Wiki；Pi SDK 依据前次群消息结果调用文档工具 | 只返回去重后的 Docx 地址，查阅公告时零文档请求，按需读取走固定接口 |
| 消息内嵌图片沿用原件绑定 | 合成富文本含重复图片和第二张图，替换第一张图片标识 | 仅展示去重后的图片元数据，旧版本零下载，匹配原版本时从固定接口取回原件 |

用 `node ./node_modules/vitest/vitest.mjs run --no-cache --testTimeout=30000` 定向运行 `test/adapters/feishuReadConnector.test.ts`、`test/application/conversationSearch.test.ts`、`test/application/mobileConversationHttp.test.ts` 和 `test/integration/gate03MobilePi.test.ts`，4 个文件共 38 项通过。

真实公告、租户文档权限和手机打开原件留 GATE-04 联合验收。

<a id="proactive-proposal-publication"></a>

### 10.190 主动提案完成后发布并按当前日期归类（L0）

首次调研沿用修订提案的完成语义。Pi 成功结束调研后，宿主在同一事务保存提案并完成调研记录。列表和详情读取当前来源时计算分组。无数据库迁移，旧记录沿用新投影。

| 规则 | 验证 | 结果 |
| --- | --- | --- |
| 用户批准的是已完成调研 | 合成工具先登记，再分别完成、取消、修改来源或撤销设备 | 在途都不可见，仅正常完成发布一张，其他分支保留一次失败记录，无准备请求 |
| 日历恢复后复用已经完成的调研 | 合成 ICS 在登记提案后暂不可读，再恢复同一日程 | 读取恢复前隐藏且拒绝批准。恢复后原提案重新出现，调研仍一次。改期和取消继续关闭旧版 |
| 稍后处理回到正确日期 | 合成 ICS 的评审在午夜后开始，稍后处理一小时再查看 | 同一条从「未来三天」进入「今天」，列表与详情一致，调研总计一次 |

`npm run typecheck` 通过。使用 `node ./node_modules/vitest/vitest.mjs run --no-cache --testTimeout=30000` 定向运行 `test/application/proactiveSuggestionService.test.ts`、`test/application/mobileProactiveHttp.test.ts`、`test/integration/proactiveCalendarPi.test.ts` 和 `test/integration/gate03MobilePi.test.ts`，4 个文件共 20 项通过。

日历中断恢复用例使用 `node ./node_modules/vitest/vitest.mjs run --no-cache --maxWorkers=1 test/application/mobileProactiveHttp.test.ts test/application/proactiveSuggestionService.test.ts test/application/scheduler.test.ts test/integration/proactiveCalendarPi.test.ts` 验证，4 个文件共 59 项通过。

真实模型、华为页面和常驻时钟留同批验收。

#### 同类事项超过单轮限额

调度器先按事项版本查已有建议，再选本轮候选。待审阅、已接受、已忽略、已过期以及尚在稍后期的同版建议不占候选名额；稍后到期时重开原条目。日程与其他候选沿用同一规则，保留每类、每轮和每日预算。无数据迁移。

| 规则 | 验证 | 结果 |
| --- | --- | --- |
| 同一来源的旧建议不挡住后续事项 | 每类限额设为一条，首个收集项稍后，首个日程忽略，分别重开临时库后推进时钟 | 第二条如期入列，稍后到期重开原条目，已忽略日程未重开，日程未生成外部通知 |

`npm run typecheck` 通过。`node ./node_modules/vitest/vitest.mjs run --no-cache test/application/scheduler.test.ts test/integration/proactiveCalendarPi.test.ts test/integration/localReviewAcceptance.test.ts` 共 41 项通过。真实常驻调度留 GATE-10。

过期扫描逐条核对待处理和稍后中的提案及其来源版本。每类限额只用于挑选本轮新候选。保留期以及日历暂不可读时保留现有记录的规则继续生效。

| 规则 | 验证 | 结果 |
| --- | --- | --- |
| 先核对来源，再标记过期 | 生成一条合成事务建议，在原事务前加入 1,000 条同类事务，重开数据根后调度，再取消原事务 | 原建议首次保持原状态和版本。取消事务后，只有失去来源的建议标为过期 |

`node ./node_modules/vitest/vitest.mjs run --no-cache test/application/scheduler.test.ts test/application/proactiveSuggestionService.test.ts test/integration/proactiveCalendarPi.test.ts` 共 48 项通过。无数据迁移，真实常驻运行留 GATE-10。

<a id="course-mapping-fixed-evaluation"></a>

### 10.191 本机执行课程映射候选的固定评估（L0）

`personalAgentHost.js --check-course-mapping` 使用既有声明式解释器核对一份合成候选。报告包含输入文件 SHA-256、解析后映射摘要及七项验收结果。解释器把仅含空白的必填来源作为缺字段处理。无数据库迁移，手工评审可按文件摘要核对报告。

| 规则 | 验证 | 结果 |
| --- | --- | --- |
| 固定清单按实际结果判定 | 命令分别读取正确映射和把课程名映为课程编号的候选 | 正确候选七项通过；错误候选报告字段与缺值检查失败，退出码为 1 |
| 报告绑定输入版本 | 对命令读取的 UTF-8 候选文件独立计算 SHA-256 | 摘要一致，修改字段后摘要改变 |
| 候选只提供映射数据 | 合成候选添加自报通过和执行字段，合法合成标题含指令样文字 | 额外字段被拒，标题只随映射产生候选文本 |

`npm run typecheck` 与 `npm run build` 通过。使用 `node ./node_modules/vitest/vitest.mjs run --no-cache --testTimeout=30000` 定向运行 `test/application/declarativeMapping.test.ts`、`test/domain/declarativeMapping.test.ts`、`test/application/improvementEvaluation.test.ts` 和 `test/integration/personalAgentModelPreflight.test.ts`，4 个文件共 27 项通过。另用构建后的入口实际执行正反两份临时合成候选。

后续切片新增 `--record-course-mapping-check <config.json> <request.json> <candidate_id> <mapping.json>`：命令只打开宿主配置指定的私有数据根，重新登记请求时校验持久工作区，随后按已登记文件长度与 SHA-256 运行同一固定清单，并把结果写回候选审查记录。候选必须显式声明 `evaluation_kind: "course_mapping"`；普通单文件 JSON 仍走通用评估。列表、详情与批准入口统一要求通用证据和映射检查都存在且通过；映射检查缺失时详情为 `not_evaluated`，失败时列表、详情与批准都阻断。命令不读取工作区候选文件、不应用 diff、不批准、不激活。

| 规则 | 验证 | 结果 |
| --- | --- | --- |
| 只有显式课程映射候选进入固定检查 | 同时登记课程映射 JSON 和普通 JSON | 普通 JSON 通过通用评估与隔离后可直接批准，不要求映射检查 |
| 状态聚合一致 | 先登记通用证据，再记录通过或失败映射检查并重启 | 缺检查时列表与详情均为未评估；通过后审查就绪；失败后列表、详情与批准一致阻断 |
| 检查结果写入原候选台账 | 使用临时私有库和原请求重新构造服务 | 报告绑定候选摘要、文件 SHA-256 与检查时间，重启后可读取，其他文件版本返回 `object_version_conflict` |

`npm run typecheck` 通过。定向回归 `improvementCourseMapping.test.ts`、`declarativeMapping.test.ts` 与 `improvementReview.test.ts` 共 3 个文件、19 项通过。本批仍只登记审查证据；代码候选的真实 OS 隔离执行继续留 LATER-02。

#### 常驻宿主可从手机查看合成候选

`improvement_review_request_id` 绑定已登记的一个合成工作区。已配对手机从「改进候选」查看差异、权限变化与当前检查结果。宿主按现有评估清单读取台账，本机写回检查后刷新即可看到新版。只读入口沿用原方案的会话校验，无数据迁移。[宿主设置](PERSONAL_AGENT_HOST.md#本机验收课程映射候选)

| 规则 | 验证 | 结果 |
| --- | --- | --- |
| 手机只能查看指定的工作区 | 同一临时库登记两个合成工作区，分别用未登录和已配对手机查询 | 未登录被拒，已登录仅见指定候选，其他工作区的候选地址也不能访问 |
| 手机读取最新证据，审查决定留本机 | 宿主运行时从本机记录映射检查，然后读取详情并直接请求批准或退回 | 详情更新且显示差异，决定请求被拒。工作区台账和模型调用计数保持原值 |

`npm run typecheck` 与 `node ./node_modules/vitest/vitest.mjs run --no-cache test/application/improvementCourseMapping.test.ts test/application/mobileImprovementHttp.test.ts test/application/improvementCandidateService.test.ts test/integration/personalAgentHost.test.ts` 通过，定向共 36 项。真实手机、代码候选的隔离执行和正式启用仍待对应验收。

#### 从单个合成文件登记候选并保存检查

`--stage-course-mapping` 接受已声明的合成改进请求及点名的 UTF-8 JSON，使用唯一允许的新增路径生成完整差异。记录继续绑定原请求的基线和候选修订号。固定检查结果与候选在同一事务保存，无数据库迁移。

| 规则 | 验证 | 结果 |
| --- | --- | --- |
| 差异与原文件绑定 | 用无末尾换行的合成 JSON 独立核对文件摘要和生成差异，重开工作区重交 | 摘要和差异一致；精确重交取回原记录，同标识改字节返回冲突 |
| 固定检查失败保留候选 | 运行构建后的本机命令，分别传入正确映射和错误的课程字段映射 | 正确映射七项通过；错误映射进程退出码为 1，失败项仍可读取。候选均等待其余审查证据 |

`npm run typecheck`、`npm run build` 和 `node ./node_modules/vitest/vitest.mjs run --no-cache test/application/improvementCourseMapping.test.ts test/application/improvementCandidateService.test.ts test/application/improvementApproval.test.ts test/application/mobileImprovementHttp.test.ts` 通过，定向共 47 项。正式启用和代码候选隔离仍待验收。

<a id="mobile-unified-evidence"></a>

### 10.192 统一手机完成页的本次依据（2026-11-25，L0）

手机产品只保留一个「问 Pi」入口。公开或私密资料、模型出口、连接器授权和工具范围由宿主按任务处理；同一轮对话可以同时使用个人事务、群消息、文档、电脑文件和公开参考，用户不需要切换对话模式。完成页只把 Pi 实际创建或准备的对象放进「本次结果」，把宿主实际登记且可定位的读取来源合并到默认折叠的「本次依据」。

| 规则 | 验证 | 结果 |
| --- | --- | --- |
| 结果与依据分开 | 混合群消息、云文档、参考邮件、电脑文件和相关对话，并加入一份新草稿 | 草稿留在本次结果；五类读取来源只出现在一个本次依据列表 |
| 依据按实际读取登记 | 电脑文件由 Pi 工具登记，模型答复正文不参与来源解析 | 文件出现在本次依据；答复中的相似文字不会创建新链接 |
| 来源失效仍保留答复 | 历史对话被清除、来源版本变化或对象删除 | 原答复仍可读，失效依据显示对应状态，不自动跳到新版本 |
| 用户只面对一个入口 | 合成首页包含待处理、提案和最近记录 | 页面没有公开对话、私密对话或对话模式选择 |

本次只调整页面组织和文案，批准、派发、核对、连接器调用、权限判断与宿主来源登记语义均未改变。无数据库迁移。`npm run typecheck` 通过；定向运行 `mobileWorkspaceUi`、`privateRequestHistoryAgentService`、`mobileAgentRequestHttp`、`gate03MobilePi`、`personalAgentHost` 与 `privatePcFiles`，6 个文件共 74 项通过、1 项因 Windows 目录联接权限跳过。真实华为显示、飞书权限、邮箱和电脑目录边界留统一验收。

## 11. E1-f：MCP 与 Skills 管理（后续新增）

| 项目 | MCP 注册项 | Skill 注册项 |
|---|---|---|
| 固定身份 | server id/version、审核来源、内容/构建 hash、协议版本 | skill id/version、来源、内容 hash、审核状态 |
| 范围 | transport、固定命令或 origin、tool allowlist、lane、数据类别、超时/响应上限 | 允许 lane、用途、固定文件清单、依赖和内容大小 |
| 执行 | public 仅显式工具；private 经类型化 adapter 调用，不暴露通用工具目录 | 仅获准知识文本；执行步骤仍经 host 工具，脚本不自动运行 |
| 秘密 | 认证代理或受限连接器回调；子进程环境逐键构造，不继承宿主全部环境 | 禁止存储账户、凭据或一次性许可 |
| 版本变化 | hash/tool schema/目标变化转待审，现有在途请求保留版本关联 | 内容变化重新审查，新 run 才加载新版本 |
| 生命周期 | 显式 start/stop、连接数/重试有界、失败不换另一个 server 重发写 | 固定运行快照、无目录自动发现、禁用不重写历史 |

资源管理页至少支持查看、校验、批准启用、禁用、版本差异和诊断。离线查看/校验、public 只读运行时接缝、版本差异、就绪诊断、A 级 public Skill 本机激活、public MCP 本机启用、public 传输显式启停与只读工具调用接缝已由 E1-f-1/2/3/4/5/6 与 NEXT-09 切片 1/2（§10.20、§10.21）完成；private Skill 的固定快照、用途与出口边界已由 NEXT-10 切片 1 完成（§10.25），只读边界视图与本机校验入口已由切片 2 接入工作台（§10.26），切片 3 又把快照绑定到已审查的 private Skill 目录（§10.27），但真实目录读取、桌面导入、真实模型加载与脚本执行仍需后续，private ResourceLoader 仍保持空，直到独立数据出口设计与测试通过。Skill 或 MCP 停用只影响后续载入/调用，在途外部写仍需核对，不能承诺可撤回。

开发用 Qoder MCP/Skills 与产品 registry 是两套配置，禁止自动导入桌面会话中的工具或认证状态。NEXT-09 现支持宿主显式配置 private MCP，并通过固定 `read_private_mcp` 工具向 private Pi 提供已登记白名单；这不等同于加载桌面 MCP 或开放通用发现。

未完成部分见路线图 **NEXT-09/NEXT-10**（真实 public MCP 进程/网络执行与握手、private Skill 的真实来源与加载）；资源升级缺陷先处理 **AUDIT-07**。**NEXT-09** 的生命周期与只读调用接缝已完成离线切片（§10.20、§10.21），**NEXT-10** 的快照、用途与出口边界已完成离线切片（§10.25），只读视图与本机校验已接入工作台（§10.26），快照已绑定到 private Skill 目录（§10.27），余下为真实执行、真实握手与真实目录/模型加载。

<details>
<summary>展开 E1-f 已实施记录与验收证据</summary>

### 11.1 E1-f-1：离线 MCP/Skill 目录清单与校验（2026-11-15，已实施）

实现文件：

- `contracts/resources.ts`：`ResourceCatalogEntry`（`mcp_server` / `skill`）、`CatalogResourceSummary` 与严格 schema；MCP 首个实现只登记 `public`，stdio 必须给绝对命令且禁止同时声明 origin，https 必须给固定 HTTPS origin 且禁止携带命令；Skill 使用相对 POSIX 文件路径、逐文件摘要与长度、声明总字节上限。
- `application/resourceCatalog.ts`：构造时解析并复核跨字段范围（重复工具/数据类别/文件/依赖、自依赖、总字节超限、重复 `kind + resource_id + version`），随后冻结；`list()` 只返回按 kind/id/version 排序的安全摘要。
- `application/workbenchService.ts`：新增 `listResources` 与 `getResourcesPage`，均要求工作台已解锁并绑定 actor；`services.ts` 允许组合根注入 `ResourceCatalog`，缺省为空目录。
- `application/workbenchPage.ts`：新增只读 `renderResourcesPage`，无脚本、表单或外部资源，文本一律转义。
- `ports/logger.ts`：新增命令名 `getWorkbenchResources`。
- `test/application/resourceCatalog.test.ts`（13 项）。

行为边界：

- 只登记宿主显式提供的候选清单；不扫描目录、不导入桌面会话、不自动发现、不启动 MCP、不读取 Skill 文件、不执行脚本。
- `review_state` 固定为 `unreviewed`；登记不等于批准启用，本切片不提供批准、禁用、版本差异或诊断入口。
- 摘要不复制命令参数、固定 origin、来源、用途、文件路径、依赖清单或任何秘密字段；schema 拒绝额外字段。
- MCP 只接受 `public`，private 目录仍为空；Skill 可以登记 private 知识资源，但不加载内容、不执行步骤。
- 本切片无 schema 变化（当时 `DOMAIN_DB_SCHEMA_VERSION` 为 **20**；当前为 **21**，见 11.5）；不打开生产数据根，不产生网络请求。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- `npm test -- test/application/resourceCatalog.test.ts`：1 文件、13 项通过。
- `npm test`：78 文件、731 项通过、1 项跳过，共 732 项。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 显式离线清单 | 构造参数 + 严格 schema | 合法 stdio MCP 与 Skill 生成排序摘要 | 通过 / L0；无目录扫描 |
| 摘要不泄漏 | 只复制 id/version/lane/计数/hash | 命令、参数、来源、用途、路径 canary 不在 JSON 或页面 | 通过 / L0 |
| MCP 范围 | public + stdio 绝对命令或固定 HTTPS origin | private lane、相对命令、命令+origin、http/凭据/路径/通配符 origin 均拒绝 | 通过 / L0 |
| Skill 范围 | 相对 POSIX 路径、逐文件摘要/长度、总上限 | 绝对/穿越/反斜杠/重复文件、超限、重复或自依赖拒绝 | 通过 / L0 |
| 重复登记不静默替换 | `kind + id + version` 键 | 重复 → `precondition_failed`；不同版本允许 | 通过 / L0 |
| 工作台只读与身份 | `listResources` / `getResourcesPage` | 未解锁 `unauthenticated`；错 actor `actor_mismatch` | 通过 / L0；本切片无启用/禁用（Skill 见 11.5） |
| 页面安全 | `renderResourcesPage` | 锁定 401 无资源标识；解锁 200 含 `Resources`，无脚本/外链 | 通过 / L0 |
| 空目录 | 缺省 `new ResourceCatalog([])` | 页面显示“无已登记资源” | 通过 / L0 |
| 无 schema 变化 | 不新增表或字段 | 类型检查、构建与全量回归 | 通过 / L0 |

### 11.2 E1-f-2：public 只读 MCP 与合成知识 Skill 的离线运行时接缝（2026-11-15，已实施）

实现文件：

- `contracts/resources.ts`：新增 `callPublicMcpToolInputSchema`（工具名命中 `TOOL_NAME_PATTERN`，参数只允许标量或标量数组、≤32 个键、单字符串 ≤512 字符且不含 NUL）、`skillLoadInputSchema`、`PublicMcpToolResult`、`SkillLoadResult`（`loaded` / 带稳定原因的 `rejected`）、`McpRuntimeDescriptor`、`SkillRuntimeDescriptor`、`ResourceRuntimeSummary`。
- `ports/resourceRuntime.ts`：新增窄端口 `PublicMcpReadOnlyClient`（单方法 `call`）、`SkillContentSource`（单方法 `read`）与 `ResourceRuntimePorts`；端口键固定为 `kind:resource_id@version`，必须与目录登记完全一致。
- `application/resourceRuntime.ts`：新增 `ResourceRuntime`。`list()` 只根据宿主是否注入对应端口报告 `configured` / `unavailable`，不调用端口；`callPublicMcp()` 先复核目录命中、`public` lane、工具白名单与参数大小，再经注入端口调用；`loadSkill()` 只接受 `public` Skill，逐文件复核 UTF-8 字节长度与 SHA-256，按目录顺序拼接合成知识。
- `application/resourceCatalog.ts`：新增只读 `findMcp` / `findSkill`，只返回运行时所需的 descriptor（不含命令、origin、source、文件文本）。
- `application/workbenchService.ts`：新增 `callPublicMcp`、`loadSkill`、`listResourceRuntime`；资源页追加“运行时 已装配/未装配”。
- `application/services.ts`：组合根只创建一次目录，并以 `options.resourcePorts ?? {}` 构造运行时；缺省不装配任何端口。
- `ports/logger.ts`：新增命令名 `callPublicMcpTool`、`loadSkillSnapshot`。
- `test/application/resourceRuntime.test.ts`（10 项）。

行为边界：

- 仍不启动 MCP 进程、不打开网络、不读取真实文件、不执行 Skill 步骤；stdio/https 仅保留目录声明用途，本切片没有对应适配器。
- `public` 是所有运行时调用的硬门：private MCP 无法登记，private Skill 即使登记也返回 `forbidden`；private `ResourceLoader` 仍为空。
- MCP 工具必须命中目录 allowlist；参数序列化后上限 16 KB，超时使用目录 `timeout_ms`（超时只报 `deadline_exceeded`，不重试、不换资源），响应必须为字符串且不超过目录 `max_response_bytes`，否则 `connector_response_invalid`。
- Skill 校验失败依次映射为 `duplicate_file`、`missing_file`、`length_mismatch`、`digest_mismatch`、`unexpected_file`；成功结果只在调用方进程内使用，不写入日志、快照或工作台页面。
- 本切片的目录与运行时本身不代表批准启用，也不提供启用/禁用、版本差异或诊断入口；public Skill 的本机激活与禁用见 11.5。
- 本切片无 schema 变化（当时 `DOMAIN_DB_SCHEMA_VERSION` 为 **20**；当前为 **21**，见 11.5）；不打开生产数据根。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- `npm test -- test/application/resourceRuntime.test.ts test/application/resourceCatalog.test.ts`：2 文件、23 项通过。
- `npm test`：79 文件、741 项通过、1 项跳过，共 742 项。本切片新增 1 文件、10 项。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 只调用已登记 public 工具 | 目录命中 + `public` lane + allowlist | 白名单工具成功；目录外工具 `scope_denied`；未登记资源 `precondition_failed` | 通过 / L0；端口调用 0 |
| 端口必须显式注入 | `ResourceRuntimePorts` 键 `${kind}:${id}@${version}` | 缺少端口 → `connector_unavailable`；资源页显示“未装配” | 通过 / L0；缺省无自动发现 |
| 参数与响应有界 | 16 KB 请求、目录超时与响应字节上限 | 超限 `payload_too_large` 且 0 调用；非法类型/额外字段 `invalid_request`；超长响应 `connector_response_invalid` | 通过 / L0 |
| 结果未知不重试 | `withTimeout` + 单次端口调用 | 永不返回的端口 → `deadline_exceeded`，调用 1 次 | 通过 / L0 |
| Skill 固定快照校验 | 逐文件长度 + SHA-256 + 路径集合比对 | 正向载入；重复/缺失/长度/摘要/多余文件映射到稳定原因 | 通过 / L0 |
| private 不加载 | lane 硬门 | private Skill → `forbidden`，源读取 0 次；private MCP 无法登记 | 通过 / L0 |
| 内容不落外围 | 结果只在本地；日志只记命令与代码 | 响应/技能正文 canary 不在日志或资源页；页面无脚本/外链 | 通过 / L0 |
| 工作台身份边界 | `listResourceRuntime` / `callPublicMcp` / `loadSkill` | 未解锁 `unauthenticated`；错 actor `actor_mismatch`；锁定页 401 无标识 | 通过 / L0 |
| 无 schema 变化 | 不新增表或字段 | 类型检查、构建与全量回归 | 通过 / L0 |

### 11.3 E1-f-3：离线版本差异（2026-11-15，已实施）

实现文件：

- `contracts/resources.ts`：新增 `resourceVersionDiffInputSchema`（`kind` / `resource_id` / `from_version` / `to_version` 严格对象）、`ResourceVersionChange` 稳定变更码联合与 `ResourceVersionDiff`。
- `application/resourceCatalog.ts`：新增只读 `diff(kind, id, fromVersion, toVersion)`；同版本 `invalid_request`，任一版本未登记 `precondition_failed`。
- `application/workbenchService.ts`：新增 `compareResourceVersions` / `getResourceComparisonPage`，要求已解锁并绑定 actor，命令名 `compareResourceVersions`。
- `application/workbenchPage.ts`：新增只读差异页，仅显示变更码与安全值。
- `ports/logger.ts`：新增命令名 `compareResourceVersions`。
- `test/application/resourceVersionDiff.test.ts`（6 项）。

行为边界：

- 只比较目录中已登记的两个版本；不读取运行时端口、不启动 MCP、不读取 Skill 文件、不产生网络请求。
- MCP 差异覆盖内容摘要、transport、协议版本、命令是否变化、origin 是否变化、工具增删、数据类别增删、超时与响应上限；命令路径/参数与 origin 地址不进入结果。
- Skill 差异覆盖内容摘要、lane、用途是否变化、文件新增/移除/修改计数、依赖增删计数与内容上限；用途正文、文件路径和依赖标识不进入结果。
- 差异存在只表示需要重新审查；空差异也不代表批准启用、运行时可用或版本已被采用。
- 本切片无 schema 变化（当时 `DOMAIN_DB_SCHEMA_VERSION` 为 **20**；当前为 **21**，见 11.5）；不打开生产数据根。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- `npm test -- test/application/resourceVersionDiff.test.ts`：1 文件、6 项通过。
- `npm test`：80 文件、747 项通过、1 项跳过，共 748 项。本切片新增 1 文件、6 项。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 两个已登记版本可比较 | 目录 `diff` + 严格输入 | MCP/Skill 正向差异；同版本 `invalid_request`；缺失/错 kind `precondition_failed` | 通过 / L0 |
| MCP 范围变化可审查 | 稳定变更码 | transport/协议/命令/origin/工具/类别/超时/上限差异 | 通过 / L0；不显示命令与 origin |
| Skill 内容变化可审查 | 计数与布尔变更码 | lane/用途/文件/依赖/上限差异 | 通过 / L0；不显示正文与路径 |
| 无变化不误报 | 逐字段比较 | 配置相同仅版本不同 → 空差异、`review_required=false` | 通过 / L0 |
| 差异不泄露受限字段 | 只输出变更码与安全值 | 来源、命令、参数、origin、用途、路径、依赖 canary 不在 JSON 或页面 | 通过 / L0 |
| 工作台身份边界 | `compareResourceVersions` / 页面 | 未解锁 `unauthenticated`；错 actor `actor_mismatch`；锁定页 401 无标识 | 通过 / L0 |
| 页面安全 | `renderResourceComparisonPage` | 无脚本/外链；显示版本与工具增删 | 通过 / L0 |
| 无 schema 变化 | 不新增表或字段 | 类型检查、构建与全量回归 | 通过 / L0 |

### 11.4 E1-f-4：资源就绪诊断（2026-11-15，已实施）

实现文件：

- `contracts/resources.ts`：新增 `RESOURCE_DIAGNOSTIC_CODES`（`review_pending` / `runtime_unavailable` / `private_lane_load_disabled` / `version_choice_required`）、`ResourceDiagnostic`、`ResourceDiagnosticsSummary` 与 `ResourceDiagnostics`。E1-f-5 起摘要字段拆为 `mcp_activation_supported: false` 与 `skill_activation_supported: true`；E1-f-6 起 `mcp_activation_supported` 转为 `true`（仅表示 public MCP 可经本机台账启用，不表示有真实进程或传输）。
- `application/resourceRuntime.ts`：新增 `diagnose(actor)`。先经 `list(actor)` 取端口装配状态，再按目录排序逐项生成问题；`version_count` 按 `kind + resource_id` 分组统计。
- `application/workbenchService.ts`：新增 `diagnoseResources`（要求已解锁并绑定 actor，命令名 `diagnoseResources`）与 `getResourceDiagnosticsPage`。
- `application/workbenchPage.ts`：新增只读 `renderResourceDiagnosticsPage`，只显示计数与问题标签。
- `ports/logger.ts`：新增命令名 `diagnoseResources`。
- `test/application/resourceDiagnostics.test.ts`（4 项）。

行为边界：

- 只读诊断：汇总资源总数、MCP/Skill 数量、端口已装配/未装配数、待审查数与逐资源问题；不调用端口、不启动 MCP、不读取 Skill 文件、不产生网络请求。
- 问题码固定顺序 `review_pending` → `runtime_unavailable` → `private_lane_load_disabled` → `version_choice_required`。当前尚无审查/批准流程，所有登记项都是 `review_pending`；private Skill 即使注入了端口也标 `private_lane_load_disabled`。
- `version_count > 1` 时每个版本都提示 `version_choice_required`；诊断不替用户选择或切换版本。
- 诊断不提供 MCP 启用/禁用入口；public Skill 与 public MCP 的激活分别由 E1-f-5 / E1-f-6 独立台账与本机工作台入口承载（激活记录、批准绑定、CAS/generation），诊断只标记能力字段，不写台账、不读取 Skill 内容、不调用 MCP。真实 MCP 进程/传输与 private Skill 加载仍需后续设计。
- 结果不含命令、origin、来源、用途正文、文件路径、依赖或内容；页面无脚本/外链，锁定页 401 不含资源标识或计数。
- E1-f-4 本身不新增表或字段；当前库版本为 **23**（E1-f-5 时为 **21**，E1-f-6 提升到 **23**）。不打开生产数据根。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- `npm test -- test/application/resourceDiagnostics.test.ts`：1 文件、4 项通过。
- `npm test`：81 文件、751 项通过、1 项跳过，共 752 项。本切片新增 1 文件、4 项。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 只读诊断不触发资源 | `diagnose` 只读目录摘要与端口存在性 | 诊断期间不调用端口；响应/正文 canary 不在结果或页面 | 通过 / L0 |
| 问题码稳定可审查 | 固定顺序问题码 | 双版本 MCP、未装配端口、private Skill 分别出现对应标签 | 通过 / L0 |
| 多版本需显式选择 | 按 `kind + id` 统计 `version_count` | 两个版本均标 `version_choice_required` | 通过 / L0 |
| 不冒充启用 | `mcp_activation_supported: false` 与页面常量（E1-f-6 起该字段为 `true`，仅指本机台账） | 页面显示 MCP 启停未提供、Skill 激活见激活页 | 通过 / L0 |
| 空目录与计数 | 目录排序 + 汇总 | 空目录全零、页面显示“无” | 通过 / L0 |
| 工作台身份边界 | `diagnoseResources` / 页面 | 未解锁 `unauthenticated`；错 actor `actor_mismatch`；锁定页 401 无标识 | 通过 / L0 |
| 页面安全 | `renderResourceDiagnosticsPage` | 无脚本/外链；来源、命令、用途、路径 canary 不在页面 | 通过 / L0 |
| 无 schema 变化 | 不新增表或字段 | 类型检查、构建与全量回归 | 通过 / L0 |

### 11.5 E1-f-5：A 级 public Skill 本机激活台账（2026-11-15，已实施）

实现文件：

- `contracts/resources.ts`：新增 `RESOURCE_ACTIVATION_STATES`、`resourceActivateInputSchema` / `resourceDisableInputSchema`、`ResourceActivationRecord` / `ResourceActivationView`；`SkillRuntimeDescriptor` 增加目录 `content_digest`；诊断摘要拆为 `mcp_activation_supported: false` 与 `skill_activation_supported: true`（E1-f-6 起前者为 `true`）。
- `ports/resourceRuntime.ts`：新增 `ResourceActivationLookup`；`ports/domainStore.ts` 增加激活记录的查、列与 CAS 保存；`contracts/common.ts` 将 `DOMAIN_DB_SCHEMA_VERSION` 提升到 **21**。
- `infrastructure/sqlite/migrations.ts`：v21 新增 `resource_activations`（`kind + resource_id` 主键，`state` / `generation` / 摘要 / 批准绑定），并按 `updated_at` 建索引；`rows.ts` 增加行映射，事务内实现 CAS 写入。
- `application/resourceActivation.ts`：新增 `ResourceActivationService`；激活绑定目录摘要与 `expected_generation`，重复启用/停用为幂等读；MCP 与 private Skill 拒绝。
- `application/resourceRuntime.ts`：`loadSkill` 在 public 检查后、读取端口前校验激活记录；未启用、已禁用、版本或摘要不符均 `precondition_failed`，不读取端口。
- `application/resourceCatalog.ts` / `application/services.ts`：运行时描述符携带 `content_digest`；组合根构造单一激活服务并同时注入工作台与运行时。
- `application/workbenchService.ts` / `workbenchPage.ts` / `ports/logger.ts`：新增 `activateResource`、`disableResource`、`listResourceActivations`、`getResourceActivationsPage` 与只读页面。
- `test/application/resourceActivation.test.ts`（8 项）；`resourceRuntime` / `resourceDiagnostics` 测试与 4 个迁移测试随 v21 更新。

行为边界：

- 本切片只有 `public` Skill 进入离线激活台账；MCP 属 C 级宿主变更、private Skill 仍禁止加载，二者返回 `forbidden`，不落台账。E1-f-6 起 public MCP 也进入同一台账（以 `kind: "mcp_server"` 显式区分），private MCP 与 private Skill 仍 `forbidden`。
- 激活输入必须携带目录 `content_digest`：与目录不一致 `payload_digest_mismatch`，未登记 `precondition_failed`；批准绑定版本、摘要、actor、generation 与时间。
- 每个 `kind + resource_id` 只保留当前一行，`generation` 从 1 单调递增；`expected_generation` 不符返回 `revision_conflict`。同 active 版本同摘要重复启用、同 disabled 重复停用是幂等读，不递增 generation、不改批准时间；目录版本或摘要变化时，旧记录在视图中显示为未启用。
- `loadSkill` 只接受 active 且版本、摘要均匹配的记录；停用后新的载入立即失败，但已产生的上下文与外部效果不在本切片撤回范围。
- 激活/停用/列示只读写本地台账：不启动 MCP 进程、不读取 Skill 文件、不执行步骤、不产生网络请求；页面不显示摘要、内容、来源、用途或文件路径。
- schema 由 v20 升至 v21，使用向前迁移并保留既有表；旧程序不打开 v21，回退需先恢复 v20 副本。无真实账户、真实 Skill 或外部写授权变化。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- `npm test -- test/application/resourceActivation.test.ts test/application/resourceRuntime.test.ts test/application/resourceDiagnostics.test.ts`：3 文件、22 项通过。
- `npm test`：82 文件、759 项通过、1 项跳过，共 760 项。本切片新增 1 文件、8 项；4 个既有迁移测试的 schema 断言更新到 v21。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 批准绑定目录内容 | 激活校验 `content_digest` | 摘要不符 `payload_digest_mismatch` 且不落台账 | 通过 / L0 |
| 只启用 public Skill | 目录 lane 与 kind 校验 | MCP / private `forbidden`；缺失资源 `precondition_failed` | 通过 / L0 |
| 并发状态可审查 | 单调 generation + CAS | 旧 expected 启用/停用 `revision_conflict` | 通过 / L0 |
| 重复请求幂等 | 同 active / disabled 直接返回当前记录 | 重放不递增 generation，批准时间不变 | 通过 / L0 |
| 停用门控载入 | `loadSkill` 在读端口前校验台账 | 未启用/停用 `precondition_failed`，文本源调用为 0 | 通过 / L0 |
| 记录与目录一致 | 运行时校验版本与摘要 | 注入错摘要/错版本记录时拒绝，不读端口 | 通过 / L0 |
| 跨重启保留 | v21 迁移 + 同一数据根重开 | 状态与 generation 保留，后续停用递增到 2 | 通过 / L0 |
| 身份边界与页面安全 | 工作台四个入口与只读页 | 未解锁 `unauthenticated`、错 actor `actor_mismatch`；锁定页 401 无标识；无摘要/内容 canary | 通过 / L0 |
| 无真实副作用 | 仅本地台账与内存文本源 | 不启动进程、不读文件、无网络；日志仅命令名 | 通过 / L0 |

### 11.6 E1-f-6：public MCP 本机启用/停用台账与 `callPublicMcp` 启用门（2026-11-15，已实施）

实现文件：

- `contracts/resources.ts`：新增 `RESOURCE_ACTIVATION_KINDS`（`skill` / `mcp_server`）与 `ResourceActivationKind`；激活/停用输入增加可选 `kind`（缺省 `skill`，保持旧调用兼容），MCP 必须显式传 `mcp_server`；`McpRuntimeDescriptor` 增加目录 `content_digest`；诊断摘要 `mcp_activation_supported` 转为 `true`。
- `contracts/common.ts`：`DOMAIN_DB_SCHEMA_VERSION` 提升到 **23**。
- `infrastructure/sqlite/migrations.ts`：v23 重建 `resource_activations`，`kind` 的 CHECK 扩为 `('skill', 'mcp_server')`，按原主键 `(kind, resource_id)` 逐行复制后改名，保留 `updated_at` 索引；SQLite 不能就地修改 CHECK，故采用重建而非新增列。
- `infrastructure/sqlite/rows.ts`：行映射按 `RESOURCE_ACTIVATION_KINDS` 读取 `kind`，不再硬编码 `skill`。
- `application/resourceCatalog.ts`：`findMcp` 的冻结描述符携带 `content_digest`，与 Skill 一致地用于摘要绑定。
- `application/resourceActivation.ts`：`resolveBinding` 按 kind 分派到 `findSkill` / `findMcp`，两者都只允许 `public` lane（private 返回 `forbidden`）；`activate` / `disable` / `find` 全部按 kind 操作；`list()` 遍历目录中所有 MCP 与 Skill，按 `kind + resource_id` 合并台账，版本或摘要漂移显示为未启用（generation 0）。
- `application/resourceRuntime.ts`：`callPublicMcp` 在目录、lane、工具白名单校验之后、端口查找与调用之前，要求存在 `active` 且版本与摘要均匹配的台账记录；缺失/停用/漂移一律 `precondition_failed`（"MCP 未启用或已禁用"），端口调用计数保持 0。
- `application/workbenchPage.ts`：激活页按 `MCP servers` / `Skills` 分组展示；诊断页改为提示"MCP 与 Skill 激活见激活页"。
- `test/application/resourceActivation.test.ts`（10 项，新增 2 项）、`resourceRuntime.test.ts`（11 项，新增 1 项）、`resourceDiagnostics.test.ts`（4 项更新），以及 `feishuInbound` / `observationIngest` / `webAuthnDevice` / `webAuthnLogin` / `legacySocialSchema` 5 个迁移测试随 v23 更新。

行为边界：

- 只有 `public` MCP 可进入本机台账；private MCP 与 private Skill 均 `forbidden`，不落记录。MCP 启用只表示允许调用宿主注入的只读运行时替身，不等于启动进程、建立传输、读取配置或加载工具目录。
- 启用输入必须携带目录 `content_digest`：不符为 `payload_digest_mismatch`，未登记为 `precondition_failed`；未带 `kind` 的旧调用按 Skill 解释，因此用 MCP 标识但不带 kind 会被判为未登记，避免错把 MCP 当作 Skill。
- 每个 `kind + resource_id` 只保留一行，`generation` 单调递增，`expected_generation` 不符为 `revision_conflict`；同 active 同摘要重复启用、同 disabled 重复停用为幂等读，不递增 generation、不改批准时间。
- 停用只门控后续调用：已在进行中的调用、已产生的上下文与外部效果不在撤回范围；台账不记录命令、origin、来源、用途正文、文件路径或内容。
- 不新增批准模型、不改能力门、不产生网络或子进程；`model_calls` 恒为 0。schema 由 v22 升至 v23，使用向前迁移保留既有行；旧程序不打开 v23，回退需先恢复 v22 副本。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过（`tsc -p tsconfig.build.json`）。
- `npx vitest run test/application/resourceActivation.test.ts test/application/resourceRuntime.test.ts test/application/resourceDiagnostics.test.ts`：3 文件、25 项通过。
- `npx vitest run test/application/feishuInbound.test.ts test/application/observationIngest.test.ts test/application/webAuthnDevice.test.ts test/application/webAuthnLogin.test.ts test/application/legacySocialSchema.test.ts`：5 文件、36 项通过。
- `npm test`：102 文件、976 项通过、1 项跳过，共 977 项。本切片未新增文件，新增 3 项并更新既有用例。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| MCP 启停可审查 | 复用 `resource_activations`，kind 扩为 `mcp_server` | 启用 → 重放幂等 → 重开库 → 停用 → 再启用，generation 递增 | 通过 / L0 |
| 未启用不得调用 | `callPublicMcp` 在端口前校验台账 | 未启用时端口调用为 0；启用后 1 次；停用后再调用仍为 1 | 通过 / L0 |
| 绑定目录内容与版本 | 启用校验 `content_digest`，运行时再校验版本/摘要 | 错摘要 `payload_digest_mismatch`；漂移后视图为未启用 | 通过 / L0 |
| 只启用 public MCP | 目录 lane 校验 | private MCP / private Skill `forbidden`，不落台账 | 通过 / L0 |
| 旧调用兼容 | `kind` 可选、缺省 `skill` | 不带 kind 的 MCP 标识 `precondition_failed`，旧 Skill 用例全部通过 | 通过 / L0 |
| 并发状态可审查 | 单调 generation + CAS | 旧 expected 启用/停用 `revision_conflict` | 通过 / L0 |
| 跨重启保留 | v23 重建表并复制既有行 | 旧 v22 数据行在重开后仍可读，主键与索引保留 | 通过 / L0 |
| 页面与身份边界 | 激活页分组、诊断页提示 | 未解锁 `unauthenticated`、错 actor `actor_mismatch`；页面无摘要/命令/来源 canary | 通过 / L0 |
| 无真实副作用 | 仅本地台账与注入替身 | 不启动进程、不建连接、不读文件、无网络；日志仅命令名 | 通过 / L0 |

</details>

## 12. E1-g：长期运行与主动性完善（后续）

- 优先为 live soak 注入计时接缝，覆盖睡眠后 deadline 先到、gap 停止、关闭落盘失败；补单实例与重复运行证据目录策略。E1-g-1 已完成。
- 在现有 `SchedulerService` 上连接已批准的只读来源；配置轮询条数/频率、模型与通知预算、静默时区、撤销和 backpressure。E1-g-2 已完成只读来源轮询、频率、撤销与容量 backpressure；NEXT-07 切片 4 已补可选的端口错误退避重试（见 10.8）；模型预算尚无已接入模型；通知预算与静默时区由既有自动化策略负责，死信提醒的静默时段/每日预算已由 NEXT-07 切片 5 补齐（见 10.9）；常驻唤醒仍未实现。

未完成部分见路线图 **NEXT-06** 的本地模型/OS 定时唤醒部分（确定性回顾、计数摘要投递、手机只读回顾页与宿主调度 tick 已完成，见 10.16–10.19）、**GATE-04/GATE-10**（真实来源轮询与有界长时验收）；单实例缺陷先处理 **AUDIT-08**。

<details>
<summary>展开 E1-g 已实施记录与验收证据</summary>

### 12.1 E1-g-1：live soak 计时接缝与单实例证据策略（2026-11-15，已实施）

实现文件：

- `ports/soakRuntime.ts`：`SoakRuntime` 只服务 soak 运行器，提供墙钟毫秒、间隔/一次性定时器、停止信号登记、RSS 读数、进程存活判断、原子写与删除；不暴露网络、子进程或自启动能力。
- `infrastructure/systemSoakRuntime.ts`：系统实现绑定真实 `Date.now`、`setInterval`/`setTimeout`、SIGINT/SIGTERM、`process.kill(pid, 0)` 与临时文件 + rename 写入。
- `entries/r10LiveSoak.ts`：`runLiveSoak` 接受可选 `runtime`（缺省系统实现），时间、定时器、信号、内存、落盘与清理全部改经该接缝；报告新增 `run_id` 与 `shutdown_degraded`。

行为边界：

- 单实例：启动前读取 `soak.pid`，若指向仍存活且非本进程的 pid，则在打开数据库前拒绝（`soak already running`）；陈旧 pid 被替换。退出时只删除内容仍等于本进程 pid 的文件，不误删并发实例写入的新 pid。
- 睡眠后 deadline 先到：deadline 回调直接停止，不补 tick；停止时补一次尾部 gap 观测，超过 `max(3×tick, 30s)` 记 gap，因此睡眠越过窗口的运行会标记 `continuity_ok=false` 而不是伪装连续。tick 内超过 5 分钟仍按 `stop_reason="gap"` 停止。
- 关闭落盘失败：report、health 与按次证据副本分别捕获写入错误，设置 `shutdown_degraded=true` 并写安全日志 `soak.persist_failed`；停止流程仍在 `finally` 中清除定时器、注销信号、关闭 store 并清理自有 pid/stop，不会挂起。CLI 在降级、连续失败上限或 gap 时返回非零。
- 证据目录：每次运行写 `runs/<run_id>.json`（`run_id` 由既有 `IdGenerator` 生成），保留最近 20 份并按文件名删除更旧副本；`report.json` 与 `health.json` 仍是最近一次指针。证据只含计数、时间、状态与 RSS，不含正文或路径。
- 不改变 schema（仍为 **22**）、调度语义、通知或业务连接器；没有真实推送、HTTP 监听、模型调用或常驻自启动。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过（`tsc -p tsconfig.build.json`）。
- `npx vitest run test/entries/r10LiveSoak.test.ts`：1 文件、8 项通过（2 项真实计时回归 + 6 项注入运行时用例）。
- `npx vitest run test/entries/r10Soak.test.ts`：1 文件、1 项通过（合成 3 天 soak 未回归）。
- `npm test`：99 文件、916 项通过、1 项跳过，共 917 项。本切片新增 6 项，未新增文件。
- `git diff --check`：通过，仅有既有 Git 行尾转换提示。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 计时可确定性验证 | `SoakRuntime` + 系统适配器 | 注入 fake 时间/定时器后手动推进 deadline 与 tick | 通过 / L0；默认仍是真实运行时 |
| 睡眠后 deadline 先到 | deadline 停止 + 停止时尾部 gap 观测 | 跳跃 10 分钟后触发 deadline | 通过 / L0；不补 tick，`ticks=1`、`gaps=1`、不连续 |
| 时间断层停止 | 既有 5 分钟 gap 规则改经注入时钟 | 跳跃 6 分钟后触发一次 tick | 通过 / L0；`stop_reason=gap`，证据保留 |
| 关闭落盘失败不挂起 | report/health/证据写入分别捕获并降级 | 注入 report+health 失败、单独证据失败 | 通过 / L0；仍清理控制文件并返回报告 |
| 单实例与 pid 归属 | 启动前存活检查、只清理自有 pid | 存活 pid 拒绝；陈旧 pid 替换；运行中改写 pid 不被删除 | 通过 / L0；跨用户/容器 pid 语义未验证 |
| 重复运行证据 | `runs/<run_id>.json` + 保留 20 份 | 预置 25 份后运行一次 | 通过 / L0；只按文件名淘汰，不校验内容 |
| 无 schema/业务副作用 | 仅入口与运行时端口 | 全量回归与既有 soak | 通过 / L0；无网络、模型、连接器或真实常驻 |

### 12.2 E1-g-2：宿主触发的来源轮询调度与 backpressure（2026-11-15，已实施）

实现文件：

- `contracts/sourceSchedule.ts`：`SourcePollSchedule`（绑定 + 间隔）、`SourcePollOutcome`（polled/skipped/error）、`SourceCapacitySnapshot`；只含计数、稳定码与下一次时间，不含正文。
- `application/scheduledSourceRunner.ts`：把 E1-e-2 `ObservationPollingService` 与既有 `SchedulerService` 串成宿主触发的一轮；不创建 timer、不发现来源、不重试、不调用模型。
- `application/services.ts`：新增 `createScheduledSourceRunner`。
- `ports/logger.ts`：新增 `runScheduledSources` 命令名与 `source.run`、`source.poll_failed` 安全事件。

行为边界：

- 顺序：先按频率轮询来源，再运行一次调度 tick；同一轮新受理的收集项立即进入候选生成，仍受既有静默时段、每日预算与容量规则约束。
- 频率：每个来源的 `next_poll_at` 只存进程内，默认首轮立即轮询；成功后等待 `poll_interval_ms`（1 秒–24 小时）再轮询。重启后重新轮询并由持久回执去重。单轮最多轮询 4 个来源（1–16 可配），批次条数仍由 E1-e-2 的 `maxItemsPerPoll` 限制。
- 撤销：绑定不存在，或宿主在 `enabled_binding_ids` 中排除该来源，则不调用轮询器并记 `revoked`；运行中绑定消失（`forbidden`）同样按撤销处理，不换来源、不自动恢复。
- backpressure：收集项或受理回执达到容量上限时，本轮不再发起新的轮询并记 `backpressure`；运行中单批写入触发容量后，本轮剩余来源同样跳过。单批容量仍由既有受理事务整体回滚保证。
- 失败：单个来源的端口错误（如 `deadline_exceeded`、`connector_unavailable`）只记为该来源失败，继续其他来源；默认下一次在完整间隔之后才重试。NEXT-07 切片 4 起，显式配置 `retry_backoff_ms` 的来源可按指数退避提前重试（见 10.8；未配置时行为不变）。批内第二条失败保留已写入条目并停止该批，由回执在后续轮询中去重。
- 不新增 schema（仍为 **22**），不创建批准/派发，不发送通知、不 relay Delivery、不调用业务连接器；`model_calls` 恒为 0。

验证（Node.js `v24.13.1`，工作目录 `D:/pi-personal-agent`）：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- `npx vitest run test/application/scheduledSourceRunner.test.ts`：1 文件、8 项通过。
- `npm test`：100 文件、924 项通过、1 项跳过，共 925 项。本切片新增 1 文件、8 项。
- 既有 `r10LiveSoak` 8 项、`r10Soak` 1 项与 `observationPolling` 10 项未回归。

| 规则/需求 | 实际改动 | 验证方式 | 结果与边界 |
|---|---|---|---|
| 来源与调度联动 | 先轮询后 tick 的一轮编排 | 首轮受理 2 项后 tick 产生 2 条建议 | 通过 / L0；静默/预算仍由既有策略 |
| 频率与去重 | 进程内 `next_poll_at` + 持久回执 | 未到期跳过；到期重投返回 2 个 duplicate | 通过 / L0；重启立即重读 |
| 撤销 | 绑定缺失或宿主排除集合 | 排除来源不调用轮询器，恢复后再次轮询 | 通过 / L0；不自动换来源 |
| 容量 backpressure | 收集项/回执计数达上限即停 | 运行前满容量、单批写满后剩余来源跳过 | 通过 / L0；单批容量仍由事务回滚 |
| 有界与故障隔离 | 单轮来源数上限、单源错误继续 | 3 来源上限 2；超时后续来源正常 | 通过 / L0；错误间隔后才重试 |
| 无模型/外部副作用 | 仅复用轮询、受理与 tick | `model_calls=0`、无连接器调用、Delivery 仍 pending、日志无正文 | 通过 / L0；真实适配器与推送未接 |

</details>

### 12.3 面向日常使用的功能完善清单

执行清单与勾选状态见[路线图 NEXT-01–NEXT-12](DELIVERY_ROADMAP.md#pending-work)。日常功能沿用既有收集箱、事务、事实、行动与建议，不新建平行状态库。

<details>
<summary>展开用户场景与完成定义对照</summary>

以下为后续功能验收目标，沿用已存在的收集箱、事务、事实、行动与建议，不新建平行状态库。

| 用户场景 | 已有基础 | 后续可交付行为与完成定义 | 对应切片 |
|---|---|---|---|
| 查看现在需要处理的事 | 今日页、建议和邮件行动维护 | 在同一工作台区分待回复、待批准、unknown、通知失败；每项能追溯原台账，核对不触发重发 | E1-d |
| 邮件/消息转事务 | 邮件只读、Inbox、候选事务与草稿 | 显式选择的来源形成去重收集项，确认后跟踪承诺并进入草稿；外部正文不能自行批准 | E1-e；NEXT-04 切片 1 已补确认事务→草稿绑定与计划继承，切片 2 已补手机端候选读取与一次补绑，从来源自动起草待后续 |
| 课程截止或提交状态变化 | Canvas 课程/作业读取、scheduler | 经许可轮询发现版本变化，生成可追溯建议；更新时间/截止/文件改变使原计划失效，不自动提交 | E1-e/g |
| 纠正个人事实与偏好 | 事实确认、来源和遗忘/抑制 | 工作台查看来源与允许用途，纠正后旧后台候选不能复活；本地语义提取只产候选，不能静默学偏好 | E1-d/g |
| 离开电脑接收提醒和处理确认 | 合成配对与批准、飞书旧回调兼容边缘 | 用户始终从已配对手机的 Pi 工作台处理；飞书仅可选发送低敏提醒和打开工作台的深链。真实工作台认证与真实飞书连接器分别验收 | E1-e/g |
| 主动提醒与周期回顾 | 静默、预算、摘要、snooze/dismiss | 按用途选择事务来源和时间窗，生成每日/每周本机回顾；用户可暂停来源、调整频率并查看健康/投递证据 | E1-g |

这些功能必须先完成各自依赖的行为和数据边界；例如源数据尚无许可时不自动抓取，缺本地模型时保留确定性展示，不为生成周报回退云模型。

</details>

### 12.3a 手机图片输入与 Pi 原生多模态（L0）

手机「问 Pi」增加可选图片。无图片请求继续使用原 JSON；有图片时使用同源 multipart，客户端在提交前显示文件名与大小。当前服务端接受 1–16 张 JPEG/PNG/WebP，单张最多 32 MiB、总计最多 128 MiB，并把正文、父请求和 handoff 与图片绑定到同一 `request_id`。

图片不拼进正文，也不新增图像 provider。每张图片单独保存为 private 对象，schema v44 的 `mobile_agent_requests.images_ref_json` 指向一份只含 MIME 与对象引用的私密 manifest；因此不需要把全局文本对象上限从 256 KiB 放宽。请求 JSON、列表和日志只看到索引、MIME 与字节数；原设备通过 `GET /mobile/agent/{request_id}/image/{index}` 读取原图，其他设备被拒绝。执行时服务从私密对象恢复图片，交给 Pi 1.5.2 原生 `AgentSession.prompt(..., { images })`，由 Pi 自主决定如何结合文字和已有工具。

回归覆盖 JSON 与 multipart 分流、页面文件预览、单张与数量边界、格式越界、原设备读取、跨设备拒绝、Pi faux provider 收到原生图片、临时库重开和普通表不含 base64。当前额度扩展到手机原片范围，原图独立保存，Pi 1.5.2 使用模型原生图片预算缩放会话副本；全程只使用合成 PNG 与临时数据根，不启动监听、不连接真实模型或平台。真实手机相册、真实本地模型的多模态能力、耗时与费用留到统一真机验收；当前额度是明确上限，不承诺无限量。

### 12.3b private Pi 的宿主能力视图（L0）

正式宿主与 GATE-03 合成宿主新增 `get_personal_agent_capabilities`。工具由
Pi 在用户询问自身能力或平台连接状态时自主选择，输入可按类别筛选并决定是否
包含未配置/停用项；输出从组合根当前装配生成，区分 `read`、`local_change`
与 `external_write_approval`。

当前活动邮箱数量在调用时从私域库读取，用于说明草稿能力是可用、未配置还是
多账户待选择；其余状态来自飞书、日历、整机文件（历史切片中还包括 PC 共享目录兼容）、MCP、Skill、SMTP 与
消息写开关的真实装配。返回固定包含 `availability_scope="host_assembly"`、
`live_probe=false`、`external_effects="none"`，不冒充远端健康或权限测试，
不暴露端点、账户主体、凭据、绝对路径或内部对象标识，也不能连接、启用、
批准或执行。该设计落实 Super-agent 的“隐藏 Session、少打扰”取舍，同时不
增加 Router、第二套工具面或模型权限。真实 Pi SDK 1.5.2 + faux provider
验证模型自主调用；相关 8 个文件 57 项定向回归、全量 249 个文件 2117 项
通过并 2 项跳过、typecheck、build 与 `git diff --check` 通过。

### 12.3c private Pi 按自然语言读取主动提案（L0）

主动调研此前已经为每个具体事项生成结构化提案，但普通私密对话无法按用户问题
读取这些内容。正式宿主与 GATE-03 合成宿主新增只读
`get_private_proposals`：复用 `ProactiveSuggestionService.listPrompts` 的
来源 revision、稍后、忽略和批准状态复核，再以当前配对设备的待处理投影确认
设备仍有效。Pi 可按今天、未来三天、之后、需关注四类时间桶或六类建议筛选，
默认最多返回三项。

结果只含具体标题、一句话原因、1–3 条已核实事实、1–4 个准备步骤、类别和
生成时间；内部提案标识、底层对象标识、批准后请求正文与来源字段不进入模型。
固定 `approval_effect="prepare_only"`、`external_effects="none"`，工具不能
批准、稍后、忽略或执行。后台主动调研工具面不注册该工具，避免递归读取既有
提案。真实 Pi SDK 1.5.2 + faux provider 验证模型在普通私密请求中自主调用；
7 个相关文件 47 项定向回归、全量 250 个文件 2118 项通过并 2 项跳过、
typecheck、build 与 `git diff --check` 通过。

<a id="mobile-agent-branch-retry-offline"></a>

### 12.3d 从已完成的某一轮重新尝试（L0）

已完成轮次原先只能继续追问，不能修改该轮要求并从历史节点重新开始。手机现在对已完成且保存了 Pi 用户入口的轮次显示「从这一轮重新尝试」。宿主创建新的手机请求并保留同一 WorkItem，以 `branch_from_request_id` 明确绑定来源；Pi checkpoint 同时保存当前用户 entry 及其父入口。

执行时恢复同一 Pi session tree，移动到所选用户 entry 的父入口后再提交编辑输入。第一轮没有父入口时清空 leaf，因此同一路径覆盖首轮重试。后续已完成轮次不进入新分支。新请求重新绑定当前工具面；旧答复、附件、计划、批准、外部回执和旧工具闭包继续保留，旧动作不会自动重放。来源含附件时默认沿用原附件，也可取消沿用并提交本次图片和文件；页面不展示 Pi entry、branch、session 或 checkpoint 标识。

schema v68 增加 `branch_from_request_id`、`pi_user_entry_id` 和 `pi_branch_from_entry_id`。迁移逐列检查并可安全重放。定向验证包括重试页附件沿用与替换、附件来源必须同轮、表单绑定、重启后读取 Pi entry、真实 Pi SDK 加 faux provider 从历史父入口分支、后续轮次不可见、已批准邮件动作在新分支零重放以及 v67→v68 迁移。未启动监听、未调用真实模型、未连接真实平台；真实手机和本地模型留统一验收。

<a id="mobile-agent-no-progress-offline"></a>

### 12.3e 手机识别长时间无新进展（L0）

手机流式页此前只能知道当前工具阶段，无法区分仍在等待长工具结果与已经长时间没有新进展。`MobileAgentRequestService` 现在为每次运行记录最近一次实质进展，包括模型文本、工具开始或结束、自动重试和补充队列变化；晚连接 `snapshot` 增加 `progress_age_ms`。该值由宿主按注入时钟计算，不依赖浏览器本地时间，也不落盘。

浏览器收到快照后按剩余时长设置本地定时器，90 秒没有新进展时显示“较久没有新进展，Pi 仍在处理”，并保留等待、补充和停止入口；任何新 `delta`、工具阶段、重试或重新连接快照都会清除旧定时器。状态只帮助用户决定是否介入，不自动中止、重试、核对或创建第二次 Pi 运行。无新增数据表或迁移，schema 仍为 **49**。

合成回归覆盖宿主晚连接时长、工具完成后清零、浏览器按剩余时长提示、新增量清除提示，以及设备撤销后拒绝任务状态读取。早期实现全量 251 个文件 2121 项通过并 2 项跳过。补强遗忘和运行状态后，最终版本 8 个文件 65 项定向回归，`npm run typecheck` 与 `npm run build` 通过。真实 Pi 长工具节奏、手机后台定时器节流与华为浏览器体验留统一验收。

同一只读投影也接入了 Pi 的自然语言工具面。用户可直接问“刚才那个任务到哪了”或“还有哪些任务在运行”，Pi 自主选择 `get_my_pi_activity`；工具先复核当前设备仍为 active，再返回本设备在途和可选的最近终态任务。结果只含短任务摘要、公开状态、安全的工具阶段、进展时长、排队补充数和终态错误码，不能读取完整正文、模型答复、工具参数或结果、工作区路径与内部标识，也不能停止、重试、批准或执行。实际列出的原请求由宿主登记为「相关对话」入口。该设计对应 Super-agent 的“把 Session 藏起来”和“外挂确定性 Watchdog”，用户仍然面对任务而不是 Pi Session；没有增加 Router、第二 Agent、自动重启或消息树。

| 规则 | 验证 | 结果 |
|---|---|---|
| 运行状态来自当前 Pi 执行 | 测试时钟下并行运行一条群聊查询和一条状态查询 | 任务显示 `running` 与 95 秒无新进展，未返回工具调用标识或完整输入 |
| 遗忘后不再从新请求读到原任务 | 遗忘前查过原话和附件，遗忘后复查搜索、打开旧关联和使用已发放附件引用 | 隐藏旧标题与链接、搜索零匹配、附件引用被拒 |
| 撤销后停止私密读取 | 复用已取得工具和附件引用，撤销设备后再次读取 | 返回 `device_revoked` |

定向命令：`node ./node_modules/vitest/vitest.mjs run --no-cache test/application/mobileAgentRequestPersistence.test.ts test/application/mobileAgentRequestHttp.test.ts test/application/mobileAgentWatchdogScript.test.ts test/application/privateRequestHistoryAgentService.test.ts test/application/mobileAgentWorkItemRetention.test.ts test/integration/gate03MobilePi.test.ts test/application/mobileWorkspaceUi.test.ts test/adapters/piEvents.test.ts`。回退代码无需库迁移。遗忘后的独立派生答复保留规则见[会话设计](PI_SESSION_WORK_ITEM_DESIGN.md#续问跨任务找回和可纠正记忆)。

## 13. 实施顺序、兼容与回退

推进顺序与状态只在路线图维护：先完成最高优先级审查修复，再按[后续功能待办](DELIVERY_ROADMAP.md#pending-work)推进手机闭环与每动作共享接缝；[真实接入](DELIVERY_ROADMAP.md#gated-work)逐项满足授权与验收前置；[S1 等后续扩展](DELIVERY_ROADMAP.md#later-work)按需开放。编号是责任分组，不是跳过兼容或安全缺陷的理由。

<details>
<summary>展开既有实施顺序、切片进展与对应关系（历史记录）</summary>

下一批优先处理 E1-d 的批准规则提升与其余每动作共享接缝；其中 E1-d-1 的旧 v16 修复与 social 状态一致性、E1-d-2 的跨台账只读维护投影、E1-d-3 的跨台账核对路由、E1-d-4 的本地台账深链/维护页、E1-d-5 的手机只读维护投影/深链路由与 E1-d-6 的手机查询式核对、E1-d-7 的通知台账深链、E1-d-8 的统一批准上下文只读投影、E1-d-9 的邮件批准绑定纯检查、E1-d-10 的邮件派发结果分类、E1-d-11 的邮件结果通知安全参数、E1-d-12 的邮件 intent-before-call 纯检查、E1-d-13 的社交派发结果分类、E1-d-14 的社交结果通知安全参数、E1-d-15 的社交批准绑定纯检查、E1-d-16 的社交 intent-before-call 纯检查、E1-d-17 的课程上传结果分类、E1-d-18 的课程提交/重交结果分类、E1-d-19 的课程批准/期限绑定纯检查、E1-d-20 的课程上传 intent-before-call 纯检查、E1-d-21 的课程提交/重交 intent-before-call 纯检查、E1-d-22 的跨 handler 共享账户派发锁、E1-d-23 的类型化 `ActionHandler` 契约与 host 派发宿主、E1-d-24 的课程上传/提交切换到宿主、E1-d-25 的邮件派发/核对切换到宿主、E1-d-26 的三类批准统一消费、E1-d-27 的内嵌批准绑定提升、E1-d-28 的内嵌批准单次 nonce 绑定、E1-d-29 的内嵌批准 `policy_version` 绑定、E1-d-30 的统一目标前置检查、E1-d-31 的类型化最终预览、E1-d-32 的手机只读行动卡路由、E1-d-33 的课程台账安全引用与手机课程行动卡（schema v24）已实施并通过 L0。E1-e-1 的类型化入站来源绑定、同事务受理与持久去重，以及 E1-e-2 的宿主注入轮询器单次有界受理（整批预校验、失败停止、进程内游标）也已实施并通过 L0。E1-f-1 的离线 MCP/Skill 目录清单与校验、E1-f-2 的 public 只读 MCP 与合成知识 Skill 离线运行时接缝、E1-f-3 的离线版本差异、E1-f-4 的资源就绪诊断、E1-f-5 的 public Skill 本机激活台账、E1-f-6 的 public MCP 本机启用/停用台账与 `callPublicMcp` 启用门也已实施并通过 L0。E1-g-1 的 live soak 计时接缝、单实例与证据保留策略也已实施并通过 L0（仅注入运行时与离线验证）。E1-g-2 的宿主触发来源轮询、频率/撤销/backpressure 与同轮 tick 联动也已实施并通过 L0（只读、无定时器、无模型）。用户进一步明确离开电脑后需要手机预览/审批，因此将移动端闭环提升为近期主线。M1-a 与 M1-b-1/2/3/4/5/6 的手机闭环、WebAuthn、台账、HTTP 认证、登录与路由/TLS 配置，以及 M1-c-1 的飞书回调离线受理、M1-c-2 的签名/时限/重放/快速 ack 离线 HTTP 边缘已实施并通过 L0；E1-c-1 的认证策略协议与合成刷新/撤销也已实施。真实监听/证书、飞书应用凭据/真实回调监听部署与 S1 见 [手机操作与受控自我改进](MOBILE_AND_SELF_IMPROVEMENT.md)。E1-c 的真实策略验收、E1-e 其余条目（真实飞书接入、真实轮询适配器与双向消息）、E1-f 其余条目、E1-g 其余条目与 E1-d 其余共享接缝（派发侧采用本机最终预览与目标前置检查等）按依赖穿插推进；编号是责任分组，不能以接入新平台为由跳过兼容与安全缺陷。

| 切片 | 交付内容 | 进入条件与验收 |
|---|---|---|
| E1-a（本批） | 版本化可信 pack、registry、Canvas/SMTP/fake-email 工厂与入口迁移 | 无依赖/数据变动；声明和现有调用行为兼容 |
| E1-b（本批） | 本机账户/凭据元数据投影与 Canvas 查询入口 | 无秘密/网络；过期、缺失、临时凭据及错 actor 覆盖 |
| E1-c | 账户维护、认证策略与状态管理 | 协议、合成策略与维护投影已由 E1-c-1 完成；按服务/用途的认证适配清单与离线就绪核对已由 NEXT-08 切片 1 完成（合成传输一律阻断、`real_execution=not_run`）；认证会话已由 NEXT-08 切片 2 接入四类台账的统一派发复核（写用途、网络传输、主体已核对、令牌未过期，默认组合不注入门），切片 3 又让 `message.send` 在消息服务上直接注入同一门；真实策略核验、真实认证执行与新平台只读接口核验后再集成 |
| E1-d | 兼容缺陷、批准补齐、行动共享接缝及维护视图 | 旧 v16 fixture 与 social 状态一致性已由 E1-d-1 完成；跨台账只读维护投影已由 E1-d-2 完成；按真实台账路由的核对入口已由 E1-d-3 完成；本地台账深链与维护页已由 E1-d-4 完成；手机只读维护投影与深链路由已由 E1-d-5 完成；手机查询式核对已由 E1-d-6 完成；通知台账深链已由 E1-d-7 完成；统一批准上下文只读投影已由 E1-d-8 完成；邮件批准绑定纯检查已由 E1-d-9 完成；邮件派发结果分类已由 E1-d-10 完成；邮件结果通知安全参数已由 E1-d-11 完成；邮件 intent-before-call 纯检查已由 E1-d-12 完成；社交派发结果分类已由 E1-d-13 完成；社交结果通知安全参数已由 E1-d-14 完成；社交批准绑定纯检查已由 E1-d-15 完成；社交 intent-before-call 纯检查已由 E1-d-16 完成；课程上传结果分类已由 E1-d-17 完成；课程提交/重交结果分类已由 E1-d-18 完成；课程批准/期限绑定纯检查已由 E1-d-19 完成；课程上传 intent-before-call 纯检查已由 E1-d-20 完成；课程提交/重交 intent-before-call 纯检查已由 E1-d-21 完成；跨 handler 共享账户派发锁已由 E1-d-22 完成；类型化 `ActionHandler` 契约与 host 派发宿主（社交首个适配）已由 E1-d-23 完成；课程上传/提交切换到宿主已由 E1-d-24 完成；邮件派发/核对切换到宿主已由 E1-d-25 完成；三类批准统一消费已由 E1-d-26 完成；内嵌批准绑定提升（批准人、账户主体、同意版本，social 另加批准期限）已由 E1-d-27 完成；内嵌批准单次 nonce 绑定已由 E1-d-28 完成；内嵌批准 `policy_version` 绑定已由 E1-d-29 完成；统一目标前置检查（四类台账、九项固定顺序、只读 blockers）已由 E1-d-30 完成；类型化最终预览（四类台账共用只读行动卡）已由 E1-d-31 完成；手机只读行动卡路由（安全引用映射到最终预览）已由 E1-d-32 完成；课程台账安全引用与手机课程行动卡（schema v24）已由 E1-d-33 完成 |
| E1-e | 统一入站受理与 fake 双向消息 | 账户/来源绑定、同事务 Inbox 受理与持久去重已由 E1-e-1 完成并通过 L0（重复、重放、异载荷、隔离、容量、恶意正文、重启）；宿主注入轮询器的单次有界受理已由 E1-e-2 完成（整批预校验、失败停止、进程内游标、超时一次调用）；NEXT-04 切片 1 已完成确认事务→草稿绑定与计划继承（schema v27，漂移零派发），切片 2 已完成手机端可绑定事务候选与未绑定草稿的一次补绑（无 revision 变化、零计划/批准/连接器）；NEXT-07 切片 1/2/3/4/5/6 已完成持久失败台账、有界尝试、确定性死信、工作台只读失败投影/单条死信恢复、死信低敏通知投影、可重试端口错误退避调度、死信提醒的静默时段/每日预算与按来源的有界批量死信恢复（schema v28）；NEXT-11 切片 1 已完成 fake `message.send` 独立最终预览/批准/单次派发/只读核对与私密正文存储（schema v29），切片 2 已完成 `action_result` 结果通知、跨台账维护/深链/只读核对/通知重试与手机只读消息页（schema 不变，零真实消息），切片 3 已完成手机消息挑战/WebAuthn 批准/独立派发、消息计划页与待处理聚合（schema v30，仍为 fake 连接器），切片 4 已完成 fake `message.read` 入站来源 → 有界轮询 → 私密 Inbox（会话复用、游标分页、重启重投、冲突死信；schema 仍 30）；真实轮询适配器、真实飞书、真实消息平台、附件、手机回复与自动回复仍需后续；单条合成纯文本 `message.reply` 已由 10.14a 完成 |
| E1-f | MCP/Skill 清单、审查、固定快照、启停 | 离线目录清单与校验已由 E1-f-1 完成；public 只读 MCP 与合成知识 Skill 的离线运行时接缝已由 E1-f-2 完成；离线版本差异已由 E1-f-3 完成；资源就绪诊断已由 E1-f-4 完成；A 级 public Skill 本机激活台账已由 E1-f-5 完成；public MCP 本机启用/停用台账与调用启用门已由 E1-f-6 完成；public 传输显式启停与只读工具调用接缝已由 NEXT-09 切片 1/2 完成；宿主显式 private MCP 与 private Pi 白名单工具已由 10.21k 完成；真实进程/网络适配器、真实 MCP 传输、带认证网关与 private Skill 加载仍需后续；不自动发现全局或桌面 MCP |
| E1-g | 调度来源联动、健康与长时验证、工作台部署 | 计时故障、单实例与证据保留已由 E1-g-1 离线完成；来源轮询、频率、撤销与 backpressure 已由 E1-g-2 离线完成；端口错误退避与死信提醒静默/预算已由 NEXT-07 切片 4/5 离线完成；真实定时唤醒/常驻、长时资源与真实通道/监听分别点名 |

</details>

E1-a 批次当时未改变 schema（v16），也不回写历史迁移；当前库版本已由后续切片提升到 v29。新表/字段用向前迁移，并测试最早支持版本和前一版本；回退程序不得打开不支持的新 schema，先做副本恢复演练。未协调 unknown 不清理，外部效果不能用数据库恢复回滚。

本批移除 pack 接线即可恢复旧构造路径；不需要更改账户 connector_id、重新输入令牌或重建计划。registry 的冻结是有意行为增强；保持依赖注入的测试应构造自己的 manifest，不修改注册后的对象。

## 14. 本批验收与交付记录

2026-11-14 本机实测，Node.js `v24.13.1`，命令工作目录为 `D:/pi-personal-agent`：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- `npm test -- test/application/platformPackRegistry.test.ts test/application/platformStatus.test.ts test/adapters/platformPacks.test.ts test/application/connectorRegistry.test.ts test/application/emailSendFlow.test.ts test/adapters/canvasReadConnector.test.ts test/adapters/canvasUploadConnector.test.ts test/adapters/smtpSendConnector.test.ts`：8 文件、74 项通过。
- `npm test`：61 文件、589 项通过、1 项跳过，共 590 项。本批新增 3 文件、28 项；跳过沿用普通文件预检的 Windows 符号链接用例，本机未验证该分支。
- `node dist/entries/r7SendDemo.js`：临时数据根，`send_calls=2 query_calls=2 notifications_delivered=2`，草稿漂移后 `payload_digest_mismatch`，无额外派发。
- `node dist/entries/r8Canvas.js check`：`network_contacted=false secret_prompted=false`，保持 `course.read/course.upload`，`submit_enabled=false resubmit_enabled=false`；未运行会打开真实数据根的 `platforms` 查询，投影使用临时 store 验证。
- `git diff --check`：通过，有 Git 行尾转换提示；新增设计及总体架构文档的 14 个本地链接均存在。
- 独立只读审查完整核对本批接口、入口 diff、测试与文档，未发现阻塞缺陷；该审查不替代上述运行验证。

| 规则/需求 | 实际文件与符号 | 验证方式 | 结果/等级 | 未覆盖或刻意未做 |
|---|---|---|---|---|
| 显式注册与版本兼容 | `contracts/platform.ts`、`PlatformPackRegistry` | `platformPackRegistry.test.ts` 16 项 | 通过 / L0；非法描述、重复、替换实现及错适配器被拒绝 | 动态安装、热更新、第三方隔离 |
| 保持声明及窄端口 | 三个 pack、`r8Canvas/r7RealSend/r7SendDemo` | `platformPacks.test.ts` 4 项、既有适配器/行动回归、合成演示 | 通过 / L0；声明兼容，提交/重交仍关闭 | 真实网络与账户 |
| 注册不读取秘密/启动资源 | 惰性工厂 | token/fetch/SMTP 调用计数与抛错依赖 | 通过 / L0；构造相关调用为 0 | 恶意宿主工厂、Windows 凭据库与 OS 网络隔离 |
| 状态不冒充认证 | `PlatformStatusService`、`r8Canvas platforms` | `platformStatus.test.ts` 8 项 | 通过 / L0；缺失/过期/临时凭据、暂停/撤销、错 actor 与 canary 覆盖 | 真实 CLI 数据根、真实认证/远端 subject；未接管理 UI |
| 既有数据兼容 | 无 schema 修改，原服务 API 与台账保留 | diff、类型检查、全量临时库回归 | 通过 / L0；本批无迁移 | 旧 v16 safe_ref 缺列另批处理 |

已有 R9/R10、迁移、通知和路线图等工作保留，未操作索引或提交。后续实施顺序见第 13 节；E1-d-1、E1-d-2、E1-d-3、E1-d-4、E1-d-5、E1-d-6、E1-d-7、E1-d-8、E1-d-9、E1-d-10、E1-d-11、E1-d-12、E1-d-13、E1-d-14、E1-d-15、E1-d-16、E1-d-17、E1-d-18、E1-d-19、E1-d-20、E1-d-21、E1-d-22、E1-d-23、E1-d-24、E1-d-25、E1-d-26、E1-d-27、E1-d-28、E1-d-29、E1-d-30、E1-d-31、E1-d-32、E1-d-33、E1-e-1、E1-e-2、E1-f-1、E1-f-2、E1-f-3、E1-f-4、E1-f-5 与 E1-f-6 已实施；E1-g-1 的 live soak 计时接缝与单实例证据策略也已实施；E1-g-2 的宿主触发来源轮询调度与容量 backpressure 也已实施；NEXT-08 切片 1 的按服务认证适配清单与离线就绪核对、切片 2 的认证会话接入统一派发复核、切片 3 的消息派发接入写认证门也已实施（schema 仍 30；切片 1 合成传输一律阻断，切片 2 只在显式注入门时要求写用途网络会话，默认组合不注入，切片 3 仅消息服务可选注入同一门；真实策略核验与真实认证执行未开始）；E1-c 与 E1-d 其余共享接缝、E1-e 其余条目（真实飞书接入、真实轮询适配器与双向消息）、E1-f 其余条目与 E1-g 其余条目尚未实现。飞书只完成离线回调受理（M1-c-1）与签名/时限/重放/快速 ack 的进程内边缘（M1-c-2），不是应用机器人或常驻服务。本批源码检查保留旧设计文件的历史段落，不将其中早期状态当作当前验收结论。

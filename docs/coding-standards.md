# 编码标准

[项目工作入口](../AGENTS.md) · [设计准则](design-principles.md) · [开发工作流程](DEVELOPMENT_WORKFLOW.md)

适用于后续新增的 TypeScript、测试、脚本和部署代码。当前仓库尚无应用代码；本文是实施标准，不是现状描述。

## 1. 技术基准与依赖

- Node.js 初始实测版本 **24.13.1**，最低兼容 Pi 要求的 `>=22.19.0`；Windows 是首个目标平台。
- TypeScript 使用 ESM 和严格模式。初始 Pi 依赖为 `@earendil-works/pi-coding-agent` **1.5.2**，实现时固定精确版本并生成 lockfile。
- 使用 npm，不为了工具偏好同时引入多种包管理器。Node、Pi、TypeScript、测试框架或 native 依赖升级单独成批。
- 新增依赖必须说明用途、维护状态、安装脚本、native 二进制、网络/文件访问、许可证和回退；不默认安装推荐全家桶。
- Pi 包提供的模块按官方 SDK/包文档使用，不复制其内部实现，不依赖未导出的 bundle 私有路径。

建议初始编译约束：

```json
{
  "compilerOptions": {
    "strict": true,
    "noUncheckedIndexedAccess": true,
    "exactOptionalPropertyTypes": true,
    "useUnknownInCatchVariables": true,
    "noImplicitOverride": true,
    "noFallthroughCasesInSwitch": true
  }
}
```

具体 tsconfig 在首个代码批次创建并验证，不在文档阶段生成空配置。

## 2. 目录与依赖方向

首个实现使用单 npm 包；按职责建立模块，不预建空目录树。目标依赖方向：

```text
entries → application → domain
   │          │           ↑
   │          └→ ports ────┘
   └→ adapters / infrastructure → contracts
```

- `domain`：实体、状态转移、纯策略；不得 import Pi、Feishu、数据库、浏览器、HTTP SDK 或 entrypoint。
- `contracts`：跨进程/工具的 schema、类型和错误码；不读取环境、不启动资源。
- `application`：用例编排，依赖窄端口、时钟、id 生成器和存储接口。
- `adapters/pi`：Pi session/model/tool 适配；不得拥有账户、同意或动作真相。
- `adapters/connectors`：服务 API/Browser/Computer Use；不得自行决定批准或学习偏好。
- `infrastructure`：SQLite、文件、IPC、锁和迁移。
- `entries`：组合根与生命周期，唯一允许读取部署配置的位置之一；配置解析本身必须可隔离测试。

禁止 UI → domain → UI、domain → entrypoint、connector → model SDK 的反向依赖。不要创建可全局回读的 service locator 来绕过注入。

## 3. 类型与边界校验

- 领域对象使用 `readonly`、判别联合和明确接口；跨进程输入一律先按 `unknown` 接收，经 schema 校验后进入领域。
- 不用 `Record<string, any>` 混合正文、凭据、权限和状态。确需扩展字段时使用有版本、有限键和敏感性说明的结构。
- 长期领域外键使用不含 holder/期限的 `ObjectRef`；短期访问另发 `DataRef`，不得让 15 分钟访问句柄兼任事务、事实或账户的持久身份。
- `DataRef` 是不透明引用，不是权限。不得把 `id` 当作解引用授权；broker 每次核对 actor、account、purpose、revision、generation、expiry 和 consent。
- 敏感性与来源可信度使用不同字段；账户、scope、用途和目的地另外表示，不能压缩成一个 `private: boolean`。
- 固定动作使用判别联合，例如 `email.send`、`assignment.submit`、`social.react`；不设计万能 `action(type, payload)` 绕过校验。
- 外部 id、路径、URL、正文和附件名默认视为敏感数据，不因其是字符串就进入日志或公共事件。

## 4. Schema 与协议

- IPC、持久化和 Pi custom tool 的 schema 必须版本化；序列化只发生在存储/IPC 边界。
- TypeBox 可用于共享 JSON Schema，但要遵守 Pi 的实际语义：`Type.Refine()` 不自动执行，格式和 coercion 不能代替业务校验；在 `execute()` 或应用入口补强制检查。
- 新字段优先可选并有明确缺省语义；删除/改义需新协议版本、迁移和旧读测试。
- 错误使用稳定 `code`、可安全展示的消息和受限详情引用；调用方不得解析中文/英文错误文本来决定重试。
- IPC 方法必须有请求 id、调用者身份、deadline 和大小上限；不把任意函数名、模块路径、JS、SQL 或 shell 作为协议输入。
- public 与 private 协议不能只靠调用方自报 `lane`；由认证入口和进程绑定可信 lane。

## 5. Pi SDK 使用规则

1. 使用 `createAgentSession()` 和显式注入的 `ModelRuntime`、`SettingsManager`、`SessionManager`、`ResourceLoader`；private 不使用默认全局发现。
2. private session 默认 `SessionManager.inMemory()`。不得先写 Pi JSONL 再做脱敏；需要恢复时由宿主从获准状态重建。
3. `SessionManager` 是 finalized model context 的权威来源；不得直接赋值 `session.agent.state.messages` 代替持久上下文。
4. 在 `prompt()` 前订阅事件。流式 delta 只用于即时显示，`message_end` 才是权威完成消息。
5. `agent_end` 不是整个工作完成；等待 `agent_settled` 判断 Pi 不再自动继续。业务动作是否成功另看 ActionReceipt。
6. 活跃 run 的新输入必须明确 `steer()` 或 `followUp()`，不得依赖未指定的排队行为。取消使用 `abort()` 并等待 idle。
7. `session.dispose()`、runner shutdown 和 extension `session_shutdown` 必须释放资源；extension factory 和模块 import 不启动后台资源。
8. private `ResourceLoader` 默认返回空扩展、skills、prompts、themes 和 context files；宿主可以注入已核验的 private Skill 快照，但不得从桌面或全局配置自动发现。系统提示由宿主版本化提供。
9. private tools 只暴露窄语义能力；禁用默认 shell/read/write/edit 和未经审查的 MCP、codemode、tool search。
10. Pi 的 `tool_call`/`tool_result` hook 可用于观测和纵深防御，但不是 OS 安全边界，也不能代替 ActionService。
11. model fallback、自动 retry 和 compaction 都纳入出口审查；private 只允许已验证本地 provider，失败不得选择云模型。
12. Pi 升级先读 changelog 和当前 SDK declarations，运行契约/事件/会话兼容测试；不全局升级后就宣称项目已验证。

## 6. 数据、时间与标识

- 持久时间使用 UTC ISO 8601；截止事务另外保存原始时区（IANA 名称）和用户输入依据，不用本机时区猜测。
- 时钟、随机 id、加密随机数和当前主体通过端口注入；领域逻辑不直接依赖不可控全局时间。
- id 只用于关联，不承载账户名、邮箱、路径或外部对象标题。
- 附件批准绑定实际字节和长度；路径、扩展名和 MIME 声明不是内容证明。
- hash/canonicalization 方案要版本化。低敏日志不保存私密载荷的裸 hash；低熵内容可被猜解，摘要留在受保护台账。
- 保留期、条数、字节数、附件大小、队列和缓存均有显式上限与满额行为。

## 7. 并发、取消与资源

- 每个异步执行入口接受 `AbortSignal` 和 deadline；取消不表示已撤销远端效果。
- 锁顺序在模块契约中声明；短期存储锁内不得等待网络、模型、用户或长任务。
- 跨线程/进程显式传 actor、lane、account、scope、consent version 和 request id；不使用可意外广播的一次性 grant。
- 并行只用于声明为只读且上下文独立的操作。涉及同一账户/对象写动作串行；公共工作区写 run 按 workspace 锁串行。
- 重试只用于已分类的只读/明确未派发失败，采用有界次数和退避；部分流、可能派发或结果 unknown 不自动重放。
- timer、watcher、socket、子进程、浏览器和 Pi session 都有明确 owner、`start/stop/dispose` 和关闭顺序。
- 不用裸 `Promise` 链制造无界后台任务；队列必须持久化或明确标为易失，并定义重启行为。

## 8. 存储与迁移

- public Pi 会话由 Pi 自己管理；private domain/action/consent 存储由项目 schema 管理，二者不互相当作备份。
- SQLite 事务覆盖“状态变更 + 对应审计/outbox”这组必须一致的事实；跨库操作通过稳定 id 和恢复核对，不伪装成分布式事务。
- `dispatch_intent` 与状态检查在同一受保护事务完成后才允许派发；意图落盘失败执行 0 次。
- 数据库迁移只读备份、显式版本、向前兼容和回退限制；普通查询不得自动改真实数据。
- 普通 SQLite/WAL 不等于加密。真实私密数据启用前，验证 ACL、独立身份、主库/WAL/SHM/temp/附件/备份和崩溃转储；密钥不可用不得明文 fallback。
- 遗忘先持久化抑制，再删除副本；索引可重建但不得解除抑制。删除失败不宣称遗忘全部完成。

## 9. 错误、日志与输出

- 错误分为可安全代码/消息与受保护详情；`Error.message`、stack、cause、HTTP body、SDK error 和 tool result 默认可能含秘密。
- 日志只记录随机 id、动作类型、状态码、耗时、重试次数和明确允许的数值；不记录正文、收件人、URL 查询、附件名、token、Cookie 或完整路径。
- 用户界面使用中文和完整业务状态；内部枚举/协议字段保持稳定英文。不要把内部 dict 直接展示给用户。
- stdout 只承载指定 UI/协议输出；诊断走 stderr 或受控 logger。private runner 的 stdout 事件同样视为出口。
- 不添加“捕获后返回成功”“失败后切到旧接口”“本地模型失败走云端”的伪恢复。没有有效恢复动作就保留失败。

## 10. 测试标准

- 初始测试框架建议 Vitest；首代码批次确定并锁定。测试目录与被测模块职责对应。
- 在导入组合根前隔离环境、home、配置、SDK、网络、存储和凭据；使用临时目录，绝不读取真实 `.env`、Pi `auth.json`、浏览器 profile 或生产数据库作为 fixture。
- provider、连接器、通知、时钟、id、文件系统和 OS 边界分别可替换；fake 只模拟已声明契约，不猜真实服务响应。
- 并发测试使用 deferred promise/barrier；时间测试注入时钟。能数调用次数就不设脆弱毫秒阈值，性能与内存测量分开。
- canary 测试同时捕获主/副模型、stream、tool、session、日志、文件、通知、错误和重试；另测正常任务能完成，不能用“全部拒绝”冒充安全。
- 动作测试覆盖批准前后载荷漂移、错账号、撤销、存储失败、回执丢失、重启、容量满、提示注入和重复点击。
- OS 隔离必须用实际受限身份/子进程和合成文件验证；mock 拒绝只能证明代码分支。
- 真实账户、桌面、消息、上传、提交和 soak 必须由用户点名范围与效果，不能由普通 `npm test` 隐式触发。

## 11. 注释与审查

- 块注释用中文说明“为什么”：信任边界、事件顺序、崩溃窗口、并发不变式和历史事故；docstring/TSDoc 说明契约，不复述语句。
- 安全不变量尽量由类型、状态机和测试表达，不只写在提示词或注释里。
- 纯重构保持公开 API、schema 字节、事件顺序和可观察行为；机械改写使用 AST/快照等价护栏。
- 不按文件长度重写，不全库格式化，不顺手改 provider、模型、提示词、权限或评估目标。

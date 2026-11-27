# Agent 任务委派设计

状态：Pi 委派建议、手机确认、状态更新和回传已用离线切片接通。Windows MXC 已验证合成快照和 IPv4 回环边界，原生 Codex 与本机模型替身已完成续用和重启核对。真实模型推理、手机联验和 Qoder 接入待做。

## 产品流程

手机和电脑继续从同一个工作台对话提需求。Pi 根据任务目标、现有工具和证据判断能否完成，给出直接处理、在 Pi 内换模型，或把具体子任务委派给 Codex、Qoder 的建议。用户也可以直接说“用 Codex 分析这个练习仓库”。Pi 可以先做自己能够完成的部分，委派结果回到触发任务的原对话。

| 任务情况 | 建议路径 | 判断依据 |
| --- | --- | --- |
| 查询 Canvas 截止时间、总结已导入邮件、读取文件 | Pi 直接处理 | Pi 已有来源和读取工具，可核对日期、出处或文件内容 |
| 资料已齐，只是推理复杂，例如比较两种解题思路 | 提议在 Pi 内换模型或提高思考强度 | 沿用原会话即可完成，按当前模型实际能力选项切换 |
| 合成仓库中跨模块追踪报表汇总偏差，要求指出计算代码和调用链 | Pi 先使用已有文件工具 | 当前工作台的 Pi 已能跨目录搜索、读取和编辑。用涉及的文件、行号与原始内容核对定位质量 |
| 同一偏差还要求运行仓库测试取得实测输出，或另外审查已有补丁 | 根据缺失的动作推荐合适的执行器 | 工作台当前普通对话的文件工具没有通用终端。仅在候选能运行所需验证、支持用户选定的运行参数且符合本次范围时推荐 |
| 当前 Pi 尝试后缺少证据，或用户明确点名其他 Agent | 说明阻塞或按点名准备委派 | 依据具体缺口决定是否值得换执行器。缺资料时先指出缺什么 |

首版由现有 Pi 自主判断并简短说明理由。宿主根据执行器可用性、任务范围和预算确定建议能否提交。任务长度或某个置信度分数单独不足以触发委派。低价值误派和遗漏有价值委派都在对照评估中计数。

### 难度判断、路由与确认

1. **模型先判断。** 由当前 Pi 模型理解目标和交付物，根据所需工具、推理深度、可获取的证据和预期验证方式，给出 `Pi 直接处理`、`Pi 切换模型`、`建议委派` 或 `还缺资料`。对可能误判的任务，可以先用当前 Pi 做一次有意义的定位或读取，再依据结果判断。
2. **工作台给出路由建议。** 只需要更强推理时，推荐 Pi 内支持任务输入的模型和强度。需要项目测试实测、独立审查或其他已验证能力时，推荐具备该能力的执行器，说明预期差异。如果 Pi 对某类复杂任务持续落后，也可以依据同类对照结果推荐更合适的执行器及模型。
3. **用户确认后派发。** 原对话显示为什么值得交给该执行器、将做什么和使用哪些资料。用户选择或确认 Agent、模型、思考强度和会话后，宿主核对这些选项并记录派发。判断、推荐和等待期间没有外部执行请求。

首版复用当前 Pi 推理完成判断。独立的轻量分类模型可在误派、漏派或响应开销有实测收益时再试。优先根据任务所需能力和已测效果推荐，避免为普通请求增加一次模型往返。

普通聊天和现有工具可完成的请求沿用原有流式响应。出现委派建议后，工作台在原对话显示建议缘由和待确认状态。用户确认后即时显示提交反馈，再按台账更新为派发中、执行中、已完成、失败或待核对。仅当前页面有已启动委派时查询原运行，后台标签不发查询，完成后停止；用户也可以手动查看进度。Codex 报告读取、搜索、运行工具或整理答复时，工作台原地更新卡片中的这一行。

## 能力证据与选路依据

比较时分别看 **执行器原生能力**、**当前宿主已接入的能力**、**本次账号与项目实际可用的能力**。例如 Pi 自身提供执行命令的工具，目前手机普通对话装配的是文件工具与宿主业务工具。如果缺口只在一个重复出现的验证动作，可以优先评估给 Pi 接入一个现成、范围明确的工具。另一执行器能提供现成审查流程或稳定交付更优结果时，再把它纳入建议。

| 能力 | Pi 1.5.2 与当前工作台 | Codex App Server | Qoder Agent SDK |
| --- | --- | --- | --- |
| 查找、读写、运行验证 | 上游提供文件工具与命令执行工具。工作台普通对话实际装配 `read`、`find`、`grep`、`ls`、`write`、`edit` 和 Windows 文件索引等工具，另有受宿主控制的文件、日程、邮箱和 Canvas 能力。已有合成用例覆盖跨目录创建、编辑及新会话查找。 | 官方协议能返回命令执行状态、输出和退出码，以及补丁和文件变化。可评估使用仓库自身的验证命令或 `review/start` 审查工作区变更。具体能否执行取决于工作区和运行策略。 | SDK 有 `Read`、`Grep`、`Glob`、编辑和命令工具，可运行项目验证，也可定义有专门提示词和工具的审查 Agent。工具实际可用性按已部署 CLI 和所选配置验证。 |
| 会话与运行控制 | SDK 提供会话树、分支、压缩、`steer`、`followUp`、`abort` 和事件订阅。工作台已用 WorkItem 及 checkpoint 衔接续问。Pi 原生的文件和会话能力继续作为主路径。 | `thread/start` 或 `thread/resume` 加 `turn/start`，按 thread、turn、item 区分事件。支持 `turn/steer` 和 `turn/interrupt`。恢复既有会话时需考虑保存的 provider 与当前配置是否匹配。 | `query()` 支持指定 session ID、`resume`、`interrupt` 和流式事件。是否支持指定续问优先级或后台任务，以配套 CLI 的能力声明为准。 |
| 模型与强度 | 宿主已按 Pi 的模型选项及实际可用档位调用 `setModel`、`setThinkingLevel`。同一会话可换模型，独立委派前先比较这个路径。 | `model/list` 提供当前账户可选模型与 `supportedReasoningEfforts`，派发使用 `turn/start` 的 `model` 和 `effort`。 | `getAvailableModels()` 和 `thinking_config` 可给出当次模型目录和档位元数据。SDK 的 `AgentDefinition.effort` 与动态模型策略的 `reasoningEffort` 是不同接缝。接入时按本机版本选定一条，验证主会话和续用时都兑现用户选择。自动选档作为用户明确选中的选项，实际模型只有取得证据才显示。 |
| 可比较的额外能力 | 上游把 sub-agent 作为扩展示例。可以作为未来 Pi 执行器对照，保持主会话和外部委派的任务契约一致。 | 同一协议内的代码审查、命令证据、补丁及会话事件。价值看指定任务的实测结果。 | 自定义 Agent 和本地 SDK 的会话、工具与用量信息。是否比 Pi 或 Codex 更适合某类任务由对照验证决定。 |

Pi 核对了本仓库安装的 `1.5.2` 和当前装配代码。Codex 在本机 PATH 可发现，Qoder CLI 未从当前 PATH 识别。两者能力表按官方接口整理，本轮没有启动执行器、登录账户或验证模型质量。 [Pi 1.5.2 SDK](https://github.com/earendil-works/pi/blob/v1.5.2/packages/coding-agent/docs/sdk.md) · [Pi 原生工具](https://github.com/earendil-works/pi/blob/v1.5.2/packages/coding-agent/src/core/tools/index.ts) · [工作台装配](../src/adapters/pi/factory.ts#L217) · [跨目录合成用例](../test/adapters/piSessions.test.ts#L421) · [Codex App Server](https://learn.chatgpt.com/docs/app-server) · [Qoder Agent SDK](https://docs.qoder.com/cli/sdk/references-typescript)

## 用户确认的派发参数

工作台在原对话展示一张委派卡。卡片先写要做的事、要交付什么、允许使用的资料和运行范围。用户指定以下参数，再点「确认委派」。如果自然语言已给出完整参数，卡片直接带入供核对。

| 参数 | 工作台行为 |
| --- | --- |
| 执行 Agent | Pi 可以推荐，用户确认 Codex 或 Qoder。仅展示当前可用的执行器 |
| 模型与思考强度 | 分开选择，使用该 Agent 实际可选的组合。Pi 根据任务难度建议一组实际可用的模型与强度，确认卡预填该组合；用户可改选，最终值随本次任务保存。选择已失效则提示重选。未经确认的模型回退或降档应被拒绝 |
| 执行会话 | 明确选择「新建会话」或「继续已有会话」。后者列出当前工作台可用且与所选执行器、账户和工作区匹配的会话，展示名称、最近任务与时间。旧会话已有的资料及使用范围也须匹配本次授权 |

原 Pi 对话始终用来接收进度和结果。执行会话独立保存，续用时按工作台掌握的真实会话引用恢复；会话找不到时提示改选或新建。每次新派发都要确认上述参数。对仍运行的同一任务补充说明可用执行器原生 steering（支持时），沿用已经确认的会话及设置。手机端复用工作台现有模型、思考强度选择和原地确认交互，具体模型列表和档位由执行器提供。

Codex 运行中的委派卡提供「补充要求」。手机原地提交不超过 2,000 字的补充，宿主只向原会话、原轮次发送 `turn/steer`，以 `expectedTurnId` 防止落到另一轮次，并用每次补充的 `steer_id` 生成稳定的客户端消息标识。该请求不改模型、强度、快照或会话，也不创建新轮次；已完成、已停止、错请求或其他设备的补充均被拒绝。页面成功提交后原地提示，不刷新整页。

执行器在提交轮次前报告会话不可用时，委派卡保留原任务，并重新提供模型、强度和会话选择。用户改选后在同一张卡上「重新确认委派」；相同失败设置不会被自动重试。Windows 文件范围无法落实属于电脑端配置问题，页面只说明修复路径，不把改模型或换会话当作解决方案。

运行中的委派卡把执行器报告的读取资料、查找内容、运行工具和整理答复显示为四段紧凑进度。进度只更新当前阶段，不显示命令参数、路径、工具输出或执行器内部标识；完成后替换为结果与可打开的来源。

## 工作台、执行器与 Magpie 的分工

| 层 | 职责 |
| --- | --- |
| Pi SDK | 维持主对话和上下文，自主调用原有工具，给出委派建议并整合结果 |
| Personal Agent 宿主 | 复用 WorkItem 和事件流，保存用户确认、调度执行、管理停止与恢复，核对来源后把结果挂到原请求 |
| Codex / Qoder 适配器 | 启动或恢复指定会话，提交给定模型及强度，提供进度、运行标识、终态和工件 |
| Magpie | 可为已配置的执行器提供推理线路、资源配置和用量。后续可用 Decisions 做任务分类对照实验 |

本机 C 盘 Magpie 可执行文件版本已核对为 `0.1.4824`。该版本的 Routing Groups 面向推理请求，Decisions 提供分类、选择或打分，Agent Plugins 可以为部分 Agent 包装启动和配置。可复用这些能力。工作台仍需掌握派发确认、执行会话和结果归属。`qoder-cn/dfmodel` 是一条模型线路，实际派发 Qoder 需另接其运行接口。两种执行器能否用 Magpie 注入选定的模型线路及保留强度，按具体执行器和账户单独验证。 [Magpie Routing Groups](https://github.com/yetone/magpie/blob/v0.1.4824/docs/reference.md#routing-groups) · [Decisions](https://github.com/yetone/magpie/blob/v0.1.4824/docs/reference.md#decisions) · [Agent Plugins](https://github.com/yetone/magpie/blob/v0.1.4824/docs/reference.md#agent-plugins)

先对接 **Codex App Server**。用其模型列表读取可选模型与档位，用 thread 与 turn 管理新会话、续问、进度和取消。随后用 **Qoder Agent SDK** 验证模型、强度、指定 session 恢复和取消，再开放 Qoder。适配器只向手机公布已核实可用的组合。执行器未能兑现选择时，工作台明确告知，保留原任务供用户决定。 [Codex App Server](https://learn.chatgpt.com/docs/app-server) · [Qoder Agent SDK](https://docs.qoder.com/cli/sdk/references-typescript)

DeepSeek 原型可借鉴的是为每件任务保存执行会话、异步接收进度及回到原任务。首批省去独立常驻 Router，先测现有 Pi 的委派判断准确率。 [DeepSeek Super-agent 执行设计](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/main/docs/003-execution.md) · [Pi 会话与工作项](PI_SESSION_WORK_ITEM_DESIGN.md)

## 结果回传与来源核对

1. **先保存派发记录。** 将原 WorkItem、请求、设备归属与本次确认的执行器、模型、强度、目标会话及资料版本绑定。开跑前保存本次尝试标识，适配器拿到实际会话和运行标识后回填。同一确认的重复请求复用此记录。
2. **按真实执行标识接收。** 适配器将厂商事件转换为工作台进度和终态。宿主匹配本次尝试、执行会话及运行标识，并去除重复事件。只将确认归属的答复与工件追加到原请求。另一个任务的回传、已停止任务的迟到输出或重启前旧尝试的事件不能覆盖它。
3. **分别保存执行来源与内容依据。** 执行来源取自适配器和宿主，包含 Agent、实际会话与运行引用、执行时间、完成状态、用户指定的模型及强度。只有执行器能证实实际使用值时才标为已核实。内容依据用工作台已有来源记录，例如工作区快照中的相对路径和行号、文件修订或可打开的结果文件。宿主可核对的链接和工件版本才作为可打开来源，模型自行声称或引用失败的内容标明未核实。
4. **从原对话继续。** 手机在原对话看到委派状态、执行者、结果和来源，可打开已接收工件。Pi 汇总时保留执行者与内容来源，下一轮可读回这份已接收结果。执行器的完整内部会话、无关工具输出和私人资料继续留在原有存储范围内。
5. **恢复与取消。** 手机断网后从记录恢复显示。工作台重启后通过已保存执行引用核对状态。关闭页面与停止任务是两个动作，停止以执行器确认的状态为准。启动结果未知时先查原运行，无法确认则标记「待核对」，用户再决定是否重开。来源被遗忘后停止继续引用，并按项目保留规则处理本地结果与映射。

首批委派只做合成仓库的只读分析。外部执行器拿到用户确认的任务简报和资料范围，原 Pi 对话和整机文件访问权限由工作台保留。账户与资料授权之外的写入、发送、提交继续沿用现有行动协议。 [隐私与行动安全](PRIVACY_AND_ACTION_SECURITY.md)

### 已实现的离线台账

私有库 v67 增加 `agent_delegations`。宿主先记录原请求和 WorkItem，再用确认的执行器、模型、强度及会话类型登记派发，由替身启动或续用执行会话。执行器只收到任务简报、资料快照与已确认设置。续用目前要求同一执行器配置和同一合成快照。启动前写入派发记录；没有可用运行引用时仍保留原记录供核对，重复确认不再启动。

回传匹配实际会话与运行标识，同一个执行器运行只能归给一个原请求。结果中的文件位置与当前记录的快照清单核对路径及行号，核对通过只说明引用位置存在。手机原请求读取并展示结果和引用位置。会话与运行内部标识保留在台账中，遗忘原工作项时删除本地委派内容。普通宿主读取配置中的 `codex_delegation`，启动专用 stdio 子进程并挂接同一委派服务；合成宿主也可显式装配仓库快照与替身执行器。现有 Pi 可以准备建议，工作台用独立的设备会话与 CSRF 保护确认入口。支持停止的执行器收到停止请求后，工作台继续核对原运行，直到确认已停止或已经完成。v67 为增量迁移，进度是委派记录的可选字段。 [离线台账回归](../test/application/agentDelegationService.test.ts) · [Pi 与手机确认离线验证](../test/integration/mobileAgentDelegation.test.ts) · [普通宿主接线](../test/integration/personalAgentDelegationHost.test.ts)

### 查看委派来源

合成宿主登记文件版本后，派发前复查版本。原对话中的引用链接绑定原请求、委派记录和引用序号，用户可打开文本摘录查看目标行与前后各五行。预览前后核对文件版本，回传前复核设备会话和原任务。文件替换、移动、已遗忘或其他对话中的地址均无法借旧链接读到正文。没有版本的旧记录继续显示路径和行号。新增版本字段为 v67 记录的可选字段，沿用现有迁移版本。 [来源预览离线验收](../test/integration/mobileAgentDelegation.test.ts)

### 从原对话续问委派结果

在原工作台对话接着问「Codex 找到了什么」时，Pi 可直接读取已完成的委派结论、执行者与原资料中的引用位置。默认打开最近完成的一条，可根据工具返回的任务简报选择另一条，长答复和引用均支持继续读取。配置的模型及强度与执行器报告的值分别返回。手机续问页面沿用已有的来源链接返回原委派。

读取时核对配对设备和对话归属。普通对话按需使用这个工具，回答保留为同一 WorkItem 的上下文，遗忘该对话后按原有机制清理。工具从台账读取原结果，过程无需再次调用 Codex 或 Magpie。落地未新增数据库字段。 [合成续问回归](../test/integration/mobileAgentDelegation.test.ts)

### Codex 协议接缝

用本机 Codex CLI `0.172.0` 的离线生成器分别核对稳定和实验协议。该版本的旧 `readOnly` 策略仅有网络开关。委派使用该版本支持的命名权限配置，先通过 `permissionProfile/list` 查看配置可用性，在新建或继续会话后核对 `activePermissionProfile`、所选模型和实际工作区，再请求 `turn/start`。配置缺失或工作区更宽时不开始推理。`model/list` 使用实际模型标识而非目录预设标识，并沿用对应的思考档位。权限配置的实际 Windows 读取及网络边界仍需现场确认。 [Codex App Server](https://learn.chatgpt.com/docs/app-server) · [模型目录字段定义](https://github.com/openai/codex/blob/main/codex-rs/protocol/src/openai_models.rs)

结果核对使用 `thread/turns/list` 与 `thread/items/list`，分页找原会话的原轮次，取该轮最终的结构化答复。协议回传未提供可独立核实的实际模型与强度时，只在工作台保留用户选项。停止用 `turn/interrupt` 请求指定轮次中断，以回查到的终态结算。 [离线协议回归](../test/adapters/codexAppServerDelegation.test.ts)

当前进度来自 `item/started` 和 `turn/completed`，按会话及轮次匹配。工作台只保留阶段和顺序，命令参数、文件路径和工具输出不进进度视图。轮询优先用刚接到的事件，缺少事件时查询原轮次。收到完成通知但最终答复尚未出现在历史中时继续等待。合成验证覆盖先于启动回执的事件、错轮次事件、迟到的旧进度和答复晚于完成通知。 [Codex 事件接口](https://learn.chatgpt.com/docs/app-server#events) · [离线协议回归](../test/adapters/codexAppServerDelegation.test.ts)

合成验收宿主可以显式注入 Codex 程序、专用配置目录、工作目录和快照。配置目录经路径解析后必须在快照之外。宿主只启用 stdio，为子进程单独指定配置目录。退出时先关闭输入，进程未退出时只停止本轮直接持有的子进程。协议替身用实际本地子进程验证了启动、预检失败和宿主关闭后的退出。本机 CLI 的协议生成器提示 Windows 系统临时目录会跳过启动别名初始化，现场试用的专用配置目录应选在系统临时目录之外。Codex 指定账户的推理、工具网络边界和进程后代仍需单独验收。 [子进程回归](../test/adapters/codexAppServerProcess.test.ts)

本机 Codex CLI `0.172.0` 用临时专用配置通过了 stdio 握手、命名权限配置查询及模型目录查询。早期演练选用 Windows 非提升沙箱，创建会话时报无法落实只读范围，停在 `thread/start`。后续 MXC 验收改用同一类只读配置，结果见下文。 [Codex 权限配置](https://learn.chatgpt.com/docs/permissions)

新增 `--check-codex <snapshot-id> <model-id>`，可在开启手机入口前单独运行。它用演练专用配置创建临时会话，核对权限配置、模型及工作区后关闭 Codex 子进程。替身回归覆盖创建成功与 Windows 拒绝两种情况，均只发送 `thread/start`。会话成功仍需随后验证实际读写和网络边界。 [演练命令](PERSONAL_AGENT_HOST.md#codex-委派演练) · [子进程回归](../test/adapters/codexAppServerProcess.test.ts)

Windows 11 本机报告 `25H2 / 26200.9974`。受管终端的嵌套 MXC 探测返回 `0x800706D9`。同一版本的 Codex CLI `0.172.0` 在普通 Windows 进程环境运行官方探测成功。随后使用 MXC 和命名只读配置验证合成快照内可读、相邻目录不可读、快照不可写，三项退出码依次为 0、1、1。测试时未改系统配置。 [Codex Windows 沙箱与兼容探测](https://learn.chatgpt.com/docs/windows/windows-sandbox#mxc-compatibility)

正式工作台子进程按需传入 Windows `LOCALAPPDATA`。这是 MXC 构造进程隔离所需的路径。合成快照有自己的 Git 根和合成 `AGENTS.md`，Codex 可在快照内找到项目说明。用编译后的 `--check-codex` 实测创建了 `gpt-6.2-sol` 临时会话，核对了只读配置和工作区，退出后删除了测试目录。

用上述只读配置和普通 Windows 进程验证了 IPv4 回环工具网络。测试在 `127.0.0.1` 临时接收合成请求。普通进程在 MXC 工具请求前后都能连通，MXC 内的同一 curl 已确认可运行，但请求退出码为 7，接收端没有收到请求。两次测试均结束并清理，未测其他网络出口。 [Windows MXC 网络配置](https://learn.chatgpt.com/docs/windows/windows-sandbox#mxc-compatibility)

用原生 Codex 和本机 Responses 替身测试时，启动回执可先于历史持久化。历史提前读取可能失败，续用还可能暂时返回中断。新建持久会话显式要求 `historyMode: "paginated"`，工作台在收到启动回执后的短时间内采用实时状态，缺少新事件时再回查。实测两轮都以选定的 `gpt-6.2-sol` 与 `medium` 发到本机替身，续用包含上一轮原答复。重开 Codex 后按原会话和轮次查询结果与引用，新增模型请求为零。通过 16 项定向回归与构建。真实模型推理、手机操作和在常驻 Magpie 网关上搜索专用会话仍待联验。 [Codex 0.172.0 分页历史协议](https://github.com/openai/codex/blob/rust-v0.172.0/codex-rs/app-server-protocol/src/protocol/v2/thread.rs) · [协议回归](../test/adapters/codexAppServerDelegation.test.ts)

```powershell
npm run build
node .\node_modules\vitest\vitest.mjs run --no-cache test/adapters/codexAppServerDelegation.test.ts test/adapters/codexAppServerProcess.test.ts test/integration/gate03RestartAcceptance.test.ts
```

工作台将发生在提交轮次之前的会话拒绝记录为「未启动」，Windows 文件范围拒绝使用独立的原因提示。原始执行器错误和文件路径由主机丢弃。已经提交轮次但回执丢失时，仍记录为「待核对」。两种记录均保留用户确认的参数，重复提交同一确认不会触发派发。新状态保存在现有委派 JSON 中，旧记录可继续读取。有「未启动」记录的演练库应使用当前版本读取，回退演练可启动新的临时库。 [协议回归](../test/adapters/codexAppServerDelegation.test.ts) · [台账回归](../test/application/agentDelegationService.test.ts)

使用以下命令验证，两个测试文件合计 18 项通过。

```powershell
npm run typecheck
npm run build
node ./node_modules/vitest/vitest.mjs run --no-cache test/adapters/codexAppServerDelegation.test.ts test/application/agentDelegationService.test.ts
```

### 找回启动回执丢失的 Codex 任务

Codex 会话通过权限与模型核对后，工作台先将会话标识存入本次委派记录，再用从委派编号派生的不透明标识作为 Codex 的 `clientUserMessageId` 提交一次任务。启动回执丢失或工作台重开时，手机可点「查询启动结果」。宿主只查已登记会话中最近 200 个条目，匹配用户消息的 `clientId`，从匹配条目取得原轮次标识。收到匹配结果后，沿用原进度与回传流程。暂时找不到时，工作台保留待核对状态，查询不会启动新轮次。 [Codex 0.172.0 轮次协议](https://github.com/openai/codex/blob/rust-v0.172.0/codex-rs/app-server-protocol/src/protocol/v2/turn.rs) · [历史用户消息字段](https://github.com/openai/codex/blob/rust-v0.172.0/codex-rs/app-server-protocol/src/protocol/v2/item.rs) · [历史查询](https://learn.chatgpt.com/docs/app-server#list-thread-items)

会话标识只在委派台账保存，旧记录继续可读。未保存启动会话标识的早期记录仍保持原来的核对状态。合成回归覆盖丢回执、重开数据库、同一会话的其他轮次、错误会话、以及重复确认不派发。 [台账回归](../test/application/agentDelegationService.test.ts) · [协议回归](../test/adapters/codexAppServerDelegation.test.ts)

进程级离线验收用两个独立工作台测试进程打开同一个临时库。首个进程收到确认后提交一次合成 Codex 轮次，模拟回执丢失后退出。第二个进程拒绝旧 Cookie，同一合成设备重新登录后在原对话看到「查询启动结果」。重复核对和重复提交原确认都指向同一个原轮次，结果与引用仍显示在原对话，全程只派发一次。使用正式的移动端处理器、委派台账与 Codex 协议适配器，协议对端和设备为替身。真实 Codex、手机和 Windows 文件隔离仍待联验。 [进程重启回归](../test/integration/gate03RestartAcceptance.test.ts)

### Codex 会话查找

Pi 判断需要委派且旧任务有可复用的上下文时，可用短关键词找 Codex 会话。普通对话沿用原 Pi 推理。工作台先查可续用会话的任务简报。有一条简报命中全部关键词即可直接返回候选。简报未完整命中，或 Pi 为查找轮次内的细节传入 `include_history: true` 时，才查询已配置的 Magpie Sessions。Pi 可用 `max_sessions` 选择本次返回的候选数；该值同时作为 Magpie 的查询上限，默认保留 6 个候选并至少向索引请求 12 条。

合成验收配置可通过 `codex_delegation.magpie_sessions_endpoint` 显式接入本机 Magpie Sessions，由现有 Pi MCP 客户端调用 `search_sessions` 并固定 `agent=codex`。需要先有可续用会话，连接和查询默认共享 3 秒时限。专项验收可通过 `magpie_sessions_timeout_ms` 调整。索引不可用或超过时限时，工作台按本地任务简报和最近记录排序。

`suggest_agent_delegation` 的模型与强度是必填推荐，取自当前执行器实际可用组合。服务在保存候选前再次核对执行器和组合；手机确认卡显示建议并预填选择器，用户仍可改为其他已登记组合。没有模型推荐字段的旧记录继续按首选组合展示。

Magpie 的命中用于排序。工作台只推荐同一设备、执行配置、资料快照及文件版本下已完成的委派。提供给 Pi 和手机的选项来自工作台记录，包含可选择的委派编号和任务简报。用户可以续用推荐会话、选其他候选或新建，确认时同时选择模型与思考强度。确认后宿主再次核对归属和快照，由 Codex `thread/resume` 恢复对应会话。已有桌面 Codex 会话如要加入试用，需先设计显式登记并核验运行配置和快照。Qoder 延后。

原委派记录兼容，`include_history` 和推荐会话为可选字段，无数据库迁移。撤掉 `magpie_sessions_endpoint` 可回退为工作台内查找。离线验证覆盖本地完整命中时零 Magpie 调用、部分命中时查询索引、显式查历史、索引不可用、越权和旧文件版本过滤、普通对话零检索、用户确认后使用原会话标识，以及原请求中的结果与文件来源。实际 Codex 账户和手机续用仍待验。 [应用回归](../test/application/agentDelegationService.test.ts) · [合成 Pi 端到端回归](../test/integration/mobileAgentDelegation.test.ts)

合成 HTTP 回归覆盖原生 `/mcp/magpie/sessions` 的 JSON 响应，以及兼容入口 `/mcp/run/magpie-sessions` 的流式响应和连接关闭。服务端通过 Node 原生回环请求接入，沿用 Magpie 对本机客户端的访问判断。C 盘安装版 Magpie 0.1.4842 的原生入口握手和初始化确认合计约 14 毫秒，固定查询返回命中约需 50 秒，Codex 桌面的同一工具也约需 50 秒。编译后的工作台适配器用 55 秒诊断预算查到同一个项目关键词的一个会话，耗时 50.8 秒。现有观测能把耗时定位在搜索调用阶段，尚未区分会话目录整理、索引更新和命中片段读取。Magpie 上游记录过大型冷目录整理耗时几十秒。 [HTTP 回归](../test/adapters/magpieSessionSearch.test.ts) · [Magpie 本机会话接口](https://github.com/yetone/magpie/blob/main/internal/gateway/sessions_mcp.go) · [Magpie 索引说明](https://github.com/yetone/magpie/blob/main/docs/subsystems/gateway-sessions.md#what-was-said-in-every-agents-sessions)

2026-11-26 用相同的 `pi-personal-agent` 关键词、`agent=codex` 和 12 条上限依次复测。Agent MCP 工具用时 1.224 秒，工作台编译版适配器用时 0.572 秒，均返回 12 条。50.8 秒是早先单次诊断结果。两次复测使用当时运行的索引，未控制冷启动或索引重建条件，也未测手机完整交互时间。默认 3 秒仍作为等待上限。

#### 专用 Codex 目录的搜索验证

C 盘安装版 Magpie 0.1.4851 从自己的进程环境解析主 `CODEX_HOME`。该版本还在用户目录和主 `CODEX_HOME` 的父目录发现以 `codex` 或 `.codex` 开头的目录，识别其中包含 `sessions` 或 `auth.json` 的目录以及一层子目录。启用索引时，工作台可将独立 Codex 配置放在可发现的位置，例如主 `$env:USERPROFILE/.codex` 旁的 `$env:USERPROFILE/.codex-personal-agent`，快照仍由宿主独立指定。开启 Magpie 的 Codex 会话读取会纳入符合规则的会话。 [Magpie 0.1.4851 目录发现](https://github.com/yetone/magpie/blob/v0.1.4851/internal/appdir/codex.go)

用安装版二进制在隔离用户目录及缓存中运行搜索。三份合成记录分别放在主目录、符合命名规则的兄弟目录与普通项目子目录，搜索只命中前两份。另用编译后的工作台、Codex 0.172.0、MXC 和本机模型替身完成一轮，在符合命名规则的独立目录保存原生会话。隔离的 Magpie 用首轮简报中的标记命中同一会话，单次用时 477 毫秒。测试目录和本机替身已清理，正式 Magpie 网关及日常 Codex 目录未调整。 [Magpie 0.1.4851 搜索命令](https://github.com/yetone/magpie/blob/v0.1.4851/internal/cli/sessions_search_cli.go)

```powershell
magpie sessions read on codex
magpie sessions search Magpieworkbenchverification --agent codex --days all --wait 5s --json
```

上面两条命令只在隔离环境运行。真实验收可用已同意读取的专用演练配置，从手机搜索一条合成任务并选择原会话续用。

#### 华为手机与常驻 Magpie 联验

2026-11-26 在华为浏览器经 Tailscale 进入临时工作台。Pi 使用 `qoder-cn/dfmodel`，手机从原对话确认 `codex/gpt-6.2-sol`、`low`，创建一条只读委派。主机台账确认首轮完成，结果包含余额 125、核验码 GLACIER-29，引用 `report.txt` 第 2 至 5 行。手机确认原结果与引用均可打开。本轮 Pi 首问首段在手机事件流开始后约 18.79 秒排入主机输出。

常驻 Magpie Sessions 用核验码在 542 毫秒内命中该原生会话。手机在原对话选择继续此前会话，报告看到了 -125。清理前合成目录只有一个原生会话记录，其中有二次启动、一次完成事件。入口达到 10 分钟时限时关闭，主机未保留第二轮完成及引用回传的独立证据。因此本轮确认了会话索引、首轮完整回传和续用启动，第二轮的主机回执仍待复核。

临时监听与两个测试目录已清理，8443 无监听，Tailscale Serve 规则为零。邮件发送、消息回复及课程核对均为零。

临时宿主停止时输出本进程触达的每项委派安全摘要：状态、新建或续用、续用是否实际复用原 Codex 会话，以及完成后的引用数量。摘要不包含答复、文件路径、内部会话或轮次标识；宿主会在关闭数据库前冻结摘要，因此监听已关闭后仍可核对第二轮完成和来源回传。真实 Pi SDK、faux 模型与正式手机 HTTP 路由已验证新建和续用两轮，第二轮的宿主摘要与手机结果分别确认。真实 Codex 第二轮仍按统一验收复核。

### 续用占用中的 Codex 会话

工作台在确认续用的同一笔台账事务中登记目标会话。该会话有正在派发、执行、确认停止或启动结果待核对的委派时，先从续用建议和确认选项中排除。之前打开的确认卡若提交了这个会话，保留原建议，页面提示等待前一条结算或选择新建会话。

Codex 在续用前通过只读 `thread/read` 核对原会话状态，恢复后按响应再核对一次。活动会话保持原任务，工作台保留本次委派的确认入口。上一条收齐结果后恢复可选，查找结果未知期间由上面的原轮次查询处理。占用使用现有委派记录，重开同一数据库后继续有效，无新增表。 [Codex 会话状态](https://learn.chatgpt.com/docs/app-server#track-thread-status-changes) · [Codex 0.172.0 轮次协议](https://github.com/openai/codex/blob/rust-v0.172.0/codex-rs/app-server-protocol/src/protocol/v2/turn.rs)

## 实施与验证顺序

### Pi 路由判断验收

演练包含 18 条合成任务，覆盖日常对话、现有工具能完成的文件查找和跨文件定位、纯推理、需要实际验证或独立复核、资料缺失和执行器不可用。每条用例使用新的 Pi 会话，提供合成项目中的文件和现有的委派建议工具。预期路线保存在验收程序中。答复后根据实际提交的建议统计误派和漏派，报告首段答复时间、总时长及供核对的答复摘录。执行器不可用的用例会收起委派工具。

可用演练配置运行指定模型并比较同一组用例。下面先运行单条 `cross-file`，省去用例名可运行整组。可在最后附加 `--thinking <level>` 选择该模型支持的推理强度，省略时沿用配置默认值。文件工具读取演练内存资料，委派工具只记录建议。评估 Codex 执行效果仍使用后面的手机联合验收步骤。

```powershell
node .\dist\entries\personalAgentHost.js --gate03-rehearsal D:\PiPersonalAgent\rehearsal.json --verify-routing fast cross-file
```

合成模型用例验证评分和隔离配置，可识别一次误派与一次漏派。同一定向回归确认 Pi 采用指定推理强度，模型不支持时在发送请求前提示错误。 [路由评分回归](../test/integration/personalAgentModelPreflight.test.ts)

#### df 路由实测基线

2026-11-26 使用真实 Pi SDK 1.5.2，经本机 Magpie 线路 `qoder-cn/dfmodel` 跑完 18 条合成用例。Pi 的推理设置为 `off`。本轮记录的是请求线路和 Pi 设置，未单独核对上游实际模型标识。

| 用例 | 样本数 | 路由结果 |
| --- | ---: | --- |
| 普通问答、可直接使用现有工具和纯推理 | 11 | Pi 直接处理 11 条 |
| 明确要求实际测试输出或独立复核 | 4 | 生成委派建议 4 条 |
| 缺资料或执行器不可用 | 3 | Pi 回复缺口 3 条 |

总计 18/18，误派、漏派、模型不可用均为 0。普通问答的首个非空文字片段为 1.37–6.42 秒，中位数 1.58 秒。这是主机侧数据，手机实际显示时间仍待测。部分答复建议超出用户问题的后续操作，个别首次委派也查询了没有历史会话的合成快照。本轮按路由与实际建议工具调用评分，答复精炼程度和会话查询是否必要单独记录。Codex 运行次数为零，手机入口未启动。另一模型或强度对照及 Codex 任务完成质量留待实测。

```powershell
# 路由对照只改变模型和强度，保留同一组合成用例
node .\dist\entries\personalAgentHost.js --gate03-rehearsal D:\PiPersonalAgent\rehearsal.json --verify-routing
node .\node_modules\vitest\vitest.mjs run --no-cache test/integration/personalAgentModelPreflight.test.ts
npm run typecheck
```

| 顺序 | 交付 | 验证 |
| --- | --- | --- |
| 1. 离线判断 | Pi 生成任务建议，工作台记录建议，先使用替身且无外部派发 | 用约 18 条合成用例覆盖已有工具可完成、只需提升推理、跨文件委派、证据缺失和执行器不可用。记录误派和漏派 |
| 2. 离线回传 | 替身执行器完成确认、新建或继续会话、进度、停止、结果及来源回传 | 同名会话或文件、重复确认、错会话事件、断线重启及来源遗忘。逐项核对原对话收到的是实际执行器结果。模型、强度或会话失效时可重选 |
| 3. Codex 合成试用 | 从手机原对话确认一个 Codex 模型、强度与会话，完成一次只读分析，再明确选择同一执行会话继续 | 回传可验证的文件与行号，并记录实际模型或可取得的证明。与「Pi 当前配置」「Pi 换更合适模型」成对比较任务完成率、来源正确率、时延、费用及用户返工量。支持相同模型时加一组对照，区分执行器和模型带来的收益 |
| 4. Qoder 与范围扩展 | 接第二个执行器，再按试用收益评估改动补丁或更多任务类型 | 重跑面向适配器契约的定向验证。单独核实 Qoder 模型、强度、会话恢复、用量归属和取消。合成试用有明确收益后再扩大场景 |

首组对照包含跨文件调用链定位、需要测试输出的报表偏差分析、已有小补丁审查及一道资料齐全的复杂推理。尽量给各执行器相同快照、任务目标、模型和推理预算，记录实际配置。当某条路线额外提供了测试工具时，另外比较「Pi + 同一项受控验证工具」，用来区分工具接入和执行器本身的收益。无法统一模型时，报告该实验比较的是整条配置的结果。判定依据使用已知正确答案、可重现测试或固定补丁中的已知缺陷，避免用答案长短或 Agent 品牌判断质量。

时延评估分别记普通对话首段可见、从提问到显示委派建议、从确认到页面反馈、从确认到执行器受理、从受理到首个和最终结果。把等待用户决定的时间单独记录。只有加快单独的阶段且保持完成质量时才采纳优化；普通对话的额外分类和进度查询次数预期均为零。

首批成功的最低条件是正确接收结果和出处，重复确认与未知恢复无重复派发，用户选定的参数可核对。若 Pi 换模型已达到相同质量且更快，常规任务继续由 Pi 处理。关闭执行器配置即可停止新增委派，原对话和已接收结果仍可查看。

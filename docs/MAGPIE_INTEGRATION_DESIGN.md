# Magpie 与 Personal Agent 的配置分工

本机正式入口为 C 盘官方安装的 Magpie，2026-11-27 核对文件版本为 `0.1.4851`。Agent 插件协议仍按已验证的 `0.1.4777` 文档基线实现。以下结合 Magpie 上游文档、Pi 1.5.2 适配代码和合成回归。真实 Pi 经本机网关的文字、图片合成推理已验收；实际项目资源同步、公开线路归属和远端网关留统一验收。 [合成推理实测](UNIFIED_REAL_ACCEPTANCE_PLAN.md#magpie-合成推理实测)

## 所在层级与权威边界

Magpie 位于产品控制面之外的**配置与资源管理层**，不是请求执行控制面，也不是私密 broker：

```text
用户与工作台
    │ 自然语言、批准、执行和核验
    ▼
Personal Agent control-plane
    │ 已有版本化快照
    ▼
public Pi runner / private broker / Pi SDK
    ▲
    │ 公开模型线路、MCP/Skill 工件、用量快照
Magpie（配置与资源管理层）
```

Magpie 可以维护公开模型 provider/routing、MCP Library、Skill 工件、扩展和经过网关的用量。工作台只从宿主配置读取已核验的模型选项、工具白名单和 Skill 版本；Pi 实际调用仍由工作台宿主发起。Magpie 不能批准个人数据读取或外部写，不能签发设备/账户权限，也不能读取私人 WorkItem、Pi checkpoint、私密原文或批准记录。控制面不因 Magpie 中存在一条资源而自动启用它。

私密语音义模型仍直接使用 local-only runtime。只要请求经过网关，回环地址本身就不能证明模型、路由或请求日志留在本机；因此 Magpie 的公开线路、MCP 和配额能力不能自动延伸到 private lane。

## 可以交给 Magpie 的配置

| 能力 | Magpie 提供什么 | Personal Agent 的接法和现状 |
|---|---|---|
| MCP | Library 维护服务，项目层为 Pi 写 `.pi/mcp.json`。网关密钥可限定服务和工具 | 已能按名引用独立项目文件。工具许可、用途、版本和预算继续由宿主配置。宿主重启应用项目更新。 |
| 通用模型 | Providers 和 Routing 管模型、供应商、账户、线路及额度。可通过网关提供模型目录和调用接口 | 独立 public profile 已用合成网关验证。Pi SDK 读取自己的 `models_path` 和显式 provider/model。Magpie 管公开模型和预算，日常 Pi 维持自己的配置。 |
| Skill 和工作规范 | Library 可分发项目 Skill、同步指令。Pi 项目 Skill 可放在 `.agents/skills` | 工作台已支持配置点名的 `SKILL.md`，通过原有快照核验交给 Pi 按需读取。核验、更新和停用已用合成项目验证。 |
| Pi 扩展和包 | Library 可查看、启停、复制、安装或移除独立 Pi 扩展与包。Pi 扩展也能接分类模型和图像生成 | 当前宿主关闭 Pi 扩展发现。明确需要某个独立能力时走窄适配。例如未来探索公开图像生成时沿用现有结果输出接口，私密输入和图片留本地。 |
| 会话、记忆、用量 | Sessions 查找或恢复受支持的桌面会话。Memory 提供跨 agent 记忆、作用域和摘要。Usage 查看经过网关的请求与消耗 | 可作为公开开发过程和用量的辅助工具。私人 WorkItem、Pi checkpoint 和已确认事实保存在工作台。今后若接共享记忆，先验证按任务指定的只读来源，以及工作台的确认和遗忘规则如何衔接。 |

来源：[Magpie Library](https://github.com/yetone/magpie/blob/main/docs/subsystems/library.md)、[Pi 配置写入](https://github.com/yetone/magpie/blob/main/docs/subsystems/agent-wiring.md)、[应用接入](https://github.com/yetone/magpie/blob/main/docs/integrating.md)、[Memory](https://github.com/yetone/magpie/blob/main/docs/subsystems/memory.md)、[使用与会话视图](https://github.com/yetone/magpie/blob/main/site/public/docs/start.html)。

## 维护与生效

为 Personal Agent 在 Magpie Library 创建独立项目，用项目 `.pi/mcp.json` 和 Skill 工件维护资料连接。为宿主另设 Pi 配置目录，用 `personal-agent:config -- --pi-config-dir <目录>` 从该目录解析 `models.json`、`settings.json` 和 `auth.json` 路径。未显式传入 `--magpie-public-dir` 时，生成器只在固定专用目录 `~/.config/pi-personal-agent/magpie/public/models.json` 已存在时自动采用该目录；它不扫描通用 Pi、其他 Magpie 项目或任意目录。宿主的运行目录、会话与数据仍由其自身配置指定。Magpie 网关可用单独的 `magpie-personal-agent-public` 身份做公开线路分流和用量归属。同一台机器上的桌面 Pi 可以继续使用自己的配置。 [项目资源](https://github.com/yetone/magpie/blob/main/docs/subsystems/library.md) · [网关应用身份](https://github.com/yetone/magpie/blob/main/docs/integrating.md#1-talk-to-the-gateway)

Magpie 的 Agent 插件可由用户安装为 Agents 页的独立条目。Personal Agent 使用专用应用标识、公开模型目录和 Library 目标，宿主保持显式装配。真实验收用 C 盘官方安装版核对项目启停、配置路径、用量归属与宿主重启效果。 [Agent 插件协议基线](https://github.com/yetone/magpie/blob/v0.1.4777/docs/reference.md#agent-plugins)

Magpie 的桌面 Pi 接线会更改其目标目录的 `settings.json`、`models.json`，部分版本会生成扩展。工作台嵌入的 Pi SDK 使用显式模型配置和固定资源加载器。宿主在配置生成时读取专用 `settings.json` 的默认模型；若通过该文件更改默认值，需重新生成对应配置或更新宿主已有的模型选项，再重启应用。 [Pi 配置写入](https://github.com/yetone/magpie/blob/main/docs/subsystems/agent-wiring.md)

当前宿主在启动时读取并核验模型和资源配置，配置有变化时通过重启生效。模型目录会生成稳定修订号，覆盖显示名称、provider、模型标识、推理强度和实际推理配置。即使显示名称和模型标识相同，本机地址、接口类型、输入能力或上下文容量变化也会更新修订号。地址只参与计算，手机只接收修订号和可选项。手机提交和运行中切换都会携带页面读取的修订号，过期时提示重新核对。配置生效仍以宿主重启为准。

1. 桌面端保存后由宿主完成格式、重复 id、默认值、local-only 和摘要核验；快照只在核验成功后提升 `config_revision`。
2. 已开始的 Pi 会话保持原模型、推理强度、工具和 Skill 快照。新配置只供之后启动的新会话使用；正在处理的请求可在宿主允许的模型集合内显式切换，仍只影响下一次模型推理。
3. 手机在打开输入页和页面重新变为可见时读取宿主快照。当前页面直接渲染本次宿主启动的模型目录与修订号；提交时宿主按页面修订和当前配置重新核验。失效、已停用的模型或 Skill 不因旧页面缓存而恢复权限。
4. 桌面配置经宿主重启生效后，手机输入页在回到前台、浏览器从缓存恢复该页或发送遇到旧版本时原地刷新选择器。同一时刻触发的刷新共用一次读取。未手动选择的新对话采用电脑端新默认值，主动选择或从原对话继承且仍有效的设置优先保留。已配对的 Tailscale 手机可在同一页恢复会话，文字和附件留在原页。
5. MCP、Skill、扩展或项目文件的意外改动不会热加载。宿主按已登记摘要启动；来源内容变化后只允许在新启动快照中使用重新核验的版本。

模型额度是模型选择器中的可选辅助信息。宿主从 Magpie 的 `GET /v1/magpie/quotas?kept=1` 读取已保存快照，每个宿主使用 45 秒进程内缓存和 2 秒请求超时，并沿用主动周期更新。手机复用现有模型目录读取宿主快照。新对话和续问的模型列表下显示一行公开线路额度，例如：

```text
Magpie 公开线路                          额度有限
                                        刚刚更新
```

选择器显示「充足」「有限」「已用尽」「暂不可用」。合并多条额度记录时，使用参与计算的最早快照时间。若其中有记录缺少时间，就省略合并后的时间。纯文本记录不参与计算。超过五分钟的快照提示额度可能变化，状态只供参考。页面回到前台时，若模型版本一致，只更新额度行，保留用户的模型、推理强度和输入。额度不会写入 WorkItem、通知或 Pi 工具结果。本机 `--public-chat` 继续用于独立线路诊断，手机沿用一个对话入口。真实 Usage 归属、网关认证和华为展示留统一验收。

正式私人模型沿用直连本机模型。Magpie 网关能在回环地址接收请求并转发给上游，单凭 `127.0.0.1` 无法证明模型在本机。让 Magpie 对私人模型进行路由前，需要另行核对转发目标、失败时的回退、请求记录和处理边界。Magpie 的本机网关允许没有远端有效密钥的回环调用，MCP 仍依赖宿主登记的工具范围。[网关参考](https://github.com/yetone/magpie/blob/main/docs/reference.md)

账户同意、设备授权、私人资料保留、日程主动策略、发信和提交批准由工作台管理。Magpie 的网关额度约束服务调用，工作台的调度规则约束何时主动调查及何时向用户呈现提案。日常从工作台说自然语言，Pi 自主选工具。

## 独立 Agents 条目

仓库提供 `integrations/magpie/personal-agent.agent.mjs`。插件用独立的 `personal-agent` 标识，让 Magpie 把所选公开模型写进 `~/.config/pi-personal-agent/magpie/public` 的 `models.json` 与 `settings.json`。通过生成器 `--magpie-public-dir` 或宿主 `pi.public.magpie_config_dir` 指向该目录。切换在宿主重新启动或下次本机公开诊断时生效，启用时从专用目录取模型及认证配置，断开后使用原宿主配置。 [Agent 插件](https://github.com/yetone/magpie/blob/v0.1.4777/docs/reference.md#agent-plugins) · [安装与配置](PERSONAL_AGENT_HOST.md#magpie-独立条目)

模型调用限定到本机 Magpie 网关，使用 `magpie-personal-agent` 归属。Library 只写同目录的 MCP 和 Skill 目标，启用工具仍由宿主点名，Skill 仍按已有快照登记。此切片支持公开模型切换，并把 Magpie 提供的 `efforts` 原样写成 Pi 的 `thinkingLevelMap`，让工作台只显示该模型实际支持的推理档位；没有档位的模型仍按非推理模型处理。合成网关已验证切换、档位映射、请求归属和恢复原线路。2026-11-27 的 C 盘正式版 `0.1.4924` 实测中，公开通道返回合成标记，Usage 将请求单列为 `Personal Agent`；原桌面 Pi 的三份配置摘要未变化。 [Library 插件目标](https://github.com/yetone/magpie/blob/v0.1.4777/docs/subsystems/library.md)

## Agent 任务委派

Magpie 可为委派执行器提供模型线路、资源配置和用量，部分 Agent Plugins 也可代为启动程序。Personal Agent 宿主掌握用户确认的模型、思考强度和执行会话，并将结果及来源回传到原请求。可在后续评估 Magpie Decisions 对任务分类的收益。 [委派设计](AGENT_DELEGATION_DESIGN.md)

Codex 首批可用本机 Sessions MCP 检索关键词。宿主用搜索命中排序，筛出当前资料快照内可续用的会话，由用户在工作台确认。索引可用性和 Codex 实际会话恢复分别验收。 [Codex 会话查找](AGENT_DELEGATION_DESIGN.md#codex-会话查找)

C 盘安装版已用隔离配置搜索到工作台专用目录内的一条原生 Codex 会话。工作台与日常 Codex 继续使用各自的配置和会话目录。若希望两者可被同一个 Magpie 索引，部署时将工作台专用目录放在 Magpie 支持的发现位置，并在手机端复验原会话的搜索和续用。 [专用目录规则与实测](AGENT_DELEGATION_DESIGN.md#专用-codex-目录的搜索验证)

## 后续语音模型

Magpie 可通过 `/v1/audio/transcriptions` 转发录音转写，也可通过 `/v1/audio/speech` 转发语音合成。手机录音使用独立的 `private_voice_transcription`，整机音频的按时间窗转写继续使用 `private_audio`，朗读沿用 `private_speech`。三项配置分别登记服务和模型；Magpie 线路可设置 `app_id: "magpie-personal-agent"`，以 Bearer 标识归属 Personal Agent 用量。采用外部服务时仍应明确这次允许发送的音频或最终文字。 [Magpie 语音接口](https://github.com/yetone/magpie/blob/v0.1.4777/docs/reference.md#providers-and-the-gateway)

先合验手机录音、可编辑转写及发送，再做答复朗读。用户可以点「朗读」读取已完成的答复，也可以直接要求 Pi 返回一段语音摘要。结果用原请求的音频播放器，仍可读文字。验收记录实际模型、首段可播放时间、取消、音频格式和失败后的文字可用性。首版验收采用合成语音和合成文字，真实模型启用沿用各自的出口批准。

手机录音已完成可编辑转写和原件待发送。`private_voice_transcription` 以固定本机 OpenAI 兼容路径接入 Magpie 转写，并在合成回归中核对模型、语言、Bearer 应用标识、请求格式、取消和回退；`private_speech` 同时服务于 Pi 的语音简报和答复的一键朗读，可选择本机 OpenAI 兼容服务、Magpie 线路或已安装的 Windows 音色。真实 Magpie 语音模型、上游路由、用量归属、华为录制和播放仍留统一验收。

## 按功能推进

1. **已完成离线预检。** `personal-agent:check` 逐项检查点名的 MCP 服务。配置读取与连接实测分别记结果。实测时先选择一个专用项目、一项合成只读 MCP，核对 Magpie 停用外加宿主重启后工具不再可用。
2. **公开模型线路已完成离线与正式 Magpie 验证。** 使用显式独立 public profile、Pi SDK 和合成网关核对模型名、流式答复、归属标签、用量字段及断流处理。切换后新会话发送新模型 ID，保持桌面 Pi 配置，未打开私密模型或数据目录。正式版 Magpie 已在实际合成请求中显示独立的 `Personal Agent` Usage 条目。[配置与命令](PERSONAL_AGENT_HOST.md#本机-magpie-模型诊断)
3. **纯文本 Skill 已完成离线验证。** 在模拟 Magpie 项目目录中，用合成手机请求经 Pi SDK 主动读取一个已核验的 `SKILL.md`。同长度改动也会被拒绝用于新启动。更新登记后读取新版，移除条目并重启后新任务不再加载。实际 Magpie 同步与华为手机留统一验收。[配置说明](PERSONAL_AGENT_HOST.md#启用-magpie-管理的纯文本-skill)
4. **生成 Skill 配置条目。** 审阅 Magpie 分发的 `SKILL.md` 后，用 `personal-agent:skill-entry` 生成指定版本的路径、用途、文件长度和摘要，再将条目加入宿主配置。[命令示例](PERSONAL_AGENT_HOST.md#启用-magpie-管理的纯文本-skill)
5. **已核对本机 Magpie 的公开额度快照。** C 盘正式版 `0.1.4777` 的保存快照含 `remaining` 百分比窗口、可选的绝对用量字段和纯文本窗口。宿主按 Magpie 的供应商标识读取，映射到独立 Pi 公开配置的别名；手机目录仍只收到状态和快照时间。窗口的 `limit` 属于绝对用量，数值 `balance` 属于钱包余额。纯文本窗口及只有格式化余额的卡片不推算额度。实际项目归属、受限网关密钥和华为展示仍留统一验收。[Magpie 额度数据结构](https://github.com/yetone/magpie/blob/v0.1.4777/internal/provider/quotas.go#L944-L999) · [保存快照接口](https://github.com/yetone/magpie/blob/v0.1.4777/docs/reference.md)
6. **已完成下次启动资源来源清单（L0）。** `personal-agent:resources` 汇总宿主配置中的公开/私密模型、Magpie 公开额度来源、显式 MCP、项目文件引用的 MCP 和已登记的私密 Skill；逐项说明来源、版本、工具/文件数量以及项目条目是否不可用。它不读取 Skill 正文或凭据、不探测连接、不调用模型，也不读取私密库；清单只描述下一次宿主启动，保存 Magpie 项目或宿主资源后仍需重启生效。
7. **按实际需要选择扩展。** 图片生成、可选资料检索和用量各自评估。先确认现有 Pi 接口或宿主工具能否直接调用，写操作与私密资料沿用相应的产品流程。

离线复跑使用 `node ./node_modules/vitest/vitest.mjs run --no-cache test/integration/personalAgentMagpieModel.test.ts test/integration/personalAgentPublicMcp.test.ts test/integration/personalAgentModelPreflight.test.ts`，共 11 项通过，类型检查和构建通过。编译后的 `--public-chat` 另用合成 HTTP 响应验证了默认 JSON、逐行 `delta` / `usage` / `done` 和断开后非零退出且没有 `done`。回退可省略 `--stream`，无需迁移数据。

Skill 复跑使用 `node ./node_modules/vitest/vitest.mjs run --no-cache test/integration/personalAgentMagpieSkill.test.ts test/adapters/privatePiSkills.test.ts test/integration/personalAgentModelPreflight.test.ts test/integration/personalAgentHost.test.ts`，共 9 项通过。`npm run typecheck` 与 `npm run build` 通过。编译后的 `--config-check` 使用临时 Markdown 和测试证书分别确认正确摘要通过、同长度改动失败，两次均未创建数据根。回退可移除 `private_skill_files` 并重启，无数据库迁移。

| 规则 | 验证 | 结果 |
|---|---|---|
| 装配以核验过的字节为准 | 替换为等长不同内容，分别运行已启动宿主和新宿主 | 已启动宿主保持原快照，新启动在创建数据根和调用模型前失败 |
| 只加载指定 Markdown 和当前核验版本 | 在来源目录放额外文件，登记新版并以模拟手机请求触发读取 | 新请求初始只见虚拟位置与描述，工具返回新版正文，未见额外文件或原路径 |
| 停用收回新任务工具面 | 移除声明并重启 | 新任务没有 Skill 描述或读取工具，云模型和网络请求均为零 |

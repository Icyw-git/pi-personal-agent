# R10 L0 合成 soak 运行器

日期：2026-11-14。状态：**R10 L0 合成 soak 与本地-only live 运行器已落地。live 默认 24 小时、每 60 秒 tick，不接飞书、不开 HTTP、不调用模型或业务连接器；2026-11-14 21:47 启动过一次默认 24h，21:52 因切换短时测试而停止；Windows 下 SIGINT 未生成 report，因此不计为有效运行。随后完成 60 秒清醒测试，并加入睡眠/时间断层检测。2026-11-15 E1-g-1 为 live 运行器注入可替换运行时，离线覆盖睡眠后 deadline 先到、gap 停止、关闭落盘失败，并补单实例与重复运行证据目录；仍无真实定时唤醒、长时常驻或真实投递。**

关联：[分阶段交付路线图](DELIVERY_ROADMAP.md) · [真实集成授权清单](REAL_INTEGRATION_CHECKLIST.md) · [隐私与行动安全](PRIVACY_AND_ACTION_SECURITY.md)

## 1. 目的与边界

R10 的功能逻辑（切片 1–10）此前已有单点测试和演示，但缺少一个跨多日、持续 tick、注入通知失败并中途重启的整体证据。本运行器补上这一层：

- 使用注入时钟模拟 7 天、每小时一次 `scheduler.tick`，进程内没有 timer、没有网络、没有模型、没有外部写。
- 每天新增一个合成收集项，保持有界的新建议输入。
- 通知通道每第 3 次投递失败一次，验证 Delivery 进入重试并在下一 tick 恢复。
- 在 soak 中点关闭并重新打开同一数据根，验证 occurrence 与建议去重仍然有效。
- 结束时校验计数与唯一性，异常直接失败退出。

**不证明**：真实进程运行时长、RSS/Private Bytes、句柄/线程、真实飞书推送、HTTP 监听、自启动、真实账户撤销或 L3 验收。

## 2. 运行方式

### 2.1 合成 soak（逻辑层）

```bash
npm run r10:soak
```

默认 7 天、每小时 tick；测试使用 3 天版本（`runSoak({ days: 3 })`）。

```bash
npm run r10:soak
```

实测输出（2026-11-14，Node v24.13.1）：

```text
soak: ticks=168 occurrences=1316 already_recorded=1149 produced=8 quiet_ticks=63 quiet_produced=0 restarts=1 suggestions=8 open=8 deliveries=8 unique_deliveries=8 attempts=11 delivered=8 failed_attempts=3 connector_calls=0
note: synthetic L0 soak only; not an L3 real residency report
```

### 2.2 本地-only live soak（真实计时）

```bash
npm run r10:soak:live
# 或指定时长/目录：
node dist/entries/r10LiveSoak.js --minutes 1440 --tick-ms 60000 --root D:/pi-personal-agent/.private-data/r10-soak
```

- 默认 24 小时、每 60 秒 tick，使用 `SystemClock` 真实计时。
- 只写本地 SQLite、Delivery/outbox、`soak.jsonl`、`health.json` 与退出时的 `report.json`；不 relay 到外部通道。
- 首次运行在空数据根写入合成策略与一个截止项；复用数据根不会重复播种。
- SIGINT/SIGTERM、到期或出现 `stop` 文件时有界退出：停止新 tick、等待当前 tick、写报告、关闭 store、删除 `soak.pid` 与 `stop`。
- 连续 5 次 tick 失败会停止并返回非零退出码。
- 每次 tick 记录与上次开始的墙钟间隔；超过 `max(3×tick, 30s)` 记一次 gap，超过 5 分钟直接停止，`stop_reason=gap`、`continuity_ok=false` 并返回非零。睡眠/休眠会因此被标记为不连续。
- 只要发现断层，CLI 就返回非零。先触发到期回调时，报告仍保留 `stop_reason=deadline` 供诊断，同时标记窗口未完成。

60 秒清醒测试（1 秒 tick，使用独立目录）：

```text
live_soak_stop: reason=deadline ticks=60 failures=0 gaps=0 max_gap_ms=0 continuity=ok occurrences=0 produced=0 suggestions=0 deliveries=0 pending_outbox=0 rss_mb=69.1
```

3 秒冒烟（100ms tick）：

```text
live_soak_stop: reason=deadline ticks=28 failures=0 occurrences=0 produced=0 suggestions=0 deliveries=0 pending_outbox=0 rss_mb=77.4
```

短时测试只验证循环、连续性、健康文件与退出；60 秒内没有达到 1 小时调度窗口，因此 occurrence 为 0 是预期结果。

**如何优雅停止后台 live soak**：在数据根创建 `stop` 文件，下一个 tick 会停止、写 `report.json` 并删除控制文件：

```bash
# Git Bash
touch .private-data/r10-soak/stop
# PowerShell
New-Item -ItemType File .private-data/r10-soak/stop -Force
```

不要依赖 `taskkill /F`：它会跳过报告写入。SIGINT 在 Windows 后台进程上也不一定触发 Node handler；`stop` 文件是跨进程可控的停止方式。

2026-11-14 21:47 启动的 24h 运行已在 21:52 停止，未生成 `report.json`，只作为“未完成运行”记录，不作为 L3 证据。

### 2.3 E1-g-1：注入运行时、单实例与证据目录

`runLiveSoak` 接受可选 `runtime`（`ports/soakRuntime.ts`）；缺省使用 `infrastructure/systemSoakRuntime.ts`，把墙钟、`setInterval`/`setTimeout`、SIGINT/SIGTERM、RSS、进程存活判断、原子写与删除收在一处。该端口只服务 soak 运行器，不暴露网络、子进程或自启动。测试注入 fake 运行时并按需推进时间，因此下列故障可确定性复现：

- **睡眠后 deadline 先到**：deadline 回调直接停止，不再补 tick；停止时补一次尾部 gap 观测，超过 `max(3×tick, 30s)` 记 gap，运行会标记 `continuity_ok=false`，不会把睡过窗口的运行伪装成连续。tick 内超过 5 分钟仍按 `stop_reason=gap` 停止。
- **关闭落盘失败**：`report.json`、`health.json` 与按次证据副本分别捕获写入错误，设置 `shutdown_degraded=true` 并写安全日志 `soak.persist_failed`；停止流程仍在 `finally` 中清除定时器、注销信号、关闭 store 并清理自有 `soak.pid`/`stop`，不会挂起。CLI 在降级、连续失败上限或 gap 时返回非零。
- **单实例**：启动时用仅当文件不存在才成功的原子创建取得 `soak.pid`（AUDIT-08），在打开数据库与初始化之前完成，消除了“先检查、初始化后再普通写 pid”的竞争窗口；已有存活持有者（包括本进程 pid）时直接拒绝（`soak already running`）；陈旧或损坏占位在确认内容未变后删除并重试，最多 3 次，持续争用则失败关闭；初始化失败只释放自己的占位，退出时也只删除内容仍等于本进程 pid 的文件。
- **重复运行证据**：每次运行写 `runs/<run_id>.json`，保留最近 20 份并按文件名淘汰更旧副本；`report.json` 与 `health.json` 仍是最新指针。证据只含计数、时间、状态与 RSS，不含正文或路径。

报告新增 `run_id` 与 `shutdown_degraded` 字段；`live_soak_stop` 行同步输出 `run_id=` 与 `shutdown=`。

## 3. 不变量

| 不变量 | 含义 |
|---|---|
| `occurrences > 0` | 调度确实产生了有界 occurrence |
| `already_recorded > 0` | 同刻/重启后重复 tick 被去重 |
| `restarts = 1` | 中途重启边界被覆盖 |
| `quiet_ticks > 0` 且 `quiet_produced = 0` | 静默时段不产生新建议 |
| `1 ≤ suggestions ≤ 60` | 建议数量有界，不随 tick 无限增长 |
| `deliveries = unique_deliveries` | 同一来源 revision 不产生重复 Delivery |
| `attempts = delivered + failed_attempts` | 通道尝试计数自洽 |
| `delivered > 0` 且 `failed_attempts > 0` | 正向投递与失败重试都被覆盖 |
| `connector_calls = 0` | 调度/通知不触发业务连接器 |
| `external_effects = none` | 无外部副作用 |

## 4. 与 R10 soak 观察项的对应

| 文档观察项 | 本运行器 | 真实 soak 仍需 |
|---|---|---|
| occurrence 去重、misfire、队列满、账户撤销、主机重启 | 去重、重启、静默、预算 | 队列满、账户撤销、真实主机重启 |
| 受理/runner/broker/connector/存储/delivery 分项健康 | 存储与 delivery 计数 | runner/broker/connector 健康探针 |
| RSS/句柄/线程/子进程/模型用量/通知失败 | 通知失败与重试 | 进程级资源与真实模型用量 |
| 重复外部动作 0、unknown 自动重发 0、未授权出口 canary 0 | `connector_calls=0` | canary 出口与真实动作 |
| 静默时段、snooze/dismiss、去重、每日预算 | 静默与去重 | 每日预算边界、snooze/dismiss 长期组合 |
| 有界 shutdown 后无未登记 timer/watcher/socket/子进程 | 无 timer/网络，store 关闭；E1-g-1 注入运行时并断言停止信号注销与降级下仍有界返回 | 真实句柄/子进程审计 |
| 日志/备份/缓存轮转，unknown/tombstone 不被清理 | 未覆盖 | 保留期与轮转实测 |

## 5. 真正常驻仍需要的授权参数

按 [真实集成授权清单](REAL_INTEGRATION_CHECKLIST.md) 第 2 节 R10，启动真实 soak 前必须由用户点名：

- 通知通道：真实飞书应用/凭据、推送服务、接收人。
- 监听：绑定地址、端口、TLS 证书、是否仅本机。
- 常驻：启停方式、自启动项、运行时长、静默时段。
- 预算：模型请求/费用上限、每日提醒上限。
- 观察：soak 时长、健康指标、故障联系人。
- 回退：停止顺序、撤销自启动、删除规则。

未获得这些参数前，系统不会开启 HTTP 监听、真实推送、自启动或常驻 timer；本运行器只作为 L0 逻辑证据。

## 6. 文件与验证

- 合成运行器：`src/entries/r10SoakDemo.ts`（导出 `runSoak`）。
- live 运行器：`src/entries/r10LiveSoak.ts`（导出 `runLiveSoak`；默认 24 小时、60 秒 tick；本地-only；可选注入 `SoakRuntime`）。
- 运行时端口与系统实现：`src/ports/soakRuntime.ts`、`src/infrastructure/systemSoakRuntime.ts`。
- 测试：`test/entries/r10Soak.test.ts`（3 天、72 tick）与 `test/entries/r10LiveSoak.test.ts`（12 项：2 项真实计时/stop 文件回归 + 10 项注入运行时的睡眠 deadline、gap 停止、report/health/证据落盘失败、单实例 pid 归属、证据保留 20 份、原子占位争用、运行中第二实例不覆盖健康/报告、初始化失败释放占位、建议计数不受列表上限影响）。
- 全量（E1-g-1 后）：99 个测试文件、916 项通过、1 项跳过（共 917 项）；`typecheck` 与 `build` 通过。本切片新增 6 项、未新增文件，schema 仍为 22。

<a id="gate-10-offline"></a>

## 7. GATE-10 连续运行判定与验收准备

`report.json` 和按次证据副本记录 `requested_duration_ms` 与 `continuous_window_completed`。只有首个停止请求来自到期回调、请求时已达到计划时长、且整段未检测到时间断层，才记为完成连续窗口。提前停止即使没有断层，也只表示已观测区间连续。睡眠跨过截止点、到期回调先到时，墙钟时间超过计划也仍是未完成。先收到的停止请求决定停止原因，之后的回调不能覆盖它。

离线回归覆盖正常到期、手动提前停、手动停止与到期回调交错、以及睡眠跨过截止点。复跑命令为 `node node_modules/vitest/vitest.mjs run --no-cache test/entries/r10LiveSoak.test.ts test/entries/r10Soak.test.ts`，使用临时合成库。

正式 L3 验收固定批准的时长、版本、启停方式、读取范围、通知接收人、静默、预算和保留窗口。报告单列调度与各组件健康、资源采样、真实通知投递、撤销与恢复证据。连续窗口完成只是时间条件，落盘降级与上述缺项仍需单独确认。提前停止或睡眠断层的报告保留为独立证据，不拼接成一次完整验收。真实常驻留到统一验收。

<a id="gate-10-windows-local-run"></a>

## 8. Windows 短时连续运行、同库恢复与停机（2026-11-20）

用 Windows 上的 Node.js `v24.13.1` 和实际系统时钟运行本地 soak CLI。临时库里只有两条合成策略与一个合成收集项。两条策略间隔均为 6 秒，一条处在上海时区静默窗口，另一条的每日预算为一次建议产出窗口。首次运行计划 45 秒，第二次用同一临时库，计划 30 秒，期间创建 `stop` 文件。两次均以 1 秒间隔检查，未启动 HTTP 或外部服务，也未启用自启动。

| 规则 | 验证 | 实测结果 |
|---|---|---|
| 正常到期可登记完整窗口 | 使用原生计时运行，检查健康文件、退出原因、时长、断层和 RSS | 首轮正常到期，实际 45,027 ms，共 45 次检查，无失败或断层。报告标记完整，退出 RSS 为 75,849,728 字节 |
| 运行中的库只允许一个实例 | 首轮运行期间启动竞争进程，检查退出码、原 PID 和健康文件的运行标识 | 竞争进程退出码为 1，提示已有实例。原占位和健康文件仍归原实例 |
| 静默和预算都约束实际调度 | 只读核对库内各策略的窗口、建议与通知记录 | 7 个静默窗口、6 个预算拦截窗口。开放策略只产生 1 条建议，静默策略产生 0 条。唯一通知留在本地待处理队列，投递尝试为 0 |
| 同库重启保留去重和独立证据 | 比较两个进程前后的策略数、窗口键、窗口记录和通知记录 | 重启后新增 1 个调度窗口，已有窗口记录原样保留，重复窗口和新增建议均为 0，本地通知未重复。两个按次报告均已落盘，首轮报告字节未变 |
| 提前停止不计入完整窗口 | 第二轮有 7 次健康检查后写入 `stop` 文件，检查回执和运行残留 | 实际 7,105 ms，退出原因 `manual`，连续窗口标记为未完成。占位和停止文件已清除，两个进程均退出，临时库随后清理 |

首轮验收脚本把本地通知记录数当成外部投递数，修正后复测，以本地通知状态和 `attempts=0` 核对。两轮复测的日志与进程输出均未出现合成私密标记。其他进程资源指标、真实通知、真实来源与 L3 长时间运行未验。

构建 `npm run build` 通过。现场复测使用 `node dist/entries/r10LiveSoak.js --seconds 45 --tick-ms 1000 --root <临时合成根>`，竞争和重启阶段分别使用 `--seconds 2` 和 `--seconds 30`，临时根保持相同。以下定向回归在隔离家目录和临时目录中运行，4 个文件、67 项通过。

```powershell
node .\node_modules\vitest\vitest.mjs run --no-cache test/entries/r10LiveSoak.test.ts test/entries/r10Soak.test.ts test/application/scheduler.test.ts test/domain/scheduler.test.ts --reporter=dot
```

<a id="gate-10-windows-fault-recovery"></a>

## 9. Windows 计时断层、存储降级与资源清理（2026-11-20）

三个独立临时合成库分别运行同一编译后的 CLI。计时用例在第二次健康检查后暂停 Node 事件循环 32 秒，使用实际系统时钟。两个存储用例分别把 `report.json` 或 `health.json` 的目标路径预先建成目录，让 Windows 拒绝文件替换。没有让 Windows 进入睡眠，也没有启动监听或真实通道。

| 规则 | 首轮发现 | 修正后实测 |
|---|---|---|
| 计时断层不得被视为完成 | 计划 9 秒的窗口跨过断层，报告标为未完成，但 CLI 退出码仍为 0 | 观测到 32,105 ms 断层。保留到期原因，连续窗口标为未完成，退出码为 1 |
| 主报告发布失败时，归档须反映降级 | 主报告替换失败，CLI 返回非零，已保存的归档却仍显示正常 | CLI 退出码为 1，主报告未发布，按次归档明确标记 `shutdown_degraded=true` |
| 连续健康写入失败应触发有界停机 | 每次调度成功会过早清零失败计数，累积 39 次失败后才随 10 秒截止退出 | 第 5 次连续失败时主动停止，实测 1,057 ms。报告和归档都标记降级，退出码为 1 |
| 退出后清理本轮控制文件 | 两种替换失败分别留下一个 `.tmp` 文件 | 三个进程均退出，没有运行占位、停止文件或写入暂存文件残留 |

现场用 `node --import <计时注入脚本> dist/entries/r10LiveSoak.js --seconds 9 --tick-ms 1000 --root <临时合成根>` 验证断层，用不同的临时根分别执行 `--seconds 3 --tick-ms 250` 和 `--seconds 10 --tick-ms 250` 验证两种写入失败。编译和类型检查通过。复跑上方四文件 Vitest 命令，70 项通过。临时库已清理，无依赖或数据库迁移。Windows 实际休眠、真实通道和 L3 常驻继续待验。

## 10. 通知退避与进程恢复（2026-11-20）

同一合成邮件的通知先失败并按截止时间退避，随后在投递过程中结束测试进程。从同一库恢复后仅重试原通知，成功后再次重启无新增投递。原业务回执保持一致。见[通知与恢复联合验收](REAL_INTEGRATION_CHECKLIST.md#gate-02-10-notification-restart)。

<a id="gate-10-windows-resource-pause"></a>

## 11. Windows 三分钟连续运行、资源采样与策略暂停（2026-11-20）

使用 Node.js `v24.13.1`，从当前源码构建到本轮临时目录。合成库仅登记两条每 6 秒到期的策略和一条合成收集项。一条策略每日预算为一个产出窗口，另一条策略在本轮全程处于静默时段。用独立本机进程通过现有 `automation.pause` 降权入口暂停预算策略，并在运行结束后只读核对库内窗口和通知。

| 规则 | 实测结果 |
|---|---|
| 到期并完成连续窗口 | 请求 180,000 ms，实际 180,017 ms。179 次检查，0 失败、0 断层，CLI 正常到期，报告标记连续窗口完成 |
| 记录 Windows 进程资源 | 约每 3 秒共记录 60 个样本。启动后 3 秒起 RSS 为 69.5–82.6 MiB，峰值 186 个句柄、12 个线程。采样中的唯一子进程经可执行文件路径核实为 Windows 控制台宿主 `conhost.exe`，复核时已随 Node 退出 |
| 静默、预算和运行中暂停生效 | 预算策略产出 1 条建议，另有 14 个窗口受限。约第 91 秒暂停后，该策略新增窗口为 0。另一条共 30 个静默窗口，其中 23 个在暂停后写入。库内共 45 个不同窗口，无重复记录 |
| 保留通知并确认无外部投递 | 1 条通知留在本地待处理队列，0 次投递尝试，0 个外部行动计划。合成私密标记未出现在进程输出、日志、健康、报告或资源样本中 |
| 正常退出及清理 | 两轮 Node 进程均已退出。复跑无 `soak.pid`、`stop` 或写入暂存文件残留。两轮临时库、隔离配置、采样脚本和构建目录已删除 |

首轮资源断言未区分 Windows 控制台宿主与应用启动的进程。复跑保留子进程名与资源样本，经本机进程路径核对后，用独立脚本完成验收。报告的 `occurrences` 包含已登记窗口的再次检查，持久化窗口数以库内记录为准。

复跑的主报告与按次归档的 `stopped_at` 和 `duration_ms` 相差 2 ms，其余字段一致。报告生成在两次写入前分别读取时钟，修复及复验见[下节](#gate-10-report-snapshot)。本批覆盖三分钟合成运行、应用策略暂停和指定进程资源采样。真实来源撤销、真实通知、正式 L3 时长及部署环境仍待验收。

构建使用 `node .\node_modules\typescript\bin\tsc -p tsconfig.build.json --outDir <本轮临时构建目录>`。现场运行 `node <本轮临时构建目录>\entries\r10LiveSoak.js --seconds 180 --tick-ms 1000 --root <合成数据根>`。复跑本页第 8 节的四文件 Vitest 命令，70 项通过。

<a id="gate-10-report-snapshot"></a>

## 12. 主报告与归档一致性及写入失败复验（2026-11-20）

停机后生成一次运行报告，主报告与按次归档共用结束时间、时长、资源和计数。写入失败时将可保留报告标记为降级，沿用同一次运行的数据。既有报告格式、启动命令和数据库结构无需迁移。

| 规则 | Windows 实测 | 结果 |
|---|---|---|
| 到期完成连续窗口 | 临时合成库计划运行 2 秒 | 实际 2,014 ms，退出码 0，窗口完整，两份报告逐字节一致 |
| 提前停止保留原结论 | 计划运行 6 秒，首次健康记录出现后创建 `stop` 文件 | 实际 124 ms，退出码 0，原因是 `manual`，窗口未完成，两份报告逐字节一致 |
| 主报告替换失败时标记归档降级 | 将 `report.json` 目标建成目录 | 退出码 1，归档保留 `shutdown_degraded=true` |
| 归档失败时标记主报告降级 | 用普通合成文件占据 `runs` 目录路径 | 退出码 1，主报告保留 `shutdown_degraded=true`，原占位文件未被覆盖 |
| 健康发布连续失败时有界停止 | 将 `health.json` 目标建成目录 | 第 5 次失败后于 448 ms 停止，退出码 1，两份降级报告逐字节一致 |

定向回归用测试时钟模拟归档耗时 25 ms。修复前提前停止及主报告失败场景共 3 项失败，修复后第 8 节四文件命令 70 项通过。`node .\node_modules\typescript\bin\tsc --noEmit` 与临时构建通过。Windows 现场对五个隔离数据根运行 `node <本轮临时构建目录>\entries\r10LiveSoak.js --seconds <2 或 6> --tick-ms 100 --root <合成数据根>`，核对退出码、报告与控制文件清理，验毕删除本轮构建和临时库。全程未启动监听或接入真实来源和通知。正式 L3 仍待验收。

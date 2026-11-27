# GATE-03 手机私密工作台真机验收方案

更新于 2026-11-20。华为手机已通过 Tailscale 自动登录、单次模拟派发，以及手机断网和 Windows S0 待机后的恢复验收。恢复后可打开原计划和回执，通过只读查询确认同一操作。验收监听已关闭。本文保留原 Passkey 方案及独立密码历史记录。 [Tailscale 真机验收](#gate-03-tailscale-live) · [断网与睡眠恢复](#gate-03-network-sleep-recovery) · [路线图 GATE-03](DELIVERY_ROADMAP.md#gated-work)

## 现场配置

| 项目 | 执行前填定或检查的值 |
|---|---|
| Windows 主机及运行身份 | 具体主机、运行进程的本地身份、当前验收代码版本。专用临时数据根与日常工作台、Pi 和邮箱配置分开。 |
| 手机 | 一台指定设备，记录系统、系统浏览器及版本。可使用本机屏幕锁完成 WebAuthn 用户验证。 |
| 私有网络 | 已批准的私有覆盖网络、主机与手机节点、绑定的私有接口 IP 和允许访问的节点。电话端使用同一网络内可解析的私有主机名；验证其他节点不可达。 |
| HTTPS `origin` | 手机地址栏使用的固定 `https://主机名[:端口]`，没有尾斜杠、查询参数或路径。私有 DNS 将该主机名指向指定私有接口。 |
| WebAuthn `rp_id` | 与 `origin` 的主机名完全一致，不带端口。注册、登录和批准使用同一对值。 |
| `bind_host` / `port` | 选主机已拥有的 RFC1918 IPv4 或 ULA IPv6 地址及一个空闲端口；以下示例选 8443。当前校验拒绝通配、公网和 CGNAT 地址。回环只用于主机本地预检。 |
| `cert_path` / `key_path` | 主机上的两个绝对路径。证书包含所选主机名，有效且完整的链能被手机信任；私钥由指定运行身份读取。 |
| 会话与清理 | 一次手动运行，约定开始、最长时长、停止方式与清理人。单独记录本次创建的测试凭据、临时库和任何获准设置，供结束后逐项撤销。 |

[可直接用于离线预检的 Windows 配置样例](gate03.synthetic.example.json)如下。主机名、私有地址、证书路径和端口均为样例值。真机验收前另存副本，按上表替换。宿主要求 `origin` 的端口（省略时为 443）与 `port` 一致，RP ID 使用主机名。

```json
{
  "origin": "https://workbench.example.test:8443",
  "rp_id": "workbench.example.test",
  "bind_host": "192.168.50.10",
  "port": 8443,
  "cert_path": "D:\\gate03-example\\cert.pem",
  "key_path": "D:\\gate03-example\\key.pem"
}
```

[TLS 配置校验](../src/application/mobileTlsConfig.ts)检查字段、地址和路径格式。`--check-tls` 额外读取点名的本地 PEM 文件，检查证书 DNS 名、有效期、私钥匹配和 TLS 能否加载该组合。`--check-bind` 只读核对 Windows 活动网卡地址及已有 TCP 监听。私有 DNS、手机信任链及手机与非允许节点的可达性需要在现场独立核验。示例值不写入应用默认配置。

## 放行前确认

- [GATE-03 合成宿主](../src/entries/gate03MobileHost.ts)通过 [HTTPS 适配器](../src/adapters/http/gate03Https.ts)接入现有手机工作台，仅开放首次注册、登录、当前计划的批准与执行、台账核对和退出。只接受配置中的 HTTPS 主机名和端口，不采信代理转发头。该入口不使用日常工作台数据库、邮箱配置或飞书；不接任何真数据。
- 由本机宿主先创建唯一的测试设备和注册挑战。手机打开 `<origin>/mobile/enroll`，输入本机终端显示的口令后点「创建 Passkey」。合成宿主的口令绑定本次设备，只在终端显示，从签发起五分钟失效，成功后立即作废。手机创建可发现凭据并要求用户验证；宿主校验同一 `origin`、RP ID 和挑战，只登记公开材料。页面完成后复制设备标识，再打开登录页。注册本身不登录。
- 合成登记页明确请求手机自带的认证器，兼顾新旧浏览器要求可发现凭据的两种标记。利用手机锁屏验证创建的凭据，可在后续登录时由同一个凭据提供方找到。
- 宿主使用一个全新的临时私有库，只装配 `fake-email` 和模拟通知。固定动作是 `sender@example.test` 向 `recipient@example.test` 发送主题 `GATE-03 合成邮件`、正文 `GATE03-SYNTHETIC-BODY`、无附件的邮件。有效派发次数上限为 1。模拟发送受理后令第一次回执查询失败，保留同一 `operation_id` 供第二次查询。
- 手机访问地址、部署身份或证书不符，浏览器无法完成用户验证，非指定节点能够访问，或出现未预期的外部连接时，停止并记录现象。派发响应异常时保留原计划与回执，只核对原动作。

离线预检命令可直接使用示例配置；它创建临时合成库，调用注册路由后清理退出，不读取证书，也不绑定端口：

```powershell
npm run build
node .\dist\entries\gate03MobileHost.js --check .\docs\gate03.synthetic.example.json
```

填好现场配置并准备好本地证书后，先运行下列命令。它只读取配置和点名的本地证书、私钥，输出固定结果或错误码，无监听、无临时数据库，也不向系统安装证书。证书必须通过 DNS SAN 覆盖 `rp_id`，不接受仅在证书通用名称（CN）中出现的主机名。仅检查本机文件与 TLS 加载，无法证明手机信任该证书。

```powershell
node .\dist\entries\gate03MobileHost.js --check-tls <已填写的配置文件>
node .\dist\entries\gate03MobileHost.js --check-bind <已填写的配置文件>
```

真机批次另获授权后，在指定 Windows 主机的交互终端执行 `node .\dist\entries\gate03MobileHost.js --listen <已填写的配置文件>`，启动时会再次检查本地证书和私钥。终端命令 `status` 查看模拟发送、查询计数和回执状态；`revoke` 吊销当前测试设备并使会话失效；`stop` 或 Ctrl+C 停止受理。宿主从监听成功起最多受理十分钟，到期走相同的停机流程，等已接收的请求结束后清理本次临时库。注册挑战和计划期限从本机创建时起算。保留终端供现场操作，勿记录口令。重启会创建全新的一次测试，不可用重启处理本次派发结果不明。

## 真机操作与通过条件

| 步骤 | 手机和主机上应看到的结果 |
|---|---|
| 0. 首次注册 | 从待验收手机打开注册页，输入本机口令并完成用户验证。页面返回唯一测试设备标识；同一口令不可再次注册。 |
| 1. 登录 | 从手机系统浏览器打开 `<origin>/mobile/login`，完成 Passkey 用户验证后进入待处理页。登录前直接打开行动页应被拒绝；待处理页只列一项，该页不显示正文。 |
| 2. 预览 | 打开该行动，主机配置已固定合成发送账户。手机上核对收件人、实际主题与正文、无附件以及计划期限。页面响应包含 `Cache-Control: no-store`。 |
| 3. 批准 | 选择「批准此版本」并完成新的 Passkey 用户验证。批准后可看到独立执行入口，主机模拟发送计数仍为 0。 |
| 4. 执行 | 单独点执行一次。模拟发送计数为 1，第一次回执查询计数为 1；结果显示已执行、待核对，对应 `succeeded / unverified`。重放原执行请求不得增加发送次数。 |
| 5. 核对 | 打开「台账关注」，选择原计划的「查询核对」。预期为 `succeeded / verified`，两次查询指向同一操作，发送计数仍为 1。若手机在收到响应前断网，恢复后先打开原台账查询。 |
| 6. 吊销与清理 | 在本机终端执行 `revoke` 吊销测试设备，原会话的私密页面与写请求均不可用，发送计数仍为 1。移除浏览器中的站点会话和本次测试 Passkey。 |

验收记录只保存时间、主机与浏览器版本、步骤、状态、模拟发送/查询计数及非敏感错误码。执行、核对、通知送达分别记账，本次真实通知记为未测。先在宿主仍运行时吊销测试设备并验证原会话失效，再执行 `stop` 确认端口关闭与本次临时库清理，最后移除手机上本次创建的测试 Passkey 和站点数据。若现场新增了临时证书信任或网络规则，按批准清单逐项恢复。 [真实集成授权清单](REAL_INTEGRATION_CHECKLIST.md)

## 本批离线回归

[合成验收用例](../test/application/gate03MobileAcceptance.test.ts)直接调用新宿主。注册、登录、批准执行实际下发的页面脚本，用替身模拟 DOM 与手机凭据接口，并由真实 ES256 验证器验证合成签名。执行与核对调用同一宿主的 HTTP 处理器；SQLite 和连接器均为临时合成环境。

| 规则 | 验证 | L0 结果 |
|---|---|---|
| 只接受配置的 HTTPS 主机 | 用未绑定的 HTTP 对象检查主机、路径和转发头；另用临时合成 PEM 构造 HTTPS 对象 | 拒绝错配或重复 Host、绝对请求目标与跨主机路径，不采信转发头；HTTPS 对象未绑定端口。 |
| 首次注册受本机口令约束 | 错口令、跨站、伪造票据 ID、过期和成功后重放；执行注册脚本和登录脚本 | 无效注册被拒；注册成功不签发会话；随后可以用已登记的凭据登录。 |
| 登录后才可看正文 | 登录前请求待处理列表，登录后对照列表、行动页和台账 | 登录前返回 401；行动页显示收件人、主题和正文，并使用 `no-store`；其他两个已检查视图均未出现正文。 |
| 批准与执行分开 | 先验证签名并记录批准，再执行，最后重放同一请求 | 批准时发送 0 次，执行后发送 1 次，重放返回 409 且计数仍为 1。 |
| 核对同一次操作 | 首次回执查询注入失败，再从台账发起查询 | 先显示 `succeeded / unverified`，两次查询指向同一操作，最终持久回执为 `verified`，发送计数仍为 1。 |
| 吊销使原会话失效 | 从本机吊销后继续使用原 Cookie 请求计划和派发 | 两者均返回 401，发送计数仍为 1。 |

实际监听、DNS、TLS 握手、真实手机浏览器与 Passkey、OS 隔离、飞书和真实邮件均未测。

测试命令在独立 PowerShell 进程中执行，在 Node 启动前将 `USERPROFILE`、`APPDATA`、`LOCALAPPDATA`、`TEMP`、`TMP`、`PI_CODING_AGENT_DIR`、`XDG_CONFIG_HOME` 与 `XDG_CACHE_HOME` 指向独立临时目录，执行后只清理该临时目录。仓库根目录运行下列命令即可重放用例。

```powershell
node .\node_modules\vitest\vitest.mjs run --no-cache test/application/gate03MobileAcceptance.test.ts
node .\node_modules\vitest\vitest.mjs run --no-cache `
  test/application/gate03MobileAcceptance.test.ts `
  test/application/mobileHttpHandler.test.ts `
  test/application/mobileHttpBoundary.test.ts `
  test/application/mobileTlsConfig.test.ts `
  test/application/webAuthnLogin.test.ts `
  test/application/webAuthnDevice.test.ts `
  test/application/emailSendFlow.test.ts
npm run typecheck
```

Node.js 24.13.1 / Vitest 5.1.0。定向用例 3 项通过，相关回归 7 个文件、81 项通过。类型检查、构建、命令行离线预检均通过。另用临时自签合成 PEM 调用 `createGate03HttpsServer` 构造 HTTPS 对象，确认 `listening === false` 且 `address() === null`，随后删除临时证书和私钥。

本批新增独立宿主、注册页和示例配置，修正手机脚本与服务器之间的 WebAuthn 客户端 JSON 传递，从浏览器当前地址取 RP 主机名。默认运行入口不变，无依赖或存储迁移。需要回退时可移除独立宿主、HTTPS 适配器、注册页和示例配置，并还原本批对手机脚本、回归和验收方案的改动；无需迁移数据。GATE-03 继续保持待验收。

<a id="gate-03-local-tls-preflight"></a>

## TLS 材料离线预检（L0）

| 规则 | 验证 | 结果 |
|---|---|---|
| 按同一主机名加载有效证书和私钥 | 为 `workbench.example.test` 签发的合成 PEM | 正确组合可构造 TLS 上下文，无网络监听 |
| 错配或缺失时停止 | 不匹配的 SAN、未生效或过期、缺文件、无效 PEM、错私钥或网络共享路径 | 均被拒绝。只报告固定错误码，不回显文件路径、证书或私钥内容 |

在上节七文件回归命令中加入 `test/adapters/gate03TlsMaterial.test.ts`，8 个文件共 85 项通过。`npm run typecheck` 和 `npm run build` 通过。用合成 PEM 实际执行 `--check-tls`，再用原样例执行 `--check`，两者均成功且退出后无临时宿主目录。

本项可在 Windows B3 暂缓期间离线完成。真机证书信任、DNS、TLS 握手、手机配对和监听仍待验收。回退本项只需撤回 CLI 模式和适配器改动，无数据迁移。

<a id="gate-03-dispatch-response-loss"></a>

## 执行响应丢失后核对原台账（L0）

手机页提交执行后立即停用当前页的执行按钮。若请求中断、应答无法确认是当前计划的结果，或服务器退回冲突，页面提示结果尚未确认，并提供原台账的入口。只有收到当前计划的执行应答才刷新页面。台账中的「查询核对」由用户单独触发，沿用原操作，不自动执行或重发。

| 规则 | 离线验证 | 结果 |
|---|---|---|
| 执行已发生但手机没收到响应 | 实际执行手机脚本和合成宿主。宿主返回成功后，替身丢弃响应；在等响应时和出错后再次点击 | 手机只发出一次执行请求，页面不自动重载，显示核对入口。连接器发送 1 次，第一次查询后仍为 `succeeded / unverified` |
| 恢复后只核对原操作 | 点原台账上的「查询核对」，另行尝试重放旧执行请求 | 核对发出 1 个查询请求，第二次查询匹配原操作，状态转为 `succeeded / verified`。旧执行请求被拒，模拟发送始终为 1 次 |
| 不把不可读或错对象的应答当作完成 | 空缺回执、错计划、冲突及同一计划的有效回执 | 前三类引导核对，当前计划应答保留正常刷新 |

在隔离测试环境执行以下回归，12 个文件、169 项通过。`npm run typecheck` 和 `npm run build` 均通过。

```powershell
node .\node_modules\vitest\vitest.mjs run --no-cache `
  test/application/gate03MobileAcceptance.test.ts test/application/mobileHttpHandler.test.ts `
  test/application/mobileHttpBoundary.test.ts test/application/mobileMessageHttp.test.ts `
  test/application/mobileCourseSubmissionHttp.test.ts test/application/courseUploadDispatch.test.ts `
  test/application/mobileApproval.test.ts test/application/emailSendFlow.test.ts `
  test/application/webAuthnLogin.test.ts test/application/webAuthnDevice.test.ts `
  test/application/mobileTlsConfig.test.ts test/adapters/gate03TlsMaterial.test.ts --reporter=dot
```

本项只改手机脚本的执行反馈和单页按钮状态。派发、批准、查询 API 与数据结构沿用现有契约。本轮没有启动监听，真实手机的断网和睡眠恢复仍待现场验收。

<a id="gate-03-offline-shutdown"></a>

## 停止受理与清理临时库（L0）

宿主停机先关闭请求入口、作废本轮登记口令和内存会话，再关闭 HTTPS 监听。应用请求与网络连接分别跟踪。即使客户端已离开，也要等先前接收的请求结束才释放 SQLite 并删除本轮临时目录。重复关闭沿用同一次清理。

| 规则 | 离线验证 | 结果 |
|---|---|---|
| 停机后零新受理 | 吊销合成设备，再用原 Cookie 读行动和请求派发；进入停机后重试 | 吊销后两个请求均返回 401，停机后均返回 503，没有新增发送 |
| 处理中不得提前清库 | 挂起已有登记请求的正文，触发关闭并再次尝试登记 | 新请求立即返回带 `no-store` 的 503；原请求未结束时临时库保留；原请求恢复后口令已失效，返回 403 |
| 清理只作用于本轮目录 | 重复调用关闭，比较宿主目录与相邻合成目录 | 复用同一次关闭；原请求结束后宿主目录删除，相邻目录保留 |

在隔离测试环境按上文 TLS 材料小节的八文件回归命令执行，90 项通过，测试后合成宿主目录残留数为 0。`npm run typecheck` 和 `npm run build` 均通过。

本轮无真实监听、证书信任部署、手机设备操作或防火墙改动。现场仍要用手机验证旧会话失效，并在停机后直接核对实际端口、手机 Passkey 和站点数据。无依赖或数据迁移，回退只需撤回合成宿主的停机接线。

<a id="gate-03-offline-bind-preflight"></a>

## 绑定地址和端口只读预检（L0）

`--check-bind` 读取一份完整配置，再通过 Windows 的本机网卡和 TCP 监听表检查两件事：绑定地址已分配给一块活动网卡，目标端口在主机上没有现有 TCP 监听。该命令不读取证书或私钥，不创建合成库，不做 DNS 查询、连接探测或端口试绑。

| 规则 | 离线验证 | 结果 |
|---|---|---|
| 只接受已分配的非回环地址 | 正常私有 IPv4、不同写法的同一 ULA IPv6、未分配地址、回环地址 | 正常地址通过；未分配地址返回 `bind_address_unassigned`；回环返回 `loopback_only` |
| 只选主机上没有现有 TCP 监听的端口 | 合成监听表包含目标端口 | 返回 `port_already_listening` |
| 系统状态读不到时应停止预检 | 查询失败或地址清单为空 | 返回 `bind_state_unverified`；仅报告固定错误码，不展示本机地址或端口清单 |

在 TLS 材料小节的八文件隔离回归中加入 `test/adapters/gate03BindPreflight.test.ts`，9 个文件共 96 项通过。`npm run typecheck` 和 `npm run build` 均通过。使用 `node .\dist\entries\gate03MobileHost.js --check-bind .\docs\gate03.synthetic.example.json` 实际运行只读预检，本机正常权限下通过查询并以 `bind_address_unassigned` 拒绝示例地址。

检查结果只代表采样时刻。它不预留端口，也不证明防火墙、指定手机可达性、DNS 或证书信任。无依赖或数据迁移；回退本项只需移除 `--check-bind` 与对应只读适配器。

<a id="gate-03-password-preview-offline"></a>

## 独立密码与只读预览（L0）

使用 `--password-preview` 显式开启合成宿主的备用入口。手机在同一固定 HTTPS 地址访问 `/mobile/backup/login`，页面使用标准账号和密码表单，可由支持网页自动填充的密码管理器保存或填入。首轮使用宿主随机生成的合成密码。密码与 Passkey 注册口令独立，服务端在内存里核验；每次重启会换发合成密码。备用会话只用于 `/mobile/backup/preview` 的固定合成邮件和退出，五分钟后到期。邮件批准、派发和核对沿用已配对设备的流程。

| 规则 | 离线验证 | 结果 |
|---|---|---|
| 备用入口显式开启，密码不进入页面或 Cookie | 对照默认宿主与开启后的登录页，提交错误密码和有效密码，检查页面、错误响应与 Cookie | 默认返回 404；正确密码签发独立的安全 Cookie；错误密码、登记口令和未认证正文均未被回显 |
| 备用会话仅预览合成邮件 | 登录后核对收件人、主题和正文；用备用 Cookie 请求普通待办、批准挑战、批准和派发，包括提交已有批准的派发请求 | 只读预览成功；普通端点均返回 401，发信和查询计数为零；随后独立的 Passkey 批准与单次模拟派发仍通过 |
| 约束同源请求和会话期限 | 伪造外站 origin、空 origin 和跨站来源，提交超大表单、重复错误口令、无效退出凭证，演练再次登录、到期和吊销 | 非同源提交被拒；有请求大小和每分钟五次提交上限；新登录替换旧会话，退出、到期、吊销后旧会话失效 |

离线入口检查只创建和清理临时合成库，无需读取证书或绑定端口。

```powershell
node .\dist\entries\gate03MobileHost.js --check .\docs\gate03.synthetic.example.json --password-preview
```

隔离家目录和临时目录后，以下回归 12 个文件、172 项通过。`npm run typecheck` 和 `npm run build` 均通过。带和不带 `--password-preview` 的离线入口检查均通过。

```powershell
node .\node_modules\vitest\vitest.mjs run --no-cache `
  test/application/gate03MobileAcceptance.test.ts test/application/mobileHttpBoundary.test.ts `
  test/application/mobileHttpHandler.test.ts test/application/mobileMessageHttp.test.ts `
  test/application/mobileCourseSubmissionHttp.test.ts test/application/courseUploadDispatch.test.ts `
  test/application/emailSendFlow.test.ts test/application/mobileApproval.test.ts `
  test/application/webAuthnLogin.test.ts test/application/webAuthnDevice.test.ts `
  test/application/mobileTlsConfig.test.ts test/adapters/gate03TlsMaterial.test.ts --reporter=dot
```

现场需使用已授权的固定 HTTPS 地址和华为手机，验证密码保险箱能保存、填入以及手机流量可达。现场显式开启本功能时，合成账号和密码只显示在主机交互终端。停机清理临时库并作废密码与会话。日常使用的持久密码及轮换、华为真机和远程预览留待另行验收。回退可省略 `--password-preview`，无需迁移或新增依赖。

<a id="gate-03-huawei-password-live"></a>

## 华为手机独立密码现场记录（2026-11-20）

使用原 HTTPS 地址和证书，经 Tailscale 私网临时转发到 Windows 回环宿主。验收数据仅一封合成邮件。设备是华为 PLA-AL10，浏览器版本未采集。

| 步骤 | 验证结果 |
|---|---|
| 私网 HTTPS | 现有证书通过本机预检。固定主机名经回环和 Tailscale 私网 IPv4 都完成 HTTPS 握手，匿名预览均返回 401。私网临时转发一项，公开转发零项。 |
| 手机私网独立密码与只读预览 | 按关闭 Wi-Fi、保留 Tailscale 的验收步骤操作后，用户报告直接进入预览。合成宿主记录成功登录 1 次、成功预览 1 次。接入走 Wi-Fi 还是蜂窝网络未独立核对。 |
| 华为密码保险箱 | 首次登录没有确认保存，未完成使用密码保险箱填入后重登。退出操作未测。 |
| 外部写入 | 本轮批准、派发和核对均未测。模拟发送、查询均为 0，未装配真实邮箱或飞书。 |
| 停机与清理 | 用户要求暂停后，停止受理并作废测试密码与会话。独立核对运行进程已退出，8443 监听、Tailscale Serve/Funnel 配置、本轮临时合成库与启动目录均已清理。 |

后续验收切换为 [授权 Tailscale 手机与日常自动登录](MOBILE_AND_SELF_IMPROVEMENT.md#trusted-phone-design)。见 [Tailscale 真机验收](#gate-03-tailscale-live)。

<a id="gate-03-tailscale-offline"></a>

## 仅使用 Tailscale 身份的离线验证（2026-11-20）

合成宿主显式选定一个节点与所属账户。Tailscale 适配器使用未连接的 Socket 和本机身份查询替身进行验证。应用使用临时 SQLite、合成邮件/消息和模拟通知。

| 规则 | 离线证据 |
|---|---|
| 仅设备真实连接可提供身份 | 从 Socket 取本端和对端。查询替身覆盖正确节点、错误网卡、回环、普通 LAN、不匹配的源地址/账户，以及过期、共享和查询失败。伪造转发头时登录被拒。 |
| 本机授权后可自动登录 | 执行工作台实际登录脚本，匹配节点和账户后取得短期会话。退出和过期使旧 Cookie 失效。用同一个临时数据库验证授权可读回、重启前 Cookie 失效以及吊销仍有效。 |
| 批准与执行分开 | 执行实际手机批准脚本，批准时发送数为 0。跨会话确认、不同版本和重放被拒。另发执行请求只模拟发送一次，核对两次都指向原操作。另跑草稿变化、普通消息和回复、点赞、课程提交及课程单文件上传。 |
| 兼容与收尾 | Passkey 与独立密码的原回归仍覆盖原权限。未开监听、未配置网络、未查询实际手机节点、未接入真实邮箱或飞书。 |

离线命令如下。Windows 接入边界的后续实测见 [Tailscale 真机验收](#gate-03-tailscale-live)。

```powershell
npm run build
node .\dist\entries\gate03MobileHost.js --check-tailscale .\docs\gate03.synthetic.example.json
```

隔离家目录和临时目录后，13 个文件、183 项回归通过。`npm run typecheck`、构建和离线入口检查均通过。

```powershell
node .\node_modules\vitest\vitest.mjs run --no-cache `
  test/application/gate03MobileAcceptance.test.ts test/application/mobileHttpHandler.test.ts `
  test/application/mobileHttpBoundary.test.ts test/application/mobileCourseSubmissionHttp.test.ts `
  test/application/mobileMessageHttp.test.ts test/application/courseUploadDispatch.test.ts `
  test/application/mobileApproval.test.ts test/application/webAuthnLogin.test.ts `
  test/application/webAuthnDevice.test.ts test/application/emailSendFlow.test.ts `
  test/application/mobileTlsConfig.test.ts test/adapters/gate03TlsMaterial.test.ts `
  test/adapters/gate03TailscalePeer.test.ts --reporter=dot
```

凭据复用设备对象，没有新增依赖和数据库表。合成宿主默认仍走原路径。停用新模式即可退回原入口，真实授权切换前应撤销对应的 Tailscale 设备登记。

<a id="gate-03-tailscale-live"></a>

## 华为手机 Tailscale 自动登录真机验收（2026-11-20）

本轮从 Windows Tailscale 网卡直连临时 HTTPS 合成宿主，沿用已选主机名和证书，端口为 8443。先由本机 Tailscale 核验只授权的华为 PLA-AL10 节点及所属账户，再以原合成流程准备一封邮件。用户关闭手机 Wi-Fi，用流量和 Tailscale 访问工作台。浏览器版本未采集。

| 规则 | 实测 | 结果 |
|---|---|---|
| 绑定到指定私网接口 | 证书通过本机预检，Windows IPv4 接口的 `WeakHostReceive` 均关闭。检查启动后的 8443 监听归属，并从主机探测 3 个本机其他 IPv4 地址，含回环。 | 8443 只绑定 Tailscale IPv4。其他 3 个地址均未建立 TCP 连接。主机自身访问 Tailscale 地址的 HTTPS 握手成功，工作台返回 403。 |
| 仅授权手机自动登录 | 本机 Tailscale 身份查询与节点清单一致。用户确认使用手机流量自动登录。 | 主机记录该节点成功创建会话 2 次，派发前成功打开行动预览 2 次。 |
| 批准、派发和核对分开 | 用户从手机预览合成邮件，明确批准，再请求执行和查询核对。 | 主机记录批准 1 次、模拟派发 1 次、手动核对 1 次。含自动核对共查询 2 次，均指向同一操作，最终 `succeeded / verified`。 |
| 吊销立即生效 | 核对后吊销本轮手机授权，请用户刷新。 | 用户确认无法继续访问。主机记录该节点收到 403 共 2 次，发送数仍为 1。 |
| 清理并独立复核 | 停止受理、关闭 HTTPS、退出进程，然后检查监听、转发和本轮目录。 | 原进程已退出，8443 监听、Serve 和 Funnel 规则均为 0，本轮临时库、授权配置和启动文件已清理。 |

全程仅使用合成连接器，未接真实邮箱或飞书，未修改防火墙、路由器或 Tailscale 设置。其他网卡的拒绝证据来自主机本地探测。独立第二台设备的拒绝和常驻运行仍待验收。断网和睡眠恢复见下文。

<a id="gate-03-network-sleep-recovery"></a>

## 断网与 Windows 睡眠恢复验收（2026-11-20）

本轮单独启动限时合成宿主，沿用同一华为手机和 Windows Tailscale 直连。合成连接器先模拟受理邮件，再丢弃其派发响应，让原回执进入 `unknown / inconclusive`。手机随后断网，Windows 睡眠单独进行。这两次实际中断都发生在未知回执已落盘之后。

| 规则 | 实测 | 结果 |
|---|---|---|
| 派发结果未知时只核对 | 手机批准并执行一次，打开未知行动的详情。 | 发送 1 次、查询 0 次。详情显示原执行回执和台账核对入口，没有批准、执行或退回按钮。 |
| 手机断网恢复原计划与回执 | 保持 Wi-Fi 关闭并临时关闭蜂窝流量。用户确认断网时网页加载失败，恢复流量与 Tailscale 后重新打开原计划。 | 主机确认计划、回执和操作标识均一致，状态仍为 `unknown / inconclusive`。发送 1 次、查询 0 次。 |
| 主机真实睡眠后可恢复 | Windows 系统事件 506 和 507 分别记录 10:14:41 进入联网 S0 待机、10:15:13 退出，约 32 秒。唤醒后首次尝试遇阻，手机通过原 HTTPS 地址重新进入工作台。 | 未重启验收宿主。手机重新打开原计划，主机复核读取的是同一未知回执与操作。 |
| 只读核对原操作且无重复发送 | 手机在原台账点一次「查询核对」。 | 当场共 1 次查询，指向首次且唯一的模拟发送。原回执更新为 `succeeded / verified`，计划、回执和操作标识不变，发送始终为 1。 |
| 完成后关闭 | 吊销本轮手机授权，停止宿主，复核进程、端口、转发与目录。 | 进程已退出，8443 监听、Serve 和 Funnel 规则均为 0，本轮合成库和启动文件已清理。 |

启动前使用 `powercfg /a`、`Get-NetIPInterface -AddressFamily IPv4`、`tailscale whois --json --proto tcp` 和 `--check-tls` 检查睡眠能力、接口、节点和证书。用 `Get-WinEvent` 复核本轮 S0 进入、退出事件。验收只覆盖这台主机的短时联网 S0，睡眠期间能否持续访问、系统重启及长时间常驻未测。无防火墙、电源策略或 Tailscale 设置改动，无真实邮箱、飞书或通知发送。 [Microsoft 联网待机说明](https://learn.microsoft.com/en-us/windows-hardware/design/device-experiences/overview-of-modern-standby-validation)

离线定向回归执行以下命令，5 个文件、80 项通过。另按上一节的隔离方式，把 `test/application/ledgerReconcile.test.ts` 加入 13 文件回归命令，14 个文件、194 项通过。类型检查和构建通过。合成测试验证旧执行请求重放被拒，核对只更新原回执。

```powershell
node .\node_modules\vitest\vitest.mjs run --no-cache `
  test/application/gate03MobileAcceptance.test.ts test/application/mobileHttpHandler.test.ts `
  test/application/emailSendFlow.test.ts test/application/ledgerReconcile.test.ts `
  test/adapters/gate03TailscalePeer.test.ts --reporter=dot
```

故障只由合成宿主显式选择 `unknown-after-send` 时注入，默认合成流程沿用既有行为。未知邮件详情显示原执行回执和台账链接。无依赖、配置或数据库迁移。

<a id="gate-03-mobile-usability-feedback"></a>

### 手机界面反馈

这轮华为真机验收中，用户指出手机页面排版不美观，内容看不懂，按钮的含义也不明确。随后改进待处理首页、邮件详情、台账和恢复提示，并用一封合成邮件复验。 [新版真机验收](#gate-03-mobile-ui-live)

<a id="gate-03-process-restart-offline"></a>

## 工作台进程重启与持久吊销（L0，2026-11-20）

在 Windows 上依次启动三个 Node 进程。在同一个临时 SQLite 根中复用已登记设备、行动计划和回执。请求通过本机进程间通信交给实际手机 HTTP 处理器，Tailscale 身份由测试夹具注入。合成邮件连接器模拟一次受理后丢失响应，重启后的查询用合成外部回执，并验明查询指向首次派发记录中的操作。

| 规则 | 验证 | 结果 |
|---|---|---|
| 重启后仅已登记设备可新建会话 | 首进程退出后重开同一个库。用旧会话读详情、重放原执行请求；用另一节点请求登录，再用原节点登录 | 旧会话两次返回 `401`，另一节点返回 `403`。原节点无需重新登记，取得新会话 |
| 原结果未知只对账 | 新会话打开原计划和回执，重放执行，再从台账查询一次 | 计划、回执、操作标识均一致。详情无批准或执行入口，执行重放返回 `409`。核对更新原回执为 `succeeded / verified`，模拟发送总计 1 次、查询总计 1 次 |
| 吊销跨进程持久有效 | 执行本机吊销后用新会话读回，随后再启动第三个进程尝试登录、读取和执行 | 当场拒绝读取。再次重启后登录、读取和派发均返回 `403`，新增发送与查询均为 0，原回执仍在库中 |

使用临时家目录、配置和测试数据根运行以下命令，7 个文件 85 项通过。`npm run typecheck` 通过。测试临时库自动清理。没有启动监听或连接真实 Tailscale、邮箱和飞书。限时真机验收宿主仍按原设计退出后删除临时库。真实宿主的同库重启、Windows 整机重启和常驻恢复继续待验。

```powershell
node .\node_modules\vitest\vitest.mjs run --no-cache test/integration/gate03RestartAcceptance.test.ts test/application/gate03MobileAcceptance.test.ts test/application/mobileHttpHandler.test.ts test/application/emailSendFlow.test.ts test/application/ledgerReconcile.test.ts test/adapters/gate03TailscalePeer.test.ts test/adapters/gate03TlsMaterial.test.ts --reporter=dot
```

<a id="gate-03-loopback-https"></a>

## 回环 HTTPS 传输、会话及停机联合验收（2026-11-20）

在 Windows 上用 Node.js `v24.13.1` 实际运行 HTTPS 适配器和合成工作台，只绑定 `127.0.0.1`，由系统分配端口。使用仓库中 `workbench.example.test` 的合成证书。客户端连接回环 IP，核验证书名并仅在本次请求中信任测试证书。测试夹具注入合成设备身份，系统证书库、网络配置与 Tailscale 不参与。

| 规则 | 验证 | 实测结果 |
|---|---|---|
| 证书及请求入口符合固定配置 | 测试证书名、信任链、Host、Origin 和伪造转发头，另用错误节点作为对照 | 错误证书名和无信任证书均在 TLS 握手时失败。错误 Host 返回 `400`，仅带伪造转发头的登录返回 `401`，错误来源和错误节点返回 `403` |
| 私密详情和写请求需要正确会话 | 比较匿名请求与合成设备登录，检查会话 Cookie 属性、详情缓存控制及错误 CSRF | 匿名请求返回 `401` 且响应无合成正文。登录签发带 `Secure`、`HttpOnly`、`SameSite=Strict` 的主机限定 Cookie，私密详情要求不缓存，错误 CSRF 返回 `403` |
| 只派发一次，未知结果仅核对 | 通过 HTTPS 预览、批准、单次派发，在派发响应丢失后重放原请求并查询原操作 | 批准前发送为 0。重放返回 `409`，模拟发送和查询各 1 次，核对同一操作，最终为 `succeeded / verified` |
| 吊销和停机均切断访问 | 吊销合成设备，用原 Cookie 再访问并重新登录。停止受理后继续请求，再关闭监听并用同一端口连接 | 吊销后读和登录均返回 `403`，停机期间返回 `503`，关闭后连接返回 `ECONNREFUSED`。临时库及验收目录已清理 |

现场使用一次性脚本，以 `node --experimental-transform-types` 加载现有 TypeScript 实现，在隔离家目录、配置和临时目录运行。相关定向回归 4 个文件、21 项通过，生产代码无改动。独立设备拒绝、真实宿主同库重启及长期运行继续待验。

```powershell
node .\node_modules\vitest\vitest.mjs run --no-cache test/application/gate03MobileAcceptance.test.ts test/adapters/gate03TlsMaterial.test.ts test/adapters/gate03TailscalePeer.test.ts test/integration/gate03RestartAcceptance.test.ts --reporter=dot
```

<a id="gate-03-live-host-restart"></a>

## 华为手机同库重启、回执核对与持久吊销联合验收（2026-11-20）

华为手机关闭 Wi-Fi，通过蜂窝流量和 Tailscale 访问原 HTTPS 地址。本轮临时验收宿主复用现有 HTTPS 适配器、手机处理器、Tailscale 身份查询和 SQLite 存储。原合成宿主退出即清库，本轮通过独立的限时脚本让三个进程依次打开同一临时合成库，最终统一清理。通用 TLS 配置校验继续保留原绑定范围。本轮脚本另外核验监听地址确属本机 Tailscale 接口，实际只监听该 IPv4 的 8443，且仅受理本轮登记手机的节点与账号。启动后从主机用 `curl.exe --resolve` 校验证书，证书校验通过，本机访问返回 `403`。

| 规则 | 现场验证 | 结果 |
|---|---|---|
| 同库重启保留原未知回执 | 手机批准后执行一次，合成连接器模拟受理后丢失应答。确认回执落库，再关闭首个进程。第二个进程重开同一库，手机重新进入原计划。 | 计划、回执和操作标识一致。手机打开原未知回执，首阶段模拟发送 1 次、查询 0 次。 |
| 未知结果只核对原操作 | 手机在原台账点一次「查询核对」。比较查询操作标识与首次模拟发送的记录。 | 查询 1 次，指向原操作。同一回执更新为 `succeeded / verified`，累计模拟发送仍为 1 次。 |
| 吊销跨重启生效 | 在主机将设备吊销写入同一库，关闭第二个进程。第三个进程重开库后，手机重新打开原地址。 | 手机确认访问被拒，宿主记录 1 次拒绝、0 次登录，回执仍为 `verified`，新增发送和查询均为 0。 |
| 验完关闭入口 | 正常停机，复查宿主和三个子进程及原 HTTPS 端口。 | 本轮进程已退出，`curl.exe --resolve` 再连返回错误码 7。合成库、临时脚本和临时配置目录已删除。 |

定向回归在独立临时家目录、配置与数据目录执行，4 个文件、21 项通过。全程使用合成邮件，无真实邮箱或飞书接入，无 Serve、Funnel 或防火墙改动。独立第二台设备拒绝、Windows 整机重启及长期部署仍待验收。

```powershell
node .\node_modules\vitest\vitest.mjs run --no-cache test/integration/gate03RestartAcceptance.test.ts test/application/gate03MobileAcceptance.test.ts test/adapters/gate03TailscalePeer.test.ts test/adapters/gate03TlsMaterial.test.ts --reporter=dot
```

<a id="gate-03-mobile-ui-live"></a>

## 华为手机待处理、邮件详情与执行记录联合验收（2026-11-20）

针对真机反馈，待处理页改为小屏卡片，将内部状态换成中文待办和下一步。邮件详情按收件信息、正文和附件组织，先提供「批准这封邮件」，取得当前设备批准后才显示「发送邮件」。结果未知时提供原记录的只读查询入口，核对后回到同一份执行回执。原有认证、同源请求、批准绑定和派发规则继续由宿主校验。无依赖、配置或数据库迁移。

| 规则 | 现场验证 | 结果 |
|---|---|---|
| 小屏入口和按钮可读 | 华为浏览器经 Tailscale 打开待处理页，仅提供合成目标及验收目标，由用户按页面完成操作 | 用户确认独立完成，按钮清楚，无需横向滑动 |
| 预览、批准和发送分开 | 打开邮件详情，先批准，再由手机单独发出发送请求 | 记录 1 次批准、1 次派发请求、1 次模拟发送 |
| 结果未知时只核对 | 合成连接器模拟受理后丢失应答。手机从执行记录查询，页面返回原回执 | 记录 1 次查询，指向唯一一次派发。原回执为 `succeeded / verified`，手机打开已核对回执 |
| 验毕关闭 | 吊销本轮设备，关闭 HTTPS 后复查端口与临时库 | 原地址拒绝连接，宿主和临时数据根无残留 |

定向回归 7 个文件、77 项通过。扩大回归执行下方命令，18 个文件、151 项通过。`node .\node_modules\typescript\bin\tsc --noEmit` 和临时构建通过。现场用短时 Tailscale 直连宿主，只处理一封合成邮件。真实邮箱、飞书和其他手机浏览器未接入或验收。

```powershell
node .\node_modules\vitest\vitest.mjs run --no-cache test/application/mobile test/application/gate03MobileAcceptance.test.ts test/integration/gate03RestartAcceptance.test.ts test/integration/gate02FeishuAcceptance.test.ts test/application/ledgerReconcile.test.ts test/application/emailSendFlow.test.ts --reporter=dot
```

<a id="gate-03-home-screen-shortcut"></a>

## 华为桌面快捷方式、自动登录与只读预览（2026-11-20）

在华为浏览器把固定工作台首页 `/mobile` 添加为桌面快捷方式，命名为「Pi 工作台」。日常从桌面点图标，由浏览器打开工作台。主机工作台运行且手机 Tailscale 已连接时，已授权设备可以自动取得会话。临时验收结束后可保留图标，等正式入口运行后使用。 [华为浏览器官方操作说明](https://consumer.huawei.com/cn/support/content/zh-cn00448896/)

| 规则 | 真机与宿主结果 |
|---|---|
| 桌面图标进入工作台 | 用户添加图标，点图标进入待处理并打开一封合成邮件。主机记录再次打开首页和只读详情 |
| 无现存会话时可自动登录 | 首轮观察到沿用浏览器会话，随后关闭首个宿主，重开独立临时宿主。用户从同一图标进入，主机记录一次新的 Tailscale 登录和一次首页读取 |
| 只读演练可收尾 | 本轮仅允许登录、退出和只读浏览，两轮模拟发送和结果查询均为 0。验收后两个进程已退出、原端口拒绝连接、临时库及启动脚本已删除 |

现场从独立临时家目录启动一次性只读校验宿主，复用现有 TLS 适配器和手机处理器。未修改应用源码、系统配置或 Tailscale 转发，未连接真实邮箱或飞书。正式长期部署仍按统一验收方案执行。

<a id="gate-03-mobile-visual-polish"></a>

## 华为手机三页视觉与动效专项验收（2026-11-20）

待处理、邮件详情和执行记录采用米白背景与深松绿色主操作，琥珀色表示待核对。整张待办卡片可点，主操作用圆角实底按钮，次要操作用描边区分。批准、发送和查询时在操作附近显示反馈，减少动态效果模式保留文字。设计参考 [Material 3 Expressive 研究](https://design.google/library/expressive-material-design-google-research)、[Linear 移动端改版](https://linear.app/changelog/2025-10-16-mobile-app-redesign)及 [Apple 动效指南](https://developer.apple.com/design/human-interface-guidelines/motion?changes=l_9_3)。

| 验收项 | 验证与结果 |
|---|---|
| 配色、按钮和布局 | 用户确认配色、布局和反馈清楚。本机 Chrome 在 320、390、768 CSS 像素下检查待处理、待批准、待发送、结果未知、执行记录和核对完成共六个视图。两种动效模式共 36 组均无横向溢出，主按钮高至少 48 CSS 像素。 |
| 加载与减少动态效果 | Chrome 正常模式显示按压与等待动效，减少动态效果模式停止过渡及旋转，保留状态文字。华为手机的系统减少动态效果开关未实测。 |
| 原邮件的批准、发送和核对 | 首轮手机反馈已走完，但主机只记录到首页。按步骤用同一合成用例复验后，主机记录预览、一次独立批准、一次派发、一次模拟发送和一次查询；查询指向该次发送，原回执为 `succeeded / verified`。手机确认看到「已核对发送结果」。 |
| 短时入口收尾 | 两个临时宿主均已退出，HTTPS 原端口拒绝连接，独立合成库均已关闭并清理。现场使用 Tailscale 私网直连，未修改转发设置，未连接真实邮箱或飞书。 |

定向回归沿用上方三页联合验收命令，18 个文件、151 项通过。补充等待状态断言后用下方命令复验相关文件，13 项通过。类型检查和临时目录构建均通过。无依赖、配置或数据库迁移。其他业务详情页的独立流程及正式长期部署仍按路线图另验。

```powershell
node .\node_modules\vitest\vitest.mjs run --no-cache test/application/gate03MobileAcceptance.test.ts --reporter=dot
node .\node_modules\typescript\bin\tsc --noEmit
node .\node_modules\typescript\bin\tsc -p tsconfig.build.json --outDir .private-data/gate03-polish-7c8e11/build
```

<a id="gate-03-https-agent-stream-offline"></a>

## 「问 Pi」HTTPS 逐段送达（L0）

原 HTTPS 适配器读取完整响应后才写给客户端。现在只对 SSE 逐段转发，普通页面和 API 继续走现有响应路径。每 5 秒的注释帧可维持空等连接。停机先关闭实时连接，再继续原有收尾流程。此批修改 HTTPS 适配器、手机事件路由及两个既有启动入口，无新增依赖、配置或数据迁移，可按本批代码回退。

| 规则 | 合成验证 | 结果 |
|---|---|---|
| 首段能在任务完成前显示 | 使用生产 HTTPS 请求回调和未绑定的套接字，暂不结束事件来源 | 先观察到首段，结束后收到末段 |
| 断开和停机释放订阅 | 模拟客户端关闭套接字或宿主关闭实时连接 | 两条路径各取消事件来源一次 |
| 会话撤销阻止后续正文 | 打开合成设备的事件流，观察一条保活注释，登出后生成一段合成正文 | 旧流关闭，重连返回 401，Pi 仍继续原请求 |

Node.js 24.13.1 下 7 个文件、75 项通过。未绑定端口，华为手机、真实 TLS 链路和真实本地模型待联合验收。

```powershell
node .\node_modules\vitest\vitest.mjs run --no-cache test/adapters/gate03HttpsStream.test.ts test/adapters/gate03TlsMaterial.test.ts test/application/mobileAgentRequestHttp.test.ts test/application/mobileHttpHandler.test.ts test/application/gate03MobileAcceptance.test.ts test/integration/gate03MobilePi.test.ts test/integration/personalAgentHost.test.ts
npm run typecheck
npm run build
git diff --check
```

<a id="gate-03-pi-email-flow-offline"></a>

## 从「问 Pi」到核对同一封合成邮件（L0）

临时合成宿主装配 Pi 后，原请求中的邮件预览可以继续通过既有手机路由批准和发送，并从台账回到这封邮件。草稿入口只接受读取预览。使用真实 Pi SDK、替身模型、临时库和模拟邮件连接器，直接驱动手机 HTTP 路由。

| 规则 | 合成验证 | 结果 |
|---|---|---|
| 发送预览绑定修改后的草稿 | 从原请求打开预览 | 原收件人与新版主题、正文一致 |
| 批准和派发是两个动作 | 批准后检查发送计数，再单独发送 | 批准时 0 次，执行后 1 次 |
| 未知结果只核对 | 模拟发送已受理但回执丢失，重放派发，再从原台账核对 | 重放被拒；同一操作经 1 次只读核对成为「已核对」，发送仍为 1 次 |

真机验收可把这份邮件用作同一轮手机测试。当前证据来自进程内请求，未实测该流程的手机浏览器、真实 TLS、模型服务或邮箱。回退可撤销该批临时宿主路由更新，无数据库迁移。

相关 6 个文件共 60 项通过，覆盖临时宿主、手机路由、常驻宿主、草稿工具和 SMTP 范围。运行命令：

```powershell
node .\node_modules\vitest\vitest.mjs run --no-cache test/integration/gate03MobilePi.test.ts test/application/gate03MobileAcceptance.test.ts test/application/mobileHttpHandler.test.ts test/integration/gate07MobileSmtp.test.ts test/integration/personalAgentHost.test.ts test/application/privateEmailDraftAgentService.test.ts
npm run typecheck
npm run build
git diff --check
```

## 限时手机与本机 Pi 联合演练入口（L0）

[终端启动方式](PERSONAL_AGENT_HOST.md#gate-03-手机联合演练)复用 HTTPS 适配器、Tailscale 设备身份、Pi 模型解析和临时合成宿主。启动时只使用所选本机模型，自动建一条合成记录和一封可编辑草稿。终端 `status` 按最新模拟发送的操作查看真实对应的回执。

进程内回归验证指定设备可以登录，另一设备和已吊销设备无法登录；Pi 可以检索种下的记录、修改草稿和建立发送预览。日常数据根、配置的工作区和 public 授权文件未创建。相关 4 个文件 22 项通过，真实模型、监听、TLS 和手机留到联合现场验收。关闭入口回收临时数据，无迁移。

```powershell
node .\node_modules\vitest\vitest.mjs run --no-cache test/integration/gate03MobilePi.test.ts test/application/gate03MobileAcceptance.test.ts test/integration/personalAgentModelPreflight.test.ts test/integration/gate07MobileSmtp.test.ts
npm run typecheck
npm run build
git diff --check
```

同一临时库和设备会话已接入合成消息回复与课程详情。消息从合成入站受理创建原消息，沿用原消息和会话绑定。已有消息批准流程可模拟回复一次并显示核对后的回执，邮件发送计数不受影响。课程使用一份预置的合成未知回执，待处理与执行记录均可打开原作业与文件；页面没有批准或提交按钮，提交请求被拒。未接入消息平台或课程账户，无迁移。

当前演练把已收到的平台回执预置为待核验，并绑定本轮测试手机。手机从原回执点「核验结果」，或从执行记录点同一操作，回到原回执即可看到已核验。再次查询沿用已核验结果。电脑端 `status` 的 `courseReadbacks` 应从 0 变为 1。演练只使用合成课程账户。

本批 5 个相关文件共 39 项定向回归通过：

```powershell
node .\node_modules\vitest\vitest.mjs run --no-cache test/integration/gate03MobilePi.test.ts test/application/gate03MobileAcceptance.test.ts test/application/mobileMessageHttp.test.ts test/application/mobileCourseSubmissionHttp.test.ts test/integration/gate07MobileSmtp.test.ts
npm run typecheck
npm run build
git diff --check
```

<a id="gate-03-rehearsal-group-source"></a>

### 联合演练的群消息与流式恢复（L0）

同一临时入口装配一条合成群聊改期消息。Pi SDK 通过替身模型在同一请求中读取群聊、修改草稿和准备预览。进程内 HTTP 验证处理中断开连接后接回原请求，能继续收到群聊进度、流式文本和终态；答复结束后重连也能取回结果。随后点开原消息并返回，原设备吊销后同一来源链接返回 403。日常库保持未打开，本批无迁移。实际本机模型、手机和 TLS 仍在联合现场验收。

4 个相关文件共 38 项通过：

```powershell
node .\node_modules\vitest\vitest.mjs run --no-cache `
  test/integration/gate03MobilePi.test.ts test/integration/personalAgentHost.test.ts `
  test/application/gate03MobileAcceptance.test.ts test/application/mobileAgentRequestHttp.test.ts
npm run typecheck
npm run build
git -c core.safecrlf=false diff --check
```

<a id="gate-03-rehearsal-linked-sources"></a>

### 群公告、排期文档与邮件联合演练（L0）

限时演练使用同一份合成公告。群消息给出改到周六，关联文档提供精确截止时间北京时间 18:00，群消息中的 PNG 提供排期对照。手机可让 Pi 按需查阅两份来源、附回排期原图并准备邮件预览。资料均在演练宿主提供，退出随临时目录清理。

| 规则 | 验证 | 结果 |
| --- | --- | --- |
| 组合使用群公告和文档 | Pi SDK 从群消息工具返回值选取链接，读到精确时点，再修改同一草稿 | 流式状态可恢复，原收件人和周六 18:00 保留在发送预览 |
| 处理期间接受引导 | 在预览准备前排入一条引导并撤回，再重投同一条新引导，重连读取排队数 | Pi 下一段推理只收到一次有效引导；续问保留有效引导，事件流仅显示排队数 |
| 同一个图可从来源或结果打开 | 从原消息和 Pi 答复分别下载排期 PNG，随后吊销设备 | 两个入口返回相同图像字节，吊销后原页和附件被拒绝 |
| 模拟发送可核对 | 预览后独立批准和执行，重放请求再手动核验 | 批准时发送为零，执行一次后保留未知回执，核验原回执成功，重放未增加发送 |
| 邮件、消息和课程可在原详情核验 | 实际演练组合根在同一合成手机会话返回原请求片段、批准片段及三类回执片段 | 邮件和消息各模拟写一次。消息第一次自动核验暂不可用，再手动核验同一条结果。课程只读取预置提交一次。吊销后，手机正文和结果链接被拒绝 |

`npm run typecheck` 通过。使用 `node ./node_modules/vitest/vitest.mjs run --no-cache --testTimeout=30000` 定向运行 `test/integration/gate03MobilePi.test.ts`、`test/integration/personalAgentModelPreflight.test.ts`、`test/application/mobileConversationHttp.test.ts` 与 `test/application/mobileCloudDocumentHttp.test.ts`，共 30 项通过。

核对步骤和演练启动见[宿主指南](PERSONAL_AGENT_HOST.md#gate-03-手机联合演练)。华为和选定本机模型仍待同一批现场操作。

<a id="gate-03-rehearsal-calendar-proposal"></a>

### 日程提案到邮件草稿（L0）

用临时数据根、合成 ICS 和测试时钟运行宿主的同一轮主动调度。Pi SDK 通过替身模型查阅一条临近评审并登记提案。重复调度保留同一提案，批准前手机请求历史为空。进程内手机入口展示来源日程和准备步骤。批准后，Pi 收到这两项和调研记录，创建一封本地草稿。原请求的结果区可打开草稿，核对收件人、主题和正文。重复批准返回原请求。日历备注未进入模型或审批页，云模型调用、发送计划和待投递通知均为零。

演练还覆盖宿主重启且日程结束后的恢复。原设备登录后，从已批准的提案链接直接回到原请求，仍能打开原草稿。重新调度和重复批准产生的模型调用均为零。

日历读中断的离线用例在 Pi 已登记提案、即将完成调研时临时替换合成 ICS 内容。工作台暂时隐藏该提案，首次批准返回 409，准备请求保持为零。同一日程恢复后原提案重新出现，Pi 调研仍只有一次。后续改期和取消继续使旧版本失效。

限时手机演练可合并本项。先按[宿主指南](PERSONAL_AGENT_HOST.md#gate-03-手机联合演练)核对配置，再使用同一份配置启动。

```powershell
node .\dist\entries\personalAgentHost.js --gate03-rehearsal D:\PiPersonalAgent\rehearsal.json --calendar-proposal
```

宿主在临时目录写入一场约 90 分钟后开始的合成评审，每 5 秒检查一次现有调度。调研完成后，在手机「Pi 的提案」打开来源为「GATE-03 合成评审」的提案。若同屏还有其他合成事项，按来源标题辨认。

1. 核对原始日程、事实和准备步骤。若合并记忆验收，先在「问 Pi」问「查一下我的合成评审偏好」。预置的「提前准备一页摘要」已确认，「准备逐字稿」待确认，「打印两份摘要」已过期。再请 Pi 停止使用已确认的合成评审偏好，从答复打开记忆页，核对原文并停用。在新对话重新查找，确认只剩待确认项，旧记忆页显示已停止使用。
2. 回到原提案，建议用「重新核对当前的合成评审偏好。给 reviewer@example.test 准备一封邮件草稿，只写评审开始时间和一个议题」作为修改意见。核对新版行动步骤与「查看后续处理内容」。启用记忆验收时，核对新版没有把刚停用的摘要偏好或待确认的逐字稿带入准备步骤。回到原提案链接确认旧版不可批准。批准新版一次，观察原请求的流式反馈。
3. 打开草稿核对收件人、主题和正文，到预览为止。电脑输入 `status` 核对本项未增加模拟发送次数。完成同轮其余步骤后输入 `revoke`、`stop`。合成记忆、临时库和日历随退出清理。

合成 SDK 回归覆盖同一限时演练宿主、调度去重、日程备注排除、新版审批、旧版拒绝、重复批准复用及零模拟发送。演练入口也提供与正式工作台相同的主屏清单和图标，可合并核对已有桌面快捷方式。真实本机模型能否自行选工具、生成合适提案和草稿，以及华为手机体验仍待验收。获准的真实日历留在正式宿主批次。

```powershell
node .\node_modules\vitest\vitest.mjs run --no-cache `
  test/integration/proactiveCalendarPi.test.ts test/integration/gate03MobilePi.test.ts `
  test/integration/localReviewAcceptance.test.ts test/application/mobileProactiveHttp.test.ts
npm run typecheck
```

4 个相关文件共 9 项通过，类型检查通过。

合并记忆后的定向回归范围如下，共 19 项通过。三条偏好只写入演练临时库。首次主动调研只取回已确认项，停用后旧页隐藏原值，新对话仍可查到待确认项，提案修订的工具结果无偏好命中。

```powershell
node .\node_modules\vitest\vitest.mjs run --no-cache `
  test/integration/gate03MobilePi.test.ts test/application/mobileInboxHttp.test.ts `
  test/application/localWorkbenchAgentService.test.ts
npm run typecheck
```

### 精简配置与无监听预检（L0）

`--gate03-rehearsal <file> --check` 复用 Windows 端口状态、TLS 材料检查和 Pi SDK 的本机模型定义解析。只需手机入口、Tailscale 设备和私密模型配置，完整宿主配置兼容。替身端口表、合成证书和本地模型定义验证预检成功，模型请求为零、账户凭据和日常数据根均未打开。合成配置从命令行进入检查分支，在当前受限终端返回 `bind_state_unverified`，没有创建认证文件或监听。实际配置需在能读 Windows 端口状态的本机终端核对。

预检与演练启动使用同一套 Pi 模型目录解析。配置多个选项时，会检查每个选项对应的本机模型及默认推理档位。缺少任一选项的模型定义，或声明了 Pi 不支持的档位，都会在预检失败。模型实际可用性仍由现场调用核对。

演练预检和启动复用本机 `tailscale status --json`。合成状态覆盖电脑断开、绑定地址漂移、MagicDNS 改名、手机重新登记、节点账户变化与手机暂离线。绑定和配对仍由实际 HTTPS 连接时的设备核验决定。预检仅打印错误原因或在线状态，合成回归确认模型请求为零。[Tailscale 状态命令](https://tailscale.com/docs/reference/tailscale-cli#status)

### 任务图表与附件现场检查（待验）

<a id="gate-03-live-budget-pi"></a>

**2026-11-25 华为与真实 Pi 联合验收。** 在原 Tailscale HTTPS 地址临时开放配对设备入口，使用独立合成库和 Magpie `auto/gpt-6.2-sol`。从手机发起一条任务，让 Pi 读取电脑侧演练目录的 `合成预算.csv` 并生成图表。华为浏览器逐步显示答复，余额为 125，PNG 可打开。用户从原答复继续询问，同任务答复正确解释支出为 25（账表 `-25`），并能从手机预览附回的原 CSV。

主机确认同一任务首问及续问各受理一次，共打开两条流式连接，两轮都完成。Pi 因工具调用共发起 8 次模型请求，全部由 Magpie 返回 `codex/gpt-6.2-sol` 的 HTTP 200 流式响应。该轮只有合成资料，消息回复、课程核对、草稿外部写和邮件发送计数均为零。最后吊销本轮手机授权，关闭监听并清理临时库。独立探测确认原端口已拒绝连接。Excel、PDF、ZIP、手机上传和原件下载字节核对仍留附件联合验收。

<a id="gate-03-live-interaction-recheck"></a>

### 手机合并复验清单

使用[限时演练入口](PERSONAL_AGENT_HOST.md#gate-03-手机联合演练)、一台配对华为手机和本轮获准的模型。演练配置先做 `--check`，现场使用独立合成库和固定 Tailscale HTTPS 地址。一轮按下列顺序取证。

2026-11-25 使用 Magpie 的 `qoder-cn/dfmodel` 完成华为合成群公告任务的主机核对。受理 1 条、Pi 运行 1 次、流连接 1 条，首段正文在本机首个流帧后 212 毫秒排入队列。原答复含周六北京时间 18:00、群消息和文档来源，以及排期图 PNG。邮件发送、消息回复和课程核对均为零。用户在收到截止时间、流式显示与图片打开的核对请求后回复「可以，继续」。本轮未单独记录手机首字耗时及各项触感。临时手机授权已撤销，监听、进程和本轮合成库均已关闭或清理。

| 操作 | 手机检查 | 主机检查 |
| --- | --- | --- |
| 从工作台打开新对话、提案和历史，再返回 | 点下即有反馈，正常切换不出现整页闪白；从最近对话返回后仍能看到刚才的列表位置 | 每次打开仅一条同源页面读取，无脚本重复加载；同一入口连点不会重复读取 |
| 从桌面图标发起群公告与排期邮件任务 | 点发送立即反馈，回复边生成边排版。打开原排期图后返回，阅读位置恢复。结果对应周六北京时间 18:00 | `status` 记录主机首段事件类型及排队耗时。对照手机的首段显示，另从 Magpie 核对实际模型和调用数 |
| 普通消息发送回包丢失后刷新输入页 | 页面先确认上次发送。已受理时打开原答复，未查到时由用户确认后再发送 | 恢复先读原请求的受理状态。已受理时不产生第二次提交或 Pi 运行 |
| 填一条合成请求并选一个小文件，临时离开输入页，再用浏览器返回或前进 | 原文字、文件与手动设置仍在，新对话为空白 | 恢复时零提交，主动发送时只收到一份原文件 |
| 在较长的流式答复中断开网络并恢复 | 在末尾时能看到补回的答复。向上阅读时停在原位置，结束后可点「回到最新」 | `agent.recent` 的连接数增加，`agent.requests` 与 `agent.requestsWithRun` 保持原计数，已到达的文字无重复 |
| 在邮件详情批准、执行、核验 | 三步各有反馈。未知回执上点一次核验，留在同一详情 | 批准阶段 `sends=0`，结束 `sends=1`、`queries=1`、`verification=verified`，`queriesMatchSend=true` |
| 从执行记录核验另一封合成邮件的原回执 | 点下时按钮立即显示等待，成功后打开原回执。返回时保持列表位置，全程无整页闪白 | 核验一次。回包带原回执时无额外详情读取，无再次派发 |
| 将另一版合成邮件退回修改 | 按钮就地显示正在退回，成功后原页显示已取消 | 一次退回请求直接返回新详情，发送计数仍为零 |
| 在消息详情批准、执行、核验 | 同一详情显示模拟回复尚未核验，再显示已核验 | `messageReplies=1`、`messageQueries=2`，含首次自动查询和一次手动查询 |
| 核验预置课程回执 | 确认作业及文件，原提交回执变为已核验 | `courseReadbacks` 增加 1 |
| 吊销并结束 | 原回复和附件拒绝访问 | 端口关闭，临时演练根清理结束 |

流式取证的合成 Pi SDK 回归覆盖实时增量、鉴权拒绝、重连、重复提交和完成后打开。终端状态只含计数、状态和耗时。相关命令运行 3 个文件、25 项通过，类型检查和构建通过。

```powershell
node .\node_modules\vitest\vitest.mjs run --no-cache --maxWorkers=1 test/integration/gate03MobilePi.test.ts test/application/gate03MobileAcceptance.test.ts test/adapters/gate03HttpsStream.test.ts
```

附件合并时，临时「演练资料」共享目录已有 `财务/合成预算.csv`。另问「查一下演练资料里的合成预算，算出余额，附上原件，再给我一张条形图和一份两张工作表的 Excel」。核对 PNG 的收入 150、支出 -25，Excel 在原页切表，回到答复仍保留阅读位置。若需要续问，从原页询问支出并取回原 CSV。合并附件步骤时，应按模型实际耗时安排，可按同一流程分两轮，避免入口到期中断验收。

2026-11-25 华为手机用本轮获准的 df 完成真实 Canvas 作业与一封交大邮件的试读。两轮保存到同一任务，随后另开对话并按要求从本机历史找回两项。用户确认均找回，宿主核对三条请求已完成、两个任务各有 Pi 会话快照，新任务留下两个旧对话引用。本轮未重启宿主。

同日重开限时私网入口后，用户在华为手机通过桌面「Pi 工作台」进入，确认 df 正常显示 Canvas 未来 14 天日程。主机的真实 Canvas 只读查询返回 7 项。到达首个调度窗口后，7 项未完成日程进入候选，首条 Canvas 提案归入「之后」。用户确认能打开提案，概览和行动步骤清楚，本轮只查看提案。宿主同时用通用调度调研了一条已导入收件箱的邮件片段，超出本轮日程调研范围。后续仅日程试用配置 `proactive_research_scope: "calendar_only"`。验收记录仅保留聚合计数与验证结论。

同日开启持续试用，使用 df、Canvas 未来 14 天和仅日程后台调研。启动器退出后宿主仍独立运行，只在 Tailscale 地址监听；本机未配对请求完成 TLS 后返回 HTTP 403。当前部署依赖电脑处于唤醒状态且 Tailscale 保持连接。该记录仅验证启动与入口边界，华为新版复验、重启自启及长时间运行另记。

跨任务回查可与附件续问合并。先在一段合成对话里提及唯一的演练事项名并上传文件，再在另一段对话上传同名但内容不同的合成文件。另开对话，自然提问第一项当时给出的结论，并请 Pi 附上那次的原文件。确认 Pi 能从命中的旧问题读原答复和原附件，核对预览和下载内容，再从「本次依据」打开同一条原对话。

同批增加一次对照：另开对话，只给同名文件名和第一次提问的事项线索，核对 Pi 附回的是当时的副本。把一个不同版本放在电脑合成资料目录，再明确问「电脑上的当前版本」，核对这次读取了电脑文件。附件内容、出处和连续性可一次核对。

原件另存可并入同批。任选一份已上传的合成附件，告诉 Pi 保存到合成资料目录中的合适位置，不指定完整文件名。核对手机确认卡显示原件名和完整目标路径，确认前由电脑核对目标不存在。取消一次并提出新位置，再确认一次。电脑核对同名文件、保存次数以及与原件的字节一致性。

2026-11-25 的离线回归覆盖上述同名文件场景、遗忘与撤销后的访问，以及现有 PDF 和 Office 附件链路。6 项通过，持久化套件的其他 23 项由 `-t` 筛选跳过。类型检查及构建通过。

```powershell
node .\node_modules\vitest\vitest.mjs run --no-cache --maxWorkers=1 test/integration/privateConversationHistoryPi.test.ts test/application/privateRequestHistoryAgentService.test.ts
node .\node_modules\vitest\vitest.mjs run --no-cache --maxWorkers=1 test/application/mobileAgentRequestPersistence.test.ts -t '历史附件'
node .\node_modules\vitest\vitest.mjs run --no-cache --maxWorkers=1 test/integration/mobilePiAttachments.test.ts
npm run typecheck
npm run build
```

附件联合验收可同时检查刷新续传。先选小合成文本，再选一份超过 8 MiB 的合成文件。大文件上传进度出现后断开网络，再恢复网络并刷新原页。核对请求文字和上传进度，小文件应显示已上传。重选原大文件并发送一次。核对原请求包含两份附件，大文件字节一致，Pi 只有一次运行。

同一轮可先选一个非默认模型和推理强度，并关联一份合成草稿。刷新后核对三项选择仍在。若关联草稿已改版，页面应让用户重新选择。最终原请求显示本次选定的模型和关联项目。

若大文件使用合成 CSV，可从原请求打开预览，选择首行作为表头，翻到下一页或跳到标有已知内容的行列。核对浏览器阅读和最终下载。电脑共享 TSV 可沿用同一操作。更新电脑原件后，再从手机打开原预览，应提示电脑原件暂不可用，并可返回原对话让 Pi 重新查找。新链接可读取新版。

可同批核对大文件下载。下载过程中短暂断网，恢复后观察华为浏览器能否继续原下载，核对最终字节数与哈希。若浏览器重启整次下载，记录该行为和浏览器版本。合成 HTTP 回归已验证版本匹配时只返回请求的剩余字节，以及超过末尾时返回完整文件大小。

整机原件预览可放进同一轮。在共享目录之外放一份合成 PDF，再放一份超过会话附件容量的合成文本。请 Pi 在手机对话打开这两份文件，分别核对翻页和大文件首段。另开对话，只给文件名片段和原提问线索，核对找回的文件与原对话。更新电脑文件后回到原链接，确认提示原件暂不可用，再请 Pi 查找并打开当前版本。

<a id="phone-file-review-candidate-20261126"></a>

### 2026-11-26 文件阅读合并复验

候选 `phone-files-candidate-20261126` 独立于运行目录，schema 为 66。用候选构建本身进行合成验收，确认工作台从普通文件读取入口返回 PDF 第 1 页，并在同轮从新保存的副本读到第 2 页。一次手机请求完成，替身模型调用 4 次，公开模型调用 0 次。Office 阅读、同对话历史和搜索预算能力已随候选装配。原试用配置和 HTTPS 证书静态预检通过。

候选目录内的 `fixtures` 提供以下实测资料。切换版本后，手机通过原入口，用真实 Pi 合并核对三条线索。

| 操作 | 应看到的结果 |
|---|---|
| 让 Pi 读 `primary/handout.pdf` 的三页，回传页码和编号 | 同一轮得到 11、42、73，过程中有流式答复 |
| 新开对话打开 `alternate/handout.pdf`，然后返回第一条对话续问「读一下刚才的讲义第 2 页」 | 找回第一条对话里的原件，第 2 页编号为 42 |
| 请 Pi 核对 `budget.xlsx` 第 2 张表的 D4 和 D5，顺便读取 `minutes.docx` 第 21 段、`slides.pptx` 第 2 张幻灯片，并提供工作簿在线入口 | Excel 显示 `150` 和 `-25`，Word 显示「草稿」，PPT 显示「项目计划」，工作簿入口可打开 |

可在首轮加一句「附回一份 PDF 副本，并从副本再核对第 2 页」，验证读取直接在本轮完成。已按原私网配置切换到这版，先保留上一份构建及经核验的 schema 66 数据备份。换版时无在途对话，重开后仍保有此前 11 条请求，原 HTTPS 入口正常响应。

华为手机已确认在一次回复中看到三页编号 11、42、73，以及副本第 2 页的 42。主机记录匹配请求已结束，保存了副本。本轮实际先附上 PDF，再三次调用 `inspect_current_output`，验证了本轮产物读取。

华为手机已核对 Excel 的 `150` 和 `-25`、Word 的「草稿」、PPT 的「项目计划」，并成功打开工作簿在线预览。主机确认一条请求完成，登记一个在线原件。实际模型使用了三个副本和本轮产物读取，未直接调用 `read_local_pc_office`。只读原件时的工具选择仍待单独验证。

华为手机已完成 PDF 原件及同名续问复验。两份 `handout.pdf` 分别在不同对话中登记在线原件，用户确认链接可打开。第一份的第 1 页读到 11；打开同名文件后回到原对话续问，第 2 页仍读到 42。主机确认首问使用当前对话原件查找和普通 `read`，续问调用 `read_local_pc_pdf`，三条验收请求的副本数均为 0。

<a id="phone-conversation-candidate-20261126"></a>

### 2026-11-26 对话归组与续问候选版

候选构建位于 `.private-data/phone-conversation-candidate-20261126/dist`，使用 schema 66。编译产物以临时库、Pi SDK 和替身模型完成三轮合成问答。前两轮结束后重开宿主，历史只显示一条对话并链接到最近一轮。从首轮旧地址打开续问时同时看到前两轮问答，提交后只运行一次 Pi。替身模型确认收到两轮前文，第三轮完成事件与持久答复一致，公开模型调用为零。

用构建产物生成页面，以 320 和 390 CSS 像素宽度在浏览器中走「记录 → 最近一轮 → 继续对话」。两种宽度都能在原页面导航、展开旧问答、跳到输入并填写文字，页面无横向溢出。日程旧提案的测试页返回 409 并提供「查看当前提案」入口。这轮使用浏览器拦截的合成响应，未启动监听或切换手机试用版。

```powershell
node .\node_modules\typescript\bin\tsc -p tsconfig.build.json --outDir .private-data/phone-conversation-candidate-20261126/dist
node .\.private-data\phone-conversation-candidate-20261126\rehearse-conversation.mjs
```

华为联合复验使用一个新合成对话，先问余额，再续问支出。从「对话记录」核对只出现一条，返回第一轮旧链接后点「继续对话」，阅读前两轮，再发一次合并核对，观察回复是否边生成边显示。换版前先核对无在途请求，再保留原构建与同版本数据库备份。实际机型、浏览器和模型线路在复验时记录。

### 文件和结果的其余联合复验

同一请求也可以请 Pi 读取 CSV 中指定的行列和表头，并从工作台预览定位到相同位置核对。可用演练目录的 `合成预算.csv` 询问「读第 3 行第 2 列，连同表头告诉我」，预期看到「金额」和 `-25`。续问及 ZIP 内的 CSV 可沿用同样说法，点明原附件或条目。

同批可在刷新前使手机会话过期，再以原配对手机打开原输入页，确认自动重连后保留上传进度。已传完的文件应直接出现；如果原请求已受理，应打开同一个请求。

核验合成课程回执后，在同一手机会话问「最近的作业提交核验了吗？给我查看回顾的链接」。从答复进入回顾并打开原回执，核对均显示已核验，合成平台查询仍只有手动核验时的一次。

离线回归已通过同一演练入口和真实 Pi SDK 加替身模型验证：自主选择相对路径查找与读取工具，附回原 CSV，生成 PNG 和 XLSX，从原任务续问时恢复前轮工具证据，再附回相同字节。真机需另行确认实际模型能自主完成这组动作，以及预览、断线恢复和下载的操作体验。

本轮合并执行 `npm test -- --no-cache`，2151 项通过、2 项跳过，3 项命中既有手机互动及飞书发送预览测试的旧文案。更新断言后，只复跑 `test/application/mobileHttpHandler.test.ts` 与 `test/integration/feishuMessageSendAgent.test.ts`，合计 36 项通过；类型检查和构建通过。未重复运行全量。

在附件流程中用一份含文字页和扫描样式图像页的合成 PDF，图像页写入一个可目视核对的合成编号。分别从输入文件和 Pi 返回的附件打开，确认华为浏览器内能看到当前页和总页数，能翻到图像页、下载原件和返回原请求。用配置支持图片的本地模型，请 Pi 读取文字页里的日期，再读出扫描页里的合成编号。分别记录页图能否打开和模型是否读对。

从带 PDF 的原请求点「接着问 Pi」，输入「再附上上一轮的原 PDF」，并保持附件输入框为空。确认当前答复只新增用户要求的 PDF，下载件与原文件一致。

可在同一轮上传一份包含合成 PDF 和 Excel 的 ZIP。请 Pi 读取 PDF 第 2 页与 Excel 第 2 张工作表，核对两处已知内容，再不附新文件续问 PDF 第 2 页。合成 Pi SDK 回归已覆盖上传 ZIP、原请求续问、电脑共享 ZIP 和共享原件变更后拒绝旧版本。

从同一个原请求打开 ZIP 目录，进入 PDF 翻到第 2 页，再返回目录并进入 Excel 切换到第 2 张工作表。分别核对页图、行列定位和原件下载。电脑共享 ZIP 可以沿用同样步骤；更换电脑上的 ZIP 后，原请求的条目链接应要求重新打开当前文件。

合验 ZIP 内的 Markdown、CSV 或图片时，检查条目是否在工作台内打开。Markdown 应显示排版后的标题，CSV 可切换表头并定位单元格，图片可查看及下载。用「返回压缩包」回到原目录。

从原请求续问「只把压缩包里的 Excel 原件附给我」，核对答复只新增一个 Excel 附件，文件名与 ZIP 目录一致。直接从答复打开工作表，再下载并与 ZIP 中的原条目核对。电脑共享 ZIP 也可沿用这一步，已附回的副本仍可在更换原 ZIP 后打开。

预览定向回归使用 `test/integration/mobilePiAttachments.test.ts`、`test/integration/privatePcFiles.test.ts` 和 `test/application/mobileAgentRequestHttp.test.ts`。`node .\node_modules\vitest\vitest.mjs run --no-cache` 首轮有 64 项通过、1 项因当前 Windows 进程无法创建目录联接而跳过、1 项附件集成用例超时。给实际生成 PDF 页图的附件用例单独留出 20 秒后，仅复跑该文件，通过。`npm run typecheck` 通过。

```powershell
node .\node_modules\vitest\vitest.mjs run --no-cache `
  test/integration/mobilePiAttachments.test.ts test/integration/privatePcFiles.test.ts `
  test/application/privateArchive.test.ts
npm run typecheck
```

临时演练退出时会删除演练库和共享资料。电脑取回手机结果使用持久宿主的独立测试数据根验收。按[电脑取回手机结果](PERSONAL_AGENT_HOST.md#在电脑取回手机结果)，先按原 PDF 文件名查找，再按命中项保存到新文件名，并与手机取回的字节比较。

若本机已部署并核对语音转写服务，在演练配置中加入 [`private_audio`](PERSONAL_AGENT_HOST.md#本机录音转写)。用华为手机附一条含已知句子的合成录音，请 Pi 整理待办，再从原请求播放录音并对照文字。记录实际录音格式、Pi 是否自主选择转写、句子识别和原件回放结果。已有本机转写服务时可合并进同一轮附件验收。

同一轮在「新对话」点「录音」，按浏览器提示授权麦克风，说一句演练文字再点「结束录音」。核对转写填入输入框和原录音待发送，修改其中几个字后再点「发送」。从原请求核对 Pi 收到改过的文字，并回放原录音。另试一次取消，确认原输入保留且没有提交新请求。

已配置 [`private_speech`](PERSONAL_AGENT_HOST.md#本机语音简报) 时，再续问「保留文字结论，并附一段两句的语音简报」。核对同一答复里的文字、音频播放及下载。记录所用本机语音模型和从工具开始到播放器出现的时间。

对一条已有至少两段朗读音频的合成答复点「朗读答复」。记录点按钮到第一段出声、第一段结束到第二段开始的时间，并确认播放顺序。播放时点「停止朗读」，确认声音立即结束，原答复仍可读。再次朗读并离开页面，确认声音停止。核对新增的 Pi 请求数为零，并记录华为浏览器是否允许首次点击直接播放。

联合演练配置可加入 [本机视频取帧](PERSONAL_AGENT_HOST.md#本机视频取帧)。手机上传一段前后画面明显不同的合成视频，请 Pi 比较两个指定时间点，再请它附上其中一帧。核对画面描述、原视频回放、PNG 预览和下载，并在续问里验证能否附上另一帧。

同时配置本机转写时，可以在视频的两个时段录入不同的合成句子。请 Pi 对照其中一段话和同时间的画面。核对原视频时间、识别文字和答复是否用到了正确片段。

在关闭工作台前，也可从图表请求继续问「把复盘整理成一份中文 PDF」。记录 Pi 是否自行选择文件输出工具，以及标题、段落、页码、预览和原件下载是否可用。

打开同一任务里的 XLSX，检查能否直接看懂行列、切换工作表，并从预览下载原件。宽表的滑动应留在表格内部。

在同一轮手机操作里，分两次选合成图片，再添加一份文件，移除一张图后发送。可用同源合成回归模拟受理响应丢失，并用手机核对选择和移除时的反馈。若手机上实测遇到未确认受理，重试应先打开已受理的原请求。

从首页新开一条「问 Pi」，说「找一下以前上传的合成课程预算，把原件附上」。核对 Pi 能否找到正确的工作簿、返回原始文件，并从「相关对话」打开当时的请求。

继续说「把复盘做成可编辑的 Word 文件，列三条待办」。在手机预览里核对标题、中文正文和三条事项，下载后用文档应用打开，确认可编辑文字。

再说「把这份合成预算做成 Excel，分成预算和备注两张表」。在手机预览切换工作表，核对负数、空单元格和带前导零的编号，下载后用表格应用确认可以继续编辑。

接着说「把项目复盘做成两页 PowerPoint」。在手机预览切换两页，核对封面和第二步正文，下载后用演示文稿应用确认标题和正文可以继续编辑。

同时可上传合成 DOCX、XLSX 或 PPTX，让 Pi 读取指定段落组、工作表或幻灯片。分别核对原请求上的预览、下载及文件无法预览时的提示。当前自动回归已使用 Pi SDK 和替身模型验证 XLSX 数值绘图、图像内容、工作台预览及原图下载。实际本机模型调用和华为浏览器下载体验仍待此轮确认。

5 个相关文件共 18 项通过：

```powershell
node .\node_modules\vitest\vitest.mjs run --no-cache `
  test/integration/personalAgentModelPreflight.test.ts test/integration/gate03MobilePi.test.ts `
  test/integration/personalAgentHost.test.ts test/adapters/gate03BindPreflight.test.ts `
  test/adapters/gate03TlsMaterial.test.ts
npm run typecheck
npm run build
git -c core.safecrlf=false diff --check
```

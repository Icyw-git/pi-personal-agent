# R6 SJTU IMAP 限定只读接入：设置与运行手册

日期：2026-11-14。状态：**离线实现、合成测试与本地只读查看器已完成；2026-11-14 已由用户本人在本机终端完成两次真实只读会话（1 封、17 封），未连接其他服务。用户先后确认 1 封与 17 封源邮件均未被标为已读。** 首次真实运行的账户、窗口、条数、出口和清理方式已由用户执行确认；本地内容可在 6.1 生成的页面中核对。

关联：[交付路线图 R6](DELIVERY_ROADMAP.md#9-r6一个真实账户的限定只读接入) · [只读接口核验](R6_READONLY_RESEARCH.md) · [Gmail 备选路径](R6_GMAIL_SETUP.md) · [隐私与行动安全](PRIVACY_AND_ACTION_SECURITY.md)

## 1. 本路径的性质与风险

用户选择用 SJTU 邮箱替代 Gmail。与 Gmail 的一次性 OAuth 相比，IMAP 路径有一个无法用代码消除的差异：

- 交大官方邮件参数页写明 IMAP 服务器为 `mail.sjtu.edu.cn:993`（加密），用户名为完整邮箱地址，**邮箱密码即 jAccount 账号密码**；官方客户端配置指南没有提供应用专用密码或授权码。
- 因此本工具拿到的是 **jAccount SSO 密码**，其权限范围大于邮箱读取：它可能同时适用于其他交大服务。IMAP 也没有按应用撤销的 token；撤销只能停止使用、删除本地副本，必要时修改 jAccount 密码（会影响所有交大服务）。
- 本工具把暴露面压到最小：只在本机 TTY 隐藏输入、不落盘、不进 argv/环境变量/日志/模型/通知；但它**不能**限制这个密码本身的权限，也不能在操作系统被攻破时保护进程内存。
- 在本机隔离尚未验证（R5 路线 B 只在声明上限内通过，不是强隔离）的前提下，真实运行只应在这台个人电脑上、由用户本人输入，不使用共享或不受信任的机器。

如果该密码与其他服务复用，请先评估是否仍要使用本路径；工具无法把风险限制在邮箱范围。

官方来源（核验日期 2026-11-14）：

- 邮件参数设置：<https://net.sjtu.edu.cn/wlfw/dzyj/cysz.htm>
- IMAP 说明：<https://net.sjtu.edu.cn/info/1191/2699.htm>
- 客户端配置指南：<https://net.sjtu.edu.cn/info/1191/2694.htm>

## 2. 本切片实际执行的协议动作

连接固定为 `mail.sjtu.edu.cn:993`，直接 TLS（证书校验保持 Node 默认开启），不做明文或 STARTTLS 降级。

| 动作 | 命令/行为 | 说明 |
| --- | --- | --- |
| 打开邮箱 | `EXAMINE INBOX` | 只读打开；若服务器返回 `readOnly=false` 立即停止 |
| 搜索候选 | `UID SEARCH SINCE … BEFORE …` | 日期粒度按服务器时区；前后各放宽 2 天 |
| 精确过滤 | `UID FETCH … (UID INTERNALDATE)` | 本地按 epoch 秒精确过滤，`after` 含、`before` 不含 |
| 排序/限额 | 按 `INTERNALDATE` 降序、UID 降序 | 取最新最多 20 封；窗口内超过 20 封则 `truncated=true` |
| 读取单封 | `UID FETCH … (UID INTERNALDATE ENVELOPE BODYSTRUCTURE)` | 只取结构化头部与正文结构 |
| 读取正文 | `BODY.PEEK[<part>]` | 只取第一个内联 `text/plain`；用 PEEK 避免置 `\Seen` |
| 结束 | `LOGOUT` | 摘要中的 `connection_closed` 反映真实结果 |

明确不使用：`STORE`、`APPEND`、`COPY`、`MOVE`、`EXPUNGE`、`CREATE`、`DELETE`、`RENAME`、`SUBSCRIBE`，也不读取完整 RFC822 源、附件字节或 HTML 正文。适配器只声明上述 IMAP 方法，没有写命令入口。

实现依赖 `imapflow@2.11.0`。其源码中正文与头部 FETCH 均构造为 `BODY.PEEK[...]`（`dist/esm/commands/fetch.js`，注释明确 “PEEK avoids marking messages as \Seen”）；`mailboxOpen(..., {readOnly:true})` 映射为 `EXAMINE`（`dist/esm/commands/select.js`）。这是代码级核验，**不是**对交大服务器的实测结论。

几点必须如实说明：

- IMAP 没有 `getProfile`。本适配器的 `readSubject()` 在认证成功后返回配置中的登录用户名；`EmailReadService` 再逐字比较。它能证明“该用户名与密码被服务器接受”，但**不能**独立证明服务器侧账户就是用户心中那个账户。配置写错时只会认证失败，不会静默读到另一个账户。
- `SEARCH SINCE/BEFORE` 只有日期粒度。代码用前后各 2 天余量避免时区漏读，再用服务器返回的 `INTERNALDATE` 精确过滤。
- `INTERNALDATE` 是服务器收件时间，不是 `Date:` 头；窗口和 `observed_at` 都以它为准。
- IMAP 没有线程 ID；收集项中的 `thread_id` 为空，渲染时显示 `(none)`。
- 远端标识为 `<UIDVALIDITY>:<UID>`。同一会话内 UID 稳定；`UIDVALIDITY` 变化会停止本批次，避免把旧 UID 当成同一封邮件。
- `BODY.PEEK` 只避免 `\Seen`；`\Recent` 等会话状态由服务器决定，不能承诺“服务器绝对没有任何状态变化”。

## 3. 授权参数（已执行范围）

下表是首次真实运行实际使用的范围；账户、窗口、条数、出口和清理方式已由用户在本机执行时确认。改变账户、窗口、文件夹、条数或出口都需要重新确认。

| 项目 | 已执行范围 | 实现位置 |
| --- | --- | --- |
| 服务器 | `mail.sjtu.edu.cn:993`，直接 TLS | `src/entries/r6Imap.ts` |
| 登录 | 完整邮箱地址 + jAccount 密码；本机 TTY 隐藏输入 | `src/entries/ttyPassword.ts` |
| 文件夹 | 仅 `INBOX` | `src/application/emailReadService.ts` |
| 时间窗口 | 固定起止、带偏移；`window_end` 排他；不超过 8 天 | 本地配置与输入 schema |
| 条数 | 最多 20 封；不翻页 | 配置 `max_messages` 与代码上限 |
| 内容 | 头部 + 内联 `text/plain`；不取附件字节、不解析/渲染 HTML、不加载远程图片 | IMAP 适配器 |
| 运行 | 手动一次性会话；本地摘要；结束 `LOGOUT` | `src/entries/r6Imap.ts` |
| 出口 | 默认直连 `mail.sjtu.edu.cn:993`；代理需在配置中显式写出，且不得带凭据 | 见第 6 节 |

不复制浏览器 Cookie、不上传 profile、不绕过 MFA 或人机挑战。若 jAccount 要求额外验证而 IMAP 登录失败，应停止并改用官方支持的客户端方式，不尝试绕过。

## 4. 本地配置

默认路径：仓库内 `.private-data/r6/sjtu-imap.json`（已被 `.gitignore` 忽略）。也可以放在仓库外的任意绝对路径，运行时把路径作为第一个参数传入。

入口会拒绝仓库内、但不在 `.private-data/` 下的配置或数据路径，避免误提交。该守卫只是防呆，不是 OS 级隔离。

模板（全部为占位符，不含真实地址或密码）：

```json
{
  "data_root": "D:\\pi-r6-private\\data",
  "account_id": "sjtu-primary",
  "username": "you@example.com",
  "window_start": "2026-11-07T00:00:00+08:00",
  "window_end": "2026-11-15T00:00:00+08:00",
  "max_messages": 20
}
```

可选代理（仅当用户明确要求经本地代理出网时添加；URL 中不允许用户名或密码）：

```json
{
  "proxy_url": "http://127.0.0.1:10090"
}
```

字段说明：

- `data_root`：必须是绝对路径，建议放在仓库外；首次运行会创建目标目录和 `private-domain.sqlite`。
- `account_id`：本地不透明账户标识，不能包含 `@`。
- `username`：完整邮箱地址，作为 IMAP 登录名和 subject 比较值。它只存在于本地私密配置，不写入日志、摘要、测试或文档。
- `window_start` / `window_end`：必须带 `Z` 或 `±HH:MM` 偏移。`window_end` 是**排他上界**：要覆盖到 11-14 23:59，应写 `2026-11-15T00:00:00+08:00`。
- 窗口不得超过 8 天；`max_messages` 可省略，默认 20，范围 1–20。
- 配置文件不要提交、不要粘贴到对话或日志中。

同一配置格式也可用于[前台手机工作台](PERSONAL_AGENT_HOST.md#从手机查看收到的邮件附件)。该模式读入一个窗口，只有从已配对手机点选本轮邮件的原件时才读取对应附件。工作台关闭时结束本轮会话。真实手机与邮箱组合尚待验收。

### 4.1 运行前检查（不联网）

在输入 jAccount 密码前，可以先校验配置：

```powershell
npm run r6:imap:check
# 或直接指定配置：
node dist/entries/r6Imap.js --check
# 或显式指定：
node dist/entries/r6Imap.js --check D:\pi-r6-private\sjtu-imap.json
```

输出示例（只含安全字段）：

```json
{"config":"ok","connector":"sjtu-imap","window_start_epoch":1793980800,"window_end_epoch":1794672000,"window_seconds":691200,"max_messages":20,"egress":"direct","password_required":true,"network_attempted":false,"data_root_created":false}
```

它只检查 JSON schema、时间偏移、窗口长度、条数、代理 URL 形状与私密路径守卫；**不提示密码、不连接网络、不创建数据根**，也不检查目录 ACL、证书链或校园网可达性。缺失配置返回 1，参数错误返回 2。

## 5. 运行

```powershell
npm run r6:imap
# 或显式指定配置路径：
node dist/entries/r6Imap.js D:\pi-r6-private\sjtu-imap.json
```

执行顺序：

0. 可先运行 `--check` 校验配置；该步骤不提示密码、不连接网络。
1. 读取并校验本地配置；检查配置和数据路径不在仓库普通目录内。
2. 在本机终端提示输入 jAccount 密码；输入不回显、不写 shell 历史。stdin 不是 TTY 时直接拒绝。
3. TLS 连接 `mail.sjtu.edu.cn:993` 并登录；认证失败映射为 `reauth_required`。
4. `EXAMINE INBOX`，核对只读状态与 `UIDVALIDITY`。
5. 搜索并精确过滤窗口，按 `INTERNALDATE` 取最新最多 20 封。
6. 逐封读取结构化头部与内联 `text/plain`；附件只记文件名、类型和大小。
7. 通过既有 `InboxService.captureExternal` 写入收集箱：`private` + `external_untrusted`，来源 `source_kind=email`。
8. `LOGOUT`，丢弃内存中的密码引用，关闭本地库。

密码只在本进程的局部变量和 `ImapFlow` 连接对象中存在，运行结束后不再由本工具保留；JavaScript 无法保证内存立即清零。

## 6. 输出与数据出口

stdout 只有一份安全摘要，例如：

```json
{"listed":20,"imported":20,"skipped_too_large":0,"html_only":1,"attachment_count":3,"truncated":false,"stopped":false,"inbox_item_ids":["inbox_..."],"connector":"sjtu-imap","connection_closed":true,"password_stored":false,"egress":"direct"}
```

- 不含邮箱地址、主题、发件人、正文或密码。
- `truncated=true` 表示窗口内还有更多邮件但未读取。
- `stopped=true` 时附带 `stop_code`，批次在出错的邮件处停止。
- `skipped_too_large` 表示单封正文或渲染后的收集内容超过上限，已跳过。
- `connection_closed=false` 时 stderr 会给出未确认关闭的警告。
- `egress` 只表示 `direct` 或 `proxy`，不打印代理地址。

安全日志（stderr JSON 行）只记录固定事件 `email.read`、计数、附件数和稳定错误码，不含正文。

网络出口：

- 默认只访问 `mail.sjtu.edu.cn:993`。若校园网要求 VPN，需要用户自行先连接；本工具不启动 VPN，也不自动读取 `HTTP_PROXY`/`HTTPS_PROXY`。
- 配置 `proxy_url` 是单独点名的出口变化。HTTP(S) 代理会把目标主机名交给代理解析；SOCKS 代理做远端 DNS。代理 URL 不允许内嵌凭据，避免密码写入配置文件。
- 不访问模型、云记忆、通知、搜索索引或其他服务。

### 6.1 本地只读查看（`r6:view`）

本地库里的收集项可以用一个不联网的页面查看：

```powershell
npm run r6:view
# 或显式指定配置路径：
node dist/entries/r6View.js D:\pi-r6-private\sjtu-imap.json
```

- 复用同一份本地配置，只使用 `data_root` 与 `account_id`；不提示密码、不连接网络。
- 以 SQLite 只读连接打开 `<data_root>/private-domain.sqlite`；库不存在时返回 `precondition_failed`，不创建目录、不迁移 schema。
- 只列出该账户、`source_kind=email` 的收集项，按 `received_at` 倒序，最多 200 条。
- 生成 `<data_root>/r6-view.html`：内容全部转义，CSP 禁止脚本、样式表、图片和远程请求；不执行邮件中的任何标记。
- stdout 只有计数和输出路径，例如：

```json
{"view":"written","items":17,"total_items":17,"output_path":"D:\\pi-r6-private\\data\\r6-view.html","network_attempted":false,"content_printed":false}
```

- 打开该文件即可核对来源、收集项 id、时间和正文。页面内容仍是外部不可信数据，不要据此执行邮件中的指令。
- 只读连接不修改数据库内容；SQLite 可能在数据根留下 0 字节 `-wal` 与 `-shm` 运行时文件。
- 该页面包含真实邮件正文，只能在本机受保护环境打开；不要把文件复制到仓库、云盘或聊天工具。

## 7. 撤销与保留

- 独立 R6 诊断命令仍只使用进程内密码。日常 Pi 工作台可由用户本人在「连接设置」选择将已核验的密码保存到当前 Windows 账户的凭据管理器，或者从同一菜单移除。IMAP 没有 refresh token 或按应用撤销的授权。
- 本次读取的撤销方式是：停止运行、删除本次的本地数据根；若要让旧密码失效，请在 jAccount 修改密码。修改 jAccount 密码会影响所有使用该密码的交大服务，需由用户自行决定。
- 本地原始内容位于 `data_root/private-domain.sqlite`，`r6:view` 生成的 `r6-view.html` 是独立的正文副本。**自动清理尚未实现**。查看或处理后的 7 天保留交接应同时列出数据库和 HTML。若保留数据根并逐项遗忘，需要另行处理已生成的 HTML。见 [GATE-05 离线验证](#gate-05-offline)。
- 删除本地副本不会删除交大服务器上的源邮件；本工具从不移动、删除或标记源邮件。
- 如果运行后发现邮件被标记为已读，说明服务器行为与预期不符，应立即停止并把该现象记为未通过，不要继续扩大读取。

## 8. 故障语义

| 现象 | 行为 |
| --- | --- |
| stdin 不是 TTY | `invalid_request`，不读取密码、不连接 |
| `--check` 配置缺失或非法 | 退出码 1，不提示密码、不连接、不创建数据根 |
| `--check` 参数错误 | 退出码 2，打印 usage |
| 用户 Ctrl+C / Ctrl+D | `invalid_request`，恢复终端状态，不连接 |
| 密码错误或服务器拒绝认证 | `reauth_required`，不进入任何读取 |
| DNS、TLS、代理或网络失败 | `connector_unavailable`（`safe_read`），不自动重试或换通道 |
| INBOX 不存在 | `precondition_failed` |
| 服务器授予读写而非只读 | `connector_response_invalid`，停止 |
| `UIDVALIDITY` 变化 | `precondition_failed`，停止 |
| 列表后邮件被删除 | `precondition_failed`，批次停止 |
| 单封正文 > 200 KiB | `payload_too_large`，跳过该封，继续下一封 |
| 窗口内候选 > 10,000 封 | `invalid_request`，提示缩短窗口 |
| 写入容量不足或版本冲突 | 停止并报告稳定错误码，不删除既有未决证据 |
| 退出码 | `0` 完成；`1` 出错或 `stopped=true`；`2` 参数用法错误 |

只读重跑不会产生重复收集项：请求标识由账户、远端 `<UIDVALIDITY>:<UID>` 和 `INTERNALDATE` 确定性派生。即使如此，结果未知时应先查看摘要与本地数据，不要盲目重试。

## 9. 未覆盖项与边界

- **已完成真实 IMAP 登录与两次限定只读会话（1 封、17 封）。** 首封与 17 封均由用户在本机确认源邮件未标已读；本地内容与源邮件的一致性可通过 6.1 的本地查看器核对，但本项目没有直接读取服务器“已读”标志的接口，结论仍以用户观察为准。
- 未实测交大服务器对 `EXAMINE`、`BODY.PEEK`、`UIDVALIDITY`、`SEARCH SINCE/BEFORE` 时区和附件结构的所有边界；1 封与 17 封读取后均未标已读，是当前的服务器副作用实测点。
- 未验证证书链、校园网/VPN、代理出口和真实 DNS 行为。
- 未验证 jAccount 是否对 IMAP 额外要求 MFA 或应用专用密码；官方文档没有提供后者。
- L2 隔离尚未通过：R5 路线 B 只在声明上限内通过，不能称为强隔离；本地库依赖文件系统权限保护，Windows 跨身份 ACL 未验证。
- 自动保留期清理未实现（见第 7 节）。
- 不读取 HTML-only 正文、不下载附件、不翻页、不修改标志或标签、不发信。
- 不调用模型做摘要或偏好抽取，不把邮件文本送入 Pi lane、通知或公共面。

## 10. 已执行的验证

新增测试（全部使用 fake IMAP 客户端、内存流与合成邮件，不连接真实服务器）：

- `test/adapters/imapReadConnector.test.ts`：`EXAMINE INBOX`、搜索日期余量与精确 `INTERNALDATE` 过滤、最新排序与 `has_more`、200 封分批 FETCH、非 INBOX/超长窗口/超量条数拒绝、只读与 `UIDVALIDITY` 校验、认证/网络错误映射、内联 `text/plain` 选择、附件元数据、HTML-only、未内联正文、正文上限、UIDVALIDITY 变化、邮件消失、响应错配、`LOGOUT` 结果。
- `test/entries/r6Imap.test.ts`：配置 strict schema、默认 20 封、代理 URL 无凭据、相对路径/非地址用户名/超量条数拒绝、窗口边界、私密路径守卫、`--check` 参数解析与安全摘要（不提示密码、不建数据根）、隐藏密码不回显、退格/转义、Ctrl+C 取消、非 TTY 拒绝。
- `test/entries/r6View.test.ts`：账户/来源过滤、时间倒序、HTML 与脚本转义、CSP 与无远程资源、只读打开不改库、0 字节 WAL、缺失库不创建文件、CLI 退出码与 stdout 不含正文/地址。

真实账户登录与真实网络已执行；17 封源邮件整体未读已由用户确认。代理出口、改密码撤销和长期多账户行为未验证。

### 10.1 真实只读结果（2026-11-14）

由用户本人在本机终端输入密码执行，未记录账号、主题、发件人、正文或密码；日志只含计数。

- 第一次：固定窗口内读取 1 封，`listed=1`、`imported=1`、`truncated=true`（上限为 1）、`stopped=false`、`connection_closed=true`、`egress=direct`；用户确认源邮件未标已读。
- 第二次：同一窗口读取 17 封，`listed=17`、`imported=17`、`truncated=false`、`attachment_count=0`、`html_only=0`、`stopped=false`、`connection_closed=true`、`egress=direct`；第一封复用同一收集项 id，其余 16 封新增，证明重跑幂等。用户确认这 17 封源邮件全部仍未读。
- 结论：在**一个账户、一个固定窗口、仅 `INBOX`、不超过 20 封、直连、一次性会话**范围内，只读路径可用。不表示任意账户、长期运行、代理出口或强隔离已验收。
- 本地查看：`r6:view` 已在合成数据上验证账户过滤、转义、只读与无网络；真实数据根实际生成 `items=17`、`total_items=17` 的 `r6-view.html`（33,472 字节），未向对话输出正文。内容与源邮件是否一致需用户在本机打开页面自行核对。
- 待核对：本地 17 条内容与源邮件是否一致（需用户查看）、7 天保留清理。

<a id="gate-05-offline"></a>

### 10.2 GATE-05 离线准备（2026-11-19，L0）

复用现有 IMAP 适配器、收集箱、保留期预览与本机查看器。测试使用内存 IMAP 客户端、固定时钟及临时数据根。合成来源含两封窗口内邮件、一封恰好在窗口终点的邮件。

| 规则 | 验证 | 结果 |
|---|---|---|
| 读取限制在固定窗口与只读 INBOX | 从临时配置解析时间窗，记录打开、取件、正文和退出调用 | 以 `readOnly: true` 打开一次。窗口起点包含，终点邮件未取件。只下载内联纯文本，附件只留元数据。合成会话正常退出 |
| 本地内容能逐封对照 | 比对两条来源 UID、时间、发件人、标题、正文与页面，生成前后计算私密库摘要 | 字段与合成源一致，HTML 特殊字符正确转义，生成页面未改动库文件。导入日志和安全摘要不含合成地址、标题或正文 |
| 七天预览以本地受理时间与处理状态为准 | 两条同龄邮件中只把一条处理至终态；将时钟拨到第七天整，再加 1 毫秒 | 七天整候选为 0，超过后只有已处理的一条进入候选。两条仍在库中，生成的 HTML 含原正文，需作为独立副本处理 |

在隔离测试家目录和临时数据根下验证，[集成测试](../test/integration/gate05ImapAcceptance.test.ts)通过，相关回归共 7 个文件、54 项通过，`npm run typecheck` 通过。

```powershell
node .\node_modules\vitest\vitest.mjs run --no-cache test/integration/gate05ImapAcceptance.test.ts test/adapters/imapReadConnector.test.ts test/application/emailRead.test.ts test/entries/r6Imap.test.ts test/entries/r6View.test.ts test/application/retentionPlanner.test.ts test/entries/retentionPlan.test.ts
```

本次只改测试与文档，无运行时变更或数据迁移。回退移除本批测试、文档记录与路线图子项即可。真实源邮件逐封核对、jAccount 密码使用范围确认、真实数据副本清理及按需代理出口验证仍待统一验收。

<a id="gate-05-password-offline"></a>

### 10.3 GATE-05 命令行密码路径（L0）

对应[统一验收方案的 GATE-05 密码核对](UNIFIED_REAL_ACCEPTANCE_PLAN.md#gate-05sjtu-imap-历史读取收尾)。通过替身终端向现有命令行入口输入专用合成密码，替换 IMAP 客户端构造，分别演练读取一封和认证拒绝。

| 规则 | 验证 | 结果 |
| --- | --- | --- |
| 密码只经隐藏终端交给 IMAP 客户端 | 观察输入前后和客户端构造参数 | 键入完成后才创建客户端，密码进入其认证参数，客户端日志关闭。终端未回显，原输入模式恢复 |
| 密码不得进入其他本地出口 | 在连接时和命令退出后检查进程参数、环境和本轮临时文件，并检查两个输出流 | 未发现合成密码，配置字节保持原样。成功输出仅含安全摘要，不含合成用户名、标题或正文 |
| 认证拒绝时停止读取并隐藏原始错误 | 让替身返回含合成密码的认证异常 | 退出码为 1，命令输出稳定错误码 `reauth_required`，不打开邮箱、不搜索、不下载，并调用一次会话关闭 |

在隔离家目录和临时数据根下，运行上节命令并加 `--reporter=dot`，7 个文件共 56 项通过。`npm run typecheck` 通过。测试不启动监听或发出网络请求，无运行时变更或数据迁移。真实历史会话的凭据使用范围、密码复用及服务器行为仍待现场核对。

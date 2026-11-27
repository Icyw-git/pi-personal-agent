# R6 只读连接：官方接口核验与授权清单

日期：2026-11-14。状态：**Gmail 官方文档核验与离线实现已完成；用户随后选择改用 SJTU IMAP。SJTU 连接器的离线实现、合成测试与本地只读查看器已完成，并已由用户本人在本机终端执行两次真实只读会话（1 封、17 封）；用户确认两批源邮件均未被标已读。** Gmail 设置见 [R6_GMAIL_SETUP.md](R6_GMAIL_SETUP.md)，当前选择的 SJTU 设置见 [R6_SJTU_IMAP_SETUP.md](R6_SJTU_IMAP_SETUP.md)。
范围：回答「一个点名账户、固定短窗口」在 R6 里需要哪些授权字段、官方只读接口能做什么、有哪些副作用和未验证项。
账户地址只保存在对话和未来的本地私有配置中，**不写入本文件、日志、证据或测试**。

## 0. 当前选择：SJTU IMAP

用户于 2026-11-14 选择 **SJTU IMAP** 以替代 Gmail。以下是官方文档级事实与由此产生的风险；它们不构成真实登录或真实读取验收。

| 项目 | 官方文档事实 | 对本项目的含义 |
| --- | --- | --- |
| 服务器 | `mail.sjtu.edu.cn`，IMAP 993，加密 | 固定直连 TLS；不使用明文或 STARTTLS 降级 |
| 用户名 | 完整邮箱地址 | 本地私密配置中的登录名 |
| 密码 | **即 jAccount 账号密码** | 不是应用专用密码；权限范围大于邮箱读取 |
| 应用授权 | 官方客户端指南未提供 per-app token/授权码 | 无法像 Gmail 那样按应用撤销；撤销只能停止使用、删除本地副本，必要时修改 jAccount 密码 |
| 只读原语 | `EXAMINE`、`BODY.PEEK` 是 IMAP 标准能力 | 代码可避免 `SELECT` 与置 `\Seen`，但真实服务器行为仍需实测 |
| 身份核验 | IMAP 没有 `getProfile` 等价接口 | 认证成功只证明“配置的用户名 + 密码被接受”，不能独立证明账户就是用户心中那个 |
| 时间粒度 | `SEARCH SINCE/BEFORE` 只有日期 | 代码前后放宽 2 天，再用 `INTERNALDATE` 精确过滤 |
| 线程 ID | IMAP 无标准线程 ID | 收集项 `thread_id` 为空，渲染为 `(none)` |

SJTU 路径的离线实现：`src/adapters/imap/imapReadConnector.ts`、`src/entries/r6Imap.ts`、`src/entries/ttyPassword.ts`；设置与运行手册见 [R6_SJTU_IMAP_SETUP.md](R6_SJTU_IMAP_SETUP.md)。Gmail 的以下核验保留为备选事实，不代表当前路径已获得真实运行授权。

官方来源：

- 邮件参数设置：<https://net.sjtu.edu.cn/wlfw/dzyj/cysz.htm>
- IMAP 说明：<https://net.sjtu.edu.cn/info/1191/2699.htm>
- 客户端配置指南：<https://net.sjtu.edu.cn/info/1191/2694.htm>

## 1. 结论摘要

1. **可以做到限定只读**：Gmail API 的 `users.messages.list` + `users.messages.get` 能在不修改邮箱状态的前提下按标签、时间、条数读取；`users.getProfile` 可先核对稳定 subject。
2. **`gmail.readonly` 是 Restricted scope**，不是普通只读权限。外部用户 + OAuth 同意屏处于 Testing 时，refresh token **7 天过期**；这决定连接寿命，和「读取最近 7 天邮件」不是一回事。
3. **`gmail.metadata` 不能满足摘要目的**：它只返回 id、labels 和 headers，不含正文，而且该 scope 下不能使用 `q` 参数。
4. **日期必须用 epoch 秒**：官方文档明确 `after:` / `before:` 的日期形式按 **PST 午夜**解释；用秒才能固定本地时区的 7 天窗口，避免窗口漂移。
5. **建议一次性会话**：只保留内存 access token，结束即丢弃，不落 refresh token；先 `getProfile` 核对 subject，再读 1 页、再取 1 封，每步停止确认。这样撤销和过期语义最简单。
6. 真实响应结构、真实 subject、已读状态是否变化、附件元数据形态仍需在用户逐项授权后核验；本文只记录官方文档已写明的事实。

## 2. 已核验的官方接口事实

来源均为 `developers.google.com` 官方文档，核验日期 2026-11-14。

### 2.1 scope

| scope | 官方分类 | 官方描述 | 本阶段结论 |
|---|---|---|---|
| `https://www.googleapis.com/auth/gmail.readonly` | Restricted | View your email messages and settings. | **唯一请求的 scope**；覆盖 list/get/getProfile |
| `https://www.googleapis.com/auth/gmail.metadata` | Restricted | View your email message metadata such as labels and headers, but not the email body. | 不含正文，且 `q` 不可用；不满足摘要 |
| `gmail.modify`、`mail.google.com`、`gmail.send` | Restricted | 读、写、发送或永久删除 | 不请求 |

`users.getProfile` 的文档写明可用 scope 包括 `gmail.readonly`，因此不需要额外的 `userinfo.email`。

### 2.2 读取接口

| 方法 | 请求 | 关键参数 | 响应/配额 |
|---|---|---|---|
| `users.messages.list` | `GET https://gmail.googleapis.com/gmail/v1/users/{userId}/messages` | `maxResults`（默认 100，最大 500）、`pageToken`、`q`、`labelIds[]`、`includeSpamTrash` | `messages[]` 每项只有 `id` 和 `threadId`；另有 `nextPageToken`、`resultSizeEstimate`；5 quota units |
| `users.messages.get` | `GET https://gmail.googleapis.com/gmail/v1/users/{userId}/messages/{id}` | `format`：`minimal` / `metadata` / `full` / `raw`；`metadataHeaders[]` 仅在 `metadata` 下生效 | 返回 `Message`；20 quota units，`full` / `raw` / `html` 为 60 |
| `users.messages.attachments.get` | `GET https://gmail.googleapis.com/gmail/v1/users/{userId}/messages/{messageId}/attachments/{id}` | `id` | 附件字节；20 quota units；**本阶段不调用** |
| `users.getProfile` | `GET https://gmail.googleapis.com/gmail/v1/users/{userId}/profile` | `userId=me` | `emailAddress`、`messagesTotal`、`threadsTotal`、`historyId`；1 quota unit |

`format` 语义（官方 Format 枚举）：

- `minimal`：只返回 id 和 labels，不返回 headers、body 或 payload。
- `metadata`：只返回 id、labels 和 headers。
- `full`：返回解析后的 `payload` 正文，不使用 `raw`；**`gmail.metadata` scope 下不可用**。
- `raw`：在 `raw` 返回 base64url 编码的 RFC 2822 全文，不使用 `payload`；**`gmail.metadata` scope 下不可用**。

### 2.3 搜索与时间窗口

- `q` 支持 Gmail 搜索框的高级语法，例如 `after:` / `before:`、`newer_than:` / `older_than:`。
- 日期形式（如 `after:2026/11/07`）按 **PST 午夜**解释；需要精确本地时区时改传 **epoch 秒**。
- 因此 7 天窗口应固定为起止 epoch 秒，例如 `after:<start_epoch> before:<end_epoch>`，不自动滑动。
- `q` 不能与 `gmail.metadata` scope 同用。

### 2.4 配额与错误

| 限制 | 官方值 |
|---|---|
| 每项目每分钟 | 1,200,000 quota units |
| 每用户每项目每分钟 | 6,000 quota units |
| `messages.list` | 5 units |
| `messages.get`（`full`） | 20 units（`full` / `raw` / `html` 为 60） |
| `messages.attachments.get` | 20 units |

20 封 `full` + 1 次 list 约 405 units，远低于每用户每分钟 6,000；本阶段按「1 页 + 至多 20 封」限制，不靠重试扩大读取。

### 2.5 OAuth 桌面应用

- 客户端类型选 **Desktop app**；用系统浏览器 + loopback 重定向（`localhost` 或 `127.0.0.1`）接收授权码。
- Desktop app 是 public client，**不能保守 client secret**；官方要求使用 **PKCE**。
- 手动复制/粘贴（OOB）重定向已被官方废弃，不使用。
- 外部用户 + 发布状态 **Testing**：refresh token **7 天过期**，除非只请求 `name`、`email`、`profile` 等基础 scope（本场景不适用）。
- 每个 Google 账户每个 client ID 最多 100 个 refresh token；超限时最旧的无警告失效。

对 R6 的直接含义：若长期保存 refresh token，在 Testing 状态下每周都会失效并触发 `invalid_grant`；若不想做 Restricted scope 的应用验证，**一次性授权会话**是更合适的最小方案。

## 3. Gmail 备选路径的最小授权参数（当前未启用）

以下为 Gmail 路径的建议值，**需要用户逐项确认或修改后才可执行**。用户已改用 SJTU IMAP；这些参数保留作备选，不代表 SJTU 真实运行已获批准。

| 字段 | 建议值 | 说明 |
|---|---|---|
| 账户 | 用户点名的 Gmail 地址 | 只写入本地私有配置；不写入本文档、日志、证据、测试 |
| 连接器 | Gmail API v1 + Desktop OAuth + PKCE + loopback | 不复制日常浏览器 Cookie，不上传 profile，不绕过 MFA |
| OAuth 客户端 | 用户自己在 Google Cloud 创建 Desktop app，启用 Gmail API，测试用户只加该账户 | 我不代建、不代登录、不接触验证码 |
| scope | 仅 `https://www.googleapis.com/auth/gmail.readonly` | 不请求 `gmail.modify`、`gmail.send`、`mail.google.com` |
| subject 核验 | `users.getProfile` 的 `emailAddress` 必须与点名地址完全一致 | 同名/别名不合并；不一致立即停止 |
| 邮箱范围 | `labelIds=["INBOX"]`、`includeSpamTrash=false` | 不读草稿、已发送、垃圾箱、回收站 |
| 时间范围 | 固定窗口：2026-11-07 00:00:00 +08:00 至 2026-11-14 23:59:59 +08:00 | 转成 epoch 秒写入 `q`；不自动滑到今天 |
| 条数 | `maxResults=20`，最多 1 页 | 不追 `nextPageToken`；需要更多时另行批准 |
| 内容 | headers + `text/plain` 正文；不取 `raw` | 不渲染 HTML，不加载远程图片 |
| 附件 | 不调用 `attachments.get`，不执行、不落盘 | 只允许看到附件元数据（若 API 返回） |
| 读取频率 | 手动一次性；无后台轮询、无定时任务 | 每次读取前重新确认窗口和条数 |
| 用途 | 本地生成来源与摘要，写入 private + external_untrusted 收集项 | 不送外部模型、飞书正文、通知正文或普通记忆 |
| 保留 | 原文仅私有根，7 天后删除；摘要保留至用户删除 | 删除记录只含计数和 id，不含正文 |
| 出口 | 仅 `oauth2.googleapis.com` 与 `gmail.googleapis.com` | 是否经本机代理需单独点名；R5 已证明 loopback 未被过滤 |
| 撤销 | 结束后丢弃内存 token；如曾落 refresh token，删除本地记录并调用 `oauth2.googleapis.com/revoke` | 本地立即停止读取；远端授权在 Google 账户权限页撤销；不声称删除 Google 已有副本 |

## 4. 副作用与故障行为

| 场景 | 本阶段行为 | 依据/待验证 |
|---|---|---|
| 远程图片 | 不渲染 HTML，不发起图片请求；只解析 `text/plain` | 实现约束；真实响应需核验 |
| 读即标已读 | 只调用 `messages.list` / `messages.get`；文档未列出修改已读状态的副作用 | **真实账户仍需核验**；若观察到已读变化立即停止 |
| 附件执行 | 不下载、不打开、不执行；不调用附件接口 | 实现约束 |
| 分页 | 只取第 1 页；`nextPageToken` 不自动跟随 | 读取范围可证明 |
| 429 / 5xx | 同一只读查询有界退避；不换通道、不扩大范围 | 与现有 safe_read 规则一致 |
| 游标过期 | 不使用 `history.list` 增量同步；一次性窗口读取 | 避免引入会过期的长期游标 |
| subject 不一致 | 立即停止，不通过扩大读取「排查」 | R6 放行规则 |
| token 过期 | 标记 `reauth_required`，停止新读取；旧候选不再写回 | R6 交付要求 |
| 撤销 | 丢弃内存 token；删除本地 refresh token；远端权限页撤销 | 不声称删除源邮件或服务端副本 |

## 5. 尚未验证 / 不能声称

1. 真实账户的 `getProfile.emailAddress`、实际 label ID、真实 `messages.list` / `get` 的字段空值与分页形态。
2. 真实账户上 `messages.get` 是否绝对不改变已读状态（文档未提副作用，但未实测）。
3. 该账户的 OAuth 同意屏实际文案、Testing 限制和 7 天 refresh token 行为。
4. 本机代理出口下 Google API 的实际可达性与证书行为。
5. R5 路线 B 只在声明上限内通过，**不是强隔离**；真实数据只能在 R6 授权范围内进入私有链路。
6. SJTU 路径：真实 IMAP 登录已完成；1 封与 17 封两批源邮件均经用户确认未标已读；本地内容可用 `r6:view` 在无网络页面中核对。`SEARCH SINCE/BEFORE` 时区、`UIDVALIDITY` 稳定性、附件结构和证书链仍未实测。
7. SJTU 路径：jAccount 密码是 SSO 密码，范围大于邮箱读取；未验证是否存在应用专用密码或 IMAP 的额外 MFA 要求。

## 6. 当前状态与下一步

1. 2026-11-14：用户选择 SJTU IMAP；只读连接器、隐藏密码入口、合成测试与本地查看器 `r6:view` 已落地，见 [R6_SJTU_IMAP_SETUP.md](R6_SJTU_IMAP_SETUP.md)。
2. 2026-11-14：用户已在本机终端完成两次真实只读会话（1 封、17 封），确认两批源邮件均未标已读；本地查看器随后生成 17 条页面，未向对话输出正文。
3. 待用户：在本机打开 `<data_root>/r6-view.html` 核对 17 条内容；在 7 天内删除数据根或逐项遗忘。
4. 再次运行需重新确认账户、窗口、条数、出口与清理方式；出现认证异常、非只读、已读状态变化、`UIDVALIDITY` 变化、附件请求或未知出口时立即停止，不扩大读取来“排查”。
5. Gmail 路径保持暂停；若重新启用，需另行创建 OAuth 客户端并按第 3 节参数确认。

## 7. 参考

- Gmail API scopes：https://developers.google.com/workspace/gmail/api/auth/scopes
- `users.messages.list`：https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages/list
- `users.messages.get`：https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages/get
- `users.messages.attachments.get`：https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages.attachments/get
- `users.getProfile`：https://developers.google.com/workspace/gmail/api/reference/rest/v1/users/getProfile
- Format 枚举：https://developers.google.com/workspace/gmail/api/reference/rest/v1/Format
- 搜索与时间窗口：https://developers.google.com/workspace/gmail/api/guides/filtering
- 配额：https://developers.google.com/workspace/gmail/api/reference/quota
- 桌面 OAuth：https://developers.google.com/identity/protocols/oauth2/native-app
- refresh token 过期规则：https://developers.google.com/identity/protocols/oauth2

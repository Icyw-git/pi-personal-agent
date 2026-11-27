# R6 Gmail 限定只读接入：设置与运行手册

日期：2026-11-14。状态：**离线实现与合成测试已完成；尚未创建 OAuth 客户端、尚未登录、尚未读取任何真实邮件。** 本手册中的 Google Cloud 步骤需由账户本人执行；首次真实读取需在完成设置后另行确认。

关联：[交付路线图 R6](DELIVERY_ROADMAP.md#9-r6一个真实账户的限定只读接入) · [只读接口核验](R6_READONLY_RESEARCH.md) · [隐私与行动安全](PRIVACY_AND_ACTION_SECURITY.md)

## 1. 已批准的授权参数

| 项目 | 已批准范围 | 实现位置 |
| --- | --- | --- |
| 接口 | Gmail 官方 API v1 | `src/adapters/gmail/gmailReadConnector.ts` |
| 登录 | Desktop OAuth + PKCE(S256) + 系统浏览器 + loopback 随机端口 | `src/adapters/gmail/gmailOAuth.ts` |
| Scope | 仅 `https://www.googleapis.com/auth/gmail.readonly` | token 交换后逐字校验 |
| 文件夹 | 仅 `INBOX`；`includeSpamTrash=false`，不读垃圾箱、回收站、已发送、草稿 | `src/application/emailReadService.ts` |
| 时间窗口 | 2026-11-07 00:00 至 2026-11-14 23:59（+08:00），换算为 epoch 秒；不自动滑动 | 本地配置 `window_start`/`window_end` |
| 条数 | 20 封，只读一页；不跟随 `nextPageToken` | 代码常量与输入 schema |
| 内容 | 头部 + 内联 `text/plain`；不取 `raw`、不下载附件、不解析或渲染 HTML、不加载远程图片 | Gmail 适配器 |
| 运行方式 | 手动一次性会话；本地摘要；原始内容保留 7 天；结束立即撤销 | `src/entries/r6Read.ts` |
| 出口 | 仅 Google OAuth/Gmail API；是否走本地代理需显式开关 | 见第 6 节 |

不复制日常浏览器 Cookie、不上传 profile、不绕过 MFA 或人机挑战。`gmail.readonly` 是 Restricted scope；个人 Testing 模式可用，但应用会显示“未验证”警告。

## 2. Google Cloud 准备（由账户本人操作）

1. 打开 <https://console.cloud.google.com/>，新建或选择一个项目。
2. **APIs & Services → Library**，搜索 **Gmail API**，启用。
3. **OAuth consent screen**：
   - User type 选 **External**，发布状态保持 **Testing**；
   - 填写应用名与支持邮箱；
   - 在 **Test users** 中加入将要读取的账户。
4. **Credentials → Create credentials → OAuth client ID**：
   - Application type 选 **Desktop app**；
   - 记录生成的 `client_id`。桌面客户端通常也会给出 `client_secret`；它不是用户密码，但仍按私密配置保管；
   - 不需要预先登记重定向 URI：桌面客户端使用 `http://127.0.0.1:<随机端口>`。
5. 不要发布应用、不要请求其他 scope。首次授权会出现“应用未验证”提示，按页面提示确认继续；若账户不在测试用户中，Google 会直接拒绝。

Testing 状态的 refresh token 会在 7 天后过期；本实现**不保存 refresh token**，授权后只保留约 1 小时的 access token，因此该限制不影响一次性读取。

## 3. 本地配置

默认路径：仓库内 `.private-data/r6/gmail.json`（已被 `.gitignore` 忽略）。也可以放在仓库外的任意绝对路径，运行时把路径作为第一个参数传入。

入口会拒绝仓库内、但不在 `.private-data/` 下的配置或数据路径，避免误提交。该守卫只是防呆，不是 OS 级隔离。

模板（全部为占位符，不含真实地址或凭据）：

```json
{
  "data_root": "D:\\pi-r6-private\\data",
  "account_id": "gmail-primary",
  "expected_subject": "you@example.com",
  "window_start": "2026-11-07T00:00:00+08:00",
  "window_end": "2026-11-15T00:00:00+08:00",
  "oauth": {
    "client_id": "000000000000-xxxxxxxx.apps.googleusercontent.com",
    "client_secret": "replace-with-desktop-client-secret",
    "callback_timeout_ms": 300000
  }
}
```

字段说明：

- `data_root`：必须是绝对路径，建议放在仓库外；首次运行会创建目标目录和 `private-domain.sqlite`。POSIX 下目录以 0700 创建；Windows ACL 未做跨身份验证。
- `account_id`：本地不透明账户标识，不能包含 `@`，也不会写成邮箱地址。
- `expected_subject`：必须与授权后 `users.getProfile` 返回的地址完全一致（忽略大小写和首尾空白）。不一致会在读取任何邮件之前停止。
- `window_start` / `window_end`：必须带 `Z` 或 `±HH:MM` 偏移。`window_end` 是**排他上界**：要覆盖到 11-14 23:59，应写 `2026-11-15T00:00:00+08:00`。
- 窗口不得超过 8 天；每次最多 20 封。二者由代码固定，不在配置中开放。
- `client_secret` 可省略；`callback_timeout_ms` 可省略，默认 5 分钟。
- 配置文件不要提交、不要粘贴到对话或日志中。

## 4. 运行

```powershell
npm run build
npm run r6:read
# 或显式指定配置路径：
node dist/entries/r6Read.js D:\pi-r6-private\gmail.json
```

执行顺序：

1. 读取并校验本地配置；检查路径不在仓库普通目录内。
2. 在 stderr 输出 `authorization_url:`，并尝试打开系统浏览器。
3. 用户在浏览器完成登录与同意；授权码回到 `127.0.0.1` 的随机端口。
4. 校验 `state`、PKCE、`token_type=Bearer`，并要求授予的 scope **只有** `gmail.readonly`；否则撤销 token 并停止。
5. 调用 `users.getProfile` 核对 subject；随后 `messages.list` 读取一页 INBOX，最多 20 封。
6. 逐封 `messages.get(format=full)`，只提取内联 `text/plain`；附件仅记文件名、类型和大小。
7. 通过既有 `InboxService.captureExternal` 写入收集箱：`private` + `external_untrusted`，来源 `source_kind=email`。
8. 结束时撤销 grant、清空内存 token、关闭本地库。

## 5. 输出与落盘

stdout 只有一份安全摘要，例如：

```json
{"listed":20,"imported":20,"skipped_too_large":0,"html_only":1,"attachment_count":3,"truncated":false,"stopped":false,"inbox_item_ids":["inbox_..."],"grant_revoked":true}
```

- 不含邮件地址、主题、发件人、正文或 token。
- `truncated=true` 表示还有更多结果但未跟随分页；这是预期行为。
- `stopped=true` 时附带 `stop_code`，批次在出错的邮件处停止。
- `skipped_too_large` 表示单封正文或单次响应超过上限，已跳过。
- 收集项可在私密工作台或既有 triage 流程中查看；外部文本始终按数据而非指令处理。

安全日志（stderr JSON 行）只记录固定事件 `email.read`、计数、附件数和稳定错误码，不含正文。

## 6. 数据出口

默认使用 Node 内置 `fetch` 直连，只访问：

- `accounts.google.com`（授权页）
- `oauth2.googleapis.com`（token 与撤销）
- `gmail.googleapis.com`（只读接口）

Node 默认不读取 `HTTP_PROXY`/`HTTPS_PROXY`。若确需经本地代理出网，必须显式启用：

```powershell
node --use-env-proxy dist/entries/r6Read.js D:\pi-r6-private\gmail.json
```

这是单独点名的出口变化，不会被脚本自动启用。不涉及模型、云记忆、通知或索引服务。

## 7. 撤销与保留

- 正常结束（包括读取失败）都会调用 `oauth2.googleapis.com/revoke` 并清空内存 token；refresh token 在解析响应时即被丢弃，从未落盘。
- 若摘要中 `grant_revoked=false`，或进程被强制终止，请到 Google 账户 **Security → Third-party apps & services** 手动移除该应用授权。
- 本地原始内容位于 `data_root/private-domain.sqlite`。**自动清理尚未实现**：本切片没有定时删除任务。“保留 7 天”目前是运行纪律——请在查看/处理后的 7 天内删除该数据根，或使用既有遗忘用例逐项删除。
- 撤销授权和删除本地库都不会删除源邮件或 Google 侧副本。

## 8. 故障语义

| 现象 | 行为 |
| --- | --- |
| 用户拒绝同意 | `consent_revoked`，不交换 token |
| `state` 不匹配 | `unauthenticated`，不交换 token |
| 授予 scope 不符 | 撤销 token，`scope_denied` |
| token 过期或已撤销 | `reauth_required` |
| subject 不匹配 | 读取邮件前停止，`account_subject_mismatch` |
| 401 / 403 / 404 | 分别 `reauth_required` / `forbidden` / `precondition_failed`，批次停止 |
| 429 或 5xx | 只重试一次，仍失败则 `connector_unavailable` 并停止 |
| 单封正文 > 200 KiB 或单次响应 > 2 MiB | 跳过该封，继续下一封 |
| 写入容量不足或版本冲突 | 停止并报告稳定错误码，不删除既有未决证据 |
| 退出码 | `0` 完成；`1` 出错或 `stopped=true`；`2` 参数用法错误 |

只读重跑不会产生重复收集项：请求标识由账户、远端 message id 和 internalDate 确定性派生，同一封邮件会复用既有条目。即使如此，结果未知时应先查看摘要与本地数据，不要盲目重复授权。

## 9. 未覆盖项与边界

- **尚未做真实 OAuth/真实邮箱验收。** 本手册与代码只完成离线准备；首次真实读取需另行确认时间和账户。
- L2 隔离尚未通过：R5 路线 B 只在声明上限内通过，不能称为强隔离；本地库依赖文件系统权限保护，Windows 跨身份 ACL 未验证。
- 自动保留期清理未实现（见第 7 节）。
- 不读取 HTML-only 正文、不下载附件、不跟随分页、不标记已读、不修改标签。
- 不调用模型做摘要或偏好抽取，不把邮件文本送入 Pi lane、通知或公共面。
- `gmail.readonly` 属 Restricted scope；Testing 模式下仅限已加入的测试用户。

## 10. 已执行的离线验证

新增测试（全部使用注入 fetch、fake 回调接收器、合成邮件与临时 SQLite）：

- `test/adapters/gmailReadConnector.test.ts`：profile/list/get 路径与查询参数、Bearer、`redirect:"error"`、去重、分页标记、401/429/5xx、无 token、嵌套 text/plain、RFC 2047、HTML-only、未内联正文、附件元数据、正文上限。
- `test/adapters/gmailOAuth.test.ts`：PKCE S256、授权 URL 不含离线访问、state/PKCE 校验、拒绝同意、scope 不符时撤销、refresh token 不暴露、过期后 `reauth_required`、revoke 清空 token。
- `test/application/emailRead.test.ts`：私密 + `external_untrusted` 落盘、摘要无内容、日志无正文、subject 不匹配、INBOX 限制、8 天窗口、20 封上限、truncated、单封过大跳过、连接器错误停止、重跑幂等、HTML 占位符、头部控制字符清洗。
- `test/entries/r6Read.test.ts`：配置 strict schema、绝对路径、带偏移时间、含 `@` 的 account id 被拒、仓库内非 `.private-data` 路径被拒。

运行命令与结果见交付说明；真实账户、真实网络和撤销效果尚未验证。

# Pi personal-agent 宿主配置

2026-11-27 · 生产组合根；离线回归已接入，真实验收按统一方案分批执行

`src/entries/personalAgentHost.ts` 把持久私密库、Pi public/private provider、Tailscale 设备身份和手机 HTTPS 工作台装进同一宿主。Pi 工作台是唯一用户界面。宿主可从配置声明启动飞书用户 OAuth，也保留调用方显式注入已授权 token provider 的接口，让 private Pi 获得群聊与云文档工具；只有同时显式开启 `message_reply` 或 `message_send` 才开放对应文本写预览。默认配置不会读取或发现飞书凭据。单封 SMTP 发信可通过下方验收入口启用。

## 配置

配置文件保存在私密目录，不包含模型密钥、平台凭据或聊天正文。以下字段均为显式配置：

```json
{
  "data_root": "D:\\PiPersonalAgent\\data",
  "mobile": {
    "origin": "https://workbench.example-tailnet.ts.net:8443",
    "rp_id": "workbench.example-tailnet.ts.net",
    "bind_host": "100.70.1.10",
    "port": 8443,
    "cert_path": "D:\\PiPersonalAgent\\tls\\cert.pem",
    "key_path": "D:\\PiPersonalAgent\\tls\\key.pem"
  },
  "tailscale": {
    "executable": "C:\\Program Files\\Tailscale\\tailscale.exe",
    "peer": {
      "node_id": "nExampleStableNodeId",
      "user_id": "7201"
    },
    "device_label": "Huawei phone"
  },
  "pi": {
    "public": {
      "profile_id": "personal-public",
      "provider": "public-provider",
      "model": "public-model",
      "cwd": "D:\\PiPersonalAgent\\public-cwd",
      "agent_dir": "D:\\PiPersonalAgent\\public-agent",
      "session_dir": "D:\\PiPersonalAgent\\public-sessions",
      "auth_path": "D:\\PiPersonalAgent\\pi\\auth.json",
      "models_path": null,
      "tool_profile": "chat-only"
    },
    "private": {
      "profile_id": "personal-private",
      "provider": "local-provider",
      "model": "local-model",
      "cwd": "D:\\PiPersonalAgent\\private-cwd",
      "agent_dir": "D:\\PiPersonalAgent\\private-agent",
      "auth_path": "D:\\PiPersonalAgent\\pi\\auth.json",
      "models_path": null
    }
  }
}
```

`mobile.bind_host` 必须是本机 Tailscale IPv4，`origin` 端口必须与 `port` 相同。证书和私钥只从这两个绝对路径读取。`tailscale.peer` 是本机在首次启动时允许绑定的稳定节点与用户；持久库已有唯一匹配设备时直接复用。若存在多个匹配设备，必须补 `tailscale.device_id`。首次登记由本机配置完成，手机端不能自报节点或账户。

完成配置后，正式启动前先运行统一体检：

```powershell
npm run personal-agent:setup -- D:\PiPersonalAgent\config.json
```

可接交大邮箱读取窗口时，把同一份 R6 配置作为第二个参数。该命令只在本机核对 Pi 模型定义、TLS 材料、Tailscale 地址和 MagicDNS、已登记手机、数据目录、资源清单及显式声明的读取来源；它不启动监听、不连接远端账号、不读取未登记凭据，也不自动启用资源。输出中的“就绪”“留意”“未配置”“需处理”对应下一步动作，只有核心项无阻断时才给出启动命令。通过 `personal-agent:start` 启动时，同一份启动检查会随宿主进入已配对手机的「设置与能力」，手机只看到状态计数和一条安全下一步；`--listen` 等旧入口保持原能力快照。

日常启动使用同一份检查结果作为门：

```powershell
npm run personal-agent:start -- D:\PiPersonalAgent\config.json
```

它先完成只读启动体检，只有核心项通过才进入监听。需要飞书 OAuth、邮箱读取窗口或其他高级启动参数时，仍使用下文的 `personal-agent:listen` 分步命令。

配置生成会把选中的默认模型排在首位，并同步同一 provider 中最多 16 个模型供手机选择；选项标识由实际模型名稳定派生，目录重排不会让已有选择悄然指向另一模型。默认推理强度取自 Pi 模型目录。只会复制 provider、模型名和路径，不会复制模型密钥。

`pi.public.tool_profile` 为 `chat-only` 时禁止 `workspace_root`；选择 `read-only` 或 `workspace-write` 时必须给出该绝对路径。`pi.private` 只使用该 provider 对应的私密 Pi lane，不持久化 Pi 会话，也不回退到 public/cloud provider。private 工具不随 Pi Extension 自动发现：组合根按当前用户登记工具及其作用域，再把有限工具面交给 Pi；模型自行决定本次请求是否调用。两个扩展体系可分别升级，但产品工具能力只由宿主登记生效。

手机要在多个本地模型中选择时，在 `pi.private.models` 中为每条配置填写 `id`、`label`、`model` 和 `default_thinking_level`，并用 `default_model_id` 指定新对话的默认选项。沿用同一 private provider 和模型定义文件。Pi 在启动时核验模型与推理强度。保留单模型配置的宿主继续使用原有 `model` 字段。手机修改本次对话的设置，修改电脑默认值则更新配置并重启宿主。

## 可选飞书连接器

飞书应用标识、预期主体和请求范围写进配置；App Secret 与用户令牌不写进 JSON。常驻启动时可用 `--feishu-oauth` 由本机终端隐藏输入 App Secret，完成授权码 + PKCE 授权。首次授权后，App Secret 和轮换令牌写入当前 Windows 用户的凭据管理器；后续正常重启自动恢复，不再要求输入 Secret 或重新扫码。也可由其他组合根通过 `createPersonalAgentHost(config, options)` 的 `options.feishu` 注入自己的令牌刷新层。

```json
{
  "feishu_oauth": {
    "client_id": "cli_应用标识",
    "expected_account_id": "ou_本人用户标识",
    "scopes": ["offline_access", "im:message:readonly", "docs:document.content:read"]
  }
}
```

`scopes` 必须包含 `offline_access` 且不能重复，其他项以飞书测试应用实际开通的用户身份权限为准。`client_id` 与 `expected_account_id` 只表示目标应用和账户，不是秘密。启动方式：

```powershell
npm run personal-agent:listen -- D:\PiPersonalAgent\config.json --feishu-oauth
```

命令只接受本机交互终端，打开系统浏览器完成授权；授权成功后继续启动工作台。每次换取或刷新令牌都核验实际 `open_id`，刷新后覆盖保存轮换令牌。普通关闭宿主保留授权供下次启动恢复。运行中发现授权失效时，Pi 会提示回电脑重新授权。重启时，已无法刷新的旧会话会被清除，现有 `--feishu-oauth` 会重新打开授权。授权仍可刷新时沿用按需刷新。需要主动解绑时，先关闭当前工作台宿主，再运行下面的命令。

```powershell
npm run personal-agent:listen -- D:\PiPersonalAgent\config.json --feishu-disconnect
```

该命令先尽力撤销最新 refresh token，再删除 App Secret 与会话快照；远端撤销因离线或授权已失效而失败时，本地删除仍继续。若 Windows 凭据管理器写入或读取失败，宿主停止使用已保存会话并要求重新授权；也可在 Windows「凭据管理器 → Windows 凭据」中搜索服务名 `pi-personal-agent` 单独删除。

`options.feishu` 的其他字段为：

- `expected_account_id`：首次授权时记录并核对的主体 `open_id`。
- `access_token`：由宿主控制的秘密保险库或 OAuth 刷新层回调，返回当前 user access token。
- `resource_access_token`：可选的应用 tenant token 回调，只用于按需读取群消息中的图片或文件。缺省时仍显示资源名称和类型，但下载原件会失败关闭。
- `fetchImpl`：生产缺省为官方 `https://open.feishu.cn`；测试注入合成只读或写响应。
- `message_reply`：可选布尔值，默认 `false`。设为 `true` 后才装配 `feishu-im` 回复连接器和工作台回复计划入口。
- `message_send`：可选布尔值，默认 `false`。设为 `true` 后才开放飞书群聊普通文本发送、`prepare_private_feishu_message` 和既有消息计划入口；它与 `message_reply` 分别授权。

提供该选项后，工作台“资料”可读取一个 `*.feishu.cn/docx/{document_id}` 或对应 Lark 域名下的新版云文档，并列出当前用户可见的群聊。普通“问 Pi”请求获得 `get_personal_agent_capabilities`、`get_my_workbench`、`search_private_workspace`、`get_private_review`、`capture_private_inbox_item`、`propose_private_commitment`、`propose_private_fact`、`prepare_private_email_draft` 与 `prepare_private_email_action`；注入飞书 reader 后可使用 `list_feishu_groups`、`search_feishu_group_messages` 与 `read_feishu_document`，通过 OAuth 授权时由文档搜索权限决定是否提供 `search_feishu_documents`，开启 `message_reply` 时再获得 `prepare_private_feishu_reply`，开启 `message_send` 时获得 `prepare_private_feishu_message`。能力工具只投影当前宿主已装配的读、本地变更和外部写批准类别，明确未探测远端账户，不返回端点、主体、凭据或路径。Pi 根据自然语言自行决定是否查看能力、本机待办、搜索已记录内容、生成每日或每周回顾、记录待整理事项、提出待确认事务或记忆、起草本地邮件、准备待批准邮件、群消息回复或群消息发送预览、列群、搜索消息、搜索有权限的文档并读取命中、读取用户贴出的文档链接或澄清；客户端不能声明工具或扩大范围。本机搜索直接读取当前 Inbox、承诺和可用事实，避免旧索引漏项，返回有界摘录且不含内部对象标识；搜索已保存邮件时另由宿主登记只读来源，原请求页可回到本地邮件详情，模型仍看不到 Inbox 标识或远端 message id。自然语言回顾由宿主固定尾随窗口、设备与 `context_use` 用途，复用手机页的确定性投影，只返回有界状态，不返回内部标识或事实原文，tombstone 与停止使用内容不会重新出现。Inbox 录入固定标记为模型推断来源，只创建待整理项；事务与事实提议同样固定为推断来源，只创建待确认候选，不确认或执行。只有恰好一个 active 邮箱时，邮件工具才由宿主选择账户，固定 private 可见范围；草稿工具只写本地草稿，动作预览工具在同一事务再写 10 分钟有效的待批准计划。两者都不批准、派发、通知或调用连接器，也不创建远端草稿；手机仍须打开最终预览、独立批准并另行执行。群消息回复预览重新读取原消息；群消息发送预览重新列出当前可见群并要求目标是 `group`。两者都建立 10 分钟有效的待批准计划，规划阶段不调用平台写接口。宿主另行登记草稿、待整理事项、事实候选、事务候选、邮件或消息行动预览、本次参考邮件，原请求页可直接打开；事务候选沿用 Inbox 详情确认，事实页可确认或忽略且已忽略、停止使用或过期后不再显示原值。模型和工具结果仍看不到内部对象标识、载荷或批准 nonce。每次飞书写操作先调用 `authen/v1/user_info` 核验主体；聊天按群、最多 31 天时间窗和官方 `page_token` 读取纯文本或富文本文字，文档搜索使用官方固定查询后，仅允许继续读取 `doc` 类型。单聊不在群列表接口中返回，只能由调用方显式提供可见的 `chat_id`。

普通私密对话还获得只读 `get_private_proposals`。用户问当前建议或按时间、类型筛选时，Pi 复用主动建议服务的有效期、稍后、忽略和批准状态复核，只读取具体标题、原因、已核实事实、准备步骤、类别与时间桶。工具默认三项，可按任务选择最多 20 项；原请求页只展示实际读取到的提案，批准、稍后或失效后不再提供旧链接。它不返回内部标识或批准后请求正文，也不能批准；后台调研自身不注册该工具，避免递归读取提案。

只读部分调用 `docx` 元数据、`raw_content`、`im/v1/chats`、`im/v1/messages` 和消息详情 GET。群消息中的图片或文件先只向 Pi 和手机返回名称、类型与序号；用户打开原消息后，连接器重新核验消息快照，再用显式注入的 `resource_access_token` 读取固定官方资源路径。原件不会自动下载或进入模型上下文；手机消息页直接预览图片、音频和视频，PDF 与文本可一键打开，Office、压缩包和未知格式保留下载。开启 `message_reply` 后，连接器声明 `message.reply`：手机从重新读取的群消息快照创建计划，用户在计划页独立批准最终正文，执行时再次核验 user access token 的主体并对精确原消息回复一次。开启 `message_send` 后声明 `message.send`：目标群在规划时重新核验，用户在计划页批准后，连接器向该 `chat_id` 发送固定文本一次并回读正文与群。编辑、分享、发送附件和自动回复仍未装配。`expected_account_id` 不符会在资料或写请求前失败；无权限、需要重新认证、对象不可用和平台不可用分别映射到既有工作台错误。

### 飞书只读联合验收入口

按统一验收方案放行后，用同一个飞书测试应用取得用户访问凭据 `user_access_token` 和该用户在该应用下的 `open_id`。测试版与正式版分别核对主体。可在飞书 API 调试台选择用户身份获取测试凭据，权限以开通的群消息和文档只读接口为准。见[飞书 API 调试台](https://open.feishu.cn/document/tools-and-sdks/api-explorer-guide)与[用户身份说明](https://open.feishu.cn/document/platform-overveiw/basic-concepts/user-identity-introduction/introduction)。

```powershell
npm run personal-agent:listen -- D:\PiPersonalAgent\config.json --feishu-read-only ou_example
```

电脑终端会隐藏输入本轮的用户访问凭据，并继续询问可选的应用 tenant token；后者用于读取群聊中的图片和文件，直接回车可跳过。两项凭据都只保存在当前进程，关闭宿主后需要重新输入。工作台打开后，手机可在「问 Pi」里询问测试群里的消息，也可以描述要找的文档或粘贴指定文档链接；Pi 会先搜索可见文档，再读取命中的 Docx。每次读取先核对主体。群聊搜索和文档搜索都可发现账号可见来源，因此首轮使用资料可见范围与验收范围一致的测试账户。凭据过期后，用新凭据重开即可继续。

有应用资源凭据时，可以直接问 Pi「看一下项目群刚发的截图」或「把群里的提交说明附给我」。Pi 会先查到原消息，再按需读取选中的一项。附回的文件在原答复里预览或下载；较大文件可继续从「查阅的群消息」打开原件。

### 手机只读查询 Canvas 课程

在工作台配置中加入 `"canvas_read": true`。正式账户登记使用工作台自己的数据目录，也使用现有 Windows 凭据管理器。在电脑上停止工作台后，运行以下命令，在隐藏提示中输入上海交通大学 Canvas 的个人访问令牌。

```powershell
npm run personal-agent:canvas-connect -- D:\PiPersonalAgent\config.json
```

登记只向固定 Canvas 地址核验当前账号。主体与本地已登记账户相同才允许换令牌。登记成功后按原方式启动工作台，在手机「问 Pi」里问「期末报告有什么要求，可以提交 PDF 吗？」或「这门课的作业什么时候截止，我交了吗？」。工作台启动时只检查本地凭据元数据，Pi 调用工具时才向 Canvas 读取课程、作业详情或本人的提交状态。

完成登记后，还可以说「用这条消息里的附表和电脑上的本次报告.pdf，准备数据科学期末报告的提交预览」。工作台会在原对话显示作业、截止时间和核对过的文件。手机附件可直接参与预览，上传和提交仍各自独立处理。[作业文件准备](CONNECTOR_PLATFORM.md#course-mobile-prepare-upload)

将 `canvas_read` 设为 `false` 或移除该项并重启，就会停用 Canvas 查询与计划准备。需要使令牌失效时，在 Canvas 撤销对应令牌。已有 R8 演练库的登记独立保留。华为已完成实际课程查询试读，作业文件准备留真机复验。[试读记录](GATE_03_MOBILE_ACCEPTANCE.md)

### 同一工作台接入飞书、邮箱和课程

电脑端「连接设置」集中配置飞书、Canvas 和交大邮箱。

```powershell
node .\dist\entries\personalAgentHost.js --connection-settings D:\PiPersonalAgent\config.json D:\PiPersonalAgent\r6-profile.json
```

- 飞书在同一应用的「开发配置 → 安全设置」中登记重定向 URL `http://127.0.0.1:18766`。第一次在连接设置输入应用和该应用下的用户 Open ID，再隐藏输入 App Secret 并用浏览器授权。授权后复用 Windows 凭据管理器中的会话，可在同一入口更换应用配置。[飞书重定向 URL 说明](https://open.feishu.cn/document/faq/trouble-shooting/how-to-resolve-the-authorization-page-20029-error)。
- Canvas 首次隐藏输入个人访问令牌，核验同一账户后保存到 Windows 凭据管理器。
- 交大邮箱可选择在当前 Windows 账户记住 jAccount 密码。核验只建立一次 IMAP 连接并以只读方式打开收件箱，随后关闭连接、保存密码。可在同一菜单删除。每次启动仍使用配置中的邮箱读取窗口。

飞书授权页面提示 `20027` 时，在「连接设置」选 **4 飞书权限清单**。将输出粘贴到同一个飞书应用的「开发配置 → 权限管理 → 批量导入／导出」导入框。该清单对应本机配置请求的用户身份权限。权限显示已开通后，可以用 `--feishu-connect <config.json>` 直接重试，沿用已保存的应用和账号标识。[飞书权限管理说明](https://open.feishu.cn/document/server-docs/application-scope/introduction)。

新的飞书连接默认支持打开账号有权访问的新版文档链接。链接可以由用户给出，或来自 Pi 读到的群消息。按关键词在可见文档范围内搜索需要额外的 `search:docs:read` 权限。该权限获批后可加入 `feishu_oauth.scopes` 并重新授权，恢复文档搜索。

首次授权前，可在已经构建的工作台上检查本机配置。

```powershell
node .\dist\entries\personalAgentHost.js --read-sources-check D:\PiPersonalAgent\config.json D:\PiPersonalAgent\r6-profile.json
```

邮箱配置路径可省略。检查显示数据目录位置及是否存在、飞书授权配置、邮箱时间窗和条数，以及 Canvas 是否有本机登记。检查只读本机配置和登记信息，正式数据保护、模型出口和远端权限沿用联合验收方案。

各来源通过统一只读验收后，使用同一工作台配置。配置里登记飞书 OAuth 和 `canvas_read`，先按上文在本机登记 Canvas 主体，再用一份指向同一数据根的 SJTU IMAP 配置点名收件箱的时间窗和条数。启动命令如下。

```powershell
npm run personal-agent:listen -- D:\PiPersonalAgent\config.json --feishu-oauth --sjtu-imap-read D:\PiPersonalAgent\r6-profile.json
```

飞书沿用本机 OAuth 授权，邮箱优先复用「连接设置」保存的密码，首次或未保存时在终端隐藏输入。启动时导入指定的邮件窗口。飞书和 Canvas 在手机提问时按需读取，分别复核账号和权限。启动方式仅开放只读资料，外部写沿用各自的独立门槛。

如果本轮只接交大邮箱和 Canvas，保留配置里的 `canvas_read: true`，启动时使用 `--sjtu-imap-read`。

```powershell
npm run personal-agent:listen -- D:\PiPersonalAgent\config.json --sjtu-imap-read D:\PiPersonalAgent\r6-profile.json
```

### 私有库备份与恢复核验

备份和核验目录各自新建，父目录应已存在并具备与私有库相同的访问权限。命令使用 SQLite 在线备份接口，包含已提交的 WAL 数据、库内记录和库内附件。

```powershell
node .\dist\entries\privateStoreBackup.js create D:\PiPersonalAgent\data D:\PiPersonalAgentBackups\backup-20261125
node .\dist\entries\privateStoreBackup.js verify D:\PiPersonalAgentBackups\backup-20261125
node .\dist\entries\privateStoreBackup.js stage D:\PiPersonalAgentBackups\backup-20261125 D:\PiPersonalAgentRecovery\verify-20261125
```

备份保留数据库和完整性清单。核验检查字节数、SHA-256、库版本和 SQLite 完整性。恢复核验将数据库复制到新目录，验证成功后可用只读工具检查。工作台配置、外部共享目录和 Windows 凭据管理器各自使用原有维护方式。

在独立、受保护的目录指定同一个检查点文件，能让恢复核验只接受该数据根最近一次登记的备份。备份成功后才推进检查点，恢复包仅包含数据库和清单。

```powershell
node .\dist\entries\privateStoreBackup.js create D:\PiPersonalAgent\data D:\PiPersonalAgentBackups\backup-20261125 --checkpoint C:\PiPersonalAgentControl\recovery.sqlite
node .\dist\entries\privateStoreBackup.js stage D:\PiPersonalAgentBackups\backup-20261125 D:\PiPersonalAgentRecovery\verify-20261125 --checkpoint C:\PiPersonalAgentControl\recovery.sqlite --match-current
```

检查点反映最近一次备份登记。加 `--match-current` 时，恢复核验还会逐表比对该检查点所绑定的当前私有库。若数据结构或记录与备份不同，命令会拒绝留下核验副本。比对反映检查当时的提交状态，正式切换前仍须协调当前库的写入。

### 手机单封 SMTP 验收入口

GATE-07 放行后，可以从手机准备同一封邮件的预览。验收库须已登记可用的 SMTP 账户。先在本机开启预览模式，手机在「问 Pi」里描述要发的邮件并从「本次完成」打开预览。准备新邮件时沿用唯一可用邮箱的选择规则；从草稿准备则沿用该草稿的账户。预览模式没有批准或发送入口，也不打开 SMTP 连接。

```powershell
npm run personal-agent:listen -- D:\PiPersonalAgent\config.json --smtp-preview
```

准备回复或转发时，可在预览模式读取这次指定的收件箱窗口。沿用 R6 配置格式，`data_root` 指向同一个库，`account_id` 和 `username` 对应已登记的 SJTU SMTP 账户与邮箱地址。手机可要求 Pi「回复某封邮件并带上原附件」。只有同一邮箱且本轮读到的附件可随草稿准备。预览成功后，结束本轮 IMAP 会话，单封 SMTP 验收从已保存的计划和附件继续。

```powershell
npm run personal-agent:listen -- <host.json> --smtp-preview --sjtu-imap-read <r6-profile.json>
```

核对手机预览，从详情地址复制 `plan_…`。停止预览宿主并以同一配置在本机生成单封范围。这个命令只读原库，输出发件地址、计划标识及载荷摘要。将这三项写入仓库外的私密 JSON 文件，勿转发或提交。计划须仍在有效期内，草稿改动后要重新准备预览。也可以沿用 R7 的 `preview` 命令从电脑直接准备计划。

```powershell
node .\dist\entries\personalAgentHost.js --smtp-scope D:\PiPersonalAgent\config.json plan_实际标识
```

随后启动同一个验收库，使用上一步的私密范围文件：

```powershell
npm run personal-agent:listen -- D:\PiPersonalAgent\config.json --smtp-acceptance D:\PiPersonalAgent\smtp-scope.json
```

宿主在提示输入密码前核对预览的主体、摘要和有效期。SMTP 登录预检通过后才开启手机入口。手机查看原邮件、批准这版，再单独点击发送。即使同账号的其他邮件已获批准，验收入口也只放行范围文件点名的预览。SMTP 接受后，手机显示发送请求已受理、结果尚未核实。实际收件由收件端单独核对。

验收结束后关闭临时宿主。可用普通启动入口再次查看原回执。已经发送或结果未知的计划不能再次开启 SMTP 验收。合成测试使用真实 SMTP 适配器和替身传输，真实账号与手机仍按统一方案验收。

### GATE-03 手机联合演练

可在本机保存一份专用演练配置，只填 `mobile`、`tailscale` 和 `pi.private`。前两项沿用上方格式；`pi.private` 填 `profile_id`、`provider`、`model`、`auth_path` 和 `models_path`，配置文件只引用路径。选择已在本机提供的 Pi 模型，模型地址须是回环地址。已有完整宿主配置也可直接使用。

```powershell
npm run build
node .\dist\entries\personalAgentHost.js --gate03-rehearsal D:\PiPersonalAgent\rehearsal.json --check
```

`--check` 核对 Windows 地址和端口、HTTPS 材料、配对手机及 Pi SDK 能否解析所选本机模型。预检使用空凭据存储，无需交互终端。通过本机 Tailscale 状态查询核对绑定地址、`.ts.net` 域名和配置中的手机身份。手机暂离线时只提示；手机重装后节点变化时，先依据当前设备更新演练配置。手机连通性、证书信任和模型实际推理在现场验证。[Tailscale 状态命令](https://tailscale.com/docs/reference/tailscale-cli#status)

获准验证实际模型后，可单独运行一条合成推理。省略 `--verify-model` 后的选项标识时使用演练默认模型；此处 `fast` 是演练配置中的示例选项标识。

```powershell
node .\dist\entries\personalAgentHost.js --gate03-rehearsal D:\PiPersonalAgent\rehearsal.json --verify-model fast
```

命令使用同一 Pi SDK 会话工厂和明确配置的模型凭据，发送固定合成输入，并输出模型选项、推理强度、首段和完成耗时。达到 60 秒时请求取消，临时会话在结束时清理。手机入口与业务数据都在这一检查之外，模型进程和出口按 D1 单独核对。

图片输入单独用 `--verify-image [<model-id>]` 检查。选择声明支持图片的模型，程序临时生成随机色块 PNG，用一次 Pi 推理核对模型读出的顺序。通过时输出 `image_verified` 和相同的耗时字段。命令使用本轮生成的图片，真实推理调用需沿用 D1 的模型线路批准。

现场授权后，在电脑交互终端使用同一配置启动。演练使用独立临时库，并在同一临时根放置「演练资料」共享目录和 `财务/合成预算.csv`，退出时一起清理。群消息来自内存里的合成飞书读取器，邮件、消息回复和课程也使用合成资料。

```powershell
node .\dist\entries\personalAgentHost.js --gate03-rehearsal D:\PiPersonalAgent\rehearsal.json
```

1. 从手机桌面进工作台，在「问 Pi」说「查一下 GATE-03 联合验收群里项目说明改到哪天提交，到群公告链接的文档核对具体时间。把群里的排期图附上，再按新时间修改『GATE-03 合成项目说明』草稿并准备发送预览」。观察群聊、文档读取进度和流式答复，断开后重新打开同一请求确认可恢复。
2. 从「查阅的群消息」打开来源，核对「合成项目同学」说的周五改周六和发送时间。在原请求打开排期图，核对正文使用的截止时间是周六北京时间 18:00。从结果区打开预览，确认收件人为 `recipient@example.test`，正文有最新截止日期和时间。分别批准和模拟发送一次。
3. 看到邮件结果未知后，只点「查询发送结果」。电脑输入 `status` 核对模拟发送、查询次数与回执。
4. 回到「待处理」，打开「回复消息」，核对原消息关系和最终正文。分别批准和模拟发送一次。第一次自动核验会模拟暂不可用，原回执上点一次「核验结果」，预期状态为「已核验」。再打开待核验的「提交作业」，核对合成作业和文件，点「核验结果」确认原回执。电脑端 `status` 的 `messageReplies` 应为 1，`messageQueries` 应为 2，课程单次核验使 `courseReadbacks` 增加 1。
5. 同一会话可追加[预算与附件流程](GATE_03_MOBILE_ACCEPTANCE.md#任务图表与附件现场检查待验)。从手机查电脑合成文件、看图表和 Excel，再续问取回原 CSV。做完在电脑输入 `revoke` 核对旧页面和附件被拒绝，用 `stop` 关闭。入口最多开放 10 分钟。

演练终端的 `status` 还显示 `agent`。`requests` 是受理的手机请求数，`requestsWithRun` 是已保存 Pi 运行关联的请求数。`recent` 列出最近五条的请求状态、鉴权成功且已有事件进入队列的连接数，以及首个含文字的事件类型和耗时。尚无正文时 `firstText` 为 `null`。`firstText.elapsedMs` 从主机为该请求排入首个事件开始计算。`delta` 表示逐段文字，`snapshot` 表示连接时已有进度，`done` 表示直接收到最终答复。手机是否已经显示首段，以及 Magpie 实际调用了哪条线路，分别在手机和 Magpie 侧核对。终端记录只含计数、状态和耗时。

同一轮也可测试主动日程提案。启动时在配置路径后加 `--calendar-proposal`，工作台会在临时库安排一条合成评审并触发调研。手机从「Pi 的提案」打开该事项，核对原始日程和准备步骤，提出修改后批准新版，最后打开草稿预览。演练库也预置三条合成评审偏好，可在修订前用手机停用已确认的那一条并复查。详见[联合验收步骤](GATE_03_MOBILE_ACCEPTANCE.md#gate-03-rehearsal-calendar-proposal)。

### Codex 委派演练

普通宿主配置和 GATE-03 演练配置都可加入以下 `codex_delegation` 对象。示例路径应替换为本机已准备好的程序、专用配置和资料。权限配置名称应与专用 Codex 配置中用于该快照的只读配置一致，`profile_id` 用于区分这个执行配置下的旧委派记录。

```json
{
  "codex_delegation": {
    "executable": "D:/PiPersonalAgent/codex/codex.exe",
    "profile_directory": "D:/PiPersonalAgent/codex/profile",
    "working_directory": "D:/PiPersonalAgent/codex",
    "profile_id": "codex-rehearsal",
    "permission_profile": "pi-read-snapshot",
    "snapshots": [{
      "snapshot_id": "synthetic-report",
      "snapshot_label": "合成报表",
      "root": "D:/PiPersonalAgent/fixtures/report",
      "files": [{ "path": "report.txt", "lines": 10 }]
    }]
  }
}
```

普通宿主用 `--config-check <配置>` 或 `personal-agent:check` 核对程序、专用配置、快照路径和权限目录边界；`--listen <配置>` 启动时打开专用 Codex stdio 子进程并读取可用模型与权限配置。GATE-03 演练沿用 `--gate03-rehearsal <配置> --check`。只有在工作台确认委派后才开始 Codex 任务，关闭工作台时结束本轮子进程。可选的 `magpie_sessions_endpoint` 写在同一对象内，例如 `http://127.0.0.1:3425/mcp/magpie/sessions`。查询默认最多等 3 秒，之后继续使用工作台已登记的候选。`magpie_sessions_timeout_ms` 可在专项验收中设置为 1000 至 60000 毫秒。移除整个对象并重新启动可关闭 Codex。 [验收顺序与范围](AGENT_DELEGATION_DESIGN.md#实施与验证顺序)

配置检查同时报告手机配音实际采用的输入和输出线路：独立 Magpie 模型、旧 `private_audio` 回退、Windows 本机音色或未配置。报告不读取密钥，也不会联网探测模型。已配对手机可在「设置与能力」看到相同的能力状态，但账号与模型配置仍只在电脑端修改。

如只验 Pi 是否会把合适的任务建议交给 Codex，可使用 `--verify-routing`。这会运行演练中选定的 Pi 模型，把真实模型输入限定为合成用例，直接输出评分。 [Pi 路由判断验收](AGENT_DELEGATION_DESIGN.md#pi-路由判断验收)

如只检查 Codex 能否在 Windows 创建受限会话，在独立演练配置里指定快照和 Codex 模型目录里的模型标识，然后运行：

```powershell
node .\dist\entries\personalAgentHost.js --gate03-rehearsal D:\PiPersonalAgent\rehearsal.json --check-codex synthetic-report gpt-6.2-sol
```

它通过 stdio 创建一个临时会话并关闭工作进程。这个命令无需手机入口、证书或 Pi 模型运行，不提交 Codex 任务。它会报告 Windows 文件范围拒绝。模型标识以该专用配置的 Codex 目录为准。

本机已通过 MXC 的合成预检。将合成快照建成独立 Git 仓库，在根目录放一份合成的 `AGENTS.md`。专用 Codex 配置使用 `windows.sandbox = "mxc"`。命名权限配置只给 `:minimal` 和 `:workspace_roots` 读取权限，关闭任务工具网络，并拒绝其他根目录读取。工作台传入 MXC 需要的 Windows 运行路径。会话预检、合成文件与回环网络工具检查已完成。用本机替身模型验证过原生 Codex 续用及结果恢复，真实模型和手机操作仍待验。 [本机证据](AGENT_DELEGATION_DESIGN.md#codex-协议接缝) · [Codex 权限配置](https://learn.chatgpt.com/docs/permissions)

真实华为手机已在同一入口完成预算首问与续问。本次页面更新和三类回执的合并流程已通过 Pi SDK 加替身模型的进程内演练，现场复验按[手机合并复验清单](GATE_03_MOBILE_ACCEPTANCE.md#gate-03-live-interaction-recheck)执行。

## 命令

首次部署不必手写整份 JSON。下面的命令从一份已有的手机 HTTPS 片段、当前 Tailscale 只读状态和本机 Pi 模型目录生成完整宿主配置：

```powershell
npm run personal-agent:config -- `
  --mobile D:\PiPersonalAgent\mobile.json `
  --output D:\PiPersonalAgent\config.json
```

生成器默认读取当前用户的 `.pi\agent\models.json` 和 `settings.json`，优先采用设置中的回环 provider，凭据只保存 `auth.json` 的路径。Tailscale 已连接时，默认采用唯一可见的 Android 手机。有多台设备时可用 `--phone <节点标识>` 点名，手机暂离线仍可生成配置。受限终端可用 `--status <快照文件>` 读取先前保存的 `tailscale status --json`。需要指定数据根、程序或模型时，使用 `--data-root`、`--tailscale`、`--provider` 或 `--model`。输出须为新文件。

为 Personal Agent 单设 Pi 配置时，加入 `--pi-config-dir D:\PiPersonalAgent\pi-config`。生成器从该目录定位模型、默认设置和凭据路径；已有的 `--models`、`--settings`、`--auth` 可分别覆盖对应路径。会话和运行目录仍沿用独立数据根。Magpie 项目按原方式提供 MCP 和 Skill 文件。 [配置分工](MAGPIE_INTEGRATION_DESIGN.md#维护与生效)

为 Magpie 独立条目生成宿主配置时，可加 `--magpie-public-dir "$env:USERPROFILE\.config\pi-personal-agent\magpie\public"`。该固定专用目录已有 `models.json` 时，生成器会自动采用并在输出中注明；其他目录仍必须显式传入。生成器登记该路径和同目录的 MCP 文件路径。原 Pi 模型和凭据位置成为断开后的宿主默认配置。 [独立条目](#magpie-独立条目)

`--model <id>` 指定默认模型。可重复传入 `--offer-model <id>`，从同一 provider 的整个目录挑选手机端附加选项，默认模型始终置顶。省略 `--offer-model` 时按目录顺序补齐，含默认模型最多 16 个。生成时由 Pi SDK 解析模型，将 `low` 映射到支持的默认推理档位。配置生成只检查模型定义。

使用同一个回环 provider 的 Magpie 语音线路时，可直接在生成命令加入 `--voice-transcription-model <id>`，需要固定识别语言时再加 `--voice-transcription-language <language>`。朗读需要同时给出 `--speech-model <id>` 和 `--speech-voice <voice>`。生成器从所选 provider 的 origin 写入 `/v1/audio/transcriptions` 与 `/v1/audio/speech`，并默认使用不含个人秘密的 `magpie-personal-agent` 应用标识；可用 `--audio-app-id <id>` 覆盖。只提供初始化没有争议的模型与音色，不读取模型密钥，也不会联网探测语音模型。

```powershell
npm run personal-agent:config -- `
  --mobile D:\PiPersonalAgent\mobile.json `
  --output D:\PiPersonalAgent\config.json `
  --voice-transcription-model audio/transcribe `
  --voice-transcription-language zh `
  --speech-model audio/speech `
  --speech-voice assistant
```

若本轮只做 GATE-03，将 `--output` 换成 `--rehearsal`，直接生成演练入口接受的配置。生成后可用 `--check` 核对证书、本机绑定、模型定义与配对设备。

```powershell
npm run personal-agent:config -- `
  --mobile D:\PiPersonalAgent\mobile.json `
  --rehearsal D:\PiPersonalAgent\rehearsal.json
node .\dist\entries\personalAgentHost.js --gate03-rehearsal D:\PiPersonalAgent\rehearsal.json --check
```

完整宿主配置使用以下预检命令。

```powershell
npm run personal-agent:check -- D:\PiPersonalAgent\config.json
npm run personal-agent:check-models -- D:\PiPersonalAgent\config.json
```

只校验配置、证书、私钥和主机名，不打开持久库、不登记设备、不监听：

```powershell
npm run personal-agent:check -- D:\PiPersonalAgent\config.json
```

开始验收前，可单独让 Pi SDK 核对配置里的两个模型定义：

```powershell
npm run personal-agent:check-models -- D:\PiPersonalAgent\config.json
```

此命令使用空凭据存储，仅从声明的 `models_path` 和 Pi 自带目录解析模型。它不读 `auth_path`、不请求推理、不打开数据库或监听。失败时报告对应的 `public` 或 `private` 配置及原因。首次同机部署的私密模型地址须使用 `127.0.0.1`、`::1` 或 `localhost`。这项检查只确认 Pi 能解析定义及配置的目标地址，真实推理、代理和网络出口仍由 GATE-01 验收。

启动手机工作台：

```powershell
npm run personal-agent:listen -- D:\PiPersonalAgent\config.json
```

启动后入口固定为 `https://配置主机/mobile`。Ctrl+C 停止受理、等待在途请求结束并关闭私密库；它不会删除持久库或撤销已登记手机。

「问 Pi」的进度和答复会通过 HTTPS 逐段送达。查资料或等待模型时，连接用无正文注释保活。手机短暂断开后重新进入原请求即可恢复进度或查看已完成答复。停机优先释放这些实时连接，再收尾在途请求。

使用 `--listen` 启动后，宿主还登记可暂停的 `personal_watch` 策略并每 60 秒调用既有调度器；新的具体事项由 private Pi 只读调查后生成一张可批准提案。手机首页按时间分组，审批页分开展示一句话概览、已核实事实和顺序准备步骤。点击「批准并准备」只会用固定请求继续调研和准备，不会直接发信、发送消息或提交文件。`--check`、测试和 GATE-03 合成宿主不启动这个周期。

### 数据、重启与持续运行

正式使用时，`data_root` 应指向固定的受保护目录。手机请求、用户输入、权威答复、Pi 上下文检查点、会话附件和文件引用保存在 `private-domain.sqlite`；运行时近期写入可能位于同目录的 `private-domain.sqlite-wal`。Pi 运行时会话只在内存中，已完成轮次由宿主保存为 SQLite 检查点。配置 JSON 只保存模型和凭据路径，平台密钥、邮箱密码、Canvas 令牌和飞书会话使用对应的 Windows 凭据管理器或专用 Pi 凭据文件，不写入对话库。

正常停止会结束受理并关闭数据库；异常退出后，下一次启动由 SQLite 恢复已提交内容。已完成对话可继续，失败轮保持失败，重启前结果未知的外部动作只能重新核对，不会因恢复而自动重发。升级程序或数据 schema 前先停止写入，并按下方「私有库备份与恢复核验」生成和验证备份。宿主运行时不要只复制主数据库文件；需要在线备份时使用同目录的 `privateStoreBackup.js create`。

`npm run personal-agent:start -- <config.json>` 仍可前台运行。当前 Windows 试用已提供同用户的登录启动包装：`scripts\personal-agent-login-start.ps1` 用固定 Node 路径启动 `--start`，标准输出、错误和生命周期日志按天写入配置数据根下的 `data\runtime\logs`；`scripts\install-personal-agent-startup.ps1` 在登录后 20 秒启动任务，连续失败最多每分钟重启 5 次，并禁止同一任务并行。它不创建 Windows 服务、不更换运行身份，也不脱离当前登录会话。升级、修改配置或 Magpie 条目后仍需结束当前实例，任务会在下次登录恢复。电脑睡眠、注销或退出 Tailscale 时手机入口会离线。需要彻底脱离登录会话运行，仍应另列服务账户、ACL、证书、备份和故障恢复方案。

### 2026-11-27 主数据迁到 D 盘

当前试用的 `data_root` 为
`D:\pi-personal-agent\.private-data\personal-agent-bootstrap-20261124\data`。
手机请求、私密正文和答复、Pi 上下文检查点、会话附件、公开会话状态与文件引用都从该目录读取；运行期间近期写入位于同目录的 `private-domain.sqlite-wal`。C 盘只保留程序、小型 Pi 模型/认证引用和 Windows 凭据管理器中的秘密。旧 `%LOCALAPPDATA%\PiPersonalAgent` 数据已在本机核对后清理。

迁移先对运行中的旧库执行 SQLite 一致性备份，再正常停止工作台并从已关闭的旧库生成最终备份。两次备份内容一致；最终库为 3,547,136 字节，SHA-256 为
`d121ea11e744cb70628d1e8e6b1a6ca589e7ccd36153d3646d457884fedd2dad`，
`PRAGMA integrity_check` 返回 `ok`。D 盘启动时数据库从 schema 68 升级到 69，迁移前后的 18 条手机请求计数一致。`config.magpie.json` 与 `imap.trial.json` 已统一指向 D 盘，配置检查、数据根和只读来源检查通过，工作台随后在原
`https://workbench.example-tailnet.ts.net:8443/mobile` 入口恢复。

迁移快照仍保存在
`D:\pi-personal-agent\.private-data\migration-20261127-consistent`，作为当前回退材料；确认稳定后可另行删除。宿主运行时不要只复制主数据库文件；需要在线备份时使用同目录的 `privateStoreBackup.js create`。

<a id="trial-review-20261126"></a>

### 2026-11-26 手机试用反馈

**对话存储（迁移前状态）。** 2026-11-26 试用时，`data_root` 为 `%LOCALAPPDATA%\PiPersonalAgent\trial-data`；该旧库随后已按上一节迁到 D 盘。该次只读核对时 schema 为 65，迁移前为 68，迁移启动后升级到 69。当前默认模型经 Magpie 路由，手机历史以工作台自己的数据库为准。

**PDF 正文。** 对应会话调用的是通用 `read` 和 `grep`，未调用专用 PDF 按页读取。按会话中的目标路径使用工作台的 PDF.js 解析器只读复核，3 页均成功提取文字，分别得到 722、1013 和 990 个字符，包含 189、399 和 340 个汉字，未出现 Unicode 替换字符。这次验证的是提取能力，理论题覆盖率待逐题核对。FlateDecode 是常规压缩滤镜。CID 字体的文字还原依赖字符映射，例如 ToUnicode，是否可提取要以实际解析结果判断。 [Adobe PDF 参考](https://opensource.adobe.com/dc-acrobat-sdk-docs/pdfstandards/pdfreference1.6.pdf)

**全文核对的处理。** 整机找到的 PDF 已接到既有按页读取器。Pi 将搜索结果的绝对路径交给 `read_local_pc_pdf`，先获取总页数，再按页和偏移读取，核对时列出来源页码和未检查的页。合成验证了模糊文件名命中后连续读取两页压缩中文 PDF、原件改版拒绝续读、无文本页的提示和图像读取。实际模型的工具选择和华为操作待复验。

**试用版本复核。** 试用再次报告 `pdftotext` 与历史附件不可用。只读检查匹配会话的检查点，记录了普通读取、原件链接和历史附件调用，未出现 `read_local_pc_pdf`。发生故障时，`dist` 和试用库为 schema 65，构建缺少整机 PDF 阅读工具。既有「在线预览」保存的是原件引用，普通历史附件列表只查附件副本。

**试用升级。** 已按原配置正常停止并重开。切换前保留旧构建并生成经完整性校验的 schema 65 SQLite 快照。新进程绑定原 Tailscale HTTPS 入口，构建已包含 `read_local_pc_pdf`。试用库迁移到 schema 66，切换时已有的九条请求仍在。电脑侧 HTTPS 请求收到未授权访问的拒绝响应。华为手机实测待确认原件路径和历史原件引用均能按页读取。

**升级后的追问复核。** 匹配会话的检查点未出现 `read_local_pc_pdf`，Pi 最后用 `attach_local_pc_file` 保存了一个输出附件副本。这轮的输入附件、输出附件和前文附件可见范围不同。`list_previous_attachments` 只查追问链里此前已结算的请求，本轮刚生成的副本要等本轮结束后才能从历史取回。新版虽然已经装配电脑 PDF 阅读器，本次真实模型仍使用通用读取和附件兜底。后续验收还需验证模型直接选用专用工具或由宿主在通用读取入口正确转向，避免为读取而额外复制文件或等待一轮。

**通用读取的 PDF 路由。** 开发版已接上同一个阅读器。合成验证 Pi 先调用通用 `read` 获得第一页和总页数，然后在同一轮读取后续内容。手机试用仍待更新后复验。

**整机搜索。** Windows Search 服务实测运行。会话快照显示两次索引查询，分别返回 1 条和 0 条候选；随后在 D 盘根目录做过 4 次 `find`。一次达到返回上限，一次无命中，一次返回了与后来核对的 PDF 完全一致的路径。用户仍需要提供目录线索来推进任务。旧快照没有逐工具耗时，无法把这次等待归因于磁盘扫描速度。新版工具结果附上索引覆盖类型或绝对搜索目录，以及可用的匹配、截断与耗时信息。仍需在手机上验证实际模型是否先读已有命中，以及本机扫描和端到端等待各需多久。 [Windows Search 索引范围](https://learn.microsoft.com/windows/win32/search/-search-3x-wds-included-in-index)

**自我改进。** 试用配置开启了 Canvas 日程主动提案，未配置改进候选审阅。本次核对时，试用库中的改进工作区、扩展槽位、验收记录、扩展变更和补丁批次均为 0。已在独立合成库对照 PDF 路由前后的逐页读取率，并验证证据不足时可退回复核。试用库没有自我改进产物可评估，搜索场景的候选收益也尚未评估。 [PDF 候选对照](MOBILE_AND_SELF_IMPROVEMENT.md#trial-pdf-improvement-replay)

### 本机验收课程映射候选

把一份符合 `declarativeMappingSchema` 的合成课程映射候选保存为 JSON，从本机指定该文件。命令只读取指定文件，在内存中运行固定样例。

```powershell
npm run build
node .\dist\entries\personalAgentHost.js --check-course-mapping .\course-mapping.json
```

报告包含原文件 SHA-256、声明式映射摘要和固定清单的逐项结果。首套清单核对作业标题从 `assignment_title` 读取，课程编号从 `course_code` 读取，截止时间从 `due_at` 读取并归一为 UTC。样例同时检查缺字段、时区、日历合法性、重复输入、来源摘要、指令样文本和字段长度。某项失败时进程返回非零，报告可用于本机审阅。审查、启用和代码插件隔离各自沿用原流程。[评估范围](MOBILE_AND_SELF_IMPROVEMENT.md#course-mapping-local-evaluation)

要把一份新合成映射作为候选交审，可以指定宿主配置、合成改进请求、候选标识、修订号和原始 JSON：

```powershell
node .\dist\entries\personalAgentHost.js --stage-course-mapping `
  .\config.json .\improvement-request.json candidate-mapping 1 .\course-mapping.json
```

改进请求的 `allowed_files` 指定唯一的新增 JSON 路径。命令用输入原字节生成新增文件的完整差异，并同时保存候选和固定检查结果。同一候选和文件版本可重复提交以取回原记录；修改文件后使用新的候选标识与修订号。固定检查失败的有效 JSON 仍会保留为候选，便于查看失败项。通用评估、隔离证据和审查决定仍由原台账处理。

需要把结果写入已登记的合成改进候选时，显式指定宿主配置、原改进请求、候选标识和映射文件：

```powershell
node .\dist\entries\personalAgentHost.js --record-course-mapping-check `
  .\config.json .\improvement-request.json candidate-mapping .\course-mapping.json
```

命令只打开配置中的私有数据根，核验候选声明的文件版本后把固定检查结果写回原工作区；不会读取工作区候选、应用 diff、批准或激活。候选必须显式声明 `evaluation_kind: "course_mapping"`，并且只含一个无权限或依赖变更的 JSON 文件。

要从手机查看原工作区，在宿主配置中加 `"improvement_review_request_id": "synthetic-course-mapping-review"`，值为已登记的合成请求标识。重启宿主后，已配对手机从首页进入「改进候选」，可查看差异和最新检查结果。读取沿用宿主固定的评估清单，审查决定仍在本机处理。移除配置并重启即可收起入口，已保存的候选和检查结果继续保留。

### 本机 public MCP

运行 `npm run personal-agent:resources -- <config.json>` 可以查看下一次宿主启动会装配的资源清单。清单只读取宿主配置和点名的 Magpie 项目文件，按公开/私密模型、公开/私密 MCP、私密 Skill 和公开额度来源列出安全标识、版本、工具或文件数量、来源与可用状态；不读取 Skill 正文或凭据，不发起网络、MCP 握手或模型调用，也不读取私密库。MCP 或 Skill 保存后需重启宿主生效。

需要测试一个已审查的 HTTPS 服务时，在宿主 JSON 的顶层加入 `public_mcp`。以下是合成配置中的这一项。

```json
{
  "public_mcp": [
    {
      "resource_id": "public.reference",
      "version": "1.0.0",
      "endpoint": "https://reference.example.test/mcp",
      "protocol_version": "2025-06-18",
      "tools": ["read_status"],
      "workbench_arguments": { "read_status": {} },
      "data_categories": ["public.reference"],
      "timeout_ms": 10000,
      "max_response_bytes": 65536
    }
  ]
}
```

`tools` 填该服务里已核实的只读工具。启用按整份服务配置绑定，地址路径、工具名单或其他已声明参数变化后，旧批准对新配置失效。使用不含用户名、密码、查询参数或片段的 HTTPS 地址。合成地址只用于展示格式。

```powershell
npm run personal-agent:mcp -- D:\PiPersonalAgent\config.json list
npm run personal-agent:mcp -- D:\PiPersonalAgent\config.json enable public.reference 1.0.0
npm run personal-agent:mcp -- D:\PiPersonalAgent\config.json call public.reference 1.0.0 read_status
npm run personal-agent:mcp -- D:\PiPersonalAgent\config.json disable public.reference 1.0.0
```

`list` 查看配置和启用状态。`enable` 记录本机批准。`call` 可在工具名后传一段 JSON 对象，打开连接、调用一次并关闭会话。`disable` 撤回启用，即使已从配置移除该服务也能撤回原版本。请只传适合交给该公开服务的参数。终端入口无需手机监听、证书和模型凭据。

在手机「问 Pi」中，Pi 可以直接选择已启用且有 `workbench_arguments` 的公开工具。该字段按工具名登记固定参数，无需参数时填 `{}`。修改后重新启用相应配置并重启宿主。宿主重启沿用停用记录。同一个 `resource_id` 只登记在一个目录，避免共用同一条启停记录；需要动态参数的已授权个人资料源沿用下节的接入方式。

用户在同一对话提出预设无法覆盖的公开查询时，Pi 可以为已启用的工具准备临时参数。工作台显示实际接收地址和参数，确认后只提交这一份查询，Pi 接着用结果回答。暂时离开页面仍可重连，超过 90 秒或停止运行后可在对话中重新提出请求。

### 引用 Magpie 管理的项目 MCP

模型线路、Skill、扩展和记忆的取舍见[配置分工与验证顺序](MAGPIE_INTEGRATION_DESIGN.md)。

Magpie 的项目服务可以写到 Pi 项目目录的 `.pi/mcp.json`。在宿主 JSON 顶层把 `public_mcp_project_file` 指向这份文件的绝对路径。在对应的 `public_mcp` 项中，用 `"project_server": "public-docs"` 替换 `endpoint`，其中 `public-docs` 是该文件 `mcpServers` 下的服务名。工作台继续用 `public_mcp` 项里的版本、工具和调用预算。 [Magpie 项目资源文档](https://github.com/yetone/magpie/blob/main/docs/subsystems/library.md)

本机命令每次读取一次指定文件。服务删除、停用或文件不可读时，`list` 显示该项不可用。地址变更后，重新审查再用 `enable` 启用。当前支持无需凭据的 HTTPS 服务条目。带认证头、OAuth、stdio 和普通 HTTP 网关的条目需要另行接入。这个入口只读指定项目文件，日常桌面 Pi 可以继续用自己的项目和全局配置。

建议在 Magpie 的 Library → Projects 为 Personal Agent 选一个独立目录，把需要的服务放入该项目的 Pi 配置，再让宿主按名引用。Magpie 维护项目的服务地址，宿主管理 public/private 用途、可用工具和调用预算，Pi 负责根据自然语言选工具。`personal-agent:check` 逐项显示已引用的服务，以及文件无法读取、服务不存在、已停用或配置不受支持的原因。输出只含资源名、版本和项目服务名，读取配置时不会向 MCP 发请求。正在运行的手机宿主使用启动时的配置，编辑或停用项目服务后要重启宿主才会应用。

### 本机 private MCP

手机上的 private Pi 可以使用宿主明确配置的 private MCP 服务。配置写法与 `public_mcp` 相同，但使用独立的 `private_mcp` 列表和启用台账。端点可以是固定 HTTPS，也可以是 `127.0.0.1`、`[::1]` 或 `localhost` 上的 HTTP；本地 Magpie 网关可直接使用：

```json
{
  "private_mcp": [
    {
      "resource_id": "magpie.private",
      "version": "1.0.0",
      "endpoint": "http://127.0.0.1:3425/mcp/magpie/hub",
      "protocol_version": "2025-06-18",
      "tools": ["search_group_messages", "read_document"],
      "data_categories": ["feishu.group.messages", "feishu.document"],
      "timeout_ms": 10000,
      "max_response_bytes": 65536
    }
  ]
}
```

`tools` 声明模型可选择的工具。宿主启动时启用当前 `private_mcp` 配置；地址、版本或工具清单变化后，Pi 可选择的范围随之更新。手机请求只用自然语言描述目标，Pi 从 `discover_mcp_tools` 发现已启用工具，可指定一个来源读取其说明和输入 schema，再通过 `read_mcp_tool` 读取。公开 MCP 的预设和临时查询也使用同一组工具。
`tools` 必须写所选端点实际暴露的名称。Magpie 的 hub 会把库内工具呈现为 `<server>__<tool>` 时，应按该名称登记；工作台不会从 `<server>` 下自动猜测或展开工具。

私密 MCP 默认通过当前 private 模型运行，不能回退到 public/cloud lane。服务返回的正文和说明都按不可信参考资料处理，不能自行授权、批准或触发发信；外部写仍进入独立预览、批准、单次派发和核对。只有配置、工具、预算和输出边界都确定的工具应加入白名单。

远端 Magpie 网关使用同一路由器路径，但地址改为网关可达的固定 HTTPS origin，并只登记密钥变量名：

```json
{
  "private_mcp": [
    {
      "resource_id": "magpie.private",
      "version": "1.0.0",
      "endpoint": "https://magpie.example-tailnet.ts.net:3425/mcp/magpie/hub/personal-agent",
      "auth": {
        "type": "magpie_gateway_key",
        "token_env": "MAGPIE_GATEWAY_KEY"
      },
      "protocol_version": "2025-06-18",
      "tools": ["search_group_messages"],
      "data_categories": ["feishu.group.messages"],
      "timeout_ms": 10000,
      "max_response_bytes": 65536
    }
  ]
}
```

宿主只读取点名的环境变量并以 `Authorization: Bearer <key>` 注入 HTTPS 连接；凭据不会发送到回环 HTTP。配置、资源摘要、启用台账、状态、页面和日志只保留变量名，不保存密钥值。首次连接前会用同一密钥请求 `/v1/magpie/limit`；密钥缺失、被撤销、额度耗尽、重定向或预检响应无效时，MCP 初始化与工具请求都不会发生。Magpie 侧对密钥的服务/工具限制继续生效，本地 `tools` 白名单必须先通过。

也可以把 `private_mcp_project_file` 指向项目 `.pi/mcp.json`，并在 `private_mcp` 项中使用 `"project_server": "服务名"`。项目文件提供 HTTPS 或本机 HTTP 地址。远端 Magpie 需要密钥时，在同一条宿主 `private_mcp` 声明中添加上面的 `auth`。项目文件中的 OAuth、内嵌认证头和 stdio 条目当前不会载入。

### 本机通用对话

使用同一配置发一条只含公开资料的自然语言请求。Pi 会按需调用已启用的 public MCP 工具。终端返回 `text` 和 `session_id`，继续提问时可传回原会话标识。

```powershell
npm run personal-agent:public-chat -- D:\PiPersonalAgent\config.json "查一下公开服务的当前状态"
npm run personal-agent:public-chat -- D:\PiPersonalAgent\config.json "再核对一次" --session "SESSION_ID"
```

这条命令使用 `pi.public` 的模型和会话目录。配置的工作区工具和已启用的 public MCP 工具可按需使用，同一次请求内复用已经打开的 MCP 会话，结束后关闭。停用资源后，旧会话可以继续阅读其已有对话，后续请求不能再调用该资源。

### 本机 Magpie 模型诊断

把 `pi.public.models_path` 指向工作台独立的模型文件，并在 `pi.public` 中选择 `provider: "magpie"` 及文件中的完整模型 `id`。以下用合成模型名演示本机网关格式。实测时以 Magpie 给出的模型 ID 和端口为准。`magpie-personal-agent-public` 是本机网关的用量归属标签。[Magpie 应用接入](https://github.com/yetone/magpie/blob/main/docs/integrating.md#1-talk-to-the-gateway)

```json
{
  "providers": {
    "magpie": {
      "baseUrl": "http://127.0.0.1:3425/v1",
      "api": "openai-completions",
      "apiKey": "magpie-personal-agent-public",
      "models": [{ "id": "synthetic/route-a" }]
    }
  }
}
```

公开命令默认保留一份最终 JSON。要逐段读取，构建后直接运行下面的命令。输出按行给出 `delta`、Pi 提供的 `usage` 和成功后的 `done`。`done` 带权威答复和会话 ID。断开或失败时命令以非零状态结束，且没有 `done`，先前的片段仍是临时内容。`--stream` 放在可选的 `--session <id>` 之后。

```powershell
node .\dist\entries\personalAgentHost.js --public-chat D:\PiPersonalAgent\config.json "这是一条公开合成样本" --stream
```

手机只显示统一的「问 Pi」入口。宿主把本机工作台、文件、飞书、日历以及已登记的公开 MCP 和私密 MCP 装配到同一请求工具面，Pi 根据自然语言自主选择；用户不需要先选择公开/私有对话或工具权限。内部仍保留独立的模型线路、数据范围、执行身份和外部写审批。旧的手机对话书签已指向「问 Pi」。独立的 Magpie 模型线路由本机 `--public-chat` 命令诊断。已有的飞书和邮件工具继续用各自的授权与写操作流程。见 [Pi 内核接入设计](PI_KERNEL_INTEGRATION.md#9-extensionsskills-与项目资源) 中的边界说明。

### Magpie 独立条目

个人助理的公开模型可用仓库的 `integrations/magpie/personal-agent.agent.mjs` 在 Magpie Agents 页管理。按 Magpie 安装用户展开 `~/.config/pi-personal-agent/magpie/public`，以 `--magpie-public-dir` 生成宿主配置，或手工填写 `pi.public.magpie_config_dir`。该目录与原模型及认证文件分开。首次安装插件前准备好这个目录，供 Magpie 识别条目。

连接后，宿主读取专用目录里的 `settings.json`、`models.json` 和 `auth.json`，模型定义仍由 Pi SDK 解析。断开后，宿主下次启动回到原 `pi.public` 模型与凭据位置。原来的 `pi.public.settings_path` 可继续用于自管 Pi 设置，与 Magpie 专用目录二选一。

在获准的 Magpie 实测中，可用官方安装版的 `magpie plugin add` 指向该 `.agent.mjs` 文件。在「Personal Agent」条目选一次公开模型后，先运行 `--model-check`，再重启宿主或开启新的本机公开诊断。确认 Usage 显示 `personal-agent`，然后在该条目断开并再次检查原模型。Library 的 `mcp.json` 和 `skills` 也位于专用目录，宿主只启用明确登记的服务与 Skill。现有桌面 Pi 的配置和会话可在同一轮检查前后是否变化。 [安装协议](https://usemagpie.ai/docs/plugins#agent-plugins)

当前正式试用配置 `config.magpie.json` 已切换到独立的 Personal Agent 条目。公开线路读取项目 `pi-config\public-models.json` 与 `public-auth.json`，由 Magpie 专用目录 `%USERPROFILE%\.config\pi-personal-agent\magpie\public` 维护；私密线路读取项目 `pi-config\models.json` 与 `auth.json`，保留 16 个可选模型。2026-11-27 使用 C 盘正式版 Magpie `0.1.4924` 完成实际合成请求：答复为 `PERSONAL_AGENT_ROUTE_OK`，`magpie usage today` 的 `agents` 分区显示独立的 `Personal Agent` 条目、1 次调用和 140 tokens，没有计入原 `Pi` 条目。原桌面 Pi 的 `settings.json`、`models.json` 和 `auth.json` 摘要与切换前逐字节一致；宿主以新配置重启后，节点地址、证书和手机入口继续沿用。专用 Magpie 目录是当前运行配置，不能与旧 C 盘应用数据一起清理。回退只需恢复原配置并重启。

公开模型使用 Magpie 时，可额外启用只读额度快照：

```json
{
  "public_quota": {
    "gateway_origin": "http://127.0.0.1:3425",
    "provider": "synthetic/route-a",
    "token_env": "MAGPIE_GATEWAY_KEY"
  }
}
```

`gateway_origin` 必须是 HTTPS，或 `127.0.0.1`、`localhost`、`[::1]` 上的 HTTP；不能带凭据、路径或查询。宿主只请求 `GET /v1/magpie/quotas?kept=1`，45 秒内复用同一快照，超时为 2 秒。配置 `token_env` 时，变量缺失就不发请求；没有该字段时才使用匿名本机请求。额度失败只让就绪页显示“暂不可用”，不阻断 Pi。移除 `public_quota` 并重启即可回退，无数据库迁移。

`public_quota.provider` 填 Magpie 额度记录里的供应商标识。`pi.public.provider` 仍填专用 Pi 模型目录中的 provider 名称，两者可以不同。指定的额度状态关联到这个公开配置，自动路由的实际命中线路仍以 Magpie 路由记录为准。

private `cwd` 同时决定 Pi Session 的工作区身份。宿主只把由该路径派生的不透明 `workspace_id` 写入 WorkItem，不保存绝对路径；已结算任务的续问继续同一身份。修改 `pi.private.cwd` 并重启后，旧任务会拒绝恢复和续问，新请求才创建绑定新目录的 WorkItem。

私密 Skill 由宿主组合根显式提供一个或多个已核验快照。`ActivatedPrivateSkills.activate` 会先复核用途、出口、文件长度、SHA-256 和总量，再读取 `SKILL.md` 的名称与说明；结果作为 `PersonalAgentHostOptions.privateSkills` 传入。Pi 根据自然语言任务决定是否读取 Skill，正文只从本次登记过的虚拟路径取得。没有提供该选项时不会发现或加载任何 Skill；移除后新建的 private 会话恢复空资源面。当前切片不执行 Skill 中的脚本，也不导入桌面或全局 Skill 目录。

### 启用 Magpie 管理的纯文本 Skill

Magpie 可以把 Pi 项目的 Skill 复制或链接到 `.agents/skills`。工作台通过 `private_skill_files` 引用点名的普通 `SKILL.md`，首批支持每项一个 UTF-8 文件，最多 64 KiB。若项目中的 Skill 是链接，复制已审阅的 Markdown，或在配置中点名实际的本机文件。[Magpie 项目分发说明](https://github.com/yetone/magpie/blob/main/docs/subsystems/library.md)

审阅正文后，用下面的命令生成一条配置。命令读取点名的 `SKILL.md` 并在终端输出路径、用途、长度和摘要。把输出放进宿主 JSON 的 `private_skill_files` 数组。

```powershell
npm run --silent personal-agent:skill-entry -- `
  'D:\PiPersonalAgent\project\.agents\skills\meeting-notes\SKILL.md' `
  'skill.meeting-notes' '1.0.0' '整理已核对的会议记录'
```

用 `personal-agent:check` 核验，再启动宿主。Magpie 修改源文件后，当前宿主继续使用已核验的内存快照。下次启动会检查配置中的长度和摘要。要更新，先审阅新版，再更新版本号、长度和摘要；要停用，从数组移除该项并重启。停用后新任务没有该 Skill。之前已写入原任务的答复或上下文按原任务的保留与遗忘规则处理。

<a id="private-pc-files"></a>

新部署可直接用普通对话搜索本机文件，在手机预览当前版本或附回副本。超过会话附件容量的本机文件可以用原件链接打开。下列配置供历史共享目录及其原件引用继续使用。示例共享范围为 `D:\PiShare\Projects` 及其普通子目录。电脑用户负责选择实际的本地目录，保存配置后重启宿主生效。每个目录的 `id` 应唯一，最多配置 8 个目录。

```json
{
  "private_pc_folders": [
    { "id": "projects", "path": "D:/PiShare/Projects", "label": "项目资料" }
  ]
}
```

手机上可以问「看看电脑共享里的春季项目计划，告诉我截止日期，并把更新后的原件附上」。Pi 按需查找当前文件。文件新增、删除和移位后无需改配置，移动到共享范围外的文件会自动消失。每次搜索查看目录元数据，最多检查 2,000 项。结果显示不完整时可缩小到某个已配置目录。移除目录配置并重启可撤销后续查找和读取，已经返回至原请求的文件副本按现行保留策略管理。

只记得一段原文时，可以问「在项目资料里找写着‘分批交付’的文件」。Pi 可在当前共享的 UTF-8 文本中查找这句话，从命中位置继续阅读。内容或文件数量超出本轮范围时，结果会标记为部分查询。

也可以另开对话说「找回上次打开的电脑预算表」。Pi 会先查手机的历史原件引用，取回当时打开的工作表和行列。原件改版后，可请 Pi 使用当前位置的最新版。撤销共享或遗忘原对话后，历史查找不再返回那条引用。

### 在电脑取回手机结果

从电脑本机使用与手机工作台相同的配置，可以查看最近 10 条请求，也可以从已完成的历史请求里按文件名或原提问查找原件。`find` 返回至多 30 条，完整文件名匹配排在文件名片段和原提问文字之前，同类命中按原请求时间排序。每条结果包含日期、请求标识、文件类型、序号和命中原因。可缩小关键词或指定 `image`、`file`、`output`，再用返回的请求标识和序号打开原问答或保存原件。

```powershell
npm run personal-agent:mobile-results -- D:\PiPersonalAgent\config.json list
npm run personal-agent:mobile-results -- D:\PiPersonalAgent\config.json find "项目报告" output
npm run personal-agent:mobile-results -- D:\PiPersonalAgent\config.json show "request_example"
npm run personal-agent:mobile-results -- D:\PiPersonalAgent\config.json save "request_example" output 1 "D:\PiShare\结果.md"
```

`save` 的类型为 `image`（原图）、`file`（原附件）或 `output`（结果），各自从 1 编号。目标须是本机已存在目录中的新文件，保存以原始字节为准。使用支持硬链接的本地文件系统，以免提交半写入文件。该命令只读打开私密库，使用配置选定的有效配对记录，工作台关着也可读取已保存的结果。已遗忘任务从列表隐藏，旧请求标识也不能再查看或导出。此前另存的文件仍由操作者管理。

从已配对手机也可直接说「把刚上传的附件保存到电脑 `D:\资料\报告.pdf`」。Pi 可选择本次附件，或先按名称找到历史附件再保存。目标规则与电脑端 `save` 相同，可另存到存储工作台数据库之外的本机目录。

也可请 Pi 把附件归到某个资料目录中合适的位置。工作台展示原件名及 Pi 选定的完整路径。点「保存到这里」提交这一次保存，或点「取消」后另提位置。未给出可精确核对的完整路径时，需要这一步确认。同名文件保留，确认等待中的工作台刷新可恢复同一确认卡。

如果以前打开过电脑原件，可以在新对话说「找回我上次做预算时打开的电脑表格」。Pi 可以按文件名和原提问中的线索找到那次打开的版本。答复提供预览和原对话链接。电脑文件已更新时，可请 Pi 再查找并打开当前版本。

完整文件名优先排序的离线回归在合成库放入较早的原件，以及分属较新请求的 35 条文件名片段或提问文字匹配。电脑结果仍将原件列为第一条。以下定向测试共 11 项通过，目录联接用例因本机权限跳过 1 项。

```powershell
node .\node_modules\vitest\vitest.mjs run --no-cache --maxWorkers=1 test/application/mobileAgentRequestPersistence.test.ts -t '历史附件'
node .\node_modules\vitest\vitest.mjs run --no-cache --maxWorkers=1 test/integration/privatePcFiles.test.ts test/integration/privateConversationHistoryPi.test.ts
```

### 本地日历

如需从手机问日程，可在本机选择一个已导出的 `.ics` 文件并配置时区。更新同一路径的文件后，下次询问就会读到新内容。缺省只为用户发起的私密请求开放。

```json
{
  "private_calendar": {
    "path": "D:/PiShare/Calendar/personal.ics",
    "time_zone": "Asia/Shanghai",
    "allow_proactive_context": false,
    "suggest_upcoming": false
  }
}
```

手机上可以问「我今天几点有安排？」或「下周一前哪天有空？」。`allow_proactive_context` 控制 Pi 调研其他事项时能否查日历。`suggest_upcoming` 控制未来 24 小时的日程及尚未结束的全天日程能否触发自己的提案。两项默认关闭，修改后重启生效。开启触发后，沿用 `personal_watch` 的调度、静默和预算，提案出现在手机工作台。已配对手机可在「提案」页暂停或恢复后续主动调研，暂停设置重启后继续生效。批准提案后 Pi 才继续做准备，发信或提交等仍需单独批准。

如果日程主要在 Canvas，保留 `canvas_read: true` 和已有课程账户登记。将 `private_calendar` 配成 `{ "source": "canvas", "time_zone": "Asia/Shanghai", "suggest_upcoming": true, "lookahead_days": 14 }`，重启后通过同一工作台按日期查看 Canvas Planner。手动查询从授权账号读取日期范围内的事项标题和时间。主动提案使用 `lookahead_days` 指定的未来 1 至 14 天，只查看未完成事项。关闭 `suggest_upcoming` 后仍可手动查阅。[Canvas Planner 接口](https://developerdocs.instructure.com/services/canvas/resources/planner)。

仅用日程生成主动提案时，在宿主配置顶层加入 `"proactive_research_scope": "calendar_only"`。后台模型只调研日程，日历工具仍遵循 `allow_proactive_context`。手机自然语言查询继续使用已配置的工具。省略该项则沿用现有的通用调研范围。

仅日程模式遇到日历暂时不可读或结果不完整时，在既有补跑窗口内等待下一次完整读取。日程提案跟随来源版本保留，适用于超过七天仍未到期的事项。来源改期、取消、完成或退出时间窗后，完整读取会使旧提案失效。

暂停或撤销本机登记的 Canvas 账户后，待审提案立即停止使用原日程快照。恢复账户后重新核验主体并刷新日程，仍有效的提案可以重新打开。用户已批准的准备请求仍通过原对话查看。

已有的每分钟宿主周期会在 Pi 调研期间继续刷新 Canvas。已发布的提案仍按最新日程核对，完成或移除的事项会退出待审。同一时间只运行一条后台 Pi 调研。

同一日程版本只调研一次；改期、取消或删除后，旧提案无法查看或批准。日历暂时不可读时先隐藏相关提案，恢复后重新核对。关闭 `suggest_upcoming` 并重启可停止日程触发，删除整个 `private_calendar` 配置可关闭读取。

## 当前边界

- 宿主在创建目录和打开持久库之前由 Pi 核对模型定义。实际调用所需的凭据由 Pi 在运行时按声明的 `auth_path` 使用。
- 首次启动会按已声明的 Tailscale peer 在私密库登记一台手机，之后跨重启复用。该行为只证明应用层设备绑定，不替代 Windows ACL、防火墙和真实 TLS 验收。
- 手机端可完成 Pi 纯文本请求、结果读取以及已装配的工作台普通路由。飞书资料可从配置启动用户 OAuth，也可由宿主注入已授权的凭据回调或使用只读验收命令接入短期凭据。群消息回复与普通发送仍需调用方分别显式开启 `message_reply` 或 `message_send`。
- 宿主使用明确配置的 Pi 环境。外部写入口只开放显式开启的单封 SMTP 验收或飞书单条回复，均需独立批准。

## 从手机查看收到的邮件附件

已查阅的邮件可通过 Pi 答复的「本次依据」打开。组合根可显式注入 `mobileEmailAttachmentSource`，或在前台通过下列命令接入一个限定窗口的 SJTU IMAP 邮箱。有附件来源时，可以直接问「读一下那封邮件附的交付清单，再把原件附上」。Pi 先按主题或正文搜索已收集的邮件，只在选择了确切附件后读取原件。返回的文件可在原答复打开预览或下载；支持的格式沿用任务文件预览，其他格式提供原件下载。邮件更新后需重新搜索。

同一任务续问可直接说「把前文查到的邮件附件附上」。Pi 从该任务近期完成轮次的「本次依据」找回原邮件，宿主重启后也可按同一任务继续。邮箱仍需接入且邮件版本仍有效；新任务可重新搜索所需邮件。

回复或转发时也可以说「只附上原邮件里的预算表」。Pi 先查邮件附件清单，宿主按原清单的序号和名称读取指定文件。手机预览列出实际随信发送的附件，仍由用户分别批准和发送。

在 Pi 读取附件时点「停止」，或直接下载中断连接，当前读取会取消。核对邮箱主体和读取附件共用 15 秒期限。取消或超时后可以重新发起读取，迟到的字节不会成为答复附件。IMAP 已发出的分段请求按客户端时限收尾，部件流关闭后停止后续分段，并保留共享邮箱会话。

```powershell
npm run personal-agent:listen -- <host.json> --sjtu-imap-read <r6-profile.json>
```

沿用 [R6 配置](R6_SJTU_IMAP_SETUP.md#4-本地配置)，两份配置的 `data_root` 必须相同。启动时在本机终端隐藏输入密码，按配置时间和条数读取一次 `INBOX`。本轮读取成功的邮件才会在手机上显示可下载原件，实际解码后的附件最多 8 MiB。停止宿主会结束本轮 IMAP 会话。会话失效后，已收集邮件仍可本地查看，原件可在下次显式启动时再取。停用只需省略此参数。密码不写入配置或凭据库，本轮会话仅存于进程内。

## 录音转写

整机音频、视频音轨和历史附件需要按时间窗转写。有本机 whisper.cpp 服务时，可在宿主或 GATE-03 演练配置中加入以下字段：

```json
{
  "private_audio": { "endpoint": "http://127.0.0.1:8080/inference" }
}
```

服务由电脑用户单独运行。先用合成 WAV 核对固定回环地址和语言识别；如需 M4A、MP3 等格式，按上游文档启用本机转换并核对实际录音格式。工作台仅调用 `/inference`，每次发送选中录音的字节和片段位置，使用固定文件名。Pi 可先用原生 `find` 等整机文件工具定位录音，再用 `read_local_pc_media` 通过绝对路径或本轮历史 `file_ref` 读取；手机上传和前文附件沿用同一转写链路。配置保存后重启宿主，移除字段并重启即可停用。一个片段最多转写 5 分钟，原录音最多 32 MiB。手机查看和下载沿用原件，Pi 可以另行把摘要或全文保存为结果文件。见 [whisper.cpp 本机服务说明](https://github.com/ggml-org/whisper.cpp/blob/v1.8.7/examples/server/README.md)。

手机录音最长 60 秒，不需要片段服务。可把它单独交给本机 Magpie 的 OpenAI 兼容转写入口：

```json
{
  "private_voice_transcription": {
    "endpoint": "http://127.0.0.1:3425/v1/audio/transcriptions",
    "model": "已安装的转写模型",
    "language": "zh",
    "app_id": "magpie-personal-agent"
  }
}
```

`language` 可省略，由模型自动识别。`app_id` 以 Bearer 标识区分 Personal Agent 的 Magpie 用量；它只接受不含空白的应用标识，不承载个人密钥。配置后只有手机麦克风转写走这条线路；整机音频窗口仍需上面的 `private_audio`。同时配置两者时，手机录音优先使用 `private_voice_transcription`，其他音频读取继续保留时间窗能力。未配置 `private_voice_transcription` 时，手机录音继续复用 `private_audio`。

## 本机语音简报

Windows 可以直接使用已安装的系统音色。配置语言后，工作台使用该语言的第一个可用音色。

```json
{
  "private_speech": { "engine": "windows", "language": "zh-CN" }
}
```

这一方式只调用本机 Windows 语音合成，文字经子进程标准输入传递，音频直接返回。未安装所选语言时，工作台提示语音不可用。录音转写由 `private_voice_transcription` 或 `private_audio` 单独配置。 [Windows 语音合成接口](https://learn.microsoft.com/en-us/uwp/api/windows.media.speechsynthesis.speechsynthesizer)

本机语音合成服务已配置好后，可以在宿主配置登记端点、模型和音色。以下名称是示例，实际值由本机服务决定。

```json
{
  "private_speech": {
    "endpoint": "http://127.0.0.1:3425/v1/audio/speech",
    "model": "已安装的语音模型",
    "voice": "default",
    "app_id": "magpie-personal-agent"
  }
}
```

两种配置都支持点击「朗读答复」，也可向 Pi 请求「把结论写成两句，并附上一段语音简报」。简报的文字和 WAV 一起出现在该轮答复，音频沿用既有下载和遗忘规则。配置后重启宿主生效，停用时移除 `private_speech` 并重启。`--gate03-rehearsal` 支持同一配置。回环端点使用 OpenAI 兼容格式。 [语音接口定义](https://developers.openai.com/api/reference/resources/audio/subresources/speech/methods/create)

## 本机视频取帧

在宿主配置指定已有 FFmpeg 程序的绝对路径，程序需支持 `fd` 协议。

```json
{
  "private_video": { "ffmpeg_path": "D:\\tools\\ffmpeg\\bin\\ffmpeg.exe" }
}
```

`--gate03-rehearsal` 同样接受 `private_video.ffmpeg_path`，并使用本轮临时数据根。可从手机上传合成视频，按指定时间取帧并查看 PNG 结果。联合测试视频讲话时，再提供同一份 `private_audio.endpoint`。

选用支持图像输入的本机模型后，可以请 Pi 查看 MP4、MOV、M4V 或 WebM 在指定时间的画面。Pi 可先按文件名或任务线索定位整机视频，再用 `read_local_pc_media` 通过绝对路径或本轮历史 `file_ref` 读取；手机上传和前文附件沿用同一路径。每次返回一帧，原件最多 256 MiB。宿主按当前附件或已核验的电脑原件版本分块复制视频到私密数据卷，写入前解除临时文件名，再让 FFmpeg 从继承的打开句柄读取。卷的静态加密和目录权限沿用宿主部署要求。FFmpeg 只启用指定媒体格式和句柄输入，进程有超时并随任务取消。移除配置并重启即可停用。见 [FFmpeg 句柄协议](https://ffmpeg.org/ffmpeg-protocols.html#fd)。

同时配置 `private_audio.endpoint` 后，Pi 还能整理视频讲话。每次选取一段，最长 5 分钟。FFmpeg 在本机提取选中的音轨并转成 PCM WAV，转写服务只接收这一段 WAV。Pi 可以在同一轮结合转写文字和选定画面。见 [FFmpeg PCM 输出格式](https://ffmpeg.org/ffmpeg-formats.html#Raw-PCM-muxers)。

# Pi Personal Agent

基于 Pi SDK 的个人工作台。工作台运行在 Windows 电脑上，手机通过 Tailscale 打开同一个入口。用自然语言交代事情，Pi 自主选择工具、查找资料、整理结果，并在原对话里交回文件、来源和下一步。

## 可以用来做什么

| 场景 | 工作台里的操作 |
| --- | --- |
| 对话与续问 | 流式接收答复，切换模型和思考强度，继续原对话，或在新对话里找回过去查到的信息。 |
| 电脑文件 | 按名称搜索电脑资料，读取 PDF、Word、Excel、PowerPoint 和图片，将结果作为可预览的文件带回手机。 |
| 课程与邮件 | 查询 Canvas 课程、作业和未来 14 天的日程，查阅已导入的交大邮件和附件，准备邮件草稿。 |
| 主动提案 | 根据日程研究具体事项，按时间归类提案。可以修改、稍后处理或批准，批准后由 Pi 继续准备。 |
| Codex 委派 | 在原对话确认任务、模型、思考强度和会话，查看进度、结果与文件引用。 |

试试问「查一下 Canvas 未来两周的作业，按截止时间排一下」，或者「找到电脑上最新的预算表，算一下余额并附上原表」。需要发信或提交的操作会进入工作台的确认流程。

## 在自己的电脑上运行

准备 Windows、Node.js 24 和 Tailscale。电脑与手机加入同一 Tailscale 网络后，按[工作台配置指南](docs/PERSONAL_AGENT_HOST.md#配置)设置数据目录、模型、HTTPS 和手机身份。模型可使用 Pi 的配置，也可为工作台配置独立的 Magpie 模型入口。

```powershell
git clone https://github.com/Icyw-git/pi-personal-agent.git
cd pi-personal-agent
npm ci
npm run personal-agent:setup -- D:\PiPersonalAgent\config.json
npm run personal-agent:start -- D:\PiPersonalAgent\config.json
```

配置检查通过后，从手机打开指南里的工作台地址，也可以把它添加到主屏幕。Canvas、交大邮箱及可选的飞书资料读取在电脑端的[连接设置](docs/PERSONAL_AGENT_HOST.md#可选飞书连接器)中配置。

## 开发

项目使用 TypeScript、Pi SDK 和 SQLite。Pi 负责对话、模型和工具调用，工作台保存个人上下文、提案、文件引用和行动回执。

```powershell
npm run typecheck
npm run build
npm test
```

- [产品设计](docs/PRODUCT_DESIGN.md)
- [系统架构](docs/ARCHITECTURE.md)
- [Pi 内核接入](docs/PI_KERNEL_INTEGRATION.md)
- [交付路线图](docs/DELIVERY_ROADMAP.md)

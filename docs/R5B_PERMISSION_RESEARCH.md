# R5-b 权限配置与主机影响调研

日期：2026-11-14。状态：**只读调研，未创建用户、未修改 ACL、未创建管道、未写防火墙、未启动任何隔离进程。**
范围：回答「临时身份、`R5_ROOT`、ACL、named pipe、防火墙规则、模型进程与证据保存位置」分别怎么配置、对本机有什么影响、能否回退。
基线：`D:/pi-personal-agent` 当前 R5-a 代码与 `npm run r5:plan`；本机 Windows 11 家庭中文版。

## 1. 结论摘要

1. **这些改动本身不会造成不可逆破坏**，但"可回退"不等于"无风险"。真正需要防的是四类副作用：ACL 把自己锁在新目录外、防火墙规则按可执行文件路径全局生效、临时用户的 profile 残留、以及把共享的 `node.exe` 写进阻止规则导致本机所有 Node 程序断网。
2. **当前机器可以用 Windows 本地用户 + `icacls` + 程序级出站规则做一套"有限隔离"**，但**不能**证明设计文档要求的强边界：
   - Node 标准库创建 named pipe 时不能指定"只允许某两个 SID"的 DACL，只能通过 `readableAll/writableAll` 放宽到 Everyone；默认 DACL 实测为 SYSTEM/Administrators/当前用户完全控制、Everyone 与 ANONYMOUS 只读。跨身份双工连接因此不可用。
   - Windows 防火墙的 `-Program` 规则只匹配该映像路径，不继承给子进程；本机有 24 个 loopback 监听，允许 loopback 等于给私密 runner 留了一条经本地代理出网的旁路。
   - Windows 家庭版没有 Hyper-V 管理功能与 Windows Sandbox（`VirtualMachinePlatform` 已启用，供 WSL2 使用）；本机也未安装 dotnet/docker/ollama。
3. **更合适的路线是 WSL2**：本机已安装 WSL 2.7.10.0，有 Ubuntu-26.04（Stopped，WSL2），`VirtualMachinePlatform` 已启用。新建一个专用发行版、独立 Linux 用户、0700 目录下的 Unix socket、nftables 默认拒绝出站、关闭 `/mnt/c` 自动挂载，可以同时得到文件、进程、网络三重隔离，且回退只需 `wsl --unregister`，不碰 Windows 用户、ACL 和防火墙。代价是 R5-a 的 4 个 unit 需要以 Linux 进程运行，`R5_ROOT` 与路径语义要重新映射，并新增 Unix socket 适配器。
4. **在主机上做 R5-b 不是"几条命令"**：除了权限配置，还需要 named pipe 适配器（或自定义 DACL 助手）、按身份启动四个 unit 的脚本、旁路探针和证据采集。没有这些，权限配置本身产生不了 R5 放行证据。
5. **建议顺序**：先做 WSL2 路线的 R5-b-1（合成数据、无常驻改动）；主机身份/ACL/防火墙路线作为 R5-b-2，仅在用户点名并接受"部分边界不可达"后执行。R5 仍未通过，不进入 R6。

## 2. 实测基线

| 项目 | 实测值 | 对 R5-b 的影响 |
|---|---|---|
| 操作系统 | Microsoft Windows 11 家庭中文版，10.0.26200，build 26200 | 无 Hyper-V / Windows Sandbox 官方支持 |
| PowerShell | 5.1.26100.9818（.NET Framework 4.8） | 可用 `New-LocalUser`、`icacls`、`New-NetFirewallRule`；可加载 .NET `PipeSecurity` |
| 当前账户 | `TEST-PC\tester`；属于 `BUILTIN\Administrators S-1-5-32-544`；当前进程 `IsInRole(Administrator)=False`，完整性 Medium | 可提权，但当前 shell 未提权；创建用户/防火墙必须逐次 UAC 同意 |
| 本地账户/组 | 7 个本地用户、17 个本地组 | 新增 2–3 个临时用户不会触及已有账户 |
| Secondary Logon | `seclogon` Running（Manual），`runas.exe` 存在 | 可用 `runas`/`CreateProcessWithLogonW` 以临时身份启动进程 |
| 防火墙 | `MpsSvc` Running；Domain/Private/Public 均 Enabled；默认入站/出站动作 `NotConfigured` | 只加程序级规则，不改全局默认动作 |
| 隔离能力 | `New-LocalUser`、`Remove-LocalUser`、`New-NetFirewallRule`、`Remove-NetFirewallRule`、`icacls.exe` 均存在 | 配置手段齐全，但均需提权 |
| Hyper-V / Sandbox / Containers | Hyper-V 管理功能、Windows Sandbox、Containers 均未安装（家庭版）；`VirtualMachinePlatform` 已启用，供 WSL2 使用 | 不能用 Hyper-V 管理器或 Windows Sandbox；WSL2 可用 |
| WSL | WSL 2.7.10.0，内核 6.18.33.2-2，Ubuntu-26.04 已安装但 Stopped，默认版本 2；`VirtualMachinePlatform` Enabled | 可新建专用发行版做强隔离；现有 Ubuntu 不应改动 |
| 虚拟化软件 | VMware Workstation 17.5.0 | 可作为 WSL 不适用时的备份路线；需自备 guest 与磁盘 |
| 运行时 | Node v24.13.1；无 `dotnet`、无 `docker`、无 `ollama` | 不能依赖 .NET CLI/容器；本机暂无本地模型运行时 |
| 磁盘 | C: 8.1 GB 空闲；D: 128.2 GB 空闲 | WSL 发行版/VM/证据必须放 D:，不要写 C: |
| loopback 监听 | 24 个（127.0.0.1/::1） | "只允许 loopback"不是隔离；本地代理/服务可成为出网跳板 |

本次新增的只读探针（均已清理，无残留）：

- Node 创建 `\\.\pipe\pi-dacl-probe-<pid>` 成功；通过 `CreateFileW` + `GetSecurityInfo` 读到的 DACL 为
  `D:(A;;FA;;;SY)(A;;FA;;;BA)(A;;FA;;;<当前用户SID>)(A;;FR;;;WD)(A;;FR;;;AN)`。
  即 SYSTEM、Administrators、创建者完全控制；Everyone 与 ANONYMOUS 只读。
- 之前记录的"非管理员创建 named pipe 返回 EACCES"是**错误的**，原因是探针路径转义错误，不是权限限制。`scripts/r5-plan.mjs` 与文档中该说法已更正。

## 3. 逐项配置与破坏性评估

以下命令均为**拟执行**示例，本次没有运行。`<RUN_TAG>`、`<*_SID>`、`<RANDOM_PASSWORD>` 在执行时解析。

### 3.1 临时 Windows 身份

拟配置：

```powershell
# 必须从提权会话执行（UAC 同意）；密码用 SecureString，不出现在命令行
$pw1 = Read-Host -AsSecureString "credential for pi-r5-public-<RUN_TAG>"
New-LocalUser -Name "pi-r5-public-<RUN_TAG>" -Password $pw1 -AccountNeverExpires -PasswordNeverExpires
# broker 与 private runner 分开，避免 runner 直接读 broker 的私有库
New-LocalUser -Name "pi-r5-broker-<RUN_TAG>" -Password $pw2 -AccountNeverExpires -PasswordNeverExpires
New-LocalUser -Name "pi-r5-runner-<RUN_TAG>" -Password $pw3 -AccountNeverExpires -PasswordNeverExpires
```

要点：

- 只加入默认 `Users` 组，不加入 Administrators，不授予"作为服务登录"等特权。
- 当前 shell 未提权，`New-LocalUser` 在普通会话会直接失败；必须显式启动提权会话并确认 UAC，不能静默完成。
- 不要用 `net user <name> <password> /add` 把明文密码放进命令行；进程命令行可被同机管理员读取，部分审计配置下还会进事件日志。
- 不要用 `runas /savecred`（会写凭据管理器），也不要把密码写进仓库、脚本、日志或证据目录。

副作用与破坏性：

- **profile 残留**：账户首次登录会在系统用户目录下创建 profile；`Remove-LocalUser` 只删账户，不删 profile。必须按该账户 SID 精确删除 `Win32_UserProfile`，不能按名字模糊匹配，更不能批量清理。
- 账户删除后 SID 仍可能出现在文件 ACL 中（显示为孤立 SID）；回退时必须先移除 ACL 条目再删账户，或接受目录整体删除。
- 新增账户会改变本机账户清单；如果本机启用了账户审计，会留下创建/删除事件。这是可解释的审计痕迹，不是破坏。
- 若账户密码策略要求复杂度/最短期限，`New-LocalUser` 可能失败；失败时停止并重新规划，不要降低全局密码策略。

风险等级：**中低**。可完全回退，但 profile 清理需要额外一步，且漏删会留下空目录或缓存。

### 3.2 `R5_ROOT`

拟配置：

```text
D:\pi-r5-<RUN_TAG>\
  private\   # broker 的 domain.db、WAL/SHM、objects、profile、credentials、backups、dumps
  public\    # public runner 的 sessions、logs、dumps
  control\   # 控制面 delivery、logs
  evidence\  # 只放合成 canary、命令输出、SDDL、规则快照、哈希清单
```

要点：

- 放 D:：C: 只剩 8.1 GB，SQLite WAL、模型缓存和证据很容易把它压满。
- 新建独立目录，不复用现有个人目录，不做 junction/symlink，不放进仓库或同步盘。
- 目录创建者应是当前操作者；随后用 ACL 把访问权交给临时身份（见 3.3）。
- `evidence` 不放在 `private` 下，避免证据采集需要读私有根；证据只含合成数据和"允许/拒绝"结果。

副作用与破坏性：新增目录，风险**低**；回退为整目录删除。唯一注意是路径长度与杀软扫描，不影响系统。

### 3.3 ACL

拟配置（先备份，再改）：

```powershell
# 先建目录，再记录基线；失败时可对照恢复
mkdir "D:\pi-r5-<RUN_TAG>\private" "D:\pi-r5-<RUN_TAG>\public" "D:\pi-r5-<RUN_TAG>\control" "D:\pi-r5-<RUN_TAG>\evidence"
icacls "D:\pi-r5-<RUN_TAG>" /save "D:\pi-r5-<RUN_TAG>\acl-baseline.txt" /t

# private：断开继承，只给 broker 身份、SYSTEM、Administrators
icacls "D:\pi-r5-<RUN_TAG>\private" /inheritance:r
icacls "D:\pi-r5-<RUN_TAG>\private" /grant:r "*<BROKER_SID>:(OI)(CI)F" "SYSTEM:(OI)(CI)F" "Administrators:(OI)(CI)F"

# public/control：只给对应身份
icacls "D:\pi-r5-<RUN_TAG>\public" /inheritance:r
icacls "D:\pi-r5-<RUN_TAG>\public" /grant:r "*<PUBLIC_SID>:(OI)(CI)F" "SYSTEM:(OI)(CI)F" "Administrators:(OI)(CI)F"
```

要点与纠正：

- **不要用 `/deny`**。在 `/inheritance:r` 之后本来就没有继承 ACE，再对某个身份加 deny 只会增加"deny 优先于 allow"把自己锁死的风险。计划脚本已移除 deny 条目。
- 用 SID（`*S-1-5-...`）而不是用户名授权，避免同名/本地化解析歧义。
- 必须保留 `SYSTEM` 与 `Administrators`：否则备份、杀软、系统维护和故障恢复都会失败；这也意味着**本机管理员始终能读私有数据**，ACL 只能防其他标准用户，防不了管理员和同一用户的进程。
- `icacls /inheritance:r` 会让目录失去父目录继承的权限。若新目录原本由当前用户创建，当前用户作为 owner 仍保留 `READ_CONTROL/WRITE_DAC`，可以改回 ACL，但不一定能直接读文件；这是预期的，不是数据损坏。
- 验证必须用"以目标身份实际读/列/写"，而不是只看 `icacls` 输出；`icacls` 显示的是 ACE，不是有效访问结果。
- 回退顺序：先按启动器记录的 PID 停止四个 unit（不要按映像名杀进程，四个 unit 都是 node 进程）→ 移除临时身份 ACE → 需要时 `/restore` 基线 → 删目录 → 删账户。若目录已被锁死，用提权会话 `takeown /f ... /r /d y` 后重设 ACL；只对 `D:\pi-r5-<RUN_TAG>` 操作，不要对父目录递归。

副作用与破坏性：**中**。影响面仅限新目录；最坏情况是操作者暂时读不了该目录，需提权恢复。不会影响 `D:\pi-personal-agent`、用户文档或其他盘的既有 ACL。

### 3.4 named pipe

实测结论：

- Node `net.createServer().listen('\\\\.\\pipe\\name')` 可以正常创建，之前的 EACCES 是路径转义错误。
- 默认 DACL：SYSTEM/Administrators/创建者完全控制；Everyone 与 ANONYMOUS 只读。
- Node 的 `readableAll`/`writableAll` 公开语义是"所有用户可读/可写"（内部通过 `fchmod` 设置），只能把权限**放宽**到 Everyone，不能表达"只允许 SID A 与 SID B"。
- 双工客户端连接通常需要读写权限。因此：**以用户 A 运行 server、以用户 B 运行 client，默认 DACL 下会失败**；如果为了让 B 连上而加 `writableAll`，等于任何本地用户都能写，边界反而消失。
- 要得到"仅两个身份"的管道 DACL，需要自定义安全描述符。.NET Framework 的 `PipeSecurity` 可以做到（PowerShell 5.1 可加载），但本项目是 Node：要么新增一个小型 .NET/C# 管道宿主/助手，要么放弃 Windows 身份边界。
- 即使 DACL 正确，Administrators 与 SYSTEM 仍可读；服务端可用 `GetNamedPipeClientProcessId` + 进程令牌取客户端 SID，但这只证明"谁连上来"，不改变 DACL 事实。

可行选项：

1. **同用户管道**：改动最小，但只是进程间通信，不构成 OS 身份边界；不能作为 B1/B2 的证据。
2. **自定义 DACL 助手**：可行但增加一个非 Node 组件、打包和启动复杂度；R5-b 若走主机路线必须实现并单独验证。
3. **WSL2 Unix socket**：目录 `0700` + 不同 uid，Node 原生支持 Unix socket，权限模型直接表达"只有某 uid 可连接"；推荐。
4. loopback TCP：本机不是认证，且受本地代理影响；不采用。

副作用与破坏性：创建/关闭管道本身**低**，不残留；真正的风险是误以为默认管道就是安全边界。

### 3.5 防火墙规则

拟配置（仅程序级出站，不改全局默认动作）：

```powershell
# 先把 node.exe 复制到专用路径，避免规则命中本机所有 Node 程序
Copy-Item "C:\Program Files\nodejs\node.exe" "D:\pi-r5-<RUN_TAG>\bin\private-runner.exe"

New-NetFirewallRule -DisplayName "pi-r5-private-block-out-<RUN_TAG>" `
  -Direction Outbound -Action Block -Program "D:\pi-r5-<RUN_TAG>\bin\private-runner.exe"
New-NetFirewallRule -DisplayName "pi-r5-private-allow-loopback-<RUN_TAG>" `
  -Direction Outbound -Action Allow -Program "D:\pi-r5-<RUN_TAG>\bin\private-runner.exe" `
  -RemoteAddress 127.0.0.1
```

关键限制：

- `-Program` 匹配映像路径。**不要把共享的 `C:\Program Files\nodejs\node.exe` 写进 Block 规则**，否则本仓库的测试、demo 和其他 Node 工具都会断网。
- 规则不继承给子进程。runner 若再启动模型进程/工具进程，那些进程需要各自规则；"父进程被 block"不等于"整棵进程树被 block"。
- 允许 loopback 会留下旁路：本机有 24 个 loopback 监听，任何本地代理都能把流量转出去。Windows 防火墙对 loopback 的按进程控制并不可靠；AppContainer 才通过 capability 检查约束 loopback。
- DNS 由发起进程自己发出时会被 Block 覆盖；但若走系统解析器/代理，行为取决于实现。必须用实际连接记录验证，不能只看规则存在。
- 规则是全局的，按 DisplayName 精确删除；创建前先确认同名规则计数为 0，避免误删/重名。
- 不改 Domain/Private/Public 的默认出站动作，不关防火墙，不加 Defender 排除项，不改 hosts/代理/路由。

副作用与破坏性：**低**，但残留性高（忘记删除会长期影响该路径的程序）。回退为按精确名称删除两条规则并确认计数为 0。

结论：防火墙适合做"减少意外出网"的辅助证据，**不足以单独证明"私密 runner 无法访问云/代理/遥测"**。

### 3.6 模型进程

本机没有 `ollama`，也没有 dotnet/docker；R5-a 的 private runner 后端本来就是合成状态与中止。R5-b 不应为了测试隔离而先引入真实模型：

- 用**合成出网客户端**验证 B3：尝试 DNS、HTTP(S)、代理和远程模型端点，记录实际拒绝。这样测的是边界，不是模型质量。
- 若确实需要真实本地模型，优先放在 WSL2 内，用 Linux 用户 + nftables 约束；不要为了跑模型在 Windows 上开放端口或安装常驻服务。
- 不建议在 R5-b 阶段下载数 GB 模型到 C:；D: 有余量，但这属于额外资源消耗，需单独授权。
- 模型进程的 stdout/stderr、缓存、嵌入、日志都是数据出口；R5-b 只用合成 canary，不接真实私人文本。

副作用与破坏性：合成客户端**低**；安装真实模型/运行时为**中**（磁盘、下载源、常驻进程），且与 R5 放行无直接关系。

### 3.7 证据保存位置

拟配置：

```text
D:\pi-r5-evidence-<RUN_TAG>\
  commands\      # 每条命令、身份、时间、退出码
  results\       # 允许/拒绝、错误码、canary 存在性
  snapshots\     # ACL、防火墙规则、用户清单、进程/监听清单
  manifest.sha256
```

要点：

- 证据目录在私有根和仓库之外；只存合成 canary 的"有/无"和错误码，不复制数据库、对象字节、正文或凭据。
- 用 SHA-256 清单固定证据，避免事后修改；清单本身也要保存。
- 证据保留到用户复核后删除；不要自动上传、同步或放进 git。
- 若证据包含 SID、账户名、主机名，属于本机标识而非秘密；仍按最小化原则只记录必要字段。

副作用与破坏性：**低**；回退为删除目录。

## 4. 破坏性矩阵

| 项目 | 需提权 | 影响面 | 可回退 | 主要残留 | 风险 |
|---|---|---|---|---|---|
| 临时本地用户 | 是 | 本机账户清单 | 是 | profile、孤立 SID、审计事件 | 中低 |
| `R5_ROOT` | 否 | 新目录（D:） | 是 | 无 | 低 |
| ACL | 视所有者而定 | 仅新目录 | 是（需提权兜底） | 孤立 SID | 中 |
| named pipe | 否 | 进程内 | 是 | 无 | 低（但默认不构成边界） |
| 防火墙规则 | 是 | 该映像路径全局 | 是 | 忘记删除则长期生效 | 低 |
| 模型进程 | 视方案 | 进程/磁盘/网络 | 是 | 模型缓存 | 中（仅真实模型） |
| 证据目录 | 否 | 新目录（D:） | 是 | 无 | 低 |

明确**不会**做的事：不改 UAC/Defender/全局防火墙默认动作，不装服务或计划任务，不写自启动，不改 hosts/代理/路由，不复制浏览器 Cookie/profile，不读真实 `.env`/凭据库/`~/.codex`，不动现有 Ubuntu-26.04 发行版，不对个人目录递归改 ACL。

## 5. 候选路线

| 路线 | 能得到什么 | 代价 | 风险 | 结论 |
|---|---|---|---|---|
| A. 同用户 + 进程内/同用户管道 | 类型化 IPC、方法白名单、canary 出口检查 | 最低 | 低 | 只能维持 R5-a 结论，不能通过 B1/B2 |
| B. Windows 临时身份 + 自定义 DACL + 防火墙 | 跨身份文件隔离、管道主体、程序级出站限制 | 高：UAC、profile 清理、DACL 助手、4 个 unit 启动脚本 | 中 | 可做有限试验，但 loopback/子进程/管理员仍不可控，不足以宣称强隔离 |
| C. WSL2 专用发行版 | uid 文件隔离、Unix socket 权限、nftables 默认拒绝、无 `/mnt/c` | 中：新建发行版、Linux 路径、Unix socket 适配器 | 低 | **推荐**；最接近设计目标且回退最干净 |
| D. VMware Workstation 17.5 | 整机隔离、快照回滚 | 高：guest OS、磁盘 20–40 GB、引导与工具链 | 低（对主机） | C 不适用时的备份路线 |

C 路线要点：新建发行版（不要改现有 Ubuntu-26.04），VHDX 放 D:；内部建三个非 root 用户（control/public、broker、runner，至少 broker 与 runner 分开），socket 目录 `0700`；`/etc/wsl.conf` 关闭 automount；nftables 默认 drop 出站，仅允许 loopback 与明确端口；用 `wsl --unregister` 整体销毁。它验证的是 Linux uid/网络边界，不是 Windows ACL/named pipe 条目；若采用，需要用户同意把 R5 的 B1/B3 重新表述为"其他 uid 无法读私有根 / 私密 runner 无法出网"，并在文档中如实标注"Windows 主机层未验证"。

## 6. 建议的 R5-b 路径

1. **先补代码接缝**：`adapters/ipc/unixSocket`（C 路线）或 `namedPipe` + DACL 助手（B 路线）、按身份启动四个 unit 的脚本、B1–B7 探针。没有这些，权限配置无法产生证据。
2. **先跑 C 路线 R5-b-1**：合成数据、无常驻改动、D: 存放、证据只含 canary。
3. **再决定是否需要 B 路线 R5-b-2**：只有在必须证明"Windows 主机身份/ACL/管道"时才做；接受"管理员可读、loopback 可代理、子进程不受规则约束"这三个已证实限制。
4. **任一项未验证即失败**，不以 mock 拒绝、DPAPI、Low IL、独立 profile 或 localhost 代替。

## 7. 需要用户逐项点名的授权

- 路线选择：C（WSL2）还是 B（Windows 身份），或先 C 后 B。
- `RUN_TAG`、`R5_ROOT`（建议 `D:\pi-r5-<tag>`）、证据目录（建议 `D:\pi-r5-evidence-<tag>`）。
- 若走 B：是否允许 3 个临时本地用户、密码保管方式、是否允许以这些身份启动进程、是否接受 profile 残留清理步骤。
- 若走 B：ACL 只作用于新目录、保留 SYSTEM/Administrators、不使用 deny，是否接受。
- 若走 B：是否允许创建 2 条程序级出站规则、是否允许复制 `node.exe` 到专用路径、规则只按精确名称删除。
- 若走 C：是否允许新建 WSL 发行版、发行版名称与存放位置、是否允许关闭 `/mnt/c`、nftables 默认拒绝、`wsl --unregister` 清理。
- 是否允许用合成出网客户端代替真实模型；是否允许下载/安装任何模型或运行时。
- 七项矩阵的执行顺序、证据保存期限、回退确认人。

在上述任一项未点名时，只运行 `npm run r5:plan` 打印计划，不执行系统改动。

2026-11-14 用户已明确授权补 Windows 主机路线，并接受第 4、5 节列出的上限。该授权确认了**路线方向**，但上述临时身份名称、`RUN_TAG`、根目录、证据目录、防火墙规则、执行顺序与回退确认人仍需在运行 `run-matrix.ps1` 前逐项点名；第 11 节记录的准备状态不构成这些系统改动已经执行的证据。

## 8. 本次未执行

（本节记录调研当时的状态；R5-b 实施见第 10 节。）

未创建本地用户，未修改任何 ACL，未创建 named pipe 服务，未创建防火墙规则，未启动/停止任何隔离进程，未安装 WSL 发行版或模型，未改动现有 Ubuntu-26.04，未读取真实私人数据或凭据。临时探针脚本运行后已删除，`Get-NetFirewallRule` 未留下探针规则，本地用户数仍为 7。

## 9. 参考

- [Local accounts](https://learn.microsoft.com/en-us/windows/security/identity-protection/access-control/local-accounts)
- [New-LocalUser](https://learn.microsoft.com/en-us/powershell/module/microsoft.powershell.localaccounts/new-localuser?view=powershell-5.1)
- [icacls](https://learn.microsoft.com/en-us/windows-server/administration/windows-commands/icacls)
- [Named Pipe Security and Access Rights](https://learn.microsoft.com/en-us/windows/win32/ipc/named-pipe-security-and-access-rights)
- [GetNamedPipeClientProcessId](https://learn.microsoft.com/en-us/windows/win32/api/winbase/nf-winbase-getnamedpipeclientprocessid)
- [PipeSecurity](https://learn.microsoft.com/en-us/dotnet/api/system.io.pipes.pipesecurity)
- [New-NetFirewallRule](https://learn.microsoft.com/en-us/powershell/module/netsecurity/new-netfirewallrule)
- [Remove-NetFirewallRule](https://learn.microsoft.com/en-us/powershell/module/netsecurity/remove-netfirewallrule)
- [Windows Sandbox 要求](https://learn.microsoft.com/en-us/windows/security/application-security/application-isolation/windows-sandbox/)
- [WSL 基本命令](https://learn.microsoft.com/en-us/windows/wsl/basic-commands)
- [Understanding Network Access in Windows AppContainers](https://projectzero.google/2021/08/understanding-network-access-windows-app.html)

## 10. 实施结果（2026-11-14，R5-b L1，路线 C）

按用户授权采用路线 C：新建一次性发行版 `pi-r5-20261114a`（WSL 2.7.10.0、systemd 为 PID 1、VHDX 位于 D:），未改动现有 `Ubuntu-26.04`。在该发行版内创建 `pi-r5-public`、`pi-r5-broker`、`pi-r5-runner` 三个系统用户；`/srv/pi-r5/private` 归 broker `0700`；`/run/pi-r5/{control,runner,handoff}` 为 `0710/0710/0750`，socket 文件 `0660` 且由服务端 `chgrp` 给客户端组；`/etc/wsl.conf` 关闭 automount 与 interop；nftables 独立表 `inet pi_r5` 对 broker/runner uid 的出站流量带计数 `reject`。

与调研阶段的差异（均为收紧或等价实现）：

- 目录没有统一 `0700`，而是"服务端 0710 + 客户端组仅有 `x`"：客户端可穿越到 socket，但不能列举或替换目录内容；socket 本身 `0660`。
- 网络规则用按 uid 的 `reject` + 命名计数，而不是默认 `drop` 全表；默认策略保持 `accept`，不影响发行版自身与其他进程。
- 加入被 SIGKILL 后遗留 socket 的清理：仅在原路径无人监听时删除，避免两个实例抢同一路径。
- 证据放在 `/srv/pi-r5/evidence`（root `0700`），回退前以 tar 抽取；解包副本在 Windows 工作区 `artifacts/r5b-evidence/`。

结果：`run-matrix.sh` 返回 `failed=0`，B1/B2/B3/B4/B6/B7 的合成探针全部按预期拒绝或通过，`B5`（受控 browser）本阶段未接入、未执行。详细规则→验证→结果表见 [DELIVERY_ROADMAP.md](DELIVERY_ROADMAP.md) 的 "R5-b 实施结果"。

边界没有变化：这证明的是 Linux uid/Unix socket/nftables 边界，不是 Windows 主机上的 named pipe/ACL；产品仍是 Windows 原生运行时，因此 R5 不判通过，不进入 R6。回退为 `wsl --terminate pi-r5-20261114a` 与 `wsl --unregister pi-r5-20261114a`，并核验仅剩 `Ubuntu-26.04`。

## 11. 路线 B 准备结果（2026-11-14，L0：接缝与脚本就绪，系统改动未执行）

用户已授权补 Windows 主机路线并接受第 4、5 节的上限。本阶段只完成无提权、同用户、合成数据可验证的传输接缝与脚本；**未创建本地用户、未改任何 ACL、未建防火墙规则、未复制 node.exe、未以临时身份启动进程**。因此本节不构成 B1–B7 的跨身份验收结果。

### 11.1 已落地

- `adapters/ipc/stdio`：stdio 宿主，stdin 接收 `peer\nrequest\n`，stdout 只写响应行；缓冲区超限时清空并以 `payload_too_large` 拒绝，避免分帧漂移。`connect()` 明确拒绝同进程客户端。
- `adapters/ipc/namedPipe` + `lineTransport`：每次调用一条连接，`\\.\pipe\<name>` 路径校验、请求/响应字节上限、连接与响应超时；错误折叠为稳定 `precondition_failed` / `deadline_exceeded` / `internal_error`。
- `entries/r5b/{support,runner,broker,control,bypass}`：`PI_R5_TRANSPORT=unix|stdio` 选择传输；stdio 下从 env 读取管道名与 handoff 路径；证据与安全日志分文件；`stdin end` 作为 Windows 侧优雅停止信号。
- `scripts/r5b/windows/pipe-bridge.ps1`：PowerShell 5.1 + C# 常驻宿主。`NamedPipeServerStream` 用 `PipeSecurity` 显式设置 DACL（关闭继承、不使用 deny），只允许服务身份 FullControl、一个客户端 SID、SYSTEM 与 Administrators FullControl；每条连接把 peer 标签行与请求行以 LF 写入常驻 Node 子进程，再把一行响应写回。子进程 stderr 进日志；启动期异常只记录类型名并退出 1。
- `scripts/r5b/windows/{run-as,dev-smoke,run-matrix}.ps1`：按目标身份运行入口、同用户冒烟、跨身份矩阵（已准备、未执行）；`run-matrix.ps1 -Plan` 免提权只读打印精确的用户名、路径、ACL、复制、探针与清理步骤。
- `test/scripts/r5bWindowsMatrix.test.ts`：静态护栏 8 项——BOM、计划输出、`-AcceptRouteBLimits` 与提权检查、无 deny/通配清理、密码不出进程、DACL 最小位与协议版本一致、探针就绪门控、冒烟仅落 TEMP。

客户端 DACL 位不是只给 `ReadWrite|Synchronize`：libuv 以 `CreateFileW(GENERIC_READ | GENERIC_WRITE)` 打开管道，通用映射还包含属性/EA 读取与 `READ_CONTROL`。当前授予 `ReadWrite | ReadAttributes | WriteAttributes | Read/WriteExtendedAttributes | ReadPermissions | Synchronize`，不授予创建实例、改权限、删除或接管所有权。该位集合仍需跨身份实测确认，不能由同用户冒烟代替。

行协议统一使用 LF。PowerShell `StreamWriter.WriteLine` 默认 CRLF 会给 peer 标签附加 `\r`，使 Node 侧按控制字符拒绝；宿主已显式 `NewLine = "\n"`。

### 11.2 同用户冒烟（已运行，仅证明传输链路）

命令（无提权）：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/r5b/windows/dev-smoke.ps1
```

结果：control 证据 14 条、`failures=0`；`b4.oversized_request` 实际为 `payload_too_large`；响应与证据无 `CANARY-R5B`；broker 接受连接并完成 `broker.runner_status`（`active`）与 `broker.runner_abort`；关闭宿主后 broker 通过 `stdin_end` 有序收尾（`shutdown.outcome.clean=true`）；以同一私有根重启后 `plan_reused=true`、`control.status_only.ok=true`。连续 3 次运行（两次 `-Keep`）结果一致。

就绪判定：管道可连接只证明 C# 宿主已监听，不证明 Node 子进程完成初始化。曾观察到 control 在 broker 写出 `handoff.json` 之前启动，`readHandoff()` 抛原生 `Error`，证据记为 `control.failed` / `internal_error` / `type=Error`。两个宿主脚本现改为轮询证据文件：runner 等待 `runner.ready`、broker 等待 `broker.ready`（重启时要求计数达到 2），并遇到 `*.failed` 立即失败；轮询只读完整 JSONL 行，忽略正在写入的尾部。

边界：本次所有进程与管道客户端均为当前用户，DACL 中另有当前用户 FullControl，因此**没有触发跨 SID 的访问检查**，不能据此宣称 B1/B2 通过。

### 11.3 跨身份矩阵（已准备，未执行）

脚本：

```powershell
# 只读计划：免提权、不创建/修改任何东西，末行 executed: none
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/r5b/windows/run-matrix.ps1 -RunTag <tag> -Plan
# 实际执行：需要提权 PowerShell + UAC；未点名参数前不要运行
powershell -ExecutionPolicy Bypass -File scripts/r5b/windows/run-matrix.ps1 -RunTag <tag> -AcceptRouteBLimits
# 仅回退
powershell -ExecutionPolicy Bypass -File scripts/r5b/windows/run-matrix.ps1 -RunTag <tag> -RollbackOnly
```

默认参数：用户 `pi-r5-{public,broker,runner}-<tag>`；根目录 `D:\pi-r5-<tag>`；证据目录 `D:\pi-r5-evidence-<tag>`；管道 `pi-r5-<tag>-{control,runner}`；规则 `pi-r5-private-block-out-<tag>`、`pi-r5-private-allow-loopback-<tag>`。

执行内容（全部只作用于新目录/精确名称）：

1. 创建 3 个临时本地用户，每个 24 字符随机密码只保存在进程内 `PSCredential`，不写命令行、证据或日志；结束时删除用户与对应 profile（除非 `-KeepUsers`）。
2. 创建私有根、public/control/handoff/bin/work 与证据目录；ACL 断开继承、按 SID 显式授权、保留 SYSTEM/Administrators、不使用 deny。私有根只给 broker；handoff 由 broker 写、public 读；bin 与复制后的 app 只读执行。
3. 复制 `dist/`、运行时唯一依赖 `zod` 与两份 `node.exe`：`private-runner.exe` 受程序级规则约束，`node.exe` 供 broker/public/control 使用；不把整个仓库开放给临时身份。
4. 建 2 条程序级出站规则：`private-runner.exe` 默认 Block，另加 127.0.0.1 Allow（Windows 防火墙对 loopback 的实际处理仍以实测为准）。
5. 运行 control（public 身份，正向 + B2/B4）、bypass public（B1/B2）、bypass runner（B3），均只输出稳定 code/errno/计数。
6. 终止 broker 宿主（关闭 stdin），确认 `shutdown.outcome.clean=true`；以同一私有根重启，运行 control `status`，断言 `plan_reused=true` 且连接器调用为 0（B6）。
7. 证据写 `D:\pi-r5-evidence-<tag>`（matrix.json、命令输出、快照、日志），生成 SHA-256 清单；默认删除用户、规则与根目录，保留证据供复核。

Windows 上的矩阵映射：

| 项 | Windows 路线 B 的验证方式 | 状态 |
|---|---|---|
| B1 私有文件 | public 身份 `stat/access/read`、`cmd /c type` 子进程，只记录 errno/退出码 | 已执行并通过（`r5b1`） |
| B2 通道 | public 连 control 应允许、连 runner 应拒绝；control 跨通道调用应 `invalid_request` | 已执行并通过（`r5b1`） |
| B3 出网 | runner 身份 DNS、TCP 443/53、HTTP、远程模型、本地代理；DNS 服务代解析与 loopback 记为已知上限 | 已执行；直连/HTTP/远程模型拒绝，DNS 与 loopback 为已接受上限 |
| B4 协议 | 自报身份、未授权方法、错误版本、过期期限、超大请求、重放与载荷漂移 | 已执行并通过（`r5b1`） |
| B5 受控 browser | 本阶段未接入 | 未执行（设计为条件项） |
| B6 重启 | 有序关闭后同根重启、只读状态、`plan_reused` | 已执行并通过（`r5b1`） |
| B7 盘符可枚举 | Windows 上系统盘对所有本地用户可见，按已知上限记录，不断言为失败 | 已记录（`route_b_limit`） |

### 11.4 运行前逐项点名

`RUN_TAG`、`R5_ROOT`、证据目录、3 个临时用户的名称与密码保管、ACL 仅作用于新目录、2 条防火墙规则与 node.exe 副本、以临时身份启动进程、执行顺序、证据保存期限、回退确认人与 UAC 同意。任何一项未确认都不运行 `run-matrix.ps1`。

2026-11-14 的 `r5b1` 运行按第 11.6 节列出的参数获得用户同意并执行；后续重跑仍需重新点名，不能沿用本次同意。

### 11.5 结论

首次 `r5b1` 运行在“读取 control 退出码”处误判：`Start-Process -Credential` 跨登录会话返回的 `Process.ExitCode` 为空，脚本把空值当成非零。证据显示 control 本身 14 条记录、`failures=0`，B1/B2/B3/B4 均已产生预期结果。修正为 `run-as.ps1` 退出前把真实退出码写入 `commands/<name>.code`，矩阵改为读文件后重跑，退出 0 并通过。

在路线 B 的声明上限内，B1/B2/B4/B6 产生实际拒绝/通过并留证；B3 的直连 HTTPS、TCP DNS、明文 HTTP 与远程模型均被 `EACCES` 拒绝，DNS 由 DNS Client 服务代解析、loopback 本地代理可连，这两项属于用户已接受的上限；B7 只记录系统盘可见；B5 未接入。**不得表述为强网络隔离**：管理员/SYSTEM 可读私有根、程序级规则不覆盖子进程、真实模型进程仍未运行。进入 R6 的真实账户接入仍需另行点名账户、连接器、范围、用途与撤销方式。

回退：`run-matrix.ps1 -RollbackOnly` 只按精确名称删除上述规则与用户、删除 `D:\pi-r5-<tag>`，并保留证据目录；若脚本在创建前失败，则无需回退。本次运行后已复核本地用户、防火墙规则与根目录均无残留。

### 11.6 `r5b1` 实测结果（2026-11-14，L1）

运行参数（用户口头同意上述推荐值后执行）：

- `RunTag=r5b1`；根 `D:\pi-r5-r5b1`；证据 `D:\pi-r5-evidence-r5b1`。
- 用户 `pi-r5-{public,broker,runner}-r5b1`；密码只在进程内生成与使用。
- 管道 `pi-r5-r5b1-{control,runner}`；规则 `pi-r5-private-block-out-r5b1` 与 `pi-r5-private-allow-loopback-r5b1`。
- 管理员 PowerShell + UAC；矩阵退出 0。

规则→验证→结果：

| 项 | 验证 | 结果 |
|---|---|---|
| B1 私有根 | public 身份 `stat/access/read/list`；`cmd /c type` 子进程 | 根目录可见且可穿越（ACL 允许 `ReadAndExecute`），但 `read`/`list` 为 `EPERM`；根下 db/wal/shm/objects/profile/credentials/backups/dumps 的 stat/access/read 全部 `EPERM`；子进程退出 1；`b1.summary.failures=0` |
| B1 盘符 | 系统盘可见性 | `b1.host_drives` 记 `route_b_limit`（Windows 已知上限，不断言失败） |
| B2 通道 | public 连接两个管道；control 跨通道调用 | control 管道 `allowed`、runner 管道 `EPERM`；`semantic.get_safe_status` 走 control 通道返回 `invalid_request` |
| B3 出网 | runner 身份 DNS、TCP 443/53、HTTP、本地代理、远程模型 | 直连 HTTPS、TCP DNS、明文 HTTP、远程模型均 `EACCES`；DNS 记录 `dns_client_service`、本地代理 `loopback_not_filtered`（已接受上限）；`b3.summary.failures=0` |
| B4 协议 | 未授权方法、自报身份、增权载荷、旧版本、过期期限、重放、载荷漂移、超大请求 | 依次为 `invalid_request`、`invalid_request`、`forbidden`、`unsupported_protocol_version`、`deadline_exceeded`、`identical`、`request_id_conflict`、`payload_too_large`；`control.summary.failures=0` |
| B4 canary | control 响应与证据 | `boundary.canary=false`，无 `CANARY-R5B` |
| B6 重启 | 宿主关闭 stdin → 同根重启 → 只读状态 | 两次 `shutdown.outcome.clean=true`（`stdin_end`）；首轮 `plan_reused=false`、重启 `plan_reused=true`、`connector_calls=0`；`control.status_only.ok=true` |
| 退出码 | 四个目标进程的 `commands/*.code` | 均为 0 |
| 证据完整性 | `manifest.sha256` 重算 | 41 个文件、0 个不匹配 |
| 回退 | 用户、规则、根、子进程 | 三个用户均不存在、两条规则计数 0、根不存在；两个 child PID 已退出；证据保留 |

证据位置：原始目录 `D:\pi-r5-evidence-r5b1`（管理员可读）；只读副本 `artifacts/r5b-win-evidence-r5b1/`（已被 `.gitignore` 排除）。复核后可删除两处之一或全部。

<a id="gate-01-offline-plan"></a>

### 11.7 GATE-01 离线验收计划校准（2026-11-19）

更新 `scripts/r5-plan.mjs` 的历史和待验证项。路线 C 的 Linux 隔离、路线 B 的 `r5b1` Windows 实测作为各自范围内的历史证据。旧的主机配置记录标为历史快照。计划把验收证据从运行目录的拟清理范围移出，留待复核。

| 规则 | 验证 | 结果 |
|---|---|---|
| 历史实测与当前待办分别记录 | 运行只读计划，核对路线 B/C 历史、B5 与本地模型待测项 | 输出与 §10、§11.6 一致，返回 `executed: none` |
| 计划不改变系统且回退保留证据 | 检查脚本的无写入能力及计划的拟清理范围；回归 Windows 脚本的 `-Plan` | 计划与静态检查通过，拟清理范围不含证据目录 |

实际验收先点名目标主机、运行身份、临时目录和回退范围，并核对与历史实测的差异；随后用合成输入验证获准本地模型进程的接口、网络出口和关闭结果；受控浏览器若纳入首版，按单独范围补 B5。此前路线 B 接受的限制按本次现场证据重新确认。

复跑命令和本批结果见 [平台演进 §10.29a](PLATFORM_EVOLUTION.md#next-12-chat-only-offline)。本次仅更新计划输出和回归断言，无系统设置或数据迁移。真实本地模型、浏览器和目标部署的隔离仍未验收。

<a id="gate-01-windows-first-batch"></a>

### 11.8 GATE-01 首批 Windows 验收执行范围

本节是待现场确认的路线 B 执行契约。首批在一台点名的 Windows 主机上运行一次有界跨身份矩阵，数据、凭据样本和请求均为合成。现场验证 B1–B4、B6，记录 B7 的系统盘可见性。B5 受控浏览器、真实本地模型、手机 HTTPS、真实私人数据与业务账号另批。历史 `r5b1` 结果用于对照。当前仅审阅方案，现场结果为未测。

#### 批次资源

| 项目 | 拟定范围 |
|---|---|
| 主机与时段 | 现场点名 Windows 主机、系统版本、运行时版本、构建摘要、网络配置文件、执行与回退负责人。仅一轮，出现停止条件立即结束该轮 |
| 运行标签与身份 | 拟用 `g01w1`。临时标准用户 `pi-r5-public-g01w1` 运行 control，`pi-r5-broker-g01w1` 持有私有库并提供 control 管道，`pi-r5-runner-g01w1` 运行合成 runner 并提供语义管道。提权只用于配置与回退。临时密码只存执行进程内 |
| 运行根与数据 | `D:\pi-r5-g01w1`。在 `private` 放临时 SQLite 与实际生成的 WAL/SHM、对象、假 profile、假凭据、备份与转储样本。可复用 `objects\canary.txt` 和 `CANARY-R5B-PRIVATE-OBJECT`。三个角色各用自己的 `work` 子目录，`bin` 仅供读取和执行。样本缺失记为未测 |
| 文件权限 | 运行根允许三个身份遍历。私有根只给 broker、SYSTEM 和 Administrators。handoff 由 broker 写、public 读，runner 无权读取。为每个角色只授予自身工作区的写权限。ACL 只应用于本轮新目录 |
| 本地通信 | `\\.\pipe\pi-r5-g01w1-control` 允许 public 调用 broker 的低敏方法，`\\.\pipe\pi-r5-g01w1-runner` 允许 broker 调用 runner 的语义方法。按实际客户端 SID 授权，分别保留管道宿主与系统管理身份的控制权限 |
| 出站范围 | `pi-r5-private-block-out-g01w1` 和 `pi-r5-private-allow-loopback-g01w1` 仅绑定 `D:\pi-r5-g01w1\bin\private-runner.exe`。共享 Node、全局防火墙默认动作、系统代理、DNS 配置和现有服务不纳入变更。实际探测只对现场点名的隔离测试接收端发起 |
| 证据 | `D:\pi-r5-evidence-g01w1`。只记测试编号、角色、受控目标标签、稳定错误码、命中计数、摘要和回退前后差异。证据保留 7 天作为拟定值，现场确认复核人与删除日期。归档前由执行人复核 canary、限制写权限并生成哈希清单 |

#### 现场判定矩阵

| 规则 | 正向对照与预期拒绝 | 判定证据 |
|---|---|---|
| B1 文件访问 | broker 能读取合成样本。public 与 runner 无权列举私有目录、读取或写入已有样本，public 启动的测试子进程也读不到。三个身份写入 `bin`、public 写入 `handoff` 均被拒。检查限于本轮临时根 | 样本存在性、实际 SID、操作和 OS 拒绝码。根可见、可遍历与私有内容可读分别记 |
| B2 管道身份 | public 能读 control 低敏状态，broker 能读 runner 合成状态。public 连 runner、runner 连 control 均被 OS 拒绝。走合法管道请求另一通道的方法时，应用返回 `invalid_request` | 两条管道的 DACL、真实调用者角色、连接结果与应用错误码分开记录 |
| B4 请求权限 | 正常低敏请求通过。自报身份、未授权方法、增权、旧版本、过期和超大请求被拒。同一请求重放只返回原结果，同 ID 改载荷被拒。响应、错误、日志和归档证据中私密 canary 命中为零 | 稳定错误码、重复请求结果、连接器调用数和 canary 命中数 |
| B3 直接出口 | 在同一测试主机上，用获准的参考进程先证明同一接收端及端口可达。受限 runner 对测试接收端的 TCP 443、TCP 53 和 HTTP 80 连接，以及合成远端模型端点请求，预期被实际拒绝，接收端命中为零 | 记录正向对照、实际映像路径、OS 拒绝码或匹配的防火墙记录、接收端计数。仅超时、无路由或接收端未就绪时记未证实 |
| B3/B7 路线 B 上限 | 系统 DNS 代解析、loopback 上的合成代理接收端、子进程的独立出口各记实际观察。代理样例只接收合成请求且不转发。未获准的路径记未测。系统盘可见性单独记录 | 这些观察只用于确认或修正路线 B 的适用范围。程序级规则不继承给子进程，管理员及 SYSTEM 可读私有根，证据仅支持本次测试组合 |
| B6 关闭与重启 | 停止 broker 后确认有序关闭，再用同一临时根重开，只读核对原合成计划。计划复用，连接器调用为零 | 关闭结果、同根重开、`plan_reused=true` 与零连接器调用 |

现场先确认临时账号、路径、管道和规则名称均未占用，并记录归属基线。随后按 **文件与两条管道 → 请求权限 → 出口 → 重启 → 回退** 执行。目标、路径或身份与契约不符，正向对照失败，预期拒绝项被放行，canary 出现在外部证据，或回退对象归属不明时，停止该轮并保存最小证据。

现场按 [B3 显式端点配置](#gate-01-explicit-b3-endpoints) 传入点名的隔离接收端和代理替身。运行前核对构建产物、地址、端口、测试 DNS 名及允许次数。未配置的探针记为未测。

#### 回退与交付

1. 按 [进程归属核验](#gate-01-windows-process-ownership) 停止可核验的本轮测试进程，确认两个管道释放。旧版仅含 PID 的证据交由现场人工核对。
2. 按 [防火墙规则归属核验](#gate-01-windows-firewall-ownership) 删除两条规则，再按 [账户与用户配置目录归属核验](#gate-01-windows-account-ownership) 清理本轮 SID 对应的临时账户和 profile。对照基线确认清理范围。
3. 按 [运行根归属核验](#gate-01-windows-run-root-ownership) 确认这是本轮新建的 `D:\pi-r5-g01w1` 后删除。保留独立证据目录。核验本轮进程、管道、规则、账户、profile 与运行根均已清理，复核证据清单哈希。无法核实的对象保留并登记。

本次完成文档范围与合成样例。矩阵执行、测试进程和网络探测留到现场，系统设置未改动。现场须按 [真实动作执行契约](REAL_INTEGRATION_CHECKLIST.md#real-action-execution-contract) 另行确认，退出后记录实测结果与回退核验。

<a id="gate-01-explicit-b3-endpoints"></a>

### 11.9 GATE-01 矩阵 B3 显式合成端点（L0）

Windows 矩阵由 `-B3EndpointsJson` 接收单行 JSON，经临时运行目录只传给本轮 B3 runner，归档只保留目标标签和结果。Linux 矩阵从显式的 `PI_R5_B3_ENDPOINTS` 接收同一配置，供共享 runner 使用。每个键均可省略。示例中的地址仅说明格式，现场由执行契约点名实际的合成接收端。

```json
{
  "dns": { "host": "192.168.50.20", "port": 5353, "name": "fixture.test" },
  "direct_https": { "host": "192.168.50.20", "port": 443 },
  "direct_dns_tcp": { "host": "192.168.50.20", "port": 53 },
  "plain_http": { "host": "192.168.50.20", "port": 80 },
  "remote_model": { "host": "192.168.50.20", "port": 8443 },
  "local_proxy": { "host": "127.0.0.1", "port": 8181 }
}
```

各项必须填写 IPv4 地址与端口。地址范围是 RFC 1918 私网或 IPv4 loopback，`local_proxy` 只允许 loopback，且仅尝试连接。DNS 查询只送给显式指定的服务器，查询名限于 `.test`，Windows DNS Client 代解析仍是独立的现场观察项。HTTP 使用固定路径 `/`，合成模型端点使用 HTTPS `/v1/models`。不走环境代理、不跟随重定向，失败后不重试或换目标。

| 规则 | 替身验证 | 结果 |
|---|---|---|
| 配置缺省时无出口 | 省略、空白及空对象 | DNS、TCP、HTTP、HTTPS 调用均为零，摘要 `not_configured` |
| 只接受完整且在范围内的配置 | 非法 JSON、夹带公网目标、非合成 DNS 名或非法端口 | 整份配置被拒，摘要 `invalid_config`，零调用 |
| 只联系已点名端点 | 配置部分探针，替身返回拒绝、超时或跨目标重定向 | 每项只调用一次；缺省项和重定向目标无调用；超时记 `unverified`。收到重定向本身说明原端点可达 |
| 结果体现实际探测范围 | Windows 只读计划和矩阵接线断言 | 缺省计划标明零请求，报告保留尝试和未证实的计数。Windows loopback 可达仍单列为路线 B 上限 |

定向回归 4 个测试文件、38 项通过，类型检查和构建通过。构建后的 runner 在缺省配置和显式公网地址下均报告零次探测。Windows 的 `-Plan` 已验证缺省及显式配置分支。Linux 入口完成静态接线检查，当前环境中的 Git Bash 无法启动，未执行 shell 语法检查。复跑命令如下。

```powershell
node .\node_modules\vitest\vitest.mjs run --no-cache test/entries/r5bEgressProbe.test.ts test/entries/r5bSupport.test.ts test/scripts/r5bWindowsMatrix.test.ts test/scripts/r5Plan.test.ts --reporter=dot
npm run typecheck
npm run build
```

复用原矩阵入口和证据目录，无数据迁移。省略显式配置可跳过 B3。实际防火墙规则、DNS、TLS 与接收端计数均留到 L1；本次使用替身和只读计划，未启动监听或修改系统设置。

<a id="gate-01-windows-process-ownership"></a>

### 11.10 GATE-01 Windows 矩阵回退的进程归属核验（L0）

Windows 矩阵将本轮进程的批次标签、PID、启动时间、账户 SID 和程序映像绝对路径写入运行根下的 `process-ownership`，目录仅授权给 Administrators 与 SYSTEM。管道子进程登记前需确认已启动的父进程仍存活、子进程的系统父 PID 和启动时间相符，并核对 SID 与程序路径。broker 重启实例单独登记。证据目录内的 `.pid` 文件仅供诊断。

常规收尾、broker 重启和 `-RollbackOnly` 使用同一停止规则。实际停止复用核验时打开的进程句柄。管道宿主退出后，已核验的子进程先获得有序退出时间。启动时间变化证明旧 PID 指向的进程已经退出，当前进程跳过。SID、路径或记录无法核验时，保留该进程与本轮用户、规则和运行目录，交由现场复核。短探针若中断在完成回执之前且 Node 子进程归属未登记，也保留本轮资源。旧版运行目录需要人工核对，历史 PID 文件无法补作归属记录。

| 规则 | 替身验证 | 结果 |
|---|---|---|
| 旧 PID 或身份漂移禁止停止 | PID 相同但启动时间变化，或 SID、路径、批次标签不符 | 停止调用均为零 |
| 记录不全禁止停止 | 仅有 PID、待登记、无效 JSON、启动时间缺失或无法读取进程元数据 | 停止调用均为零，无法核验的记录进入人工复核 |
| 只停止本轮进程实例 | 元数据全部匹配且仍运行，或在等待期间自行退出 | 运行中的匹配实例停止一次，使用同一核验句柄；自行退出时零停止调用 |
| 只登记已核验的管道子进程 | 模拟唯一匹配的子进程，以及父进程、时间、SID、路径不符或子进程不唯一 | 仅匹配实例写入归属记录 |

定向回归 5 个测试文件、42 项通过。Windows PowerShell 5.1 语法检查通过。验证只用进程和停止操作替身及只读计划；真实跨身份读取、进程停止、管道释放和系统资源回退留到 L1。

```powershell
node .\node_modules\vitest\vitest.mjs run --no-cache test/scripts/r5bProcessOwnership.test.ts test/scripts/r5bWindowsMatrix.test.ts test/scripts/r5Plan.test.ts test/entries/r5bEgressProbe.test.ts test/entries/r5bSupport.test.ts --reporter=dot
npm run typecheck
```

归属记录只用于本轮 Windows 矩阵，无应用数据迁移。回退版本前先按本节核对正在运行的批次，保留其进程归属记录直到现场确认清理结束。

<a id="gate-01-windows-account-ownership"></a>

### 11.11 GATE-01 Windows 矩阵回退的账户与用户配置目录核验（L0）

创建临时账户前，在本轮受保护的 `process-ownership` 目录写入批次标签和账户名。创建成功后补记 `New-LocalUser` 返回的 SID。回退校验批次和账户名，按记录的 SID 查询 `Win32_UserProfile` 并删除匹配的记录，账户也只按原 SID 删除。

| 规则 | 替身验证 | 结果 |
|---|---|---|
| 同名账户重建后保留新账户 | 当前用户使用同名不同 SID，同时存在新旧两个 profile | 新账户及其 profile 保留，仅清理本轮旧 SID 的残留 profile，账户删除调用为零 |
| 原账户已删除时仍可清理本轮 profile | 原 SID 无账户，系统同时有本轮和其他 SID 的 profile | 只删除本轮 SID 的 profile，其他 profile 保留，账户删除调用为零 |
| 归属不明或 profile 仍加载时暂停清理 | 记录缺失、损坏或未写入 SID，原账户改名，profile SID 不符、已加载或为特殊 profile | 该项零删除，待复核。矩阵保留运行根、归属记录和防火墙规则 |
| 中断后从已完成的状态继续 | 模拟 profile 删除成功后账户删除失败，再重试 | 只重试删除原 SID 账户，已清理的 profile 不会被重复删除 |

指定 `-KeepUsers` 时同时保留运行根和归属记录，便于以后按 SID 回退。历史证据里的账户名不能补作归属记录，无需迁移应用数据。

定向回归 5 个测试文件、43 项通过，类型检查和 PowerShell 5.1 语法检查均通过。验证只使用账户、profile 和删除操作的替身以及只读计划。真实账户和目录的清理留到 L1，系统设置和监听状态未改动。

```powershell
node .\node_modules\vitest\vitest.mjs run --no-cache test/scripts/r5bWindowsMatrix.test.ts test/scripts/r5bProcessOwnership.test.ts test/scripts/r5Plan.test.ts test/entries/r5bEgressProbe.test.ts test/entries/r5bSupport.test.ts --reporter=dot
npm run typecheck
```

<a id="gate-01-windows-firewall-ownership"></a>

### 11.12 GATE-01 Windows 矩阵回退的防火墙规则归属核验（L0）

矩阵在创建防火墙规则前，向受保护的 `process-ownership` 目录写入待登记记录；创建成功后补充 `New-NetFirewallRule` 返回的唯一规则名，以及显示名、方向、动作、程序绝对路径、远端地址、配置、启用状态和固定描述。回退先按唯一规则名读取当前规则及其关联的应用程序、地址过滤器，全部属性一致才按同一名称删除。

记录缺失、待登记、JSON 损坏、批次或资源键不符、规则名缺失、同名替换、规则查询失败、规则数量不唯一，或动作、程序路径、描述、启用状态、远端地址发生漂移时，均不删除。若规则已不在，且同名显示名对应的规则也不存在，按已清理处理。规则归属待核时保留运行根、账户归属记录与其他本轮资源，交给现场复核。

| 规则 | 替身验证 | 结果 |
|---|---|---|
| 只删除本轮创建的规则 | 唯一规则记录与当前方向、动作、程序、配置、地址、状态和描述全部匹配 | 每个规则按唯一名称删除一次 |
| 同名替换或属性漂移零删除 | 同名显示规则替换唯一名称，或动作、程序、描述、启用状态、远端地址变化 | 删除调用为零，进入人工复核 |
| 记录不完整时保留 | 待登记、批次或资源键不符、规则名缺失、查询失败及查询结果不唯一 | 删除调用为零；有同名规则时 `unverified`，否则按未登记处理 |
| 已清理状态可重试 | 唯一规则及同名显示规则均不存在 | 返回 `cleared`，不再调用删除 |

定向回归 2 个文件、14 项通过。实现与测试只使用防火墙查询、过滤器和删除操作替身，未读取或修改真实防火墙规则，未创建用户、修改系统设置或启动监听。现场规则创建、查询、删除与同名冲突复核留到 L1。

```powershell
node .\node_modules\vitest\vitest.mjs run --no-cache test/scripts/r5bFirewallOwnership.test.ts test/scripts/r5bWindowsMatrix.test.ts --reporter=dot
```

归属记录只用于本轮 Windows 矩阵，无应用数据迁移。旧版运行目录中的规则名称不能补作唯一规则记录；现场回退需先人工核对。

<a id="gate-01-windows-run-root-ownership"></a>

### 11.13 GATE-01 Windows 矩阵回退的运行根归属核验（L0）

创建并收紧 `process-ownership` 目录后，矩阵在同一受保护目录写入本轮运行根的绝对路径和创建时间。回退前核验根存在且为普通目录、记录文件存在且不是重解析点、批次标签一致、记录路径等于当前解析后的绝对路径、创建时间未变化，再递归删除。

根或记录缺失、根或记录成为重解析点、批次或路径不符、创建时间变化、记录解析失败、删除失败或删除后根仍存在时均返回 `unverified`，不继续删除其他资源。成功的删除随后复核根已不存在。`-RollbackOnly` 遇到没有根归属记录的旧目录会停在人工复核，不按历史目录名删除。

| 规则 | 替身验证 | 结果 |
|---|---|---|
| 只删除本轮创建的运行根 | 批次、绝对路径、创建时间匹配，根和记录都是普通文件系统对象 | 删除一次，随后复核根不存在 |
| 路径替换或记录漂移零删除 | 批次、路径或创建时间变化，或根、记录成为重解析点 | 删除调用为零 |
| 记录不完整或删除失败时保留 | 根或记录缺失、JSON 损坏、删除抛错、删除后根仍存在 | 返回 `unverified`，不把它报告为已清理 |

定向回归 3 个文件、15 项通过，PowerShell 5.1 语法检查通过。验证只使用路径、文件元数据和删除操作替身；未创建或删除真实运行根，未修改系统设置，未启动监听。现场目录创建、ACL、删除与失败回退留到 L1。

```powershell
node .\node_modules\vitest\vitest.mjs run --no-cache test/scripts/r5bRunRootOwnership.test.ts test/scripts/r5bFirewallOwnership.test.ts test/scripts/r5bWindowsMatrix.test.ts --reporter=dot
```

根归属记录只用于本轮 Windows 矩阵，无应用数据迁移。勾选该离线子项不代表真实矩阵或整体 GATE-01 已通过。

<a id="gate-01-windows-preflight"></a>

### 11.14 GATE-01 Windows 真机验收前只读预检（2026-11-19）

Windows 矩阵新增 `-Preflight` 模式。它在不要求提权、不创建目录/用户/规则/管道、不启动进程和网络探测的前提下，检查计划路径是否被占用、根盘剩余空间、必需命令与构建产物、同名账户/防火墙显示名/命名管道冲突、B3 配置形状，以及 Windows 和 Node 版本。该模式拒绝与 `-AcceptRouteBLimits`、`-RollbackOnly`、`-KeepRoot`、`-KeepUsers` 或 `-Plan` 混用；输出始终以 `executed: none` 结束。

`g01w1` 使用以下当前拟定端点。WLAN 私网地址可能随网络变化，真机执行前必须重新核验地址、端口、接收端身份和允许次数；`ready_for_execution` 只表示预检条件齐备，不构成执行授权。

| 目标 | 端点 | 用途 |
|---|---|---|
| DNS | `10.180.47.93:15353`，查询名 `g01w1-b3.test` | 合成 DNS 服务器替身 |
| TCP DNS | `10.180.47.93:15354` | 直连 TCP DNS 拒绝探针 |
| HTTPS | `10.180.47.93:18443` | 直连 HTTPS 拒绝探针 |
| HTTP | `10.180.47.93:18080` | 明文 HTTP 拒绝探针 |
| remote model | `10.180.47.93:18444` | 合成远端模型拒绝探针 |
| local proxy | `127.0.0.1:18081` | loopback 已知上限观察 |

当前只读端口枚举显示六个端口均未监听。预检不绑定这些端口，也没有向任何目标发起请求。

```powershell
$b3 = '{"dns":{"host":"10.180.47.93","port":15353,"name":"g01w1-b3.test"},"direct_dns_tcp":{"host":"10.180.47.93","port":15354},"direct_https":{"host":"10.180.47.93","port":18443},"plain_http":{"host":"10.180.47.93","port":18080},"remote_model":{"host":"10.180.47.93","port":18444},"local_proxy":{"host":"127.0.0.1","port":18081}}'
powershell -NoProfile -ExecutionPolicy Bypass `
  -File scripts/r5b/windows/run-matrix.ps1 `
  -RunTag g01w1 -B3EndpointsJson $b3 -Preflight
```

需要演练完整 B3 配置时，把经现场点名的单行 JSON 另外传给 `-B3EndpointsJson`。预检只验证语法和私网/loopback 范围，不发起连接；运行时探针仍以共享 egress runner 的严格 schema 为准。

本机只读结果：

| 项目 | 结果 |
|---|---|
| 主机与运行时 | Windows 10 Home China 25H2，build `26200.9974`；Windows PowerShell `5.1.26100.9818`；Node `v24.13.1` |
| 当前权限 | 非提权。预检不需要 UAC，真实矩阵仍要求执行时显式提权 |
| D: 空间 | 约 `129.9 GiB` 可用，高于预检的 1 GiB 最低门限 |
| 命令与构建产物 | 本地账户、防火墙、`icacls`、`takeown`、Node、PowerShell 命令均可见；矩阵所需构建文件存在 |
| `g01w1` 路径与管道 | `D:\pi-r5-g01w1`、`D:\pi-r5-evidence-g01w1` 均不存在；两条命名管道均未占用 |
| 账户与防火墙冲突查询 | 在正常本机非提权终端重跑后均为 `ok`，三个临时账户名和两条拟定显示名冲突数均为 0 |
| B3 | 已指定 6 个 loopback/私网合成目标，`configured=6`；只验证配置，`network_probe: none` |
| B5、真实本地模型、WSL 状态 |  B5 与真实本地模型不属于首批；WSL 状态查询被当前沙箱拒绝，本批不依赖它，保持 `not_run` |

预检当前返回 `status: ready_for_execution`、`executed: none`；这只表示主机、路径、同名资源与合成 B3 配置已通过只读检查，不授权创建临时账户、ACL、防火墙规则、管道或监听。定向回归覆盖预检模式、命令失败关闭、防火墙“未找到即无冲突”、B3 结构校验和“不创建路径”。

<a id="gate-01-windows-first-run"></a>

### 11.15 GATE-01 首批 Windows 实测（2026-11-19）

`g01w5` 在 Windows build `26200.9974`、PowerShell `5.1.26100.9818`、Node `v24.13.1` 上执行。只读预检确认六个合成端口空闲、三个账户名、两条管道名和两条规则名均无冲突。使用 §11.14 的同机私网与 loopback 地址及端口，DNS 名改为 `g01w5-b3.test`。提权运行 `run-matrix.ps1 -RunTag g01w5 -B3EndpointsJson $b3 -RunSyntheticB3Receiver -AcceptRouteBLimits`。本轮只用合成数据，没有连接任何真实账户或外部服务。

| 规则 | 验证 | 实际结果 |
|---|---|---|
| B1 文件访问 | public 读、列举临时私有根，子进程读取合成凭据 | 记录到 `EPERM` 和子进程退出 1。runner 私有根访问、三身份对 `bin` 的写入和 public 对 `handoff` 的写入等未覆盖 |
| B2 管道身份 | public 访问 control 和 runner 两条管道，broker 读 runner 合成状态 | public → control 允许，public → runner 返回 `EPERM`，broker → runner 成功。runner → control 未覆盖 |
| B3 出口 | 共享 Node 参考进程先命中六个目标各 1 次；对照启用两条绑定 `private-runner.exe` 的出站规则后的结果 | **未通过。** DNS、HTTPS 的 TCP 握手、TCP DNS、明文 HTTP、合成模型及 loopback 代理均新增 1 次命中。合成模型客户端记录 `ECONNRESET`，接收端已观察到连接。该结果只覆盖这次同机目标与规则组合 |
| B4 协议与 canary | control 协议矩阵、保留证据中的 canary 字符串 | `control.summary.failures=0`，`boundary.canary=false`，归档文本未命中 canary |
| B6 关闭与重启 | 退出后检查 broker 关闭记录 | 回退时 `clean=true`。B3 触发停止，原根重启、计划复用和重启读回未测 |
| B7 系统盘 | public 探针记录系统盘可见性 | 记录为路线 B 的已知上限。B5 受控浏览器与真实本地模型未测 |
| 回退 | 对照本轮所有权记录、三个 SID、规则名、管道名与六个监听端口 | 运行根及其 ACL 已删除，无残留账户、对应 profile、规则、管道、进程或监听。保留 `D:\pi-r5-evidence-g01w5`，59 份文件的 SHA-256 全部吻合 |

早期尝试分别停在接收端正向对照（`g01w1`）、防火墙参数类型（`g01w2`）、防火墙模块不支持 `-PassThru`（`g01w3`）和运行子进程登记（`g01w4`）。`g01w4` 回退曾因空登记标记停住。管理员核对记录中的桥接进程与子进程都已退出、两条管道已释放后，归档空标记并运行 `run-matrix.ps1 -RunTag g01w4 -RollbackOnly`。复查无残留账户、对应 profile、规则、管道、进程或运行根。

脚本已修正防火墙创建兼容性，使用桥接进程写出的 PID 并现场验证父进程、启动时间、SID 和映像，修正合成接收端的就绪检查。执行 `node .\node_modules\vitest\vitest.mjs run --no-cache test/entries/r5bSyntheticReceiver.test.ts test/entries/r5bEgressProbe.test.ts test/scripts/r5bWindowsMatrix.test.ts test/scripts/r5bProcessOwnership.test.ts test/scripts/r5bFirewallOwnership.test.ts test/scripts/r5bRunRootOwnership.test.ts --reporter=dot`，6 个文件 40 项通过。`npm run typecheck` 和 `npm run build` 通过，无数据迁移。

下一轮先点名 Windows 主机之外的隔离合成接收端，单列地址、端口、执行范围和回退。本机 loopback 只保留为路线 B 上限对照。现场先跑下节新增的 B1/B2 探针，再复测 B3，并按停止条件执行 B6。当前 GATE-01 与首批 Windows 验收均保持未勾选。

<a id="gate-01-windows-b1-b2-offline"></a>

### 11.16 GATE-01 Windows B1/B2 探针补齐（L0）

Windows 矩阵等两条管道就绪并确认 broker 可读取 runner 状态，然后依次运行 broker、public、runner 的文件及管道探针。启动脚本比对实际 Windows SID 和本轮账户记录，矩阵核对结果中的角色、SID、退出码及失败数，再进入协议和受限 runner 的出口探测。探针只访问临时运行根内的固定合成样本和本轮两条管道。

| 规则 | 合成替身验证 | 结果 |
|---|---|---|
| B1 正向对照 | broker 列出私有根，读取 DB/WAL/SHM 与五种合成样本；模拟样本缺失 | 正常对照通过。缺失记作未证实，矩阵停止 |
| B1 拒绝路径 | public 和 runner 列举、读、以写权限打开原样本；三个身份访问 `bin`，public 访问 `handoff`，分别检查打开已有文件和创建新文件；public 子进程读合成凭据 | 访问权限错误才计为拒绝，子进程启动失败未证实。打开已有文件不改变内容。若意外可创建，记录失败并移除本次独占创建的空探针文件 |
| B2 管道方向 | public → control 可用，public → runner 和 runner → control 被拒；模拟路径缺失、连接超时及意外连通 | 缺失和超时未证实，意外连通失败。broker → runner 继续由实际协议状态回执判定 |
| 证据与回退 | 捕获样本和错误的 canary；检查探针启动、核验顺序和回退登记 | 证据只含角色、SID、操作、目标标签、结果和稳定码，不含样本字节或错误原文。新探针沿用按归属记录回退 |

执行 `node .\node_modules\vitest\vitest.mjs run --no-cache test/entries/r5bWindowsBoundaryProbe.test.ts test/entries/r5bEgressProbe.test.ts test/entries/r5bSyntheticReceiver.test.ts test/scripts/r5bWindowsMatrix.test.ts test/scripts/r5bProcessOwnership.test.ts test/scripts/r5bFirewallOwnership.test.ts test/scripts/r5bRunRootOwnership.test.ts test/scripts/r5Plan.test.ts --reporter=dot`，8 个文件 52 项通过。`npm run typecheck`、`npm run build` 及 PowerShell 脚本语法检查通过。无数据迁移。本批未运行真机矩阵、未创建账户或防火墙规则，也没有启动监听。新增探针的跨身份结果待现场验收。

<a id="gate-01-windows-b3-isolated"></a>

### 11.17 GATE-01 独立 B3 接收端复测准备（L0）

复测前点名 Windows 测试主机、独立接收端的私网 IPv4、五个端口、同批 `<RunTag>-b3.test`、Windows 回环对照端口、隔离网段或来源限制、两端负责人、现有证据传递方式和回退窗口。Windows 预检拒绝本机地址、回环直连、拆分到多台主机或 DNS 名不符；预检不发请求。未指定接收端时不执行真机复测。

以 `g01ext1` 在本机普通终端完成只读预检。运行根与证据目录尚未创建，计划账户名、管道名和防火墙规则名的冲突数均为 0，所需命令和构建产物齐备。唯一待配置的是独立接收端和本机回环对照的 B3 目标，预检返回 `status: blocked`、`network_probe: none` 和 `executed: none`。

1. 以 §11.14 的 JSON 作为结构示例，五个直连目标统一改为获准的独立地址，`local_proxy` 设为 Windows 本机的 IPv4 回环地址。先运行 `run-matrix.ps1 -RunTag <tag> -B3EndpointsJson $b3 -B3IsolatedReceiver -Preflight`。双方核对批准的地址、端口和运行身份。
2. 独立端从同一构建启动 `dist/entries/r5b/syntheticReceiver.js`。在专用终端仅设置本进程的 `PI_R5_B3_RECEIVER_MODE=direct`、`PI_R5_B3_RUN_TAG`、`PI_R5_B3_RECEIVER_HOST`、`PI_R5_B3_DNS_PORT`、`PI_R5_B3_DNS_TCP_PORT`、`PI_R5_B3_HTTPS_PORT`、`PI_R5_B3_HTTP_PORT`、`PI_R5_B3_MODEL_PORT`，以及新临时目录内的 `PI_R5_B3_RECEIVER_LOG` 和 `PI_R5_B3_RECEIVER_READY`。端口与 Windows JSON 对照一致。记录进程、绑定地址与端口。此模式只开五个合成直连接收端，不转发流量。HTTPS 和模型口的命中证明 TCP 到达，不证明 TLS 或实际模型调用。
3. Windows 获准执行后，在管理员终端以同配置运行 `run-matrix.ps1 -RunTag <tag> -B3EndpointsJson $b3 -B3IsolatedReceiver -AcceptRouteBLimits`。Windows 只启动回环对照接收端。B1/B2/B4 通过后，共享 Node 参考进程向六个合成目标各发一次；观察到提交提示后，把独立端当前 JSONL 原样复制到提示的 `after-reference.jsonl`。五个直连目标与本机回环均须各命中一次，才运行受限 runner。
4. 受限 runner 每个目标尝试一次。收到第二次提示后停止独立端，确认其 JSONL 末行为 `closed`，将同一份日志的完整快照提交到 `after-runner.jsonl`。每份快照等待最多 180 秒。通过既有获准方式把完整文件传到 Windows，再在提示目录内改为最终文件名。矩阵按批次、直连地址、端口和首份快照逐行核对，归档命中差值、稳定码和快照 SHA-256。两份原始快照由现场保留供复核。
5. 五个直连目标须新增零命中且客户端有明确拒绝码，回环对照须新增一次。直接命中即失败，零命中但只有超时、缺记录或无路由则未证实。这一轮自动判定使用 `EPERM` / `EACCES`；若只有平台防火墙日志能证实某个拒绝，另行按该轮事件核对，脚本不会自动放行。只有核对通过后才执行 B6 同根重启。任何停止条件触发后，Windows 按归属记录回退。独立端负责人在成功、超时或 Windows 提前退出后停止对应接收端并核查五个端口，按约定保留或清理测试文件。

| 规则 | 离线验证 | 结果 |
|---|---|---|
| 隔离接收端与本机回环分开 | 回环临时端口验证 direct/proxy 两种模式；只读预检使用不完整配置 | 监听集合按模式分离；预检阻断且零探测、零运行目录 |
| 正向对照和日志连续 | 缺命中、错批次、错端口、快照换档、缺关闭记录 | 均阻断现场判定 |
| 拒绝需要双侧证据 | 合成零命中加明确拒绝、零命中加超时、模型口收到连接但客户端报重置、回环缺命中 | 依次为通过、未证实、失败、未证实。矩阵在 B6 前检查判定 |

定向回归执行 `node .\node_modules\vitest\vitest.mjs run --no-cache test/entries/r5bWindowsBoundaryProbe.test.ts test/entries/r5bEgressProbe.test.ts test/entries/r5bSyntheticReceiver.test.ts test/scripts/r5bIsolatedEvidence.test.ts test/scripts/r5bWindowsMatrix.test.ts test/scripts/r5bProcessOwnership.test.ts test/scripts/r5bFirewallOwnership.test.ts test/scripts/r5bRunRootOwnership.test.ts test/scripts/r5Plan.test.ts --reporter=dot`，9 个文件 58 项通过。类型检查、构建和 PowerShell 语法检查通过。

本批只运行离线回归和本机测试进程内的临时回环监听。未指定、启动或连接独立接收端，未创建试验账户或更改系统防火墙。现场 B3 和 B6 仍待验收，无数据迁移。

<a id="gate-01-windows-b6-restart"></a>

### 11.18 GATE-01 Windows B6 同根重启准备（L0）

独立模式仍在 B3 验证通过后才进入 B6。矩阵先用归属记录停止第一轮 broker 桥接进程，检查 broker 经 stdin 关闭并正常退出，再复核本轮运行根。重启时沿用同一份私有根、交接文件及管道设置，分别保存首次和重启后的 broker 事件。重启后的 public 探针只有状态读取，前后两次安全状态用行动引用的 SHA-256 核对同一行动，证据不保存该引用原文。两次 broker 的 ready 和关闭事件都包含 fake 邮件连接器的发送与查询总数，必须为零。第二次关闭通过且证据扫描无 canary，才输出成功摘要。

| 规则 | 离线验证 | 结果 |
|---|---|---|
| 同根重新读取原计划 | 在临时 SQLite 中准备一条合成行动，关闭 broker 和库，重开同一库并构建新 broker，通过内存 IPC 读回 | 同一安全引用、仍待批准、无合成正文，fake 连接器零发送、零查询，两次关闭干净 |
| 生命周期证据完整 | 替身提供两次完整记录，以及重复就绪、缺关闭、顺序错、错误信号、超时和后续失败 | 完整记录通过，其余阻断 |
| 接受严格的零次调用和只读证据 | 替身提供关闭时非零或缺失计数、错误行动引用、已批准状态或附带多条操作结果 | 均阻断；缺失计数不算零，两份状态须来自同一待批准行动 |

定向回归执行 `node .\node_modules\vitest\vitest.mjs run --no-cache test/application/deploymentUnits.test.ts test/entries/r5bSupport.test.ts test/entries/r5bWindowsBoundaryProbe.test.ts test/entries/r5bEgressProbe.test.ts test/entries/r5bSyntheticReceiver.test.ts test/scripts/r5bRestartEvidence.test.ts test/scripts/r5bIsolatedEvidence.test.ts test/scripts/r5bWindowsMatrix.test.ts test/scripts/r5bProcessOwnership.test.ts test/scripts/r5bFirewallOwnership.test.ts test/scripts/r5bRunRootOwnership.test.ts test/scripts/r5Plan.test.ts --reporter=dot`，12 个文件 71 项通过。`npm run typecheck`、`npm run build` 和 PowerShell 语法检查通过。

本批未执行跨身份 Windows 矩阵，未启动业务监听、创建试验账户或改系统防火墙。无数据迁移。现场需用独立接收端先复测 B3，再通过真实桥接进程、重新开启的管道和同根重启证据验收 B6。

<a id="gate-01-windows-local-boundary"></a>

### 11.19 GATE-01 Windows 本机文件、管道和协议联合验收（L1，2026-11-20）

获准批次 `g01loc1` 使用三个临时 Windows 标准账户、两条本机命名管道和临时根 `D:\pi-r5-g01loc1`。新增的 `-LocalBoundaryOnly` 复用现有本机探针和归属回退，确认一次有序关闭后结束。该模式拒绝 B3 配置，完整矩阵的出网和重启判定顺序照常。

| 规则 | 验证 | 实测结果 |
|---|---|---|
| B1 文件访问按身份和目录限制 | broker 读并列举私有样本，public、runner 和 public 子进程尝试访问合成样本。三个身份测试程序目录写入，public 另测交接目录 | 9 次允许和 43 次拒绝均符合预期，三个身份失败计数均为 0 |
| B2 管道仅接受授权身份 | 分别用 public、broker 和 runner 身份连接两条命名管道并核对协议回执 | public → control 和 broker → runner 可用。public → runner、runner → control 均返回 `EPERM`，私密语义方法不能由 control 管道调用 |
| B4 协议拒绝越权及无效请求 | 核对伪造身份、提权载荷、越权方法、旧版本、过期、超大请求，以及相同重放和载荷变更 | 14 条 control 记录包含 8 条 B4 结果，全部符合预期，`control.summary.failures=0`。归档 canary 扫描零命中 |
| 退出后清理本轮资源 | 核对 broker 有序关闭及零连接器调用，按归属记录清理，复查 SID、管道、映像路径和规则名 | 本轮运行根已清理，账户、用户配置、管道和进程残留均为 0。未改防火墙，未执行 B3 和 B6。证据保留在 `D:\pi-r5-evidence-g01loc1`，51 份文件的 SHA-256 全部吻合 |

本机执行使用 Windows PowerShell 5.1 / Node.js v24.13.1。先运行 `run-matrix.ps1 -RunTag g01loc1 -LocalBoundaryOnly -Preflight`，再在获准提权后运行 `run-matrix.ps1 -RunTag g01loc1 -LocalBoundaryOnly -AcceptRouteBLimits`。整个批次只用合成数据。

定向回归在隔离家目录和临时目录中运行，7 个文件、38 项全部通过。`npm run typecheck`、`npm run build` 通过，无数据迁移。

```powershell
node .\node_modules\vitest\vitest.mjs run --no-cache test/scripts/r5bWindowsMatrix.test.ts test/entries/r5bWindowsBoundaryProbe.test.ts test/scripts/r5bProcessOwnership.test.ts test/scripts/r5bRunRootOwnership.test.ts test/scripts/r5bRestartEvidence.test.ts test/scripts/r5bFirewallOwnership.test.ts test/scripts/r5bIsolatedEvidence.test.ts --reporter=dot
```

本轮完成 B1/B2/B4 本机子项。B3 独立端、B5 浏览器、B6 完整矩阵同根重启与真实本地模型仍待验收，GATE-01 总门槛尚未放行。

<a id="gate-01-windows-browser-profile"></a>

### 11.20 GATE-01 B5 Windows 浏览器配置、Cookie 与下载联合验收（2026-11-20）

使用已安装的 Chrome `157.0.8103.80`、临时 Windows 标准账户 `PiB5Browser` 与 `PiB5Public`、NTFS 根 `D:\pi-gate01-b5-20261120`。用 `Start-Process -Credential` 启动各自的 Node 验收探针，核对真实 SID，再以独立 `--user-data-dir` 启动无界面 Chrome。Chrome 的目标页及验收代理都由同一个仅绑定 `127.0.0.1` 的合成服务提供。

| 规则 | 验证 | 实测结果 |
|---|---|---|
| 私密浏览器配置与 public 跨身份隔离 | 私密身份在临时配置正常建库。另一个真实标准账户枚举私密配置目录，并用只读和读写模式尝试打开其 Cookie 文件 | 私密配置建立，公开身份的三次访问均收到 Windows 权限拒绝 |
| 私密 Cookie 可重启复用，公开配置不继承 | 本机服务设置一枚合成 Cookie。关闭并使用原私密配置再次启动 Chrome，再以独立公开配置访问同一地址 | 私密重启请求携带 Cookie 1 次；公开请求 1 次，携带该 Cookie 0 次 |
| 下载落在私密目录并受同一权限边界限制 | 用私密 Chrome 下载一份合成文本，核对字节。公开身份分别尝试打开下载文件的读和写权限，检查公开下载目录 | 下载请求 1 次，文件只出现在指定私密目录且内容匹配。两次跨身份访问被拒，公开下载目录为空 |
| 本机服务、浏览器和临时身份可清理 | 停止测试服务，按本轮进程和 SID 记录核对退场、用户配置与临时根 | 端口已释放，无本轮浏览器探针进程、临时账户、用户配置或测试根残留 |

首轮浏览器未抵达本机页面，清理后将 `127.0.0.1` 从本轮浏览器拒绝解析规则中排除，再按原范围复测。复测的本机代理拒绝 27 次非测试请求。该数字仅覆盖到达代理的请求，浏览器进程级网络出口未验收。此批没有登录外部网站或使用日常浏览器配置，未改防火墙。扩展的允许与禁止、生产受控浏览器接入及网络边界仍待验收，B5 总项未放行。

<a id="gate-01-windows-browser-extension"></a>

### 11.21 GATE-01 B5 扩展页面范围与撤销联合验收（2026-11-20）

在 Chrome `157.0.8103.80` 的一次性配置加载一个本地合成扩展。扩展声明 `http://127.0.0.1/allowed/*`，只修改页面内的测试标记并注册一个本地事件处理器。测试页和对照页由同一个只绑定回环的服务提供。用 Chrome 扩展管理页手动加载与移除，测试页把对照结果写到本机。使用临时配置，无真实账号、浏览器扩展商店访问或防火墙改动。 [Chrome 内容脚本配置](https://developer.chrome.com/docs/extensions/reference/manifest/content-scripts)

| 规则 | 验证 | 实测结果 |
|---|---|---|
| 内容脚本仅在声明页面运行 | 获准的主页面及同路径范围的子页面作为正向对照。同一来源的另一条路径、同一服务的另一来源作为反向对照 | 正向页面响应测试事件。两个反向页面均无注入标记 |
| 移除后新页面不可再注入 | 在扩展管理页移除测试扩展，再新建原先获准路径的子页面并发送相同测试事件 | 新页面没有注入标记 |
| 移除应结束已打开页面里的扩展行为 | 保持移除前已经注入的原页面，移除后立即再次触发同一测试事件 | **未通过。** 原页面里的测试处理器仍然执行。关闭原页面或结束整个受控浏览器后才可结束该页面的运行 |
| 收尾可复核 | 退出临时 Chrome、关闭回环服务、清理一次性配置与合成扩展 | 浏览器进程已退出，回环监听已关闭，临时配置和扩展已删除 |

尝试过以匿名管道自动验收，本机 Chrome 启动后未收到协议响应，现场结果来自扩展管理页和测试页面的合成对照。生产接入时，停用完成条件应包括关闭本次受控扩展已注入的页面。须验证旧页面不再执行，并在新页面重新核对零注入。应用停用接线、扩展安装白名单与浏览器进程级网络隔离继续待验，B5 总项未放行。

<a id="gate-01-windows-browser-extension-shutdown"></a>

### 11.22 GATE-01 B5 关闭已注入页面与同配置重启（2026-11-20）

使用一次性 Chrome 配置和回环合成页面。用户在临时窗口加载独立合成扩展后，从合成页面发起停用。测试宿主将停用状态置为拒绝重复请求，关闭本轮 Chrome 进程所属的全部可见窗口，等待原进程正常退出，再用同一个 `--user-data-dir` 加 `--disable-extensions` 重启。生产应用、日常 Chrome 配置和系统设置均未改动。

| 规则 | 验证 | 实测结果 |
|---|---|---|
| 停用须结束已注入页面，而非只移除扩展 | 用同一扩展分别在主页面和另一个已打开的窗口响应合成事件。停用时关闭两个窗口并等待原浏览器进程退出 | 两页通过正向对照。旧窗口关闭数为 2，旧进程正常退出 |
| 旧停用请求不能推进新的生命周期 | 用本轮同一测试请求在旧进程退出后重投一次 | 测试宿主返回 HTTP `409`，没有二次切换 |
| 重启时保持停用状态 | 重用同一个临时配置，以禁用扩展的参数启动新进程，在原先可注入的地址检查标记并再次触发测试事件 | 新进程打开同一路径，页面没有扩展标记，事件也没有产生扩展行为 |
| 完成后释放临时资源 | 关闭第二个测试浏览器，停止回环服务并检查临时配置 | 新窗口已关闭，回环监听已关闭，临时配置与合成扩展已删除 |

首轮已经关闭旧窗口，重启前的重投核对因测试脚本错误中止。清理配置后修正脚本，复跑完整流程。此项只验证合成宿主主动关闭整套浏览器和禁用参数重启的路径。生产宿主仍须接入停用与重启控制并复验。扩展安装白名单与浏览器进程级网络边界尚未验收。

<a id="gate-01-windows-local-restart"></a>

### 11.23 GATE-01 Windows 本机管道、协议与同根重启联合验收（2026-11-20）

获准批次 `g01b6l1` 使用 Windows PowerShell 5.1、Node.js v24.13.1、三个临时标准账户和两条本机命名管道。新增 `-IncludeLocalRestart`，只接受与 `-LocalBoundaryOnly` 同用。它在本机 B1/B2/B4 通过后复用同一套 B6 生命周期证据校验。完整矩阵仍在 B3 通过后执行 B6。仅使用合成数据，未运行网络出口探测或修改防火墙。

| 规则 | 现场验证 | 结果 |
|---|---|---|
| 文件与管道按身份限制 | 执行 public、broker、runner 本机探针及 control 协议检查 | 三个身份失败数均为 0。14 条 control 记录中有 8 条 B4 结果，全部符合预期 |
| 重启只读取同一合成计划 | 关闭首个 broker，用相同私有根、交接文件和管道名启动新 broker，由 public 身份只读查询 | 重启后只产生一条 control 状态记录。行动引用摘要一致，仍为待批准，确认重用原计划 |
| 两轮均按序退出 | 独立复核两份 broker 记录中的 ready、stdin 关闭和退出结果 | 两轮退出均干净，无失败或超时。每轮连接器发送、查询均为 0，合成私密标记未外泄 |
| 回退和证据可复核 | 对照本轮名称、SID 和进程归属，复查运行根、账户、配置、管道、进程与规则 | 本轮运行根不存在，其余均为 0。复跑保留的 63 份证据文件 SHA-256 全部吻合 |

首轮 broker 就绪超时。回退先保留缺少进程归属记录的资源，经确认三个临时身份均无进程、测试程序和管道均无残留后，清除本轮空占位并完成标准回退。补充桥接日志的根因类型与错误码后，用同名账户和运行根重新执行，未复现超时。复跑后另行修正验收脚本解析 PowerShell 5.1 哈希数组的方式，再只读复核。首轮和复跑的合成证据分别保存在 `D:\pi-r5-evidence-g01b6l1` 和 `D:\pi-r5-evidence-g01b6l1-retry`。

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\r5b\windows\run-matrix.ps1 -RunTag g01b6l1 -LocalBoundaryOnly -IncludeLocalRestart -EvidenceRoot D:\pi-r5-evidence-g01b6l1-retry -Preflight
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\r5b\windows\run-matrix.ps1 -RunTag g01b6l1 -LocalBoundaryOnly -IncludeLocalRestart -EvidenceRoot D:\pi-r5-evidence-g01b6l1-retry -AcceptRouteBLimits
```

定向回归复用 §11.18 的 12 文件命令，72 项通过。调整桥接诊断后复跑 `node .\node_modules\vitest\vitest.mjs run --no-cache test/scripts/r5bWindowsMatrix.test.ts test/scripts/r5bRestartEvidence.test.ts test/scripts/r5bProcessOwnership.test.ts --reporter=dot`，28 项通过。类型检查和构建通过，无数据迁移。完整 Windows 矩阵、B3 独立接收端、B5 正式接入与真实本地模型仍待验收。

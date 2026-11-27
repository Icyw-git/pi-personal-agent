# R5-b Windows 命名管道宿主（路线 B）。
#
# Node 不能为自己创建的命名管道设置自定义 DACL，因此由本脚本用 C# 创建
# 管道：显式 DACL 只允许服务身份、一个客户端 SID、SYSTEM 与 Administrators。
# 每条连接按顺序转发「peer 标签行 + 请求行」给常驻 Node 子进程，
# 并把 stdout 的一行响应写回。Node 的 stdout 只承载协议响应。
#
# 调用方负责：以目标 unit 身份启动本脚本、传入该 unit 的 PI_R5_* 环境变量，
# 以及停止时依据 ChildPidFile 清理子进程（TerminateProcess 不会执行 finally）。

[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$PipeName,
  [Parameter(Mandatory = $true)][string]$ClientSid,
  [Parameter(Mandatory = $true)][string]$NodeExe,
  [Parameter(Mandatory = $true)][string]$EntryScript,
  [Parameter(Mandatory = $true)][string]$LogPath,
  [Parameter(Mandatory = $true)][string]$ChildPidFile,
  [string]$EnvFile = ""
)

$ErrorActionPreference = "Stop"

if ($PipeName.Length -lt 1 -or $PipeName.Length -gt 200 -or $PipeName.Contains("\")) {
  throw "invalid pipe name"
}
foreach ($path in @($NodeExe, $EntryScript)) {
  if (-not (Test-Path -LiteralPath $path -PathType Leaf)) {
    throw "missing file: $path"
  }
}
# 提前验证 SID 形状，避免 Add-Type 之后才在 Run 里失败。
$null = New-Object System.Security.Principal.SecurityIdentifier($ClientSid)

# 环境变量按行传入，避免 Start-Process 的数组/引号二次解析。
$envPairs = @()
if ($EnvFile.Length -gt 0) {
  if (-not (Test-Path -LiteralPath $EnvFile -PathType Leaf)) {
    throw "missing env file: $EnvFile"
  }
  foreach ($line in Get-Content -LiteralPath $EnvFile -Encoding UTF8) {
    $trimmed = $line.Trim()
    if ($trimmed.Length -eq 0 -or $trimmed.StartsWith("#")) {
      continue
    }
    if ($trimmed -notmatch "^[A-Za-z_][A-Za-z0-9_]*=") {
      throw "invalid env line"
    }
    $envPairs += $trimmed
  }
}

$source = @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.IO.Pipes;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text;
using System.Threading;

public static class PipeBridge
{
    private const int MaxPeerChars = 128;
    private const int MaxRequestChars = 64 * 1024;

    // 传输层在转发前拒绝超限请求；request_id 用与 ipcProtocol 相同的占位。
    // 协议版本必须与 src/contracts/ipc.ts 的 IPC_PROTOCOL_VERSION 一致。
    private const string TooLargeEnvelope =
        "{\"protocol_version\":1,\"request_id\":\"invalid\",\"ok\":false,\"code\":\"payload_too_large\",\"invalid_fields\":[]}";

    private static readonly object Gate = new object();

    public static void Run(
        string pipeName,
        string clientSid,
        string nodeExe,
        string entryScript,
        string logPath,
        string childPidFile,
        string[] envPairs)
    {
        PipeSecurity security = BuildSecurity(clientSid);
        ProcessStartInfo start = new ProcessStartInfo(nodeExe, "\"" + entryScript + "\"");
        start.UseShellExecute = false;
        start.RedirectStandardInput = true;
        start.RedirectStandardOutput = true;
        start.RedirectStandardError = true;
        start.CreateNoWindow = true;
        start.StandardErrorEncoding = new UTF8Encoding(false);
        start.StandardOutputEncoding = new UTF8Encoding(false);
        foreach (string pair in envPairs)
        {
            int index = pair.IndexOf('=');
            if (index > 0)
            {
                start.EnvironmentVariables[pair.Substring(0, index)] = pair.Substring(index + 1);
            }
        }

        Process child = Process.Start(start);
        if (child == null)
        {
            throw new InvalidOperationException("child did not start");
        }
        File.WriteAllText(childPidFile, child.Id.ToString(), new UTF8Encoding(false));

        StreamWriter log = new StreamWriter(logPath, true, new UTF8Encoding(false));
        log.AutoFlush = true;
        child.ErrorDataReceived += delegate(object sender, DataReceivedEventArgs args)
        {
            if (args.Data != null)
            {
                lock (Gate)
                {
                    log.WriteLine(args.Data);
                }
            }
        };
        child.BeginErrorReadLine();
        child.StandardInput.AutoFlush = true;
        // 行协议统一用 LF；Windows 默认 CRLF 会让 peer 标签带 CR 而被拒绝。
        child.StandardInput.NewLine = "\n";

        NamedPipeServerStream server = CreateServer(pipeName, security);
        Thread monitor = new Thread(delegate()
        {
            child.WaitForExit();
            // 子进程退出后唤醒阻塞在 WaitForConnection 的主循环。
            try { server.Dispose(); }
            catch { }
        });
        monitor.IsBackground = true;
        monitor.Start();

        try
        {
            while (true)
            {
                try
                {
                    server.WaitForConnection();
                }
                catch (ObjectDisposedException)
                {
                    break;
                }
                NamedPipeServerStream current = server;
                server = CreateServer(pipeName, security);
                ThreadPool.QueueUserWorkItem(delegate(object state)
                {
                    Handle((NamedPipeServerStream)state, child, log);
                }, current);
            }
        }
        finally
        {
            try { server.Dispose(); } catch { }
            try
            {
                if (!child.HasExited)
                {
                    child.Kill();
                    child.WaitForExit(3000);
                }
            }
            catch { }
            log.Dispose();
        }
    }

    private static void Handle(NamedPipeServerStream current, Process child, StreamWriter log)
    {
        try
        {
            using (current)
            using (StreamReader reader = new StreamReader(current, new UTF8Encoding(false), false, 4096, true))
            using (StreamWriter writer = new StreamWriter(current, new UTF8Encoding(false), 4096, true))
            {
                writer.AutoFlush = true;
                writer.NewLine = "\n";
                bool oversize;
                string peer;
                string request;
                try
                {
                    peer = ReadLineBounded(reader, MaxPeerChars, out oversize);
                    if (peer == null)
                    {
                        // 就绪探测或已放弃的连接：connect 后直接关闭。
                        return;
                    }
                    request = ReadLineBounded(reader, MaxRequestChars, out oversize);
                }
                catch (IOException)
                {
                    return;
                }
                catch (ObjectDisposedException)
                {
                    return;
                }
                if (request == null)
                {
                    if (oversize)
                    {
                        WriteQuietly(writer, TooLargeEnvelope);
                    }
                    return;
                }

                try
                {
                    lock (Gate)
                    {
                        if (child.HasExited)
                        {
                            throw new InvalidOperationException("child exited");
                        }
                        child.StandardInput.WriteLine(peer);
                        child.StandardInput.WriteLine(request);
                        string response = child.StandardOutput.ReadLine();
                        if (response == null)
                        {
                            throw new InvalidOperationException("child closed stdout");
                        }
                        writer.WriteLine(response);
                    }
                }
                catch (IOException error)
                {
                    // 客户端中途断开不应终止整个宿主；子进程退出由 monitor 处理。
                    lock (Gate)
                    {
                        log.WriteLine("bridge.client_disconnect " + error.GetType().Name);
                    }
                }
            }
        }
        catch (IOException error)
        {
            // 就绪探测/放弃连接在释放命名管道时也可能抛 IOException；
            // 这是客户端行为，不终止宿主。
            lock (Gate)
            {
                log.WriteLine("bridge.disconnect " + error.GetType().Name);
            }
        }
        catch (ObjectDisposedException)
        {
        }
        catch (Exception error)
        {
            lock (Gate)
            {
                log.WriteLine("bridge.error " + error.GetType().Name);
            }
            try
            {
                if (!child.HasExited)
                {
                    child.Kill();
                }
            }
            catch { }
            Environment.Exit(1);
        }
    }

    private static void WriteQuietly(StreamWriter writer, string line)
    {
        try
        {
            writer.WriteLine(line);
        }
        catch (IOException)
        {
        }
        catch (ObjectDisposedException)
        {
        }
    }

    private static string ReadLineBounded(StreamReader reader, int maxChars, out bool oversize)
    {
        oversize = false;
        StringBuilder line = new StringBuilder();
        while (true)
        {
            int value = reader.Read();
            if (value < 0)
            {
                return line.Length == 0 ? null : line.ToString();
            }
            char c = (char)value;
            if (c == '\n')
            {
                return line.ToString();
            }
            if (c == '\r')
            {
                continue;
            }
            if (line.Length >= maxChars)
            {
                oversize = true;
                // 丢弃到行尾，保持连接/子进程两侧的帧边界不漂移。
                while (true)
                {
                    int discard = reader.Read();
                    if (discard < 0 || discard == '\n')
                    {
                        return null;
                    }
                }
            }
            line.Append(c);
        }
    }

    private static PipeSecurity BuildSecurity(string clientSid)
    {
        PipeSecurity security = new PipeSecurity();
        // 去掉继承的 Everyone/Anonymous，只保留下面显式列出的身份。
        security.SetAccessRuleProtection(true, false);
        HashSet<string> seen = new HashSet<string>();
        AddRule(security, WindowsIdentity.GetCurrent().User, PipeAccessRights.FullControl, seen);
        // libuv 用 CreateFileW(GENERIC_READ | GENERIC_WRITE) 打开管道，
        // 通用映射还包含属性/EA 读取与 READ_CONTROL；缺少这些位会在访问检查
        // 阶段直接 ACCESS_DENIED。这里显式授予所需位，但不授予创建实例、
        // 改权限、删除或接管所有权。
        AddRule(
            security,
            new SecurityIdentifier(clientSid),
            PipeAccessRights.ReadWrite
                | PipeAccessRights.ReadAttributes
                | PipeAccessRights.WriteAttributes
                | PipeAccessRights.ReadExtendedAttributes
                | PipeAccessRights.WriteExtendedAttributes
                | PipeAccessRights.ReadPermissions
                | PipeAccessRights.Synchronize,
            seen);
        AddRule(
            security,
            new SecurityIdentifier(WellKnownSidType.LocalSystemSid, null),
            PipeAccessRights.FullControl,
            seen);
        AddRule(
            security,
            new SecurityIdentifier(WellKnownSidType.BuiltinAdministratorsSid, null),
            PipeAccessRights.FullControl,
            seen);
        return security;
    }

    private static void AddRule(
        PipeSecurity security,
        IdentityReference identity,
        PipeAccessRights rights,
        HashSet<string> seen)
    {
        if (identity == null || !seen.Add(identity.Value))
        {
            return;
        }
        security.AddAccessRule(new PipeAccessRule(identity, rights, AccessControlType.Allow));
    }

    private static NamedPipeServerStream CreateServer(string name, PipeSecurity security)
    {
        return new NamedPipeServerStream(
            name,
            PipeDirection.InOut,
            4,
            PipeTransmissionMode.Byte,
            PipeOptions.None,
            4096,
            4096,
            security);
    }
}
'@

Add-Type -TypeDefinition $source -Language CSharp

try {
  [PipeBridge]::Run(
    $PipeName,
    $ClientSid,
    (Resolve-Path -LiteralPath $NodeExe).Path,
    (Resolve-Path -LiteralPath $EntryScript).Path,
    $LogPath,
    $ChildPidFile,
    $envPairs
  )
} catch {
  # 启动期失败只留根因类型与错误码，不写异常原文或文件路径。
  try {
    $cause = $_.Exception.GetBaseException()
    $line = "bridge.fatal {0} hresult={1:X8}{2}" -f $cause.GetType().Name, $cause.HResult, [Environment]::NewLine
    [System.IO.File]::AppendAllText($LogPath, $line, (New-Object System.Text.UTF8Encoding($false)))
  } catch { }
  exit 1
}

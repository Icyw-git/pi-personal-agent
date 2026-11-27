import { Buffer } from "node:buffer";
import { execFile } from "node:child_process";
import { win32 } from "node:path";
import { AppError } from "../../contracts/errors.js";
import { MOBILE_AGENT_MAX_OUTPUT_BYTES } from "../../contracts/mobile.js";
import type { WindowsSpeechConfig } from "../../contracts/privateAudio.js";
import type { RenderPrivateSpeech } from "../../ports/privateSpeechRenderer.js";
import { speechInput, speechWav } from "./privateSpeechFormat.js";

// Windows PowerShell bridges the WinRT stream to stdout. Text is passed as data through stdin.
const script = Buffer.from(`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$synthType = [Windows.Media.SpeechSynthesis.SpeechSynthesizer, Windows.Media.SpeechSynthesis, ContentType=WindowsRuntime]
$streamType = [Windows.Media.SpeechSynthesis.SpeechSynthesisStream, Windows.Media.SpeechSynthesis, ContentType=WindowsRuntime]
$reader = [IO.StreamReader]::new([Console]::OpenStandardInput(), [Text.Encoding]::UTF8)
$request = ConvertFrom-Json -InputObject $reader.ReadToEnd()
$voice = $synthType::AllVoices | Where-Object { $_.Language -eq $request.language } | Select-Object -First 1
if ($null -eq $voice) { exit 2 }
$asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.IsGenericMethodDefinition -and
    $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -like 'IAsyncOperation?1'
} | Select-Object -First 1
$synth = $synthType::new()
try {
  $synth.Voice = $voice
  $operation = $synth.SynthesizeTextToStreamAsync([string]$request.text)
  $task = $asTask.MakeGenericMethod($streamType).Invoke($null, @($operation))
  $result = $task.GetAwaiter().GetResult()
  $stream = [System.IO.WindowsRuntimeStreamExtensions]::AsStreamForRead($result)
  try { $stream.CopyTo([Console]::OpenStandardOutput()) }
  finally { $stream.Dispose() }
} finally { $synth.Dispose() }
`, "utf16le").toString("base64");

export function windowsSpeechRenderer({ language }: WindowsSpeechConfig): RenderPrivateSpeech {
  return async (text, abort) => {
    abort?.throwIfAborted();
    if (process.platform !== "win32") throw new AppError("connector_unavailable", "Windows 语音仅在 Windows 上可用");
    const input = speechInput(text);
    const systemRoot = process.env.SystemRoot ?? "C:\\Windows";
    const executable = win32.join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    const timeout = AbortSignal.timeout(120_000);
    const signal = abort === undefined ? timeout : AbortSignal.any([abort, timeout]);
    const wav = await new Promise<Buffer>((resolve, reject) => {
      const child = execFile(executable, ["-NoProfile", "-NonInteractive", "-EncodedCommand", script], {
        encoding: "buffer", env: { SystemRoot: systemRoot }, maxBuffer: MOBILE_AGENT_MAX_OUTPUT_BYTES,
        signal, windowsHide: true,
      }, (error, stdout) => {
        if (signal.aborted) reject(signal.reason);
        else if (error?.code === 2) reject(new AppError("connector_unavailable", "电脑尚未安装所选语言的 Windows 音色"));
        else if (error?.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") reject(new AppError("payload_too_large", "语音结果超过附件容量"));
        else if (error !== null) reject(new AppError("connector_unavailable", "Windows 语音合成暂不可用"));
        else resolve(stdout);
      });
      child.stdin?.on("error", () => { /* The process callback reports the synthesis failure. */ });
      child.stdin?.end(JSON.stringify({ language, text: input }), "utf8");
    }).catch((error: unknown) => {
      abort?.throwIfAborted();
      if (timeout.aborted) throw new AppError("deadline_exceeded", "语音生成超时");
      throw error;
    });
    return speechWav(wav);
  };
}

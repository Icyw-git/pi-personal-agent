import { Buffer } from "node:buffer";
import { AppError, isAppError } from "../../contracts/errors.js";
import { MOBILE_AGENT_MAX_OUTPUT_BYTES } from "../../contracts/mobile.js";
import { loopbackSpeechSchema, type LoopbackSpeechConfig } from "../../contracts/privateAudio.js";
import type { RenderPrivateSpeech } from "../../ports/privateSpeechRenderer.js";
import { speechInput, speechWav } from "../audio/privateSpeechFormat.js";
import { postLoopbackAudio } from "./loopbackAudioHttp.js";

export type LocalSpeechTransport = (url: URL, request: Request, signal: AbortSignal) => Promise<Response>;

async function readWav(response: Response, signal: AbortSignal): Promise<Buffer> {
  const reader = response.body?.getReader();
  if (reader === undefined) throw new AppError("connector_response_invalid");
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      signal.throwIfAborted();
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > MOBILE_AGENT_MAX_OUTPUT_BYTES) throw new AppError("payload_too_large", "语音结果超过附件容量");
      chunks.push(chunk.value);
    }
  } catch (error) {
    void reader.cancel().catch(() => undefined);
    throw error;
  } finally {
    reader.releaseLock();
  }
  return speechWav(Buffer.concat(chunks, size));
}

export function localSpeechRenderer(config: LoopbackSpeechConfig, transport: LocalSpeechTransport = postLoopbackAudio): RenderPrivateSpeech {
  const { endpoint, model, voice, app_id } = loopbackSpeechSchema.parse(config);
  const url = new URL(endpoint);
  return async (text, abort) => {
    const input = speechInput(text);
    const timeout = AbortSignal.timeout(120_000);
    const signal = abort === undefined ? timeout : AbortSignal.any([abort, timeout]);
    signal.throwIfAborted();
    const request = new Request(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(app_id === undefined ? {} : { authorization: `Bearer ${app_id}` }),
      },
      body: JSON.stringify({ model, voice, input, response_format: "wav" }),
    });
    try {
      const response = await transport(url, request, signal);
      if (response.status !== 200) {
        await response.body?.cancel().catch(() => undefined);
        throw new AppError("connector_unavailable", "本机语音服务暂不可用");
      }
      const bytes = await readWav(response, signal);
      signal.throwIfAborted();
      return bytes;
    } catch (error) {
      abort?.throwIfAborted();
      if (timeout.aborted) throw new AppError("deadline_exceeded", "语音生成超时");
      if (isAppError(error)) throw error;
      throw new AppError("connector_unavailable", "本机语音服务暂不可用");
    }
  };
}

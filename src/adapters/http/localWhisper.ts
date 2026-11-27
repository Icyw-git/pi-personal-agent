import { AppError, isAppError } from "../../contracts/errors.js";
import {
  privateAudioEndpointSchema,
  privateVoiceTranscriptionSchema,
  type PrivateVoiceTranscriptionConfig,
} from "../../contracts/privateAudio.js";
import type { PrivateAudioTranscriber } from "../../ports/privateAudioTranscriber.js";
import { postLoopbackAudio } from "./loopbackAudioHttp.js";

const RESPONSE_MAX_BYTES = 512 * 1024;
const REQUEST_TIMEOUT_MS = 120_000;

export type LocalWhisperTransport = (
  url: URL,
  form: FormData,
  signal: AbortSignal,
  headers?: Readonly<Record<string, string>>,
) => Promise<Response>;

function postDirect(
  url: URL,
  form: FormData,
  signal: AbortSignal,
  headers?: Readonly<Record<string, string>>,
): Promise<Response> {
  return postLoopbackAudio(url, new Request(url, {
    method: "POST",
    ...(headers === undefined ? {} : { headers }),
    body: form,
  }), signal);
}

async function readTranscript(response: Response, signal: AbortSignal): Promise<string> {
  const reader = response.body?.getReader();
  if (reader === undefined) throw new AppError("connector_response_invalid");
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let size = 0;
  let text = "";
  try {
    for (;;) {
      signal.throwIfAborted();
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > RESPONSE_MAX_BYTES) throw new AppError("connector_response_invalid");
      text += decoder.decode(part.value, { stream: true });
    }
    const parsed = JSON.parse(text + decoder.decode()) as { text?: unknown } | null;
    if (typeof parsed?.text !== "string") throw new AppError("connector_response_invalid");
    return parsed.text.trim();
  } catch {
    void reader.cancel().catch(() => undefined);
    throw new AppError("connector_response_invalid");
  } finally {
    reader.releaseLock();
  }
}

const AUDIO_MIME = {
  wav: "audio/wav",
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  ogg: "audio/ogg",
  aac: "audio/aac",
  webm: "audio/webm",
  flac: "audio/flac",
} as const;

export function localWhisperTranscriber(
  endpoint: string,
  transport: LocalWhisperTransport = postDirect,
): PrivateAudioTranscriber {
  const url = new URL(privateAudioEndpointSchema.parse(endpoint));
  return async (input, abort) => {
    const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
    const signal = abort === undefined ? timeout : AbortSignal.any([abort, timeout]);
    signal.throwIfAborted();
    const form = new FormData();
    form.set("file", new Blob([input.bytes]), `audio.${input.format}`);
    form.set("language", "auto");
    form.set("response_format", "json");
    form.set("no_timestamps", "true");
    form.set("offset_t", String(input.start_ms));
    form.set("duration", String(input.duration_ms));
    try {
      const response = await transport(url, form, signal);
      if (!response.ok) throw new AppError("connector_unavailable", "本机语音服务未能读取该录音");
      const text = await readTranscript(response, signal);
      signal.throwIfAborted();
      return text;
    } catch (error) {
      abort?.throwIfAborted();
      if (timeout.aborted) throw new AppError("deadline_exceeded", "录音转写超时");
      if (isAppError(error)) throw error;
      throw new AppError("connector_unavailable", "本机语音服务暂不可用");
    }
  };
}

export function openAiTranscriptionTranscriber(
  config: PrivateVoiceTranscriptionConfig,
  transport: LocalWhisperTransport = postDirect,
): PrivateAudioTranscriber {
  const { endpoint, model, language, app_id } = privateVoiceTranscriptionSchema.parse(config);
  const url = new URL(endpoint);
  return async (input, abort) => {
    const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
    const signal = abort === undefined ? timeout : AbortSignal.any([abort, timeout]);
    signal.throwIfAborted();
    const form = new FormData();
    form.set("file", new Blob([input.bytes], { type: AUDIO_MIME[input.format] }), `audio.${input.format}`);
    form.set("model", model);
    form.set("response_format", "json");
    if (language !== undefined) form.set("language", language);
    const headers = app_id === undefined ? undefined : { authorization: `Bearer ${app_id}` };
    try {
      const response = await transport(url, form, signal, headers);
      if (!response.ok) throw new AppError("connector_unavailable", "录音转写服务暂不可用");
      const text = await readTranscript(response, signal);
      signal.throwIfAborted();
      return text;
    } catch (error) {
      abort?.throwIfAborted();
      if (timeout.aborted) throw new AppError("deadline_exceeded", "录音转写超时");
      if (isAppError(error)) throw error;
      throw new AppError("connector_unavailable", "录音转写服务暂不可用");
    }
  };
}

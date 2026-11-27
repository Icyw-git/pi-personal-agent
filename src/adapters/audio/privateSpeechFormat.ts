import type { Buffer } from "node:buffer";
import { AppError } from "../../contracts/errors.js";
import { PRIVATE_SPEECH_MAX_CHARS } from "../../contracts/privateAudio.js";

export function speechInput(text: string): string {
  const input = text.trim();
  if (input.length < 1 || input.length > PRIVATE_SPEECH_MAX_CHARS) {
    throw new AppError("invalid_request", "请提供简短的语音文字");
  }
  return input;
}

export function speechWav(bytes: Buffer): Buffer {
  if (bytes.length < 44 || bytes.toString("ascii", 0, 4) !== "RIFF" || bytes.toString("ascii", 8, 12) !== "WAVE") {
    throw new AppError("connector_response_invalid", "本机语音服务未返回 WAV 音频");
  }
  return bytes;
}

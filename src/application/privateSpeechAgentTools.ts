import { z } from "zod";
import { PRIVATE_SPEECH_MAX_CHARS } from "../contracts/privateAudio.js";
import { parseInput } from "../contracts/schemas.js";
import type { RenderPrivateSpeech } from "../ports/privateSpeechRenderer.js";
import { sanitizeMobileAgentFileName } from "./mobileAgentAttachments.js";
import type { PrivateLaneToolProvider } from "./mobileAgentRequestService.js";
import { fileOutputFromBytes } from "./mobileUploadSource.js";
import { requirePairedDeviceActor } from "./support.js";

const speechInput = z.strictObject({
  title: z.string().trim().min(1).max(60),
  text: z.string().trim().min(1).max(PRIVATE_SPEECH_MAX_CHARS),
});

export function createPrivateSpeechAgentTools(renderSpeech: RenderPrivateSpeech): PrivateLaneToolProvider {
  return {
    toolsFor(actor, { record_file_output: recordFileOutput }) {
      requirePairedDeviceActor(actor);
      if (recordFileOutput === undefined) return [];
      return [{
        name: "render_private_speech",
        label: "生成语音简报",
        description: "用户明确要求语音简报或朗读时，把准备好的简短文字用本机语音服务生成音频并附到当前答复。答复也保留可阅读的文字。服务失败时仍返回文字简报。",
        parameters: z.toJSONSchema(speechInput),
        async execute(_id, args, signal) {
          const { title, text } = parseInput(speechInput, args);
          const name = sanitizeMobileAgentFileName(`${title}.wav`);
          const mime_type = "audio/wav";
          signal?.throwIfAborted();
          const wav = await renderSpeech(text, signal);
          signal?.throwIfAborted();
          await recordFileOutput(fileOutputFromBytes({ kind: "file", name, mime_type }, wav), signal);
          return JSON.stringify({ status: "created", name, mime_type, byte_length: wav.byteLength });
        },
      }];
    },
  };
}

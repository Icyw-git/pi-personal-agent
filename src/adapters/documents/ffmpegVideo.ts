import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { open, unlink } from "node:fs/promises";
import { join } from "node:path";
import { MOBILE_AGENT_MAX_IMAGE_BYTES } from "../../contracts/mobile.js";
import { MOBILE_UPLOAD_CHUNK_BYTES } from "../../contracts/mobileUploads.js";
import type { PrivateVideoSource, ReadPrivateVideoAudio, ReadPrivateVideoFrame } from "../../ports/privateVideo.js";

const FRAME_TIMEOUT_MS = 15_000;
const AUDIO_TIMEOUT_MS = 60_000;
const AUDIO_SAMPLE_RATE = 16_000;
const AUDIO_BYTES_PER_SECOND = AUDIO_SAMPLE_RATE * 2;

type DecodeOptions = {
  readonly start_ms: number;
  readonly outputArgs: readonly string[];
  readonly maxBytes: number;
  readonly timeoutMs: number;
};

type DecodedMedia =
  | { readonly status: "ok"; readonly bytes: Buffer }
  | { readonly status: "decoder_unavailable" | "video_unreadable" };

function decode(
  executable: string, fd: number, container: PrivateVideoSource["container"],
  options: DecodeOptions, signal: AbortSignal | undefined,
): Promise<DecodedMedia> {
  signal?.throwIfAborted();
  const child = spawn(executable, [
    "-nostdin", "-hide_banner", "-loglevel", "error",
    "-protocol_whitelist", "fd,pipe", "-f", container,
    ...(container === "mov" ? ["-enable_drefs", "0", "-use_absolute_path", "0"] : []),
    "-threads", "2", "-max_pixels", "20000000",
    "-ss", (options.start_ms / 1_000).toFixed(3), "-i", "fd:",
    ...options.outputArgs, "pipe:1",
  ], { stdio: [fd, "pipe", "ignore"], env: {}, windowsHide: true });

  return new Promise<DecodedMedia>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let bytes = 0;
    let failed = false;
    let startFailed = false;
    const stop = () => { child.kill(); };
    const fail = () => { failed = true; stop(); };
    const timeout = setTimeout(fail, options.timeoutMs);
    signal?.addEventListener("abort", stop, { once: true });
    child.once("error", () => { startFailed = true; });
    child.stdout!.on("data", (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > options.maxBytes) fail();
      else chunks.push(chunk);
    });
    child.once("close", (code) => {
      clearTimeout(timeout);
      signal?.removeEventListener("abort", stop);
      if (signal?.aborted) reject(signal.reason);
      else if (startFailed) resolve({ status: "decoder_unavailable" });
      else if (failed || code !== 0) resolve({ status: "video_unreadable" });
      else resolve({ status: "ok", bytes: Buffer.concat(chunks, bytes) });
    });
  });
}

/** A seekable anonymous copy lets FFmpeg read MP4 metadata at the end of the file. */
export function ffmpegVideoReaders(executable: string, privateRoot: string): {
  readonly readFrame: ReadPrivateVideoFrame;
  readonly readAudio: ReadPrivateVideoAudio;
} {
  const decodeVideo = async (
    input: PrivateVideoSource, options: DecodeOptions, signal: AbortSignal | undefined,
  ): Promise<DecodedMedia> => {
    signal?.throwIfAborted();
    const path = join(privateRoot, `video-frame-${randomUUID()}`);
    const file = await open(path, "wx+", 0o600);
    try {
      // Remove the name before writing media. FFmpeg receives only the open descriptor.
      await unlink(path);
      for (let offset = 0; offset < input.byte_length; offset += MOBILE_UPLOAD_CHUNK_BYTES) {
        signal?.throwIfAborted();
        const end = Math.min(input.byte_length, offset + MOBILE_UPLOAD_CHUNK_BYTES);
        const chunk = input.read(offset, end);
        const { bytesWritten } = await file.write(chunk, 0, chunk.length, offset);
        if (bytesWritten !== end - offset) return { status: "video_unreadable" };
      }
      return await decode(executable, file.fd, input.container, options, signal);
    } finally {
      await file.close();
    }
  };
  return {
    async readFrame(input, signal) {
      const result = await decodeVideo(input, {
        start_ms: input.time_ms, maxBytes: MOBILE_AGENT_MAX_IMAGE_BYTES, timeoutMs: FRAME_TIMEOUT_MS,
        outputArgs: [
          "-map", "0:V:0", "-frames:v", "1", "-filter_threads", "1",
          "-vf", "scale=w='min(768,iw)':h='min(768,ih)':force_original_aspect_ratio=decrease",
          "-pix_fmt", "rgb24", "-threads", "1", "-c:v", "png", "-f", "image2pipe",
        ],
      }, signal);
      if (result.status !== "ok") return result;
      return result.bytes.length === 0 ? { status: "no_frame" } : { status: "ok", png: result.bytes };
    },
    async readAudio(input, signal) {
      const result = await decodeVideo(input, {
        start_ms: input.start_ms,
        maxBytes: input.duration_ms * AUDIO_BYTES_PER_SECOND / 1_000,
        timeoutMs: AUDIO_TIMEOUT_MS,
        outputArgs: ["-map", "0:a:0", "-t", (input.duration_ms / 1_000).toFixed(3),
          "-ac", "1", "-ar", String(AUDIO_SAMPLE_RATE), "-c:a", "pcm_s16le", "-f", "s16le"],
      }, signal);
      if (result.status !== "ok") return result;
      return result.bytes.length === 0 ? { status: "no_audio_in_window" } : { status: "ok", wav: pcmWav(result.bytes) };
    },
  };
}

function pcmWav(pcm: Buffer): Uint8Array<ArrayBuffer> {
  const wav = Buffer.alloc(44 + pcm.length);
  wav.write("RIFF", 0);
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(AUDIO_SAMPLE_RATE, 24);
  wav.writeUInt32LE(AUDIO_BYTES_PER_SECOND, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(pcm.length, 40);
  pcm.copy(wav, 44);
  return wav;
}

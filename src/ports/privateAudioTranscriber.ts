export type PrivateAudioFormat = "wav" | "mp3" | "m4a" | "ogg" | "aac" | "webm" | "flac";

export interface PrivateAudioTranscriptionInput {
  readonly bytes: Uint8Array<ArrayBuffer>;
  readonly format: PrivateAudioFormat;
  readonly start_ms: number;
  readonly duration_ms: number;
}

export type PrivateAudioTranscriber = (
  input: PrivateAudioTranscriptionInput,
  signal?: AbortSignal,
) => Promise<string>;

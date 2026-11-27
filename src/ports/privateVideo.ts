export interface PrivateVideoSource {
  readonly container: "mov" | "matroska";
  readonly byte_length: number;
  read(begin: number, end: number): Uint8Array;
}

export interface PrivateVideoFrameInput extends PrivateVideoSource {
  readonly time_ms: number;
}

type VideoDecodeFailure = { readonly status: "video_unreadable" | "decoder_unavailable" };

export type PrivateVideoFrameResult =
  | { readonly status: "ok"; readonly png: Uint8Array }
  | { readonly status: "no_frame" }
  | VideoDecodeFailure;

export type ReadPrivateVideoFrame = (
  input: PrivateVideoFrameInput,
  signal?: AbortSignal,
) => Promise<PrivateVideoFrameResult>;

export interface PrivateVideoAudioInput extends PrivateVideoSource {
  readonly start_ms: number;
  readonly duration_ms: number;
}

export type PrivateVideoAudioResult =
  | { readonly status: "ok"; readonly wav: Uint8Array<ArrayBuffer> }
  | { readonly status: "no_audio_in_window" }
  | VideoDecodeFailure;

export type ReadPrivateVideoAudio = (
  input: PrivateVideoAudioInput,
  signal?: AbortSignal,
) => Promise<PrivateVideoAudioResult>;

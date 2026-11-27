import { z } from "zod";

export const MOBILE_VOICE_DURATION_MS = 60_000;
export const PRIVATE_SPEECH_MAX_CHARS = 4_096;

function isLocalAudioEndpoint(value: string, path: string): boolean {
  const url = URL.parse(value);
  return url !== null && url.protocol === "http:" &&
    ["127.0.0.1", "[::1]"].includes(url.hostname) && url.pathname === path &&
    url.username === "" && url.password === "" && url.search === "" && url.hash === "";
}

const audioAppIdSchema = z.string().trim().min(1).max(128).regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/u);

export const privateAudioEndpointSchema = z.string().max(200).refine(
  (value) => isLocalAudioEndpoint(value, "/inference"),
  "local_whisper_inference_endpoint_required",
);

export const openAiTranscriptionEndpointSchema = z.string().max(200).refine(
  (value) => isLocalAudioEndpoint(value, "/v1/audio/transcriptions"),
  "local_openai_transcription_endpoint_required",
);

export const privateVoiceTranscriptionSchema = z.strictObject({
  endpoint: openAiTranscriptionEndpointSchema,
  model: z.string().trim().min(1).max(128),
  language: z.string().trim().min(2).max(16).optional(),
  app_id: audioAppIdSchema.optional(),
}).readonly();

export const loopbackSpeechSchema = z.strictObject({
  endpoint: z.string().max(200).refine(
    (value) => isLocalAudioEndpoint(value, "/v1/audio/speech"),
    "local_speech_endpoint_required",
  ),
  model: z.string().trim().min(1).max(128),
  voice: z.string().trim().min(1).max(128),
  app_id: audioAppIdSchema.optional(),
}).readonly();

export const windowsSpeechSchema = z.strictObject({
  engine: z.literal("windows"),
  language: z.string().trim().min(2).max(32),
}).readonly();

export const privateSpeechSchema = z.union([loopbackSpeechSchema, windowsSpeechSchema]);
export type LoopbackSpeechConfig = z.infer<typeof loopbackSpeechSchema>;
export type WindowsSpeechConfig = z.infer<typeof windowsSpeechSchema>;
export type PrivateSpeechConfig = z.infer<typeof privateSpeechSchema>;
export type PrivateVoiceTranscriptionConfig = z.infer<typeof privateVoiceTranscriptionSchema>;

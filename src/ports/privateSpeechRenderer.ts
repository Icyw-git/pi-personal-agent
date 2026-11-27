/** Generates a WAV voice note through the configured local engine. */
export type RenderPrivateSpeech = (text: string, signal?: AbortSignal) => Promise<Uint8Array>;

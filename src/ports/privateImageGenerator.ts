import type {
  MobileAgentImageMimeType,
} from "../contracts/mobile.js";

export interface PrivateImageGenerationRequest {
  readonly prompt: string;
  readonly signal?: AbortSignal | undefined;
}

export interface PrivateImageGenerationResult {
  readonly mime_type: MobileAgentImageMimeType;
  /** Base64 image bytes. The host validates type, size and storage before exposure. */
  readonly data: string;
}

/**
 * Optional local-only image generator used by private Pi requests.
 *
 * The application never selects a provider or performs a network fallback.
 * A composition root that cannot prove local execution simply omits this port.
 */
export interface PrivateImageGenerator {
  generate(
    request: PrivateImageGenerationRequest,
  ): Promise<PrivateImageGenerationResult>;
}

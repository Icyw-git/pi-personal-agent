import type { z } from "zod";
import { MOBILE_AGENT_IMAGE_MIME_TYPES } from "./mobile.js";
import type { mobileUploadDraftOptionsSchema } from "./schemas.js";

export const MOBILE_UPLOAD_CHUNK_BYTES = 1024 * 1024;
export const MOBILE_UPLOAD_MAX_BYTES = 256 * MOBILE_UPLOAD_CHUNK_BYTES;
export const MOBILE_UPLOAD_STORAGE_BYTES = 1024 * MOBILE_UPLOAD_CHUNK_BYTES;
export const MOBILE_UPLOAD_IDLE_MS = 24 * 60 * 60 * 1000;
// Reserve a stable range in the persisted file_index column for uploaded images.
export const MOBILE_UPLOAD_IMAGE_INDEX_BASE = 1_000;

export function mobileUploadImageMimeType(mimeType: string) {
  return MOBILE_AGENT_IMAGE_MIME_TYPES.find((candidate) => candidate === mimeType);
}

export interface MobileUploadManifest {
  readonly name: string;
  readonly mime_type: string;
  readonly byte_length: number;
  readonly chunks: readonly string[];
}

export interface MobileUploadRecord extends MobileUploadManifest {
  readonly upload_id: string;
  readonly request_id: string;
  readonly actor_key: string;
  readonly received_bytes: number;
  readonly updated_at: string;
  readonly file_index?: number | undefined;
  readonly output_state?: "writing" | "ready" | undefined;
}

export interface MobileUploadProgress {
  readonly received_bytes: number;
  readonly byte_length: number;
}

export interface MobileUploadDraftFile extends MobileUploadProgress {
  readonly upload_id: string;
  readonly name: string;
  readonly image_mime_type?: NonNullable<ReturnType<typeof mobileUploadImageMimeType>>;
}

export interface MobileUploadDraftText {
  readonly input: string;
  readonly parent_request_id?: string | undefined;
  readonly options?: MobileUploadDraftOptions | undefined;
}
export type MobileUploadDraftOptions = z.output<typeof mobileUploadDraftOptionsSchema>;

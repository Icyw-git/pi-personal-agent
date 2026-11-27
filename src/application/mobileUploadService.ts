import { createHash } from "node:crypto";
import { z } from "zod";
import { AppError } from "../contracts/errors.js";
import { isRequestId } from "../contracts/ids.js";
import { mobileUploadDraftOptionsSchema, parseInput } from "../contracts/schemas.js";
import { MOBILE_AGENT_MAX_FILES, MOBILE_AGENT_MAX_FILE_NAME_CHARS, MOBILE_AGENT_MAX_IMAGE_BYTES,
  MOBILE_AGENT_MAX_IMAGES, MOBILE_AGENT_MAX_TOTAL_IMAGE_BYTES, MOBILE_AGENT_REQUEST_MAX_CHARS } from "../contracts/mobile.js";
import {
  MOBILE_UPLOAD_CHUNK_BYTES, MOBILE_UPLOAD_IDLE_MS, MOBILE_UPLOAD_IMAGE_INDEX_BASE, MOBILE_UPLOAD_MAX_BYTES, MOBILE_UPLOAD_STORAGE_BYTES,
  mobileUploadImageMimeType,
  type MobileUploadProgress, type MobileUploadRecord,
} from "../contracts/mobileUploads.js";
import type { DomainTransaction } from "../ports/domainStore.js";
import type { MobileAgentUploadAccess } from "../ports/mobileAgentRequest.js";
import { mobileAgentFileMimeType, sanitizeMobileAgentFileName } from "./mobileAgentAttachments.js";
import { mobileAgentWorkItemIsForgotten } from "./mobileAgentWorkItem.js";
import { actorKey, requirePairedDeviceActor, type ApplicationDeps } from "./support.js";

const manifest = z.strictObject({
  name: z.string().min(1).max(MOBILE_AGENT_MAX_FILE_NAME_CHARS),
  mime_type: z.string().toLowerCase().regex(/^(?:[a-z0-9][a-z0-9!#$&^_.+\-]*\/[a-z0-9][a-z0-9!#$&^_.+\-]*)?$/u).max(120),
  byte_length: z.number().int().positive().max(MOBILE_UPLOAD_MAX_BYTES),
  chunks: z.array(z.string().regex(/^[0-9a-f]{64}$/u)).min(1).max(MOBILE_UPLOAD_MAX_BYTES / MOBILE_UPLOAD_CHUNK_BYTES),
}).refine(({ byte_length, chunks }) => chunks.length === Math.ceil(byte_length / MOBILE_UPLOAD_CHUNK_BYTES));

const uploadDraft = z.strictObject({
  input: z.string().max(MOBILE_AGENT_REQUEST_MAX_CHARS).refine((text) => text.trim().length > 0),
  parent_request_id: z.string().refine(isRequestId).optional(),
  options: mobileUploadDraftOptionsSchema.optional(),
});

function progress(record: MobileUploadRecord): MobileUploadProgress {
  return { received_bytes: record.received_bytes, byte_length: record.byte_length };
}

function pendingUpload(tx: DomainTransaction, owner: string, requestId: string, id: string): MobileUploadRecord {
  const record = tx.findMobileUpload(id);
  if (record === undefined || record.request_id !== requestId || record.actor_key !== owner ||
      record.file_index !== undefined || record.output_state !== undefined) {
    throw new AppError("precondition_failed", "未找到待上传的附件");
  }
  return record;
}

export function bindMobileUploads(tx: DomainTransaction, owner: string, requestId: string, input: {
  readonly fileIds: readonly string[];
  readonly imageIds: readonly string[];
  readonly inlineFileCount: number;
  readonly inlineImageCount: number;
  readonly inlineImageBytes: number;
}) {
  const { fileIds, imageIds, inlineFileCount, inlineImageCount, inlineImageBytes } = input;
  if (new Set([...fileIds, ...imageIds]).size !== fileIds.length + imageIds.length) {
    throw new AppError("invalid_request", "附件引用重复");
  }
  if (inlineFileCount + fileIds.length > MOBILE_AGENT_MAX_FILES || inlineImageCount + imageIds.length > MOBILE_AGENT_MAX_IMAGES) {
    throw new AppError("payload_too_large", "附件数量超过上限");
  }
  const bind = (ids: readonly string[], image: boolean, indexStart: number, total: number, maxTotal: number) => {
    ids.forEach((id, index) => {
      const record = pendingUpload(tx, owner, requestId, id);
      if (record.received_bytes !== record.byte_length) throw new AppError("precondition_failed", "附件还未上传完整");
      if (image !== (mobileUploadImageMimeType(record.mime_type) !== undefined)) {
        throw new AppError("invalid_request", "上传类型与附件引用不符");
      }
      total += record.byte_length;
      if (total > maxTotal) throw new AppError("payload_too_large", "分块附件总量超过上限");
      tx.bindMobileUpload(id, indexStart + index + 1);
    });
  };
  bind(fileIds, false, inlineFileCount, 0, MOBILE_UPLOAD_MAX_BYTES);
  bind(imageIds, true, MOBILE_UPLOAD_IMAGE_INDEX_BASE + inlineImageCount, inlineImageBytes, MOBILE_AGENT_MAX_TOTAL_IMAGE_BYTES);
}

function mobileUploadExpiryCutoff(now: string): string {
  return new Date(Date.parse(now) - MOBILE_UPLOAD_IDLE_MS).toISOString();
}

export function pruneMobileUploads(tx: DomainTransaction, now: string): void {
  tx.pruneMobileUploads(mobileUploadExpiryCutoff(now));
}

export function createMobileUploadService(deps: ApplicationDeps): MobileAgentUploadAccess {
  return {
    list(actor, requestId) {
      const owner = actorKey(requirePairedDeviceActor(actor));
      const cutoff = mobileUploadExpiryCutoff(deps.clock.now());
      return deps.store.read((tx) => tx.listPendingMobileUploads(requestId, owner, cutoff));
    },
    draft(actor, requestId) {
      const owner = actorKey(requirePairedDeviceActor(actor));
      return deps.store.read((tx) =>
        tx.findMobileUploadDraft(requestId, owner, mobileUploadExpiryCutoff(deps.clock.now())),
      );
    },
    saveDraft(actor, requestId, input) {
      const owner = actorKey(requirePairedDeviceActor(actor));
      const draft = parseInput(uploadDraft, input);
      const now = deps.clock.now();
      deps.store.transaction((tx) => {
        pruneMobileUploads(tx, now);
        if (tx.findMobileAgentRequest(requestId) !== undefined) throw new AppError("request_id_conflict");
        if (draft.parent_request_id !== undefined) {
          const parent = tx.findMobileAgentRequest(draft.parent_request_id);
          if (parent?.actor_key !== owner || parent.state !== "settled" ||
              (parent.work_item_id !== undefined && mobileAgentWorkItemIsForgotten(tx, parent.work_item_id))) {
            throw new AppError("precondition_failed", "原对话不可继续");
          }
        }
        const current = tx.findMobileUploadDraft(requestId, owner, mobileUploadExpiryCutoff(now));
        if (current !== undefined && current.parent_request_id !== draft.parent_request_id) {
          throw new AppError("request_id_conflict");
        }
        const additionalBytes = Buffer.byteLength(draft.input) + Buffer.byteLength(JSON.stringify(draft.options) ?? "")
          - Buffer.byteLength(current?.input ?? "") - Buffer.byteLength(JSON.stringify(current?.options) ?? "");
        if (tx.reservedMobileUploadBytes() + additionalBytes > MOBILE_UPLOAD_STORAGE_BYTES) {
          throw new AppError("capacity_exceeded", "附件存储已满");
        }
        tx.saveMobileUploadDraft(requestId, owner, now, draft);
      });
    },
    begin(actor, requestId, id, input) {
      const owner = actorKey(requirePairedDeviceActor(actor));
      const parsed = parseInput(manifest, input);
      const name = sanitizeMobileAgentFileName(parsed.name);
      const mimeType = parsed.mime_type === "" || parsed.mime_type === "application/octet-stream" ?
        mobileAgentFileMimeType(name) : parsed.mime_type;
      const image = mobileUploadImageMimeType(mimeType) !== undefined;
      if (image && parsed.byte_length > MOBILE_AGENT_MAX_IMAGE_BYTES) {
        throw new AppError("payload_too_large", "单张图片超过上限");
      }
      const now = deps.clock.now();
      return deps.store.transaction((tx) => {
        pruneMobileUploads(tx, now);
        if (tx.findMobileAgentRequest(requestId) !== undefined) throw new AppError("request_id_conflict");
        if (tx.findMobileUpload(id) !== undefined) {
          const current = pendingUpload(tx, owner, requestId, id);
          if (current.name !== name || current.mime_type !== mimeType || current.byte_length !== parsed.byte_length ||
              current.chunks.some((hash, index) => hash !== parsed.chunks[index])) {
            throw new AppError("request_id_conflict");
          }
          return progress(current);
        }
        const pending = tx.listPendingMobileUploads(requestId, owner, mobileUploadExpiryCutoff(now))
          .filter((upload) => (upload.image_mime_type !== undefined) === image);
        if (pending.length >= (image ? MOBILE_AGENT_MAX_IMAGES : MOBILE_AGENT_MAX_FILES) ||
            (image && pending.reduce((sum, upload) => sum + upload.byte_length, parsed.byte_length) > MOBILE_AGENT_MAX_TOTAL_IMAGE_BYTES) ||
            tx.reservedMobileUploadBytes() + parsed.byte_length > MOBILE_UPLOAD_STORAGE_BYTES) {
          throw new AppError("capacity_exceeded", "附件存储已满");
        }
        const record = { ...parsed, name, mime_type: mimeType, actor_key: owner, request_id: requestId, upload_id: id,
          received_bytes: 0, updated_at: now };
        tx.insertMobileUpload(record);
        return progress(record);
      });
    },
    status(actor, requestId, id) {
      const owner = actorKey(requirePairedDeviceActor(actor));
      return deps.store.read((tx) => progress(pendingUpload(tx, owner, requestId, id)));
    },
    append(actor, requestId, id, offset, bytes) {
      const owner = actorKey(requirePairedDeviceActor(actor));
      const now = deps.clock.now();
      const digest = createHash("sha256").update(bytes).digest("hex");
      return deps.store.transaction((tx) => {
        const current = pendingUpload(tx, owner, requestId, id);
        if (offset > current.received_bytes || offset % MOBILE_UPLOAD_CHUNK_BYTES !== 0 ||
            offset >= current.byte_length || bytes.byteLength !== Math.min(MOBILE_UPLOAD_CHUNK_BYTES, current.byte_length - offset)) {
          throw new AppError("request_id_conflict", "附件分块位置不一致");
        }
        const index = offset / MOBILE_UPLOAD_CHUNK_BYTES;
        if (digest !== current.chunks[index]) throw new AppError("payload_digest_mismatch");
        if (offset < current.received_bytes) return progress(current);
        tx.appendMobileUploadChunk(id, index, bytes, now);
        return { byte_length: current.byte_length, received_bytes: offset + bytes.byteLength };
      });
    },
    remove(actor, requestId, id) {
      const owner = actorKey(requirePairedDeviceActor(actor));
      deps.store.transaction((tx) => {
        if (tx.findMobileUpload(id) === undefined) return;
        pendingUpload(tx, owner, requestId, id);
        tx.deleteMobileUpload(id);
      });
    },
  };
}

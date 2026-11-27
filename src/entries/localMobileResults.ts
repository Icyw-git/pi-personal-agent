import {
  findSavedMobileMaterials,
  mobileAgentFileViews,
  mobileAgentImageViews,
  mobileAgentOutputViews,
  readMobileAgentFile,
  readMobileAgentImage,
  readMobileAgentOutput,
} from "../application/mobileAgentAttachments.js";
import { actorKey, requestLabel } from "../application/mobileAgentRequestService.js";
import { mobileAgentWorkItemIsForgotten } from "../application/mobileAgentWorkItem.js";
import { boundMobileFileUploads, findBoundMobileImage, uploadRange } from "../application/mobileUploadSource.js";
import type { PairedDeviceActor } from "../contracts/common.js";
import { AppError } from "../contracts/errors.js";
import { isRequestId } from "../contracts/ids.js";
import type { MobileAgentRequestRecord } from "../contracts/mobile.js";
import { MOBILE_UPLOAD_CHUNK_BYTES } from "../contracts/mobileUploads.js";
import { saveLocalOriginal } from "../infrastructure/files/saveLocalOriginal.js";
import type { DomainStore, DomainTransaction } from "../ports/domainStore.js";

const RECENT_LIMIT = 10;

function findRequest(tx: DomainTransaction, owner: string, id: string): MobileAgentRequestRecord {
  const record = tx.findMobileAgentRequest(id);
  if (record === undefined || record.actor_key !== owner || mobileAgentWorkItemIsForgotten(tx, record.work_item_id)) {
    throw new AppError("precondition_failed", "未找到此手机的请求");
  }
  return record;
}

/** The CLI composition root resolves the configured phone before opening this view. */
export function localMobileResults(store: DomainStore, actor: PairedDeviceActor, args: readonly string[]): unknown {
  const [command, id, source, item, destination] = args;
  const owner = actorKey(actor);
  if (command === "list" && args.length === 1) {
    return store.read((tx) => ({
      requests: tx.listMobileAgentRequests(owner)
        .filter((record) => !mobileAgentWorkItemIsForgotten(tx, record.work_item_id))
        .slice(0, RECENT_LIMIT)
        .map((record) => ({
          request_id: record.request_id,
          state: record.state,
          created_at: record.created_at,
          label: requestLabel(
            tx.getObject(record.input_ref).content,
            mobileAgentImageViews(tx, record).length,
            mobileAgentFileViews(tx, record).length,
          ),
        })),
    }));
  }
  if (command === "find" && (args.length === 2 || args.length === 3)) {
    return store.read((tx) => findSavedMobileMaterials(tx, owner, { query: id, source }));
  }
  if (command === "show" && args.length === 2 && id !== undefined && isRequestId(id)) {
    return store.read((tx) => {
      const record = findRequest(tx, owner, id);
      return {
        request_id: id,
        state: record.state,
        input: tx.getObject(record.input_ref).content,
        response: record.response_ref === undefined ? null : tx.getObject(record.response_ref).content,
        images: mobileAgentImageViews(tx, record).map(({ index, mime_type }) => ({ index, mime_type })),
        files: mobileAgentFileViews(tx, record).map(({ href: _href, ...file }) => file),
        outputs: mobileAgentOutputViews(tx, record).map(({ href: _href, ...file }) => file),
      };
    });
  }
  if (command === "save" && args.length === 5 && id !== undefined && isRequestId(id) &&
    (source === "image" || source === "file" || source === "output") && destination !== undefined &&
    item !== undefined && /^[1-9][0-9]*$/u.test(item) && Number.isSafeInteger(Number(item))) {
    const index = Number(item);
    const result = store.read((tx) => {
      const record = findRequest(tx, owner, id);
      if (source === "image") return findBoundMobileImage(tx, id, index) ?? readMobileAgentImage(tx, record, index);
      if (source === "file") return boundMobileFileUploads(tx, id).find(({ file_index }) => file_index === index) ??
        readMobileAgentFile(tx, record, index);
      return readMobileAgentOutput(tx, record, index);
    });
    if ("upload_id" in result) {
      const file = uploadRange(store, result);
      saveLocalOriginal(destination, (function* () {
        for (let offset = 0; offset < file.byte_length; offset += MOBILE_UPLOAD_CHUNK_BYTES) {
          yield file.read(offset, Math.min(offset + MOBILE_UPLOAD_CHUNK_BYTES, file.byte_length));
        }
      })());
      return { saved: destination, byte_length: file.byte_length };
    }
    const bytes = Buffer.from(result.data, "base64");
    saveLocalOriginal(destination, [bytes]);
    return { saved: destination, byte_length: bytes.byteLength };
  }
  throw new AppError("invalid_request", "用法为 list、find <关键词> [image|file|output]、show <请求标识> 或 save <请求标识> <image|file|output> <序号> <本机绝对路径>");
}

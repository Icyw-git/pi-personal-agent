import { AppError } from "../contracts/errors.js";
import { MOBILE_UPLOAD_CHUNK_BYTES, MOBILE_UPLOAD_IMAGE_INDEX_BASE, type MobileUploadRecord } from "../contracts/mobileUploads.js";
import type { DomainStore, DomainTransaction } from "../ports/domainStore.js";
import type { PrivatePdfRangeSource } from "../ports/privatePdfReader.js";
import type { MobileAgentFileOutputSource } from "../ports/mobileAgentRequest.js";

export function boundMobileFileUploads(tx: DomainTransaction, requestId: string) {
  return tx.listBoundMobileUploads(requestId).filter(({ file_index }) => file_index! <= MOBILE_UPLOAD_IMAGE_INDEX_BASE);
}

export function boundMobileImageUploads(tx: DomainTransaction, requestId: string) {
  return tx.listBoundMobileUploads(requestId).filter(({ file_index }) => file_index! > MOBILE_UPLOAD_IMAGE_INDEX_BASE);
}

export function findBoundMobileImage(tx: DomainTransaction, requestId: string, index: number) {
  return boundMobileImageUploads(tx, requestId).find(({ file_index }) => file_index === MOBILE_UPLOAD_IMAGE_INDEX_BASE + index);
}

export function fileOutputFromBytes(
  file: Pick<MobileAgentFileOutputSource, "name" | "mime_type" | "kind">, bytes: Uint8Array,
): MobileAgentFileOutputSource {
  return { ...file, byte_length: bytes.byteLength, read: (begin, end) => bytes.subarray(begin, end) };
}

export function uploadRange(store: DomainStore, record: MobileUploadRecord): PrivatePdfRangeSource & { readonly representation_version: string } {
  return {
    byte_length: record.byte_length,
    representation_version: [record.upload_id, ...record.chunks].join(":"),
    read(begin, end) {
      if (begin < 0 || end <= begin || end > record.byte_length) throw new AppError("precondition_failed");
      return store.read((tx) => readMobileUploadRange(tx, record.upload_id, begin, end));
    },
  };
}

export function readMobileUploadRange(tx: DomainTransaction, id: string, begin: number, end: number): Uint8Array {
  const bytes = new Uint8Array(end - begin);
  for (let position = begin; position < end;) {
    const index = Math.floor(position / MOBILE_UPLOAD_CHUNK_BYTES);
    const start = position % MOBILE_UPLOAD_CHUNK_BYTES;
    const length = Math.min(end - position, MOBILE_UPLOAD_CHUNK_BYTES - start);
    const chunk = tx.readMobileUploadChunk(id, index, start, length);
    if (chunk?.byteLength !== length) throw new AppError("precondition_failed", "附件已不可用");
    bytes.set(chunk, position - begin);
    position += length;
  }
  return bytes;
}

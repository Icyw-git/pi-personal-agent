import { z } from "zod";
import { OBJECT_OWNER, type ObjectRef } from "../contracts/common.js";
import type { NewObject } from "../contracts/entities.js";
import { AppError } from "../contracts/errors.js";
import { makeObjectId, type DeviceId, type WorkItemId } from "../contracts/ids.js";
import type { MobileAgentArtifactRef, MobileAgentArtifactView, MobileAgentRequestRecord } from "../contracts/mobile.js";
import { requireActivePairedDevice } from "../domain/device.js";
import type { DomainStore, DomainTransaction } from "../ports/domainStore.js";
import type {
  PrivateLocalPcHistoryQuery,
  PrivatePcFileReference,
  PrivatePcHistoryQuery,
  PrivatePcHistoryResult,
  PrivatePcLocalFileReference,
  PrivatePcPdfReference,
  PrivatePcReference,
  PrivatePcWorkbookReference,
} from "../ports/privatePcFiles.js";
import { mobileAgentWorkItemIsForgotten } from "./mobileAgentWorkItem.js";
import { digestParts } from "./support.js";

const fileReferenceSchema = z.strictObject({
  file: z.strictObject({
    folder_id: z.string(), folder_label: z.string(), relative_path: z.string(), name: z.string(),
  }),
  version: z.string(),
});
const localFileReferenceSchema = z.strictObject({
  file: z.strictObject({ name: z.string() }),
  local_path: z.string().min(1).max(4096),
  version: z.string(),
});
const pcFileReferenceSchema = z.union([fileReferenceSchema, localFileReferenceSchema]);
const pdfSchema = fileReferenceSchema.extend({
  page: z.number().int().positive(),
});
const workbookSchema = fileReferenceSchema.extend({
  section: z.number().int().positive(), row: z.number().int().positive(), column: z.number().int().positive(),
});

function referenceKind(reference: PrivatePcReference): "pc_pdf" | "pc_workbook" | "pc_file" {
  if ("page" in reference) return "pc_pdf";
  if ("section" in reference) return "pc_workbook";
  return "pc_file";
}

export function pcFileObject(requestId: string, reference: PrivatePcReference): NewObject {
  const kind = referenceKind(reference);
  const position = kind === "pc_pdf" ? [String((reference as PrivatePcPdfReference).page)] :
    kind === "pc_workbook" ? [
      "xlsx",
      String((reference as PrivatePcWorkbookReference).section),
      String((reference as PrivatePcWorkbookReference).row),
      String((reference as PrivatePcWorkbookReference).column),
    ] : ["file"];
  const location = "local_path" in reference
    ? ["local", reference.local_path]
    : [reference.file.folder_id, reference.file.relative_path];
  const digest = digestParts([requestId, ...location, reference.version, ...position]);
  return {
    object_id: makeObjectId(`object_${digest}`),
    object_kind: kind === "pc_pdf" ? "mobile_agent_pc_pdf_reference" :
      kind === "pc_workbook" ? "mobile_agent_pc_workbook_reference" : "mobile_agent_pc_file_reference",
    generation: 1,
    sensitivity: "private",
    content: JSON.stringify(reference),
  };
}

function readFileReference<T>(tx: DomainTransaction, id: string, objectKind: ObjectRef["object_kind"], schema: z.ZodType<T>): T {
  const ref: ObjectRef = {
    object_id: id, owner: OBJECT_OWNER, object_kind: objectKind,
    generation: 1, object_revision: 1, sensitivity: "private",
  };
  const parsed = schema.safeParse(JSON.parse(tx.getObject(ref).content));
  if (!parsed.success) throw new AppError("internal_error", "电脑文件引用无效");
  return parsed.data;
}

export function readPcPdfReference(tx: DomainTransaction, id: string): PrivatePcPdfReference {
  return readFileReference(tx, id, "mobile_agent_pc_pdf_reference", pdfSchema);
}

export function readPcWorkbookReference(tx: DomainTransaction, id: string): PrivatePcWorkbookReference {
  return readFileReference(tx, id, "mobile_agent_pc_workbook_reference", workbookSchema);
}

export function readPcFileReference(tx: DomainTransaction, id: string): PrivatePcFileReference {
  return readFileReference(tx, id, "mobile_agent_pc_file_reference", pcFileReferenceSchema);
}

function readReference(tx: DomainTransaction, ref: MobileAgentArtifactRef): PrivatePcReference | undefined {
  switch (ref.kind) {
    case "pc_pdf": return readPcPdfReference(tx, ref.object_id);
    case "pc_workbook": return readPcWorkbookReference(tx, ref.object_id);
    case "pc_file": return readPcFileReference(tx, ref.object_id);
    default: return undefined;
  }
}

const HISTORY_REQUEST_LIMIT = 256;
const searchText = (text: string) => text.normalize("NFKC").toLowerCase().replaceAll("\\", "/");

function scanPcFileHistory<Reference extends PrivatePcReference>(
  store: DomainStore,
  deviceId: DeviceId,
  actorKey: string,
  limit: number,
  select: (reference: PrivatePcReference, record: MobileAgentRequestRecord, tx: DomainTransaction) =>
    { reference: Reference; key: string } | undefined,
  workItemId?: WorkItemId,
): PrivatePcHistoryResult<Reference> {
  return store.read((tx) => {
    requireActivePairedDevice(tx.findDevice(deviceId));
    const records = tx.listSettledMobileAgentRequestsWithPcFiles(actorKey, HISTORY_REQUEST_LIMIT + 1, workItemId);
    const seen = new Set<string>();
    const matches: PrivatePcHistoryResult<Reference>["matches"][number][] = [];
    for (const record of records.slice(0, HISTORY_REQUEST_LIMIT)) {
      if (mobileAgentWorkItemIsForgotten(tx, record.work_item_id)) continue;
      for (const { artifact } of tx.listMobileAgentArtifacts(record.request_id)) {
        const reference = readReference(tx, artifact);
        if (reference === undefined) continue;
        const match = select(reference, record, tx);
        if (match === undefined || seen.has(match.key)) continue;
        seen.add(match.key);
        matches.push({
          reference: match.reference, requested_at: record.created_at, request_id: record.request_id,
          assertAvailable: () => store.read((current) => {
            requireActivePairedDevice(current.findDevice(deviceId));
            const origin = current.findMobileAgentRequest(record.request_id);
            if (origin?.actor_key !== actorKey || origin.state !== "settled" ||
                mobileAgentWorkItemIsForgotten(current, origin.work_item_id)) {
              throw new AppError("precondition_failed", "历史电脑文件已不可用");
            }
          }),
        });
        if (matches.length > limit) break;
      }
      if (matches.length > limit) break;
    }
    const partialReasons: ("scan_limit" | "result_limit")[] = [];
    if (records.length > HISTORY_REQUEST_LIMIT) partialReasons.push("scan_limit");
    if (matches.length > limit) partialReasons.push("result_limit");
    return { matches: matches.slice(0, limit), partial: partialReasons.length > 0, partial_reasons: partialReasons };
  });
}

/** History returns existing references. The file stays in its currently configured shared folder. */
export function findPcFileHistory(
  store: DomainStore, deviceId: DeviceId, actorKey: string, input: PrivatePcHistoryQuery,
): PrivatePcHistoryResult {
  const words = searchText(input.query ?? "").split(/\s+/u).filter(Boolean);
  const path = input.relative_path === undefined ? undefined : searchText(input.relative_path);
  return scanPcFileHistory(store, deviceId, actorKey, input.limit, (reference) => {
    if ("local_path" in reference) return;
    const { file, version } = reference;
    if (!input.shared_folder_ids.has(file.folder_id) ||
        (input.folder_id !== undefined && file.folder_id !== input.folder_id)) return;
    const relative = searchText(file.relative_path);
    if (path !== undefined && relative !== path && !relative.startsWith(`${path}/`)) return;
    const label = searchText(`${file.folder_label} ${file.relative_path}`);
    if (!words.every((word) => label.includes(word))) return;
    const position = "page" in reference ? [reference.page] :
      "section" in reference ? [reference.section, reference.row, reference.column] : [];
    return { reference, key: JSON.stringify([file.folder_id, file.relative_path, version, ...position]) };
  });
}

export function findLocalPcFileHistory(
  store: DomainStore, deviceId: DeviceId, actorKey: string, input: PrivateLocalPcHistoryQuery, workItemId?: WorkItemId,
): PrivatePcHistoryResult<PrivatePcLocalFileReference> {
  const query = searchText(input.query ?? "");
  const requestQuery = input.request_query === undefined ? undefined : searchText(input.request_query);
  const scope = input.scope === "current_conversation" ? workItemId : undefined;
  if (input.scope === "current_conversation" && scope === undefined) {
    return { matches: [], partial: false, partial_reasons: [] };
  }
  return scanPcFileHistory(store, deviceId, actorKey, input.limit, (reference, record, tx) => {
    if (!("local_path" in reference) || !searchText(reference.file.name).includes(query)) return;
    if (requestQuery !== undefined && !searchText(tx.getObject(record.input_ref).content).includes(requestQuery)) return;
    return { reference, key: JSON.stringify([reference.local_path, reference.version]) };
  }, scope);
}

export function pcFileArtifact(
  tx: DomainTransaction,
  requestId: string,
  id: string,
  kind: "pc_pdf" | "pc_workbook" | "pc_file",
): MobileAgentArtifactView {
  const reference = kind === "pc_pdf" ? readPcPdfReference(tx, id) :
    kind === "pc_workbook" ? readPcWorkbookReference(tx, id) : readPcFileReference(tx, id);
  const route = kind === "pc_pdf" ? "pc-pdf" : kind === "pc_workbook" ? "pc-workbook" : "pc-file";
  const query = kind === "pc_pdf" ? `page=${(reference as PrivatePcPdfReference).page}` :
    kind === "pc_workbook" ? `section=${(reference as PrivatePcWorkbookReference).section}` +
      `&row=${(reference as PrivatePcWorkbookReference).row}&column=${(reference as PrivatePcWorkbookReference).column}` : "";
  const base = `/mobile/agent/${encodeURIComponent(requestId)}/${route}/${encodeURIComponent(id)}`;
  return {
    kind, object_id: id, revision: 1, label: reference.file.name,
    href: `${base}/preview${query === "" ? "" : `?${query}`}`, link_state: "current",
  };
}

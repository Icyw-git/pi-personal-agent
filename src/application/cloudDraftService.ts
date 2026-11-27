/**
 * LATER-05：云草稿映射的离线登记台账。
 *
 * 正式绑定从私密库中的当前本地草稿派生；只登记映射声明，不调用远端 API、
 * 不创建/更新/删除远端草稿、不接触凭据。能力由宿主显式开放，缺省全部关闭。
 */

import { AppError } from "../contracts/errors.js";
import {
  ENTITY_PREFIXES,
  isEntityId,
  makeDraftId,
} from "../contracts/ids.js";
import {
  cloudDraftCapabilitiesSchema,
  cloudDraftRefSchema,
  cloudDraftSchema,
  type CloudDraft,
  type CloudDraftCapabilities,
  type CloudDraftListView,
  type CloudDraftRegistration,
  type CloudDraftSummary,
} from "../contracts/cloudDraft.js";
import { parseInput } from "../contracts/schemas.js";
import {
  describeCloudDraft,
  registerCloudDraft,
  type CloudDraftLocalBinding,
} from "../domain/cloudDraft.js";
import { verifyDraftTx } from "./emailDraftBinding.js";
import {
  requireActor,
  requirePairedDeviceActor,
  runCommand,
  type ApplicationDeps,
} from "./support.js";

const MAX_CLOUD_DRAFTS = 64;

export interface CloudDraftBindingSource {
  get(localDraftId: string): CloudDraftLocalBinding | undefined;
}

/** 从私密库中的当前本地草稿派生绑定，调用方不能自报 revision 或摘要。 */
export class StoredEmailDraftBindingSource implements CloudDraftBindingSource {
  constructor(private readonly deps: ApplicationDeps) {}

  get(localDraftId: string): CloudDraftLocalBinding | undefined {
    if (!isEntityId(localDraftId, ENTITY_PREFIXES.draft)) return undefined;
    return this.deps.store.read((tx) => {
      const draft = tx.findEmailDraft(makeDraftId(localDraftId));
      if (draft === undefined) return undefined;
      verifyDraftTx(tx, draft, draft.preflight.connector_id);
      return {
        local_draft_id: draft.draft_id,
        account_ref: draft.account_id,
        local_revision: draft.revision,
        local_content_digest: draft.payload_digest,
      };
    });
  }
}

export class CloudDraftService {
  private readonly capabilities: CloudDraftCapabilities;
  private readonly drafts: Map<string, CloudDraft>;

  constructor(
    private readonly deps: ApplicationDeps,
    private readonly bindings: CloudDraftBindingSource,
    capabilities?: unknown,
  ) {
    this.capabilities = parseInput(
      cloudDraftCapabilitiesSchema,
      capabilities,
    ) ?? { create: false, update: false, delete: false };
    this.drafts = new Map(
      this.deps.store
        .read((tx) => tx.listCloudDrafts())
        .map((draft) => [
          draft.cloud_draft_id,
          Object.freeze({ ...draft }),
        ]),
    );
  }

  /** 登记映射声明；只校验自洽，不触碰远端。 */
  register(actor: unknown, input: unknown): CloudDraftRegistration {
    requireActor(actor);
    const draft = parseInput(cloudDraftSchema, input);
    return runCommand(this.deps, "registerCloudDraft", () => {
      if (this.drafts.has(draft.cloud_draft_id)) {
        throw new AppError("precondition_failed", "云草稿标识重复");
      }
      if (this.drafts.size >= MAX_CLOUD_DRAFTS) {
        throw new AppError("capacity_exceeded", "云草稿登记已满");
      }
      const usedRemoteRefs = new Set(
        [...this.drafts.values()].map((item) => item.remote_ref_digest),
      );
      const result = registerCloudDraft(
        this.bindings.get(draft.local_draft_id),
        draft,
        this.capabilities,
        usedRemoteRefs,
      );
      if (result.outcome === "rejected") {
        return result;
      }
      this.deps.store.transaction((tx) => {
        tx.insertCloudDraft(draft, this.deps.clock.now());
      });
      this.drafts.set(draft.cloud_draft_id, Object.freeze({ ...draft }));
      return result;
    });
  }

  /** 只读列表：不含正文、真实远端 id 或地址。 */
  list(actor: unknown): CloudDraftListView {
    requireActor(actor);
    return this.listView();
  }

  /** 已配对手机只读；手机不能创建、修改或删除云草稿。 */
  listForDevice(actor: unknown): CloudDraftListView {
    requirePairedDeviceActor(actor);
    return this.listView();
  }

  private listView(): CloudDraftListView {
    return runCommand(this.deps, "listCloudDrafts", () => {
      const drafts: CloudDraftSummary[] = [...this.drafts.values()]
        .sort((left, right) =>
          left.cloud_draft_id.localeCompare(right.cloud_draft_id),
        )
        .map((draft) => describeCloudDraft(draft));
      return Object.freeze({
        drafts: Object.freeze(drafts),
        total: drafts.length,
        confirmed: drafts.filter((draft) => draft.state === "confirmed").length,
        unknown: drafts.filter((draft) => draft.state === "unknown").length,
        drifted: drafts.filter((draft) => draft.content_match === "drift")
          .length,
        capabilities: Object.freeze({ ...this.capabilities }),
        remote_write_supported: false as const,
        real_execution: "not_run" as const,
        synthetic: true as const,
      });
    });
  }

  /** 已配对手机只读单条摘要；不授予远端写。 */
  getForDevice(actor: unknown, input: unknown): CloudDraftSummary {
    requirePairedDeviceActor(actor);
    return this.getParsed(input);
  }

  /** 单条只读摘要；未登记 `precondition_failed`。 */
  get(actor: unknown, input: unknown): CloudDraftSummary {
    requireActor(actor);
    return this.getParsed(input);
  }

  private getParsed(input: unknown): CloudDraftSummary {
    const parsed = parseInput(cloudDraftRefSchema, input);
    return runCommand(this.deps, "listCloudDrafts", () => {
      const draft = this.drafts.get(parsed.cloud_draft_id);
      if (draft === undefined) {
        throw new AppError("precondition_failed", "云草稿未登记");
      }
      return describeCloudDraft(draft);
    });
  }
}

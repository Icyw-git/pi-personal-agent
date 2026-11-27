import { z } from "zod";
import { parseInput, privateEmailDraftTargetInputSchema } from "../contracts/schemas.js";
import type { PrivateLaneToolProvider } from "./mobileAgentRequestService.js";
import type { CloudDraftCreateService } from "./cloudDraftCreateService.js";
import type { EmailDraftService } from "./emailDraftService.js";
import type { LaneToolDefinition } from "../ports/laneRunner.js";
import { digestParts, requirePairedDeviceActor } from "./support.js";

const inputSchema = z.strictObject({ target: privateEmailDraftTargetInputSchema });
const tools = [
  {
    operation: "create",
    name: "prepare_private_cloud_draft",
    label: "Prepare a cloud draft for review",
    purpose: "Prepare a copy of a local email draft in the mailbox. If creation was already attempted, reopen its record. After confirmed deletion, only prepare a new copy if the user asks to save it again.",
  },
  {
    operation: "update",
    name: "prepare_private_cloud_draft_update",
    label: "Prepare an update to an existing cloud draft",
    purpose: "Prepare to update the existing confirmed cloud copy with a newer saved local draft, when the user explicitly asks to update it. Do not use this to create a cloud draft.",
  },
  {
    operation: "delete",
    name: "prepare_private_cloud_draft_delete",
    label: "Prepare deletion of an existing cloud draft",
    purpose: "Prepare deletion of the confirmed cloud copy only when the user explicitly asks to delete the remote draft. The local draft remains available.",
  },
] as const;

export function createPrivateCloudDraftCreateTool(
  drafts: Pick<EmailDraftService, "findProposedForPairedDevice">,
  cloudDrafts: Pick<CloudDraftCreateService, "prepare" | "prepareUpdate" | "prepareDelete">,
): PrivateLaneToolProvider {
  return {
    toolsFor(actor, context) {
      const device = requirePairedDeviceActor(actor);
      return tools.map<LaneToolDefinition>(({ operation, name, label, purpose }) => ({
        name,
        label,
        description: `In the synthetic workspace, ${purpose} Use a distinctive phrase from its subject or body as target.match_text. If no unique draft matches, ask for a more specific phrase. The user reviews, approves and executes separately. This tool never calls the mailbox or sends mail.`,
        parameters: z.toJSONSchema(inputSchema),
        async execute(_id, args, signal) {
          const { target } = parseInput(inputSchema, args);
          signal?.throwIfAborted();
          const [match, ...others] = drafts.findProposedForPairedDevice(device, target);
          if (match === undefined || others.length > 0) {
            return JSON.stringify({
              status: match === undefined ? "not_found" : "ambiguous",
              message: "请提供本地草稿主题或正文中更独特的片段。",
            });
          }
          const planInput = {
            local_draft_id: match.draft.draft_id,
            operation_id: `operation_agent_${digestParts([
              `cloud-draft-${operation}`,
              device.device_id,
              context.request_id,
              match.draft.draft_id,
            ])}`,
            expires_in_ms: 10 * 60_000,
          };
          const { preview } = operation === "update"
            ? cloudDrafts.prepareUpdate(device, planInput)
            : operation === "delete" ? cloudDrafts.prepareDelete(device, planInput) : cloudDrafts.prepare(device, planInput);
          context.record_artifact?.({
            kind: "cloud_draft_create",
            object_id: preview.plan_id,
            revision: preview.local_revision,
          });
          if (preview.state === "succeeded") {
            if (preview.operation === "delete") return JSON.stringify({
              status: "cloud_draft_already_deleted",
              message: "这封草稿的云端副本已删除，可查看原删除记录。",
            });
            return JSON.stringify({
              status: operation === "update" ? "cloud_draft_version_current" : "cloud_draft_already_created",
              message: "这封草稿已有确认过的云端版本，可从本次任务结果打开记录。",
            });
          }
          if (preview.state === "unknown" || preview.state === "dispatch_intent") {
            return JSON.stringify({
              status: "cloud_draft_result_pending",
              message: "这封草稿的上次操作尚未确认，请打开原记录查询。",
            });
          }
          return JSON.stringify({
            status: operation === "update" ? "cloud_draft_update_preview_prepared" :
              operation === "delete" ? "cloud_draft_delete_preview_prepared" : "cloud_draft_preview_prepared",
            message: "已准备合成云草稿预览，请在本次任务结果中查看。",
          });
        },
      }));
    },
  };
}

import type { WorkItemId } from "../contracts/ids.js";
import type { DomainTransaction } from "../ports/domainStore.js";

export function mobileAgentWorkItemIsForgotten(
  tx: Pick<DomainTransaction, "findMobileAgentWorkItem" | "listTombstonesFor">,
  workItemId: WorkItemId | undefined,
): boolean {
  if (workItemId === undefined) return false;
  const workItem = tx.findMobileAgentWorkItem(workItemId);
  return workItem === undefined || workItem.state === "forgotten" ||
    tx.listTombstonesFor("work_item", workItemId).length > 0;
}

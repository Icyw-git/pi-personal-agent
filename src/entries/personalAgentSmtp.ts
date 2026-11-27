import { readFileSync } from "node:fs";
import { z } from "zod";
import {
  createSmtpTransport,
  SMTP_SJTU_MANIFEST,
  SmtpSendConnector,
  type SmtpTransportLike,
} from "../adapters/smtp/smtpSendConnector.js";
import type { EmailDispatchScope } from "../application/actionService.js";
import { AppError } from "../contracts/errors.js";
import { makePlanId } from "../contracts/ids.js";
import type { EmailConnector } from "../ports/emailConnector.js";
import {
  assertAccountUsable,
  assertPlanUsableNow,
  normalizeEmailAddress,
} from "../domain/action.js";
import type { SqliteDomainStore } from "../infrastructure/sqlite/domainStore.js";
import { assertPrivateLocation } from "./r6Shared.js";
import { readPasswordHidden } from "./ttyPassword.js";

export interface SmtpAcceptanceOptions extends EmailDispatchScope {
  readonly from: string;
  readonly openTransport: (from: string) => Promise<SmtpTransportLike>;
}

const scopeSchema = z.strictObject({
  from: z.string().min(3).max(320),
  plan_id: z.string().min(1).max(128),
  payload_digest: z.string().regex(/^[a-f0-9]{64}$/u),
});

export const smtpPreviewConnector: EmailConnector = {
  connector_id: SMTP_SJTU_MANIFEST.connector_id,
  async send() { return { kind: "rejected", code: "scope_denied" }; },
  async query() { return { kind: "failed", code: "connector_unavailable" }; },
};

export async function readSmtpAcceptanceOptions(
  args: readonly string[],
  readPassword = readPasswordHidden,
  openTransport = createSmtpTransport,
): Promise<SmtpAcceptanceOptions> {
  const [file] = args;
  if (file === undefined || args.length !== 1) {
    throw new AppError("invalid_request", "验收启动参数需要一份私密范围配置");
  }
  const scope = scopeSchema.parse(
    JSON.parse(readFileSync(assertPrivateLocation(file), "utf8")) as unknown,
  );
  makePlanId(scope.plan_id);
  const from = normalizeEmailAddress(scope.from);
  return {
    ...scope,
    from,
    // 主体与原预览核对通过后，才读取凭据并连接 SMTP。
    openTransport: async (verifiedFrom) => {
      const password = await readPassword("SMTP 密码（隐藏输入，按回车核验）：");
      if (password.length === 0) throw new AppError("reauth_required");
      return openTransport(verifiedFrom, password);
    },
  };
}

export function readSmtpPlanScope(
  store: SqliteDomainStore,
  planId: string,
  now: string,
): z.output<typeof scopeSchema> {
  return store.read((tx) => {
    const plan = tx.findActionPlan(makePlanId(planId));
    const account = plan === undefined ? undefined : tx.findAccount(plan.account_id);
    if (plan === undefined || account?.connector_id !== SMTP_SJTU_MANIFEST.connector_id) {
      throw new AppError("precondition_failed", "没有可用于 SMTP 验收的原计划");
    }
    if (plan.execution_state !== "awaiting_approval" && plan.execution_state !== "approved") {
      throw new AppError("precondition_failed", "原计划已不可发送，请查看原回执");
    }
    assertPlanUsableNow(plan, now);
    assertAccountUsable(account, plan.account_subject_ref, plan.consent_version);
    const binding = plan.draft_binding;
    if (binding !== undefined) {
      const draft = tx.findEmailDraft(binding.draft_id);
      if (draft?.revision !== binding.draft_revision ||
        draft.payload_digest !== binding.draft_payload_digest) {
        throw new AppError("payload_digest_mismatch");
      }
    }
    return scopeSchema.parse({
      from: normalizeEmailAddress(tx.getObject(account.subject_ref).content),
      plan_id: plan.plan_id,
      payload_digest: tx.getObject(plan.payload_digest_ref).content,
    });
  });
}

export async function bindSmtpAcceptance(
  store: SqliteDomainStore,
  options: SmtpAcceptanceOptions,
  now: string,
): Promise<SmtpSendConnector> {
  const from = normalizeEmailAddress(options.from);
  const scope = readSmtpPlanScope(store, options.plan_id, now);
  if (scope.from !== from) throw new AppError("account_subject_mismatch");
  if (scope.payload_digest !== options.payload_digest) {
    throw new AppError("payload_digest_mismatch");
  }
  const connector = new SmtpSendConnector({ from, transport: await options.openTransport(from) });
  const verification = await connector.verify();
  if (verification.kind !== "ok") {
    throw new AppError(verification.kind === "auth_failed" ? "reauth_required" : "connector_unavailable");
  }
  return connector;
}

import { AppError } from "../contracts/errors.js";
import type { ObservationSourceBinding } from "../contracts/observation.js";
import type { AccountAuthService } from "./accountAuthService.js";
import type { ConnectorRegistry } from "./connectorRegistry.js";
import type { ApplicationDeps } from "./support.js";

export interface ObservationReadAuthGate {
  assertReadAuthorized(binding: ObservationSourceBinding): void;
}

export function createObservationReadAuthGate({
  deps,
  registry,
  auth,
}: {
  readonly deps: ApplicationDeps;
  readonly registry: ConnectorRegistry;
  readonly auth: Pick<AccountAuthService, "sessionsForAccount">;
}): ObservationReadAuthGate {
  return {
    assertReadAuthorized(binding): void {
      const account = binding.scope_kind === "account"
        ? deps.store.read((tx) => tx.findAccount(binding.scope_id))
        : undefined;
      const manifest = registry.find(binding.connector_id);
      if (
        account === undefined ||
        account.connector_id !== binding.connector_id ||
        account.service !== binding.source_kind ||
        manifest === undefined ||
        !auth.sessionsForAccount(account.account_id).some((session) =>
          session.read_authorized &&
          session.transport === "network" &&
          session.auth_kind === manifest.auth_kind,
        )
      ) {
        throw new AppError("reauth_required", "轮询需要当前来源的有效只读认证会话");
      }
    },
  };
}

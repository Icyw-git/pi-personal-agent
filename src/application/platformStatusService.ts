/**
 * 当前数据根的平台维护投影。仅本机管理入口可读，不查秘密或远端状态。
 * 元数据存在不等于凭据实体存在，也不等于认证、主体或写批准有效。
 */
import type { AccountConnection } from "../contracts/action.js";
import type { ConnectorAuthKind, ConnectorManifest } from "../contracts/connector.js";
import type { CredentialKind, CredentialMetadata } from "../contracts/credential.js";
import type { PlatformPackDescriptor } from "../contracts/platform.js";
import type { Clock } from "../ports/clock.js";
import type { DomainStore } from "../ports/domainStore.js";
import type { PlatformPackRegistry } from "./platformPackRegistry.js";
import { requireActor } from "./support.js";

export type PlatformCredentialState =
  | "not_required"
  | "runtime_required"
  | "missing"
  | "metadata_expired"
  | "metadata_present";

export interface PlatformAccountStatus {
  readonly account_id: string;
  readonly state: AccountConnection["state"];
  readonly health: AccountConnection["health"];
  readonly credential_state: PlatformCredentialState;
  readonly read_scope_declared: boolean;
  readonly write_scope_declared: boolean;
  readonly authentication: "not_checked";
  readonly remote_subject: "not_checked";
}

export interface PlatformStatus {
  readonly pack_id: string;
  readonly version: string;
  readonly host_api_version: number;
  readonly credential_storage: PlatformPackDescriptor["credential_storage"];
  readonly connectors: readonly {
    readonly connector_id: string;
    readonly service: ConnectorManifest["service"];
    readonly capabilities: ConnectorManifest["capabilities"];
    readonly accounts: readonly PlatformAccountStatus[];
  }[];
}

const CREDENTIAL_KIND: Readonly<Record<ConnectorAuthKind, CredentialKind>> = {
  password: "password",
  personal_access_token: "personal_access_token",
  oauth2: "oauth_refresh_token",
  cookie_session: "cookie_session",
  qr_session: "qr_session",
};

export class PlatformStatusService {
  constructor(private readonly options: {
    readonly store: DomainStore;
    readonly clock: Clock;
    readonly platforms: PlatformPackRegistry;
  }) {}

  list(actor: unknown): readonly PlatformStatus[] {
    requireActor(actor);
    const now = Date.parse(this.options.clock.now());
    return this.options.store.read((tx) => {
      const accounts = tx.listAccounts();
      const credentials = tx.listCredentials();
      return this.options.platforms.list().map((pack) => ({
        pack_id: pack.pack_id,
        version: pack.version,
        host_api_version: pack.host_api_version,
        credential_storage: pack.credential_storage,
        connectors: pack.connectors.map((connector) => ({
          connector_id: connector.connector_id,
          service: connector.service,
          capabilities: connector.capabilities,
          accounts: accounts
            .filter((account) => account.connector_id === connector.connector_id)
            .map((account) => accountStatus(account, connector, pack, credentials, now)),
        })),
      }));
    });
  }
}

function accountStatus(
  account: AccountConnection,
  connector: ConnectorManifest,
  pack: PlatformPackDescriptor,
  credentials: readonly CredentialMetadata[],
  now: number,
): PlatformAccountStatus {
  const matching = credentials.filter((entry) =>
    entry.account_id === account.account_id &&
    entry.connector_id === connector.connector_id &&
    entry.kind === CREDENTIAL_KIND[connector.auth_kind],
  );
  const valid = matching.filter((entry) =>
    entry.expires_at === undefined || Date.parse(entry.expires_at) > now,
  );
  const credentialState: PlatformCredentialState =
    pack.credential_storage === "none" ? "not_required" :
    pack.credential_storage === "ephemeral" ? "runtime_required" :
    matching.length === 0 ? "missing" :
    valid.length === 0 ? "metadata_expired" : "metadata_present";
  const scopes = pack.credential_storage === "vault"
    ? valid.flatMap((entry) => entry.scopes) : [];
  return {
    account_id: account.account_id,
    state: account.state,
    health: account.health,
    credential_state: credentialState,
    read_scope_declared: scopes.includes("read"),
    write_scope_declared: scopes.includes("write"),
    authentication: "not_checked",
    remote_subject: "not_checked",
  };
}

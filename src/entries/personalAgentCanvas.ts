import { CanvasReadConnector, type CanvasFetch } from "../adapters/canvas/canvasReadConnector.js";
import { CANVAS_CONNECTOR_ID, canvasManifest } from "../adapters/canvas/manifest.js";
import { ConnectorAccountService } from "../application/connectorAccountService.js";
import { ConnectorRegistry } from "../application/connectorRegistry.js";
import { CourseReadService } from "../application/courseReadService.js";
import { CourseFilePreflightService } from "../application/courseFilePreflightService.js";
import { CourseUploadPlanService } from "../application/courseUploadPlanService.js";
import { CredentialVaultService } from "../application/credentialVault.js";
import { createPrivateCourseTools } from "../application/privateCourseAgentTools.js";
import { requireActor, type ApplicationDeps } from "../application/support.js";
import type { LocalWorkbenchActor } from "../contracts/common.js";
import type { CredentialMetadata } from "../contracts/credential.js";
import { AppError } from "../contracts/errors.js";
import { assertAccountUsable } from "../domain/action.js";
import { NodeLocalFileSource } from "../infrastructure/files/nodeLocalFileSource.js";
import { resolveLocalPcFilePath } from "../infrastructure/files/privatePcFileSource.js";
import type { DomainTransaction } from "../ports/domainStore.js";
import type { PrivateCalendarOccurrence, PrivateCalendarResult, PrivateCalendarWindow } from "../ports/privateCalendar.js";
import type { SecretStore } from "../ports/secretStore.js";

const ACCOUNT_ID = "canvas-oc-sjtu";
const CREDENTIAL_KIND = "personal_access_token";

export function getPersonalAgentCanvasCredential(tx: DomainTransaction) {
  return tx.findCredentialByBinding(ACCOUNT_ID, CANVAS_CONNECTOR_ID, CREDENTIAL_KIND);
}

export interface PersonalAgentCanvasOptions {
  readonly secrets: SecretStore;
  readonly fetchImpl?: CanvasFetch | undefined;
}

/** Explicit local enrollment. Verify the token's owner before any credential is saved. */
export async function connectPersonalAgentCanvas(
  deps: ApplicationDeps,
  actor: LocalWorkbenchActor,
  token: string,
  { secrets, fetchImpl }: PersonalAgentCanvasOptions,
): Promise<void> {
  requireActor(actor);
  if (token.trim() === "") throw new AppError("invalid_request", "Canvas 令牌不能为空");
  const existingSubject = deps.store.read((tx) => {
    const account = tx.findAccount(ACCOUNT_ID);
    if (account === undefined) return undefined;
    if (account.connector_id !== CANVAS_CONNECTOR_ID || account.service !== "course") {
      throw new AppError("precondition_failed", "课程账户已绑定其他连接器");
    }
    assertAccountUsable(account, account.subject_ref, account.consent_version);
    return tx.getObject(account.subject_ref).content;
  });
  const probe = new CanvasReadConnector({ accessToken: () => token, fetchImpl });
  const { remote_user_id: subject } = await probe.readSubject();
  if (existingSubject === undefined) {
    new ConnectorAccountService(deps, new ConnectorRegistry([canvasManifest])).connect(actor, {
      account_id: ACCOUNT_ID,
      connector_id: CANVAS_CONNECTOR_ID,
      subject,
    });
  } else if (subject !== existingSubject) {
    throw new AppError("account_subject_mismatch");
  }
  await new CredentialVaultService(deps, secrets).put(actor, {
    account_id: ACCOUNT_ID,
    connector_id: CANVAS_CONNECTOR_ID,
    kind: CREDENTIAL_KIND,
    scopes: ["read"],
    secret: token,
  });
}

/** Resolve only metadata during startup. The token lives inside one trusted read callback. */
function canvasReadAccess(deps: ApplicationDeps, { secrets, fetchImpl }: PersonalAgentCanvasOptions) {
  const vault = new CredentialVaultService(deps, secrets);
  return async <T>(read: (connector: CanvasReadConnector, credential: CredentialMetadata) => Promise<T>): Promise<T> => {
    const credential = deps.store.read(getPersonalAgentCanvasCredential);
    if (!credential?.scopes.includes("read")) throw new AppError("reauth_required");
    return vault.use(credential.credential_id, "read", (token) => {
      const connector = new CanvasReadConnector({ accessToken: () => token, fetchImpl });
      return read(connector, credential);
    });
  };
}

export function bindPersonalAgentCanvas(deps: ApplicationDeps, options: PersonalAgentCanvasOptions) {
  if (!deps.store.read(getPersonalAgentCanvasCredential)?.scopes.includes("read")) return undefined;
  const access = canvasReadAccess(deps, options);
  const source = new NodeLocalFileSource();
  const preflight = new CourseFilePreflightService({ deps, files: {
    snapshot: (path, maxBytes) => source.snapshot(resolveLocalPcFilePath(path), maxBytes),
  } });
  return createPrivateCourseTools(
    deps.store,
    (read) => access((connector) => read(new CourseReadService({ deps, connector }))),
    ACCOUNT_ID,
    (actor, input, requestId, signal) => access((connector) => {
      const courseRead = new CourseReadService({ deps, connector });
      return new CourseUploadPlanService({ deps, preflight, courseRead }).prepareForDevice(actor, input, requestId, signal);
    }),
  );
}

export function bindPersonalAgentCanvasCalendar(deps: ApplicationDeps, options: PersonalAgentCanvasOptions) {
  const access = canvasReadAccess(deps, options);
  interface ReadBinding {
    readonly accountRevision: number;
    readonly credential: CredentialMetadata;
  }
  const canRead = (tx: DomainTransaction, binding?: ReadBinding): boolean => {
    const account = tx.findAccount(ACCOUNT_ID);
    const credential = getPersonalAgentCanvasCredential(tx);
    return account?.state === "active" && credential !== undefined && credential.scopes.includes("read") &&
      (credential.expires_at === undefined || credential.expires_at > deps.clock.now()) &&
      (binding === undefined || (
        account.revision === binding.accountRevision &&
        credential.credential_id === binding.credential.credential_id &&
        credential.updated_at === binding.credential.updated_at
      ));
  };
  const assertCurrent = (binding: ReadBinding): void => {
    if (!deps.store.read((tx) => canRead(tx, binding))) throw new AppError("reauth_required");
  };
  const read = (window: PrivateCalendarWindow, incompleteOnly: boolean) => access(async (connector, credential) => {
    const { subject, binding } = deps.store.read((tx) => {
      const account = tx.findAccount(credential.account_id);
      if (account === undefined) throw new AppError("reauth_required");
      return { subject: tx.getObject(account.subject_ref).content, binding: { accountRevision: account.revision, credential } };
    });
    assertCurrent(binding);
    if ((await connector.readSubject()).remote_user_id !== subject) throw new AppError("account_subject_mismatch");
    assertCurrent(binding);
    const result = await connector.readPlannerCalendar(window, incompleteOnly);
    assertCurrent(binding);
    return { result, binding };
  });
  let snapshot: {
    readonly key: string;
    readonly expiresAt: number;
    readonly result: PrivateCalendarResult<PrivateCalendarOccurrence>;
    readonly binding: ReadBinding;
  } | undefined;
  return {
    async read(window: PrivateCalendarWindow): Promise<PrivateCalendarResult> {
      const { result } = await read(window, false);
      if (result.status !== "ok") return result;
      return { ...result, events: result.events.map(({ event }) => event) };
    },
    canUseSnapshot(tx: DomainTransaction): boolean {
      return canRead(tx, snapshot?.binding);
    },
    readOccurrences(window: PrivateCalendarWindow): PrivateCalendarResult<PrivateCalendarOccurrence> {
      return snapshot?.key === JSON.stringify(window) && snapshot.expiresAt > Date.parse(deps.clock.now())
        ? snapshot.result : { status: "unavailable" };
    },
    async refresh(window: PrivateCalendarWindow): Promise<void> {
      try {
        const { result, binding } = await read(window, true);
        snapshot = { key: JSON.stringify(window), expiresAt: Date.parse(deps.clock.now()) + 90_000, result, binding };
      } catch (error) {
        snapshot = undefined;
        deps.logger.warn("calendar.canvas_read_failed", { code: error instanceof AppError ? error.code : "internal_error" });
      }
    },
  };
}

/** NEXT-03: a host stages one selected upload file for one enrolled device. */
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { EMBEDDED_APPROVAL_POLICY_VERSION } from "../contracts/action.js";
import type { LocalWorkbenchActor } from "../contracts/common.js";
import type { CourseUploadPlan } from "../contracts/course.js";
import { AppError } from "../contracts/errors.js";
import { makeDeviceId, makeUploadPlanId, type DeviceId, type UploadPlanId } from "../contracts/ids.js";
import type { MobileSessionContext } from "../contracts/mobileHttp.js";
import { parseInput } from "../contracts/schemas.js";
import { assertAccountUsable } from "../domain/action.js";
import { courseUploadApprovalMatchesFile } from "../domain/courseApprovalBinding.js";
import { touchDeviceVerification } from "../domain/device.js";
import type { DomainTransaction } from "../ports/domainStore.js";
import type { WebAuthnVerifier } from "../ports/webauthnVerifier.js";
import { issueEmbeddedApprovalNonce } from "./approvalNonce.js";
import type { CourseUploadDispatchService } from "./courseUploadDispatchService.js";
import type { CourseUploadPlanService } from "./courseUploadPlanService.js";
import { assertUploadable, SYNTHETIC_COURSE_UPLOAD_CONNECTOR_ID } from "./courseUploadBinding.js";
import { parseStoredWebAuthnCredential } from "./deviceCredential.js";
import { parseMobileApproval, verifyMobileApprovalCredential } from "./mobileApprovalCredential.js";
import { assertTailscaleCredential, type TailscalePeer } from "./tailscaleDeviceCredential.js";
import type { TailscaleApprovalSession } from "./tailscaleMobileAccess.js";
import { digestParts, pairedDeviceActor, pairedDeviceApprover, requireActor, type ApplicationDeps } from "./support.js";

export const MOBILE_COURSE_UPLOAD_PATH = "/mobile/course-upload";
const slotTtlMs = 10 * 60_000;
const challengeTtlMs = 2 * 60_000;
const approvalTtlMs = 5 * 60_000;
const dispatchInput = z.strictObject({ expected_revision: z.number().int().positive() });

interface CourseUploadDeviceOptions {
  readonly deps: ApplicationDeps;
  readonly plans: CourseUploadPlanService;
  readonly dispatch: CourseUploadDispatchService;
  readonly verifier: WebAuthnVerifier;
  readonly tailscalePeer?: TailscalePeer | undefined;
  readonly origin: string;
  readonly rpId: string;
}

export interface MobileCourseUploadView {
  readonly revision: number;
  readonly account_id: string;
  readonly course_id: string;
  readonly assignment_id: string;
  readonly assignment_name: string;
  readonly file: { readonly name: string; readonly byte_length: number };
  readonly authorized_until: string;
  readonly state: "prepared" | "approved" | "unavailable" | "intent_recorded" | "succeeded" | "failed" | "unknown";
}

function requireDevice(tx: DomainTransaction, id: DeviceId, credentialObjectId?: string) {
  const device = tx.findDevice(id);
  if (device === undefined || device.node_id === undefined) throw new AppError("device_unpaired");
  if (device.state === "frozen") throw new AppError("device_frozen");
  if (device.state === "revoked") throw new AppError("device_revoked");
  if (device.state !== "active" || device.credential_ref === undefined) throw new AppError("device_key_missing");
  if (credentialObjectId !== undefined && device.credential_ref.object_id !== credentialObjectId) throw new AppError("unauthenticated");
  return { device, ref: device.credential_ref };
}

function canApproveFile(plan: CourseUploadPlan): boolean {
  return plan.state === "prepared" ||
    (plan.state === "approved" && plan.approval?.consumed_at !== undefined);
}

function assertFileAvailable(tx: DomainTransaction, plan: CourseUploadPlan, planId: UploadPlanId, fileIndex: number): void {
  if (tx.findCourseUploadDispatchByPlanFile(planId, fileIndex) !== undefined) {
    throw new AppError("action_already_dispatched");
  }
  if (!canApproveFile(plan)) throw new AppError("precondition_failed");
}

/** Only an explicit local host composition can construct this slot; no phone-supplied paths. */
export class CourseUploadDeviceService {
  private readonly actor: LocalWorkbenchActor;
  private readonly deadline: number;
  private readonly deviceId: DeviceId;
  private readonly planId;
  private readonly binding;
  private readonly localPath: string;
  private ticket: { readonly challenge_id: string; readonly challenge_digest: string; readonly expires_at: string } | undefined;
  private approving = false;

  constructor(private readonly options: CourseUploadDeviceOptions, actor: unknown, slot: {
    readonly planId: string;
    readonly expectedRevision: number;
    readonly deviceId: string;
    readonly localPath: string;
    readonly fileIndex?: number;
  }) {
    this.actor = requireActor(actor);
    options.dispatch.assertSyntheticDeviceUploadAvailable();
    this.deadline = Date.parse(options.deps.clock.now()) + slotTtlMs;
    this.deviceId = makeDeviceId(slot.deviceId);
    this.planId = makeUploadPlanId(slot.planId);
    this.localPath = slot.localPath;
    this.binding = options.deps.store.read((tx) => {
      const { device, ref } = requireDevice(tx, this.deviceId);
      if (options.tailscalePeer !== undefined) {
        assertTailscaleCredential(tx, device, options.origin, options.tailscalePeer);
      } else {
        const credential = parseStoredWebAuthnCredential(tx.getObject(ref).content);
        if (credential.origin !== options.origin || credential.rp_id !== options.rpId) throw new AppError("origin_mismatch");
      }
      const plan = tx.findCourseUploadPlan(this.planId);
      if (plan === undefined) throw new AppError("precondition_failed");
      if (plan.revision !== slot.expectedRevision) throw new AppError("revision_conflict");
      const fileIndex = slot.fileIndex ?? (plan.files.length === 1 ? 0 : undefined);
      if (fileIndex === undefined || plan.files[fileIndex] === undefined) {
        throw new AppError("precondition_failed", "请在本机选定计划中的一个文件");
      }
      assertFileAvailable(tx, plan, this.planId, fileIndex);
      const account = tx.findAccount(plan.account_id);
      if (account?.connector_id !== SYNTHETIC_COURSE_UPLOAD_CONNECTOR_ID) throw new AppError("connector_unavailable");
      assertAccountUsable(account, account.subject_ref, account.consent_version);
      return {
        revision: plan.revision, planDigest: plan.plan_digest, fileDigest: plan.snapshot_digest,
        fileIndex,
        accountId: plan.account_id, accountSubject: account.subject_ref, consentVersion: account.consent_version,
        credentialObjectId: ref.object_id,
      };
    });
  }

  visibleTo(session: MobileSessionContext): boolean {
    return session.device_id === this.deviceId && session.credential_ref === this.binding.credentialObjectId &&
      Date.parse(this.options.deps.clock.now()) < this.deadline;
  }

  private assertSession(session: MobileSessionContext): void {
    if (session.device_id !== this.deviceId || session.credential_ref !== this.binding.credentialObjectId) throw new AppError("forbidden");
    if (!(Date.parse(this.options.deps.clock.now()) < this.deadline)) throw new AppError("action_expired");
  }

  private current(tx: DomainTransaction) {
    const plan = tx.findCourseUploadPlan(this.planId);
    if (plan === undefined || plan.plan_digest !== this.binding.planDigest ||
        plan.snapshot_digest !== this.binding.fileDigest || plan.account_id !== this.binding.accountId) {
      throw new AppError("precondition_failed");
    }
    const account = assertAccountUsable(tx.findAccount(plan.account_id), this.binding.accountSubject, this.binding.consentVersion);
    if (account.connector_id !== SYNTHETIC_COURSE_UPLOAD_CONNECTOR_ID) throw new AppError("connector_unavailable");
    return plan;
  }

  private pendingApproval(tx: DomainTransaction) {
    const plan = this.current(tx);
    if (plan.revision !== this.binding.revision) throw new AppError("revision_conflict");
    assertFileAvailable(tx, plan, this.planId, this.binding.fileIndex);
    return plan;
  }

  preview(session: MobileSessionContext): MobileCourseUploadView {
    this.assertSession(session);
    return this.options.deps.store.read((tx) => {
      requireDevice(tx, this.deviceId, this.binding.credentialObjectId);
      const plan = this.current(tx);
      const file = plan.files[this.binding.fileIndex];
      if (file === undefined) throw new AppError("precondition_failed");
      const record = tx.findCourseUploadDispatchByPlanFile(this.planId, this.binding.fileIndex);
      const isApproved = plan.state === "approved" && plan.revision === this.binding.revision + 1 &&
        courseUploadApprovalMatchesFile(plan, this.binding.fileIndex) &&
        plan.approval?.approver?.device_id === this.deviceId && plan.approval.consumed_at === undefined &&
        Date.parse(this.options.deps.clock.now()) < Date.parse(plan.approval.expires_at);
      return {
        revision: plan.revision, account_id: plan.account_id,
        course_id: plan.remote_course_id, assignment_id: plan.remote_assignment_id, assignment_name: plan.assignment.name,
        file: { name: file.name, byte_length: file.byte_length },
        authorized_until: isApproved && plan.approval !== undefined ? plan.approval.expires_at : new Date(this.deadline).toISOString(),
        state: record?.state ?? (isApproved ? "approved" :
          canApproveFile(plan) && plan.revision === this.binding.revision ? "prepared" : "unavailable"),
      };
    });
  }

  challenge(session: MobileSessionContext, input: unknown) {
    parseInput(z.strictObject({}), input);
    this.assertSession(session);
    const plan = this.options.deps.store.read((tx) => {
      requireDevice(tx, this.deviceId, this.binding.credentialObjectId);
      return this.pendingApproval(tx);
    });
    const now = Date.parse(this.options.deps.clock.now());
    if (this.ticket === undefined || now >= Date.parse(this.ticket.expires_at)) {
      const challengeId = `challenge_${randomBytes(24).toString("hex")}`;
      const expires = new Date(Math.min(now + challengeTtlMs, this.deadline)).toISOString();
      this.ticket = {
        challenge_id: challengeId, expires_at: expires,
        challenge_digest: digestParts([
          "course.upload.device.v1", challengeId, this.deviceId, this.binding.credentialObjectId, this.planId,
          String(plan.revision), this.binding.accountSubject.object_id, String(this.binding.accountSubject.object_revision),
          String(this.binding.consentVersion), String(EMBEDDED_APPROVAL_POLICY_VERSION),
          String(this.binding.fileIndex), plan.plan_digest, plan.snapshot_digest,
          this.options.origin, this.options.rpId, expires,
        ]),
      };
    }
    return { ...this.ticket, plan_revision: plan.revision };
  }

  async approve(
    session: MobileSessionContext,
    input: unknown,
    assertSessionCurrent: () => void,
    trusted?: TailscaleApprovalSession,
  ): Promise<{ revision: number }> {
    const proof = parseMobileApproval(input, trusted);
    this.assertSession(session);
    const ticket = this.ticket;
    if (ticket === undefined || ticket.challenge_id !== proof.challenge_id) throw new AppError("challenge_invalidated");
    if (this.approving) throw new AppError("precondition_failed");
    if (proof.expected_revision !== this.binding.revision) throw new AppError("revision_conflict");
    const requireTicket = (now: string): void => {
      if (this.ticket !== ticket) throw new AppError("challenge_invalidated");
      if (!(Date.parse(now) < Date.parse(ticket.expires_at))) throw new AppError("challenge_expired");
    };
    requireTicket(this.options.deps.clock.now());
    this.approving = true;
    try {
      const plan = this.options.deps.store.read((tx) => this.pendingApproval(tx));
      await this.options.plans.assertDeviceFileSnapshotCurrent(this.actor, plan, this.binding.fileIndex, this.localPath);
      assertSessionCurrent();
      this.assertSession(session);
      const now = this.options.deps.clock.now();
      requireTicket(now);
      const revision = this.options.deps.store.transaction((tx) => {
        const current = this.pendingApproval(tx);
        const { device } = requireDevice(tx, this.deviceId, this.binding.credentialObjectId);
        const ref = verifyMobileApprovalCredential(tx, device, proof, ticket.challenge_digest, now, this.options, trusted);
        assertUploadable(current.assignment, current.files, now);
        tx.updateDevice({ ...touchDeviceVerification(device, now), credential_ref: ref }, device.revision);
        tx.updateCourseUploadPlan({
          ...current, revision: current.revision + 1, state: "approved", updated_at: now,
          approval: {
            approved_by: "local_user", approved_at: now, approver: pairedDeviceApprover(this.deviceId),
            account_subject_ref: this.binding.accountSubject, consent_version: this.binding.consentVersion,
            policy_version: EMBEDDED_APPROVAL_POLICY_VERSION,
            nonce_ref: issueEmbeddedApprovalNonce(this.options.deps, tx, now),
            expires_at: new Date(Math.min(Date.parse(now) + approvalTtlMs, this.deadline)).toISOString(),
            plan_revision: current.revision, plan_digest: current.plan_digest, snapshot_digest: current.snapshot_digest,
            ...(current.files.length === 1 ? {} : { file_index: this.binding.fileIndex }),
          },
        }, current.revision);
        return current.revision + 1;
      });
      this.ticket = undefined;
      return { revision };
    } finally {
      this.approving = false;
    }
  }

  async dispatch(session: MobileSessionContext, input: unknown, assertSessionCurrent: () => void) {
    const parsed = parseInput(dispatchInput, input);
    this.assertSession(session);
    if (parsed.expected_revision !== this.binding.revision + 1) throw new AppError("revision_conflict");
    const result = await this.options.dispatch.dispatchFileFromDevice(pairedDeviceActor(this.deviceId), {
      planId: this.planId, localActor: this.actor, localPath: this.localPath, expectedRevision: parsed.expected_revision,
      fileIndex: this.binding.fileIndex,
      assertSession: () => { assertSessionCurrent(); this.assertSession(session); },
      assertDeviceCurrent: (tx) => { requireDevice(tx, this.deviceId, this.binding.credentialObjectId); this.current(tx); },
    });
    return { state: result.state };
  }
}

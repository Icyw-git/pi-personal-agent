import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { AppError } from "../contracts/errors.js";
import type { DeviceId } from "../contracts/ids.js";
import type { MobileSessionContext } from "../contracts/mobileHttp.js";
import { deviceWebAuthnApproveInputSchema, parseInput } from "../contracts/schemas.js";
import { requireActivePairedDevice } from "../domain/device.js";
import type { MobileHttpBoundary } from "./mobileHttpBoundary.js";
import type { ApplicationDeps } from "./support.js";
import { assertTailscaleCredential, type TailscalePeer } from "./tailscaleDeviceCredential.js";

export const tailscaleApprovalSchema = deviceWebAuthnApproveInputSchema.pick({
  challenge_id: true,
  expected_revision: true,
}).extend({ confirmation: z.string().regex(/^[A-Za-z0-9_-]{43}$/u) });

export type TailscaleApprovalSession = Pick<MobileSessionContext, "device_id" | "credential_ref"> & {
  readonly peer: TailscalePeer;
};

interface Challenge {
  readonly challenge_id: string;
  readonly plan_revision: number;
}

export class TailscaleMobileAccess {
  private readonly confirmationKey = randomBytes(32);

  constructor(
    private readonly deps: ApplicationDeps,
    private readonly sessions: MobileHttpBoundary,
    private readonly origin: string,
    readonly deviceId: DeviceId,
    private readonly enrolledPeer: TailscalePeer,
  ) {}

  /** Only the host transport can supply peer. HTTP headers and bodies never supply identity. */
  requirePeer(request: Request, peer: TailscalePeer | undefined, navigation: "normal" | "external" = "normal") {
    if (navigation === "external") this.sessions.assertExternalDocumentNavigation(request);
    else this.sessions.assertPublicRequest(request);
    if (peer === undefined) throw new AppError("unauthenticated");
    if (peer.node_id !== this.enrolledPeer.node_id || peer.user_id !== this.enrolledPeer.user_id) {
      throw new AppError("actor_mismatch");
    }
    return this.deps.store.read((tx) => {
      const device = requireActivePairedDevice(tx.findDevice(this.deviceId));
      assertTailscaleCredential(tx, device, this.origin, peer);
      return device;
    });
  }

  login(request: Request, peer: TailscalePeer | undefined) {
    const device = this.requirePeer(request, peer);
    return this.sessions.createSession(device.device_id, device.credential_ref?.object_id);
  }

  assertSession(context: MobileSessionContext): void {
    if (context.device_id !== this.deviceId || context.credential_ref === undefined) {
      throw new AppError("actor_mismatch");
    }
  }

  approve(context: MobileSessionContext, input: unknown): TailscaleApprovalSession {
    const parsed = parseInput(tailscaleApprovalSchema, input);
    const expected = this.confirmation(context, {
      challenge_id: parsed.challenge_id, plan_revision: parsed.expected_revision,
    });
    if (!timingSafeEqual(Buffer.from(parsed.confirmation), Buffer.from(expected))) {
      throw new AppError("forbidden");
    }
    return { device_id: context.device_id, credential_ref: context.credential_ref, peer: this.enrolledPeer };
  }

  confirmation(context: MobileSessionContext, challenge: Challenge): string {
    return createHmac("sha256", this.confirmationKey)
      .update(JSON.stringify([
        this.origin, context.session_id, context.device_id, context.credential_ref,
        challenge.challenge_id, challenge.plan_revision,
      ]))
      .digest("base64url");
  }
}

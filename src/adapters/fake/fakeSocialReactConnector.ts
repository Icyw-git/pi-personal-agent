/**
 * 合成互动连接器（L0）。
 *
 * 只在内存中保存“账号 + 目标对象 + 反应”的当前状态；不连接任何真实平台。
 * `react` 设置目标状态而不是 toggle：重复设置同一状态返回 `changed=false`。
 */

import { AppError, type ErrorCode } from "../../contracts/errors.js";
import type { ConnectorManifest } from "../../contracts/connector.js";
import {
  SOCIAL_REACT_OBJECT_VERSION,
  type SocialReactionState,
} from "../../contracts/social.js";
import type {
  SocialQueryRequest,
  SocialQueryResult,
  SocialReactConnector,
  SocialReactRequest,
  SocialReactResult,
} from "../../ports/socialReactConnector.js";

export type FakeSocialReactStep =
  | { readonly kind: "accepted"; readonly changed?: boolean | undefined }
  | { readonly kind: "rejected"; readonly code: ErrorCode }
  | { readonly kind: "throw" }
  | { readonly kind: "hang" }
  | { readonly kind: "invalid" };

export type FakeSocialQueryStep =
  | {
      readonly kind: "found";
      readonly state?: SocialReactionState | undefined;
      readonly object_version?: string | undefined;
    }
  | { readonly kind: "not_found" }
  | { readonly kind: "failed"; readonly code: ErrorCode }
  | { readonly kind: "throw" }
  | { readonly kind: "hang" }
  | { readonly kind: "invalid" };

/** 合成连接器 manifest：声明互动读取、反应与回执查询，仅用于 L0。 */
export const FAKE_SOCIAL_MANIFEST: ConnectorManifest = {
  connector_id: "fake-social",
  service: "social",
  display_name: "合成互动连接器",
  auth_kind: "password",
  capabilities: ["social.read", "social.react"],
  allowed_hosts: ["fake-social.test"],
  receipt_query: true,
};

interface RemoteState {
  readonly state: SocialReactionState;
  readonly objectVersion: string;
}

export class FakeSocialReactConnector implements SocialReactConnector {
  readonly connector_id = FAKE_SOCIAL_MANIFEST.connector_id;
  readonly sent: SocialReactRequest[] = [];
  readonly queries: SocialQueryRequest[] = [];
  readonly changed: boolean[] = [];
  maxConcurrentReacts = 0;

  private readonly reactSteps: FakeSocialReactStep[];
  private readonly querySteps: FakeSocialQueryStep[];
  private readonly states = new Map<string, RemoteState>();
  private activeReacts = 0;

  constructor(options: {
    readonly reactSteps?: readonly FakeSocialReactStep[] | undefined;
    readonly querySteps?: readonly FakeSocialQueryStep[] | undefined;
  } = {}) {
    this.reactSteps = [...(options.reactSteps ?? [])];
    this.querySteps = [...(options.querySteps ?? [])];
  }

  get reactCount(): number {
    return this.sent.length;
  }

  get queryCount(): number {
    return this.queries.length;
  }

  queueReact(step: FakeSocialReactStep): void {
    this.reactSteps.push(step);
  }

  queueQuery(step: FakeSocialQueryStep): void {
    this.querySteps.push(step);
  }

  /** 测试辅助：读取合成远端当前状态，不产生调用计数。 */
  stateOf(accountId: string, objectId: string, reaction: string): SocialReactionState {
    return this.states.get(this.key(accountId, objectId, reaction))?.state ?? "absent";
  }

  async react(request: SocialReactRequest): Promise<SocialReactResult> {
    this.sent.push(request);
    this.activeReacts += 1;
    this.maxConcurrentReacts = Math.max(this.maxConcurrentReacts, this.activeReacts);
    try {
      return this.handleReact(request);
    } finally {
      this.activeReacts -= 1;
    }
  }

  private handleReact(
    request: SocialReactRequest,
  ): Promise<SocialReactResult> | SocialReactResult {
    const step = this.reactSteps.shift() ?? { kind: "accepted" };
    switch (step.kind) {
      case "accepted": {
        const key = this.key(
          request.account_id,
          request.target.object_id,
          request.payload.reaction,
        );
        const previous = this.states.get(key)?.state ?? "absent";
        const next = request.payload.desired_state;
        const changed = step.changed ?? previous !== next;
        this.states.set(key, {
          state: next,
          objectVersion: request.target.object_version,
        });
        this.changed.push(changed);
        return {
          kind: "accepted",
          changed,
          state: next,
          remote_object_version: request.target.object_version,
        };
      }
      case "rejected":
        return { kind: "rejected", code: step.code };
      case "throw":
        throw new AppError("connector_unavailable");
      case "hang":
        return new Promise<SocialReactResult>(() => {
          // 永不完成：由调用方超时，结果是 unknown。
        });
      case "invalid":
        return { kind: "accepted" } as unknown as SocialReactResult;
    }
  }

  async query(request: SocialQueryRequest): Promise<SocialQueryResult> {
    this.queries.push(request);
    const step = this.querySteps.shift();
    if (step === undefined) {
      const stored = this.states.get(
        this.key(request.account_id, request.target.object_id, request.reaction),
      );
      return {
        kind: "found",
        state: stored?.state ?? "absent",
        remote_object_version:
          stored?.objectVersion ?? request.target.object_version,
      };
    }
    switch (step.kind) {
      case "found":
        return {
          kind: "found",
          state:
            step.state ??
            this.states.get(
              this.key(request.account_id, request.target.object_id, request.reaction),
            )?.state ??
            "absent",
          remote_object_version:
            step.object_version ??
            this.states.get(
              this.key(request.account_id, request.target.object_id, request.reaction),
            )?.objectVersion ??
            request.target.object_version,
        };
      case "not_found":
        return { kind: "not_found" };
      case "failed":
        return { kind: "failed", code: step.code };
      case "throw":
        throw new AppError("verification_unavailable");
      case "hang":
        return new Promise<SocialQueryResult>(() => {
          // 永不完成：由调用方超时，结果为 unverified。
        });
      case "invalid":
        return { kind: "found" } as unknown as SocialQueryResult;
    }
  }

  private key(accountId: string, objectId: string, reaction: string): string {
    return `${accountId}\u0000${objectId}\u0000${reaction}`;
  }
}

export const FAKE_SOCIAL_OBJECT_VERSION = SOCIAL_REACT_OBJECT_VERSION;

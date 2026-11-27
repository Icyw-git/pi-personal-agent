/**
 * R9 互动连接器端口。
 *
 * 只暴露一个动作 `react` 与独立的状态查询；不接受通用 `action(type, payload)`。
 * 目标状态由计划固定，unreact 是另一条新计划，不提供 toggle。
 */

import type { ErrorCode } from "../contracts/errors.js";
import type {
  SocialReactPayload,
  SocialReactionState,
  SocialTarget,
} from "../contracts/social.js";

export interface SocialReactRequest {
  readonly operation_id: string;
  readonly account_id: string;
  readonly target: SocialTarget;
  readonly payload: SocialReactPayload;
}

export interface SocialReactAccepted {
  readonly kind: "accepted";
  /** false 表示目标状态已经满足，本次没有改变远端状态。 */
  readonly changed: boolean;
  readonly state: SocialReactionState;
  readonly remote_object_version: string;
}

export interface SocialReactRejected {
  readonly kind: "rejected";
  readonly code: ErrorCode;
}

export type SocialReactResult = SocialReactAccepted | SocialReactRejected;

export interface SocialQueryRequest {
  readonly operation_id: string;
  readonly account_id: string;
  readonly target: SocialTarget;
  readonly reaction: SocialReactPayload["reaction"];
}

export type SocialQueryResult =
  | {
      readonly kind: "found";
      readonly state: SocialReactionState;
      readonly remote_object_version: string;
    }
  | { readonly kind: "not_found" }
  | { readonly kind: "failed"; readonly code: ErrorCode };

export interface SocialReactConnector {
  readonly connector_id: string;
  react(request: SocialReactRequest): Promise<SocialReactResult>;
  query(request: SocialQueryRequest): Promise<SocialQueryResult>;
}

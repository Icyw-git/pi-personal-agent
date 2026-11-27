/**
 * NEXT-08 切片 2：派发写授权门的纯评估。
 *
 * 只比较调用方传入的事实：账户当前状态、连接器声明的 auth_kind 与
 * 进程内认证会话投影。这里不读存储、不调用策略、不持有令牌，也不
 * 修改会话；期限与主体状态由调用方按现有认证服务投影给出。
 */

import type { AccountState } from "../contracts/action.js";
import type {
  AuthSessionPurpose,
  AuthSessionState,
  AuthSubjectState,
  AuthTransport,
} from "../contracts/auth.js";
import type { ConnectorAuthKind } from "../contracts/connector.js";
import {
  DISPATCH_AUTH_BLOCKERS,
  type DispatchAuthBlocker,
  type DispatchAuthCheck,
} from "../contracts/dispatchAuth.js";
import { isExpiredAt } from "./authSession.js";

export interface DispatchAuthSessionFacts {
  readonly session_id: string;
  readonly strategy_id: string;
  readonly auth_kind: ConnectorAuthKind;
  readonly transport: AuthTransport;
  readonly purpose: AuthSessionPurpose;
  readonly state: AuthSessionState;
  readonly subject_state: AuthSubjectState;
  readonly expires_at?: string | undefined;
}

export interface DispatchAuthFacts {
  /** 缺失表示账户记录不可用，按 `account_blocked` 处理。 */
  readonly account_state?: AccountState | undefined;
  /** 连接器 manifest 的 auth_kind；缺失表示未登记。 */
  readonly expected_auth_kind?: ConnectorAuthKind | undefined;
  readonly sessions: readonly DispatchAuthSessionFacts[];
  readonly now: string;
}

const STATE_RANK: Readonly<Record<AuthSessionState, number>> = {
  ready: 0,
  // AUDIT-42：可刷新的过期会话排在不可恢复状态之前，但都不是写授权。
  refresh_required: 1,
  pending_verification: 2,
  needs_user_action: 3,
  reauth_required: 4,
  revoked: 5,
};

/**
 * 读会话不派生写授权：只考虑 `purpose="write"` 的会话，并且要求网络
 * 传输、主体已核对、账户 active 且令牌未过期。多个候选时优先网络传输，
 * 再按状态、策略与会话标识确定性选择，避免结果随插入顺序变化。
 */
export function evaluateDispatchAuth(
  facts: DispatchAuthFacts,
): DispatchAuthCheck {
  const blockers = new Set<DispatchAuthBlocker>();
  const expected = facts.expected_auth_kind;
  if (expected === undefined) {
    blockers.add("connector_unregistered");
    return finish(blockers);
  }
  const writes = facts.sessions.filter(
    (session) => session.purpose === "write",
  );
  if (writes.length === 0) {
    blockers.add("write_session_missing");
    return finish(blockers);
  }
  const matching = writes.filter(
    (session) => session.auth_kind === expected,
  );
  if (matching.length === 0) {
    blockers.add("auth_kind_mismatch");
    return finish(blockers);
  }
  const [candidate] = [...matching].sort(compareCandidates);
  if (candidate === undefined) {
    blockers.add("write_session_missing");
    return finish(blockers);
  }
  if (candidate.transport !== "network") {
    blockers.add("synthetic_transport");
  }
  if (candidate.state !== "ready") {
    blockers.add("session_not_ready");
  }
  if (candidate.subject_state !== "verified") {
    blockers.add("subject_not_verified");
  }
  if (facts.account_state !== "active") {
    blockers.add("account_blocked");
  }
  if (
    candidate.expires_at === undefined ||
    isExpiredAt(candidate.expires_at, facts.now)
  ) {
    blockers.add("token_expired");
  }
  return finish(blockers);
}

function finish(blockers: Set<DispatchAuthBlocker>): DispatchAuthCheck {
  const ordered = DISPATCH_AUTH_BLOCKERS.filter((blocker) =>
    blockers.has(blocker),
  );
  return {
    authorized: ordered.length === 0,
    blockers: ordered,
  };
}

function compareCandidates(
  left: DispatchAuthSessionFacts,
  right: DispatchAuthSessionFacts,
): number {
  return (
    transportRank(left.transport) - transportRank(right.transport) ||
    STATE_RANK[left.state] - STATE_RANK[right.state] ||
    left.strategy_id.localeCompare(right.strategy_id) ||
    left.session_id.localeCompare(right.session_id)
  );
}

function transportRank(transport: AuthTransport): number {
  return transport === "network" ? 0 : 1;
}

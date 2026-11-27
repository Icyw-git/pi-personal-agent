/**
 * 账户连接状态机。
 *
 * 只有显式状态转移可改变账户；撤销是终态。主体的规范化只用于合成账户，
 * 真实凭据、Cookie 或登录态不进入本层。
 */

import { AppError } from "../contracts/errors.js";
import type { AccountConnection, AccountState } from "../contracts/action.js";
import { advanceRevision, expectRevision } from "./invariants.js";
import { normalizeEmailAddress } from "./action.js";

const ACCOUNT_TRANSITIONS: Readonly<Record<AccountState, readonly AccountState[]>> = {
  unconnected: ["authenticating", "revoked"],
  authenticating: ["verified", "expired", "revoked"],
  verified: ["active", "paused", "expired", "revoked"],
  active: ["paused", "expired", "revoked"],
  paused: ["active", "expired", "revoked"],
  expired: ["revoked"],
  revoked: [],
};

export function assertAccountTransition(from: AccountState, to: AccountState): void {
  if (!ACCOUNT_TRANSITIONS[from].includes(to)) {
    throw new AppError("precondition_failed", `账户不能从 ${from} 变为 ${to}`);
  }
}

export function normalizeSyntheticSubject(subject: string): string {
  return normalizeEmailAddress(subject);
}

function transition(
  account: AccountConnection,
  expectedRevision: number,
  to: AccountState,
  now: string,
): AccountConnection {
  expectRevision(account.revision, expectedRevision);
  assertAccountTransition(account.state, to);
  return {
    ...account,
    state: to,
    revision: advanceRevision(account.revision),
    updated_at: now,
  };
}

export function pauseAccount(
  account: AccountConnection,
  expectedRevision: number,
  now: string,
): AccountConnection {
  return transition(account, expectedRevision, "paused", now);
}

export function resumeAccount(
  account: AccountConnection,
  expectedRevision: number,
  now: string,
): AccountConnection {
  return transition(account, expectedRevision, "active", now);
}

export function expireAccount(
  account: AccountConnection,
  expectedRevision: number,
  now: string,
): AccountConnection {
  return transition(account, expectedRevision, "expired", now);
}

export function revokeAccount(
  account: AccountConnection,
  expectedRevision: number,
  now: string,
): AccountConnection {
  return transition(account, expectedRevision, "revoked", now);
}

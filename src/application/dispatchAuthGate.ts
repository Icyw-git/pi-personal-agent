/**
 * NEXT-08 切片 2：写派发的认证会话门。
 *
 * 组合只读事实：账户记录、连接器 manifest 的 auth_kind 与进程内认证会话
 * 投影。门本身不读令牌、不调用策略、不写存储，也不代表任何外部认证已
 * 发生；它只在既有派发命令内回答“是否有可用于写的认证会话”。缺省组合
 * 不注入该门，既有派发行为与测试保持不变。
 */

import type { AuthSessionStatus } from "../contracts/auth.js";
import type { DispatchAuthCheck } from "../contracts/dispatchAuth.js";
import { AppError } from "../contracts/errors.js";
import {
  evaluateDispatchAuth,
  type DispatchAuthSessionFacts,
} from "../domain/dispatchAuth.js";
import type { ConnectorRegistry } from "./connectorRegistry.js";
import type { ApplicationDeps } from "./support.js";

/** 只读会话来源：`AccountAuthService.sessionsForAccount` 的最小接口。 */
export interface AuthSessionSource {
  sessionsForAccount(accountId: string): readonly AuthSessionStatus[];
}

export interface DispatchAuthGate {
  /** 只读核对；返回稳定顺序的阻断原因，不抛错。 */
  check(accountId: string): DispatchAuthCheck;
  /** 未授权时抛 `reauth_required`；授权时无副作用。 */
  assertWriteAuthorized(accountId: string): void;
}

export interface DispatchAuthGateOptions {
  readonly deps: ApplicationDeps;
  readonly registry: ConnectorRegistry;
  readonly auth: AuthSessionSource;
}

export function createDispatchAuthGate(
  options: DispatchAuthGateOptions,
): DispatchAuthGate {
  const { deps, registry, auth } = options;

  function check(accountId: string): DispatchAuthCheck {
    const account = deps.store.read((tx) => tx.findAccount(accountId));
    if (account === undefined) {
      // 账户记录缺失时不假装存在会话；单独报告账户阻断。
      return Object.freeze({
        authorized: false,
        blockers: Object.freeze(["account_blocked" as const]),
      });
    }
    const manifest = registry.find(account.connector_id);
    const now = deps.clock.now();
    return evaluateDispatchAuth({
      account_state: account.state,
      ...(manifest === undefined
        ? {}
        : { expected_auth_kind: manifest.auth_kind }),
      sessions: auth.sessionsForAccount(account.account_id).map(toFacts),
      now,
    });
  }

  return Object.freeze({
    check,
    assertWriteAuthorized(accountId: string): void {
      if (!check(accountId).authorized) {
        throw new AppError("reauth_required", "写派发需要有效的服务认证会话");
      }
    },
  });
}

function toFacts(session: AuthSessionStatus): DispatchAuthSessionFacts {
  return {
    session_id: session.session_id,
    strategy_id: session.strategy_id,
    auth_kind: session.auth_kind,
    transport: session.transport,
    purpose: session.purpose,
    state: session.state,
    subject_state: session.subject_state,
    ...(session.token_expires_at === undefined
      ? {}
      : { expires_at: session.token_expires_at }),
  };
}

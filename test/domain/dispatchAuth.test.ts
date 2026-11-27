/**
 * NEXT-08 切片 2：派发写授权门的纯评估（离线 L0）。
 *
 * 只比较账户状态、连接器声明与会话投影，不读取存储、不调用策略、
 * 不持有令牌。
 */

import { describe, expect, it } from "vitest";
import type {
  DispatchAuthFacts,
  DispatchAuthSessionFacts,
} from "../../src/domain/dispatchAuth.js";
import { evaluateDispatchAuth } from "../../src/domain/dispatchAuth.js";

const NOW = "2026-11-16T12:00:00.000Z";
const FUTURE = "2026-11-16T16:00:00.000Z";

function session(
  overrides: Partial<DispatchAuthSessionFacts> = {},
): DispatchAuthSessionFacts {
  return {
    session_id: "auth_session_000001",
    strategy_id: "synthetic-password-network",
    auth_kind: "password",
    transport: "network",
    purpose: "write",
    state: "ready",
    subject_state: "verified",
    expires_at: FUTURE,
    ...overrides,
  };
}

function facts(overrides: Partial<DispatchAuthFacts> = {}): DispatchAuthFacts {
  return {
    account_state: "active",
    expected_auth_kind: "password",
    sessions: [session()],
    now: NOW,
    ...overrides,
  };
}

describe("NEXT-08 派发写授权门纯评估", () => {
  it("网络写会话就绪、主体已核对且未过期时授权", () => {
    expect(evaluateDispatchAuth(facts())).toEqual({
      authorized: true,
      blockers: [],
    });
  });

  it("连接器未登记时报告 connector_unregistered", () => {
    expect(
      evaluateDispatchAuth(facts({ expected_auth_kind: undefined })),
    ).toEqual({
      authorized: false,
      blockers: ["connector_unregistered"],
    });
  });

  it("只有读会话时报告 write_session_missing", () => {
    expect(
      evaluateDispatchAuth(
        facts({ sessions: [session({ purpose: "read" })] }),
      ),
    ).toEqual({
      authorized: false,
      blockers: ["write_session_missing"],
    });
    expect(evaluateDispatchAuth(facts({ sessions: [] }))).toEqual({
      authorized: false,
      blockers: ["write_session_missing"],
    });
  });

  it("写会话认证方式与连接器声明不一致时报告 auth_kind_mismatch", () => {
    expect(
      evaluateDispatchAuth(
        facts({ sessions: [session({ auth_kind: "oauth2" })] }),
      ),
    ).toEqual({
      authorized: false,
      blockers: ["auth_kind_mismatch"],
    });
  });

  it("合成传输一律阻断", () => {
    expect(
      evaluateDispatchAuth(
        facts({ sessions: [session({ transport: "synthetic" })] }),
      ),
    ).toEqual({
      authorized: false,
      blockers: ["synthetic_transport"],
    });
  });

  it("会话未就绪、主体未核对、账户非活跃或令牌过期分别阻断", () => {
    expect(
      evaluateDispatchAuth(
        facts({ sessions: [session({ state: "pending_verification" })] }),
      ),
    ).toEqual({ authorized: false, blockers: ["session_not_ready"] });
    expect(
      evaluateDispatchAuth(
        facts({ sessions: [session({ subject_state: "not_checked" })] }),
      ),
    ).toEqual({ authorized: false, blockers: ["subject_not_verified"] });
    expect(evaluateDispatchAuth(facts({ account_state: "paused" }))).toEqual({
      authorized: false,
      blockers: ["account_blocked"],
    });
    expect(
      evaluateDispatchAuth(facts({ account_state: undefined })),
    ).toEqual({ authorized: false, blockers: ["account_blocked"] });
    expect(
      evaluateDispatchAuth(
        facts({ sessions: [session({ expires_at: NOW })] }),
      ),
    ).toEqual({ authorized: false, blockers: ["token_expired"] });
    expect(
      evaluateDispatchAuth(
        facts({ sessions: [session({ expires_at: undefined })] }),
      ),
    ).toEqual({ authorized: false, blockers: ["token_expired"] });
  });

  it("多个阻断原因按固定顺序返回", () => {
    expect(
      evaluateDispatchAuth(
        facts({
          account_state: "revoked",
          sessions: [
            session({
              transport: "synthetic",
              state: "reauth_required",
              subject_state: "changed",
              expires_at: "2026-11-16T11:00:00.000Z",
            }),
          ],
        }),
      ),
    ).toEqual({
      authorized: false,
      blockers: [
        "synthetic_transport",
        "session_not_ready",
        "subject_not_verified",
        "account_blocked",
        "token_expired",
      ],
    });
  });

  it("网络传输优先于合成传输，避免合成会话掩盖网络会话状态", () => {
    expect(
      evaluateDispatchAuth(
        facts({
          sessions: [
            session({ session_id: "auth_session_000001" }),
            session({
              session_id: "auth_session_000002",
              transport: "synthetic",
              state: "pending_verification",
            }),
          ],
        }),
      ),
    ).toEqual({ authorized: true, blockers: [] });
  });

  it("同传输下按状态优选：就绪会话优先于待核对会话", () => {
    expect(
      evaluateDispatchAuth(
        facts({
          sessions: [
            session({
              session_id: "auth_session_000001",
              strategy_id: "synthetic-password-network-a",
              state: "pending_verification",
            }),
            session({
              session_id: "auth_session_000002",
              strategy_id: "synthetic-password-network-z",
            }),
          ],
        }),
      ),
    ).toEqual({ authorized: true, blockers: [] });
  });

  it("同传输同状态时按策略与会话标识确定性选择，结果与输入顺序无关", () => {
    const expired = session({
      session_id: "auth_session_000001",
      strategy_id: "synthetic-password-network-a",
      expires_at: "2026-11-16T11:00:00.000Z",
    });
    const valid = session({
      session_id: "auth_session_000002",
      strategy_id: "synthetic-password-network-z",
    });
    const forward = evaluateDispatchAuth(
      facts({ sessions: [expired, valid] }),
    );
    const reverse = evaluateDispatchAuth(
      facts({ sessions: [valid, expired] }),
    );
    expect(forward).toEqual({ authorized: false, blockers: ["token_expired"] });
    expect(reverse).toEqual(forward);
  });
});

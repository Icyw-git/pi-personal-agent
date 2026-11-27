/**
 * NEXT-12 切片 2：工作台 public provider 就绪入口。
 *
 * 只使用临时私有库与合成声明；不读取 auth/models 文件、不调用 provider。
 * 页面只显示 profile 标识、状态、工具类别与 blocker，不显示路径或密钥。
 */

import { afterEach, describe, expect, it } from "vitest";
import { PublicProviderReadinessService } from "../../src/application/publicProviderReadiness.js";
import {
  createHarness,
  TEST_ACTOR,
  type Harness,
} from "../support/harness.js";

const AUTH_CANARY = "C:/CANARY-WORKBENCH-PROVIDER-AUTH/auth.json";
const MODELS_CANARY = "C:/CANARY-WORKBENCH-PROVIDER-MODELS/models.json";
const WORKSPACE_CANARY = "C:/CANARY-WORKBENCH-PROVIDER-WORKSPACE";

function serviceFor(h: Harness): PublicProviderReadinessService {
  return new PublicProviderReadinessService(h.deps, [
    {
      profile_id: "public-ready",
      provider: "synthetic-public",
      model_id: "synthetic-model",
      auth_path: AUTH_CANARY,
      models_path: MODELS_CANARY,
      tool_profile: "workspace-write",
      workspace_root: WORKSPACE_CANARY,
    },
    {
      profile_id: "public-blocked",
      provider: "synthetic-public",
      model_id: "synthetic-model",
      auth_path: AUTH_CANARY,
      models_path: MODELS_CANARY,
      tool_profile: "read-only",
    },
  ]);
}

function unlock(h: Harness): void {
  h.workbench.workbench.openSession(h.actor, {
    code: h.workbenchOptions.unlockCode,
  });
}

describe("工作台 public provider 就绪", () => {
  let harness: Harness | undefined;

  afterEach(() => {
    harness?.cleanup();
    harness = undefined;
  });

  it("未装配时返回固定空视图，不伪造 profile", () => {
    harness = createHarness();
    const h = harness;

    const locked = h.workbench.workbench.getPublicProviderReadinessPage(
      h.actor,
    );
    expect(locked.body).not.toContain("public-ready");
    expect(locked.body).not.toContain(AUTH_CANARY);

    unlock(h);
    const view = h.workbench.workbench.getPublicProviderReadiness(h.actor);
    expect(view).toMatchObject({
      declared: 0,
      ready: 0,
      blocked: 0,
      config_read: "none",
      credential_access: "none",
      real_execution: "not_run",
    });
    expect(view.profiles).toEqual([]);

    const page = h.workbench.workbench.getPublicProviderReadinessPage(h.actor);
    expect(page.status).toBe(200);
    expect(page.body).toContain("无 public provider 声明");
    expect(page.body).not.toContain(AUTH_CANARY);
  });

  it("已装配时显示计数、状态与 blocker，不泄露路径", () => {
    const h = createHarness();
    harness = h;
    h.applyPublicProviders(serviceFor(h));
    unlock(h);

    const view = h.workbench.workbench.getPublicProviderReadiness(h.actor);
    expect(view).toMatchObject({ declared: 2, ready: 1, blocked: 1 });
    expect(view.profiles.map((profile) => profile.profile_id)).toEqual([
      "public-blocked",
      "public-ready",
    ]);

    const page = h.workbench.workbench.getPublicProviderReadinessPage(h.actor);
    expect(page.body).toContain("public-ready");
    expect(page.body).toContain("public-blocked");
    expect(page.body).toContain("workspace_required");
    expect(page.body).toContain("工具 read/search");
    expect(page.body).toContain("真实执行 未运行");
    expect(page.body).not.toContain(AUTH_CANARY);
    expect(page.body).not.toContain(MODELS_CANARY);
    expect(page.body).not.toContain(WORKSPACE_CANARY);

    const trace = h.logLines.join("\n");
    expect(trace).not.toContain(AUTH_CANARY);
    expect(trace).not.toContain(MODELS_CANARY);
    expect(trace).not.toContain(WORKSPACE_CANARY);

    // 视图与页面都不授权真实调用；服务仍只做纯声明检查。
    expect(view.real_execution).toBe("not_run");
  });

  it("锁定或他人 actor 不能读取 profile", () => {
    const h = createHarness();
    harness = h;
    h.applyPublicProviders(serviceFor(h));

    const locked = h.workbench.workbench.getPublicProviderReadinessPage(
      h.actor,
    );
    expect(locked.body).not.toContain("public-ready");
    expect(locked.body).not.toContain("public-blocked");

    unlock(h);
    try {
      h.workbench.workbench.getPublicProviderReadiness({
        ...TEST_ACTOR,
        actor_id: "other-workbench",
      });
      throw new Error("expected actor_mismatch");
    } catch (error) {
      expect((error as { code?: string }).code).toBe("actor_mismatch");
    }
  });
});

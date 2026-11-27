/**
 * E1-f-5：A 级 public Skill 的本机激活台账。
 *
 * 只使用合成目录、临时 SQLite 与内存文本源；不启动进程、不读取真实文件、
 * 不执行 Skill 步骤。激活只登记版本、目录摘要与 generation，不代表账户授权。
 */

import { createHash } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import type { LocalWorkbenchActor } from "../../src/contracts/common.js";
import { AppError } from "../../src/contracts/errors.js";
import { ResourceCatalog } from "../../src/application/resourceCatalog.js";
import {
  resourcePortKey,
  type SkillContentSource,
  type SkillTextFile,
} from "../../src/ports/resourceRuntime.js";
import {
  createHarness,
  TEST_ACTOR,
  TEST_UNLOCK_CODE,
  type Harness,
  type HarnessOptions,
} from "../support/harness.js";

const DIGEST = "a".repeat(64);
const OTHER_DIGEST = "b".repeat(64);
const MCP_DIGEST = "c".repeat(64);
const SOURCE_CANARY = "offline:CANARY-ACTIVATION-SOURCE";
const PURPOSE_CANARY = "CANARY-ACTIVATION-PURPOSE";
const FILE_CANARY = "references/CANARY-ACTIVATION.md";
const BODY_CANARY = "CANARY-ACTIVATION-BODY";

const SKILL_ID = "note.activation";
const SKILL_VERSION = "0.1.0";
const NEXT_SKILL_VERSION = "0.2.0";
const PRIVATE_SKILL_ID = "note.private";
const MCP_ID = "calendar.readonly";
const MCP_VERSION = "1.0.0";

function sha256(text: string): string {
  return createHash("sha256").update(Buffer.from(text, "utf8")).digest("hex");
}

const publicSkill = {
  kind: "skill",
  resource_id: SKILL_ID,
  version: SKILL_VERSION,
  source: SOURCE_CANARY,
  content_digest: DIGEST,
  lane: "public",
  purpose: PURPOSE_CANARY,
  files: [
    {
      path: FILE_CANARY,
      byte_length: Buffer.byteLength(BODY_CANARY, "utf8"),
      digest_sha256: sha256(BODY_CANARY),
    },
  ],
  dependencies: [],
  max_content_bytes: 1_024,
};

const nextPublicSkill = {
  ...publicSkill,
  version: NEXT_SKILL_VERSION,
  content_digest: OTHER_DIGEST,
};

const privateSkill = {
  ...publicSkill,
  resource_id: PRIVATE_SKILL_ID,
  lane: "private",
};

const mcpEntry = {
  kind: "mcp_server",
  resource_id: MCP_ID,
  version: MCP_VERSION,
  source: SOURCE_CANARY,
  content_digest: MCP_DIGEST,
  protocol_version: "2025-06-18",
  transport: "stdio",
  command: { absolute_path: "C:/tools/CANARY-ACTIVATION.exe", args: [] },
  tools: ["list_events"],
  lane: "public",
  data_categories: ["calendar.metadata"],
  timeout_ms: 5_000,
  max_response_bytes: 65_536,
};

class StaticSkillSource implements SkillContentSource {
  calls = 0;

  async read(): Promise<readonly SkillTextFile[]> {
    this.calls += 1;
    return [{ path: FILE_CANARY, text: BODY_CANARY }];
  }
}

const OTHER_ACTOR: LocalWorkbenchActor = {
  actor_id: "test-other-resource-activation",
  surface: "local_workbench",
  verified: true,
};

const harnesses: Harness[] = [];

function harness(options: HarnessOptions = {}): Harness {
  const created = createHarness(options);
  harnesses.push(created);
  return created;
}

afterEach(() => {
  while (harnesses.length > 0) {
    harnesses.pop()?.cleanup();
  }
});

function unlock(h: Harness): void {
  h.workbench.workbench.openSession(h.actor, { code: TEST_UNLOCK_CODE });
}

function activationInput(overrides: Record<string, unknown> = {}) {
  return {
    resource_id: SKILL_ID,
    version: SKILL_VERSION,
    content_digest: DIGEST,
    expected_generation: 0,
    ...overrides,
  };
}

function disableInput(overrides: Record<string, unknown> = {}) {
  return {
    resource_id: SKILL_ID,
    version: SKILL_VERSION,
    expected_generation: 1,
    ...overrides,
  };
}

function expectCode(action: () => unknown, code: string): AppError {
  try {
    action();
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    const appError = error as AppError;
    expect(appError.code).toBe(code);
    return appError;
  }
  throw new Error(`expected ${code}`);
}

async function expectAsyncCode(
  action: () => Promise<unknown>,
  code: string,
): Promise<AppError> {
  try {
    await action();
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    const appError = error as AppError;
    expect(appError.code).toBe(code);
    return appError;
  }
  throw new Error(`expected ${code}`);
}

function skillPorts(source: SkillContentSource) {
  return {
    skills: { [resourcePortKey("skill", SKILL_ID, SKILL_VERSION)]: source },
  };
}

describe("E1-f-5 Skill 激活台账", () => {
  it("按目录摘要启用并生成 generation 1", () => {
    const h = harness({
      resources: new ResourceCatalog([publicSkill]),
    });
    unlock(h);
    const workbench = h.workbench.workbench;

    const record = workbench.activateResource(TEST_ACTOR, activationInput());
    expect(record).toEqual({
      kind: "skill",
      resource_id: SKILL_ID,
      version: SKILL_VERSION,
      content_digest: DIGEST,
      state: "active",
      generation: 1,
      approved_by: TEST_ACTOR.actor_id,
      approved_at: h.clock.now(),
      updated_at: h.clock.now(),
    });

    expect(workbench.listResourceActivations(TEST_ACTOR)).toEqual([
      {
        kind: "skill",
        resource_id: SKILL_ID,
        version: SKILL_VERSION,
        state: "active",
        generation: 1,
        approved_at: h.clock.now(),
      },
    ]);

    const page = workbench.getResourceActivationsPage(TEST_ACTOR);
    expect(page.status).toBe(200);
    expect(page.body).toContain("资源激活");
    expect(page.body).toContain(SKILL_ID);
    expect(page.body).toContain("已启用");
    expect(page.body).toContain("generation 1");
    expect(page.body).toContain(`批准于 ${h.clock.now()}`);
    expect(page.body).not.toContain("<script");
    expect(page.body).not.toContain("https://");
    for (const canary of [
      DIGEST,
      SOURCE_CANARY,
      PURPOSE_CANARY,
      FILE_CANARY,
      BODY_CANARY,
    ]) {
      expect(page.body).not.toContain(canary);
    }

    const logText = h.logLines.join("\n");
    expect(logText).toContain("activateResource");
    expect(logText).toContain("listResourceActivations");
    expect(logText).not.toContain(DIGEST);
    expect(logText).not.toContain(SOURCE_CANARY);
  });

  it("摘要不符、未登记、按 Skill 误用 MCP 与 private 均被拒绝", () => {
    const h = harness({
      resources: new ResourceCatalog([publicSkill, privateSkill, mcpEntry]),
    });
    unlock(h);
    const workbench = h.workbench.workbench;

    expectCode(
      () =>
        workbench.activateResource(
          TEST_ACTOR,
          activationInput({ content_digest: OTHER_DIGEST }),
        ),
      "payload_digest_mismatch",
    );
    expectCode(
      () =>
        workbench.activateResource(
          TEST_ACTOR,
          activationInput({ resource_id: "note.missing" }),
        ),
      "precondition_failed",
    );
    // kind 缺省为 skill，因此 MCP 标识不会被误当作 Skill 启用。
    expectCode(
      () =>
        workbench.activateResource(
          TEST_ACTOR,
          activationInput({
            resource_id: MCP_ID,
            version: MCP_VERSION,
            content_digest: MCP_DIGEST,
          }),
        ),
      "precondition_failed",
    );
    expectCode(
      () =>
        workbench.activateResource(
          TEST_ACTOR,
          activationInput({
            kind: "mcp_server",
            resource_id: MCP_ID,
            version: MCP_VERSION,
            content_digest: OTHER_DIGEST,
          }),
        ),
      "payload_digest_mismatch",
    );
    expectCode(
      () =>
        workbench.activateResource(
          TEST_ACTOR,
          activationInput({ resource_id: PRIVATE_SKILL_ID }),
        ),
      "forbidden",
    );
    expectCode(
      () =>
        workbench.activateResource(TEST_ACTOR, {
          ...activationInput(),
          approved: true,
        }),
      "invalid_request",
    );
    expectCode(
      () => workbench.disableResource(TEST_ACTOR, disableInput()),
      "precondition_failed",
    );
    expectCode(
      () =>
        workbench.disableResource(TEST_ACTOR, {
          ...disableInput(),
          kind: "mcp_server",
        }),
      "precondition_failed",
    );

    expect(workbench.listResourceActivations(TEST_ACTOR)).toEqual([
      {
        kind: "mcp_server",
        resource_id: MCP_ID,
        version: MCP_VERSION,
        state: "inactive",
        generation: 0,
      },
      {
        kind: "skill",
        resource_id: SKILL_ID,
        version: SKILL_VERSION,
        state: "inactive",
        generation: 0,
      },
    ]);
  });

  it("generation CAS、幂等重放、停用与重新启用", () => {
    const h = harness({
      resources: new ResourceCatalog([publicSkill]),
    });
    unlock(h);
    const workbench = h.workbench.workbench;

    const first = workbench.activateResource(TEST_ACTOR, activationInput());
    h.clock.advanceMs(1_000);
    const replay = workbench.activateResource(
      TEST_ACTOR,
      activationInput({ expected_generation: 1 }),
    );
    expect(replay).toEqual(first);
    expectCode(
      () =>
        workbench.activateResource(
          TEST_ACTOR,
          activationInput({ expected_generation: 0 }),
        ),
      "revision_conflict",
    );

    h.clock.advanceMs(1_000);
    const disabled = workbench.disableResource(TEST_ACTOR, disableInput());
    expect(disabled).toEqual({
      ...first,
      state: "disabled",
      generation: 2,
      updated_at: h.clock.now(),
    });
    const disableReplay = workbench.disableResource(
      TEST_ACTOR,
      disableInput({ expected_generation: 2 }),
    );
    expect(disableReplay).toEqual(disabled);
    expectCode(
      () => workbench.disableResource(TEST_ACTOR, disableInput()),
      "revision_conflict",
    );
    expectCode(
      () =>
        workbench.disableResource(
          TEST_ACTOR,
          disableInput({ version: "9.9.9", expected_generation: 2 }),
        ),
      "revision_conflict",
    );
    expectCode(
      () =>
        workbench.disableResource(
          TEST_ACTOR,
          disableInput({ expected_generation: 0 }),
        ),
      "invalid_request",
    );

    h.clock.advanceMs(1_000);
    const reactivated = workbench.activateResource(
      TEST_ACTOR,
      activationInput({ expected_generation: 2 }),
    );
    expect(reactivated).toEqual({
      ...first,
      state: "active",
      generation: 3,
      approved_at: h.clock.now(),
      updated_at: h.clock.now(),
    });
  });

  it("激活记录只对同版本生效；新版本保持未启用", async () => {
    const source = new StaticSkillSource();
    const h = harness({
      resources: new ResourceCatalog([publicSkill, nextPublicSkill]),
      resourcePorts: {
        skills: {
          ...skillPorts(source).skills,
          [resourcePortKey("skill", SKILL_ID, NEXT_SKILL_VERSION)]: source,
        },
      },
    });
    unlock(h);
    const workbench = h.workbench.workbench;

    workbench.activateResource(TEST_ACTOR, activationInput());
    expect(workbench.listResourceActivations(TEST_ACTOR)).toEqual([
      {
        kind: "skill",
        resource_id: SKILL_ID,
        version: SKILL_VERSION,
        state: "active",
        generation: 1,
        approved_at: h.clock.now(),
      },
      {
        kind: "skill",
        resource_id: SKILL_ID,
        version: NEXT_SKILL_VERSION,
        state: "inactive",
        generation: 1,
      },
    ]);
    await expectAsyncCode(
      () =>
        workbench.loadSkill(TEST_ACTOR, {
          resource_id: SKILL_ID,
          version: NEXT_SKILL_VERSION,
        }),
      "precondition_failed",
    );
    expect(source.calls).toBe(0);
  });

  it("未启用或停用后 loadSkill 拒绝，重新启用后可再次载入", async () => {
    const source = new StaticSkillSource();
    const h = harness({
      resources: new ResourceCatalog([publicSkill]),
      resourcePorts: skillPorts(source),
    });
    unlock(h);
    const workbench = h.workbench.workbench;
    const input = { resource_id: SKILL_ID, version: SKILL_VERSION };

    await expectAsyncCode(
      () => workbench.loadSkill(TEST_ACTOR, input),
      "precondition_failed",
    );
    workbench.activateResource(TEST_ACTOR, activationInput());
    const loaded = await workbench.loadSkill(TEST_ACTOR, input);
    expect(loaded.outcome).toBe("loaded");
    expect(source.calls).toBe(1);

    workbench.disableResource(TEST_ACTOR, disableInput());
    await expectAsyncCode(
      () => workbench.loadSkill(TEST_ACTOR, input),
      "precondition_failed",
    );
    expect(source.calls).toBe(1);

    workbench.activateResource(
      TEST_ACTOR,
      activationInput({ expected_generation: 2 }),
    );
    const again = await workbench.loadSkill(TEST_ACTOR, input);
    expect(again.outcome).toBe("loaded");
    expect(source.calls).toBe(2);
  });

  it("运行时拒绝摘要或版本与台账不一致的记录", async () => {
    const source = new StaticSkillSource();
    const h = harness({
      resources: new ResourceCatalog([publicSkill]),
      resourcePorts: skillPorts(source),
    });
    unlock(h);
    const workbench = h.workbench.workbench;
    const input = { resource_id: SKILL_ID, version: SKILL_VERSION };
    const baseRecord = {
      kind: "skill" as const,
      resource_id: SKILL_ID,
      version: SKILL_VERSION,
      content_digest: OTHER_DIGEST,
      state: "active" as const,
      generation: 1,
      approved_by: TEST_ACTOR.actor_id,
      approved_at: h.clock.now(),
      updated_at: h.clock.now(),
    };

    h.store.transaction((tx) => {
      tx.saveResourceActivation(baseRecord, 0);
    });
    expect(workbench.listResourceActivations(TEST_ACTOR)).toEqual([
      {
        kind: "skill",
        resource_id: SKILL_ID,
        version: SKILL_VERSION,
        state: "inactive",
        generation: 1,
      },
    ]);
    await expectAsyncCode(
      () => workbench.loadSkill(TEST_ACTOR, input),
      "precondition_failed",
    );

    h.store.transaction((tx) => {
      tx.saveResourceActivation(
        { ...baseRecord, content_digest: DIGEST, generation: 2 },
        1,
      );
    });
    expect(workbench.listResourceActivations(TEST_ACTOR)).toEqual([
      {
        kind: "skill",
        resource_id: SKILL_ID,
        version: SKILL_VERSION,
        state: "active",
        generation: 2,
        approved_at: h.clock.now(),
      },
    ]);
    expect((await workbench.loadSkill(TEST_ACTOR, input)).outcome).toBe("loaded");
    expect(source.calls).toBe(1);

    h.store.transaction((tx) => {
      tx.saveResourceActivation(
        {
          ...baseRecord,
          content_digest: DIGEST,
          version: "9.9.9",
          generation: 3,
        },
        2,
      );
    });
    await expectAsyncCode(
      () => workbench.loadSkill(TEST_ACTOR, input),
      "precondition_failed",
    );
    expect(source.calls).toBe(1);
  });

  it("激活台账跨重启保留且 generation 继续递增", async () => {
    const source = new StaticSkillSource();
    const h = harness({
      resources: new ResourceCatalog([publicSkill]),
      resourcePorts: skillPorts(source),
    });
    unlock(h);
    const first = h.workbench.workbench.activateResource(
      TEST_ACTOR,
      activationInput(),
    );

    h.reopen();
    unlock(h);
    const workbench = h.workbench.workbench;
    expect(workbench.listResourceActivations(TEST_ACTOR)).toEqual([
      {
        kind: "skill",
        resource_id: SKILL_ID,
        version: SKILL_VERSION,
        state: "active",
        generation: 1,
        approved_at: first.approved_at,
      },
    ]);
    const loaded = await workbench.loadSkill(TEST_ACTOR, {
      resource_id: SKILL_ID,
      version: SKILL_VERSION,
    });
    expect(loaded.outcome).toBe("loaded");

    const disabled = workbench.disableResource(TEST_ACTOR, disableInput());
    expect(disabled.generation).toBe(2);
    expect(disabled.state).toBe("disabled");
  });

  it("未解锁与错误 actor 被拒绝；锁定页不含资源标识", () => {
    const h = harness({
      resources: new ResourceCatalog([publicSkill]),
    });
    const workbench = h.workbench.workbench;

    expectCode(
      () => workbench.activateResource(TEST_ACTOR, activationInput()),
      "unauthenticated",
    );
    expectCode(
      () => workbench.disableResource(TEST_ACTOR, disableInput()),
      "unauthenticated",
    );
    expectCode(
      () => workbench.listResourceActivations(TEST_ACTOR),
      "unauthenticated",
    );
    const locked = workbench.getResourceActivationsPage(TEST_ACTOR);
    expect(locked.status).toBe(401);
    for (const value of [SKILL_ID, "已启用", "generation"]) {
      expect(locked.body).not.toContain(value);
    }

    unlock(h);
    expectCode(
      () => workbench.activateResource(OTHER_ACTOR, activationInput()),
      "actor_mismatch",
    );
    expectCode(
      () => workbench.disableResource(OTHER_ACTOR, disableInput()),
      "actor_mismatch",
    );
    expectCode(
      () => workbench.listResourceActivations(OTHER_ACTOR),
      "actor_mismatch",
    );
    expectCode(
      () => workbench.getResourceActivationsPage(OTHER_ACTOR),
      "actor_mismatch",
    );
    expect(workbench.listResourceActivations(TEST_ACTOR)).toEqual([
      {
        kind: "skill",
        resource_id: SKILL_ID,
        version: SKILL_VERSION,
        state: "inactive",
        generation: 0,
      },
    ]);
  });

  it("AUDIT-07 目录只剩新版本时按真实 generation 完成激活", async () => {
    const source = new StaticSkillSource();
    const h = harness({
      resources: new ResourceCatalog([nextPublicSkill]),
      resourcePorts: {
        skills: {
          [resourcePortKey("skill", SKILL_ID, NEXT_SKILL_VERSION)]: source,
        },
      },
    });
    unlock(h);
    const workbench = h.workbench.workbench;
    // 模拟升级前已启用 v1：台账仍保留旧版本，目录只剩 v2。
    h.store.transaction((tx) => {
      tx.saveResourceActivation(
        {
          kind: "skill",
          resource_id: SKILL_ID,
          version: SKILL_VERSION,
          content_digest: DIGEST,
          state: "active",
          generation: 1,
          approved_by: TEST_ACTOR.actor_id,
          approved_at: h.clock.now(),
          updated_at: h.clock.now(),
        },
        0,
      );
    });

    expect(workbench.listResourceActivations(TEST_ACTOR)).toEqual([
      {
        kind: "skill",
        resource_id: SKILL_ID,
        version: NEXT_SKILL_VERSION,
        state: "inactive",
        generation: 1,
      },
    ]);
    // 旧版本不再出现在目录中，不会自动继续可用。
    await expectAsyncCode(
      () =>
        workbench.loadSkill(TEST_ACTOR, {
          resource_id: SKILL_ID,
          version: SKILL_VERSION,
        }),
      "precondition_failed",
    );
    expect(source.calls).toBe(0);

    // 台账当前版本仍是 v1：带 v2 版本号的停用与旧 generation 的启用都必须冲突。
    expectCode(
      () =>
        workbench.disableResource(
          TEST_ACTOR,
          disableInput({
            version: NEXT_SKILL_VERSION,
            expected_generation: 1,
          }),
        ),
      "revision_conflict",
    );
    expectCode(
      () =>
        workbench.activateResource(
          TEST_ACTOR,
          activationInput({
            version: NEXT_SKILL_VERSION,
            content_digest: OTHER_DIGEST,
            expected_generation: 0,
          }),
        ),
      "revision_conflict",
    );

    const activated = workbench.activateResource(
      TEST_ACTOR,
      activationInput({
        version: NEXT_SKILL_VERSION,
        content_digest: OTHER_DIGEST,
        expected_generation: 1,
      }),
    );
    expect(activated).toMatchObject({
      resource_id: SKILL_ID,
      version: NEXT_SKILL_VERSION,
      content_digest: OTHER_DIGEST,
      state: "active",
      generation: 2,
    });
    expect(
      (await workbench.loadSkill(TEST_ACTOR, {
        resource_id: SKILL_ID,
        version: NEXT_SKILL_VERSION,
      })).outcome,
    ).toBe("loaded");
    expect(source.calls).toBe(1);
    expect(workbench.listResourceActivations(TEST_ACTOR)).toEqual([
      {
        kind: "skill",
        resource_id: SKILL_ID,
        version: NEXT_SKILL_VERSION,
        state: "active",
        generation: 2,
        approved_at: h.clock.now(),
      },
    ]);
  });

  it("AUDIT-07 目录摘要变化后必须重新批准才能载入", async () => {
    const source = new StaticSkillSource();
    const h = harness({
      resources: new ResourceCatalog([publicSkill]),
      resourcePorts: skillPorts(source),
    });
    unlock(h);
    const workbench = h.workbench.workbench;
    // 已批准摘要与当前目录不一致：视为目录内容变化后的旧批准。
    h.store.transaction((tx) => {
      tx.saveResourceActivation(
        {
          kind: "skill",
          resource_id: SKILL_ID,
          version: SKILL_VERSION,
          content_digest: OTHER_DIGEST,
          state: "active",
          generation: 1,
          approved_by: TEST_ACTOR.actor_id,
          approved_at: h.clock.now(),
          updated_at: h.clock.now(),
        },
        0,
      );
    });

    expect(workbench.listResourceActivations(TEST_ACTOR)).toEqual([
      {
        kind: "skill",
        resource_id: SKILL_ID,
        version: SKILL_VERSION,
        state: "inactive",
        generation: 1,
      },
    ]);
    await expectAsyncCode(
      () =>
        workbench.loadSkill(TEST_ACTOR, {
          resource_id: SKILL_ID,
          version: SKILL_VERSION,
        }),
      "precondition_failed",
    );
    expect(source.calls).toBe(0);

    // 用旧摘要重新批准会被目录比较拒绝；按当前摘要重新批准后 generation 继续递增。
    expectCode(
      () =>
        workbench.activateResource(
          TEST_ACTOR,
          activationInput({ content_digest: OTHER_DIGEST, expected_generation: 1 }),
        ),
      "payload_digest_mismatch",
    );
    const reapproved = workbench.activateResource(
      TEST_ACTOR,
      activationInput({ expected_generation: 1 }),
    );
    expect(reapproved).toMatchObject({
      state: "active",
      generation: 2,
      content_digest: DIGEST,
    });
    expect(
      (await workbench.loadSkill(TEST_ACTOR, {
        resource_id: SKILL_ID,
        version: SKILL_VERSION,
      })).outcome,
    ).toBe("loaded");
    expect(source.calls).toBe(1);
  });
});

describe("E1-f-6 MCP 激活台账", () => {
  function mcpActivationInput(overrides: Record<string, unknown> = {}) {
    return {
      kind: "mcp_server",
      resource_id: MCP_ID,
      version: MCP_VERSION,
      content_digest: MCP_DIGEST,
      expected_generation: 0,
      ...overrides,
    };
  }

  function mcpDisableInput(overrides: Record<string, unknown> = {}) {
    return {
      kind: "mcp_server",
      resource_id: MCP_ID,
      version: MCP_VERSION,
      expected_generation: 1,
      ...overrides,
    };
  }

  it("按目录摘要启用、幂等重放、停用并跨重启保留", () => {
    const h = harness({ resources: new ResourceCatalog([mcpEntry]) });
    unlock(h);
    const workbench = h.workbench.workbench;

    const first = workbench.activateResource(TEST_ACTOR, mcpActivationInput());
    expect(first).toEqual({
      kind: "mcp_server",
      resource_id: MCP_ID,
      version: MCP_VERSION,
      content_digest: MCP_DIGEST,
      state: "active",
      generation: 1,
      approved_by: TEST_ACTOR.actor_id,
      approved_at: h.clock.now(),
      updated_at: h.clock.now(),
    });

    h.clock.advanceMs(1_000);
    expect(
      workbench.activateResource(
        TEST_ACTOR,
        mcpActivationInput({ expected_generation: 1 }),
      ),
    ).toEqual(first);
    expectCode(
      () =>
        workbench.activateResource(
          TEST_ACTOR,
          mcpActivationInput({ expected_generation: 0 }),
        ),
      "revision_conflict",
    );

    const page = workbench.getResourceActivationsPage(TEST_ACTOR);
    expect(page.status).toBe(200);
    expect(page.body).toContain("MCP servers");
    expect(page.body).toContain(MCP_ID);
    expect(page.body).toContain("已启用");
    expect(page.body).toContain("generation 1");
    for (const canary of [
      MCP_DIGEST,
      SOURCE_CANARY,
      "CANARY-ACTIVATION.exe",
    ]) {
      expect(page.body).not.toContain(canary);
    }

    h.reopen();
    unlock(h);
    const reopened = h.workbench.workbench;
    expect(reopened.listResourceActivations(TEST_ACTOR)).toEqual([
      {
        kind: "mcp_server",
        resource_id: MCP_ID,
        version: MCP_VERSION,
        state: "active",
        generation: 1,
        approved_at: first.approved_at,
      },
    ]);

    h.clock.advanceMs(1_000);
    const disabled = reopened.disableResource(TEST_ACTOR, mcpDisableInput());
    expect(disabled).toEqual({
      ...first,
      state: "disabled",
      generation: 2,
      updated_at: h.clock.now(),
    });
    expect(reopened.getResourceActivationsPage(TEST_ACTOR).body).toContain(
      "已禁用",
    );
  });

  it("目录版本或摘要变化时旧批准显示为未启用", () => {
    const nextMcp = {
      ...mcpEntry,
      version: "1.1.0",
      content_digest: OTHER_DIGEST,
    };
    const h = harness({
      resources: new ResourceCatalog([mcpEntry, nextMcp]),
    });
    unlock(h);
    const workbench = h.workbench.workbench;

    workbench.activateResource(TEST_ACTOR, mcpActivationInput());
    expect(workbench.listResourceActivations(TEST_ACTOR)).toEqual([
      {
        kind: "mcp_server",
        resource_id: MCP_ID,
        version: MCP_VERSION,
        state: "active",
        generation: 1,
        approved_at: h.clock.now(),
      },
      {
        kind: "mcp_server",
        resource_id: MCP_ID,
        version: "1.1.0",
        state: "inactive",
        generation: 1,
      },
    ]);

    h.store.transaction((tx) => {
      tx.saveResourceActivation(
        {
          kind: "mcp_server",
          resource_id: MCP_ID,
          version: MCP_VERSION,
          content_digest: OTHER_DIGEST,
          state: "active",
          generation: 2,
          approved_by: TEST_ACTOR.actor_id,
          approved_at: h.clock.now(),
          updated_at: h.clock.now(),
        },
        1,
      );
    });
    expect(workbench.listResourceActivations(TEST_ACTOR)[0]).toEqual({
      kind: "mcp_server",
      resource_id: MCP_ID,
      version: MCP_VERSION,
      state: "inactive",
      generation: 2,
    });
  });
});

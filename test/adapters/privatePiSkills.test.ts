import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
  type FauxProviderHandle,
  type Model,
} from "@earendil-works/pi-ai/compat";
import { PiLaneSessionFactory } from "../../src/adapters/pi/factory.js";
import { ActivatedPrivateSkills } from "../../src/adapters/pi/privateSkills.js";
import {
  privateSkillSnapshotDigest,
  type PrivateSkillSnapshotBinding,
} from "../../src/domain/privateSkill.js";
import type {
  PrivateSkillContentSource,
  PrivateSkillTextFile,
} from "../../src/ports/privateSkill.js";
import type { LaneSession } from "../../src/ports/laneRunner.js";

const SKILL_FILE: PrivateSkillTextFile = {
  path: "SKILL.md",
  text: [
    "---",
    "name: meeting-notes",
    "description: Turn confirmed meeting notes into a concise follow-up. Use when the user asks for action items from a verified transcript.",
    "---",
    "",
    "# Meeting notes",
    "",
    "Read references/format.md before writing the summary.",
  ].join("\n"),
};
const REFERENCE_FILE: PrivateSkillTextFile = {
  path: "references/format.md",
  text: "CANARY-PRIVATE-SKILL-REFERENCE\nUse short headings and cite the source transcript.",
};
const FILES = [SKILL_FILE, REFERENCE_FILE] as const;

class StaticSource implements PrivateSkillContentSource {
  constructor(private readonly files: readonly PrivateSkillTextFile[]) {}

  async read(): Promise<readonly PrivateSkillTextFile[]> {
    return this.files;
  }
}

function sha256(text: string): string {
  return createHash("sha256").update(Buffer.from(text, "utf8")).digest("hex");
}

function snapshot(files: readonly PrivateSkillTextFile[] = FILES): Record<string, unknown> {
  const base = {
    resource_id: "skill.meeting-notes",
    version: "1.0.0",
    purpose: "Convert verified meeting notes into a concise follow-up.",
    egress: {
      model: "local_only" as const,
      tool_results: "local_only" as const,
      network: "none" as const,
      external_write: "none" as const,
    },
    files: files.map((file) => ({
      path: file.path,
      byte_length: Buffer.byteLength(file.text, "utf8"),
      digest_sha256: sha256(file.text),
    })),
    max_content_bytes: 64 * 1024,
  };
  return {
    ...base,
    content_digest: privateSkillSnapshotDigest(
      base as PrivateSkillSnapshotBinding,
    ),
  };
}

describe("private Pi Skills", () => {
  let root: string;
  let runtime: ModelRuntime;
  let local: FauxProviderHandle;
  let cloud: FauxProviderHandle;
  let sessions: LaneSession[];

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), "pi-private-skills-"));
    for (const directory of ["public", "private", "public-agent", "private-agent"]) {
      mkdirSync(join(root, directory), { recursive: true });
    }
    runtime = await ModelRuntime.create({
      authPath: join(root, "auth.json"),
      modelsPath: null,
      refreshOnCreate: false,
    });
    local = fauxProvider({
      api: "faux-local",
      provider: "fake-local",
      models: [{ id: "fake-local-model" }],
    });
    cloud = fauxProvider({
      api: "faux-cloud",
      provider: "fake-cloud",
      models: [{ id: "fake-cloud-model" }],
    });
    runtime.registerNativeProvider(local.provider);
    runtime.registerNativeProvider(cloud.provider);
    sessions = [];
  });

  afterEach(async () => {
    for (const session of sessions) await session.dispose();
    rmSync(root, { recursive: true, force: true });
  });

  it("advertises only verified metadata and lets Pi read declared files on demand", async () => {
    const skills = await ActivatedPrivateSkills.activate([{
      snapshot: snapshot(),
      source: new StaticSource(FILES),
    }]);
    const factory = new PiLaneSessionFactory({
      public: {
        profile_id: "public-profile",
        cwd: join(root, "public"),
        agent_dir: join(root, "public-agent"),
        session_dir: join(root, "public-sessions"),
        runtime,
        model: cloud.getModel() as unknown as Model<never>,
      },
      private: {
        profile_id: "private-profile",
        cwd: join(root, "private"),
        agent_dir: join(root, "private-agent"),
        runtime,
        model: local.getModel() as unknown as Model<never>,
        local_provider_id: "fake-local",
        private_skills: skills,
      },
    });

    let firstContext = "";
    let toolResult = "";
    local.setResponses([
      (context) => {
        firstContext = JSON.stringify(context);
        return fauxAssistantMessage(
          fauxToolCall(
            "read_private_skill_file",
            {
              path: "pi-private-skill:/skill.meeting-notes/1.0.0/references/format.md",
            },
            { id: "skill-file" },
          ),
          { stopReason: "toolUse" },
        );
      },
      (context) => {
        toolResult = JSON.stringify(context.messages.at(-1));
        return fauxAssistantMessage("已按私密 Skill 整理会议行动项。");
      },
    ]);

    const session = await factory.openPrivate();
    sessions.push(session);
    expect(session.diagnostics().tool_names).toEqual([
      "read_private_skill_file",
    ]);
    await session.prompt("把这段已核对会议记录整理成后续行动项。");

    expect(firstContext).toContain("<name>meeting-notes</name>");
    expect(firstContext).toContain("Turn confirmed meeting notes");
    expect(firstContext).toContain(
      "pi-private-skill:/skill.meeting-notes/1.0.0/SKILL.md",
    );
    expect(firstContext).not.toContain("CANARY-PRIVATE-SKILL-REFERENCE");
    expect(toolResult).toContain("CANARY-PRIVATE-SKILL-REFERENCE");
    expect(session.getCommittedText()).toContain("会议行动项");
    expect(cloud.state.callCount).toBe(0);
  });

  it("rejects undeclared paths and changed snapshot bytes", async () => {
    const skills = await ActivatedPrivateSkills.activate([{
      snapshot: snapshot(),
      source: new StaticSource(FILES),
    }]);
    const tool = skills.tool();
    if (tool === undefined) throw new Error("missing private Skill tool");

    await expect(tool.execute("undeclared", {
      path: "pi-private-skill:/skill.meeting-notes/1.0.0/../secret.md",
    })).resolves.toBe('{"status":"not_found"}');

    await expect(ActivatedPrivateSkills.activate([{
      snapshot: snapshot(),
      source: new StaticSource([
        SKILL_FILE,
        { ...REFERENCE_FILE, text: `${REFERENCE_FILE.text} changed` },
      ]),
    }])).rejects.toMatchObject({ code: "precondition_failed" });
  });
});

/**
 * 已启用的 private Skill 快照到 Pi ResourceLoader 的窄适配。
 *
 * 宿主必须在构造时显式提供快照和内容来源。这里先按完整快照核验字节，
 * 再从 SKILL.md 读取名称与说明。Pi 只看到自描述符；Skill 正文和参考文件
 * 仅由固定工具从本次核验后的内存快照按路径读取。
 */

import {
  createSyntheticSourceInfo,
  parseFrontmatter,
  type Skill,
  type SkillFrontmatter,
} from "@earendil-works/pi-coding-agent";
import { z } from "zod";
import { AppError } from "../../contracts/errors.js";
import {
  privateSkillSnapshotsSchema,
  type PrivateSkillSnapshot,
} from "../../contracts/privateSkill.js";
import { parseInput } from "../../contracts/schemas.js";
import {
  privateSkillSnapshotDigest,
  verifyPrivateSkillFiles,
} from "../../domain/privateSkill.js";
import {
  privateSkillSourceKey,
  type PrivateSkillContentSource,
  type PrivateSkillTextFile,
} from "../../ports/privateSkill.js";
import type { LaneToolDefinition } from "../../ports/laneRunner.js";

const SKILL_FILE = "SKILL.md";
const SKILL_NAME_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const TOOL_NAME = "read_private_skill_file";
const DEFAULT_READ_CHARS = 12_000;
const MAX_READ_CHARS = 20_000;

const readInputSchema = z.strictObject({
  path: z.string().min(1).max(1024),
  offset: z.number().int().min(0).default(0),
  max_chars: z.number().int().min(1).max(MAX_READ_CHARS).default(
    DEFAULT_READ_CHARS,
  ),
});

export interface PrivateSkillActivationInput {
  readonly snapshot: unknown;
  readonly source: PrivateSkillContentSource;
}

interface LoadedSkill {
  readonly descriptor: Skill;
  readonly files: ReadonlyMap<string, string>;
}

function skillLocation(snapshot: PrivateSkillSnapshot, path: string): string {
  return `pi-private-skill:/${snapshot.resource_id}/${snapshot.version}/${path}`;
}

function skillMetadata(
  files: ReadonlyMap<string, string>,
): Readonly<{ name: string; description: string }> {
  const skillFile = files.get(SKILL_FILE);
  if (skillFile === undefined) {
    throw new AppError("invalid_request", "private Skill 缺少 SKILL.md");
  }
  let frontmatter: SkillFrontmatter;
  try {
    frontmatter = parseFrontmatter<SkillFrontmatter>(skillFile).frontmatter;
  } catch {
    throw new AppError("invalid_request", "private Skill 的 SKILL.md 无效");
  }
  const name = frontmatter.name;
  const description = frontmatter.description;
  if (
    typeof name !== "string" ||
    name.length > 64 ||
    !SKILL_NAME_PATTERN.test(name)
  ) {
    throw new AppError("invalid_request", "private Skill 名称无效");
  }
  if (
    typeof description !== "string" ||
    description.trim() === "" ||
    description.length > 1024
  ) {
    throw new AppError("invalid_request", "private Skill 说明无效");
  }
  return { name, description };
}

export class ActivatedPrivateSkills {
  private readonly skills: readonly LoadedSkill[];
  private readonly files: ReadonlyMap<string, string>;

  private constructor(skills: readonly LoadedSkill[]) {
    this.skills = Object.freeze(skills);
    const files = new Map<string, string>();
    for (const skill of skills) {
      for (const [path, text] of skill.files) files.set(path, text);
    }
    this.files = files;
  }

  static async activate(
    inputs: readonly PrivateSkillActivationInput[],
  ): Promise<ActivatedPrivateSkills> {
    const snapshots = parseInput(
      privateSkillSnapshotsSchema,
      inputs.map(({ snapshot }) => snapshot),
    );
    const sources = new Map<string, PrivateSkillContentSource>();
    for (const input of inputs) {
      const parsed = parseInput(privateSkillSnapshotsSchema.element, input.snapshot);
      const key = privateSkillSourceKey(parsed.resource_id, parsed.version);
      if (sources.has(key)) {
        throw new AppError("invalid_request", "private Skill 来源重复");
      }
      sources.set(key, input.source);
    }

    const loaded: LoadedSkill[] = [];
    const names = new Set<string>();
    for (const snapshot of snapshots) {
      const key = privateSkillSourceKey(snapshot.resource_id, snapshot.version);
      const source = sources.get(key);
      if (source === undefined) {
        throw new AppError("precondition_failed", "private Skill 来源缺失");
      }
      if (privateSkillSnapshotDigest(snapshot) !== snapshot.content_digest) {
        throw new AppError(
          "invalid_request",
          "private Skill 快照摘要与文件清单不一致",
        );
      }
      let sourceFiles: readonly PrivateSkillTextFile[];
      try {
        sourceFiles = await source.read();
      } catch {
        throw new AppError("connector_unavailable");
      }
      const check = verifyPrivateSkillFiles(
        snapshot.files,
        sourceFiles,
        snapshot.max_content_bytes,
      );
      if (!check.ok) {
        throw new AppError(
          "precondition_failed",
          `private Skill 内容核验失败：${check.reason}`,
        );
      }
      const files = new Map(sourceFiles.map((file) => [file.path, file.text]));
      const metadata = skillMetadata(files);
      if (names.has(metadata.name)) {
        throw new AppError("invalid_request", "private Skill 名称重复");
      }
      names.add(metadata.name);
      const baseDir = skillLocation(snapshot, "").replace(/\/$/u, "");
      const filePath = skillLocation(snapshot, SKILL_FILE);
      loaded.push(Object.freeze({
        descriptor: Object.freeze({
          name: metadata.name,
          description: metadata.description,
          filePath,
          baseDir,
          sourceInfo: createSyntheticSourceInfo(filePath, {
            source: "private-skill",
            baseDir,
          }),
          disableModelInvocation: false,
        }),
        files: new Map(
          [...files].map(([path, text]) => [
            skillLocation(snapshot, path),
            text,
          ]),
        ),
      }));
    }
    return new ActivatedPrivateSkills(loaded);
  }

  descriptors(): readonly Skill[] {
    return Object.freeze(this.skills.map(({ descriptor }) => descriptor));
  }

  tool(): LaneToolDefinition | undefined {
    if (this.skills.length === 0) return undefined;
    return {
      name: TOOL_NAME,
      label: "读取私密 Skill",
      description:
        "读取 available_skills 中列出的私密 Skill 文件。使用列表里的完整 location 作为 path，或以同一 Skill 目录为基准拼接参考文件路径。只支持已核验的文本文件；脚本和外部文件不可读取或执行。",
      parameters: z.toJSONSchema(readInputSchema, { io: "input" }),
      execute: async (_id, args, signal) => {
        signal?.throwIfAborted();
        const parsed = readInputSchema.safeParse(args);
        if (!parsed.success) {
          throw new AppError("invalid_request", "请提供已列出的 Skill 文件路径");
        }
        const text = this.files.get(parsed.data.path);
        if (text === undefined) {
          return JSON.stringify({ status: "not_found" });
        }
        signal?.throwIfAborted();
        const start = parsed.data.offset;
        const end = Math.min(text.length, start + parsed.data.max_chars);
        const content = text.slice(start, end);
        return end < text.length
          ? `${content}\n\n[truncated; next_offset=${end}]`
          : content;
      },
    };
  }
}

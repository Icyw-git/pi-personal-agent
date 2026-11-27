import { basename, resolve } from "node:path";
import { ActivatedPrivateSkills } from "../adapters/pi/privateSkills.js";
import { AppError } from "../contracts/errors.js";
import {
  PRIVATE_SKILL_MARKDOWN_MAX_BYTES,
  privateSkillFileSourceSchema,
  type PersonalAgentPrivateSkillFileConfig,
} from "../contracts/personalAgentHost.js";
import { PRIVATE_SKILL_EGRESS } from "../contracts/privateSkill.js";
import { parseInput } from "../contracts/schemas.js";
import { privateSkillSnapshotDigest } from "../domain/privateSkill.js";
import { canonicalLocalSourcePath, NodeLocalFileSource } from "../infrastructure/files/nodeLocalFileSource.js";

export class HostSkillError extends AppError {
  constructor(code: AppError["code"], message: string) {
    super(code, message);
  }
}

export function describePrivateSkillFile(args: readonly string[]): PersonalAgentPrivateSkillFileConfig {
  const [file, resourceId, version, purpose] = args;
  if (args.length !== 4 || file === undefined || file.trim() === "") {
    throw new AppError("invalid_request", "需要提供 SKILL.md 路径、资源标识、版本与用途");
  }
  const source = parseInput(privateSkillFileSourceSchema, {
    path: resolve(file), resource_id: resourceId, version, purpose,
  });
  const path = canonicalLocalSourcePath(source.path);
  const { byte_length, digest_sha256 } = new NodeLocalFileSource().snapshot(path, PRIVATE_SKILL_MARKDOWN_MAX_BYTES);
  return { ...source, path, byte_length, digest_sha256 };
}

/** Read only the Markdown entries explicitly pinned by the host operator. */
export async function bindPrivateSkillFiles(
  entries: readonly PersonalAgentPrivateSkillFileConfig[] = [],
): Promise<ActivatedPrivateSkills | undefined> {
  if (entries.length === 0) return undefined;
  const reader = new NodeLocalFileSource();
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  const inputs = entries.map(({ resource_id, version, purpose, path, byte_length, digest_sha256 }) => {
    const file = { path: "SKILL.md", byte_length, digest_sha256 };
    const binding = { purpose, egress: PRIVATE_SKILL_EGRESS, files: [file], max_content_bytes: PRIVATE_SKILL_MARKDOWN_MAX_BYTES };
    let text: string;
    try {
      const bytes = reader.read(canonicalLocalSourcePath(path), {
        name: basename(path), byte_length, digest_sha256,
      }, PRIVATE_SKILL_MARKDOWN_MAX_BYTES);
      text = decoder.decode(bytes);
    } catch {
      throw new HostSkillError("precondition_failed", `${resource_id}@${version} 文件不可读或与核验版本不符`);
    }
    return {
      snapshot: { resource_id, version, ...binding, content_digest: privateSkillSnapshotDigest(binding) },
      source: { async read() { return [{ path: file.path, text }]; } },
    };
  });
  try {
    return await ActivatedPrivateSkills.activate(inputs);
  } catch (error) {
    if (!(error instanceof AppError)) throw error;
    throw new HostSkillError(error.code, "无法装配已登记的私密 Skill，请核对名称、说明和文本格式");
  }
}

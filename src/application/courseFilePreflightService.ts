/**
 * R8 课程文件本地预检。
 *
 * 从本机文件或当轮已保存的附件计算快照；校验账户在本地为可用课程账户，
 * 但不联系课程平台，因此不证明远端作业仍开放、文件类型被接受或提交成功。
 * 路径、文件基本名与摘要不进入安全日志。
 */

import { createHash } from "node:crypto";
import { z } from "zod";
import {
  DEFAULT_COURSE_FILE_LIMITS,
  type CourseFileLimits,
  type CourseFilePreflight,
  type CourseFileSnapshot,
} from "../contracts/course.js";
import { AppError } from "../contracts/errors.js";
import { MOBILE_AGENT_MAX_FILES, MOBILE_AGENT_MAX_FILE_NAME_CHARS, type MobileAgentRequestRecord } from "../contracts/mobile.js";
import { MOBILE_UPLOAD_CHUNK_BYTES } from "../contracts/mobileUploads.js";
import { accountIdSchema, parseInput } from "../contracts/schemas.js";
import type { DomainTransaction } from "../ports/domainStore.js";
import type { LocalFileSource } from "../ports/localFileSource.js";
import { computeCourseSnapshotDigest } from "./courseUploadBinding.js";
import { mobileAgentFileViews, readMobileAgentFile } from "./mobileAgentAttachments.js";
import { boundMobileFileUploads, readMobileUploadRange } from "./mobileUploadSource.js";
import { requireActor, runCommand, type ApplicationDeps } from "./support.js";

const remoteIdSchema = z
  .string()
  .min(1)
  .max(128)
  .refine((value) => !/[\u0000-\u001f\u007f]/u.test(value), "invalid_remote_id");

export const courseLocalPathSchema = z
  .string()
  .min(1)
  .max(4096)
  .refine((value) => !/[\u0000-\u001f\u007f]/u.test(value), "invalid_path");

export const courseRequestAttachmentSchema = z.strictObject({
  index: z.number().int().min(1).max(MOBILE_AGENT_MAX_FILES),
  name: z.string().min(1).max(MOBILE_AGENT_MAX_FILE_NAME_CHARS),
});
export const courseLocalFileSchema = z.strictObject({ path: courseLocalPathSchema });
const preflightTarget = z.strictObject({
  account_id: accountIdSchema,
  remote_course_id: remoteIdSchema,
  remote_assignment_id: remoteIdSchema,
});
type PreflightTarget = z.output<typeof preflightTarget>;
const localPreflightSchema = preflightTarget.extend({ files: z.array(courseLocalFileSchema).min(1).max(100) });
export const courseDevicePreflightSchema = preflightTarget.extend({
  files: z.array(z.union([courseLocalFileSchema, z.strictObject({ attachment: courseRequestAttachmentSchema })])).min(1).max(100),
});
export type CourseDevicePreflightInput = z.output<typeof courseDevicePreflightSchema>;

export interface CourseFilePreflightServiceOptions {
  readonly deps: ApplicationDeps;
  readonly files: LocalFileSource;
  readonly limits?: CourseFileLimits | undefined;
}

function resolveLimits(limits: CourseFileLimits | undefined): CourseFileLimits {
  const resolved = limits ?? DEFAULT_COURSE_FILE_LIMITS;
  for (const value of [
    resolved.max_files,
    resolved.max_file_bytes,
    resolved.max_total_bytes,
  ]) {
    if (!Number.isInteger(value) || value < 1) {
      throw new AppError("internal_error", "文件预检限制无效");
    }
  }
  return resolved;
}

export class CourseFilePreflightService {
  private readonly limits: CourseFileLimits;

  constructor(private readonly options: CourseFilePreflightServiceOptions) {
    this.limits = resolveLimits(options.limits);
  }

  preflight(actor: unknown, input: unknown): CourseFilePreflight {
    requireActor(actor);
    const parsed = parseInput(localPreflightSchema, input);
    return this.snapshot(parsed, (_tx, file) => this.options.files.snapshot(file.path, this.limits.max_file_bytes));
  }

  /** The plan service supplies the current request after checking its device and owner. */
  preflightForDevice(input: CourseDevicePreflightInput, request: MobileAgentRequestRecord, signal?: AbortSignal): CourseFilePreflight {
    return this.snapshot(input, (tx, file) => {
      signal?.throwIfAborted();
      return "path" in file
        ? this.options.files.snapshot(file.path, this.limits.max_file_bytes)
        : this.snapshotAttachment(tx, request, file.attachment, signal);
    });
  }

  private snapshot<File>(
    parsed: PreflightTarget & { readonly files: readonly File[] },
    readFile: (tx: DomainTransaction, file: File) => CourseFileSnapshot,
  ): CourseFilePreflight {
    return runCommand(this.options.deps, "preflightCourseFiles", () => this.options.deps.store.read((tx) => {
      const account = tx.findAccount(parsed.account_id);
      if (account === undefined) {
        throw new AppError("precondition_failed", "账户连接不存在");
      }
      if (account.service !== "course") {
        throw new AppError("precondition_failed", "账户不是课程账户");
      }
      if (account.state !== "active") {
        if (account.state === "revoked") {
          throw new AppError("account_revoked");
        }
        if (account.state === "expired") {
          throw new AppError("account_expired");
        }
        throw new AppError("account_paused");
      }
      if (parsed.files.length > this.limits.max_files) {
        throw new AppError("invalid_request", "文件数量超过上限");
      }

      const names = new Set<string>();
      const files: CourseFileSnapshot[] = [];
      let totalBytes = 0;
      for (const file of parsed.files) {
        const snapshot = readFile(tx, file);
        if (names.has(snapshot.name)) {
          throw new AppError("invalid_request", "文件名重复");
        }
        names.add(snapshot.name);
        totalBytes += snapshot.byte_length;
        if (totalBytes > this.limits.max_total_bytes) {
          throw new AppError("payload_too_large", "文件总大小超过允许范围");
        }
        files.push(snapshot);
      }

      return {
        account_id: parsed.account_id,
        remote_course_id: parsed.remote_course_id,
        remote_assignment_id: parsed.remote_assignment_id,
        files,
        total_bytes: totalBytes,
        snapshot_digest: computeCourseSnapshotDigest(
          parsed.account_id,
          parsed.remote_course_id,
          parsed.remote_assignment_id,
          files,
        ),
        remote_contacted: false,
        checked_at: this.options.deps.clock.now(),
      };
    }));
  }

  private snapshotAttachment(
    tx: DomainTransaction,
    request: MobileAgentRequestRecord,
    selection: z.output<typeof courseRequestAttachmentSchema>,
    signal?: AbortSignal,
  ): CourseFileSnapshot {
    const file = mobileAgentFileViews(tx, request)[selection.index - 1];
    if (file?.name !== selection.name) {
      throw new AppError("precondition_failed", "附件名称与序号不符，请核对后重试");
    }
    if (file.byte_length === 0) throw new AppError("invalid_request", "文件为空");
    if (file.byte_length > this.limits.max_file_bytes) {
      throw new AppError("payload_too_large", "文件超过允许大小");
    }

    const hash = createHash("sha256");
    const upload = boundMobileFileUploads(tx, request.request_id).find(({ file_index }) => file_index === selection.index);
    if (upload === undefined) {
      hash.update(readMobileAgentFile(tx, request, selection.index).data, "base64");
    } else {
      for (let start = 0; start < file.byte_length; start += MOBILE_UPLOAD_CHUNK_BYTES) {
        signal?.throwIfAborted();
        const end = Math.min(file.byte_length, start + MOBILE_UPLOAD_CHUNK_BYTES);
        hash.update(readMobileUploadRange(tx, upload.upload_id, start, end));
      }
    }
    return { name: file.name, byte_length: file.byte_length, digest_sha256: hash.digest("hex") };
  }
}

/**
 * 课程文件预检用例：账户闸门、快照摘要、限制与零网络。
 */

import { afterEach, describe, expect, it } from "vitest";
import { CourseFilePreflightService } from "../../src/application/courseFilePreflightService.js";
import { ConnectorAccountService } from "../../src/application/connectorAccountService.js";
import { ConnectorRegistry } from "../../src/application/connectorRegistry.js";
import type {
  CourseFileLimits,
  CourseFileSnapshot,
} from "../../src/contracts/course.js";
import { AppError } from "../../src/contracts/errors.js";
import type { LocalFileSource } from "../../src/ports/localFileSource.js";
import {
  createHarness,
  TEST_ACTOR,
  type Harness,
} from "../support/harness.js";

const ACCOUNT_ID = "canvas-test-account";
const MANIFEST = {
  connector_id: "fake-course",
  service: "course",
  display_name: "合成课程平台",
  auth_kind: "personal_access_token",
  capabilities: ["course.read"],
  allowed_hosts: ["courses.example.test"],
  receipt_query: false,
};

class FakeLocalFileSource implements LocalFileSource {
  readonly calls: string[] = [];
  readonly maxBytesSeen: number[] = [];
  readonly entries = new Map<string, CourseFileSnapshot>();
  failure: AppError | undefined = undefined;

  snapshot(path: string, maxBytes: number): CourseFileSnapshot {
    this.calls.push(path);
    this.maxBytesSeen.push(maxBytes);
    if (this.failure !== undefined) {
      throw this.failure;
    }
    const entry = this.entries.get(path);
    if (entry === undefined) {
      throw new AppError("precondition_failed", "文件不可读");
    }
    return entry;
  }
}

const harnesses: Harness[] = [];

afterEach(() => {
  while (harnesses.length > 0) {
    harnesses.pop()?.cleanup();
  }
});

function snapshot(
  name: string,
  byteLength: number,
  digest: string,
): CourseFileSnapshot {
  return { name, byte_length: byteLength, digest_sha256: digest };
}

function setup(limits?: CourseFileLimits) {
  const h = createHarness();
  harnesses.push(h);
  const accounts = new ConnectorAccountService(
    h.deps,
    new ConnectorRegistry([MANIFEST]),
  );
  accounts.connect(TEST_ACTOR, {
    account_id: ACCOUNT_ID,
    connector_id: "fake-course",
    subject: "synthetic-user",
  });
  const files = new FakeLocalFileSource();
  const service = new CourseFilePreflightService({
    deps: h.deps,
    files,
    ...(limits === undefined ? {} : { limits }),
  });
  return { h, accounts, files, service };
}

async function expectCode(
  action: () => unknown,
  code: string,
): Promise<AppError> {
  try {
    await action();
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).code).toBe(code);
    return error as AppError;
  }
  throw new Error(`expected ${code}`);
}

describe("course file preflight", () => {
  it("returns a deterministic snapshot without contacting a connector", () => {
    const { h, files, service } = setup();
    files.entries.set("/synthetic/notes.txt", snapshot("notes.txt", 17, "a".repeat(64)));
    files.entries.set("/synthetic/report.pdf", snapshot("report.pdf", 42, "b".repeat(64)));

    const first = service.preflight(TEST_ACTOR, {
      account_id: ACCOUNT_ID,
      remote_course_id: "1001",
      remote_assignment_id: "7",
      files: [
        { path: "/synthetic/notes.txt" },
        { path: "/synthetic/report.pdf" },
      ],
    });
    const second = service.preflight(TEST_ACTOR, {
      account_id: ACCOUNT_ID,
      remote_course_id: "1001",
      remote_assignment_id: "7",
      files: [
        { path: "/synthetic/notes.txt" },
        { path: "/synthetic/report.pdf" },
      ],
    });

    expect(first.files.map((file) => file.name)).toEqual([
      "notes.txt",
      "report.pdf",
    ]);
    expect(first.total_bytes).toBe(59);
    expect(first.remote_contacted).toBe(false);
    expect(first.checked_at).toBe(h.clock.now());
    expect(second.snapshot_digest).toBe(first.snapshot_digest);
    expect(first.snapshot_digest).toMatch(/^[0-9a-f]{64}$/u);
    expect(files.calls).toEqual([
      "/synthetic/notes.txt",
      "/synthetic/report.pdf",
      "/synthetic/notes.txt",
      "/synthetic/report.pdf",
    ]);

    const logs = h.logLines.join("\n");
    expect(logs).not.toContain("notes.txt");
    expect(logs).not.toContain("/synthetic");
    expect(logs).not.toContain(first.snapshot_digest);
  });

  it("changes the snapshot digest when a file version changes", () => {
    const { files, service } = setup();
    files.entries.set("/synthetic/a.txt", snapshot("a.txt", 3, "c".repeat(64)));
    const request = {
      account_id: ACCOUNT_ID,
      remote_course_id: "1001",
      remote_assignment_id: "7",
      files: [{ path: "/synthetic/a.txt" }],
    };
    const first = service.preflight(TEST_ACTOR, request);
    files.entries.set("/synthetic/a.txt", snapshot("a.txt", 4, "d".repeat(64)));
    const second = service.preflight(TEST_ACTOR, request);
    expect(second.snapshot_digest).not.toBe(first.snapshot_digest);
  });

  it("rejects duplicate file names", async () => {
    const { files, service } = setup();
    files.entries.set("/one/a.txt", snapshot("a.txt", 1, "e".repeat(64)));
    files.entries.set("/two/a.txt", snapshot("a.txt", 1, "f".repeat(64)));
    await expectCode(
      () =>
        service.preflight(TEST_ACTOR, {
          account_id: ACCOUNT_ID,
          remote_course_id: "1001",
          remote_assignment_id: "7",
          files: [{ path: "/one/a.txt" }, { path: "/two/a.txt" }],
        }),
      "invalid_request",
    );
  });

  it("enforces file count, per-file and total limits", async () => {
    const { files, service } = setup({
      max_files: 2,
      max_file_bytes: 5,
      max_total_bytes: 5,
    });
    await expectCode(
      () =>
        service.preflight(TEST_ACTOR, {
          account_id: ACCOUNT_ID,
          remote_course_id: "1001",
          remote_assignment_id: "7",
          files: [{ path: "/a" }, { path: "/b" }, { path: "/c" }],
        }),
      "invalid_request",
    );
    expect(files.calls).toEqual([]);

    files.entries.set("/a", snapshot("a.txt", 1, "1".repeat(64)));
    const result = service.preflight(TEST_ACTOR, {
      account_id: ACCOUNT_ID,
      remote_course_id: "1001",
      remote_assignment_id: "7",
      files: [{ path: "/a" }],
    });
    expect(result.total_bytes).toBe(1);
    expect(files.maxBytesSeen).toEqual([5]);

    files.entries.set("/a", snapshot("a.txt", 3, "2".repeat(64)));
    files.entries.set("/b", snapshot("b.txt", 3, "3".repeat(64)));
    await expectCode(
      () =>
        service.preflight(TEST_ACTOR, {
          account_id: ACCOUNT_ID,
          remote_course_id: "1001",
          remote_assignment_id: "7",
          files: [{ path: "/a" }, { path: "/b" }],
        }),
      "payload_too_large",
    );
  });

  it("rejects paused accounts before reading any file", async () => {
    const { accounts, files, service } = setup();
    accounts.pause(TEST_ACTOR, {
      account_id: ACCOUNT_ID,
      expected_revision: 1,
    });
    await expectCode(
      () =>
        service.preflight(TEST_ACTOR, {
          account_id: ACCOUNT_ID,
          remote_course_id: "1001",
          remote_assignment_id: "7",
          files: [{ path: "/a" }],
        }),
      "account_paused",
    );
    expect(files.calls).toEqual([]);
  });

  it("rejects missing and non-course accounts without reading files", async () => {
    const { h, files, service } = setup();
    await expectCode(
      () =>
        service.preflight(TEST_ACTOR, {
          account_id: "missing-account",
          remote_course_id: "1001",
          remote_assignment_id: "7",
          files: [{ path: "/a" }],
        }),
      "precondition_failed",
    );

    h.actionCenter.accounts.connectSynthetic(TEST_ACTOR, {
      account_id: "synthetic_primary",
      subject: "alex@example.test",
      connector_id: "fake-email",
    });
    await expectCode(
      () =>
        service.preflight(TEST_ACTOR, {
          account_id: "synthetic_primary",
          remote_course_id: "1001",
          remote_assignment_id: "7",
          files: [{ path: "/a" }],
        }),
      "precondition_failed",
    );
    expect(files.calls).toEqual([]);
  });

  it("requires a local workbench actor and bounded file input", async () => {
    const { files, service } = setup();
    await expectCode(
      () =>
        service.preflight(
          { actor_id: "x", surface: "control_plane", verified: true },
          {
            account_id: ACCOUNT_ID,
            remote_course_id: "1001",
            remote_assignment_id: "7",
            files: [{ path: "/a" }],
          },
        ),
      "forbidden",
    );
    await expectCode(
      () =>
        service.preflight(TEST_ACTOR, {
          account_id: ACCOUNT_ID,
          remote_course_id: "1001",
          remote_assignment_id: "7",
          files: [],
        }),
      "invalid_request",
    );
    await expectCode(
      () =>
        service.preflight(TEST_ACTOR, {
          account_id: ACCOUNT_ID,
          remote_course_id: "1001",
          remote_assignment_id: "7",
          files: [{ path: "/a\u0000b" }],
        }),
      "invalid_request",
    );
    expect(files.calls).toEqual([]);
  });
});

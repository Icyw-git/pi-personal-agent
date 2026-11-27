/**
 * 课程只读用例 L0：主体核验、账户状态与结果透传。
 */

import { afterEach, describe, expect, it } from "vitest";
import { CourseReadService } from "../../src/application/courseReadService.js";
import { ConnectorAccountService } from "../../src/application/connectorAccountService.js";
import { ConnectorRegistry } from "../../src/application/connectorRegistry.js";
import { pairedDeviceActor } from "../../src/application/support.js";
import { AppError } from "../../src/contracts/errors.js";
import { freezeDevice } from "../../src/domain/device.js";
import type {
  CourseReadConnector,
  SubmissionSummary,
} from "../../src/ports/courseReadConnector.js";
import {
  createHarness,
  TEST_ACTOR,
  TEST_UNLOCK_CODE,
  type Harness,
  type HarnessOptions,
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

class FakeCourseConnector implements CourseReadConnector {
  readonly connector_id = "fake-course";
  subject = "synthetic-user";
  calls = 0;
  submission: SubmissionSummary = {
    remote_submission_id: "900",
    remote_course_id: "1001",
    remote_assignment_id: "7",
    workflow_state: "submitted",
  };

  async readSubject() {
    this.calls += 1;
    return { remote_user_id: this.subject };
  }

  async listCourses() {
    this.calls += 1;
    return {
      courses: [
        { remote_course_id: "1001", name: "Synthetic Course" },
      ],
      has_more: false,
    };
  }

  async listAssignments(request: { readonly remote_course_id: string }) {
    this.calls += 1;
    return {
      assignments: [
        {
          remote_assignment_id: "7",
          remote_course_id: request.remote_course_id,
          name: "Synthetic Assignment",
          submission_types: ["online_text_entry"],
          published: true,
        },
      ],
      has_more: false,
    };
  }

  async readAssignment(request: { readonly remote_course_id: string }) {
    this.calls += 1;
    return {
      remote_assignment_id: "7",
      remote_course_id: request.remote_course_id,
      name: "Synthetic Assignment",
      submission_types: ["online_upload"],
      published: true,
      updated_at: "2026-11-01T00:00:00Z",
      allowed_extensions: ["pdf"],
    };
  }

  async readSubmission() {
    this.calls += 1;
    return this.submission;
  }
}

const harnesses: Harness[] = [];

afterEach(() => {
  while (harnesses.length > 0) {
    harnesses.pop()?.cleanup();
  }
});

function setup(options: HarnessOptions = {}) {
  const h = createHarness(options);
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
  const connector = new FakeCourseConnector();
  const service = new CourseReadService({ deps: h.deps, connector });
  return { h, accounts, connector, service };
}

async function expectCode(
  action: () => Promise<unknown>,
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

describe("course read service", () => {
  it("reads as an active paired device and stops before connector access after freezing", async () => {
    const { h, service, connector } = setup();
    h.workbench.workbench.openSession(TEST_ACTOR, { code: TEST_UNLOCK_CODE });
    const pairing = h.workbench.workbench.beginDevicePairing(TEST_ACTOR, { label: "Course test phone" });
    const device = h.workbench.workbench.completeDevicePairing(TEST_ACTOR, {
      pairing_id: pairing.pairing_id,
      code: pairing.pairing_code,
      node_id: "course-read-phone",
    });
    const actor = pairedDeviceActor(device.device_id);
    const input = { account_id: ACCOUNT_ID, max_courses: 10 };
    expect((await service.listCourses(actor, input)).courses).toHaveLength(1);
    expect(connector.calls).toBe(2);
    h.store.transaction((tx) => {
      const current = tx.findDevice(device.device_id)!;
      tx.updateDevice(freezeDevice(current, current.revision, h.clock.now()), current.revision);
    });
    await expectCode(() => service.listCourses(actor, input), "device_frozen");
    expect(connector.calls).toBe(2);
  });

  it("lists courses after verifying the remote subject", async () => {
    const { service } = setup();
    const result = await service.listCourses(TEST_ACTOR, {
      account_id: ACCOUNT_ID,
      max_courses: 10,
    });
    expect(result.courses).toHaveLength(1);
  });

  it("rejects a subject mismatch before returning any course data", async () => {
    const { service, connector } = setup();
    connector.subject = "another-user";
    await expectCode(
      () =>
        service.listCourses(TEST_ACTOR, {
          account_id: ACCOUNT_ID,
          max_courses: 10,
        }),
      "account_subject_mismatch",
    );
  });

  it("rejects paused and revoked accounts", async () => {
    const { service, accounts } = setup();
    accounts.pause(TEST_ACTOR, {
      account_id: ACCOUNT_ID,
      expected_revision: 1,
    });
    await expectCode(
      () =>
        service.listCourses(TEST_ACTOR, {
          account_id: ACCOUNT_ID,
          max_courses: 10,
        }),
      "account_paused",
    );

    accounts.revoke(TEST_ACTOR, {
      account_id: ACCOUNT_ID,
      expected_revision: 2,
    });
    await expectCode(
      () =>
        service.listAssignments(TEST_ACTOR, {
          account_id: ACCOUNT_ID,
          remote_course_id: "1001",
          max_assignments: 10,
        }),
      "account_revoked",
    );
  });

  it("rejects missing accounts and non-course accounts", async () => {
    const { service } = setup();
    await expectCode(
      () =>
        service.listCourses(TEST_ACTOR, {
          account_id: "missing-account",
          max_courses: 10,
        }),
      "precondition_failed",
    );

    const h = createHarness();
    harnesses.push(h);
    h.actionCenter.accounts.connectSynthetic(TEST_ACTOR, {
      account_id: "synthetic_primary",
      subject: "alex@example.test",
      connector_id: "fake-email",
    });
    const connector = new FakeCourseConnector();
    const emailService = new CourseReadService({ deps: h.deps, connector });
    await expectCode(
      () =>
        emailService.listCourses(TEST_ACTOR, {
          account_id: "synthetic_primary",
          max_courses: 10,
        }),
      "precondition_failed",
    );
  });

  it("读回对象身份与请求不一致时失败关闭", async () => {
    const { service, connector } = setup();
    // 除对象 ID 外字段完全相同的错目标响应。
    connector.submission = {
      ...connector.submission,
      remote_assignment_id: "8",
    };
    await expectCode(
      () =>
        service.readSubmission(TEST_ACTOR, {
          account_id: ACCOUNT_ID,
          remote_course_id: "1001",
          remote_assignment_id: "7",
        }),
      "connector_response_invalid",
    );

    // 课程 ID 不一致同样拒绝。
    connector.submission = {
      ...connector.submission,
      remote_assignment_id: "7",
      remote_course_id: "2002",
    };
    await expectCode(
      () =>
        service.readSubmission(TEST_ACTOR, {
          account_id: ACCOUNT_ID,
          remote_course_id: "1001",
          remote_assignment_id: "7",
        }),
      "connector_response_invalid",
    );
  });

  it("returns assignment and submission data with bounded input", async () => {
    const { service } = setup();
    const assignments = await service.listAssignments(TEST_ACTOR, {
      account_id: ACCOUNT_ID,
      remote_course_id: "1001",
      max_assignments: 10,
    });
    expect(assignments.assignments[0]?.remote_course_id).toBe("1001");

    const submission = await service.readSubmission(TEST_ACTOR, {
      account_id: ACCOUNT_ID,
      remote_course_id: "1001",
      remote_assignment_id: "7",
    });
    expect(submission.workflow_state).toBe("submitted");

    const assignment = await service.readAssignment(TEST_ACTOR, {
      account_id: ACCOUNT_ID,
      remote_course_id: "1001",
      remote_assignment_id: "7",
    });
    expect(assignment.allowed_extensions).toEqual(["pdf"]);
    expect(assignment.updated_at).toBe("2026-11-01T00:00:00Z");

    await expectCode(
      () =>
        service.listAssignments(TEST_ACTOR, {
          account_id: ACCOUNT_ID,
          remote_course_id: "1001",
          max_assignments: 101,
        }),
      "invalid_request",
    );
  });
});

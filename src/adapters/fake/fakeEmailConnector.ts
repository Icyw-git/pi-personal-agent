/**
 * 合成邮件连接器（L0）。
 *
 * 不连接任何真实邮箱、网络或账户；只记录调用并返回可编排的合成结果。
 * 故障注入覆盖拒绝、异常、超时、无效响应与查询不可用。
 */

import { EMAIL_OBJECT_VERSION } from "../../contracts/action.js";
import type { ConnectorManifest } from "../../contracts/connector.js";
import { AppError, type ErrorCode } from "../../contracts/errors.js";
import type {
  EmailConnector,
  EmailQueryRequest,
  EmailQueryResult,
  EmailSendRequest,
  EmailSendResult,
} from "../../ports/emailConnector.js";

export type FakeSendStep =
  | { readonly kind: "accepted"; readonly object_version?: string | undefined }
  | { readonly kind: "accepted_response_lost" }
  | { readonly kind: "rejected"; readonly code: ErrorCode }
  | { readonly kind: "throw" }
  | { readonly kind: "hang" }
  | { readonly kind: "invalid" };

export type FakeQueryStep =
  | { readonly kind: "found"; readonly object_version?: string | undefined }
  | { readonly kind: "not_found" }
  | { readonly kind: "failed"; readonly code: ErrorCode }
  | { readonly kind: "throw" }
  | { readonly kind: "hang" }
  | { readonly kind: "invalid" };

export interface FakeEmailConnectorOptions {
  readonly connectorId?: string | undefined;
  readonly objectVersion?: string | undefined;
  readonly sendSteps?: readonly FakeSendStep[] | undefined;
  readonly querySteps?: readonly FakeQueryStep[] | undefined;
  readonly sendDelayMs?: number | undefined;
}

interface RemoteObject {
  readonly receiptId: string;
  readonly objectVersion: string;
}

/**
 * 合成连接器的能力声明。
 *
 * 仅用于 L0 合成环境：显式声明 email.send 与回执查询，才能串起草稿 → 计划 →
 * 批准 → 单次派发。真实连接器必须各自在宿主 manifest 中单独审查这些能力。
 */
export const FAKE_EMAIL_MANIFEST: ConnectorManifest = {
  connector_id: "fake-email",
  service: "email",
  display_name: "合成邮件连接器",
  auth_kind: "password",
  capabilities: ["email.read", "email.send"],
  allowed_hosts: ["example.test"],
  receipt_query: true,
};

export class FakeEmailConnector implements EmailConnector {
  readonly connector_id: string;
  readonly sent: EmailSendRequest[] = [];
  readonly queries: EmailQueryRequest[] = [];
  maxConcurrentSends = 0;

  private readonly sendSteps: FakeSendStep[];
  private readonly querySteps: FakeQueryStep[];
  private readonly defaultObjectVersion: string;
  private readonly sendDelayMs: number;
  private readonly remote = new Map<string, RemoteObject>();
  private activeSends = 0;

  constructor(options: FakeEmailConnectorOptions = {}) {
    this.connector_id = options.connectorId ?? "fake-email";
    this.defaultObjectVersion = options.objectVersion ?? EMAIL_OBJECT_VERSION;
    this.sendSteps = [...(options.sendSteps ?? [])];
    this.querySteps = [...(options.querySteps ?? [])];
    this.sendDelayMs = options.sendDelayMs ?? 0;
  }

  get sendCount(): number {
    return this.sent.length;
  }

  get queryCount(): number {
    return this.queries.length;
  }

  queueSend(step: FakeSendStep): void {
    this.sendSteps.push(step);
  }

  queueQuery(step: FakeQueryStep): void {
    this.querySteps.push(step);
  }

  async send(request: EmailSendRequest): Promise<EmailSendResult> {
    this.sent.push(request);
    this.activeSends += 1;
    this.maxConcurrentSends = Math.max(this.maxConcurrentSends, this.activeSends);
    try {
      if (this.sendDelayMs > 0) {
        await new Promise<void>((resolve) => setTimeout(resolve, this.sendDelayMs));
      }
      return this.handleSend(request);
    } finally {
      this.activeSends -= 1;
    }
  }

  private handleSend(request: EmailSendRequest): Promise<EmailSendResult> | EmailSendResult {
    const step = this.sendSteps.shift() ?? { kind: "accepted" };
    switch (step.kind) {
      case "accepted":
      case "accepted_response_lost": {
        const objectVersion = step.kind === "accepted"
          ? step.object_version ?? this.defaultObjectVersion : this.defaultObjectVersion;
        const receiptId = `remote_${request.operation_id}`;
        this.remote.set(request.operation_id, { receiptId, objectVersion });
        if (step.kind === "accepted_response_lost") throw new AppError("connector_unavailable");
        return {
          kind: "accepted",
          remote_receipt_id: receiptId,
          remote_object_version: objectVersion,
        };
      }
      case "rejected":
        return { kind: "rejected", code: step.code };
      case "throw":
        throw new AppError("connector_unavailable");
      case "hang":
        return new Promise<EmailSendResult>(() => {
          // 永不完成：由调用方超时，结果是 unknown。
        });
      case "invalid":
        return { kind: "accepted" } as unknown as EmailSendResult;
    }
  }

  async query(request: EmailQueryRequest): Promise<EmailQueryResult> {
    this.queries.push(request);
    const step = this.querySteps.shift();
    if (step === undefined) {
      const stored = this.remote.get(request.operation_id);
      if (stored === undefined) {
        return { kind: "not_found" };
      }
      return {
        kind: "found",
        remote_receipt_id: stored.receiptId,
        remote_object_version: stored.objectVersion,
      };
    }
    switch (step.kind) {
      case "found": {
        const stored = this.remote.get(request.operation_id);
        return {
          kind: "found",
          remote_receipt_id:
            stored?.receiptId ?? request.remote_receipt_id ?? "remote_unknown",
          remote_object_version:
            step.object_version ?? stored?.objectVersion ?? this.defaultObjectVersion,
        };
      }
      case "not_found":
        return { kind: "not_found" };
      case "failed":
        return { kind: "failed", code: step.code };
      case "throw":
        throw new AppError("verification_unavailable");
      case "hang":
        return new Promise<EmailQueryResult>(() => {
          // 永不完成：由调用方超时，结果为 unverified。
        });
      case "invalid":
        return { kind: "found" } as unknown as EmailQueryResult;
    }
  }
}

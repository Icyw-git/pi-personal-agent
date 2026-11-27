/**
 * E1-f-2：public 只读 MCP 与合成知识 Skill 的离线运行时接缝。
 *
 * 只消费已登记且通过范围校验的资源：MCP 调用必须命中目录内工具，并受
 * 请求字节、超时与响应字节上限约束；Skill 只从注入的文本源读取，逐文件
 * 复核长度与 SHA-256 后生成知识上下文。本类不启动进程、不打开网络、
 * 不读取真实文件、不执行 Skill 步骤。Skill 与 MCP 调用都要求 E1-f-5 /
 * E1-f-6 的本机 public 激活记录；MCP 启用不建立真实传输。
 */

import { createHash } from "node:crypto";
import { AppError, toAppError } from "../contracts/errors.js";
import { MCP_TRANSPORT_MAX_INFLIGHT_CALLS } from "../contracts/mcpTransport.js";
import {
  publicMcpToolCallInputSchema,
  skillLoadInputSchema,
  type McpToolArguments,
  type PublicMcpToolResult,
  type ResourceDiagnostic,
  type ResourceDiagnosticCode,
  type ResourceDiagnostics,
  type ResourceRuntimeSummary,
  type SkillLoadResult,
  type SkillRuntimeDescriptor,
} from "../contracts/resources.js";
import { parseInput } from "../contracts/schemas.js";
import {
  resourcePortKey,
  type ResourceActivationLookup,
  type ResourceRuntimePorts,
  type SkillTextFile,
} from "../ports/resourceRuntime.js";
import { InflightCallRegistry } from "./inflightCalls.js";
import { ResourceCatalog } from "./resourceCatalog.js";
import {
  requireActor,
  runCommandAsync,
  withTimeout,
  type ApplicationDeps,
} from "./support.js";

/** 请求参数按 JSON 序列化后的上限；不含任何正文或秘密。 */
const MAX_MCP_REQUEST_BYTES = 16 * 1024;
/** 合成 Skill 源读取上限；超时只表示本次未完成，不自动重试。 */
const SKILL_SOURCE_TIMEOUT_MS = 10_000;

function rejected(
  descriptor: SkillRuntimeDescriptor,
  reason: Extract<SkillLoadResult, { outcome: "rejected" }>["reason"],
): SkillLoadResult {
  return Object.freeze({
    outcome: "rejected",
    resource_id: descriptor.resource_id,
    version: descriptor.version,
    reason,
  });
}

export class ResourceRuntime {
  private readonly deps: ApplicationDeps;
  private readonly catalog: ResourceCatalog;
  private readonly ports: ResourceRuntimePorts;
  private readonly activations: ResourceActivationLookup | undefined;
  /** AUDIT-12：同一 public MCP 资源的有界在途调用；取消后等待真正结算。 */
  private readonly inflight = new InflightCallRegistry(
    MCP_TRANSPORT_MAX_INFLIGHT_CALLS,
  );

  constructor(
    deps: ApplicationDeps,
    catalog: ResourceCatalog,
    ports: ResourceRuntimePorts = {},
    activations?: ResourceActivationLookup,
  ) {
    this.deps = deps;
    this.catalog = catalog;
    this.ports = ports;
    this.activations = activations;
  }

  /** 只报告宿主是否注入端口；不调用端口、不读取内容。 */
  list(actor: unknown): readonly ResourceRuntimeSummary[] {
    requireActor(actor);
    return Object.freeze(
      this.catalog.list().map((summary) => {
        const key = resourcePortKey(
          summary.kind,
          summary.resource_id,
          summary.version,
        );
        const configured =
          summary.kind === "mcp_server"
            ? this.ports.mcp?.[key] !== undefined
            : this.ports.skills?.[key] !== undefined;
        return Object.freeze({
          kind: summary.kind,
          resource_id: summary.resource_id,
          version: summary.version,
          runtime_state: configured ? "configured" : "unavailable",
          ...(summary.kind === "mcp_server"
            ? { tool_count: summary.tool_count }
            : { file_count: summary.file_count }),
        });
      }),
    );
  }

  /**
   * E1-f-4：汇总资源就绪问题。
   *
   * 只看目录摘要与端口是否注入；不调用端口、不读取 Skill 内容。`review_pending`
   * 目前对所有登记项成立，因为尚无审查流程；public MCP 与 public Skill 的
   * 激活状态分别由 E1-f-6 / E1-f-5 台账与运行时门独立校验。
   */
  diagnose(actor: unknown): ResourceDiagnostics {
    const runtimeSummaries = this.list(actor);
    const runtimeStates = new Map<string, ResourceRuntimeSummary["runtime_state"]>();
    for (const summary of runtimeSummaries) {
      runtimeStates.set(
        `${summary.kind}\u0000${summary.resource_id}\u0000${summary.version}`,
        summary.runtime_state,
      );
    }
    const catalogSummaries = this.catalog.list();
    const versionCounts = new Map<string, number>();
    for (const summary of catalogSummaries) {
      const key = `${summary.kind}\u0000${summary.resource_id}`;
      versionCounts.set(key, (versionCounts.get(key) ?? 0) + 1);
    }
    const resources: ResourceDiagnostic[] = catalogSummaries.map((summary) => {
      const versionCount =
        versionCounts.get(`${summary.kind}\u0000${summary.resource_id}`) ?? 0;
      const runtimeState =
        runtimeStates.get(
          `${summary.kind}\u0000${summary.resource_id}\u0000${summary.version}`,
        ) ?? "unavailable";
      const issues: ResourceDiagnosticCode[] = [];
      if (summary.review_state === "unreviewed") {
        issues.push("review_pending");
      }
      if (runtimeState === "unavailable") {
        issues.push("runtime_unavailable");
      }
      if (summary.kind === "skill" && summary.lane === "private") {
        issues.push("private_lane_load_disabled");
      }
      if (versionCount > 1) {
        issues.push("version_choice_required");
      }
      return Object.freeze({
        kind: summary.kind,
        resource_id: summary.resource_id,
        version: summary.version,
        review_state: summary.review_state,
        runtime_state: runtimeState,
        version_count: versionCount,
        issues: Object.freeze(issues),
      });
    });
    const runtimeConfigured = resources.filter(
      (resource) => resource.runtime_state === "configured",
    ).length;
    return Object.freeze({
      summary: Object.freeze({
        total: resources.length,
        mcp_servers: resources.filter(
          (resource) => resource.kind === "mcp_server",
        ).length,
        skills: resources.filter((resource) => resource.kind === "skill")
          .length,
        runtime_configured: runtimeConfigured,
        runtime_unavailable: resources.length - runtimeConfigured,
        review_pending: resources.filter(
          (resource) => resource.review_state === "unreviewed",
        ).length,
        mcp_activation_supported: true,
        skill_activation_supported: true,
      }),
      resources: Object.freeze(resources),
    });
  }

  /**
   * 调用一个已登记 public MCP 的只读工具。
   *
   * 工具必须命中目录白名单；参数只允许标量/标量数组；超时只表示结果未知，
   * 本类不重试、不切换其他资源。
   */
  async callPublicMcp(
    actor: unknown,
    input: unknown,
  ): Promise<PublicMcpToolResult> {
    requireActor(actor);
    const parsed = parseInput(publicMcpToolCallInputSchema, input);
    const descriptor = this.catalog.findMcp(parsed.resource_id, parsed.version);
    if (descriptor === undefined) {
      throw new AppError("precondition_failed", "资源未登记");
    }
    if (descriptor.lane !== "public") {
      throw new AppError("forbidden");
    }
    if (!descriptor.tools.includes(parsed.tool)) {
      throw new AppError("scope_denied");
    }
    // E1-f-6：启用门在端口调用前；未启用、停用或目录摘要变化都不调用端口。
    const activation = this.activations?.find(
      "mcp_server",
      descriptor.resource_id,
      descriptor.version,
    );
    if (
      activation === undefined ||
      activation.state !== "active" ||
      activation.content_digest !== descriptor.content_digest
    ) {
      throw new AppError("precondition_failed", "MCP 未启用或已禁用");
    }
    const client =
      this.ports.mcp?.[
        resourcePortKey("mcp_server", descriptor.resource_id, descriptor.version)
      ];
    if (client === undefined) {
      throw new AppError("connector_unavailable");
    }
    const argumentsJson = JSON.stringify(parsed.arguments);
    if (Buffer.byteLength(argumentsJson, "utf8") > MAX_MCP_REQUEST_BYTES) {
      throw new AppError(
        "payload_too_large",
        "工具参数超过允许大小",
        "none",
        ["arguments"],
      );
    }
    const call = this.inflight.begin(descriptor.resource_id);
    if (call === undefined) {
      throw new AppError(
        "precondition_failed",
        "该资源在途调用已达上限，请等待结算",
      );
    }
    return runCommandAsync(this.deps, "callPublicMcpTool", async () => {
      let underlying: Promise<{ readonly content: string }>;
      try {
        underlying = client.call(
          {
            resource_id: descriptor.resource_id,
            version: descriptor.version,
            tool: parsed.tool,
            arguments: parsed.arguments as McpToolArguments,
          },
          call.signal,
        );
      } catch (error) {
        call.finish();
        throw error;
      }
      // 上层超时或取消都不释放名额：底层调用真正结算后才允许再次调用。
      void underlying.then(call.finish, call.finish);
      let response: { readonly content: string };
      try {
        response = await withTimeout(underlying, descriptor.timeout_ms);
      } catch (error) {
        const appError = toAppError(error);
        if (appError.code === "deadline_exceeded") {
          call.abort();
        }
        throw appError;
      }
      if (typeof response.content !== "string") {
        throw new AppError("connector_response_invalid");
      }
      const byteLength = Buffer.byteLength(response.content, "utf8");
      if (byteLength > descriptor.max_response_bytes) {
        throw new AppError("connector_response_invalid");
      }
      return Object.freeze({
        resource_id: descriptor.resource_id,
        version: descriptor.version,
        tool: parsed.tool,
        content: response.content,
        byte_length: byteLength,
      });
    });
  }

  /**
   * 载入一个已登记 public Skill 的合成知识快照。
   *
   * 逐文件复核 UTF-8 字节长度与 SHA-256，按目录顺序生成上下文；不执行
   * Skill 步骤，也不把内容写入日志、快照或工作台页面。
   */
  async loadSkill(
    actor: unknown,
    input: unknown,
  ): Promise<SkillLoadResult> {
    requireActor(actor);
    const parsed = parseInput(skillLoadInputSchema, input);
    const descriptor = this.catalog.findSkill(
      parsed.resource_id,
      parsed.version,
    );
    if (descriptor === undefined) {
      throw new AppError("precondition_failed", "资源未登记");
    }
    // private ResourceLoader 仍保持空：本接缝只加载 public 合成知识。
    if (descriptor.lane !== "public") {
      throw new AppError("forbidden");
    }
    const activation = this.activations?.find(
      "skill",
      descriptor.resource_id,
      descriptor.version,
    );
    if (
      activation === undefined ||
      activation.state !== "active" ||
      activation.content_digest !== descriptor.content_digest
    ) {
      throw new AppError("precondition_failed", "Skill 未启用或已禁用");
    }
    const source =
      this.ports.skills?.[
        resourcePortKey("skill", descriptor.resource_id, descriptor.version)
      ];
    if (source === undefined) {
      throw new AppError("connector_unavailable");
    }
    return runCommandAsync(this.deps, "loadSkillSnapshot", async () => {
      const files = await withTimeout(source.read(), SKILL_SOURCE_TIMEOUT_MS);
      return this.verifySkillFiles(descriptor, files);
    });
  }

  private verifySkillFiles(
    descriptor: SkillRuntimeDescriptor,
    files: readonly SkillTextFile[],
  ): SkillLoadResult {
    const byPath = new Map<string, SkillTextFile>();
    for (const file of files) {
      if (byPath.has(file.path)) {
        return rejected(descriptor, "duplicate_file");
      }
      byPath.set(file.path, file);
    }
    const expected = new Set<string>();
    const parts: string[] = [];
    let totalBytes = 0;
    for (const file of descriptor.files) {
      expected.add(file.path);
      const source = byPath.get(file.path);
      if (source === undefined) {
        return rejected(descriptor, "missing_file");
      }
      const bytes = Buffer.from(source.text, "utf8");
      if (bytes.length !== file.byte_length) {
        return rejected(descriptor, "length_mismatch");
      }
      const digest = createHash("sha256").update(bytes).digest("hex");
      if (digest !== file.digest_sha256) {
        return rejected(descriptor, "digest_mismatch");
      }
      totalBytes += bytes.length;
      parts.push(`## ${file.path}\n${source.text}`);
    }
    for (const path of byPath.keys()) {
      if (!expected.has(path)) {
        return rejected(descriptor, "unexpected_file");
      }
    }
    return Object.freeze({
      outcome: "loaded",
      resource_id: descriptor.resource_id,
      version: descriptor.version,
      purpose: descriptor.purpose,
      file_count: descriptor.files.length,
      total_bytes: totalBytes,
      text: parts.join("\n\n"),
    });
  }
}

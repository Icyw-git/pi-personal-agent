/**
 * NEXT-09 切片 1/2：public MCP 传输生命周期、出口准备与工具调用（离线）。
 *
 * 宿主显式注入按资源键寻址的传输主机；本服务只负责启用/目录前置检查、
 * 逐键环境校验、并发与数量上限、显式 start/stop、只读状态和经运行连接
 * 的单次工具调用。启停与调用都要求本机 public 激活台账已启用同一版本与
 * 目录摘要；启用台账不等于进程已启动。服务不启动子进程、不打开网络、
 * 不读取宿主环境，也不重试未知结果。
 */

import { AppError, toAppError, type ErrorCode } from "../contracts/errors.js";
import {
  MCP_TRANSPORT_ENV_MAX_TOTAL_BYTES,
  MCP_TRANSPORT_MAX_CONNECTIONS_PER_RESOURCE,
  MCP_TRANSPORT_MAX_INFLIGHT_CALLS,
  MCP_TRANSPORT_MAX_QUEUED,
  MCP_TRANSPORT_MAX_REQUEST_BYTES,
  MCP_TRANSPORT_MAX_RUNNING,
  MCP_TRANSPORT_QUEUE_TIMEOUT_MS,
  MCP_TRANSPORT_START_TIMEOUT_MS,
  mcpTransportCallInputSchema,
  mcpTransportRefInputSchema,
  mcpTransportStartInputSchema,
  type McpTransportCallResult,
  type McpTransportLimits,
  type McpTransportList,
  type McpTransportState,
  type McpTransportStatus,
  type McpTransportStopResult,
} from "../contracts/mcpTransport.js";
import { parseInput } from "../contracts/schemas.js";
import type {
  McpRuntimeDescriptor,
  McpToolArguments,
  ResourceLane,
} from "../contracts/resources.js";
import {
  mcpTransportKey,
  type McpTransportConnection,
  type McpTransportHosts,
  type McpTransportStartConfig,
  type McpTransportTool,
} from "../ports/mcpTransport.js";
import type { ResourceActivationLookup } from "../ports/resourceRuntime.js";
import { InflightCallRegistry } from "./inflightCalls.js";
import { ResourceCatalog } from "./resourceCatalog.js";
import {
  requireActor,
  runCommandAsync,
  withTimeout,
  type ApplicationDeps,
} from "./support.js";

/** 运行绑定：只保留目录声明，不保存环境值或秘密。 */
interface TransportBinding {
  readonly resource_id: string;
  readonly version: string;
  readonly content_digest: string;
  readonly tools: readonly string[];
  readonly env_keys: readonly string[];
  readonly timeout_ms: number;
  readonly max_response_bytes: number;
}

interface TransportRecord {
  readonly binding: TransportBinding;
  state: McpTransportState;
  started_at?: string | undefined;
  failed_code?: ErrorCode | undefined;
  connection?: McpTransportConnection | undefined;
  /**
   * AUDIT-33：已发出的底层停止任务。
   *
   * 上层等待超时不代表底层已收尾；保留该 Promise，重复 stop 复用它，
   * 不再叠加第二个同连接的清理任务，也不在未确认前删除归属。
   */
  stop_task?: Promise<void> | undefined;
}

/**
 * AUDIT-11：启动超时后仍在收尾的底层启动。
 *
 * 超时只表示宿主尚未返回句柄，不表示底层启动已结束；占位保留到迟到结果
 * 与补偿停止都有明确归属，期间同资源不能再次启动。
 */
interface PendingStart {
  readonly binding: TransportBinding;
  /** 迟到结果与补偿停止都处理完；永不 reject。 */
  readonly settled: Promise<void>;
}

interface RunningTransport {
  readonly descriptor: McpRuntimeDescriptor;
  readonly record: TransportRecord;
  readonly connection: McpTransportConnection;
}

/** 仅允许缩短用于测试/宿主的启停期限；上限与超时语义保持显式。 */
const MAX_TRANSPORT_TIMEOUT_MS = 120_000;

export interface McpTransportServiceOptions {
  readonly lane?: ResourceLane | undefined;
  readonly timeoutMs?: number | undefined;
  readonly queueTimeoutMs?: number | undefined;
}

function bindingOf(descriptor: McpRuntimeDescriptor): TransportBinding {
  return {
    resource_id: descriptor.resource_id,
    version: descriptor.version,
    content_digest: descriptor.content_digest,
    tools: Object.freeze([...descriptor.tools]),
    env_keys: Object.freeze([...descriptor.env_keys]),
    timeout_ms: descriptor.timeout_ms,
    max_response_bytes: descriptor.max_response_bytes,
  };
}

export class McpTransportService {
  private readonly deps: ApplicationDeps;
  private readonly catalog: ResourceCatalog;
  private readonly hosts: McpTransportHosts;
  private readonly activations: ResourceActivationLookup;
  private readonly records = new Map<string, TransportRecord>();
  private readonly starting = new Set<string>();
  /**
   * AUDIT-10：按资源串行化启停。同一资源的 start/stop 依次执行，排队者
   * 在轮到自己时重新读取记录，避免旧停止完成时误删新连接。
   */
  private readonly queues = new Map<string, Promise<void>>();
  /** AUDIT-11：启动超时后尚未收尾的资源占位。 */
  private readonly pendingStarts = new Map<string, PendingStart>();
  /**
   * AUDIT-12：上层等待已结束但底层仍未结算的调用；按资源计数并限流。
   * 取消只请求终止，结算前名额不释放。
   */
  private readonly inflight = new InflightCallRegistry(
    MCP_TRANSPORT_MAX_INFLIGHT_CALLS,
  );
  /** AUDIT-12：正在停止的资源；期间拒绝新的工具调用。 */
  private readonly stopping = new Set<string>();
  /** 启停等待期限；缺省为 10 秒，可由宿主显式缩短。 */
  private readonly timeoutMs: number;
  /** AUDIT-34：单个资源的排队请求数。 */
  private readonly queueSizes = new Map<string, number>();
  /** AUDIT-34：排队等待期限，从入队起算。 */
  private readonly queueTimeoutMs: number;
  private readonly lane: ResourceLane;

  constructor(
    deps: ApplicationDeps,
    catalog: ResourceCatalog,
    hosts: McpTransportHosts,
    activations: ResourceActivationLookup,
    options: McpTransportServiceOptions = {},
  ) {
    const timeoutMs = options.timeoutMs ?? MCP_TRANSPORT_START_TIMEOUT_MS;
    const queueTimeoutMs =
      options.queueTimeoutMs ?? MCP_TRANSPORT_QUEUE_TIMEOUT_MS;
    if (
      !Number.isSafeInteger(timeoutMs) ||
      timeoutMs < 1 ||
      timeoutMs > MAX_TRANSPORT_TIMEOUT_MS
    ) {
      throw new AppError("precondition_failed", "MCP 传输期限无效");
    }
    if (
      !Number.isSafeInteger(queueTimeoutMs) ||
      queueTimeoutMs < 1 ||
      queueTimeoutMs > MAX_TRANSPORT_TIMEOUT_MS
    ) {
      throw new AppError("precondition_failed", "MCP 排队期限无效");
    }
    this.deps = deps;
    this.catalog = catalog;
    this.hosts = hosts;
    this.activations = activations;
    this.timeoutMs = timeoutMs;
    this.queueTimeoutMs = queueTimeoutMs;
    this.lane = options.lane ?? "public";
  }

  /**
   * 显式启动一个已启用 public MCP 的传输。
   *
   * 同一版本重复启动是幂等读；前置检查失败不创建记录。主机启动失败会记录
   * `failed` 并抛出；重试必须由用户再次显式调用，不自动重试或切换版本。
   */
  async start(actor: unknown, input: unknown): Promise<McpTransportStatus> {
    requireActor(actor);
    const parsed = parseInput(mcpTransportStartInputSchema, input);
    const descriptor = this.catalog.findMcp(
      parsed.resource_id,
      parsed.version,
    );
    if (descriptor === undefined) {
      throw new AppError("precondition_failed", "资源未登记");
    }
    if (descriptor.lane !== this.lane) {
      throw new AppError("forbidden", "MCP 资源不属于当前 lane");
    }
    return this.exclusive(descriptor.resource_id, async () => {
      // 排队期间启用台账可能变化；在真正启动前重新核对，不沿用入队时授权。
      const activation = this.activations.find(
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
      const existing = this.records.get(descriptor.resource_id);
      if (
        existing !== undefined &&
        existing.binding.version === descriptor.version
      ) {
        if (existing.state === "running") {
          return this.statusOf(existing);
        }
        if (existing.connection !== undefined) {
          // 上一次停止未完成；继续启动会丢失旧连接，必须显式 stop 收尾。
          throw new AppError(
            "precondition_failed",
            "上一次传输未完全停止，请先停止",
          );
        }
      } else if (existing !== undefined && existing.state === "running") {
        throw new AppError(
          "precondition_failed",
          "同一资源已有其他版本在运行",
        );
      }
      if (existing !== undefined && existing.connection !== undefined) {
        throw new AppError("precondition_failed", "旧传输尚未停止");
      }
      if (this.pendingStarts.has(descriptor.resource_id)) {
        // 超时后的底层启动仍未收尾：保留占位，重试不能叠加第二条连接。
        throw new AppError(
          "precondition_failed",
          "上一次启动仍在收尾，请稍后重试或先停止",
        );
      }
      if (this.occupiedCount() >= MCP_TRANSPORT_MAX_RUNNING) {
        throw new AppError("precondition_failed", "同时运行的传输已达上限");
      }
      const environment = this.validateEnvironment(
        descriptor.env_keys,
        parsed.environment,
      );
      const host = this.hosts[mcpTransportKey(descriptor)];
      if (host === undefined) {
        throw new AppError("connector_unavailable", "该资源没有传输宿主");
      }
      const binding = bindingOf(descriptor);
      const config: McpTransportStartConfig = {
        resource_id: binding.resource_id,
        version: binding.version,
        content_digest: binding.content_digest,
        tools: binding.tools,
        timeout_ms: binding.timeout_ms,
        max_response_bytes: binding.max_response_bytes,
        environment,
      };
      this.starting.add(descriptor.resource_id);
      try {
        return await runCommandAsync(
          this.deps,
          "startMcpTransport",
          async () => {
            const pending = host.start(config);
            let connection: McpTransportConnection;
            try {
              connection = await withTimeout(pending, this.timeoutMs);
            } catch (error) {
              const appError = toAppError(error);
              if (appError.code === "deadline_exceeded") {
                // 结果未知：保留占位到迟到结果收尾，迟到连接只做补偿停止。
                this.trackLateStart(binding, pending);
              }
              this.records.set(descriptor.resource_id, {
                binding,
                state: "failed",
                failed_code: appError.code,
                connection: undefined,
              });
              this.deps.logger.error("resource.transport_failed", {
                resource_id: binding.resource_id,
                code: appError.code,
              });
              throw appError;
            }
            const record: TransportRecord = {
              binding,
              state: "running",
              started_at: this.deps.clock.now(),
              connection,
            };
            this.records.set(binding.resource_id, record);
            this.deps.logger.info("resource.transport_started", {
              resource_id: binding.resource_id,
            });
            return this.statusOf(record);
          },
        );
      } finally {
        this.starting.delete(descriptor.resource_id);
      }
    });
  }

  /**
   * 显式停止传输。未运行或版本不一致返回 skipped，不视为错误。
   *
   * 停止失败保留 `failed` 记录与连接，调用方可再次显式 stop；服务本身不重试。
   */
  async stop(
    actor: unknown,
    input: unknown,
  ): Promise<McpTransportStopResult> {
    requireActor(actor);
    const parsed = parseInput(mcpTransportRefInputSchema, input);
    return this.exclusive(parsed.resource_id, async () => {
      const pending = this.pendingStarts.get(parsed.resource_id);
      if (pending !== undefined) {
        // 启动已超时但底层仍未收尾：等待迟到结果与补偿停止有明确归属，
        // 不在后台调用状态不明时伪报停止完成。
        try {
          await withTimeout(pending.settled, this.timeoutMs);
        } catch {
          throw new AppError(
            "shutdown_degraded",
            "传输启动仍在收尾，请稍后重试停止",
          );
        }
      }
      // 排队期间记录可能已被前一个 stop 删除或被新的 start 替换，必须重读。
      const record = this.records.get(parsed.resource_id);
      if (record === undefined) {
        return Object.freeze({
          outcome: "skipped",
          reason: "not_running",
          resource_id: parsed.resource_id,
          version: parsed.version,
        });
      }
      if (record.binding.version !== parsed.version) {
        return Object.freeze({
          outcome: "skipped",
          reason: "version_mismatch",
          resource_id: parsed.resource_id,
          version: parsed.version,
        });
      }
      // AUDIT-12：从停止任务开始拒绝新调用；在途调用取消并等待真正结算。
      this.stopping.add(record.binding.resource_id);
      try {
        return await runCommandAsync(this.deps, "stopMcpTransport", async () => {
          const pending = this.inflight.abortAll(record.binding.resource_id);
          if (record.connection !== undefined) {
            // AUDIT-33：底层停止任务在未结算前只发一次，重复 stop 复用它，
            // 不叠加同连接的清理任务；结算后清除，让后续显式 stop 重新发起
            // （上一次整体失败可能只是等待在途调用超时，连接仍需再确认）。
            if (record.stop_task === undefined) {
              const task = (async (): Promise<void> => {
                await record.connection!.stop();
              })();
              record.stop_task = task;
              void task.then(
                () => {
                  if (record.stop_task === task) {
                    record.stop_task = undefined;
                  }
                },
                () => {
                  if (record.stop_task === task) {
                    record.stop_task = undefined;
                  }
                },
              );
            }
            try {
              await withTimeout(record.stop_task, this.timeoutMs);
            } catch {
              record.state = "failed";
              record.failed_code = "shutdown_degraded";
              this.deps.logger.error("resource.transport_failed", {
                resource_id: record.binding.resource_id,
                code: "shutdown_degraded",
              });
              throw new AppError(
                "shutdown_degraded",
                "传输停止仍未确认，请稍后重试",
              );
            }
          }
          if (pending.length > 0) {
            try {
              // 取消只是请求：底层调用真正结算前不能删除记录、不能伪报停止。
              await withTimeout(Promise.all(pending), this.timeoutMs);
            } catch {
              record.state = "failed";
              record.failed_code = "shutdown_degraded";
              this.deps.logger.error("resource.transport_failed", {
                resource_id: record.binding.resource_id,
                code: "shutdown_degraded",
              });
              throw new AppError(
                "shutdown_degraded",
                "传输仍有未收尾的在途调用",
              );
            }
          }
          // 只删除本次停止持有的那一条记录；记录已被替换时保持新连接。
          if (this.records.get(record.binding.resource_id) === record) {
            this.records.delete(record.binding.resource_id);
          }
          this.deps.logger.info("resource.transport_stopped", {
            resource_id: record.binding.resource_id,
          });
          return Object.freeze({
            outcome: "stopped",
            resource_id: record.binding.resource_id,
            version: record.binding.version,
          });
        });
      } finally {
        this.stopping.delete(record.binding.resource_id);
      }
    });
  }

  /**
   * 经已启动传输调用一个只读工具。
   *
   * 只有 `running` 且未漂移的连接才接受调用；工具必须命中目录白名单，参数
   * 与响应都受大小上限约束。超时只表示结果未知：本方法不重试、不切换资源，
   * 也不因一次调用失败自动停止连接。未启动、版本不符、启用漂移或已停止均
   * 在调用连接之前失败关闭。
   */
  async callTool(
    actor: unknown,
    input: unknown,
    signal?: AbortSignal,
  ): Promise<McpTransportCallResult> {
    const parsed = parseInput(mcpTransportCallInputSchema, input);
    const { descriptor, record, connection } =
      this.requireRunningTransport(actor, parsed);
    if (!record.binding.tools.includes(parsed.tool)) {
      throw new AppError("scope_denied", "工具不在目录白名单内");
    }
    const argumentsJson = JSON.stringify(parsed.arguments);
    if (
      Buffer.byteLength(argumentsJson, "utf8") >
      MCP_TRANSPORT_MAX_REQUEST_BYTES
    ) {
      throw new AppError(
        "payload_too_large",
        "工具参数超过允许大小",
        "none",
        ["arguments"],
      );
    }
    const binding = record.binding;
    signal?.throwIfAborted();
    const call = this.inflight.begin(descriptor.resource_id);
    if (call === undefined) {
      throw new AppError(
        "precondition_failed",
        "该传输在途调用已达上限，请等待结算或停止传输",
      );
    }
    return runCommandAsync(this.deps, "callMcpTransportTool", async () => {
      let underlying: Promise<{ readonly content: string }>;
      try {
        underlying = connection.call(
          {
            tool: parsed.tool,
            arguments: parsed.arguments as McpToolArguments,
          },
          signal === undefined ? call.signal : AbortSignal.any([call.signal, signal]),
        );
      } catch (error) {
        call.finish();
        throw error;
      }
      // 上层是否等待都不影响底层归属：调用真正结算才释放名额。
      void underlying.then(call.finish, call.finish);
      let response: { readonly content: string };
      try {
        response = await withTimeout(underlying, binding.timeout_ms);
      } catch (error) {
        const appError = toAppError(error);
        if (appError.code === "deadline_exceeded") {
          // 超时只请求取消；宿主忽略取消时名额仍保留，不自动重发。
          call.abort();
        }
        throw appError;
      }
      if (typeof response.content !== "string") {
        throw new AppError("connector_response_invalid");
      }
      const byteLength = Buffer.byteLength(response.content, "utf8");
      if (byteLength > binding.max_response_bytes) {
        throw new AppError("connector_response_invalid");
      }
      return Object.freeze({
        resource_id: binding.resource_id,
        version: binding.version,
        tool: parsed.tool,
        content: response.content,
        byte_length: byteLength,
      });
    });
  }

  /**
   * 读取一个运行连接的 `tools/list` 元数据。
   *
   * 结果仍按目录白名单过滤并受响应字节上限约束；该方法不调用工具，只让
   * 模型了解已经准入的工具说明和输入 schema。
   */
  async listTools(
    actor: unknown,
    input: unknown,
    signal?: AbortSignal,
  ): Promise<readonly McpTransportTool[]> {
    const parsed = parseInput(mcpTransportRefInputSchema, input);
    const { record, connection } = this.requireRunningTransport(actor, parsed);
    const listTools = connection.listTools;
    if (listTools === undefined) {
      throw new AppError("precondition_failed", "传输未运行或没有工具目录");
    }
    signal?.throwIfAborted();
    const binding = record.binding;
    return runCommandAsync(this.deps, "listMcpTransportTools", async () => {
      const underlying = listTools(signal);
      const listed = await withTimeout(underlying, binding.timeout_ms);
      const allowed = new Set(binding.tools);
      const tools = listed.filter((tool) => allowed.has(tool.name));
      if (
        Buffer.byteLength(JSON.stringify(tools), "utf8") >
        binding.max_response_bytes
      ) {
        throw new AppError("connector_response_invalid");
      }
      return tools;
    });
  }

  private requireRunningTransport(
    actor: unknown,
    input: { readonly resource_id: string; readonly version: string },
  ): RunningTransport {
    requireActor(actor);
    const descriptor = this.catalog.findMcp(
      input.resource_id,
      input.version,
    );
    if (descriptor === undefined) {
      throw new AppError("precondition_failed", "资源未登记");
    }
    if (descriptor.lane !== this.lane) {
      throw new AppError("forbidden", "MCP 资源不属于当前 lane");
    }
    const activation = this.activations.find(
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
    const record = this.records.get(descriptor.resource_id);
    if (
      record === undefined ||
      record.binding.version !== descriptor.version ||
      record.state !== "running" ||
      record.connection === undefined
    ) {
      throw new AppError("precondition_failed", "传输未运行");
    }
    if (this.stopping.has(descriptor.resource_id)) {
      throw new AppError("precondition_failed", "传输正在停止，请稍后重试");
    }
    if (!this.statusOf(record).accepting_calls) {
      throw new AppError(
        "precondition_failed",
        "传输已随启用台账或目录漂移，请停止并重新审查",
      );
    }
    return { descriptor, record, connection: record.connection };
  }

  /** 只读状态；未启动的资源按目录声明返回 `stopped`，不创建记录。 */
  status(actor: unknown, input: unknown): McpTransportStatus {
    requireActor(actor);
    const parsed = parseInput(mcpTransportRefInputSchema, input);
    const record = this.records.get(parsed.resource_id);
    if (record !== undefined && record.binding.version === parsed.version) {
      return this.statusOf(record);
    }
    return this.stoppedStatus(parsed.resource_id, parsed.version);
  }

  async stopAll(actor: unknown): Promise<void> {
    const outcomes = await Promise.allSettled(this.list(actor).transports.map(
      ({ resource_id, version }) => this.stop(actor, { resource_id, version }),
    ));
    if (outcomes.some((outcome) => outcome.status === "rejected")) {
      throw new AppError("shutdown_degraded");
    }
  }

  /** 列出当前进程内的传输记录；不包含未启动资源。 */
  list(actor: unknown): McpTransportList {
    requireActor(actor);
    const transports = [...this.records.values()].map((record) =>
      this.statusOf(record),
    );
    return Object.freeze({
      running: transports.filter((status) => status.state === "running")
        .length,
      max_running: MCP_TRANSPORT_MAX_RUNNING,
      transports: Object.freeze(transports),
    });
  }

  /**
   * AUDIT-10 / AUDIT-34：同一资源的 start/stop 串行执行。
   *
   * 队列有显式容量与“从入队起算”的等待期限：底层启动长期不结算时，
   * 超出容量的请求直接拒绝，排队超期的请求不再在稍后执行，避免把 N 倍
   * 完整期限当成单请求等待上限。任务失败不影响队列尾部。
   */
  private exclusive<T>(resourceId: string, task: () => Promise<T>): Promise<T> {
    const queued = this.queueSizes.get(resourceId) ?? 0;
    if (queued >= MCP_TRANSPORT_MAX_QUEUED) {
      throw new AppError("capacity_exceeded", "该资源的启停请求已排满");
    }
    this.queueSizes.set(resourceId, queued + 1);

    const previous = this.queues.get(resourceId) ?? Promise.resolve();
    let released = false;
    const release = (): void => {
      if (released) {
        return;
      }
      released = true;
      const remaining = (this.queueSizes.get(resourceId) ?? 1) - 1;
      if (remaining <= 0) {
        this.queueSizes.delete(resourceId);
      } else {
        this.queueSizes.set(resourceId, remaining);
      }
    };

    // 排队等待从入队时刻起算，而不是等轮到自己才开始计时。
    const deadline = new Promise<never>((_, reject) => {
      const timer = setTimeout(() => {
        reject(new AppError("deadline_exceeded", "启停请求排队超期"));
      }, this.queueTimeoutMs);
      timer.unref?.();
    });

    const run = Promise.race([
      previous.then(task, task),
      deadline,
    ]).then(
      (value) => {
        release();
        return value;
      },
      (error: unknown) => {
        release();
        throw error;
      },
    );
    const tail = run.then(
      () => undefined,
      () => undefined,
    );
    this.queues.set(resourceId, tail);
    void tail.then(() => {
      if (this.queues.get(resourceId) === tail) {
        this.queues.delete(resourceId);
      }
    });
    return run;
  }

  /**
   * AUDIT-11：接管超时后仍未收尾的底层启动。
   *
   * 迟到成功只做一次有界补偿停止；补偿失败保留连接句柄并把记录标记为
   * `failed/shutdown_degraded`，由用户显式 stop 继续收尾。迟到失败不创建
   * 连接。占位在迟到结果处理完后释放，期间同资源不能再次启动。
   */
  private trackLateStart(
    binding: TransportBinding,
    pending: Promise<McpTransportConnection>,
  ): Promise<void> {
    const settled = (async () => {
      let connection: McpTransportConnection;
      try {
        connection = await pending;
      } catch {
        // 迟到失败：超时记录保持不变，占用释放后允许显式重试。
        return;
      }
      try {
        await withTimeout(connection.stop(), this.timeoutMs);
      } catch {
        this.records.set(binding.resource_id, {
          binding,
          state: "failed",
          failed_code: "shutdown_degraded",
          connection,
        });
        this.deps.logger.error("resource.transport_failed", {
          resource_id: binding.resource_id,
          code: "shutdown_degraded",
        });
        return;
      }
      this.deps.logger.info("resource.transport_stopped", {
        resource_id: binding.resource_id,
      });
    })();
    const placeholder: PendingStart = { binding, settled };
    this.pendingStarts.set(binding.resource_id, placeholder);
    void settled.then(() => {
      if (this.pendingStarts.get(binding.resource_id) === placeholder) {
        this.pendingStarts.delete(binding.resource_id);
      }
    });
    return settled;
  }

  /** 未释放的失败连接仍占名额；按资源去重，避免启动/迟到收尾交接时双计。 */
  private occupiedCount(): number {
    const occupied = new Set([...this.starting, ...this.pendingStarts.keys()]);
    for (const [resourceId, record] of this.records) {
      if (record.state === "running" || record.connection !== undefined) {
        occupied.add(resourceId);
      }
    }
    return occupied.size;
  }

  private stoppedStatus(
    resource_id: string,
    version: string,
  ): McpTransportStatus {
    const descriptor = this.catalog.findMcp(resource_id, version);
    if (descriptor === undefined) {
      throw new AppError("precondition_failed", "资源未登记");
    }
    const activation = this.activations.findCurrent(
      "mcp_server",
      descriptor.resource_id,
    );
    return Object.freeze({
      resource_id: descriptor.resource_id,
      version: descriptor.version,
      state: "stopped",
      activation: activation?.state ?? "missing",
      stale: false,
      accepting_calls: false,
      in_flight_calls: 0,
      tools: Object.freeze([...descriptor.tools]),
      env_keys: Object.freeze([...descriptor.env_keys]),
      limits: limitsOf(descriptor.timeout_ms, descriptor.max_response_bytes),
    });
  }

  private statusOf(record: TransportRecord): McpTransportStatus {
    const activation = this.activations.findCurrent(
      "mcp_server",
      record.binding.resource_id,
    );
    const descriptor = this.catalog.findMcp(
      record.binding.resource_id,
      record.binding.version,
    );
    const stale =
      record.state === "running" &&
      (activation === undefined ||
        activation.state !== "active" ||
        activation.version !== record.binding.version ||
        activation.content_digest !== record.binding.content_digest ||
        descriptor === undefined ||
        descriptor.content_digest !== record.binding.content_digest);
    return Object.freeze({
      resource_id: record.binding.resource_id,
      version: record.binding.version,
      state: record.state,
      activation: activation?.state ?? "missing",
      stale,
      accepting_calls:
        record.state === "running" &&
        !stale &&
        !this.stopping.has(record.binding.resource_id),
      in_flight_calls: this.inflight.count(record.binding.resource_id),
      tools: record.binding.tools,
      env_keys: record.binding.env_keys,
      limits: limitsOf(
        record.binding.timeout_ms,
        record.binding.max_response_bytes,
      ),
      ...(record.started_at === undefined
        ? {}
        : { started_at: record.started_at }),
      ...(record.failed_code === undefined
        ? {}
        : { failed_code: record.failed_code }),
    });
  }

  /**
   * 环境键必须与目录声明完全一致，值只来自本次显式输入。
   *
   * 目录校验已排除秘密类键名；这里只复核集合、单值与总字节上限。
   */
  private validateEnvironment(
    env_keys: readonly string[],
    provided: Readonly<Record<string, string>> | undefined,
  ): Readonly<Record<string, string>> {
    const values = provided ?? {};
    const actual = Object.keys(values).sort();
    const expected = [...env_keys].sort();
    if (
      actual.length !== expected.length ||
      actual.some((key, index) => key !== expected[index])
    ) {
      throw new AppError(
        "invalid_request",
        "环境变量键必须与目录声明完全一致",
        "none",
        ["environment"],
      );
    }
    let totalBytes = 0;
    for (const key of expected) {
      totalBytes += Buffer.byteLength(key, "utf8");
      totalBytes += Buffer.byteLength(values[key] ?? "", "utf8");
    }
    if (totalBytes > MCP_TRANSPORT_ENV_MAX_TOTAL_BYTES) {
      throw new AppError(
        "payload_too_large",
        "环境变量总大小超过允许值",
        "none",
        ["environment"],
      );
    }
    return Object.freeze(
      Object.fromEntries(expected.map((key) => [key, values[key] ?? ""])),
    );
  }
}

function limitsOf(
  timeout_ms: number,
  max_response_bytes: number,
): McpTransportLimits {
  return Object.freeze({
    timeout_ms,
    max_response_bytes,
    max_connections: MCP_TRANSPORT_MAX_CONNECTIONS_PER_RESOURCE,
    max_inflight_calls: MCP_TRANSPORT_MAX_INFLIGHT_CALLS,
  });
}

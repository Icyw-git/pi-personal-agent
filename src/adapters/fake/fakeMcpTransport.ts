/**
 * 合成 MCP 传输主机（NEXT-09 切片 1/2，L0）。
 *
 * 只在内存中记录启动参数、工具调用与停止次数；不创建子进程、不连接网络、
 * 不读取环境变量。用于验证生命周期状态机、调用门与出口准备，不代表真实
 * MCP 可用。
 */

import { AppError, type ErrorCode } from "../../contracts/errors.js";
import type {
  McpTransportCallRequest,
  McpTransportCallResponse,
  McpTransportConnection,
  McpTransportHost,
  McpTransportStartConfig,
} from "../../ports/mcpTransport.js";

export type FakeMcpTransportStartStep =
  | { readonly kind: "started" }
  | { readonly kind: "failed"; readonly code: ErrorCode }
  | { readonly kind: "hang" };

export type FakeMcpTransportStopStep =
  | { readonly kind: "stopped" }
  | { readonly kind: "failed"; readonly code: ErrorCode }
  | { readonly kind: "hang" };

/**
 * `hang` 在收到 AbortSignal 后结算；`stuck` 忽略取消、永不结算，用于验证
 * 停止流程不伪报释放。`invalid` 返回非字符串内容，验证响应形状失败关闭。
 */
export type FakeMcpTransportCallStep =
  | { readonly kind: "content"; readonly content: string }
  | { readonly kind: "failed"; readonly code: ErrorCode }
  | { readonly kind: "hang" }
  | { readonly kind: "stuck" }
  | { readonly kind: "invalid" };

function never<T>(): Promise<T> {
  return new Promise<T>(() => {});
}

export class FakeMcpTransportHost implements McpTransportHost {
  readonly configs: McpTransportStartConfig[] = [];
  readonly calls: McpTransportCallRequest[] = [];
  /** AUDIT-12：每次调用收到的取消信号，便于断言取消确实发出。 */
  readonly callSignals: AbortSignal[] = [];
  stopCount = 0;

  private readonly stuckRejects: Array<(reason?: unknown) => void> = [];
  private readonly startSteps: FakeMcpTransportStartStep[];
  private readonly stopSteps: FakeMcpTransportStopStep[];
  private readonly callSteps: FakeMcpTransportCallStep[];

  constructor(
    options: {
      readonly startSteps?: readonly FakeMcpTransportStartStep[] | undefined;
      readonly stopSteps?: readonly FakeMcpTransportStopStep[] | undefined;
      readonly callSteps?: readonly FakeMcpTransportCallStep[] | undefined;
    } = {},
  ) {
    this.startSteps = [...(options.startSteps ?? [])];
    this.stopSteps = [...(options.stopSteps ?? [])];
    this.callSteps = [...(options.callSteps ?? [])];
  }

  async start(config: McpTransportStartConfig): Promise<McpTransportConnection> {
    this.configs.push(config);
    const step = this.startSteps.shift() ?? { kind: "started" };
    if (step.kind === "failed") {
      throw new AppError(step.code);
    }
    if (step.kind === "hang") {
      return never<McpTransportConnection>();
    }
    return Object.freeze({
      call: async (
        request: McpTransportCallRequest,
        signal?: AbortSignal,
      ): Promise<McpTransportCallResponse> => {
        this.calls.push(request);
        if (signal !== undefined) {
          this.callSignals.push(signal);
        }
        const step = this.callSteps.shift() ?? {
          kind: "content",
          content: "synthetic-tool-result",
        };
        if (step.kind === "failed") {
          throw new AppError(step.code);
        }
        if (step.kind === "hang") {
          return await new Promise<McpTransportCallResponse>(
            (_resolve, reject) => {
              const abort = () => reject(new AppError("deadline_exceeded"));
              if (signal?.aborted === true) {
                abort();
                return;
              }
              signal?.addEventListener("abort", abort, { once: true });
            },
          );
        }
        if (step.kind === "stuck") {
          return await new Promise<McpTransportCallResponse>(
            (_resolve, reject) => {
              this.stuckRejects.push(reject);
            },
          );
        }
        if (step.kind === "invalid") {
          return { content: 42 } as unknown as McpTransportCallResponse;
        }
        return { content: step.content };
      },
      stop: async (): Promise<void> => {
        this.stopCount += 1;
        const stopStep = this.stopSteps.shift() ?? { kind: "stopped" };
        if (stopStep.kind === "failed") {
          throw new AppError(stopStep.code);
        }
        if (stopStep.kind === "hang") {
          return never<void>();
        }
      },
    });
  }

  /**
   * 放行忽略取消的 `stuck` 调用；用于验证迟到结算后的显式停止恢复。
   * 默认以 `deadline_exceeded` 结算，不返回任何工具内容。
   */
  releaseStuck(): void {
    const pending = this.stuckRejects.splice(0);
    for (const reject of pending) {
      reject(new AppError("deadline_exceeded"));
    }
  }
}

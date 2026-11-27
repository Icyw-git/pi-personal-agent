/**
 * NEXT-09 切片 1/2：public MCP 传输宿主端口。
 *
 * 宿主按资源键注入一个类型化主机；命令、origin 与真实网络/进程由主机闭包
 * 持有，application 层只传激活绑定、工具白名单、上限与逐键环境。缺省不
 * 注入表示该资源没有传输实现，开始调用会失败关闭。连接只暴露显式停止与
 * 单次工具调用，不暴露通用目录、JS/shell 或环境读取。
 */

import type {
  McpRuntimeDescriptor,
  McpToolArguments,
} from "../contracts/resources.js";

/** 传输启动参数：不含命令、origin、秘密或宿主环境快照。 */
export interface McpTransportStartConfig {
  readonly resource_id: string;
  readonly version: string;
  readonly content_digest: string;
  readonly tools: readonly string[];
  readonly timeout_ms: number;
  readonly max_response_bytes: number;
  /** 只含目录声明且校验过的键；不继承宿主环境。 */
  readonly environment: Readonly<Record<string, string>>;
}

/** 已校验工具白名单与参数大小后交给连接的调用请求。 */
export interface McpTransportCallRequest {
  readonly tool: string;
  readonly arguments: McpToolArguments;
}

export interface McpTransportCallResponse {
  readonly content: string;
}

/** MCP `tools/list` 的最小模型可用投影；只含输入契约，不含服务器私有元数据。 */
export interface McpTransportTool {
  readonly name: string;
  readonly title?: string | undefined;
  readonly description?: string | undefined;
  /** 已规范化为带 `properties` 的对象 schema。 */
  readonly input_schema: Record<string, unknown>;
}

/**
 * 一个正在运行的传输；只暴露工具目录、单次只读调用与停止。
 *
 * AUDIT-12 取消约定：`signal` 中止表示上层请求取消，不表示调用已经结束。
 * 宿主必须尽快终止底层任务，并让返回的 Promise 结算（成功或失败）；
 * 结算前 application 继续把该调用计为在途，`stop` 也不会提前声明释放完成。
 * `stop` 必须覆盖或收尾尚未结算的调用，不能调用未终止就抛成功。
 */
export interface McpTransportConnection {
  /**
   * 列出当前连接实际提供的工具元数据。宿主必须再次按启动时白名单过滤，
   * 让模型能够理解参数，但不能借此扩大可调用范围。
   */
  listTools?(
    signal?: AbortSignal,
  ): Promise<readonly McpTransportTool[]>;
  call(
    request: McpTransportCallRequest,
    signal?: AbortSignal,
  ): Promise<McpTransportCallResponse>;
  stop(): Promise<void>;
}

export interface McpTransportHost {
  start(config: McpTransportStartConfig): Promise<McpTransportConnection>;
}

/** 键由 `mcpTransportKey` 生成；缺省表示未装配。 */
export type McpTransportHosts = Readonly<Record<string, McpTransportHost>>;

export function mcpTransportKey(
  descriptor: Pick<McpRuntimeDescriptor, "resource_id" | "version">,
): string {
  return `mcp_server:${descriptor.resource_id}@${descriptor.version}`;
}

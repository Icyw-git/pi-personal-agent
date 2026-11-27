/**
 * E1-f-2：资源运行时窄端口。
 *
 * 端口只接受已登记 public 资源的显式工具调用或合成文本；不暴露通用
 * `execute(name, payload)`，也不把命令、origin 或秘密交给 application 层。
 * 本批没有真实 stdio/HTTPS 适配器，宿主缺省不注入端口。
 */

import type {
  McpToolArguments,
  ResourceActivationRecord,
  ResourceKind,
} from "../contracts/resources.js";

export interface PublicMcpToolRequest {
  readonly resource_id: string;
  readonly version: string;
  readonly tool: string;
  readonly arguments: McpToolArguments;
}

export interface PublicMcpToolResponse {
  /** 只读结果文本；由 application 层复核大小后返回给本地调用方。 */
  readonly content: string;
}

/**
 * 一个端口实例只能服务一个已登记的 public MCP 资源。
 *
 * AUDIT-12：`signal` 中止只表示请求取消；宿主须终止底层任务并让 Promise
 * 结算。结算前该调用仍占用在途名额，上层不重发、不换资源。
 */
export interface PublicMcpReadOnlyClient {
  call(
    request: PublicMcpToolRequest,
    signal?: AbortSignal,
  ): Promise<PublicMcpToolResponse>;
}

export interface SkillTextFile {
  readonly path: string;
  readonly text: string;
}

/** 合成知识源：只提供文本，不读取目录、不执行 Skill 步骤。 */
export interface SkillContentSource {
  read(): Promise<readonly SkillTextFile[]>;
}

export interface ResourceRuntimePorts {
  /** 键由 `resourcePortKey` 生成；缺省表示该资源没有装配运行时。 */
  readonly mcp?: Readonly<Record<string, PublicMcpReadOnlyClient>> | undefined;
  readonly skills?: Readonly<Record<string, SkillContentSource>> | undefined;
}

export function resourcePortKey(
  kind: ResourceKind,
  resource_id: string,
  version: string,
): string {
  return `${kind}:${resource_id}@${version}`;
}

/**
 * E1-f-5：运行时只查询激活状态，不写台账。
 *
 * 返回值必须与目录登记的 content_digest 一致才视为启用；查不到表示未启用。
 */
export interface ResourceActivationLookup {
  find(
    kind: ResourceKind,
    resource_id: string,
    version: string,
  ): ResourceActivationRecord | undefined;
  /** 同一资源当前登记记录；用于识别启用版本已偏离运行绑定。 */
  findCurrent(
    kind: ResourceKind,
    resource_id: string,
  ): ResourceActivationRecord | undefined;
}

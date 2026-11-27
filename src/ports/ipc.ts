/**
 * 本机 IPC 端口。
 *
 * 传输负责字节、期限、通道方向与 peer 身份；应用网关只接收已认证的
 * principal。R5-b 会用 OS 身份（命名管道/等效认证管道）实现同一接口，
 * 但 loopback TCP 本身不构成认证。
 */

import type { ControlPlaneActor } from "../contracts/common.js";
import type {
  IpcChannel,
  IpcLimits,
  IpcRequestEnvelope,
  IpcResponseEnvelope,
  IpcSurface,
  PrivateSemanticAbortResult,
  PrivateSemanticSafeStatus,
} from "../contracts/ipc.js";
import type { SafeLogger } from "./logger.js";

export interface IpcPeerHandle {
  readonly peer_id: string;
  readonly surface: IpcSurface;
}

/**
 * 认证后的调用者。
 *
 * control 通道带入由宿主构造的 ControlPlaneActor；private runner 通道
 * 只记录已认证的 broker peer，不凭空生成业务 actor。
 */
export type IpcPrincipal =
  | {
      readonly peer_id: string;
      readonly surface: "control_plane";
      readonly actor: ControlPlaneActor;
    }
  | {
      readonly peer_id: string;
      readonly surface: "private_broker";
    };

export interface IpcAuthenticationRequest {
  readonly channel: IpcChannel;
  readonly peer: IpcPeerHandle;
}

/** 传输边界调用；拒绝时抛出 unauthenticated/forbidden。 */
export interface IpcPeerAuthenticator {
  authenticate(request: IpcAuthenticationRequest): IpcPrincipal;
}

export interface IpcClient {
  readonly channel: IpcChannel;
  readonly peer_id: string;
  isOpen(): boolean;
  call(request: IpcRequestEnvelope): Promise<IpcResponseEnvelope>;
}

/** 服务端业务处理；principal 只能由传输层认证后构造。 */
export type IpcHandler = (
  principal: IpcPrincipal,
  request: IpcRequestEnvelope,
) => Promise<unknown> | unknown;

/**
 * 单通道服务端传输。
 *
 * `start()`/`stop()` 管理监听生命周期，`connect()` 供同进程装配使用；
 * 跨进程客户端由各传输适配器单独导出。OS 身份边界属于具体适配器，
 * 不属于本接口。
 */
export interface IpcHub {
  readonly channel: IpcChannel;
  isOpen(): boolean;
  start(): Promise<void>;
  stop(): Promise<void>;
  connect(peer: IpcPeerHandle): IpcClient;
}

/** 组合根构造 hub 所需的全部输入；传输适配器只增加路径/权限等传输参数。 */
export interface IpcHubSpec {
  readonly channel: IpcChannel;
  readonly authenticate: IpcPeerAuthenticator;
  readonly handler: IpcHandler;
  readonly now: () => string;
  readonly limits?: Partial<IpcLimits> | undefined;
  readonly logger?: SafeLogger | undefined;
}

export type IpcHubFactory = (spec: IpcHubSpec) => IpcHub;

/** private runner 语义后端的窄接口；R5-a 只要求安全状态与中止。 */
export interface PrivateSemanticBackend {
  getSafeStatus(
    requestId: string,
  ): PrivateSemanticSafeStatus | Promise<PrivateSemanticSafeStatus>;
  abort(requestId: string): Promise<PrivateSemanticAbortResult>;
}

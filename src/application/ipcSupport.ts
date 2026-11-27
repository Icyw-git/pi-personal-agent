/**
 * 宿主侧的 IPC 身份构造。
 *
 * 与 pairedDeviceActor 一样：actor 只能在传输层完成身份判断后构造，
 * 业务载荷不能提供 actor。R5-a 的 peer 身份由同进程组合根声明；
 * R5-b 替换为 OS 命名管道/等效认证通道的 peer 身份后再复用这里。
 */

import { AppError } from "../contracts/errors.js";
import { IPC_CHANNEL_POLICIES } from "../contracts/ipc.js";
import type {
  IpcAuthenticationRequest,
  IpcPeerAuthenticator,
  IpcPrincipal,
} from "../ports/ipc.js";

function requirePeer(
  request: IpcAuthenticationRequest,
  expectedChannel: "control_broker" | "broker_private_runner",
): void {
  const policy = IPC_CHANNEL_POLICIES[request.channel];
  if (
    request.channel !== expectedChannel ||
    policy.server_surface === request.peer.surface
  ) {
    throw new AppError("unauthenticated", "IPC 通道与 peer 身份不匹配");
  }
}

export const authenticateControlBrokerPeer = (
  request: IpcAuthenticationRequest,
): IpcPrincipal => {
  requirePeer(request, "control_broker");
  if (request.peer.surface !== "control_plane") {
    throw new AppError("unauthenticated", "控制通道只接受 control plane");
  }
  return {
    peer_id: request.peer.peer_id,
    surface: "control_plane",
    actor: {
      actor_id: `control-plane:${request.peer.peer_id}`,
      surface: "control_plane",
      verified: true,
      channel: "broker_ipc",
    },
  };
};

export const authenticatePrivateBrokerPeer = (
  request: IpcAuthenticationRequest,
): IpcPrincipal => {
  requirePeer(request, "broker_private_runner");
  if (request.peer.surface !== "private_broker") {
    throw new AppError("unauthenticated", "runner 通道只接受 private broker");
  }
  return {
    peer_id: request.peer.peer_id,
    surface: "private_broker",
  };
};

export const CONTROL_BROKER_AUTHENTICATOR: IpcPeerAuthenticator = {
  authenticate: authenticateControlBrokerPeer,
};

export const PRIVATE_RUNNER_AUTHENTICATOR: IpcPeerAuthenticator = {
  authenticate: authenticatePrivateBrokerPeer,
};

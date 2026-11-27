/**
 * R5-a 四个部署单元的同进程组合根。
 *
 * 这里只装配进程内的 store、fake 连接器和内存 IPC；它证明模块契约、
 * 健康与有界关闭，不证明 OS 用户、ACL、命名管道或网络隔离。
 * R5-b 将替换传输层身份来源并增加真实外部副作用验收。
 */

import { DEFAULT_IPC_LIMITS, type IpcLimits } from "../contracts/ipc.js";
import type { DeepLinkState } from "../contracts/feishu.js";
import {
  type ComponentHealth,
  type ComponentName,
  type ComponentState,
  type DeploymentUnit,
  type DeploymentUnitName,
  type ShutdownOutcome,
  type UnitHealth,
  type UnitState,
} from "../contracts/health.js";
import { withTimeout } from "../application/support.js";
import type { ApplicationDeps } from "../application/support.js";
import { isAppError } from "../contracts/errors.js";
import type { ActionCenterServices } from "../application/services.js";
import { BrokerIpcGateway } from "../application/brokerIpcGateway.js";
import { ControlBrokerClient } from "../application/controlBrokerClient.js";
import { ControlCommandService } from "../application/controlCommandService.js";
import { PrivateRunnerGateway } from "../application/privateRunnerGateway.js";
import {
  CONTROL_BROKER_AUTHENTICATOR,
  PRIVATE_RUNNER_AUTHENTICATOR,
} from "../application/ipcSupport.js";
import { InMemoryIpcHub } from "../adapters/ipc/inMemoryIpc.js";
import type { Clock } from "../ports/clock.js";
import type {
  IpcClient,
  IpcHub,
  IpcHubFactory,
  PrivateSemanticBackend,
} from "../ports/ipc.js";
import type { SafeLogger } from "../ports/logger.js";

/** 默认仍走同进程内存传输；R5-b 由进程入口注入 Unix socket 工厂。 */
const inMemoryHubFactory: IpcHubFactory = (spec) => new InMemoryIpcHub(spec);

const DEFAULT_SHUTDOWN_TIMEOUT_MS = 5_000;

interface ShutdownStep {
  readonly name: string;
  run(): Promise<void>;
}

/**
 * 有界关闭：每一步独立限时，超时/失败只记录步骤名并标记 degraded，
 * 不强杀、不自动重放，也不把未关闭资源当作已关闭。
 */
async function runBoundedShutdown(
  steps: readonly ShutdownStep[],
  timeoutMs: number,
): Promise<ShutdownOutcome> {
  const timedOut: string[] = [];
  const failed: string[] = [];
  for (const step of steps) {
    try {
      await withTimeout(step.run(), timeoutMs);
    } catch (error) {
      if (isAppError(error) && error.code === "deadline_exceeded") {
        timedOut.push(step.name);
      } else {
        failed.push(step.name);
      }
    }
  }
  return {
    clean: timedOut.length === 0 && failed.length === 0,
    timed_out: timedOut,
    failed,
  };
}

function component(
  name: ComponentName,
  state: ComponentState,
): ComponentHealth {
  return { name, state };
}

abstract class BaseUnit implements DeploymentUnit {
  private started = false;
  private degraded = false;

  protected constructor(
    readonly name: DeploymentUnitName,
    private readonly clock: Clock,
    private readonly shutdownTimeoutMs: number,
  ) {}

  protected isStarted(): boolean {
    return this.started;
  }

  /** 单元启动后是否具备承担其职责的必要依赖。 */
  protected abstract isReady(): boolean;
  protected abstract components(): readonly ComponentHealth[];
  protected abstract shutdownSteps(): readonly ShutdownStep[];

  start(): Promise<void> {
    this.started = true;
    this.degraded = false;
    return Promise.resolve();
  }

  health(): UnitHealth {
    const state: UnitState = this.degraded
      ? "degraded"
      : !this.started
        ? "stopped"
        : this.isReady()
          ? "ready"
          : "degraded";
    return {
      unit: this.name,
      state,
      accepting: this.started && !this.degraded,
      components: [
        component("accepting", this.started && !this.degraded ? "ok" : "idle"),
        ...this.components(),
      ],
      checked_at: this.clock.now(),
    };
  }

  async shutdown(): Promise<ShutdownOutcome> {
    if (!this.started) {
      return { clean: true, timed_out: [], failed: [] };
    }
    const outcome = await runBoundedShutdown(
      this.shutdownSteps(),
      this.shutdownTimeoutMs,
    );
    this.started = false;
    this.degraded = !outcome.clean;
    return outcome;
  }
}

export interface ControlPlaneUnitOptions {
  readonly clock: Clock;
  readonly broker: ControlBrokerClient;
  readonly shutdownTimeoutMs?: number | undefined;
}

export function createControlPlaneUnit(
  options: ControlPlaneUnitOptions,
): DeploymentUnit {
  return new (class extends BaseUnit {
    constructor() {
      super(
        "control_plane",
        options.clock,
        options.shutdownTimeoutMs ?? DEFAULT_SHUTDOWN_TIMEOUT_MS,
      );
    }

    protected isReady(): boolean {
      return options.broker.isOpen();
    }

    protected components(): readonly ComponentHealth[] {
      return [
        component("ipc", options.broker.isOpen() ? "ok" : "unavailable"),
        component("feishu", "unavailable"),
        component("delivery", "idle"),
      ];
    }

    protected shutdownSteps(): readonly ShutdownStep[] {
      return [];
    }
  })();
}

export interface PrivateBrokerUnitOptions {
  readonly deps: ApplicationDeps;
  readonly actionCenter: ActionCenterServices;
  readonly workbenchReachability?: (() => DeepLinkState) | undefined;
  readonly ipcLimits?: Partial<IpcLimits> | undefined;
  /** 默认内存传输；R5-b 进程入口注入 Unix socket 工厂。 */
  readonly hubFactory?: IpcHubFactory | undefined;
  readonly shutdownTimeoutMs?: number | undefined;
}

export interface PrivateBrokerUnit {
  readonly unit: DeploymentUnit;
  readonly gateway: BrokerIpcGateway;
  readonly hub: IpcHub;
  connectControl(peerId: string): ControlBrokerClient;
}

export function createPrivateBrokerUnit(
  options: PrivateBrokerUnitOptions,
): PrivateBrokerUnit {
  const controlCommands = new ControlCommandService(options.deps);
  const gateway = new BrokerIpcGateway({
    deps: options.deps,
    actions: options.actionCenter.actions,
    notifications: options.actionCenter.notifications,
    controlCommands,
    ...(options.workbenchReachability === undefined
      ? {}
      : { workbenchReachability: options.workbenchReachability }),
  });
  const hub = (options.hubFactory ?? inMemoryHubFactory)({
    channel: "control_broker",
    authenticate: CONTROL_BROKER_AUTHENTICATOR,
    handler: (principal, request) => gateway.handle(principal, request),
    now: () => options.deps.clock.now(),
    limits: options.ipcLimits ?? DEFAULT_IPC_LIMITS,
    logger: options.deps.logger,
  });

  const unit = new (class extends BaseUnit {
    constructor() {
      super(
        "private_broker",
        options.deps.clock,
        options.shutdownTimeoutMs ?? DEFAULT_SHUTDOWN_TIMEOUT_MS,
      );
    }

    override async start(): Promise<void> {
      await hub.start();
      await super.start();
    }

    protected isReady(): boolean {
      return hub.isOpen();
    }

    protected components(): readonly ComponentHealth[] {
      return [
        component("ipc", hub.isOpen() ? "ok" : "unavailable"),
        component("storage", this.isStarted() ? "ok" : "idle"),
        component("delivery", "ok"),
        component("connector", "idle"),
      ];
    }

    protected shutdownSteps(): readonly ShutdownStep[] {
      return [{ name: "ipc", run: () => hub.stop() }];
    }
  })();

  return {
    unit,
    gateway,
    hub,
    connectControl(peerId: string): ControlBrokerClient {
      const transport = hub.connect({
        peer_id: peerId,
        surface: "control_plane",
      });
      return new ControlBrokerClient(transport, options.deps.clock);
    },
  };
}

export interface PublicRunnerUnitOptions {
  readonly clock: Clock;
  /** R5-a 只需要知道是否注入了会话工厂；不在这里打开 Pi 会话。 */
  readonly sessionsConfigured: boolean;
  /** 本地/公开模型是否已独立验收；R5-a 默认没有。 */
  readonly modelVerified?: boolean | undefined;
  readonly shutdownTimeoutMs?: number | undefined;
}

export function createPublicRunnerUnit(
  options: PublicRunnerUnitOptions,
): DeploymentUnit {
  return new (class extends BaseUnit {
    constructor() {
      super(
        "public_pi_runner",
        options.clock,
        options.shutdownTimeoutMs ?? DEFAULT_SHUTDOWN_TIMEOUT_MS,
      );
    }

    protected isReady(): boolean {
      return options.sessionsConfigured && options.modelVerified === true;
    }

    protected components(): readonly ComponentHealth[] {
      return [
        component("runner", options.sessionsConfigured ? "idle" : "unavailable"),
        component("model", options.modelVerified === true ? "ok" : "unavailable"),
      ];
    }

    protected shutdownSteps(): readonly ShutdownStep[] {
      return [];
    }
  })();
}

export interface PrivateRunnerUnitOptions {
  readonly clock: Clock;
  readonly backend: PrivateSemanticBackend;
  readonly logger?: SafeLogger | undefined;
  readonly ipcLimits?: Partial<IpcLimits> | undefined;
  readonly hubFactory?: IpcHubFactory | undefined;
  readonly shutdownTimeoutMs?: number | undefined;
}

export interface PrivateRunnerUnit {
  readonly unit: DeploymentUnit;
  readonly gateway: PrivateRunnerGateway;
  readonly hub: IpcHub;
  connectBroker(peerId: string): IpcClient;
}

export function createPrivateRunnerUnit(
  options: PrivateRunnerUnitOptions,
): PrivateRunnerUnit {
  const gateway = new PrivateRunnerGateway(options.backend);
  const hub = (options.hubFactory ?? inMemoryHubFactory)({
    channel: "broker_private_runner",
    authenticate: PRIVATE_RUNNER_AUTHENTICATOR,
    handler: (principal, request) => gateway.handle(principal, request),
    now: () => options.clock.now(),
    limits: options.ipcLimits ?? DEFAULT_IPC_LIMITS,
    ...(options.logger === undefined ? {} : { logger: options.logger }),
  });

  const unit = new (class extends BaseUnit {
    constructor() {
      super(
        "private_pi_runner",
        options.clock,
        options.shutdownTimeoutMs ?? DEFAULT_SHUTDOWN_TIMEOUT_MS,
      );
    }

    override async start(): Promise<void> {
      await hub.start();
      await super.start();
    }

    protected isReady(): boolean {
      return hub.isOpen();
    }

    protected components(): readonly ComponentHealth[] {
      return [
        component("ipc", hub.isOpen() ? "ok" : "unavailable"),
        component("runner", hub.isOpen() ? "idle" : "unavailable"),
        component("model", "unknown"),
      ];
    }

    protected shutdownSteps(): readonly ShutdownStep[] {
      return [{ name: "ipc", run: () => hub.stop() }];
    }
  })();

  return {
    unit,
    gateway,
    hub,
    connectBroker(peerId: string): IpcClient {
      return hub.connect({ peer_id: peerId, surface: "private_broker" });
    },
  };
}

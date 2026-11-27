/**
 * 类型化行动处理器契约（E1-d-23）。
 *
 * 处理器只描述动作自身：稳定 `action_kind`、受控能力名、
 * canonicalization 版本，以及四个分离步骤——锁外解析（codec）、
 * 锁外只读准备（记录存在性与能力门）、锁内执行、只读核对。
 *
 * host 负责账户锁、批准消费与持久意图；处理器不得自建账户锁、
 * 不得重试或换通道。接口不构成授权：能力门、批准绑定、载荷摘要
 * 与账户检查仍由实现逐项执行，并在锁内重跑。
 */

export interface ActionHandlerMetadata {
  /** 与台账/维护投影一致的稳定动作名，例如 `social.react`。 */
  readonly action_kind: string;
  /** 受控连接器 manifest 中的能力名。 */
  readonly capability: string;
  /**
   * 载荷规范化版本；漂移必须拒绝，不能重算后放行。
   * 动作尚无版本化规范化口径时留空，不得填占位值冒充。
   */
  readonly canonicalization_version?: string;
}

/** 在应用层等待期限之外跟踪连接器写 Promise，直到底层结算。 */
export type TrackConnectorWrite = <T>(pending: Promise<T>) => Promise<T>;

export interface ActionHandler<TCommand, TResult>
  extends ActionHandlerMetadata {
  /** 锁外解析与标识规范化；失败时不进入账户锁。 */
  parse(actor: unknown, input: unknown): TCommand;
  /** 锁外只读准备：确认记录存在并过能力门，返回账户锁键。不得代替锁内复核。 */
  prepare(command: TCommand): Promise<string>;
  /** 锁内重跑检查和持久意图，至多写一次。给应用层加超时前先登记原始写 Promise。 */
  execute?(command: TCommand, trackWrite: TrackConnectorWrite): Promise<TResult>;
  /** 只读核对；未知结果只能走这里，不允许重发或换通道。 */
  query?(command: TCommand): Promise<TResult>;
}

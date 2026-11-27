/**
 * host 侧派发宿主（E1-d-23）。
 *
 * 只负责把处理器的“锁外准备”和“锁内执行/核对”串起来：锁键由处理器
 * 从计划快照派生，但只用于串行化，不构成授权；处理器仍须在锁内重跑
 * 全部检查。宿主不重试、不换通道；核对同样按账户串行且只读。
 *
 * 应用层超时后，连接器的原始写 Promise 仍可能在途。占位随该 Promise
 * 结算释放，共用账户锁的派发宿主也共用占位。
 */

import type { ActionHandler } from "../contracts/actionHandler.js";
import { AppError } from "../contracts/errors.js";
import type { KeyedLock } from "./keyedLock.js";

const writesByLock = new WeakMap<KeyedLock, Map<string, number>>();

export class ActionDispatchHost {
  private readonly executing = new Set<string>();
  private readonly unsettled: Map<string, number>;

  constructor(private readonly lock: KeyedLock) {
    this.unsettled = writesByLock.get(lock) ?? new Map();
    writesByLock.set(lock, this.unsettled);
  }

  /** 锁外准备 → 账户锁内执行；失败不重试、不换通道。 */
  async dispatch<TCommand, TResult>(
    handler: ActionHandler<TCommand, TResult>,
    command: TCommand,
  ): Promise<TResult> {
    const execute = handler.execute;
    if (execute === undefined) {
      throw new AppError("precondition_failed", "该动作不支持派发");
    }
    const key = await handler.prepare(command);
    this.assertNoUnsettledWrite(key);
    return this.lock.run(key, async () => {
      this.assertNoUnsettledWrite(key);
      this.executing.add(key);
      try {
        return await execute(command, (pending) => this.trackWrite(key, pending));
      } finally {
        this.executing.delete(key);
      }
    });
  }

  private assertNoUnsettledWrite(key: string): void {
    if (this.hasUnsettledWrite(key)) {
      throw new AppError(
        "precondition_failed",
        "该账户仍有未结算的外部写，请先核对结果",
      );
    }
  }

  private trackWrite<T>(key: string, pending: Promise<T>): Promise<T> {
    this.unsettled.set(key, (this.unsettled.get(key) ?? 0) + 1);
    const release = (): void => {
      const remaining = (this.unsettled.get(key) ?? 1) - 1;
      if (remaining === 0) {
        this.unsettled.delete(key);
      } else {
        this.unsettled.set(key, remaining);
      }
    };
    void pending.then(release, release);
    return pending;
  }

  /** 只读核对按账户串行；缺少 query 时明确拒绝，不做兜底重发。 */
  async query<TCommand, TResult>(
    handler: ActionHandler<TCommand, TResult>,
    command: TCommand,
  ): Promise<TResult> {
    const query = handler.query;
    if (query === undefined) {
      throw new AppError("precondition_failed", "该动作不支持只读核对");
    }
    const key = await handler.prepare(command);
    return this.lock.run(key, () => query(command));
  }

  /** 只读：该账户是否仍有未结算的外部写。 */
  hasUnsettledWrite(key: string): boolean {
    return this.executing.has(key) || this.unsettled.has(key);
  }
}

/**
 * 进程内键控串行锁。
 *
 * 只保证同一键（本阶段是账户 id）的异步写操作按到达顺序执行，
 * 不跨进程、不替代数据库事务，也不用于长时间只读操作。
 */

export class KeyedLock {
  private readonly tails = new Map<string, Promise<void>>();

  async run<T>(key: string, action: () => Promise<T>): Promise<T> {
    const previous = this.tails.get(key) ?? Promise.resolve();
    let release: (() => void) | undefined;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = previous.then(() => current);
    this.tails.set(key, tail);

    await previous;
    try {
      return await action();
    } finally {
      release?.();
      void tail.then(() => {
        if (this.tails.get(key) === tail) {
          this.tails.delete(key);
        }
      });
    }
  }

  /** 仅供测试与诊断：当前排队中的键数量。 */
  get pendingKeys(): number {
    return this.tails.size;
  }
}

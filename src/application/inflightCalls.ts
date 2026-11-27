/**
 * AUDIT-12：上层等待超时与底层任务终止分离的有界在途登记。
 *
 * 上层等待超时只表示“本次没有等到结果”，底层调用仍在运行时必须继续占用
 * 名额；取消（AbortSignal）只是请求宿主终止任务，只有调用 Promise 真正
 * 结算（成功或失败）才算收尾。停止流程等待结算后才能声明释放完成。
 */

import { AppError } from "../contracts/errors.js";

export interface InflightCall {
  readonly signal: AbortSignal;
  /** 底层调用结算后 resolve；取消或上层超时都不会提前完成。 */
  readonly settled: Promise<void>;
  /** 请求宿主取消；不代表调用已结束。 */
  abort(): void;
  /** 底层调用结算（成功或失败）后调用；幂等。 */
  finish(): void;
}

interface InflightEntry {
  readonly controller: AbortController;
  readonly settled: Promise<void>;
  readonly resolve: () => void;
}

/** 按资源（或其他显式 scope）计数；超过上限失败关闭，不排队。 */
export class InflightCallRegistry {
  private readonly maxPerScope: number;
  private readonly scopes = new Map<string, Set<InflightEntry>>();

  constructor(maxPerScope: number) {
    if (!Number.isSafeInteger(maxPerScope) || maxPerScope < 1) {
      throw new AppError("precondition_failed", "在途调用上限无效");
    }
    this.maxPerScope = maxPerScope;
  }

  /** 名额已满时返回 undefined；调用方应拒绝本次请求，不得自动重发。 */
  begin(scope: string): InflightCall | undefined {
    const entries = this.scopes.get(scope) ?? new Set<InflightEntry>();
    if (entries.size >= this.maxPerScope) {
      return undefined;
    }
    let resolve!: () => void;
    const settled = new Promise<void>((done) => {
      resolve = done;
    });
    const entry: InflightEntry = {
      controller: new AbortController(),
      settled,
      resolve,
    };
    entries.add(entry);
    this.scopes.set(scope, entries);
    let finished = false;
    return Object.freeze({
      signal: entry.controller.signal,
      settled,
      abort: () => entry.controller.abort(),
      finish: () => {
        if (finished) {
          return;
        }
        finished = true;
        entry.resolve();
        entries.delete(entry);
        if (entries.size === 0 && this.scopes.get(scope) === entries) {
          this.scopes.delete(scope);
        }
      },
    });
  }

  count(scope: string): number {
    return this.scopes.get(scope)?.size ?? 0;
  }

  /**
   * 请求取消该 scope 下的全部在途调用，返回仍需等待结算的 Promise。
   *
   * 可重复调用；已取消但未结算的调用仍会出现在返回值中。
   */
  abortAll(scope: string): readonly Promise<void>[] {
    const entries = this.scopes.get(scope);
    if (entries === undefined) {
      return [];
    }
    const settled: Promise<void>[] = [];
    for (const entry of entries) {
      entry.controller.abort();
      settled.push(entry.settled);
    }
    return settled;
  }
}

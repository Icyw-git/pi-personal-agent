/**
 * E1-g-1：live soak 的进程与计时接缝。
 *
 * 只服务 soak 运行器：宿主可注入确定性时间、定时器、停止信号、内存读数、
 * 进程存活判断与落盘动作。端口不暴露给 application 业务服务，也不提供
 * 网络、子进程或自启动能力。
 */
export interface SoakRuntime {
  /** 墙钟毫秒；用于 deadline、gap 与 duration。 */
  nowMs(): number;
  setInterval(callback: () => void, milliseconds: number): unknown;
  clearInterval(handle: unknown): void;
  setTimeout(callback: () => void, milliseconds: number): unknown;
  clearTimeout(handle: unknown): void;
  /** 登记停止信号，返回注销函数；只负责“请求停止”，不执行清理。 */
  onStopSignal(handler: () => void): () => void;
  rssBytes(): number;
  /** `false` 表示 pid 已不存在；权限不足按“仍存在”处理。 */
  isProcessAlive(pid: number): boolean;
  /** 原子写入（临时文件 + rename），用于 report/health/证据副本。 */
  writeFileAtomic(path: string, content: string): void;
  /**
   * 原子创建并写入（仅当文件不存在时成功）。用于单实例 pid 占位；
   * 已存在时返回 false，其他 I/O 错误照常抛出。
   */
  createFileExclusive(path: string, content: string): boolean;
  removeFile(path: string): void;
}

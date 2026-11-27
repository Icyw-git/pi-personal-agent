import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import { AppError } from "../../contracts/errors.js";

export class CodexWindowsFileScopeError extends AppError {
  constructor() {
    super("precondition_failed");
  }
}

/** The caller owns the stdio transport and the lifetime of its process. */
export interface CodexAppServerRpc {
  request(method: string, params: Record<string, unknown>): Promise<unknown>;
  notify(method: string): void;
  onNotification?(listener: (method: string, params: unknown) => void): void;
}

interface PendingRequest {
  readonly resolve: (value: unknown) => void;
  readonly reject: (reason: AppError) => void;
  readonly timer: ReturnType<typeof setTimeout>;
}

export class CodexAppServerConnection implements CodexAppServerRpc {
  private readonly reader: ReturnType<typeof createInterface>;
  private readonly pending = new Map<number, PendingRequest>();
  private readonly notificationListeners = new Set<(method: string, params: unknown) => void>();
  private nextId = 1;
  private closed = false;

  constructor(
    stdout: Readable,
    private readonly stdin: Writable,
    private readonly requestTimeoutMs = 15_000,
  ) {
    this.reader = createInterface({ input: stdout, crlfDelay: Infinity });
    this.reader.on("line", (line) => this.receive(line));
    this.reader.once("close", () => this.close());
    this.reader.on("error", () => this.close());
    stdin.on("error", () => this.close());
  }

  request(method: string, params: Record<string, unknown>): Promise<unknown> {
    if (this.closed) return Promise.reject(new AppError("connector_unavailable"));
    const id = this.nextId++;
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new AppError("deadline_exceeded"));
      }, this.requestTimeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.write({ id, method, params });
    });
  }

  notify(method: string): void {
    if (this.closed) throw new AppError("connector_unavailable");
    this.write({ method });
  }

  onNotification(listener: (method: string, params: unknown) => void): void {
    if (!this.closed) this.notificationListeners.add(listener);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.reader.close();
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(new AppError("connector_unavailable"));
    }
    this.pending.clear();
    this.notificationListeners.clear();
  }

  private write(message: Record<string, unknown>): void {
    this.stdin.write(`${JSON.stringify(message)}\n`, (error) => {
      if (error) this.close();
    });
  }

  private receive(line: string): void {
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch {
      this.close();
      return;
    }
    if (this.closed || typeof message !== "object" || message === null) return;
    if (!("id" in message)) {
      if ("method" in message && typeof message.method === "string" && "params" in message) {
        for (const listener of this.notificationListeners) listener(message.method, message.params);
      }
      return;
    }
    if ("method" in message) {
      if (typeof message.id === "number" || typeof message.id === "string") {
        // The read-only worker has no interactive grants or approval callback.
        this.write({ id: message.id, error: { code: -32601, message: "Interactive request is not available" } });
      }
      return;
    }
    if (typeof message.id !== "number") return;
    const entry = this.pending.get(message.id);
    if (entry === undefined) return;
    this.pending.delete(message.id);
    clearTimeout(entry.timer);
    if ("result" in message) {
      entry.resolve(message.result);
    } else if ("error" in message && isWindowsFileScopeError(message.error)) {
      entry.reject(new CodexWindowsFileScopeError());
    } else {
      entry.reject(new AppError("connector_response_invalid"));
    }
  }
}

function isWindowsFileScopeError(error: unknown): boolean {
  return typeof error === "object" && error !== null &&
    "message" in error && typeof error.message === "string" &&
    error.message.includes("windows unelevated restricted-token sandbox cannot enforce split filesystem read restrictions");
}

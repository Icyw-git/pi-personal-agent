import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { AppError } from "../../contracts/errors.js";

export interface OAuthCallback {
  readonly code?: string | undefined;
  readonly state?: string | undefined;
  readonly error?: string | undefined;
}

export interface OAuthCallbackReceiver {
  readonly redirect_uri: string;
  wait(): Promise<OAuthCallback>;
  close(): Promise<void>;
}

const CALLBACK_HTML = [
  "<!doctype html>",
  "<html><head><meta charset=\"utf-8\"><title>授权完成</title></head>",
  "<body><p>授权流程已结束，可以关闭此页面并返回终端。</p></body></html>",
].join("");

function writeCallbackResponse(response: ServerResponse): void {
  response.writeHead(200, {
    "content-type": "text/html; charset=utf-8",
    "cache-control": "no-store",
    "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'",
    "x-content-type-options": "nosniff",
  });
  response.end(CALLBACK_HTML);
}

function callbackFromRequest(
  request: IncomingMessage,
  base: string,
): OAuthCallback | undefined {
  if (request.method !== "GET") {
    return undefined;
  }
  const url = new URL(request.url ?? "/", base);
  if (url.pathname !== "/" && url.pathname !== "/oauth2callback") {
    return undefined;
  }
  const code = url.searchParams.get("code") ?? undefined;
  const state = url.searchParams.get("state") ?? undefined;
  const error = url.searchParams.get("error") ?? undefined;
  if (code === undefined && error === undefined) {
    return undefined;
  }
  return {
    ...(code === undefined ? {} : { code }),
    ...(state === undefined ? {} : { state }),
    ...(error === undefined ? {} : { error }),
  };
}

export async function createLoopbackCallbackReceiver(
  timeoutMs: number,
  port = 0,
): Promise<OAuthCallbackReceiver> {
  let server: Server | undefined;
  let redirectUri = "";
  let settled = false;
  let resolveCallback: ((value: OAuthCallback) => void) | undefined;
  let rejectCallback: ((reason: unknown) => void) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const close = async (): Promise<void> => {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
    if (server === undefined) {
      return;
    }
    const current = server;
    server = undefined;
    await new Promise<void>((resolve) => {
      current.close(() => resolve());
    });
  };

  const wait = new Promise<OAuthCallback>((resolve, reject) => {
    resolveCallback = resolve;
    rejectCallback = reject;
  });

  server = createServer((request, response) => {
    const callback = callbackFromRequest(request, redirectUri);
    if (callback === undefined) {
      response.writeHead(404, {
        "content-type": "text/plain; charset=utf-8",
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
      });
      response.end("not found");
      return;
    }
    writeCallbackResponse(response);
    if (settled) {
      return;
    }
    settled = true;
    void close().then(() => {
      resolveCallback?.(callback);
    });
  });

  await new Promise<void>((resolve, reject) => {
    const onError = (_error: Error): void => {
      reject(new AppError("connector_unavailable", undefined, "safe_read"));
    };
    server?.once("error", onError);
    server?.listen(port, "127.0.0.1", () => {
      server?.removeListener("error", onError);
      resolve();
    });
  });

  const address = server.address();
  if (address === null || typeof address === "string") {
    await close();
    throw new AppError("internal_error");
  }
  redirectUri = `http://127.0.0.1:${address.port}`;

  timer = setTimeout(() => {
    if (settled) {
      return;
    }
    settled = true;
    void close().then(() => {
      rejectCallback?.(new AppError("deadline_exceeded"));
    });
  }, timeoutMs);

  return {
    redirect_uri: redirectUri,
    wait: () => wait,
    close,
  };
}

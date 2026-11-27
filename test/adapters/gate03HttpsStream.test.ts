import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import { expect, it, vi } from "vitest";
import { createGate03HttpsServer, gate03Request } from "../../src/adapters/http/gate03Https.js";

const config = {
  origin: "https://workbench.example.test:8443",
  rp_id: "workbench.example.test",
  bind_host: "127.0.0.1",
  port: 8443,
  cert_path: "unused",
  key_path: "unused",
};

function connect(server: ReturnType<typeof createGate03HttpsServer>, method = "GET", path = "/mobile/agent/request_stream/events") {
  const socket = new Socket();
  let wire = "";
  vi.spyOn(socket, "write").mockImplementation((chunk: Uint8Array | string) => {
    wire += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString();
    return true;
  });
  const incoming = new IncomingMessage(socket);
  incoming.method = method;
  incoming.url = path;
  incoming.httpVersionMajor = 1;
  incoming.httpVersionMinor = 1;
  Object.defineProperty(incoming, "headersDistinct", {
    value: { host: [new URL(config.origin).host] },
  });
  const outgoing = new ServerResponse(incoming);
  outgoing.assignSocket(socket);
  const setTimeout = vi.spyOn(socket, "setTimeout");
  server.emit("request", incoming, outgoing);
  return { outgoing, socket, setTimeout, wire: () => wire };
}

it("gives proposal revision time to finish without extending ordinary action requests", async () => {
  let finishRevision!: (response: Response) => void;
  const revisionResult = new Promise<Response>((resolve) => { finishRevision = resolve; });
  const server = createGate03HttpsServer(config, { key: "", cert: "" }, async (request) =>
    request.url.endsWith("/revise") ? revisionResult : Response.json({ approved: true }),
  );
  const revision = connect(server, "POST", "/mobile/proactive/synthetic_proposal/revise");
  const approval = connect(server, "POST", "/mobile/proactive/synthetic_proposal/approve");
  try {
    expect(server.timeout).toBe(10_000);
    expect(revision.setTimeout).toHaveBeenCalledWith(120_000);
    expect(approval.setTimeout).not.toHaveBeenCalled();
    expect(revision.outgoing.writableEnded).toBe(false);
    finishRevision(Response.json({ href: "/mobile/agent/page?prompt_id=revised" }));
    await vi.waitFor(() => expect(revision.wire()).toContain("prompt_id=revised"));
    expect(approval.wire()).toContain('"approved":true');
  } finally {
    revision.socket.destroy();
    approval.socket.destroy();
  }
});

it("HTTPS writes the first event while the response is still open, then forwards the final event", async () => {
  const encoder = new TextEncoder();
  let stream!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      stream = controller;
      controller.enqueue(encoder.encode("data: first\n\n"));
    },
  });
  const server = createGate03HttpsServer(config, { key: "", cert: "" }, async () =>
    new Response(body, { headers: { "content-type": "text/event-stream; charset=utf-8" } }),
  );
  const connection = connect(server);
  try {
    await vi.waitFor(() => expect(connection.wire()).toContain("data: first"));
    expect(connection.outgoing.writableEnded).toBe(false);
    stream.enqueue(encoder.encode("data: final\n\n"));
    stream.close();
    await vi.waitFor(() => expect(connection.outgoing.writableEnded).toBe(true));
    expect(connection.wire()).toContain("data: final");
  } finally {
    connection.socket.destroy();
  }
});

it.each(["disconnect", "shutdown"] as const)("HTTPS cancels a pending event stream on %s", async (mode) => {
  const cancel = vi.fn();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode("data: waiting\n\n"));
    },
    cancel,
  });
  const server = createGate03HttpsServer(config, { key: "", cert: "" }, async () =>
    new Response(body, { headers: { "content-type": "text/event-stream" } }),
  );
  const connection = connect(server);
  try {
    await vi.waitFor(() => expect(connection.wire()).toContain("data: waiting"));
    if (mode === "disconnect") connection.socket.destroy();
    else server.closeEventStreams();
    await vi.waitFor(() => expect(cancel).toHaveBeenCalledOnce());
    expect(connection.socket.destroyed).toBe(true);
  } finally {
    connection.socket.destroy();
  }
});

it("HTTPS forwards upload mutations, HEAD and range validators on the normal adapter path", async () => {
  const socket = new Socket();
  try {
    const incoming = (method: string, path: string) => {
      const message = new IncomingMessage(socket);
      message.method = method;
      message.url = path;
      Object.defineProperty(message, "headersDistinct", {
        value: { host: [new URL(config.origin).host], range: ["bytes=4-7"], "if-range": ['"current-version"'] },
      });
      return message;
    };
    const path = "/mobile/agent/request_upload/uploads/1c47d39f-2fcc-48ae-92b3-1a20031f7ac5";
    const body = incoming("PUT", `${path}?offset=0`);
    body.push(Buffer.from("chunk"));
    body.push(null);
    const put = gate03Request(config.origin, body);
    expect(put?.method).toBe("PUT");
    expect(await put?.text()).toBe("chunk");
    expect(gate03Request(config.origin, incoming("DELETE", path))?.method).toBe("DELETE");
    expect(gate03Request(config.origin, incoming("PUT", "/mobile/agent/request_upload"))).toBeUndefined();
    const file = "/mobile/agent/request_upload/file/1";
    const download = gate03Request(config.origin, incoming("GET", file));
    expect(download?.headers.get("range")).toBe("bytes=4-7");
    expect(download?.headers.get("if-range")).toBe('"current-version"');
    const head = gate03Request(config.origin, incoming("HEAD", file));
    expect(head?.method).toBe("HEAD");
    expect(head?.body).toBeNull();
  } finally {
    socket.destroy();
  }
});

it("HTTPS signals a disconnect before a pending response is ready", async () => {
  let markStarted!: (signal: AbortSignal) => void;
  const started = new Promise<AbortSignal>((resolve) => { markStarted = resolve; });
  const finished = vi.fn();
  const server = createGate03HttpsServer(config, { key: "", cert: "" }, async ({ signal }) => {
    markStarted(signal);
    await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
    finished();
    return new Response("synthetic late response");
  });
  const connection = connect(server);
  try {
    const signal = await started;
    connection.socket.destroy();
    await vi.waitFor(() => expect(finished).toHaveBeenCalledOnce());
    expect(signal.aborted).toBe(true);
    expect(connection.wire()).toBe("");
  } finally {
    connection.socket.destroy();
  }
});

it("HTTPS streams a file without waiting for the full response to be read", async () => {
  let stream!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      stream = controller;
      stream.enqueue(new TextEncoder().encode("first file chunk"));
    },
  });
  const server = createGate03HttpsServer(config, { key: "", cert: "" }, async () =>
    new Response(body, { status: 206, headers: { "accept-ranges": "bytes", "content-type": "application/octet-stream" } }),
  );
  const connection = connect(server);
  try {
    await vi.waitFor(() => expect(connection.wire()).toContain("first file chunk"));
    expect(connection.outgoing.writableEnded).toBe(false);
    stream.close();
    await vi.waitFor(() => expect(connection.outgoing.writableEnded).toBe(true));
  } finally {
    connection.socket.destroy();
  }
});

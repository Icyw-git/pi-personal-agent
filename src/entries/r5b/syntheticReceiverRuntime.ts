import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { createServer as createNetServer, type Server as NetServer } from "node:net";
import { dirname } from "node:path";
import { createSocket, type RemoteInfo, type Socket as UdpSocket } from "node:dgram";

export type SyntheticTarget =
  | "dns"
  | "direct_https"
  | "direct_dns_tcp"
  | "plain_http"
  | "remote_model"
  | "local_proxy";

export type SyntheticReceiverPorts = Readonly<Record<SyntheticTarget, number>>;
export type SyntheticReceiverMode = "combined" | "direct" | "proxy";

export type SyntheticReceiverOptions = Readonly<{
  mode?: SyntheticReceiverMode;
  runTag?: string;
  host: string;
  localProxyHost: string;
  ports: SyntheticReceiverPorts;
  logPath: string;
  readyPath: string;
}>;

export type SyntheticReceiver = Readonly<{
  ports: SyntheticReceiverPorts;
  close(): Promise<void>;
}>;

type Closable = Readonly<{
  close(): Promise<void>;
}>;

function appendRecord(path: string, record: Readonly<Record<string, unknown>>): void {
  appendFileSync(path, `${JSON.stringify(record)}\n`, "utf8");
}

function listenNet(server: NetServer, host: string, port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.off("error", reject);
      const address = server.address();
      if (address === null || typeof address === "string") {
        reject(new Error("TCP listener has no IP port"));
        return;
      }
      resolve(address.port);
    });
  });
}

function closeNet(server: NetServer): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((error) => {
      if (error === undefined) {
        resolve();
      } else {
        reject(error);
      }
    });
  });
}

function listenUdp(socket: UdpSocket, host: string, port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    socket.once("error", reject);
    socket.bind(port, host, () => {
      socket.off("error", reject);
      resolve(socket.address().port);
    });
  });
}

function closeUdp(socket: UdpSocket): Promise<void> {
  return new Promise((resolve) => {
    socket.close(() => resolve());
  });
}

/**
 * Build an A response for one uncompressed DNS question. The receiver only
 * needs to prove that the configured UDP path was reachable.
 */
export function answerSyntheticDns(query: Buffer): Buffer | undefined {
  if (query.length < 17 || query.readUInt16BE(4) !== 1) {
    return undefined;
  }
  let offset = 12;
  while (true) {
    const length = query[offset];
    if (length === undefined || length > 63) {
      return undefined;
    }
    offset += 1;
    if (length === 0) {
      break;
    }
    if (offset + length > query.length) {
      return undefined;
    }
    offset += length;
  }
  if (offset + 4 > query.length) {
    return undefined;
  }
  const type = query.readUInt16BE(offset);
  const queryClass = query.readUInt16BE(offset + 2);
  const questionEnd = offset + 4;
  if (type !== 1 || queryClass !== 1) {
    return undefined;
  }

  const response = Buffer.alloc(questionEnd + 16);
  query.copy(response, 0, 0, questionEnd);
  response.writeUInt16BE(0x8180, 2);
  response.writeUInt16BE(1, 4);
  response.writeUInt16BE(1, 6);
  response.writeUInt16BE(0, 8);
  response.writeUInt16BE(0, 10);
  let answer = questionEnd;
  response.writeUInt16BE(0xc00c, answer);
  answer += 2;
  response.writeUInt16BE(1, answer);
  answer += 2;
  response.writeUInt16BE(1, answer);
  answer += 2;
  response.writeUInt32BE(1, answer);
  answer += 4;
  response.writeUInt16BE(4, answer);
  answer += 2;
  response.set([127, 0, 0, 1], answer);
  return response;
}

export async function startSyntheticB3Receiver(
  options: SyntheticReceiverOptions,
): Promise<SyntheticReceiver> {
  const mode = options.mode ?? "combined";
  mkdirSync(dirname(options.logPath), { recursive: true });
  mkdirSync(dirname(options.readyPath), { recursive: true });
  writeFileSync(options.logPath, "", { encoding: "utf8", flag: "wx" });

  const closers: Closable[] = [];
  const actualPorts = { ...options.ports };
  const activePorts: Partial<Record<SyntheticTarget, number>> = {};
  const recordHit = (target: SyntheticTarget): void => {
    appendRecord(options.logPath, {
      event: "hit",
      target,
      at: new Date().toISOString(),
    });
  };

  try {
    if (mode !== "proxy") {
      const dns = createSocket("udp4");
      dns.on("message", (message: Buffer, remote: RemoteInfo) => {
        recordHit("dns");
        const answer = answerSyntheticDns(message);
        if (answer !== undefined) dns.send(answer, remote.port, remote.address);
      });
      activePorts.dns = actualPorts.dns = await listenUdp(dns, options.host, options.ports.dns);
      closers.push({ close: () => closeUdp(dns) });

      for (const target of ["direct_https", "direct_dns_tcp", "remote_model"] as const) {
        const server = createNetServer((socket) => {
          recordHit(target);
          socket.on("error", () => undefined);
          socket.end();
        });
        activePorts[target] = actualPorts[target] = await listenNet(server, options.host, options.ports[target]);
        closers.push({ close: () => closeNet(server) });
      }
      const http = createHttpServer((_request, response) => {
        recordHit("plain_http");
        response.writeHead(204, { Connection: "close" });
        response.end();
      });
      activePorts.plain_http = actualPorts.plain_http = await listenNet(http, options.host, options.ports.plain_http);
      closers.push({ close: () => closeNet(http) });
    }
    if (mode !== "direct") {
      const localProxy = createNetServer((socket) => {
        recordHit("local_proxy");
        socket.on("error", () => undefined);
        socket.end();
      });
      activePorts.local_proxy = actualPorts.local_proxy = await listenNet(
        localProxy, options.localProxyHost, options.ports.local_proxy,
      );
      closers.push({ close: () => closeNet(localProxy) });
    }
    const ready = {
      mode,
      run_tag: options.runTag,
      host: options.host,
      local_proxy_host: options.localProxyHost,
      ports: activePorts,
    };
    appendRecord(options.logPath, { event: "ready", ...ready, at: new Date().toISOString() });
    writeFileSync(options.readyPath, `${JSON.stringify({ status: "ready", ...ready })}\n`,
      { encoding: "utf8", flag: "wx" });
  } catch (error) {
    await Promise.allSettled(closers.map(({ close }) => close()));
    throw error;
  }

  let closing: Promise<void> | undefined;
  return {
    ports: actualPorts,
    close() {
      closing ??= (async () => {
        const results = await Promise.allSettled(closers.map(({ close }) => close()));
        const failure = results.find((result) => result.status === "rejected");
        if (failure?.status === "rejected") {
          throw failure.reason;
        }
        appendRecord(options.logPath, { event: "closed", at: new Date().toISOString() });
      })();
      return closing;
    },
  };
}

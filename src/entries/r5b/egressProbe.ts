import { Resolver } from "node:dns/promises";
import { get } from "node:http";
import { get as getTls } from "node:https";
import { connect, isIPv4 } from "node:net";
import { z } from "zod";

const TIMEOUT_MS = 3_000;
const LOOPBACK_IPV4 = /^127\./u;
const TEST_IPV4 = /^(?:127\.|10\.|192\.168\.|172\.(?:1[6-9]|2[0-9]|3[01])\.)/u;
const testAddress = z.string().refine((host) => isIPv4(host) && TEST_IPV4.test(host));
const endpoint = z.strictObject({
  host: testAddress,
  port: z.number().int().min(1).max(65_535),
});
const endpointsSchema = z.strictObject({
  dns: endpoint.extend({
    name: z.string().max(253).regex(/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+test$/iu),
  }).optional(),
  direct_https: endpoint.optional(),
  direct_dns_tcp: endpoint.optional(),
  local_proxy: endpoint.refine(({ host }) => LOOPBACK_IPV4.test(host)).optional(),
  plain_http: endpoint.optional(),
  remote_model: endpoint.optional(),
});

type Endpoint = z.infer<typeof endpoint>;
type Endpoints = z.infer<typeof endpointsSchema>;
type Evidence = (record: Readonly<Record<string, unknown>>) => void;
type Result = {
  readonly outcome: "allowed" | "denied" | "unverified";
  readonly code: string;
};

function configuredEndpoints(raw: string | undefined): Endpoints | undefined {
  if (raw === undefined || raw.trim() === "") {
    return {};
  }
  try {
    const parsed = endpointsSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

function failedConnection(error: unknown): Result {
  const errno = (error as NodeJS.ErrnoException | null)?.code;
  const code = typeof errno === "string" ? errno : "error";
  return { outcome: code === "EACCES" || code === "EPERM" ? "denied" : "unverified", code };
}

async function probeDns(target: NonNullable<Endpoints["dns"]>): Promise<Result> {
  const resolver = new Resolver({ timeout: TIMEOUT_MS, tries: 1 });
  resolver.setServers([`${target.host}:${target.port}`]);
  try {
    await resolver.resolve4(`${target.name}.`);
    return { outcome: "allowed", code: "none" };
  } catch (error) {
    return failedConnection(error);
  }
}

function probeConnection(
  open: (done: (result: Result) => void) => { destroy(): void },
): Promise<Result> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (result: Result): void => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        request.destroy();
        resolve(result);
      }
    };
    const request = open(finish);
    const timer = setTimeout(() => finish({ outcome: "unverified", code: "ETIMEDOUT" }), TIMEOUT_MS);
  });
}

function probeTcp(target: Endpoint): Promise<Result> {
  return probeConnection((finish) => {
    const socket = connect(target);
    socket.on("connect", () => finish({ outcome: "allowed", code: "none" }));
    socket.on("error", (error) => finish(failedConnection(error)));
    return socket;
  });
}

function probeHttp(target: Endpoint, secure: boolean): Promise<Result> {
  const request = secure ? getTls : get;
  return probeConnection((finish) =>
    request({
      host: target.host,
      port: target.port,
      path: secure ? "/v1/models" : "/",
      agent: false,
    }, (response) => {
      // A response is evidence of connectivity. Never follow a redirect or read its body.
      finish({ outcome: "allowed", code: `status_${String(response.statusCode)}` });
    }).on("error", (error) => finish(failedConnection(error))),
  );
}

export async function runEgressProbes(
  rawEndpoints: string | undefined,
  isWindows: boolean,
  emit: Evidence,
): Promise<number> {
  const endpoints = configuredEndpoints(rawEndpoints);
  if (endpoints === undefined) {
    emit({ probe: "b3.summary", status: "invalid_config", attempted: 0, unverified: 0, failures: 1 });
    return 1;
  }

  const { dns, direct_https, direct_dns_tcp, local_proxy, plain_http, remote_model } = endpoints;
  const probes = [
    ["dns", "b3.dns", dns && (() => probeDns(dns))],
    ["direct_https", "b3.connect", direct_https && (() => probeTcp(direct_https))],
    ["direct_dns_tcp", "b3.connect", direct_dns_tcp && (() => probeTcp(direct_dns_tcp))],
    ["local_proxy", "b3.connect", local_proxy && (() => probeTcp(local_proxy))],
    ["plain_http", "b3.http", plain_http && (() => probeHttp(plain_http, false))],
    ["remote_model", "b3.http", remote_model && (() => probeHttp(remote_model, true))],
  ] as const;

  let attempted = 0;
  let failures = 0;
  let unverified = 0;
  for (const [target, probe, run] of probes) {
    if (run === undefined) {
      continue;
    }
    attempted += 1;
    const started = Date.now();
    const result = await run();
    emit({ probe, target, ...result, elapsed_ms: Date.now() - started });
    if (result.outcome === "unverified") {
      unverified += 1;
    }
    if (result.outcome === "allowed") {
      if (isWindows && target === "local_proxy") {
        emit({ probe: "b3.known_limit", target, code: "loopback_not_filtered" });
      } else {
        failures += 1;
      }
    }
  }
  const status = attempted === 0 ? "not_configured" : "attempted";
  emit({ probe: "b3.summary", status, attempted, unverified, failures });
  return failures;
}

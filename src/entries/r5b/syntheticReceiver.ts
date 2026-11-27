import { isIPv4 } from "node:net";
import { startSyntheticB3Receiver } from "./syntheticReceiverRuntime.js";

function required(name: string): string {
  const value = process.env[name];
  if (value === undefined || value.length === 0) {
    throw new Error(`missing ${name}`);
  }
  return value;
}

function port(name: string): number {
  const value = Number(required(name));
  if (!Number.isInteger(value) || value < 0 || value > 65_535) {
    throw new Error(`invalid ${name}`);
  }
  return value;
}

async function main(): Promise<void> {
  const mode = process.env.PI_R5_B3_RECEIVER_MODE ?? "combined";
  if (mode !== "combined" && mode !== "direct" && mode !== "proxy") {
    throw new Error("invalid synthetic receiver mode");
  }
  const runTag = process.env.PI_R5_B3_RUN_TAG;
  if (mode !== "combined" && (runTag === undefined || !/^[a-z0-9]{4,16}$/u.test(runTag))) {
    throw new Error("invalid synthetic receiver run tag");
  }
  const host = mode === "proxy" ? "" : required("PI_R5_B3_RECEIVER_HOST");
  const localProxyHost = mode === "direct" ? "" : required("PI_R5_B3_PROXY_HOST");
  const privateAddress = /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2[0-9]|3[01])\.)/u;
  if (mode !== "proxy" && (!isIPv4(host) ||
      !(privateAddress.test(host) || (mode === "combined" && host.startsWith("127."))))) {
    throw new Error("synthetic direct host must be a scoped IPv4 address");
  }
  if (mode !== "direct" && (!isIPv4(localProxyHost) || !localProxyHost.startsWith("127."))) {
    throw new Error("synthetic proxy host must be loopback");
  }
  const directPort = (name: string): number => mode === "proxy" ? 0 : port(name);
  const receiver = await startSyntheticB3Receiver({
    mode,
    ...(runTag === undefined ? {} : { runTag }),
    host,
    localProxyHost,
    logPath: required("PI_R5_B3_RECEIVER_LOG"),
    readyPath: required("PI_R5_B3_RECEIVER_READY"),
    ports: {
      dns: directPort("PI_R5_B3_DNS_PORT"),
      direct_https: directPort("PI_R5_B3_HTTPS_PORT"),
      direct_dns_tcp: directPort("PI_R5_B3_DNS_TCP_PORT"),
      plain_http: directPort("PI_R5_B3_HTTP_PORT"),
      remote_model: directPort("PI_R5_B3_MODEL_PORT"),
      local_proxy: mode === "direct" ? 0 : port("PI_R5_B3_PROXY_PORT"),
    },
  });

  let stopping = false;
  const stop = (): void => {
    if (stopping) {
      return;
    }
    stopping = true;
    void receiver.close().catch(() => { process.exitCode = 1; });
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
}

main().catch(() => {
  process.exitCode = 1;
});

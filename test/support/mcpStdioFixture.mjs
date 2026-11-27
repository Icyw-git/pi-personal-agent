import { createInterface } from "node:readline";

const protocolVersion = "2025-06-18";
const waiting = new Set();
let initialized = false;
let ready = false;
let calls = 0;
let cancellations = 0;

function reply(id, result) {
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\n");
}

for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  if (method === "initialize" && !initialized) {
    if (params.protocolVersion !== protocolVersion) {
      throw new Error("Unexpected protocol version");
    }
    initialized = true;
    reply(id, {
      protocolVersion,
      capabilities: { tools: {} },
      serverInfo: { name: "synthetic-stdio-server", version: "1.0.0" },
    });
    continue;
  }
  if (method === "notifications/initialized" && initialized) {
    ready = true;
    continue;
  }
  if (!ready) throw new Error("Handshake incomplete");

  switch (method) {
    case "tools/call": {
      calls += 1;
      if (params.name !== "read_status") throw new Error("Unexpected tool");
      if (params.arguments.wait === true) {
        waiting.add(id);
        break;
      }
      const envKeys = Object.keys(process.env).sort();
      const text = JSON.stringify({
        label: process.env.PI_MCP_FIXTURE_LABEL,
        envKeys,
        nonemptyEnvKeys: envKeys.filter((key) => process.env[key]),
        calls,
        cancellations,
        waiting: waiting.size,
      });
      reply(id, { content: [{ type: "text", text }] });
      break;
    }
    case "notifications/cancelled":
      if (waiting.delete(params.requestId)) cancellations += 1;
      break;
    case "ping":
      reply(id, {});
      break;
    default:
      throw new Error("Unexpected message");
  }
}

if (waiting.size > 0) process.exitCode = 1;

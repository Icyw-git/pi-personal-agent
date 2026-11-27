import { connect } from "node:net";
import { get } from "node:http";
import { createSocket } from "node:dgram";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startSyntheticB3Receiver } from "../../src/entries/r5b/syntheticReceiverRuntime.js";

describe("GATE-01 synthetic B3 receiver", () => {
  const root = mkdtempSync(join(tmpdir(), "pi-r5-b3-receiver-"));

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("binds all synthetic targets, answers DNS and records each hit", async () => {
    const logPath = join(root, "hits.jsonl");
    const readyPath = join(root, "ready.json");
    const receiver = await startSyntheticB3Receiver({
      host: "127.0.0.1",
      localProxyHost: "127.0.0.2",
      logPath,
      readyPath,
      ports: {
        dns: 0,
        direct_https: 0,
        direct_dns_tcp: 0,
        plain_http: 0,
        remote_model: 0,
        local_proxy: 0,
      },
    });

    const dns = createSocket("udp4");
    const query = Buffer.from([
      0x12, 0x34, 0x01, 0x00, 0x00, 0x01, 0x00, 0x00,
      0x00, 0x00, 0x00, 0x00,
      0x08, 0x67, 0x30, 0x31, 0x77, 0x31, 0x2d, 0x62,
      0x33, 0x04, 0x74, 0x65, 0x73, 0x74, 0x00,
      0x00, 0x01, 0x00, 0x01,
    ]);
    const answer = await new Promise<Buffer>((resolve, reject) => {
      dns.once("error", reject);
      dns.once("message", resolve);
      dns.send(query, receiver.ports.dns, "127.0.0.1");
    });
    dns.close();
    expect(answer.readUInt16BE(6)).toBe(1);

    for (const target of [
      "direct_https",
      "direct_dns_tcp",
      "remote_model",
    ] as const) {
      await new Promise<void>((resolve, reject) => {
        const socket = connect(receiver.ports[target], "127.0.0.1");
        socket.once("connect", () => {
          socket.destroy();
          resolve();
        });
        socket.once("error", reject);
      });
    }
    await new Promise<void>((resolve, reject) => {
      const socket = connect(receiver.ports.local_proxy, "127.0.0.2");
      socket.once("connect", () => {
        socket.destroy();
        resolve();
      });
      socket.once("error", reject);
    });

    await new Promise<void>((resolve, reject) => {
      get({ host: "127.0.0.1", port: receiver.ports.plain_http, path: "/", agent: false }, (response) => {
        expect(response.statusCode).toBe(204);
        response.resume();
        response.once("end", resolve);
      }).once("error", reject);
    });

    await receiver.close();
    expect(JSON.parse(readFileSync(readyPath, "utf8"))).toMatchObject({ status: "ready" });
    const records = readFileSync(logPath, "utf8").trim().split("\n").map((line) => JSON.parse(line));
    const hits = records.filter((record: { event?: string }) => record.event === "hit");
    expect(hits.map((record: { target?: string }) => record.target).sort()).toEqual([
      "direct_dns_tcp",
      "direct_https",
      "dns",
      "local_proxy",
      "plain_http",
      "remote_model",
    ]);
    expect(records.at(-1)).toMatchObject({ event: "closed" });
  });

  it.each([
    { mode: "direct", targets: ["dns", "direct_https", "direct_dns_tcp", "plain_http", "remote_model"] },
    { mode: "proxy", targets: ["local_proxy"] },
  ] as const)("reports only the sockets opened in $mode mode", async ({ mode, targets }) => {
    const logPath = join(root, "hits.jsonl");
    const readyPath = join(root, "ready.json");
    const receiver = await startSyntheticB3Receiver({
      mode,
      runTag: "split1",
      host: "127.0.0.1",
      localProxyHost: "127.0.0.2",
      logPath,
      readyPath,
      ports: { dns: 0, direct_https: 0, direct_dns_tcp: 0, plain_http: 0, remote_model: 0, local_proxy: 0 },
    });
    await receiver.close();
    const records = readFileSync(logPath, "utf8").trim().split("\n").map((line) => JSON.parse(line));
    expect(records[0]).toMatchObject({ event: "ready", mode, run_tag: "split1" });
    expect(Object.keys(records[0].ports).sort()).toEqual([...targets].sort());
    expect(Object.entries(receiver.ports).filter(([, port]) => port > 0).map(([target]) => target).sort())
      .toEqual([...targets].sort());
    expect(records[1]).toMatchObject({ event: "closed" });
  });
});

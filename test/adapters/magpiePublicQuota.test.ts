import { expect, it, vi } from "vitest";
import {
  MagpiePublicQuota,
  projectMagpiePublicQuota,
} from "../../src/adapters/http/magpiePublicQuota.js";
import { parsePersonalAgentHostConfig } from "../../src/contracts/personalAgentHost.js";

function payload(
  provider: string,
  windows: readonly Record<string, unknown>[],
): object {
  return {
    object: "list",
    data: [{
      provider,
      readAt: "2026-11-24T09:59:00.000Z",
      windows,
    }],
  };
}

it("projects only the public quota state and snapshot time", () => {
  expect(projectMagpiePublicQuota(
    payload("public-route", [
      { remaining: 70, used: 30, limit: 10_000, amount: 3_000 },
      { remaining: 18, used: 82 },
    ]),
    "public-route",
  )).toEqual({
    status: "limited",
    updated_at: "2026-11-24T09:59:00.000Z",
  });
  expect(projectMagpiePublicQuota(
    payload("public-route", [{ remaining: 0, limit: 100 }]),
    "public-route",
  )).toEqual({
    status: "exhausted",
    updated_at: "2026-11-24T09:59:00.000Z",
  });
  expect(projectMagpiePublicQuota(
    payload("another-route", [{ remaining: 100, limit: 100 }]),
    "public-route",
  )).toEqual({ status: "unavailable" });
  expect(projectMagpiePublicQuota(
    {
      data: [{
        provider: "public-route",
        windows: [{ remaining: 10, limit: 100 }, {}],
      }],
    },
    "public-route",
  )).toEqual({ status: "limited" });
});

it.each([
  { window: { remaining: 70, used: 30, limit: 10_000, amount: 3_000 }, status: "ample" },
  { window: { remaining: 0, balance: 2.5, text: true }, status: "ample" },
  { window: { remaining: 100, balance: 0 }, status: "exhausted" },
  { window: { remaining: 100, text: true }, status: "unavailable" },
])("project the measured allowance for $status", ({ window, status }) => {
  expect(projectMagpiePublicQuota(payload("public-route", [window]), "public-route")).toMatchObject({ status });
});

it("reports the oldest timestamp that contributes to the quota status", () => {
  const data = [
    null,
    { provider: "public-route", asOf: "2026-11-24T09:30:00.000Z", windows: [{ remaining: 18 }] },
    { provider: "public-route", readAt: "2026-11-24T09:58:00.000Z", windows: [{ remaining: 80 }] },
    { provider: "public-route", readAt: "2026-11-24T09:59:00.000Z", windows: [{ text: true }] },
  ];

  expect(projectMagpiePublicQuota({ data }, "public-route")).toEqual({
    status: "limited",
    updated_at: "2026-11-24T09:30:00.000Z",
  });
  expect(projectMagpiePublicQuota({
    data: [...data, { provider: "public-route", windows: [{ remaining: 0 }] }],
  }, "public-route")).toEqual({ status: "exhausted" });
});

it("reads only kept snapshots and reuses one in-process result", async () => {
  const fetchMock = vi.fn(async () =>
    Response.json(payload("public-route", [{ unlimited: true }]))
  );
  const fetchImpl = fetchMock as unknown as typeof fetch;
  const quota = new MagpiePublicQuota({
    gatewayOrigin: "http://127.0.0.1:3425",
    provider: "public-route",
    fetchImpl,
    readSecret: () => "synthetic-key",
    secretRequired: true,
    now: () => new Date("2026-11-24T10:00:00.000Z"),
  });

  await Promise.all([quota.refresh(), quota.refresh()]);
  await quota.refresh();

  expect(fetchMock).toHaveBeenCalledTimes(1);
  const [url, init] = fetchMock.mock.calls[0] as unknown as [
    string,
    RequestInit,
  ];
  expect(url).toBe("http://127.0.0.1:3425/v1/magpie/quotas?kept=1");
  expect(init.redirect).toBe("error");
  expect(init.headers).toBeInstanceOf(Headers);
  expect((init.headers as Headers).get("authorization")).toBe(
    "Bearer synthetic-key",
  );
  expect(quota.statusFor("public-route")).toEqual({
    status: "ample",
    updated_at: "2026-11-24T09:59:00.000Z",
  });
});

it("turns timeout or malformed responses into unavailable without leaking", async () => {
  const timeout = new MagpiePublicQuota({
    gatewayOrigin: "http://127.0.0.1:3425",
    provider: "public-route",
    fetchImpl: (async () => {
      throw new DOMException("private upstream detail", "TimeoutError");
    }) as typeof fetch,
    now: () => new Date("2026-11-24T10:00:00.000Z"),
  });
  await timeout.refresh();
  expect(timeout.statusFor("public-route")).toEqual({ status: "unavailable" });

  const malformed = new MagpiePublicQuota({
    gatewayOrigin: "http://127.0.0.1:3425",
    provider: "public-route",
    fetchImpl: (async () => new Response("not-json", { status: 200 })) as typeof fetch,
    now: () => new Date("2026-11-24T10:00:00.000Z"),
  });
  await malformed.refresh();
  expect(malformed.statusFor("public-route")).toEqual({ status: "unavailable" });
});

it("does not request a configured quota source when its secret is absent", async () => {
  const fetchMock = vi.fn();
  const quota = new MagpiePublicQuota({
    gatewayOrigin: "http://127.0.0.1:3425",
    provider: "public-route",
    fetchImpl: fetchMock as unknown as typeof fetch,
    readSecret: () => undefined,
    secretRequired: true,
  });
  await quota.refresh();
  expect(fetchMock).not.toHaveBeenCalled();
  expect(quota.statusFor("public-route")).toEqual({ status: "unavailable" });
});

it("accepts one fixed Magpie origin and rejects embedded credentials or paths", () => {
  const root = "C:/synthetic-quota";
  const raw = {
    data_root: `${root}/data`,
    mobile: {
      origin: "https://workbench.example.test:8443",
      rp_id: "workbench.example.test",
      bind_host: "100.70.1.10",
      port: 8443,
      cert_path: `${root}/cert.pem`,
      key_path: `${root}/key.pem`,
    },
    tailscale: {
      executable: `${root}/tailscale.exe`,
      peer: { node_id: "QUOTA-PHONE", user_id: "1" },
    },
    pi: {
      public: {
        profile_id: "public",
        provider: "public-route",
        model: "model",
        cwd: `${root}/public`,
        agent_dir: `${root}/public-agent`,
        session_dir: `${root}/sessions`,
        auth_path: `${root}/auth.json`,
        models_path: `${root}/models.json`,
      },
      private: {
        profile_id: "private",
        provider: "local",
        model: "local-model",
        cwd: `${root}/private`,
        agent_dir: `${root}/private-agent`,
        auth_path: `${root}/private-auth.json`,
        models_path: `${root}/private-models.json`,
      },
    },
  };
  const config = parsePersonalAgentHostConfig({
    ...raw,
    public_quota: {
      gateway_origin: "http://127.0.0.1:3425",
      provider: "public-route",
      token_env: "MAGPIE_GATEWAY_KEY",
    },
  });
  expect(config.public_quota).toEqual({
    gateway_origin: "http://127.0.0.1:3425",
    provider: "public-route",
    token_env: "MAGPIE_GATEWAY_KEY",
  });
  for (const gateway_origin of [
    "http://user:secret@127.0.0.1:3425",
    "http://magpie.example.test:3425",
    "http://127.0.0.1:3425/v1",
    "http://127.0.0.1:3425/?query=1",
  ]) {
    expect(() => parsePersonalAgentHostConfig({
      ...raw,
      public_quota: { gateway_origin, provider: "public-route" },
    })).toThrow();
  }
});

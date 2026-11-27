/** 本机平台状态 L0：临时 store、合成账户与元数据，无凭据库/网络依赖。 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { canvasPlatformPack } from "../../src/adapters/canvas/platformPack.js";
import { smtpPlatformPack } from "../../src/adapters/smtp/platformPack.js";
import { fakeEmailPlatformPack } from "../../src/adapters/fake/emailPlatformPack.js";
import { ConnectorAccountService } from "../../src/application/connectorAccountService.js";
import { PlatformPackRegistry } from "../../src/application/platformPackRegistry.js";
import { PlatformStatusService } from "../../src/application/platformStatusService.js";
import type { CredentialMetadata } from "../../src/contracts/credential.js";
import { makeCredentialId } from "../../src/contracts/ids.js";
import { createHarness, TEST_ACTOR, TEST_CONTROL_ACTOR, type Harness } from "../support/harness.js";

const harnesses: Harness[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  while (harnesses.length > 0) harnesses.pop()?.cleanup();
});

function setup() {
  const h = createHarness();
  harnesses.push(h);
  const platforms = new PlatformPackRegistry([canvasPlatformPack, smtpPlatformPack, fakeEmailPlatformPack]);
  const accounts = new ConnectorAccountService(h.deps, platforms.connectors);
  const status = new PlatformStatusService({ store: h.store, clock: h.clock, platforms });
  return { h, platforms, accounts, status };
}

function connect(accounts: ConnectorAccountService, accountId = "synthetic-canvas", connectorId = "canvas-readonly-v1") {
  return accounts.connect(TEST_ACTOR, {
    account_id: accountId,
    connector_id: connectorId,
    subject: "synthetic-private-subject-canary",
  });
}

function credential(h: Harness, overrides: Partial<CredentialMetadata> = {}): CredentialMetadata {
  const value: CredentialMetadata = {
    credential_id: makeCredentialId(h.ids.next("credential")),
    account_id: "synthetic-canvas",
    connector_id: "canvas-readonly-v1",
    kind: "personal_access_token",
    scopes: ["read", "write", "synthetic-private-scope-canary"],
    created_at: h.clock.now(),
    updated_at: h.clock.now(),
    ...overrides,
  };
  h.store.transaction((tx) => tx.insertCredential(value));
  return value;
}

function canvasAccounts(status: PlatformStatusService) {
  return status.list(TEST_ACTOR).find((item) => item.pack_id === "canvas-sjtu")!.connectors[0]!.accounts;
}

describe("platform connection status", () => {
  it("shows registered platforms with no accounts and does not construct adapters", () => {
    const { h, status } = setup();
    const before = h.store.read((tx) => ({ objects: tx.countObjects(), activities: tx.listActivity(100).length }));
    const network = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("network forbidden"));
    const result = status.list(TEST_ACTOR);
    expect(result.map((item) => item.pack_id)).toEqual(["canvas-sjtu", "smtp-sjtu", "fake-email"]);
    expect(result.every((item) => item.connectors.every((connector) => connector.accounts.length === 0))).toBe(true);
    expect(network).not.toHaveBeenCalled();
    expect(h.store.read((tx) => ({ objects: tx.countObjects(), activities: tx.listActivity(100).length }))).toEqual(before);
  });

  it("reports missing metadata without implying successful authentication", () => {
    const { accounts, status } = setup();
    connect(accounts);
    expect(canvasAccounts(status)[0]).toMatchObject({
      state: "active",
      credential_state: "missing",
      read_scope_declared: false,
      write_scope_declared: false,
      authentication: "not_checked",
      remote_subject: "not_checked",
    });
  });

  it("uses valid metadata scopes but never emits subject, ids or raw scope strings", () => {
    const { h, accounts, status } = setup();
    connect(accounts);
    const metadata = credential(h);
    const result = status.list(TEST_ACTOR);
    expect(canvasAccounts(status)[0]).toMatchObject({
      credential_state: "metadata_present",
      read_scope_declared: true,
      write_scope_declared: true,
      authentication: "not_checked",
    });
    const output = JSON.stringify(result);
    expect(output).not.toContain("synthetic-private-subject-canary");
    expect(output).not.toContain("synthetic-private-scope-canary");
    expect(output).not.toContain(metadata.credential_id);
    expect(h.logLines.join("\n")).not.toContain("synthetic-private-subject-canary");
  });

  it("treats expiration at exactly now as expired and uses the injected clock", () => {
    const { h, accounts, status } = setup();
    connect(accounts);
    credential(h, { expires_at: new Date(Date.parse(h.clock.now()) + 60_000).toISOString() });
    expect(canvasAccounts(status)[0]!.credential_state).toBe("metadata_present");
    h.clock.advanceMs(60_000);
    expect(canvasAccounts(status)[0]).toMatchObject({
      credential_state: "metadata_expired",
      read_scope_declared: false,
      write_scope_declared: false,
    });
  });

  it("does not borrow credentials from another account or another auth kind", () => {
    const { h, accounts, status } = setup();
    connect(accounts);
    connect(accounts, "synthetic-other");
    credential(h, { account_id: "synthetic-other" });
    credential(h, { kind: "password" });
    const result = canvasAccounts(status);
    expect(result.find((account) => account.account_id === "synthetic-canvas")!.credential_state).toBe("missing");
    expect(result.find((account) => account.account_id === "synthetic-other")!.credential_state).toBe("metadata_present");
  });

  it("keeps paused and revoked account states distinct from metadata presence", () => {
    const { h, accounts, status } = setup();
    const account = connect(accounts);
    credential(h);
    const paused = accounts.pause(TEST_ACTOR, { account_id: account.account_id, expected_revision: account.revision });
    expect(canvasAccounts(status)[0]).toMatchObject({ state: "paused", credential_state: "metadata_present" });
    accounts.revoke(TEST_ACTOR, { account_id: account.account_id, expected_revision: paused.revision });
    expect(canvasAccounts(status)[0]).toMatchObject({ state: "revoked", credential_state: "metadata_present", authentication: "not_checked" });
  });

  it("distinguishes transient SMTP credentials from a credential-free synthetic pack", () => {
    const { accounts, status } = setup();
    connect(accounts, "synthetic-smtp", "smtp-sjtu");
    connect(accounts, "synthetic-fake", "fake-email");
    const result = status.list(TEST_ACTOR);
    expect(result.find((item) => item.pack_id === "smtp-sjtu")!.connectors[0]!.accounts[0])
      .toMatchObject({ credential_state: "runtime_required", write_scope_declared: false });
    expect(result.find((item) => item.pack_id === "fake-email")!.connectors[0]!.accounts[0])
      .toMatchObject({ credential_state: "not_required", authentication: "not_checked" });
  });

  it("rejects the control plane before touching the store", () => {
    const { h, status } = setup();
    const read = vi.spyOn(h.store, "read");
    expect(() => status.list(TEST_CONTROL_ACTOR)).toThrow(expect.objectContaining({ code: "forbidden" }));
    expect(read).not.toHaveBeenCalled();
  });
});

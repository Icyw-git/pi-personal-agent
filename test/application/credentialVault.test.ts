/**
 * 凭据保险库 L0：秘密只进 SecretStore，私有库只存元数据。
 *
 * 全部使用临时库、合成账户与内存 fake SecretStore；不访问 Windows 凭据管理器，
 * 不包含真实账号、令牌或 Cookie。
 */

import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_STORE_LIMITS } from "../../src/contracts/common.js";
import { AppError } from "../../src/contracts/errors.js";
import type { CredentialMetadata } from "../../src/contracts/credential.js";
import { CredentialVaultService } from "../../src/application/credentialVault.js";
import { ConnectorAccountService } from "../../src/application/connectorAccountService.js";
import { ConnectorRegistry } from "../../src/application/connectorRegistry.js";
import type { SecretStore } from "../../src/ports/secretStore.js";
import {
  createHarness,
  TEST_ACTOR,
  type Harness,
  type HarnessOptions,
} from "../support/harness.js";

const ACCOUNT_ID = "canvas-test-account";
const SECRET = "synthetic-token-0123456789";

class FakeSecretStore implements SecretStore {
  readonly values = new Map<string, string>();
  setCount = 0;
  getCount = 0;
  deleteCount = 0;

  async set(target: string, secret: string): Promise<void> {
    this.setCount += 1;
    this.values.set(target, secret);
  }

  async get(target: string): Promise<string | null> {
    this.getCount += 1;
    return this.values.get(target) ?? null;
  }

  async delete(target: string): Promise<boolean> {
    this.deleteCount += 1;
    return this.values.delete(target);
  }
}

const manifests = [
  {
    connector_id: "fake-course",
    service: "course",
    display_name: "合成课程平台",
    auth_kind: "personal_access_token",
    capabilities: ["course.read"],
    allowed_hosts: ["courses.example.test"],
    receipt_query: false,
  },
];

const harnesses: Harness[] = [];

function harness(options: HarnessOptions = {}): Harness {
  const created = createHarness(options);
  harnesses.push(created);
  return created;
}

afterEach(() => {
  while (harnesses.length > 0) {
    harnesses.pop()?.cleanup();
  }
});

async function expectCode(
  action: () => Promise<unknown>,
  code: string,
): Promise<AppError> {
  try {
    await action();
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).code).toBe(code);
    return error as AppError;
  }
  throw new Error(`expected ${code}`);
}

function setup(options: HarnessOptions = {}) {
  const h = harness(options);
  const secrets = new FakeSecretStore();
  const registry = new ConnectorRegistry(manifests);
  const accounts = new ConnectorAccountService(h.deps, registry);
  const vault = new CredentialVaultService(h.deps, secrets);
  return { h, secrets, registry, accounts, vault };
}

function connect(accounts: ConnectorAccountService, code = "course"): void {
  accounts.connect(TEST_ACTOR, {
    account_id: ACCOUNT_ID,
    connector_id: "fake-course",
    subject: `synthetic-${code}-user`,
  });
}

function putInput(overrides: Record<string, unknown> = {}) {
  return {
    account_id: ACCOUNT_ID,
    connector_id: "fake-course",
    kind: "personal_access_token",
    secret: SECRET,
    scopes: ["read"],
    ...overrides,
  };
}

describe("credential vault", () => {
  it("stores the secret only in the secret store, not in metadata", async () => {
    const { h, secrets, accounts, vault } = setup();
    connect(accounts);

    const metadata = await vault.put(TEST_ACTOR, putInput());

    expect(metadata.account_id).toBe(ACCOUNT_ID);
    expect(metadata.kind).toBe("personal_access_token");
    expect(metadata.scopes).toEqual(["read"]);
    expect(secrets.values.get(`credential:${metadata.credential_id}`)).toBe(SECRET);
    expect(JSON.stringify(metadata)).not.toContain(SECRET);
    expect(
      h.logLines.every((line) => !line.includes(SECRET)),
    ).toBe(true);
    expect(h.store.read((tx) => tx.countCredentials())).toBe(1);
    expect(metadata).not.toHaveProperty("secret");
  });

  it("hands the secret to a callback and rejects write without scope", async () => {
    const { accounts, vault } = setup();
    connect(accounts);
    const metadata = await vault.put(TEST_ACTOR, putInput());

    const seen = await vault.use(metadata.credential_id, "read", (secret) => secret);
    expect(seen).toBe(SECRET);

    await expectCode(
      () => vault.use(metadata.credential_id, "write", (secret) => secret),
      "scope_denied",
    );
  });

  it("rotates the same binding instead of creating a second record", async () => {
    const { h, secrets, accounts, vault } = setup();
    connect(accounts);
    const first = await vault.put(TEST_ACTOR, putInput());

    const second = await vault.put(
      TEST_ACTOR,
      putInput({ secret: "synthetic-token-rotated", scopes: ["read", "write"] }),
    );

    expect(second.credential_id).toBe(first.credential_id);
    expect(second.created_at).toBe(first.created_at);
    expect(second.scopes).toEqual(["read", "write"]);
    expect(secrets.values.get(`credential:${first.credential_id}`)).toBe(
      "synthetic-token-rotated",
    );
    expect(h.store.read((tx) => tx.countCredentials())).toBe(1);
    await expect(
      vault.use(first.credential_id, "write", (secret) => secret),
    ).resolves.toBe("synthetic-token-rotated");
  });

  it("rejects a missing account, wrong connector and non-active account", async () => {
    const { accounts, vault } = setup();

    await expectCode(() => vault.put(TEST_ACTOR, putInput()), "precondition_failed");

    connect(accounts);
    await expectCode(
      () =>
        vault.put(
          TEST_ACTOR,
          putInput({ connector_id: "fake-other" }),
        ),
      "precondition_failed",
    );

    accounts.pause(TEST_ACTOR, {
      account_id: ACCOUNT_ID,
      expected_revision: 1,
    });
    await expectCode(() => vault.put(TEST_ACTOR, putInput()), "account_paused");
  });

  it("rejects use after the credential expires or the account is paused", async () => {
    const { h, accounts, vault } = setup();
    connect(accounts);
    const metadata = await vault.put(
      TEST_ACTOR,
      putInput({ expires_at: "2026-12-01T00:00:00.000Z" }),
    );
    h.clock.set("2026-12-02T00:00:00.000Z");
    await expectCode(
      () => vault.use(metadata.credential_id, "read", (secret) => secret),
      "account_expired",
    );

    h.clock.set("2026-11-14T00:00:00.000Z");
    const fresh = await vault.put(TEST_ACTOR, putInput());
    accounts.pause(TEST_ACTOR, {
      account_id: ACCOUNT_ID,
      expected_revision: 1,
    });
    await expectCode(
      () => vault.use(fresh.credential_id, "read", (secret) => secret),
      "account_paused",
    );
  });

  it("removes the secret before deleting metadata", async () => {
    const { h, secrets, accounts, vault } = setup();
    connect(accounts);
    const metadata = await vault.put(TEST_ACTOR, putInput());

    const removed = await vault.remove(TEST_ACTOR, {
      credential_id: metadata.credential_id,
    });

    expect(removed.credential_id).toBe(metadata.credential_id);
    expect(secrets.values.size).toBe(0);
    expect(h.store.read((tx) => tx.countCredentials())).toBe(0);
    await expectCode(
      () => vault.use(metadata.credential_id, "read", (secret) => secret),
      "precondition_failed",
    );
  });

  it("fails closed when the secret store lost the credential", async () => {
    const { secrets, accounts, vault } = setup();
    connect(accounts);
    const metadata = await vault.put(TEST_ACTOR, putInput());
    secrets.values.clear();

    await expectCode(
      () => vault.use(metadata.credential_id, "read", (secret) => secret),
      "reauth_required",
    );
  });

  it("enforces maxCredentials and cleans the new secret on failure", async () => {
    const { h, secrets, accounts, vault } = setup({
      limits: { ...DEFAULT_STORE_LIMITS, maxCredentials: 1 },
    });
    connect(accounts);
    await vault.put(TEST_ACTOR, putInput());

    await expectCode(
      () =>
        vault.put(
          TEST_ACTOR,
          putInput({ kind: "password" }),
        ),
      "capacity_exceeded",
    );
    expect(secrets.values.size).toBe(1);
    expect(h.store.read((tx) => tx.countCredentials())).toBe(1);
  });

  it("does not expose list or describe without a local actor", async () => {
    const { accounts, vault } = setup();
    connect(accounts);
    await vault.put(TEST_ACTOR, putInput());

    expect(() => vault.list({ surface: "control_plane" })).toThrow(AppError);
    expect(() =>
      vault.describe(
        { actor_id: "x", surface: "local_workbench", verified: false },
        { credential_id: "credential_000001" },
      ),
    ).toThrow(AppError);
    expect(vault.list(TEST_ACTOR)).toHaveLength(1);
  });

  it("validates secret shape and never echoes it in errors", async () => {
    const { accounts, vault } = setup();
    connect(accounts);

    const error = await expectCode(
      () => vault.put(TEST_ACTOR, putInput({ secret: "bad\nsecret" })),
      "invalid_request",
    );
    expect(JSON.stringify(error.toSafeView())).not.toContain("bad");
    expect(error.toSafeView().invalid_fields).toEqual(["secret"]);
  });
});

export type { CredentialMetadata };

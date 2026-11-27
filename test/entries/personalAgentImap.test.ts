import { expect, it, vi } from "vitest";
import { SJTU_IMAP_CONNECTOR_ID } from "../../src/adapters/imap/imapReadConnector.js";
import { SMTP_SJTU_MANIFEST } from "../../src/adapters/smtp/smtpSendConnector.js";
import { AccountService } from "../../src/application/accountService.js";
import { pauseAccount } from "../../src/domain/account.js";
import { SjtuImapPasswordStore, startSjtuImapRead } from "../../src/entries/personalAgentImap.js";
import { Harness } from "../support/harness.js";

const ACCOUNT_ID = "sjtu-synthetic";
const READER = "reader@example.test";

function profile(dataRoot: string) {
  return {
    data_root: dataRoot, account_id: ACCOUNT_ID, username: READER,
    window_start: "2026-11-11T00:00:00.000Z", window_end: "2026-11-12T00:00:00.000Z",
    max_messages: 1,
  };
}

it("按工作台和邮箱保存已核验的密码，移除后无法复用", async () => {
  const fixture = new Harness();
  try {
    const stored = new Map<string, string>();
    const secrets = {
      async get(key: string) { return stored.get(key) ?? null; },
      async set(key: string, value: string) { stored.set(key, value); },
      async delete(key: string) { return stored.delete(key); },
    };
    const config = profile(fixture.root);
    const connector = {
      connector_id: SJTU_IMAP_CONNECTOR_ID,
      readSubject: vi.fn().mockResolvedValueOnce({ email_address: "another@example.test" })
        .mockResolvedValue({ email_address: READER }),
      close: vi.fn().mockResolvedValue(true),
      listWindow: vi.fn(),
      readMessage: vi.fn(),
      readAttachment: vi.fn(),
    };
    const open = vi.fn(() => connector);
    const login = new SjtuImapPasswordStore(secrets, config);
    await expect(login.verifyAndSave("synthetic-password", open)).rejects.toMatchObject({ code: "account_subject_mismatch" });
    expect(stored.size).toBe(0);
    await login.verifyAndSave("synthetic-password", open);
    const nextLaunch = new SjtuImapPasswordStore(secrets, config);
    expect(await nextLaunch.load()).toBe("synthetic-password");
    expect(await new SjtuImapPasswordStore(secrets, { ...config, username: "another@example.test" }).load()).toBeNull();
    expect(await new SjtuImapPasswordStore(secrets, { ...config, data_root: `${config.data_root}-other` }).load()).toBeNull();
    expect(connector.listWindow).not.toHaveBeenCalled();
    expect(connector.close).toHaveBeenCalledTimes(2);
    await login.remove();
    expect(await nextLaunch.load()).toBeNull();
  } finally {
    fixture.cleanup();
  }
});

it("仅在邮箱主体核验通过后读取指定窗口并登记新账户", async () => {
  const fixture = new Harness();
  try {
    const connector = {
      connector_id: SJTU_IMAP_CONNECTOR_ID,
      readSubject: vi.fn().mockResolvedValueOnce({ email_address: "another@example.test" })
        .mockResolvedValue({ email_address: READER }),
      listWindow: vi.fn().mockResolvedValue({ messages: [], has_more: false }),
      readMessage: vi.fn(),
      readAttachment: vi.fn(),
      close: vi.fn().mockResolvedValue(true),
    };
    const options = { profile: profile(fixture.root), openConnector: async () => connector };
    const start = () => startSjtuImapRead(fixture.deps, fixture.services.inbox, fixture.actor, fixture.root, options);

    await expect(start()).rejects.toMatchObject({ code: "account_subject_mismatch" });
    expect(connector.listWindow).not.toHaveBeenCalled();
    expect(connector.close).toHaveBeenCalledOnce();
    expect(fixture.store.read((tx) => tx.findAccount(ACCOUNT_ID))).toBeUndefined();

    const session = await start();
    try {
      expect(connector.listWindow).toHaveBeenCalledExactlyOnceWith({
        after_epoch_seconds: Date.parse(options.profile.window_start) / 1000,
        before_epoch_seconds: Date.parse(options.profile.window_end) / 1000,
        max_messages: 1, label_ids: ["INBOX"],
      });
      expect(fixture.store.read((tx) => tx.findAccount(ACCOUNT_ID))).toMatchObject({
        connector_id: SJTU_IMAP_CONNECTOR_ID, state: "active",
      });
      expect(session.attachmentSource.allowedInboxItemIds?.size).toBe(0);
      expect(connector.readAttachment).not.toHaveBeenCalled();
    } finally {
      await session.close();
    }
    expect(connector.close).toHaveBeenCalledTimes(2);
  } finally {
    fixture.cleanup();
  }
});

it("已有账户主体不符或暂停时不会打开连接器", async () => {
  const fixture = new Harness();
  try {
    const accounts = new AccountService(fixture.deps, SJTU_IMAP_CONNECTOR_ID);
    const account = accounts.connectDeclaredEmail(fixture.actor, {
      account_id: ACCOUNT_ID, subject: READER, connector_id: SJTU_IMAP_CONNECTOR_ID,
      confirmation: "CONFIRM_MY_ACCOUNT",
    });
    const openConnector = vi.fn();
    const start = (username: string) => startSjtuImapRead(
      fixture.deps, fixture.services.inbox, fixture.actor, fixture.root,
      { profile: { ...profile(fixture.root), username }, openConnector },
    );
    await expect(start("another@example.test")).rejects.toMatchObject({ code: "account_subject_mismatch" });
    fixture.store.transaction((tx) => {
      tx.updateAccount(pauseAccount(account, account.revision, fixture.clock.now()), account.revision);
    });
    await expect(start(READER)).rejects.toMatchObject({ code: "account_paused" });
    expect(openConnector).not.toHaveBeenCalled();
  } finally {
    fixture.cleanup();
  }
});

it("联合 SMTP 预览要求已有的同一邮箱，缺少账户或主体不同均不连接 IMAP", async () => {
  const fixture = new Harness();
  try {
    const openConnector = vi.fn();
    const start = () => startSjtuImapRead(
      fixture.deps, fixture.services.inbox, fixture.actor, fixture.root,
      { profile: profile(fixture.root), openConnector }, true,
    );
    await expect(start()).rejects.toMatchObject({ code: "precondition_failed" });
    new AccountService(fixture.deps, SMTP_SJTU_MANIFEST.connector_id).connectDeclaredEmail(fixture.actor, {
      account_id: ACCOUNT_ID, subject: "other@example.test", connector_id: SMTP_SJTU_MANIFEST.connector_id,
      confirmation: "CONFIRM_MY_ACCOUNT",
    });
    await expect(start()).rejects.toMatchObject({ code: "account_subject_mismatch" });
    expect(openConnector).not.toHaveBeenCalled();
  } finally {
    fixture.cleanup();
  }
});

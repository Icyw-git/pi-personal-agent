import { createHash } from "node:crypto";
import { SJTU_IMAP_CONNECTOR_ID } from "../adapters/imap/imapReadConnector.js";
import { SMTP_SJTU_MANIFEST } from "../adapters/smtp/smtpSendConnector.js";
import { AccountService } from "../application/accountService.js";
import { EmailReadService } from "../application/emailReadService.js";
import type { InboxService } from "../application/inboxService.js";
import type { MobileEmailAttachmentSource } from "../application/storedEmailAttachmentService.js";
import type { ApplicationDeps } from "../application/support.js";
import type { LocalWorkbenchActor } from "../contracts/common.js";
import { AppError } from "../contracts/errors.js";
import { assertAccountUsable, normalizeEmailAddress } from "../domain/action.js";
import type { EmailAttachmentReader, EmailReadConnector } from "../ports/emailReadConnector.js";
import type { SecretStore } from "../ports/secretStore.js";
import { createSjtuImapConnector, loadR6ImapConfig, windowEpochSeconds, type R6ImapConfig } from "./r6Imap.js";
import { assertPrivateLocation, comparablePath } from "./r6Shared.js";
import { readPasswordHidden, type HiddenInput, type HiddenOutput } from "./ttyPassword.js";

type SjtuImapConnector = EmailReadConnector & EmailAttachmentReader & {
  close(): Promise<boolean>;
};

export interface SjtuImapLaunchOptions {
  readonly profile: R6ImapConfig;
  readonly openConnector: () => Promise<SjtuImapConnector>;
}

export class SjtuImapPasswordStore {
  private readonly target: string;

  constructor(private readonly secrets: SecretStore, private readonly profile: R6ImapConfig) {
    const identity = [comparablePath(profile.data_root), profile.account_id, normalizeEmailAddress(profile.username)];
    const digest = createHash("sha256").update(JSON.stringify(identity)).digest("hex");
    this.target = `credential:sjtu_imap_${digest}`;
  }

  load(): Promise<string | null> {
    return this.secrets.get(this.target);
  }

  async verifyAndSave(
    password: string,
    open: (profile: R6ImapConfig, password: string) => SjtuImapConnector = createSjtuImapConnector,
  ): Promise<void> {
    if (password === "") throw new AppError("invalid_request", "请输入 jAccount 密码");
    const connector = open(this.profile, password);
    let closed: boolean;
    try {
      const subject = await connector.readSubject();
      if (normalizeEmailAddress(subject.email_address) !== normalizeEmailAddress(this.profile.username)) {
        throw new AppError("account_subject_mismatch");
      }
    } finally {
      closed = await connector.close();
    }
    if (!closed) throw new AppError("shutdown_degraded");
    await this.secrets.set(this.target, password);
  }

  remove(): Promise<boolean> {
    return this.secrets.delete(this.target);
  }
}

function hostReadWindow(profile: R6ImapConfig, hostDataRoot: string) {
  if (comparablePath(assertPrivateLocation(profile.data_root)) !==
      comparablePath(assertPrivateLocation(hostDataRoot))) {
    throw new AppError("invalid_request", "SJTU IMAP 配置必须使用当前工作台的数据根");
  }
  return windowEpochSeconds(profile);
}

export function readSjtuImapLaunchOptions(
  args: readonly string[],
  hostDataRoot: string,
  terminal?: { readonly input: HiddenInput; readonly output: HiddenOutput },
  secrets?: SecretStore,
): SjtuImapLaunchOptions {
  const [path] = args;
  if (args.length !== 1 || path === undefined || path.startsWith("-")) {
    throw new AppError("invalid_request", "用法为 --sjtu-imap-read <r6-profile.json>");
  }
  const profile = loadR6ImapConfig(assertPrivateLocation(path));
  hostReadWindow(profile, hostDataRoot);
  return {
    profile,
    openConnector: async () => {
      const passwordStore = secrets === undefined ? undefined : new SjtuImapPasswordStore(secrets, profile);
      const saved = passwordStore === undefined ? null : await passwordStore.load();
      const password = saved ?? await readPasswordHidden(
        "SJTU jAccount 密码（隐藏输入，本次工作台会话使用）：",
        terminal?.input,
        terminal?.output,
      );
      return createSjtuImapConnector(profile, password);
    },
  };
}

export interface HostSjtuImapRead {
  readonly attachmentSource: MobileEmailAttachmentSource;
  readonly close: () => Promise<void>;
}

/** Import one configured window, then expose just its original attachments for this host session. */
export async function startSjtuImapRead(
  deps: ApplicationDeps,
  inbox: InboxService,
  actor: LocalWorkbenchActor,
  hostDataRoot: string,
  options: SjtuImapLaunchOptions,
  smtpPreview = false,
): Promise<HostSjtuImapRead> {
  const { profile, openConnector } = options;
  const { afterEpochSeconds, beforeEpochSeconds } = hostReadWindow(profile, hostDataRoot);
  const expectedSubject = normalizeEmailAddress(profile.username);
  const connectorId = smtpPreview ? SMTP_SJTU_MANIFEST.connector_id : SJTU_IMAP_CONNECTOR_ID;
  const account = deps.store.read((tx) => {
    const current = tx.findAccount(profile.account_id);
    if (current === undefined) {
      if (smtpPreview) throw new AppError("precondition_failed", "需要先登记同一邮箱的 SMTP 账户");
      return undefined;
    }
    if (current.service !== "email" || current.connector_id !== connectorId) {
      throw new AppError("precondition_failed", "本地账户已绑定其他连接器");
    }
    assertAccountUsable(current, current.subject_ref, current.consent_version);
    const subject = tx.getObject(current.subject_ref).content;
    if (normalizeEmailAddress(subject) !== expectedSubject) {
      throw new AppError("account_subject_mismatch");
    }
    return current;
  });

  const connector = await openConnector();
  try {
    const summary = await new EmailReadService({ deps, connector, inbox }).readWindow(actor, {
      account_id: profile.account_id,
      expected_subject: profile.username,
      after_epoch_seconds: afterEpochSeconds,
      before_epoch_seconds: beforeEpochSeconds,
      max_messages: profile.max_messages,
      label_ids: ["INBOX"],
    });
    if (summary.stopped) throw new AppError(summary.stop_code ?? "connector_unavailable");
    if (account === undefined) {
      new AccountService(deps, SJTU_IMAP_CONNECTOR_ID).connectDeclaredEmail(actor, {
        account_id: profile.account_id,
        subject: profile.username,
        connector_id: SJTU_IMAP_CONNECTOR_ID,
        confirmation: "CONFIRM_MY_ACCOUNT",
      });
    }
    const allowedInboxItemIds = new Set(summary.inbox_item_ids);
    return {
      attachmentSource: {
        accountId: profile.account_id,
        allowedInboxItemIds,
        connector: {
          attachmentSizeKind: "transfer",
          readSubject: (signal) => connector.readSubject(signal),
          readAttachment: async (request) => {
            if (request.account_id !== profile.account_id) throw new AppError("scope_denied");
            deps.store.read((tx) => {
              if (account !== undefined) {
                assertAccountUsable(tx.findAccount(profile.account_id), account.subject_ref, account.consent_version);
              }
              const item = tx.findInboxItemByExternalKey(request.account_id, request.remote_message_id);
              if (item === undefined || !allowedInboxItemIds.has(item.inbox_item_id)) {
                throw new AppError("scope_denied");
              }
            });
            return connector.readAttachment(request);
          },
        },
      },
      close: async () => {
        if (!await connector.close()) throw new AppError("shutdown_degraded");
      },
    };
  } catch (error) {
    await connector.close();
    throw error;
  }
}

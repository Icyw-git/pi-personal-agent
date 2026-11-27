import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import { expect, it, vi } from "vitest";
import {
  ImapReadConnector,
  type ImapClient,
} from "../../src/adapters/imap/imapReadConnector.js";
import { EmailReadService } from "../../src/application/emailReadService.js";
import { RetentionPlanner } from "../../src/application/retentionPlanner.js";
import { loadR6ImapConfig, windowEpochSeconds } from "../../src/entries/r6Imap.js";
import { escapeHtml, writeView } from "../../src/entries/r6View.js";
import { createHarness } from "../support/harness.js";

const ACCOUNT = "gate05-synthetic";
const READER = "gate05-reader@example.test";
const SENDER = "gate05-sender@example.test";
const UID_VALIDITY = 451n;
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1_000;

const FIRST = {
  uid: 11,
  observedAt: "2026-11-12T16:00:00.000Z",
  subject: "GATE-05 at the start of the window",
  body: "GATE-05 first synthetic body",
};
const LAST = {
  uid: 12,
  observedAt: "2026-11-13T15:59:59.000Z",
  subject: "GATE-05 just before the end",
  body: "GATE-05 second synthetic body & <b>plain text</b>",
};
const OUTSIDE = {
  uid: 13,
  observedAt: "2026-11-13T16:00:00.000Z",
  subject: "GATE-05 excluded at the end of the window",
  body: "GATE-05 outside the approved window",
};

function syntheticClient() {
  const source = new Map([FIRST, LAST, OUTSIDE].map((message) => [message.uid, message]));
  const plain = { part: "1", type: "text/plain" };
  return {
    authenticated: true,
    connect: vi.fn(async () => {}),
    logout: vi.fn(async () => {}),
    mailboxOpen: vi.fn(async () => ({
      path: "INBOX", uidValidity: UID_VALIDITY, readOnly: true, exists: source.size,
    })),
    search: vi.fn(async () => [...source.keys()]),
    fetchAll: vi.fn(async (uids: readonly number[]) => uids.map((uid) => ({
      uid, internalDate: source.get(uid)?.observedAt,
    }))),
    fetchOne: vi.fn<ImapClient["fetchOne"]>(async (uid) => {
      const message = source.get(uid);
      if (message === undefined) return false;
      return {
        uid,
        internalDate: message.observedAt,
        envelope: { from: [{ address: SENDER }], subject: message.subject },
        bodyStructure: uid === LAST.uid
          ? {
            type: "multipart/mixed",
            childNodes: [plain, {
              part: "2",
              type: "application/pdf",
              disposition: "attachment",
              dispositionParameters: { filename: "synthetic.pdf" },
              size: 42,
            }],
          }
          : plain,
      };
    }),
    download: vi.fn<ImapClient["download"]>(async (uid) => {
      const message = source.get(uid);
      return message === undefined ? undefined : {
        meta: { contentType: "text/plain" },
        content: Readable.from([message.body]),
      };
    }),
  } satisfies ImapClient;
}

it("GATE-05 reconciles a synthetic IMAP window with the local view and seven-day retention preview", async () => {
  const client = syntheticClient();
  const connector = new ImapReadConnector({ client, username: READER });
  const h = createHarness();
  try {
    const configPath = join(h.root, "synthetic-imap.json");
    writeFileSync(configPath, JSON.stringify({
      data_root: h.root,
      account_id: ACCOUNT,
      username: READER,
      window_start: "2026-11-13T00:00:00+08:00",
      window_end: "2026-11-14T00:00:00+08:00",
      max_messages: 2,
    }), "utf8");
    const config = loadR6ImapConfig(configPath);
    const window = windowEpochSeconds(config);
    const { inbox } = h.services;
    const read = new EmailReadService({ deps: h.deps, connector, inbox });
    const summary = await read.readWindow(h.actor, {
      account_id: config.account_id,
      expected_subject: config.username,
      after_epoch_seconds: window.afterEpochSeconds,
      before_epoch_seconds: window.beforeEpochSeconds,
      max_messages: config.max_messages,
      label_ids: ["INBOX"],
    });
    expect(summary).toMatchObject({
      listed: 2, imported: 2, attachment_count: 1, truncated: false, stopped: false,
    });
    expect(await connector.close()).toBe(true);
    expect(client.mailboxOpen).toHaveBeenCalledExactlyOnceWith("INBOX", { readOnly: true });
    expect(client.logout).toHaveBeenCalledOnce();
    expect(client.fetchOne.mock.calls.map(([uid]) => uid)).toEqual([LAST.uid, FIRST.uid]);
    expect(client.download.mock.calls.map(([uid, part, options]) => [uid, part, options.uid]))
      .toEqual([[LAST.uid, "1", true], [FIRST.uid, "1", true]]);

    const items = h.store.read((tx) => tx.listInboxItems());
    expect(items).toHaveLength(2);
    const contents = [LAST, FIRST].map((message) => {
      const sourceId = `${UID_VALIDITY}:${message.uid}`;
      const item = items.find((candidate) => candidate.source.source_id === sourceId);
      expect(item).toMatchObject({
        account_id: ACCOUNT, state: "received", sensitivity: "private",
      });
      if (item === undefined) throw new Error("Imported synthetic message is missing");
      const content = h.store.read((tx) => tx.getObject(item.content_ref).content);
      expect(content.split("\n---\n")).toEqual([
        expect.stringContaining(
          `message_id: ${sourceId}\nthread_id: (none)\ndate: ${message.observedAt}\nfrom: ${SENDER}\nsubject: ${message.subject}`,
        ),
        message.body,
      ]);
      return { item, content };
    });
    const [processed] = contents;
    if (processed === undefined) throw new Error("Expected an imported item to process");
    expect(processed.content).toContain("attachment: synthetic.pdf (application/pdf, 42 bytes; not downloaded)");

    const { inbox_item: reviewed } = inbox.triage(h.actor, {
      inbox_item_id: processed.item.inbox_item_id,
      expected_revision: processed.item.revision,
    });
    inbox.dismiss(h.actor, {
      inbox_item_id: reviewed.inbox_item_id,
      expected_revision: reviewed.revision,
    });
    const planner = new RetentionPlanner(h.deps);
    h.clock.advanceMs(SEVEN_DAYS_MS);
    expect(planner.plan(h.actor).classes).toContainEqual(expect.objectContaining({
      class: "inbox_items", retention_days: 7, eligible: 0,
    }));
    h.clock.advanceMs(1);
    const retention = planner.plan(h.actor);
    expect(retention.delete_supported).toBe(false);
    expect(retention.classes).toContainEqual(expect.objectContaining({
      class: "inbox_items", retention_days: 7, eligible: 1,
      oldest_at: processed.item.received_at,
    }));
    expect(h.store.read((tx) => tx.countInboxItems())).toBe(2);
    h.store.close();

    const dbPath = join(config.data_root, "private-domain.sqlite");
    const dbDigest = () => createHash("sha256").update(readFileSync(dbPath)).digest("hex");
    const beforeView = dbDigest();
    const view = writeView({ configPath, now: h.clock.now() });
    expect(view).toMatchObject({
      items: 2, total_items: 2, network_attempted: false, content_printed: false,
    });
    expect(dbDigest()).toBe(beforeView);
    const html = readFileSync(view.output_path, "utf8");
    for (const { content } of contents) expect(html).toContain(`<pre>${escapeHtml(content)}</pre>`);
    expect(html).toContain("&amp; &lt;b&gt;plain text&lt;/b&gt;");
    expect(html).not.toContain("<b>plain text</b>");
    expect(html).not.toContain(OUTSIDE.subject);

    const safeOutput = JSON.stringify({ summary, retention, view, logs: h.logLines });
    for (const value of [READER, SENDER, FIRST.subject, FIRST.body, LAST.subject, LAST.body, OUTSIDE.body]) {
      expect(safeOutput).not.toContain(value);
    }
  } finally {
    await connector.close();
    h.cleanup();
  }
  expect(existsSync(h.root)).toBe(false);
});

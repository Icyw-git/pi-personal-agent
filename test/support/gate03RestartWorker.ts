/** Runs the normal mobile handler on a disposable domain store across process lifetimes. */
import assert from "node:assert/strict";
import { once } from "node:events";
import { realpathSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname } from "node:path";
import type { DeviceId, PlanId } from "../../src/contracts/ids.js";
import type { MobileAgentRequestView } from "../../src/contracts/mobile.js";

const [dataRoot] = process.argv.slice(2);
const send = process.send?.bind(process);
if (send === undefined || dataRoot === undefined || realpathSync(dataRoot) !== dataRoot ||
    dirname(dataRoot) !== realpathSync(tmpdir()) || !basename(dataRoot).startsWith("pi-gate03-restart-")) {
  throw new Error("expected a disposable GATE-03 test store and IPC parent");
}
const input = once(process, "message");
registerHooks({
  resolve(specifier, context, nextResolve) {
    const source = context.parentURL?.endsWith(".ts") && specifier.startsWith(".") && specifier.endsWith(".js");
    return nextResolve(source ? specifier.slice(0, -3) + ".ts" : specifier, context);
  },
});

const { FakeEmailConnector, FAKE_EMAIL_MANIFEST } = await import("../../src/adapters/fake/fakeEmailConnector.js");
const { FakePasskeyAuthenticator } = await import("../../src/adapters/fake/fakePasskeyAuthenticator.js");
const { FakeNotificationChannel } = await import("../../src/adapters/fake/fakeNotificationChannel.js");
const { Es256WebAuthnVerifier } = await import("../../src/adapters/webauthn/webAuthnVerifier.js");
const { ConnectorRegistry } = await import("../../src/application/connectorRegistry.js");
const { applyControlCommand } = await import("../../src/application/controlPlane.js");
const {
  createActionCenter, createMobileAgentRequestService, createMobileHttpHandler, createMobileServices,
  createRuntimeServices, createServices, createWorkbenchServices,
} = await import("../../src/application/services.js");
const { SchedulerService } = await import("../../src/application/schedulerService.js");
const { TailscaleMobileAccess } = await import("../../src/application/tailscaleMobileAccess.js");
const { DEFAULT_STORE_LIMITS } = await import("../../src/contracts/common.js");
const { MOBILE_CSRF_HEADER } = await import("../../src/contracts/mobileHttp.js");
const { CryptoIdGenerator } = await import("../../src/infrastructure/cryptoIds.js");
const { openPrivateDomainStore } = await import("../../src/infrastructure/sqlite/domainStore.js");
const { NullSafeLogger } = await import("../../src/ports/logger.js");

const ORIGIN = "https://workbench.example.test:8443";
const RP_ID = "workbench.example.test";
const LOGIN = "/mobile/tailscale/session";
const BODY = "GATE03-SYNTHETIC-PROCESS-RESTART";
const PEER = { node_id: "gate03-synthetic-restart-phone", user_id: "7123" };
const ACTOR = { actor_id: "gate03-restart-test", surface: "local_workbench", verified: true } as const;
const clock = { now: () => "2026-11-20T00:00:00.000Z" };
const logger = new NullSafeLogger();

interface Session {
  cookie: string;
  csrf: string;
}
interface Receipt {
  receipt_id: string;
  operation_id: string;
  execution_state: string;
  verification: string;
}
interface Carry {
  planId: PlanId;
  deviceId: DeviceId;
  session: Session;
  execute: { expected_revision: number; approval_id: string };
  receipt: Receipt;
  acceptedOperation: string;
}
interface CodexCarry {
  deviceId: DeviceId;
  session: Session;
  id: string;
  clientId: string;
}
export type RecoveryPhase = { phase: "initial" } | { phase: "codex-initial" }
  | { phase: "reopen" | "revoked"; carry: Carry }
  | { phase: "codex-reopen"; carry: CodexCarry };

const [message] = await input as [RecoveryPhase];
const store = openPrivateDomainStore({ dataRoot, clock, logger });
const deps = { store, clock, logger, ids: new CryptoIdGenerator(), limits: DEFAULT_STORE_LIMITS };
const connector = new FakeEmailConnector({
  sendSteps: [{ kind: "accepted_response_lost" }],
  ...(message.phase === "reopen" ? { querySteps: [{ kind: "found" }] } : {}),
});
const services = createServices(deps);
const center = createActionCenter({
  deps, connector, registry: new ConnectorRegistry([FAKE_EMAIL_MANIFEST]), channel: new FakeNotificationChannel(),
});
const verifier = new Es256WebAuthnVerifier();
const unlockCode = "gate03-synthetic-restart-unlock";
const { workbench, deviceApprovals, mobileLedger } = createWorkbenchServices({
  deps, services, actionCenter: center, unlockCode,
  scheduler: new SchedulerService({ deps, inbox: services.inbox, profiles: [] }),
  passkeyAuthenticator: new FakePasskeyAuthenticator({ rootKey: unlockCode }),
  webauthnVerifier: verifier, webauthnOrigin: ORIGIN, webauthnRpId: RP_ID,
});

function pair(): DeviceId {
  workbench.openSession(ACTOR, { code: unlockCode });
  const ticket = workbench.beginDevicePairing(ACTOR, { label: "synthetic restart phone" });
  const device = workbench.completeTailscalePairing(ACTOR, {
    pairing_id: ticket.pairing_id, code: ticket.pairing_code, node_id: PEER.node_id,
  }, PEER);
  workbench.lockSession(ACTOR);
  return device.device_id;
}

function prepare() {
  center.accounts.connectSynthetic(ACTOR, { account_id: "synthetic_gate03", subject: "sender@example.test", connector_id: "fake-email" });
  const { view } = center.actions.prepare(ACTOR, {
    account_id: "synthetic_gate03", to: ["recipient@example.test"], subject: "GATE-03 synthetic restart",
    body: BODY, visibility: "private", expires_in_ms: 600_000,
  });
  return { planId: view.plan.plan_id, deviceId: pair() };
}

function createPhone(
  deviceId: DeviceId,
  pagePath: string,
  agentRequests?: ReturnType<typeof createMobileAgentRequestService>,
) {
  const mobile = createMobileServices({ deps, verifier, origin: ORIGIN, rpId: RP_ID });
  const handler = createMobileHttpHandler({
    services: mobile, tailscale: new TailscaleMobileAccess(deps, mobile.http, ORIGIN, deviceId, PEER),
    deviceApprovals, drafts: center.drafts, ledger: mobileLedger, review: services.review, agentRequests,
  });
  const call = (path: string, session?: Session, body?: object, peer = PEER) => handler.handle(
    new Request(ORIGIN + path, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        origin: ORIGIN, "sec-fetch-site": "same-origin",
        ...(session ? { cookie: session.cookie, [MOBILE_CSRF_HEADER]: session.csrf } : {}),
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }), peer,
  );
  async function logIn(): Promise<Session> {
    const login = await call(LOGIN, undefined, {});
    assert.equal(login.status, 200);
    const cookie = login.headers.get("set-cookie")?.split(";", 1)[0];
    assert.ok(cookie !== undefined && cookie.startsWith("__Host-pi_mobile="));
    const page = await call(pagePath, { cookie, csrf: "" });
    assert.equal(page.status, 200);
    return { cookie, csrf: meta(await page.text(), "pi-csrf") };
  }
  return { call, logIn };
}

function meta(page: string, name: string): string {
  const value = page.match(new RegExp(`name="${name}" content="([^"]+)"`, "u"))?.[1];
  assert.ok(value, `fixture page is missing ${name}`);
  return value;
}

async function runEmail(message: Extract<RecoveryPhase, { carry: Carry }> | { phase: "initial" }) {
  const { planId, deviceId } = message.phase === "initial" ? prepare() : message.carry;
  const planPath = `/mobile/plans/${planId}`;
  const { call, logIn } = createPhone(deviceId, `${planPath}/page`);
  async function receipt(session: Session): Promise<Receipt> {
    const response = await call(planPath, session);
    assert.equal(response.status, 200);
    const loaded = await response.json() as { plan: { plan_id: string; view: { receipt: Receipt } } };
    assert.equal(loaded.plan.plan_id, planId);
    return loaded.plan.view.receipt;
  }

  if (message.phase === "initial") {
    const session = await logIn();
    const preview = await call(`${planPath}/page`, session);
    assert.ok((await preview.text()).includes(BODY));
    const challenge = await call(`${planPath}/challenge`, session, {});
    assert.equal(challenge.status, 200);
    const { preview: approval } = await challenge.json() as {
      preview: { challenge_id: string; plan_revision: number; confirmation: string };
    };
    assert.equal((await call(`${planPath}/approve`, session, {
      challenge_id: approval.challenge_id, expected_revision: approval.plan_revision, confirmation: approval.confirmation,
    })).status, 200);
    assert.equal(connector.sendCount, 0);
    const approved = await (await call(`${planPath}/page`, session)).text();
    const execute = { expected_revision: Number(meta(approved, "pi-plan-revision")), approval_id: meta(approved, "pi-approval-id") };
    assert.equal((await call(`${planPath}/dispatch`, session, execute)).status, 200);
    const firstReceipt = await receipt(session);
    assert.equal(firstReceipt.execution_state, "unknown");
    assert.equal(firstReceipt.verification, "inconclusive");
    assert.equal(connector.sendCount, 1);
    assert.equal(connector.queryCount, 0);
    const acceptedOperation = connector.sent[0]?.operation_id;
    assert.equal(acceptedOperation, firstReceipt.operation_id);
    assert.ok(acceptedOperation);
    const carry: Carry = { planId, deviceId, session, execute, receipt: firstReceipt, acceptedOperation };
    return { carry, sends: connector.sendCount, queries: connector.queryCount };
  }

  const { carry } = message;
  if (message.phase === "revoked") {
    assert.equal((await call(LOGIN, undefined, {})).status, 403);
    assert.equal((await call(planPath, carry.session)).status, 403);
    assert.equal((await call(`${planPath}/dispatch`, carry.session, carry.execute)).status, 403);
    const stored = store.read((tx) => tx.findReceiptByPlan(carry.planId));
    assert.equal(stored?.receipt_id, carry.receipt.receipt_id);
    assert.equal(stored?.operation_id, carry.acceptedOperation);
    assert.equal(stored?.verification, "verified");
    return { revokedAfterRestart: true, sends: connector.sendCount, queries: connector.queryCount };
  }

  const refused = await call(planPath, carry.session);
  assert.equal(refused.status, 401);
  assert.ok(!(await refused.text()).includes(BODY));
  assert.equal((await call(`${planPath}/dispatch`, carry.session, carry.execute)).status, 401);
  assert.equal((await call(LOGIN, undefined, {}, { ...PEER, node_id: "another-synthetic-phone" })).status, 403);
  const session = await logIn();
  assert.ok(session.cookie !== carry.session.cookie, "restarting must issue a fresh cookie");
  assert.deepEqual(await receipt(session), carry.receipt);
  const recoveryPage = await (await call(`${planPath}/page`, session)).text();
  assert.ok(recoveryPage.includes("执行结果尚未确认"), "expected the original unknown receipt");
  assert.ok(!/id="pi-(?:approve|dispatch|return)"/u.test(recoveryPage), "unknown result must offer read-only work");
  assert.equal((await call(`${planPath}/dispatch`, session, carry.execute)).status, 409);
  assert.equal(connector.queryCount, 0);
  assert.equal((await call("/mobile/ledger/reconcile", session, { ledger: "email_action", record_id: planId })).status, 200);
  assert.equal(connector.queryCount, 1);
  assert.equal(connector.queries[0]?.operation_id, carry.acceptedOperation);
  const reconciled = await receipt(session);
  assert.equal(reconciled.receipt_id, carry.receipt.receipt_id);
  assert.equal(reconciled.operation_id, carry.receipt.operation_id);
  assert.equal(reconciled.execution_state, "succeeded");
  assert.equal(reconciled.verification, "verified");
  assert.equal(store.transaction((tx) => applyControlCommand(deps, tx, "device.revoke", {
    kind: "device", id: deviceId,
  }, clock.now())).kind, "applied");
  assert.equal((await call(planPath, session)).status, 403);
  return { recovered: true, sends: connector.sendCount, queries: connector.queryCount };
}

async function runCodex(message: Extract<RecoveryPhase, { phase: "codex-initial" | "codex-reopen" }>, root: string) {
  const { createCodexAppServerDelegation } = await import("../../src/adapters/codex/appServerDelegation.js");
  const { AgentDelegationService } = await import("../../src/application/agentDelegationService.js");
  const { SUGGEST_AGENT_DELEGATION } = await import("../../src/application/privateDelegationAgentTools.js");
  const { FakeLaneSessionFactory } = await import("./fakeLane.js");
  const phase = message.phase;
  const snapshot = { snapshot_id: "synthetic-restart", snapshot_label: "合成仓库", files: [{ path: "report.ts", lines: 8 }] };
  const selection = { executor: "codex", model: "synthetic-model", effort: "high", session: { mode: "new" } };
  const answer = { answer: "已查到原轮次的合成结果。", sources: [{ path: "report.ts", line: 4 }] };
  const thread = "synthetic-restart-thread";
  const turn = "synthetic-original-turn";
  const requests: string[] = [];
  let clientId: string | undefined;
  const runner = await createCodexAppServerDelegation({
    profileId: "codex-restart-test", permissionProfile: "synthetic-readonly",
    snapshotRoots: new Map([[snapshot.snapshot_id, root]]),
    rpc: {
      notify() {},
      async request(method, params) {
        switch (method) {
          case "initialize": return {};
          case "permissionProfile/list": return { data: [{ id: "synthetic-readonly", allowed: true }] };
          case "model/list": return { data: [{ model: selection.model, supportedReasoningEfforts: [{ reasoningEffort: selection.effort }] }] };
        }
        requests.push(method);
        if (message.phase === "codex-initial") {
          if (method === "thread/start") return {
            thread: { id: thread }, model: selection.model, activePermissionProfile: { id: "synthetic-readonly" },
            runtimeWorkspaceRoots: [root], approvalPolicy: "never",
          };
          assert.equal(method, "turn/start");
          assert.equal(params.threadId, thread);
          assert.equal(params.effort, selection.effort);
          assert.ok(typeof params.clientUserMessageId === "string");
          clientId = params.clientUserMessageId;
          throw new Error("synthetic lost Codex acknowledgement");
        }
        assert.equal(params.threadId, thread);
        if (method === "thread/turns/list") return { data: [{ id: turn, status: "completed" }] };
        assert.equal(method, "thread/items/list");
        if (params.turnId === undefined) return { data: [
          { turnId: "synthetic-other-turn", item: { type: "userMessage", clientId: "different-request" } },
          { turnId: turn, item: { type: "userMessage", clientId: message.carry.clientId } },
        ] };
        assert.equal(params.turnId, turn);
        return { data: [{ turnId: turn, item: { type: "agentMessage", text: JSON.stringify(answer) } }] };
      },
    },
  });
  const sessions = new FakeLaneSessionFactory();
  sessions.privatePrompt = async (_input, session) => {
    const suggest = session.tools.find(({ name }) => name === SUGGEST_AGENT_DELEGATION);
    assert.ok(suggest);
    await suggest.execute("synthetic-suggestion", {
      executor: "codex", model: "synthetic-model", effort: "high",
      snapshot_id: snapshot.snapshot_id, brief: "读合成报告并引用来源。",
      reason: "需要在演练快照中核对。",
    });
    session.commit("请确认委派。");
    session.finish(false);
  };
  const delegation = new AgentDelegationService(deps, [runner]);
  const agentRequests = createMobileAgentRequestService({
    deps, conversation: createRuntimeServices(deps, sessions).conversation,
    delegation: { service: delegation, snapshots: [snapshot] },
  });
  const requestId = "request_codex_restart";
  const path = `/mobile/agent/${requestId}`;
  const deviceId = message.phase === "codex-initial" ? pair() : message.carry.deviceId;
  const { call, logIn } = createPhone(deviceId, "/mobile/agent/page", agentRequests);
  async function view(session: Session) {
    const response = await call(path, session);
    assert.equal(response.status, 200);
    const { request } = await response.json() as { request: MobileAgentRequestView };
    assert.equal(request.request_id, requestId);
    assert.equal(request.delegations?.length, 1);
    return request.delegations![0]!;
  }
  if (phase === "codex-initial") {
    const session = await logIn();
    assert.equal((await call("/mobile/agent", session, { request_id: requestId, input: "核对合成报告。" })).status, 200);
    assert.match(await (await call(`${path}/events`, session)).text(), /请确认委派/u);
    const { id, state } = await view(session);
    assert.equal(state, "proposed");
    assert.deepEqual(requests, []);
    assert.equal((await call(`${path}/delegation/start`, session, { id, selection })).status, 200);
    assert.equal((await view(session)).state, "unknown");
    assert.ok(clientId);
    const carry: CodexCarry = { deviceId, session, id, clientId };
    assert.deepEqual(requests, ["thread/start", "turn/start"]);
    return { carry, starts: 1 };
  }

  const { carry } = message;
  assert.equal((await call(path, carry.session)).status, 401);
  const session = await logIn();
  const pending = await view(session);
  assert.equal(pending.id, carry.id);
  assert.equal(pending.state, "unknown");
  const original = await (await call(`${path}/page`, session)).text();
  assert.match(original, /查询启动结果/u);
  assert.deepEqual(requests, []);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    assert.equal((await call(`${path}/delegation/reconcile`, session, { id: carry.id })).status, 200);
  }
  assert.equal((await call(`${path}/delegation/start`, session, { id: carry.id, selection })).status, 200);
  const restored = await view(session);
  assert.equal(restored.id, carry.id);
  assert.equal(restored.state, "completed");
  const page = await (await call(`${path}/page`, session)).text();
  assert.ok(page.includes(answer.answer));
  assert.match(page, /report\.ts · 第 4 行/u);
  assert.ok(!page.includes(thread) && !page.includes(turn) && !page.includes(carry.clientId));
  assert.deepEqual(requests, ["thread/items/list", "thread/turns/list", "thread/items/list"]);
  return { recovered: true, starts: 0, lookups: requests.length };
}

try {
  const result = message.phase === "codex-initial" || message.phase === "codex-reopen"
    ? await runCodex(message, dataRoot)
    : await runEmail(message);
  await new Promise<void>((resolve, reject) => send(result, (error: Error | null) => error ? reject(error) : resolve()));
} finally {
  store.close();
  process.disconnect?.();
}

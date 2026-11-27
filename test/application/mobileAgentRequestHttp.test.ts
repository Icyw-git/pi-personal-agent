import { join } from "node:path";
import { createHash, randomUUID, webcrypto } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Script } from "node:vm";
import { Es256WebAuthnVerifier } from "../../src/adapters/webauthn/webAuthnVerifier.js";
import { readPrivateArchive } from "../../src/adapters/documents/zipArchive.js";
import { MOBILE_APP_SCRIPT } from "../../src/application/mobileAppScript.js";
import { recordMobileAgentFileOutput } from "../../src/application/mobileAgentAttachments.js";
import {
  createMobileAgentRequestService,
  createMobileHttpHandler,
  createMobileServices,
  createRuntimeServices,
  type AgentRuntimeServices,
} from "../../src/application/services.js";
import { actorKey, pairedDeviceActor } from "../../src/application/support.js";
import { TailscaleMobileAccess } from "../../src/application/tailscaleMobileAccess.js";
import { makeDeviceId } from "../../src/contracts/ids.js";
import { MOBILE_UPLOAD_CHUNK_BYTES, MOBILE_UPLOAD_IDLE_MS } from "../../src/contracts/mobileUploads.js";
import {
  MOBILE_AGENT_MAX_IMAGES,
  MOBILE_AGENT_MAX_IMAGE_BYTES,
  MOBILE_AGENT_MAX_TOTAL_IMAGE_BYTES,
} from "../../src/contracts/mobile.js";
import {
  MOBILE_CSRF_HEADER,
  MOBILE_SESSION_TTL_MS,
  MOBILE_VOICE_TRANSCRIPTION_PATH,
} from "../../src/contracts/mobileHttp.js";
import type { LaneRuntimeEvent } from "../../src/ports/laneRunner.js";
import type { MobileAgentRequestStreamEvent } from "../../src/ports/mobileAgentRequest.js";
import type { PrivateImageGenerator } from "../../src/ports/privateImageGenerator.js";
import type { PrivateAudioTranscriber } from "../../src/ports/privateAudioTranscriber.js";
import type { RenderPrivateReport } from "../../src/ports/privateReportWriter.js";
import {
  createHarness,
  TEST_ACTOR,
  TEST_UNLOCK_CODE,
  type Harness,
} from "../support/harness.js";
import { FakeLaneSessionFactory } from "../support/fakeLane.js";
import { syntheticArchive, syntheticArchiveWithImage } from "../support/zipFixtures.js";

const ORIGIN = "https://workbench.pi.local";
const RP_ID = "workbench.pi.local";
const PEER = { node_id: "SYNTHETIC-MOBILE-AGENT-PHONE", user_id: "8123" };
const PRIVATE_CANARY = "CANARY-MOBILE-AGENT-INPUT-91f4";
const RESPONSE_CANARY = "CANARY-MOBILE-AGENT-RESPONSE-18c2";
const SYNTHETIC_PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

interface Fixture {
  readonly harness: Harness;
  readonly factory: FakeLaneSessionFactory;
  readonly runtime: AgentRuntimeServices;
  readonly deviceId: string;
  readonly agentRequests: ReturnType<typeof createMobileAgentRequestService>;
  readonly handler: {
    handle(request: Request): Promise<Response>;
  };
}

const fixtures: Fixture[] = [];

afterEach(async () => {
  while (fixtures.length > 0) {
    const fixture = fixtures.pop();
    await fixture?.runtime.conversation.close();
    fixture?.harness.cleanup();
  }
});

function setup(options: {
  readonly privateImageGenerator?: PrivateImageGenerator | undefined;
  readonly renderPrivatePdfReport?: RenderPrivateReport | undefined;
  readonly privateArchive?: typeof readPrivateArchive | undefined;
  readonly transcribeVoice?: PrivateAudioTranscriber | undefined;
} = {}): Fixture {
  const harness = createHarness({
    webauthnVerifier: new Es256WebAuthnVerifier(),
  });
  const factory = new FakeLaneSessionFactory();
  const runtime = createRuntimeServices(harness.deps, factory);
  const workbench = harness.workbench.workbench;
  workbench.openSession(TEST_ACTOR, { code: TEST_UNLOCK_CODE });
  const pairing = workbench.beginDevicePairing(TEST_ACTOR, {
    label: "Pi 请求测试手机",
  });
  const completion = workbench.completeTailscalePairing(
    TEST_ACTOR,
    {
      pairing_id: pairing.pairing_id,
      code: pairing.pairing_code,
      node_id: PEER.node_id,
    },
    PEER,
  );
  const services = createMobileServices({
    deps: harness.deps,
    verifier: new Es256WebAuthnVerifier(),
    origin: ORIGIN,
    rpId: RP_ID,
  });
  const tailscale = new TailscaleMobileAccess(
    harness.deps,
    services.http,
    ORIGIN,
    completion.device_id,
    PEER,
  );
  const agentRequests = createMobileAgentRequestService({
    deps: harness.deps,
    conversation: runtime.conversation,
    ...(options.privateImageGenerator === undefined
      ? {}
      : { privateImageGenerator: options.privateImageGenerator }),
    renderPrivatePdfReport: options.renderPrivatePdfReport,
  });
  const handler = createMobileHttpHandler({
    services,
    tailscale,
    deviceApprovals: harness.workbench.deviceApprovals,
    drafts: harness.actionCenter.drafts,
    ledger: harness.workbench.mobileLedger,
    review: harness.services.review,
    agentRequests,
    transcribeVoice: options.transcribeVoice,
    ...(options.privateArchive === undefined ? {} : { privateArchive: options.privateArchive }),
  });
  const fixture = {
    harness,
    factory,
    runtime,
    deviceId: completion.device_id,
    agentRequests,
    handler: {
      handle: (request: Request) => handler.handle(request, PEER),
    },
  };
  fixtures.push(fixture);
  return fixture;
}

function request(
  path: string,
  init: {
    readonly method?: string | undefined;
    readonly body?: unknown;
    readonly cookie?: string | undefined;
    readonly csrf?: string | undefined;
    readonly origin?: string | undefined;
    readonly range?: string | undefined;
    readonly ifRange?: string | undefined;
  } = {},
): Request {
  const headers = new Headers();
  if (init.cookie !== undefined) headers.set("cookie", init.cookie);
  if (init.csrf !== undefined) headers.set(MOBILE_CSRF_HEADER, init.csrf);
  if (init.origin !== undefined) headers.set("origin", init.origin);
  if (init.range !== undefined) headers.set("range", init.range);
  if (init.ifRange !== undefined) headers.set("if-range", init.ifRange);
  if (init.body !== undefined) headers.set("content-type", "application/json");
  return new Request(`${ORIGIN}${path}`, {
    method: init.method ?? "GET",
    headers,
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  });
}

function cookieOf(response: Response): string {
  return response.headers.get("set-cookie")?.split(";", 1)[0] ?? "";
}

async function login(fixture: Fixture): Promise<{
  readonly cookie: string;
  readonly csrf: string;
}> {
  const loginResponse = await fixture.handler.handle(
    request("/mobile/tailscale/session", {
      method: "POST",
      origin: ORIGIN,
    }),
  );
  expect(loginResponse.status).toBe(200);
  const cookie = cookieOf(loginResponse);
  const home = await fixture.handler.handle(request("/mobile", { cookie }));
  expect(home.status).toBe(200);
  const csrf = (await home.text()).match(
    /name="pi-csrf" content="([^"]+)"/u,
  )?.[1];
  if (csrf === undefined) throw new Error("missing mobile CSRF token");
  return { cookie, csrf };
}

it("transcribes an authenticated draft recording before any Pi request is created", async () => {
  const transcribe = vi.fn<PrivateAudioTranscriber>(async () => "整理这次小组会议");
  const fixture = setup({ transcribeVoice: transcribe });
  const { cookie, csrf } = await login(fixture);
  const page = await fixture.handler.handle(request("/mobile/agent/page", { cookie }));
  expect(page.headers.get("Permissions-Policy")).toContain("microphone=(self)");
  expect(await page.text()).toContain('id="pi-agent-voice"');
  const record = (token: string | undefined, type = "audio/webm;codecs=opus") => fixture.handler.handle(new Request(
    ORIGIN + MOBILE_VOICE_TRANSCRIPTION_PATH, {
      method: "POST",
      headers: { origin: ORIGIN, cookie, "content-type": type, ...(token === undefined ? {} : { [MOBILE_CSRF_HEADER]: token }) },
      body: "synthetic-audio-clip",
    },
  ));
  expect((await record(undefined)).status).toBe(403);
  expect((await record(csrf, "text/plain")).status).toBe(400);
  expect(transcribe).not.toHaveBeenCalled();
  const reply = await record(csrf);
  expect(reply.status).toBe(200);
  expect(await reply.json()).toEqual({ text: "整理这次小组会议", truncated: false });
  expect(transcribe).toHaveBeenCalledExactlyOnceWith({
    bytes: new TextEncoder().encode("synthetic-audio-clip"), format: "webm", start_ms: 0, duration_ms: 60_000,
  }, expect.any(AbortSignal));
  expect(fixture.factory.openPrivateCalls).toBe(0);
  expect(fixture.harness.store.read((tx) => tx.listMobileAgentRequests())).toEqual([]);
});

function writeSession(
  path: string,
  body: unknown,
  session: { readonly cookie: string; readonly csrf: string },
): Request {
  return request(path, {
    method: "POST",
    body,
    cookie: session.cookie,
    csrf: session.csrf,
    origin: ORIGIN,
  });
}

function writeForm(
  path: string,
  body: FormData,
  session: { readonly cookie: string; readonly csrf: string },
): Request {
  const headers = new Headers();
  headers.set("cookie", session.cookie);
  headers.set(MOBILE_CSRF_HEADER, session.csrf);
  headers.set("origin", ORIGIN);
  return new Request(`${ORIGIN}${path}`, {
    method: "POST",
    headers,
    body,
  });
}

function parseSseEvents(text: string): readonly Record<string, unknown>[] {
  return text
    .split("\n\n")
    .map((block) =>
      block
        .split("\n")
        .find((line) => line.startsWith("data: "))
        ?.slice("data: ".length),
    )
    .filter((data): data is string => data !== undefined)
    .map((data) => JSON.parse(data) as Record<string, unknown>);
}

function createEmailDraft(
  fixture: Fixture,
  overrides: Record<string, unknown> = {},
) {
  const accountId = "synthetic_mobile_agent";
  if (
    fixture.harness.store.read((tx) => tx.findAccount(accountId)) === undefined
  ) {
    fixture.harness.actionCenter.accounts.connectSynthetic(TEST_ACTOR, {
      account_id: accountId,
      subject: "agent@example.test",
      connector_id: "fake-email",
    });
  }
  return fixture.harness.actionCenter.drafts.prepare(TEST_ACTOR, {
    account_id: accountId,
    to: ["recipient@example.test"],
    subject: "GATE-03 合成草稿",
    body: "CANARY-HANDOFF-DRAFT-BODY",
    visibility: "private",
    attachments: [],
    ...overrides,
  });
}

describe("mobile Pi request", () => {
  it("binds manual context compaction to the current device session and original request", async () => {
    const fixture = setup();
    const session = await login(fixture);
    const id = "request_mobile_compact";
    const path = `/mobile/agent/${id}/context/compact`;
    const view = {
      request_id: id,
      input: "合成续问",
      state: "settled",
      created_at: fixture.harness.deps.clock.now(),
      context: { compaction: "compacted" },
    } as const;
    const compact = vi.spyOn(fixture.agentRequests, "compactContext").mockResolvedValue(view);
    const rejected = await fixture.handler.handle(writeSession(path, {}, { ...session, csrf: "wrong" }));
    expect(rejected.status).toBe(403);
    expect(compact).not.toHaveBeenCalled();

    const result = await fixture.handler.handle(writeSession(path, {}, session));
    expect(result.status).toBe(200);
    expect(await result.json()).toEqual({ request: view });
    expect(compact).toHaveBeenCalledExactlyOnceWith(
      pairedDeviceActor(makeDeviceId(fixture.deviceId)), id, {},
    );
  });

  it("页面脚本沿用当前 request_id 并可携带续问父标识", async () => {
    const requestId = "request_mobile_script";
    const parentRequestId = "request_mobile_script_parent";
    const input = {
      value: PRIVATE_CANARY,
    };
    const hiddenId = {
      value: requestId,
    };
    const hiddenParentId = {
      value: parentRequestId,
    };
    const modelOption = {
      checked: true,
      value: "fake-deep",
      getAttribute: (name: string) => {
        if (name === "data-agent-label") return "合成深度";
        if (name === "data-thinking-levels") return "off,high,max";
        if (name === "data-default-thinking-level") return "high";
        return null;
      },
      addEventListener: () => undefined,
    };
    const thinkingOption = {
      checked: true,
      disabled: false,
      value: "max",
      parentElement: { hidden: false },
      addEventListener: () => undefined,
    };
    let click: (() => void) | undefined;
    const button = {
      disabled: false,
      ariaBusy: null as string | null,
      textContent: "发送",
      addEventListener: (event: string, listener: () => void) => {
        if (event === "click") click = listener;
      },
    };
    const status = {
      textContent: "",
      className: "",
      appendChild: () => undefined,
    };
    const fetch = vi.fn(async () => Response.json({
      request: { request_id: requestId },
    }));
    const assign = vi.fn();
    new Script(MOBILE_APP_SCRIPT).runInNewContext({
      document: {
        body: { getAttribute: () => "agent" },
        querySelector: (selector: string) => {
          if (selector === 'meta[name="pi-csrf"]') {
            return { getAttribute: () => "csrf-token-for-test" };
          }
          return null;
        },
        querySelectorAll: (selector: string) => {
          if (selector === '[data-agent-model-option="compose"]') return [modelOption];
          if (selector === '[data-agent-thinking-input="compose"]') return [thinkingOption];
          return [];
        },
        getElementById: (id: string) => {
          switch (id) {
            case "pi-agent-input":
              return input;
            case "pi-agent-request-id":
              return hiddenId;
            case "pi-agent-parent-request-id":
              return hiddenParentId;
            case "pi-agent-send":
              return button;
            case "pi-status":
              return status;
            default:
              return null;
          }
        },
      },
      fetch,
      window: { location: { assign } },
    });
    expect(fetch).not.toHaveBeenCalled();
    click?.();
    await vi.waitFor(() => expect(assign).toHaveBeenCalledOnce());
    expect(fetch).toHaveBeenCalledOnce();
    expect(fetch).toHaveBeenCalledWith("/mobile/agent", expect.objectContaining({
      method: "POST",
      body: JSON.stringify({
        request_id: requestId,
        input: PRIVATE_CANARY,
        parent_request_id: parentRequestId,
        model_id: "fake-deep",
        thinking_level: "max",
      }),
    }));
    expect(assign).toHaveBeenCalledWith(`/mobile/agent/${requestId}/page`);
    expect(MOBILE_APP_SCRIPT).toContain("new window.EventSource(");
    expect(MOBILE_APP_SCRIPT).toContain('"/events"');
    expect(MOBILE_APP_SCRIPT).toContain('title.textContent = "答复"');
  });

  it.each(["untouched", "chosen", "inherited", "retired"] as const)("手机返回缓存输入页时恢复会话、更新模型并保留编辑内容（%s）", async (mode) => {
    const fixture = setup();
    const requestId = "request_mobile_refresh_model_picker";
    const input = { value: PRIVATE_CANARY };
    let cookie = "pi_mobile_session=expired";
    let revision = "0".repeat(32);
    const nextPicker = { open: false };
    const replaceWith = vi.fn();
    const status = { textContent: "", className: "" };
    const assign = vi.fn();
    const listen = new Map<string, () => void>();
    const send = {
      disabled: false, textContent: "发送",
      addEventListener: (event: string, handler: () => void) => { listen.set(event, handler); },
    };
    let selectedModel = "fake-balanced";
    const refreshedModel = (id: string) => ({
      value: id,
      get checked() { return selectedModel === id; },
      set checked(value: boolean) { if (value) selectedModel = id; },
      getAttribute: (name: string) => {
        const balanced = id === "fake-balanced";
        if (name === "data-thinking-levels") return balanced ? "off,low,medium,high" : "off,high,max";
        return name === "data-default-thinking-level" ? balanced ? "medium" : "high" : null;
      },
      addEventListener: () => undefined,
    });
    const thinking = (value: string, checked: boolean) => ({
      value, checked, disabled: false,
      parentElement: { hidden: false }, addEventListener: () => undefined,
    });
    const oldModel = {
      ...refreshedModel(mode === "retired" ? "retired-model" : "fake-deep"),
      checked: true,
      addEventListener: (event: string, listener: () => void) => { listen.set(`old-model-${event}`, listener); },
    };
    const refreshedModels = [refreshedModel("fake-balanced"), refreshedModel("fake-deep")];
    const expectedModel = mode === "chosen" || mode === "inherited" ? "fake-deep" : "fake-balanced";
    const oldThinking = [thinking("high", true)];
    const newThinking = [thinking("medium", true), thinking("high", false), thinking("max", false)];
    const template = { innerHTML: "", content: { firstElementChild: nextPicker } };
    let pageShow: ((event: { persisted: boolean }) => void) | undefined;
    const fetch = vi.fn(async (path: string, init: RequestInit) => {
      const headers = new Headers(init.headers);
      headers.set("cookie", cookie);
      if (init.method === "POST") headers.set("origin", ORIGIN);
      const response = await fixture.handler.handle(new Request(ORIGIN + path, { ...init, headers }));
      if (path === "/mobile/tailscale/session") cookie = cookieOf(response);
      return response;
    });
    new Script(MOBILE_APP_SCRIPT).runInNewContext({
      document: {
        body: { getAttribute: () => "agent" },
        visibilityState: "visible",
        addEventListener: (event: string, handler: () => void) => { listen.set(event, handler); },
        createElement: () => template,
        querySelector: (selector: string) => {
          if (selector === '[data-agent-settings="compose"]') return { replaceWith };
          if (selector === "[data-agent-inherited-model]" && mode === "inherited") return {};
          if (selector === 'meta[name="pi-model-config-revision"]') return {
            getAttribute: () => revision,
            setAttribute: (_name: string, value: string) => { revision = value; },
          };
          return null;
        },
        querySelectorAll: (selector: string) => {
          const refreshed = replaceWith.mock.calls.length > 0;
          if (selector === '[data-agent-model-option="compose"]') return refreshed ? refreshedModels : [oldModel];
          if (selector === '[data-agent-thinking-input="compose"]') return refreshed ? newThinking : oldThinking;
          return [];
        },
        getElementById: (id: string) => ({
          "pi-agent-input": input,
          "pi-agent-request-id": { value: requestId },
          "pi-agent-send": send,
          "pi-status": status,
        })[id] ?? null,
      },
      fetch,
      window: {
        location: { assign },
        addEventListener: (event: string, listener: NonNullable<typeof pageShow>) => {
          if (event === "pageshow") pageShow = listener;
        },
      },
    });
    if (mode === "chosen" || mode === "retired") listen.get("old-model-change")?.();
    pageShow?.({ persisted: false });
    expect(fetch).not.toHaveBeenCalled();
    expect(pageShow).toBeDefined();
    pageShow?.({ persisted: true });
    listen.get("visibilitychange")?.();
    await vi.waitFor(() => expect(replaceWith).toHaveBeenCalledExactlyOnceWith(nextPicker));
    expect(nextPicker.open).toBe(true);
    expect(template.innerHTML).toContain("合成均衡");
    expect(revision).toBe(fixture.factory.private_model_config_revision);
    expect(selectedModel).toBe(expectedModel);
    expect(input.value).toBe(PRIVATE_CANARY);
    expect(status.textContent).toContain("请核对后再发送");
    expect(fetch.mock.calls.map(([path]) => path)).toEqual([
      "/mobile/agent/models", "/mobile/tailscale/session", "/mobile/agent/models",
    ]);
    expect(fixture.factory.openPrivateCalls).toBe(0);

    listen.get("click")?.();
    await vi.waitFor(() => expect(assign).toHaveBeenCalledWith(`/mobile/agent/${requestId}/page`));
    expect(fetch.mock.lastCall?.[0]).toBe("/mobile/agent");
    expect(JSON.parse(String(fetch.mock.lastCall?.[1].body))).toMatchObject({
      input: PRIVATE_CANARY,
      request_id: requestId,
      model_id: expectedModel,
      thinking_level: expectedModel === "fake-deep" ? "high" : "medium",
      model_config_revision: revision,
    });
  });

  it.each([true, false])("附件可逐次添加和移除，断网后先查受理状态（已受理=%s）", async (accepted) => {
    const requestId = "request_mobile_image_script";
    const image = new File(
      [Buffer.from(SYNTHETIC_PNG, "base64")],
      "synthetic.png",
      { type: "image/png" },
    );
    const secondImage = new File([image], "下一张.png", { type: "image/png" });
    const file = new File(
      [Buffer.from("GATE03-SYNTHETIC-FILE")],
      "要求.md",
      { type: "text/markdown" },
    );
    class Element {
      hidden = true;
      files: File[] = [];
      children: Element[] = [];
      private text = "";
      listeners = new Map<string, () => void>();
      addEventListener(event: string, listener: () => void) {
        this.listeners.set(event, listener);
      }
      appendChild(child: Element) {
        this.children.push(child);
      }
      setAttribute() {}
      focus = vi.fn();
      get textContent(): string {
        return this.text + this.children.map((child) => child.textContent).join("");
      }
      set textContent(value: string) {
        this.text = value;
        this.children = [];
      }
    }
    const imageInput = new Element();
    const fileInput = new Element();
    const imagePreview = new Element();
    const filePreview = new Element();
    const attachmentStatus = new Element();
    const button = {
      disabled: false,
      ariaBusy: null as string | null,
      textContent: "发送",
      addEventListener: (event: string, listener: () => void) => {
        if (event === "click") click = listener;
      },
    };
    let click: (() => void) | undefined;
    const status = {
      textContent: "",
      className: "",
      appendChild: () => undefined,
    };
    let uploadAttempts = 0;
    let statusChecks = 0;
    const fetch = vi.fn(async (path: string, init: RequestInit) => {
      if (init.method === "GET") {
        expect(path).toBe(`/mobile/agent/${requestId}?accepted=1`);
        if (statusChecks++ === 0) return Response.json({ error: { code: "unavailable" } }, { status: 503 });
        return Response.json({ accepted });
      }
      expect(init.body).toBeInstanceOf(FormData);
      const form = init.body as FormData;
      expect(form.get("request_id")).toBe(requestId);
      expect(form.get("input")).toBe("看看这张合成图片");
      expect((form.getAll("images") as File[]).map(({ name }) => name)).toEqual([secondImage.name]);
      expect((form.getAll("files") as File[]).map(({ name }) => name)).toEqual([file.name]);
      expect(new Headers(init.headers).has("content-type")).toBe(false);
      if (uploadAttempts++ === 0) throw new TypeError("network unavailable");
      return Response.json({ request: { request_id: requestId } });
    });
    const assign = vi.fn();

    new Script(MOBILE_APP_SCRIPT).runInNewContext({
      FormData,
      document: {
        body: { getAttribute: () => "agent" },
        createElement: () => new Element(),
        querySelector: () => null,
        querySelectorAll: () => [],
        getElementById: (id: string) => {
          switch (id) {
            case "pi-agent-input":
              return { value: "看看这张合成图片" };
            case "pi-agent-request-id":
              return { value: requestId };
            case "pi-agent-images":
              return imageInput;
            case "pi-agent-image-preview":
              return imagePreview;
            case "pi-agent-files":
              return fileInput;
            case "pi-agent-file-preview":
              return filePreview;
            case "pi-agent-attachment-status":
              return attachmentStatus;
            case "pi-agent-send":
              return button;
            case "pi-status":
              return status;
            default:
              return null;
          }
        },
      },
      File,
      fetch,
      window: { location: { assign } },
    });

    imageInput.files = [image];
    imageInput.listeners.get("change")?.();
    imageInput.files = [secondImage];
    imageInput.listeners.get("change")?.();
    fileInput.files = [file];
    fileInput.listeners.get("change")?.();
    expect(imagePreview.hidden).toBe(false);
    expect(imagePreview.textContent).toContain("synthetic.png");
    expect(imagePreview.textContent).toContain("下一张.png");
    expect(imagePreview.textContent).toContain("2 张图片");
    expect(filePreview.hidden).toBe(false);
    expect(filePreview.textContent).toContain("要求.md");
    expect(filePreview.textContent).toContain("1 个文件");
    imageInput.files = Array.from(
      { length: MOBILE_AGENT_MAX_IMAGES + 1 },
      () => image,
    );
    imageInput.listeners.get("change")?.();
    expect(attachmentStatus.textContent).toContain(
      `一次最多添加 ${MOBILE_AGENT_MAX_IMAGES} 张图片`,
    );
    expect(imagePreview.textContent).toContain("2 张图片");
    imagePreview.children[1]?.children[0]?.children[1]?.listeners.get("click")?.();
    expect(imagePreview.textContent).not.toContain("synthetic.png");
    expect(imagePreview.textContent).toContain("1 张图片");
    expect(attachmentStatus.hidden).toBe(true);
    expect(imagePreview.children[1]?.children[0]?.children[1]?.focus).toHaveBeenCalledOnce();
    click?.();
    await vi.waitFor(() => expect(status.textContent).toContain("先查看原请求"));
    expect(button.disabled).toBe(false);
    expect(assign).not.toHaveBeenCalled();
    expect(imagePreview.textContent).toContain("下一张.png");
    click?.();
    await vi.waitFor(() => expect(status.textContent).toContain("请稍后再试"));
    expect(button.disabled).toBe(false);
    expect(uploadAttempts).toBe(1);
    click?.();
    await vi.waitFor(() => expect(assign).toHaveBeenCalledOnce());
    expect(fetch.mock.calls.map(([, init]) => init.method)).toEqual(accepted
      ? ["POST", "GET", "GET"] : ["POST", "GET", "GET", "POST"]);
    expect(assign).toHaveBeenCalledWith(`/mobile/agent/${requestId}/page`);
  });

  it.each(["same_page", "refresh", "expired_offline", "large_image"] as const)("手机附件丢失回包后恢复分块进度（%s）", async (mode) => {
    const refresh = mode !== "same_page";
    const expiredOffline = mode === "expired_offline";
    const largeImage = mode === "large_image";
    class Element {
      files: File[] = [];
      options: Element[] = [];
      listeners = new Map<string, () => void>();
      textContent = "";
      disabled = false;
      value = "";
      appendChild(child: Element) { this.options.push(child); }
      setAttribute() {}
      addEventListener(name: string, listener: () => void) { this.listeners.set(name, listener); }
    }
    const requestId = "request_browser_resume";
    const handoff = { kind: "email_draft", object_id: "draft_rehearsal_upload", revision: 2 };
    const handoffValue = encodeURIComponent(JSON.stringify(handoff));
    const renewedHandoff = { ...handoff, revision: 3 };
    const renewedValue = encodeURIComponent(JSON.stringify(renewedHandoff));
    const revision = "a".repeat(32);
    const nextRevision = "b".repeat(32);
    const file = new File([new Uint8Array(8 * MOBILE_UPLOAD_CHUNK_BYTES + 7)], "合成大文件.txt", { type: "text/plain" });
    const small = new File(["已经上传"], "先上传.txt", { type: "text/plain" });
    const image = new File([Buffer.from(SYNTHETIC_PNG, "base64"), new Uint8Array(largeImage ? MOBILE_UPLOAD_CHUNK_BYTES + 5 : 0)],
      "synthetic.png", { type: "image/png" });
    const interruptedFile = largeImage ? image : file;
    const uploads = new Map<string, { upload_id: string; name: string; byte_length: number; received_bytes: number; image_mime_type?: string }>();
    const offsets: number[] = [];
    let accepted = false;
    let online = true;
    let authenticated = true;
    let draft: { input: string; options?: object } | undefined;
    const fetch = vi.fn(async (path: string, init: RequestInit) => {
      if (!online) throw new TypeError("offline");
      if (path === "/mobile/tailscale/session") {
        authenticated = true;
        return Response.json({ csrf_token: "restored-csrf" });
      }
      if (!authenticated) {
        return Response.json({ error: { code: "unauthenticated" } }, { status: 401 });
      }
      if (path === "/mobile/agent") {
        if (expiredOffline) expect(new Headers(init.headers).get("x-pi-csrf")).toBe("restored-csrf");
        if (largeImage) {
          const registered = [...uploads.values()];
          expect(JSON.parse(String(init.body))).toMatchObject({
            request_id: requestId, input: "查看合成附件",
            upload_ids: registered.filter((upload) => !upload.image_mime_type).map(({ upload_id }) => upload_id),
            image_upload_ids: registered.filter((upload) => upload.image_mime_type).map(({ upload_id }) => upload_id),
          });
          expect(registered.filter((upload) => upload.image_mime_type)).toHaveLength(1);
          expect(registered.every((upload) => upload.byte_length === upload.received_bytes)).toBe(true);
          accepted = true;
          return Response.json({ request: { request_id: requestId } });
        }
        const form = init.body as FormData;
        expect(form.get("request_id")).toBe(requestId);
        expect(form.get("input")).toBe("查看合成附件");
        expect(form.get("model_id")).toBe("fake-deep");
        expect(form.get("thinking_level")).toBe("high");
        expect(form.get("model_config_revision")).toBe(expiredOffline ? nextRevision : revision);
        expect(JSON.parse(String(form.get("handoff")))).toEqual(expiredOffline ? renewedHandoff : handoff);
        expect(form.getAll("upload_ids")).toEqual([...uploads.values()].map(({ upload_id }) => upload_id));
        expect(form.getAll("files")).toEqual([]);
        expect(form.getAll("images")).toHaveLength(1);
        expect([...uploads.values()].every((upload) => upload.byte_length === upload.received_bytes)).toBe(true);
        accepted = true;
        return Response.json({ request: { request_id: requestId } });
      }
      if (init.method === "GET") {
        expect(path).toBe(`/mobile/agent/${requestId}/uploads`);
        return Response.json({ accepted, uploads: accepted ? [] : [...uploads.values()], draft: accepted ? undefined : draft });
      }
      if (init.method === "POST") {
        const manifest = JSON.parse(String(init.body));
        if (path === `/mobile/agent/${requestId}/uploads`) {
          draft = manifest;
          return Response.json({ saved: true });
        }
        expect(manifest.chunks).toEqual(expect.any(Array));
        const previous = [...uploads].find(([, upload]) => upload.name === manifest.name);
        if (previous !== undefined) expect(path).toBe(previous[0]);
        const upload = uploads.get(path) ?? { upload_id: path.split("/").at(-1)!, name: manifest.name,
          byte_length: manifest.byte_length, received_bytes: 0,
          ...(manifest.mime_type === "image/png" ? { image_mime_type: "image/png" } : {}) };
        uploads.set(path, upload);
        return Response.json(upload);
      }
      const upload = uploads.get(path.split("?")[0]!)!;
      expect(path).toContain(`?offset=${upload.received_bytes}`);
      if (upload.name === interruptedFile.name) {
        offsets.push(upload.received_bytes);
        upload.received_bytes += (init.body as Blob).size;
        if (offsets.length === 1) throw new TypeError("connection lost after storing chunk");
      } else {
        upload.received_bytes += (init.body as Blob).size;
      }
      return Response.json(upload);
    });
    const assign = vi.fn();
    const replace = vi.fn();
    const location = { assign, replace, hash: "" };
    const page = (id: string, files: File[], input = "") => {
      const events = new Map<string, () => void>();
      const elements = new Map<string, Element>();
      for (const key of ["pi-agent-request-id", "pi-agent-input", "pi-agent-send", "pi-status", "pi-agent-files",
        "pi-agent-images", "pi-agent-image-preview", "pi-agent-file-preview", "pi-agent-attachment-status",
        "pi-agent-handoff", "pi-agent-handoff-panel"]) {
        elements.set(key, new Element());
      }
      const created: Element[] = [];
      elements.get("pi-agent-request-id")!.value = id;
      elements.get("pi-agent-input")!.value = input;
      const originalPage = id === requestId;
      const select = elements.get("pi-agent-handoff")!;
      const option = new Element();
      option.value = !originalPage && expiredOffline ? renewedValue : handoffValue;
      select.options.push(option);
      select.value = originalPage ? handoffValue : "";
      const radio = (value: string, checked: boolean, levels = "") => ({
        value, checked, disabled: false, getAttribute: (name: string) => name === "data-thinking-levels" ? levels : null,
        addEventListener: () => undefined,
      });
      const models = [radio("fake-balanced", !originalPage, "medium"), radio("fake-deep", originalPage, "high")];
      const levels = [radio("medium", !originalPage), radio("high", originalPage)];
      elements.get("pi-agent-files")!.files = files;
      elements.get("pi-agent-images")!.files = originalPage || !largeImage ? [image] : [];
      new Script(MOBILE_APP_SCRIPT).runInNewContext({ FormData, crypto: webcrypto, fetch,
        document: { body: { getAttribute: () => "agent" }, createElement: () => {
          const element = new Element(); created.push(element); return element;
        }, querySelector: (selector: string) => selector === 'meta[name="pi-model-config-revision"]'
          ? { getAttribute: () => !originalPage && expiredOffline ? nextRevision : revision } : null,
        querySelectorAll: (selector: string) => selector === '[data-agent-model-option="compose"]' ? models
          : selector === '[data-agent-thinking-input="compose"]' ? levels : [],
        getElementById: (key: string) => elements.get(key) ?? null },
        window: {
          location,
          history: { replaceState: (_state: unknown, _unused: string, hash: string) => { location.hash = hash; } },
          addEventListener: (event: string, handler: () => void) => { events.set(event, handler); },
          removeEventListener: (event: string) => { events.delete(event); },
        },
      });
      return { elements, created, events, models, levels, click: elements.get("pi-agent-send")!.listeners.get("click")! };
    };
    const before = page(requestId, [small, file], "查看合成附件");
    before.click();
    await vi.waitFor(() => expect(before.elements.get("pi-status")!.textContent).toContain("附件上传中断"));
    expect(draft?.options).toEqual({
      model_settings: { model_id: "fake-deep", thinking_level: "high", model_config_revision: revision }, handoff,
    });
    expect(location.hash).toBe(`#upload-draft=${requestId}`);
    if (expiredOffline) {
      online = false;
      authenticated = false;
    }
    const after = refresh ? page("new_form_id", []) : before;
    if (expiredOffline) {
      await vi.waitFor(() => expect(after.elements.get("pi-status")!.textContent).toContain("暂时无法恢复附件"));
      expect(after.elements.get("pi-agent-send")!.disabled).toBe(true);
      online = true;
      const onOnline = after.events.get("online");
      if (onOnline === undefined) throw new Error("missing upload recovery listener");
      onOnline();
      onOnline();
    }
    if (refresh) {
      await vi.waitFor(() => expect(after.elements.get("pi-agent-request-id")!.value).toBe(requestId));
      expect(after.elements.get("pi-agent-input")!.value).toBe("查看合成附件");
      expect(after.models[1]?.checked && after.levels[1]?.checked).toBe(true);
      const proposed = after.elements.get("pi-agent-handoff")!;
      expect(proposed.value).toBe(handoffValue);
      if (expiredOffline) {
        expect(after.elements.get("pi-status")!.textContent).toContain("模型配置已更新");
        after.click();
        await vi.waitFor(() => expect(after.elements.get("pi-status")!.textContent).toContain("请重新选择关联项目"));
        proposed.value = renewedValue;
      }
      after.click();
      await vi.waitFor(() => expect(after.elements.get("pi-status")!.textContent).toContain("请选择未传完的原文件"));
      const picker = after.created.find((element) => element.listeners.has("change"))!;
      picker.files = [interruptedFile];
      picker.listeners.get("change")!();
    }
    after.click();
    await vi.waitFor(() => expect(assign).toHaveBeenCalledWith(`/mobile/agent/${requestId}/page`));
    expect(offsets).toEqual(Array.from({ length: Math.ceil(interruptedFile.size / MOBILE_UPLOAD_CHUNK_BYTES) },
      (_, i) => i * MOBILE_UPLOAD_CHUNK_BYTES));
    expect(fetch.mock.calls.filter(([path]) => path === "/mobile/tailscale/session")).toHaveLength(expiredOffline ? 1 : 0);
    if (refresh) {
      const smallPath = [...uploads.keys()][0];
      expect(fetch.mock.calls.filter(([path, init]) => path === smallPath && init.method === "POST")).toHaveLength(1);
      page("another_new_id", []);
      await vi.waitFor(() => expect(replace).toHaveBeenCalledWith(`/mobile/agent/${requestId}/page`));
    }
  });

  it.each([
    ["/mobile/agent/page", "#upload-draft=request_browser_resume"],
    ["/mobile/agent/request_browser_resume/continue", "#upload-draft=request_browser_resume"],
    ["/mobile/agent/page", "#request-check=request_browser_resume"],
    ["/mobile/agent/request_browser_resume/continue", "#request-check=request_browser_resume"],
  ])(
    "已配对手机从原输入页重新登录时保留恢复标识（%s，%s）",
    async (path, hash) => {
      const fixture = setup();
      const session = await login(fixture);
      fixture.harness.clock.advanceMs(MOBILE_SESSION_TTL_MS);
      const page = await fixture.handler.handle(new Request(ORIGIN + path, {
        headers: { cookie: session.cookie, accept: "text/html", "sec-fetch-site": "same-origin" },
      }));
      expect(page.status).toBe(200);
      const html = await page.text();
      expect(html).toContain(`name="pi-tailscale-return" content="${path}"`);
      expect(html).not.toContain('id="pi-agent-input"');
      const replace = vi.fn();
      const fetch = vi.fn(async (url: string, init: RequestInit) =>
        fixture.handler.handle(new Request(ORIGIN + url, {
          ...init, headers: { origin: ORIGIN, "content-type": "application/json" },
        })),
      );
      new Script(MOBILE_APP_SCRIPT).runInNewContext({
        document: {
          body: { getAttribute: () => "login" },
          querySelector: (selector: string) => {
            const name = /name="([^"]+)"/u.exec(selector)?.[1];
            const value = name === undefined ? undefined
              : new RegExp(`<meta name="${name}" content="([^"]*)"`, "u").exec(html)?.[1];
            return value === undefined ? null : { getAttribute: () => value };
          },
          querySelectorAll: () => [],
          getElementById: () => null,
        },
        window: { location: { pathname: path, hash, replace } },
        fetch,
      });
      await vi.waitFor(() => expect(replace).toHaveBeenCalledExactlyOnceWith(path + hash));
      expect(fetch.mock.calls.map(([url]) => url)).toEqual(["/mobile/tailscale/session"]);
    },
  );

  it.each(["accepted", "not-accepted", "expired-session"])(
    "普通消息没有发送回包时，重载只读原受理状态（%s）",
    async (scenario) => {
      const fixture = setup();
      const session = await login(fixture);
      const id = "request_plain_browser_resume";
      const acceptedPath = `/mobile/agent/${id}?accepted=1`;
      let cookie = session.cookie;
      let loseResponse = true;
      const transport = vi.fn(async (path: string, init: RequestInit) => {
        const headers = new Headers(init.headers);
        headers.set("cookie", cookie);
        if (init.method === "POST") headers.set("origin", ORIGIN);
        const execute = () => fixture.handler.handle(new Request(ORIGIN + path, { ...init, headers }));
        if (path === "/mobile/agent" && loseResponse) {
          loseResponse = false;
          if (scenario !== "not-accepted") expect((await execute()).status).toBe(200);
          throw new TypeError("response lost");
        }
        const response = await execute();
        if (path === "/mobile/tailscale/session") cookie = cookieOf(response);
        return response;
      });
      const location = { pathname: "/mobile/agent/page", search: "", hash: "", replace: vi.fn(), assign: vi.fn() };
      const openPage = (requestId: string, inputText = "") => {
        const input = { value: inputText };
        const idInput = { value: requestId };
        const status = { textContent: "", className: "" };
        let click: (() => void) | undefined;
        const button = {
          disabled: false, ariaBusy: null, textContent: "发送",
          addEventListener: (_: string, listener: () => void) => { click = listener; },
        };
        const elements = { "pi-agent-request-id": idInput, "pi-agent-send": button, "pi-agent-input": input, "pi-status": status };
        new Script(MOBILE_APP_SCRIPT).runInNewContext({
          fetch: transport,
          document: {
            body: { getAttribute: () => "agent" },
            getElementById: (name: keyof typeof elements) => elements[name] ?? null,
            querySelector: (name: string) => name === 'meta[name="pi-csrf"]' ? { getAttribute: () => session.csrf } : null,
            querySelectorAll: () => [],
          },
          window: { location, history: { replaceState: (_: unknown, __: string, hash: string) => { location.hash = hash; } } },
        });
        return { input, idInput, status, button, click: () => click?.() };
      };
      const first = openPage(id, PRIVATE_CANARY);
      first.click();
      await vi.waitFor(() => expect(first.status.textContent).toContain("暂时无法确认是否已受理"));
      expect(location.hash).toBe(`#request-check=${id}`);
      expect(location.hash).not.toContain(PRIVATE_CANARY);
      expect(transport.mock.calls.map(([path]) => path)).toEqual(["/mobile/agent"]);

      if (scenario === "expired-session") fixture.harness.clock.advanceMs(MOBILE_SESSION_TTL_MS);
      const restored = openPage("request_new_after_reload");
      expect(restored.button.disabled).toBe(true);
      if (scenario === "not-accepted") {
        await vi.waitFor(() => expect(restored.button.disabled).toBe(false));
        expect(restored.idInput.value).toBe(id);
        expect(restored.status.textContent).toContain("请核对输入和附件后再发送");
        expect(fixture.factory.openPrivateCalls).toBe(0);
        expect(transport.mock.calls.map(([path]) => path)).toEqual(["/mobile/agent", acceptedPath]);
        restored.input.value = PRIVATE_CANARY;
        restored.click();
        await vi.waitFor(() => expect(location.assign).toHaveBeenCalledWith(`/mobile/agent/${id}/page`));
        const post = transport.mock.lastCall;
        expect(post?.[0]).toBe("/mobile/agent");
        expect(JSON.parse(String(post?.[1].body))).toMatchObject({ request_id: id, input: PRIVATE_CANARY });
      } else {
        await vi.waitFor(() => expect(location.replace).toHaveBeenCalledExactlyOnceWith(`/mobile/agent/${id}/page`));
        expect(transport.mock.calls.map(([path]) => path)).toEqual(scenario === "expired-session"
          ? ["/mobile/agent", acceptedPath, "/mobile/tailscale/session", acceptedPath]
          : ["/mobile/agent", acceptedPath]);
      }
      await vi.waitFor(() => expect(fixture.factory.openPrivateCalls).toBe(1));
    },
  );

  it("分块原图和普通文件混传，续传后由 Pi 接收原图并可按区间读回", async () => {
    const fixture = setup();
    const session = await login(fixture);
    const requestId = "request_resumable_image";
    const base = `/mobile/agent/${requestId}`;
    const imageId = randomUUID();
    const fileId = randomUUID();
    const image = Buffer.concat([Buffer.from(SYNTHETIC_PNG, "base64"), Buffer.alloc(9 * MOBILE_UPLOAD_CHUNK_BYTES, 0x35)]);
    const file = Buffer.from("合成普通附件");
    const register = (id: string, name: string, mimeType: string, bytes: Buffer) => fixture.handler.handle(writeSession(
      `${base}/uploads/${id}`, { name, mime_type: mimeType, byte_length: bytes.length,
        chunks: Array.from({ length: Math.ceil(bytes.length / MOBILE_UPLOAD_CHUNK_BYTES) }, (_, index) =>
          createHash("sha256").update(bytes.subarray(index * MOBILE_UPLOAD_CHUNK_BYTES, (index + 1) * MOBILE_UPLOAD_CHUNK_BYTES)).digest("hex")),
      }, session,
    ));
    const put = (id: string, bytes: Buffer, offset: number) => fixture.handler.handle(new Request(
      `${ORIGIN}${base}/uploads/${id}?offset=${offset}`, { method: "PUT",
        headers: { cookie: session.cookie, origin: ORIGIN, [MOBILE_CSRF_HEADER]: session.csrf, "content-type": "application/octet-stream" },
        body: Uint8Array.from(bytes.subarray(offset, offset + MOBILE_UPLOAD_CHUNK_BYTES)) },
    ));
    const get = (path: string, range?: string) => fixture.handler.handle(request(base + path, { cookie: session.cookie, range }));
    const payload = { request_id: requestId, input: "查看原图并附回", upload_ids: [fileId], image_upload_ids: [imageId] };
    const submit = (body = payload) => fixture.handler.handle(writeSession("/mobile/agent", body, session));
    await register(imageId, "合成大图.png", "image/png", image);
    await register(fileId, "说明.txt", "text/plain", file);
    expect((await put(fileId, file, 0)).status).toBe(200);
    expect((await put(imageId, image, 0)).status).toBe(200);
    expect((await submit()).status).toBe(409);
    expect(fixture.factory.openPrivateCalls).toBe(0);
    expect(await (await get("/uploads")).json()).toMatchObject({ uploads: [
      { upload_id: imageId, image_mime_type: "image/png", received_bytes: MOBILE_UPLOAD_CHUNK_BYTES },
      { upload_id: fileId, received_bytes: file.length },
    ] });
    for (let offset = MOBILE_UPLOAD_CHUNK_BYTES; offset < image.length; offset += MOBILE_UPLOAD_CHUNK_BYTES) {
      expect((await put(imageId, image, offset)).status).toBe(200);
    }
    expect((await submit({ ...payload, upload_ids: [imageId], image_upload_ids: [fileId] })).status).toBe(400);
    fixture.factory.privatePrompt = async (_input, lane) => {
      const attach = lane.tools.find(({ name }) => name === "attach_private_input")!;
      expect(JSON.parse(await attach.execute("return-photo", { kind: "image", index: 1 })))
        .toMatchObject({ status: "created", name: "合成大图.png", byte_length: image.length });
      lane.commit("已附回原图");
      lane.finish(false);
    };
    expect((await submit()).status).toBe(200);
    expect((await submit()).status).toBe(200);
    expect(await (await get("/events")).text()).toContain("已附回原图");
    expect(fixture.factory.openPrivateCalls).toBe(1);
    const received = fixture.factory.lastPrivate.images[0];
    expect(received).toHaveLength(1);
    expect(createHash("sha256").update(Buffer.from(received![0]!.data, "base64")).digest("hex"))
      .toBe(createHash("sha256").update(image).digest("hex"));
    expect(await (await get("")).json()).toMatchObject({ request: {
      images: [{ index: 1, mime_type: "image/png", byte_length: image.length }],
      files: [{ index: 1, name: "说明.txt" }],
      outputs: [{ index: 1, kind: "image", byte_length: image.length }],
    } });
    const lastRange = `bytes=${image.length - 11}-`;
    for (const path of ["/image/1", "/output/1"]) {
      const result = await get(path, lastRange);
      expect(result.status).toBe(206);
      expect(result.headers.get("content-type")).toBe("image/png");
      expect(Buffer.from(await result.arrayBuffer())).toEqual(image.subarray(-11));
    }
    expect(await (await get("/file/1")).text()).toBe(file.toString());
    expect(() => fixture.agentRequests.getImageResource(pairedDeviceActor(makeDeviceId("device_other_upload_owner")), requestId, 1)).toThrow();
  });

  it("断网后续传大附件，完整后才启动 Pi，并能分段读回和遗忘", async () => {
    const fixture = setup();
    const session = await login(fixture);
    const requestId = "request_resumable_file";
    const uploadId = randomUUID();
    const path = `/mobile/agent/${requestId}/uploads/${uploadId}`;
    const restorePath = `/mobile/agent/${requestId}/uploads`;
    const input = "读取这个合成大文件的末尾。";
    const model_settings = { model_id: "fake-deep", thinking_level: "high", model_config_revision: fixture.factory.private_model_config_revision };
    const { draft } = createEmailDraft(fixture);
    const handoff = { kind: "email_draft", object_id: draft.draft_id, revision: draft.revision };
    const uploadDraft = { input, options: { model_settings, handoff } };
    const size = 9 * MOBILE_UPLOAD_CHUNK_BYTES;
    const tail = "UPLOAD-CANARY";
    const prefix = Buffer.from(["项目,备注", ...Array.from({ length: 30 }, (_, index) => `项目${index + 1},说明${index + 1}`), "末项,"].join("\r\n"));
    const bytes = Buffer.concat([prefix, Buffer.alloc(size - prefix.length, "x"), Buffer.from(tail)]);
    const chunks = Array.from({ length: Math.ceil(bytes.length / MOBILE_UPLOAD_CHUNK_BYTES) }, (_, index) =>
      createHash("sha256").update(bytes.subarray(index * MOBILE_UPLOAD_CHUNK_BYTES, (index + 1) * MOBILE_UPLOAD_CHUNK_BYTES)).digest("hex"));
    const manifest = { name: "合成大表.csv", mime_type: "text/csv", byte_length: bytes.length, chunks };
    const begin = () => fixture.handler.handle(writeSession(path, manifest, session));
    const put = (index: number, data = bytes.subarray(index * MOBILE_UPLOAD_CHUNK_BYTES, (index + 1) * MOBILE_UPLOAD_CHUNK_BYTES), csrf = session.csrf) =>
      fixture.handler.handle(new Request(`${ORIGIN}${path}?offset=${index * MOBILE_UPLOAD_CHUNK_BYTES}`, {
        method: "PUT", headers: { cookie: session.cookie, origin: ORIGIN, [MOBILE_CSRF_HEADER]: csrf,
          "content-type": "application/octet-stream" }, body: Uint8Array.from(data),
      }));
    const submit = () => fixture.handler.handle(writeSession("/mobile/agent", {
      request_id: requestId, input, upload_ids: [uploadId], ...model_settings, handoff,
    }, session));
    expect((await fixture.handler.handle(writeSession(restorePath, { input }, { ...session, csrf: "wrong" }))).status).toBe(403);
    expect((await fixture.handler.handle(writeSession(restorePath, uploadDraft, session))).status).toBe(200);
    expect(await (await begin()).json()).toMatchObject({ received_bytes: 0 });
    expect((await put(0, undefined, "wrong")).status).toBe(403);
    expect((await put(1)).status).toBe(409);
    expect((await put(0, Buffer.alloc(MOBILE_UPLOAD_CHUNK_BYTES, "z"))).status).toBe(409);
    await put(0); // The browser loses this response after the host has committed the chunk.
    const restore = () => fixture.handler.handle(request(restorePath, { cookie: session.cookie }));
    expect((await fixture.handler.handle(request(restorePath))).status).toBe(401);
    expect(await (await restore()).json()).toEqual({ accepted: false, draft: uploadDraft, uploads: [{ upload_id: uploadId,
      name: manifest.name, byte_length: manifest.byte_length, received_bytes: MOBILE_UPLOAD_CHUNK_BYTES }] });
    expect((await restore()).headers.get("cache-control")).toContain("no-store");
    expect((await fixture.handler.handle(writeSession(path, { ...manifest, chunks: ["0".repeat(64), ...chunks.slice(1)] }, session))).status).toBe(409);
    expect(await (await begin()).json()).toMatchObject({ received_bytes: MOBILE_UPLOAD_CHUNK_BYTES });
    expect(await (await put(0)).json()).toMatchObject({ received_bytes: MOBILE_UPLOAD_CHUNK_BYTES });
    expect((await submit()).status).toBe(409);
    expect(fixture.factory.openPrivateCalls).toBe(0);
    expect((await fixture.handler.handle(request(path))).status).toBe(401);
    expect((await fixture.handler.handle(request(path.replace(requestId, "other_request"), { cookie: session.cookie }))).status).toBe(409);
    expect(() => fixture.agentRequests.uploads.status(pairedDeviceActor(makeDeviceId("device_another_upload_user")), requestId, uploadId)).toThrow();
    const reopened = createMobileAgentRequestService({ deps: fixture.harness.deps, conversation: fixture.runtime.conversation });
    const owner = pairedDeviceActor(makeDeviceId(fixture.deviceId));
    expect(reopened.uploads.draft(pairedDeviceActor(makeDeviceId("device_another_upload_user")), requestId)).toBeUndefined();
    expect(reopened.uploads.draft(owner, requestId)).toEqual(uploadDraft);
    expect(reopened.uploads.list(pairedDeviceActor(makeDeviceId("device_another_upload_user")), requestId)).toEqual([]);
    expect(reopened.uploads.status(pairedDeviceActor(makeDeviceId(fixture.deviceId)), requestId, uploadId)).toMatchObject({
      received_bytes: MOBILE_UPLOAD_CHUNK_BYTES,
    });
    const saved = new DatabaseSync(join(fixture.harness.root, "private-domain.sqlite"), { readOnly: true });
    try {
      expect(saved.prepare("SELECT length(content) AS size FROM mobile_agent_upload_chunks WHERE upload_id = ?").get(uploadId))
        .toMatchObject({ size: MOBILE_UPLOAD_CHUNK_BYTES });
    } finally {
      saved.close();
    }
    for (let index = 1; index < chunks.length; index++) expect((await put(index)).status).toBe(200);

    fixture.factory.privatePrompt = async (input, lane) => {
      expect(input).toContain(manifest.name);
      expect(input).not.toContain(tail);
      const tool = lane.tools.find(({ name }) => name === "read_private_attachment");
      if (tool === undefined) throw new Error("missing upload reader");
      expect(JSON.parse(await tool.execute("large-file", { index: 1, byte_offset: size, max_chars: 30 })))
        .toMatchObject({ status: "ok", content: tail });
      expect(JSON.parse(await tool.execute("large-table", {
        index: 1, table: { row: 32, column: 1, row_count: 1, column_count: 1, header: true },
      }))).toMatchObject({
        status: "ok", mode: "table", row: 32, column: 1, header: ["项目"], rows: [["末项"]], next_column: 2,
      });
      lane.emitDelta("已核对末尾");
      lane.commit("已核对末尾");
      lane.finish(false);
    };
    expect((await submit()).status).toBe(200);
    expect((await submit()).status).toBe(200);
    expect(await (await restore()).json()).toEqual({ accepted: true, uploads: [] });
    expect(reopened.uploads.draft(owner, requestId)).toBeUndefined();
    const requestPath = `/mobile/agent/${requestId}`;
    const stream = await fixture.handler.handle(request(`${requestPath}/events`, { cookie: session.cookie }));
    expect(await stream.text()).toContain("已核对末尾");
    expect(fixture.factory.openPrivateCalls).toBe(1);
    expect(fixture.factory.privateModelSettings[0]).toEqual({ model_id: "fake-deep", thinking_level: "high" });
    expect(reopened.get(owner, requestId).handoff).toMatchObject({ ...handoff, link_state: "current" });
    const preview = (query: string) => fixture.handler.handle(request(`${requestPath}/file/1/preview?${query}`, { cookie: session.cookie }));
    const firstPage = await (await preview("header=1")).text();
    expect(firstPage).toContain('<th scope="col">备注</th>');
    expect(firstPage).toContain("<td>项目30</td><td>说明30</td>");
    expect(firstPage).not.toContain("末项");
    const secondPage = await (await preview("header=1&row=32")).text();
    expect(secondPage).toContain("<td>末项</td>");
    expect(secondPage).not.toContain(tail);
    const filePath = `${requestPath}/file/1`;
    const metadata = await fixture.handler.handle(request(filePath, { method: "HEAD", cookie: session.cookie, range: "bytes=0-1" }));
    expect(metadata.status).toBe(200);
    expect(metadata.body).toBeNull();
    expect(metadata.headers.get("content-length")).toBe(String(bytes.byteLength));
    expect(metadata.headers.get("content-range")).toBeNull();
    expect(metadata.headers.get("cache-control")).toContain("no-store");
    expect((await fixture.handler.handle(request(filePath, { method: "HEAD" }))).status).toBe(401);
    const etag = metadata.headers.get("etag")!;
    expect(etag).toMatch(/^"[\w-]+"$/u);
    const download = await fixture.handler.handle(request(filePath, { cookie: session.cookie, ifRange: etag, range: `bytes=${size - 2}-` }));
    expect(download.status).toBe(206);
    expect(download.headers.get("etag")).toBe(etag);
    expect(await download.text()).toBe("xx" + tail);
    const pastEnd = await fixture.handler.handle(request(filePath, { cookie: session.cookie, range: `bytes=${bytes.byteLength}-` }));
    expect(pastEnd.status).toBe(416);
    expect(pastEnd.headers.get("content-range")).toBe(`bytes */${bytes.byteLength}`);
    expect(pastEnd.body).toBeNull();
    const full = await fixture.handler.handle(request(filePath, { cookie: session.cookie, range: "bytes=0-3", ifRange: '"previous-version"' }));
    expect(full.status).toBe(200);
    expect(Buffer.from(await full.arrayBuffer())).toEqual(bytes);
    const followUp = "request_staged_upload_follow_up";
    const followUpUploadId = randomUUID();
    expect((await fixture.handler.handle(writeSession(`/mobile/agent/${followUp}/uploads`, {
      input: "尚未提交的续问", parent_request_id: requestId,
    }, session))).status).toBe(200);
    expect((await fixture.handler.handle(writeSession(`/mobile/agent/${followUp}/uploads/${followUpUploadId}`, manifest, session))).status).toBe(200);
    expect(reopened.uploads.draft(owner, followUp)).toMatchObject({ parent_request_id: requestId });
    expect((await fixture.handler.handle(writeSession(`${requestPath}/forget`, {}, session))).status).toBe(200);
    expect((await fixture.handler.handle(request(`${requestPath}/file/1`, { cookie: session.cookie }))).status).toBe(409);
    expect(fixture.harness.deps.store.read((tx) => tx.findMobileUpload(uploadId))).toBeUndefined();
    expect(fixture.harness.deps.store.read((tx) => tx.findMobileUpload(followUpUploadId))).toBeUndefined();
    expect(reopened.uploads.draft(owner, followUp)).toBeUndefined();
    reopened.uploads.saveDraft(owner, "request_expiring_upload_draft", { input: "尚未提交的草稿" });
    fixture.harness.clock.advanceMs(MOBILE_UPLOAD_IDLE_MS);
    reopened.recoverInterrupted();
    expect(fixture.harness.store.read((tx) =>
      tx.findMobileUploadDraft("request_expiring_upload_draft", actorKey(owner), "2026-01-01T00:00:00.000Z"),
    )).toBeUndefined();
  });

  it("大结果分块写完才公开，读取失败与取消均清理暂存", async () => {
    const byteLength = 9 * MOBILE_UPLOAD_CHUNK_BYTES;
    const fixture = setup({ renderPrivatePdfReport: async () => Buffer.alloc(byteLength, "p") });
    const session = await login(fixture);
    const requestId = "request_large_output";
    const owner = pairedDeviceActor(makeDeviceId(fixture.deviceId));
    const db = new DatabaseSync(join(fixture.harness.root, "private-domain.sqlite"), { readOnly: true });
    try {
      fixture.factory.privatePrompt = async (_input, lane) => {
        const source = { name: "半成品.bin", kind: "file" as const, mime_type: "application/octet-stream", byte_length: byteLength };
        const controller = new AbortController();
        for (const cancel of [false, true]) {
          await expect(recordMobileAgentFileOutput(fixture.harness.deps, actorKey(owner), requestId, {
            ...source,
            read(start, end) {
              if (start > 0) {
                expect(db.prepare("SELECT received_bytes, output_state FROM mobile_agent_uploads WHERE request_id = ?").get(requestId))
                  .toMatchObject({ received_bytes: MOBILE_UPLOAD_CHUNK_BYTES, output_state: "writing" });
                expect(fixture.agentRequests.get(owner, requestId).outputs).toBeUndefined();
                if (cancel) controller.abort();
                else return Buffer.alloc(0);
              }
              return Buffer.alloc(end - start);
            },
          }, cancel ? controller.signal : undefined)).rejects.toThrow(cancel ? /abort/i : /不完整/u);
          expect(db.prepare("SELECT * FROM mobile_agent_uploads WHERE request_id = ?").all(requestId)).toEqual([]);
          expect(db.prepare("SELECT COUNT(*) AS n FROM mobile_agent_upload_chunks").get()).toMatchObject({ n: 0 });
          expect(fixture.agentRequests.get(owner, requestId).outputs).toBeUndefined();
        }
        const writer = lane.tools.find(({ name }) => name === "write_private_output");
        if (writer === undefined) throw new Error("missing result tool");
        expect(JSON.parse(await writer.execute("large-result", { name: "合成大报告.pdf", content: "合成内容" })))
          .toMatchObject({ status: "created", byte_length: byteLength, index: 1 });
        lane.commit("已生成合成大报告。");
        lane.finish(false);
      };
      expect((await fixture.handler.handle(writeSession("/mobile/agent", { request_id: requestId, input: "生成报告" }, session))).status).toBe(200);
      const base = `/mobile/agent/${requestId}`;
      const stream = await fixture.handler.handle(request(`${base}/events`, { cookie: session.cookie }));
      expect(await stream.text()).toContain("已生成合成大报告。");
      expect(db.prepare("SELECT received_bytes, output_state FROM mobile_agent_uploads WHERE request_id = ?").get(requestId))
        .toMatchObject({ received_bytes: byteLength, output_state: "ready" });
      const download = await fixture.handler.handle(request(`${base}/output/1`, { cookie: session.cookie, range: "bytes=0-3" }));
      expect(download.status).toBe(206);
      expect(await download.text()).toBe("pppp");
      expect((await fixture.handler.handle(writeSession(`${base}/forget`, {}, session))).status).toBe(200);
      expect((await fixture.handler.handle(request(`${base}/output/1`, { cookie: session.cookie }))).status).toBe(409);
      expect(db.prepare("SELECT COUNT(*) AS n FROM mobile_agent_upload_chunks").get()).toMatchObject({ n: 0 });
    } finally {
      db.close();
    }
  });

  it("长文本预览只发送首屏，后续按同一文件的字节区间读取", async () => {
    const byteLength = 9 * MOBILE_UPLOAD_CHUNK_BYTES;
    const bytes = Buffer.alloc(byteLength, "L");
    bytes.write("GATE03-TEXT-TAIL", byteLength - 16, "utf8");
    const fixture = setup();
    const session = await login(fixture);
    const requestId = "request_large_text_output";
    const owner = pairedDeviceActor(makeDeviceId(fixture.deviceId));

    fixture.factory.privatePrompt = async (_input, lane) => {
      await recordMobileAgentFileOutput(fixture.harness.deps, actorKey(owner), requestId, {
        name: "合成运行日志.log",
        kind: "file",
        mime_type: "text/plain",
        byte_length: byteLength,
        read(start, end) {
          return bytes.subarray(start, end);
        },
      });
      lane.commit("长文本已生成。");
      lane.finish(false);
    };

    expect((await fixture.handler.handle(
      writeSession("/mobile/agent", { request_id: requestId, input: "生成一份长日志" }, session),
    )).status).toBe(200);
    const base = `/mobile/agent/${requestId}`;
    expect(await (
      await fixture.handler.handle(request(`${base}/events`, { cookie: session.cookie }))
    ).text()).toContain("长文本已生成。");

    const preview = await fixture.handler.handle(
      request(`${base}/output/1/preview`, { cookie: session.cookie }),
    );
    const html = await preview.text();
    expect(preview.status).toBe(200);
    expect(html).toContain("继续向下滚动读取更多");
    expect(html).toContain('data-preview-offset="65536"');
    expect(html).toContain(`data-preview-total="${byteLength}"`);
    expect(html).not.toContain("GATE03-TEXT-TAIL");

    const next = await fixture.handler.handle(
      request(`${base}/output/1`, {
        cookie: session.cookie,
        range: "bytes=65536-131071",
      }),
    );
    expect(next.status).toBe(206);
    expect(next.headers.get("content-range")).toBe(`bytes 65536-131071/${byteLength}`);
    expect(Buffer.from(await next.arrayBuffer())).toEqual(
      bytes.subarray(65536, 131072),
    );

    const tail = await fixture.handler.handle(
      request(`${base}/output/1`, {
        cookie: session.cookie,
        range: `bytes=${byteLength - 16}-${byteLength - 1}`,
      }),
    );
    expect(tail.status).toBe(206);
    expect(await tail.text()).toBe("GATE03-TEXT-TAIL");
  });

  it("上传的 ZIP 只列出安全条目，并按稳定序号读取所选文件", async () => {
    const fixture = setup({ privateArchive: readPrivateArchive });
    const session = await login(fixture);
    const requestId = "request_mobile_archive";
    const form = new FormData();
    form.set("request_id", requestId);
    form.set("input", "查看这个合成压缩包");
    form.append(
      "files",
      new File([syntheticArchive()], "合成资料.zip", { type: "application/zip" }),
    );
    form.append(
      "files",
      new File([syntheticArchiveWithImage()], "合成图片.zip", { type: "application/zip" }),
    );

    fixture.factory.privatePrompt = async (_input, lane) => {
      lane.commit("压缩包已收到。");
      lane.finish(false);
    };
    expect((await fixture.handler.handle(
      writeForm("/mobile/agent", form, session),
    )).status).toBe(200);
    const base = `/mobile/agent/${requestId}`;
    expect(await (
      await fixture.handler.handle(request(`${base}/events`, { cookie: session.cookie }))
    ).text()).toContain("压缩包已收到。");

    const page = await fixture.handler.handle(
      request(`${base}/file/1/preview`, { cookie: session.cookie }),
    );
    const html = await page.text();
    expect(page.status).toBe(200);
    expect(html).toContain("notes/readme.md");
    expect(html).toContain("data/rows.csv");
    expect(html).not.toContain("../secret.txt");
    expect(html).toContain("已隐藏 1 个路径不安全的条目");
    const directory = `${base}/file/1/preview`;
    const markdownHref = `${directory}/archive/1`;
    const csvHref = `${directory}/archive/2`;
    expect(html).toContain(`href="${markdownHref}/preview" data-agent-navigation="open"`);
    expect(html).toContain(`href="${csvHref}/preview" data-agent-navigation="open"`);

    const markdownPreview = await fixture.handler.handle(
      request(`${markdownHref}/preview`, { cookie: session.cookie }),
    );
    expect(markdownPreview.status).toBe(200);
    const markdownHtml = await markdownPreview.text();
    expect(markdownHtml).toContain("<h1>Synthetic archive</h1>");
    expect(markdownHtml).toContain(`href="${directory}">← 返回压缩包`);
    expect(markdownHtml).toContain(`href="${markdownHref}" download`);

    const csvPreview = await fixture.handler.handle(
      request(`${csvHref}/preview?header=1`, { cookie: session.cookie }),
    );
    expect(csvPreview.status).toBe(200);
    const csvHtml = await csvPreview.text();
    expect(csvHtml).toContain('<th scope="col">name</th>');
    expect(csvHtml).toContain('<th scope="col">value</th>');
    expect(csvHtml).toContain("<td>alpha</td><td>1</td>");
    expect(csvHtml).toContain(`action="${csvHref}/preview"`);
    expect(csvHtml).toContain(`href="${directory}">← 返回压缩包`);
    const csvPosition = await fixture.handler.handle(
      request(`${csvHref}/preview?row=2&column=2&header=1`, { cookie: session.cookie }),
    );
    expect(csvPosition.status).toBe(200);
    const positionHtml = await csvPosition.text();
    expect(positionHtml).toContain('<th scope="col">value</th>');
    expect(positionHtml).not.toContain("<td>alpha</td>");

    const imageDirectory = `${base}/file/2/preview`;
    const imageHref = `${imageDirectory}/archive/1`;
    const images = await fixture.handler.handle(request(imageDirectory, { cookie: session.cookie }));
    expect(await images.text()).toContain(`href="${imageHref}/preview" data-agent-navigation="open"`);
    const imagePreview = await fixture.handler.handle(request(`${imageHref}/preview`, { cookie: session.cookie }));
    const imageHtml = await imagePreview.text();
    expect(imagePreview.status).toBe(200);
    expect(imageHtml).toContain(`<img src="${imageHref}" alt="pixel.png">`);
    expect(imageHtml).toContain(`href="${imageDirectory}">← 返回压缩包`);

    const markdown = await fixture.handler.handle(
      request(`${base}/file/1/preview/archive/1`, { cookie: session.cookie }),
    );
    expect(markdown.status).toBe(200);
    expect(markdown.headers.get("content-type")).toContain("text/plain");
    expect(markdown.headers.get("content-disposition")).toContain("inline");
    expect(await markdown.text()).toBe("# Synthetic archive\n");

    const csv = await fixture.handler.handle(
      request(`${base}/file/1/preview/archive/2`, { cookie: session.cookie }),
    );
    expect(csv.status).toBe(200);
    expect(await csv.text()).toBe("name,value\nalpha,1\n");
    expect((await fixture.handler.handle(
      request(`${base}/file/1/preview/archive/3`, { cookie: session.cookie }),
    )).status).toBe(409);
    expect((await fixture.handler.handle(
      request(`${markdownHref}/preview`),
    )).status).toBe(401);
  });

  it("大 Markdown 分段读取时仍按完整前缀安全渲染跨段语法", async () => {
    const source = [
      "# 第一段",
      "",
      "```text",
      "A".repeat(70_000),
      "```",
      "",
      "## 第二段",
      "",
      "B".repeat(70_000),
    ].join("\n");
    const bytes = Buffer.from(source);
    const byteLength = bytes.byteLength;
    const fixture = setup();
    const session = await login(fixture);
    const requestId = "request_large_markdown_output";
    const owner = pairedDeviceActor(makeDeviceId(fixture.deviceId));

    fixture.factory.privatePrompt = async (_input, lane) => {
      await recordMobileAgentFileOutput(fixture.harness.deps, actorKey(owner), requestId, {
        name: "长文档.md",
        kind: "file",
        mime_type: "text/markdown",
        byte_length: byteLength,
        read(start, end) {
          return bytes.subarray(start, end);
        },
      });
      lane.commit("长文档已生成。");
      lane.finish(false);
    };

    expect((await fixture.handler.handle(
      writeSession("/mobile/agent", { request_id: requestId, input: "生成长文档" }, session),
    )).status).toBe(200);
    const base = `/mobile/agent/${requestId}`;
    expect(await (
      await fixture.handler.handle(request(`${base}/events`, { cookie: session.cookie }))
    ).text()).toContain("长文档已生成。");

    const preview = await fixture.handler.handle(
      request(`${base}/output/1/preview`, { cookie: session.cookie }),
    );
    const html = await preview.text();
    expect(preview.status).toBe(200);
    expect(html).toContain("<h1>第一段</h1>");
    expect(html).toContain("<pre><code");
    expect(html).not.toContain("<h2>第二段</h2>");
    expect(html).toContain('id="pi-markdown-continuation"');
    const firstOffset = Number(
      html.match(/data-preview-offset="([0-9]+)"/u)?.[1],
    );
    expect(firstOffset).toBe(64 * 1024);

    const next = await fixture.handler.handle(
      request(`${base}/output/1/preview?offset=${firstOffset}`, {
        cookie: session.cookie,
      }),
    );
    expect(next.status).toBe(200);
    expect(next.headers.get("cache-control")).toContain("no-store");
    const nextBody = await next.json() as {
      readonly html: string;
      readonly offset: number;
      readonly total_bytes: number;
    };
    expect(nextBody.html).toContain("<h1>第一段</h1>");
    expect(nextBody.html).toContain("<h2>第二段</h2>");
    expect(nextBody.offset).toBe(128 * 1024);
    expect(nextBody.total_bytes).toBe(byteLength);

    const final = await fixture.handler.handle(
      request(`${base}/output/1/preview?offset=${nextBody.offset}`, {
        cookie: session.cookie,
      }),
    );
    const finalBody = await final.json() as {
      readonly html: string;
      readonly offset: number;
    };
    expect(finalBody.offset).toBe(byteLength);
    expect(finalBody.html).toContain("B".repeat(128));

    const invalid = await fixture.handler.handle(
      request(`${base}/output/1/preview?offset=65536&page=2`, {
        cookie: session.cookie,
      }),
    );
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toMatchObject({
      error: { code: "invalid_request" },
    });
  });

  it("multipart 图片只由原设备读取，并拒绝数量、格式和单张大小越界", async () => {
    const fixture = setup();
    const session = await login(fixture);
    const requestId = "request_mobile_image";
    const acceptancePath = `/mobile/agent/${requestId}?accepted=1`;
    const checkAcceptance = () => fixture.handler.handle(request(acceptancePath, { cookie: session.cookie }));
    expect(await (await checkAcceptance()).json()).toEqual({ accepted: false });
    const form = new FormData();
    form.set("request_id", requestId);
    form.set("input", "请查看这张合成图片");
    form.set("model_id", "fake-deep");
    form.set("thinking_level", "max");
    form.append(
      "images",
      new File(
        [Buffer.from(SYNTHETIC_PNG, "base64")],
        "synthetic.png",
        { type: "image/png" },
      ),
    );

    const submitted = await fixture.handler.handle(
      writeForm("/mobile/agent", form, session),
    );
    expect(submitted.status).toBe(200);
    const receipt = await checkAcceptance();
    expect(receipt.headers.get("cache-control")).toContain("no-store");
    expect(await receipt.json()).toEqual({ accepted: true });
    expect((await fixture.handler.handle(request(acceptancePath))).status).toBe(401);
    const submittedBody = await submitted.json() as {
      request: {
        request_id: string;
        images: Array<Record<string, unknown>>;
        model_settings: {
          model_id: string;
          thinking_level: string;
        };
      };
    };
    expect(submittedBody.request).toMatchObject({
      request_id: requestId,
      model_settings: {
        model_id: "fake-deep",
        thinking_level: "max",
      },
      images: [{
        index: 1,
        mime_type: "image/png",
        byte_length: Buffer.from(SYNTHETIC_PNG, "base64").byteLength,
      }],
    });

    const image = await fixture.handler.handle(
      request(`/mobile/agent/${requestId}/image/1`, {
        cookie: session.cookie,
      }),
    );
    expect(image.status).toBe(200);
    expect(image.headers.get("content-type")).toBe("image/png");
    expect(Buffer.from(await image.arrayBuffer()).toString("base64")).toBe(
      SYNTHETIC_PNG,
    );
    const page = await fixture.handler.handle(
      request(`/mobile/agent/${requestId}/page`, {
        cookie: session.cookie,
      }),
    );
    expect(await page.text()).toContain(
      `/mobile/agent/${requestId}/image/1`,
    );

    const sameRequest = new FormData();
    sameRequest.set("request_id", requestId);
    sameRequest.set("input", "请查看这张合成图片");
    sameRequest.set("model_id", "fake-deep");
    sameRequest.set("thinking_level", "max");
    sameRequest.append(
      "images",
      new File(
        [Buffer.from(SYNTHETIC_PNG, "base64")],
        "synthetic.png",
        { type: "image/png" },
      ),
    );
    expect(
      (
        await fixture.handler.handle(
          writeForm("/mobile/agent", sameRequest, session),
        )
      ).status,
    ).toBe(200);

    const changedRequest = new FormData();
    changedRequest.set("request_id", requestId);
    changedRequest.set("input", "请查看这张合成图片");
    changedRequest.append(
      "images",
      new File(["different"], "synthetic.png", { type: "image/png" }),
    );
    expect(
      (
        await fixture.handler.handle(
          writeForm("/mobile/agent", changedRequest, session),
        )
      ).status,
    ).toBe(409);

    const other = pairedDeviceActor(makeDeviceId("device_phone_image_other"));
    expect(() => fixture.agentRequests.isAccepted(other, requestId))
      .toThrow(expect.objectContaining({ code: "actor_mismatch" }));
    expect(() =>
      fixture.agentRequests.getImage(other, requestId, 1)
    ).toThrow(expect.objectContaining({ code: "actor_mismatch" }));

    const boundary = new FormData();
    boundary.set("request_id", "request_mobile_image_boundary");
    boundary.set("input", "边界大小的合成图片");
    boundary.append(
      "images",
      new File(
        [new Uint8Array(MOBILE_AGENT_MAX_IMAGE_BYTES)],
        "boundary.png",
        { type: "image/png" },
      ),
    );
    expect(
      (
        await fixture.handler.handle(
          writeForm("/mobile/agent", boundary, session),
        )
      ).status,
    ).toBe(200);

    const tooMany = new FormData();
    tooMany.set("request_id", "request_mobile_image_many");
    tooMany.set("input", "超过数量上限的图片");
    for (let index = 0; index < MOBILE_AGENT_MAX_IMAGES + 1; index += 1) {
      tooMany.append(
        "images",
        new File(["x"], `synthetic-${index}.png`, { type: "image/png" }),
      );
    }
    expect(
      (
        await fixture.handler.handle(
          writeForm("/mobile/agent", tooMany, session),
        )
      ).status,
    ).toBe(413);

    const wrongType = new FormData();
    wrongType.set("request_id", "request_mobile_image_type");
    wrongType.set("input", "错误格式");
    wrongType.append(
      "images",
      new File(["not an image"], "synthetic.txt", { type: "text/plain" }),
    );
    expect(
      (
        await fixture.handler.handle(
          writeForm("/mobile/agent", wrongType, session),
        )
      ).status,
    ).toBe(400);

    const oversized = new FormData();
    oversized.set("request_id", "request_mobile_image_large");
    oversized.set("input", "超大图片");
    oversized.append(
      "images",
      new File(
        [new Uint8Array(MOBILE_AGENT_MAX_IMAGE_BYTES + 1)],
        "synthetic.png",
        { type: "image/png" },
      ),
    );
    expect(
      (
        await fixture.handler.handle(
          writeForm("/mobile/agent", oversized, session),
        )
      ).status,
    ).toBe(413);
  });

  it("图片输入额度覆盖手机原片并保留统一的模型复制边界", () => {
    expect(MOBILE_AGENT_MAX_IMAGES).toBe(16);
    expect(MOBILE_AGENT_MAX_IMAGE_BYTES).toBe(32 * 1024 * 1024);
    expect(MOBILE_AGENT_MAX_TOTAL_IMAGE_BYTES).toBe(128 * 1024 * 1024);
  });

  it("multipart 文件与 Pi 生成结果只由原设备预览或下载", async () => {
    const fixture = setup({
      privateImageGenerator: {
        generate: async () => ({
          mime_type: "image/png",
          data: SYNTHETIC_PNG,
        }),
      },
    });
    const csv = '项目,金额\r\n"<script>",150\r\n=1+1,-25';
    fixture.factory.privatePrompt = async (_input, session) => {
      const write = session.tools.find(
        (tool) => tool.name === "write_private_output",
      );
      const image = session.tools.find(
        (tool) => tool.name === "generate_private_image",
      );
      await write!.execute("write", {
        name: "课程摘要.txt",
        content: "GATE03-SYNTHETIC-OUTPUT\n<script>不应执行</script>",
      });
      await image!.execute("image", {
        prompt: "合成图片",
      });
      await write!.execute("write-csv", { name: "预算.csv", mime_type: "text/csv", content: csv });
      await write!.execute("write-markdown", {
        name: "整理结果.md",
        content: "## 整理结果\n\n- 保留原文\n- 安全显示",
      });
      session.commit("结果已生成");
      session.finish(false);
    };
    const session = await login(fixture);
    const requestId = "request_mobile_files";
    const fileText = "## 阅读要求\n\n- GATE03-SYNTHETIC-ATTACHMENT\n- <script>不应执行</script>";
    const form = new FormData();
    form.set("request_id", requestId);
    form.set("input", "读取文件并整理");
    form.append(
      "files",
      new File([fileText], "课程要求.md", { type: "text/markdown" }),
    );
    const tsv = "项目\t说明\n课程\t原始字段";
    form.append("files", new File([tsv], "材料.tsv"));
    const audioBytes = "ID3-SYNTHETIC-AUDIO";
    form.append("files", new File([audioBytes], "访谈.mp3"));

    const submitted = await fixture.handler.handle(
      writeForm("/mobile/agent", form, session),
    );
    expect(submitted.status).toBe(200);
    expect(await submitted.json()).toMatchObject({
      request: {
        request_id: requestId,
        files: [{
          index: 1,
          name: "课程要求.md",
          mime_type: "text/markdown",
          preview_kind: "text",
          href: `/mobile/agent/${requestId}/file/1`,
        }, { index: 2, name: "材料.tsv", preview_kind: "text" }, {
          index: 3,
          name: "访谈.mp3",
          mime_type: "audio/mpeg",
          preview_kind: "audio",
        }],
      },
    });

    const file = await fixture.handler.handle(
      request(`/mobile/agent/${requestId}/file/1`, {
        cookie: session.cookie,
      }),
    );
    expect(file.status).toBe(200);
    expect(file.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(file.headers.get("content-disposition")).toContain("inline;");
    expect(await file.text()).toBe(fileText);
    const fileRange = await fixture.handler.handle(
      request(`/mobile/agent/${requestId}/file/1`, {
        cookie: session.cookie,
        range: "bytes=0-7",
      }),
    );
    expect(fileRange.status).toBe(206);
    expect(fileRange.headers.get("content-range")).toBe(
      `bytes 0-7/${Buffer.byteLength(fileText)}`,
    );
    expect(await fileRange.text()).toBe(Buffer.from(fileText).subarray(0, 8).toString());
    const markdownPreview = await fixture.handler.handle(
      request(`/mobile/agent/${requestId}/file/1/preview`, {
        cookie: session.cookie,
      }),
    );
    expect(markdownPreview.status).toBe(200);
    const markdownHtml = await markdownPreview.text();
    expect(markdownHtml).toContain("<h2>阅读要求</h2>");
    expect(markdownHtml).toContain("&lt;script&gt;不应执行&lt;/script&gt;");
    expect(markdownHtml).not.toContain("<script>不应执行</script>");
    expect(markdownHtml).toContain(
      `href="/mobile/agent/${requestId}/file/1" download`,
    );
    const audio = await fixture.handler.handle(
      request(`/mobile/agent/${requestId}/file/3`, {
        cookie: session.cookie,
      }),
    );
    expect(audio.status).toBe(200);
    expect(audio.headers.get("content-type")).toBe("audio/mpeg");
    expect(audio.headers.get("content-disposition")).toContain("inline;");
    expect(audio.headers.get("accept-ranges")).toBe("bytes");
    expect(await audio.text()).toBe(audioBytes);
    const audioRange = await fixture.handler.handle(
      request(`/mobile/agent/${requestId}/file/3`, {
        cookie: session.cookie,
        range: "bytes=4-10",
      }),
    );
    expect(audioRange.status).toBe(206);
    expect(audioRange.headers.get("content-range")).toBe(
      `bytes 4-10/${Buffer.byteLength(audioBytes)}`,
    );
    expect(await audioRange.text()).toBe(audioBytes.slice(4, 11));

    const owner = pairedDeviceActor(makeDeviceId(fixture.deviceId));
    await vi.waitFor(() =>
      expect(fixture.agentRequests.get(owner, requestId).state).toBe("settled"),
    );
    expect(fixture.agentRequests.get(owner, requestId).outputs).toMatchObject([
      {
        kind: "file",
        name: "课程摘要.txt",
        href: `/mobile/agent/${requestId}/output/1`,
      },
      {
        kind: "image",
        name: "pi-image.png",
        mime_type: "image/png",
        href: `/mobile/agent/${requestId}/output/2`,
      },
      { kind: "file", name: "预算.csv", href: `/mobile/agent/${requestId}/output/3` },
      {
        kind: "file",
        name: "整理结果.md",
        mime_type: "text/plain",
        href: `/mobile/agent/${requestId}/output/4`,
      },
    ]);
    const textOutput = await fixture.handler.handle(
      request(`/mobile/agent/${requestId}/output/1`, {
        cookie: session.cookie,
      }),
    );
    expect(await textOutput.text()).toBe(
      "GATE03-SYNTHETIC-OUTPUT\n<script>不应执行</script>",
    );
    const textPreview = await fixture.handler.handle(
      request(`/mobile/agent/${requestId}/output/1/preview`, {
        cookie: session.cookie,
      }),
    );
    expect(textPreview.status).toBe(200);
    expect(textPreview.headers.get("cache-control")).toContain("no-store");
    const textPreviewHtml = await textPreview.text();
    expect(textPreviewHtml).toContain("GATE03-SYNTHETIC-OUTPUT");
    expect(textPreviewHtml).toContain("&lt;script&gt;不应执行&lt;/script&gt;");
    expect(textPreviewHtml).not.toContain("<script>不应执行</script>");
    expect(textPreviewHtml).toContain(
      `href="/mobile/agent/${requestId}/output/1" download`,
    );
    const imageOutput = await fixture.handler.handle(
      request(`/mobile/agent/${requestId}/output/2`, {
        cookie: session.cookie,
      }),
    );
    expect(imageOutput.headers.get("content-type")).toBe("image/png");
    expect(Buffer.from(await imageOutput.arrayBuffer()).toString("base64")).toBe(
      SYNTHETIC_PNG,
    );
    const page = await fixture.handler.handle(
      request(`/mobile/agent/${requestId}/page`, {
        cookie: session.cookie,
      }),
    );
    const html = await page.text();
    expect(html).toContain("<h1>已回复</h1>");
    expect(html).toContain("本次附件");
    expect(html).toContain("结果附件");
    const stream = await fixture.handler.handle(
      request(`/mobile/agent/${requestId}/events`, { cookie: session.cookie }),
    );
    const [completed] = parseSseEvents(await stream.text());
    const resultHtml = completed?.results_html;
    expect(typeof resultHtml).toBe("string");
    expect(resultHtml).toContain(`href="/mobile/agent/${requestId}/output/2/preview"`);
    expect(resultHtml).not.toContain("GATE03-SYNTHETIC-OUTPUT");
    expect(resultHtml).not.toContain(SYNTHETIC_PNG);
    expect(html).toContain(`<div id="pi-agent-results">${resultHtml}</div>`);
    const answer = html.indexOf("<h2>答复</h2>");
    const outputs = html.indexOf("<h2>结果附件</h2>");
    const next = html.indexOf('<section class="mobile-agent-next">');
    const original = html.indexOf(
      '<details class="mobile-card mobile-agent-original">',
    );
    expect(answer).toBeGreaterThan(-1);
    expect(outputs).toBeGreaterThan(answer);
    expect(next).toBeGreaterThan(outputs);
    expect(original).toBeGreaterThan(next);
    expect(html).toContain(`/mobile/agent/${requestId}/output/2`);
    expect(html).toContain(
      `<audio controls preload="none" src="/mobile/agent/${requestId}/file/3">`,
    );
    const tsvPath = `/mobile/agent/${requestId}/file/2`;
    const csvPath = `/mobile/agent/${requestId}/output/3`;
    const markdownPath = `/mobile/agent/${requestId}/output/4`;
    const textPath = `/mobile/agent/${requestId}/output/1`;
    expect(html).toContain(`href="/mobile/agent/${requestId}/file/1/preview"`);
    expect(html).toContain(`href="${textPath}/preview"`);
    expect(html).toContain(`href="${tsvPath}/preview"`);
    expect(html).toContain(`href="${csvPath}/preview"`);
    expect(html).toContain(`href="${markdownPath}/preview"`);
    const get = (path: string) => fixture.handler.handle(request(path, { cookie: session.cookie }));
    const csvPreview = await get(`${csvPath}/preview?header=1`);
    expect(csvPreview.status).toBe(200);
    expect(csvPreview.headers.get("cache-control")).toContain("no-store");
    const table = await csvPreview.text();
    expect(table).toContain('<th scope="col">项目</th>');
    expect(table).toContain("<td>&lt;script&gt;</td><td>150</td>");
    expect(table).toContain("<td>=1+1</td><td>-25</td>");
    expect(table).toContain(`href="${csvPath}" download`);
    expect(await (await get(`${tsvPath}/preview?header=1`)).text()).toContain("<td>课程</td><td>原始字段</td>");
    const generatedMarkdown = await get(`${markdownPath}/preview`);
    expect(generatedMarkdown.status).toBe(200);
    expect(await generatedMarkdown.text()).toContain("<h2>整理结果</h2>");
    expect(await (await get(csvPath)).text()).toBe(csv);
    expect(await (await get(tsvPath)).text()).toBe(tsv);
    expect((await fixture.handler.handle(request(`${csvPath}/preview`))).status).toBe(401);
    expect((await get(`${csvPath}/preview?row=1&row=2`)).status).toBe(400);

    const other = pairedDeviceActor(makeDeviceId("device_phone_file_other"));
    expect(() => fixture.agentRequests.getFile(other, requestId, 1)).toThrow(
      expect.objectContaining({ code: "actor_mismatch" }),
    );
  });

  it("首页保留最近五条提问，完整记录仍可按同一设备读取", async () => {
    const fixture = setup();
    const session = await login(fixture);
    const labels = Array.from({ length: 6 }, (_, index) => `RECENT-QUESTION-${index}`);
    for (const [index, label] of labels.entries()) {
      const submitted = await fixture.handler.handle(
        writeSession(
          "/mobile/agent",
          { request_id: `request_recent_${index}`, input: label },
          session,
        ),
      );
      expect(submitted.status).toBe(200);
    }

    const actor = pairedDeviceActor(makeDeviceId(fixture.deviceId));
    await vi.waitFor(() => {
      const summaries = fixture.agentRequests.list(actor);
      expect(summaries).toHaveLength(6);
      expect(summaries.every((summary) => summary.state === "settled")).toBe(true);
    });
    const summaries = fixture.agentRequests.list(actor);
    const visible = summaries.slice(0, 5);
    const hiddenOnHome = summaries[5]!;

    const home = await fixture.handler.handle(
      request("/mobile", { cookie: session.cookie }),
    );
    const homeHtml = await home.text();
    expect(homeHtml).toContain("查看全部 6 条对话");
    for (const summary of visible) expect(homeHtml).toContain(summary.label);
    expect(homeHtml).not.toContain(hiddenOnHome.label);

    const history = await fixture.handler.handle(
      request("/mobile/agent/history", { cookie: session.cookie }),
    );
    expect(await history.json()).toMatchObject({ requests: summaries });
    const historyPage = await fixture.handler.handle(
      request("/mobile/agent/history/page", { cookie: session.cookie }),
    );
    const historyHtml = await historyPage.text();
    for (const label of labels) expect(historyHtml).toContain(label);
  });

  it.each(["text", "document_sources", "outputs", "same_render", "failed", "legacy_done", "back_navigation", "foreground", "session_expired"] as const)("原请求页以持久答复结束并展示 %s", async (result) => {
    const requestId = "request_mobile_stream_script";
    const requestPath = `/mobile/agent/${requestId}`;
    const fixture = result === "session_expired" ? setup() : undefined;
    let streamCookie = "";
    if (fixture !== undefined) {
      fixture.factory.privatePrompt = (_input, lane) => { lane.commit(RESPONSE_CANARY); lane.finish(false); };
      const session = await login(fixture);
      expect((await fixture.handler.handle(writeSession("/mobile/agent", {
        request_id: requestId, input: PRIVATE_CANARY,
      }, session))).status).toBe(200);
      fixture.harness.clock.advanceMs(MOBILE_SESSION_TTL_MS);
      streamCookie = session.cookie;
      const refresh = await fixture.handler.handle(new Request(ORIGIN + requestPath + "/page", {
        headers: { cookie: streamCookie, accept: "text/html", "sec-fetch-site": "same-origin" },
      }));
      expect(refresh.status).toBe(200);
      const previousPage = await refresh.text();
      expect(previousPage).toContain(`name="pi-tailscale-return" content="${requestPath}/page"`);
      expect(previousPage).not.toContain(PRIVATE_CANARY);
      expect(previousPage).not.toContain(RESPONSE_CANARY);
    }
    const fetch = vi.fn(async (path: string, init: RequestInit) => {
      if (fixture === undefined) throw new Error("unexpected request");
      const headers = new Headers(init.headers);
      headers.set("cookie", streamCookie);
      if (init.method === "POST") headers.set("origin", ORIGIN);
      const response = await fixture.handler.handle(new Request(ORIGIN + path, { ...init, headers }));
      if (path === "/mobile/tailscale/session") streamCookie = cookieOf(response);
      return response;
    });
    const title = { textContent: "处理进度" };
    const liveStatus = { textContent: "" };
    const liveHistory = { textContent: "", hidden: true };
    const liveQueue = { textContent: "", hidden: true };
    const contextLine = { textContent: "", hidden: true };
    const clearQueue = {
      hidden: true,
      addEventListener: () => undefined,
    };
    const outputClasses = new Set<string>();
    let outputHtml = "";
    let innerHtmlWrites = 0;
    const output = {
      textContent: "",
      get innerHTML() {
        return outputHtml;
      },
      set innerHTML(value: string) {
        innerHtmlWrites += 1;
        outputHtml = value;
      },
      getBoundingClientRect: () => ({ bottom: 0 }),
      classList: {
        add: (name: string) => outputClasses.add(name),
        remove: (name: string) => outputClasses.delete(name),
        contains: (name: string) => outputClasses.has(name),
      },
    };
    const panel = {
      hidden: false,
      ariaBusy: "true",
      setAttribute: (name: string, value: string) => {
        if (name === "aria-busy") panel.ariaBusy = value;
      },
    };
    const state = { hidden: true, textContent: "正在处理" };
    const heading = { textContent: "正在处理" };
    const working = { hidden: false };
    const refresh = { hidden: true };
    const actions = { hidden: false };
    const results = { innerHTML: "" };
    const settingChanges = new Map<string, () => void>();
    const radio = (value: string, checked: boolean, attributes: Record<string, string> = {}) => ({
      value, checked, disabled: false, parentElement: { hidden: false },
      getAttribute: (name: string) => attributes[name] ?? null,
      addEventListener: (_name: string, listener: () => void) => settingChanges.set(value, listener),
    });
    const fast = radio("fast", true, { "data-agent-label": "合成快速", "data-thinking-levels": "off" });
    const reasoning = radio("reasoning", false, { "data-agent-label": "合成推理", "data-thinking-levels": "medium,high" });
    const [off, medium, high] = [radio("off", true), radio("medium", false), radio("high", false)];
    const modelLabel = { textContent: "合成快速" };
    const thinkingLabel = { textContent: "关闭" };
    const activeSettingsStatus = { textContent: "" };
    const status = {
      textContent: "",
      className: "",
      appendChild: () => undefined,
    };
    const replace = vi.fn();
    class SyntheticEventSource {
      onmessage: ((message: { data: string }) => void) | undefined;
      onopen: (() => void) | undefined;
      onerror: (() => void) | undefined;
      readonly close = vi.fn();
      readyState = 0;

      constructor(url: string) {
        expect(url).toBe(`/mobile/agent/${requestId}/events`);
        source = this;
      }
    }
    let source: SyntheticEventSource | undefined;
    const animationFrames: Array<() => void> = [];
    const pageEvents = new Map<string, (event: { persisted?: boolean }) => void>();
    const documentEvents = new Map<string, () => void>();
    let visibilityState = "visible";

    new Script(MOBILE_APP_SCRIPT).runInNewContext({
      document: {
        body: { getAttribute: () => "agent" },
        get visibilityState() { return visibilityState; },
        addEventListener: (name: string, callback: () => void) => documentEvents.set(name, callback),
        querySelector: () => null,
        querySelectorAll: (selector: string) => selector === '[data-agent-model-option="active"]' ? [fast, reasoning]
          : selector === '[data-agent-thinking-input="active"]' ? [off, medium, high] : [],
        getElementById: (id: string) => {
          switch (id) {
            case "pi-agent-active-request-id":
              return { value: requestId };
            case "pi-agent-live-response":
              return panel;
            case "pi-agent-live-title":
              return title;
            case "pi-agent-live-status":
              return liveStatus;
            case "pi-agent-live-history":
              return liveHistory;
            case "pi-agent-live-queue":
              return liveQueue;
            case "pi-agent-context":
              return contextLine;
            case "pi-agent-clear-queue":
              return clearQueue;
            case "pi-agent-live-text":
              return output;
            case "pi-agent-state":
              return state;
            case "pi-agent-request-title":
              return heading;
            case "pi-agent-working":
              return working;
            case "pi-agent-refresh":
              return refresh;
            case "pi-agent-active-actions":
              return actions;
            case "pi-agent-active-settings-summary":
              return { querySelector: (selector: string) => selector === "[data-agent-settings-model]" ? modelLabel : thinkingLabel };
            case "pi-agent-active-settings-status":
              return activeSettingsStatus;
            case "pi-agent-active-settings-apply":
              return { addEventListener: (_: string, listener: () => void) => settingChanges.set("apply", listener) };
            case "pi-agent-results":
              return results;
            case "pi-status":
              return status;
            default:
              return null;
          }
        },
      },
      fetch,
      window: {
        EventSource: SyntheticEventSource,
        requestAnimationFrame: (callback: () => void) => {
          animationFrames.push(callback);
          return animationFrames.length;
        },
        setTimeout: () => 1,
        clearTimeout: () => undefined,
        location: {
          pathname: `/mobile/agent/${requestId}/page`,
          replace,
        },
        addEventListener: (name: string, callback: (event: { persisted?: boolean }) => void) => {
          pageEvents.set(name, callback);
        },
      },
    });
    if (source === undefined) throw new Error("missing event source");
    source.onmessage?.({
      data: JSON.stringify({
        type: "snapshot",
        sequence: 1,
        state: "running",
        text: "临时",
        activity: "conversation",
        input_queue: { steering: 1, follow_up: 0 },
        context: { percent: 64 },
        model_settings: { model_id: "reasoning", thinking_level: "high" },
      }),
    });
    expect(title.textContent).toBe("处理进度");
    expect(liveStatus.textContent).toBe("正在查阅群聊");
    expect(contextLine).toEqual({ textContent: "上下文 · 约 64% 已用", hidden: false });
    expect(liveQueue.hidden).toBe(false);
    expect(liveQueue.textContent).toBe(
      "1 条引导正在排队，当前步骤完成后再接入。",
    );
    expect(liveHistory.hidden).toBe(true);
    expect(clearQueue.hidden).toBe(false);
    expect(modelLabel.textContent).toBe("合成推理");
    expect(thinkingLabel.textContent).toBe("高");
    expect(reasoning.checked && high.checked).toBe(true);
    fast.checked = true;
    reasoning.checked = false;
    settingChanges.get("fast")?.();
    if (result === "foreground") {
      settingChanges.get("apply")?.();
      await vi.waitFor(() => expect(activeSettingsStatus.textContent).toContain("暂时无法核对"));
      expect(fetch.mock.calls.map(([path, init]) => [path, init.method])).toEqual([
        [requestPath + "/settings", "POST"], [requestPath, "GET"],
      ]);
    }
    source.onmessage?.({
      data: JSON.stringify({
        type: "delta",
        sequence: 2,
        delta: "回答",
        html: "<p>临时回答</p>\n",
      }),
    });
    expect(output.textContent).toBe("临时");
    expect(liveStatus.textContent).toBe("正在整理答复");
    expect(outputClasses.has("is-streaming")).toBe(true);
    animationFrames.shift()?.();
    expect(output.innerHTML).toBe("<p>临时回答</p>\n");
    source.onmessage?.({
      data: JSON.stringify({
        type: "snapshot",
        sequence: 3,
        state: "running",
        text: "临时回答",
        activity: "composing",
        completed_activities: ["conversation", "documents"],
        retry: { attempt: 1, max_attempts: 3, delay_ms: 2000 },
        model_settings: { model_id: "reasoning", thinking_level: "medium" },
      }),
    });
    expect(liveStatus.textContent).toBe(
      "连接暂时中断，正在自动恢复（第 1/3 次），约 2 秒后继续",
    );
    expect(liveHistory.textContent).toBe("此前查看：群聊、飞书文档");
    expect(liveHistory.hidden).toBe(false);
    expect(thinkingLabel.textContent).toBe("中");
    expect(fast.checked && off.checked).toBe(true);
    expect(outputClasses.has("is-streaming")).toBe(false);
    expect(liveQueue.hidden).toBe(true);
    expect(clearQueue.hidden).toBe(true);
    source.onerror?.();
    expect(liveStatus.textContent).toBe("连接已断开，正在重连");
    expect(refresh.hidden).toBe(false);
    source.onopen?.();
    expect(refresh.hidden).toBe(true);
    source.onmessage?.({
      data: JSON.stringify({
        type: "snapshot",
        sequence: 2,
        state: "running",
        text: "",
        activity: "composing",
        completed_activities: ["conversation", "documents"],
        context: { compaction: "running" },
        model_settings: { model_id: "fast", thinking_level: "off" },
      }),
    });
    expect(liveStatus.textContent).toBe("正在整理答复");
    if (result === "foreground") expect(activeSettingsStatus.textContent).toContain("已更新");
    expect(contextLine).toEqual({ textContent: "正在整理上下文", hidden: false });
    expect(output.textContent).toBe("");
    expect(liveHistory.textContent).toBe("此前查看：群聊、飞书文档");
    source.onmessage?.({
      data: JSON.stringify({
        type: "delta",
        sequence: 3,
        delta: "已恢复",
      }),
    });
    source.onmessage?.({
      data: JSON.stringify({
        type: "snapshot",
        sequence: 4,
        state: "running",
        text: "已恢复",
        activity: "composing",
        completed_activities: ["conversation", "documents"],
        model_settings: { model_id: "reasoning", thinking_level: "medium" },
      }),
    });
    expect(reasoning.checked && medium.checked).toBe(true);
    source.onmessage?.({
      data: JSON.stringify({
        type: "delta",
        sequence: 5,
        delta: "，继续",
      }),
    });
    expect(output.textContent).toBe("已恢复");
    animationFrames.shift()?.();
    animationFrames.shift()?.();
    expect(output.textContent).toBe("已恢复，继续");
    if (result === "same_render") {
      source.onmessage?.({
        data: JSON.stringify({
          type: "delta",
          sequence: 6,
          delta: "，完成",
          html: "<p>已恢复，继续，完成</p>\n",
        }),
      });
      animationFrames.shift()?.();
      expect(output.innerHTML).toBe("<p>已恢复，继续，完成</p>\n");
    }
    const writesBeforeDone = innerHtmlWrites;
    const resultHtml = result === "document_sources" ? "本次依据"
      : result === "outputs" ? "<h2>结果附件</h2>" : "<h2>下一步</h2>";
    if (result === "back_navigation") {
      const cachedSource = source;
      pageEvents.get("pageshow")?.({ persisted: false });
      expect(source).toBe(cachedSource);
      pageEvents.get("pagehide")?.({ persisted: true });
      expect(cachedSource.close).toHaveBeenCalledOnce();
      pageEvents.get("pageshow")?.({ persisted: true });
      expect(source).not.toBe(cachedSource);
      expect(liveStatus.textContent).toBe("正在恢复实时答复");
      const restoredSource = source;
      pageEvents.get("pageshow")?.({ persisted: true });
      cachedSource.onerror?.();
      cachedSource.onmessage?.({ data: JSON.stringify({ type: "delta", sequence: 100, delta: "旧连接" }) });
      expect(source).toBe(restoredSource);
      expect(liveStatus.textContent).toBe("正在恢复实时答复");
      expect(output.textContent).toBe("已恢复，继续");
    }
    if (result === "foreground") {
      const backgroundConnection = source;
      visibilityState = "hidden";
      documentEvents.get("visibilitychange")?.();
      expect(backgroundConnection.close).toHaveBeenCalledOnce();
      pageEvents.get("online")?.({});
      expect(source).toBe(backgroundConnection);

      visibilityState = "visible";
      documentEvents.get("visibilitychange")?.();
      const foregroundConnection = source;
      expect(foregroundConnection).not.toBe(backgroundConnection);
      expect(liveStatus.textContent).toBe("正在恢复实时答复");
      pageEvents.get("pageshow")?.({ persisted: true });
      backgroundConnection.onmessage?.({ data: JSON.stringify({ type: "delta", sequence: 100, delta: "旧连接" }) });
      expect(source).toBe(foregroundConnection);
      expect(output.textContent).toBe("已恢复，继续");

      pageEvents.get("offline")?.({});
      expect(foregroundConnection.close).toHaveBeenCalledOnce();
      expect(liveStatus.textContent).toContain("网络已断开");
      expect(refresh.hidden).toBe(false);
      pageEvents.get("online")?.({});
      const reconnected = source;
      expect(reconnected).not.toBe(foregroundConnection);
      reconnected.onopen?.();
      pageEvents.get("online")?.({});
      expect(source).toBe(reconnected);
      expect(refresh.hidden).toBe(true);
    }
    if (fixture !== undefined) {
      const expired = source;
      expired.readyState = 2;
      expired.onerror?.();
      expired.onerror?.();
      await vi.waitFor(() => expect(source).not.toBe(expired));
      expect(expired.close).toHaveBeenCalledOnce();
      expect(output.textContent).toBe("已恢复，继续");
      expect(fetch.mock.calls.map(([path, init]) => [path, init.method])).toEqual([
        [requestPath + "?accepted=1", "GET"],
        ["/mobile/tailscale/session", "POST"],
        [requestPath + "?accepted=1", "GET"],
      ]);
      const reopened = await fixture.handler.handle(request(requestPath + "/events", { cookie: streamCookie }));
      expect(await reopened.text()).toContain(RESPONSE_CANARY);
      expect(fixture.factory.openPrivateCalls).toBe(1);
    }
    source.onerror?.();
    source.onopen?.();
    source.onmessage?.({
      data: JSON.stringify({
        type: "done",
        sequence: 0,
        ...(result === "failed" || result === "legacy_done" ? {} : { results_html: resultHtml }),
        request: {
          request_id: requestId,
          state: result === "failed" ? "failed" : "settled",
          context: { compaction: "compacted" },
          response: result === "same_render"
            ? "已恢复，继续，完成\n"
            : "**最终**权威答复",
          response_html: result === "same_render"
            ? "<p>已恢复，继续，完成</p>\n"
            : "<p><strong>最终</strong>权威答复</p>\n",
          artifacts: [],
          ...(result === "document_sources" ? {
            document_sources: [{
              title: "工作手册",
              source_url: "https://docs.example.test/docx/handbook",
            }],
          } : {}),
          ...(result === "outputs" ? {
            outputs: [{ kind: "image", name: "原图-1.png" }],
          } : {}),
        },
      }),
    });
    expect(source.close).toHaveBeenCalledOnce();
    if (result === "failed" || result === "legacy_done") {
      expect(replace).toHaveBeenCalledWith(`/mobile/agent/${requestId}/page`);
      expect(innerHtmlWrites).toBe(writesBeforeDone);
      return;
    }
    expect(output.innerHTML).toBe(
      result === "same_render"
        ? "<p>已恢复，继续，完成</p>\n"
        : "<p><strong>最终</strong>权威答复</p>\n",
    );
    expect(innerHtmlWrites).toBe(
      writesBeforeDone + (result === "same_render" ? 0 : 1),
    );
    expect(title.textContent).toBe("答复");
    expect(contextLine).toEqual({ textContent: "已整理较早内容", hidden: false });
    expect(liveStatus.textContent).toBe("");
    expect(liveHistory.hidden).toBe(true);
    expect(liveQueue.hidden).toBe(true);
    expect(panel.ariaBusy).toBe("false");
    expect(state.textContent).toBe("已完成");
    expect(state.hidden).toBe(false);
    expect(heading.textContent).toBe("已回复");
    expect(working.hidden).toBe(true);
    expect(actions.hidden).toBe(true);
    expect(results.innerHTML).toBe(resultHtml);
    expect(replace).not.toHaveBeenCalled();
    expect(status.textContent).toBe("");
    if (result === "back_navigation") {
      const completedSource = source;
      pageEvents.get("pagehide")?.({ persisted: true });
      pageEvents.get("pageshow")?.({ persisted: true });
      expect(source).toBe(completedSource);
    }
    if (result === "foreground") {
      const completedSource = source;
      visibilityState = "hidden";
      documentEvents.get("visibilitychange")?.();
      visibilityState = "visible";
      documentEvents.get("visibilitychange")?.();
      pageEvents.get("online")?.({});
      expect(source).toBe(completedSource);
      expect(fetch).toHaveBeenCalledTimes(2);
    }
  });

  it("事件流先补齐已有增量，再以已持久化的权威答复结束", async () => {
    const fixture = setup();
    let release: (() => void) | undefined;
    fixture.factory.privatePrompt = (_input, session) =>
      new Promise<void>((resolve) => {
        session.emitDelta("上一段");
        session.emit({ type: "message_started" });
        session.emitDelta("第一段");
        session.emitDelta("第二段");
        release = () => {
          session.commit(`${RESPONSE_CANARY}: 权威答复`);
          session.finish(false);
          resolve();
        };
      });
    const session = await login(fixture);
    const requestId = "request_mobile_stream";
    const submitted = await fixture.handler.handle(
      writeSession(
        "/mobile/agent",
        { request_id: requestId, input: PRIVATE_CANARY },
        session,
      ),
    );
    expect(submitted.status).toBe(200);
    await vi.waitFor(() => expect(release).toBeTypeOf("function"));

    const response = await fixture.handler.handle(
      request(`/mobile/agent/${requestId}/events`, {
        cookie: session.cookie,
      }),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain(
      "text/event-stream",
    );
    expect(release).toBeTypeOf("function");
    release?.();

    const events = parseSseEvents(await response.text());
    expect(events[0]).toMatchObject({
      type: "snapshot",
      sequence: 4,
      state: "running",
      text: "第一段第二段",
      html: "<p>第一段第二段</p>\n",
    });
    expect(events.at(-1)).toMatchObject({
      type: "done",
      request: {
        request_id: requestId,
        state: "settled",
        response: `${RESPONSE_CANARY}: 权威答复`,
        response_html: `<p>${RESPONSE_CANARY}: 权威答复</p>\n`,
      },
    });
    expect(events.map((event) => event.sequence)).toEqual(
      [...events.map((event) => event.sequence)].sort(
        (left, right) => Number(left) - Number(right),
      ),
    );
    expect(new Set(events.map((event) => event.sequence)).size).toBe(
      events.length,
    );
    expect(fixture.factory.openPrivateCalls).toBe(1);

    const replay = await fixture.handler.handle(
      request(`/mobile/agent/${requestId}/events`, {
        cookie: session.cookie,
      }),
    );
    expect(parseSseEvents(await replay.text())).toEqual([
      {
        type: "done",
        sequence: 0,
        results_html: expect.stringContaining("继续对话"),
        request: expect.objectContaining({
          request_id: requestId,
          state: "settled",
          response: `${RESPONSE_CANARY}: 权威答复`,
        }),
      },
    ]);
    expect(fixture.factory.openPrivateCalls).toBe(1);
  });

  it("工具阶段进入晚连接快照，结束与重复事件不会泄露工具细节", async () => {
    const fixture = setup();
    let drive: ((event: LaneRuntimeEvent) => void) | undefined;
    let release: (() => void) | undefined;
    fixture.factory.privatePrompt = (_input, session) =>
      new Promise<void>((resolve) => {
        session.emit({
          type: "tool_started",
          tool_call_id: "call-CANARY-FIRST",
          stage: "conversation",
        });
        drive = (event) => session.emit(event);
        release = () => {
          session.commit(`${RESPONSE_CANARY}: 工具阶段完成`);
          session.finish(false);
          resolve();
        };
      });
    const session = await login(fixture);
    const requestId = "request_mobile_tool_progress";
    const submitted = await fixture.handler.handle(
      writeSession(
        "/mobile/agent",
        { request_id: requestId, input: PRIVATE_CANARY },
        session,
      ),
    );
    expect(submitted.status).toBe(200);
    await vi.waitFor(() => expect(drive).toBeTypeOf("function"));

    const connect = () => fixture.handler.handle(
      request(`/mobile/agent/${requestId}/events`, { cookie: session.cookie }),
    );
    const initial = (await connect()).body?.getReader();
    if (initial === undefined) throw new Error("missing event stream");
    const first = await initial.read();
    expect(parseSseEvents(new TextDecoder().decode(first.value))[0]).toMatchObject({
      type: "snapshot", activity: "conversation",
    });
    await initial.cancel();
    drive?.({
      type: "tool_started",
      tool_call_id: "call-CANARY-FIRST",
      stage: "conversation",
    });
    drive?.({
      type: "tool_started",
      tool_call_id: "call-CANARY-SECOND",
      stage: "documents",
    });
    const response = await connect();
    drive?.({
      type: "tool_finished",
      tool_call_id: "call-CANARY-SECOND",
      stage: "documents",
    });
    drive?.({
      type: "tool_finished",
      tool_call_id: "call-CANARY-FIRST",
      stage: "conversation",
    });
    drive?.({
      type: "tool_finished",
      tool_call_id: "call-CANARY-FIRST",
      stage: "conversation",
    });
    drive?.({
      type: "retry",
      retry: { attempt: 1, max_attempts: 3, delay_ms: 2000 },
    });
    drive?.({ type: "message_started" });
    fixture.factory.lastPrivate.emitDelta("正在收口");
    release?.();

    const text = await response.text();
    const events = parseSseEvents(text);
    expect(
      events.filter((event) => event.type === "snapshot"),
    ).toEqual([
      {
        type: "snapshot",
        sequence: 2,
        state: "running",
        text: "",
        activity: "documents",
      },
      {
        type: "snapshot",
        sequence: 3,
        state: "running",
        text: "",
        activity: "conversation",
        completed_activities: ["documents"],
      },
      {
        type: "snapshot",
        sequence: 4,
        state: "running",
        text: "",
        activity: "composing",
        completed_activities: ["documents", "conversation"],
      },
      {
        type: "snapshot",
        sequence: 5,
        state: "running",
        text: "",
        activity: "composing",
        completed_activities: ["documents", "conversation"],
        retry: { attempt: 1, max_attempts: 3, delay_ms: 2000 },
      },
      {
        type: "snapshot",
        sequence: 6,
        state: "running",
        text: "",
        activity: "composing",
        completed_activities: ["documents", "conversation"],
      },
      expect.objectContaining({
        type: "snapshot",
        sequence: 8,
        state: "running",
        text: `${RESPONSE_CANARY}: 工具阶段完成`,
        html: `<p>${RESPONSE_CANARY}: 工具阶段完成</p>\n`,
        activity: "composing",
        completed_activities: ["documents", "conversation"],
      }),
    ]);
    expect(events.find((event) => event.type === "delta")).toMatchObject({
      sequence: 7,
      delta: "正在收口",
      html: "<p>正在收口</p>\n",
    });
    expect(events.at(-1)).toMatchObject({
      type: "done",
      request: {
        request_id: requestId,
        state: "settled",
      },
    });
    expect(text).not.toMatch(/CANARY-FIRST|CANARY-SECOND|feishu_group/u);
    expect(fixture.factory.openPrivateCalls).toBe(1);
  });

  it("流式 Markdown 即时修复并按有界节奏刷新", async () => {
    const fixture = setup();
    let emitDelta: ((delta: string) => void) | undefined;
    let release: (() => void) | undefined;
    fixture.factory.privatePrompt = (_input, session) =>
      new Promise<void>((resolve) => {
        emitDelta = (delta) => session.emitDelta(delta);
        release = () => {
          session.commit("**正在处理**。");
          session.finish(false);
          resolve();
        };
      });
    const session = await login(fixture);
    const requestId = "request_mobile_stream_markdown";
    const submitted = await fixture.handler.handle(
      writeSession(
        "/mobile/agent",
        { request_id: requestId, input: PRIVATE_CANARY },
        session,
      ),
    );
    expect(submitted.status).toBe(200);
    await vi.waitFor(() => expect(emitDelta).toBeTypeOf("function"));

    const events: MobileAgentRequestStreamEvent[] = [];
    const unsubscribe = fixture.agentRequests.subscribe(
      pairedDeviceActor(makeDeviceId(fixture.deviceId)),
      requestId,
      (event) => events.push(event),
    );
    emitDelta?.("**正在");
    expect(events.at(-1)).toMatchObject({
      type: "delta",
      delta: "**正在",
      html: "<p><strong>正在</strong></p>\n",
    });

    emitDelta?.("处理**");
    expect(events.at(-1)).toMatchObject({
      type: "delta",
      delta: "处理**",
    });
    expect(events.at(-1)).not.toHaveProperty("html");

    const resumedEvents: MobileAgentRequestStreamEvent[] = [];
    const disconnect = fixture.agentRequests.subscribe(
      pairedDeviceActor(makeDeviceId(fixture.deviceId)),
      requestId,
      (event) => resumedEvents.push(event),
    );
    expect(resumedEvents).toMatchObject([{
      type: "snapshot",
      text: "**正在处理**",
      html: "<p><strong>正在处理</strong></p>\n",
    }]);
    disconnect();

    fixture.harness.clock.advanceMs(120);
    emitDelta?.("。");
    expect(events.at(-1)).toMatchObject({
      type: "delta",
      delta: "。",
      html: "<p><strong>正在处理</strong>。</p>\n",
    });

    release?.();
    await vi.waitFor(() =>
      expect(events.at(-1)).toMatchObject({ type: "done" })
    );
    unsubscribe();
  });

  it("无进展时长只按最近一次模型或工具进展计算", async () => {
    const fixture = setup();
    let drive: ((event: LaneRuntimeEvent) => void) | undefined;
    let release: (() => void) | undefined;
    fixture.factory.privatePrompt = (_input, session) =>
      new Promise<void>((resolve) => {
        session.emit({
          type: "tool_started",
          tool_call_id: "call-watchdog",
          stage: "conversation",
        });
        drive = (event) => session.emit(event);
        release = () => {
          session.commit(`${RESPONSE_CANARY}: 无进展测试完成`);
          session.finish(false);
          resolve();
        };
      });
    const session = await login(fixture);
    const requestId = "request_mobile_watchdog";
    const submitted = await fixture.handler.handle(
      writeSession(
        "/mobile/agent",
        { request_id: requestId, input: PRIVATE_CANARY },
        session,
      ),
    );
    expect(submitted.status).toBe(200);
    await vi.waitFor(() => expect(drive).toBeTypeOf("function"));

    fixture.harness.clock.advanceMs(95_000);
    const events: MobileAgentRequestStreamEvent[] = [];
    const unsubscribe = fixture.agentRequests.subscribe(
      pairedDeviceActor(makeDeviceId(fixture.deviceId)),
      requestId,
      (event) => events.push(event),
    );
    expect(events[0]).toMatchObject({
      type: "snapshot",
      activity: "conversation",
      progress_age_ms: 95_000,
    });

    fixture.harness.clock.advanceMs(5_000);
    drive?.({
      type: "tool_finished",
      tool_call_id: "call-watchdog",
      stage: "conversation",
    });
    expect(events[1]).toMatchObject({
      type: "snapshot",
      activity: "composing",
    });
    expect(events[1]).not.toHaveProperty("progress_age_ms");

    release?.();
    await vi.waitFor(() =>
      expect(events.at(-1)).toMatchObject({ type: "done" })
    );
    unsubscribe();
  });

  it("排队补充只向手机发送数量，去重并在交接后清除", async () => {
    const fixture = setup();
    let drive: ((event: LaneRuntimeEvent) => void) | undefined;
    let release: (() => void) | undefined;
    fixture.factory.privatePrompt = (_input, session) =>
      new Promise<void>((resolve) => {
        drive = (event) => session.emit(event);
        release = () => {
          session.commit(`${RESPONSE_CANARY}: 补充已处理`);
          session.finish(false);
          resolve();
        };
      });
    const session = await login(fixture);
    const requestId = "request_mobile_input_queue";
    const submitted = await fixture.handler.handle(
      writeSession(
        "/mobile/agent",
        { request_id: requestId, input: PRIVATE_CANARY },
        session,
      ),
    );
    expect(submitted.status).toBe(200);
    await vi.waitFor(() => expect(drive).toBeTypeOf("function"));

    drive?.({
      type: "input_queue",
      queue: { steering: 1, follow_up: 0 },
    });
    const response = await fixture.handler.handle(
      request(`/mobile/agent/${requestId}/events`, {
        cookie: session.cookie,
      }),
    );
    drive?.({
      type: "input_queue",
      queue: { steering: 1, follow_up: 0 },
    });
    drive?.({
      type: "input_queue",
      queue: { steering: 0, follow_up: 0 },
    });
    release?.();

    const text = await response.text();
    const events = parseSseEvents(text);
    expect(events.filter((event) => event.type === "snapshot")).toEqual([
      {
        type: "snapshot",
        sequence: 1,
        state: "running",
        text: "",
        input_queue: { steering: 1, follow_up: 0 },
      },
      {
        type: "snapshot",
        sequence: 2,
        state: "running",
        text: "",
      },
      expect.objectContaining({
        type: "snapshot",
        sequence: 3,
        state: "running",
        text: `${RESPONSE_CANARY}: 补充已处理`,
        html: `<p>${RESPONSE_CANARY}: 补充已处理</p>\n`,
      }),
    ]);
    expect(fixture.factory.openPrivateCalls).toBe(1);
  });

  it("同一 request_id 并发重投只运行一次，刷新后仍显示原答复", async () => {
    const fixture = setup();
    let release: (() => void) | undefined;
    fixture.factory.privatePrompt = (_input, session) =>
      new Promise<void>((resolve) => {
        release = () => {
          session.commit(`${RESPONSE_CANARY}: 已整理`);
          session.finish(false);
          resolve();
        };
      });
    const session = await login(fixture);
    const form = await fixture.handler.handle(
      request("/mobile/agent/page", { cookie: session.cookie }),
    );
    expect(form.status).toBe(200);
    const formHtml = await form.text();
    expect(formHtml).toContain("你希望 Pi 完成什么？");
    expect(formHtml).toContain(">发送</button>");
    expect(formHtml).toContain('aria-describedby="pi-agent-hint"');
    expect(formHtml).not.toContain('id="pi-agent-parent-request-id"');
    expect(formHtml).toContain('id="pi-agent-handoff-panel" class="mobile-agent-handoff" hidden');
    expect(formHtml).not.toContain('name="conversation_id"');
    expect(formHtml).not.toContain('name="start_at"');
    expect(formHtml).not.toContain('name="end_at"');
    const requestId = formHtml.match(
      /id="pi-agent-request-id" type="hidden" value="([^"]+)"/u,
    )?.[1];
    if (requestId === undefined) throw new Error("missing request id");
    const body = { request_id: requestId, input: PRIVATE_CANARY };

    const submit = writeSession("/mobile/agent", body, session);
    submit.headers.set("X-Pi-View", "agent-request");
    const first = await fixture.handler.handle(submit);
    const replay = await fixture.handler.handle(
      writeSession("/mobile/agent", body, session),
    );
    expect(first.status).toBe(200);
    expect(first.headers.get("cache-control")?.split(/,\s*/u)).toContain("no-store");
    const accepted = (await first.json()) as {
      request: { request_id: string };
      request_html: string;
    };
    expect(accepted.request.request_id).toBe(requestId);
    expect(accepted.request_html).toContain('<body data-page="agent"><main>');
    expect(accepted.request_html).toContain(`id="pi-agent-active-request-id" type="hidden" value="${requestId}"`);
    expect(accepted.request_html).toContain(`name="pi-csrf" content="${session.csrf}"`);
    expect(accepted.request_html).toContain('name="pi-model-config-revision"');
    expect(accepted.request_html).not.toMatch(/<(?:script|style)\b/iu);
    expect(replay.status).toBe(200);
    expect(await replay.json()).not.toHaveProperty("request_html");
    await vi.waitFor(() => expect(release).toBeTypeOf("function"));
    expect(fixture.factory.openPrivateCalls).toBe(1);
    release?.();

    const detailPath = `/mobile/agent/${requestId}/page`;
    await vi.waitFor(async () => {
      const detail = await fixture.handler.handle(
        request(detailPath, { cookie: session.cookie }),
      );
      expect(await detail.text()).toContain(RESPONSE_CANARY);
    });
    const detail = await fixture.handler.handle(
      request(detailPath, { cookie: session.cookie }),
    );
    expect(detail.status).toBe(200);
    const detailHtml = await detail.text();
    expect(detailHtml).toContain(PRIVATE_CANARY);
    expect(detailHtml).toContain("已完成");

    const json = await fixture.handler.handle(
      request(`/mobile/agent/${requestId}`, { cookie: session.cookie }),
    );
    expect(json.status).toBe(200);
    expect(await json.json()).toMatchObject({
      request: {
        request_id: requestId,
        input: PRIVATE_CANARY,
        state: "settled",
        response: `${RESPONSE_CANARY}: 已整理`,
      },
    });
    const home = await fixture.handler.handle(
      request("/mobile", { cookie: session.cookie }),
    );
    const homeHtml = await home.text();
    expect(homeHtml).toContain("开始对话");
    expect(homeHtml).toContain("最近对话");
    expect(homeHtml).toContain(PRIVATE_CANARY);
    expect(homeHtml).not.toContain(RESPONSE_CANARY);

    const exposed = JSON.stringify({
      logs: fixture.harness.logLines,
      sessions: fixture.factory.privateSessions.map((entry) => ({
        persisted: entry.diagnostics().persisted,
        tool_names: entry.diagnostics().tool_names,
      })),
    });
    expect(exposed).not.toContain(PRIVATE_CANARY);
    expect(exposed).not.toContain(RESPONSE_CANARY);
  });

  it("问 Pi 的连接在无答复时保持，并在会话撤销后停止传递正文", async () => {
    const fixture = setup();
    const session = await login(fixture);
    const requestId = "request_mobile_keepalive";
    let release: (() => void) | undefined;
    fixture.factory.privatePrompt = (_input, current) =>
      new Promise<void>((resolve) => {
        release = () => {
          current.commit("测试运行仍可完成");
          current.finish(false);
          resolve();
        };
      });
    const submitted = await fixture.handler.handle(writeSession(
      "/mobile/agent",
      { request_id: requestId, input: PRIVATE_CANARY },
      session,
    ));
    expect(submitted.status).toBe(200);
    await vi.waitFor(() => expect(release).toBeTypeOf("function"));

    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      const path = `/mobile/agent/${requestId}/events`;
      const openStream = () => fixture.handler.handle(request(path, { cookie: session.cookie }));
      const response = await openStream();
      const reader = response.body?.getReader();
      if (reader === undefined) throw new Error("missing event stream");
      const decoder = new TextDecoder();
      expect(decoder.decode((await reader.read()).value)).toContain('"type":"snapshot"');
      await vi.advanceTimersByTimeAsync(5_000);
      expect(decoder.decode((await reader.read()).value)).toBe(": keepalive\n\n");

      const logout = await fixture.handler.handle(writeSession("/mobile/logout", {}, session));
      expect(logout.status).toBe(200);
      fixture.factory.lastPrivate.emitDelta("CANARY-AFTER-LOGOUT");
      await expect(reader.read()).rejects.toThrow("agent_stream_closed");
      expect((await openStream()).status).toBe(401);
      expect(fixture.factory.lastPrivate.isActive()).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
      release?.();
    }
  });

  it("已完成的手机请求可带着上一轮原文和答复继续追问", async () => {
    const fixture = setup();
    const session = await login(fixture);
    const form = await fixture.handler.handle(
      request("/mobile/agent/page", { cookie: session.cookie }),
    );
    const formHtml = await form.text();
    const parentId = formHtml.match(
      /id="pi-agent-request-id" type="hidden" value="([^"]+)"/u,
    )?.[1];
    if (parentId === undefined) throw new Error("missing parent request id");

    await fixture.handler.handle(
      writeSession(
        "/mobile/agent",
        { request_id: parentId, input: "PARENT-CONTINUE-QUESTION" },
        session,
      ),
    );
    const parentPath = `/mobile/agent/${parentId}/page`;
    await vi.waitFor(async () => {
      const detail = await fixture.handler.handle(
        request(parentPath, { cookie: session.cookie }),
      );
      expect(await detail.text()).toContain("已完成");
    });
    const parentDetail = await fixture.handler.handle(
      request(parentPath, { cookie: session.cookie }),
    );
    const parentHtml = await parentDetail.text();
    expect(parentHtml).toContain("继续对话");
    expect(parentHtml).toContain(`/mobile/agent/${parentId}/continue`);
    expect(parentHtml).toContain('href="/mobile/agent/page">新对话');

    const continuation = await fixture.handler.handle(
      request(`/mobile/agent/${parentId}/continue`, {
        cookie: session.cookie,
      }),
    );
    expect(continuation.status).toBe(200);
    const continuationHtml = await continuation.text();
    expect(continuationHtml).toContain("继续对话");
    expect(continuationHtml).toContain("data-agent-inherited-model");
    expect(continuationHtml).toContain('aria-label="对话前文"');
    expect(continuationHtml).toContain("echo:PARENT-CONTINUE-QUESTION");
    expect(continuationHtml.indexOf("echo:PARENT-CONTINUE-QUESTION")).toBeLessThan(continuationHtml.indexOf('id="pi-agent-input"'));
    expect(continuationHtml).toContain(
      `id="pi-agent-parent-request-id" type="hidden" value="${parentId}"`,
    );
    const childId = continuationHtml.match(
      /id="pi-agent-request-id" type="hidden" value="([^"]+)"/u,
    )?.[1];
    if (childId === undefined) throw new Error("missing child request id");
    const childBody = {
      request_id: childId,
      parent_request_id: parentId,
      input: "CHILD-CONTINUE-QUESTION",
    };
    await fixture.handler.handle(
      writeSession("/mobile/agent", childBody, session),
    );
    await fixture.handler.handle(
      writeSession("/mobile/agent", childBody, session),
    );
    await vi.waitFor(async () => {
      const detail = await fixture.handler.handle(
        request(`/mobile/agent/${childId}/page`, { cookie: session.cookie }),
      );
      expect(await detail.text()).toContain("查看对话");
    });

    const childJson = await fixture.handler.handle(
      request(`/mobile/agent/${childId}`, { cookie: session.cookie }),
    );
    expect(await childJson.json()).toMatchObject({
      request: {
        request_id: childId,
        parent_request_id: parentId,
        input: "CHILD-CONTINUE-QUESTION",
        state: "settled",
      },
    });
    const threadJson = await fixture.handler.handle(
      request(`/mobile/agent/${childId}/thread`, { cookie: session.cookie }),
    );
    expect(threadJson.status).toBe(200);
    expect(await threadJson.json()).toMatchObject({
      thread: {
        current_request_id: childId,
        turns: [
          {
            request_id: parentId,
            input: "PARENT-CONTINUE-QUESTION",
            state: "settled",
            response: "echo:PARENT-CONTINUE-QUESTION",
          },
          {
            request_id: childId,
            input: "CHILD-CONTINUE-QUESTION",
            state: "settled",
            response: "echo:CHILD-CONTINUE-QUESTION",
          },
        ],
      },
    });
    const threadPage = await fixture.handler.handle(
      request(`/mobile/agent/${childId}/thread/page`, {
        cookie: session.cookie,
      }),
    );
    expect(threadPage.status).toBe(200);
    const threadHtml = await threadPage.text();
    expect(threadHtml).toContain("<h1>对话详情</h1>");
    expect(threadHtml).toContain("PARENT-CONTINUE-QUESTION");
    expect(threadHtml).toContain("CHILD-CONTINUE-QUESTION");
    expect(threadHtml).toContain("<details");
    const childPrompt = fixture.factory.privateSessions[1]?.inputs[0] ?? "";
    expect(childPrompt).toBe("CHILD-CONTINUE-QUESTION");
    expect(fixture.factory.privateCheckpoints[1]?.entries_json).toContain(
      "PARENT-CONTINUE-QUESTION",
    );
    expect(fixture.factory.privateCheckpoints[1]?.entries_json).toContain(
      "echo:PARENT-CONTINUE-QUESTION",
    );
    expect(childPrompt).not.toContain(parentId);
    expect(childPrompt).not.toContain(childId);
    expect(fixture.factory.openPrivateCalls).toBe(2);

    const home = await fixture.handler.handle(
      request("/mobile", { cookie: session.cookie }),
    );
    const homeHtml = await home.text();
    expect(homeHtml).toContain("PARENT-CONTINUE-QUESTION");
    expect(homeHtml).not.toContain("CHILD-CONTINUE-QUESTION");
    expect(homeHtml).toContain(`href="/mobile/agent/${childId}/page"`);
    expect(homeHtml).not.toContain(`href="${parentPath}"`);
    const history = await fixture.handler.handle(request("/mobile/agent/history/page", { cookie: session.cookie }));
    const historyHtml = await history.text();
    expect(historyHtml).toContain("共 1 条");
    expect(historyHtml).toContain("2 轮");
    expect(historyHtml).toContain(`href="/mobile/agent/${childId}/page"`);

    const fromOldLink = await fixture.handler.handle(request(`/mobile/agent/${parentId}/continue`, { cookie: session.cookie }));
    expect(fromOldLink.status).toBe(200);
    const fromOldHtml = await fromOldLink.text();
    expect(fromOldHtml).toContain(`id="pi-agent-parent-request-id" type="hidden" value="${childId}"`);
    expect(fromOldHtml).toContain("echo:PARENT-CONTINUE-QUESTION");
    expect(fromOldHtml).toContain("echo:CHILD-CONTINUE-QUESTION");
    expect(fixture.factory.openPrivateCalls).toBe(2);

    const actor = pairedDeviceActor(makeDeviceId(fixture.deviceId));
    fixture.agentRequests.forget(actor, { request_id: childId });
    expect(fixture.agentRequests.listConversations(actor)).toMatchObject([
      { request_id: childId, label: "已清除的对话", turn_count: 2, forgotten: true },
    ]);
    const forgottenCompose = await fixture.handler.handle(request(`/mobile/agent/${parentId}/continue`, { cookie: session.cookie }));
    expect(forgottenCompose.status).toBe(409);
    expect(await forgottenCompose.text()).not.toContain("PARENT-CONTINUE-QUESTION");
  });

  it("手机选择模型与推理强度，运行中切换后由续问继承", async () => {
    const fixture = setup();
    const session = await login(fixture);
    let releaseFirst: (() => void) | undefined;
    let promptCount = 0;
    fixture.factory.privatePrompt = async (_input, current) => {
      promptCount += 1;
      if (promptCount === 1) {
        await new Promise<void>((resolve) => {
          releaseFirst = resolve;
        });
      }
      current.commit(`reply-${promptCount}`);
      current.finish(false);
    };

    const form = await fixture.handler.handle(
      request("/mobile/agent/page", { cookie: session.cookie }),
    );
    const formHtml = await form.text();
    expect(formHtml).toContain("data-agent-settings-model>合成均衡");
    expect(formHtml).toContain("data-agent-settings-thinking>中");
    const configRevision = formHtml.match(
      /<meta name="pi-model-config-revision" content="([a-f0-9]{32})">/u,
    )?.[1];
    expect(configRevision).toBe(fixture.factory.private_model_config_revision);
    const parentId = formHtml.match(
      /id="pi-agent-request-id" type="hidden" value="([^"]+)"/u,
    )?.[1];
    if (parentId === undefined) throw new Error("missing parent request id");

    const stale = await fixture.handler.handle(
      writeSession(
        "/mobile/agent",
        {
          request_id: "request_stale_model_config",
          input: "不要使用旧模型配置",
          model_id: "fake-deep",
          thinking_level: "max",
          model_config_revision: "0".repeat(32),
        },
        session,
      ),
    );
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({ error: { code: "revision_conflict" } });
    expect(fixture.factory.openPrivateCalls).toBe(0);

    const submitted = await fixture.handler.handle(
      writeSession(
        "/mobile/agent",
        {
          request_id: parentId,
          input: "MODEL-SETTINGS-ROOT",
          model_id: "fake-deep",
          thinking_level: "max",
          model_config_revision: configRevision,
        },
        session,
      ),
    );
    expect(submitted.status).toBe(200);
    await vi.waitFor(() => {
      expect(fixture.factory.openPrivateCalls).toBe(1);
      expect(releaseFirst).toBeTypeOf("function");
    });
    expect(fixture.factory.privateModelSettings[0]).toEqual({
      model_id: "fake-deep",
      thinking_level: "max",
    });

    const invalid = await fixture.handler.handle(
      writeSession(
        `/mobile/agent/${parentId}/settings`,
        { model_id: "fake-deep", thinking_level: "medium" },
        session,
      ),
    );
    expect(invalid.status).toBe(400);
    expect(fixture.factory.lastPrivate.modelConfigurations).toEqual([]);

    const staleChange = await fixture.handler.handle(
      writeSession(
        `/mobile/agent/${parentId}/settings`,
        {
          model_id: "fake-balanced",
          thinking_level: "high",
          model_config_revision: "0".repeat(32),
        },
        session,
      ),
    );
    expect(staleChange.status).toBe(409);
    expect(fixture.factory.lastPrivate.modelConfigurations).toEqual([]);

    const changed = await fixture.handler.handle(
      writeSession(
        `/mobile/agent/${parentId}/settings`,
        {
          model_id: "fake-balanced",
          thinking_level: "high",
          model_config_revision: configRevision,
        },
        session,
      ),
    );
    expect(changed.status).toBe(200);
    expect(await changed.json()).toMatchObject({
      request: {
        request_id: parentId,
        model_settings: {
          model_id: "fake-balanced",
          thinking_level: "high",
        },
      },
    });
    expect(fixture.factory.lastPrivate.modelConfigurations).toEqual([{
      model_id: "fake-balanced",
      thinking_level: "high",
    }]);

    releaseFirst?.();
    await vi.waitFor(async () => {
      const detail = await fixture.handler.handle(
        request(`/mobile/agent/${parentId}`, { cookie: session.cookie }),
      );
      expect(await detail.json()).toMatchObject({
        request: { state: "settled" },
      });
    });

    const continuation = await fixture.handler.handle(
      request(`/mobile/agent/${parentId}/continue`, {
        cookie: session.cookie,
      }),
    );
    const continuationHtml = await continuation.text();
    expect(continuationHtml).toContain("data-agent-settings-model>合成均衡");
    expect(continuationHtml).toContain("data-agent-settings-thinking>高");
    const childId = continuationHtml.match(
      /id="pi-agent-request-id" type="hidden" value="([^"]+)"/u,
    )?.[1];
    if (childId === undefined) throw new Error("missing child request id");

    await fixture.handler.handle(
      writeSession(
        "/mobile/agent",
        {
          request_id: childId,
          parent_request_id: parentId,
          input: "MODEL-SETTINGS-CHILD",
        },
        session,
      ),
    );
    await vi.waitFor(() => {
      expect(fixture.factory.openPrivateCalls).toBe(2);
    });
    expect(fixture.factory.privateModelSettings[1]).toEqual({
      model_id: "fake-balanced",
      thinking_level: "high",
    });
    expect(fixture.factory.privateSessions[0]?.inputs).toEqual([
      "MODEL-SETTINGS-ROOT",
    ]);
    expect(fixture.factory.privateSessions[1]?.inputs).toEqual([
      "MODEL-SETTINGS-CHILD",
    ]);
  });

  it.each(["applied", "undelivered", "session_expired"] as const)(
    "运行中模型切换响应不可用时只读核对原请求（%s）",
    async (mode) => {
      const fixture = setup();
      const session = await login(fixture);
      const requestId = "request_mobile_model_settings_recovery";
      const path = `/mobile/agent/${requestId}`;
      let release: () => void = () => undefined;
      fixture.factory.privatePrompt = (_input, current) => new Promise<void>((resolve) => {
        release = () => { current.commit(RESPONSE_CANARY); current.finish(false); resolve(); };
      });
      try {
        const submitted = await fixture.handler.handle(writeSession("/mobile/agent", {
          request_id: requestId, input: PRIVATE_CANARY,
        }, session));
        expect(submitted.status).toBe(200);
        await vi.waitFor(() => expect(fixture.factory.lastPrivate.inputs).toEqual([PRIVATE_CANARY]));
        const listeners = new Map<string, () => void>();
        const radio = (value: string, checked: boolean, attrs: Record<string, string> = {}) => ({
          value, checked, disabled: false,
          getAttribute: (name: string) => attrs[name] ?? null,
          addEventListener: (_name: string, callback: () => void) => listeners.set(value, callback),
        });
        const balanced = radio("fake-balanced", true, { "data-agent-label": "合成均衡", "data-thinking-levels": "medium" });
        const deep = radio("fake-deep", false, { "data-agent-label": "合成深入", "data-thinking-levels": "max" });
        const medium = radio("medium", true);
        const max = radio("max", false);
        const model = { textContent: "合成均衡" };
        const thinking = { textContent: "中" };
        const status = { textContent: "" };
        let cookie = mode === "session_expired" ? "pi_mobile_session=expired" : session.cookie;
        const fetch = vi.fn(async (url: string, init: RequestInit) => {
          if (url === `${path}/settings` && mode === "undelivered") throw new TypeError("offline");
          const headers = new Headers(init.headers);
          headers.set("cookie", cookie);
          if (init.method === "POST") headers.set("origin", ORIGIN);
          const response = await fixture.handler.handle(new Request(ORIGIN + url, { ...init, headers }));
          if (url === `${path}/settings` && mode === "applied") {
            expect(response.status).toBe(200);
            throw new TypeError("response lost");
          }
          if (url === "/mobile/tailscale/session") cookie = cookieOf(response);
          return response;
        });
        new Script(MOBILE_APP_SCRIPT).runInNewContext({
          document: {
            body: { getAttribute: () => "agent" },
            querySelector: (selector: string) => selector === 'meta[name="pi-csrf"]'
              ? { getAttribute: () => session.csrf } : null,
            querySelectorAll: (selector: string) => selector === '[data-agent-model-option="active"]' ? [balanced, deep]
              : selector === '[data-agent-thinking-input="active"]' ? [medium, max] : [],
            getElementById: (id: string) => ({
              "pi-agent-active-request-id": { value: requestId },
              "pi-agent-active-settings-apply": {
                textContent: "应用", addEventListener: (name: string, callback: () => void) => listeners.set(name, callback),
              },
              "pi-agent-active-settings-status": status,
              "pi-agent-active-settings-summary": {
                querySelector: (selector: string) => selector === "[data-agent-settings-model]" ? model : thinking,
              },
            })[id] ?? null,
          },
          fetch,
          window: {},
        });
        balanced.checked = false;
        deep.checked = true;
        listeners.get("fake-deep")?.();
        listeners.get("click")?.();
        const applied = mode === "applied";
        await vi.waitFor(() => expect(status.textContent).toContain(applied ? "已更新" : "尚未生效"));
        expect(model.textContent).toBe(applied ? "合成深入" : "合成均衡");
        expect(thinking.textContent).toBe(applied ? "最高" : "中");
        expect(deep.checked && max.checked).toBe(true);
        expect(fixture.factory.lastPrivate.modelConfigurations).toEqual(applied
          ? [{ model_id: "fake-deep", thinking_level: "max" }] : []);
        expect(fetch.mock.calls.map(([url, init]) => [init.method, url])).toEqual([
          ["POST", `${path}/settings`], ["GET", path],
          ...(mode === "session_expired" ? [["POST", "/mobile/tailscale/session"], ["GET", path]] : []),
        ]);
      } finally {
        release();
      }
    },
  );

  it("原请求页可清除对话，之后的页面和 JSON 不再返回原文或答复", async () => {
    const fixture = setup();
    fixture.factory.privatePrompt = (_input, current) => {
      current.commit(RESPONSE_CANARY);
      current.finish(false);
    };
    const session = await login(fixture);
    const requestId = "request_mobile_work_item_forget";
    await fixture.handler.handle(
      writeSession(
        "/mobile/agent",
        { request_id: requestId, input: PRIVATE_CANARY },
        session,
      ),
    );
    await vi.waitFor(async () => {
      const detail = await fixture.handler.handle(
        request(`/mobile/agent/${requestId}/page`, {
          cookie: session.cookie,
        }),
      );
      expect(await detail.text()).toContain(RESPONSE_CANARY);
    });
    const detail = await fixture.handler.handle(
      request(`/mobile/agent/${requestId}/page`, {
        cookie: session.cookie,
      }),
    );
    const detailHtml = await detail.text();
    expect(detailHtml).toContain("清除这段对话");

    const forgotten = await fixture.handler.handle(
      writeSession(`/mobile/agent/${requestId}/forget`, {}, session),
    );
    expect(forgotten.status).toBe(200);
    expect(await forgotten.json()).toMatchObject({
      request: {
        request_id: requestId,
        input: "",
        state: "settled",
        forgotten: true,
      },
    });

    const forgottenPage = await fixture.handler.handle(
      request(`/mobile/agent/${requestId}/page`, {
        cookie: session.cookie,
      }),
    );
    const forgottenHtml = await forgottenPage.text();
    expect(forgottenHtml).toContain("这段对话已清除");
    expect(forgottenHtml).not.toContain(PRIVATE_CANARY);
    expect(forgottenHtml).not.toContain(RESPONSE_CANARY);

    const continuation = await fixture.handler.handle(
      request(`/mobile/agent/${requestId}/continue`, {
        cookie: session.cookie,
      }),
    );
    expect(continuation.status).toBe(409);
    const thread = await fixture.handler.handle(
      request(`/mobile/agent/${requestId}/thread`, {
        cookie: session.cookie,
      }),
    );
    expect(thread.status).toBe(200);
    expect(await thread.json()).toEqual({
      thread: {
        current_request_id: requestId,
        turns: [],
        forgotten: true,
      },
    });
    const threadPage = await fixture.handler.handle(
      request(`/mobile/agent/${requestId}/thread/page`, {
        cookie: session.cookie,
      }),
    );
    const threadHtml = await threadPage.text();
    expect(threadHtml).toContain("这段对话已清除");
    expect(threadHtml).not.toContain(PRIVATE_CANARY);
    expect(threadHtml).not.toContain(RESPONSE_CANARY);
    const home = await fixture.handler.handle(
      request("/mobile", { cookie: session.cookie }),
    );
    const homeHtml = await home.text();
    expect(homeHtml).toContain("已清除");
    expect(homeHtml).not.toContain(PRIVATE_CANARY);
  });

  it("处理中的引导只进入当前运行并返回原请求", async () => {
    const fixture = setup();
    let release: (() => void) | undefined;
    fixture.factory.privatePrompt = (_input, session) =>
      new Promise<void>((resolve) => {
        release = () => {
          session.commit(`${RESPONSE_CANARY}: 已结合补充`);
          session.finish(false);
          resolve();
        };
      });
    const session = await login(fixture);
    const requestId = "request_mobile_supplement";
    const submitted = await fixture.handler.handle(
      writeSession(
        "/mobile/agent",
        { request_id: requestId, input: PRIVATE_CANARY },
        session,
      ),
    );
    expect(submitted.status).toBe(200);
    await vi.waitFor(() => expect(release).toBeTypeOf("function"));

    const page = await fixture.handler.handle(
      request(`/mobile/agent/${requestId}/page`, { cookie: session.cookie }),
    );
    const pageHtml = await page.text();
    expect(pageHtml).toContain("引导当前处理");
    expect(pageHtml).toContain("停止本次处理");

    const supplementText = "补充：先整理本周到期的作业";
    const supplemented = await fixture.handler.handle(
      writeSession(
        `/mobile/agent/${requestId}/supplement`,
        { text: supplementText },
        session,
      ),
    );
    expect(supplemented.status).toBe(200);
    expect(await supplemented.json()).toMatchObject({
      request: {
        request_id: requestId,
        state: "running",
        active_input_mode: "steer",
        input: PRIVATE_CANARY,
      },
    });
    expect(fixture.factory.openPrivateCalls).toBe(1);
    expect(fixture.factory.lastPrivate.steerInputs).toEqual([supplementText]);
    expect(JSON.stringify(fixture.harness.logLines)).not.toContain(
      supplementText,
    );
    try {
      const retryText = "之后把进度做成三条摘要。";
      const input = { value: retryText };
      const status = { textContent: "", className: "" };
      const reload = vi.fn();
      let click: (() => void) | undefined;
      let clear: (() => void) | undefined;
      const send = {
        disabled: false,
        textContent: "发送引导",
        addEventListener: (event: string, fn: () => void) => { if (event === "click") click = fn; },
      };
      const clearQueue = {
        disabled: false,
        textContent: "撤回排队引导",
        addEventListener: (event: string, fn: () => void) => { if (event === "click") clear = fn; },
      };
      let dropResponse = true;
      const fetch = vi.fn(async (path: string, init: RequestInit) => {
        const headers = new Headers(init.headers);
        headers.set("cookie", session.cookie);
        headers.set("origin", ORIGIN);
        const result = await fixture.handler.handle(new Request(ORIGIN + path, { ...init, headers }));
        if (dropResponse) {
          dropResponse = false;
          expect(result.status).toBe(200);
          throw new TypeError("connection lost after steer");
        }
        return result;
      });
      new Script(MOBILE_APP_SCRIPT).runInNewContext({
        document: {
          body: { getAttribute: () => "agent" },
          querySelector: (selector: string) => selector === 'meta[name="pi-csrf"]'
            ? { getAttribute: () => session.csrf }
            : null,
          querySelectorAll: () => [],
          getElementById: (id: string) => ({
            "pi-agent-active-request-id": { value: requestId },
            "pi-agent-supplement": input,
            "pi-agent-supplement-send": send,
            "pi-agent-clear-queue": clearQueue,
            "pi-status": status,
          })[id] ?? null,
        },
        window: { location: { reload } },
        crypto: webcrypto,
        fetch,
      });
      expect(click).toBeDefined();
      click?.();
      await vi.waitFor(() => expect(status.textContent).toContain("暂时无法确认引导"));
      expect(input.value).toBe(retryText);
      click?.();
      await vi.waitFor(() => expect(status.textContent).toBe("Pi 已收到引导。"));
      expect(input.value).toBe("");
      expect(reload).not.toHaveBeenCalled();
      expect(fetch).toHaveBeenCalledTimes(2);
      expect(fetch.mock.calls[0]?.[1].body).toBe(fetch.mock.calls[1]?.[1].body);
      expect(fixture.factory.lastPrivate.steerInputs).toEqual([supplementText, retryText]);
      expect(JSON.stringify(fixture.harness.logLines)).not.toContain(retryText);
      const { supplement_id } = JSON.parse(String(fetch.mock.calls[0]?.[1].body));
      const changed = await fixture.handler.handle(writeSession(
        `/mobile/agent/${requestId}/supplement`, { supplement_id, text: "同一标识不应接受另一段引导。" }, session,
      ));
      expect(changed.status).toBe(409);
      expect(fixture.factory.lastPrivate.steerInputs).toEqual([supplementText, retryText]);
      dropResponse = true;
      input.value = retryText;
      click?.();
      await vi.waitFor(() => expect(status.textContent).toContain("暂时无法确认引导"));
      expect(clear).toBeDefined();
      clear?.();
      await vi.waitFor(() => expect(status.textContent).toContain("排队引导已清空"));
      expect(fixture.factory.lastPrivate.steerInputs).toEqual([]);
      click?.();
      await vi.waitFor(() => expect(status.textContent).toBe("Pi 已收到引导。"));
      expect(fixture.factory.lastPrivate.steerInputs).toEqual([retryText]);
      expect(reload).not.toHaveBeenCalled();
    } finally {
      release?.();
    }
  });

  it("撤回排队补充后原运行继续，终态或其他设备不能撤回", async () => {
    const fixture = setup();
    let release: (() => void) | undefined;
    fixture.factory.privatePrompt = (_input, session) =>
      new Promise<void>((resolve) => {
        release = () => {
          session.commit(`${RESPONSE_CANARY}: 原运行继续`);
          session.finish(false);
          resolve();
        };
      });
    const session = await login(fixture);
    const requestId = "request_mobile_clear_queue";
    const submitted = await fixture.handler.handle(
      writeSession(
        "/mobile/agent",
        { request_id: requestId, input: PRIVATE_CANARY },
        session,
      ),
    );
    expect(submitted.status).toBe(200);
    await vi.waitFor(() => expect(release).toBeTypeOf("function"));

    const page = await fixture.handler.handle(
      request(`/mobile/agent/${requestId}/page`, { cookie: session.cookie }),
    );
    expect(await page.text()).toContain("撤回排队引导");

    const supplementText = "补充：这只是排队内容";
    const supplement = { text: supplementText, supplement_id: randomUUID() };
    const supplemented = await fixture.handler.handle(
      writeSession(
        `/mobile/agent/${requestId}/supplement`,
        supplement,
        session,
      ),
    );
    expect(supplemented.status).toBe(200);
    expect(fixture.factory.lastPrivate.steerInputs).toEqual([supplementText]);

    const cleared = await fixture.handler.handle(
      writeSession(`/mobile/agent/${requestId}/queue/clear`, {}, session),
    );
    expect(cleared.status).toBe(200);
    expect(await cleared.json()).toMatchObject({
      request: {
        request_id: requestId,
        state: "running",
        input: PRIVATE_CANARY,
      },
    });
    expect(fixture.factory.lastPrivate.steerInputs).toEqual([]);
    expect((await fixture.handler.handle(writeSession(
      `/mobile/agent/${requestId}/supplement`, supplement, session,
    ))).status).toBe(200);
    expect(fixture.factory.lastPrivate.steerInputs).toEqual([]);
    expect(fixture.factory.openPrivateCalls).toBe(1);
    expect(JSON.stringify(fixture.harness.logLines)).not.toContain(supplementText);

    const owner = pairedDeviceActor(makeDeviceId(fixture.deviceId));
    const other = pairedDeviceActor(makeDeviceId("device_mobile_agent_other_clear"));
    await expect(
      fixture.agentRequests.clearQueuedInput(other, requestId, {}),
    ).rejects.toMatchObject({ code: "actor_mismatch" });

    release?.();
    await vi.waitFor(() =>
      expect(fixture.agentRequests.get(owner, requestId).state).toBe("settled"),
    );
    const lateClear = await fixture.handler.handle(
      writeSession(`/mobile/agent/${requestId}/queue/clear`, {}, session),
    );
    expect(lateClear.status).toBe(409);
  });

  it("停止处理结束当前请求，之后不能再次补充或停止", async () => {
    const fixture = setup();
    let releasePrompt: (() => void) | undefined;
    fixture.factory.privatePrompt = () =>
      new Promise<void>((resolve) => {
        releasePrompt = resolve;
      });
    const session = await login(fixture);
    const requestId = "request_mobile_stop";
    const submitted = await fixture.handler.handle(
      writeSession(
        "/mobile/agent",
        { request_id: requestId, input: PRIVATE_CANARY },
        session,
      ),
    );
    expect(submitted.status).toBe(200);
    await vi.waitFor(() => expect(releasePrompt).toBeTypeOf("function"));

    const stopped = await fixture.handler.handle(
      writeSession(`/mobile/agent/${requestId}/stop`, {}, session),
    );
    expect(stopped.status).toBe(200);
    expect(await stopped.json()).toMatchObject({
      request: {
        request_id: requestId,
        state: "cancelled",
      },
    });
    releasePrompt?.();

    const supplement = await fixture.handler.handle(
      writeSession(
        `/mobile/agent/${requestId}/supplement`,
        { text: "不应送达" },
        session,
      ),
    );
    const stopAgain = await fixture.handler.handle(
      writeSession(`/mobile/agent/${requestId}/stop`, {}, session),
    );
    expect(supplement.status).toBe(409);
    expect(stopAgain.status).toBe(409);
    expect(fixture.factory.openPrivateCalls).toBe(1);
  });

  it.each([
    { scenario: "received", state: "settled", message: "本次处理已完成。", navigates: true },
    { scenario: "lost", state: "cancelled", message: "已停止本次处理。", navigates: true },
    { scenario: "empty", state: "cancelled", message: "已停止本次处理。", navigates: true },
    { scenario: "expired", state: "running", message: "原请求仍显示正在处理", navigates: false },
    { scenario: "offline", state: "running", message: "暂时无法核实停止结果", navigates: false },
  ])("停止后按原请求状态显示结果（$scenario）", async ({ scenario, state, message, navigates }) => {
    const requestId = "request_stop_status";
    const base = `/mobile/agent/${requestId}`;
    const view = { request: { request_id: requestId, state } };
    const status = { textContent: "", className: "" };
    const replace = vi.fn();
    let click: (() => void) | undefined;
    let authenticated = scenario !== "expired";
    const button = {
      textContent: "停止本次处理",
      disabled: false,
      addEventListener: (event: string, handler: () => void) => { if (event === "click") click = handler; },
    };
    const fetch = vi.fn(async (path: string, init: RequestInit) => {
      if (path === `${base}/stop`) {
        expect(init.method).toBe("POST");
        if (scenario === "received") return Response.json(view);
        if (scenario === "empty") return Response.json({});
        throw new TypeError("stop response unavailable");
      }
      if (path === "/mobile/tailscale/session") {
        expect(scenario).toBe("expired");
        authenticated = true;
        return Response.json({ csrf_token: "restored-csrf" });
      }
      expect(path).toBe(base);
      expect(init.method).toBe("GET");
      if (scenario === "offline") throw new TypeError("offline");
      if (!authenticated) return Response.json({ error: { code: "unauthenticated" } }, { status: 401 });
      return Response.json(view);
    });
    new Script(MOBILE_APP_SCRIPT).runInNewContext({
      document: {
        body: { getAttribute: () => "agent" },
        querySelector: () => null,
        querySelectorAll: () => [],
        getElementById: (id: string) => ({
          "pi-agent-active-request-id": { value: requestId },
          "pi-agent-stop": button,
          "pi-status": status,
        })[id] ?? null,
      },
      fetch,
      window: { location: { pathname: `${base}/page`, replace } },
    });
    expect(click).toBeDefined();
    click?.();
    await vi.waitFor(() => expect(status.textContent).toContain(message));
    const reads = scenario === "received" ? []
      : scenario === "expired" ? [base, "/mobile/tailscale/session", base] : [base];
    expect(fetch.mock.calls.map(([path]) => path)).toEqual([`${base}/stop`, ...reads]);
    if (navigates) {
      expect(replace).toHaveBeenCalledExactlyOnceWith(`${base}/page`);
      await vi.waitFor(() => expect(button.disabled).toBe(false));
      click?.();
      expect(fetch.mock.calls.map(([path]) => path)).toEqual([`${base}/stop`, ...reads]);
      expect(replace).toHaveBeenCalledTimes(1);
    } else expect(replace).not.toHaveBeenCalled();
  });

  it("同一 request_id 改文返回冲突且不启动第二次运行", async () => {
    const fixture = setup();
    const session = await login(fixture);
    const body = { request_id: "request_mobile_conflict", input: PRIVATE_CANARY };
    expect(
      (await fixture.handler.handle(
        writeSession("/mobile/agent", body, session),
      )).status,
    ).toBe(200);
    const conflict = await fixture.handler.handle(
      writeSession(
        "/mobile/agent",
        { ...body, input: `${PRIVATE_CANARY}-changed` },
        session,
      ),
    );
    expect(conflict.status).toBe(409);
    expect(await conflict.json()).toEqual({
      error: { code: "request_id_conflict" },
    });
    expect(fixture.factory.openPrivateCalls).toBe(1);
  });

  it("选中的既有对象以安全元数据交给 Pi，结果只链接原预览", async () => {
    const fixture = setup();
    const draft = createEmailDraft(fixture);
    fixture.factory.privatePrompt = (_input, session) => {
      session.commit(`${RESPONSE_CANARY}: 草稿建议已整理`);
      session.finish(false);
    };
    const session = await login(fixture);
    const form = await fixture.handler.handle(
      request("/mobile/agent/page", { cookie: session.cookie }),
    );
    const formHtml = await form.text();
    expect(formHtml).toMatch(
      /<details id="pi-agent-handoff-panel" class="mobile-agent-handoff">\s*<summary>关联现有项目（可选）<\/summary>[\s\S]*?<select id="pi-agent-handoff">/u,
    );
    expect(formHtml).toContain("邮件草稿：GATE-03 合成草稿");
    expect(formHtml).not.toContain("CANARY-HANDOFF-DRAFT-BODY");

    const requestId = formHtml.match(
      /id="pi-agent-request-id" type="hidden" value="([^"]+)"/u,
    )?.[1];
    if (requestId === undefined) throw new Error("missing request id");
    const handoff = {
      kind: "email_draft",
      object_id: draft.draft.draft_id,
      revision: draft.draft.revision,
    };
    const submitted = await fixture.handler.handle(
      writeSession(
        "/mobile/agent",
        { request_id: requestId, input: PRIVATE_CANARY, handoff },
        session,
      ),
    );
    expect(submitted.status).toBe(200);

    await vi.waitFor(async () => {
      const detail = await fixture.handler.handle(
        request(`/mobile/agent/${requestId}`, { cookie: session.cookie }),
      );
      expect(await detail.json()).toMatchObject({
        request: {
          state: "settled",
          handoff: {
            ...handoff,
            label: "邮件草稿：GATE-03 合成草稿",
            href: `/mobile/drafts/${draft.draft.draft_id}/page`,
            link_state: "current",
          },
        },
      });
    });

    expect(fixture.factory.lastPrivate.inputs).toHaveLength(1);
    expect(fixture.factory.lastPrivate.inputs[0]).toContain(PRIVATE_CANARY);
    expect(fixture.factory.lastPrivate.inputs[0]).toContain(
      [
        "<workbench-linked-preview>",
        "label: 邮件草稿：GATE-03 合成草稿",
        "kind: email_draft",
        `object_id: ${draft.draft.draft_id}`,
        `revision: ${draft.draft.revision}`,
        "</workbench-linked-preview>",
      ].join("\n"),
    );
    expect(fixture.factory.lastPrivate.inputs[0]).not.toContain(
      "CANARY-HANDOFF-DRAFT-BODY",
    );
    expect(
      fixture.harness.store.read((tx) => ({
        plans: tx.countActionPlans(),
        approvals: tx.countApprovals(),
        drafts: tx.countEmailDrafts(),
      })),
    ).toEqual({ plans: 0, approvals: 0, drafts: 1 });
    expect(fixture.harness.connector.sendCount).toBe(0);

    const db = new DatabaseSync(
      join(fixture.harness.root, "private-domain.sqlite"),
      { readOnly: true },
    );
    const metadata = JSON.stringify({
      requests: db.prepare("SELECT * FROM mobile_agent_requests").all(),
      handoffs: db.prepare("SELECT * FROM mobile_agent_handoffs").all(),
    });
    db.close();
    expect(metadata).not.toContain(PRIVATE_CANARY);
    expect(metadata).not.toContain(RESPONSE_CANARY);
    expect(metadata).not.toContain("GATE-03 合成草稿");
    expect(metadata).not.toContain("CANARY-HANDOFF-DRAFT-BODY");
  });

  it("候选、草稿与行动预览都可由手机明确选择", async () => {
    const fixture = setup();
    const captured = fixture.harness.services.inbox.capturePrivate(TEST_ACTOR, {
      request_id: "capture.mobile-agent-handoff-options",
      content: "title: 回复导师的合成事务",
    });
    const triaged = fixture.harness.services.inbox.triage(TEST_ACTOR, {
      inbox_item_id: captured.inbox_item_id,
      expected_revision: captured.revision,
    });
    expect(triaged.candidate).toBeDefined();
    const draft = createEmailDraft(fixture, {
      subject: "GATE-03 可选草稿",
    });
    const prepared = fixture.harness.actionCenter.actions.prepareFromDraft(
      TEST_ACTOR,
      {
        draft_id: draft.draft.draft_id,
        expected_revision: draft.draft.revision,
        expires_in_ms: 3_600_000,
      },
    );
    expect(prepared.view.plan.plan_id).toMatch(/^plan_/u);

    const session = await login(fixture);
    const form = await fixture.handler.handle(
      request("/mobile/agent/page", { cookie: session.cookie }),
    );
    const formHtml = await form.text();
    expect(formHtml).toContain("事务候选：回复导师的合成事务");
    expect(formHtml).toContain("邮件草稿：GATE-03 可选草稿");
    expect(formHtml).toContain("邮件行动：GATE-03 可选草稿");
    expect(formHtml).not.toContain("CANARY-HANDOFF-DRAFT-BODY");
  });

  it("关联对象 revision 变化后过期，删除后缺失，答复仍可读取", async () => {
    const fixture = setup();
    const draft = createEmailDraft(fixture);
    fixture.factory.privatePrompt = (_input, session) => {
      session.commit(RESPONSE_CANARY);
      session.finish(false);
    };
    const session = await login(fixture);
    const requestId = "request_mobile_handoff_drift";
    const response = await fixture.handler.handle(
      writeSession(
        "/mobile/agent",
        {
          request_id: requestId,
          input: PRIVATE_CANARY,
          handoff: {
            kind: "email_draft",
            object_id: draft.draft.draft_id,
            revision: draft.draft.revision,
          },
        },
        session,
      ),
    );
    expect(response.status).toBe(200);
    await vi.waitFor(async () => {
      const detail = await fixture.handler.handle(
        request(`/mobile/agent/${requestId}`, { cookie: session.cookie }),
      );
      expect(await detail.json()).toMatchObject({
        request: { state: "settled", handoff: { link_state: "current" } },
      });
    });

    const revised = fixture.harness.actionCenter.drafts.revise(TEST_ACTOR, {
      draft_id: draft.draft.draft_id,
      expected_revision: draft.draft.revision,
      to: ["recipient@example.test"],
      subject: "GATE-03 合成草稿（修订）",
      body: "CANARY-HANDOFF-REVISED-BODY",
      visibility: "private",
      attachments: [],
    });
    const stale = await fixture.handler.handle(
      request(`/mobile/agent/${requestId}`, { cookie: session.cookie }),
    );
    expect(await stale.json()).toMatchObject({
      request: {
        response: RESPONSE_CANARY,
        handoff: {
          link_state: "stale",
          revision: draft.draft.revision,
          current_revision: revised.draft.revision,
        },
      },
    });

    fixture.harness.actionCenter.drafts.discard(TEST_ACTOR, {
      draft_id: draft.draft.draft_id,
      expected_revision: revised.draft.revision,
    });
    const missing = await fixture.handler.handle(
      request(`/mobile/agent/${requestId}`, { cookie: session.cookie }),
    );
    expect(await missing.json()).toMatchObject({
      request: {
        response: RESPONSE_CANARY,
        handoff: { link_state: "missing" },
      },
    });
  });

  it("同一 request_id 不能改绑另一对象", async () => {
    const fixture = setup();
    const firstDraft = createEmailDraft(fixture);
    const secondDraft = createEmailDraft(fixture, {
      subject: "GATE-03 第二份合成草稿",
    });
    const session = await login(fixture);
    const requestId = "request_mobile_handoff_conflict";
    const firstHandoff = {
      kind: "email_draft",
      object_id: firstDraft.draft.draft_id,
      revision: firstDraft.draft.revision,
    };
    expect(
      (
        await fixture.handler.handle(
          writeSession(
            "/mobile/agent",
            { request_id: requestId, input: PRIVATE_CANARY, handoff: firstHandoff },
            session,
          ),
        )
      ).status,
    ).toBe(200);

    const conflict = await fixture.handler.handle(
      writeSession(
        "/mobile/agent",
        {
          request_id: requestId,
          input: PRIVATE_CANARY,
          handoff: {
            kind: "email_draft",
            object_id: secondDraft.draft.draft_id,
            revision: secondDraft.draft.revision,
          },
        },
        session,
      ),
    );
    expect(conflict.status).toBe(409);
    expect(await conflict.json()).toEqual({
      error: { code: "request_id_conflict" },
    });
    expect(fixture.factory.openPrivateCalls).toBe(1);
  });

  it("本地模型不可用时保留原文供修改后重新发送", async () => {
    const fixture = setup();
    fixture.factory.privatePrompt = () => {
      throw new Error(`provider failed ${PRIVATE_CANARY}`);
    };
    const session = await login(fixture);
    const requestId = "request_mobile_model_failed";
    const submitted = await fixture.handler.handle(
      writeSession(
        "/mobile/agent",
        { request_id: requestId, input: PRIVATE_CANARY },
        session,
      ),
    );
    expect(submitted.status).toBe(200);

    await vi.waitFor(async () => {
      const detail = await fixture.handler.handle(
        request(`/mobile/agent/${requestId}`, { cookie: session.cookie }),
      );
      expect(await detail.json()).toMatchObject({
        request: {
          state: "needs_review",
          error_code: "local_model_unavailable",
          input: PRIVATE_CANARY,
        },
      });
    });
    const page = await fixture.handler.handle(
      request(`/mobile/agent/${requestId}/page`, { cookie: session.cookie }),
    );
    const html = await page.text();
    expect(html).toContain("本地模型暂时不可用");
    expect(html).toContain(PRIVATE_CANARY);
    expect(html).toContain("修改后重新发送");
    expect(html).toContain("data-agent-inherited-model");
    expect(html).toMatch(
      /id="pi-agent-request-id" type="hidden" value="request_[^"]+"/u,
    );
    expect(JSON.stringify(fixture.harness.logLines)).not.toContain(
      PRIVATE_CANARY,
    );
  });

  it("重发失败续问会恢复原对话并引用原图片和文件，分块不复制", async () => {
    const fixture = setup();
    const session = await login(fixture);
    const parentId = "request_retry_parent";
    const failedId = "request_retry_failed";
    const post = (input: object) => fixture.handler.handle(writeSession("/mobile/agent", input, session));
    const get = (path: string) => fixture.handler.handle(request(path, { cookie: session.cookie }));
    const settle = async (id: string) => (await get(`/mobile/agent/${id}/events`)).text();
    expect((await post({ request_id: parentId, input: "PREVIOUS-CONTEXT" })).status).toBe(200);
    await settle(parentId);

    const uploadId = randomUUID();
    const bytes = Buffer.from("CHUNK-RETRY-CANARY");
    const uploadPath = `/mobile/agent/${failedId}/uploads/${uploadId}`;
    expect((await fixture.handler.handle(writeSession(uploadPath, {
      name: "chunk.txt", mime_type: "text/plain", byte_length: bytes.length,
      chunks: [createHash("sha256").update(bytes).digest("hex")],
    }, session))).status).toBe(200);
    expect((await fixture.handler.handle(new Request(`${ORIGIN}${uploadPath}?offset=0`, {
      method: "PUT", headers: { cookie: session.cookie, origin: ORIGIN, [MOBILE_CSRF_HEADER]: session.csrf,
        "content-type": "application/octet-stream" }, body: Uint8Array.from(bytes),
    }))).status).toBe(200);
    fixture.factory.privatePrompt = () => { throw new Error("synthetic provider failure"); };
    expect((await post({ request_id: failedId, parent_request_id: parentId, input: "FAILED-TURN",
      images: [{ mime_type: "image/png", data: SYNTHETIC_PNG }],
      files: [{ name: "small.txt", mime_type: "text/plain", data: Buffer.from("SMALL-RETRY-CANARY").toString("base64") }],
      upload_ids: [uploadId],
    })).status).toBe(200);
    expect(await settle(failedId)).toContain('"state":"needs_review"');
    const failedPage = await (await get(`/mobile/agent/${failedId}/page`)).text();
    expect(failedPage).toContain(`id="pi-agent-parent-request-id" type="hidden" value="${parentId}"`);
    expect(failedPage).toContain(`id="pi-agent-reuse-attachments" type="checkbox" value="${failedId}" checked`);
    expect(failedPage).toContain("接续已完成内容并保留所选附件；不会继续上次未完成的步骤。");
    const retryId = failedPage.match(/id="pi-agent-request-id" type="hidden" value="([^"]+)"/u)?.[1];
    if (retryId === undefined) throw new Error("missing retry request id");

    fixture.factory.privatePrompt = async (input, lane) => {
      expect(input).toContain("small.txt");
      expect(input).toContain("chunk.txt");
      expect(input).not.toContain("FAILED-TURN");
      const reader = lane.tools.find(({ name }) => name === "read_private_attachment");
      if (reader === undefined) throw new Error("missing reused attachment reader");
      expect(JSON.parse(await reader.execute("small-source", { index: 1 })).content).toBe("SMALL-RETRY-CANARY");
      expect(JSON.parse(await reader.execute("chunk-source", { index: 2 })).content).toBe(bytes.toString());
      lane.commit("已读取原附件");
      lane.finish(false);
    };
    const body = { request_id: retryId, parent_request_id: parentId, reuse_attachments_from: failedId, input: "RETRY-TURN" };
    expect((await post({ ...body, reuse_attachments_from: parentId })).status).toBe(409);
    expect((await post({ ...body, upload_ids: [uploadId] })).status).toBe(400);
    expect(() => fixture.agentRequests.submit(pairedDeviceActor(makeDeviceId("device_wrong_retry_owner")), body))
      .toThrow(expect.objectContaining({ code: "actor_mismatch" }));
    let click: (() => void) | undefined;
    const assign = vi.fn();
    const pinDraft = vi.fn();
    const firstSubmit = vi.fn(async (path: string, init: RequestInit) => {
      expect(path).toBe("/mobile/agent");
      const input = JSON.parse(String(init.body));
      expect(input).toEqual(body);
      return post(input);
    });
    const elements = new Map<string, unknown>([
      ["pi-agent-input", { value: body.input }],
      ["pi-agent-request-id", { value: retryId }],
      ["pi-agent-parent-request-id", { value: parentId }],
      ["pi-agent-reuse-attachments", { value: failedId, checked: true }],
      ["pi-agent-send", { textContent: "发送", addEventListener: (_event: string, action: () => void) => { click = action; } }],
    ]);
    new Script(MOBILE_APP_SCRIPT).runInNewContext({
      fetch: firstSubmit,
      document: { body: { getAttribute: () => "agent" }, querySelector: () => null,
        querySelectorAll: () => [], getElementById: (id: string) => elements.get(id) ?? null },
      window: { location: { assign }, history: { replaceState: pinDraft } },
    });
    if (click === undefined) throw new Error("missing retry submit action");
    click();
    await vi.waitFor(() => expect(assign).toHaveBeenCalledWith(`/mobile/agent/${retryId}/page`));
    expect(pinDraft).toHaveBeenCalledWith(null, "", `#upload-draft=${retryId}`);
    expect(firstSubmit).toHaveBeenCalledOnce();
    expect((await post(body)).status).toBe(200);
    expect(await settle(retryId)).toContain("已读取原附件");
    expect(fixture.factory.lastPrivate.images.at(-1)).toEqual([{ mime_type: "image/png", data: SYNTHETIC_PNG }]);
    expect(fixture.factory.privateCheckpoints.at(-1)?.entries_json).toContain("PREVIOUS-CONTEXT");
    expect(fixture.factory.privateCheckpoints.at(-1)?.entries_json).not.toContain("FAILED-TURN");
    expect(fixture.factory.openPrivateCalls).toBe(3);

    const retryPath = `/mobile/agent/${retryId}`;
    expect(Buffer.from(await (await get(`${retryPath}/image/1`)).arrayBuffer()).toString("base64")).toBe(SYNTHETIC_PNG);
    expect(await (await get(`${retryPath}/file/2`)).text()).toBe(bytes.toString());
    const reopened = createMobileAgentRequestService({ deps: fixture.harness.deps, conversation: fixture.runtime.conversation });
    expect(reopened.get(pairedDeviceActor(makeDeviceId(fixture.deviceId)), retryId).files).toHaveLength(2);
    fixture.harness.store.read((tx) => {
      const failed = tx.findMobileAgentRequest(failedId)!;
      expect(tx.findMobileAgentRequest(retryId)).toMatchObject({ images_ref: failed.images_ref, files_ref: failed.files_ref });
    });
    expect(fixture.harness.store.read((tx) => tx.listBoundMobileUploads(retryId).map(({ upload_id }) => upload_id))).toEqual([uploadId]);
    expect((await fixture.handler.handle(writeSession(`${retryPath}/forget`, {}, session))).status).toBe(200);
    expect((await get(`${retryPath}/file/2`)).status).toBe(409);
    expect((await get(`/mobile/agent/${failedId}/file/2`)).status).toBe(409);
    expect(fixture.harness.store.read((tx) => tx.findMobileUpload(uploadId))).toBeUndefined();
    expect((await post({ ...body, request_id: "request_retry_after_forget" })).status).toBe(409);
  });

  it("已完成文本轮次可从原生分支重新编辑，页面不沿用空附件", async () => {
    const fixture = setup();
    const session = await login(fixture);
    const sourceId = "request_branch_page_source";
    const get = (path: string) =>
      fixture.handler.handle(request(path, { cookie: session.cookie }));
    const postJson = (input: object) =>
      fixture.handler.handle(writeSession("/mobile/agent", input, session));

    expect((await postJson({
      request_id: sourceId,
      input: "BRANCH-PAGE-SOURCE",
    })).status).toBe(200);
    await vi.waitFor(async () => {
      const detail = await get(`/mobile/agent/${sourceId}`);
      expect(await detail.json()).toMatchObject({
        request: { state: "settled", can_retry_from_turn: true },
      });
    });

    const sourcePage = await (await get(`/mobile/agent/${sourceId}/page`)).text();
    expect(sourcePage).toContain("从这一轮重新尝试");
    const retryPage = await (await get(
      `/mobile/agent/${sourceId}/retry/page`,
    )).text();
    expect(retryPage).toContain("Pi 会回到这一轮之前");
    expect(retryPage).toContain(
      `id="pi-agent-branch-from-request-id" type="hidden" value="${sourceId}"`,
    );
    expect(retryPage).toContain(
      `id="pi-agent-parent-request-id" type="hidden" value="${sourceId}"`,
    );
    expect(retryPage).toContain('id="pi-agent-images"');
    expect(retryPage).toContain('id="pi-agent-files"');
    expect(retryPage).not.toContain('id="pi-agent-reuse-attachments"');
    const retryId = retryPage.match(
      /id="pi-agent-request-id" type="hidden" value="([^"]+)"/u,
    )?.[1];
    if (retryId === undefined) throw new Error("missing branch request id");

    const form = new FormData();
    form.set("request_id", retryId);
    form.set("parent_request_id", sourceId);
    form.set("branch_from_request_id", sourceId);
    form.set("input", "BRANCH-PAGE-EDITED");
    expect((await fixture.handler.handle(
      writeForm("/mobile/agent", form, session),
    )).status).toBe(200);
    await vi.waitFor(async () => {
      const retry = await get(`/mobile/agent/${retryId}`);
      expect(await retry.json()).toMatchObject({
        request: { state: "settled", response: "echo:BRANCH-PAGE-EDITED" },
      });
    });
    expect(fixture.factory.privateBranchFromEntryIds.at(-1)).toBeNull();
    expect(fixture.factory.lastPrivate.inputs).toEqual(["BRANCH-PAGE-EDITED"]);
  });

  it("附件轮次可沿用原附件或在新分支替换附件", async () => {
    const fixture = setup();
    const session = await login(fixture);
    const sourceId = "request_branch_attachment_source";
    const get = (path: string) =>
      fixture.handler.handle(request(path, { cookie: session.cookie }));
    const postJson = (input: object) =>
      fixture.handler.handle(writeSession("/mobile/agent", input, session));
    const originalFiles = [{
      name: "original.txt",
      mime_type: "text/plain",
      data: Buffer.from("ORIGINAL-ATTACHMENT").toString("base64"),
    }];

    expect((await postJson({
      request_id: sourceId,
      input: "BRANCH-ATTACHMENT-SOURCE",
      images: [{ mime_type: "image/png", data: SYNTHETIC_PNG }],
      files: originalFiles,
    })).status).toBe(200);
    await vi.waitFor(async () => {
      const detail = await get(`/mobile/agent/${sourceId}`);
      expect(await detail.json()).toMatchObject({
        request: { state: "settled", can_retry_from_turn: true },
      });
    });

    const retryPage = await (await get(
      `/mobile/agent/${sourceId}/retry/page`,
    )).text();
    expect(retryPage).toContain("原附件 2 个。默认沿用；取消后可以换成本次附件。");
    expect(retryPage).toContain(
      '<summary>原附件<span class="mobile-count">2</span></summary>',
    );
    expect(retryPage).toContain('alt="请求图片 1"');
    expect(retryPage).toContain("original.txt");
    expect(retryPage).toContain(
      `id="pi-agent-reuse-attachments" type="checkbox" value="${sourceId}" checked`,
    );
    expect(retryPage).toContain(`id="pi-agent-images"`);
    expect(retryPage).toContain(`id="pi-agent-files"`);
    const reusedId = retryPage.match(
      /id="pi-agent-request-id" type="hidden" value="([^"]+)"/u,
    )?.[1];
    if (reusedId === undefined) throw new Error("missing reused branch id");

    const reusedForm = new FormData();
    reusedForm.set("request_id", reusedId);
    reusedForm.set("parent_request_id", sourceId);
    reusedForm.set("branch_from_request_id", sourceId);
    reusedForm.set("reuse_attachments_from", sourceId);
    reusedForm.set("input", "BRANCH-WITH-ORIGINAL-ATTACHMENTS");
    expect((await fixture.handler.handle(
      writeForm("/mobile/agent", reusedForm, session),
    )).status).toBe(200);
    await vi.waitFor(async () => {
      const retry = await get(`/mobile/agent/${reusedId}`);
      expect(await retry.json()).toMatchObject({
        request: {
          state: "settled",
          response: expect.stringContaining(
            "echo:BRANCH-WITH-ORIGINAL-ATTACHMENTS",
          ),
        },
      });
    });

    const replacementId = "request_branch_attachment_replacement";
    expect((await postJson({
      request_id: replacementId,
      branch_from_request_id: sourceId,
      input: "BRANCH-WITH-NEW-ATTACHMENTS",
      images: [{ mime_type: "image/png", data: SYNTHETIC_PNG }],
      files: [{
        name: "replacement.txt",
        mime_type: "text/plain",
        data: Buffer.from("REPLACEMENT-ATTACHMENT").toString("base64"),
      }],
    })).status).toBe(200);
    await vi.waitFor(async () => {
      const replacement = await get(`/mobile/agent/${replacementId}`);
      expect(await replacement.json()).toMatchObject({
        request: {
          state: "settled",
          response: expect.stringContaining(
            "echo:BRANCH-WITH-NEW-ATTACHMENTS",
          ),
        },
      });
    });

    const records = fixture.harness.store.read((tx) => ({
      source: tx.findMobileAgentRequest(sourceId),
      reused: tx.findMobileAgentRequest(reusedId),
      replacement: tx.findMobileAgentRequest(replacementId),
    }));
    expect(records).toMatchObject({
      reused: {
        parent_request_id: sourceId,
        branch_from_request_id: sourceId,
        work_item_id: records.source?.work_item_id,
        images_ref: records.source?.images_ref,
        files_ref: records.source?.files_ref,
      },
      replacement: {
        parent_request_id: sourceId,
        branch_from_request_id: sourceId,
        work_item_id: records.source?.work_item_id,
      },
    });
    expect(records.replacement?.images_ref).not.toBe(records.source?.images_ref);
    expect(records.replacement?.files_ref).not.toBe(records.source?.files_ref);
    expect(fixture.factory.privateBranchFromEntryIds.slice(-2)).toEqual([
      null,
      null,
    ]);
    expect((await postJson({
      request_id: "request_branch_attachment_mismatch",
      branch_from_request_id: sourceId,
      reuse_attachments_from: "request_different_attachment_source",
      input: "mismatch",
    })).status).toBe(400);
  });

  it("没有 Pi 用户入口的旧轮次不提供重新尝试入口", async () => {
    const fixture = setup();
    const session = await login(fixture);
    const requestId = "request_branch_without_pi_entry";
    const get = (path: string) =>
      fixture.handler.handle(request(path, { cookie: session.cookie }));
    expect((await fixture.handler.handle(writeSession("/mobile/agent", {
      request_id: requestId,
      input: "旧轮次",
    }, session))).status).toBe(200);
    await vi.waitFor(async () => {
      const detail = await get(`/mobile/agent/${requestId}`);
      expect(await detail.json()).toMatchObject({
        request: { state: "settled" },
      });
    });
    fixture.harness.store.transaction((tx) => {
      const record = tx.findMobileAgentRequest(requestId);
      if (record === undefined) throw new Error("missing synthetic request");
      tx.updateMobileAgentRequest({
        ...record,
        pi_user_entry_id: undefined,
        pi_branch_from_entry_id: undefined,
        updated_at: fixture.harness.clock.now(),
      });
    });

    const detail = await (await get(`/mobile/agent/${requestId}`)).json() as {
      readonly request: Record<string, unknown>;
    };
    expect(detail).toMatchObject({ request: { state: "settled" } });
    expect(detail.request).not.toHaveProperty("can_retry_from_turn");
    const page = await (await get(`/mobile/agent/${requestId}/page`)).text();
    expect(page).not.toContain("从这一轮重新尝试");
    expect((await get(`/mobile/agent/${requestId}/retry/page`)).status).toBe(
      409,
    );
  });

  it("另一台已配对设备不能读取、补充或停止原设备的请求", async () => {
    const fixture = setup();
    const agentRequests = createMobileAgentRequestService({
      deps: fixture.harness.deps,
      conversation: fixture.runtime.conversation,
    });
    const owner = pairedDeviceActor(makeDeviceId("device_mobile_agent_owner"));
    const other = pairedDeviceActor(makeDeviceId("device_mobile_agent_other"));
    agentRequests.submit(owner, {
      request_id: "request_owned_by_one_phone",
      input: PRIVATE_CANARY,
    });
    expect(() =>
      agentRequests.get(other, "request_owned_by_one_phone"),
    ).toThrow(expect.objectContaining({ code: "actor_mismatch" }));
    await expect(
      agentRequests.supplement(
        other,
        "request_owned_by_one_phone",
        { text: "越权补充" },
      ),
    ).rejects.toMatchObject({ code: "actor_mismatch" });
    await expect(
      agentRequests.stop(other, "request_owned_by_one_phone", {}),
    ).rejects.toMatchObject({ code: "actor_mismatch" });
    expect(() =>
      agentRequests.subscribe(
        other,
        "request_owned_by_one_phone",
        () => undefined,
      ),
    ).toThrow(expect.objectContaining({ code: "actor_mismatch" }));
    expect(() =>
      agentRequests.list(other),
    ).not.toThrow();
    expect(agentRequests.list(other)).toEqual([]);
  });
});

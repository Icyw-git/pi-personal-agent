import { Script } from "node:vm";
import { expect, it, vi } from "vitest";
import { MOBILE_APP_SCRIPT } from "../../src/application/mobileAppScript.js";
import { MOBILE_SPEECH_NEXT_HEADER, MOBILE_VOICE_TRANSCRIPTION_PATH } from "../../src/contracts/mobileHttp.js";

it("inserts editable transcription and retains the recording without submitting a request", async () => {
  const clickHandlers = new Map<string, () => void | Promise<void>>();
  const button = (id: string) => ({
    hidden: true,
    disabled: false,
    textContent: "",
    addEventListener: (_event: string, handler: () => void | Promise<void>) => clickHandlers.set(id, handler),
  });
  const input = { value: "现有草稿", maxLength: 8_000 };
  const attachments: { files: File[] } = { files: [] };
  const stopTrack = vi.fn();
  const request = vi.fn(async () => ({ text: "核对会议时间", truncated: false }));
  class Recorder extends EventTarget {
    static isTypeSupported(type: string) { return type === "audio/webm"; }
    readonly mimeType = "audio/webm;codecs=opus";
    state = "inactive";
    start() { this.state = "recording"; }
    stop() {
      this.state = "inactive";
      const data = new Blob(["synthetic recording"], { type: this.mimeType });
      this.dispatchEvent(Object.assign(new Event("dataavailable"), { data }));
      this.dispatchEvent(new Event("stop"));
    }
  }
  const controls = {
    "pi-agent-voice": button("record"),
    "pi-agent-voice-cancel": button("cancel"),
    "pi-agent-input": input,
    "pi-agent-send": { disabled: false },
  };
  const start = MOBILE_APP_SCRIPT.indexOf("var wireVoiceInput =");
  const end = MOBILE_APP_SCRIPT.indexOf("var wireAgentPage =", start);
  new Script(MOBILE_APP_SCRIPT.slice(start, end) + "wireVoiceInput(renderFiles);").runInNewContext({
    document: { getElementById: (id: keyof typeof controls) => controls[id] },
    navigator: { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [{ stop: stopTrack }] }) } },
    window: { MediaRecorder: Recorder, setTimeout, clearTimeout, addEventListener: vi.fn(), removeEventListener: vi.fn() },
    request, AbortController, File, status: vi.fn(),
    agentAttachments: attachments,
    agentAttachmentIssue: () => "",
    clearAgentAttachmentReuse: vi.fn(),
    renderFiles: vi.fn(),
    MAX_AGENT_FILE_BYTES: 8 * 1024 * 1024,
  });
  await clickHandlers.get("record")!();
  expect(request).not.toHaveBeenCalled();
  await clickHandlers.get("record")!();
  await vi.waitFor(() => expect(input.value).toBe("现有草稿\n核对会议时间"));
  expect(stopTrack).toHaveBeenCalledTimes(1);
  expect(request).toHaveBeenCalledExactlyOnceWith(MOBILE_VOICE_TRANSCRIPTION_PATH, expect.objectContaining({
    method: "POST", body: expect.any(File),
  }));
  expect(attachments.files).toHaveLength(1);
  expect(await attachments.files[0]!.text()).toBe("synthetic recording");

  await clickHandlers.get("record")!();
  await clickHandlers.get("cancel")!();
  expect(request).toHaveBeenCalledTimes(1);
  expect(stopTrack).toHaveBeenCalledTimes(2);
  expect(attachments.files).toHaveLength(1);
});

function replySpeechPage(respond: (part: number, signal: AbortSignal | null | undefined) => Response | Promise<Response>) {
  const button = new EventTarget() as EventTarget & { textContent: string; getAttribute: () => string };
  button.getAttribute = () => "/mobile/agent/request_voice/speech";
  const player = Object.assign(new EventTarget(), {
    hidden: true,
    src: "",
    play: vi.fn(async () => undefined),
    pause: vi.fn(),
    load: vi.fn(),
    removeAttribute: vi.fn(),
  });
  const feedback = { hidden: true, textContent: "" };
  let urlCount = 0;
  const createObjectURL = vi.fn(() => `blob:synthetic-${++urlCount}`);
  const revokeObjectURL = vi.fn();
  const fetch = vi.fn((_path: string, init: RequestInit) => {
    const { part } = JSON.parse(String(init.body)) as { part: number };
    return Promise.resolve(respond(part, init.signal));
  });
  const window = new EventTarget();
  const elements = {
    "pi-agent-read-aloud": button,
    "pi-agent-speech-player": player,
    "pi-agent-speech-status": feedback,
  };
  const start = MOBILE_APP_SCRIPT.indexOf("var wireReplySpeech =");
  const end = MOBILE_APP_SCRIPT.indexOf("var wireVoiceInput =", start);
  new Script("var disposeReplySpeech;" + MOBILE_APP_SCRIPT.slice(start, end) + "wireReplySpeech();").runInNewContext({
    document: { getElementById: (id: keyof typeof elements) => elements[id] },
    window,
    csrf: "synthetic-csrf",
    fetch, AbortController, URL: { createObjectURL, revokeObjectURL },
  });
  return { button, player, feedback, fetch, window, createObjectURL, revokeObjectURL };
}

function speechResponse(next?: number): Response {
  return new Response(new Blob(["synthetic"], { type: "audio/wav" }), {
    headers: next === undefined ? {} : { [MOBILE_SPEECH_NEXT_HEADER]: String(next) },
  });
}

it("prepares only the next segment during playback and uses it when the current segment ends", async () => {
  const { button, player, fetch, revokeObjectURL } = replySpeechPage((part) => speechResponse(part < 2 ? part + 1 : undefined));
  button.dispatchEvent(new Event("click"));
  await vi.waitFor(() => expect(player.play).toHaveBeenCalledTimes(1));
  player.dispatchEvent(new Event("playing"));
  player.dispatchEvent(new Event("playing"));
  expect(fetch.mock.calls.map(([path, init]) => [path, JSON.parse(String(init.body))])).toEqual([
    ["/mobile/agent/request_voice/speech", { part: 0 }],
    ["/mobile/agent/request_voice/speech", { part: 1 }],
  ]);
  expect(player.src).toBe("blob:synthetic-1");
  player.dispatchEvent(new Event("ended"));
  await vi.waitFor(() => expect(player.play).toHaveBeenCalledTimes(2));
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(revokeObjectURL.mock.calls).toEqual([["blob:synthetic-1"]]);
  player.dispatchEvent(new Event("playing"));
  expect(fetch).toHaveBeenLastCalledWith("/mobile/agent/request_voice/speech", expect.objectContaining({ body: '{"part":2}' }));
});

it.each(["stop", "pagehide"] as const)("cancels the prepared segment on %s and ignores a late response", async (end) => {
  let deliver!: (response: Response) => void;
  const delayed = new Promise<Response>((resolve) => { deliver = resolve; });
  const { button, player, feedback, fetch, window, createObjectURL, revokeObjectURL } =
    replySpeechPage((part) => part === 0 ? speechResponse(1) : delayed);
  button.dispatchEvent(new Event("click"));
  await vi.waitFor(() => expect(player.play).toHaveBeenCalledTimes(1));
  player.dispatchEvent(new Event("playing"));
  player.dispatchEvent(new Event("ended"));
  expect(feedback.textContent).toBe("正在准备下一段…");
  if (end === "stop") button.dispatchEvent(new Event("click"));
  else window.dispatchEvent(new Event("pagehide"));
  expect(fetch.mock.calls[1]?.[1].signal?.aborted).toBe(true);
  expect(player.pause).toHaveBeenCalledOnce();
  expect(revokeObjectURL).toHaveBeenCalledExactlyOnceWith("blob:synthetic-1");
  expect(player.hidden).toBe(true);
  expect(feedback.hidden).toBe(true);
  const late = speechResponse();
  const loadLateAudio = vi.spyOn(late, "blob");
  deliver(late);
  await vi.waitFor(() => expect(loadLateAudio).toHaveBeenCalledOnce());
  await loadLateAudio.mock.results[0]?.value;
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(createObjectURL).toHaveBeenCalledTimes(1);
  expect(player.play).toHaveBeenCalledTimes(1);
});

it("finishes the current audio when preparation fails and reports it at the segment boundary", async () => {
  const { button, player, feedback, fetch } = replySpeechPage((part) => part === 0 ? speechResponse(1) : Response.error());
  button.dispatchEvent(new Event("click"));
  await vi.waitFor(() => expect(player.play).toHaveBeenCalledTimes(1));
  player.dispatchEvent(new Event("playing"));
  await fetch.mock.results[1]?.value;
  expect(feedback.hidden).toBe(true);
  expect(player.hidden).toBe(false);
  player.dispatchEvent(new Event("ended"));
  await vi.waitFor(() => expect(feedback.textContent).toBe("暂时无法朗读，仍可阅读原答复。"));
  expect(player.play).toHaveBeenCalledTimes(1);
});

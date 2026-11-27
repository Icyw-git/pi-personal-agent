import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/compat";
import { expect, it } from "vitest";
import {
  localWhisperTranscriber,
  openAiTranscriptionTranscriber,
} from "../../src/adapters/http/localWhisper.js";
import { localSpeechRenderer } from "../../src/adapters/http/localSpeech.js";
import {
  MOBILE_CSRF_HEADER,
  MOBILE_SPEECH_NEXT_HEADER,
  MOBILE_VOICE_TRANSCRIPTION_PATH,
} from "../../src/contracts/mobileHttp.js";
import { privateSpeechSchema } from "../../src/contracts/privateAudio.js";
import { createSyntheticMobileHost } from "../../src/entries/gate03MobileHost.js";
import { createPersonalAgentHost } from "../../src/entries/personalAgentHost.js";
import { FakeLaneSessionFactory } from "../support/fakeLane.js";

function syntheticWav(): Buffer {
  const samples = 16_000;
  const wav = Buffer.alloc(44 + samples * 2);
  wav.write("RIFF", 0);
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(samples, 24);
  wav.writeUInt32LE(samples * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(samples * 2, 40);
  return wav;
}

it("uses a local engine for phone and PC transcription and publishes a playable speech result", async () => {
  const root = mkdtempSync(join(tmpdir(), "pi-audio-"));
  const peer = { node_id: "SYNTHETIC-AUDIO-PHONE", user_id: "23" };
  const origin = "https://workbench.example.test:8443";
  const endpoint = "http://127.0.0.1:8080/inference";
  const voiceTranscription = {
    endpoint: "http://127.0.0.1:3425/v1/audio/transcriptions",
    model: "magpie-synthetic-stt",
    language: "zh",
    app_id: "magpie-personal-agent",
  };
  const speech = {
    endpoint: "http://127.0.0.1:3425/v1/audio/speech",
    model: "magpie-synthetic-tts",
    voice: "synthetic",
    app_id: "magpie-personal-agent",
  };
  const script = "周五整理材料。";
  const wav = syntheticWav();
  const shared = join(root, "shared");
  mkdirSync(shared);
  writeFileSync(join(shared, "合成会议.wav"), wav);
  try {
    async function model(name: string) {
      const authPath = join(root, `${name}-auth.json`);
      const runtime = await ModelRuntime.create({ authPath, modelsPath: null, refreshOnCreate: false });
      const provider = fauxProvider({ api: `faux-${name}`, provider: name, models: [{ id: "faux-model" }] });
      runtime.registerNativeProvider(provider.provider);
      return {
        runtime, provider,
        profile: { profile_id: name, provider: name, model: "faux-model", cwd: join(root, `${name}-cwd`),
          agent_dir: join(root, `${name}-agent`), models_path: null, auth_path: authPath },
      };
    }
    const local = await model("audio-private");
    const cloud = await model("audio-public");
    const sentWindows: [string, string][] = [];
    let speechCalls = 0;
    const speechTexts: string[] = [];
    local.provider.setResponses([
      fauxAssistantMessage([
        fauxToolCall("read_private_attachment", { index: 1, audio_duration_ms: 1_000 }, { id: "phone-audio" }),
        fauxToolCall("read_local_pc_media", {
          path: join(shared, "合成会议.wav"), audio_start_ms: 500, audio_duration_ms: 500,
        }, { id: "pc-audio" }),
      ], { stopReason: "toolUse" }),
      (context) => {
        const results = context.messages.filter((msg) => msg.role === "toolResult");
        expect(results.find(({ toolCallId }) => toolCallId === "phone-audio")).toMatchObject({
          isError: false, content: [{ type: "text", text: expect.stringContaining("SYNTHETIC-TRANSCRIPT") }],
        });
        expect(results.find(({ toolCallId }) => toolCallId === "pc-audio")).toMatchObject({
          isError: false, content: [{ type: "text", text: expect.stringContaining("SYNTHETIC-TRANSCRIPT") }],
        });
        return fauxAssistantMessage("已比对两段录音。");
      },
    ]);
    const host = await createPersonalAgentHost({
      data_root: join(root, "data"),
      mobile: { origin, rp_id: "workbench.example.test", bind_host: "100.72.3.10", port: 8443,
        cert_path: join(root, "unused.pem"), key_path: join(root, "unused-key.pem") },
      tailscale: { executable: join(root, "unused.exe"), peer },
      pi: { private: local.profile, public: { ...cloud.profile, session_dir: join(root, "sessions") } },
      private_audio: { endpoint },
      private_voice_transcription: voiceTranscription,
      private_speech: speech,
    }, {
      runtimes: { private: local.runtime, public: cloud.runtime },
      async localWhisperTransport(url, form) {
        expect(url.href).toBe(endpoint);
        expect(form.get("language")).toBe("auto");
        expect(form.get("response_format")).toBe("json");
        const file = form.get("file");
        if (!(file instanceof File)) throw new Error("missing original recording");
        expect(file.name).toBe("audio.wav");
        expect(Buffer.from(await file.arrayBuffer()).equals(wav)).toBe(true);
        sentWindows.push([String(form.get("offset_t")), String(form.get("duration"))]);
        return Response.json({ text: "SYNTHETIC-TRANSCRIPT 周五整理材料。", ignored: "INTERNAL-DEBUG" });
      },
      async openAiTranscriptionTransport(url, form, _signal, headers) {
        expect(url.href).toBe(voiceTranscription.endpoint);
        expect(headers).toEqual({ authorization: `Bearer ${voiceTranscription.app_id}` });
        expect(form.get("model")).toBe(voiceTranscription.model);
        expect(form.get("language")).toBe(voiceTranscription.language);
        expect(form.get("response_format")).toBe("json");
        const file = form.get("file");
        if (!(file instanceof File)) throw new Error("missing original recording");
        expect(file.name).toBe("audio.wav");
        expect(file.type).toBe("audio/wav");
        expect(Buffer.from(await file.arrayBuffer()).equals(wav)).toBe(true);
        return Response.json({ text: "MAGPIE-VOICE-TRANSCRIPT" });
      },
      async localSpeechTransport(url, request) {
        expect(url.href).toBe(speech.endpoint);
        expect(request.headers.get("authorization")).toBe(`Bearer ${speech.app_id}`);
        const body = await request.json() as { input: string };
        expect(body).toEqual({ model: speech.model, voice: speech.voice, input: expect.any(String), response_format: "wav" });
        speechTexts.push(body.input);
        speechCalls += 1;
        return new Response(Uint8Array.from(wav), { headers: { "content-type": "audio/wav" } });
      },
    });
    try {
      const request = (path: string, init?: RequestInit) => host.handle(new Request(origin + path, init), peer);
      const login = await request("/mobile/tailscale/session", { method: "POST", headers: { origin } });
      expect(login.status).toBe(200);
      const cookie = login.headers.get("set-cookie")!.split(";", 1)[0]!;
      const page = await (await request("/mobile", { headers: { cookie } })).text();
      const csrf = page.match(/name="pi-csrf" content="([^"]+)"/u)?.[1];
      if (csrf === undefined) throw new Error("missing CSRF");
      const voice = await request(MOBILE_VOICE_TRANSCRIPTION_PATH, {
        method: "POST",
        headers: { cookie, origin, [MOBILE_CSRF_HEADER]: csrf, "content-type": "audio/wav" },
        body: wav,
      });
      expect(voice.status).toBe(200);
      expect(await voice.json()).toEqual({ text: "MAGPIE-VOICE-TRANSCRIPT", truncated: false });
      const requestId = "request_audio_comparison";
      const submitted = await request("/mobile/agent", {
        method: "POST", headers: { cookie, origin, [MOBILE_CSRF_HEADER]: csrf, "content-type": "application/json" },
        body: JSON.stringify({ request_id: requestId, input: "把这段录音和电脑里的合成会议录音对照一下。",
          files: [{ name: "合成手机录音.wav", mime_type: "audio/wav", data: wav.toString("base64") }] }),
      });
      expect(submitted.status).toBe(200);
      const base = `/mobile/agent/${requestId}`;
      const events = await (await request(`${base}/events`, { headers: { cookie } })).text();
      expect(events).toContain("已比对两段录音。");
      expect(events).not.toContain("SYNTHETIC-TRANSCRIPT");
      expect(events).not.toContain("INTERNAL-DEBUG");
      expect(sentWindows).toEqual([["0", "1000"], ["500", "500"]]);
      expect(cloud.provider.state.callCount).toBe(0);
      expect(await (await request(`${base}/page`, { headers: { cookie } })).text()).toContain("<audio controls");

      local.provider.setResponses([
        fauxAssistantMessage([fauxToolCall("render_private_speech", { title: "会议简报", text: script })], { stopReason: "toolUse" }),
        (context) => {
          const result = context.messages.findLast((message) => message.role === "toolResult");
          expect(result).toMatchObject({ isError: false, content: [{ type: "text", text: JSON.stringify({
            status: "created", name: "会议简报.wav", mime_type: "audio/wav", byte_length: wav.length,
          }) }] });
          return fauxAssistantMessage(script);
        },
      ]);
      const speechId = "request_audio_brief";
      const submitBrief = () => request("/mobile/agent", {
        method: "POST", headers: { cookie, origin, [MOBILE_CSRF_HEADER]: csrf, "content-type": "application/json" },
        body: JSON.stringify({ request_id: speechId, parent_request_id: requestId, input: "把结论附成一段语音简报。" }),
      });
      expect((await submitBrief()).status).toBe(200);
      const speechPath = `/mobile/agent/${speechId}`;
      const completed = await (await request(`${speechPath}/events`, { headers: { cookie } })).text();
      expect(completed).toContain(script);
      expect(completed).not.toContain(wav.toString("base64"));
      const player = await (await request(`${speechPath}/page`, { headers: { cookie } })).text();
      expect(player).toContain(`<audio controls preload="none" src="${speechPath}/output/1">`);
      const audio = await request(`${speechPath}/output/1`, { headers: { cookie, range: "bytes=0-43" } });
      expect(audio.status).toBe(206);
      expect(audio.headers.get("content-type")).toBe("audio/wav");
      expect(Buffer.from(await audio.arrayBuffer())).toEqual(wav.subarray(0, 44));
      expect((await request(`${speechPath}/output/1`)).status).toBe(401);
      expect((await submitBrief()).status).toBe(200);
      expect(speechCalls).toBe(1);
      expect(speechTexts).toEqual([script]);
      expect(cloud.provider.state.callCount).toBe(0);

      const heading = "完成材料校对";
      const displayLink = "查看安排";
      const longLine = "核对会议的时间和材料清单。".repeat(40);
      local.provider.setResponses([fauxAssistantMessage(`## ${heading}\n\n[${displayLink}](https://synthetic.example.test/schedule)。${longLine}`)]);
      const longId = "request_long_voice_reply";
      expect((await request("/mobile/agent", {
        method: "POST", headers: { cookie, origin, [MOBILE_CSRF_HEADER]: csrf, "content-type": "application/json" },
        body: JSON.stringify({ request_id: longId, input: "给我文字安排。" }),
      })).status).toBe(200);
      const longPath = `/mobile/agent/${longId}`;
      expect(await (await request(`${longPath}/events`, { headers: { cookie } })).text()).toContain("朗读答复");
      const longPage = await request(`${longPath}/page`, { headers: { cookie } });
      expect(longPage.headers.get("content-security-policy")).toContain("media-src 'self' blob:");
      expect(await longPage.text()).toContain('id="pi-agent-read-aloud"');
      const speak = (body: unknown, haveCsrf = true) => request(`${longPath}/speech`, {
        method: "POST",
        headers: { cookie, origin, "content-type": "application/json", ...(haveCsrf ? { [MOBILE_CSRF_HEADER]: csrf } : {}) },
        body: JSON.stringify(body),
      });
      expect((await speak({ part: 0 }, false)).status).toBe(403);
      expect((await speak({ part: 0, text: "业务以外的文字" })).status).toBe(400);
      expect((await speak({ part: 4 })).status).toBe(400);
      expect(speechCalls).toBe(1);
      const modelCalls = local.provider.state.callCount;
      const opening = await speak({ part: 0 });
      expect(opening.status).toBe(200);
      expect(opening.headers.get(MOBILE_SPEECH_NEXT_HEADER)).toBe("1");
      expect(Buffer.from(await opening.arrayBuffer())).toEqual(wav);
      const ending = await speak({ part: 1 });
      expect(ending.status).toBe(200);
      expect(ending.headers.get(MOBILE_SPEECH_NEXT_HEADER)).toBeNull();
      expect(Buffer.from(await ending.arrayBuffer())).toEqual(wav);
      expect(speechTexts.slice(1).join("").replaceAll(" ", "")).toBe(heading + displayLink + "。" + longLine);
      expect(local.provider.state.callCount).toBe(modelCalls);
      const forgotten = await request(`${longPath}/forget`, {
        method: "POST", headers: { cookie, origin, [MOBILE_CSRF_HEADER]: csrf, "content-type": "application/json" },
        body: "{}",
      });
      expect(forgotten.status).toBe(200);
      expect((await speak({ part: 0 })).status).toBe(409);
      expect(speechCalls).toBe(3);
    } finally {
      await host.close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("keeps phone transcription working with the legacy private audio setting", async () => {
  const peer = { node_id: "SYNTHETIC-LEGACY-AUDIO-PHONE", user_id: "24" };
  const origin = "https://workbench.example.test:8443";
  const wav = syntheticWav();
  let calls = 0;
  const host = createSyntheticMobileHost({
    origin,
    rp_id: "workbench.example.test",
    bind_host: "100.72.3.11",
    port: 8443,
    cert_path: join(tmpdir(), "unused.pem"),
    key_path: join(tmpdir(), "unused-key.pem"),
  }, undefined, {
    tailscalePeer: peer,
    laneSessions: new FakeLaneSessionFactory(),
    transcribePrivateAudio: async (input) => {
      calls += 1;
      expect(input).toMatchObject({ format: "wav", start_ms: 0, duration_ms: 60_000 });
      expect(Buffer.from(input.bytes).equals(wav)).toBe(true);
      return "LEGACY-PHONE-TRANSCRIPT";
    },
  });
  try {
    const login = await host.handle(new Request(`${origin}/mobile/tailscale/session`, {
      method: "POST",
      headers: { origin },
    }), peer);
    expect(login.status).toBe(200);
    const cookie = login.headers.get("set-cookie")!.split(";", 1)[0]!;
    const page = await host.handle(new Request(`${origin}/mobile`, { headers: { cookie } }), peer);
    const csrf = (await page.text()).match(/name="pi-csrf" content="([^"]+)"/u)?.[1];
    if (csrf === undefined) throw new Error("missing CSRF");
    const response = await host.handle(new Request(`${origin}${MOBILE_VOICE_TRANSCRIPTION_PATH}`, {
      method: "POST",
      headers: {
        cookie,
        origin,
        [MOBILE_CSRF_HEADER]: csrf,
        "content-type": "audio/wav",
      },
      body: wav,
    }), peer);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ text: "LEGACY-PHONE-TRANSCRIPT", truncated: false });
    expect(calls).toBe(1);
  } finally {
    await host.close();
  }
});

it("limits speech synthesis to the selected loopback endpoint and rejects invalid audio", async () => {
  const config = { endpoint: "http://127.0.0.1:8081/v1/audio/speech", model: "local", voice: "synthetic" };
  expect(() => localSpeechRenderer({ ...config, endpoint: "https://outside.example.test/v1/audio/speech" })).toThrow();
  let calls = 0;
  const render = localSpeechRenderer(config, async () => {
    calls += 1;
    return calls === 1
      ? new Response(null, { status: 307, headers: { location: "https://outside.example.test/v1/audio/speech" } })
      : Response.json({ bytes: "not audio" });
  });
  await expect(render("合成文本", AbortSignal.abort())).rejects.toMatchObject({ name: "AbortError" });
  expect(calls).toBe(0);
  await expect(render("合成文本")).rejects.toMatchObject({ code: "connector_unavailable" });
  await expect(render("合成文本")).rejects.toMatchObject({ code: "connector_response_invalid" });
  expect(calls).toBe(2);
});

it("keeps explicit Windows speech independent of loopback service configuration", () => {
  const windows = { engine: "windows", language: "zh-CN" };
  expect(privateSpeechSchema.parse(windows)).toEqual(windows);
  expect(privateSpeechSchema.safeParse({ ...windows, endpoint: "http://127.0.0.1:8081/v1/audio/speech" }).success).toBe(false);
  expect(privateSpeechSchema.safeParse({ engine: "windows" }).success).toBe(false);
  expect(privateSpeechSchema.safeParse({
    endpoint: "http://127.0.0.1:3425/v1/audio/speech",
    model: "tts",
    voice: "voice",
    app_id: "magpie-personal-agent",
  }).success).toBe(true);
});

it("rejects nonlocal destinations and never follows a redirection", async () => {
  for (const url of ["http://192.168.1.3/inference", "https://example.test/inference", "http://127.0.0.1:8080/load"]) {
    expect(() => localWhisperTranscriber(url)).toThrow();
  }
  let calls = 0;
  const transcribe = localWhisperTranscriber("http://127.0.0.1:8080/inference", async () => {
    calls++;
    return new Response(null, { status: 307, headers: { location: "https://elsewhere.example.test/inference" } });
  });
  const input = { bytes: Uint8Array.from(syntheticWav()), format: "wav" as const, start_ms: 0, duration_ms: 1000 };
  await expect(transcribe(input, AbortSignal.abort())).rejects.toMatchObject({ name: "AbortError" });
  expect(calls).toBe(0);
  await expect(transcribe(input)).rejects.toMatchObject({ code: "connector_unavailable" });
  expect(calls).toBe(1);

  for (const endpoint of [
    "http://192.168.1.3/v1/audio/transcriptions",
    "https://example.test/v1/audio/transcriptions",
    "http://127.0.0.1:3425/v1/audio/speech",
  ]) {
    expect(() => openAiTranscriptionTranscriber({ endpoint, model: "stt" })).toThrow();
  }
  let openAiCalls = 0;
  const openAi = openAiTranscriptionTranscriber({
    endpoint: "http://127.0.0.1:3425/v1/audio/transcriptions",
    model: "stt",
    app_id: "magpie-personal-agent",
  }, async (url, form, _signal, headers) => {
    openAiCalls += 1;
    expect(url.href).toBe("http://127.0.0.1:3425/v1/audio/transcriptions");
    expect(form.get("model")).toBe("stt");
    expect(headers).toEqual({ authorization: "Bearer magpie-personal-agent" });
    return Response.json({ text: " synthetic " });
  });
  await expect(openAi(input, AbortSignal.abort())).rejects.toMatchObject({ name: "AbortError" });
  expect(openAiCalls).toBe(0);
  await expect(openAi(input)).resolves.toBe("synthetic");
  expect(openAiCalls).toBe(1);
});

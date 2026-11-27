import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/compat";
import { expect, it } from "vitest";
import { MOBILE_CSRF_HEADER } from "../../src/contracts/mobileHttp.js";
import { createPersonalAgentHost } from "../../src/entries/personalAgentHost.js";

const TEST_PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR2YAAAAASUVORK5CYII=";

it("lets Pi combine frames and transcripts from shared PC and mobile videos", async () => {
  const root = mkdtempSync(join(tmpdir(), "pi-video-"));
  try {
    const shared = join(root, "shared");
    const dataRoot = join(root, "data");
    mkdirSync(shared);
    const videoPath = join(shared, "合成演示.mp4");
    const ffmpegPath = process.env.PI_TEST_FFMPEG_PATH;
    if (ffmpegPath === undefined) {
      writeFileSync(videoPath, "SYNTHETIC-VIDEO-BYTES");
    } else {
      execFileSync(ffmpegPath, [
        "-v", "error", "-f", "lavfi", "-i", "color=red:s=96x48:d=1:r=10",
        "-f", "lavfi", "-i", "color=blue:s=96x48:d=1:r=10",
        "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=16000:duration=1",
        "-f", "lavfi", "-i", "sine=frequency=880:sample_rate=16000:duration=1",
        "-filter_complex", "[0:v][1:v]concat=n=2:v=1:a=0[v];[2:a][3:a]concat=n=2:v=0:a=1[a]",
        "-map", "[v]", "-map", "[a]", "-c:v", "mpeg4", "-c:a", "aac", "-f", "mp4", videoPath,
      ], { env: {}, windowsHide: true, timeout: 10_000 });
    }
    const video = readFileSync(videoPath);
    const origin = "https://workbench.example.test:8443";
    const endpoint = "http://127.0.0.1:8080/inference";
    const peer = { node_id: "SYNTHETIC-VIDEO-PHONE", user_id: "42" };
    async function model(name: string) {
      const authPath = join(root, `${name}-auth.json`);
      const runtime = await ModelRuntime.create({ authPath, modelsPath: null, refreshOnCreate: false });
      const provider = fauxProvider({ api: `faux-${name}`, provider: name,
        models: [{ id: "model", input: ["text", "image"] }] });
      runtime.registerNativeProvider(provider.provider);
      return {
        runtime, provider,
        profile: { profile_id: name, provider: name, model: "model", cwd: join(root, `${name}-cwd`),
          agent_dir: join(root, `${name}-agent`), models_path: null, auth_path: authPath },
      };
    }
    const local = await model("video-private");
    const cloud = await model("video-public");
    const decoded: string[] = [];
    const selectedTimes: number[] = [];
    const audioStarts: number[] = [];
    const audioSamples: Buffer[] = [];
    local.provider.setResponses([
      fauxAssistantMessage([
        fauxToolCall("read_private_attachment", { index: 1, video_time_ms: 300 }, { id: "phone-frame" }),
        fauxToolCall("read_private_attachment", {
          index: 1, video_part: "audio", audio_start_ms: 200, audio_duration_ms: 400,
        }, { id: "phone-transcript" }),
        fauxToolCall("read_local_pc_media", {
          path: videoPath, video_time_ms: 1_300, attach_frame: true,
        }, { id: "pc-frame" }),
        fauxToolCall("read_local_pc_media", {
          path: videoPath, video_part: "audio", audio_start_ms: 1_200, audio_duration_ms: 400,
        }, { id: "pc-transcript" }),
      ], { stopReason: "toolUse" }),
      (context) => {
        for (const [id, time] of [["phone-frame", 300], ["pc-frame", 1_300]] as const) {
          const result = context.messages.find((msg) => msg.role === "toolResult" && msg.toolCallId === id);
          if (result?.role !== "toolResult") throw new Error("missing frame result");
          const text = result.content.find((part) => part.type === "text");
          const image = result.content.find((part) => part.type === "image");
          expect(JSON.parse(text?.text ?? "null")).toMatchObject({
            time_ms: time, status: id === "pc-frame" ? "attached" : "ok",
          });
          if (image?.type !== "image") throw new Error("missing decoded image");
          expect(image.mimeType).toBe("image/png");
          const data = image.data;
          expect(Buffer.from(data, "base64").subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
          decoded.push(data);
        }
        for (const [id, startMs, clip] of [["phone-transcript", 200, 1], ["pc-transcript", 1_200, 2]] as const) {
          const result = context.messages.find((msg) => msg.role === "toolResult" && msg.toolCallId === id);
          if (result?.role !== "toolResult") throw new Error("missing transcript");
          const text = result.content.find((part) => part.type === "text");
          expect(JSON.parse(text?.text ?? "null")).toMatchObject({
            status: "ok", mode: "video_transcript", start_ms: startMs, duration_ms: 400,
            content: `SYNTHETIC-VIDEO-TRANSCRIPT-${clip}`,
          });
        }
        return fauxAssistantMessage("已比较画面和讲话，并附上电脑视频的画面。");
      },
    ]);
    const host = await createPersonalAgentHost({
      data_root: dataRoot,
      mobile: { origin, rp_id: "workbench.example.test", bind_host: "100.72.3.10", port: 8443,
        cert_path: join(root, "unused.pem"), key_path: join(root, "unused-key.pem") },
      tailscale: { executable: join(root, "unused.exe"), peer },
      pi: { private: local.profile, public: { ...cloud.profile, session_dir: join(root, "sessions") } },
      private_video: { ffmpeg_path: ffmpegPath ?? join(root, "unused-ffmpeg") },
      private_audio: { endpoint },
    }, {
      runtimes: { private: local.runtime, public: cloud.runtime },
      async localWhisperTransport(url, form) {
        expect(url.href).toBe(endpoint);
        expect(form.get("offset_t")).toBe("0");
        expect(form.get("duration")).toBe("400");
        const clip = form.get("file");
        if (!(clip instanceof File)) throw new Error("missing WAV audio clip");
        expect(clip.name).toBe("audio.wav");
        const bytes = Buffer.from(await clip.arrayBuffer());
        expect(bytes.equals(video)).toBe(false);
        if (ffmpegPath !== undefined) {
          expect(bytes.toString("ascii", 0, 4)).toBe("RIFF");
          expect(bytes.readUInt16LE(22)).toBe(1);
          expect(bytes.readUInt32LE(24)).toBe(16_000);
          expect(bytes.readUInt16LE(34)).toBe(16);
          expect(bytes.readUInt32LE(40)).toBe(12_800);
          expect(bytes.length).toBe(12_844);
        }
        audioSamples.push(bytes);
        return Response.json({ text: `SYNTHETIC-VIDEO-TRANSCRIPT-${audioSamples.length}` });
      },
      ...(ffmpegPath === undefined ? {
        async readPrivateVideoFrame(input) {
          expect(input.container).toBe("mov");
          expect(Buffer.from(input.read(0, input.byte_length))).toEqual(video);
          selectedTimes.push(input.time_ms);
          return { status: "ok" as const, png: Buffer.from(TEST_PNG, "base64") };
        },
        async readPrivateVideoAudio(input) {
          expect(Buffer.from(input.read(0, input.byte_length))).toEqual(video);
          if (input.start_ms >= 2_000) return { status: "no_audio_in_window" as const };
          audioStarts.push(input.start_ms);
          return { status: "ok" as const, wav: new Uint8Array([1, 2, 3]) };
        },
      } : {}),
    });
    try {
      const request = (path: string, init?: RequestInit) => host.handle(new Request(origin + path, init), peer);
      const login = await request("/mobile/tailscale/session", { method: "POST", headers: { origin } });
      const cookie = login.headers.get("set-cookie")!.split(";", 1)[0]!;
      const page = await (await request("/mobile", { headers: { cookie } })).text();
      const csrf = page.match(/name="pi-csrf" content="([^"]+)"/u)?.[1];
      if (csrf === undefined) throw new Error("missing CSRF");
      const headers = { cookie, origin, [MOBILE_CSRF_HEADER]: csrf };
      const jsonHeaders = { ...headers, "content-type": "application/json" };
      const requestId = "request_video_comparison";
      const base = `/mobile/agent/${requestId}`;
      const uploadId = randomUUID();
      const upload = `${base}/uploads/${uploadId}`;
      expect((await request(upload, {
        method: "POST", headers: jsonHeaders,
        body: JSON.stringify({
          name: "手机合成视频.mp4", mime_type: "video/mp4", byte_length: video.byteLength,
          chunks: [createHash("sha256").update(video).digest("hex")],
        }),
      })).status).toBe(200);
      expect((await request(`${upload}?offset=0`, {
        method: "PUT", headers: { ...headers, "content-type": "application/octet-stream" }, body: Uint8Array.from(video),
      })).status).toBe(200);
      const submitted = await request("/mobile/agent", {
        method: "POST", headers: jsonHeaders,
        body: JSON.stringify({ request_id: requestId, input: "对照手机视频和电脑合成演示的画面和讲话，附上电脑里 1.3 秒的画面。",
          upload_ids: [uploadId] }),
      });
      expect(submitted.status).toBe(200);
      const events = await (await request(`${base}/events`, { headers: { cookie } })).text();
      expect(events).toContain("已比较画面和讲话，并附上电脑视频的画面。");
      expect(events).not.toContain("SYNTHETIC-VIDEO-TRANSCRIPT");
      expect(audioSamples).toHaveLength(2);
      if (ffmpegPath === undefined) expect(audioStarts).toEqual([200, 1200]);
      else {
        const crossings = (wav: Buffer) => {
          let count = 0;
          for (let i = 46; i < wav.length; i += 2) {
            if ((wav.readInt16LE(i - 2) < 0) !== (wav.readInt16LE(i) < 0)) count++;
          }
          return count;
        };
        expect(crossings(audioSamples[1]!)).toBeGreaterThan(crossings(audioSamples[0]!) * 1.7);
      }
      expect(decoded).toHaveLength(2);
      for (const data of decoded) expect(events).not.toContain(data);
      if (ffmpegPath !== undefined) expect(decoded[0]).not.toBe(decoded[1]);
      const checkOutput = async (path: string, data: string | undefined) => {
        const response = await request(path, { headers: { cookie } });
        expect(response.headers.get("content-type")).toBe("image/png");
        expect(Buffer.from(await response.arrayBuffer()).toString("base64")).toBe(data);
        const preview = await (await request(`${path}/preview`, { headers: { cookie } })).text();
        expect(preview).toContain(`src="${path}"`);
        expect(preview).toContain(`href="${path}" download`);
        expect((await request(path)).status).toBe(401);
      };
      await checkOutput(`${base}/output/1`, decoded[1]);
      expect((await request(`${base}/output/2`, { headers: { cookie } })).status).toBe(409);
      const requestPage = await (await request(`${base}/page`, { headers: { cookie } })).text();
      expect(requestPage).toContain("<video controls");
      expect(requestPage).toContain("合成演示.mp4 · 1.3 秒.png");

      const followUpId = "request_video_follow_up";
      local.provider.setResponses([
        fauxAssistantMessage([
          fauxToolCall("use_previous_attachment", {
            turn: 1, source: "file", index: 1, operation: "read", video_time_ms: 300, attach_frame: true,
          }, { id: "saved-phone-frame" }),
          fauxToolCall("use_previous_attachment", {
            turn: 1, source: "file", index: 1, operation: "read", video_part: "audio",
            audio_start_ms: 10_000, audio_duration_ms: 400,
          }, { id: "outside-audio-window" }),
        ], { stopReason: "toolUse" }),
        (context) => {
          const result = context.messages.find((msg) => msg.role === "toolResult" && msg.toolCallId === "outside-audio-window");
          if (result?.role !== "toolResult") throw new Error("missing empty-window result");
          const text = result.content.find((part) => part.type === "text");
          expect(JSON.parse(text?.text ?? "null")).toMatchObject({ status: "no_audio_in_window", start_ms: 10_000 });
          return fauxAssistantMessage("已附上前一轮手机视频的画面。");
        },
      ]);
      expect((await request("/mobile/agent", {
        method: "POST", headers: jsonHeaders,
        body: JSON.stringify({ request_id: followUpId, parent_request_id: requestId,
          input: "也附上手机视频 0.3 秒的画面，核对 10 秒后有没有讲话。" }),
      })).status).toBe(200);
      const continued = `/mobile/agent/${followUpId}`;
      const followUpEvents = await (await request(`${continued}/events`, { headers: { cookie } })).text();
      expect(followUpEvents).toContain("已附上前一轮手机视频的画面。");
      expect(followUpEvents).not.toContain(decoded[0]!);
      await checkOutput(`${continued}/output/1`, decoded[0]);
      expect(audioSamples).toHaveLength(2);
      if (ffmpegPath === undefined) expect(selectedTimes).toEqual([300, 1_300, 300]);
      expect(readdirSync(dataRoot).filter((name) => name.startsWith("video-frame-"))).toEqual([]);
      expect(cloud.provider.state.callCount).toBe(0);
    } finally {
      await host.close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

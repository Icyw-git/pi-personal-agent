import { expect, it } from "vitest";
import {
  inspectPersonalAgentVoice,
  personalAgentVoicePreflightLines,
} from "../../src/application/personalAgentVoicePreflight.js";

it("reports the dedicated phone transcription and loopback speech routes without probing them", () => {
  const config = {
    private_audio: { endpoint: "http://127.0.0.1:8080/inference" },
    private_voice_transcription: {
      endpoint: "http://127.0.0.1:3425/v1/audio/transcriptions",
      model: "audio/transcribe",
      language: "zh",
      app_id: "magpie-personal-agent",
    },
    private_speech: {
      endpoint: "http://127.0.0.1:3425/v1/audio/speech",
      model: "audio/speech",
      voice: "assistant",
      app_id: "magpie-personal-agent",
    },
  } as const;

  expect(inspectPersonalAgentVoice(config)).toEqual({
    live_probe: false,
    voice_input: {
      route: "independent",
      endpoint_path: "/v1/audio/transcriptions",
      model: "audio/transcribe",
      language: "zh",
      app_id: "magpie-personal-agent",
    },
    speech: {
      route: "loopback",
      endpoint_path: "/v1/audio/speech",
      model: "audio/speech",
      voice: "assistant",
      app_id: "magpie-personal-agent",
    },
  });
  expect(personalAgentVoicePreflightLines(config)).toEqual([
    "语音输入：独立回环线路 · 模型 audio/transcribe · 语言 zh · 归属 magpie-personal-agent；未联网探测。",
    "语音答复：独立回环线路 · 模型 audio/speech · 音色 assistant · 归属 magpie-personal-agent；未联网探测。",
  ]);
});

it("shows legacy phone transcription fallback and Windows speech independently", () => {
  const config = {
    private_audio: { endpoint: "http://127.0.0.1:8080/inference" },
    private_speech: { engine: "windows", language: "zh-CN" },
  } as const;

  expect(inspectPersonalAgentVoice(config)).toEqual({
    live_probe: false,
    voice_input: { route: "private_audio", endpoint_path: "/inference" },
    speech: { route: "windows", language: "zh-CN" },
  });
  expect(personalAgentVoicePreflightLines(config)).toEqual([
    "语音输入：沿用 private_audio 固定回环端点；未联网探测。",
    "语音答复：Windows 本机音色 · zh-CN；未探测音色可用性。",
  ]);
});

it("keeps text available when neither voice route is configured", () => {
  expect(personalAgentVoicePreflightLines({})).toEqual([
    "语音输入：未配置；文字输入仍可用。",
    "语音答复：未配置；文字答复仍可用。",
  ]);
});

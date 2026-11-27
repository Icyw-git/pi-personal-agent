import type {
  PrivateSpeechConfig,
  PrivateVoiceTranscriptionConfig,
} from "../contracts/privateAudio.js";

export interface PersonalAgentVoiceConfiguration {
  readonly private_audio?: { readonly endpoint: string } | undefined;
  readonly private_voice_transcription?: PrivateVoiceTranscriptionConfig | undefined;
  readonly private_speech?: PrivateSpeechConfig | undefined;
}

export type PersonalAgentVoiceInputPreflight =
  | {
      readonly route: "independent";
      readonly endpoint_path: "/v1/audio/transcriptions";
      readonly model: string;
      readonly language?: string;
      readonly app_id?: string;
    }
  | {
      readonly route: "private_audio";
      readonly endpoint_path: "/inference";
    }
  | { readonly route: "none" };

export type PersonalAgentSpeechPreflight =
  | {
      readonly route: "loopback";
      readonly endpoint_path: "/v1/audio/speech";
      readonly model: string;
      readonly voice: string;
      readonly app_id?: string;
    }
  | {
      readonly route: "windows";
      readonly language: string;
    }
  | { readonly route: "none" };

export interface PersonalAgentVoicePreflight {
  readonly live_probe: false;
  readonly voice_input: PersonalAgentVoiceInputPreflight;
  readonly speech: PersonalAgentSpeechPreflight;
}

export function inspectPersonalAgentVoice(
  config: PersonalAgentVoiceConfiguration,
): PersonalAgentVoicePreflight {
  const transcription = config.private_voice_transcription;
  const voiceInput: PersonalAgentVoiceInputPreflight = transcription === undefined
    ? config.private_audio === undefined
      ? { route: "none" }
      : { route: "private_audio", endpoint_path: "/inference" }
    : {
        route: "independent",
        endpoint_path: "/v1/audio/transcriptions",
        model: transcription.model,
        ...(transcription.language === undefined ? {} : { language: transcription.language }),
        ...(transcription.app_id === undefined ? {} : { app_id: transcription.app_id }),
      };
  const speech = config.private_speech;
  return {
    live_probe: false,
    voice_input: voiceInput,
    speech: speech === undefined
      ? { route: "none" }
      : "engine" in speech
        ? { route: "windows", language: speech.language }
        : {
            route: "loopback",
            endpoint_path: "/v1/audio/speech",
            model: speech.model,
            voice: speech.voice,
            ...(speech.app_id === undefined ? {} : { app_id: speech.app_id }),
          },
  };
}

export function personalAgentVoicePreflightLines(
  config: PersonalAgentVoiceConfiguration,
): readonly string[] {
  const voice = inspectPersonalAgentVoice(config);
  const input = voice.voice_input;
  const speech = voice.speech;
  return [
    input.route === "none"
      ? "语音输入：未配置；文字输入仍可用。"
      : input.route === "private_audio"
        ? "语音输入：沿用 private_audio 固定回环端点；未联网探测。"
        : `语音输入：独立回环线路 · 模型 ${input.model}` +
          `${input.language === undefined ? "" : ` · 语言 ${input.language}`}` +
          `${input.app_id === undefined ? "" : ` · 归属 ${input.app_id}`}；未联网探测。`,
    speech.route === "none"
      ? "语音答复：未配置；文字答复仍可用。"
      : speech.route === "windows"
        ? `语音答复：Windows 本机音色 · ${speech.language}；未探测音色可用性。`
        : `语音答复：独立回环线路 · 模型 ${speech.model} · 音色 ${speech.voice}` +
          `${speech.app_id === undefined ? "" : ` · 归属 ${speech.app_id}`}；未联网探测。`,
  ];
}

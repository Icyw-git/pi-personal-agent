import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
import { clampThinkingLevel, getSupportedThinkingLevels } from "@earendil-works/pi-ai/models";
import type { Model } from "@earendil-works/pi-ai/compat";
import { AppError } from "../../contracts/errors.js";
import type {
  MobileAgentModelOption,
  MobileAgentThinkingLevel,
} from "../../contracts/mobile.js";

/** 宿主显式登记的模型；实际模型对象只留在 Pi adapter。 */
export interface PiModelOption {
  readonly id: string;
  readonly label: string;
  readonly model: Model<never>;
  readonly default_thinking_level: MobileAgentThinkingLevel;
}

export type PiPrivateModelOption = PiModelOption;

export function createModelDefinitionRuntime(modelsPath: string | null): Promise<ModelRuntime> {
  return ModelRuntime.create({ modelsPath, credentials: new InMemoryCredentialStore(), refreshOnCreate: false });
}

export function defaultModelThinkingLevel(runtime: ModelRuntime, provider: string, modelId: string): MobileAgentThinkingLevel {
  if (runtime.getError() !== undefined) throw new AppError("invalid_request", "Pi 无法读取所选模型目录。");
  const model = runtime.getModel(provider, modelId);
  if (model === undefined) throw new AppError("invalid_request", `Pi 无法解析模型选项：${modelId}`);
  return clampThinkingLevel(model, "low") as MobileAgentThinkingLevel;
}

export function mobileModelOptions(
  options: readonly PiModelOption[],
): readonly MobileAgentModelOption[] {
  return options.map((option) => ({
    id: option.id,
    label: option.label,
    available_thinking_levels: getSupportedThinkingLevels(
      option.model,
    ) as MobileAgentThinkingLevel[],
    default_thinking_level: option.default_thinking_level,
  }));
}

export function supportedThinkingLevels(
  option: PiModelOption,
): readonly MobileAgentThinkingLevel[] {
  return getSupportedThinkingLevels(option.model) as MobileAgentThinkingLevel[];
}

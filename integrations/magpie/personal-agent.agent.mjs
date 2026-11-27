const CONFIG_DIRECTORY = "~/.config/pi-personal-agent/magpie/public";
const PROVIDER = "magpie-personal-agent";
const PI_THINKING_LEVELS = [
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
];

export const agent = {
  id: "personal-agent",
  name: "Personal Agent",
  dir: CONFIG_DIRECTORY,
  config: `${CONFIG_DIRECTORY}/models.json`,
  startup: {
    config: `${CONFIG_DIRECTORY}/settings.json`,
    model: "defaultModel",
    keys: { defaultProvider: PROVIDER },
  },
  ua: ["personal-agent"],
  notice: "Restart Personal Agent to use the new public model.",
  library: {
    mcp: `${CONFIG_DIRECTORY}/mcp.json`,
    mcpFormat: "claude",
    skills: `${CONFIG_DIRECTORY}/skills`,
  },
};

export function connect({ gateway, model }) {
  if (!/^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::[0-9]+)?\/v1\/?$/.test(gateway.v1)) {
    throw new Error("Personal Agent uses the local Magpie gateway.");
  }
  const efforts = new Set(
    PI_THINKING_LEVELS.filter((level) => model.efforts?.includes(level)),
  );
  return {
    [`providers.${PROVIDER}`]: {
      baseUrl: gateway.v1.replace(/\/$/, ""),
      api: "openai-completions",
      apiKey: PROVIDER,
      models: [{
        id: model.id,
        ...(model.name ? { name: model.name } : {}),
        input: model.images ? ["text", "image"] : ["text"],
        reasoning: [...efforts].some((effort) => effort !== "off"),
        ...(efforts.size === 0
          ? {}
          : {
              thinkingLevelMap: Object.fromEntries(
                PI_THINKING_LEVELS.map((level) => [level, efforts.has(level) ? level : null]),
              ),
            }),
        ...(model.context > 0 ? { contextWindow: model.context } : {}),
        ...(model.output > 0 ? { maxTokens: model.output } : {}),
      }],
    },
  };
}

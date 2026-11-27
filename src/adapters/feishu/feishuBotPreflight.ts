import { z } from "zod";

const tokenEndpoint = "https://accounts.feishu.cn/oauth/v3/token";
const botEndpoint = "https://open.feishu.cn/open-apis/bot/v3/info";
const sendScope = "im:message:send_as_bot";
const responseByteLimit = 64 * 1024;

export const feishuAppIdSchema = z.string().regex(/^cli_[A-Za-z0-9]{1,64}$/u);
const tokenSchema = z.object({
  code: z.literal(0),
  access_token: z.string().min(1).max(16_384).regex(/^[A-Za-z0-9._~+/=-]+$/u),
  token_type: z.string().regex(/^bearer$/iu),
  scope: z.string(),
});
const botSchema = z.object({
  code: z.literal(0),
  bot: z.object({
    app_name: z.string().trim().min(1).max(256).regex(/^[^\u0000-\u001F\u007F]+$/u),
    activate_status: z.number().int(),
    open_id: z.string().regex(/^ou_[A-Za-z0-9]{1,128}$/u),
  }),
});

export class FeishuBotPreflightError extends Error {
  constructor(
    readonly step: "input" | "token" | "bot",
    readonly remoteCode?: number,
  ) {
    super("Feishu test bot preflight failed");
  }
}

async function readJson(response: Response): Promise<unknown> {
  if (response.body === null) return undefined;
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let size = 0;
  let text = "";
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) return JSON.parse(text + decoder.decode()) as unknown;
      size += part.value.byteLength;
      if (size > responseByteLimit) throw new Error("Feishu response too large");
      text += decoder.decode(part.value, { stream: true });
    }
  } catch (error) {
    void reader.cancel().catch(() => undefined);
    throw error;
  } finally {
    reader.releaseLock();
  }
}

async function requestJson(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit,
  step: "token" | "bot",
): Promise<unknown> {
  let response: Response;
  let body: unknown;
  try {
    response = await fetchImpl(url, {
      ...init, redirect: "error", signal: AbortSignal.timeout(8_000),
    });
    body = await readJson(response);
  } catch {
    throw new FeishuBotPreflightError(step);
  }
  const code = z.object({ code: z.number().int() }).safeParse(body);
  if (!response.ok || (code.success && code.data.code !== 0)) {
    throw new FeishuBotPreflightError(step, code.success ? code.data.code : undefined);
  }
  return body;
}

/** Validate one test application's scope and read its bot profile. No messaging API is called. */
export async function checkFeishuTestBot(
  appId: string,
  appSecret: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ appName: string; enabled: boolean }> {
  if (!feishuAppIdSchema.safeParse(appId).success || appSecret.trim().length === 0) {
    throw new FeishuBotPreflightError("input");
  }
  const tokenResult = await requestJson(fetchImpl, tokenEndpoint, {
    method: "POST",
    body: new URLSearchParams({
      grant_type: "client_credentials", client_id: appId, client_secret: appSecret,
      scope: sendScope,
    }),
  }, "token");
  const token = tokenSchema.safeParse(tokenResult);
  if (!token.success || token.data.scope.trim() !== sendScope) throw new FeishuBotPreflightError("token");

  const botResult = await requestJson(fetchImpl, botEndpoint, {
    method: "GET",
    headers: { Authorization: `Bearer ${token.data.access_token}` },
  }, "bot");
  const bot = botSchema.safeParse(botResult);
  if (!bot.success) throw new FeishuBotPreflightError("bot");
  return { appName: bot.data.bot.app_name, enabled: bot.data.bot.activate_status === 2 };
}

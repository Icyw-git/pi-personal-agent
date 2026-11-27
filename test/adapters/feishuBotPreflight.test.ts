import { describe, expect, it, vi } from "vitest";
import { checkFeishuTestBot } from "../../src/adapters/feishu/feishuBotPreflight.js";

const appId = "cli_0123synthetic";
const secret = "SYNTHETIC-APP-SECRET";
const scope = "im:message:send_as_bot";
const token = "synthetic.Access_Token";
const grant = { code: 0, access_token: token, token_type: "Bearer", scope, expires_in: 7200 };

describe("GATE-02 Feishu bot preflight", () => {
  it("requests only the sending scope and only reads the bot profile", async () => {
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(grant))
      .mockResolvedValueOnce(Response.json({
        code: 0, bot: { app_name: "合成测试", activate_status: 2, open_id: "ou_syntheticbot1" },
      }));
    await expect(checkFeishuTestBot(appId, secret, fetchImpl)).resolves.toEqual({
      appName: "合成测试", enabled: true,
    });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    const [authUrl, auth] = fetchImpl.mock.calls[0]!;
    const [botUrl, bot] = fetchImpl.mock.calls[1]!;
    expect(authUrl).toBe("https://accounts.feishu.cn/oauth/v3/token");
    expect(auth).toMatchObject({
      method: "POST", redirect: "error", signal: expect.any(AbortSignal),
    });
    expect(Object.fromEntries(auth?.body as URLSearchParams)).toEqual({
      grant_type: "client_credentials", client_id: appId, client_secret: secret, scope,
    });
    expect(botUrl).toBe("https://open.feishu.cn/open-apis/bot/v3/info");
    expect(bot).toMatchObject({ method: "GET", redirect: "error", headers: { Authorization: `Bearer ${token}` } });
    expect(bot?.body).toBeUndefined();
  });

  it.each(["", "contact:user.id:readonly", `${scope} im:message`])(
    "stops before the bot request when scope is missing or different (%s)",
    async (returnedScope) => {
      const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ ...grant, scope: returnedScope }));
      await expect(checkFeishuTestBot(appId, secret, fetchImpl)).rejects.toMatchObject({ step: "token" });
      expect(fetchImpl).toHaveBeenCalledOnce();
    },
  );

  it("retains only a safe error code from a rejected token response", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
      code: 20068, error_description: secret,
    }, { status: 400 }));
    const rejected = await checkFeishuTestBot(appId, secret, fetchImpl).catch((error: unknown) => error);
    expect(rejected).toMatchObject({ step: "token", remoteCode: 20068 });
    expect(String(rejected)).not.toContain(secret);
    expect(fetchImpl).toHaveBeenCalledOnce();
  });

  it("does not treat a disabled bot as ready", async () => {
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(grant))
      .mockResolvedValueOnce(Response.json({
        code: 0, bot: { app_name: "合成测试", activate_status: 1, open_id: "ou_syntheticbot1" },
      }));
    await expect(checkFeishuTestBot(appId, secret, fetchImpl)).resolves.toEqual({
      appName: "合成测试", enabled: false,
    });
  });
});

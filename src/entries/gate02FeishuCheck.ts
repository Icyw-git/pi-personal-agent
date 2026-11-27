import { checkFeishuTestBot, feishuAppIdSchema, FeishuBotPreflightError } from "../adapters/feishu/feishuBotPreflight.js";
import { readPasswordHidden } from "./ttyPassword.js";

async function main(): Promise<void> {
  const [mode, appId, ...extra] = process.argv.slice(2);
  if (mode === "--help" && appId === undefined) {
    console.log("node gate02FeishuCheck.js --check <测试应用的 App ID>");
    return;
  }
  if (mode !== "--check" || !feishuAppIdSchema.safeParse(appId).success || extra.length !== 0 || appId === undefined) {
    throw new FeishuBotPreflightError("input");
  }
  let secret = await readPasswordHidden("飞书测试应用 App Secret（隐藏输入，按回车执行只读核验） ");
  try {
    const result = await checkFeishuTestBot(appId, secret);
    console.log(JSON.stringify({ status: result.enabled ? "ready" : "bot_not_enabled", appName: result.appName }));
    if (!result.enabled) process.exitCode = 1;
  } finally {
    secret = "";
  }
}

if (import.meta.main) void main().catch((error: unknown) => {
  if (error instanceof FeishuBotPreflightError) {
    console.log(JSON.stringify({ status: "failed", step: error.step, remoteCode: error.remoteCode }));
  } else {
    console.log(JSON.stringify({ status: "cancelled_or_unavailable" }));
  }
  process.exitCode = 1;
});

/**
 * Windows 凭据管理器适配器惰性探针。
 *
 * 只写入一个随机合成目标 `credential:probe-<uuid>`，读取并删除后再次确认
 * 不存在；不包含任何真实账户或令牌。用于验证 @napi-rs/keyring 的
 * AsyncEntry.withTarget + delete 组合在当前机器可用。
 *
 * 使用：npm run r8:keyring:probe
 */

import { randomUUID } from "node:crypto";
import { safeErrorView, toAppError } from "../contracts/errors.js";
import { WindowsCredentialManagerSecretStore } from "../infrastructure/credentials/windowsCredentialManagerSecretStore.js";

async function main(): Promise<void> {
  const store = new WindowsCredentialManagerSecretStore();
  const target = `credential:probe-${randomUUID()}`;
  const secret = `synthetic-${randomUUID()}`;
  let cleanupOk = false;

  try {
    await store.set(target, secret);
    const readBack = await store.get(target);
    if (readBack !== secret) {
      throw new Error("read-back mismatch");
    }
    const deleted = await store.delete(target);
    cleanupOk = deleted;
    const afterDelete = await store.get(target);
    process.stdout.write(
      `${JSON.stringify({
        ok: afterDelete === null && deleted,
        set: true,
        read_back_match: true,
        deleted,
        absent_after_delete: afterDelete === null,
      })}\n`,
    );
  } finally {
    if (!cleanupOk) {
      try {
        await store.delete(target);
      } catch {
        // 探针失败时仍尝试删除；不输出目标名称或秘密。
      }
    }
  }
}

main().catch((error: unknown) => {
  process.stderr.write(
    `${JSON.stringify({ ok: false, error: safeErrorView(toAppError(error)) })}\n`,
  );
  process.exitCode = 1;
});

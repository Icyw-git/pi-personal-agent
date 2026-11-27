/**
 * Windows 凭据管理器 SecretStore 适配器。
 *
 * 使用 @napi-rs/keyring 的 AsyncEntry：同步 Entry 在生产验证中出现过删除后
 * 仍可读取的情况，因此这里只使用异步 API，并在删除后由上层读回确认。
 *
 * 同库的 `AsyncEntry.withTarget` 在 Windows 上新实例读取返回空串，不能用于
 * 跨调用读取；这里使用 (service, target) 构造器，已实测新实例可正确读回。
 *
 * username 是凭据引用的稳定名称（`credential:<id>`），不含账户、地址或秘密。
 * 原生模块只在组合根加载，普通单元测试使用 fake SecretStore。
 */

import { AsyncEntry } from "@napi-rs/keyring";
import { AppError, toAppError } from "../../contracts/errors.js";
import type { SecretStore } from "../../ports/secretStore.js";

const SERVICE_NAME = "pi-personal-agent";

export class WindowsCredentialManagerSecretStore implements SecretStore {
  async set(target: string, secret: string): Promise<void> {
    try {
      await entry(target).setPassword(secret);
    } catch (error) {
      throw toAppError(error);
    }
  }

  async get(target: string): Promise<string | null> {
    try {
      return await entry(target).getPassword();
    } catch (error) {
      throw toAppError(error);
    }
  }

  async delete(target: string): Promise<boolean> {
    try {
      return await entry(target).deleteCredential();
    } catch (error) {
      throw toAppError(error);
    }
  }
}

function entry(target: string): AsyncEntry {
  assertTarget(target);
  return new AsyncEntry(SERVICE_NAME, target);
}

function assertTarget(target: string): void {
  if (!/^credential:[A-Za-z0-9_-]{1,128}$/u.test(target)) {
    throw new AppError("invalid_request", "凭据目标名称无效");
  }
}

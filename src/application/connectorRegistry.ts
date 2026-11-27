/**
 * 宿主受控连接器注册表。
 *
 * manifest 必须在组合根静态登记，并经严格 schema 校验；未知连接器、未声明
 * 能力或越界主机在执行前即被拒绝。连接器本身没有注册或扩权入口。
 */

import type {
  ConnectorCapability,
  ConnectorManifest,
} from "../contracts/connector.js";
import { AppError } from "../contracts/errors.js";
import { connectorManifestSchema, parseInput } from "../contracts/schemas.js";

export class ConnectorRegistry {
  private readonly manifests = new Map<string, ConnectorManifest>();

  constructor(manifests: readonly unknown[]) {
    for (const candidate of manifests) {
      const manifest = parseInput(connectorManifestSchema, candidate);
      if (this.manifests.has(manifest.connector_id)) {
        throw new AppError("precondition_failed", "连接器标识重复");
      }
      // 注册后能力与出口上限不可由 require/list 的调用方原地扩大。
      Object.freeze(manifest.capabilities);
      Object.freeze(manifest.allowed_hosts);
      this.manifests.set(manifest.connector_id, Object.freeze(manifest));
    }
  }

  require(connectorId: string): ConnectorManifest {
    const manifest = this.manifests.get(connectorId);
    if (manifest === undefined) {
      throw new AppError("connector_unavailable", "连接器未注册");
    }
    return manifest;
  }

  /** 只读查找；未注册返回 undefined，供就绪核对类投影区分“缺失”与抛错。 */
  find(connectorId: string): ConnectorManifest | undefined {
    return this.manifests.get(connectorId);
  }

  list(): readonly ConnectorManifest[] {
    return [...this.manifests.values()];
  }

  /** 能力必须与 service 匹配且已声明；未声明时在任何网络调用前失败。 */
  assertCapability(
    connectorId: string,
    capability: ConnectorCapability,
  ): ConnectorManifest {
    const manifest = this.require(connectorId);
    if (!manifest.capabilities.includes(capability)) {
      throw new AppError("forbidden", "连接器未声明该能力");
    }
    return manifest;
  }

  /** 出口主机必须与 manifest 完全一致，不支持通配符或运行时新增。 */
  assertHost(connectorId: string, host: string): ConnectorManifest {
    const manifest = this.require(connectorId);
    if (!manifest.allowed_hosts.includes(host)) {
      throw new AppError("forbidden", "目标主机不在连接器允许范围");
    }
    return manifest;
  }
}

/**
 * 显式平台包目录与类型化构造接缝。
 *
 * 目录不加载模块或运行工厂；业务授权继续由既有服务负责。
 * 同一包对象才可 bind，避免仅凭相同 id 把另一个实现替换进组合根。
 */
import { AppError } from "../contracts/errors.js";
import {
  platformPackDescriptorSchema,
  type PlatformPackDescriptor,
} from "../contracts/platform.js";
import { parseInput } from "../contracts/schemas.js";
import type {
  PlatformAdapters,
  PlatformPack,
  PlatformPackRegistration,
} from "../ports/platformPack.js";
import { ConnectorRegistry } from "./connectorRegistry.js";

function snapshotDescriptor(candidate: unknown): PlatformPackDescriptor {
  const parsed = parseInput(platformPackDescriptorSchema, candidate);
  const connectors = new ConnectorRegistry(parsed.connectors).list();
  return Object.freeze({ ...parsed, connectors: Object.freeze(connectors) });
}

export function definePlatformPack<Dependencies, Adapters extends PlatformAdapters>(
  descriptor: unknown,
  createAdapters: (dependencies: Dependencies) => Adapters,
): PlatformPack<Dependencies, Adapters> {
  return Object.freeze({
    descriptor: snapshotDescriptor(descriptor),
    createAdapters,
  });
}

export class PlatformPackRegistry {
  private readonly packs = new Map<string, {
    readonly registration: PlatformPackRegistration;
    readonly descriptor: PlatformPackDescriptor;
  }>();
  readonly connectors: ConnectorRegistry;

  constructor(packs: readonly PlatformPackRegistration[]) {
    const descriptors: PlatformPackDescriptor[] = [];
    for (const pack of packs) {
      const descriptor = snapshotDescriptor(pack.descriptor);
      if (this.packs.has(descriptor.pack_id)) {
        throw new AppError("precondition_failed", "平台包标识重复");
      }
      this.packs.set(descriptor.pack_id, { registration: pack, descriptor });
      descriptors.push(descriptor);
    }
    // 复用原注册表检查跨包 connector_id 冲突，既有服务仍接收相同类型。
    this.connectors = new ConnectorRegistry(descriptors.flatMap((pack) => pack.connectors));
  }

  list(): readonly PlatformPackDescriptor[] {
    return Object.freeze([...this.packs.values()].map((pack) => pack.descriptor));
  }

  require(packId: string): PlatformPackDescriptor {
    const pack = this.packs.get(packId);
    if (pack === undefined) {
      throw new AppError("connector_unavailable", "平台包未注册");
    }
    return pack.descriptor;
  }

  bind<Dependencies, Adapters extends PlatformAdapters>(
    pack: PlatformPack<Dependencies, Adapters>,
    dependencies: Dependencies,
  ): Adapters {
    const registered = this.packs.get(pack.descriptor.pack_id);
    if (registered?.registration !== pack) {
      throw new AppError("connector_unavailable", "平台包实现未注册");
    }
    const adapters = pack.createAdapters(dependencies);
    const values = Object.values(adapters);
    if (values.length === 0 || values.some((adapter) =>
      !registered.descriptor.connectors.some((manifest) =>
        manifest.connector_id === adapter.connector_id,
      ),
    )) {
      throw new AppError("precondition_failed", "适配器不属于声明的平台包");
    }
    return Object.freeze(adapters);
  }
}

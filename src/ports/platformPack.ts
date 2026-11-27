/**
 * 宿主可信平台包端口。
 *
 * 工厂只构造窄端口适配器，不读取秘密、不连接网络、不启动后台资源。
 * 依赖按调用显式注入；包不能从注册表取得其他账户或业务服务。
 */
import type { PlatformPackDescriptor } from "../contracts/platform.js";

export type PlatformAdapters = Readonly<
  Record<string, { readonly connector_id: string }>
>;

export interface PlatformPackRegistration {
  readonly descriptor: PlatformPackDescriptor;
}

export interface PlatformPack<Dependencies, Adapters extends PlatformAdapters>
  extends PlatformPackRegistration {
  readonly createAdapters: (dependencies: Dependencies) => Adapters;
}

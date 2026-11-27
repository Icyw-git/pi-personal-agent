/**
 * 凭据保险库端口。
 *
 * 连接器只能通过 use() 的短回调取得秘密，不能取得长期可复制的句柄、读取
 * 明文、导出或枚举秘密。写入、删除与元数据枚举由 application 服务在显式
 * actor 检查后执行，不暴露给连接器。
 */

import type { CredentialPurpose } from "../contracts/credential.js";
import type { CredentialId } from "../contracts/ids.js";

export interface CredentialVault {
  /** 读取秘密并交给回调；回调结束即离开本函数作用域。 */
  use<T>(
    credentialId: CredentialId,
    purpose: CredentialPurpose,
    action: (secret: string) => T | Promise<T>,
  ): Promise<T>;
}

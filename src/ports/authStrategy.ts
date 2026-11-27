/**
 * 账户认证策略端口。
 *
 * 策略方法只由认证服务调用；返回的挑战令牌、访问令牌与刷新令牌都属于
 * broker 进程内材料，不进入应用层返回值、日志、活动或数据库。
 */

import type {
  AuthSessionPurpose,
  AuthStrategyDescriptor,
  AuthUserAction,
} from "../contracts/auth.js";

export interface AuthBeginInput {
  readonly account_id: string;
  readonly purpose: AuthSessionPurpose;
}

/** 挑战材料：challenge_token 是秘密，只能留在 broker 内存。 */
export interface AuthChallengeMaterial {
  readonly challenge_token: string;
  readonly user_action: AuthUserAction;
  readonly expires_at: string;
}

/** 短期令牌材料：不得序列化到日志、通知、活动或普通对象。 */
export interface AuthTokenMaterial {
  readonly access_token: string;
  readonly refresh_token?: string | undefined;
  readonly expires_at: string;
  /** 策略观察到的远端主体；由服务计算摘要后与账户绑定比较。 */
  readonly subject: string;
}

/**
 * 能力子集通过可选方法表达：descriptor.capabilities 声明支持的步骤，
 * 服务在调用前同时检查声明与方法存在。
 */
export interface AuthStrategy {
  readonly descriptor: AuthStrategyDescriptor;
  begin?(input: AuthBeginInput, now: string): AuthChallengeMaterial;
  complete?(challengeToken: string, now: string): AuthTokenMaterial;
  refresh?(material: AuthTokenMaterial, now: string): AuthTokenMaterial;
  revoke?(material: AuthTokenMaterial, now: string): void;
  verifySubject?(material: AuthTokenMaterial, now: string): string;
}

/**
 * NEXT-07 切片 2/6：入站失败台账的工作台窄接口。
 *
 * 由宿主装配 `ObservationPollingService` 提供；未装配时不开放失败页与恢复。
 * 投影只读；单条与按来源的有界批量恢复都只清除本地死信标记，下一次轮询按
 * 原事件身份重新处理，不立即受理、不重放正文、不重发、不调用连接器。
 */

import type {
  InboundFailureBulkRecoveryResult,
  InboundFailureProjection,
  InboundFailureRecoveryResult,
} from "../contracts/observation.js";

export interface InboundFailurePort {
  /** 只读投影：整表计数 + 有界列表；只接受本机工作台 actor。 */
  getFailureProjection(actor: unknown, limit?: number): InboundFailureProjection;
  /** 仅允许恢复死信；输入是失败台账的完整事件键。 */
  recoverFailure(actor: unknown, input: unknown): InboundFailureRecoveryResult;
  /** 按来源恢复最旧的至多 `limit` 条死信；只接受来源范围与显式上限。 */
  recoverFailuresBySource(
    actor: unknown,
    input: unknown,
  ): InboundFailureBulkRecoveryResult;
}

/**
 * E1-e-2：已登记入站来源的轮询端口。
 *
 * 宿主为每个 `binding_id` 显式注入一个读取实现；应用层每次只调用一次
 * `poll`，不做重试、超时后不换来源、不扫描目录、不根据响应新增绑定。
 * 响应按未信任数据处理：批次结构、事件白名单与正文大小由应用层复核，
 * 任一条不合格都不会先写出前一条。
 *
 * 本端口不提供写能力；连接器凭据、网络与真实账户由适配器在宿主侧
 * 独立持有，不能通过返回信封自报连接器、账户/租户或授权。
 */

import type { ObservationPollBatch } from "../contracts/observation.js";

export interface ObservationPollRequest {
  readonly binding_id: string;
  /** 上一次成功批次返回的不透明游标；重启/手动恢复后为空，必须从起点重读并由持久回执去重。 */
  readonly cursor?: string | undefined;
  readonly max_items: number;
}

export interface ObservationPoller {
  /**
   * 第二参数只表示宿主已放弃等待（超时或收尾），不是“取消即成功”；
   * 适配器可据此尽快停止底层读取，但不得改变来源、游标或重试策略。
   */
  poll(
    request: ObservationPollRequest,
    signal?: AbortSignal,
  ): Promise<ObservationPollBatch>;
}

export interface ObservationPollerBinding {
  readonly binding_id: string;
  readonly poller: ObservationPoller;
}

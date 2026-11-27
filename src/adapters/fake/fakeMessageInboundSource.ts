/**
 * NEXT-11 切片 4：合成入站消息源（L0）。
 *
 * 只从内存种子与宿主推送生成 `message.received` 观察，交给既有观察轮询与
 * 受理链路写入私密 Inbox；不连接真实消息平台、不登录、不发送、不读取任何
 * 本机文件、账户或凭据。远端结果在这里是可控的测试数据，不是授权来源。
 *
 * 游标是插入序号的十进制字符串：每次 `poll` 返回序号大于游标的最多
 * `max_items` 条，并始终返回一个游标（空页返回当前游标），避免轮询服务把
 * 游标清空后整源重扫；进程重启后由持久回执去重。
 *
 * 同一会话的新消息必须携带递增的会话版本，`message_id` 必须唯一；这两条是
 * 合成来源自身的一致性约束，不代表真实平台一定如此。冲突与重投语义仍由
 * 受理服务按事件键、版本和摘要判断。
 */

import { z } from "zod";
import type { ConnectorManifest } from "../../contracts/connector.js";
import { AppError } from "../../contracts/errors.js";
import type {
  ObservationEnvelope,
  ObservationPollBatch,
  ObservationSourceBinding,
} from "../../contracts/observation.js";
import {
  FAKE_MESSAGE_INBOUND_CONNECTOR_ID,
  FAKE_MESSAGE_RECEIVED_EVENT,
} from "../../contracts/message.js";
import {
  externalIdentifierSchema,
  instantSchema,
  parseInput,
  revisionSchema,
} from "../../contracts/schemas.js";
import type {
  ObservationPollRequest,
  ObservationPoller,
} from "../../ports/observationPoller.js";

export { FAKE_MESSAGE_INBOUND_CONNECTOR_ID, FAKE_MESSAGE_RECEIVED_EVENT };

/** 合成入站消息连接器 manifest：只声明读取，不声明任何发送能力。 */
export const FAKE_MESSAGE_INBOUND_MANIFEST: ConnectorManifest = {
  connector_id: FAKE_MESSAGE_INBOUND_CONNECTOR_ID,
  service: "message",
  display_name: "合成入站消息源",
  auth_kind: "password",
  capabilities: ["message.read"],
  allowed_hosts: ["fake-message.test"],
  receipt_query: false,
};

const fakeMessageInboundInputSchema = z.strictObject({
  message_id: externalIdentifierSchema,
  conversation_id: externalIdentifierSchema,
  conversation_revision: revisionSchema,
  received_at: instantSchema,
  body: z.string().min(1),
});

/** 一条合成入站消息；`message_id` 是上游事件幂等键。 */
export type FakeMessageInboundInput = z.infer<
  typeof fakeMessageInboundInputSchema
>;

interface StoredMessage {
  readonly seq: number;
  readonly input: FakeMessageInboundInput;
}

const MAX_ITEMS_HARD_LIMIT = 50;

function parseCursor(cursor: string | undefined): number {
  if (cursor === undefined) {
    return 0;
  }
  if (!/^\d{1,20}$/u.test(cursor)) {
    throw new AppError("invalid_request", "合成入站游标无效");
  }
  const value = Number(cursor);
  if (!Number.isSafeInteger(value)) {
    throw new AppError("invalid_request", "合成入站游标无效");
  }
  return value;
}

/**
 * 宿主登记的合成入站消息绑定。
 *
 * 与真实来源一样，连接器、来源种类、账户范围与事件白名单只能来自宿主绑定；
 * 信封本身不携带这些字段。
 */
export function fakeMessageInboundBinding(input: {
  readonly binding_id: string;
  readonly scope_id: string;
}): ObservationSourceBinding {
  return {
    binding_id: input.binding_id,
    connector_id: FAKE_MESSAGE_INBOUND_CONNECTOR_ID,
    source_kind: "message",
    scope_kind: "account",
    scope_id: input.scope_id,
    event_types: [FAKE_MESSAGE_RECEIVED_EVENT],
  };
}

export class FakeMessageInboundSource implements ObservationPoller {
  readonly connector_id = FAKE_MESSAGE_INBOUND_CONNECTOR_ID;
  /** 每次 poll 的请求参数，供测试核对游标推进；不含正文。 */
  readonly requests: ObservationPollRequest[] = [];

  private readonly messages: StoredMessage[] = [];
  private readonly revisions = new Map<string, number>();
  private readonly messageIds = new Set<string>();
  private nextSeq = 1;

  constructor(seed: readonly FakeMessageInboundInput[] = []) {
    for (const input of seed) {
      this.push(input);
    }
  }

  get size(): number {
    return this.messages.length;
  }

  /** 宿主或测试追加一条合成消息；不触发轮询、受理或任何外部调用。 */
  push(input: FakeMessageInboundInput): number {
    const parsed = parseInput(fakeMessageInboundInputSchema, input);
    if (this.messageIds.has(parsed.message_id)) {
      throw new AppError("invalid_request", "合成入站事件标识重复");
    }
    const previous = this.revisions.get(parsed.conversation_id);
    if (
      previous !== undefined &&
      parsed.conversation_revision <= previous
    ) {
      throw new AppError("invalid_request", "合成入站会话版本必须递增");
    }
    const seq = this.nextSeq;
    this.nextSeq += 1;
    this.messageIds.add(parsed.message_id);
    this.revisions.set(parsed.conversation_id, parsed.conversation_revision);
    this.messages.push({ seq, input: parsed });
    return seq;
  }

  poll(request: ObservationPollRequest): Promise<ObservationPollBatch> {
    this.requests.push(request);
    const maxItems = request.max_items;
    if (
      !Number.isInteger(maxItems) ||
      maxItems < 1 ||
      maxItems > MAX_ITEMS_HARD_LIMIT
    ) {
      throw new AppError("invalid_request", "合成入站单次条数无效");
    }
    const cursor = parseCursor(request.cursor);
    const page = this.messages
      .filter((message) => message.seq > cursor)
      .slice(0, maxItems);
    const nextCursor =
      page.length === 0
        ? cursor
        : (page[page.length - 1]?.seq ?? cursor);
    return Promise.resolve({
      envelopes: page.map((message) => envelopeOf(message.input)),
      next_cursor: String(nextCursor),
    });
  }
}

function envelopeOf(input: FakeMessageInboundInput): ObservationEnvelope {
  return {
    event_id: input.message_id,
    event_type: FAKE_MESSAGE_RECEIVED_EVENT,
    object_id: input.conversation_id,
    object_revision: input.conversation_revision,
    observed_at: input.received_at,
    body: input.body,
  };
}

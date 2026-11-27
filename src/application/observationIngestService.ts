/**
 * E1-e 入站观察受理。
 *
 * 复用现有 Inbox 写入规则，把“受理事实 + 收集项关联”放在同一事务：
 * 先持久回执，事务提交后才返回 ack；崩溃或 ack 丢失后的重投只返回
 * 既有关联，不重复建收集项。外部正文只落私密对象，不触发事务、批准、
 * 派发或任何外部写。
 *
 * 连接器、账户/租户范围与事件类型白名单来自构造时登记的绑定；
 * 信封不能自报这些字段。绑定与注册表在构造后冻结。
 */

import type { SourceRef } from "../contracts/common.js";
import type { ConnectorCapability } from "../contracts/connector.js";
import { AppError } from "../contracts/errors.js";
import {
  type ObservationEnvelope,
  type ObservationIngestAck,
  type ObservationReceipt,
  type ObservationSourceBinding,
  type ObservationSourceKind,
} from "../contracts/observation.js";
import {
  observationEnvelopeSchema,
  observationSourceBindingSchema,
  parseInput,
} from "../contracts/schemas.js";
import {
  appendActivity,
  assertContentSize,
  digestParts,
  runCommand,
  type ApplicationDeps,
} from "./support.js";
import type { ConnectorRegistry } from "./connectorRegistry.js";
import { applyExternalInboxContent } from "./inboxService.js";

const READ_CAPABILITY: Readonly<
  Record<ObservationSourceKind, ConnectorCapability>
> = Object.freeze({
  email: "email.read",
  course: "course.read",
  message: "message.read",
});

export interface ObservationIngestOptions {
  readonly deps: ApplicationDeps;
  readonly registry: ConnectorRegistry;
  readonly bindings: readonly unknown[];
}

function freezeBinding(binding: ObservationSourceBinding): ObservationSourceBinding {
  Object.freeze(binding.event_types);
  return Object.freeze(binding);
}

function ackOf(receipt: ObservationReceipt, duplicate: boolean): ObservationIngestAck {
  return {
    connector_id: receipt.connector_id,
    source_kind: receipt.source_kind,
    scope_kind: receipt.scope_kind,
    scope_id: receipt.scope_id,
    event_id: receipt.event_id,
    object_id: receipt.object_id,
    object_revision: receipt.object_revision,
    inbox_item_id: receipt.inbox_item_id,
    payload_digest: receipt.payload_digest,
    duplicate,
    received_at: receipt.received_at,
  };
}

/**
 * 入站观察受理入口。
 *
 * `ingest` 只接受宿主已认证入口选择的 `binding_id`；无法由正文指定连接器、
 * 账户/租户或事件类型。事务内不调用连接器，也不产生任何外部写。
 */
export class ObservationIngestService {
  private readonly deps: ApplicationDeps;
  private readonly bindings: ReadonlyMap<string, ObservationSourceBinding>;

  constructor(options: ObservationIngestOptions) {
    this.deps = options.deps;
    const bindings = new Map<string, ObservationSourceBinding>();
    for (const candidate of options.bindings) {
      const parsed = parseInput(observationSourceBindingSchema, candidate);
      if (bindings.has(parsed.binding_id)) {
        throw new AppError("precondition_failed", "入站来源绑定标识重复");
      }
      // manifest 校验已保证能力首段与 service 一致，`*.read` 能力即代表来源种类。
      options.registry.assertCapability(
        parsed.connector_id,
        READ_CAPABILITY[parsed.source_kind],
      );
      bindings.set(parsed.binding_id, freezeBinding(parsed));
    }
    this.bindings = bindings;
  }

  ingest(bindingId: string, input: unknown): ObservationIngestAck {
    const { binding, envelope } = this.resolve(bindingId, input);

    return runCommand(this.deps, "ingestObservation", () =>
      this.deps.store.transaction((tx) => {
        const now = this.deps.clock.now();
        const existing = tx.findObservationReceipt(
          binding.connector_id,
          binding.scope_kind,
          binding.scope_id,
          envelope.event_id,
        );
        if (existing !== undefined) {
          const digest = payloadDigest(envelope);
          if (existing.payload_digest !== digest) {
            throw new AppError(
              "event_id_conflict",
              "同一来源事件对应了不同载荷",
            );
          }
          return ackOf(existing, true);
        }

        const latest = tx.findLatestObservationReceiptForObject(
          binding.connector_id,
          binding.scope_kind,
          binding.scope_id,
          envelope.object_id,
        );
        const source: SourceRef = {
          source_id: envelope.object_id,
          source_kind: binding.source_kind,
          ...(binding.scope_kind === "account"
            ? { account_id: binding.scope_id }
            : {}),
          // AUDIT-04：连接器进入 Inbox 外部键命名空间，同一账户下不同连接器
          // 的同名对象各自成项，不再被首次查找错误复用。
          connector_id: binding.connector_id,
          observed_at: envelope.observed_at,
          source_trust: "external_untrusted",
        };
        const applied = applyExternalInboxContent(
          this.deps,
          tx,
          {
            source,
            ...(binding.scope_kind === "account"
              ? { account_id: binding.scope_id }
              : { tenant_id: binding.scope_id }),
            content: envelope.body,
            content_revision: envelope.object_revision,
            ...(latest === undefined
              ? {}
              : { existing_item_id: latest.inbox_item_id }),
          },
          now,
        );

        const receipt: ObservationReceipt = {
          connector_id: binding.connector_id,
          source_kind: binding.source_kind,
          scope_kind: binding.scope_kind,
          scope_id: binding.scope_id,
          event_id: envelope.event_id,
          event_type: envelope.event_type,
          object_id: envelope.object_id,
          object_revision: envelope.object_revision,
          observed_at: envelope.observed_at,
          payload_digest: payloadDigest(envelope),
          body_ref: applied.item.content_ref,
          inbox_item_id: applied.item.inbox_item_id,
          sensitivity: "private",
          source_trust: "external_untrusted",
          received_at: now,
        };
        tx.insertObservationReceipt(receipt);
        if (applied.event_code !== undefined) {
          appendActivity(
            this.deps,
            tx,
            now,
            applied.event_code,
            "inbox_item",
            applied.item.inbox_item_id,
            applied.item.revision,
            applied.item.generation,
          );
        }
        return ackOf(receipt, false);
      }),
    );
  }

  /** 只读查看受理回执；不存在时返回 precondition_failed。 */
  getReceipt(bindingId: string, eventId: string): ObservationReceipt {
    const binding = this.requireBinding(bindingId);
    return runCommand(this.deps, "getObservationReceipt", () => {
      const receipt = this.deps.store.read((tx) =>
        tx.findObservationReceipt(
          binding.connector_id,
          binding.scope_kind,
          binding.scope_id,
          eventId,
        ),
      );
      if (receipt === undefined) {
        throw new AppError("precondition_failed", "入站受理记录不存在");
      }
      return receipt;
    });
  }

  /**
   * 宿主是否登记了该来源绑定；轮询服务用它校验 poller 配置，
   * 不暴露绑定内容或允许调用方新增范围。
   */
  hasBinding(bindingId: string): boolean {
    return typeof bindingId === "string" && this.bindings.has(bindingId);
  }

  /**
   * 只读绑定视图：轮询服务用稳定的连接器/范围键记录失败，不据此扩大范围。
   * 返回对象在构造期已冻结。
   */
  getBinding(bindingId: string): ObservationSourceBinding | undefined {
    return typeof bindingId === "string"
      ? this.bindings.get(bindingId)
      : undefined;
  }

  /**
   * 无写入的信封校验：绑定、schema、事件白名单与正文大小。
   *
   * 批量来源可先逐条调用本方法，再开始受理，避免前几条已落库后才发现
   * 后续条目非法。本方法不查回执、不写活动，也不做 revision 判断。
   */
  validateEnvelope(bindingId: string, input: unknown): ObservationEnvelope {
    return this.resolve(bindingId, input).envelope;
  }

  private resolve(
    bindingId: string,
    input: unknown,
  ): {
    readonly binding: ObservationSourceBinding;
    readonly envelope: ObservationEnvelope;
  } {
    const binding = this.requireBinding(bindingId);
    const envelope = parseInput(observationEnvelopeSchema, input);
    if (!binding.event_types.includes(envelope.event_type)) {
      throw new AppError("forbidden", "来源未声明该事件类型");
    }
    assertContentSize(envelope.body, this.deps.limits);
    return { binding, envelope };
  }

  private requireBinding(bindingId: string): ObservationSourceBinding {
    const binding =
      typeof bindingId === "string" ? this.bindings.get(bindingId) : undefined;
    if (binding === undefined) {
      throw new AppError("forbidden", "入站来源绑定未登记");
    }
    return binding;
  }
}

/** 载荷摘要覆盖事件类型、对象 id/版本与正文，不含轮询时间。 */
function payloadDigest(envelope: ObservationEnvelope): string {
  return digestParts([
    "observation.payload.v1",
    envelope.event_type,
    envelope.object_id,
    String(envelope.object_revision),
    envelope.body,
  ]);
}

/**
 * LATER-01：由安全健康事实生成改进提案。
 *
 * 只保留失败来源类别、稳定错误码、次数和时间；不保存事件标识、对象标识、
 * 远端响应或失败正文。记录用于持续故障去重、恢复扫描与跨重启关联。
 */

import { z } from "zod";
import { ERROR_CODES, type ErrorCode } from "./errors.js";
import {
  OBSERVATION_FAILURE_STATES,
  OBSERVATION_SOURCE_KINDS,
  type ObservationFailureState,
  type ObservationSourceKind,
} from "./observation.js";
import type { SuggestionId } from "./ids.js";

export const healthImprovementIncidentSchema = z.strictObject({
  incident_id: z.string().regex(/^health_[a-f0-9]{32}_[1-9][0-9]{0,3}$/u),
  signal_key: z.string().regex(/^[a-f0-9]{64}$/u),
  revision: z.number().int().min(1).max(1_000),
  source_kind: z.enum(OBSERVATION_SOURCE_KINDS),
  failure_state: z.enum(OBSERVATION_FAILURE_STATES),
  code: z.enum(ERROR_CODES),
  failure_count: z.number().int().min(1),
  first_seen_at: z.string().datetime({ offset: true }),
  last_seen_at: z.string().datetime({ offset: true }),
  observation_count: z.number().int().min(1),
  recovered_at: z.string().datetime({ offset: true }).optional(),
  suggestion_id: z.string().regex(/^suggestion_[a-z0-9]+$/u).optional(),
  prompt_id: z.string().min(1).max(128).optional(),
});

export type HealthImprovementIncident = z.infer<
  typeof healthImprovementIncidentSchema
>;

export interface HealthImprovementTickSummary {
  readonly signals: number;
  readonly active: number;
  readonly proposed: number;
  readonly quiet: number;
  readonly budget: number;
  readonly capacity: number;
  readonly already_proposed: number;
  readonly recovered: number;
}

export interface HealthImprovementSignal {
  readonly signal_key: string;
  readonly source_kind: ObservationSourceKind;
  readonly failure_state: ObservationFailureState;
  readonly code: ErrorCode;
  readonly failure_count: number;
}

export interface HealthImprovementIncidentView
  extends HealthImprovementIncident {
  readonly suggestion_id?: SuggestionId | undefined;
}

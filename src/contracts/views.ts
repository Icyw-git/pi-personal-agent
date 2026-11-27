/**
 * 今日页与搜索的视图契约。
 *
 * PrivateTodayView 只允许私密工作台读取，可包含私密标签。
 * SafeTodaySummary 是未来可跨到 control-plane 的安全聚合，只含计数与时间。
 */

import type { CommitmentId } from "./ids.js";
import type {
  CommitmentKind,
  CommitmentState,
  DueConfirmation,
  InboxState,
  SourceTrust,
} from "./common.js";
import type { ErrorCode } from "./errors.js";
import type { SearchEntityKind } from "./entities.js";

export interface TodayCounts {
  readonly inbox_needs_review: number;
  readonly commitment_candidates: number;
  readonly fact_candidates: number;
  readonly commitments_upcoming: number;
  readonly needs_attention: number;
}

export interface PrivateTodayCommitmentView {
  readonly commitment_id: CommitmentId;
  readonly title: string;
  readonly kind: CommitmentKind;
  readonly state: CommitmentState;
  readonly due_at?: string | undefined;
  readonly due_timezone?: string | undefined;
  readonly due_confirmation: DueConfirmation;
  readonly overdue: boolean;
  readonly waiting_for?: string | undefined;
  readonly next_action?: string | undefined;
}

export interface PrivateTodayConfirmationView {
  readonly entity_kind: "inbox_item" | "commitment" | "fact";
  readonly entity_id: string;
  readonly revision: number;
  readonly generation: number;
  readonly label: string;
  readonly state: InboxState | CommitmentState | "candidate";
  readonly source_trust?: SourceTrust | undefined;
}

export interface PrivateTodayAttentionView {
  readonly entity_kind: "inbox_item" | "commitment" | "fact" | "system";
  readonly entity_id?: string | undefined;
  readonly code: ErrorCode;
  readonly label: string;
}

export interface PrivateTodayView {
  readonly generated_at: string;
  readonly upcoming: readonly PrivateTodayCommitmentView[];
  readonly needs_confirmation: readonly PrivateTodayConfirmationView[];
  readonly needs_attention: readonly PrivateTodayAttentionView[];
  readonly counts: TodayCounts;
  readonly suggestions: readonly never[];
}

export interface SafeTodaySummary {
  readonly generated_at: string;
  readonly needs_attention: boolean;
  readonly counts: TodayCounts;
}

export interface PrivateSearchHit {
  readonly entity_kind: SearchEntityKind;
  readonly entity_id: string;
  readonly revision: number;
  readonly generation: number;
  readonly text: string;
}

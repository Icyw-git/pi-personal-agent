import { z } from "zod";

const identifier = z.string().min(1).max(240);
const executor = z.enum(["codex", "qoder"]);

export const delegationSelectionSchema = z.strictObject({
  executor,
  model: identifier,
  effort: identifier,
  session: z.discriminatedUnion("mode", [
    z.strictObject({ mode: z.literal("new") }),
    z.strictObject({ mode: z.literal("resume"), delegation_id: identifier }),
  ]),
});

const sourceSchema = z.strictObject({
  path: z.string().min(1).max(1_024),
  line: z.number().int().positive(),
});

export const delegationRunSchema = z.strictObject({
  session_ref: identifier,
  run_ref: identifier,
});

const delegationProgressSchema = z.strictObject({
  phase: z.enum(["reading", "searching", "using_tool", "composing"]),
  sequence: z.number().int().positive(),
});

export type DelegationProgress = z.infer<typeof delegationProgressSchema>;
export const DELEGATION_PROGRESS_PHASES = [
  "reading",
  "searching",
  "using_tool",
  "composing",
] as const satisfies readonly DelegationProgress["phase"][];

const delegationStartFailureSchema = z.enum(["session_unavailable", "windows_file_scope_unavailable"]);
export type DelegationStartFailure = z.infer<typeof delegationStartFailureSchema>;

export const DELEGATION_PROGRESS_LABELS: Record<DelegationProgress["phase"], string> = {
  reading: "正在读取资料",
  searching: "正在查找相关内容",
  using_tool: "正在运行工具",
  composing: "正在整理答复",
};

export const delegationTaskSchema = z.strictObject({
  brief: z.string().trim().min(1).max(8_000),
  snapshot_id: identifier,
  snapshot_label: z.string().min(1).max(200).optional(),
  recommendation: z.strictObject({
    executor,
    model: identifier.optional(),
    effort: identifier.optional(),
    reason: z.string().trim().min(1).max(500),
    resume_delegation_id: identifier.optional(),
  }).refine(
    ({ model, effort }) => (model === undefined) === (effort === undefined),
    "推荐的模型和思考强度必须同时提供",
  ).optional(),
  files: z.array(z.strictObject({
    path: sourceSchema.shape.path,
    lines: z.number().int().nonnegative(),
    version: identifier.optional(),
  })).max(2_000),
});

const completionSchema = z.strictObject({
  answer: z.string().min(1).max(64_000),
  sources: z.array(sourceSchema).max(100),
  unverified_source_count: z.number().int().nonnegative(),
  reported_model: identifier.optional(),
  reported_effort: identifier.optional(),
});

const recordFields = {
  id: identifier,
  request_id: identifier,
  work_item_id: identifier,
  revision: z.number().int().positive(),
  updated_at: z.iso.datetime(),
  task: delegationTaskSchema,
};

const dispatchFields = {
  ...recordFields,
  selection: delegationSelectionSchema,
  profile_id: identifier,
  progress: delegationProgressSchema.optional(),
};
const pendingDispatchFields = { ...dispatchFields, start_session_ref: identifier.optional() };

export const agentDelegationRecordSchema = z.discriminatedUnion("state", [
  z.strictObject({ ...recordFields, state: z.literal("proposed") }),
  z.strictObject({ ...pendingDispatchFields, state: z.literal("dispatching") }),
  z.strictObject({ ...dispatchFields, state: z.literal("not_started"), reason: delegationStartFailureSchema }),
  z.strictObject({ ...pendingDispatchFields, state: z.literal("unknown") }),
  z.strictObject({ ...dispatchFields, state: z.literal("running"), run: delegationRunSchema }),
  z.strictObject({ ...dispatchFields, state: z.literal("cancel_requested"), run: delegationRunSchema }),
  z.strictObject({ ...dispatchFields, state: z.literal("cancelled"), run: delegationRunSchema }),
  z.strictObject({ ...dispatchFields, state: z.literal("completed"), run: delegationRunSchema, result: completionSchema }),
  z.strictObject({ ...dispatchFields, state: z.literal("failed"), run: delegationRunSchema }),
]);

export type AgentDelegationRecord = z.infer<typeof agentDelegationRecordSchema>;
export type DelegationSelection = z.infer<typeof delegationSelectionSchema>;
export type DelegationRun = z.infer<typeof delegationRunSchema>;
export type DelegationTask = z.infer<typeof delegationTaskSchema>;
export type DelegationSource = z.infer<typeof sourceSchema>;

export interface DelegationSourcePreview {
  readonly path: string;
  readonly line: number;
  readonly lines: readonly { readonly number: number; readonly text: string }[];
}

export interface AgentDelegationView {
  readonly id: string;
  readonly brief: string;
  readonly state: AgentDelegationRecord["state"];
  readonly snapshot_label?: string | undefined;
  readonly recommendation?: DelegationTask["recommendation"];
  readonly options?: readonly {
    readonly executor: DelegationSelection["executor"];
    readonly models: readonly { readonly id: string; readonly efforts: readonly string[] }[];
    readonly sessions: readonly { readonly id: string; readonly label: string }[];
  }[] | undefined;
  readonly can_cancel?: true;
  readonly can_steer?: true;
  readonly can_check_start?: true;
  readonly start_failure?: DelegationStartFailure;
  readonly progress?: DelegationProgress | undefined;
  readonly settings?: Pick<DelegationSelection, "executor" | "model" | "effort"> & { readonly session_mode: "new" | "resume" };
  readonly result?: Omit<z.infer<typeof completionSchema>, "sources"> & {
    readonly sources: readonly (DelegationSource & { readonly href?: string })[];
  };
}

/** 本机停机摘要：只用于核对本轮委派，不进入手机页面、日志或通知。 */
export interface AgentDelegationSafeSummary {
  readonly state: AgentDelegationRecord["state"];
  readonly executor?: DelegationSelection["executor"];
  readonly session_mode?: DelegationSelection["session"]["mode"];
  readonly reused_session?: boolean;
  readonly source_count?: number;
}

export const delegationProposalIdSchema = z.strictObject({ id: identifier });
export const delegationStartSchema = delegationProposalIdSchema.extend({ selection: delegationSelectionSchema });
export const delegationSteerSchema = delegationProposalIdSchema.extend({
  text: z.string().trim().min(1).max(2_000),
  steer_id: identifier,
});

export function delegationRunKey(executor: DelegationSelection["executor"], profileId: string, run: DelegationRun): string {
  return JSON.stringify([executor, profileId, run.session_ref, run.run_ref]);
}

export const delegationOutcomeSchema = z.discriminatedUnion("state", [
  z.strictObject({ state: z.literal("running"), run: delegationRunSchema, progress: delegationProgressSchema }),
  z.strictObject({
    state: z.literal("completed"),
    run: delegationRunSchema,
    answer: completionSchema.shape.answer,
    sources: completionSchema.shape.sources,
    reported_model: completionSchema.shape.reported_model,
    reported_effort: completionSchema.shape.reported_effort,
  }),
  z.strictObject({ state: z.literal("failed"), run: delegationRunSchema }),
  z.strictObject({ state: z.literal("cancelled"), run: delegationRunSchema }),
]);

export type DelegationOutcome = z.infer<typeof delegationOutcomeSchema>;

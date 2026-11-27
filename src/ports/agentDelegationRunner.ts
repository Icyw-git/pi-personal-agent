import type {
  DelegationOutcome,
  DelegationRun,
  DelegationSelection,
  DelegationStartFailure,
} from "../contracts/agentDelegation.js";
import { AppError, type ErrorCode } from "../contracts/errors.js";
import type { PrivatePcFileRange } from "./privatePcFiles.js";

export type OpenDelegationSource = (snapshotId: string, path: string, version: string) => PrivatePcFileRange;
export type SearchCodexSessions = (
  query: string,
  signal?: AbortSignal,
  limit?: number,
) => Promise<readonly string[]>;

/** The adapter has not submitted a turn. Other errors leave its dispatch result unknown. */
export class DelegationNotStartedError extends AppError {
  constructor(readonly reason: DelegationStartFailure, code: ErrorCode = "precondition_failed") {
    super(code);
  }
}

export interface AgentDelegationRunner {
  readonly executor: DelegationSelection["executor"];
  /** Stable identity of the configured account, profile and model destination. */
  readonly profile_id: string;
  readonly models: ReadonlyMap<string, readonly string[]>;

  /** Start one turn with the exact confirmed settings. Snapshot access is read-only. */
  start(input: {
    readonly delegation_id: string;
    readonly brief: string;
    readonly snapshot_id: string;
    readonly model: string;
    readonly effort: string;
    readonly session_ref?: string;
  }, onSessionReady?: (sessionRef: string) => void): Promise<DelegationRun>;

  /** Recover an original turn from its client message ID without starting or resuming the session. */
  findStartedRun?(sessionRef: string, delegationId: string): Promise<DelegationRun | undefined>;
  /** Query this exact turn without starting another. Absent means no terminal result is available. */
  lookup(run: Readonly<DelegationRun>): Promise<DelegationOutcome | undefined>;
  /** Requests cancellation. A later lookup determines how the turn actually ended. */
  cancel?(run: Readonly<DelegationRun>): Promise<void>;
  /** Adds a user instruction to the exact active turn without starting a new turn. */
  steer?(run: Readonly<DelegationRun>, text: string, instructionId: string): Promise<void>;
}

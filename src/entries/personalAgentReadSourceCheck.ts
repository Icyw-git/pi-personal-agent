import { existsSync, realpathSync, statSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { isAppError } from "../contracts/errors.js";
import type { PersonalAgentHostConfig } from "../contracts/personalAgentHost.js";
import { openPrivateDomainStoreReadOnly } from "../infrastructure/sqlite/domainStore.js";
import { NullSafeLogger } from "../ports/logger.js";
import { getPersonalAgentCanvasCredential } from "./personalAgentCanvas.js";
import { readSjtuImapLaunchOptions } from "./personalAgentImap.js";
import { comparablePath, REPO_ROOT } from "./r6Shared.js";

function inspectDataRoot(path: string) {
  const stat = statSync(path, { throwIfNoEntry: false });
  const root = comparablePath(stat === undefined ? resolve(path) : realpathSync.native(path));
  const repository = comparablePath(realpathSync.native(REPO_ROOT));
  return {
    state: stat === undefined ? "missing" : stat.isDirectory() ? "directory" : "not_directory",
    location: root === repository || root.startsWith(repository + sep) ? "repository" : "outside_repository",
  } as const;
}

function inspectImap(profilePath: string | undefined, dataRoot: string) {
  if (profilePath === undefined) return { state: "not_configured" } as const;
  try {
    const { profile } = readSjtuImapLaunchOptions([profilePath], dataRoot);
    return {
      state: "configured",
      window_start: profile.window_start,
      window_end: profile.window_end,
      max_messages: profile.max_messages,
    } as const;
  } catch (error) {
    if (!isAppError(error)) throw error;
    return { state: "invalid_profile", message: error.message } as const;
  }
}

function inspectCanvas(config: PersonalAgentHostConfig) {
  if (config.canvas_read !== true) return "not_configured";
  if (!existsSync(join(config.data_root, "private-domain.sqlite"))) return "not_enrolled";
  let store;
  try {
    store = openPrivateDomainStoreReadOnly({ dataRoot: config.data_root, logger: new NullSafeLogger() });
    return store.read(getPersonalAgentCanvasCredential)?.scopes.includes("read")
      ? "enrolled"
      : "not_enrolled";
  } catch {
    return "metadata_unavailable";
  } finally {
    store?.close();
  }
}

/** Inspect declarations and enrollment metadata before any interactive sign-in. */
export function inspectPersonalAgentReadSources(
  config: PersonalAgentHostConfig,
  imapProfile?: string,
): {
  readonly data_root: {
    readonly state: "missing" | "directory" | "not_directory";
    readonly location: "repository" | "outside_repository";
  };
  readonly feishu_oauth:
    | { readonly state: "not_configured" }
    | { readonly state: "configured"; readonly requested_scope_count: number };
  readonly sjtu_imap:
    | { readonly state: "not_configured" }
    | {
        readonly state: "configured";
        readonly window_start: string;
        readonly window_end: string;
        readonly max_messages: number;
      }
    | { readonly state: "invalid_profile"; readonly message: string };
  readonly canvas: {
    readonly local_enrollment:
      | "enrolled"
      | "not_enrolled"
      | "not_configured"
      | "metadata_unavailable";
  };
} {
  return {
    data_root: inspectDataRoot(config.data_root),
    feishu_oauth: config.feishu_oauth === undefined
      ? { state: "not_configured" }
      : { state: "configured", requested_scope_count: config.feishu_oauth.scopes.length },
    sjtu_imap: inspectImap(imapProfile, config.data_root),
    canvas: { local_enrollment: inspectCanvas(config) },
  } as const;
}

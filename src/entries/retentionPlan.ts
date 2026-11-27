/**
 * 保留期计划 CLI（只读，不删除）。
 *
 * 打开已关闭的既有私有库，输出达到保留期且处于终态的记录计数与最老时间。
 * 不读取正文；不接受删除参数；不创建目录、不迁移 schema。
 *
 * 用法：
 *   node dist/entries/retentionPlan.js --data-root <绝对路径>
 *     [--inbox-days 7] [--suggestion-days 30]
 *     [--projection-days 7] [--delivery-days 30] [--action-days 90]
 */

import { isAbsolute } from "node:path";
import { AppError, isAppError } from "../contracts/errors.js";
import { DEFAULT_STORE_LIMITS, type LocalWorkbenchActor } from "../contracts/common.js";
import { RetentionPlanner } from "../application/retentionPlanner.js";
import {
  openPrivateDomainStoreReadOnly,
  type SqliteDomainStore,
} from "../infrastructure/sqlite/domainStore.js";
import { SystemClock } from "../infrastructure/systemClock.js";
import { JsonLineSafeLogger } from "../ports/logger.js";
import {
  assertPrivateLocation,
  printSummary,
} from "./r6Shared.js";

const ACTOR: LocalWorkbenchActor = {
  actor_id: "retention-plan-cli",
  surface: "local_workbench",
  verified: true,
};

export interface RetentionPlanArgs {
  data_root: string;
  inboxDays?: number | undefined;
  suggestionDays?: number | undefined;
  projectionDays?: number | undefined;
  deliveryDays?: number | undefined;
  actionDays?: number | undefined;
}

const DAY_FLAGS: Readonly<
  Record<string, keyof Omit<RetentionPlanArgs, "data_root">>
> = {
  "--inbox-days": "inboxDays",
  "--suggestion-days": "suggestionDays",
  "--projection-days": "projectionDays",
  "--delivery-days": "deliveryDays",
  "--action-days": "actionDays",
};

function parseDays(raw: string, flag: string): number {
  if (!/^\d{1,4}$/u.test(raw) || Number(raw) < 1) {
    throw new AppError("invalid_request", `${flag} 需要正整数天数`);
  }
  return Number(raw);
}

export function parseRetentionPlanArgs(
  argv: readonly string[],
): RetentionPlanArgs {
  let dataRoot: string | undefined;
  const days: Omit<Partial<RetentionPlanArgs>, "data_root"> = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--data-root") {
      const value = argv[index + 1];
      if (value === undefined || !isAbsolute(value)) {
        throw new AppError("invalid_request", "--data-root 需要绝对路径");
      }
      dataRoot = value;
      index += 1;
      continue;
    }
    const flagKey = arg === undefined ? undefined : DAY_FLAGS[arg];
    if (flagKey !== undefined) {
      const value = argv[index + 1];
      if (value === undefined) {
        throw new AppError("invalid_request", `${arg} 缺少取值`);
      }
      days[flagKey] = parseDays(value, arg ?? "--flag");
      index += 1;
      continue;
    }
    throw new AppError("invalid_request", "未知参数");
  }
  if (dataRoot === undefined) {
    throw new AppError("invalid_request", "缺少 --data-root");
  }
  return {
    data_root: assertPrivateLocation(dataRoot),
    ...(days.inboxDays === undefined ? {} : { inboxDays: days.inboxDays }),
    ...(days.suggestionDays === undefined
      ? {}
      : { suggestionDays: days.suggestionDays }),
    ...(days.projectionDays === undefined
      ? {}
      : { projectionDays: days.projectionDays }),
    ...(days.deliveryDays === undefined
      ? {}
      : { deliveryDays: days.deliveryDays }),
    ...(days.actionDays === undefined ? {} : { actionDays: days.actionDays }),
  };
}

export function planForStore(
  store: SqliteDomainStore,
  options: Omit<RetentionPlanArgs, "data_root"> = {},
): ReturnType<RetentionPlanner["plan"]> {
  const planner = new RetentionPlanner({
    store,
    clock: new SystemClock(),
    limits: DEFAULT_STORE_LIMITS,
    ...(options.inboxDays === undefined
      ? {}
      : { inboxDays: options.inboxDays }),
    ...(options.suggestionDays === undefined
      ? {}
      : { suggestionDays: options.suggestionDays }),
    ...(options.projectionDays === undefined
      ? {}
      : { projectionDays: options.projectionDays }),
    ...(options.deliveryDays === undefined
      ? {}
      : { deliveryDays: options.deliveryDays }),
    ...(options.actionDays === undefined
      ? {}
      : { actionDays: options.actionDays }),
  });
  return planner.plan(ACTOR);
}

export function main(argv: readonly string[] = process.argv.slice(2)): number {
  try {
    const parsed = parseRetentionPlanArgs(argv);
    const logger = new JsonLineSafeLogger();
    const store = openPrivateDomainStoreReadOnly({
      dataRoot: parsed.data_root,
      logger,
    });
    try {
      const plan = planForStore(store, {
        ...(parsed.inboxDays === undefined
          ? {}
          : { inboxDays: parsed.inboxDays }),
        ...(parsed.suggestionDays === undefined
          ? {}
          : { suggestionDays: parsed.suggestionDays }),
        ...(parsed.projectionDays === undefined
          ? {}
          : { projectionDays: parsed.projectionDays }),
        ...(parsed.deliveryDays === undefined
          ? {}
          : { deliveryDays: parsed.deliveryDays }),
        ...(parsed.actionDays === undefined
          ? {}
          : { actionDays: parsed.actionDays }),
      });
      printSummary(plan);
      return 0;
    } finally {
      store.close();
    }
  } catch (error) {
    if (isAppError(error)) {
      process.stderr.write(`${error.code}: ${error.message}\n`);
      return 1;
    }
    throw error;
  }
}

const invokedDirectly = process.argv[1]?.endsWith("retentionPlan.js") ?? false;
if (invokedDirectly) {
  process.exitCode = main();
}

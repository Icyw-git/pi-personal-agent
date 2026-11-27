/**
 * 低敏控制命令 API（IPC 与飞书共用同一套事务逻辑）。
 *
 * 只接受已认证控制面 actor 和降权命令；增权命令在进入事务前返回 forbidden。
 * 实体的活动记录、revision 推进与安全日志都由 `applyControlCommand` 完成。
 */

import { AppError } from "../contracts/errors.js";
import {
  isFeishuDowngradeCommand,
  type FeishuTarget,
} from "../contracts/feishu.js";
import { ipcControlCommandInputSchema } from "../contracts/ipcSchemas.js";
import { parseInput } from "../contracts/schemas.js";
import { applyControlCommand, type ControlCommandOutcome } from "./controlPlane.js";
import {
  requireControlPlaneActor,
  runCommand,
  type ApplicationDeps,
} from "./support.js";

export class ControlCommandService {
  constructor(private readonly deps: ApplicationDeps) {}

  apply(actor: unknown, input: unknown): ControlCommandOutcome {
    requireControlPlaneActor(actor);
    const parsed = parseInput(ipcControlCommandInputSchema, input);
    const command = parsed.command;
    if (!isFeishuDowngradeCommand(command)) {
      this.deps.logger.warn("control.command_rejected", {
        entity_kind: parsed.target.kind,
        code: "forbidden",
      });
      throw new AppError("forbidden", "该命令需要本机私密批准");
    }
    const target: FeishuTarget = {
      kind: parsed.target.kind,
      id: parsed.target.id,
      ...(parsed.target.expected_revision === undefined
        ? {}
        : { expected_revision: parsed.target.expected_revision }),
    };
    return runCommand(this.deps, "applyControlCommand", () => {
      const now = this.deps.clock.now();
      return this.deps.store.transaction((tx) =>
        applyControlCommand(this.deps, tx, command, target, now),
      );
    });
  }
}

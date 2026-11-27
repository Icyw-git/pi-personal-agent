/**
 * R10 L0：确定性合成 soak 运行器的边界与计数。
 *
 * 只验证逻辑层的调度去重、静默、通知重试、重启恢复与有界退出；
 * 不代表真实常驻时长、RSS/句柄或真实推送。
 */

import { describe, expect, it } from "vitest";
import { runSoak } from "../../src/entries/r10SoakDemo.js";

describe("R10 L0 合成 soak", () => {
  it("多日 tick 保持去重、静默零建议、通知重试与有界退出", async () => {
    const report = await runSoak({ days: 3 });

    expect(report.ticks).toBe(72);
    expect(report.restarts).toBe(1);
    expect(report.occurrences).toBeGreaterThan(0);
    expect(report.already_recorded).toBeGreaterThan(0);
    expect(report.quiet_ticks).toBeGreaterThan(0);
    expect(report.quiet_produced).toBe(0);
    expect(report.suggestions).toBeGreaterThan(0);
    expect(report.suggestions).toBeLessThanOrEqual(60);
    expect(report.deliveries).toBe(report.unique_deliveries);
    expect(report.attempts).toBe(
      report.delivered + report.failed_attempts,
    );
    expect(report.delivered).toBeGreaterThan(0);
    expect(report.failed_attempts).toBeGreaterThan(0);
    expect(report.connector_calls).toBe(0);
    expect(report.external_effects).toBe("none");
  }, 30_000);
});

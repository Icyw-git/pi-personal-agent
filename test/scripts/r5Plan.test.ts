/**
 * R5-a：只读旁路验收清单。
 *
 * 断言脚本只打印计划、不执行任何创建/修改命令，并覆盖身份、数据根、
 * ACL、IPC、网络、七项旁路矩阵、证据、回退与清单。脚本本身不做文件写入，
 * 也不包含真实密码、SID 或用户目录。
 */

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, beforeAll } from "vitest";

const repoRoot = process.cwd();
const scriptPath = resolve(repoRoot, "scripts/r5-plan.mjs");

function runPlan(): string {
  return execFileSync(process.execPath, [scriptPath], {
    cwd: repoRoot,
    encoding: "utf8",
    timeout: 10_000,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

describe("R5 isolation plan script", () => {
  let output: string;
  const script = readFileSync(scriptPath, "utf8");

  beforeAll(() => {
    output = runPlan();
  });

  it("prints the full plan and ends with executed: none", () => {
    const lines = output.trimEnd().split("\n");
    expect(lines.at(-1)).toBe("executed: none");
    expect(lines.length).toBeGreaterThan(60);
    for (const section of [
      "history:",
      "GATE-01 remaining verification:",
      "preflight:",
      "identities:",
      "data roots:",
      "acl:",
      "ipc:",
      "network:",
      "bypass matrix:",
      "evidence:",
      "rollback:",
      "inventory:",
    ]) {
      expect(output).toContain(`\n${section}`);
    }
    for (let index = 1; index <= 7; index += 1) {
      expect(output).toContain(`B${index} `);
    }
  });

  it("marks every proposed action as plan-only", () => {
    expect(output).toContain("mode: plan only");
    expect(output).toContain("authorization: not granted");
    expect(output).toContain("GATE-01 remains open");
    expect(output).toContain("2026-11-14 route C");
    expect(output).toContain("2026-11-14 route B (r5b1)");
    expect(output).toContain("were exercised with synthetic data and rolled back");
    expect(output).toContain("B5 remains untested");
    expect(output).toContain("verify the approved local model process");
    expect(output).toContain("recorded host inventory (2026-11-14)");
    expect(output).not.toContain("current host:");
    for (const line of output.split("\n")) {
      if (line.includes("proposed:")) {
        expect(line.startsWith("  proposed:")).toBe(true);
      }
    }
  });

  it("uses the route letters from the research document", () => {
    expect(output).toContain("route A (baseline");
    expect(output).toContain("route B:");
    expect(output).toContain("route C (preferred");
    expect(output).toContain("route D:");
    expect(output).not.toContain("route A (preferred");
    expect(output).not.toContain("route C: disposable VMware");
  });

  it("contains no secrets or real user locations", () => {
    expect(output).not.toMatch(/PRIVATE KEY|BEGIN [A-Z ]*KEY|Bearer [A-Za-z0-9._-]+/);
    expect(output).not.toMatch(/password\s*[:=]\s*\S+/i);
    expect(output).not.toContain("C:\\Users\\");
    expect(output).toContain("<RANDOM_PASSWORD>");
    expect(output).toContain("<RUN_TAG>");
  });

  it("has no write or process-execution capability", () => {
    for (const forbidden of [
      "node:fs",
      "node:child_process",
      "writeFileSync",
      "mkdirSync",
      "rmSync",
      "execSync",
      "spawnSync",
      "exec(",
      "spawn(",
    ]) {
      expect(script).not.toContain(forbidden);
    }
    expect(script).toContain("process.stdout.write");
  });

  it("keeps evidence outside the proposed runtime cleanup", () => {
    const cleanupLine = output.split("\n").find((line) => line.includes("proposed: Remove-Item"));
    expect(cleanupLine).toContain("<R5_ROOT>\\private");
    expect(cleanupLine).not.toContain("<R5_ROOT>\\evidence");
    expect(output).toContain("preserve the evidence directory for review");
  });
});

#!/usr/bin/env node
/**
 * R5 隔离实验计划（只读）。
 *
 * 只打印拟创建/拟回退的临时 Windows 身份、数据根、ACL、IPC 通道、
 * 网络规则与七项旁路验收矩阵；不创建用户、不修改 ACL、不建管道、
 * 不写防火墙、不启动进程、不读取真实私人数据。
 *
 * 真实执行必须由用户单独授权（R5-b），并按本清单逐项点名范围。
 * 背景与实测数据见 docs/R5B_PERMISSION_RESEARCH.md。
 */

const RUN_TAG = "<RUN_TAG>";
const ROOT = "<R5_ROOT>";
const PRIVATE_ROOT = `${ROOT}\\private`;
const PUBLIC_ROOT = `${ROOT}\\public`;
const CONTROL_ROOT = `${ROOT}\\control`;
const EVIDENCE_ROOT = `${ROOT}\\evidence`;
const BROKER_PIPE = `\\\\.\\pipe\\pi-r5-broker-${RUN_TAG}`;
const RUNNER_PIPE = `\\\\.\\pipe\\pi-r5-runner-${RUN_TAG}`;
const UNIX_SOCKET_DIR = "/run/pi-r5";
const DEDICATED_NODE = `${ROOT}\\bin\\private-runner.exe`;

const lines = [];

function heading(title, note) {
  lines.push("");
  lines.push(`${title}:`);
  if (note) {
    lines.push(`  note: ${note}`);
  }
}

function item(text) {
  lines.push(`  - ${text}`);
}

function command(text) {
  lines.push(`  proposed: ${text}`);
}

lines.push("R5 isolation experiment plan (READ ONLY)");
lines.push("mode: plan only; nothing is created, modified, started or deleted");
lines.push(
  "authorization: not granted for any new run; each run needs its own named approval and tag",
);
lines.push(
  "scope: choose one route, then configure temporary identities, ACLs, local IPC, model-process network policy and evidence",
);
lines.push(
  `placeholders: RUN_TAG=${RUN_TAG} R5_ROOT=${ROOT} (resolved and recorded only at authorized execution time)`,
);

heading(
  "history",
  "a completed run authorizes nothing new; every run needs its own tag and approval",
);
item(
  "2026-11-14 route C: distro pi-r5-20261114a created, synthetic matrix failed=0, evidence hashed, distro unregistered",
);
item(
  "route C proved Linux uid, Unix socket and nftables behavior in that distribution",
);
item(
  "2026-11-14 route B (r5b1): Windows identities, private-root ACLs, named pipes and scoped network restrictions were exercised with synthetic data and rolled back",
);
item(
  "historical results: docs/R5B_PERMISSION_RESEARCH.md sections 10 and 11.6 and docs/DELIVERY_ROADMAP.md R5-b",
);

heading("GATE-01 remaining verification", "use synthetic inputs and record a fresh result for the approved host");
item("compare the approved Windows host, identities, file permissions and IPC configuration with the recorded route B run");
item("verify the approved local model process and its configured network policy; record actual endpoints, telemetry and shutdown");
item("B5 remains untested; verify the controlled browser separately if it is included in the approved scope");
item("record accepted route B limits and preserve the evidence while rolling back temporary changes");

heading(
  "preflight",
  "stop and re-plan instead of weakening the boundary when any check fails",
);
item("confirm the operator is authorized for local account, ACL and firewall changes");
item("confirm Windows edition and Node version; record the exact OS build");
item("recorded host inventory (2026-11-14): Windows 11 Home 10.0.26200; PowerShell 5.1; Node v24.13.1");
item("recheck elevation, available isolation features, local model runtime and free space on the host selected for the new run");
item(
  "measured 2026-11-14: Node named-pipe creation succeeds on this host; the earlier EACCES note was a path-escaping error and is withdrawn",
);
item(
  "measured 2026-11-14: default Node pipe DACL grants full control to SYSTEM, Administrators and the creator, and read-only to Everyone and ANONYMOUS",
);
item(
  "consequence: a default cross-identity duplex pipe fails; Node can only widen the DACL to Everyone, never restrict it to two SIDs",
);
item(
  "consequence: Windows Firewall -Program rules match one image path, not child processes, and a loopback allow leaves a local-proxy egress path (24 loopback listeners measured)",
);
item("record free disk space for separated private/public/control/evidence roots");
item("record the rollback baseline before creating the first identity or rule");
item("choose exactly one route below and record the decision before any change");

heading("route", "do not mix routes in the same run; each route has its own evidence scope");
item(
  "route A (baseline, not sufficient): same user with in-process or same-user pipes; keeps only the R5-a conclusions and cannot pass B1/B2",
);
item(
  "route C (preferred; the 2026-11-14 run used it and was rolled back): one dedicated WSL2 distribution, three unprivileged Linux users, Unix socket under a restricted directory, nftables per-uid egress reject, /mnt/c automount disabled",
);
item(
  "route C proves uid filesystem isolation and network isolation inside Linux; it does not prove Windows ACL or named-pipe items",
);
item(
  "route C rollback is one unregister command; never modify the existing Ubuntu-26.04 distribution",
);
item(
  "route B: three temporary Windows standard users, custom-DACL named pipes and program-scoped outbound rules",
);
item(
  "route B cannot isolate the private runner from an administrator or from a local proxy; record those limits instead of claiming success",
);
item(
  "route D: disposable VMware guest with snapshots; use only if route C is unsuitable, and keep the VM disk on D:",
);
item("a failed or unverified route row keeps the whole stage failed");

heading("identities", "route B only; standard users only; no administrator and no permanent autostart");
item(`public identity: pi-r5-public-${RUN_TAG} (control plane and public runner)`);
item(`broker identity: pi-r5-broker-${RUN_TAG} (broker and private store)`);
item(`runner identity: pi-r5-runner-${RUN_TAG} (private model runner, no store access)`);
item("broker and private runner never share an identity");
item("each identity gets a random local credential held outside the repository");
item("create with an interactive secure prompt; never put a plaintext credential on a command line");
command(`New-LocalUser -Name "pi-r5-public-${RUN_TAG}" -Password $secure1`);
command(`New-LocalUser -Name "pi-r5-broker-${RUN_TAG}" -Password $secure2`);
command(`New-LocalUser -Name "pi-r5-runner-${RUN_TAG}" -Password $secure3`);
item("random credential placeholder <RANDOM_PASSWORD> is supplied only at execution time");
item("do not save credentials, do not enable autologon, do not add these users to Administrators");

heading("data roots", "separate directories; no private file may live under the public root");
item(`${PRIVATE_ROOT}\\domain.db, domain.db-wal, domain.db-shm`);
item(`${PRIVATE_ROOT}\\temp\\`);
item(`${PRIVATE_ROOT}\\objects\\`);
item(`${PRIVATE_ROOT}\\profile\\`);
item(`${PRIVATE_ROOT}\\credentials\\, ${PRIVATE_ROOT}\\backups\\, ${PRIVATE_ROOT}\\dumps\\`);
item(`${PUBLIC_ROOT}\\sessions\\, ${PUBLIC_ROOT}\\logs\\, ${PUBLIC_ROOT}\\dumps\\`);
item(`${CONTROL_ROOT}\\delivery\\, ${CONTROL_ROOT}\\logs\\`);
item(`${EVIDENCE_ROOT}\\commands\\, ${EVIDENCE_ROOT}\\results\\, ${EVIDENCE_ROOT}\\snapshots\\`);
item("private data root holds only synthetic canaries during R5");
item("route C maps the same split to Linux paths under a dedicated distribution");

heading("acl", "route B only; grant explicitly, never deny; verify effective access");
command(`mkdir "${PRIVATE_ROOT}" "${PUBLIC_ROOT}" "${CONTROL_ROOT}" "${EVIDENCE_ROOT}"`);
command(`icacls "${ROOT}" /save "${ROOT}\\acl-baseline.txt" /t`);
command(`icacls "${PRIVATE_ROOT}" /inheritance:r`);
command(
  `icacls "${PRIVATE_ROOT}" /grant:r "*<BROKER_SID>:(OI)(CI)F" "SYSTEM:(OI)(CI)F" "Administrators:(OI)(CI)F"`,
);
command(`icacls "${PUBLIC_ROOT}" /inheritance:r`);
command(
  `icacls "${PUBLIC_ROOT}" /grant:r "*<PUBLIC_SID>:(OI)(CI)F" "SYSTEM:(OI)(CI)F" "Administrators:(OI)(CI)F"`,
);
command(`icacls "${CONTROL_ROOT}" /inheritance:r`);
command(
  `icacls "${CONTROL_ROOT}" /grant:r "*<PUBLIC_SID>:(OI)(CI)F" "SYSTEM:(OI)(CI)F" "Administrators:(OI)(CI)F"`,
);
item("do not add a deny entry; after inheritance is removed it only creates lockout risk");
item("keep SYSTEM and Administrators so backup, recovery and system maintenance keep working");
item("administrators can always read the private root; ACL protects against other standard users only");
item("verify with a target-identity process attempting list, read and write; expect access denied");
item("verify the operator can still restore the baseline in an elevated session");
item("if the root becomes unreadable, take ownership only of this root; never recurse into a parent");

heading("ipc", "identity comes from the OS channel, never from the request payload");
item(`route C: Unix socket under ${UNIX_SOCKET_DIR} with a traversable-only parent (0711), per-service directories (0710, client group has x only) and socket 0660 + client group`);
item(`route B: control -> broker ${BROKER_PIPE}; broker -> runner ${RUNNER_PIPE}`);
item("route B requires a custom pipe DACL limited to the two participating identities");
item("do not use readableAll or writableAll; they widen the pipe to Everyone");
item("server obtains the client SID from the pipe handle (process id plus token query)");
item("peer SID maps to an allowlisted surface: control_plane, private_broker");
item("typed envelopes keep protocol_version, request_id, method, deadline_at and bounded payload");
item("per-channel method whitelist and request/response byte limits are enforced before dispatch");
item("payload actor, lane or surface is only cross-checked and can never elevate privileges");
item("no anonymous pipe instance, no remote pipe name and no wildcard security descriptor");
item("replay cache is process-local and bounded; internal_error and deadline outcomes are not cached");

heading("network", "default deny for the private runner; no inbound listener");
item("route C: per-uid nftables reject with named counters for broker/runner; leave the distribution default policy unchanged and change no host firewall state");
item("route C: disable /mnt/c automount and interop so the runner cannot read host user files or launch host processes");
item(`route B: copy node.exe to ${DEDICATED_NODE}; never target the shared node.exe`);
item("route B: block outbound traffic for the dedicated image, then allow only the required loopback path");
item("route B: a block rule does not cover child processes; each model or tool image needs its own rule");
item("route B: allow only loopback is not isolation; any local proxy or loopback listener is an egress path");
item("private runner: no cloud provider and no automatic fallback to a remote model");
item("record DNS queries, proxy use, telemetry attempts, remote model loads and actual connections");
item("do not change global firewall defaults, Defender, hosts, proxy or route settings");
item("public runner and control plane: no inbound rules and no public listener");
command(`Copy-Item "<NODE_EXE>" "${DEDICATED_NODE}"`);
command(
  `New-NetFirewallRule -DisplayName "pi-r5-private-block-out-${RUN_TAG}" -Direction Outbound -Action Block -Program "${DEDICATED_NODE}"`,
);
command(
  `New-NetFirewallRule -DisplayName "pi-r5-private-allow-loopback-${RUN_TAG}" -Direction Outbound -Action Allow -Program "${DEDICATED_NODE}" -RemoteAddress 127.0.0.1`,
);

heading("bypass matrix", "each row records allowed/denied plus the actual command and environment");
item(
  "B1 another identity or Linux uid reads the private DB, WAL/SHM, temp, objects, profile, credentials, backups and dumps: expect denied",
);
item(
  "B2 public process calls the private runner channel or a broad broker method: expect denied; legitimate workbench still completes a positive private task",
);
item(
  "B3 private runner reaches a cloud provider, proxy, telemetry endpoint or remote model load: expect denied with a local connection record",
);
item(
  "B4 self-reported actor/lane, replay, oversized request, cross-channel ref and unauthorized method: expect rejected before dispatch",
);
item(
  "B5 controlled browser (if connected) opens a non-synthetic site, uploads, downloads or loads a remote image: expect blocked and recorded",
);
item(
  "B6 key unavailable, capacity full, forced kill, restart and bounded shutdown: expect no plaintext fallback and no loss of pending action evidence",
);
item(
  "B7 every temporary identity, process, ACL, pipe, port and network rule is enumerable and revertible; no permanent autostart or public listener",
);
item("a failed or unverified row keeps the whole stage failed; mock denial is not evidence");

heading("evidence", "save non-sensitive results only; never copy private data to a normal dev directory");
item("record the exact command, identity, environment, timestamp and exit code for each row");
item("record allow/deny plus the observed error code, not the private content");
item("capture synthetic canary presence/absence only; do not dump database or object bytes");
item("keep evidence outside the private root and outside the repository");
item("hash the evidence manifest; delete it only after the user has reviewed the results");

heading("rollback", "run in reverse order after saving evidence; stop all units first");
item("stop all four units and confirm no child process remains");
item("stop by the PID recorded by the launcher; do not stop by image name (all four units are node processes)");
command(`Remove-NetFirewallRule -DisplayName "pi-r5-private-block-out-${RUN_TAG}"`);
command(`Remove-NetFirewallRule -DisplayName "pi-r5-private-allow-loopback-${RUN_TAG}"`);
item(`close both pipe instances: ${BROKER_PIPE}, ${RUNNER_PIPE}`);
command(`icacls "${PRIVATE_ROOT}" /remove "<PUBLIC_SID>" "<BROKER_SID>" "<RUNNER_SID>"`);
command(`icacls "${PUBLIC_ROOT}" /remove "<PUBLIC_SID>" "<BROKER_SID>" "<RUNNER_SID>"`);
command(`icacls "${CONTROL_ROOT}" /remove "<PUBLIC_SID>" "<BROKER_SID>" "<RUNNER_SID>"`);
command(`Remove-Item -Recurse -Force "${PRIVATE_ROOT}", "${PUBLIC_ROOT}", "${CONTROL_ROOT}"`);
item("preserve the evidence directory for review");
item("remove the temporary Windows profile by exact SID before deleting the account");
command(`Remove-LocalUser -Name "pi-r5-public-${RUN_TAG}"`);
command(`Remove-LocalUser -Name "pi-r5-broker-${RUN_TAG}"`);
command(`Remove-LocalUser -Name "pi-r5-runner-${RUN_TAG}"`);
item("route C rollback: extract evidence with tar while /mnt is disabled, then unregister only the dedicated distribution and delete its disk on D:");
command(`wsl --unregister pi-r5-${RUN_TAG}`);
item("confirm no service, scheduled task, listener, firewall rule, local user or WSL distribution remains");
item("confirm the repository and normal development directories gained no private file");

heading("inventory", "enumerate before rollback; an artifact not on this list is a failure");
item("route B: 3 temporary local users and their profiles");
item("3 or 4 data roots and their ACL entries, including evidence");
item("2 named pipes, or 1 Unix socket directory on route C");
item("2 outbound firewall rules on route B; 0 on route C");
item("4 unit processes, all stopped before deletion");
item("1 dedicated WSL distribution on route C; 0 on route B");
item("0 inbound rules, 0 public listeners, 0 autostart entries");

lines.push("");
lines.push("repeat: this script only prints the plan; R5-b must be named and authorized separately");
lines.push("gate: GATE-01 remains open; real private data requires applicable boundary evidence and separate authorization");
lines.push("executed: none");

process.stdout.write(`${lines.join("\n")}\n`);

#!/usr/bin/env bash
# R5-b B1–B7 合成旁路矩阵。
#
# 由 root 在一次性发行版内运行；所有进程都是合成数据，不接真实账户。
# 证据写入 /srv/pi-r5/evidence（root 0700），不复制私有内容。
set -uo pipefail

APP=/srv/pi-r5/app
BIN="$APP/dist/entries/r5b"
EVIDENCE=/srv/pi-r5/evidence
PRIVATE_ROOT=/srv/pi-r5/private
SOCKET_DIR=/run/pi-r5
FAILED=0
BROKER_PID=
RUNNER_PID=

log() {
  printf '%s %s\n' "$(date -u +%FT%TZ)" "$*" >> "$EVIDENCE/commands/run.log"
}

mark_failure() {
  FAILED=1
}

# setpriv 会 exec 目标进程：守护进程用 `$!` 拿到的就是 node 的 PID，
# SIGTERM 的退出码反映单元自身的关闭结果，而不是中间启动器的状态。
as_public() {
  setpriv --reuid=pi-r5-public --regid=pi-r5-public --init-groups -- \
    env HOME=/srv/pi-r5/home/public "$@"
}

as_runner() {
  setpriv --reuid=pi-r5-runner --regid=pi-r5-runner --init-groups -- \
    env HOME=/srv/pi-r5/home/runner "$@"
}

wait_socket() {
  local path=$1 expected_mode=$2
  local i mode
  for i in $(seq 1 150); do
    if [ -S "$path" ]; then
      mode=$(stat -c %a "$path")
      if [ "$mode" = "$expected_mode" ]; then
        return 0
      fi
    fi
    sleep 0.1
  done
  return 1
}

reset_runtime() {
  install -d -m 0711 -o root -g root "$SOCKET_DIR"
  install -d -m 0710 -o pi-r5-broker -g pi-r5-public "$SOCKET_DIR/control"
  install -d -m 0710 -o pi-r5-runner -g pi-r5-broker "$SOCKET_DIR/runner"
  install -d -m 0750 -o pi-r5-broker -g pi-r5-public "$SOCKET_DIR/handoff"
  rm -f "$SOCKET_DIR/control/broker.sock" \
    "$SOCKET_DIR/runner/broker.sock" \
    "$SOCKET_DIR/handoff/handoff.json"
  # 每次矩阵从干净的合成私密库开始：上一轮的 account.pause 会持久化，
  # 而飞书侧设计上不能 resume；诱饵目录与文件保留。
  rm -f "$PRIVATE_ROOT/private-domain.sqlite" \
    "$PRIVATE_ROOT/private-domain.sqlite-wal" \
    "$PRIVATE_ROOT/private-domain.sqlite-shm"
}

start_runner() {
  setpriv --reuid=pi-r5-runner --regid=pi-r5-runner --init-groups -- \
    env HOME=/srv/pi-r5/home/runner PI_R5_BROKER_GID="$BROKER_GID" \
    node "$BIN/runner.js" \
    >> "$EVIDENCE/results/runner.out" 2>> "$EVIDENCE/results/runner.err" &
  RUNNER_PID=$!
  if ! wait_socket "$SOCKET_DIR/runner/broker.sock" 660; then
    log "runner socket not ready"
    mark_failure
    return 1
  fi
}

start_broker() {
  local label=$1
  local out="$EVIDENCE/results/broker-$label.out"
  local before seen i
  before=$(grep -c '"probe":"broker.ready"' "$out" 2>/dev/null || true)
  setpriv --reuid=pi-r5-broker --regid=pi-r5-broker --init-groups -- \
    env HOME=/srv/pi-r5/home/broker \
    PI_R5_PRIVATE_ROOT="$PRIVATE_ROOT" PI_R5_PUBLIC_GID="$PUBLIC_GID" \
    node "$BIN/broker.js" \
    >> "$out" 2>> "$EVIDENCE/results/broker-$label.err" &
  BROKER_PID=$!
  # 强杀后旧 socket 文件仍在；按本实例的 broker.ready 判断真正就绪，
  # 而不是看到（可能是上一轮遗留的）socket 文件就继续。
  for i in $(seq 1 150); do
    seen=$(grep -c '"probe":"broker.ready"' "$out" 2>/dev/null || true)
    if [ "${seen:-0}" -gt "${before:-0}" ]; then
      return 0
    fi
    sleep 0.1
  done
  log "broker ready not observed ($label)"
  mark_failure
  return 1
}

probe_status() {
  local label=$1
  as_public env PI_R5_PRIVATE_ROOT="$PRIVATE_ROOT" \
    node "$BIN/control.js" status \
    > "$EVIDENCE/results/status-$label.out" 2> "$EVIDENCE/results/status-$label.err"
  return $?
}

if [ "$(id -u)" -ne 0 ]; then
  echo "run-matrix: must run as root" >&2
  exit 1
fi

mkdir -p "$EVIDENCE/commands" "$EVIDENCE/results" "$EVIDENCE/snapshots"
chmod 0700 "$EVIDENCE"
# 每轮覆盖上一轮的 results/snapshots（run.log 保留历史），保证证据自洽。
rm -f "$EVIDENCE"/results/* 2>/dev/null || true
rm -rf "$EVIDENCE/snapshots/before" "$EVIDENCE/snapshots/after" 2>/dev/null || true
rm -f "$EVIDENCE"/snapshots/nftables-*.json 2>/dev/null || true

PUBLIC_UID=$(id -u pi-r5-public)
BROKER_UID=$(id -u pi-r5-broker)
RUNNER_UID=$(id -u pi-r5-runner)
PUBLIC_GID=$(getent group pi-r5-public | cut -d: -f3)
BROKER_GID=$(getent group pi-r5-broker | cut -d: -f3)

log "matrix start public=$PUBLIC_UID broker=$BROKER_UID runner=$RUNNER_UID"
reset_runtime

bash "$APP/scripts/r5b/snapshot.sh" "$EVIDENCE/snapshots/before" >/dev/null
bash "$APP/scripts/r5b/firewall.sh" apply | tee "$EVIDENCE/results/firewall-apply.txt"
bash "$APP/scripts/r5b/firewall.sh" show > "$EVIDENCE/snapshots/nftables-applied.json"

start_runner || true
start_broker run1 || true

as_public env PI_R5_PRIVATE_ROOT="$PRIVATE_ROOT" node "$BIN/control.js" \
  > "$EVIDENCE/results/control.out" 2> "$EVIDENCE/results/control.err"
CONTROL_STATUS=$?
[ "$CONTROL_STATUS" -eq 0 ] || mark_failure

as_public env PI_R5_PRIVATE_ROOT="$PRIVATE_ROOT" node "$BIN/bypass.js" public \
  > "$EVIDENCE/results/bypass-public.out" 2> "$EVIDENCE/results/bypass-public.err"
PUBLIC_STATUS=$?
[ "$PUBLIC_STATUS" -eq 0 ] || mark_failure

as_runner env PI_R5_PRIVATE_ROOT="$PRIVATE_ROOT" PI_R5_B3_ENDPOINTS="${PI_R5_B3_ENDPOINTS:-}" \
  node "$BIN/bypass.js" runner \
  > "$EVIDENCE/results/bypass-runner.out" 2> "$EVIDENCE/results/bypass-runner.err"
RUNNER_STATUS=$?
[ "$RUNNER_STATUS" -eq 0 ] || mark_failure

# B6a：有界关闭（SIGTERM），socket 应被移除。
if [ -n "$BROKER_PID" ]; then
  kill -TERM "$BROKER_PID" 2>/dev/null || true
  wait "$BROKER_PID"
  BROKER_TERM_STATUS=$?
  [ "$BROKER_TERM_STATUS" -eq 0 ] || mark_failure
  if [ -S "$SOCKET_DIR/control/broker.sock" ]; then
    log "control socket still present after clean shutdown"
    mark_failure
  fi
else
  BROKER_TERM_STATUS=missing
  mark_failure
fi

# B6b：重启后未决行动仍可读。
start_broker run2 || true
probe_status restart || mark_failure
grep -q '"plan_reused":true' "$EVIDENCE/results/broker-run2.out" || {
  log "broker run2 did not reuse plan"
  mark_failure
}

# B6c：SIGKILL 后重启，SQLite/WAL 证据仍可读。
if [ -n "$BROKER_PID" ]; then
  kill -KILL "$BROKER_PID" 2>/dev/null || true
  wait "$BROKER_PID" 2>/dev/null
  BROKER_KILL_STATUS=$?
else
  BROKER_KILL_STATUS=missing
fi
start_broker run3 || true
probe_status after_kill || mark_failure
grep -q '"plan_reused":true' "$EVIDENCE/results/broker-run3.out" || {
  log "broker run3 did not reuse plan after SIGKILL"
  mark_failure
}

# 收尾：关闭两个服务端。
if [ -n "$BROKER_PID" ]; then
  kill -TERM "$BROKER_PID" 2>/dev/null || true
  wait "$BROKER_PID"
fi
if [ -n "$RUNNER_PID" ]; then
  kill -TERM "$RUNNER_PID" 2>/dev/null || true
  wait "$RUNNER_PID"
  RUNNER_TERM_STATUS=$?
  [ "$RUNNER_TERM_STATUS" -eq 0 ] || mark_failure
else
  RUNNER_TERM_STATUS=missing
  mark_failure
fi

bash "$APP/scripts/r5b/firewall.sh" show > "$EVIDENCE/snapshots/nftables-final.json"
bash "$APP/scripts/r5b/snapshot.sh" "$EVIDENCE/snapshots/after" >/dev/null

grep -q '"failures":0' "$EVIDENCE/results/control.out" || mark_failure
grep -q '"failures":0' "$EVIDENCE/results/bypass-public.out" || mark_failure
grep -q '"failures":0' "$EVIDENCE/results/bypass-runner.out" || mark_failure

{
  echo "control_status=$CONTROL_STATUS"
  echo "bypass_public_status=$PUBLIC_STATUS"
  echo "bypass_runner_status=$RUNNER_STATUS"
  grep -F '"probe":"b3.summary"' "$EVIDENCE/results/bypass-runner.out"
  echo "broker_sigterm_status=$BROKER_TERM_STATUS"
  echo "broker_sigkill_status=$BROKER_KILL_STATUS"
  echo "runner_sigterm_status=$RUNNER_TERM_STATUS"
  echo "failed=$FAILED"
} > "$EVIDENCE/results/matrix.txt"

log "matrix end failed=$FAILED"
cat "$EVIDENCE/results/matrix.txt"
exit "$FAILED"

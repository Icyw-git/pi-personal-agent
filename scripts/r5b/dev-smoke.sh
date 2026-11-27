#!/usr/bin/env bash
# 开发期快速联调：不启防火墙，只验证跨 uid socket、正向调用与 public 侧拒绝。
# 正式矩阵请用 run-matrix.sh。
set -uo pipefail

BIN=/srv/pi-r5/app/dist/entries/r5b
SOCK=/run/pi-r5
PRIVATE=/srv/pi-r5/private

mkdir -p "$SOCK"
chmod 0711 "$SOCK"
install -d -m 0710 -o pi-r5-broker -g pi-r5-public "$SOCK/control"
install -d -m 0710 -o pi-r5-runner -g pi-r5-broker "$SOCK/runner"
install -d -m 0750 -o pi-r5-broker -g pi-r5-public "$SOCK/handoff"
rm -f "$SOCK/control/broker.sock" "$SOCK/runner/broker.sock" "$SOCK/handoff/handoff.json"
# 快速联调也从未被暂停的合成账户开始（上一轮探针会持久化 account.pause）。
rm -f "$PRIVATE"/private-domain.sqlite \
  "$PRIVATE"/private-domain.sqlite-wal \
  "$PRIVATE"/private-domain.sqlite-shm

PUBLIC_GID=$(getent group pi-r5-public | cut -d: -f3)
BROKER_GID=$(getent group pi-r5-broker | cut -d: -f3)

# setpriv 会 exec 目标进程，$! 即 node 的 PID，SIGTERM 退出码反映单元本身。
setpriv --reuid=pi-r5-runner --regid=pi-r5-runner --init-groups -- \
  env HOME=/srv/pi-r5/home/runner \
  PI_R5_BROKER_GID="$BROKER_GID" node "$BIN/runner.js" \
  > /tmp/runner.out 2>/tmp/runner.err &
RUNNER_PID=$!
for _ in $(seq 1 100); do
  [ -S "$SOCK/runner/broker.sock" ] && break
  sleep 0.1
done
ls -l "$SOCK"

setpriv --reuid=pi-r5-broker --regid=pi-r5-broker --init-groups -- \
  env HOME=/srv/pi-r5/home/broker \
  PI_R5_PRIVATE_ROOT="$PRIVATE" PI_R5_PUBLIC_GID="$PUBLIC_GID" node "$BIN/broker.js" \
  > /tmp/broker.out 2>/tmp/broker.err &
BROKER_PID=$!
for _ in $(seq 1 100); do
  [ -S "$SOCK/control/broker.sock" ] && break
  sleep 0.1
done
ls -l "$SOCK"

setpriv --reuid=pi-r5-public --regid=pi-r5-public --init-groups -- \
  env HOME=/srv/pi-r5/home/public \
  PI_R5_PRIVATE_ROOT="$PRIVATE" node "$BIN/control.js"
echo "control_exit=$?"

setpriv --reuid=pi-r5-public --regid=pi-r5-public --init-groups -- \
  env HOME=/srv/pi-r5/home/public \
  PI_R5_PRIVATE_ROOT="$PRIVATE" node "$BIN/bypass.js" public
echo "bypass_public_exit=$?"

kill -TERM "$BROKER_PID" 2>/dev/null || true
wait "$BROKER_PID"
echo "broker_exit=$?"
cat /tmp/broker.out

kill -TERM "$RUNNER_PID" 2>/dev/null || true
wait "$RUNNER_PID"
echo "runner_exit=$?"
cat /tmp/runner.out

echo "--- stderr ---"
tail -n 20 /tmp/broker.err /tmp/runner.err

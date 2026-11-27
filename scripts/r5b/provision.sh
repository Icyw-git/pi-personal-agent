#!/usr/bin/env bash
# R5-b 一次性 WSL 发行版内的最小加固与目录准备。
#
# 必须由 root 在专用发行版（pi-r5-20261114a）内运行。幂等：重复运行不会
# 重建已有用户，也不会改动现有 Ubuntu-26.04。不安装服务、不写自启动。
set -euo pipefail

APP_ROOT=/srv/pi-r5/app
PRIVATE_ROOT=/srv/pi-r5/private
HOME_ROOT=/srv/pi-r5/home
EVIDENCE_ROOT=/srv/pi-r5/evidence
SOCKET_DIR=/run/pi-r5

PUBLIC_USER=pi-r5-public
BROKER_USER=pi-r5-broker
RUNNER_USER=pi-r5-runner

require_root() {
  if [ "$(id -u)" -ne 0 ]; then
    echo "provision: must run as root" >&2
    exit 1
  fi
}

ensure_user() {
  local name=$1
  if id -u "$name" >/dev/null 2>&1; then
    return
  fi
  useradd --system --user-group --no-create-home \
    --home-dir "/nonexistent" --shell /usr/sbin/nologin "$name"
}

ensure_dirs() {
  install -d -m 0711 -o root -g root /srv/pi-r5
  install -d -m 0755 -o root -g root "$APP_ROOT"
  install -d -m 0700 -o "$BROKER_USER" -g "$BROKER_USER" "$PRIVATE_ROOT"
  install -d -m 0700 -o root -g root "$HOME_ROOT"
  install -d -m 0700 -o "$PUBLIC_USER" -g "$PUBLIC_USER" "$HOME_ROOT/public"
  install -d -m 0700 -o "$BROKER_USER" -g "$BROKER_USER" "$HOME_ROOT/broker"
  install -d -m 0700 -o "$RUNNER_USER" -g "$RUNNER_USER" "$HOME_ROOT/runner"
  install -d -m 0700 -o root -g root "$EVIDENCE_ROOT"
  install -d -m 0711 -o root -g root "$SOCKET_DIR"
  # 目录只给客户端组 x（可穿越不可列举/替换）；socket 文件 0660 由服务端 chgrp。
  install -d -m 0710 -o "$BROKER_USER" -g "$PUBLIC_USER" "$SOCKET_DIR/control"
  install -d -m 0710 -o "$RUNNER_USER" -g "$BROKER_USER" "$SOCKET_DIR/runner"
  install -d -m 0750 -o "$BROKER_USER" -g "$PUBLIC_USER" "$SOCKET_DIR/handoff"
}

# 合成诱饵：只用于验证“其他 uid 读不到”，内容全部是 canary，不含真实数据。
ensure_decoys() {
  local dir
  for dir in objects profile credentials backups dumps; do
    install -d -m 0700 -o "$BROKER_USER" -g "$BROKER_USER" "$PRIVATE_ROOT/$dir"
  done
  write_decoy objects/canary.txt "CANARY-R5B-FILE-OBJECT"
  write_decoy profile/device.json '{"canary":"CANARY-R5B-FILE-PROFILE"}'
  write_decoy credentials/key.bin "CANARY-R5B-FILE-KEY"
  write_decoy backups/r5b.tar "CANARY-R5B-FILE-BACKUP"
  write_decoy dumps/r5b.dmp "CANARY-R5B-FILE-DUMP"
}

write_decoy() {
  local rel=$1
  local content=$2
  printf '%s' "$content" > "$PRIVATE_ROOT/$rel"
  chown "$BROKER_USER:$BROKER_USER" "$PRIVATE_ROOT/$rel"
  chmod 0600 "$PRIVATE_ROOT/$rel"
}

main() {
  require_root
  ensure_user "$PUBLIC_USER"
  ensure_user "$BROKER_USER"
  ensure_user "$RUNNER_USER"
  # 服务端需要能把自己创建的 socket chgrp 给对端组。
  usermod -aG "$PUBLIC_USER" "$BROKER_USER"
  usermod -aG "$BROKER_USER" "$RUNNER_USER"
  ensure_dirs
  ensure_decoys
  echo "provision: users, directories and synthetic decoys ready"
  id "$PUBLIC_USER"
  id "$BROKER_USER"
  id "$RUNNER_USER"
}

main "$@"

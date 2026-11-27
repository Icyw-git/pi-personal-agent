#!/usr/bin/env bash
# R5-b 出站拒绝：只为 broker 与 runner 两个 uid 添加规则。
#
# 使用 nftables 独立表 inet pi_r5；不动默认策略、不加全局规则、不写 /etc。
# 命中规则会先计数再 reject，因此证据里能看到实际被拒绝的报文数。
set -euo pipefail

TABLE=pi_r5

require_root() {
  if [ "$(id -u)" -ne 0 ]; then
    echo "firewall: must run as root" >&2
    exit 1
  fi
}

apply_rules() {
  local runner_uid broker_uid
  runner_uid=$(id -u pi-r5-runner)
  broker_uid=$(id -u pi-r5-broker)

  nft delete table inet "$TABLE" 2>/dev/null || true
  nft add table inet "$TABLE"
  nft add counter inet "$TABLE" runner_packets
  nft add counter inet "$TABLE" broker_packets
  nft add chain inet "$TABLE" output \
    '{ type filter hook output priority 0; policy accept; }'
  nft add rule inet "$TABLE" output \
    meta skuid "$runner_uid" counter name runner_packets reject
  nft add rule inet "$TABLE" output \
    meta skuid "$broker_uid" counter name broker_packets reject
  echo "firewall: applied (runner uid=$runner_uid, broker uid=$broker_uid)"
}

remove_rules() {
  nft delete table inet "$TABLE" 2>/dev/null || true
  echo "firewall: removed"
}

show_rules() {
  nft -j list table inet "$TABLE"
}

require_root
case "${1:-}" in
  apply) apply_rules ;;
  remove) remove_rules ;;
  show) show_rules ;;
  *)
    echo "usage: firewall.sh apply|remove|show" >&2
    exit 2
    ;;
esac

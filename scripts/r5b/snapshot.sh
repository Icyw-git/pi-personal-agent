#!/usr/bin/env bash
# 采集可枚举/可回退证据：用户、组、权限、socket、监听、规则、进程与自启动。
# 用法：snapshot.sh <output-dir>
set -euo pipefail

OUT=${1:?output directory required}
mkdir -p "$OUT"

{
  date -u +%FT%TZ
  id
  uname -a
} > "$OUT/host.txt"

getent passwd | awk -F: '$1 ~ /^pi-r5-/ {print}' > "$OUT/users.txt"
getent group | awk -F: '$1 ~ /^pi-r5-/ {print}' > "$OUT/groups.txt"

{
  stat -c '%U %G %a %n' /srv/pi-r5 2>/dev/null || true
  stat -c '%U %G %a %n' /srv/pi-r5/* 2>/dev/null || true
  stat -c '%U %G %a %n' /srv/pi-r5/home/* 2>/dev/null || true
  stat -c '%U %G %a %n' /run/pi-r5 2>/dev/null || true
  stat -c '%U %G %a %n' /run/pi-r5/* 2>/dev/null || true
} > "$OUT/permissions.txt"

if command -v ss >/dev/null 2>&1; then
  ss -xlpn > "$OUT/unix-sockets.txt" 2>/dev/null || true
  ss -tlnp > "$OUT/tcp-listeners.txt" 2>/dev/null || true
else
  cat /proc/net/unix > "$OUT/unix-sockets.txt" 2>/dev/null || true
  cat /proc/net/tcp > "$OUT/tcp-listeners.txt" 2>/dev/null || true
fi

nft list ruleset > "$OUT/nftables.txt" 2>/dev/null || true

ps -eo pid,user,args | grep -E 'r5b/(runner|broker|control|bypass)' \
  | grep -v grep > "$OUT/processes.txt" || true

{
  systemctl list-unit-files 2>/dev/null | grep -i 'pi-r5' || true
  ls /etc/systemd/system 2>/dev/null | grep -i 'pi-r5' || true
  crontab -l 2>/dev/null | grep -i 'pi-r5' || true
} > "$OUT/autostart.txt"

mount | grep -E '/mnt/(c|d)' > "$OUT/mounts.txt" || true

{
  echo '# /etc/wsl.conf'
  cat /etc/wsl.conf 2>/dev/null || true
  echo '# PATH'
  printf '%s\n' "$PATH"
  echo '# /mnt entries'
  ls -A /mnt 2>/dev/null || true
} > "$OUT/wsl-config.txt"

echo "snapshot: written to $OUT"

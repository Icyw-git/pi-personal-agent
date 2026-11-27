#!/usr/bin/env bash
# 关闭 /mnt/c 与 /mnt/d 自动挂载、Windows interop 和 Path 注入。
#
# 生效需要从 Windows 执行 `wsl --terminate pi-r5-20261114a` 后重新进入。
# 只改这个一次性发行版的 /etc/wsl.conf，不影响 Ubuntu-26.04。
set -euo pipefail

if [ "$(id -u)" -ne 0 ]; then
  echo "harden: must run as root" >&2
  exit 1
fi

cat > /etc/wsl.conf <<'EOF'
[boot]
systemd=true

[automount]
enabled = false

[interop]
enabled = false
appendWindowsPath = false
EOF

chmod 0644 /etc/wsl.conf
echo "harden: /etc/wsl.conf written; terminate the distro to apply"
cat /etc/wsl.conf

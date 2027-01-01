#!/usr/bin/env bash
# Cleanly uninstall Agent App Hub services. App repos & data in /srv/agent-app-hub are preserved
# unless --purge-data is passed.
set -euo pipefail

PURGE_DATA=0
for arg in "$@"; do
  case "$arg" in
    --purge-data) PURGE_DATA=1 ;;
    -h|--help)
      echo "Usage: sudo bash uninstall.sh [--purge-data]"
      exit 0
      ;;
  esac
done

if [[ "${EUID}" -ne 0 ]]; then
  echo "Run as root: sudo bash uninstall.sh" >&2
  exit 1
fi

UNITS=(
  agent-app-hub.service
  agent-app-hub-caddy.service
  agent-app-hub-coredns.service
  agent-app-hub-identity.service
  agent-app-hub-share.service
  agent-app-hub-sqld.service
  agent-app-hub-sqld-backup.timer
  agent-app-hub-sqld-backup.service
  agent-app-hub-mysql.service
  agent-app-hub-mysql-backup.timer
  agent-app-hub-mysql-backup.service
  agent-app-hub-zram.service
)

for u in "${UNITS[@]}"; do
  systemctl disable --now "$u" 2>/dev/null || true
  rm -f "/etc/systemd/system/$u"
done
systemctl daemon-reload

rm -rf /opt/agent-app-hub /usr/local/bin/agent-app-hub /usr/local/bin/agent-app-hub-release \
  /usr/local/libexec/agent-app-hub-share /usr/local/bin/agent-app-hub-sqld-backup \
  /etc/tmpfiles.d/agent-app-hub-share.conf

if [[ "$PURGE_DATA" == "1" ]]; then
  rm -rf /srv/agent-app-hub /srv/agent-app-hub-edge /srv/agent-app-hub-sqld /etc/agent-app-hub
  echo "Agent App Hub and all host data removed."
else
  echo "Agent App Hub services removed. Your apps & data remain intact in /srv/agent-app-hub and /srv/agent-app-hub-sqld."
fi

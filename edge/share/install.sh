#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

CONFIG_ENV="${AGENT_APP_HUB_CONFIG_ENV:-/etc/agent-app-hub/config.env}"
FUNNEL_KEY_PATH="${AGENT_APP_HUB_FUNNEL_KEY_PATH:-/etc/agent-app-hub/funnel-key}"
AGENT_APP_HUB_ROOT="${AGENT_APP_HUB_ROOT:-/srv/agent-app-hub}"

if ! id -u agent-app-hub-share >/dev/null 2>&1; then
    useradd --system --user-group --no-create-home --shell /usr/sbin/nologin agent-app-hub-share
fi
install -d -m 0700 "$(dirname "$FUNNEL_KEY_PATH")"
echo 'd /run/agent-app-hub-share 0710 agent-app-hub-share agent-app-hub-share -' >/etc/tmpfiles.d/agent-app-hub-share.conf
systemd-tmpfiles --create /etc/tmpfiles.d/agent-app-hub-share.conf
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
CGO_ENABLED=0 GOCACHE="${GOCACHE:-$tmp/gocache}" go build -trimpath -buildvcs=false -o "$tmp/agent-app-hub-share" .
install -D -m 0755 "$tmp/agent-app-hub-share" /usr/local/libexec/agent-app-hub-share

cat <<EOF >/etc/systemd/system/agent-app-hub-share.service
[Unit]
Description=Agent App Hub ephemeral guest links (Tailscale Funnel)
After=network-online.target agent-app-hub.service
ConditionPathExists=${FUNNEL_KEY_PATH}

[Service]
User=agent-app-hub-share
Group=agent-app-hub-share
EnvironmentFile=-${CONFIG_ENV}
ExecStart=/usr/local/libexec/agent-app-hub-share
LoadCredential=funnel-key:${FUNNEL_KEY_PATH}
UMask=0077
PrivateTmp=true
PrivateDevices=true
ProtectSystem=strict
ProtectHome=true
NoNewPrivileges=true
ProtectKernelTunables=true
ProtectKernelModules=true
ProtectControlGroups=true
ReadWritePaths=/run/agent-app-hub-share
InaccessiblePaths=-/run/tailscale -${AGENT_APP_HUB_ROOT}/.env -${AGENT_APP_HUB_ROOT}/data
Restart=on-failure
RestartSec=5
TimeoutStopSec=8
KillMode=control-group

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable agent-app-hub-share.service
if [[ -s "$FUNNEL_KEY_PATH" ]]; then
    chmod 0600 "$FUNNEL_KEY_PATH"
    chown root:root "$FUNNEL_KEY_PATH"
    systemctl start agent-app-hub-share.service
else
    systemctl stop agent-app-hub-share.service 2>/dev/null || true
fi

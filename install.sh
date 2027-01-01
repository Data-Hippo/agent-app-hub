#!/usr/bin/env bash
# Agent App Hub 1-command installer for Ubuntu 22.04+/24.04+ and Debian 12+.
# Supports interactive feature selection OR fully non-interactive 1-click installs.
#
# Quick start:
#   curl -fsSL https://raw.githubusercontent.com/Data-Hippo/agent-app-hub/main/install.sh | sudo bash
#
# Non-interactive lean example (core apps hub only, no optional plugins):
#   curl -fsSL https://raw.githubusercontent.com/Data-Hippo/agent-app-hub/main/install.sh | sudo bash -s -- \
#     --yes --lean --mode path --tailscale-auth-key "$TAILSCALE_AUTH_KEY"
#
# Non-interactive full / custom plugins example:
#   curl -fsSL https://raw.githubusercontent.com/Data-Hippo/agent-app-hub/main/install.sh | sudo bash -s -- \
#     --yes --mode subdomain --domain apps.example.com --cloudflare-token "$CF_API_TOKEN" \
#     --db turso --with-herdr --no-agents --with-share --no-backups
set -euo pipefail

export DEBIAN_FRONTEND=noninteractive
export HOME="${HOME:-/root}"

SOURCE_REPO="${AGENT_APP_HUB_SOURCE_REPO:-Data-Hippo/agent-app-hub}"
SOURCE_REF="${AGENT_APP_HUB_SOURCE_REF:-main}"
INSTALL_DIR="/opt/agent-app-hub"
AGENT_APP_HUB_ROOT="${AGENT_APP_HUB_ROOT:-/srv/agent-app-hub}"
CONFIG_DIR="/etc/agent-app-hub"
CONFIG_FILE="${CONFIG_DIR}/config.env"

NON_INTERACTIVE="${AGENT_APP_HUB_NON_INTERACTIVE:-0}"
ROUTING_MODE="${AGENT_APP_HUB_ROUTING_MODE:-}"
DOMAIN="${AGENT_APP_HUB_DOMAIN:-}"
BRAND_NAME="${AGENT_APP_HUB_BRAND_NAME:-Agent App Hub}"
ALLOWED_USERS="${AGENT_APP_HUB_ALLOWED_USERS:-*}"
AGENT_TAG="${AGENT_APP_HUB_AGENT_TAG:-tag:agent-app-hub-agent}"
SHARE_TAG="${AGENT_APP_HUB_SHARE_TAG:-tag:agent-app-hub-share}"
CATALOG_REPO="${AGENT_APP_HUB_CATALOG_REPO:-}"

TAILSCALE_AUTH_KEY="${TAILSCALE_AUTH_KEY:-}"
CF_API_TOKEN="${CF_API_TOKEN:-}"
FUNNEL_KEY="${AGENT_APP_HUB_FUNNEL_KEY:-}"

DB_BACKEND="${AGENT_APP_HUB_DB_BACKEND:-}"
FEATURE_HERDR="${AGENT_APP_HUB_FEATURE_HERDR:-}"
FEATURE_AGENTS="${AGENT_APP_HUB_FEATURE_AGENTS:-}"
FEATURE_SHARE="${AGENT_APP_HUB_FEATURE_SHARE:-}"
FEATURE_BACKUPS="${AGENT_APP_HUB_FEATURE_BACKUPS:-}"
FEATURE_AGENT_API="${AGENT_APP_HUB_FEATURE_AGENT_API:-}"
FEATURE_ZRAM="${AGENT_APP_HUB_FEATURE_ZRAM:-}"

BACKUP_S3_BUCKET="${AGENT_APP_HUB_BACKUP_S3_BUCKET:-}"
BACKUP_S3_ENDPOINT="${AGENT_APP_HUB_BACKUP_S3_ENDPOINT:-}"
BACKUP_LOCAL_DIR="${AGENT_APP_HUB_BACKUP_LOCAL_DIR:-/srv/agent-app-hub/backups}"

usage() {
  cat <<'EOF'
Agent App Hub Installer: Private Tailscale apps hub, Herdr terminal, Turso/MySQL DBs & 72h Funnel sharing

Usage:
  sudo bash install.sh [OPTIONS]

General options:
  -y, --yes, --non-interactive     Skip interactive prompts; use flags/env vars/defaults
  --mode <subdomain|path>          URL routing mode (default: subdomain; use path for *.ts.net)
  --domain <hostname>              Hub domain (e.g. apps.example.com; auto-detected in path mode)
  --brand <name>                   Header brand name (default: Agent App Hub)
  --allowed-users <*|emails>       Tailnet humans allowed ('*' or comma-separated emails)
  --catalog-repo <git-url>         Optional Git repo URL to clone as the app catalog
  --tailscale-auth-key <key>       Optional Tailscale auth key for unattended tailscale up
  --cloudflare-token <token>       Cloudflare DNS-01 API token (subdomain mode)
  --funnel-key <key>               Reusable ephemeral Tailscale Funnel key (tag:agent-app-hub-share)
  --source-repo <owner/repo>       Source repo (default: Data-Hippo/agent-app-hub)
  --source-ref <ref>               Git branch/tag (default: main)

Presets & Plugin / Feature flags (each plugin supports --with-<name> and --no-<name>):
  --lean                           Minimal core install (no Herdr, no DB server, no Funnel share, no backups)
  --db <turso|mysql|none>          Database plugin (default: turso; optional mysql or none)
  --with-turso / --no-turso        Shorthand for --db turso / --db none
  --with-mysql                     Shorthand for --db mysql
  --with-herdr / --no-herdr        Multiplayer browser Herdr terminal (default: on)
  --with-agents / --no-agents      Install AI coding CLIs (claude, codex, agy) in Herdr (default: off)
  --with-share / --no-share        72-hour public Tailscale Funnel guest links (default: on)
  --with-backups / --no-backups    Periodic hot database backups (default: off)
  --backup-s3-bucket <name>        Optional S3/R2 bucket for backups (default: local disk)
  --backup-s3-endpoint <url>       Optional S3-compatible endpoint URL (e.g. Cloudflare R2)
  --with-agent-api / --no-agent-api  Allow tagged remote agent API access (default: on)
  --with-zram / --no-zram          Configure 2 GiB zstd zram swap for small VPS hosts (default: on)
  -h, --help                       Show this help
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    -y|--yes|--non-interactive) NON_INTERACTIVE=1; shift ;;
    --mode) ROUTING_MODE="$2"; shift 2 ;;
    --domain) DOMAIN="$2"; shift 2 ;;
    --brand) BRAND_NAME="$2"; shift 2 ;;
    --allowed-users) ALLOWED_USERS="$2"; shift 2 ;;
    --agent-tag) AGENT_TAG="$2"; shift 2 ;;
    --share-tag) SHARE_TAG="$2"; shift 2 ;;
    --catalog-repo) CATALOG_REPO="$2"; shift 2 ;;
    --tailscale-auth-key) TAILSCALE_AUTH_KEY="$2"; shift 2 ;;
    --cloudflare-token) CF_API_TOKEN="$2"; shift 2 ;;
    --funnel-key) FUNNEL_KEY="$2"; shift 2 ;;
    --source-repo) SOURCE_REPO="$2"; shift 2 ;;
    --source-ref) SOURCE_REF="$2"; shift 2 ;;
    --lean)
      DB_BACKEND="${DB_BACKEND:-none}"
      FEATURE_HERDR="${FEATURE_HERDR:-false}"
      FEATURE_AGENTS="${FEATURE_AGENTS:-false}"
      FEATURE_SHARE="${FEATURE_SHARE:-false}"
      FEATURE_BACKUPS="${FEATURE_BACKUPS:-false}"
      FEATURE_AGENT_API="${FEATURE_AGENT_API:-false}"
      shift ;;
    --db) DB_BACKEND="$2"; shift 2 ;;
    --with-herdr) FEATURE_HERDR=true; shift ;;
    --no-herdr) FEATURE_HERDR=false; shift ;;
    --with-agents) FEATURE_AGENTS=true; shift ;;
    --no-agents) FEATURE_AGENTS=false; shift ;;
    --with-turso) DB_BACKEND=turso; shift ;;
    --no-turso) DB_BACKEND=none; shift ;;
    --with-mysql) DB_BACKEND=mysql; shift ;;
    --with-share) FEATURE_SHARE=true; shift ;;
    --no-share) FEATURE_SHARE=false; shift ;;
    --with-backups) FEATURE_BACKUPS=true; shift ;;
    --no-backups) FEATURE_BACKUPS=false; shift ;;
    --backup-s3-bucket) BACKUP_S3_BUCKET="$2"; FEATURE_BACKUPS=true; shift 2 ;;
    --backup-s3-endpoint) BACKUP_S3_ENDPOINT="$2"; shift 2 ;;
    --with-agent-api) FEATURE_AGENT_API=true; shift ;;
    --no-agent-api) FEATURE_AGENT_API=false; shift ;;
    --with-zram) FEATURE_ZRAM=true; shift ;;
    --no-zram) FEATURE_ZRAM=false; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown option: $1" >&2; usage; exit 1 ;;
  esac
done

if [[ "${EUID}" -ne 0 ]]; then
  echo "Please run as root (e.g. sudo bash install.sh)" >&2
  exit 1
fi

is_tty() {
  [[ "${NON_INTERACTIVE}" != "1" ]] && [[ -t 0 || -r /dev/tty ]]
}

prompt_text() {
  local label="$1" default="$2" var_name="$3" secret="${4:-0}" reply=""
  if ! is_tty; then
    printf -v "$var_name" '%s' "$default"
    return
  fi
  if [[ "$secret" == "1" ]]; then
    read -r -s -p "${label}${default:+ [configured]}: " reply </dev/tty || true
    echo "" >/dev/tty
  else
    read -r -p "${label} [${default}]: " reply </dev/tty || true
  fi
  printf -v "$var_name" '%s' "${reply:-$default}"
}

prompt_bool() {
  local label="$1" default="$2" current="$3" var_name="$4" reply="" hint="[Y/n]"
  if [[ -n "$current" ]]; then
    printf -v "$var_name" '%s' "$current"
    return
  fi
  if ! is_tty; then
    printf -v "$var_name" '%s' "$default"
    return
  fi
  [[ "$default" == "false" ]] && hint="[y/N]"
  read -r -p "${label} ${hint}: " reply </dev/tty || true
  case "${reply,,}" in
    y|yes|true|1) printf -v "$var_name" '%s' "true" ;;
    n|no|false|0) printf -v "$var_name" '%s' "false" ;;
    "") printf -v "$var_name" '%s' "$default" ;;
    *) printf -v "$var_name" '%s' "$default" ;;
  esac
}

# ── Interactive Feature & Setup Wizard ───────────────────────────────────────
if is_tty; then
  echo ""
  echo "🚀 Agent App Hub Interactive Setup (pass --yes to skip prompts)"
  echo "------------------------------------------------------------"
fi

if [[ -z "$ROUTING_MODE" ]]; then
  if is_tty; then
    echo "URL Mode:"
    echo "  1) subdomain: Custom wildcard domain (e.g. apps.example.com + *.apps.example.com, Cloudflare DNS-01)"
    echo "  2) path:      Zero-domain Tailscale MagicDNS (https://<host>.<tailnet>.ts.net/s/<app>/)"
    prompt_text "Choose routing mode (1=subdomain, 2=path)" "subdomain" ROUTING_MODE
  else
    ROUTING_MODE="subdomain"
  fi
fi

case "${ROUTING_MODE,,}" in
  1|subdomain) ROUTING_MODE="subdomain" ;;
  2|path) ROUTING_MODE="path" ;;
  *)
    echo "Invalid routing mode: $ROUTING_MODE (expected subdomain or path)" >&2
    exit 1
    ;;
esac

if [[ -z "$DOMAIN" && "$ROUTING_MODE" == "subdomain" ]]; then
  prompt_text "Hub domain (e.g. apps.example.com)" "apps.example.com" DOMAIN
fi

prompt_text "Brand display name" "$BRAND_NAME" BRAND_NAME
prompt_text "Allowed tailnet users ('*' = all tailnet humans, or comma-separated emails)" "$ALLOWED_USERS" ALLOWED_USERS

if is_tty; then
  echo ""
  echo "Plugin & feature selection (pick lean core or mix-and-match plugins):"
fi
if [[ -z "$DB_BACKEND" ]]; then
  if is_tty; then
    echo "Database plugin:"
    echo "  turso: Self-hosted libsql-server/sqld with per-app Ed25519 JWTs (default, lightweight)"
    echo "  mysql: Self-hosted MySQL 8.4 LTS with per-app databases & users"
    echo "  none:  Lean mode (no managed DB server; use local files or external DBs)"
    prompt_text "Database backend (turso/mysql/none)" "turso" DB_BACKEND
  else
    DB_BACKEND="turso"
  fi
fi
if [[ "$DB_BACKEND" != "turso" && "$DB_BACKEND" != "mysql" && "$DB_BACKEND" != "none" ]]; then
  echo "Invalid database backend: $DB_BACKEND (expected turso, mysql, or none)" >&2
  exit 1
fi
prompt_bool "Enable Shared Herdr browser terminal?" "true" "$FEATURE_HERDR" FEATURE_HERDR
if [[ "$FEATURE_HERDR" == "true" ]]; then
  prompt_bool "  Install AI coding CLIs inside Herdr (claude, codex, agy)?" "false" "$FEATURE_AGENTS" FEATURE_AGENTS
else
  FEATURE_AGENTS="false"
fi
if [[ "$DB_BACKEND" != "none" ]]; then
  prompt_bool "Enable periodic hot database backups (${DB_BACKEND})?" "false" "$FEATURE_BACKUPS" FEATURE_BACKUPS
else
  FEATURE_BACKUPS="false"
fi
prompt_bool "Enable 72-hour public Tailscale Funnel guest sharing?" "true" "$FEATURE_SHARE" FEATURE_SHARE
prompt_bool "Enable remote Agent Platform API (tagged Tailscale automation)?" "true" "$FEATURE_AGENT_API" FEATURE_AGENT_API
prompt_bool "Enable 2 GiB zstd zram swap (recommended for 1-2 GB RAM VPS)?" "true" "$FEATURE_ZRAM" FEATURE_ZRAM

if [[ "$ROUTING_MODE" == "subdomain" && -z "$CF_API_TOKEN" && ! -s /srv/agent-app-hub-edge/private/cloudflare-token ]]; then
  prompt_text "Cloudflare API Token (Zone:DNS:Edit for ${DOMAIN})" "" CF_API_TOKEN 1
fi

if [[ "$ROUTING_MODE" == "subdomain" && -z "$CF_API_TOKEN" && ! -s /srv/agent-app-hub-edge/private/cloudflare-token ]]; then
  echo "ERROR: Subdomain mode requires a Cloudflare API token (--cloudflare-token or CF_API_TOKEN). For zero-domain setup without Cloudflare, use --mode path." >&2
  exit 1
fi

if [[ "$FEATURE_SHARE" == "true" && -z "$FUNNEL_KEY" && ! -s "${CONFIG_DIR}/funnel-key" ]] && is_tty; then
  prompt_text "Optional Tailscale Funnel auth key (${SHARE_TAG}, Enter to configure later)" "" FUNNEL_KEY 1
fi

if [[ "$FEATURE_BACKUPS" == "true" && -z "$BACKUP_S3_BUCKET" ]] && is_tty; then
  prompt_text "Optional S3/R2 backup bucket (Enter for local disk ${BACKUP_LOCAL_DIR})" "" BACKUP_S3_BUCKET
fi

echo ""
echo "=== Agent App Hub Install Summary ==="
echo "  Routing mode : ${ROUTING_MODE}"
echo "  Domain       : ${DOMAIN:-(auto-detect from Tailscale MagicDNS)}"
echo "  Allowed users: ${ALLOWED_USERS}"
echo "  Database     : ${DB_BACKEND}"
echo "  Plugins      : herdr=${FEATURE_HERDR} agents=${FEATURE_AGENTS} share=${FEATURE_SHARE} backups=${FEATURE_BACKUPS} agent-api=${FEATURE_AGENT_API} zram=${FEATURE_ZRAM}"
echo ""

if is_tty; then
  CONFIRM=""
  prompt_bool "Proceed with installation?" "true" "" CONFIRM
  if [[ "$CONFIRM" != "true" ]]; then
    echo "Cancelled."
    exit 0
  fi
fi

# ── 1. Optional 2 GiB zstd zram swap ─────────────────────────────────────────
if [[ "$FEATURE_ZRAM" == "true" ]]; then
  cat <<'EOF' > /etc/systemd/system/agent-app-hub-zram.service
[Unit]
Description=2 GiB zstd zram swap for Agent App Hub
DefaultDependencies=no
After=systemd-modules-load.service
Before=swap.target shutdown.target
Conflicts=shutdown.target

[Service]
Type=oneshot
RemainAfterExit=yes
ExecStartPre=/usr/sbin/modprobe zram
ExecStartPre=-/usr/sbin/swapoff /dev/zram0
ExecStart=/bin/sh -c 'test -b /dev/zram0 || cat /sys/class/zram-control/hot_add >/dev/null; echo 1 > /sys/block/zram0/reset 2>/dev/null || true; echo zstd > /sys/block/zram0/comp_algorithm; echo 2147483648 > /sys/block/zram0/disksize; echo 1073741824 > /sys/block/zram0/mem_limit'
ExecStart=/usr/sbin/mkswap -q /dev/zram0
ExecStart=/usr/sbin/swapon --priority 100 /dev/zram0
ExecStop=/usr/sbin/swapoff /dev/zram0
ExecStop=/bin/sh -c 'echo 1 > /sys/block/zram0/reset'

[Install]
WantedBy=swap.target
EOF
  systemctl daemon-reload
  systemctl enable --now agent-app-hub-zram.service || true
fi

# ── 2. Base system packages ──────────────────────────────────────────────────
echo "==> Installing system dependencies..."
apt-get update -qq
PKGS=(ca-certificates curl git unzip jq openssl python3 python3-venv docker.io)
if [[ "$FEATURE_SHARE" == "true" ]]; then
  PKGS+=(golang-go)
fi
apt-get install -y -qq "${PKGS[@]}"
systemctl enable --now docker

if ! command -v tailscale >/dev/null 2>&1; then
  echo "==> Installing Tailscale..."
  curl -fsSL https://tailscale.com/install.sh | sh
fi
systemctl enable --now tailscaled

# Connect Tailscale if not yet authenticated
if ! tailscale ip -4 >/dev/null 2>&1; then
  if [[ -n "$TAILSCALE_AUTH_KEY" ]]; then
    echo "==> Connecting Tailscale with provided auth key..."
    tailscale up --auth-key="$TAILSCALE_AUTH_KEY" --accept-dns=false
  elif is_tty; then
    echo "==> Authenticate this server with Tailscale:"
    tailscale up --accept-dns=false
  else
    echo "ERROR: Tailscale is not connected. Pass --tailscale-auth-key or run 'tailscale up' first." >&2
    exit 1
  fi
fi

TAILNET_IP="$(tailscale ip -4 | head -n 1)"
if [[ "$ROUTING_MODE" == "path" && -z "$DOMAIN" ]]; then
  DOMAIN="$(tailscale status --json | jq -r '.Self.DNSName' | sed 's/\.$//')"
  if [[ -z "$DOMAIN" || "$DOMAIN" == "null" ]]; then
    echo "ERROR: Could not auto-detect Tailscale MagicDNS hostname. Enable MagicDNS/HTTPS in Tailscale Admin or pass --domain." >&2
    exit 1
  fi
  echo "==> Detected MagicDNS domain: ${DOMAIN}"
fi

# ── 3. Dedicated low-privilege `agent-app-hub` user & Bun runtime ─────────────────
if ! id -u agent-app-hub >/dev/null 2>&1; then
  useradd -m -s /bin/bash agent-app-hub
fi

mkdir -p "${AGENT_APP_HUB_ROOT}" "${AGENT_APP_HUB_ROOT}/data" "${AGENT_APP_HUB_ROOT}/projects" \
  "${AGENT_APP_HUB_ROOT}/.env/apps" /srv/agent-app-hub-edge/private "${CONFIG_DIR}"
chown -R agent-app-hub:agent-app-hub "${AGENT_APP_HUB_ROOT}"
chmod 700 "${AGENT_APP_HUB_ROOT}/.env" "${AGENT_APP_HUB_ROOT}/.env/apps" /srv/agent-app-hub-edge/private "${CONFIG_DIR}"

if ! command -v bun >/dev/null 2>&1; then
  echo "==> Installing Bun..."
  su - agent-app-hub -c 'curl -fsSL https://bun.sh/install | bash'
  ln -sf /home/agent-app-hub/.bun/bin/bun /usr/local/bin/bun
  ln -sf /home/agent-app-hub/.bun/bin/bunx /usr/local/bin/bunx
fi

# ── 4. Install or update Agent App Hub source ─────────────────────────────────────
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")" && pwd)"
if [[ -f "${SCRIPT_DIR}/hub/src/index.ts" && -f "${SCRIPT_DIR}/edge/caddy_host.py" ]]; then
  echo "==> Installing Agent App Hub from local checkout (${SCRIPT_DIR})..."
  rm -rf "${INSTALL_DIR}"
  mkdir -p "${INSTALL_DIR}"
  cp -a "${SCRIPT_DIR}/hub" "${SCRIPT_DIR}/edge" "${SCRIPT_DIR}/bin" "${SCRIPT_DIR}/templates" "${SCRIPT_DIR}/examples" "${SCRIPT_DIR}/skills" "${INSTALL_DIR}/"
else
  echo "==> Fetching Agent App Hub (${SOURCE_REPO}@${SOURCE_REF})..."
  rm -rf "${INSTALL_DIR}"
  mkdir -p "${INSTALL_DIR}"
  curl -fsSL "https://github.com/${SOURCE_REPO}/archive/refs/heads/${SOURCE_REF}.tar.gz" | tar -xz --strip-components=1 -C "${INSTALL_DIR}"
fi

chown -R agent-app-hub:agent-app-hub "${INSTALL_DIR}/hub"
(cd "${INSTALL_DIR}/hub" && runuser -u agent-app-hub -- /usr/local/bin/bun install --no-progress)

install -m 0755 "${INSTALL_DIR}/bin/agent-app-hub" /usr/local/bin/agent-app-hub
install -m 0755 "${INSTALL_DIR}/bin/agent-app-hub-release" /usr/local/bin/agent-app-hub-release

# ── 5. Write /etc/agent-app-hub/config.env & secrets ──────────────────────────────
cat <<EOF > "${CONFIG_FILE}"
AGENT_APP_HUB_ROUTING_MODE=${ROUTING_MODE}
AGENT_APP_HUB_DOMAIN=${DOMAIN}
AGENT_APP_HUB_BRAND_NAME="${BRAND_NAME}"
AGENT_APP_HUB_ALLOWED_USERS=${ALLOWED_USERS}
AGENT_APP_HUB_AGENT_TAG=${AGENT_TAG}
AGENT_APP_HUB_SHARE_TAG=${SHARE_TAG}
AGENT_APP_HUB_DB_BACKEND=${DB_BACKEND}
AGENT_APP_HUB_FEATURE_HERDR=${FEATURE_HERDR}
AGENT_APP_HUB_FEATURE_AGENTS=${FEATURE_AGENTS}
AGENT_APP_HUB_FEATURE_TURSO=$([[ "$DB_BACKEND" == "turso" ]] && echo true || echo false)
AGENT_APP_HUB_FEATURE_SHARE=${FEATURE_SHARE}
AGENT_APP_HUB_FEATURE_BACKUPS=${FEATURE_BACKUPS}
AGENT_APP_HUB_FEATURE_AGENT_API=${FEATURE_AGENT_API}
AGENT_APP_HUB_FEATURE_ZRAM=${FEATURE_ZRAM}
AGENT_APP_HUB_ROOT=${AGENT_APP_HUB_ROOT}
AGENT_APP_HUB_HOST=127.0.0.1
AGENT_APP_HUB_PORT=3000
AGENT_APP_HUB_HERDR_BIN=/home/agent-app-hub/.local/bin/herdr
AGENT_APP_HUB_BACKUP_S3_BUCKET=${BACKUP_S3_BUCKET}
AGENT_APP_HUB_BACKUP_S3_ENDPOINT=${BACKUP_S3_ENDPOINT}
AGENT_APP_HUB_BACKUP_LOCAL_DIR=${BACKUP_LOCAL_DIR}
AGENT_APP_HUB_CATALOG_REPO=${CATALOG_REPO}
EOF
chmod 644 "${CONFIG_FILE}"

HUB_ENV="${AGENT_APP_HUB_ROOT}/.env/hub.env"
touch "${HUB_ENV}"
chown agent-app-hub:agent-app-hub "${HUB_ENV}"
chmod 600 "${HUB_ENV}"
if ! grep -q '^AGENT_APP_HUB_PLATFORM_TOKEN=' "${HUB_ENV}"; then
  echo "AGENT_APP_HUB_PLATFORM_TOKEN=$(openssl rand -hex 32)" >> "${HUB_ENV}"
fi

if [[ -n "$CF_API_TOKEN" ]]; then
  printf '%s\n' "$CF_API_TOKEN" > /srv/agent-app-hub-edge/private/cloudflare-token
  chmod 600 /srv/agent-app-hub-edge/private/cloudflare-token
fi

if [[ -n "$FUNNEL_KEY" ]]; then
  printf '%s\n' "$FUNNEL_KEY" > "${CONFIG_DIR}/funnel-key"
  chmod 600 "${CONFIG_DIR}/funnel-key"
fi

# ── 6. Initialize catalog repo & starter Welcome app ─────────────────────────
if [[ ! -d "${AGENT_APP_HUB_ROOT}/repo/.git" ]]; then
  if [[ -n "$CATALOG_REPO" ]]; then
    runuser -u agent-app-hub -- git clone "$CATALOG_REPO" "${AGENT_APP_HUB_ROOT}/repo"
  else
    mkdir -p "${AGENT_APP_HUB_ROOT}/repo/apps"
    cp -a "${INSTALL_DIR}/templates" "${AGENT_APP_HUB_ROOT}/repo/templates"
    cp -a "${INSTALL_DIR}/examples/catalog/apps/." "${AGENT_APP_HUB_ROOT}/repo/apps/"
    chown -R agent-app-hub:agent-app-hub "${AGENT_APP_HUB_ROOT}/repo"
    su - agent-app-hub -c "cd '${AGENT_APP_HUB_ROOT}/repo' && git init -b main && git add . && git -c 'user.name=Agent App Hub' -c 'user.email=agent-app-hub@localhost' commit -m 'Initialize Agent App Hub catalog'"
  fi
fi

# ── 7. Optional Database Plugin: Turso (sqld) OR MySQL 8.4 OR none ───────────
if [[ "$DB_BACKEND" == "turso" ]]; then
  echo "==> Configuring self-hosted Turso (libsql-server)..."
  DB_ARGS=()
  [[ "$FEATURE_BACKUPS" == "true" ]] && DB_ARGS+=(--backups)
  [[ -n "$BACKUP_S3_BUCKET" ]] && DB_ARGS+=(--s3-bucket "$BACKUP_S3_BUCKET")
  [[ -n "$BACKUP_S3_ENDPOINT" ]] && DB_ARGS+=(--s3-endpoint "$BACKUP_S3_ENDPOINT")
  python3 "${INSTALL_DIR}/edge/sqld_host.py" "${DB_ARGS[@]}"
elif [[ "$DB_BACKEND" == "mysql" ]]; then
  echo "==> Configuring self-hosted MySQL 8.4 LTS..."
  DB_ARGS=()
  [[ "$FEATURE_BACKUPS" == "true" ]] && DB_ARGS+=(--backups)
  [[ -n "$BACKUP_S3_BUCKET" ]] && DB_ARGS+=(--s3-bucket "$BACKUP_S3_BUCKET")
  [[ -n "$BACKUP_S3_ENDPOINT" ]] && DB_ARGS+=(--s3-endpoint "$BACKUP_S3_ENDPOINT")
  python3 "${INSTALL_DIR}/edge/mysql_host.py" "${DB_ARGS[@]}"
else
  echo "==> Skipping managed database server (--db none / lean mode)."
fi

# ── 8. Optional feature: Herdr browser terminal + optional AI coding CLIs ────
if [[ "$FEATURE_HERDR" == "true" ]]; then
  echo "==> Installing Herdr terminal for agent-app-hub user..."
  su - agent-app-hub -c '
    set -euo pipefail
    export PATH="$HOME/.local/bin:$HOME/.bun/bin:/usr/local/bin:$PATH"
    grep -q ".local/bin" ~/.bashrc || echo '\''export PATH="$HOME/.local/bin:$HOME/.bun/bin:/usr/local/bin:$PATH"'\'' >> ~/.bashrc
    if ! command -v herdr >/dev/null 2>&1; then
      curl -fsSL https://herdr.dev/install.sh | sh || curl -fsSL https://releases.herdr.dev/app/install.sh | sh || true
    fi
    mkdir -p ~/.config/herdr
    if [ ! -f ~/.config/herdr/config.toml ]; then
      cat <<'\''HERDRCFG'\'' > ~/.config/herdr/config.toml
onboarding = false
[ui]
agent_panel_sort = "spaces"
status_indicators = "dots"
show_agent_labels_on_pane_borders = true
[theme]
name = "rose-pine"
auto_switch = false
HERDRCFG
    fi
  '
  if [[ "$FEATURE_AGENTS" == "true" ]]; then
    echo "==> Installing AI coding CLIs (claude, codex, agy)..."
    if ! command -v node >/dev/null 2>&1; then
      curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
      apt-get install -y -qq nodejs
    fi
    su - agent-app-hub -c '
      export PATH="$HOME/.local/bin:$HOME/.bun/bin:/usr/local/bin:$PATH"
      command -v claude >/dev/null 2>&1 || curl -fsSL https://claude.ai/install.sh | bash || true
      command -v agy >/dev/null 2>&1 || curl -fsSL https://antigravity.google/cli/install.sh | bash || true
    '
    command -v codex >/dev/null 2>&1 || npm install -g @openai/codex --no-audit --no-fund || true
  fi
fi

# ── 9. Install Agent App Hub systemd service ──────────────────────────────────────
cat <<EOF > /etc/systemd/system/agent-app-hub.service
[Unit]
Description=Agent App Hub (gateway, gallery, shell, app supervisor, built-in Herdr PTY)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=agent-app-hub
Group=agent-app-hub
WorkingDirectory=${INSTALL_DIR}/hub
EnvironmentFile=${CONFIG_FILE}
EnvironmentFile=${HUB_ENV}
Environment=PATH=/home/agent-app-hub/.local/bin:/home/agent-app-hub/.bun/bin:/usr/local/bin:/usr/bin:/bin
ExecStart=/usr/local/bin/bun run ${INSTALL_DIR}/hub/src/index.ts
Restart=always
RestartSec=2

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable --now agent-app-hub.service
systemctl restart agent-app-hub.service

# ── 10. Optional feature: 72-hour Tailscale Funnel Share Broker ──────────────
if [[ "$FEATURE_SHARE" == "true" ]]; then
  echo "==> Building & installing ephemeral Tailscale Funnel share broker..."
  bash "${INSTALL_DIR}/edge/share/install.sh"
fi

# ── 11. Install Tailscale WhoIs identity + Caddy TLS + CoreDNS edge ──────────
echo "==> Installing Tailscale edge (Caddy + WhoIs identity)..."
CADDY_ARGS=(--tailnet-ip "$TAILNET_IP" --domain "$DOMAIN" --routing-mode "$ROUTING_MODE")
[[ "$FEATURE_SHARE" != "true" ]] && CADDY_ARGS+=(--no-share)
python3 "${INSTALL_DIR}/edge/caddy_host.py" "${CADDY_ARGS[@]}"

echo ""
echo "============================================================"
echo "🚀 Agent App Hub is installed!"
echo "============================================================"
echo "  Hub URL      : https://${DOMAIN}/"
echo "  Tailscale IP : ${TAILNET_IP}"
echo "  Config file  : ${CONFIG_FILE}"
echo ""
if [[ "$ROUTING_MODE" == "subdomain" ]]; then
  echo "Next step (1-time in Tailscale Admin -> DNS -> Nameservers):"
  echo "  Add Split DNS nameserver: ${TAILNET_IP}  for domain: ${DOMAIN}"
  echo ""
fi
if [[ "$FEATURE_SHARE" == "true" && ! -s "${CONFIG_DIR}/funnel-key" ]]; then
  echo "To activate 72-hour public guest links:"
  echo "  1. Add deploy/tailscale/policy-snippet.hujson to Tailscale ACLs"
  echo "  2. Save a reusable ephemeral auth key (${SHARE_TAG}) to ${CONFIG_DIR}/funnel-key (chmod 600)"
  echo "  3. Run: sudo systemctl start agent-app-hub-share.service"
  echo ""
fi
agent-app-hub doctor || true

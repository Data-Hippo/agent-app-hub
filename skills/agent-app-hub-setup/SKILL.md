---
name: agent-app-hub-setup
description: Deploy, configure, and verify a new Agent App Hub server on Ubuntu/Debian VPS, AWS CloudFormation, Hetzner, DigitalOcean, or local Docker. Covers interactive or non-interactive feature flags, Tailscale ACLs, Cloudflare wildcard TLS or zero-domain *.ts.net routing, and 72h Tailscale Funnel guest sharing. Use when a user asks to set up or repair Agent App Hub.
---

# Agent App Hub Server Setup & Operations

Use this skill when helping a user deploy a new **Agent App Hub** host, toggle features, wire up Tailscale Split-DNS or Funnel sharing, or diagnose a running installation.

## Step 1: Confirm Deployment Target & Feature Flags

Ask the user (or infer from their request):
1. **Target**: Local Docker preview (`docker compose up`), existing Ubuntu/Debian VPS (`install.sh`), AWS 1-Click CloudFormation, or Terraform (Hetzner / DigitalOcean).
2. **URL mode**:
   - `subdomain` (recommended): Clean URLs `https://apps.yourdomain.com` + `https://<slug>.apps.yourdomain.com` via Cloudflare DNS-01 + CoreDNS Split-DNS.
   - `path` (zero-domain): `https://<host>.<tailnet>.ts.net` + `/s/<slug>/` using Tailscale's built-in HTTPS certs.
3. **Lean preset & plugin flags** (every plugin can be toggled independently):
   - `--lean`: Minimal core install (no Herdr, no DB server, no Funnel share, no backups)
   - `--db <turso|mysql|none>`: Database plugin (`turso` default, `mysql` 8.4 LTS, or `none`)
   - `--with-herdr` / `--no-herdr`: Shared browser Herdr terminal (default: on)
   - `--with-agents` / `--no-agents`: Preinstall `claude`, `codex`, `agy` CLIs inside Herdr (default: off)
   - `--with-share` / `--no-share`: 72-hour public Tailscale Funnel guest links (default: on)
   - `--with-backups` / `--no-backups`: Periodic hot database backups to local disk or S3/R2 (default: off)
   - `--with-agent-api` / `--no-agent-api`: Remote tagged-agent `/api/platform/*` access (default: on)
   - `--with-zram` / `--no-zram`: 2 GiB zstd zram swap for small 1 to 2 GB RAM hosts (default: on)

## Step 2: Run the Installer

### Interactive wizard (asks for each feature)
```bash
curl -fsSL https://raw.githubusercontent.com/Data-Hippo/agent-app-hub/main/install.sh | sudo bash
```

### Non-interactive / automated (`--yes`)
```bash
curl -fsSL https://raw.githubusercontent.com/Data-Hippo/agent-app-hub/main/install.sh | sudo bash -s -- \
  --yes \
  --mode subdomain \
  --domain apps.example.com \
  --cloudflare-token "$CF_API_TOKEN" \
  --tailscale-auth-key "$TAILSCALE_AUTH_KEY" \
  --db turso \
  --with-herdr \
  --no-agents \
  --with-share \
  --no-backups
```

### Lean core (zero optional plugins, zero custom domain)
```bash
curl -fsSL https://raw.githubusercontent.com/Data-Hippo/agent-app-hub/main/install.sh | sudo bash -s -- \
  --yes --lean --mode path --tailscale-auth-key "$TAILSCALE_AUTH_KEY"
```

## Step 3: Wire Up Tailscale (1-time)

1. **Custom domain (`subdomain` mode) Split-DNS**:
   - In **Tailscale Admin → DNS → Nameservers**, add a Split DNS nameserver for `<domain>` pointing to the host's Tailscale IP (`tailscale ip -4`), **or** run:
     ```bash
     TAILSCALE_API_KEY=tskey-api-... python3 deploy/tailscale/setup-tailscale.py \
       --domain apps.example.com --tailnet-ip "$(tailscale ip -4)"
     ```
2. **Optional 72-hour Public Guest Links (`--with-share`)**:
   - Enable HTTPS and Funnel in Tailscale Admin.
   - Merge `deploy/tailscale/policy-snippet.hujson` into Tailscale Access Controls so only `tag:agent-app-hub-share` gets the `funnel` node attribute.
   - Save a reusable, ephemeral, pre-approved auth key with `tag:agent-app-hub-share` to `/etc/agent-app-hub/funnel-key` (mode `0600`) and run `sudo systemctl enable --now agent-app-hub-share.service`.

## Step 4: Verify Live Health

Always run and inspect:
```bash
sudo agent-app-hub doctor
curl -fsS http://127.0.0.1:3000/healthz
```
Confirm all enabled systemd services (`agent-app-hub`, `agent-app-hub-identity`, `agent-app-hub-caddy`, plus `agent-app-hub-coredns`, `agent-app-hub-sqld`, `agent-app-hub-share` when enabled) report `active`, and verify HTTPS access from a device on the tailnet.

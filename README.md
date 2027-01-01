# Agent App Hub

A private, self-hosted home for your team's internal apps, tools, and websites on Tailscale.

Run it on one cheap Linux server ($4 to $13/mo) or a home box. Nothing is exposed to the public internet. Everyone on your Tailscale network signs in automatically, and you can generate temporary 72-hour guest links whenever you want to share an app with someone outside your team.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/gallery-dark.png">
  <source media="(prefers-color-scheme: light)" srcset="docs/screenshots/gallery-light.png">
  <img alt="Agent App Hub gallery in light and dark mode" src="docs/screenshots/gallery-light.png" width="100%">
</picture>

<details>
<summary>Split-pane app workspace with live Herdr browser terminal</summary>

![Agent App Hub split-pane workspace with live Herdr terminal](docs/screenshots/workspace-herdr.png)

</details>

## What you get

- **Clean URLs, no login screens:** Give every app its own subdomain (`https://notes.apps.yourdomain.com`) or skip custom domains completely and use Tailscale MagicDNS (`https://mybox.tail123.ts.net/s/notes/`). Tailscale WhoIs passes each user's name and email to your app automatically.
- **Run any stack:** Static HTML/JS (zero running processes), Bun, Node, or Python. Server apps wake on the first request and sleep when idle to save RAM.
- **Safe deploys with instant rollback:** Every app gets its own Git repo, isolated build and check scripts, and one-command rollback (`agent-app-hub rollback <app>`).
- **Start lean, add plugins when you want:** Turn off everything you don't need with `--lean`, or mix and match plugins:
  - **Databases:** Self-hosted Turso (`sqld`) by default with isolated per-app JWTs, optional MySQL 8.4 (`--db mysql`), or none (`--db none`).
  - **Shared Herdr terminal (optional):** A live browser terminal next to your app (`Cmd/Ctrl + \`), with optional AI coding CLIs (`claude`, `codex`, `agy`).
  - **72-hour public guest links (optional):** Click **Share · 72h** on any app card to create a read-only public link on an isolated Tailscale Funnel node. Click **Revoke** anytime to kill it.
  - **Agent Skills included:** Works out of the box with Claude Code, Antigravity (`agy`), Codex, and OpenClaw.

---

## Try it locally in 30 seconds

No Tailscale or cloud account needed:

```bash
git clone https://github.com/Data-Hippo/agent-app-hub.git
cd agent-app-hub
docker compose up --build
```

Open **[http://localhost:3000](http://localhost:3000)**. Click **+ New App** to create a working app, open the split-pane terminal, and test deploys right on your laptop.

---

## Install on a server (Ubuntu 22.04+/24.04+ or Debian 12+)

### Interactive setup (recommended)

This asks simple yes/no questions for your domain mode and which plugins you want:

```bash
curl -fsSL https://raw.githubusercontent.com/Data-Hippo/agent-app-hub/main/install.sh | sudo bash
```

### Non-interactive setup (`--yes`)

Skip all prompts by passing `--yes` and your flags:

```bash
# Custom domain with default Turso DB, Herdr terminal, and 72h guest sharing
curl -fsSL https://raw.githubusercontent.com/Data-Hippo/agent-app-hub/main/install.sh | sudo bash -s -- \
  --yes \
  --mode subdomain \
  --domain apps.example.com \
  --cloudflare-token "$CF_API_TOKEN" \
  --tailscale-auth-key "$TAILSCALE_AUTH_KEY" \
  --db turso \
  --with-herdr \
  --with-share
```

Want the **simplest lean setup** (no custom domain, no Cloudflare, no extra plugins)?

```bash
curl -fsSL https://raw.githubusercontent.com/Data-Hippo/agent-app-hub/main/install.sh | sudo bash -s -- \
  --yes \
  --lean \
  --mode path \
  --tailscale-auth-key "$TAILSCALE_AUTH_KEY"
```

Prefer **MySQL** instead of Turso? Pass `--db mysql`.

---

## 1-click cloud deploy

Every cloud template creates a server with zero open inbound ports. All traffic stays inside Tailscale.

| Provider | Typical cost | Setup |
| --- | --- | --- |
| **AWS CloudFormation** | ~$13/mo (`t3a.small`) | [![Launch Stack](https://s3.amazonaws.com/cloudformation-examples/cloudformation-launch-stack.png)](https://console.aws.amazon.com/cloudformation/home#/stacks/quickcreate?templateURL=https://raw.githubusercontent.com/Data-Hippo/agent-app-hub/main/deploy/aws/cloudformation.yaml&stackName=agent-app-hub) ([Guide](deploy/aws/README.md)) |
| **Hetzner Cloud (Terraform)** | ~€4/mo (`cx22`) | `cd deploy/terraform/hetzner && terraform apply` ([Guide](deploy/terraform/hetzner/README.md)) |
| **DigitalOcean (Terraform)** | ~$12/mo (`s-1vcpu-2gb`) | `cd deploy/terraform/digitalocean && terraform apply` ([Guide](deploy/terraform/digitalocean/README.md)) |
| **Any VPS (Cloud-Init)** | $4 to $6/mo | Paste [`deploy/cloud-init/user-data.yaml`](deploy/cloud-init/user-data.yaml) into User Data |

---

## Feature & plugin flags

Every flag works in the interactive wizard, on the CLI, as environment variables, in AWS CloudFormation, and in Terraform. Disabled plugins are cleanly hidden from the UI and never installed.

| Option | CLI flag | Env var | Default | What it does |
| --- | --- | --- | --- | --- |
| **Lean preset** | `--lean` | (none) | off | Installs only the core hub, Tailscale edge, and release CLI |
| **Database** | `--db turso\|mysql\|none` | `AGENT_APP_HUB_DB_BACKEND` | `turso` | Pick Turso (`sqld`), MySQL 8.4 LTS, or no DB server |
| **Browser terminal** | `--with-herdr` / `--no-herdr` | `AGENT_APP_HUB_FEATURE_HERDR` | `true` | Shared Herdr terminal pane next to your apps |
| **AI coding CLIs** | `--with-agents` / `--no-agents` | `AGENT_APP_HUB_FEATURE_AGENTS` | `false` | Preinstalls `claude`, `codex`, and `agy` inside Herdr |
| **72h guest sharing** | `--with-share` / `--no-share` | `AGENT_APP_HUB_FEATURE_SHARE` | `true` | Temporary public read-only links via Tailscale Funnel |
| **Hot DB backups** | `--with-backups` / `--no-backups` | `AGENT_APP_HUB_FEATURE_BACKUPS` | `false` | Periodic snapshots to local disk, AWS S3, or Cloudflare R2 |
| **Remote Agent API** | `--with-agent-api` / `--no-agent-api` | `AGENT_APP_HUB_FEATURE_AGENT_API` | `true` | Bearer-token `/api/platform/*` API for tagged agent nodes |
| **Zram swap** | `--with-zram` / `--no-zram` | `AGENT_APP_HUB_FEATURE_ZRAM` | `true` | 2 GiB compressed RAM swap for small 1 to 2 GB VPS hosts |

---

## Clean URLs: pick one of two modes

| Mode | Example URLs | What you need |
| --- | --- | --- |
| **`subdomain`** (default) | `https://apps.yourdomain.com/`<br>`https://notes.apps.yourdomain.com/`<br>`https://herdr.apps.yourdomain.com/` | A Cloudflare API token (`Zone:DNS:Edit`) and one Split-DNS entry in Tailscale. No public A or AAAA records needed. |
| **`path`** (zero-domain) | `https://mybox.tail123.ts.net/`<br>`https://mybox.tail123.ts.net/s/notes/`<br>`https://mybox.tail123.ts.net/_herdr/` | Tailscale MagicDNS and HTTPS enabled. No custom domain or Cloudflare account needed. |

If you use `subdomain` mode, add one Split-DNS rule in **Tailscale Admin -> DNS -> Nameservers** (or run [`deploy/tailscale/setup-tailscale.py`](deploy/tailscale/setup-tailscale.py)):
- **Nameserver:** your server's Tailscale IP (`tailscale ip -4`)
- **Restrict to domain:** `apps.yourdomain.com`

---

## Sharing an app publicly for 72 hours

Apps stay private to your tailnet by default. To turn on temporary guest links:

1. Enable HTTPS and Funnel in Tailscale Admin, then add [`deploy/tailscale/policy-snippet.hujson`](deploy/tailscale/policy-snippet.hujson) to your Tailscale ACLs. Only `tag:agent-app-hub-share` gets Funnel, and it has zero access to the rest of your tailnet.
2. Create a reusable, ephemeral, pre-approved Tailscale auth key with `tag:agent-app-hub-share` and save it to `/etc/agent-app-hub/funnel-key` (or pass `--funnel-key` during install).
3. Click **Share · 72h** on any app card. Click **Revoke** anytime to disable all active links for that app.

Control which read-only routes guests can open in each app's `app.json` (details in [`edge/share/README.md`](edge/share/README.md)):

```json
{
  "share": {
    "mode": "assets",
    "rewrite_root": null,
    "allow_paths": []
  }
}
```

---

## Agent Skills

Agent App Hub includes Agent Skills for Claude Code, Antigravity (`agy`), Codex, and OpenClaw:

- [`skills/agent-app-hub-app/SKILL.md`](skills/agent-app-hub-app/SKILL.md): build, test, deploy, roll back, and share apps.
- [`skills/agent-app-hub-setup/SKILL.md`](skills/agent-app-hub-setup/SKILL.md): deploy and verify a new Agent App Hub server.
- [`skills/START-AN-APP.md`](skills/START-AN-APP.md): copy-paste prompt for a teammate's AI session.

Install with one command:

```bash
npx skills add Data-Hippo/agent-app-hub
```

---

## Everyday CLI commands

```bash
agent-app-hub create my-app --name "My App" --template hono-turso  # Create app, Git repo, and DB
agent-app-hub list                                                 # List apps and URLs
agent-app-hub status my-app                                        # Show live release and source path
agent-app-hub check my-app                                         # Run build and check hooks
agent-app-hub deploy my-app                                        # Atomic deploy with auto-rollback
agent-app-hub rollback my-app                                      # Roll back to previous release
agent-app-hub db-provision my-app                                  # Create or rotate an app DB
agent-app-hub archive my-app [--delete-db]                         # Archive app (optionally drop DB)
agent-app-hub doctor                                               # Check Hub, Tailscale, Caddy, DB, and Share
```

---

## How it fits together

```text
Your Laptop / Phone / Teammate (on Tailscale)
   |  HTTPS :443 and Split-DNS :53 (Tailscale IPv4 only, 0 public ports)
   v
Caddy TLS Edge --> identity.py (tailscale whois -> X-Agent-App-Hub-User-*)
   |-- /api/platform/apps/*/share --> agent-app-hub-share (Go) --> Ephemeral Tailscale Funnel (72h)
   +-- * --> Agent App Hub (Bun on 127.0.0.1:3000)
                |-- Gallery & split-pane app shell
                |-- Native PTY Herdr terminal (humans only)
                |-- App supervisor (static / bun / node / python, idle auto-sleep)
                +-- Local DB plugin: Turso sqld (default), MySQL 8.4, or none
```

---

## Running tests locally

```bash
# Hub and atomic release tests (Bun)
(cd hub && bun install && bun test)

# Tailscale auth, Caddy, CoreDNS, Turso, and MySQL tests (Python)
PYTHONPATH=edge python3 -m unittest discover -s edge -p 'test_*.py'

# 72h Tailscale Funnel share broker tests (Go)
(cd edge/share && go test -race ./... && go vet ./...)

# Installer shell checks
bash -n install.sh uninstall.sh edge/share/install.sh
```

See [SECURITY.md](SECURITY.md) for the security model and [LICENSE](LICENSE) (Apache 2.0).

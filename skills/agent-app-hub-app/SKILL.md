---
name: agent-app-hub-app
description: Create, edit, check, atomically deploy, rollback, and safely share mini web apps on a Agent App Hub instance (Tailscale-authenticated apps hub with self-hosted Turso DBs, Herdr terminal, and 72h Tailscale Funnel guest links). Use when building, updating, debugging, or shipping an app hosted on Agent App Hub.
---

# Agent App Hub App Workflow

Use this skill whenever you are building, updating, deploying, or troubleshooting an application hosted on a **Agent App Hub** server.

## Core Invariants

1. **Every app is registered in `apps/<slug>/app.json`** in the catalog repo (`/srv/agent-app-hub/repo/apps/<slug>/app.json`).
2. **Edit code in the app's source checkout** (`/srv/agent-app-hub/projects/<slug>/source`). Never edit `/srv/agent-app-hub/projects/<slug>/current` directly, because `current` is an immutable symlink managed by `agent-app-hub deploy`.
3. **No out-of-band servers or ports.** Server apps (`bun`, `node`, `python`) must listen on `process.env.HOST || "127.0.0.1"` and `Number(process.env.PORT)`. Static apps (`runtime: "static"`) need zero running processes.
4. **Isolated databases & data directories:**
   - When Turso (`sqld`) is enabled, stateful apps receive `TURSO_DATABASE_URL` and a namespace-scoped Ed25519 `TURSO_AUTH_TOKEN` server-side. Never expose `TURSO_AUTH_TOKEN` to client-side JS.
   - Store mutable files and large binaries in `process.env.APP_DATA_DIR` (`/srv/agent-app-hub/data/<slug>/`), never in Git.
5. **Verified user identity comes from Tailscale WhoIs:** read `X-Agent-App-Hub-User-Email` and `X-Agent-App-Hub-User-Name` on incoming requests instead of building custom login forms for internal team apps.
6. **Keep release hooks executable:** every repository-backed app must include executable `agent-app-hub/build` and `agent-app-hub/check` scripts (or `internal-apps/build` and `internal-apps/check`). They run inside a clean `git archive` without `.git`.

## Creating a New App

From the host (or inside a Shared Herdr terminal):

```bash
agent-app-hub create my-app \
  --name "My App" \
  --description "What this app does" \
  --icon "🚀" \
  --template hono-turso
```

Templates:
- `hono-turso`: Bun + Hono server with its own isolated Turso DB (pass `--no-db` if no managed DB is needed)
- `hono-mysql`: Bun + Hono server with its own isolated MySQL 8.4 database
- `static`: Zero-process HTML/CSS/JS site in `public/`

Or from a remote tagged agent over the platform API:

```bash
curl -fsS -X POST "https://<HUB_DOMAIN>/api/platform/apps" \
  -H "Authorization: Bearer $AGENT_APP_HUB_PLATFORM_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"slug":"my-app","name":"My App","description":"Quick prototype","icon":"🚀","template":"hono-turso"}'
```

## Safe Iteration & Atomic Release

1. Verify your checkout and active revision:
   ```bash
   pwd
   git status -sb
   agent-app-hub status <slug>
   ```
2. Work on a task branch, make your changes, and test locally.
3. Commit only intended files (no `.env*`, no `node_modules/`, no private exports).
4. Run isolated build & check verification:
   ```bash
   agent-app-hub check <slug>
   ```
5. Deploy atomically (builds fresh archive, runs `build` + `check`, flips `current` symlink, restarts app, probes `/`, auto-rolls back on failure):
   ```bash
   agent-app-hub deploy <slug>
   agent-app-hub status <slug>
   ```
6. Verify the live private URL in the browser (`https://<slug>.<HUB_DOMAIN>/` in subdomain mode or `https://<HUB_DOMAIN>/s/<slug>/` in path mode).
7. If a release regresses, roll back immediately (code only; keep DB schema changes backward-compatible):
   ```bash
   agent-app-hub rollback <slug>
   ```

## Controlling 72-Hour Public Guest Links (`app.json`)

Apps are private to the tailnet by default. Never create or share a guest link without explicit user approval. Configure what guests may read via the `"share"` block in `app.json`:

```json
{
  "share": {
    "mode": "assets",
    "rewrite_root": null,
    "allow_paths": []
  }
}
```

- `"assets"` *(default)*: `/`, `/favicon.ico`, `/assets/*`, plus `allow_paths`
- `"all-read"`: all read-only `GET`/`HEAD` paths except `/api/*` (unless listed in `allow_paths`)
- `"root-only"`: `/` only (optionally rewritten via `"rewrite_root": "/guest"` to serve a sanitized guest view)

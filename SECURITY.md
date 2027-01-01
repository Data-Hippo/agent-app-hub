# Security Model & Reporting

Agent App Hub is designed as a **private-by-default** team application platform with defense in depth:

## Core Security Invariants

1. **Zero Open Inbound Public Ports**
   - Caddy and CoreDNS bind strictly to the host's Tailscale IPv4 address (`100.64.0.0/10`).
   - Agent App Hub (`127.0.0.1:3000`), app processes (`127.0.0.1:10000–14999`), and `libsql-server` (`127.0.0.1:8080–8081`) bind strictly to loopback.
2. **Verified Tailscale WhoIs Identity**
   - Caddy unconditionally strips incoming `Tailscale-User-*` and `X-Agent-App-Hub-*` headers before calling the root-owned `identity.py` Unix socket.
   - `identity.py` validates that the client IP belongs to `100.64.0.0/10` and matches `tailscale whois --json`.
3. **Strict Secret Isolation**
   - App processes are spawned with an explicit allowlist environment (`PATH`, `HOME`, `HOST`, `PORT`, `APP_SLUG`, `APP_DATA_DIR`, plus `/srv/agent-app-hub/.env/apps/<slug>.env`).
   - Parent host secrets (`AGENT_APP_HUB_PLATFORM_TOKEN`, `SQLD_ADMIN_KEY`, `CF_API_TOKEN`, etc.) are never inherited by apps.
   - Each Turso (`sqld`) namespace receives an Ed25519 JWT scoped strictly to its own namespace (`id: agent-app-hub-<slug>`).
4. **Hardened Ephemeral Public Sharing**
   - Public guest links never expose the main host's Tailscale Serve/Funnel config. Each link runs in its own isolated userspace `tailscaled --state=mem:` process under a dedicated `agent-app-hub-share` systemd user with `ProtectSystem=strict` and `InaccessiblePaths` blocking host secrets.
   - Tokens live in the URL `#fragment`, are exchanged for an expiring `__Host-preview` `Secure HttpOnly` cookie, and are compared via constant-time SHA-256 digests.
   - Only `GET` and `HEAD` requests matching the app's declarative `share` policy are proxied; cookies, identity headers, WebSocket upgrades, external redirects, and management paths are stripped or blocked.
5. **Trust Boundary Note**
   - Herdr sessions and hosted app processes share the unprivileged `agent-app-hub` Linux user. Grant Herdr and app-authoring access only to trusted operators on your tailnet.

## Reporting a Vulnerability

Please report security issues privately by opening a GitHub Security Advisory on `Data-Hippo/agent-app-hub` rather than a public issue.

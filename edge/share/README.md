# Ephemeral 72-Hour Public Guest Links

Click **Share · 72h** on any app card in Agent App Hub to generate a temporary, read-only public URL that anyone can open **without joining your Tailscale tailnet**.

## How it works

1. An authenticated human operator clicks **Share · 72h** (`POST /api/platform/apps/<slug>/share` with `X-Agent-App-Hub-Share: 1`).
2. The hardened `agent-app-hub-share` systemd service spawns an isolated, in-memory userspace Tailscale daemon (`tailscaled --tun=userspace-networking --state=mem:`) with an ephemeral hostname and `tag:agent-app-hub-share`.
3. Guests receive a URL with a 256-bit secret in the `#fragment` (never sent to servers in logs or Referer headers). Opening the link exchanges the fragment for an expiring `__Host-preview` `Secure HttpOnly` cookie.
4. Only `GET` and `HEAD` requests are forwarded to the target app, stripping all identity/cookie headers and blocking external redirects, WebSocket upgrades, `/api/platform/*`, and `/_herdr/*`.
5. Click **Revoke** (`DELETE /api/platform/apps/<slug>/share`) to terminate the ephemeral Tailscale node immediately. Otherwise it self-destructs after 72 hours (configurable via `AGENT_APP_HUB_SHARE_TTL_HOURS`).

## Per-app guest policy (`app.json`)

Control what guests can read in your app's `app.json`:

```json
{
  "share": {
    "mode": "assets",
    "rewrite_root": null,
    "allow_paths": []
  }
}
```

| Mode | Allowed guest paths | Best for |
| --- | --- | --- |
| `"assets"` *(default)* | `/`, `/favicon.ico`, `/assets/*`, plus `allow_paths` | Interactive apps & prototypes |
| `"all-read"` | Any `GET`/`HEAD` path except `/api/*` (unless listed in `allow_paths`) | Blogs, static sites, docs, read-only explorers |
| `"root-only"` | `/` only (optional `rewrite_root`, e.g. `"/guest"`) | Apps with a sanitized guest preview route |

## Host setup

1. Enable **HTTPS** and **Funnel** in your Tailscale Admin console.
2. Add the snippet from [`deploy/tailscale/policy-snippet.hujson`](../../deploy/tailscale/policy-snippet.hujson) to your Tailscale ACLs so **only** `tag:agent-app-hub-share` has the `funnel` node attribute (and zero outbound grants to your private tailnet).
3. Create a reusable, ephemeral, pre-approved Tailscale auth key tagged with `tag:agent-app-hub-share` and save it on the host:
   ```bash
   sudo install -d -m 0700 /etc/agent-app-hub
   printf '%s\n' 'tskey-auth-...' | sudo tee /etc/agent-app-hub/funnel-key >/dev/null
   sudo chmod 600 /etc/agent-app-hub/funnel-key
   sudo systemctl enable --now agent-app-hub-share.service
   ```

## Local tests (no Tailscale needed)

```bash
go test -race ./...
go vet ./...
bash -n install.sh
```

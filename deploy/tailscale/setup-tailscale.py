#!/usr/bin/env python3
"""Optional helper to configure Tailscale Split-DNS for a AgentAppHub custom domain via the Tailscale API.

Usage:
  TAILSCALE_API_KEY=tskey-api-... python3 deploy/tailscale/setup-tailscale.py \
    --domain apps.example.com --tailnet-ip 100.64.x.y
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import urllib.request


def api_request(method: str, path: str, api_key: str, payload: dict | None = None) -> dict:
    url = f"https://api.tailscale.com/api/v2{path}"
    data = json.dumps(payload).encode("utf-8") if payload is not None else None
    req = urllib.request.Request(
        url,
        data=data,
        method=method,
        headers={
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
            "Accept": "application/json",
        },
    )
    with urllib.request.urlopen(req, timeout=20) as resp:
        raw = resp.read().decode("utf-8")
        return json.loads(raw) if raw else {}


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--domain", required=True, help="AgentAppHub base domain (e.g. apps.example.com)")
    parser.add_argument("--tailnet-ip", required=True, help="Host Tailscale IPv4 (100.x.y.z)")
    parser.add_argument("--tailnet", default="-", help="Tailnet name or '-' for default")
    args = parser.parse_args()

    api_key = os.environ.get("TAILSCALE_API_KEY", "").strip()
    if not api_key:
        print("Set TAILSCALE_API_KEY environment variable first.", file=sys.stderr)
        return 1

    current = api_request("GET", f"/tailnet/{args.tailnet}/dns/split-dns", api_key)
    current[args.domain.strip().lower()] = [args.tailnet_ip.strip()]
    updated = api_request("PUT", f"/tailnet/{args.tailnet}/dns/split-dns", api_key, current)
    print(f"Split-DNS configured: {args.domain} -> {updated.get(args.domain.strip().lower())}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

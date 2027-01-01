#!/usr/bin/env python3
"""Root-owned Caddy forward_auth socket for AgentAppHub.

Verifies the real tailnet client IP via `tailscale whois --json`:
- Untagged human accounts (any tailnet member when AGENT_APP_HUB_ALLOWED_USERS=*, or explicit
  comma-separated allowlist) may access all routes including Herdr.
- Tagged agent node (AGENT_APP_HUB_AGENT_TAG, when AGENT_APP_HUB_FEATURE_AGENT_API=true) may access
  only `/api/platform*`, `/healthz`, and app preview routes; Herdr and the operator shell
  are strictly denied (403).
- All other callers (non-tailnet IPs, other tagged nodes, unknown users) receive 403.
"""
from __future__ import annotations

import ipaddress
import json
import os
import re
import socketserver
import subprocess
import threading
from dataclasses import dataclass
from http.server import BaseHTTPRequestHandler
from pathlib import Path

TAILNET_NET = ipaddress.ip_network("100.64.0.0/10")


@dataclass(frozen=True)
class IdentityConfig:
    domain: str
    routing_mode: str = "subdomain"  # "subdomain" | "path"
    allowed_users: tuple[str, ...] = ("*",)  # ("*",) allows all untagged tailnet humans
    agent_tag: str = "tag:agent-app-hub-agent"
    agent_api_enabled: bool = True
    extra_header_prefix: str = ""
    extra_actor_header: str = ""
    tailscale_bin: str = "tailscale"
    socket_path: Path = Path("/run/agent-app-hub-identity/auth.sock")

    @classmethod
    def from_env(cls) -> "IdentityConfig":
        raw_users = os.environ.get("AGENT_APP_HUB_ALLOWED_USERS", "*").strip()
        if not raw_users or raw_users == "*":
            allowed = ("*",)
        else:
            allowed = tuple(
                u.strip().lower() for u in raw_users.split(",") if u.strip()
            )
        agent_api = os.environ.get("AGENT_APP_HUB_FEATURE_AGENT_API", "true").strip().lower() not in (
            "0",
            "false",
            "no",
            "off",
        )
        return cls(
            domain=os.environ.get("AGENT_APP_HUB_DOMAIN", "apps.example.com").strip().lower(),
            routing_mode=os.environ.get("AGENT_APP_HUB_ROUTING_MODE", "subdomain").strip().lower(),
            allowed_users=allowed,
            agent_tag=os.environ.get("AGENT_APP_HUB_AGENT_TAG", "tag:agent-app-hub-agent").strip(),
            agent_api_enabled=agent_api,
            extra_header_prefix=os.environ.get("AGENT_APP_HUB_EXTRA_HEADER_PREFIX", "").strip(),
            extra_actor_header=os.environ.get("AGENT_APP_HUB_EXTRA_ACTOR_HEADER", "").strip(),
            tailscale_bin=os.environ.get("TAILSCALE_BIN", "tailscale"),
            socket_path=Path(
                os.environ.get("AGENT_APP_HUB_AUTH_SOCKET", "/run/agent-app-hub-identity/auth.sock")
            ),
        )


def run_whois(address: str, tailscale_bin: str = "tailscale") -> dict:
    result = subprocess.run(
        [tailscale_bin, "whois", "--json", address],
        check=True,
        capture_output=True,
        text=True,
        timeout=5,
    )
    if len(result.stdout) > 65536:
        raise ValueError("oversized whois response")
    return json.loads(result.stdout)


def normalize_host(raw_host: str) -> str:
    host = raw_host.strip().lower()
    if ":" in host:
        host = host.split(":", 1)[0]
    return host


def display_name_for(profile: dict, login: str) -> str:
    raw = str(profile.get("DisplayName") or "").strip()
    if raw:
        # Strip control characters / newlines for HTTP header safety
        clean = "".join(ch for ch in raw if 32 <= ord(ch) < 127).strip()
        if clean:
            return clean[:64]
    local = login.split("@", 1)[0]
    return (local[:1].upper() + local[1:]) if local else "Operator"


def authorize_request(
    address: str,
    whois: dict,
    host: str,
    uri: str,
    config: IdentityConfig,
) -> dict[str, str]:
    ip = ipaddress.ip_address(address)
    if ip not in TAILNET_NET:
        raise ValueError("not a tailnet client")

    node = whois["Node"]
    addresses = [ipaddress.ip_interface(item).ip for item in node.get("Addresses", [])]
    if ip not in addresses:
        raise ValueError("identity address mismatch")

    clean_host = normalize_host(host)
    sub_re = re.compile(rf"^[a-z0-9][a-z0-9-]{{0,39}}\.{re.escape(config.domain)}$")
    is_hub = clean_host == config.domain
    is_sub = config.routing_mode == "subdomain" and bool(sub_re.fullmatch(clean_host))
    if not is_hub and not is_sub:
        raise ValueError("unknown host")

    path = uri.partition("?")[0] or "/"
    tags = list(node.get("Tags") or [])

    if not tags:
        profile = whois.get("UserProfile", {}) or {}
        login = str(profile.get("LoginName", "")).strip().lower()
        if not login:
            raise ValueError("missing user login")
        if config.allowed_users != ("*",) and login not in config.allowed_users:
            raise ValueError("not an allowed person")
        headers = {
            "X-Agent-App-Hub-User-Email": login,
            "X-Agent-App-Hub-User-Name": display_name_for(profile, login),
            "X-Agent-App-Hub-Actor": "human",
        }
        if config.extra_header_prefix:
            headers[f"{config.extra_header_prefix}-User-Email"] = login
            headers[f"{config.extra_header_prefix}-User-Name"] = headers["X-Agent-App-Hub-User-Name"]
        if config.extra_actor_header:
            headers[config.extra_actor_header] = "human"
        return headers

    # Tagged machine identity: only the configured agent tag is allowed (when enabled).
    if not config.agent_api_enabled or not config.agent_tag or config.agent_tag not in tags:
        raise ValueError("tagged node not allowed")

    if (
        path == "/_herdr"
        or path.startswith("/_herdr/")
        or clean_host == f"herdr.{config.domain}"
    ):
        raise ValueError("agent denied on herdr")

    agent_headers = {
        "X-Agent-App-Hub-User-Email": "agent@tailnet.local",
        "X-Agent-App-Hub-User-Name": "Agent",
        "X-Agent-App-Hub-Actor": "agent",
    }
    if config.extra_header_prefix:
        agent_headers[f"{config.extra_header_prefix}-User-Email"] = agent_headers["X-Agent-App-Hub-User-Email"]
        agent_headers[f"{config.extra_header_prefix}-User-Name"] = agent_headers["X-Agent-App-Hub-User-Name"]
    if config.extra_actor_header:
        agent_headers[config.extra_actor_header] = "agent"

    if is_hub:
        if (
            path == "/api/platform"
            or path.startswith("/api/platform/")
            or path == "/healthz"
            or (config.routing_mode == "path" and path.startswith("/s/"))
        ):
            return agent_headers
        raise ValueError("agent only allowed on /api/platform on hub host")

    # Subdomain app access for tagged agent (e.g. verifying apps it built).
    return agent_headers


def make_handler(config: IdentityConfig):
    class Handler(BaseHTTPRequestHandler):
        def setup(self):
            self.request.settimeout(3)
            super().setup()

        def log_message(self, *_args):
            pass

        def do_GET(self):
            try:
                if self.path.partition("?")[0] != "/verify":
                    raise ValueError("unknown route")
                ip_values = self.headers.get_all("X-Agent-App-Hub-Client-IP", [])
                host_values = self.headers.get_all("X-Forwarded-Host", [])
                uri_values = self.headers.get_all("X-Forwarded-Uri", [])
                if len(ip_values) != 1 or len(host_values) != 1:
                    raise ValueError("missing required forwarded headers")
                address = str(ipaddress.ip_address(ip_values[0].strip()))
                host = host_values[0]
                uri = uri_values[0] if uri_values else "/"
                headers = authorize_request(
                    address,
                    run_whois(address, config.tailscale_bin),
                    host,
                    uri,
                    config,
                )
                self.send_response(200)
                for k, v in headers.items():
                    self.send_header(k, v)
            except (
                ValueError,
                KeyError,
                TypeError,
                IndexError,
                OSError,
                subprocess.SubprocessError,
            ):
                self.send_response(403)
            self.send_header("Content-Length", "0")
            self.end_headers()

    return Handler


class IdentityServer(socketserver.ThreadingMixIn, socketserver.UnixStreamServer):
    request_queue_size = 128

    def __init__(self, *args, **kwargs):
        self._slots = threading.BoundedSemaphore(8)
        super().__init__(*args, **kwargs)

    def process_request_thread(self, request, client_address):
        if not self._slots.acquire(timeout=3):
            try:
                request.sendall(
                    b"HTTP/1.1 503 Service Unavailable\r\nContent-Length: 0\r\n\r\n"
                )
            except OSError:
                pass
            self.shutdown_request(request)
            return
        try:
            super().process_request_thread(request, client_address)
        finally:
            self._slots.release()


def main() -> int:
    config = IdentityConfig.from_env()
    sock = config.socket_path
    sock.parent.mkdir(parents=True, exist_ok=True)
    os.chmod(sock.parent, 0o755)
    sock.unlink(missing_ok=True)
    server = IdentityServer(str(sock), make_handler(config))
    os.chmod(sock, 0o666)
    try:
        server.serve_forever()
    finally:
        sock.unlink(missing_ok=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

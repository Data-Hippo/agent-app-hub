#!/usr/bin/env python3
"""Render and install Caddy + CoreDNS + Tailscale WhoIs identity edge for AgentAppHub.

Supports two URL modes:
  - subdomain (default): https://<domain> and https://*.<domain> via Let's Encrypt DNS-01
    (Cloudflare) + CoreDNS Split-DNS bound strictly to the host's Tailscale IPv4.
  - path (zero-domain): https://<host>.<tailnet>.ts.net via Tailscale's built-in HTTPS
    certificate manager (no custom domain, no Cloudflare token, no CoreDNS required).
"""
from __future__ import annotations

import argparse
import grp
import ipaddress
import os
import shutil
import subprocess
from pathlib import Path

ROOT = Path(os.environ.get("AGENT_APP_HUB_EDGE_ROOT", "/srv/agent-app-hub-edge"))
CADDY_DIR = ROOT / "caddy"
CADDYFILE = CADDY_DIR / "Caddyfile"
DOCKERFILE = CADDY_DIR / "Dockerfile"
DATA_DIR = ROOT / "state/caddy"
TOKEN_PATH = ROOT / "private/cloudflare-token"
COREDNS_DIR = ROOT / "coredns"
COREFILE = COREDNS_DIR / "Corefile"
IDENTITY_SCRIPT = ROOT / "identity.py"
AUTH_SOCKET_DIR = Path(os.environ.get("AGENT_APP_HUB_AUTH_SOCKET_DIR", "/run/agent-app-hub-identity"))
SHARE_SOCKET_DIR = Path(os.environ.get("AGENT_APP_HUB_SHARE_RUN_DIR", "/run/agent-app-hub-share"))
CONFIG_ENV = Path(os.environ.get("AGENT_APP_HUB_CONFIG_ENV", "/etc/agent-app-hub/config.env"))

CADDY_CF_IMAGE = "agent-app-hub-caddy-cf:2.11.4"
CADDY_STOCK_IMAGE = "caddy:2.11.4-alpine@sha256:5f5c8640aae01df9654968d946d8f1a56c497f1dd5c5cda4cf95ab7c14d58648"
COREDNS_IMAGE = "coredns/coredns:1.12.1@sha256:e8c262566636e6bc340ece6473b0eed193cad045384401529721ddbe6463d31c"

DOCKERFILE_TEXT = """FROM caddy:2.11.4-builder@sha256:403d237d0bb16d2e62b1f93ca9ebb4953ecbb78aee5986765713a39f9263a5b4 AS build
RUN xcaddy build v2.11.4 --with github.com/caddy-dns/cloudflare@a8737d095ad5a48ca031cea6ab704057dbc2d250
FROM caddy:2.11.4-alpine@sha256:5f5c8640aae01df9654968d946d8f1a56c497f1dd5c5cda4cf95ab7c14d58648
COPY --from=build /usr/bin/caddy /usr/bin/caddy
"""


def validate_tailnet_ip(tailnet_ip: str) -> str:
    ip = ipaddress.ip_address(tailnet_ip.strip())
    if ip.version != 4 or ip not in ipaddress.ip_network("100.64.0.0/10"):
        raise ValueError(f"Not a Tailscale IPv4 address: {tailnet_ip!r}")
    return str(ip)


def render_caddyfile(
    tailnet_ip: str,
    domain: str,
    routing_mode: str = "subdomain",
    hub_upstream: str = "127.0.0.1:3000",
    share_enabled: bool = True,
    extra_header_prefix: str = "",
    extra_actor_header: str = "",
    extra_route_snippet: str = "",
) -> str:
    ip = validate_tailnet_ip(tailnet_ip)
    domain = domain.strip().lower()
    if routing_mode not in ("subdomain", "path"):
        raise ValueError(f"Unsupported routing_mode: {routing_mode!r}")

    if routing_mode == "subdomain":
        site_header = f"https://{domain}, https://*.{domain}"
        tls_block = """    tls {
        issuer acme {
            dir https://acme-v02.api.letsencrypt.org/directory
            test_dir https://acme-v02.api.letsencrypt.org/directory
            dns cloudflare {env.CF_API_TOKEN}
            resolvers 1.1.1.1 1.0.0.1
            propagation_delay 30s
            propagation_timeout -1
            disable_http_challenge
            disable_tlsalpn_challenge
        }
    }"""
    else:
        site_header = f"https://{domain}"
        tls_block = """    tls {
        get_certificate tailscale
    }"""

    share_block = (
        f"""
        @sharing {{
            host {domain}
            path /api/platform/apps/*/share
        }}
        reverse_proxy @sharing unix//run/agent-app-hub-share/share.sock {{
            header_up Host {{http.request.host}}
        }}
"""
        if share_enabled
        else ""
    )

    extra_strip = ""
    extra_copy = ""
    if extra_header_prefix.strip():
        p = extra_header_prefix.strip()
        extra_strip += f"\n        request_header -{p}-User-Email\n        request_header -{p}-User-Name"
        extra_copy += f" {p}-User-Email {p}-User-Name"
    if extra_actor_header.strip():
        a = extra_actor_header.strip()
        extra_strip += f"\n        request_header -{a}"
        extra_copy += f" {a}"

    extra_route = ""
    if extra_route_snippet.strip():
        indented = "\n".join(
            ("        " + line) if line.strip() else ""
            for line in extra_route_snippet.strip().splitlines()
        )
        extra_route = f"\n{indented}\n"

    return f"""{{
    admin off
    key_type rsa4096
    auto_https disable_redirects
    servers {{
        protocols h1 h2
    }}
}}

{site_header} {{
    bind {ip}
{tls_block}
    request_body {{
        max_size 250MB
    }}
    route {{
        request_header -Tailscale-User-Login
        request_header -Tailscale-User-Name
        request_header -X-Agent-App-Hub-User-Email
        request_header -X-Agent-App-Hub-User-Name
        request_header -X-Agent-App-Hub-Actor
        request_header -X-Agent-App-Hub-Client-IP{extra_strip}

        forward_auth unix/{AUTH_SOCKET_DIR}/auth.sock {{
            uri /verify
            header_up X-Agent-App-Hub-Client-IP {{http.request.remote.host}}
            header_up X-Forwarded-Host {{http.request.host}}
            header_up X-Forwarded-Uri {{http.request.uri}}
            copy_headers X-Agent-App-Hub-User-Email X-Agent-App-Hub-User-Name X-Agent-App-Hub-Actor{extra_copy}
        }}
{share_block}{extra_route}
        reverse_proxy {hub_upstream} {{
            flush_interval -1
            header_up Host {{http.request.host}}
            header_up X-Forwarded-Host {{http.request.host}}
            header_up X-Forwarded-Proto https
            header_up X-Forwarded-For {{http.request.remote.host}}
            stream_timeout 24h
            stream_close_delay 5m
        }}
    }}
}}
"""


def render_corefile(tailnet_ip: str, domain: str) -> str:
    ip = validate_tailnet_ip(tailnet_ip)
    domain = domain.strip().lower()
    return f"""{domain}:53 {{
    bind {ip}
    template IN A {domain} {{
        answer "{{{{ .Name }}}} 60 IN A {ip}"
    }}
    template IN AAAA {domain} {{
        rcode NOERROR
    }}
}}
"""


def render_identity_unit() -> str:
    return f"""[Unit]
Description=Agent App Hub Tailscale WhoIs identity helper
After=network-online.target tailscaled.service
Wants=network-online.target tailscaled.service

[Service]
Type=simple
EnvironmentFile=-{CONFIG_ENV}
ExecStart=/usr/bin/python3 {IDENTITY_SCRIPT}
Restart=always
RestartSec=2
RuntimeDirectory=agent-app-hub-identity
RuntimeDirectoryMode=0755

[Install]
WantedBy=multi-user.target
"""


def render_caddy_unit(
    routing_mode: str = "subdomain",
    share_gid: int | None = None,
) -> str:
    group_flag = f"--group-add {share_gid} " if share_gid is not None else ""
    share_mount = (
        f"    --mount type=bind,src={SHARE_SOCKET_DIR},dst=/run/agent-app-hub-share,readonly \\\n"
        if share_gid is not None
        else ""
    )
    if routing_mode == "subdomain":
        image = CADDY_CF_IMAGE
        extra_mount = (
            f"    --mount type=bind,src={TOKEN_PATH},dst=/run/secrets/cloudflare-token,readonly \\\n"
        )
        cmd = (
            f"--entrypoint /bin/sh {image} -ec \\\n"
            f"    'export CF_API_TOKEN=\"$(cat /run/secrets/cloudflare-token)\"; exec caddy run --config /etc/caddy/Caddyfile'"
        )
    else:
        image = CADDY_STOCK_IMAGE
        extra_mount = (
            "    --mount type=bind,src=/var/run/tailscale/tailscaled.sock,dst=/var/run/tailscale/tailscaled.sock,readonly \\\n"
        )
        cmd = f"{image} caddy run --config /etc/caddy/Caddyfile"

    return f"""[Unit]
Description=Agent App Hub Caddy TLS Edge
After=network-online.target docker.service agent-app-hub-identity.service
Wants=network-online.target
Requires=docker.service agent-app-hub-identity.service

[Service]
ExecStartPre=-/usr/bin/docker rm -f agent-app-hub-caddy
ExecStart=/usr/bin/docker run --rm --name agent-app-hub-caddy --network host \\
    {group_flag}--cap-drop ALL --cap-add NET_BIND_SERVICE --security-opt no-new-privileges --read-only \\
    --tmpfs /tmp:rw,nosuid,noexec,size=16m --memory 192m \\
    --mount type=bind,src={CADDYFILE},dst=/etc/caddy/Caddyfile,readonly \\
{extra_mount}    --mount type=bind,src={DATA_DIR},dst=/data \\
    --mount type=bind,src={AUTH_SOCKET_DIR},dst=/run/agent-app-hub-identity \\
{share_mount}    -e XDG_DATA_HOME=/data -e XDG_CONFIG_HOME=/tmp \\
    {cmd}
ExecStop=/usr/bin/docker stop agent-app-hub-caddy
Restart=on-failure
RestartSec=3

[Install]
WantedBy=multi-user.target
"""


def render_coredns_unit() -> str:
    return f"""[Unit]
Description=Agent App Hub Split DNS CoreDNS
After=network-online.target docker.service tailscaled.service
Wants=network-online.target
Requires=docker.service

[Service]
ExecStartPre=-/usr/bin/docker rm -f agent-app-hub-coredns
ExecStart=/usr/bin/docker run --rm --name agent-app-hub-coredns --network host \\
    --cap-drop ALL --cap-add NET_BIND_SERVICE --security-opt no-new-privileges --read-only \\
    --memory 64m \\
    --mount type=bind,src={COREFILE},dst=/Corefile,readonly \\
    {COREDNS_IMAGE} -conf /Corefile
ExecStop=/usr/bin/docker stop agent-app-hub-coredns
Restart=on-failure
RestartSec=3

[Install]
WantedBy=multi-user.target
"""


def install(
    tailnet_ip: str,
    domain: str,
    routing_mode: str = "subdomain",
    hub_upstream: str = "127.0.0.1:3000",
    share_enabled: bool = True,
    extra_header_prefix: str = "",
    extra_actor_header: str = "",
    extra_route_snippet: str = "",
) -> None:
    CADDY_DIR.mkdir(parents=True, exist_ok=True)
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    TOKEN_PATH.parent.mkdir(parents=True, exist_ok=True)
    os.chmod(TOKEN_PATH.parent, 0o700)

    if routing_mode == "subdomain":
        if not TOKEN_PATH.is_file():
            raise RuntimeError(f"Missing Cloudflare token at {TOKEN_PATH}")
        os.chmod(TOKEN_PATH, 0o600)

    shutil.copy2(Path(__file__).with_name("identity.py"), IDENTITY_SCRIPT)
    os.chmod(IDENTITY_SCRIPT, 0o755)

    CADDYFILE.write_text(
        render_caddyfile(
            tailnet_ip,
            domain=domain,
            routing_mode=routing_mode,
            hub_upstream=hub_upstream,
            share_enabled=share_enabled,
            extra_header_prefix=extra_header_prefix,
            extra_actor_header=extra_actor_header,
            extra_route_snippet=extra_route_snippet,
        ),
        encoding="utf-8",
    )

    units = ["agent-app-hub-identity.service", "agent-app-hub-caddy.service"]

    if routing_mode == "subdomain":
        COREDNS_DIR.mkdir(parents=True, exist_ok=True)
        DOCKERFILE.write_text(DOCKERFILE_TEXT, encoding="utf-8")
        COREFILE.write_text(render_corefile(tailnet_ip, domain), encoding="utf-8")
        check = subprocess.run(["docker", "image", "inspect", CADDY_CF_IMAGE], capture_output=True)
        if check.returncode != 0:
            subprocess.run(["docker", "build", "-t", CADDY_CF_IMAGE, str(CADDY_DIR)], check=True)
        subprocess.run(["docker", "pull", COREDNS_IMAGE], check=True)
        Path("/etc/systemd/system/agent-app-hub-coredns.service").write_text(
            render_coredns_unit(), encoding="utf-8"
        )
        units.insert(1, "agent-app-hub-coredns.service")
    else:
        subprocess.run(["docker", "pull", CADDY_STOCK_IMAGE], check=True)
        subprocess.run(
            ["systemctl", "disable", "--now", "agent-app-hub-coredns.service"],
            check=False,
        )

    share_gid = None
    if share_enabled:
        try:
            share_gid = grp.getgrnam("agent-app-hub-share").gr_gid
        except KeyError:
            share_gid = None

    Path("/etc/systemd/system/agent-app-hub-identity.service").write_text(
        render_identity_unit(), encoding="utf-8"
    )
    Path("/etc/systemd/system/agent-app-hub-caddy.service").write_text(
        render_caddy_unit(routing_mode=routing_mode, share_gid=share_gid),
        encoding="utf-8",
    )

    subprocess.run(["systemctl", "daemon-reload"], check=True)
    subprocess.run(["systemctl", "enable", "--now", *units], check=True)
    subprocess.run(
        ["systemctl", "restart", "agent-app-hub-identity.service", "agent-app-hub-caddy.service"],
        check=True,
    )


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--tailnet-ip", required=True)
    parser.add_argument(
        "--domain",
        default=os.environ.get("AGENT_APP_HUB_DOMAIN", "apps.example.com"),
    )
    parser.add_argument(
        "--routing-mode",
        choices=["subdomain", "path"],
        default=os.environ.get("AGENT_APP_HUB_ROUTING_MODE", "subdomain"),
    )
    parser.add_argument(
        "--hub-upstream",
        default=f"127.0.0.1:{os.environ.get('AGENT_APP_HUB_PORT', '3000')}",
    )
    parser.add_argument(
        "--no-share",
        action="store_true",
        default=os.environ.get("AGENT_APP_HUB_FEATURE_SHARE", "true").lower() in ("0", "false", "no"),
    )
    parser.add_argument(
        "--extra-header-prefix",
        default=os.environ.get("AGENT_APP_HUB_EXTRA_HEADER_PREFIX", ""),
    )
    parser.add_argument(
        "--extra-actor-header",
        default=os.environ.get("AGENT_APP_HUB_EXTRA_ACTOR_HEADER", ""),
    )
    parser.add_argument(
        "--extra-caddy-snippet",
        default=os.environ.get("AGENT_APP_HUB_CADDY_EXTRA_SNIPPET", ""),
        help="Optional file containing extra Caddy directives placed inside route {} after forward_auth",
    )
    parser.add_argument("--render-only", action="store_true")
    args = parser.parse_args()
    extra_snippet = (
        Path(args.extra_caddy_snippet).read_text(encoding="utf-8")
        if args.extra_caddy_snippet and Path(args.extra_caddy_snippet).is_file()
        else ""
    )
    if args.render_only:
        print("=== Caddyfile ===")
        print(
            render_caddyfile(
                args.tailnet_ip,
                domain=args.domain,
                routing_mode=args.routing_mode,
                hub_upstream=args.hub_upstream,
                share_enabled=not args.no_share,
                extra_header_prefix=args.extra_header_prefix,
                extra_actor_header=args.extra_actor_header,
                extra_route_snippet=extra_snippet,
            )
        )
        if args.routing_mode == "subdomain":
            print("=== Corefile ===")
            print(render_corefile(args.tailnet_ip, args.domain))
        return 0
    install(
        args.tailnet_ip,
        domain=args.domain,
        routing_mode=args.routing_mode,
        hub_upstream=args.hub_upstream,
        share_enabled=not args.no_share,
        extra_header_prefix=args.extra_header_prefix,
        extra_actor_header=args.extra_actor_header,
        extra_route_snippet=extra_snippet,
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

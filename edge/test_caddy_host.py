"""Unit tests for edge/caddy_host.py."""
from __future__ import annotations

import unittest

import caddy_host


class CaddyHostTests(unittest.TestCase):
    def test_render_subdomain_caddyfile_has_wildcard_whois_and_unbuffered_sse(self):
        cfg = caddy_host.render_caddyfile("100.88.1.10", domain="apps.example.com")
        self.assertIn("https://apps.example.com, https://*.apps.example.com", cfg)
        self.assertIn("bind 100.88.1.10", cfg)
        self.assertIn("forward_auth unix//run/agent-app-hub-identity/auth.sock", cfg)
        self.assertIn("flush_interval -1", cfg)
        self.assertIn("request_header -X-Agent-App-Hub-User-Email", cfg)
        self.assertIn("request_header -X-Agent-App-Hub-Actor", cfg)
        self.assertIn("dns cloudflare {env.CF_API_TOKEN}", cfg)

    def test_render_path_mode_uses_tailscale_cert_without_cloudflare(self):
        cfg = caddy_host.render_caddyfile(
            "100.88.1.10",
            domain="mybox.tail123.ts.net",
            routing_mode="path",
            share_enabled=False,
        )
        self.assertIn("https://mybox.tail123.ts.net {", cfg)
        self.assertIn("get_certificate tailscale", cfg)
        self.assertNotIn("cloudflare", cfg)
        self.assertNotIn("share.sock", cfg)

    def test_share_only_after_identity_on_hub(self):
        cfg = caddy_host.render_caddyfile("100.88.1.10", domain="apps.example.com", share_enabled=True)
        self.assertLess(cfg.index("forward_auth"), cfg.index("reverse_proxy @sharing"))
        self.assertIn("host apps.example.com", cfg)
        self.assertIn("path /api/platform/apps/*/share", cfg)
        unit = caddy_host.render_caddy_unit(routing_mode="subdomain", share_gid=1234)
        self.assertIn("--group-add 1234 --cap-drop ALL", unit)
        self.assertIn("dst=/run/agent-app-hub-share,readonly", unit)

    def test_render_corefile_wildcards_apps_zone(self):
        core = caddy_host.render_corefile("100.88.1.10", domain="apps.example.com")
        self.assertIn("apps.example.com:53", core)
        self.assertIn("100.88.1.10", core)
        self.assertIn("template IN A apps.example.com", core)

    def test_rejects_non_tailnet_ip(self):
        with self.assertRaises(ValueError):
            caddy_host.render_caddyfile("10.102.1.50", domain="apps.example.com")

    def test_extra_header_prefix_stripped_and_copied(self):
        cfg = caddy_host.render_caddyfile(
            "100.88.1.10",
            domain="apps.example.com",
            extra_header_prefix="X-Custom",
            extra_actor_header="X-Legacy-Actor",
            extra_route_snippet="@docs {\n    host docs.apps.example.com\n}\nencode @docs zstd gzip",
        )
        self.assertIn("request_header -X-Custom-User-Email", cfg)
        self.assertIn("request_header -X-Legacy-Actor", cfg)
        self.assertIn("copy_headers X-Agent-App-Hub-User-Email X-Agent-App-Hub-User-Name X-Agent-App-Hub-Actor X-Custom-User-Email X-Custom-User-Name X-Legacy-Actor", cfg)
        self.assertLess(cfg.index("forward_auth"), cfg.index("encode @docs zstd gzip"))
        self.assertLess(cfg.index("encode @docs zstd gzip"), cfg.index("reverse_proxy 127.0.0.1"))


if __name__ == "__main__":
    unittest.main()

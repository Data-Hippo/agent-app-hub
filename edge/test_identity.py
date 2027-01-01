"""Unit tests for edge/identity.py."""
from __future__ import annotations

import unittest

import identity


def _human_whois(ip: str, email: str, display_name: str = "") -> dict:
    return {
        "Node": {"Addresses": [f"{ip}/32"], "Tags": []},
        "UserProfile": {"LoginName": email, "DisplayName": display_name},
    }


def _tagged_whois(ip: str, tags: list[str]) -> dict:
    return {
        "Node": {"Addresses": [f"{ip}/32"], "Tags": tags},
        "UserProfile": {"LoginName": "tagged-devices"},
    }


class IdentityAuthTests(unittest.TestCase):
    def setUp(self):
        self.cfg_open = identity.IdentityConfig(
            domain="apps.example.com",
            routing_mode="subdomain",
            allowed_users=("*",),
            agent_tag="tag:agent-app-hub-agent",
            agent_api_enabled=True,
        )
        self.cfg_allowlist = identity.IdentityConfig(
            domain="apps.example.com",
            routing_mode="subdomain",
            allowed_users=("alice@example.com", "bob@example.com"),
            agent_tag="tag:agent-app-hub-agent",
            agent_api_enabled=True,
        )

    def test_any_tailnet_human_allowed_when_wildcard_enabled(self):
        hdrs = identity.authorize_request(
            "100.80.1.5",
            _human_whois("100.80.1.5", "alice@example.com", "Alice Smith"),
            "apps.example.com",
            "/",
            self.cfg_open,
        )
        self.assertEqual(hdrs["X-Agent-App-Hub-User-Email"], "alice@example.com")
        self.assertEqual(hdrs["X-Agent-App-Hub-User-Name"], "Alice Smith")
        self.assertEqual(hdrs["X-Agent-App-Hub-Actor"], "human")

    def test_allowlist_denies_unknown_human(self):
        with self.assertRaises(ValueError):
            identity.authorize_request(
                "100.80.1.5",
                _human_whois("100.80.1.5", "outsider@example.com"),
                "apps.example.com",
                "/",
                self.cfg_allowlist,
            )

    def test_non_tailnet_ip_denied(self):
        with self.assertRaises(ValueError):
            identity.authorize_request(
                "10.102.1.10",
                _human_whois("10.102.1.10", "alice@example.com"),
                "apps.example.com",
                "/",
                self.cfg_open,
            )

    def test_ip_mismatch_denied(self):
        with self.assertRaises(ValueError):
            identity.authorize_request(
                "100.80.1.5",
                _human_whois("100.80.1.99", "alice@example.com"),
                "apps.example.com",
                "/",
                self.cfg_open,
            )

    def test_agent_allowed_on_platform_api_and_subdomains_only(self):
        whois = _tagged_whois("100.90.2.3", ["tag:agent-app-hub-agent"])
        hdrs = identity.authorize_request(
            "100.90.2.3", whois, "apps.example.com", "/api/platform/apps", self.cfg_open
        )
        self.assertEqual(hdrs["X-Agent-App-Hub-Actor"], "agent")

        hdrs_app = identity.authorize_request(
            "100.90.2.3", whois, "demo.apps.example.com", "/api/state", self.cfg_open
        )
        self.assertEqual(hdrs_app["X-Agent-App-Hub-Actor"], "agent")

    def test_agent_strictly_denied_on_herdr_and_shell(self):
        whois = _tagged_whois("100.90.2.3", ["tag:agent-app-hub-agent"])
        for host, uri in [
            ("apps.example.com", "/_herdr"),
            ("apps.example.com", "/_herdr/"),
            ("apps.example.com", "/_herdr/ws"),
            ("apps.example.com", "/app/demo"),
            ("apps.example.com", "/"),
            ("demo.apps.example.com", "/_herdr/ws"),
            ("herdr.apps.example.com", "/"),
            ("herdr.apps.example.com", "/ws"),
        ]:
            with self.assertRaises(ValueError, msg=f"Should deny {host}{uri}"):
                identity.authorize_request("100.90.2.3", whois, host, uri, self.cfg_open)

    def test_agent_denied_when_feature_disabled(self):
        cfg = identity.IdentityConfig(
            domain="apps.example.com",
            agent_api_enabled=False,
        )
        whois = _tagged_whois("100.90.2.3", ["tag:agent-app-hub-agent"])
        with self.assertRaises(ValueError):
            identity.authorize_request(
                "100.90.2.3", whois, "apps.example.com", "/api/platform/apps", cfg
            )

    def test_path_mode_rejects_subdomains(self):
        cfg = identity.IdentityConfig(
            domain="mybox.tail123.ts.net",
            routing_mode="path",
        )
        hdrs = identity.authorize_request(
            "100.80.1.5",
            _human_whois("100.80.1.5", "alice@example.com"),
            "mybox.tail123.ts.net",
            "/s/demo/",
            cfg,
        )
        self.assertEqual(hdrs["X-Agent-App-Hub-Actor"], "human")
        with self.assertRaises(ValueError):
            identity.authorize_request(
                "100.80.1.5",
                _human_whois("100.80.1.5", "alice@example.com"),
                "demo.mybox.tail123.ts.net",
                "/",
                cfg,
            )

    def test_extra_header_prefix_emits_compatibility_headers(self):
        cfg = identity.IdentityConfig(
            domain="apps.example.com",
            extra_header_prefix="X-Custom",
            extra_actor_header="X-Legacy-Actor",
        )
        hdrs = identity.authorize_request(
            "100.80.1.5",
            _human_whois("100.80.1.5", "alice@example.com", "Alice"),
            "apps.example.com",
            "/",
            cfg,
        )
        self.assertEqual(hdrs["X-Agent-App-Hub-User-Email"], "alice@example.com")
        self.assertEqual(hdrs["X-Custom-User-Email"], "alice@example.com")
        self.assertEqual(hdrs["X-Custom-User-Name"], "Alice")
        self.assertEqual(hdrs["X-Legacy-Actor"], "human")


if __name__ == "__main__":
    unittest.main()

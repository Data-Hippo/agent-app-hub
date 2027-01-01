"""Tests for self-hosted libsql-server (sqld) host configuration."""
from __future__ import annotations

import tempfile
import unittest
from pathlib import Path

import sqld_host


class SqldHostTests(unittest.TestCase):
    def test_sqld_unit_enforces_namespaces_and_localhost_binding(self) -> None:
        unit = sqld_host.render_sqld_unit(backups_enabled=True)
        self.assertIn("--http-listen-addr 127.0.0.1:8080", unit)
        self.assertIn("--admin-listen-addr 127.0.0.1:8081", unit)
        self.assertIn("--enable-namespaces", unit)
        self.assertIn("--disable-default-namespace", unit)
        self.assertIn("--auth-jwt-key-file /run/sqld/jwt.pub", unit)
        self.assertIn("--admin-auth-key", unit)
        self.assertIn("--memory 320m", unit)
        self.assertIn("ExecStopPost=-/usr/local/bin/agent-app-hub-sqld-backup", unit)

    def test_sqld_unit_omits_backup_hook_when_disabled(self) -> None:
        unit = sqld_host.render_sqld_unit(backups_enabled=False)
        self.assertNotIn("ExecStopPost", unit)

    def test_backup_script_supports_s3_and_local_targets(self) -> None:
        s3_script = sqld_host.render_backup_script(
            s3_bucket="my-r2-bucket", s3_endpoint="https://acct.r2.cloudflarestorage.com"
        )
        self.assertIn("src_conn.backup(dst_conn)", s3_script)
        self.assertIn("my-r2-bucket", s3_script)
        self.assertIn("https://acct.r2.cloudflarestorage.com", s3_script)
        local_script = sqld_host.render_backup_script(s3_bucket="")
        self.assertIn("shutil.copy2(snap, dest)", local_script)

    def test_upsert_env_vars_replaces_and_appends(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            p = Path(tmp) / "hub.env"
            p.write_text("AGENT_APP_HUB_PLATFORM_TOKEN=abc\nSQLD_ADMIN_KEY=old\n", encoding="utf-8")
            sqld_host.upsert_env_vars(p, {"SQLD_ADMIN_KEY": "new", "SQLD_HTTP_PORT": "8080"})
            text = p.read_text(encoding="utf-8")
            self.assertIn("AGENT_APP_HUB_PLATFORM_TOKEN=abc\n", text)
            self.assertIn("SQLD_ADMIN_KEY=new\n", text)
            self.assertIn("SQLD_HTTP_PORT=8080\n", text)
            self.assertNotIn("old", text)


if __name__ == "__main__":
    unittest.main()

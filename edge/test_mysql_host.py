"""Tests for optional self-hosted MySQL 8.4 host configuration."""
from __future__ import annotations

import unittest

import mysql_host


class MysqlHostTests(unittest.TestCase):
    def test_mysql_unit_binds_strictly_to_loopback_and_disables_mysqlx(self) -> None:
        unit = mysql_host.render_mysql_unit(backups_enabled=True)
        self.assertIn("--bind-address=127.0.0.1", unit)
        self.assertIn("--port=3306", unit)
        self.assertIn("--mysqlx=0", unit)
        self.assertIn("MYSQL_ROOT_PASSWORD_FILE=/run/secrets/mysql-root-password", unit)
        self.assertIn("ExecStopPost=-/usr/local/bin/agent-app-hub-mysql-backup", unit)

    def test_db_identifiers_sanitize_slug_and_enforce_mysql_user_length(self) -> None:
        db, user = mysql_host.db_identifiers("team-expense-tracker-2026-long-appname")
        self.assertTrue(db.startswith("aah_team_expense"))
        self.assertLessEqual(len(user), 32)
        with self.assertRaises(ValueError):
            mysql_host.db_identifiers("Bad_Slug!")

    def test_backup_script_uses_single_transaction_and_supports_s3_or_local(self) -> None:
        script = mysql_host.render_backup_script(s3_bucket="my-bucket")
        self.assertIn("--single-transaction", script)
        self.assertIn("my-bucket", script)
        local_script = mysql_host.render_backup_script(s3_bucket="")
        self.assertIn("shutil.copy2(out_file, dest)", local_script)


if __name__ == "__main__":
    unittest.main()

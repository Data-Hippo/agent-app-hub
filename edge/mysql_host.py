#!/usr/bin/env python3
"""Install & manage optional self-hosted MySQL 8.4 LTS for AgentAppHub.

Provides per-app isolated databases and least-privilege users on loopback (127.0.0.1:3306),
plus optional crash-consistent mysqldump backups to local disk or S3-compatible storage.
"""
from __future__ import annotations

import argparse
import os
import re
import secrets
import shutil
import subprocess
from pathlib import Path

MYSQL_IMAGE = "mysql:8.4"
MYSQL_PORT = int(os.environ.get("MYSQL_PORT", "3306"))

AGENT_APP_HUB_ROOT = Path(os.environ.get("AGENT_APP_HUB_ROOT", "/srv/agent-app-hub"))
DATA_ROOT = Path(os.environ.get("AGENT_APP_HUB_MYSQL_DATA", "/srv/agent-app-hub-mysql"))
PRIVATE_DIR = Path("/srv/agent-app-hub-edge/private")
ROOT_PASS_PATH = PRIVATE_DIR / "mysql-root-password"
HUB_ENV_DIR = AGENT_APP_HUB_ROOT / ".env"
HUB_ENV_PATH = HUB_ENV_DIR / "hub.env"
BACKUP_SCRIPT_PATH = Path("/usr/local/bin/agent-app-hub-mysql-backup")
SLUG_RE = re.compile(r"^[a-z0-9][a-z0-9-]{0,39}$")


def db_identifiers(slug: str) -> tuple[str, str]:
    if not SLUG_RE.fullmatch(slug):
        raise ValueError(f"Invalid slug: {slug!r}")
    safe = slug.replace("-", "_")
    # MySQL username limit is 32 chars
    db_name = f"aah_{safe}"[:64]
    user_name = f"hh_{safe}"[:32]
    return db_name, user_name


def render_mysql_unit(port: int = MYSQL_PORT, backups_enabled: bool = False) -> str:
    stop_post = f"ExecStopPost=-{BACKUP_SCRIPT_PATH}\n" if backups_enabled else ""
    return f"""[Unit]
Description=Agent App Hub self-hosted MySQL 8.4 LTS (multi-database)
After=network-online.target docker.service
Wants=network-online.target
Requires=docker.service

[Service]
ExecStartPre=-/usr/bin/docker rm -f agent-app-hub-mysql
ExecStart=/usr/bin/docker run --rm --name agent-app-hub-mysql --network host \\
    --security-opt no-new-privileges --memory 512m \\
    --mount type=bind,src={DATA_ROOT},dst=/var/lib/mysql \\
    --mount type=bind,src={ROOT_PASS_PATH},dst=/run/secrets/mysql-root-password,readonly \\
    -e MYSQL_ROOT_PASSWORD_FILE=/run/secrets/mysql-root-password \\
    {MYSQL_IMAGE} \\
    --bind-address=127.0.0.1 \\
    --port={port} \\
    --mysqlx=0 \\
    --performance_schema=OFF \\
    --innodb_buffer_pool_size=128M
ExecStop=/usr/bin/docker stop -t 20 agent-app-hub-mysql
{stop_post}Restart=on-failure
RestartSec=5

[Install]
WantedBy=multi-user.target
"""


def render_backup_script(
    s3_bucket: str = "",
    s3_endpoint: str = "",
    local_dir: str = "/srv/agent-app-hub/backups/mysql",
) -> str:
    return f"""#!/usr/bin/env python3
\"\"\"Crash-consistent mysqldump backup of all aah_* MySQL databases.\"\"\"
from __future__ import annotations

import gzip
import hashlib
import json
import shutil
import subprocess
import tempfile
from pathlib import Path

ROOT_PASS_PATH = Path("{ROOT_PASS_PATH}")
STATE_PATH = Path("{DATA_ROOT}/.backup-sha256.json")
BUCKET = {s3_bucket!r}
ENDPOINT = {s3_endpoint!r}
LOCAL_DIR = Path({local_dir!r})


def main() -> int:
    if not ROOT_PASS_PATH.is_file():
        return 0
    pw = ROOT_PASS_PATH.read_text(encoding="utf-8").strip()
    env_flag = f"MYSQL_PWD={{pw}}"
    res = subprocess.run(
        [
            "docker", "exec", "-e", env_flag, "agent-app-hub-mysql",
            "mysql", "-N", "-B", "-u", "root", "-e",
            "SHOW DATABASES LIKE 'agent-app-hub\\_%';",
        ],
        capture_output=True,
        text=True,
    )
    if res.returncode != 0:
        return 0
    dbs = [line.strip() for line in res.stdout.splitlines() if line.strip()]
    if not dbs:
        return 0

    prev = json.loads(STATE_PATH.read_text(encoding="utf-8")) if STATE_PATH.is_file() else {{}}
    next_state = dict(prev)
    saved = 0
    with tempfile.TemporaryDirectory(prefix="mysql-bkp-") as tmp:
        for db in dbs:
            raw = subprocess.check_output(
                [
                    "docker", "exec", "-e", env_flag, "agent-app-hub-mysql",
                    "mysqldump", "--single-transaction", "--quick", "--skip-dump-date",
                    "-u", "root", db,
                ]
            )
            digest = hashlib.sha256(raw).hexdigest()
            key = f"mysql/{{db}}.sql.gz"
            if prev.get(key) == digest:
                continue
            out_file = Path(tmp) / f"{{db}}.sql.gz"
            out_file.write_bytes(gzip.compress(raw))
            if BUCKET:
                cmd = ["aws", "s3", "cp", str(out_file), f"s3://{{BUCKET}}/{{key}}", "--only-show-errors"]
                if ENDPOINT:
                    cmd.extend(["--endpoint-url", ENDPOINT])
                subprocess.run(cmd, check=True)
            else:
                dest = LOCAL_DIR / f"{{db}}.sql.gz"
                dest.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(out_file, dest)
            next_state[key] = digest
            saved += 1

    STATE_PATH.write_text(json.dumps(next_state, indent=2, sort_keys=True) + "\\n", encoding="utf-8")
    print(f"[mysql-backup] checked {{len(dbs)}} db(s), saved {{saved}} changed dump(s)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
"""


def render_backup_service() -> str:
    return f"""[Unit]
Description=Hot backup Agent App Hub self-hosted MySQL databases
After=network-online.target agent-app-hub-mysql.service

[Service]
Type=oneshot
EnvironmentFile=-/etc/agent-app-hub/config.env
ExecStart={BACKUP_SCRIPT_PATH}
"""


def render_backup_timer() -> str:
    return """[Unit]
Description=Periodic hot backup of Agent App Hub self-hosted MySQL databases

[Timer]
OnBootSec=3min
OnUnitActiveSec=15min
AccuracySec=60s
Persistent=true

[Install]
WantedBy=timers.target
"""


def ensure_root_password() -> str:
    DATA_ROOT.mkdir(parents=True, exist_ok=True)
    PRIVATE_DIR.mkdir(parents=True, exist_ok=True)
    os.chmod(PRIVATE_DIR, 0o700)
    if not ROOT_PASS_PATH.is_file() or not ROOT_PASS_PATH.read_text(encoding="utf-8").strip():
        pw = secrets.token_hex(24)
        ROOT_PASS_PATH.write_text(pw + "\n", encoding="utf-8")
    else:
        pw = ROOT_PASS_PATH.read_text(encoding="utf-8").strip()
    os.chmod(ROOT_PASS_PATH, 0o600)
    return pw


def install(
    backups_enabled: bool = False,
    s3_bucket: str = "",
    s3_endpoint: str = "",
    local_dir: str = "/srv/agent-app-hub/backups/mysql",
) -> None:
    ensure_root_password()
    check = subprocess.run(["docker", "image", "inspect", MYSQL_IMAGE], capture_output=True)
    if check.returncode != 0:
        subprocess.run(["docker", "pull", MYSQL_IMAGE], check=True)

    Path("/etc/systemd/system/agent-app-hub-mysql.service").write_text(
        render_mysql_unit(backups_enabled=backups_enabled), encoding="utf-8"
    )
    units = ["agent-app-hub-mysql.service"]
    if backups_enabled:
        BACKUP_SCRIPT_PATH.write_text(
            render_backup_script(s3_bucket=s3_bucket, s3_endpoint=s3_endpoint, local_dir=local_dir),
            encoding="utf-8",
        )
        os.chmod(BACKUP_SCRIPT_PATH, 0o755)
        Path("/etc/systemd/system/agent-app-hub-mysql-backup.service").write_text(
            render_backup_service(), encoding="utf-8"
        )
        Path("/etc/systemd/system/agent-app-hub-mysql-backup.timer").write_text(
            render_backup_timer(), encoding="utf-8"
        )
        units.append("agent-app-hub-mysql-backup.timer")
    else:
        subprocess.run(
            ["systemctl", "disable", "--now", "agent-app-hub-mysql-backup.timer"],
            check=False,
        )

    subprocess.run(["systemctl", "daemon-reload"], check=True)
    subprocess.run(["systemctl", "enable", "--now", *units], check=True)
    subprocess.run(["systemctl", "restart", "agent-app-hub-mysql.service"], check=True)


def provision_app_db(slug: str) -> dict[str, str]:
    """Create an isolated MySQL database and least-privilege user for one app slug."""
    db_name, user_name = db_identifiers(slug)
    root_pw = ROOT_PASS_PATH.read_text(encoding="utf-8").strip()
    app_pw = secrets.token_hex(20)
    sql = (
        f"CREATE DATABASE IF NOT EXISTS `{db_name}` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci; "
        f"CREATE USER IF NOT EXISTS '{user_name}'@'127.0.0.1' IDENTIFIED BY '{app_pw}'; "
        f"ALTER USER '{user_name}'@'127.0.0.1' IDENTIFIED BY '{app_pw}'; "
        f"GRANT ALL PRIVILEGES ON `{db_name}`.* TO '{user_name}'@'127.0.0.1'; "
        f"FLUSH PRIVILEGES;"
    )
    subprocess.run(
        [
            "docker",
            "exec",
            "-e",
            f"MYSQL_PWD={root_pw}",
            "agent-app-hub-mysql",
            "mysql",
            "-u",
            "root",
            "-e",
            sql,
        ],
        check=True,
    )
    return {
        "MYSQL_HOST": "127.0.0.1",
        "MYSQL_PORT": str(MYSQL_PORT),
        "MYSQL_DATABASE": db_name,
        "MYSQL_USER": user_name,
        "MYSQL_PASSWORD": app_pw,
        "DATABASE_URL": f"mysql://{user_name}:{app_pw}@127.0.0.1:{MYSQL_PORT}/{db_name}",
    }


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--render-only", action="store_true")
    parser.add_argument("--provision", help="Provision a database and user for the given app slug")
    parser.add_argument(
        "--backups",
        action="store_true",
        default=os.environ.get("AGENT_APP_HUB_FEATURE_BACKUPS", "false").lower() in ("1", "true", "yes"),
    )
    parser.add_argument("--s3-bucket", default=os.environ.get("AGENT_APP_HUB_BACKUP_S3_BUCKET", ""))
    parser.add_argument("--s3-endpoint", default=os.environ.get("AGENT_APP_HUB_BACKUP_S3_ENDPOINT", ""))
    parser.add_argument("--local-dir", default=os.environ.get("AGENT_APP_HUB_BACKUP_LOCAL_DIR", "/srv/agent-app-hub/backups/mysql"))
    args = parser.parse_args()
    if args.render_only:
        print("=== agent-app-hub-mysql.service ===")
        print(render_mysql_unit(backups_enabled=args.backups))
        return 0
    if args.provision:
        env = provision_app_db(args.provision)
        for k, v in env.items():
            print(f"{k}={v}")
        return 0
    install(
        backups_enabled=args.backups,
        s3_bucket=args.s3_bucket,
        s3_endpoint=args.s3_endpoint,
        local_dir=args.local_dir,
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

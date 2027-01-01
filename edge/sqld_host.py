#!/usr/bin/env python3
"""Install & manage self-hosted Turso (libsql-server / sqld) for AgentAppHub.

Provides per-app isolated namespaces with Ed25519 JWT authentication on loopback,
plus optional crash-consistent SQLite hot backups to local disk or any S3-compatible
bucket (AWS S3, Cloudflare R2, Backblaze B2, MinIO).
"""
from __future__ import annotations

import argparse
import os
import secrets
import shutil
import subprocess
from pathlib import Path

SQLD_IMAGE = "ghcr.io/tursodatabase/libsql-server@sha256:df2fc3d8753aa096b0df0d1f2a16d6009442992f62b2bc6292d96b8a3f5f6de9"
SQLD_HTTP_PORT = int(os.environ.get("SQLD_HTTP_PORT", "8080"))
SQLD_ADMIN_PORT = int(os.environ.get("SQLD_ADMIN_PORT", "8081"))

AGENT_APP_HUB_ROOT = Path(os.environ.get("AGENT_APP_HUB_ROOT", "/srv/agent-app-hub"))
DATA_ROOT = Path(os.environ.get("AGENT_APP_HUB_SQLD_DATA", "/srv/agent-app-hub-sqld"))
EDGE_ROOT = Path(os.environ.get("AGENT_APP_HUB_EDGE_ROOT", "/srv/agent-app-hub-edge"))
EDGE_SQLD_DIR = EDGE_ROOT / "sqld"
PRIVATE_DIR = EDGE_ROOT / "private"
JWT_PUB_PATH = EDGE_SQLD_DIR / "jwt.pub"
ADMIN_KEY_PATH = PRIVATE_DIR / "sqld-admin-key"
DEFAULT_OWNER = os.environ.get("AGENT_APP_HUB_USER", "agent-app-hub")

HUB_ENV_DIR = AGENT_APP_HUB_ROOT / ".env"
JWT_PRIV_PATH = HUB_ENV_DIR / "sqld-jwt.pem"
HUB_ENV_PATH = HUB_ENV_DIR / "hub.env"
BACKUP_SCRIPT_PATH = Path("/usr/local/bin/agent-app-hub-sqld-backup")


def render_sqld_unit(
    http_port: int = SQLD_HTTP_PORT,
    admin_port: int = SQLD_ADMIN_PORT,
    backups_enabled: bool = False,
) -> str:
    stop_post = f"ExecStopPost=-{BACKUP_SCRIPT_PATH}\n" if backups_enabled else ""
    return f"""[Unit]
Description=Agent App Hub self-hosted Turso libsql-server (sqld, multi-namespace)
After=network-online.target docker.service
Wants=network-online.target
Requires=docker.service

[Service]
ExecStartPre=-/usr/bin/docker rm -f agent-app-hub-sqld
ExecStart=/usr/bin/docker run --rm --name agent-app-hub-sqld --network host \\
    --security-opt no-new-privileges --memory 320m \\
    --mount type=bind,src={DATA_ROOT},dst=/var/lib/sqld \\
    --mount type=bind,src={JWT_PUB_PATH},dst=/run/sqld/jwt.pub,readonly \\
    --mount type=bind,src={ADMIN_KEY_PATH},dst=/run/sqld/admin-key,readonly \\
    -e RUST_LOG=info \\
    --entrypoint /bin/sh {SQLD_IMAGE} -ec \\
    'exec /bin/sqld \\
      --db-path /var/lib/sqld/data.sqld \\
      --http-listen-addr 127.0.0.1:{http_port} \\
      --admin-listen-addr 127.0.0.1:{admin_port} \\
      --admin-auth-key "$(cat /run/sqld/admin-key)" \\
      --enable-namespaces \\
      --disable-default-namespace \\
      --auth-jwt-key-file /run/sqld/jwt.pub \\
      --soft-heap-limit-mb 128 \\
      --hard-heap-limit-mb 256 \\
      --max-active-namespaces 32 \\
      --no-welcome \\
      --disable-metrics'
ExecStop=/usr/bin/docker stop -t 15 agent-app-hub-sqld
{stop_post}Restart=on-failure
RestartSec=3

[Install]
WantedBy=multi-user.target
"""


def render_backup_script(
    s3_bucket: str = "",
    s3_endpoint: str = "",
    local_dir: str = "/srv/agent-app-hub/backups/sqld",
) -> str:
    return f"""#!/usr/bin/env python3
\"\"\"Crash-consistent hot backup of all sqld namespaces + metastore (S3-compatible or local).\"\"\"
from __future__ import annotations

import hashlib
import json
import shutil
import sqlite3
import subprocess
import tempfile
from pathlib import Path

DATA_DIR = Path("{DATA_ROOT}/data.sqld")
STATE_PATH = Path("{DATA_ROOT}/.backup-sha256.json")
BUCKET = {s3_bucket!r}
ENDPOINT = {s3_endpoint!r}
LOCAL_DIR = Path({local_dir!r})


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def hot_backup(src: Path, dst: Path) -> None:
    dst.parent.mkdir(parents=True, exist_ok=True)
    src_conn = sqlite3.connect(f"file:{{src}}?mode=ro", uri=True, timeout=15.0)
    dst_conn = sqlite3.connect(str(dst))
    try:
        src_conn.backup(dst_conn)
    finally:
        dst_conn.close()
        src_conn.close()


def main() -> int:
    if not DATA_DIR.is_dir():
        return 0
    prev: dict[str, str] = {{}}
    if STATE_PATH.is_file():
        try:
            prev = json.loads(STATE_PATH.read_text(encoding="utf-8"))
        except Exception:
            prev = {{}}

    targets: list[tuple[Path, str]] = []
    meta = DATA_DIR / "metastore" / "data"
    if meta.is_file():
        targets.append((meta, "metastore/data.sqlite3"))

    dbs_dir = DATA_DIR / "dbs"
    if dbs_dir.is_dir():
        for ns_dir in sorted(dbs_dir.iterdir()):
            db_file = ns_dir / "data"
            if ns_dir.is_dir() and db_file.is_file():
                targets.append((db_file, f"namespaces/{{ns_dir.name}}.sqlite3"))

    if not targets:
        return 0

    next_state = dict(prev)
    saved = 0
    with tempfile.TemporaryDirectory(prefix="sqld-bkp-") as tmp:
        tmp_path = Path(tmp)
        for src, rel_key in targets:
            snap = tmp_path / rel_key
            try:
                hot_backup(src, snap)
            except Exception as exc:
                print(f"[sqld-backup] skip {{rel_key}}: {{exc}}")
                continue
            digest = sha256_file(snap)
            if prev.get(rel_key) == digest:
                continue
            if BUCKET:
                cmd = ["aws", "s3", "cp", str(snap), f"s3://{{BUCKET}}/{{rel_key}}", "--only-show-errors"]
                if ENDPOINT:
                    cmd.extend(["--endpoint-url", ENDPOINT])
                subprocess.run(cmd, check=True)
            else:
                dest = LOCAL_DIR / rel_key
                dest.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(snap, dest)
            next_state[rel_key] = digest
            saved += 1

    STATE_PATH.write_text(json.dumps(next_state, indent=2, sort_keys=True) + "\\n", encoding="utf-8")
    target_desc = f"s3://{{BUCKET}}" if BUCKET else str(LOCAL_DIR)
    print(f"[sqld-backup] checked {{len(targets)}} db(s), saved {{saved}} changed snapshot(s) to {{target_desc}}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
"""


def render_backup_service() -> str:
    return f"""[Unit]
Description=Hot backup Agent App Hub self-hosted sqld namespaces
After=network-online.target

[Service]
Type=oneshot
EnvironmentFile=-/etc/agent-app-hub/config.env
ExecStart={BACKUP_SCRIPT_PATH}
"""


def render_backup_timer() -> str:
    return """[Unit]
Description=Periodic hot backup of Agent App Hub self-hosted sqld namespaces

[Timer]
OnBootSec=2min
OnUnitActiveSec=5min
AccuracySec=30s
Persistent=true

[Install]
WantedBy=timers.target
"""


def upsert_env_vars(env_path: Path, updates: dict[str, str]) -> None:
    lines: list[str] = []
    if env_path.is_file():
        lines = env_path.read_text(encoding="utf-8").splitlines()
    seen: set[str] = set()
    out: list[str] = []
    for line in lines:
        stripped = line.strip()
        if stripped and not stripped.startswith("#") and "=" in stripped:
            k = stripped.split("=", 1)[0].strip()
            if k in updates:
                if k not in seen:
                    out.append(f"{k}={updates[k]}")
                    seen.add(k)
                continue
        out.append(line)
    for k, v in updates.items():
        if k not in seen:
            out.append(f"{k}={v}")
    env_path.write_text("\n".join(out).rstrip("\n") + "\n", encoding="utf-8")


def ensure_keys(owner: str = DEFAULT_OWNER) -> str:
    DATA_ROOT.mkdir(parents=True, exist_ok=True)
    EDGE_SQLD_DIR.mkdir(parents=True, exist_ok=True)
    PRIVATE_DIR.mkdir(parents=True, exist_ok=True)
    os.chmod(PRIVATE_DIR, 0o700)
    HUB_ENV_DIR.mkdir(parents=True, exist_ok=True)
    os.chmod(HUB_ENV_DIR, 0o700)

    if not JWT_PRIV_PATH.is_file():
        subprocess.run(
            ["openssl", "genpkey", "-algorithm", "ED25519", "-out", str(JWT_PRIV_PATH)],
            check=True,
        )
    shutil.chown(JWT_PRIV_PATH, user=owner, group=owner)
    os.chmod(JWT_PRIV_PATH, 0o600)

    subprocess.run(
        ["openssl", "pkey", "-in", str(JWT_PRIV_PATH), "-pubout", "-out", str(JWT_PUB_PATH)],
        check=True,
    )
    os.chmod(JWT_PUB_PATH, 0o644)

    if not ADMIN_KEY_PATH.is_file() or not ADMIN_KEY_PATH.read_text(encoding="utf-8").strip():
        admin_key = secrets.token_hex(32)
        ADMIN_KEY_PATH.write_text(admin_key + "\n", encoding="utf-8")
    else:
        admin_key = ADMIN_KEY_PATH.read_text(encoding="utf-8").strip()
    os.chmod(ADMIN_KEY_PATH, 0o600)

    upsert_env_vars(
        HUB_ENV_PATH,
        {
            "SQLD_ADMIN_URL": f"http://127.0.0.1:{SQLD_ADMIN_PORT}",
            "SQLD_ADMIN_KEY": admin_key,
            "SQLD_HTTP_PORT": str(SQLD_HTTP_PORT),
            "SQLD_JWT_PRIVATE_KEY": str(JWT_PRIV_PATH),
        },
    )
    shutil.chown(HUB_ENV_PATH, user=owner, group=owner)
    os.chmod(HUB_ENV_PATH, 0o600)
    return admin_key


def install(
    backups_enabled: bool = False,
    s3_bucket: str = "",
    s3_endpoint: str = "",
    local_dir: str = "/srv/agent-app-hub/backups/sqld",
) -> None:
    ensure_keys()

    check = subprocess.run(["docker", "image", "inspect", SQLD_IMAGE], capture_output=True)
    if check.returncode != 0:
        subprocess.run(["docker", "pull", SQLD_IMAGE], check=True)

    Path("/etc/systemd/system/agent-app-hub-sqld.service").write_text(
        render_sqld_unit(backups_enabled=backups_enabled), encoding="utf-8"
    )

    units = ["agent-app-hub-sqld.service"]
    if backups_enabled:
        BACKUP_SCRIPT_PATH.write_text(
            render_backup_script(s3_bucket=s3_bucket, s3_endpoint=s3_endpoint, local_dir=local_dir),
            encoding="utf-8",
        )
        os.chmod(BACKUP_SCRIPT_PATH, 0o755)
        Path("/etc/systemd/system/agent-app-hub-sqld-backup.service").write_text(
            render_backup_service(), encoding="utf-8"
        )
        Path("/etc/systemd/system/agent-app-hub-sqld-backup.timer").write_text(
            render_backup_timer(), encoding="utf-8"
        )
        units.append("agent-app-hub-sqld-backup.timer")
    else:
        subprocess.run(
            ["systemctl", "disable", "--now", "agent-app-hub-sqld-backup.timer"],
            check=False,
        )

    subprocess.run(["systemctl", "daemon-reload"], check=True)
    subprocess.run(["systemctl", "enable", "--now", *units], check=True)
    subprocess.run(["systemctl", "restart", "agent-app-hub-sqld.service"], check=True)


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--render-only", action="store_true")
    parser.add_argument(
        "--backups",
        action="store_true",
        default=os.environ.get("AGENT_APP_HUB_FEATURE_BACKUPS", "false").lower() in ("1", "true", "yes"),
    )
    parser.add_argument(
        "--s3-bucket",
        default=os.environ.get("AGENT_APP_HUB_BACKUP_S3_BUCKET", ""),
    )
    parser.add_argument(
        "--s3-endpoint",
        default=os.environ.get("AGENT_APP_HUB_BACKUP_S3_ENDPOINT", ""),
    )
    parser.add_argument(
        "--local-dir",
        default=os.environ.get("AGENT_APP_HUB_BACKUP_LOCAL_DIR", "/srv/agent-app-hub/backups/sqld"),
    )
    args = parser.parse_args()
    if args.render_only:
        print("=== agent-app-hub-sqld.service ===")
        print(render_sqld_unit(backups_enabled=args.backups))
        if args.backups:
            print("=== agent-app-hub-sqld-backup ===")
            print(
                render_backup_script(
                    s3_bucket=args.s3_bucket,
                    s3_endpoint=args.s3_endpoint,
                    local_dir=args.local_dir,
                )
            )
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

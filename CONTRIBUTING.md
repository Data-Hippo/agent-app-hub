# Contributing to Agent App Hub

Thanks for helping improve Agent App Hub!

## Prerequisites

- [Bun](https://bun.sh/) 1.2+
- Python 3.10+
- Go 1.22+
- Docker (optional, for `docker compose up` local preview)

## Running All Tests

```bash
(cd hub && bun install && bun test)
PYTHONPATH=edge python3 -m unittest discover -s edge -p 'test_*.py'
(cd edge/share && go test -race ./... && go vet ./...)
bash -n install.sh uninstall.sh edge/share/install.sh
```

## Guidelines

- Keep every subsystem cleanly toggleable via feature flags in `install.sh`, `hub/`, and `edge/`.
- Never commit secrets, personal hostnames, or cloud account IDs.
- Add unit tests for every routing, auth, release, or share policy change.

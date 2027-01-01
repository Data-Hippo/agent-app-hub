# Start a Agent App Hub App (Copyable Prompt for Any AI Agent)

Paste the block below into Claude Code, Antigravity (`agy`), Codex, or your Shared Herdr terminal after replacing the `<placeholders>`.

> Build **<app name>** for **<audience>**. The first working version should let someone **<one action with a testable outcome>**. Use slug **<slug>** and template **<static or hono-turso>**. Start with realistic sample data and keep it private.
>
> 1. Open Agent App Hub at `https://<HUB_DOMAIN>/` and verify `<slug>` does not already exist. Create it via **+ New App** or `agent-app-hub create <slug> --name "<app name>" --template <static|hono-turso>`.
> 2. Work inside `/srv/agent-app-hub/projects/<slug>/source`. Run `pwd`, `git status -sb`, and `agent-app-hub status <slug>`. Read `AGENTS.md` and work on a task branch. Never edit `current`.
> 3. Edit `public/index.html` (static) or `server.ts` (Hono). Keep `agent-app-hub/build` and `agent-app-hub/check` executable. Bind servers to `HOST` (`127.0.0.1`) and `PORT`, use `TURSO_DATABASE_URL`/`TURSO_AUTH_TOKEN` (if stateful) and `APP_DATA_DIR` for files, and read verified identity from `X-Agent-App-Hub-User-Email` and `X-Agent-App-Hub-User-Name`. Keep secrets out of Git.
> 4. Test the requested action, commit intended files, and run `agent-app-hub check <slug>`. With release approval, run `agent-app-hub deploy <slug>` and `agent-app-hub status <slug>`.
> 5. Verify the live private URL in the browser and report what you tested. If a release regresses, roll back with `agent-app-hub rollback <slug>`. Never publish a **Share · 72h** guest link without explicit approval.

import { shareButton, sharing } from './share';
import type { AppManifest } from './registry';
import type { AppStatusView } from './supervisor';

export type DbBackend = 'turso' | 'mysql' | 'none';

export interface HubFeatures {
  herdr: boolean;
  dbBackend: DbBackend;
  turso: boolean;
  share: boolean;
  agentApi: boolean;
}

function esc(s: string): string {
  return s
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

export function appStandaloneUrl(
  slug: string,
  baseDomain: string,
  routingMode: 'subdomain' | 'path',
  scheme: 'https' | 'http',
): string {
  if (routingMode === 'path') {
    return `/s/${encodeURIComponent(slug)}/`;
  }
  return `${scheme}://${slug}.${baseDomain}/`;
}

export function herdrEntryUrl(
  baseDomain: string,
  routingMode: 'subdomain' | 'path',
  scheme: 'https' | 'http',
  slug?: string,
): string {
  const q = slug ? `?app=${encodeURIComponent(slug)}` : '';
  if (routingMode === 'path') {
    return `/_herdr/${q}`;
  }
  return `${scheme}://herdr.${baseDomain}/${q}`;
}

export function renderGallery(opts: {
  apps: Array<{ manifest: AppManifest; status: AppStatusView }>;
  userName: string;
  userEmail: string;
  baseDomain: string;
  brandName: string;
  routingMode: 'subdomain' | 'path';
  scheme: 'https' | 'http';
  features: HubFeatures;
}): string {
  const brand = esc(opts.brandName);
  const herdrHref = herdrEntryUrl(opts.baseDomain, opts.routingMode, opts.scheme);
  const cards = opts.apps
    .map(({ manifest, status }) => {
      const badgeColor =
        status.state === 'running' || status.state === 'static'
          ? '#22c55e'
          : status.state === 'starting'
            ? '#eab308'
            : status.state === 'error'
              ? '#ef4444'
              : '#64748b';
      const standaloneUrl = appStandaloneUrl(
        manifest.slug,
        opts.baseDomain,
        opts.routingMode,
        opts.scheme,
      );
      const displayHost =
        opts.routingMode === 'path'
          ? `${opts.baseDomain}/s/${manifest.slug}/`
          : `${manifest.slug}.${opts.baseDomain}`;
      return `
      <article class="card" data-search="${esc((manifest.name + ' ' + manifest.slug + ' ' + manifest.description).toLowerCase())}">
        <div class="card-top">
          <div class="card-title">
            <span class="icon">${esc(manifest.icon)}</span>
            <div>
              <h2>${esc(manifest.name)}</h2>
              <div class="slug">${esc(displayHost)}</div>
            </div>
          </div>
          <span class="pill" style="--dot:${badgeColor}">${esc(status.state)}</span>
        </div>
        <p class="desc">${esc(manifest.description || 'Mini-app workspace')}</p>
        <div class="meta">
          <span class="tag">${esc(manifest.runtime)}</span>
          ${opts.features.dbBackend === 'turso' && manifest.turso_db ? `<span class="tag db">Turso: ${esc(manifest.turso_db)}</span>` : ''}
          ${manifest.mysql_db ? `<span class="tag db">MySQL: ${esc(manifest.mysql_db)}</span>` : ''}
        </div>
        <div class="actions">
          <a class="btn primary" href="/app/${encodeURIComponent(manifest.slug)}">Open</a>
          ${opts.features.herdr ? `<a class="btn" href="/app/${encodeURIComponent(manifest.slug)}?herdr=1">Open + Herdr</a>` : ''}
          <a class="btn ghost" href="${esc(standaloneUrl)}" target="_blank" rel="noopener" title="Open standalone">↗</a>
          ${opts.features.share ? shareButton(manifest.slug) : ''}
          ${opts.features.share ? `<button class="btn ghost" data-revoke="${manifest.slug}" title="Revoke all shared links" aria-label="Revoke all links for ${manifest.slug}">Revoke</button>` : ''}
          <button class="btn ghost" onclick="showLogs('${esc(manifest.slug)}')">Logs</button>
          <button class="btn ghost" onclick="restartApp('${esc(manifest.slug)}')" title="Restart app">↻</button>
        </div>
      </article>`;
    })
    .join('\n');

  const dbTemplateOption =
    opts.features.dbBackend === 'turso'
      ? `<option value="hono-turso">Bun + Hono + Independent Turso DB</option>`
      : opts.features.dbBackend === 'mysql'
        ? `<option value="hono-mysql">Bun + Hono + Independent MySQL DB</option>`
        : `<option value="hono-turso">Bun + Hono (lean / no managed DB)</option>`;

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${brand}</title>
<style>
  :root { --bg:#0b0f17; --card:#131a27; --border:#233047; --text:#e6edf7; --muted:#94a3b8; --accent:#38bdf8; }
  * { box-sizing:border-box; }
  body { margin:0; font-family: ui-sans-serif, system-ui, -apple-system, sans-serif; background:var(--bg); color:var(--text); }
  header { display:flex; align-items:center; justify-content:space-between; gap:16px; padding:16px 24px; border-bottom:1px solid var(--border); background:#0f1520; position:sticky; top:0; z-index:10; }
  .brand { display:flex; align-items:center; gap:10px; font-weight:700; font-size:18px; }
  .header-right { display:flex; align-items:center; gap:10px; flex-wrap:wrap; }
  .user { font-size:13px; color:var(--muted); padding:6px 10px; border:1px solid var(--border); border-radius:999px; }
  main { max-width:1180px; margin:0 auto; padding:24px; }
  .toolbar { display:flex; gap:12px; margin-bottom:20px; align-items:center; }
  input[type=search], input[type=text], select { background:#0f1520; color:var(--text); border:1px solid var(--border); border-radius:8px; padding:9px 12px; font-size:14px; }
  input[type=search] { flex:1; }
  .grid { display:grid; grid-template-columns:repeat(auto-fill,minmax(min(100%,340px),1fr)); gap:16px; }
  .card { background:var(--card); border:1px solid var(--border); border-radius:12px; padding:16px; display:flex; flex-direction:column; gap:12px; }
  .card-top { display:flex; justify-content:space-between; align-items:flex-start; gap:10px; }
  .card-title { display:flex; gap:10px; align-items:center; min-width:0; }
  .card-title > div { min-width:0; }
  .icon { font-size:26px; line-height:1; }
  h2 { margin:0; font-size:16px; overflow-wrap:anywhere; }
  .slug { font-size:12px; color:var(--muted); font-family:ui-monospace, SFMono-Regular, Menlo, monospace; overflow-wrap:anywhere; }
  .pill { font-size:11px; text-transform:uppercase; letter-spacing:.04em; padding:3px 8px; border-radius:999px; background:#0b1220; border:1px solid var(--border); display:inline-flex; align-items:center; gap:6px; flex-shrink:0; }
  .pill::before { content:""; width:7px; height:7px; border-radius:50%; background:var(--dot); }
  .desc { margin:0; font-size:13.5px; color:#cbd5e1; min-height:36px; }
  .meta { display:flex; gap:6px; flex-wrap:wrap; }
  .tag { font-size:11px; color:var(--muted); background:#0b1220; border:1px solid var(--border); padding:2px 7px; border-radius:6px; font-family:ui-monospace, monospace; }
  .tag.db { color:#7dd3fc; border-color:#1e3a5f; }
  .actions { display:flex; gap:8px; flex-wrap:wrap; margin-top:auto; }
  .btn { text-decoration:none; color:var(--text); background:#1e293b; border:1px solid var(--border); border-radius:8px; padding:7px 11px; font-size:13px; cursor:pointer; display:inline-flex; align-items:center; gap:5px; }
  .btn:hover { border-color:#475569; }
  .btn.primary { background:#0284c7; border-color:#0284c7; font-weight:600; }
  .btn.primary:hover { background:#0369a1; }
  .btn.ghost { background:transparent; }
  dialog { background:var(--card); color:var(--text); border:1px solid var(--border); border-radius:12px; padding:20px; width:min(520px, 92vw); }
  dialog::backdrop { background:rgba(0,0,0,.65); }
  .field { display:flex; flex-direction:column; gap:5px; margin-bottom:12px; }
  .field label { font-size:12px; color:var(--muted); }
  pre.logs { background:#05080f; border:1px solid var(--border); border-radius:8px; padding:12px; max-height:60vh; overflow:auto; font-size:12px; white-space:pre-wrap; }
  @media(max-width:650px){header{flex-wrap:wrap;position:static;padding:12px}main{padding:12px}.user{display:none}.card{padding:12px}}
</style>
</head>
<body>
<header>
  <div class="brand">🚀 ${brand}</div>
  <div class="header-right">
    ${opts.features.herdr ? `<a class="btn" href="${esc(herdrHref)}" target="_blank" rel="noopener">Shared Herdr ↗</a>` : ''}
    <button class="btn ghost" onclick="copyAgentPrompt()" title="Copy starter instructions for Claude Code, Antigravity, or Codex">Agent Brief</button>
    <button class="btn primary" onclick="document.getElementById('new-modal').showModal()">+ New App</button>
    <span class="user" title="${esc(opts.userEmail)}">${esc(opts.userName)}</span>
  </div>
</header>
<main>
  <div class="toolbar">
    <input id="q" type="search" placeholder="Filter applications by name, slug, or description..." oninput="filterCards()" />
  </div>
  <section class="grid" id="grid">
    ${cards || '<p style="color:var(--muted)">No applications yet. Click <strong>+ New App</strong> to scaffold one.</p>'}
  </section>
</main>

<dialog id="new-modal">
  <h3 style="margin-top:0">New app</h3>
  <form id="new-form" onsubmit="createApp(event)">
    <div class="field"><label>Slug (lowercase letters, digits, hyphens)</label><input name="slug" type="text" required pattern="[a-z0-9][a-z0-9-]{0,39}" placeholder="my-prototype" /></div>
    <div class="field"><label>Display Name</label><input name="name" type="text" required placeholder="My Prototype" /></div>
    <div class="field"><label>Description</label><input name="description" type="text" placeholder="Quick experiment..." /></div>
    <div class="field"><label>Icon</label><input name="icon" type="text" value="⚡" /></div>
    <div class="field"><label>Template</label>
      <select name="template">
        ${dbTemplateOption}
        <option value="static">Static HTML/JS (0 processes)</option>
      </select>
    </div>
    <div id="new-err" style="color:#f87171;font-size:13px;margin-bottom:10px"></div>
    <div style="display:flex;justify-content:flex-end;gap:8px">
      <button type="button" class="btn ghost" onclick="document.getElementById('new-modal').close()">Cancel</button>
      <button type="submit" class="btn primary" id="new-submit">Create app and repository</button>
    </div>
  </form>
</dialog>

<dialog id="logs-modal" style="width:min(780px, 94vw)">
  <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px">
    <h3 id="logs-title" style="margin:0">Logs</h3>
    <button class="btn ghost" onclick="document.getElementById('logs-modal').close()">Close</button>
  </div>
  <pre class="logs" id="logs-body"></pre>
</dialog>

<script>
const HERDR_ENABLED = ${opts.features.herdr ? 'true' : 'false'};
const DB_BACKEND = ${JSON.stringify(opts.features.dbBackend)};
const BASE_DOMAIN = ${JSON.stringify(opts.baseDomain)};
function filterCards() {
  const q = document.getElementById('q').value.trim().toLowerCase();
  for (const el of document.querySelectorAll('.card')) {
    el.style.display = !q || el.dataset.search.includes(q) ? '' : 'none';
  }
}
async function copyAgentPrompt() {
  const prompt = 'Create or update an app on ' + BASE_DOMAIN + '. Check existing apps first. Work on a task branch inside /srv/agent-app-hub/projects/<slug>/source, read AGENTS.md, keep internal-apps/build and internal-apps/check executable, test locally, commit intended files, run agent-app-hub check <slug>, and with approval run agent-app-hub deploy <slug> and agent-app-hub status <slug>. Use agent-app-hub rollback <slug> if a release regresses.';
  try { await navigator.clipboard.writeText(prompt); alert('Agent brief copied to clipboard.'); }
  catch { window.prompt('Copy agent brief:', prompt); }
}
async function createApp(e) {
  e.preventDefault();
  const btn = document.getElementById('new-submit');
  const err = document.getElementById('new-err');
  err.textContent = '';
  btn.disabled = true;
  btn.textContent = 'Provisioning...';
  const fd = new FormData(e.target);
  const payload = Object.fromEntries(fd.entries());
  if (DB_BACKEND === 'none') payload.no_db = true;
  try {
    const r = await fetch('/api/platform/apps', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data.error || ('HTTP ' + r.status));
    window.location.href = '/app/' + encodeURIComponent(data.slug) + (HERDR_ENABLED ? '?herdr=1' : '');
  } catch (ex) {
    err.textContent = ex.message;
    btn.disabled = false;
    btn.textContent = 'Create app and repository';
  }
}
async function restartApp(slug) {
  await fetch('/api/platform/apps/' + encodeURIComponent(slug) + '/restart', { method: 'POST' });
  window.location.reload();
}
async function showLogs(slug) {
  document.getElementById('logs-title').textContent = 'Logs: ' + slug;
  document.getElementById('logs-body').textContent = 'Loading...';
  document.getElementById('logs-modal').showModal();
  const r = await fetch('/api/platform/apps/' + encodeURIComponent(slug) + '/logs');
  const data = await r.json();
  document.getElementById('logs-body').textContent = (data.logs || []).join('\\n') || '(no logs yet)';
}
</script>
${opts.features.share ? sharing : ''}
</body>
</html>`;
}

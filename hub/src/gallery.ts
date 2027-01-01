import { shareButton, sharing } from './share';
import { THEME_HEAD, THEME_TOGGLE_BUTTON, THEME_TOGGLE_SCRIPT } from './theme';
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
  const runningCount = opts.apps.filter(
    (a) => a.status.state === 'running' || a.status.state === 'static',
  ).length;

  const cards = opts.apps
    .map(({ manifest, status }) => {
      const stateClass =
        status.state === 'running' || status.state === 'static'
          ? 'pill-good'
          : status.state === 'starting'
            ? 'pill-warn'
            : status.state === 'error'
              ? 'pill-bad'
              : 'pill-idle';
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
            <span class="icon-tile">${esc(manifest.icon)}</span>
            <div>
              <h2>${esc(manifest.name)}</h2>
              <div class="slug">${esc(displayHost)}</div>
            </div>
          </div>
          <span class="pill ${stateClass}">${esc(status.state)}</span>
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
${THEME_HEAD}
<style>
  header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
    padding: 13px 24px;
    border-bottom: 1px solid var(--line);
    background: var(--surface-bar);
    backdrop-filter: blur(12px);
    -webkit-backdrop-filter: blur(12px);
    position: sticky;
    top: 0;
    z-index: 10;
  }
  .brand {
    display: flex;
    align-items: center;
    gap: 10px;
    font-weight: 650;
    font-size: 16px;
    letter-spacing: -0.015em;
  }
  .brand-mark {
    width: 28px;
    height: 28px;
    border-radius: 8px;
    background: var(--btn-primary-bg);
    color: var(--btn-primary-ink);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    font-size: 13px;
    font-weight: 700;
    letter-spacing: -0.03em;
  }
  .brand-sub {
    font-size: 12px;
    font-weight: 500;
    color: var(--faint);
    font-family: var(--font-mono);
    padding-left: 8px;
    border-left: 1px solid var(--line-strong);
  }
  .header-right { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
  .user {
    font-size: 12.5px;
    font-weight: 500;
    color: var(--muted);
    padding: 5px 11px;
    background: var(--surface-soft);
    border: 1px solid var(--line);
    border-radius: 999px;
  }
  main { max-width: 1180px; margin: 0 auto; padding: 28px 24px 48px; }
  .toolbar {
    display: flex;
    gap: 12px;
    margin-bottom: 22px;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
  }
  .search-wrap {
    flex: 1;
    min-width: 240px;
    position: relative;
  }
  .search-wrap svg {
    position: absolute;
    left: 12px;
    top: 50%;
    transform: translateY(-50%);
    color: var(--faint);
    pointer-events: none;
  }
  input[type=search], input[type=text], select {
    background: var(--surface);
    color: var(--ink);
    border: 1px solid var(--line-strong);
    border-radius: var(--radius-control);
    padding: 9px 12px;
    font-size: 13.5px;
    transition: border-color 140ms var(--ease), box-shadow 140ms var(--ease);
  }
  input[type=search] { width: 100%; padding-left: 36px; }
  input:focus, select:focus { outline: none; border-color: var(--lead); box-shadow: var(--ring); }
  .summary {
    font-size: 12.5px;
    color: var(--faint);
    font-family: var(--font-mono);
    white-space: nowrap;
  }
  .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 348px), 1fr)); gap: 16px; }
  .card {
    background: var(--surface);
    border: 1px solid var(--line);
    border-radius: var(--radius-card);
    padding: 18px;
    display: flex;
    flex-direction: column;
    gap: 13px;
    box-shadow: var(--shadow-card);
    transition: border-color 160ms var(--ease), transform 160ms var(--ease);
  }
  .card:hover { border-color: var(--edge); }
  .card-top { display: flex; justify-content: space-between; align-items: flex-start; gap: 10px; }
  .card-title { display: flex; gap: 11px; align-items: center; min-width: 0; }
  .card-title > div { min-width: 0; }
  .icon-tile {
    width: 38px;
    height: 38px;
    border-radius: 10px;
    background: var(--surface-soft);
    border: 1px solid var(--line);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    font-size: 20px;
    flex-shrink: 0;
  }
  h2 { margin: 0; font-size: 15.5px; font-weight: 600; letter-spacing: -0.01em; overflow-wrap: anywhere; color: var(--ink); }
  .slug { font-size: 12px; color: var(--faint); font-family: var(--font-mono); overflow-wrap: anywhere; margin-top: 2px; }
  .pill {
    font-size: 11px;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: .04em;
    padding: 3px 9px;
    border-radius: 999px;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    flex-shrink: 0;
    border: 1px solid transparent;
  }
  .pill::before { content: ""; width: 6px; height: 6px; border-radius: 50%; background: currentColor; }
  .pill-good { color: var(--good); background: var(--good-bg); }
  .pill-warn { color: var(--warn); background: var(--warn-bg); }
  .pill-bad { color: var(--bad); background: var(--bad-bg); }
  .pill-idle { color: var(--faint); background: var(--surface-soft); border-color: var(--line); }
  .desc { margin: 0; font-size: 13.5px; line-height: 1.5; color: var(--body); min-height: 38px; }
  .meta { display: flex; gap: 6px; flex-wrap: wrap; }
  .tag {
    font-size: 11px;
    font-weight: 500;
    color: var(--muted);
    background: var(--surface-soft);
    border: 1px solid var(--line);
    padding: 2px 8px;
    border-radius: 6px;
    font-family: var(--font-mono);
  }
  .tag.db { color: var(--lead); border-color: var(--edge); }
  .actions { display: flex; gap: 7px; flex-wrap: wrap; margin-top: auto; padding-top: 4px; }
  dialog {
    background: var(--surface);
    color: var(--ink);
    border: 1px solid var(--line-strong);
    border-radius: var(--radius-card);
    box-shadow: var(--shadow-float);
    padding: 22px;
    width: min(520px, 92vw);
  }
  dialog::backdrop { background: rgba(20, 22, 38, .48); backdrop-filter: blur(4px); }
  dialog h3 { margin: 0 0 14px; font-size: 16px; letter-spacing: -0.01em; }
  .field { display: flex; flex-direction: column; gap: 5px; margin-bottom: 13px; }
  .field label { font-size: 12px; font-weight: 500; color: var(--muted); }
  pre.logs {
    background: var(--surface-code);
    color: var(--body);
    border: 1px solid var(--line);
    border-radius: var(--radius-control);
    padding: 12px;
    max-height: 60vh;
    overflow: auto;
    font-family: var(--font-mono);
    font-size: 12px;
    line-height: 1.5;
    white-space: pre-wrap;
  }
  @media(max-width:650px){
    header{flex-wrap:wrap;position:static;padding:12px 14px}
    .brand-sub,.user{display:none}
    main{padding:16px 14px}
    .card{padding:14px}
  }
</style>
</head>
<body class="paper-grid">
<header>
  <div class="brand">
    <span class="brand-mark" aria-hidden="true">AH</span>
    <span>${brand}</span>
    <span class="brand-sub">${esc(opts.baseDomain)}</span>
  </div>
  <div class="header-right">
    ${opts.features.herdr ? `<a class="btn" href="${esc(herdrHref)}" target="_blank" rel="noopener">Shared Herdr ↗</a>` : ''}
    <button class="btn ghost" onclick="copyAgentPrompt()" title="Copy starter instructions for Claude Code, Antigravity, or Codex">Agent Brief</button>
    <button class="btn primary" onclick="document.getElementById('new-modal').showModal()">+ New App</button>
    ${THEME_TOGGLE_BUTTON}
    <span class="user" title="${esc(opts.userEmail)}">${esc(opts.userName)}</span>
  </div>
</header>
<main>
  <div class="toolbar">
    <div class="search-wrap">
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>
      <input id="q" type="search" placeholder="Filter applications by name, slug, or description..." oninput="filterCards()" />
    </div>
    <span class="summary">${opts.apps.length} app${opts.apps.length === 1 ? '' : 's'} · ${runningCount} live</span>
  </div>
  <section class="grid" id="grid">
    ${cards || '<p style="color:var(--muted)">No applications yet. Click <strong>+ New App</strong> to scaffold one.</p>'}
  </section>
</main>

<dialog id="new-modal">
  <h3>New app</h3>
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
    <div id="new-err" style="color:var(--bad);font-size:13px;margin-bottom:10px"></div>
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
  const prompt = 'Create or update an app on ' + BASE_DOMAIN + '. Check existing apps first. Work on a task branch inside /srv/agent-app-hub/projects/<slug>/source, read AGENTS.md, keep agent-app-hub/build and agent-app-hub/check executable, test locally, commit intended files, run agent-app-hub check <slug>, and with approval run agent-app-hub deploy <slug> and agent-app-hub status <slug>. Use agent-app-hub rollback <slug> if a release regresses.';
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
${THEME_TOGGLE_SCRIPT}
${opts.features.share ? sharing : ''}
</body>
</html>`;
}

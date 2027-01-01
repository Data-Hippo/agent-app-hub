import { appStandaloneUrl, herdrEntryUrl, type HubFeatures } from './gallery';
import { shareButton, sharing } from './share';
import { THEME_HEAD, THEME_TOGGLE_BUTTON, THEME_TOGGLE_SCRIPT } from './theme';
import type { AppManifest } from './registry';

function esc(s: string): string {
  return s
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

export function renderAppShell(opts: {
  manifest: AppManifest;
  userName: string;
  baseDomain: string;
  brandName: string;
  routingMode: 'subdomain' | 'path';
  scheme: 'https' | 'http';
  openHerdr: boolean;
  features: HubFeatures;
}): string {
  const { manifest } = opts;
  const appUrl = appStandaloneUrl(manifest.slug, opts.baseDomain, opts.routingMode, opts.scheme);
  const herdrSrc = herdrEntryUrl(opts.baseDomain, opts.routingMode, opts.scheme, manifest.slug);
  const openHerdr = opts.features.herdr && opts.openHerdr;

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${esc(manifest.name)} | ${esc(opts.brandName)}</title>
${THEME_HEAD}
<style>
  :root { --bar-h: 42px; }
  html, body { margin: 0; padding: 0; height: 100%; overflow: hidden; }
  .bar {
    height: var(--bar-h);
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 0 12px;
    background: var(--surface-bar);
    backdrop-filter: blur(12px);
    -webkit-backdrop-filter: blur(12px);
    border-bottom: 1px solid var(--line);
    font-size: 13px;
  }
  .left, .right { display: flex; align-items: center; gap: 7px; min-width: 0; }
  .title { font-weight: 600; letter-spacing: -0.01em; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .badge {
    font-size: 11px;
    font-weight: 500;
    color: var(--lead);
    background: var(--surface-soft);
    border: 1px solid var(--edge);
    padding: 2px 7px;
    border-radius: 6px;
    font-family: var(--font-mono);
  }
  .bar .btn { padding: 4px 9px; font-size: 12px; }
  .bar .theme-toggle { width: 28px; height: 28px; padding: 0; }
  .workspace { display: flex; height: calc(100vh - var(--bar-h)); width: 100vw; }
  .pane { height: 100%; position: relative; }
  #app-pane { flex: 1; min-width: 240px; }
  #divider { width: 5px; cursor: col-resize; background: var(--line); display: none; transition: background 140ms var(--ease); }
  #divider:hover { background: var(--lead); }
  #herdr-pane { width: 44vw; min-width: 320px; max-width: 75vw; display: none; background: #131529; }
  .workspace.herdr-open #divider, .workspace.herdr-open #herdr-pane { display: block; }
  iframe { width: 100%; height: 100%; border: 0; display: block; }
  .overlay-block { position: fixed; inset: 0; z-index: 99; display: none; cursor: col-resize; }
  dialog {
    background: var(--surface);
    color: var(--ink);
    border: 1px solid var(--line-strong);
    border-radius: var(--radius-card);
    box-shadow: var(--shadow-float);
    padding: 18px;
    width: min(760px, 92vw);
  }
  dialog::backdrop { background: rgba(20, 22, 38, .48); backdrop-filter: blur(4px); }
  pre {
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
  @media(max-width:840px){.bar .badge,.right>span,.right>a,.right>button[onclick="openLogs()"]{display:none}.bar{padding:0 6px;gap:4px}.left{flex:1}.right{flex-shrink:0;gap:4px}.bar .btn{white-space:nowrap;padding:4px 6px}}
  @media(max-width:480px){.right>button[onclick="reloadApp()"]{display:none}}
  @media(max-width:720px){.workspace.herdr-open #app-pane,.workspace.herdr-open #divider{display:none}.workspace.herdr-open #herdr-pane{min-width:0;width:100%!important;max-width:none;flex:1}}
</style>
</head>
<body>
<div class="bar">
  <div class="left">
    <a class="btn ghost" href="/">← Apps</a>
    <span class="title">${esc(manifest.icon)} ${esc(manifest.name)}</span>
    ${opts.features.dbBackend === 'turso' && manifest.turso_db ? `<span class="badge">${esc(manifest.turso_db)}</span>` : ''}
    ${manifest.mysql_db ? `<span class="badge">mysql:${esc(manifest.mysql_db)}</span>` : ''}
  </div>
  <div class="right">
    ${opts.features.share ? shareButton(manifest.slug) : ''}
    <button class="btn ghost" onclick="reloadApp()" title="Reload app iframe">↻ Reload</button>
    <button class="btn ghost" onclick="openLogs()">Logs</button>
    <a class="btn ghost" href="${esc(appUrl)}" target="_blank" rel="noopener">Standalone ↗</a>
    ${opts.features.herdr ? `<button class="btn" id="herdr-btn" onclick="toggleHerdr()" title="Toggle Shared Herdr (Cmd/Ctrl+\\)">Herdr</button>` : ''}
    ${THEME_TOGGLE_BUTTON}
    <span style="color:var(--faint);font-size:12px;font-weight:500">${esc(opts.userName)}</span>
  </div>
</div>

<div class="workspace" id="ws">
  <div class="pane" id="app-pane">
    <iframe id="app-frame" src="${esc(appUrl)}" allow="clipboard-read; clipboard-write"></iframe>
  </div>
  ${opts.features.herdr ? `<div id="divider"></div>
  <div class="pane" id="herdr-pane">
    <iframe id="herdr-frame" data-src="${esc(herdrSrc)}" allow="clipboard-read; clipboard-write"></iframe>
  </div>` : ''}
</div>
<div class="overlay-block" id="drag-overlay"></div>

<dialog id="logs-modal">
  <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px">
    <strong>Logs: ${esc(manifest.slug)}</strong>
    <button class="btn ghost" onclick="document.getElementById('logs-modal').close()">Close</button>
  </div>
  <pre id="logs-pre"></pre>
</dialog>

<script>
const HERDR_ENABLED = ${opts.features.herdr ? 'true' : 'false'};
const ws = document.getElementById('ws');
const herdrPane = document.getElementById('herdr-pane');
const herdrFrame = document.getElementById('herdr-frame');
const herdrBtn = document.getElementById('herdr-btn');
const divider = document.getElementById('divider');
const overlay = document.getElementById('drag-overlay');

function setHerdr(open) {
  if (!HERDR_ENABLED || !herdrPane || !herdrFrame || !herdrBtn) return;
  ws.classList.toggle('herdr-open', open);
  herdrBtn.classList.toggle('active', open);
  localStorage.setItem('aah_herdr_open', open ? '1' : '0');
  if (open && !herdrFrame.src) {
    herdrFrame.src = herdrFrame.dataset.src + '&v=' + Date.now();
  }
}
function toggleHerdr() {
  setHerdr(!ws.classList.contains('herdr-open'));
}
function reloadApp() {
  const f = document.getElementById('app-frame');
  f.src = f.src;
}
async function openLogs() {
  document.getElementById('logs-pre').textContent = 'Loading...';
  document.getElementById('logs-modal').showModal();
  const r = await fetch('/api/platform/apps/${encodeURIComponent(manifest.slug)}/logs');
  const d = await r.json();
  document.getElementById('logs-pre').textContent = (d.logs || []).join('\\n') || '(no logs yet)';
}

if (HERDR_ENABLED && herdrPane && divider) {
  const savedW = localStorage.getItem('aah_herdr_w');
  if (savedW) herdrPane.style.width = savedW;
  const initOpen = ${openHerdr ? 'true' : 'false'} || localStorage.getItem('aah_herdr_open') === '1';
  if (initOpen) setHerdr(true);

  window.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key === '\\\\') {
      e.preventDefault();
      toggleHerdr();
    }
  });

  let dragging = false;
  divider.addEventListener('mousedown', () => { dragging = true; overlay.style.display = 'block'; });
  window.addEventListener('mousemove', (e) => {
    if (!dragging) return;
    const w = Math.max(320, Math.min(window.innerWidth * 0.75, window.innerWidth - e.clientX));
    herdrPane.style.width = w + 'px';
    localStorage.setItem('aah_herdr_w', herdrPane.style.width);
  });
  window.addEventListener('mouseup', () => { dragging = false; overlay.style.display = 'none'; });
}
</script>
${THEME_TOGGLE_SCRIPT}
${opts.features.share ? sharing : ''}
</body>
</html>`;
}

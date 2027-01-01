/**
 * First-party, zero-fork WebSocket PTY bridge for the official `herdr` TUI.
 *
 * Uses Bun's native built-in PTY (`Bun.spawn(..., { terminal })`) so there is
 * NO node-pty, NO third-party fork, and NO separate daemon.
 * Works in both subdomain mode (`herdr.<domain>`) and path mode (`/_herdr/`).
 */
import type { ServerWebSocket, Subprocess } from 'bun';

export interface HerdrWsData {
  kind: 'herdr';
  cwd: string;
  userName: string;
  herdrCmd: string[];
  proc: Subprocess | null;
}

export function renderHerdrPage(opts: {
  userName: string;
  brandName: string;
  basePath: string; // '' for herdr.<domain>, '/_herdr' for path mode
}): string {
  const bp = opts.basePath.replace(/\/$/, '');
  const brand = opts.brandName.replaceAll('<', '&lt;');
  const user = opts.userName.replaceAll('<', '&lt;');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Shared Herdr | ${brand}</title>
<link rel="stylesheet" href="${bp}/assets/xterm.css" />
<style>
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; height: 100%; width: 100%; overflow: hidden; background: #1b1d34; color: #c7ceed; font-family: ui-sans-serif, system-ui, -apple-system, sans-serif; -webkit-font-smoothing: antialiased; }
  .top { height: 32px; display: flex; align-items: center; justify-content: space-between; padding: 0 12px; background: #131529; border-bottom: 1px solid #2a2f52; font-size: 12px; }
  .left { display: flex; align-items: center; gap: 8px; }
  .dot { width: 8px; height: 8px; border-radius: 50%; background: #deb567; }
  .dot.ok { background: #60d99c; }
  .dot.err { background: #ee847c; }
  .keys { display: flex; gap: 5px; overflow-x:auto; white-space:nowrap; }
  @media(max-width:680px){.left span:not(.dot){display:none}.left{flex-shrink:0;max-width:40%}#status{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}}
  button { background: #1f2340; color: #c7ceed; border: 1px solid #353c66; border-radius: 5px; padding: 2px 8px; font-size: 11px; cursor: pointer; }
  button:hover { border-color: #8e9bf0; color: #fff; background: #292e54; }
  #term { height: calc(100vh - 32px); width: 100vw; padding: 10px 14px; background: #1b1d34; }
  .xterm { height: 100%; }
  .xterm-viewport { background-color: #1b1d34 !important; }
</style>
</head>
<body>
<div class="top">
  <div class="left">
    <span class="dot" id="dot"></span>
    <strong id="status">Connecting to shared Herdr…</strong>
    <span style="color:#64748b">(${user})</span>
  </div>
  <div class="keys">
    <button hidden id="brief" title="Copy the release instructions for your agent">Copy deploy brief</button>
    <button onclick="openAuthUrl()" title="Extract & open full wrapped OAuth login URL from terminal" style="background:#5a65b8;border-color:#8e9bf0;color:#fff">🔗 Open Auth URL</button>
    <button onclick="pasteClipboard()" title="Paste from clipboard (Cmd+V)">📋 Paste</button>
    <button onclick="copySelection()" title="Copy selected text (Option+drag to select, Cmd+C)">✂ Copy</button>
    <button onclick="sendRaw('\\x01')" title="Ctrl+A prefix">^A</button>
    <button onclick="sendRaw('\\x1b')" title="Escape">Esc</button>
    <button onclick="sendRaw('\\t')" title="Tab">Tab</button>
    <button onclick="sendRaw('\\x03')" title="Ctrl+C">^C</button>
    <button onclick="reconnect()" title="Reconnect terminal">↻</button>
  </div>
</div>
<div id="term"></div>
<script src="${bp}/assets/xterm.js"></script>
<script src="${bp}/assets/addon-fit.js"></script>
<script src="${bp}/assets/addon-web-links.js"></script>
<script>
const BASE_PATH = ${JSON.stringify(bp)};
const dot = document.getElementById('dot');
const statusEl = document.getElementById('status');
function setStatus(cls, text) {
  dot.className = 'dot ' + cls;
  statusEl.textContent = text;
}
window.addEventListener('error', (e) => {
  setStatus('err', 'UI error: ' + (e.message || 'unknown'));
});
window.addEventListener('unhandledrejection', (e) => {
  setStatus('err', 'Error: ' + (e.reason?.message || e.reason || 'unknown'));
});
const term = new Terminal({
  cursorStyle: 'block',
  cursorBlink: false,
  fontSize: 14,
  lineHeight: 1.1,
  scrollback: 50000,
  fontFamily: "'CaskaydiaMono Nerd Font Mono', 'CaskaydiaMono Nerd Font', 'Cascadia Mono', ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
  theme: {
    background: '#1b1d34',
    foreground: '#c7ceed',
    cursor: '#8e9bf0',
    cursorAccent: '#1b1d34',
    selectionBackground: '#3f477c',
    selectionForeground: '#c7ceed',
    black: '#131529',
    red: '#ee847c',
    green: '#60d99c',
    yellow: '#deb567',
    blue: '#93a1f6',
    magenta: '#b9a1f0',
    cyan: '#68dbdc',
    white: '#afb5cd',
    brightBlack: '#434a6d',
    brightRed: '#fe9a92',
    brightGreen: '#75edaf',
    brightYellow: '#f2c87a',
    brightBlue: '#a9b6fe',
    brightMagenta: '#cbb6ff',
    brightCyan: '#7deff0',
    brightWhite: '#c7ceed',
  },
  allowProposedApi: true,
});
const fit = new FitAddon.FitAddon();
term.loadAddon(fit);
term.loadAddon(new WebLinksAddon.WebLinksAddon());
term.open(document.getElementById('term'));
fit.fit();

let ws = null;
let reconnectTimer = null;
let pingTimer = null;
function sendJson(obj) {
  if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(obj));
}
function sendRaw(str) {
  sendJson({ type: 'input', data: str });
  term.focus();
}
function sendResize() {
  fit.fit();
  sendJson({ type: 'resize', cols: term.cols, rows: term.rows });
}
function connect() {
  if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
  if (pingTimer) { clearInterval(pingTimer); pingTimer = null; }
  if (ws) { try { ws.onclose = null; ws.close(); } catch {} }
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const cols = term.cols || 120;
  const rows = term.rows || 36;
  setStatus('', 'Connecting to shared Herdr…');
  ws = new WebSocket(proto + '//' + location.host + BASE_PATH + '/ws?cols=' + cols + '&rows=' + rows + '&app=' + encodeURIComponent(new URLSearchParams(location.search).get('app') || ''));
  ws.binaryType = 'arraybuffer';
  ws.onopen = () => {
    setStatus('ok', 'Shared Herdr live');
    sendResize();
    term.focus();
    pingTimer = setInterval(() => sendJson({ type: 'ping' }), 25000);
  };
  ws.onmessage = (ev) => {
    if (typeof ev.data === 'string') term.write(ev.data);
    else term.write(new Uint8Array(ev.data));
  };
  ws.onclose = (ev) => {
    if (pingTimer) { clearInterval(pingTimer); pingTimer = null; }
    setStatus('err', 'Disconnected (code ' + ev.code + '), reconnecting…');
    reconnectTimer = setTimeout(connect, 1500);
  };
  ws.onerror = () => {
    setStatus('err', 'WebSocket error, retrying…');
  };
}
function reconnect() { connect(); }

function extractFullWrappedUrl() {
  const buf = term.buffer.active;
  const rows = [];
  for (let i = 0; i < buf.length; i++) {
    const line = buf.getLine(i);
    if (line) rows.push(line.translateToString(true));
  }
  const urlRe = new RegExp("https://[A-Za-z0-9._~:/?#\\\\[\\\\]@!$&'()*+,;=%-]+");
  const contRe = new RegExp("^[A-Za-z0-9._~:/?#\\\\[\\\\]@!$&'()*+,;=%-]+$");
  const wsRe = new RegExp("\\\\s");
  for (let r = rows.length - 1; r >= 0; r--) {
    const m = urlRe.exec(rows[r]);
    if (!m) continue;
    const startCol = m.index;
    const sliceFrom = (rowStr, minCol) => {
      let segStart = 0;
      for (let i = 0; i <= rowStr.length; i++) {
        const ch = rowStr[i];
        if (i === rowStr.length || ch === '│' || ch === '┃' || ch === '║') {
          if (minCol >= segStart && minCol < i) {
            return rowStr.slice(segStart, i);
          }
          segStart = i + 1;
        }
      }
      return rowStr.slice(minCol);
    };
    const firstSeg = sliceFrom(rows[r], startCol);
    const firstMatch = urlRe.exec(firstSeg);
    if (!firstMatch) continue;
    let url = firstMatch[0];
    for (let k = r + 1; k < Math.min(rows.length, r + 15); k++) {
      const seg = sliceFrom(rows[k], startCol).trim();
      if (!seg || wsRe.test(seg) || !contRe.test(seg)) break;
      url += seg;
    }
    return url;
  }
  return null;
}

function openAuthUrl() {
  const url = extractFullWrappedUrl();
  if (!url) {
    alert('No https:// login URL found on screen.');
    return;
  }
  navigator.clipboard?.writeText(url).catch(() => {});
  window.open(url, '_blank', 'noopener,noreferrer');
  setStatus('ok', 'Opened full URL (' + url.length + ' chars, copied)');
}

function pasteText(text) {
  if (!text) return;
  sendJson({ type: 'input', data: text });
  term.focus();
}

async function pasteClipboard() {
  try {
    const text = await navigator.clipboard.readText();
    if (text) {
      pasteText(text);
      setStatus('ok', 'Pasted ' + text.length + ' chars');
      return;
    }
  } catch {}
  const manual = window.prompt('Paste text to send to terminal:');
  if (manual) pasteText(manual);
}

async function copySelection() {
  const sel = term.getSelection();
  if (!sel) {
    setStatus('ok', 'Hold Option (Alt) + drag to select text, then Cmd+C');
    return;
  }
  try {
    await navigator.clipboard.writeText(sel);
    setStatus('ok', 'Copied ' + sel.length + ' chars');
  } catch {
    window.prompt('Copy text:', sel);
  }
  term.focus();
}

term.parser.registerOscHandler(52, (data) => {
  const idx = data.indexOf(';');
  if (idx === -1) return false;
  const b64 = data.slice(idx + 1);
  if (!b64 || b64 === '?') return true;
  try {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const decoded = new TextDecoder().decode(bytes);
    navigator.clipboard?.writeText(decoded).catch(() => {});
    setStatus('ok', 'Copied from Herdr (' + decoded.length + ' chars)');
  } catch {}
  return true;
});

term.attachCustomKeyEventHandler((e) => {
  if (e.type !== 'keydown') return true;
  if (e.key === 'Enter' && e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey) {
    e.preventDefault();
    sendRaw('\\x1b\\r');
    return false;
  }
  const k = e.key.toLowerCase();
  const isCopy = (e.metaKey && !e.ctrlKey && k === 'c') || (e.ctrlKey && e.shiftKey && k === 'c');
  const isPaste = (e.metaKey && !e.ctrlKey && k === 'v') || (e.ctrlKey && e.shiftKey && k === 'v');
  if (isCopy) {
    if (term.hasSelection()) {
      void copySelection();
      return false;
    }
    return true;
  }
  if (isPaste) {
    return false;
  }
  return true;
});

window.addEventListener('paste', (e) => {
  const text = e.clipboardData?.getData('text');
  if (text) {
    e.preventDefault();
    pasteText(text);
  }
});

term.onSelectionChange(() => {
  const sel = term.getSelection();
  if (sel) navigator.clipboard?.writeText(sel).catch(() => {});
});

term.onData((data) => sendJson({ type: 'input', data }));
term.onBinary((data) => sendJson({ type: 'input', data }));
window.addEventListener('resize', () => sendResize());
const selectedApp = new URLSearchParams(location.search).get('app');
if (selectedApp && /^[a-z0-9][a-z0-9-]{0,39}$/.test(selectedApp)) {
  const button = document.getElementById('brief');
  button.hidden = false;
  button.onclick = async () => {
    const task = 'Work only in the ' + selectedApp + ' repository. Read AGENTS.md if present, confirm the checkout and branch, and preserve other edits. Test the requested change and commit only intended files. Run agent-app-hub check ' + selectedApp + '. With my release approval run agent-app-hub deploy ' + selectedApp + ' and agent-app-hub status ' + selectedApp + '. Verify the changed route in the private app. If a regression appears, use agent-app-hub rollback ' + selectedApp + '. Never push, share or change infrastructure without authorization.';
    try { await navigator.clipboard.writeText(task); button.textContent='Brief copied'; }
    catch { window.prompt('Copy deploy brief', task); }
  };
}
new ResizeObserver(() => sendResize()).observe(document.getElementById('term'));

connect();
</script>
</body>
</html>`;
}

export function openHerdrPty(ws: ServerWebSocket<HerdrWsData>, cols: number, rows: number) {
  const safeCols = Math.max(20, Math.min(400, cols || 120));
  const safeRows = Math.max(8, Math.min(160, rows || 36));
  const env: Record<string, string> = {
    ...Object.fromEntries(
      [
        'PATH',
        'HOME',
        'USER',
        'LOGNAME',
        'SHELL',
        'LANG',
        'LC_ALL',
        'AGENT_APP_HUB_ROOT',
        'AGENT_APP_HUB_PROJECTS_DIR',
        'AGENT_APP_HUB_DATA_ROOT',
        'AGENT_APP_HUB_APPS_DIR',
        'AGENT_APP_HUB_DOMAIN',
      ].flatMap((key) => (process.env[key] ? [[key, process.env[key]!]] : [])),
    ),
    TERM: 'xterm-256color',
    COLORTERM: 'truecolor',
    AGENT_APP_HUB_OPERATOR: ws.data.userName,
  };

  const proc = Bun.spawn(ws.data.herdrCmd, {
    cwd: ws.data.cwd,
    env,
    terminal: {
      cols: safeCols,
      rows: safeRows,
      data(_term, bytes) {
        try {
          ws.sendBinary(bytes);
        } catch {}
      },
      exit() {
        try {
          ws.close(1000, 'Terminal exited');
        } catch {}
      },
    },
  });
  ws.data.proc = proc;
}

export function handleHerdrMessage(ws: ServerWebSocket<HerdrWsData>, msg: string | Buffer) {
  const term = ws.data.proc?.terminal;
  if (!term) return;
  if (typeof msg === 'string') {
    try {
      const parsed = JSON.parse(msg) as {
        type?: string;
        data?: string;
        cols?: number;
        rows?: number;
      };
      if (parsed.type === 'ping') {
        return;
      }
      if (parsed.type === 'input' && typeof parsed.data === 'string') {
        term.write(parsed.data);
        return;
      }
      if (
        parsed.type === 'resize' &&
        typeof parsed.cols === 'number' &&
        typeof parsed.rows === 'number'
      ) {
        term.resize(
          Math.max(20, Math.min(400, Math.floor(parsed.cols))),
          Math.max(8, Math.min(160, Math.floor(parsed.rows))),
        );
        return;
      }
    } catch {
      // Fall through to raw write
    }
    term.write(msg);
  } else {
    term.write(msg);
  }
}

export function closeHerdrPty(ws: ServerWebSocket<HerdrWsData>) {
  const proc = ws.data.proc;
  ws.data.proc = null;
  if (proc) {
    try {
      proc.terminal?.close();
    } catch {}
    try {
      proc.kill('SIGHUP');
    } catch {}
  }
}

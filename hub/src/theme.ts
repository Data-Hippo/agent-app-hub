/**
 * Shared Data Hippo ("Color Book / Dusk") design tokens and theme toggle.
 * Light mode by default (crisp paper-grid #f9f9fc, solid #ffffff cards, #141626 ink CTAs,
 * #2437b2 cobalt lead). Dark mode follows system preference or explicit toggle
 * (#1a1d33 Dusk ground, #232744 cards, #8e9bf0 periwinkle CTAs).
 */
export const THEME_HEAD = `<script>
(() => {
  try {
    const saved = localStorage.getItem('aah_theme');
    const dark = saved ? saved === 'dark' : window.matchMedia('(prefers-color-scheme: dark)').matches;
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  } catch {}
})();
</script>
<style>
  :root {
    color-scheme: light;
    --font-sans: 'Inter Tight', 'Inter', ui-sans-serif, system-ui, -apple-system, 'Segoe UI', sans-serif;
    --font-mono: 'IBM Plex Mono', ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;

    --canvas: #f9f9fc;
    --surface: #ffffff;
    --surface-bar: rgba(249, 249, 252, .86);
    --surface-soft: #f2f3fa;
    --surface-hover: #eaecf7;
    --surface-code: #f4f5fb;

    --ink: #141626;
    --body: #353950;
    --muted: #4a4d63;
    --faint: #686b81;

    --line: #e3e5ef;
    --line-strong: #c8cbdb;
    --edge: #cfd3ee;

    --lead: #2437b2;
    --lead-hover: #1f2d89;
    --btn-primary-bg: #141626;
    --btn-primary-hover: #2437b2;
    --btn-primary-ink: #ffffff;

    --good: #116149;
    --good-bg: rgba(17, 97, 73, .09);
    --warn: #9a5b00;
    --warn-bg: rgba(232, 162, 60, .16);
    --bad: #9b2235;
    --bad-bg: rgba(155, 34, 53, .10);

    --shadow-card: 0 1px 2px rgba(20, 22, 38, .05), 0 6px 18px rgba(36, 55, 178, .06);
    --shadow-float: 0 4px 14px rgba(20, 22, 38, .10), 0 16px 36px rgba(20, 22, 38, .14);
    --ring: 0 0 0 3px rgba(36, 55, 178, .22);

    --grid-minor: rgba(20, 22, 38, .016);
    --grid-major: rgba(20, 22, 38, .030);
    --radius-card: 14px;
    --radius-control: 8px;
    --ease: cubic-bezier(.2, .75, .25, 1);
  }

  html[data-theme="dark"] {
    color-scheme: dark;
    --canvas: #1a1d33;
    --surface: #232744;
    --surface-bar: rgba(21, 24, 43, .84);
    --surface-soft: #2a2e52;
    --surface-hover: #323762;
    --surface-code: #15182b;

    --ink: #eef0fa;
    --body: #dde0ee;
    --muted: #b6bad6;
    --faint: #9297b8;

    --line: #32365a;
    --line-strong: #464c7d;
    --edge: #464c7d;

    --lead: #a9b3f5;
    --lead-hover: #c0c8fb;
    --btn-primary-bg: #8e9bf0;
    --btn-primary-hover: #a9b3f5;
    --btn-primary-ink: #0e0f1c;

    --good: #5ef0a8;
    --good-bg: rgba(94, 240, 168, .12);
    --warn: #f8cd7e;
    --warn-bg: rgba(248, 205, 126, .14);
    --bad: #ffa9a1;
    --bad-bg: rgba(255, 169, 161, .14);

    --shadow-card: inset 0 1px 0 rgba(238, 240, 250, .05), 0 8px 24px rgba(4, 5, 16, .34);
    --shadow-float: inset 0 1px 0 rgba(238, 240, 250, .07), 0 16px 40px rgba(4, 5, 16, .55);
    --ring: 0 0 0 3px rgba(142, 155, 240, .30);

    --grid-minor: rgba(241, 242, 246, .012);
    --grid-major: rgba(241, 242, 246, .022);
  }

  * { box-sizing: border-box; }

  body {
    margin: 0;
    font-family: var(--font-sans);
    background-color: var(--canvas);
    color: var(--ink);
    -webkit-font-smoothing: antialiased;
    text-rendering: geometricPrecision;
  }

  .paper-grid {
    background-image:
      linear-gradient(var(--grid-minor) 1px, transparent 1px),
      linear-gradient(90deg, var(--grid-minor) 1px, transparent 1px),
      linear-gradient(var(--grid-major) 1px, transparent 1px),
      linear-gradient(90deg, var(--grid-major) 1px, transparent 1px);
    background-size: 64px 48px, 64px 48px, 320px 240px, 320px 240px;
    background-attachment: fixed;
  }

  button, input, select { font: inherit; }

  .btn {
    text-decoration: none;
    color: var(--ink);
    background: var(--surface);
    border: 1px solid var(--line-strong);
    border-radius: var(--radius-control);
    padding: 6px 11px;
    font-size: 13px;
    font-weight: 500;
    line-height: 1.2;
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 5px;
    white-space: nowrap;
    transition: background 140ms var(--ease), border-color 140ms var(--ease), color 140ms var(--ease), transform 120ms var(--ease);
  }
  .btn:hover { background: var(--surface-soft); border-color: var(--edge); }
  .btn:active { transform: scale(.985); }
  .btn:focus-visible { outline: none; box-shadow: var(--ring); }

  .btn.primary {
    background: var(--btn-primary-bg);
    border-color: var(--btn-primary-bg);
    color: var(--btn-primary-ink);
    font-weight: 600;
  }
  .btn.primary:hover {
    background: var(--btn-primary-hover);
    border-color: var(--btn-primary-hover);
  }

  .btn.ghost {
    background: transparent;
    border-color: var(--line);
    color: var(--muted);
  }
  .btn.ghost:hover {
    background: var(--surface-soft);
    border-color: var(--line-strong);
    color: var(--ink);
  }

  .btn.active {
    background: var(--lead);
    border-color: var(--lead);
    color: var(--btn-primary-ink);
  }

  .theme-toggle {
    width: 32px;
    height: 32px;
    padding: 0;
  }
  .theme-toggle .icon-sun { display: none; }
  html[data-theme="dark"] .theme-toggle .icon-sun { display: block; }
  html[data-theme="dark"] .theme-toggle .icon-moon { display: none; }
</style>`;

export const THEME_TOGGLE_BUTTON = `<button class="btn ghost theme-toggle" type="button" onclick="toggleTheme()" title="Toggle light / dark theme" aria-label="Toggle light / dark theme">
  <svg class="icon-moon" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>
  <svg class="icon-sun" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M4.93 4.93l1.41 1.41m11.32 11.32 1.41 1.41M2 12h2m16 0h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/></svg>
</button>`;

export const THEME_TOGGLE_SCRIPT = `<script>
function toggleTheme() {
  const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  try { localStorage.setItem('aah_theme', next); } catch {}
}
</script>`;

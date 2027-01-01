import { Hono } from 'hono';
import { createClient } from '@libsql/client';

const db = createClient({
  url:
    process.env.TURSO_DATABASE_URL ||
    `file:${process.env.APP_DATA_DIR || '.'}/local.db`,
  authToken: process.env.TURSO_AUTH_TOKEN,
});

await db.execute(`
  CREATE TABLE IF NOT EXISTS items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    author TEXT NOT NULL,
    body TEXT NOT NULL,
    created_at INTEGER NOT NULL
  )
`);

const app = new Hono();

app.get('/healthz', (c) => c.json({ ok: true, slug: process.env.APP_SLUG || 'local' }));

app.get('/api/items', async (c) => {
  const res = await db.execute(
    'SELECT id, author, body, created_at FROM items ORDER BY id DESC LIMIT 100',
  );
  return c.json({
    items: res.rows,
    user: c.req.header('x-agent-app-hub-user-name') || 'Guest',
  });
});

app.post('/api/items', async (c) => {
  const { body } = await c.req.json<{ body?: string }>();
  if (!body?.trim()) return c.json({ error: 'body required' }, 400);
  const author = c.req.header('x-agent-app-hub-user-name') || 'Guest';
  await db.execute({
    sql: 'INSERT INTO items (author, body, created_at) VALUES (?, ?, ?)',
    args: [author, body.trim(), Date.now()],
  });
  return c.json({ ok: true }, 201);
});

app.get('/', (c) => {
  const slug = process.env.APP_SLUG || 'prototype';
  return c.html(`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${slug}</title>
<style>
  :root { color-scheme: light dark; --canvas: #f9f9fc; --card: #ffffff; --line: #e3e5ef; --ink: #141626; --muted: #4a4d63; --btn: #141626; --btn-ink: #ffffff; }
  @media (prefers-color-scheme: dark) {
    :root { --canvas: #1a1d33; --card: #232744; --line: #32365a; --ink: #eef0fa; --muted: #b6bad6; --btn: #8e9bf0; --btn-ink: #0e0f1c; }
  }
  body { font-family: 'Inter Tight', system-ui, -apple-system, sans-serif; background: var(--canvas); color: var(--ink); max-width: 720px; margin: 40px auto; padding: 0 16px; }
  form { display: flex; gap: 8px; margin: 20px 0; }
  input { flex: 1; background: var(--card); color: var(--ink); border: 1px solid var(--line); border-radius: 8px; padding: 10px 12px; }
  button { background: var(--btn); color: var(--btn-ink); border: 0; border-radius: 8px; padding: 10px 16px; font-weight: 600; cursor: pointer; }
  li { list-style: none; background: var(--card); border: 1px solid var(--line); border-radius: 10px; padding: 10px 12px; margin: 8px 0; }
</style></head>
<body>
  <h1>⚡ ${slug}</h1>
  <p style="color:var(--muted)">Backed by its own isolated database. Toggle <strong>Herdr</strong> above to iterate live.</p>
  <form onsubmit="add(event)"><input id="txt" placeholder="Add an entry..." required /><button>Add</button></form>
  <ul id="list" style="padding:0"></ul>
  <script>
    async function load() {
      const r = await fetch('./api/items');
      const d = await r.json();
      document.getElementById('list').replaceChildren(...d.items.map(i => {
        const item = document.createElement('li');
        const author = document.createElement('strong');
        author.textContent = i.author;
        item.append(author, ': ', i.body);
        return item;
      }));
    }
    async function add(e) {
      e.preventDefault();
      const el = document.getElementById('txt');
      await fetch('./api/items', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ body: el.value }) });
      el.value = '';
      load();
    }
    load();
  </script>
</body></html>`);
});

const port = Number(process.env.PORT || 3000);
const hostname = process.env.HOST || '127.0.0.1';
console.log(`[${process.env.APP_SLUG || 'app'}] listening on http://${hostname}:${port}`);
export default { port, hostname, fetch: app.fetch };

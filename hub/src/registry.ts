import fs from 'node:fs';
import path from 'node:path';

export const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
export const RESERVED_SLUGS = new Set([
  'www',
  'api',
  'apps',
  'herdr',
  'admin',
  'auth',
  'agent',
  'chat',
  'dev',
  'local',
  'mail',
  'share',
  's',
]);

export type AppRuntime = 'static' | 'bun' | 'node' | 'python';
export type ShareMode = 'assets' | 'all-read' | 'root-only';

export interface AppSharePolicy {
  mode: ShareMode;
  rewrite_root?: string;
  allow_paths?: string[];
}

export interface AppManifest {
  slug: string;
  name: string;
  description: string;
  icon: string;
  runtime: AppRuntime;
  entry: string;
  args?: string[];
  turso_db?: string | null;
  mysql_db?: string | null;
  idle_timeout_min: number;
  autostart: boolean;
  share?: AppSharePolicy;
  source?: string;
  dir: string;
}

export function isValidSlug(slug: string): boolean {
  return SLUG_RE.test(slug) && !RESERVED_SLUGS.has(slug);
}

export function loadManifest(appsDir: string, slug: string): AppManifest | null {
  if (!isValidSlug(slug)) return null;
  const appDir = path.join(appsDir, slug);
  const manifestPath = path.join(appDir, 'app.json');
  if (!fs.existsSync(manifestPath)) return null;
  try {
    return parseManifest(appsDir, slug, fs.readFileSync(manifestPath, 'utf8'));
  } catch {
    return null;
  }
}

function parseSharePolicy(raw: unknown): AppSharePolicy | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as Record<string, unknown>;
  const mode = obj.mode;
  if (mode !== 'assets' && mode !== 'all-read' && mode !== 'root-only') {
    return undefined;
  }
  const policy: AppSharePolicy = { mode };
  if (typeof obj.rewrite_root === 'string' && obj.rewrite_root.startsWith('/')) {
    policy.rewrite_root = obj.rewrite_root;
  }
  if (Array.isArray(obj.allow_paths)) {
    policy.allow_paths = obj.allow_paths
      .filter((p): p is string => typeof p === 'string' && p.startsWith('/'));
  }
  return policy;
}

export function parseManifest(appsDir: string, slug: string, text: string): AppManifest | null {
  const appDir = path.join(appsDir, slug);
  try {
    const raw = JSON.parse(text);
    if (raw.slug && raw.slug !== slug) return null;
    const runtime = raw.runtime as AppRuntime;
    if (!['static', 'bun', 'node', 'python'].includes(runtime)) return null;
    const entry =
      typeof raw.entry === 'string' && raw.entry.length > 0
        ? raw.entry
        : runtime === 'static'
          ? 'public'
          : 'server.ts';
    const projects =
      process.env.AGENT_APP_HUB_PROJECTS_DIR || path.resolve(appsDir, '../../projects');
    const project = path.join(projects, slug);
    const dir = raw.repository ? path.join(project, 'current') : appDir;
    const resolvedEntry = path.resolve(dir, entry);
    if (!resolvedEntry.startsWith(dir + path.sep) && resolvedEntry !== dir) return null;
    return {
      slug,
      name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : slug,
      description: typeof raw.description === 'string' ? raw.description : '',
      icon: typeof raw.icon === 'string' && raw.icon.trim() ? raw.icon.trim() : '📦',
      runtime,
      entry,
      args: Array.isArray(raw.args) ? raw.args.map(String) : undefined,
      turso_db:
        typeof raw.turso_db === 'string' && raw.turso_db.trim() ? raw.turso_db.trim() : null,
      mysql_db:
        typeof raw.mysql_db === 'string' && raw.mysql_db.trim() ? raw.mysql_db.trim() : null,
      idle_timeout_min:
        typeof raw.idle_timeout_min === 'number' && raw.idle_timeout_min >= 0
          ? raw.idle_timeout_min
          : 30,
      autostart: Boolean(raw.autostart),
      share: parseSharePolicy(raw.share),
      dir,
      source: raw.repository ? path.join(project, 'source') : undefined,
    };
  } catch {
    return null;
  }
}

export function listManifests(appsDir: string): AppManifest[] {
  if (!fs.existsSync(appsDir)) return [];
  const entries = fs.readdirSync(appsDir, { withFileTypes: true });
  const manifests: AppManifest[] = [];
  for (const ent of entries) {
    if (!ent.isDirectory()) continue;
    const m = loadManifest(appsDir, ent.name);
    if (m) manifests.push(m);
  }
  manifests.sort((a, b) => a.name.localeCompare(b.name));
  return manifests;
}

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { ServerWebSocket } from 'bun';
import { appStandaloneUrl, renderGallery, type DbBackend, type HubFeatures } from './gallery';
import { closeHerdrPty, handleHerdrMessage, openHerdrPty, renderHerdrPage, type HerdrWsData } from './herdr';
import { isValidSlug, listManifests, loadManifest, parseManifest, type AppManifest } from './registry';
import { renderAppShell } from './shell';
import { AppSupervisor } from './supervisor';

export interface HubConfig {
  port: number;
  host: string;
  baseDomain: string;
  brandName?: string;
  routingMode?: 'subdomain' | 'path';
  scheme?: 'https' | 'http';
  authMode?: 'tailscale' | 'dev';
  features?: Partial<HubFeatures>;
  repoDir: string;
  appsDir: string;
  envDir: string;
  dataRoot: string;
  herdrCmd: string[];
  cliPath: string;
  releaseCliPath?: string;
  platformToken: string;
  idleCheckMs?: number;
}

interface ProxyWsData {
  kind: 'proxy';
  upstreamUrl: string;
  protocols?: string[];
  upstream: WebSocket | null;
  pending: Array<string | ArrayBuffer | Uint8Array>;
}

type WsData = ProxyWsData | (HerdrWsData & { initCols: number; initRows: number });

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.glb': 'model/gltf-binary',
  '.spz': 'application/octet-stream',
  '.wasm': 'application/wasm',
  '.txt': 'text/plain; charset=utf-8',
};

function envBool(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined || value === '') return fallback;
  return !['0', 'false', 'no', 'off'].includes(value.trim().toLowerCase());
}

function timingSafeBearer(authHeader: string | null, expectedToken: string): boolean {
  if (!expectedToken || !authHeader || !authHeader.startsWith('Bearer ')) return false;
  const supplied = authHeader.slice('Bearer '.length);
  const a = Buffer.from(supplied);
  const b = Buffer.from(expectedToken);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function parseSubdomain(
  rawHost: string | null,
  baseDomain: string,
): { isHub: boolean; isHerdr: boolean; slug: string | null } {
  const host = (rawHost || '').trim().toLowerCase().split(':')[0];
  const cleanBase = baseDomain.trim().toLowerCase().split(':')[0];
  if (!host || host === cleanBase || host === '127.0.0.1' || host === 'localhost') {
    return { isHub: true, isHerdr: false, slug: null };
  }
  if (host === `herdr.${cleanBase}`) {
    return { isHub: false, isHerdr: true, slug: null };
  }
  const suffix = `.${cleanBase}`;
  if (host.endsWith(suffix)) {
    const slug = host.slice(0, -suffix.length);
    if (isValidSlug(slug)) return { isHub: false, isHerdr: false, slug };
  }
  return { isHub: false, isHerdr: false, slug: null };
}

function serveStaticApp(manifest: AppManifest, reqPathname: string): Response {
  const rootDir = path.resolve(manifest.dir, manifest.entry || 'public');
  let reqPath = decodeURIComponent(reqPathname);
  if (reqPath.endsWith('/')) reqPath += 'index.html';
  const rel = reqPath.replace(/^\/+/, '');
  const candidate = path.resolve(rootDir, rel);
  if (!candidate.startsWith(rootDir + path.sep) && candidate !== rootDir) {
    return new Response('Forbidden', { status: 403 });
  }
  let target = candidate;
  if (!fs.existsSync(target) || fs.statSync(target).isDirectory()) {
    const fallback = path.join(rootDir, 'index.html');
    if (fs.existsSync(fallback)) target = fallback;
    else return new Response('Not found', { status: 404 });
  }
  const ext = path.extname(target).toLowerCase();
  return new Response(Bun.file(target), {
    headers: { 'content-type': MIME[ext] || 'application/octet-stream' },
  });
}

async function proxyHttp(req: Request, upstreamUrl: string): Promise<Response> {
  const headers = new Headers(req.headers);
  headers.delete('connection');
  headers.delete('keep-alive');
  headers.delete('transfer-encoding');

  const init: RequestInit = {
    method: req.method,
    headers,
    redirect: 'manual',
  };
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    init.body = req.body;
  }

  const upstream = await fetch(upstreamUrl, { ...init, decompress: false });
  const outHeaders = new Headers(upstream.headers);
  outHeaders.delete('transfer-encoding');
  return new Response(upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers: outHeaders,
  });
}

export function createHub(config: HubConfig) {
  const routingMode = config.routingMode ?? 'subdomain';
  const scheme = config.scheme ?? 'https';
  const authMode = config.authMode ?? 'tailscale';
  const brandName = config.brandName || 'Agent App Hub';
  const resolvedDbBackend: DbBackend =
    config.features?.dbBackend ??
    (config.features?.turso === false ? 'none' : 'turso');
  const features: HubFeatures = {
    herdr: config.features?.herdr ?? true,
    dbBackend: resolvedDbBackend,
    turso: resolvedDbBackend === 'turso',
    share: config.features?.share ?? true,
    agentApi: config.features?.agentApi ?? true,
  };
  const releaseCliPath =
    config.releaseCliPath || process.env.AGENT_APP_HUB_RELEASE_CLI || '/usr/local/bin/agent-app-hub-release';

  const getManifest = (slug: string) => loadManifest(config.appsDir, slug);
  const supervisor = new AppSupervisor(
    config.envDir,
    config.dataRoot,
    getManifest,
    config.idleCheckMs ?? 60_000,
  );

  function actorOf(req: Request): string {
    const raw = req.headers.get('x-agent-app-hub-actor');
    if (raw) return raw;
    return authMode === 'dev' ? 'human' : '';
  }

  function authorizePlatformApi(req: Request): boolean {
    const actor = actorOf(req);
    if (actor === 'human' || (actor === '' && authMode === 'tailscale' && req.headers.get('x-agent-app-hub-actor') === null)) {
      // Loopback internal CLI probes omit x-agent-app-hub-actor while direct edge traffic sets it.
      if (actor === 'human' || req.headers.get('x-agent-app-hub-actor') === null) return true;
    }
    if (actor === 'agent') {
      if (!features.agentApi) return false;
      return timingSafeBearer(req.headers.get('authorization'), config.platformToken);
    }
    return false;
  }

  function isHuman(req: Request): boolean {
    const actor = req.headers.get('x-agent-app-hub-actor');
    return actor === 'human' || actor === null;
  }

  function allowedOrigins(hostHeader: string | null): Set<string> {
    const origins = new Set<string>([`${scheme}://${config.baseDomain}`]);
    if (hostHeader) {
      origins.add(`${scheme}://${hostHeader}`);
      if (authMode === 'dev') origins.add(`http://${hostHeader}`);
    }
    return origins;
  }

  async function handleHerdrRequest(
    req: Request,
    srv: Bun.Server<WsData>,
    url: URL,
    subPath: string,
    basePath: string,
  ): Promise<Response | undefined> {
    if (!features.herdr) {
      return new Response('Herdr is disabled on this AgentAppHub instance', { status: 404 });
    }
    if (actorOf(req) !== 'human') {
      return new Response('Forbidden: Herdr is restricted to human operators', { status: 403 });
    }
    const project = url.searchParams.get('app');
    const selected = project ? getManifest(project) : null;
    if (project && !selected) return new Response('Unknown app', { status: 404 });
    const cwd = selected?.source || selected?.dir || config.repoDir;
    if (selected?.source && !fs.existsSync(path.join(cwd, '.git'))) {
      return new Response(
        'This app needs an independent checkout. Run agent-app-hub init ' + selected.slug + ' on the host.',
        { status: 503 },
      );
    }
    const userName = req.headers.get('x-agent-app-hub-user-name') || (authMode === 'dev' ? 'Developer' : 'Operator');
    if (subPath === '/ws' && req.headers.get('upgrade')?.toLowerCase() === 'websocket') {
      const expectedOrigin =
        basePath === ''
          ? `${scheme}://herdr.${config.baseDomain}`
          : `${scheme}://${req.headers.get('host') || config.baseDomain}`;
      const origin = req.headers.get('origin');
      const devLocalOk = authMode === 'dev' && origin?.startsWith('http://');
      if (origin !== expectedOrigin && !devLocalOk) {
        return new Response('Forbidden', { status: 403 });
      }
      const initCols = Number(url.searchParams.get('cols') || 120);
      const initRows = Number(url.searchParams.get('rows') || 36);
      const cmd =
        selected && config.herdrCmd[0]?.endsWith('herdr')
          ? [...config.herdrCmd, '--session', 'app-' + selected.slug]
          : selected && config.herdrCmd.length > 0 && path.basename(config.herdrCmd[0]) !== 'sh' && path.basename(config.herdrCmd[0]) !== 'bash'
            ? [...config.herdrCmd, '--session', 'app-' + selected.slug]
            : config.herdrCmd;
      if (
        srv.upgrade(req, {
          data: {
            kind: 'herdr',
            cwd,
            userName,
            herdrCmd: cmd,
            proc: null,
            initCols,
            initRows,
          },
        })
      ) {
        return undefined;
      }
      return new Response('WebSocket upgrade failed', { status: 500 });
    }
    const xtermAssets: Record<string, { file: string; mime: string }> = {
      '/assets/xterm.css': {
        file: 'node_modules/@xterm/xterm/css/xterm.css',
        mime: 'text/css; charset=utf-8',
      },
      '/assets/xterm.js': {
        file: 'node_modules/@xterm/xterm/lib/xterm.js',
        mime: 'application/javascript; charset=utf-8',
      },
      '/assets/addon-fit.js': {
        file: 'node_modules/@xterm/addon-fit/lib/addon-fit.js',
        mime: 'application/javascript; charset=utf-8',
      },
      '/assets/addon-web-links.js': {
        file: 'node_modules/@xterm/addon-web-links/lib/addon-web-links.js',
        mime: 'application/javascript; charset=utf-8',
      },
    };
    const asset = xtermAssets[subPath];
    if (asset) {
      const assetPath = path.resolve(import.meta.dir, '..', asset.file);
      if (fs.existsSync(assetPath)) {
        return new Response(Bun.file(assetPath), {
          headers: { 'content-type': asset.mime, 'cache-control': 'public, max-age=86400' },
        });
      }
    }
    if (subPath === '' || subPath === '/' || subPath === '/index.html') {
      return new Response(renderHerdrPage({ userName, brandName, basePath }), {
        headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' },
      });
    }
    return new Response('Not found', { status: 404 });
  }

  async function handleAppRequest(
    req: Request,
    srv: Bun.Server<WsData>,
    slug: string,
    appPathname: string,
    search: string,
  ): Promise<Response | undefined> {
    const manifest = getManifest(slug);
    if (!manifest) return new Response(`Application "${slug}" not found`, { status: 404 });

    if (manifest.source && !fs.existsSync(manifest.dir)) {
      return new Response('Awaiting first deployment', { status: 503 });
    }
    if (manifest.runtime === 'static') {
      return serveStaticApp(manifest, appPathname);
    }

    let port: number;
    try {
      port = await supervisor.ensureRunning(manifest);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return Response.json({ error: `Failed to start ${slug}: ${msg}` }, { status: 502 });
    }
    supervisor.touch(slug);

    if (req.headers.get('upgrade')?.toLowerCase() === 'websocket') {
      const upstreamWsUrl = `ws://127.0.0.1:${port}${appPathname}${search}`;
      const proto = req.headers.get('sec-websocket-protocol');
      const protocols = proto
        ? proto
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
        : undefined;
      if (
        srv.upgrade(req, {
          data: { kind: 'proxy', upstreamUrl: upstreamWsUrl, protocols, upstream: null, pending: [] },
        })
      ) {
        return undefined;
      }
      return new Response('WebSocket upgrade failed', { status: 500 });
    }

    return proxyHttp(req, `http://127.0.0.1:${port}${appPathname}${search}`);
  }

  const server = Bun.serve<WsData>({
    hostname: config.host,
    port: config.port,
    idleTimeout: 255,

    async fetch(req, srv) {
      const url = new URL(req.url);
      const { isHub, isHerdr, slug } = parseSubdomain(req.headers.get('host'), config.baseDomain);

      // ── Subdomain Herdr (herdr.<baseDomain>) ─────────────────────────────
      if (isHerdr) {
        return handleHerdrRequest(req, srv, url, url.pathname, '');
      }

      // ── Subdomain App (<slug>.<baseDomain>) ──────────────────────────────
      if (!isHub) {
        if (!slug) return new Response('Unknown application host', { status: 404 });
        return handleAppRequest(req, srv, slug, url.pathname, url.search);
      }

      // ── Hub routes ───────────────────────────────────────────────────────
      if (url.pathname === '/healthz') {
        return Response.json({
          ok: true,
          brand: brandName,
          routingMode,
          features,
          apps: listManifests(config.appsDir).length,
        });
      }

      // Path-mode app routing (/s/<slug>/*) works in both path mode and dev mode
      const pathAppMatch = url.pathname.match(/^\/s\/([a-z0-9][a-z0-9-]{0,39})(\/.*)?$/);
      if (pathAppMatch) {
        const [, pathSlug, rest] = pathAppMatch;
        if (!rest) {
          return Response.redirect(`/s/${pathSlug}/${url.search}`, 308);
        }
        return handleAppRequest(req, srv, pathSlug, rest, url.search);
      }

      // Path-mode Herdr (/_herdr/*) or redirect to herdr.<domain> in subdomain mode
      if (url.pathname === '/_herdr' || url.pathname.startsWith('/_herdr/')) {
        if (!features.herdr) {
          return new Response('Herdr is disabled on this AgentAppHub instance', { status: 404 });
        }
        if (routingMode === 'path') {
          if (url.pathname === '/_herdr') {
            return Response.redirect(`/_herdr/${url.search}`, 308);
          }
          const subPath = url.pathname.slice('/_herdr'.length) || '/';
          return handleHerdrRequest(req, srv, url, subPath, '/_herdr');
        }
        if (!isHuman(req)) return new Response('Forbidden', { status: 403 });
        return Response.redirect(`${scheme}://herdr.${config.baseDomain}/${url.search}`, 302);
      }

      // ── Platform API (/api/platform/*) ───────────────────────────────────
      if (url.pathname.startsWith('/api/platform/')) {
        if (
          !['GET', 'HEAD'].includes(req.method) &&
          req.headers.has('origin') &&
          !allowedOrigins(req.headers.get('host')).has(req.headers.get('origin') || '')
        ) {
          return new Response('Forbidden', { status: 403 });
        }
        if (!authorizePlatformApi(req)) {
          return Response.json({ error: 'forbidden' }, { status: 403 });
        }

        if (req.method === 'GET' && url.pathname === '/api/platform/apps') {
          const apps = listManifests(config.appsDir).map((m) => ({
            ...m,
            status: supervisor.status(m),
            shell_url: `${scheme}://${config.baseDomain}/app/${m.slug}`,
            url:
              routingMode === 'path'
                ? `${scheme}://${config.baseDomain}/s/${m.slug}/`
                : appStandaloneUrl(m.slug, config.baseDomain, routingMode, scheme),
          }));
          return Response.json({ apps, features, routingMode });
        }

        if (req.method === 'POST' && url.pathname === '/api/platform/apps') {
          const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
          const newSlug = String(body.slug || '').trim().toLowerCase();
          if (!isValidSlug(newSlug)) {
            return Response.json({ error: 'Invalid or reserved slug' }, { status: 400 });
          }
          const defaultTpl = features.dbBackend === 'mysql' ? 'hono-mysql' : 'hono-turso';
          const args = [
            config.cliPath,
            'create',
            newSlug,
            '--name',
            String(body.name || newSlug),
            '--description',
            String(body.description || ''),
            '--icon',
            String(body.icon || '⚡'),
            '--template',
            String(body.template || defaultTpl),
          ];
          if (body.no_turso === true || body.no_db === true || features.dbBackend === 'none') {
            args.push('--no-db');
          }

          const proc = Bun.spawn(args, {
            stdout: 'pipe',
            stderr: 'pipe',
            env: {
              ...process.env,
              AGENT_APP_HUB_PORT: String(server.port),
              AGENT_APP_HUB_DOMAIN: config.baseDomain,
              AGENT_APP_HUB_ROUTING_MODE: routingMode,
            },
          });
          const [out, errText, code] = await Promise.all([
            new Response(proc.stdout).text(),
            new Response(proc.stderr).text(),
            proc.exited,
          ]);
          if (code !== 0) {
            return Response.json({ error: (errText || out || `CLI exited ${code}`).trim() }, { status: 400 });
          }
          return Response.json(
            {
              ok: true,
              slug: newSlug,
              shell_url: `${scheme}://${config.baseDomain}/app/${newSlug}`,
              url:
                routingMode === 'path'
                  ? `${scheme}://${config.baseDomain}/s/${newSlug}/`
                  : `${scheme}://${newSlug}.${config.baseDomain}/`,
              output: out.trim(),
            },
            { status: 201 },
          );
        }

        if (req.method === 'POST' && url.pathname === '/api/platform/sync') {
          const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
          const conflict = (error: string) => Response.json({ ok: false, error }, { status: 409 });
          if (body.clean || (body.branch !== undefined && body.branch !== 'main')) {
            return conflict('Only non-destructive sync from main is supported');
          }
          const runGit = async (args: string[]) => {
            const p = Bun.spawn(['git', '-C', config.repoDir, ...args], {
              stdout: 'pipe',
              stderr: 'pipe',
              env: process.env,
            });
            const [stdout, stderr, code] = await Promise.all([
              new Response(p.stdout).text(),
              new Response(p.stderr).text(),
              p.exited,
            ]);
            return { stdout: stdout.trim(), stderr: stderr.trim(), code };
          };
          const prev = await runGit(['rev-parse', '--short', 'HEAD']);
          const status = await runGit(['status', '--porcelain', '--untracked-files=no']);
          if (prev.code || status.code || status.stdout) {
            return conflict('Commit or reconcile catalog edits before syncing');
          }
          const fetched = await runGit(['fetch', 'origin', 'refs/heads/main']);
          if (fetched.code) return conflict('Cannot fetch the catalog');
          const nextHead = await runGit(['rev-parse', '--verify', 'FETCH_HEAD^{commit}']);
          if (nextHead.code || (await runGit(['merge-base', '--is-ancestor', 'HEAD', nextHead.stdout])).code) {
            return conflict('Catalog histories diverged. Reconcile without resetting the host.');
          }
          for (const app of listManifests(config.appsDir)) {
            const file = 'apps/' + app.slug + '/app.json';
            const incoming = await runGit(['show', nextHead.stdout + ':' + file]);
            if (incoming.code && (await runGit(['ls-files', '--error-unmatch', file])).code) continue;
            const candidate = parseManifest(config.appsDir, app.slug, incoming.stdout);
            if (incoming.code || !candidate || (app.source && !candidate.source)) {
              return conflict('Sync would remove or disconnect ' + app.slug);
            }
          }
          const pullRes = await runGit(['merge', '--ff-only', nextHead.stdout]);
          if (pullRes.code !== 0) {
            return Response.json(
              { ok: false, error: (pullRes.stderr || pullRes.stdout || `git exited ${pullRes.code}`).trim() },
              { status: 400 },
            );
          }
          const next = await runGit(['rev-parse', '--short', 'HEAD']);
          const changedApps = new Set<string>();
          const depChangedApps = new Set<string>();
          if (prev.code === 0 && next.code === 0 && prev.stdout && next.stdout && prev.stdout !== next.stdout) {
            const diff = await runGit(['diff', '--name-only', `${prev.stdout}..${next.stdout}`]);
            for (const line of diff.stdout.split(/\r?\n/)) {
              const m = /^apps\/([a-z0-9-]+)\/(.+)$/.exec(line.trim());
              if (m) {
                changedApps.add(m[1]);
                if (m[2] === 'package.json' || m[2] === 'bun.lock') depChangedApps.add(m[1]);
              }
            }
          }
          for (const changedSlug of depChangedApps) {
            const manifest = getManifest(changedSlug);
            if (manifest && !manifest.source) {
              const inst = Bun.spawn(['bun', 'install', '--frozen-lockfile'], {
                cwd: manifest.dir,
                stdout: 'pipe',
                stderr: 'pipe',
              });
              await inst.exited;
            }
          }
          const requestedSlug = typeof body.slug === 'string' && isValidSlug(body.slug) ? body.slug : null;
          if (requestedSlug) changedApps.add(requestedSlug);
          const restarted: string[] = [];
          for (const changedSlug of changedApps) {
            const manifest = getManifest(changedSlug);
            if (manifest && manifest.runtime !== 'static') {
              await supervisor.restart(changedSlug);
              restarted.push(changedSlug);
            }
          }
          return Response.json({
            ok: true,
            previousHead: prev.stdout,
            head: next.stdout,
            changedApps: [...changedApps],
            restarted,
            output: (pullRes.stdout || pullRes.stderr).trim(),
          });
        }

        const pushFilesMatch = url.pathname.match(/^\/api\/platform\/apps\/([a-z0-9-]+)\/files$/);
        if (pushFilesMatch && req.method === 'POST') {
          const targetSlug = pushFilesMatch[1];
          const manifest = getManifest(targetSlug);
          if (!manifest) return Response.json({ error: 'not found' }, { status: 404 });
          const body = (await req.json().catch(() => ({}))) as {
            files?: Array<{ path?: string; contentBase64?: string; delete?: boolean }>;
            restart?: boolean;
          };
          const entries = Array.isArray(body.files) ? body.files : [];
          if (!entries.length) return Response.json({ error: 'files array required' }, { status: 400 });
          if (manifest.source) {
            if (actorOf(req) !== 'agent') {
              return Response.json({ error: 'Edit the independent checkout directly or in Herdr.' }, { status: 409 });
            }
            const child = Bun.spawn([releaseCliPath, 'patch', targetSlug], {
              env: {
                ...process.env,
                AGENT_APP_HUB_PORT: String(server.port),
                AGENT_APP_HUB_DOMAIN: config.baseDomain,
                AGENT_APP_HUB_ROUTING_MODE: routingMode,
              },
              stdin: new Blob([JSON.stringify(body)]),
              stdout: 'pipe',
              stderr: 'pipe',
            });
            const [code, output] = await Promise.all([
              child.exited,
              new Response(child.stdout).text(),
              new Response(child.stderr).text(),
            ]);
            if (code !== 0) {
              return Response.json(
                { error: 'Patch rejected or checks failed. Review the app checkout.' },
                { status: 409 },
              );
            }
            return Response.json({
              ok: true,
              slug: targetSlug,
              revision: output.trim().split('\n').pop(),
              restarted: body.restart === true,
            });
          }
          const rootDir = path.resolve(manifest.dir);
          const written: string[] = [];
          const deleted: string[] = [];
          for (const f of entries) {
            const rel = String(f.path || '').replace(/^\/+/, '');
            if (!rel || rel.includes('..') || rel.startsWith('.git') || rel.startsWith('node_modules')) {
              return Response.json({ error: `Invalid file path: ${rel}` }, { status: 400 });
            }
            const abs = path.resolve(rootDir, rel);
            if (!abs.startsWith(rootDir + path.sep)) {
              return Response.json({ error: `Path escapes app dir: ${rel}` }, { status: 400 });
            }
            if (f.delete) {
              if (fs.existsSync(abs)) fs.unlinkSync(abs);
              deleted.push(rel);
            } else {
              if (typeof f.contentBase64 !== 'string') {
                return Response.json({ error: `Missing contentBase64 for ${rel}` }, { status: 400 });
              }
              const buf = Buffer.from(f.contentBase64, 'base64');
              if (buf.byteLength > 10_000_000) {
                return Response.json({ error: `File too large (>10MB): ${rel}` }, { status: 413 });
              }
              fs.mkdirSync(path.dirname(abs), { recursive: true });
              const tmp = `${abs}.tmp.${Date.now()}`;
              fs.writeFileSync(tmp, buf);
              fs.renameSync(tmp, abs);
              written.push(rel);
            }
          }
          if (body.restart && manifest.runtime !== 'static') {
            await supervisor.restart(targetSlug);
          }
          return Response.json({ ok: true, slug: targetSlug, written, deleted, restarted: !!body.restart });
        }

        const appActionMatch = url.pathname.match(/^\/api\/platform\/apps\/([a-z0-9-]+)\/(restart|stop|logs)$/);
        if (appActionMatch) {
          const [, targetSlug, action] = appActionMatch;
          const manifest = getManifest(targetSlug);
          if (!manifest) return Response.json({ error: 'not found' }, { status: 404 });
          if (action === 'logs' && req.method === 'GET') {
            return Response.json({ slug: targetSlug, logs: supervisor.logs(targetSlug) });
          }
          if (action === 'restart' && req.method === 'POST') {
            await supervisor.restart(targetSlug);
            return Response.json({ ok: true, status: supervisor.status(manifest) });
          }
          if (action === 'stop' && req.method === 'POST') {
            await supervisor.stop(targetSlug);
            return Response.json({ ok: true, status: supervisor.status(manifest) });
          }
        }

        const deleteMatch = url.pathname.match(/^\/api\/platform\/apps\/([a-z0-9-]+)$/);
        if (deleteMatch && req.method === 'DELETE') {
          const targetSlug = deleteMatch[1];
          await supervisor.stop(targetSlug);
          const args = [config.cliPath, 'archive', targetSlug];
          if (url.searchParams.get('delete_db') === '1') args.push('--delete-db');
          const proc = Bun.spawn(args, { stdout: 'pipe', stderr: 'pipe', env: process.env });
          const [out, errText, code] = await Promise.all([
            new Response(proc.stdout).text(),
            new Response(proc.stderr).text(),
            proc.exited,
          ]);
          if (code !== 0) {
            return Response.json({ error: (errText || out).trim() }, { status: 400 });
          }
          return Response.json({ ok: true, slug: targetSlug });
        }

        return Response.json({ error: 'not found' }, { status: 404 });
      }

      if (!isHuman(req)) {
        return new Response('Forbidden', { status: 403 });
      }

      const userName =
        req.headers.get('x-agent-app-hub-user-name') || (authMode === 'dev' ? 'Developer' : 'Operator');
      const userEmail = req.headers.get('x-agent-app-hub-user-email') || '';

      if (url.pathname === '/' || url.pathname === '') {
        const manifests = listManifests(config.appsDir);
        const html = renderGallery({
          apps: manifests.map((m) => ({ manifest: m, status: supervisor.status(m) })),
          userName,
          userEmail,
          baseDomain: config.baseDomain,
          brandName,
          routingMode,
          scheme,
          features,
        });
        return new Response(html, {
          headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' },
        });
      }

      const shellMatch = url.pathname.match(/^\/app\/([a-z0-9-]+)\/?$/);
      if (shellMatch) {
        const targetSlug = shellMatch[1];
        const manifest = getManifest(targetSlug);
        if (!manifest) return new Response(`Application "${targetSlug}" not found`, { status: 404 });
        const html = renderAppShell({
          manifest,
          userName,
          baseDomain: config.baseDomain,
          brandName,
          routingMode,
          scheme,
          openHerdr: url.searchParams.get('herdr') === '1',
          features,
        });
        return new Response(html, {
          headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' },
        });
      }

      return new Response('Not found', { status: 404 });
    },

    websocket: {
      open(ws: ServerWebSocket<WsData>) {
        if (ws.data.kind === 'herdr') {
          openHerdrPty(ws as ServerWebSocket<HerdrWsData>, ws.data.initCols, ws.data.initRows);
          return;
        }
        const upstream = ws.data.protocols?.length
          ? new WebSocket(ws.data.upstreamUrl, ws.data.protocols)
          : new WebSocket(ws.data.upstreamUrl);
        upstream.binaryType = 'arraybuffer';
        ws.data.upstream = upstream;

        upstream.addEventListener('open', () => {
          for (const msg of ws.data.pending) upstream.send(msg);
          ws.data.pending = [];
        });
        upstream.addEventListener('message', (ev) => {
          try {
            ws.send(ev.data as string | ArrayBuffer);
          } catch {}
        });
        upstream.addEventListener('close', (ev) => {
          try {
            ws.close(ev.code || 1000, ev.reason);
          } catch {}
        });
        upstream.addEventListener('error', () => {
          try {
            ws.close(1011, 'Upstream WebSocket error');
          } catch {}
        });
      },
      message(ws: ServerWebSocket<WsData>, msg) {
        if (ws.data.kind === 'herdr') {
          handleHerdrMessage(ws as ServerWebSocket<HerdrWsData>, msg);
          return;
        }
        const up = ws.data.upstream;
        if (up && up.readyState === WebSocket.OPEN) up.send(msg);
        else ws.data.pending.push(msg);
      },
      close(ws: ServerWebSocket<WsData>, code, reason) {
        if (ws.data.kind === 'herdr') {
          closeHerdrPty(ws as ServerWebSocket<HerdrWsData>);
          return;
        }
        try {
          ws.data.upstream?.close(code, reason);
        } catch {}
      },
    },
  });

  for (const m of listManifests(config.appsDir)) {
    if (m.autostart && m.runtime !== 'static' && fs.existsSync(m.dir)) {
      void supervisor.ensureRunning(m).catch(() => {});
    }
  }

  return {
    server,
    supervisor,
    async stop() {
      server.stop(true);
      await supervisor.stopAll();
    },
  };
}

if (import.meta.main) {
  const root = process.env.AGENT_APP_HUB_ROOT || '/srv/agent-app-hub';
  const repoDir = process.env.AGENT_APP_HUB_REPO || path.join(root, 'repo');
  const herdrBin = process.env.AGENT_APP_HUB_HERDR_BIN || 'herdr';
  const routingMode =
    process.env.AGENT_APP_HUB_ROUTING_MODE === 'path' ? 'path' : 'subdomain';
  const scheme = process.env.AGENT_APP_HUB_SCHEME === 'http' ? 'http' : 'https';
  const authMode = process.env.AGENT_APP_HUB_AUTH_MODE === 'dev' ? 'dev' : 'tailscale';

  const rawDb = (process.env.AGENT_APP_HUB_DB_BACKEND || '').trim().toLowerCase();
  const dbBackend: DbBackend =
    rawDb === 'mysql' || rawDb === 'none' || rawDb === 'turso'
      ? rawDb
      : envBool(process.env.AGENT_APP_HUB_FEATURE_TURSO, true)
        ? 'turso'
        : 'none';

  const hub = createHub({
    port: Number(process.env.AGENT_APP_HUB_PORT || process.env.PORT || 3000),
    host: process.env.AGENT_APP_HUB_HOST || process.env.HOST || '127.0.0.1',
    baseDomain: process.env.AGENT_APP_HUB_DOMAIN || 'localhost:3000',
    brandName: process.env.AGENT_APP_HUB_BRAND_NAME || 'Agent App Hub',
    routingMode,
    scheme,
    authMode,
    features: {
      herdr: envBool(process.env.AGENT_APP_HUB_FEATURE_HERDR, true),
      dbBackend,
      turso: dbBackend === 'turso',
      share: envBool(process.env.AGENT_APP_HUB_FEATURE_SHARE, true),
      agentApi: envBool(process.env.AGENT_APP_HUB_FEATURE_AGENT_API, true),
    },
    repoDir,
    appsDir: process.env.AGENT_APP_HUB_APPS_DIR || path.join(repoDir, 'apps'),
    envDir: process.env.AGENT_APP_HUB_ENV_DIR || path.join(root, '.env', 'apps'),
    dataRoot: process.env.AGENT_APP_HUB_DATA_ROOT || path.join(root, 'data'),
    herdrCmd: [herdrBin],
    cliPath: process.env.AGENT_APP_HUB_CLI || '/usr/local/bin/agent-app-hub',
    releaseCliPath: process.env.AGENT_APP_HUB_RELEASE_CLI || '/usr/local/bin/agent-app-hub-release',
    platformToken: process.env.AGENT_APP_HUB_PLATFORM_TOKEN || '',
  });
  console.log(
    `[agent-app-hub] listening on http://${hub.server.hostname}:${hub.server.port} (mode=${routingMode}, auth=${authMode})`,
  );
  for (const sig of ['SIGINT', 'SIGTERM'] as const) {
    process.on(sig, () => {
      void hub.stop().then(() => process.exit(0));
    });
  }
}

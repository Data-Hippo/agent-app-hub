import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHub } from '../src/index';
import { isValidSlug } from '../src/registry';
import { buildChildEnv } from '../src/supervisor';

describe('agent-app-hub', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-app-hub-test-'));
  const appsDir = path.join(tmp, 'repo', 'apps');
  const envDir = path.join(tmp, '.env', 'apps');
  const dataRoot = path.join(tmp, 'data');
  let hub: ReturnType<typeof createHub>;
  let baseUrl: string;

  beforeAll(() => {
    fs.mkdirSync(path.join(appsDir, 'static-demo', 'public'), { recursive: true });
    fs.writeFileSync(
      path.join(appsDir, 'static-demo', 'app.json'),
      JSON.stringify({ slug: 'static-demo', name: 'Static Demo', runtime: 'static', entry: 'public' }),
    );
    fs.writeFileSync(path.join(appsDir, 'static-demo', 'public', 'index.html'), '<h1>Static Hello</h1>');

    fs.mkdirSync(path.join(appsDir, 'env-probe'), { recursive: true });
    fs.writeFileSync(
      path.join(appsDir, 'env-probe', 'app.json'),
      JSON.stringify({
        slug: 'env-probe',
        name: 'Env Probe',
        runtime: 'bun',
        entry: 'server.ts',
        turso_db: 'agent-app-hub-env-probe',
        idle_timeout_min: 1,
      }),
    );
    fs.writeFileSync(
      path.join(appsDir, 'env-probe', 'server.ts'),
      `Bun.serve({
        hostname: '127.0.0.1',
        port: Number(process.env.PORT),
        fetch(req) {
          const url = new URL(req.url);
          if (url.pathname === '/env') {
            return Response.json({
              slug: process.env.APP_SLUG,
              dbUrl: process.env.TURSO_DATABASE_URL || null,
              hasApiToken: 'TURSO_API_TOKEN' in process.env,
              hasOtherSecret: 'SUPER_SECRET_PARENT' in process.env,
              hasOtherAppToken: 'OTHER_APP_TOKEN' in process.env,
              user: req.headers.get('x-agent-app-hub-user-name'),
            });
          }
          return new Response('ok:' + url.pathname);
        }
      });`,
    );

    fs.mkdirSync(envDir, { recursive: true });
    fs.writeFileSync(
      path.join(envDir, 'env-probe.env'),
      'TURSO_DATABASE_URL=http://agent-app-hub-env-probe.localhost:8080\nTURSO_AUTH_TOKEN=scoped-tok-1\n',
    );
    fs.writeFileSync(path.join(envDir, 'other-app.env'), 'OTHER_APP_TOKEN=secret-2\n');

    process.env.SUPER_SECRET_PARENT = 'must-never-leak';
    process.env.TURSO_API_TOKEN = 'must-never-leak-org-token';

    hub = createHub({
      port: 0,
      host: '127.0.0.1',
      baseDomain: 'apps.example.com',
      brandName: 'Agent App Hub Test',
      repoDir: path.join(tmp, 'repo'),
      appsDir,
      envDir,
      dataRoot,
      herdrCmd: ['/bin/sh', '-c', 'echo HERDR_PTY_READY && cat'],
      cliPath: path.resolve(import.meta.dir, '../../bin/agent-app-hub'),
      releaseCliPath: path.resolve(import.meta.dir, '../../bin/agent-app-hub-release'),
      platformToken: 'test-platform-secret',
      idleCheckMs: 0,
    });
    baseUrl = `http://127.0.0.1:${hub.server.port}`;
  });

  afterAll(async () => {
    await hub.stop();
    delete process.env.SUPER_SECRET_PARENT;
    delete process.env.TURSO_API_TOKEN;
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  test('slug validation rejects reserved and traversal slugs', () => {
    expect(isValidSlug('team-notes')).toBe(true);
    expect(isValidSlug('herdr')).toBe(false);
    expect(isValidSlug('s')).toBe(false);
    expect(isValidSlug('../etc')).toBe(false);
    expect(isValidSlug('BadUpper')).toBe(false);
  });

  test('gallery lists registered apps and unknown subdomain returns 404', async () => {
    const res = await fetch(`${baseUrl}/`, {
      headers: { host: 'apps.example.com', 'x-agent-app-hub-user-name': 'Alice', 'x-agent-app-hub-actor': 'human' },
    });
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('Static Demo');
    expect(html).toContain('Env Probe');
    expect(html).toContain('Agent App Hub Test');

    const miss = await fetch(`${baseUrl}/`, { headers: { host: 'does-not-exist.apps.example.com' } });
    expect(miss.status).toBe(404);
  });

  test('static app serves without spawning a process', async () => {
    const res = await fetch(`${baseUrl}/`, { headers: { host: 'static-demo.apps.example.com' } });
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('Static Hello');
  });

  test('dynamic app lazy-wakes with strict env isolation and idle auto-sleep', async () => {
    const res = await fetch(`${baseUrl}/env`, {
      headers: { host: 'env-probe.apps.example.com', 'x-agent-app-hub-user-name': 'Bob' },
    });
    expect(res.status).toBe(200);
    const data = (await res.json()) as Record<string, unknown>;
    expect(data.slug).toBe('env-probe');
    expect(data.dbUrl).toBe('http://agent-app-hub-env-probe.localhost:8080');
    expect(data.hasApiToken).toBe(false);
    expect(data.hasOtherSecret).toBe(false);
    expect(data.hasOtherAppToken).toBe(false);
    expect(data.user).toBe('Bob');

    hub.supervisor.reapIdle(Date.now() + 5 * 60_000);
    await Bun.sleep(100);
    const apiRes = await fetch(`${baseUrl}/api/platform/apps`, {
      headers: { host: 'apps.example.com', 'x-agent-app-hub-actor': 'human' },
    });
    const payload = (await apiRes.json()) as { apps: Array<{ slug: string; status: { state: string } }> };
    const probe = payload.apps.find((a) => a.slug === 'env-probe');
    expect(probe?.status.state).toBe('sleeping');
  });

  test('agent denied on /_herdr and herdr subdomain; human gets live PTY UI', async () => {
    const herdrDenied = await fetch(`${baseUrl}/_herdr/`, {
      headers: { host: 'apps.example.com', 'x-agent-app-hub-actor': 'agent' },
    });
    expect(herdrDenied.status).toBe(403);

    const subDenied = await fetch(`${baseUrl}/`, {
      headers: { host: 'herdr.apps.example.com', 'x-agent-app-hub-actor': 'agent' },
    });
    expect(subDenied.status).toBe(403);

    const humanUi = await fetch(`${baseUrl}/`, {
      headers: { host: 'herdr.apps.example.com', 'x-agent-app-hub-actor': 'human', 'x-agent-app-hub-user-name': 'Alice' },
    });
    expect(humanUi.status).toBe(200);
    const herdrHtml = await humanUi.text();
    expect(herdrHtml).toContain('Shared Herdr');
    const scriptMatches = [...herdrHtml.matchAll(/<script>([\s\S]*?)<\/script>/g)];
    expect(scriptMatches.length).toBeGreaterThan(0);
    for (const m of scriptMatches) {
      expect(() => new Function(m[1])).not.toThrow();
    }

    const apiNoTok = await fetch(`${baseUrl}/api/platform/apps`, {
      headers: { host: 'apps.example.com', 'x-agent-app-hub-actor': 'agent' },
    });
    expect(apiNoTok.status).toBe(403);

    const apiWithTok = await fetch(`${baseUrl}/api/platform/apps`, {
      headers: {
        host: 'apps.example.com',
        'x-agent-app-hub-actor': 'agent',
        authorization: 'Bearer test-platform-secret',
      },
    });
    expect(apiWithTok.status).toBe(200);
  });

  test('buildChildEnv strips parent secrets including SQLD_ADMIN_KEY', () => {
    process.env.SQLD_ADMIN_KEY = 'must-never-leak-sqld-admin';
    try {
      const env = buildChildEnv(
        {
          slug: 'env-probe',
          name: 'Env Probe',
          description: '',
          icon: '⚡',
          runtime: 'bun',
          entry: 'server.ts',
          idle_timeout_min: 30,
          autostart: false,
          dir: path.join(appsDir, 'env-probe'),
        },
        12345,
        envDir,
        dataRoot,
      );
      expect(env.TURSO_DATABASE_URL).toBe('http://agent-app-hub-env-probe.localhost:8080');
      expect(env.TURSO_API_TOKEN).toBeUndefined();
      expect(env.SQLD_ADMIN_KEY).toBeUndefined();
      expect(env.SUPER_SECRET_PARENT).toBeUndefined();
    } finally {
      delete process.env.SQLD_ADMIN_KEY;
    }
  });

  test('POST /api/platform/apps/:slug/files hot-pushes files and blocks path traversal', async () => {
    const pushRes = await fetch(`${baseUrl}/api/platform/apps/static-demo/files`, {
      method: 'POST',
      headers: {
        host: 'apps.example.com',
        'x-agent-app-hub-actor': 'human',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        files: [{ path: 'public/hot.txt', contentBase64: Buffer.from('hot-pushed-ok').toString('base64') }],
      }),
    });
    expect(pushRes.status).toBe(200);
    const pushJson = (await pushRes.json()) as { ok: boolean; written: string[] };
    expect(pushJson.ok).toBe(true);
    expect(pushJson.written).toEqual(['public/hot.txt']);

    const hotRes = await fetch(`${baseUrl}/hot.txt`, {
      headers: { host: 'static-demo.apps.example.com', 'x-agent-app-hub-actor': 'human' },
    });
    expect(hotRes.status).toBe(200);
    expect(await hotRes.text()).toBe('hot-pushed-ok');

    const badRes = await fetch(`${baseUrl}/api/platform/apps/static-demo/files`, {
      method: 'POST',
      headers: {
        host: 'apps.example.com',
        'x-agent-app-hub-actor': 'human',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        files: [{ path: '../escape.txt', contentBase64: Buffer.from('nope').toString('base64') }],
      }),
    });
    expect(badRes.status).toBe(400);
  });
});

test('path mode (*.ts.net / local dev) and feature flags toggle UI & routes cleanly', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-app-hub-path-'));
  const appsDir = path.join(dir, 'repo', 'apps');
  fs.mkdirSync(path.join(appsDir, 'hello', 'public'), { recursive: true });
  fs.writeFileSync(
    path.join(appsDir, 'hello', 'app.json'),
    JSON.stringify({ slug: 'hello', name: 'Hello', runtime: 'static', entry: 'public' }),
  );
  fs.writeFileSync(path.join(appsDir, 'hello', 'public', 'index.html'), '<h1>Path Mode OK</h1>');

  const hub = createHub({
    port: 0,
    host: '127.0.0.1',
    baseDomain: 'mybox.tail123.ts.net',
    routingMode: 'path',
    scheme: 'https',
    features: { herdr: false, share: false, turso: false, agentApi: false },
    repoDir: path.join(dir, 'repo'),
    appsDir,
    envDir: path.join(dir, 'env'),
    dataRoot: path.join(dir, 'data'),
    herdrCmd: ['true'],
    cliPath: 'unused',
    platformToken: 'tok',
    idleCheckMs: 0,
  });
  const base = `http://127.0.0.1:${hub.server.port}`;
  try {
    const gallery = await (
      await fetch(`${base}/`, { headers: { host: 'mybox.tail123.ts.net', 'x-agent-app-hub-actor': 'human' } })
    ).text();
    expect(gallery).toContain('/s/hello/');
    expect(gallery).not.toContain('Open + Herdr');
    expect(gallery).not.toContain('data-share=');

    const appRes = await fetch(`${base}/s/hello/`, { headers: { host: 'mybox.tail123.ts.net' } });
    expect(appRes.status).toBe(200);
    expect(await appRes.text()).toContain('Path Mode OK');

    const herdrRes = await fetch(`${base}/_herdr/`, {
      headers: { host: 'mybox.tail123.ts.net', 'x-agent-app-hub-actor': 'human' },
    });
    expect(herdrRes.status).toBe(404);

    const agentRes = await fetch(`${base}/api/platform/apps`, {
      headers: {
        host: 'mybox.tail123.ts.net',
        'x-agent-app-hub-actor': 'agent',
        authorization: 'Bearer tok',
      },
    });
    expect(agentRes.status).toBe(403);
  } finally {
    await hub.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('mysql dbBackend exposes mysql starter option and badge in gallery', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-app-hub-mysql-'));
  const appsDir = path.join(dir, 'repo', 'apps');
  fs.mkdirSync(path.join(appsDir, 'ledger'), { recursive: true });
  fs.writeFileSync(
    path.join(appsDir, 'ledger', 'app.json'),
    JSON.stringify({ slug: 'ledger', name: 'Ledger', runtime: 'bun', entry: 'server.ts', mysql_db: 'aah_ledger' }),
  );
  const hub = createHub({
    port: 0,
    host: '127.0.0.1',
    baseDomain: 'apps.example.com',
    features: { dbBackend: 'mysql' },
    repoDir: path.join(dir, 'repo'),
    appsDir,
    envDir: path.join(dir, 'env'),
    dataRoot: path.join(dir, 'data'),
    herdrCmd: ['true'],
    cliPath: 'unused',
    platformToken: 'tok',
    idleCheckMs: 0,
  });
  try {
    const html = await (
      await fetch(`http://127.0.0.1:${hub.server.port}/`, {
        headers: { host: 'apps.example.com', 'x-agent-app-hub-actor': 'human' },
      })
    ).text();
    expect(html).toContain('MySQL: aah_ledger');
    expect(html).toContain('value="hono-mysql"');
  } finally {
    await hub.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('catalog sync refuses resets and dropped apps, then accepts a safe fast-forward', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'registry-sync-'));
  const repoDir = path.join(dir, 'repo');
  const appsDir = path.join(repoDir, 'apps');
  const upstream = path.join(dir, 'upstream');
  const git = (...args: string[]) => {
    const result = Bun.spawnSync(
      ['git', '-c', 'user.name=Test', '-c', 'user.email=test@example.org', ...args],
      { cwd: dir },
    );
    if (result.exitCode) throw Error(result.stderr.toString());
  };
  const manifest = path.join(upstream, 'apps/demo/app.json');
  fs.mkdirSync(path.dirname(manifest), { recursive: true });
  const save = (repo: boolean) => {
    fs.writeFileSync(
      manifest,
      JSON.stringify({ slug: 'demo', runtime: 'static', repository: repo ? 'local' : undefined }),
    );
    git('-C', upstream, 'add', '.');
    git('-C', upstream, 'commit', '-m', 'manifest');
  };
  git('init', '-b', 'main', upstream);
  save(true);
  git('clone', upstream, repoDir);
  const hub = createHub({
    port: 0,
    host: '127.0.0.1',
    baseDomain: 'apps.example.com',
    repoDir,
    appsDir,
    envDir: dir,
    dataRoot: dir,
    herdrCmd: ['true'],
    cliPath: 'unused',
    platformToken: 'test',
    idleCheckMs: 0,
  });
  const sync = (body = {}) =>
    fetch('http://127.0.0.1:' + hub.server.port + '/api/platform/sync', {
      method: 'POST',
      headers: { host: 'apps.example.com', 'x-agent-app-hub-actor': 'human' },
      body: JSON.stringify(body),
    });
  try {
    expect((await sync({ clean: true })).status).toBe(409);
    expect((await sync({ branch: 'other' })).status).toBe(409);
    save(false);
    expect((await sync()).status).toBe(409);
    git('-C', upstream, 'rm', 'apps/demo/app.json');
    git('-C', upstream, 'commit', '-m', 'dropped app');
    expect((await sync()).status).toBe(409);
    expect(JSON.parse(fs.readFileSync(path.join(appsDir, 'demo/app.json'), 'utf8')).repository).toBe('local');
    fs.mkdirSync(path.dirname(manifest), { recursive: true });
    fs.writeFileSync(path.join(upstream, 'README.md'), 'safe update');
    save(true);
    expect((await sync()).status).toBe(200);
    expect(fs.readFileSync(path.join(repoDir, 'README.md'), 'utf8')).toBe('safe update');
  } finally {
    await hub.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

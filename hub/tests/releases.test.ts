import { expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHub } from '../src/index';

test('new app → private repository → checked release → agent patch → rollback', async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-app-hub-rel-')));
  const repoDir = path.join(root, 'repo');
  const bin = path.resolve(import.meta.dir, '../../bin');
  const releaseCli = path.join(bin, 'agent-app-hub-release');
  const source = path.join(root, 'projects/demo/source');
  const baseDomain = 'apps.example.com';
  const hub = createHub({
    host: '127.0.0.1',
    port: 0,
    repoDir,
    baseDomain,
    appsDir: path.join(repoDir, 'apps'),
    envDir: path.join(root, 'env'),
    dataRoot: path.join(root, 'data'),
    herdrCmd: ['/bin/sh', '-c', 'echo "$PWD $1 $2"; cat', 'fixture'],
    cliPath: path.join(bin, 'agent-app-hub'),
    releaseCliPath: releaseCli,
    platformToken: 'test-only',
  });
  const url = 'http://127.0.0.1:' + hub.server.port;
  const saved = { ...process.env };
  Object.assign(process.env, {
    AGENT_APP_HUB_ROOT: root,
    AGENT_APP_HUB_RELEASE_CLI: releaseCli,
    AGENT_APP_HUB_PORT: String(hub.server.port),
    AGENT_APP_HUB_DOMAIN: baseDomain,
    AGENT_APP_HUB_ROUTING_MODE: 'subdomain',
  });
  const run = async (args: string[], ok = true) => {
    const cmd = Bun.spawn(args, { cwd: source, env: process.env, stdout: 'pipe', stderr: 'pipe' });
    const [code, out, err] = await Promise.all([
      cmd.exited,
      new Response(cmd.stdout).text(),
      new Response(cmd.stderr).text(),
    ]);
    if ((code === 0) !== ok) throw Error(out + err);
    return out;
  };
  const api = '/api/platform/apps';
  const agent = { host: baseDomain, 'x-agent-app-hub-actor': 'agent', authorization: 'Bearer test-only' };
  const visit = async () => (await fetch(url + '/', { headers: { host: 'demo.' + baseDomain } })).text();
  const patch = async (file: string, auth = agent.authorization) =>
    fetch(url + api + '/demo/files', {
      method: 'POST',
      headers: { ...agent, authorization: auth },
      body: JSON.stringify({ restart: true, files: [{ path: file, contentBase64: btoa('agent version') }] }),
    });
  try {
    const r = await fetch(url + api, {
      method: 'POST',
      headers: agent,
      body: JSON.stringify({ slug: 'demo', template: 'static' }),
    });
    expect(r.status, await r.text()).toBe(201);
    expect(fs.existsSync(source + '/.git')).toBe(true);
    expect(fs.readdirSync(repoDir + '/apps/demo')).toEqual(['app.json']);
    const original = await visit();
    expect(original).toContain('<html');
    const shell = await (await fetch(url + '/app/demo', { headers: { host: baseDomain } })).text();
    expect(shell).toContain('herdr.apps.example.com/?app=demo');
    expect(shell).toContain('data-share="demo"');
    const terminal = 'herdr.' + baseDomain;
    expect((await fetch(url + '/?app=demo', { headers: { host: terminal } })).status).toBe(403);
    expect(
      (await fetch(url + '/?app=unknown', { headers: { host: terminal, 'x-agent-app-hub-actor': 'human' } })).status,
    ).toBe(404);
    expect((await patch('public/index.html', 'Bearer wrong')).status).toBe(403);
    expect((await patch('../wrong')).status).toBe(409);
    const good = await patch('public/index.html');
    expect(good.status, await good.text()).toBe(200);
    expect(await visit()).toEqual('agent version');
    expect(fs.readFileSync(source + '/public/index.html', 'utf8')).toBe(original);
    await run([releaseCli, 'deploy', 'demo'], false);
    expect(await visit()).toBe('agent version');
    await run([releaseCli, 'rollback', 'demo']);
    expect(await visit()).toBe(original);
    fs.writeFileSync(source + '/public/index.html', 'new');
    await run([releaseCli, 'deploy', 'demo'], false);
    expect(await visit()).toBe(original);
    const commit = () =>
      run([
        'git',
        '-c',
        'user.name=fixture',
        '-c',
        'user.email=fixture@localhost',
        'commit',
        '-am',
        'change',
      ]);
    await commit();
    await run([releaseCli, 'deploy', 'demo']);
    expect(await visit()).toBe('new');
    // Auto-pruning keeps only current + previous releases so disk never fills up
    expect(fs.readdirSync(path.join(root, 'projects/demo/releases')).length).toBeLessThanOrEqual(2);
    fs.writeFileSync(source + '/agent-app-hub/check', '#!/bin/sh\nexit 1\n');
    await commit();
    await run([releaseCli, 'deploy', 'demo'], false);
    expect(await visit()).toBe('new');
    fs.writeFileSync(source + '/agent-app-hub/check', '#!/bin/sh\nexit 0\n');
    fs.unlinkSync(source + '/public/index.html');
    await commit();
    await run([releaseCli, 'deploy', 'demo'], false);
    expect(await visit()).toBe('new');
  } finally {
    for (const key of ['AGENT_APP_HUB_ROOT', 'AGENT_APP_HUB_RELEASE_CLI', 'AGENT_APP_HUB_PORT', 'AGENT_APP_HUB_DOMAIN', 'AGENT_APP_HUB_ROUTING_MODE']) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
    await hub.stop();
    fs.rmSync(root, { recursive: true, force: true });
  }
}, 30000);

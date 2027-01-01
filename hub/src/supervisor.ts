import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import type { Subprocess } from 'bun';
import type { AppManifest } from './registry';

export type AppState = 'static' | 'sleeping' | 'starting' | 'running' | 'error';

export interface AppStatusView {
  slug: string;
  state: AppState;
  port: number | null;
  pid: number | null;
  lastAccessAt: number | null;
  startedAt: number | null;
  lastError: string | null;
}

interface ManagedApp {
  slug: string;
  port: number;
  proc: Subprocess | null;
  state: AppState;
  lastAccessAt: number;
  startedAt: number | null;
  lastError: string | null;
  logs: string[];
  startPromise: Promise<number> | null;
  watcher: fs.FSWatcher | null;
  debounceTimer: ReturnType<typeof setTimeout> | null;
}

const MAX_LOG_LINES = 200;

export function parseEnvFile(filePath: string): Record<string, string> {
  if (!fs.existsSync(filePath)) return {};
  const out: Record<string, string> = {};
  const text = fs.readFileSync(filePath, 'utf8');
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const idx = line.indexOf('=');
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim();
    let val = line.slice(idx + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
      out[key] = val;
    }
  }
  return out;
}

export function buildChildEnv(
  manifest: AppManifest,
  port: number,
  envDir: string,
  dataRoot: string,
  basePath = process.env.PATH || '/usr/local/bin:/usr/bin:/bin',
  baseHome = process.env.HOME || '/tmp',
): Record<string, string> {
  // Strict allowlist: NEVER inherit parent secrets (SQLD_ADMIN_KEY, CF_API_TOKEN, AGENT_APP_HUB_PLATFORM_TOKEN, etc.).
  const appDataDir = path.join(dataRoot, manifest.slug);
  fs.mkdirSync(appDataDir, { recursive: true });
  const appEnvPath = path.join(envDir, `${manifest.slug}.env`);
  const appSecrets = parseEnvFile(appEnvPath);

  return {
    PATH: basePath,
    HOME: baseHome,
    NODE_ENV: 'production',
    HOST: '127.0.0.1',
    PORT: String(port),
    APP_SLUG: manifest.slug,
    APP_DATA_DIR: appDataDir,
    ...appSecrets,
  };
}

function deterministicPort(slug: string, usedPorts: Set<number>): number {
  let hash = 2166136261;
  for (let i = 0; i < slug.length; i++) {
    hash ^= slug.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  let port = 10000 + (Math.abs(hash) % 5000);
  while (usedPorts.has(port)) {
    port = 10000 + ((port - 10000 + 1) % 5000);
  }
  return port;
}

function probePort(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const sock = net.connect({ host: '127.0.0.1', port });
    const done = (ok: boolean) => {
      sock.destroy();
      resolve(ok);
    };
    sock.setTimeout(250);
    sock.once('connect', () => done(true));
    sock.once('error', () => done(false));
    sock.once('timeout', () => done(false));
  });
}

function runtimeCommand(manifest: AppManifest): string[] {
  const entry = path.join(manifest.dir, manifest.entry);
  const extra = manifest.args ?? [];
  switch (manifest.runtime) {
    case 'bun':
      return ['bun', 'run', entry, ...extra];
    case 'node':
      return ['node', entry, ...extra];
    case 'python':
      return ['python3', entry, ...extra];
    default:
      throw new Error(`Unsupported runtime: ${manifest.runtime}`);
  }
}

export class AppSupervisor {
  private apps = new Map<string, ManagedApp>();
  private reaper: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly envDir: string,
    private readonly dataRoot: string,
    private readonly getManifest: (slug: string) => AppManifest | null,
    private readonly idleCheckMs = 60_000,
  ) {
    if (this.idleCheckMs > 0) {
      this.reaper = setInterval(() => this.reapIdle(), this.idleCheckMs);
      this.reaper.unref?.();
    }
  }

  private getOrCreate(slug: string): ManagedApp {
    let rec = this.apps.get(slug);
    if (!rec) {
      const used = new Set([...this.apps.values()].map((a) => a.port));
      rec = {
        slug,
        port: deterministicPort(slug, used),
        proc: null,
        state: 'sleeping',
        lastAccessAt: 0,
        startedAt: null,
        lastError: null,
        logs: [],
        startPromise: null,
        watcher: null,
        debounceTimer: null,
      };
      this.apps.set(slug, rec);
    }
    return rec;
  }

  private appendLog(rec: ManagedApp, stream: 'out' | 'err', chunk: string) {
    const ts = new Date().toISOString().slice(11, 19);
    for (const line of chunk.split(/\r?\n/)) {
      if (!line) continue;
      rec.logs.push(`[${ts} ${stream}] ${line}`);
      if (rec.logs.length > MAX_LOG_LINES) rec.logs.shift();
    }
  }

  private async pipeStream(
    rec: ManagedApp,
    kind: 'out' | 'err',
    stream: ReadableStream<Uint8Array> | null,
  ) {
    if (!stream) return;
    const reader = stream.getReader();
    const decoder = new TextDecoder();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) this.appendLog(rec, kind, decoder.decode(value, { stream: true }));
      }
    } catch {
      // process closed
    }
  }

  private ensureWatcher(rec: ManagedApp, manifest: AppManifest) {
    if (manifest.source || rec.watcher) return;
    try {
      rec.watcher = fs.watch(manifest.dir, { recursive: true }, (_evt, filename) => {
        if (!filename) return;
        const f = String(filename);
        if (
          f.includes('node_modules') ||
          f.includes('.git') ||
          f.endsWith('.db') ||
          f.endsWith('.db-wal') ||
          f.endsWith('.db-shm') ||
          f.endsWith('.log')
        ) {
          return;
        }
        if (rec.debounceTimer) clearTimeout(rec.debounceTimer);
        rec.debounceTimer = setTimeout(() => {
          rec.debounceTimer = null;
          if (rec.proc) {
            this.appendLog(rec, 'out', `[agent-app-hub] File changed (${f}); restarting...`);
            void this.restart(rec.slug);
          }
        }, 350);
      });
    } catch {
      // recursive watch unsupported on some filesystems
    }
  }

  async ensureRunning(manifest: AppManifest): Promise<number> {
    if (manifest.runtime === 'static') {
      throw new Error('Static apps do not spawn a process');
    }
    const rec = this.getOrCreate(manifest.slug);
    rec.lastAccessAt = Date.now();

    if (rec.proc && rec.state === 'running') {
      return rec.port;
    }
    if (rec.startPromise) {
      return rec.startPromise;
    }

    rec.startPromise = (async () => {
      rec.state = 'starting';
      rec.lastError = null;
      const cmd = runtimeCommand(manifest);
      const env = buildChildEnv(manifest, rec.port, this.envDir, this.dataRoot);

      this.appendLog(rec, 'out', `[agent-app-hub] Starting: ${cmd.join(' ')} on 127.0.0.1:${rec.port}`);
      const proc = Bun.spawn(cmd, {
        cwd: manifest.dir,
        env,
        stdout: 'pipe',
        stderr: 'pipe',
      });
      rec.proc = proc;
      rec.startedAt = Date.now();
      this.ensureWatcher(rec, manifest);

      void this.pipeStream(rec, 'out', proc.stdout);
      void this.pipeStream(rec, 'err', proc.stderr);

      void proc.exited.then((code) => {
        if (rec.proc === proc) {
          rec.proc = null;
          if (rec.state !== 'sleeping') {
            rec.state = code === 0 ? 'sleeping' : 'error';
            if (code !== 0) rec.lastError = `Exited with code ${code}`;
          }
          this.appendLog(rec, 'err', `[agent-app-hub] Process exited (code=${code})`);
        }
      });

      const deadline = Date.now() + 12_000;
      while (Date.now() < deadline) {
        if (rec.proc !== proc) {
          throw new Error(rec.lastError || `App ${manifest.slug} exited during startup`);
        }
        if (await probePort(rec.port)) {
          rec.state = 'running';
          rec.lastAccessAt = Date.now();
          return rec.port;
        }
        await Bun.sleep(100);
      }
      await this.stop(manifest.slug);
      rec.state = 'error';
      rec.lastError = 'Timed out waiting for app port to listen';
      throw new Error(rec.lastError);
    })().finally(() => {
      rec.startPromise = null;
    });

    return rec.startPromise;
  }

  async stop(slug: string): Promise<void> {
    const rec = this.apps.get(slug);
    if (!rec) return;
    if (rec.debounceTimer) {
      clearTimeout(rec.debounceTimer);
      rec.debounceTimer = null;
    }
    if (rec.watcher) {
      try {
        rec.watcher.close();
      } catch {}
      rec.watcher = null;
    }
    const proc = rec.proc;
    rec.state = 'sleeping';
    rec.proc = null;
    if (proc) {
      try {
        proc.kill('SIGTERM');
      } catch {}
      const exited = await Promise.race([
        proc.exited.then(() => true),
        Bun.sleep(3000).then(() => false),
      ]);
      if (!exited) {
        try {
          proc.kill('SIGKILL');
        } catch {}
      }
    }
  }

  async restart(slug: string): Promise<void> {
    await this.stop(slug);
    const m = this.getManifest(slug);
    if (m && m.runtime !== 'static') {
      await this.ensureRunning(m);
    }
  }

  reapIdle(now = Date.now()): void {
    for (const [slug, rec] of this.apps.entries()) {
      if (!rec.proc || rec.state !== 'running') continue;
      const manifest = this.getManifest(slug);
      if (!manifest) {
        void this.stop(slug);
        continue;
      }
      if (manifest.idle_timeout_min <= 0) continue;
      const idleMs = now - rec.lastAccessAt;
      if (idleMs > manifest.idle_timeout_min * 60_000) {
        this.appendLog(
          rec,
          'out',
          `[agent-app-hub] Idle for ${manifest.idle_timeout_min}m; sleeping to free RAM.`,
        );
        void this.stop(slug);
      }
    }
  }

  touch(slug: string): void {
    const rec = this.apps.get(slug);
    if (rec) rec.lastAccessAt = Date.now();
  }

  status(manifest: AppManifest): AppStatusView {
    if (manifest.runtime === 'static') {
      return {
        slug: manifest.slug,
        state: 'static',
        port: null,
        pid: null,
        lastAccessAt: null,
        startedAt: null,
        lastError: null,
      };
    }
    const rec = this.apps.get(manifest.slug);
    if (!rec) {
      return {
        slug: manifest.slug,
        state: 'sleeping',
        port: null,
        pid: null,
        lastAccessAt: null,
        startedAt: null,
        lastError: null,
      };
    }
    return {
      slug: manifest.slug,
      state: rec.state,
      port: rec.proc ? rec.port : null,
      pid: rec.proc ? rec.proc.pid : null,
      lastAccessAt: rec.lastAccessAt || null,
      startedAt: rec.startedAt,
      lastError: rec.lastError,
    };
  }

  logs(slug: string): string[] {
    return [...(this.apps.get(slug)?.logs ?? [])];
  }

  async stopAll(): Promise<void> {
    if (this.reaper) {
      clearInterval(this.reaper);
      this.reaper = null;
    }
    await Promise.all([...this.apps.keys()].map((slug) => this.stop(slug)));
  }
}

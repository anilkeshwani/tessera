/**
 * Test helpers for sync: a bare repository in a temp folder served by the real `git http-backend`
 * CGI (no sockets: each request runs the CGI with the body on stdin), and MemoryFS "devices".
 */
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MemoryFS } from '../../src/core/fs/memory';
import { SyncEngine, writeSyncConfig } from '../../src/core/sync/engine';
import { loadGit } from '../../src/core/sync/gitApi';
import { basicAuth, bodyIterator, collectBody, restrictToRemote } from '../../src/core/sync/http';
import type { GitHttpClient, SyncConfig } from '../../src/core/sync/types';

export const REMOTE_URL = 'https://git.example.test/me/notes.git';
export const USER = 'tester';
export const TOKEN = 'tok_SECRET_9f8e7d6c5b4a';

export interface BareRemote {
  root: string;
  repo: string;
  http: GitHttpClient;
  requests: { method: string; url: string; authorized: boolean }[];
  /** Runs real git against the bare repository. */
  git(...args: string[]): string;
  cleanup(): void;
}

export function gitAvailable(): boolean {
  try {
    execFileSync('git', ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

export function makeBareRemote(opts: { token?: string } = {}): BareRemote {
  const root = fs.mkdtempSync(path.join(process.env.TMPDIR ?? os.tmpdir(), 'tessera-sync-'));
  const repo = path.join(root, 'me', 'notes.git');
  fs.mkdirSync(repo, { recursive: true });
  execFileSync('git', ['init', '--bare', '-q', '-b', 'main', repo]);
  execFileSync('git', ['-C', repo, 'config', 'http.receivepack', 'true']);
  const token = opts.token ?? TOKEN;
  const requests: BareRemote['requests'] = [];
  const http: GitHttpClient = {
    async request(req) {
      const u = new URL(req.url);
      const authorized = (req.headers?.Authorization ?? req.headers?.authorization) === basicAuth(USER, token);
      requests.push({ method: req.method ?? 'GET', url: req.url, authorized });
      const enc = new TextEncoder();
      if (!authorized) {
        return { url: req.url, method: req.method, statusCode: 401, statusMessage: 'Unauthorized', headers: { 'www-authenticate': 'Basic realm="test"' }, body: bodyIterator(enc.encode('auth required')) };
      }
      const body = (await collectBody(req.body)) ?? new Uint8Array();
      const header = (k: string) => Object.entries(req.headers ?? {}).find(([h]) => h.toLowerCase() === k)?.[1];
      const r = spawnSync('git', ['http-backend'], {
        input: Buffer.from(body),
        maxBuffer: 1 << 30,
        env: {
          PATH: process.env.PATH,
          GIT_PROJECT_ROOT: root,
          GIT_HTTP_EXPORT_ALL: '1',
          REQUEST_METHOD: req.method ?? 'GET',
          PATH_INFO: decodeURIComponent(u.pathname),
          QUERY_STRING: u.search.slice(1),
          CONTENT_TYPE: header('content-type') ?? '',
          CONTENT_LENGTH: String(body.length),
          REMOTE_USER: USER,
          REMOTE_ADDR: '127.0.0.1',
          HTTP_GIT_PROTOCOL: header('git-protocol') ?? '',
        },
      });
      const out = r.stdout as Buffer;
      const sep = out.indexOf('\r\n\r\n');
      const head = out.subarray(0, sep).toString('utf8');
      const rest = new Uint8Array(out.subarray(sep + 4));
      const headers: Record<string, string> = {};
      let statusCode = 200;
      let statusMessage = 'OK';
      for (const line of head.split('\r\n')) {
        const i = line.indexOf(':');
        const k = line.slice(0, i).trim().toLowerCase();
        const v = line.slice(i + 1).trim();
        if (k === 'status') {
          statusCode = Number(v.split(' ')[0]);
          statusMessage = v.split(' ').slice(1).join(' ');
        } else headers[k] = v;
      }
      return { url: req.url, method: req.method, statusCode, statusMessage, headers, body: bodyIterator(rest) };
    },
  };
  return {
    root,
    repo,
    http: restrictToRemote(REMOTE_URL, {
      request: (req) => http.request({ ...req, headers: { ...req.headers, Authorization: basicAuth(USER, TOKEN) } }),
    }),
    requests,
    git: (...args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }),
    cleanup: () => fs.rmSync(root, { recursive: true, force: true }),
  };
}

export function config(deviceName: string, extra: Partial<SyncConfig> = {}): SyncConfig {
  return {
    remoteUrl: REMOTE_URL,
    branch: 'main',
    authorName: `${deviceName} user`,
    authorEmail: 'user@example.test',
    deviceName,
    depth: 0,
    credentialId: `cred-${deviceName}`,
    corsProxy: '',
    ...extra,
  };
}

export interface Device {
  name: string;
  fs: MemoryFS;
  engine: SyncEngine;
  events: string[];
  write(path: string, text: string): Promise<void>;
  read(path: string): Promise<string | null>;
  files(): Promise<Record<string, string>>;
}

export async function makeDevice(name: string, remote: BareRemote, files: Record<string, string> = {}, extra: Partial<SyncConfig> = {}): Promise<Device> {
  const fs = new MemoryFS(name, files);
  const git = await loadGit();
  const cfg = config(name, extra);
  await writeSyncConfig(fs, cfg);
  const engine = new SyncEngine({ git, fs, config: cfg, http: remote.http, now: () => Date.now(), secrets: [TOKEN] });
  const events: string[] = [];
  engine.onChanges = (evs) => events.push(...evs.map((e) => `${e.type}:${e.path}`));
  return {
    name,
    fs,
    engine,
    events,
    write: async (p, t) => void (await fs.writeText(p, t)),
    read: async (p) => ((await fs.stat(p)) ? fs.readText(p) : null),
    files: async () => {
      const out: Record<string, string> = {};
      for (const e of await fs.listAll()) if (e.stat.type === 'file') out[e.path] = await fs.readText(e.path);
      return out;
    },
  };
}

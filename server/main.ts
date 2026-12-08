/**
 * Tessera remote vault server. Started by the bootstrap over SSH; speaks frames on stdin and stdout
 * and exits when stdin closes. Stdout carries frames only: all logging goes to `<state>/server.log`.
 */
import type { ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Writable } from 'node:stream';
import { IDLE_TIMEOUT_MS, Method, type RemoteError } from '../electron/remote/protocol';
import { Peer } from '../electron/remote/rpc';
import { Session } from './session';

declare const __TESSERA_APP_VERSION__: string | undefined;

const LOG_CAP = 1024 * 1024;
const VERSION_MAX_AGE_MS = 30 * 24 * 3600 * 1000;
const KILL_GRACE_MS = 5000;

const appVersion = typeof __TESSERA_APP_VERSION__ === 'string' ? __TESSERA_APP_VERSION__ : 'dev';
const stateDir = path.join(process.env.XDG_STATE_HOME || path.join(os.homedir(), '.local', 'state'), 'tessera-server');

// ---- log -------------------------------------------------------------------------------------

let logFd: number | null = null;
let logSize = 0;
const logFile = path.join(stateDir, 'server.log');

/** Env override for tests; the cap is 1 MB. */
const logCap = Number(process.env.TESSERA_SERVER_LOG_CAP) || LOG_CAP;

/** Empties the file by opening it for writing, then appends from the start; never writes at a stale offset. */
function restartLog(): void {
  if (logFd !== null) fs.closeSync(logFd);
  fs.closeSync(fs.openSync(logFile, 'w', 0o600));
  logFd = fs.openSync(logFile, 'a', 0o600);
  logSize = 0;
}

function openLog(): void {
  try {
    fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
    const size = fs.statSync(logFile, { throwIfNoEntry: false })?.size ?? 0;
    logFd = fs.openSync(logFile, 'a', 0o600);
    logSize = size;
    if (size > logCap) restartLog();
  } catch {
    logFd = null;
  }
}

function log(message: string): void {
  if (logFd === null) return;
  const line = `${new Date().toISOString()} [${process.pid}] ${message}\n`;
  try {
    // Over the cap the file starts again, which keeps it under 1 MB with no rotation files.
    if (logSize + line.length > logCap) {
      restartLog();
      logSize += fs.writeSync(logFd, `${new Date().toISOString()} log truncated at ${logCap} bytes\n`);
    }
    logSize += fs.writeSync(logFd, line);
  } catch {
    // Logging must never take the server down.
  }
}

for (const k of ['log', 'info', 'warn', 'error', 'debug', 'trace'] as const) {
  console[k] = (...args: unknown[]) => log(`console.${k}: ${args.map((a) => (a instanceof Error ? a.stack : typeof a === 'string' ? a : JSON.stringify(a))).join(' ')}`);
}

// ---- start-up housekeeping -------------------------------------------------------------------

async function ownHash(): Promise<string> {
  try {
    const h = crypto.createHash('sha256');
    for await (const c of fs.createReadStream(fileURLToPath(import.meta.url))) h.update(c as Buffer);
    return h.digest('hex');
  } catch {
    return 'unknown';
  }
}

async function cleanOldVersions(keep: string): Promise<void> {
  const now = Date.now();
  await fs.promises.utimes(path.join(stateDir, keep), new Date(), new Date()).catch(() => {});
  for (const e of await fs.promises.readdir(stateDir, { withFileTypes: true }).catch(() => [])) {
    const full = path.join(stateDir, e.name);
    try {
      const st = await fs.promises.lstat(full);
      if (e.isDirectory() && /^[0-9a-f]{64}$/.test(e.name) && e.name !== keep && now - st.mtimeMs > VERSION_MAX_AGE_MS) {
        await fs.promises.rm(full, { recursive: true, force: true });
        log(`removed old version ${e.name}`);
      } else if (e.isFile() && e.name.startsWith('.upload.') && now - st.mtimeMs > 24 * 3600 * 1000) {
        await fs.promises.rm(full, { force: true });
      }
    } catch (err) {
      log(`cleanup of ${e.name} failed: ${(err as Error).message}`);
    }
  }
}

// ---- process ---------------------------------------------------------------------------------

function frameOutput(): Writable {
  const st = fs.fstatSync(1);
  // A pipe or socket gets a libuv stream, which never blocks the event loop on a full pipe.
  if (st.isFIFO() || st.isSocket()) return new net.Socket({ fd: 1, readable: false, writable: true });
  return fs.createWriteStream('', { fd: 1 });
}

const gitChildren = new Set<ChildProcess>();
let shuttingDown = false;
let peer: Peer | null = null;
let output: Writable | null = null;
let session: Session | null = null;

function trackChild(child: ChildProcess): void {
  gitChildren.add(child);
  child.once('exit', () => gitChildren.delete(child));
}

async function stopGitChildren(): Promise<void> {
  if (!gitChildren.size) return;
  for (const c of gitChildren) c.kill('SIGTERM');
  const deadline = Date.now() + KILL_GRACE_MS;
  while (gitChildren.size && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
  for (const c of gitChildren) c.kill('SIGKILL');
}

async function shutdown(reason: string, code = 0): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  log(`shutting down: ${reason}`);
  session?.dispose();
  peer?.close();
  // Lets a final error frame (a refused hello) reach the client before the process ends.
  const out = output;
  if (out && !out.writableFinished) await new Promise((r) => { out.once('finish', r); out.once('close', r); setTimeout(r, 1000).unref(); });
  await stopGitChildren();
  if (logFd !== null) fs.closeSync(logFd);
  process.exit(code);
}

async function main(): Promise<void> {
  openLog();
  const hash = await ownHash();
  log(`start ${appVersion} ${hash.slice(0, 12)} node ${process.version}`);
  void cleanOldVersions(hash);
  const idle = Number(process.env.TESSERA_SERVER_IDLE_MS) || IDLE_TIMEOUT_MS;
  output = frameOutput();
  output.on('error', () => void shutdown('stdout closed'));
  const s = new Session({
    appVersion,
    bundleHash: hash,
    emit: (event) => {
      // Peer.event throws for a payload past the frame limit; the caller decides what a failed send means.
      try {
        peer?.event(event);
        return true;
      } catch (e) {
        log(`event not sent: ${(e as Error).message}`);
        return false;
      }
    },
    onGitChild: trackChild,
    log,
  });
  session = s;
  peer = new Peer({
    side: 'server',
    input: process.stdin,
    output: output,
    idleTimeoutMs: idle,
    onHello: (h) => s.hello(h),
    onRequest: (req) => s.handle(req),
    streamUploads: (m) => m === Method.Write,
    onClose: (err: RemoteError) => void shutdown(err.message),
  });
}

process.on('SIGHUP', () => void shutdown('SIGHUP'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('uncaughtException', (e) => {
  log(`uncaught: ${e.stack ?? e.message}`);
  void shutdown('uncaught exception', 1);
});
process.on('unhandledRejection', (e) => log(`unhandled rejection: ${(e as Error)?.stack ?? String(e)}`));

void main();

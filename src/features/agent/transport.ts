import type { NativeAgent } from '@/platform/agentNative';
import type { AgentCheckpoints, AgentExit, AgentPaths, AgentTransport, CliMessage } from './types';

const STDERR_LIMIT = 4000;
/** Bytes. The main process silently drops a line over 8 MiB. */
const LINE_LIMIT = 8_000_000;

// A random base keeps ids apart from those of processes started before a window reload.
let nextId = Math.floor(Math.random() * 2 ** 30);

function isTooLong(line: string): boolean {
  // One UTF-16 unit takes one to three bytes in UTF-8, so most lines need no encoding to be sure.
  if (line.length * 3 <= LINE_LIMIT) return false;
  return line.length > LINE_LIMIT || new TextEncoder().encode(line).length > LINE_LIMIT;
}

function parseLine(line: string): CliMessage | null {
  try {
    const m: unknown = JSON.parse(line);
    return typeof m === 'object' && m !== null && !Array.isArray(m) && typeof (m as CliMessage).type === 'string' ? (m as CliMessage) : null;
  } catch {
    return null;
  }
}

export function createElectronTransport(native: NativeAgent): AgentTransport {
  const onMessage = new Set<(m: CliMessage) => void>();
  const onStderrLine = new Set<(line: string) => void>();
  const onExit = new Set<(exit: AgentExit) => void>();
  /** Each start gets its own id, so late output of a stopped process cannot reach its successor. */
  let id: number | null = null;
  let stderr = '';
  /** The start of a stderr line whose end has not come yet, cut like `stderr`. */
  let openLine = '';
  let unsubscribe: (() => void) | undefined;

  const reportLine = (line: string) => {
    for (const cb of [...onStderrLine]) cb(line);
  };

  function connect(): void {
    unsubscribe ??= native.onEvent((ev) => {
      if (ev.id !== id) return;
      if (ev.type === 'stderr') {
        stderr = (stderr + ev.text).slice(-STDERR_LIMIT);
        const lines = (openLine + ev.text).split(/\r?\n/);
        openLine = lines.pop()!.slice(0, STDERR_LIMIT);
        lines.forEach(reportLine);
      } else if (ev.type === 'lines') {
        for (const line of ev.lines) {
          const m = parseLine(line);
          if (m) for (const cb of [...onMessage]) cb(m);
        }
      } else {
        if (openLine) reportLine(openLine);
        openLine = '';
        id = null;
        for (const cb of [...onExit]) cb({ code: ev.code, signal: ev.signal, stderr });
      }
    });
  }

  function listen<T>(set: Set<T>, cb: T): () => void {
    set.add(cb);
    connect();
    return () => {
      set.delete(cb);
      if (onMessage.size || onStderrLine.size || onExit.size) return;
      unsubscribe?.();
      unsubscribe = undefined;
    };
  }

  return {
    async start(opts) {
      connect();
      const own = ++nextId;
      id = own;
      stderr = '';
      openLine = '';
      try {
        await native.start(own, opts);
      } catch (err) {
        if (id === own) id = null;
        throw err;
      }
    },
    send(message) {
      if (id === null) return;
      const line = JSON.stringify(message);
      if (isTooLong(line)) throw new Error('The message is too large to send to the agent.');
      native.write(id, line);
    },
    stop() {
      if (id !== null) native.stop(id);
    },
    onMessage: (cb) => listen(onMessage, cb),
    onStderrLine: (cb) => listen(onStderrLine, cb),
    onExit: (cb) => listen(onExit, cb),
  };
}

export function createPaths(native: NativeAgent, vaultId: string): AgentPaths {
  return {
    realPaths: (paths) => native.realPaths(vaultId, paths),
    symlinks: () => native.symlinks(vaultId),
  };
}

export function createCheckpoints(native: NativeAgent, vaultId: string): AgentCheckpoints {
  const { checkpoint } = native;
  return {
    snapshot: (exclude, policy) => checkpoint.snapshot(vaultId, exclude, policy),
    changes: (from, to) => checkpoint.changes(vaultId, from, to),
    read: (id, path) => checkpoint.read(vaultId, id, path),
    restore: (id, paths) => checkpoint.restore(vaultId, id, paths),
  };
}

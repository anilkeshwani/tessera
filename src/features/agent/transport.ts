import type { NativeAgent } from '@/platform/agentNative';
import type { AgentCheckpoints, AgentExit, AgentTransport, CliMessage } from './types';

const STDERR_LIMIT = 4000;

// A random base keeps ids apart from those of processes started before a window reload.
let nextId = Math.floor(Math.random() * 2 ** 30);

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
  const onExit = new Set<(exit: AgentExit) => void>();
  /** Each start gets its own id, so late output of a stopped process cannot reach its successor. */
  let id: number | null = null;
  let stderr = '';
  let unsubscribe: (() => void) | undefined;

  function connect(): void {
    unsubscribe ??= native.onEvent((ev) => {
      if (ev.id !== id) return;
      if (ev.type === 'stderr') {
        stderr = (stderr + ev.text).slice(-STDERR_LIMIT);
      } else if (ev.type === 'lines') {
        for (const line of ev.lines) {
          const m = parseLine(line);
          if (m) for (const cb of [...onMessage]) cb(m);
        }
      } else {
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
      if (onMessage.size || onExit.size) return;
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
      try {
        await native.start(own, opts);
      } catch (err) {
        if (id === own) id = null;
        throw err;
      }
    },
    send(message) {
      if (id !== null) native.write(id, JSON.stringify(message));
    },
    stop() {
      if (id !== null) native.stop(id);
    },
    onMessage: (cb) => listen(onMessage, cb),
    onExit: (cb) => listen(onExit, cb),
  };
}

export function createCheckpoints(native: NativeAgent, vaultId: string): AgentCheckpoints {
  const { checkpoint } = native;
  return {
    snapshot: () => checkpoint.snapshot(vaultId),
    changes: (from, to) => checkpoint.changes(vaultId, from, to),
    read: (id, path) => checkpoint.read(vaultId, id, path),
    restore: (id, paths) => checkpoint.restore(vaultId, id, paths),
  };
}

import { spawn as nodeSpawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import type { AgentProcessEvent } from '../../src/platform/agentNative';

export interface ProcessSpec {
  cli: string;
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
}

export interface ProcessLimits {
  perOwner: number;
  flushMs: number;
  killMs: number;
  maxLineBytes: number;
  maxWriteBytes: number;
  /** Stdout pauses while more than this many bytes of lines wait to be sent. */
  highWaterBytes: number;
  maxStderrBytes: number;
}

const DEFAULTS: ProcessLimits = {
  perOwner: 4,
  flushMs: 8,
  killMs: 2000,
  maxLineBytes: 16 * 1024 * 1024,
  maxWriteBytes: 8 * 1024 * 1024,
  highWaterBytes: 32 * 1024 * 1024,
  maxStderrBytes: 64 * 1024,
};

interface Run {
  child: ChildProcessWithoutNullStreams;
  /** A replaced or abandoned process sends nothing more: its id may already mean another one. */
  muted: boolean;
  stopping: boolean;
  killTimer?: NodeJS.Timeout;
  /** Resolves once the process and its group are gone. */
  gone: Promise<void>;
  settle(): void;
  /** Tells the window something about this process outside its own output. */
  warn(text: string): void;
}

interface Slot {
  owner: number;
  run?: Run;
}

function signalGroup(pid: number | undefined, signal: NodeJS.Signals | 0): boolean {
  if (!pid) return false;
  try {
    process.kill(-pid, signal);
    return true;
  } catch {
    return false;
  }
}

/** The CLI processes of all windows, keyed by owner and the caller's id. */
export class AgentProcesses {
  private slots = new Map<string, Slot>();
  private runs = new Set<Run>();
  private limits: ProcessLimits;

  constructor(private spawn: typeof nodeSpawn = nodeSpawn, limits: Partial<ProcessLimits> = {}) {
    this.limits = { ...DEFAULTS, ...limits };
  }

  /** `prepare` runs after the id is reserved, so a stop or a second start during it wins. */
  async start(owner: number, id: number, send: (ev: AgentProcessEvent) => void, prepare: () => Promise<ProcessSpec>): Promise<void> {
    const key = `${owner}:${id}`;
    const others = [...this.slots].filter(([k, s]) => k !== key && s.owner === owner && !s.run?.stopping);
    if (others.length >= this.limits.perOwner) throw new Error(`A window can run at most ${this.limits.perOwner} agent processes.`);
    this.drop(key);
    const slot: Slot = { owner };
    this.slots.set(key, slot);
    try {
      const spec = await prepare();
      if (this.slots.get(key) !== slot) throw new Error('The agent was stopped before it started.');
      await this.launch(key, slot, id, send, spec);
    } catch (err) {
      if (this.slots.get(key) === slot) this.slots.delete(key);
      throw err;
    }
  }

  private launch(key: string, slot: Slot, id: number, send: (ev: AgentProcessEvent) => void, spec: ProcessSpec): Promise<void> {
    const { flushMs, maxLineBytes, highWaterBytes, maxStderrBytes } = this.limits;
    const failed = (err: unknown) => new Error(`Could not start the Claude Code CLI at ${spec.cli}: ${err instanceof Error ? err.message : String(err)}`);
    let child: ChildProcessWithoutNullStreams;
    try {
      child = this.spawn(spec.cli, spec.args, { cwd: spec.cwd, env: spec.env, detached: true, stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (err) {
      return Promise.reject(failed(err));
    }
    let settle!: () => void;
    const gone = new Promise<void>((resolve) => { settle = resolve; });
    const run: Run = {
      child,
      muted: false,
      stopping: false,
      gone,
      warn: (text) => {
        if (!run.muted) send({ type: 'stderr', id, text });
      },
      settle: () => {
        clearTimeout(run.killTimer);
        this.runs.delete(run);
        settle();
      },
    };
    slot.run = run;
    this.runs.add(run);

    let lines: string[] = [];
    let queued = 0;
    let partial: Buffer[] = [];
    let partialBytes = 0;
    let dropping = false;
    let stderr = '';
    let stderrBytes = 0;
    let timer: NodeJS.Timeout | undefined;
    let drain: NodeJS.Timeout | undefined;
    const decoder = new StringDecoder('utf8');

    const emit = (ev: AgentProcessEvent) => {
      if (!run.muted) send(ev);
    };
    const flush = () => {
      clearTimeout(timer);
      timer = undefined;
      if (lines.length) emit({ type: 'lines', id, lines });
      lines = [];
      queued = 0;
      if (stderr) emit({ type: 'stderr', id, text: stderr });
      stderr = '';
      stderrBytes = 0;
      if (child.stdout.isPaused()) child.stdout.resume();
    };
    const schedule = () => { timer ??= setTimeout(flush, flushMs); };
    const report = (text: string) => {
      stderr += text;
      stderrBytes += Buffer.byteLength(text);
      schedule();
    };
    const overlong = () => {
      partial = [];
      partialBytes = 0;
      report(`Tessera dropped an output line longer than ${maxLineBytes} bytes.\n`);
    };
    const complete = () => {
      if (!partialBytes) return;
      lines.push(Buffer.concat(partial).toString('utf8'));
      queued += partialBytes;
      partial = [];
      partialBytes = 0;
      schedule();
    };
    const append = (piece: Buffer) => {
      if (dropping || !piece.length) return;
      partial.push(piece);
      partialBytes += piece.length;
      if (partialBytes > maxLineBytes) {
        overlong();
        dropping = true;
      }
    };
    child.stdout.on('data', (chunk: Buffer) => {
      let from = 0;
      for (let nl = chunk.indexOf(10); nl >= 0; nl = chunk.indexOf(10, from)) {
        append(chunk.subarray(from, nl));
        from = nl + 1;
        if (dropping) dropping = false;
        else complete();
      }
      append(chunk.subarray(from));
      if (queued > highWaterBytes) child.stdout.pause();
    });
    child.stderr.on('data', (chunk: Buffer) => {
      const text = decoder.write(chunk.subarray(0, Math.max(0, maxStderrBytes - stderrBytes)));
      if (text) report(text);
    });
    // EPIPE when the CLI exits with input still queued; the exit event reports the failure.
    child.stdin.on('error', () => {});

    return new Promise<void>((resolve, reject) => {
      let spawned = false;
      child.once('spawn', () => {
        spawned = true;
        resolve();
      });
      child.on('error', (err) => {
        if (spawned) return;
        run.muted = true;
        run.settle();
        reject(failed(err));
      });
      // A child left in another group can hold the pipes open; give the last output a moment, then close them.
      child.once('exit', () => {
        drain = setTimeout(() => {
          child.stdout.destroy();
          child.stderr.destroy();
        }, 500);
        if (!signalGroup(child.pid, 0)) run.settle();
        else this.terminate(run);
      });
      child.once('close', (code, signal) => {
        clearTimeout(drain);
        if (!spawned) return;
        if (!signalGroup(child.pid, 0)) run.settle();
        complete();
        flush();
        if (this.slots.get(key)?.run === run) this.slots.delete(key);
        emit({ type: 'exit', id, code, signal });
      });
    });
  }

  private terminate(run: Run): void {
    if (run.killTimer) return;
    run.stopping = true;
    signalGroup(run.child.pid, 'SIGTERM');
    // The group is killed even when its leader has exited, since shell children can outlive it.
    run.killTimer = setTimeout(() => {
      signalGroup(run.child.pid, 'SIGKILL');
      run.settle();
    }, this.limits.killMs);
  }

  /** Forgets a slot and ends its process without further events. */
  private drop(key: string): void {
    const run = this.slots.get(key)?.run;
    this.slots.delete(key);
    if (!run) return;
    run.muted = true;
    this.terminate(run);
  }

  write(owner: number, id: unknown, line: unknown): void {
    if (typeof line !== 'string' || line.includes('\n')) return;
    const run = this.slots.get(`${owner}:${id}`)?.run;
    if (!run || run.stopping) return;
    if (Buffer.byteLength(line) > this.limits.maxWriteBytes) return run.warn('A message to the agent was too large to send (over 8 MiB).');
    const { stdin } = run.child;
    if (!stdin.destroyed && !stdin.writableEnded) stdin.write(`${line}\n`);
  }

  stop(owner: number, id: unknown): void {
    const key = `${owner}:${id}`;
    const slot = this.slots.get(key);
    if (!slot) return;
    if (slot.run) this.terminate(slot.run);
    else this.slots.delete(key);
  }

  /** Ends every process of a window whose page is gone. */
  stopOwner(owner: number): void {
    for (const [key, slot] of this.slots) if (slot.owner === owner) this.drop(key);
  }

  stopAll(): void {
    for (const key of [...this.slots.keys()]) this.drop(key);
  }

  /** Whether any process or process group is still alive. */
  get busy(): boolean {
    return this.runs.size > 0;
  }

  async drain(): Promise<void> {
    await Promise.all([...this.runs].map((r) => r.gone));
  }
}

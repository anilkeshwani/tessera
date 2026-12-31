import { spawn as nodeSpawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import type { AgentProcessEvent } from '../../src/platform/agentNative';
import type { ProviderLaunch, Translator } from './providers/types';

export interface ProcessSpec extends Pick<ProviderLaunch, 'translator' | 'cleanup'> {
  /** The provider, as shown to the user. */
  name: string;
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
  perOwner: 6,
  flushMs: 8,
  killMs: 2000,
  maxLineBytes: 16 * 1024 * 1024,
  maxWriteBytes: 8 * 1024 * 1024,
  highWaterBytes: 32 * 1024 * 1024,
  maxStderrBytes: 64 * 1024,
};

/** How long quitting waits for the cleanup of a process that has ended. */
const CLEANUP_WAIT_MS = 1000;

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
  /** Takes a line of the renderer for the translator. Absent for a CLI that speaks the renderer's dialect. */
  translate?(line: string): void;
  /** Disposes the translator, once. */
  endTranslator(): void;
  /** Resolves after `cleanup`. */
  cleaned: Promise<void>;
}

interface Slot {
  owner: number;
  run?: Run;
}

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

function cleanUp(spec: ProcessSpec): void {
  try {
    spec.cleanup?.();
  } catch (err) {
    console.warn('Could not clean up after an agent process', err);
  }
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
    if (others.length >= this.limits.perOwner) throw new Error(`A window can run at most ${this.limits.perOwner} agents at once. Close one and try again.`);
    this.drop(key);
    const slot: Slot = { owner };
    this.slots.set(key, slot);
    try {
      const spec = await prepare();
      if (this.slots.get(key) !== slot) {
        cleanUp(spec);
        throw new Error('The agent was stopped before it started.');
      }
      await this.launch(key, slot, id, send, spec);
    } catch (err) {
      if (this.slots.get(key) === slot) this.slots.delete(key);
      throw err;
    }
  }

  private launch(key: string, slot: Slot, id: number, send: (ev: AgentProcessEvent) => void, spec: ProcessSpec): Promise<void> {
    const { flushMs, maxLineBytes, highWaterBytes, maxStderrBytes } = this.limits;
    const failed = (err: unknown) => new Error(`Could not start the ${spec.name} CLI at ${spec.cli}: ${errorText(err)}`);
    let child: ChildProcessWithoutNullStreams;
    try {
      child = this.spawn(spec.cli, spec.args, { cwd: spec.cwd, env: spec.env, detached: true, stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (err) {
      cleanUp(spec);
      return Promise.reject(failed(err));
    }
    let translator: Translator | undefined;
    let translating = !!spec.translator;
    let markCleaned!: () => void;
    const cleaned = new Promise<void>((resolve) => { markCleaned = resolve; });
    let settle!: () => void;
    const gone = new Promise<void>((resolve) => { settle = resolve; });
    const run: Run = {
      child,
      muted: false,
      stopping: false,
      gone,
      cleaned,
      translate: spec.translator && ((line) => attempt(() => translator?.rendererLine(line))),
      endTranslator: () => {
        translating = false;
        const ended = translator;
        translator = undefined;
        try {
          ended?.dispose();
        } catch (err) {
          console.warn(`The ${spec.name} translator did not shut down cleanly`, err);
        }
      },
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
    /** After the process has ended and its last output is read. */
    const finish = () => {
      run.endTranslator();
      cleanUp(spec);
      markCleaned();
    };
    const abort = () => {
      run.endTranslator();
      if (this.runs.has(run)) this.terminate(run);
    };
    /** Runs translator code. An error in it ends this process and leaves the app running. */
    const attempt = (fn: () => unknown) => {
      if (!translating) return;
      const fail = (err: unknown) => {
        if (!translating) return;
        report(`Tessera could not follow the ${spec.name} CLI, so it was stopped: ${errorText(err)}\n`);
        abort();
      };
      try {
        // An async method fits the interface too, and its rejection would otherwise be unhandled.
        Promise.resolve(fn()).catch(fail);
      } catch (err) {
        fail(err);
      }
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
    /** The marker lets the pane show the warning at once; the newlines keep it on a line of its own. */
    const marked = (text: string) => `\n[tessera] ${text}\n`;
    /** The lost line can be a question of the CLI or the end of a turn, and either would be waited for without end. */
    const overlong = () => {
      if (run.stopping) return;
      report(marked('The agent sent a message too large to read, so it was stopped.'));
      abort();
    };
    const deliver = (line: string, bytes: number) => {
      lines.push(line);
      queued += bytes;
      schedule();
    };
    const complete = () => {
      if (!partialBytes) return;
      const line = Buffer.concat(partial).toString('utf8');
      const bytes = partialBytes;
      partial = [];
      partialBytes = 0;
      if (spec.translator) attempt(() => translator?.childLine(line));
      else deliver(line, bytes);
    };
    const startTranslator = (create: NonNullable<ProcessSpec['translator']>) => {
      translator = create({
        toChild: (line) => {
          if (translating) this.toStdin(run, line);
        },
        toRenderer: (line) => {
          if (!translating) return;
          const bytes = Buffer.byteLength(line);
          if (bytes > maxLineBytes) overlong();
          else deliver(line, bytes);
        },
        warn: (text) => {
          if (translating) report(marked(text.replace(/\s+/g, ' ').trim()).slice(0, Math.max(0, maxStderrBytes - stderrBytes)));
        },
      });
      return translator.start();
    };
    const append = (piece: Buffer) => {
      if (dropping || !piece.length) return;
      partial.push(piece);
      partialBytes += piece.length;
      if (partialBytes > maxLineBytes) {
        partial = [];
        partialBytes = 0;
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
        const { translator: create } = spec;
        if (create && !run.stopping) attempt(() => startTranslator(create));
      });
      child.on('error', (err) => {
        if (spawned) return;
        run.muted = true;
        run.settle();
        finish();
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
        finish();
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
    run.endTranslator();
    this.terminate(run);
  }

  write(owner: number, id: unknown, line: unknown): void {
    if (typeof line !== 'string' || line.includes('\n')) return;
    const run = this.slots.get(`${owner}:${id}`)?.run;
    if (!run || run.stopping) return;
    if (!run.translate) return this.toStdin(run, line);
    if (this.fits(run, line)) run.translate(line);
  }

  private fits(run: Run, line: string): boolean {
    if (Buffer.byteLength(line) <= this.limits.maxWriteBytes) return true;
    run.warn('A message to the agent was too large to send (over 8 MiB).');
    return false;
  }

  private toStdin(run: Run, line: string): void {
    if (!this.fits(run, line)) return;
    const { stdin } = run.child;
    if (!stdin.destroyed && !stdin.writableEnded) stdin.write(`${line}\n`);
  }

  stop(owner: number, id: unknown): void {
    const key = `${owner}:${id}`;
    const slot = this.slots.get(key);
    if (!slot) return;
    if (slot.run) {
      slot.run.endTranslator();
      this.terminate(slot.run);
    } else this.slots.delete(key);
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
    await Promise.all(
      [...this.runs].map(async (r) => {
        await r.gone;
        let timer: NodeJS.Timeout | undefined;
        await Promise.race([r.cleaned, new Promise<void>((resolve) => { timer = setTimeout(resolve, CLEANUP_WAIT_MS); })]);
        clearTimeout(timer);
      }),
    );
  }
}

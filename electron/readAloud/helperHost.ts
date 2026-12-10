import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { ReadAloudHost, type HostOptions, type TransportEvents } from './host';
import { bytesToFloats, encodeFrame, FrameDecoder, type Frame } from './protocol';

export type { SynthHandle } from './host';

export interface HelperSpec {
  engineId: string;
  command: string;
  args: string[];
  env?: Record<string, string>;
  cwd?: string;
}

interface HelperOptions extends HostOptions {
  denyNetwork?: boolean;
  /** A stricter sandbox profile than the default; it must deny networking too. */
  sandboxProfile?: string;
}

export const DENY_NETWORK_PROFILE = '(version 1)(allow default)(deny network*)';

const SANDBOX = '/usr/bin/sandbox-exec';

/** Wraps a helper command in the sandbox, and refuses where none exists rather than run it unconfined. */
export function sandboxedCommand(command: string, args: string[], platform = process.platform, profile = DENY_NETWORK_PROFILE, exists: (p: string) => boolean = existsSync): { command: string; args: string[] } {
  if (platform !== 'darwin' || !exists(SANDBOX)) throw new Error('Read aloud helpers need the macOS sandbox, which this system does not have');
  // Apple deprecated sandbox-exec but still ships it.
  return { command: SANDBOX, args: ['-p', profile, command, ...args] };
}

function childEnv(extra?: Record<string, string>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR, LANG: process.env.LANG, ...extra };
  for (const key of Object.keys(env)) {
    if (/^(http|https|all|no)_proxy$/i.test(key)) delete env[key];
  }
  return env;
}

export class HelperHost extends ReadAloudHost {
  /** Process id of the running helper, for leak checks in tests and scripts. */
  pid?: number;

  constructor(private readonly spec: HelperSpec, private readonly options: HelperOptions = {}) {
    super(options, spec.engineId);
  }

  protected connect(events: TransportEvents) {
    const { command, args, env, cwd } = this.spec;
    const launch = this.options.denyNetwork === false ? { command, args } : sandboxedCommand(command, args, process.platform, this.options.sandboxProfile);
    const child = spawn(launch.command, launch.args, {
      cwd, env: childEnv(env), stdio: ['pipe', 'pipe', 'pipe'], shell: false, windowsHide: true,
    });
    const decoder = new FrameDecoder();
    const broken = (err: Error) => events.broken(new Error(`Read aloud helper ${this.spec.engineId}: ${err.message}`));
    child.on('error', broken);
    child.stdin.on('error', broken);
    child.stdout.on('error', broken);
    child.stderr.on('error', broken);
    child.on('exit', (code, signal) => {
      events.exit(new Error(`Read aloud helper ${this.spec.engineId} exited with ${signal ?? `code ${code}`}`));
    });
    child.stdout.on('end', () => {
      setImmediate(() => {
        if (child.exitCode === null && child.signalCode === null) broken(new Error('stdout closed'));
      });
    });
    child.stdout.on('data', (chunk: Buffer) => {
      try {
        for (const { header, payload } of decoder.push(chunk)) {
          if ((header.t === 'audio') !== (payload !== undefined)) throw new Error('Unexpected read aloud frame payload');
          events.message(header, payload && bytesToFloats(payload));
        }
      } catch (err) {
        broken(new Error(`Invalid helper frame: ${(err as Error).message}`));
      }
    });

    const log = this.options.log;
    let line = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => {
      const lines = chunk.split('\n');
      for (const [index, fragment] of lines.entries()) {
        line += fragment.slice(0, 500 - line.length);
        if (index === lines.length - 1) break;
        log?.(this.redact(line.replace(/\r$/, '')));
        line = '';
      }
    });
    child.stderr.on('end', () => {
      if (line) log?.(this.redact(line.replace(/\r$/, '')));
    });

    this.pid = child.pid;
    return {
      send: (header: Frame['header'], payload?: Uint8Array) => { child.stdin.write(encodeFrame({ header, payload })); },
      kill: () => { child.kill('SIGKILL'); },
    };
  }
}

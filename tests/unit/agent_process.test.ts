// @vitest-environment node
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentProcessEvent } from '@/platform/agentNative';
import type { Translator, TranslatorIo } from '../../electron/agent/providers/types';
import { AgentProcesses, type ProcessLimits, type ProcessSpec } from '../../electron/agent/processes';

const FAKE = path.resolve(__dirname, '../fixtures/agent/fake_claude.mjs');

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe('agent processes', () => {
  let tmp: string;
  let pids: number[];
  let managers: AgentProcesses[];
  let events: AgentProcessEvent[];
  const send = (ev: AgentProcessEvent) => events.push(ev);
  const manager = (limits: Partial<ProcessLimits> = {}) => {
    const spy = ((...args: Parameters<typeof spawn>) => {
      const child = spawn(...args);
      if (child.pid) pids.push(child.pid);
      return child;
    }) as typeof spawn;
    const m = new AgentProcesses(spy, limits);
    managers.push(m);
    return m;
  };
  const spec = (o: Partial<ProcessSpec> = {}) => async (): Promise<ProcessSpec> => ({ name: 'Claude Code', cli: FAKE, args: [], cwd: tmp, env: { ...process.env }, ...o });
  const node = (script: string) => spec({ cli: process.execPath, args: ['-e', script] });
  const messages = (id = 1) => events.flatMap((e) => (e.type === 'lines' && e.id === id ? e.lines : [])).map((l) => JSON.parse(l));
  const exits = () => events.filter((e) => e.type === 'exit');
  const until = (check: () => unknown) => vi.waitFor(() => expect(check()).toBeTruthy(), { timeout: 5000, interval: 10 });
  const user = (text: string) => JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text }] } });
  const allow = (request_id: string, input: unknown) => JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id, response: { behavior: 'allow', updatedInput: input } } });

  /** Allows the next tool the fake asks for. */
  const permit = async (m: AgentProcesses, after = 0) => {
    const asked = () => messages().filter((x) => x.request?.subtype === 'can_use_tool')[after];
    await until(asked);
    m.write(1, 1, allow(asked().request_id, asked().request.input));
  };

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-proc-'));
    pids = [];
    managers = [];
    events = [];
  });
  afterEach(async () => {
    for (const m of managers) {
      m.stopAll();
      await m.drain();
    }
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('keeps lines whole and in order across chunk boundaries', async () => {
    const m = manager();
    await m.start(1, 1, send, node(`
      const all = Array.from({ length: 3000 }, (_, i) => JSON.stringify({ i, t: 'é€'.repeat(i % 50) })).join('\\n') + '\\n{"last":true}';
      const bytes = Buffer.from(all);
      let at = 0;
      const next = () => { if (at >= bytes.length) return; process.stdout.write(bytes.subarray(at, (at += 997)), () => setImmediate(next)); };
      next();
    `));
    await until(() => exits().length);
    const got = messages();
    expect(got).toHaveLength(3001);
    expect(got.slice(0, -1).every((x, i) => x.i === i && x.t === 'é€'.repeat(i % 50))).toBe(true);
    expect(got.at(-1)).toEqual({ last: true });
    expect(events.at(-1)).toEqual({ type: 'exit', id: 1, code: 0, signal: null });
  });

  const TOO_LARGE = '\n[tessera] The agent sent a message too large to read, so it was stopped.\n';

  it('caps stderr and pauses past the high water mark', async () => {
    const m = manager({ highWaterBytes: 200, maxStderrBytes: 10 });
    await m.start(1, 1, send, node(`
      process.stderr.write('e'.repeat(1000));
      process.stdout.write('1\\n' + '2\\n'.repeat(100000) + '3\\n');
    `));
    await until(() => exits().length);
    const lines = events.flatMap((e) => (e.type === 'lines' ? e.lines : []));
    expect(lines).toHaveLength(100002);
    expect([lines[0], lines.at(-1)]).toEqual(['1', '3']);
    expect(events.flatMap((e) => (e.type === 'stderr' ? [e.text] : [])).join('').match(/e{11,}/)).toBeNull();
  });

  it('stops a CLI whose line is too long to read, which it could wait for an answer to', async () => {
    const m = manager({ maxLineBytes: 100 });
    await m.start(1, 1, send, node(`process.stdout.write('1\\n' + 'x'.repeat(500) + '\\n' + 'y'.repeat(500)); setInterval(() => {}, 1000);`));
    await until(() => exits().length);
    expect(messages()).toEqual([1]);
    expect(events.flatMap((e) => (e.type === 'stderr' ? [e.text] : [])).join('')).toBe(TOO_LARGE);
    expect(exits()).toEqual([{ type: 'exit', id: 1, code: null, signal: 'SIGTERM' }]);
  });

  it('lets a test decide when the fake CLI goes on', async () => {
    const m = manager();
    const file = path.join(tmp, 'go');
    await m.start(1, 1, send, spec());
    m.write(1, 1, user(`say: before\nwait-file: ${file}\nsay: after`));
    const said = () => messages().flatMap((x) => (x.type === 'assistant' ? [x.message.content[0].text] : []));
    await until(() => said().length);
    expect(said()).toEqual(['before']);
    fs.writeFileSync(file, '');
    await until(() => said().includes('after'));
  });

  it('talks to the fake CLI: handshake, streaming, a tool and resume', async () => {
    const m = manager();
    const log = path.join(tmp, 'log');
    await m.start(1, 1, send, spec({ args: ['--resume', '11111111-2222-3333-4444-555555555555'], env: { ...process.env, FAKE_CLAUDE_LOG: log, ENABLE_TOOL_SEARCH: 'false' } }));
    m.write(1, 1, JSON.stringify({ type: 'control_request', request_id: 'r1', request: { subtype: 'initialize' } }));
    const methods: string[] = [];
    for (let i = 0; i < 3; i++) {
      const asked = () => messages().filter((x) => x.request?.subtype === 'mcp_message')[i];
      await until(asked);
      methods.push(asked().request.message.method);
      m.write(1, 1, JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: asked().request_id, response: { mcp_response: {} } } }));
    }
    expect(methods).toEqual(['initialize', 'notifications/initialized', 'tools/list']);
    m.write(1, 1, user('say: hello\ntool: Write {"file_path":"a.md","content":"A"}'));
    await permit(m);
    await until(() => messages().some((x) => x.type === 'result'));
    const got = messages();
    expect(got.filter((x) => x.event?.type === 'content_block_delta').map((x) => x.event.delta.text).join('')).toBe('(resumed) hello');
    expect(got.at(-1)).toMatchObject({ subtype: 'success', session_id: '11111111-2222-3333-4444-555555555555' });
    expect(fs.readFileSync(path.join(tmp, 'a.md'), 'utf8')).toBe('A');
    expect(JSON.parse(fs.readFileSync(log, 'utf8'))).toMatchObject({ argv: ['--resume', '11111111-2222-3333-4444-555555555555'], env: { ENABLE_TOOL_SEARCH: 'false' } });
  });

  it('interrupts a turn', async () => {
    const m = manager();
    await m.start(1, 1, send, spec());
    m.write(1, 1, user('sleep: 60000\nsay: never'));
    await until(() => messages().some((x) => x.subtype === 'init'));
    m.write(1, 1, JSON.stringify({ type: 'control_request', request_id: 'i', request: { subtype: 'interrupt' } }));
    await until(() => messages().some((x) => x.type === 'result'));
    expect(messages().at(-1).subtype).toBe('error_during_execution');
  });

  it('kills a hanging CLI and its shell children, reporting exit once', async () => {
    const m = manager();
    await m.start(1, 1, send, spec());
    m.write(1, 1, user('tool: Bash {"command":"sleep 30 >/dev/null 2>&1 & echo $!"}\nhang'));
    await permit(m);
    const result = () => messages().find((x) => x.message?.content?.[0]?.type === 'tool_result');
    await until(result);
    const sleeper = Number(result().message.content[0].content);
    expect(alive(sleeper)).toBe(true);
    const started = Date.now();
    m.stop(1, 1);
    m.stop(1, 1);
    await until(() => exits().length);
    await m.drain();
    expect(Date.now() - started).toBeLessThan(2900);
    await until(() => !alive(-pids[0]) && !alive(sleeper));
    expect(exits()).toEqual([{ type: 'exit', id: 1, code: null, signal: 'SIGKILL' }]);
    expect(() => m.write(1, 1, user('after'))).not.toThrow();
  }, 10_000);

  it('ends shell children left behind by a CLI that exits on its own', async () => {
    const m = manager();
    await m.start(1, 1, send, spec());
    m.write(1, 1, user('tool: Bash {"command":"sleep 30 >/dev/null 2>&1 &"}\ncrash: 3'));
    await permit(m);
    await until(() => exits().length);
    expect(exits()).toEqual([{ type: 'exit', id: 1, code: 3, signal: null }]);
    expect(events.some((e) => e.type === 'stderr' && e.text.includes('fake crash 3'))).toBe(true);
    await until(() => !alive(-pids[0]));
    expect(() => m.write(1, 1, user('after'))).not.toThrow();
  });

  it('survives writes to a process that closed its input', async () => {
    const m = manager();
    await m.start(1, 1, send, node('require("fs").closeSync(0); setTimeout(() => {}, 300)'));
    for (let i = 0; i < 50; i++) m.write(1, 1, 'x'.repeat(100_000));
    await until(() => exits().length);
    expect(() => m.write(1, 1, 'late')).not.toThrow();
  });

  it('says so when a message is too large to send', async () => {
    const m = manager({ maxWriteBytes: 10 });
    await m.start(1, 3, send, spec());
    m.write(1, 3, 'x'.repeat(11));
    expect(events).toEqual([{ type: 'stderr', id: 3, text: 'A message to the agent was too large to send (over 8 MiB).' }]);
  });

  it('limits each window to six processes and keeps them apart', async () => {
    const m = manager();
    for (let id = 1; id <= 6; id++) await m.start(1, id, send, spec());
    await expect(m.start(1, 7, send, spec())).rejects.toThrow('A window can run at most 6 agents at once. Close one and try again.');
    await m.start(2, 7, send, spec());
    // Another window cannot write to or stop a process it does not own.
    m.write(2, 1, user('say: intruder'));
    m.stop(2, 1);
    m.write(1, 1, 'two\nlines');
    m.write(1, 1, user('say: mine'));
    await until(() => messages().some((x) => x.type === 'result'));
    expect(JSON.stringify(messages())).not.toContain('intruder');
    expect(exits()).toEqual([]);
    m.stop(1, 4);
    await m.start(1, 5, send, spec());
  });

  it('replaces a live id without an exit event for the old process', async () => {
    const m = manager();
    await m.start(1, 1, send, spec());
    await m.start(1, 1, send, spec());
    await until(() => !alive(pids[0]));
    m.write(1, 1, user('say: second'));
    await until(() => messages().some((x) => x.type === 'result'));
    expect(exits()).toEqual([]);
  });

  it('does not spawn when stopped while preparing', async () => {
    const m = manager();
    let ready!: () => void;
    const gate = new Promise<void>((resolve) => { ready = resolve; });
    const starting = m.start(1, 1, send, async () => {
      await gate;
      return spec()();
    });
    m.stop(1, 1);
    ready();
    await expect(starting).rejects.toThrow('stopped before it started');
    expect(pids).toEqual([]);
  });

  it('rejects with a readable message when it cannot spawn and frees the slot', async () => {
    const m = manager({ perOwner: 1 });
    await expect(m.start(1, 1, send, spec({ cli: path.join(tmp, 'missing') }))).rejects.toThrow('Could not start the Claude Code CLI');
    await m.start(1, 2, send, spec());
    expect(exits()).toEqual([]);
  });

  describe('with a translator', () => {
    /** Prints each line it reads in upper case. */
    const ECHO = `require('readline').createInterface({ input: process.stdin }).on('line', (l) => console.log(l.toUpperCase()));`;
    const calls: string[] = [];
    let io: TranslatorIo;
    beforeEach(() => void calls.splice(0));

    const translated = (patch: Partial<Translator> = {}, script = ECHO, more: Partial<ProcessSpec> = {}) =>
      spec({
        name: 'Other',
        cli: process.execPath,
        args: ['-e', script],
        cleanup: () => calls.push('cleanup'),
        translator: (given) => {
          io = given;
          return {
            start: () => void calls.push('start'),
            childLine: (l) => io.toRenderer(JSON.stringify({ child: l })),
            rendererLine: (l) => io.toChild(`to child ${l}`),
            dispose: () => void calls.push('dispose'),
            ...patch,
          };
        },
        ...more,
      });
    const stderr = () => events.flatMap((e) => (e.type === 'stderr' ? [e.text] : [])).join('');

    it('passes lines through it both ways, and ends it with the process', async () => {
      const m = manager();
      await m.start(1, 1, send, translated({ start: () => io.toChild('hello') }));
      m.write(1, 1, 'question');
      await until(() => messages().length === 2);
      expect(messages()).toEqual([{ child: 'HELLO' }, { child: 'TO CHILD QUESTION' }]);
      io.warn('careful');
      await until(() => stderr() === '\n[tessera] careful\n');
      m.stop(1, 1);
      expect(calls).toEqual(['dispose']);
      await until(() => exits().length);
      expect(calls).toEqual(['dispose', 'cleanup']);
      io.toRenderer('{"late":true}');
      io.toChild('late');
      io.warn('late');
      await new Promise((r) => setTimeout(r, 30));
      expect(events.at(-1)).toMatchObject({ type: 'exit' });
    });

    it('hands over the last lines of a process that exits on its own', async () => {
      const m = manager();
      await m.start(1, 1, send, translated({}, `process.stdout.write('a\\nb')`));
      await until(() => exits().length);
      expect(messages()).toEqual([{ child: 'a' }, { child: 'b' }]);
      expect(calls).toEqual(['start', 'dispose', 'cleanup']);
      expect(events.at(-1)).toMatchObject({ type: 'exit', code: 0 });
    });

    it('keeps the size limit of what is written', async () => {
      const m = manager({ maxWriteBytes: 40 });
      await m.start(1, 1, send, translated({ rendererLine: () => io.toChild('x'.repeat(41)) }));
      m.write(1, 1, 'x'.repeat(41));
      m.write(1, 1, 'short');
      expect(stderr().match(/too large to send/g)).toHaveLength(2);
    });

    it.each([
      ['from the CLI', `process.stdout.write('x'.repeat(500)); ${ECHO}`, () => {}],
      ['of its own', ECHO, () => io.toRenderer(JSON.stringify('y'.repeat(100)))],
    ])('stops the process when a line %s is too long to read', async (_, script, act) => {
      const m = manager({ maxLineBytes: 60 });
      await m.start(1, 1, send, translated({}, script));
      act();
      await until(() => exits().length);
      expect(stderr()).toBe(TOO_LARGE);
      expect(messages()).toEqual([]);
      expect(calls).toEqual(['start', 'dispose', 'cleanup']);
    });

    it.each<[string, Partial<Translator>]>([
      ['start', { start: () => { throw new Error('bad news'); } }],
      ['a rejected start', { start: async () => { throw new Error('bad news'); } }],
      ['childLine', { childLine: () => { throw new Error('bad news'); } }],
      ['rendererLine', { rendererLine: () => { throw new Error('bad news'); } }],
    ])('stops the process and says why when it throws in %s', async (_, patch) => {
      const m = manager();
      await m.start(1, 1, send, translated({ ...patch, dispose: () => { calls.push('dispose'); throw new Error('again'); } }, `console.log('up'); ${ECHO}`));
      m.write(1, 1, 'x');
      await until(() => exits().length);
      expect(stderr()).toBe('Tessera could not follow the Other CLI, so it was stopped: bad news\n');
      expect(calls.filter((c) => c !== 'start')).toEqual(['dispose', 'cleanup']);
    });

    it('does the same when it cannot be made', async () => {
      const m = manager();
      await m.start(1, 1, send, translated({}, ECHO, { translator: () => { throw new Error('no port'); } }));
      await until(() => exits().length);
      expect(stderr()).toContain('no port');
      expect(calls).toEqual(['cleanup']);
    });

    it('ends it when the process is replaced or the window goes away', async () => {
      const m = manager();
      await m.start(1, 1, send, translated());
      await m.start(1, 1, send, translated());
      expect(calls).toEqual(['start', 'dispose', 'start']);
      m.stopOwner(1);
      expect(calls.filter((c) => c === 'dispose')).toHaveLength(2);
      await m.drain();
      expect(calls.filter((c) => c === 'cleanup')).toHaveLength(2);
      expect(exits()).toEqual([]);
    });

    it('cleans up when the process never runs', async () => {
      const m = manager();
      await expect(m.start(1, 1, send, translated({}, '', { cli: path.join(tmp, 'missing') }))).rejects.toThrow('Could not start the Other CLI');
      expect(calls).toEqual(['cleanup']);
      let ready!: () => void;
      const gate = new Promise<void>((resolve) => { ready = resolve; });
      const starting = m.start(1, 2, send, async () => {
        await gate;
        return translated()();
      });
      m.stop(1, 2);
      ready();
      await expect(starting).rejects.toThrow('stopped before it started');
      expect(calls).toEqual(['cleanup', 'cleanup']);
    });
  });
});

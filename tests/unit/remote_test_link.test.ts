import { describe, expect, it } from 'vitest';
import type { SpawnedProcess } from '../../electron/remote/connection';
import { localShellTestLink } from '../../electron/remote/manager';

const exited = (c: SpawnedProcess) => new Promise<{ code: number | null; signal: string | null }>((r) => c.on('exit', (code, signal) => r({ code, signal })));
const stderrOf = (c: SpawnedProcess) => new Promise<string>((r) => {
  let s = '';
  c.stderr!.on('data', (d: Buffer) => (s += d.toString()));
  c.stderr!.on('end', () => r(s));
});

describe('the end-to-end test link', () => {
  it('kills running children when it goes down and refuses new ones like ssh until it comes up', async () => {
    const link = localShellTestLink();
    const running = link.spawn('ssh', ['--', 'tessera-test-host', 'sleep 30']);
    const gone = exited(running);
    link.setDown(true);
    expect((await gone).signal).toBe('SIGKILL');
    const refused = link.spawn('ssh', ['--', 'tessera-test-host', 'echo hi']);
    const [err, end] = await Promise.all([stderrOf(refused), exited(refused)]);
    expect(end.code).toBe(255);
    expect(err).toMatch(/Connection refused/);
    link.setDown(false);
    const ok = link.spawn('ssh', ['--', 'tessera-test-host', 'exit 7']);
    expect((await exited(ok)).code).toBe(7);
  });
});

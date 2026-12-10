import { budgetMs } from '../timingBudget';
import { writeFileSync } from 'node:fs';
import { boot, expect, test } from './panes_harness';
import { HAS_HOOKS, NO_HOOKS } from './encryption_hooks';

// Encryption performance in Chromium: throughput, unlock time, a 1,000-note folder lock with
// progress and cancel, and typing latency in an encrypted note against a plain one. Prints the
// numbers and writes them to ENCRYPTION_PERF_OUT when set. Budgets are loose; the numbers matter.

declare global {
  interface Window {
    __tesseraEncryption?: any;
  }
}

test.skip(!HAS_HOOKS, NO_HOOKS);

test('encryption performance', async ({ app: page, isMobile }) => {
  test.skip(isMobile, 'desktop numbers');
  test.setTimeout(300_000);
  await boot(page);
  await page.waitForFunction(() => !!window.__tesseraEncryption, undefined, { timeout: 20_000 });

  const result = await page.evaluate(async () => {
    const app = window.__tessera!;
    const svc = window.__tesseraEncryption;
    const out: Record<string, unknown> = {};
    const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
    const p95 = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length * 0.95)];

    // Unlock at the default work factor (scrypt N = 2^18).
    await app.vault.create('Perf/seed.md', 'seed\n');
    let t = performance.now();
    const { lock } = await svc.createLock('folder', 'Perf', 'correct horse battery staple', { hint: '', names: 'visible' });
    out.createLockMs = Math.round(performance.now() - t);
    await svc.lock(lock.id);
    const unlocks: number[] = [];
    for (let i = 0; i < 3; i++) {
      t = performance.now();
      await svc.unlock(lock.id, 'correct horse battery staple');
      unlocks.push(performance.now() - t);
      if (i < 2) await svc.lock(lock.id);
    }
    out.unlockMs = unlocks.map(Math.round);

    // Throughput through the worker, and on this thread for saves.
    const header = { id: 'aaaaaaaaaaaaaaaaaaaaaaaaaa', seq: 1, path: 'x.md' };
    await new Promise((r) => setTimeout(r, 200));
    const to: string[] = await svc.crypto.recipients(lock.id);
    for (const mib of [1, 10]) {
      const data = new Uint8Array(mib * 1024 * 1024);
      for (let i = 0; i < data.length; i += 65536) crypto.getRandomValues(data.subarray(i, i + 65536));
      t = performance.now();
      const ct = await svc.crypto.encrypt(lock.id, header, data);
      const enc = performance.now() - t;
      t = performance.now();
      await svc.crypto.decrypt(lock.id, ct);
      const decr = performance.now() - t;
      t = performance.now();
      await svc.local({ v: 1, lock: lock.lockFile.lock, ...header }, data, to);
      const local = performance.now() - t;
      out[`worker${mib}MiB`] = { encryptMs: Math.round(enc), decryptMs: Math.round(decr), encryptMBps: Math.round(mib / (enc / 1000)), decryptMBps: Math.round(mib / (decr / 1000)) };
      out[`mainThread${mib}MiB`] = { encryptMs: Math.round(local) };
    }
    const small = new TextEncoder().encode('# Note\n\n' + 'A line of a typical note.\n'.repeat(80));
    const saves: number[] = [];
    for (let i = 0; i < 20; i++) {
      t = performance.now();
      await svc.local({ v: 1, lock: lock.lockFile.lock, ...header }, small, to);
      saves.push(performance.now() - t);
    }
    out.saveEncrypt2KiBMs = { median: +median(saves).toFixed(1), p95: +p95(saves).toFixed(1) };

    // 1,000 notes: lock a folder with progress, measure main-thread long tasks, cancel and resume.
    const N = 1000;
    for (let i = 0; i < N; i++) await app.vault.create(`Big/Note ${String(i).padStart(4, '0')}.md`, `# Note ${i}\n\n${'Some text for the note body. '.repeat(40)}\n`);
    const big = (await svc.createLock('folder', 'Big', 'pw', { hint: '', names: 'visible', logN: 12 })).lock;
    const longTasks: number[] = [];
    const obs = new PerformanceObserver((list) => list.getEntries().forEach((e) => longTasks.push(e.duration)));
    obs.observe({ type: 'longtask', buffered: false });
    const abort = new AbortController();
    let progressEvents = 0;
    t = performance.now();
    const first = await svc.encryptAll(big, {
      signal: abort.signal,
      onProgress: (p: { done: number }) => {
        progressEvents++;
        if (p.done === 200) abort.abort();
      },
    });
    const cancelMs = performance.now() - t;
    const skipped = first.filter((r: { state: string }) => r.state === 'skipped').length;
    t = performance.now();
    const second = await svc.encryptAll(big, { onProgress: () => progressEvents++ });
    const restMs = performance.now() - t;
    obs.disconnect();
    out.lockFolder1000 = {
      firstRunStoppedAfter: first.length - skipped,
      skippedOnCancel: skipped,
      stopMs: Math.round(cancelMs),
      resumeEncrypted: second.filter((r: { state: string }) => r.state === 'encrypted').length,
      resumeMs: Math.round(restMs),
      totalMsPerNote: +((cancelMs + restMs) / N).toFixed(2),
      progressEvents,
      longTasks: longTasks.length,
      longestTaskMs: Math.round(Math.max(0, ...longTasks)),
    };
    const plainLeft = [...app.vault.all()].filter((e) => !e.isFolder && e.path.startsWith('Big/') && !e.path.endsWith('.age')).length;
    out.plainLeftAfterResume = plainLeft;
    t = performance.now();
    await svc.lock(big.id);
    out.lockMs = Math.round(performance.now() - t);
    return out;
  });

  // Typing latency: keystroke to next frame, encrypted note against a plain one.
  const typing = async (path: string) => {
    await page.evaluate((p) => window.__tessera!.workspace.openFile(p), path);
    await page.waitForSelector('.cm-content');
    await page.waitForTimeout(500);
    return page.evaluate(async () => {
      const ed = window.__tessera!.workspace.activeEditor()!;
      const view = ed.cm;
      const times: number[] = [];
      for (let i = 0; i < 300; i++) {
        const t = performance.now();
        view.dispatch({ changes: { from: view.state.doc.length, insert: i % 40 === 39 ? '\n' : 'x' }, userEvent: 'input.type' });
        await new Promise((r) => requestAnimationFrame(() => r(null)));
        times.push(performance.now() - t);
        // A pause now and then lets the autosave (and its encryption) run during typing.
        if (i % 100 === 99) await new Promise((r) => setTimeout(r, 1200));
      }
      const s = [...times].sort((a, b) => a - b);
      return { median: +s[150].toFixed(1), p95: +s[285].toFixed(1), max: +s[299].toFixed(1) };
    });
  };
  const body = '# Typing\n\n' + 'A paragraph of ordinary text in the note. '.repeat(200) + '\n';
  await page.evaluate(async ([b, pw]) => {
    const app = window.__tessera!;
    const svc = window.__tesseraEncryption;
    await app.vault.create('Typing plain.md', b);
    await app.vault.create('Typing secret.md', b);
    const { lock } = await svc.createLock('note', 'Typing secret.md.age', pw, { hint: '', names: 'visible', logN: 12 });
    await svc.encryptFile(lock, 'Typing secret.md');
  }, [body, 'pw']);
  const plain = await typing('Typing plain.md');
  const encrypted = await typing('Typing secret.md.age');
  const all = { ...result, typingPlainMs: plain, typingEncryptedMs: encrypted };
  console.log('ENCRYPTION PERF', JSON.stringify(all, null, 1));
  if (process.env.ENCRYPTION_PERF_OUT) writeFileSync(process.env.ENCRYPTION_PERF_OUT, JSON.stringify(all, null, 1));

  expect(result.plainLeftAfterResume).toBe(0);
  expect((result.lockFolder1000 as { skippedOnCancel: number }).skippedOnCancel).toBeGreaterThan(0);
  expect((result.lockFolder1000 as { longestTaskMs: number }).longestTaskMs).toBeLessThan(budgetMs(200));
  expect(encrypted.p95).toBeLessThan(plain.p95 + 16);
});

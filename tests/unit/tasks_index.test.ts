import { budgetMs } from '../timingBudget';
import { afterEach, describe, expect, it } from 'vitest';
import { MemoryFS } from '@/core/fs/memory';
import { createMetadataCache, metadataIdle } from '@/core/metadata';
import { parseMarkdown } from '@/core/metadata/parse';
import type { MetadataCache } from '@/core/metadata/types';
import { SettingsStore } from '@/core/settings';
import { Vault } from '@/core/vault';
import type { App } from '@/core/app';
import { formatDay, parseDay } from '@/features/panes/tasks/model/days';
import { parseQuery, runQuery } from '@/features/panes/tasks/model/query';
import { taskFromText, type Task } from '@/features/panes/tasks/model/task';
import { TaskIndex } from '@/features/panes/tasks/taskIndex';

const open: { dispose(): void }[] = [];
afterEach(() => {
  for (const m of open.splice(0)) m.dispose();
});

async function setup(files: Record<string, string>) {
  const fs = new MemoryFS('t', files);
  const vault = new Vault(fs);
  await vault.load();
  const metadata: MetadataCache = createMetadataCache(vault, new SettingsStore(fs));
  open.push(metadata);
  await metadata.start();
  const app = { vault, metadata } as unknown as App;
  const index = new TaskIndex(app);
  open.push(index);
  await index.ready;
  return { vault, metadata, index };
}

const D = (s: string) => parseDay(s)!;

describe('task parents in the metadata index', () => {
  it('records the enclosing list item line', () => {
    const c = parseMarkdown('- [ ] a\n  - [ ] b\n    - [x] c\n  - plain\n    - [ ] d\n- [ ] e\n');
    expect(c.tasks.map((t) => [t.text, t.parent])).toEqual([['a', undefined], ['b', 0], ['c', 1], ['d', 3], ['e', undefined]]);
  });
});

describe('task index', () => {
  it('reads tasks, subtasks and dependencies and follows edits, renames and deletes', async () => {
    const { vault, metadata, index } = await setup({
      'p.md': '- [ ] Parent 🆔 p1\n  - [x] Child one\n  - [ ] Child two\n- [ ] Waits ⛔ p1\n- [ ] \n',
      'q.md': 'no tasks',
    });
    expect(index.all().map((t) => t.description).sort()).toEqual(['Child one', 'Child two', 'Parent', 'Waits']);
    const parent = index.tasksIn('p.md')[0];
    expect(index.children(parent)).toEqual({ total: 2, closed: 1 });
    const waits = index.all().find((t) => t.description === 'Waits')!;
    expect(index.blocked(waits)).toBe(true);
    await vault.process('p.md', (s) => s.replace('- [ ] Parent', '- [x] Parent'));
    await metadataIdle(metadata);
    expect(index.blocked(index.all().find((t) => t.description === 'Waits')!)).toBe(false);
    await vault.rename('p.md', 'r.md');
    await metadataIdle(metadata);
    expect(index.tasksIn('p.md')).toEqual([]);
    expect(index.tasksIn('r.md')).toHaveLength(4);
    await vault.delete('r.md');
    await metadataIdle(metadata);
    expect(index.all()).toEqual([]);
  });

  it('applies optimistic patches until the note is reindexed', async () => {
    const { index } = await setup({ 'a.md': '- [ ] one\n' });
    index.patch('a.md', [{ line: 0, status: 'x', text: 'one' }]);
    expect(index.tasksIn('a.md')[0].type).toBe('done');
  });
});

describe('queries', () => {
  const today = D('2026-12-09');
  const t = (text: string, status = ' ', path = 'Work/a.md', line = 0): Task => taskFromText(path, line, status, text);
  const tasks = [
    t('Ship report 📅 2026-12-08 ⏫ #work', ' ', 'Work/a.md', 1),
    t('Call Mia 📅 2026-12-09 #home', ' ', 'Home/b.md', 2),
    t('Plan trip ⏳ 2026-12-12 🔁 every year', ' ', 'Home/b.md', 3),
    t('Read book', ' ', 'Home/c.md', 4),
    t('Old thing 📅 2026-11-01 ✅ 2026-11-02', 'x', 'Work/a.md', 5),
    t('Draft 📅 2026-12-20 ⛔ x1 🔼', '/', 'Work/d.md', 6),
    t('Blocker 🆔 x1', ' ', 'Work/d.md', 7),
  ];
  const ctx = { today, blocked: (x: Task) => !!x.dependsOn?.includes('x1') };
  const run = (src: string) => runQuery(parseQuery(src, today), tasks, ctx);
  const names = (src: string) => run(src).groups.flatMap((g) => g.tasks.map((x) => x.description.replace(/ #\w+/g, '')));

  it('filters by dates, relative phrases and ranges', () => {
    expect(names('due before today')).toEqual(['Ship report']);
    expect(names('due today')).toEqual(['Call Mia']);
    expect(names('due this week')).toEqual(['Ship report', 'Call Mia']);
    expect(names('due on or before tomorrow')).toEqual(['Ship report', 'Call Mia']);
    expect(names('scheduled after today')).toEqual(['Plan trip']);
    expect(names('no due date')).toEqual(['Plan trip', 'Read book', 'Blocker']);
    expect(names('overdue')).toEqual(['Ship report']);
    expect(names('due in next 14 days')).toEqual(['Call Mia', 'Draft']);
  });
  it('hides done tasks unless asked and reads status, path, tags, priority, text', () => {
    expect(names('done')).toEqual(['Old thing']);
    expect(names('status is in progress')).toEqual(['Draft']);
    expect(names('path includes home\nnot done')).toEqual(['Call Mia', 'Plan trip', 'Read book']);
    expect(names('folder is Work')).toEqual(['Ship report', 'Draft', 'Blocker']);
    expect(names('tag includes #home OR tag includes #work')).toEqual(['Ship report', 'Call Mia']);
    expect(names('priority is above none')).toEqual(['Ship report', 'Draft']);
    expect(names('text includes BOOK')).toEqual(['Read book']);
    expect(names('is recurring')).toEqual(['Plan trip']);
    expect(names('is blocked')).toEqual(['Draft']);
  });
  it('groups, sorts and limits', () => {
    const r = run('group by due');
    expect(r.groups.map((g) => g.title)).toEqual(['Overdue', 'Today', 'Saturday, Dec 12', 'Later', 'No date']);
    expect(run('group by priority').groups[0].title).toBe('High priority');
    expect(names('sort by priority\nlimit 2')).toEqual(['Ship report', 'Draft']);
    expect(names('sort by text reverse\nlimit 1')).toEqual(['Ship report']);
    expect(run('group by folder').groups.map((g) => g.title)).toEqual(['Home', 'Work']);
  });
  it('reports lines it does not understand and ignores display options', () => {
    const q = parseQuery('not done\nhide edit button\nshort mode\nwibble wobble\ndue soonish', today);
    expect(q.errors.map((e) => e.line)).toEqual([4, 5]);
  });
});

describe('performance on 10,000 notes with 50,000 tasks', () => {
  it('indexes and queries within budget', async () => {
    const files: Record<string, string> = {};
    const base = D('2026-12-01');
    for (let n = 0; n < 10_000; n++) {
      const lines = [`# Note ${n}`, '', 'Some text with a [[link]] and #tag.', ''];
      for (let k = 0; k < 5; k++) {
        const i = n * 5 + k;
        const due = i % 3 === 0 ? ` 📅 ${formatDay(base + (i % 60))}` : '';
        const rec = i % 17 === 0 ? ' 🔁 every week' : '';
        const pri = i % 7 === 0 ? ' ⏫' : '';
        lines.push(`${k === 4 ? '  ' : ''}- [${i % 4 === 0 ? 'x' : ' '}] Task ${i} for #project/${i % 30}${pri}${rec}${due}`);
      }
      files[`Folder ${n % 50}/Note ${n}.md`] = lines.join('\n') + '\n';
    }
    const t0 = performance.now();
    const { index } = await setup(files);
    const total = performance.now() - t0;
    expect(index.all()).toHaveLength(50_000);
    const qStart = performance.now();
    const q = parseQuery('not done\ndue before 2026-12-20\ntag includes #project/3\ngroup by due\nsort by priority', base + 8);
    const r = runQuery(q, index.all(), { today: base + 8, blocked: index.blocked });
    const queryMs = performance.now() - qStart;
    const vStart = performance.now();
    const today = runQuery(parseQuery('not done\ndue on or before today', base + 8), index.all(), { today: base + 8, blocked: index.blocked });
    const viewMs = performance.now() - vStart;
    console.log(`TASKS_PERF ${JSON.stringify({ notes: 10_000, tasks: 50_000, metadataPlusTaskIndexMs: Math.round(total), taskIndexBuildMs: Math.round(index.buildMs), queryMs: +queryMs.toFixed(1), todayViewMs: +viewMs.toFixed(1), matched: r.total, today: today.total })}`);
    expect(index.buildMs).toBeLessThan(budgetMs(3000));
    expect(queryMs).toBeLessThan(budgetMs(100));
  }, 120_000);
});

describe('quoted subtasks', () => {
  it('records the parent of a nested task inside a callout', async () => {
    const { parseMarkdown } = await import('@/core/metadata/parse');
    const out = parseMarkdown('> [!todo] Plan\n> - [ ] Parent\n>   - [ ] Child\n> - [ ] Sibling\n');
    const tasks = out.tasks.map((t) => [t.text, t.parent]);
    expect(tasks).toEqual([['Parent', undefined], ['Child', 1], ['Sibling', undefined]]);
  });
});

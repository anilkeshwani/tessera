// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { createGitFlows } from '@/features/git/flows';
import { fakeApp, fakeGit, fakeStore, nextPicker } from './git_history_testkit';
import type { GitBranch, GitTag } from '@/platform/gitNative';

const branch = (name: string, over: Partial<GitBranch> = {}): GitBranch => ({ name, remote: false, current: false, hash: 'a'.repeat(40), upstream: null, ahead: 0, behind: 0, subject: 'Subject', date: 0, ...over });
const tag = (name: string): GitTag => ({ name, hash: 'b'.repeat(40), annotated: false, subject: 'Release', date: 0 });

function setup(answers: Parameters<typeof fakeApp>[0] = {}) {
  const fake = fakeGit({
    branches: [branch('main', { current: true }), branch('feature/login'), branch('origin/main', { remote: true }), branch('origin/HEAD', { remote: true }), branch('origin/dev', { remote: true })],
    tags: [tag('v1.0')],
  });
  const h = fakeApp(answers);
  const store = fakeStore(fake);
  const flows = createGitFlows(h.app, store, { openDiff: () => {}, openHistory: () => {} });
  return { fake, h, flows };
}

describe('checkout quick pick', () => {
  it('lists the create entries first, then local and remote branches and tags', async () => {
    const { h, flows } = setup();
    void flows.checkoutPicker();
    const { rows } = await nextPicker(h);
    expect(rows.map((r) => r.title)).toEqual([
      'Create new branch...',
      'Create new branch from...',
      'Checkout detached...',
      'main',
      'feature/login',
      'origin/main',
      'origin/dev',
      'v1.0',
    ]);
  });

  it('checks out the chosen ref through the store', async () => {
    const { fake, h, flows } = setup();
    const done = flows.checkoutPicker();
    const { choose } = await nextPicker(h);
    choose('feature/login');
    await done;
    expect(fake.calls.find((c) => c.method === 'checkout')?.args).toEqual(['feature/login']);
  });

  it('filters by the typed query', async () => {
    const { h, flows } = setup();
    void flows.checkoutPicker();
    const { picker } = await nextPicker(h);
    const rows = (await picker.items('login')) as { title: string }[];
    expect(rows.filter((r) => !r.title.endsWith('...')).map((r) => r.title)).toEqual(['feature/login']);
  });

  it('says so instead of checking out the current branch again', async () => {
    const { fake, h, flows } = setup();
    const done = flows.checkoutPicker();
    const { choose } = await nextPicker(h);
    choose('main');
    await done;
    expect(fake.calls.some((c) => c.method === 'checkout')).toBe(false);
    expect(h.notices).toContain('Already on main');
  });

  it('creates a branch after validating the name', async () => {
    const { fake, h, flows } = setup({ prompt: ['bad name', 'topic/new'] });
    const done = flows.checkoutPicker();
    const { choose } = await nextPicker(h);
    choose('Create new branch...');
    await done;
    for (let i = 0; i < 20 && !fake.calls.some((c) => c.method === 'createBranch'); i++) await new Promise((r) => setTimeout(r, 0));
    expect(h.notices).toContain('Names cannot contain spaces');
    expect(fake.calls.find((c) => c.method === 'createBranch')?.args).toEqual(['topic/new', { from: undefined, checkout: true }]);
  });

  it('asks for confirmation before deleting a branch and offers force when unmerged', async () => {
    const { fake, h, flows } = setup({ confirm: [true, true] });
    const notMerged = Object.assign(new Error(JSON.stringify({ code: 'FAILED', message: 'Could not delete the branch', detail: "error: the branch 'feature/login' is not fully merged" })));
    let attempts = 0;
    const orig = fake.git.deleteBranch;
    (fake.git as { deleteBranch: unknown }).deleteBranch = async (id: string, name: string, o?: { force?: boolean }) => {
      attempts++;
      if (!o?.force) throw notMerged;
      return orig(id, name, o);
    };
    const done = flows.deleteBranch();
    const { rows, choose } = await nextPicker(h);
    expect(rows.map((r) => r.title)).toEqual(['feature/login']);
    choose('feature/login');
    await done;
    for (let i = 0; i < 20 && attempts < 2; i++) await new Promise((r) => setTimeout(r, 0));
    expect(h.asked.map((a) => a.title)).toEqual(['Delete branch feature/login?', 'feature/login is not fully merged']);
    expect(attempts).toBe(2);
    expect(fake.calls.find((c) => c.method === 'deleteBranch')?.args).toEqual(['feature/login', { force: true }]);
  });
});

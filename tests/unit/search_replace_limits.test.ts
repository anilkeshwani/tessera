import { afterEach, describe, expect, it, vi } from 'vitest';
import { SearchCore, REGEX_FILE_BUDGET_MS, REGEX_LINE_LIMIT } from '@/core/search/core';
import { createSearchHost, type SearchReply } from '@/core/search/host';
import type { SearchSkipped } from '@/core/search/types';

afterEach(() => vi.restoreAllMocks());

function coreOf(files: Record<string, string>) {
  const core = new SearchCore();
  core.set(Object.entries(files).map(([path, text]) => ({ path, text, mtime: 1, ctime: 1 })));
  return core;
}

describe('regex search limits for replace candidates', () => {
  it('skips and reports long lines without hiding healthy notes', () => {
    const core = coreOf({ 'long.md': `otter ${'a'.repeat(REGEX_LINE_LIMIT)}`, 'healthy.md': 'an otter\n' });
    const skipped: SearchSkipped[] = [];
    expect(core.run('/otter/', { onSkipped: (files) => skipped.push(...files) }).map((r) => r.path)).toEqual(['healthy.md']);
    expect(skipped).toEqual([{ path: 'long.md', reason: 'line-length' }]);
    expect(core.run('otter')).toHaveLength(2);
  });

  it('checks time after each regex execution and skips the entire note even under negation', () => {
    const core = coreOf({ 'slow.md': Array(100).fill('sleepy otter').join('\n'), 'healthy.md': 'otter' });
    let clock = 1;
    vi.spyOn(performance, 'now').mockImplementation(() => clock);
    const exec = RegExp.prototype.exec;
    const calls: string[] = [];
    vi.spyOn(RegExp.prototype, 'exec').mockImplementation(function (this: RegExp, text) {
      if (this.source === 'seal' && text.includes('sleepy')) { clock += REGEX_FILE_BUDGET_MS / 3 + 1; calls.push(text); }
      return exec.call(this, text);
    });
    const skipped: SearchSkipped[] = [];
    expect(core.run('otter -/seal/', { onSkipped: (files) => skipped.push(...files) }).map((r) => r.path)).toEqual(['healthy.md']);
    expect(skipped).toEqual([{ path: 'slow.md', reason: 'budget' }]);
    expect(calls).toHaveLength(3);
    expect(calls.every((line) => !line.includes('\n'))).toBe(true);
  });

  it.each(['file:', 'path:', 'tag:', '[description:'])('bounds regex input in %s queries', (scope) => {
    const long = `otter${'a'.repeat(REGEX_LINE_LIMIT)}`;
    const path = scope === 'file:' || scope === 'path:' ? `${long}.md` : 'long.md';
    const text = scope === 'tag:' ? `#${long}` : `---\ndescription: ${long}\n---\n`;
    const core = coreOf({ [path]: text });
    const skipped: SearchSkipped[] = [];
    expect(core.run(`${scope}/otter/${scope[0] === '[' ? ']' : ''}`, { onSkipped: (files) => skipped.push(...files) })).toEqual([]);
    expect(skipped).toEqual([{ path, reason: 'line-length' }]);
  });

  it('keeps ordinary regex ranges and offsets in original text with LF and CRLF', () => {
    for (const eol of ['\n', '\r\n']) {
      const text = `éß${eol}Otter and otter${eol}sea otter`;
      const core = coreOf({ 'survey.md': text });
      const result = core.run('/otter/', { sort: 'name-asc' })[0];
      expect(result.matches.map((m) => ({ line: m.line, offset: m.offset, ranges: m.ranges }))).toEqual([
        { line: 1, offset: text.indexOf('Otter'), ranges: [[0, 5], [10, 15]] },
        { line: 2, offset: text.lastIndexOf('otter'), ranges: [[4, 9]] },
      ]);
      expect(core.run('/^Otter/', { matchCase: true })[0].matches[0].offset).toBe(text.indexOf('Otter'));
      expect(core.run('/otter$/')).toHaveLength(1);
    }
  });

  it('does not match regexes across lines', () => {
    expect(coreOf({ 'survey.md': 'otter\nriver' }).run('/otter\\s+river/')).toEqual([]);
  });

  it('reports skipped paths through the worker host reply', async () => {
    const replies: SearchReply[] = [];
    const core = coreOf({ 'long.md': 'otter'.repeat(REGEX_LINE_LIMIT), 'healthy.md': 'otter' });
    const handle = createSearchHost((r) => replies.push(r), core, () => null);
    handle({ type: 'query', id: 9, query: '/otter/', options: {} });
    await vi.waitFor(() => expect(replies.at(-1)?.done).toBe(true));
    expect(replies.at(-1)?.skipped).toEqual([{ path: 'long.md', reason: 'line-length' }]);
    expect(replies.flatMap((r) => r.results).map((r) => r.path)).toEqual(['healthy.md']);
  });
});

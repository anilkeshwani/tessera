import { describe, expect, it } from 'vitest';
import { markdownSupport } from '@/editor/cm/language';

function taskMarkers(doc: string): string[] {
  const out: string[] = [];
  markdownSupport().language.parser.parse(doc).iterate({ enter: (n) => { if (n.name === 'TaskMarker') out.push(doc.slice(n.from, n.to)); } });
  return out;
}

describe('task statuses in the editor syntax tree', () => {
  it('parses any single status character as a task', () => {
    expect(taskMarkers('- [ ] a\n- [x] b\n- [?] c\n- [-] d\n- [>] e\n- [!] f\n- [/] g\n  - [X] h\n1. [~] i\n')).toEqual(['[ ]', '[x]', '[?]', '[-]', '[>]', '[!]', '[/]', '[X]', '[~]']);
  });

  it('leaves links, empty brackets and non-list lines alone', () => {
    expect(taskMarkers('- [a](https://example.com) link\n- [] empty\n- [ab] two\n[x] paragraph\n- [x]tight\n')).toEqual([]);
  });
});

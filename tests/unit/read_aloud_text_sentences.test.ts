import { expect, it } from 'vitest';
import { splitSentences } from '@/features/readAloud/text/sentences';

function check(text: string, expected: string[]): void {
  const ranges = splitSentences(text);
  expect(ranges.map(({ from, to }) => text.slice(from, to))).toEqual(expected);
  let end = 0;
  for (const { from, to } of ranges) {
    expect(from).toBeGreaterThanOrEqual(end);
    expect(text.slice(end, from)).toMatch(/^\s*$/);
    expect(text.slice(from, to)).toBe(text.slice(from, to).trim());
    end = to;
  }
  expect(text.slice(end)).toMatch(/^\s*$/);
}

it('splits on terminal punctuation with closers and eligible starts', () => {
  check('  First.  2 follows! (Third?)  [Fourth.] “Fifth.”  Sixth', ['First.', '2 follows!', '(Third?)', '[Fourth.] “Fifth.”', 'Sixth']);
  check('What?!  Next! lower case. Final.', ['What?!', 'Next! lower case.', 'Final.']);
  check('First.\nSecond\nLine', ['First.', 'Second\nLine']);
  check('  \n\t ', []);
});

it('keeps abbreviations, initials, decimals, versions and network addresses intact', () => {
  for (const abbreviation of [
    'Dr.', 'Mr.', 'Mrs.', 'Ms.', 'Prof.', 'Sr.', 'Jr.', 'St.', 'e.g.', 'i.e.', 'vs.', 'approx.', 'Inc.', 'Ltd.',
    'Corp.', 'Co.', 'No.', 'Fig.', 'Eq.', 'Jan.', 'Feb.', 'Mar.', 'Apr.', 'May.', 'Jun.', 'Jul.', 'Aug.', 'Sept.',
    'Oct.', 'Nov.', 'Dec.', 'U.S.', 'U.K.', 'a.m.', 'p.m.',
  ]) check(`${abbreviation} Nestor signed. Later she left.`, [`${abbreviation} Nestor signed.`, 'Later she left.']);
  check('J. R. R. Tolkien called Amara O. Okafor. Then he called J.', ['J. R. R. Tolkien called Amara O. Okafor.', 'Then he called J.']);
  check('Final initial J. 2 calls followed.', ['Final initial J.', '2 calls followed.']);
  check('3.5 works with v0.5.0 and 3.10.1. See https://example.com/?v=2 and a.b@example.com. Done.', [
    '3.5 works with v0.5.0 and 3.10.1.', 'See https://example.com/?v=2 and a.b@example.com.', 'Done.',
  ]);
  check('Parts, etc. still fit. More parts, etc. New topic.', ['Parts, etc. still fit.', 'More parts, etc.', 'New topic.']);
});

it('keeps internal quotation boundaries and distinguishes pauses from sentence endings', () => {
  check('She said "Stop. Now." and left.', ['She said "Stop. Now." and left.']);
  check('"Stop," she said. "Now."', ['"Stop," she said.', '"Now."']);
  check('She said, “Stop. ‘Right now!’ Please.” Then she left.', ['She said, “Stop. ‘Right now!’ Please.”', 'Then she left.']);
  check("Alder's crew said 'It's done.' Next.", ["Alder's crew said 'It's done.'", 'Next.']);
  check('Wait... quietly. Wait\u2026 quietly. Wait... Now. Wait\u2026 Now.', ['Wait... quietly.', 'Wait\u2026 quietly.', 'Wait...', 'Now.', 'Wait\u2026', 'Now.']);
});

it('prefers the last eligible punctuation within 400 characters', () => {
  for (const punctuation of [';', ':', ',']) {
    const start = `${'word '.repeat(23).trim()}, ${'word '.repeat(47).trim()}${punctuation}`;
    const rest = 'more '.repeat(15).trim();
    check(`${start} ${rest}`, [start, rest]);
  }
});

it('bounds sentences without a clause separator and preserves astral characters', () => {
  const text = 'word '.repeat(240);
  check(text, Array.from({ length: 3 }, () => 'word '.repeat(80).trim()));
  const longWord = 'a'.repeat(399) + '𐐀' + 'b'.repeat(3);
  check(longWord, ['a'.repeat(399), '𐐀bbb']);
  check(`  ${'a'.repeat(397)}    ${'b'.repeat(50)}`, ['a'.repeat(397), 'b'.repeat(50)]);
});

it('ends a sentence after a.m. or p.m. when a sentence starter follows', () => {
  check('He arrived at 5 p.m. He left at six.', ['He arrived at 5 p.m.', 'He left at six.']);
  check('Call at 10 a.m. The line opens then.', ['Call at 10 a.m.', 'The line opens then.']);
  check('We meet at 5 p.m. Monday at the harbor.', ['We meet at 5 p.m. Monday at the harbor.']);
});

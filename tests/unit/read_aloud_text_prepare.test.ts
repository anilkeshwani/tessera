import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { prepareNote, sectionRange, unitAt, unitsInRange } from '@/features/readAloud/text/prepare';
import type { PrepOptions } from '@/features/readAloud/text/types';

function checkFixture(file: string, options: Partial<PrepOptions>, speech: string[], slices: string[]) {
  const source = readFileSync(new URL(`../fixtures/readAloud/${file}.md`, import.meta.url), 'utf8');
  const units = prepareNote(source, options);
  expect(units.map((unit) => unit.speech)).toEqual(speech);
  expect(units.map(({ from, to }) => source.slice(from, to))).toEqual(slices);
  let end = 0;
  for (const [index, unit] of units.entries()) {
    expect(unit.index).toBe(index);
    expect(unit.from).toBeGreaterThanOrEqual(end);
    expect(unit.to).toBeGreaterThan(unit.from);
    end = unit.to;
  }
  return { source, units };
}

it('removes clipper debris from a news article and reads optional footnotes', () => {
  const { source } = checkFixture('clipped-news', { readFootnotes: true }, [
    'Northlight opens its test yard',
    'Northlight Robotics opened a test yard beside Alder Station on Tuesday.',
    'Engineers will use the yard to refine snow-clearing machines before the first public trials next spring.',
    'Share prices rose 3% on Tuesday.',
    'The project timeline is at northlight.example.',
    'Footnote 1: The yard closes at dusk.',
    'Public tours start in May.',
  ], [
    'Northlight opens its test yard',
    'Northlight Robotics opened a test yard beside Alder Station on Tuesday.',
    'Engineers will use the yard to refine snow-clearing machines before the first public trials next spring.',
    'Share prices rose 3% on Tuesday.',
    'The project timeline is at https://www.northlight.example/projects/yard.',
    'The yard closes at dusk.',
    'Public tours start in May.',
  ]);
  expect(prepareNote(source, { clipperCleanup: false }).map((unit) => unit.speech)).toContain('Share this article!');
  expect(prepareNote(source).some((unit) => unit.kind === 'footnote')).toBe(false);
});

it('keeps the briefing structure and leaves numbers and abbreviations for the engine', () => {
  const { units } = checkFixture('company-briefing', { frontmatterTitle: true, headingCue: true, taskCues: true }, [
    'Northlight Robotics FY25 briefing',
    'Section: Q3 performance',
    'Northlight Robotics posted $4.2M in revenue.',
    'Sales grew 12% YoY.',
    'Division: Survey; Revenue: $1.5M; Note: On plan.',
    'Division: Mapping; Revenue: $1.2M; Note: Ahead.',
    'Division: Field kits; Revenue: $900k.',
    'Division: Service; Revenue: $600k; Note: New contracts.',
    'Note: Renewal window.',
    'The renewal window closes in December.',
    'Section: Follow-up',
    'Done: Circulate the FY25 forecast.',
    'To do: Review Q3 capacity.',
    'Share the summary.',
    'Confirm the survey site.',
  ], [
    'Northlight Robotics FY25 briefing',
    'Q3 performance',
    'Northlight Robotics posted $4.2M in revenue.',
    'Sales grew 12% YoY.',
    'Survey | $1.5M | On plan',
    'Mapping | $1.2M | **Ahead',
    'Field kits | $900k',
    'Service | $600k | New contracts',
    'Renewal window',
    'The renewal window closes in December.',
    'Follow-up',
    'Circulate the FY25 forecast.',
    'Review Q3 capacity.',
    'Share the summary.',
    'Confirm the survey site.',
  ]);
  expect(units.map((unit) => unit.kind)).toEqual([
    'title', 'heading', 'paragraph', 'paragraph', 'table-row', 'table-row', 'table-row', 'table-row',
    'callout-title', 'quote', 'heading', 'list-item', 'list-item', 'list-item', 'list-item',
  ]);
  expect(units.map((unit) => unit.pauseAfter)).toEqual([700, 600, 0, 350, 350, 350, 350, 350, 600, 350, 600, 250, 0, 250, 250]);
  expect(units[2].block).toBe(units[3].block);
  expect(units[1].block).not.toBe(units[2].block);
  expect(new Set(units.slice(4, 8).map((unit) => unit.block)).size).toBe(1);
  expect(units[12].block).toBe(units[13].block);
  expect(units[12].block).not.toBe(units[14].block);
});

it('follows list order, aliases, tags and code in meeting notes', () => {
  checkFixture('meeting-notes', {}, [
    'Coordination meeting',
    'The group met at 9:30 UTC on 2026-12-09.',
    'Work starts at 14:05.',
    'Third, Send the yard plans to Mara.',
    'Fourth, Review project alpha beta next with the crew.',
    'Bring the test log.',
    'Number 11, Check sensor.read() against equation.',
    'Code block, Python, 2 lines.',
  ], [
    'Coordination meeting',
    'The group met at 9:30 UTC on 2026-12-09.',
    'Work starts at 14:05.',
    'Send [[Projects/Alder Yard#Plans|the yard plans]] to Mara.',
    'Review #project/alpha-beta_next with the crew.',
    'Bring the test log.',
    'Check `sensor.read()` against $E=mc^2$.',
    '```python\nsample_count = 12\nprint(sample_count)\n```',
  ]);
});

it('keeps profile dialogue and makes embeds and images separate cues', () => {
  const { units } = checkFixture('person-profile', {}, [
    'Dr. Amara O. Okafor',
    'Dr. Amara O. Okafor joined Alder Systems Inc. in 2019.',
    'She said "Stop. Now." and left.',
    'She paused...',
    'Then she laughed… quietly.',
    'Embedded note: Station journal.',
    'Image: Revenue chart.',
    'She called the first trial a success.',
    'Then she left.',
  ], [
    'Dr. Amara O. Okafor',
    'Dr. Amara O. Okafor joined Alder Systems Inc. in 2019.',
    'She said "Stop. Now." and left.',
    'She paused...',
    'Then she laughed… quietly.',
    'Station journal',
    'Revenue chart',
    'She called the ==first trial== a success.',
    'Then she left.',
  ]);
  expect(units[5].kind).toBe('cue');
  expect(units[6].kind).toBe('cue');
  expect(units[7].display).toBe('👩‍🔬 She called the first trial a success.');
  expect(units[8].display).toBe('Then she left. ⭐️');
});

it('maps rendered spans when a sentence starts or ends inside formatting or a URL', () => {
  const source = '**First. Second** [word](secret). [[Folder/Name#Heading]] [[#Risks]].\n\n<https://www.northlight.example/path>';
  const units = prepareNote(source);
  expect(units.map(({ display, speech, from, to }) => [display, speech, source.slice(from, to)])).toEqual([
    ['First.', 'First.', 'First.'],
    ['Second word.', 'Second word.', 'Second** [word](secret).'],
    ['Name Risks.', 'Name Risks.', 'Name#Heading]] [[#Risks]].'],
    ['https://www.northlight.example/path', 'northlight.example', 'northlight.example'],
  ]);
});

it('splits the spoken text after collapsing whitespace and maps it back to the source', () => {
  const pause = ' '.repeat(410);
  const source = `**First${pause}line.**${pause}Second line.`;
  const units = prepareNote(source);
  expect(units.map((unit) => unit.speech)).toEqual(['First line.', 'Second line.']);
  expect(units.map((unit) => source.slice(unit.from, unit.to))).toEqual([`First${pause}line.`, 'Second line.']);
});

it('strips markup and comments, and keeps plain punctuation and decoded entities', () => {
  const source = [
    '<div>Alpha &amp; <b>Beta</b><!-- comment --><br />Gamma.</div>', '',
    '~~Old~~ *trial* with \\* and &euro;.  ', 'Second line[^ref]^[Aside]. ^block123', '',
    '%%', 'Hidden text.', '%%', '', '😀', '', '---', '', 'Text.',
  ].join('\n');
  const units = prepareNote(source);
  expect(units.map((unit) => unit.speech)).toEqual(['Alpha & Beta Gamma.', 'Old trial with * and €.', 'Second line.', 'Text.']);
  expect(units[2].pauseAfter).toBe(700);
  expect(source.slice(units[0].from, units[0].to)).toBe('Alpha &amp; <b>Beta</b><!-- comment --><br />Gamma.');
  expect(prepareNote('First  \nline.\n\nSecond\\\nline.').map((unit) => unit.speech)).toEqual(['First line.', 'Second line.']);
});

it('reads math source on request and separates inline embeds from surrounding prose', () => {
  const source = 'See $x+y$ now.\n\n$$\n\\frac{1}{2}\n$$\n\nBefore ![[chart.webp]] and ![[reports/Alder.pdf]] after.';
  const units = prepareNote(source);
  expect(units.map((unit) => unit.speech)).toEqual(['See equation now.', 'equation', 'Before', 'Image.', 'and', 'Embedded PDF: Alder.', 'after.']);
  expect(units[1].display).toBe('$$ \\frac{1}{2} $$');
  expect(source.slice(units[1].from, units[1].to)).toBe('\\frac{1}{2}');
  expect(source.slice(units[3].from, units[3].to)).toBe('![[chart.webp]]');
  expect(prepareNote(source, { readMath: true }).slice(0, 2).map((unit) => unit.speech)).toEqual(['See x+y now.', '\\frac{1}{2}']);
});

it('keeps embedded cues in headings and table rows that require a single unit', () => {
  const source = '# See ![[Alder plan]]\n\nAsset | Status\n--- | ---\n![[chart.png]] | Ready';
  expect(prepareNote(source).map((unit) => [unit.kind, unit.speech])).toEqual([
    ['heading', 'See Embedded note: Alder plan'],
    ['table-row', 'Asset: Image; Status: Ready.'],
  ]);
});

it('reads callouts with and without titles and keeps ordinary quotes as quotes', () => {
  const source = '> [!warning]-\n> Stay inside. Leave at dawn.\n>\n> Wait here.\n\n> An ordinary quote.';
  expect(prepareNote(source).map((unit) => [unit.kind, unit.speech, source.slice(unit.from, unit.to)])).toEqual([
    ['callout-title', 'Warning.', 'warning'],
    ['quote', 'Stay inside.', 'Stay inside.'],
    ['quote', 'Leave at dawn.', 'Leave at dawn.'],
    ['quote', 'Wait here.', 'Wait here.'],
    ['quote', 'An ordinary quote.', 'An ordinary quote.'],
  ]);
});

it('speaks the number written on each ordered item and keeps task cues optional', () => {
  const source = '1. [X] Packed.\n2. [ ] Review it.\n   - [-] Pending.\n10. Tenth item.\n15. Fifteenth item.';
  expect(prepareNote(source, { taskCues: true }).map((unit) => unit.speech)).toEqual([
    'First, Done: Packed.', 'Second, To do: Review it.', 'Pending.', 'Tenth, Tenth item.', 'Number 15, Fifteenth item.',
  ]);
  expect(prepareNote(source).map((unit) => unit.speech)).toEqual([
    'First, Packed.', 'Second, Review it.', 'Pending.', 'Tenth, Tenth item.', 'Number 15, Fifteenth item.',
  ]);
});

it('handles sparse tables, explicit skip and each auto size limit', () => {
  const small = '| Alpha |   | Gamma |\n| --- | --- | --- |\n| | middle | last |\n| first | | final |';
  expect(prepareNote(small).map((unit) => unit.speech)).toEqual(['middle; Gamma: last.', 'Alpha: first; Gamma: final.']);
  expect(prepareNote(small, { tables: 'skip' })).toMatchObject([{ from: 0, to: small.length, speech: 'Table skipped.', kind: 'cue' }]);
  const tall = 'A | B\n--- | ---\n' + 'One | Two\n'.repeat(9);
  expect(prepareNote(tall).map((unit) => unit.speech)).toEqual(['Table with 9 rows and 2 columns, skipped.']);
  expect(prepareNote(tall, { tables: 'rows' })).toHaveLength(9);
  const wide = 'A | B | C | D | E | F\n--- | --- | --- | --- | --- | ---\n1 | 2 | 3 | 4 | 5 | 6';
  expect(prepareNote(wide).map((unit) => unit.speech)).toEqual(['Table with 1 rows and 6 columns, skipped.']);
  expect(prepareNote(wide, { tables: 'rows' }).map((unit) => unit.speech)).toEqual(['A: 1; B: 2; C: 3; D: 4; E: 5; F: 6.']);
});

it('counts physical code lines and reads nonempty lines when requested', () => {
  const source = '```js title="Test"\nconst one = 1;\n\n  const two = 2;\n```\n\n    plain line\n\n```Fictional\ntext\n```\n\n```\n```';
  const skipped = prepareNote(source);
  expect(skipped.map((unit) => unit.speech)).toEqual([
    'Code block, JavaScript, 3 lines.', 'Code block, 1 line.', 'Code block, Fictional, 1 line.', 'Code block, 0 lines.',
  ]);
  const read = prepareNote(source, { readCode: true });
  expect(read.map((unit) => [unit.speech, unit.kind, source.slice(unit.from, unit.to)])).toEqual([
    ['const one = 1;', 'paragraph', 'const one = 1;'], ['const two = 2;', 'paragraph', 'const two = 2;'],
    ['plain line', 'paragraph', 'plain line'], ['text', 'paragraph', 'text'],
  ]);
  for (const [language, cue] of [['mermaid', 'Diagram.'], ['base', 'Database view.'], ['dataview', 'Query.'], ['query', 'Query.']]) {
    expect(prepareNote(`\`\`\`${language}\nFictional content.\n\`\`\``)[0].speech).toBe(cue);
  }
});

it('cleans only the specified standalone text, credits and navigation lists', () => {
  const debris = [
    'Share', 'Share this', 'Share this article', 'Tweet', 'Print', 'Email', 'Copy link', 'Advertisement', 'Subscribe',
    'Sign up', 'Read more', 'Related', 'Related articles', 'Listen to this article', 'Skip to content', 'Image credit: Juno',
    'Photo: Juno', 'Photograph: Juno', 'Credit: Juno', 'Getty Images', 'Source: Getty Images', 'Illustration: Juno',
    'An empty station via Reuters',
  ];
  for (const text of debris) expect(prepareNote(`${text.toUpperCase()}!`), text).toEqual([]);
  const links = ['Home', 'Around Alder', 'Weather', 'Contact'].map((label) => `- [${label}](https://alder.example/page)`).join('\n');
  const paragraph = 'A long article paragraph introduces the fictional Northlight Robotics testing yard to readers from nearby towns and describes plans for the opening day.';
  const body = `${paragraph}\n\n${links}\n\n${paragraph}\n\n${links}`;
  expect(prepareNote(body).map((unit) => unit.speech)).toEqual([paragraph, 'Home', 'Around Alder', 'Weather', 'Contact', paragraph]);
  const retained = `# Heading\n\n- Share prices rose on Tuesday.\n- [Home](#home) and updates\n- [News](#news)\n- [Related links](#related)\n\n${'An unusually long paragraph '.repeat(5)}via Reuters.`;
  expect(prepareNote(retained).map((unit) => unit.speech)).toEqual([
    'Heading', 'Share prices rose on Tuesday.', 'Home and updates', 'News', 'Related links', `${'An unusually long paragraph '.repeat(5)}via Reuters.`,
  ]);
  expect(prepareNote('- Share\n\n  Bring the report.').map((unit) => unit.speech)).toEqual(['Share', 'Bring the report.']);
});

it('uses only an optional YAML title and finds heading sections and intersecting units', () => {
  const block = '---\ntitle: >-\n  A fictional\n  title\n---\n\nStart.';
  expect(prepareNote(block, { frontmatterTitle: true })[0]).toMatchObject({ speech: 'Start.' });
  const source = '---\ntitle: "A fictional title"\nprivate: hidden\n---\n\nStart.\n\n# First\n\nFirst text.\n\nSecond\n------\n\nSecond text.\n\n## Third\n\nThird text.';
  expect(prepareNote(source, { frontmatterTitle: true })[0]).toMatchObject({ speech: 'A fictional title', kind: 'title', pauseAfter: 700 });
  const units = prepareNote(source);
  const first = source.indexOf('# First');
  const second = source.indexOf('Second\n');
  const third = source.indexOf('## Third');
  expect(sectionRange(source, first - 1)).toBeNull();
  expect(sectionRange(source, first)).toEqual({ from: first, to: source.length });
  expect(sectionRange(source, third - 1)).toEqual({ from: second, to: third });
  expect(sectionRange(source, third)).toEqual({ from: third, to: source.length });
  expect(sectionRange('No heading.', 4)).toBeNull();
  expect(unitAt(units, -1)).toBe(0);
  expect(unitAt(units, units[0].to)).toBe(1);
  expect(unitAt(units, source.length)).toBe(units.length - 1);
  expect(unitAt([], 42)).toBe(-1);
  expect(unitsInRange(units, units[0].to, units[2].from)).toEqual([units[1]]);
  expect(unitsInRange(units, units[1].from + 1, units[1].to - 1)).toEqual([units[1]]);
  expect(unitsInRange(units, units[1].from + 1, units[1].from + 1)).toEqual([]);
});

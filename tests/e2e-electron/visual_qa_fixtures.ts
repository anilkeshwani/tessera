import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { generateVault, tempDir } from './electron_harness';

function crc32(buf: Buffer): number {
  let c = ~0;
  for (const b of buf) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

/** A w x h RGB gradient PNG, so image embeds have real pixels to lay out. */
export function gradientPng(w: number, h: number): Buffer {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    const row = y * (w * 3 + 1);
    for (let x = 0; x < w; x++) {
      raw[row + 1 + x * 3] = Math.round((x / w) * 255);
      raw[row + 2 + x * 3] = Math.round((y / h) * 255);
      raw[row + 3 + x * 3] = 160;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

export const LONG_NOTE = `---
title: Long note for visual QA
aliases: [Long QA note, The long one]
tags: [qa, design/review, status/draft]
status: draft
rating: 4
due: 2026-12-24
done: false
related: "[[Embedded note]]"
links: ["[[Alpha]]", "[[Beta]]"]
---

# Long note for visual QA

An introduction paragraph with **bold**, *italic*, ~~strikethrough~~, ==highlight==, \`inline code\`, a [[Embedded note|wikilink with alias]], an [external link](https://example.com/page), a #inline-tag and a footnote reference[^1]. Inline math $a^2 + b^2 = c^2$ sits in a sentence, and a very long unbroken token follows to test wrapping: Supercalifragilisticexpialidocious_Supercalifragilisticexpialidocious_Supercalifragilisticexpialidocious.

## Lists

- Bullet one
  - Nested bullet with more text that should wrap onto a second line when the pane is narrow enough to force it
    - Third level
- Bullet two

1. Numbered one
2. Numbered two
   1. Nested number

- [ ] Open task
- [x] Done task
- [/] In progress task

### Table

| Name | Count | Notes |
| --- | ---: | :---: |
| Alpha | 12 | first |
| Beta | 1,204 | a longer cell that contains more words than the others |
| Gamma | 7 | last |

## Code

\`\`\`ts
export function add(a: number, b: number): number {
  return a + b; // a long comment line that runs past the edge of a narrow editor to test horizontal scrolling
}
\`\`\`

\`\`\`python
def greet(name):
    return f"hello {name}"
\`\`\`

## Math and diagrams

$$
\\int_0^1 x^2 dx = \\frac{1}{3}
$$

\`\`\`mermaid
graph TD
  A[Start] --> B{Choice}
  B -->|yes| C[Done]
  B -->|no| D[Retry]
\`\`\`

## Callouts

> [!note] A note callout
> Body text of the callout.

> [!warning] Warning with a title
> Careful here.
> - list inside

> [!tip]- Collapsed tip
> Hidden until expanded.

> [!quote]
> Plain quote callout without a title.

> A plain blockquote.

## Embeds

![[Embedded note]]

![[pic.png|300]]

![[Embedded note#Section A]]

## More content

${Array.from({ length: 14 }, (_, i) => `Paragraph ${i + 1}. Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor incididunt ut labore et dolore magna aliqua. See [[Alpha]] and [[Beta]].`).join('\n\n')}

## Final section

---

Last line.

[^1]: The footnote text, which is long enough to wrap when the editor is narrow.
`;

const LONG_NAMES = [
  'A very long note name that goes on and on and on until it must truncate in the file explorer row.md',
  'Another_extremely_long_name_without_any_spaces_at_all_to_test_unbreakable_truncation_behaviour_in_rows.md',
  'Naïve café résumé 日本語のノート.md',
];

export function makeQaVault(count = 300): string {
  const dir = tempDir('qa-vault');
  generateVault(dir, count);
  const put = (rel: string, body: string | Buffer) => {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), body);
  };
  mkdirSync(join(dir, '.tessera'), { recursive: true });
  writeFileSync(join(dir, '.tessera/settings.json'), JSON.stringify({ files: { trash: 'permanent', confirmDelete: false } }));
  put('Long note.md', LONG_NOTE);
  put('Embedded note.md', '# Embedded note\n\nBody of the embedded note, with a [[Long note]] backlink.\n\n## Section A\n\nSection A text.\n\n## Section B\n\nSection B text.\n');
  put('Alpha.md', '---\ntags: [qa]\nstatus: open\nrating: 3\ndue: 2026-12-01\n---\n# Alpha\n\nLinks to [[Beta]] and [[Long note]]. #qa\n');
  put('Beta.md', '---\ntags: [qa, beta]\nstatus: done\nrating: 5\ndue: 2026-12-10\n---\n# Beta\n\nBack to [[Alpha]]. #beta\n');
  put('Gamma.md', '---\ntags: [gamma]\nstatus: open\nrating: 2\ndue: 2026-12-20\n---\n# Gamma\n\nUnlinked gamma note. Mentions Alpha without a link.\n');
  put('pic.png', gradientPng(480, 240));
  put('attachments/cover-1.png', gradientPng(320, 200));
  for (const n of LONG_NAMES) put(`Long names/${n}`, `# ${n}\n\nSee [[Alpha]].\n`);
  for (let i = 1; i <= 60; i++) put(`Many files/Item ${String(i).padStart(2, '0')}.md`, `# Item ${i}\n\nSee [[Alpha]].\n`);
  put('Projects/Alpha/Design/Specs/Deep/Deeper/Deepest note.md', '# Deepest\n');
  put('Projects/Alpha/Design/Specs/Spec one.md', '# Spec one\n');
  put('Projects/Alpha/Plan.md', '# Plan\n');
  put('Projects/Beta/Plan.md', '# Plan B\n');
  put('Projects/Gamma with a rather long folder name that overflows/Notes.md', '# Notes\n');
  put(
    'Board.canvas',
    JSON.stringify({
      nodes: [
        { id: 'g1', type: 'group', x: -40, y: -40, width: 760, height: 420, label: 'A group' },
        { id: 'n1', type: 'text', x: 0, y: 0, width: 240, height: 120, text: '# Idea\n\nA text card with **markdown**.', color: '1' },
        { id: 'n2', type: 'file', x: 300, y: 0, width: 300, height: 240, file: 'Alpha.md' },
        { id: 'n3', type: 'file', x: 0, y: 200, width: 240, height: 160, file: 'pic.png' },
        { id: 'n4', type: 'link', x: 640, y: 0, width: 240, height: 120, url: 'https://example.com' },
      ],
      edges: [
        { id: 'e1', fromNode: 'n1', toNode: 'n2', fromSide: 'right', toSide: 'left', toEnd: 'arrow', label: 'leads to' },
        { id: 'e2', fromNode: 'n2', toNode: 'n4', fromSide: 'right', toSide: 'left', color: '3' },
      ],
    }, null, 2),
  );
  put(
    'Library.base',
    `filters:
  and:
    - file.hasTag("qa")
formulas:
  stars: 'rating * 2'
properties:
  status:
    displayName: Status
views:
  - type: table
    name: Table view
    order:
      - file.name
      - note.status
      - note.rating
      - note.due
      - formula.stars
  - type: cards
    name: Card view
    order:
      - file.name
      - note.status
      - note.rating
`,
  );
  return dir;
}

// Usage: node scripts/generate_remote_test_vault.mjs <outDir>
//
// Writes the "Northlight" test vault, a fictional coffee roasting business, with about 150 files that
// touch every feature a vault holds: nested folders with odd names, links of every kind, properties of
// every type, tasks, callouts, tables, math, a canvas, a database, attachments, daily notes, templates,
// a CRLF note, a note with a byte order mark and a 2,000-line note. The output is deterministic: no
// clock, no randomness, so two runs give byte-identical files. Copy the folder to a server to open it as
// a remote vault. Also imported by the end-to-end parity spec and its unit test (`buildVault`, `FACTS`).
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

const pad = (n, w = 2) => String(n).padStart(w, '0');

/** Wraps `fields` (already formatted as YAML lines) in a frontmatter block. */
const withFrontmatter = (lines, body) => `---\n${lines.join('\n')}\n---\n${body}`;

// Names stay in NFC so a file system that normalizes names does not change them.
const nfc = (s) => s.normalize('NFC');

const ORIGINS = [
  { key: 'ethiopia', country: 'Ethiopia', supplier: 'Kaffa Highlands Cooperative', short: 'Kaffa', process: 'washed', altitude: 1900 },
  { key: 'ethiopia', country: 'Ethiopia', supplier: 'Sidama Morning Washing Station', short: 'Sidama', process: 'natural', altitude: 2000 },
  { key: 'colombia', country: 'Colombia', supplier: 'Huila Verde Farm', short: 'Huila', process: 'washed', altitude: 1750 },
  { key: 'colombia', country: 'Colombia', supplier: 'Narino Alto Collective', short: 'Narino', process: 'honey', altitude: 2100 },
  { key: 'guatemala', country: 'Guatemala', supplier: 'Antigua Volcan Estate', short: 'Antigua', process: 'washed', altitude: 1600 },
  { key: 'brazil', country: 'Brazil', supplier: 'Cerrado Sol Fazenda', short: 'Cerrado', process: 'natural', altitude: 1100 },
  { key: 'rwanda', country: 'Rwanda', supplier: 'Kigali Hills Cooperative', short: 'Kigali', process: 'washed', altitude: 1800 },
  { key: 'kenya', country: 'Kenya', supplier: 'Nyeri Ridge Society', short: 'Nyeri', process: 'washed', altitude: 1750 },
  { key: 'costarica', country: 'Costa Rica', supplier: 'Tarrazu Pinos Mill', short: 'Tarrazu', process: 'honey', altitude: 1650 },
  { key: 'indonesia', country: 'Indonesia', supplier: 'Mandheling Lake Group', short: 'Mandheling', process: 'wet-hulled', altitude: 1400 },
  { key: 'thailand', country: 'Thailand', supplier: 'Chiang Dao Hill Farm', short: 'Chiang Dao', process: 'washed', altitude: 1300 },
  { key: 'panama', country: 'Panama', supplier: 'Boquete Cielo Estate', short: 'Boquete', process: 'washed', altitude: 1700 },
];

const LEVELS = ['Light', 'Medium', 'Dark'];

const PEOPLE = [
  ['Mara Okafor', 'Head roaster', 'Mara'],
  ['Jonas Lindqvist', 'Green coffee buyer', 'Jonas'],
  ['Priya Nair', 'Quality control', 'Priya'],
  ['Tomas Reyes', 'Barista trainer', 'Tomas'],
  ['Elin Haugen', 'Logistics', 'Elin'],
  ['Samir Haddad', 'Accounts', 'Samir'],
  ['Wei Chen', 'Wholesale sales', 'Wei'],
  ['Lucia Ferreira', 'Producer liaison', 'Lucia'],
  ['Noah Bennett', 'Packaging', 'Noah'],
  ['Ines Duarte', 'Events', 'Ines'],
];

// ---- Binary fixtures -------------------------------------------------------------------------

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'latin1');
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

/** A valid width x height 8-bit RGB PNG filled with a vertical two-color gradient. */
function png(width, height, top, bottom) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  const rows = [];
  for (let y = 0; y < height; y++) {
    const t = height > 1 ? y / (height - 1) : 0;
    const row = [0];
    for (let x = 0; x < width; x++) for (let i = 0; i < 3; i++) row.push(Math.round(top[i] + (bottom[i] - top[i]) * t));
    rows.push(Buffer.from(row));
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', header),
    pngChunk('IDAT', deflateSync(Buffer.concat(rows), { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

/** A one-page PDF with a correct cross-reference table. */
function pdf(text) {
  const stream = `BT /F1 20 Tf 30 100 Td (${text}) Tj ET`;
  const objects = [
    '<</Type/Catalog/Pages 2 0 R>>',
    '<</Type/Pages/Kids[3 0 R]/Count 1>>',
    '<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 200]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>',
    `<</Length ${stream.length}>>\nstream\n${stream}\nendstream`,
    '<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>',
  ];
  let out = '%PDF-1.4\n';
  const offsets = [];
  objects.forEach((body, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const o of offsets) out += `${String(o).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<</Size ${objects.length + 1}/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

const SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64">
  <rect width="64" height="64" rx="12" fill="#3b2a20"/>
  <circle cx="32" cy="32" r="16" fill="#e8c9a0"/>
  <path d="M32 18c-6 8-6 20 0 28" stroke="#3b2a20" stroke-width="3" fill="none"/>
</svg>
`;

// ---- Notes -----------------------------------------------------------------------------------

function buildNotes() {
  /** @type {Map<string, string | Buffer>} */
  const files = new Map();
  const add = (path, content) => {
    const key = nfc(path);
    if (files.has(key)) throw new Error(`duplicate path ${key}`);
    files.set(key, content);
  };

  add('.tessera/settings.json', `${JSON.stringify({
    dailyNotes: { format: 'YYYY-MM-DD', folder: 'Daily', template: 'Templates/Daily note.md' },
    templates: { folder: 'Templates' },
  }, null, 2)}\n`);

  add('Home.md', withFrontmatter(['tags: [northlight, hub]'], `# Northlight Coffee Roasters

Northlight roasts small batches of green coffee bought straight from cooperatives. Start here.

- [[Reference/Origin guide|Origin guide]] explains where each coffee comes from.
- [[Roasts/Roast plan Q1]] holds the plan for the quarter.
- [[Suppliers/Index|Suppliers]] lists everyone we buy from.
- [[Link zoo]] shows every kind of link the vault uses.
- The weekly roast board is a canvas: [[Boards/Roast week.canvas]].

#northlight #hub
`));

  add('Link zoo.md', `---
tags: [links]
---
# Link zoo

A plain link: [[Origin guide]].

An aliased link: [[Origin guide|the origin guide]].

A heading link: [[Origin guide#Ethiopia]].

A block link: [[Origin guide#^washed-note]].

A Markdown link: [Roast plan](Roasts/Roast%20plan%20Q1.md).

An embedded note:

![[Embedded snippet]]

An embedded image: ![[bean-closeup.png]]

A sized image: ![[roast-curve.png|120]]

An embedded PDF: ![[sourcing-guide.pdf]]

Two links that point nowhere yet: [[Cupping rubric]] and [[Winter blend ideas]].

A link with an apostrophe in the target: [[Mara's cupping notes]].

A link to a note with an ampersand: [[Q&A with growers]].
`);

  // Reference notes ---------------------------------------------------------------------------

  add('Reference/Origin guide.md', withFrontmatter(['tags: [reference, guide]', 'aliases: [Origins, Where coffee comes from]'], `# Origin guide

Where Northlight's coffees come from, with the notes we keep returning to.

## Ethiopia

Washed lots from Kaffa taste of jasmine and lemon. The washing station dries on raised beds for twelve days. ^washed-note

Natural lots from Sidama lean toward blueberry and wine. Our favorite cup this season is a Yirgacheffe lot cupped at 88 points.

### Washing stations

Water use and fermentation time shape the cup.

## Colombia

Huila lots are sweet and balanced, with caramel and red apple. Narino lots grow higher and taste brighter.

### Honey process

Mucilage is left on the bean during drying.

## Brazil

Cerrado lots are low in acidity with chocolate and nut notes.
`));

  add('Reference/Embedded snippet.md', `# Embedded snippet

This paragraph is embedded in other notes: roast within two minutes of first crack for filter coffees.
`);

  add('Reference/Unlinked mention.md', `# Cellar notes

We keep the Origin guide next to the grinder, but this note never links to it.
`);

  add('Reference/Property showcase.md', withFrontmatter([
    'headline: Every property type in one note',
    'categories: [coffee, roasting, sourcing]',
    'batch_count: 12',
    'reviewed: true',
    'review_date: 2026-03-02',
    'review_time: 2026-03-02T09:30:00',
    'tags: [reference, showcase]',
    'aliases: [Props, Showcase]',
  ], `# Property showcase

The properties block above holds a text value, a list, a number, a checkbox, a date, a date with a time, tags and aliases.
`));

  add('Reference/Syntax tour.md', `---
tags: [reference, syntax]
---
# Syntax tour

## Callouts

> [!note] Roast reminder
> Check the drum temperature before the first charge.

> [!warning]- Collapsed warning
> Chaff burns. Empty the chaff collector after every batch.

## Table

| Origin | Process | Altitude |
| --- | --- | --- |
| Kaffa | washed | 1900 |
| Cerrado | natural | 1100 |

## Code

\`\`\`js
const charge = 200;
console.log("charge temperature", charge);
\`\`\`

\`\`\`python
def development_ratio(first_crack, drop):
    return (drop - first_crack) / drop
\`\`\`

## Math

Inline math: $e^{i\\pi} + 1 = 0$.

$$
\\int_0^1 x^2 \\, dx = \\frac{1}{3}
$$

## Footnote

The roast curve is logged every ten seconds.[^1]

[^1]: A probe in the bean mass records the temperature.

## Diagram

\`\`\`mermaid
graph TD
  A[Green coffee] --> B[Roast]
  B --> C[Cool]
  C --> D[Pack]
\`\`\`

## Tasks

- [ ] Order jute bags
- [x] Calibrate the scale
- [/] Update the roast profile
- [-] Cancel the trade fair booth

## Embeds

![[Embedded snippet]]

![[roast-curve.png]]
`);

  // Roasts ------------------------------------------------------------------------------------

  add('Roasts/Roast plan Q1.md', withFrontmatter(['tags: [plan, roasting]', 'quarter: 2026-Q1'], `# Roast plan Q1

The plan for the first quarter. See [[Reference/Origin guide]] for background.

## Week 1

Roast the Kaffa and Huila lots. Mara leads; Priya cups every batch.

## Week 2

Roast the Cerrado and Kigali lots for the wholesale order.

## Week 3

Trial a lighter profile on the Sidama natural.
`));

  for (let i = 0; i < 24; i++) {
    const o = ORIGINS[i % ORIGINS.length];
    const level = LEVELS[i % 3];
    const name = `Batch ${pad(i + 1)} ${o.short}`;
    add(`Roasts/Batches/${name}.md`, withFrontmatter([
      `roast_level: ${level}`,
      `batch_kg: ${6 + (i % 5) * 2}`,
      `roast_date: 2026-03-${pad(i + 1)}`,
      `roasted: ${i < 18}`,
      `origin: ${o.country}`,
      `url: https://example.org/northlight/batches/${i + 1}`,
      `tags: [roast/${level.toLowerCase()}, origin/${o.key}]`,
    ], `# ${name}

${o.country} lot from [[Suppliers/${o.supplier}|${o.supplier}]], ${o.process} process, grown at ${o.altitude} meters.

Roast level: ${level}. Drop temperature ${196 + (i % 4) * 3} C, development ${14 + (i % 6)} percent.
`));
  }

  add('Roasts/Roast batches.base', `filters:
  and:
    - file.inFolder("Roasts/Batches")
    - file.ext == "md"
views:
  - type: table
    name: All batches
    order:
      - file.name
      - roast_level
      - batch_kg
      - roast_date
      - roasted
      - url
  - type: kanban
    name: By level
    groupBy:
      property: note.roast_level
      direction: ASC
    order:
      - file.name
      - batch_kg
      - roast_date
  - type: calendar
    name: Schedule
    order:
      - file.name
      - roast_level
    tessera:
      calendar:
        date: note.roast_date
        day: 2026-03-04
`);

  // Suppliers ---------------------------------------------------------------------------------

  add('Suppliers/Index.md', `# Suppliers

${ORIGINS.map((o) => `- [[${o.supplier}]] (${o.country})`).join('\n')}
`);
  for (const o of ORIGINS) {
    add(`Suppliers/${o.supplier}.md`, withFrontmatter([
      `country: ${o.country}`,
      `altitude_m: ${o.altitude}`,
      `process: ${o.process}`,
      'certified: true',
      `tags: [supplier, origin/${o.key}]`,
    ], `# ${o.supplier}

A ${o.process} process producer in ${o.country}, working at ${o.altitude} meters. Our buyer is [[People/Jonas Lindqvist|Jonas]].
${o.supplier === 'Kaffa Highlands Cooperative' || o.supplier === 'Sidama Morning Washing Station' ? '\nThe Yirgacheffe cluster nearby sells to the same exporters.\n' : ''}`));
  }

  // People ------------------------------------------------------------------------------------

  for (const [name, role, short] of PEOPLE) {
    add(`People/${name}.md`, withFrontmatter([`role: ${role}`, `aliases: [${short}]`, 'tags: [people]'], `# ${name}

${role} at Northlight. Find ${short} in the meeting notes under [[Meetings/2026/Q1/Supplier sync 2026-03-03]].
`));
  }

  // Meetings, three folders deep ------------------------------------------------------------------

  const meetings = [
    ['Q1', 'Supplier sync 2026-03-03', 'Jonas reported on the Kaffa contract. The Yirgacheffe sample arrives next week.'],
    ['Q1', 'Roast review 2026-03-05', 'Mara and Priya compared the Huila and Narino roasts.'],
    ['Q1', 'Wholesale call 2026-03-09', 'Wei confirmed an order of forty kilograms.'],
    ['Q1', 'Packaging planning 2026-03-12', 'Noah proposed compostable bags for the spring release.'],
    ['Q1', 'Cupping session 2026-03-16', 'The panel scored the Kigali lot at 86 points.'],
    ['Q1', 'Events planning 2026-03-20', 'Ines booked the spring tasting for the last Saturday of the month.'],
    ['Q2', 'Budget review 2026-04-02', 'Samir presented the cost of green coffee per kilogram.'],
    ['Q2', 'Training day 2026-04-09', 'Tomas ran a brewing workshop for the wholesale team.'],
  ];
  for (const [q, title, summary] of meetings) {
    add(`Meetings/2026/${q}/${title}.md`, withFrontmatter(['tags: [meeting]', `quarter: ${q}`], `# ${title}

${summary}

## Actions

- [ ] Send the notes to the team
- [x] Book the next meeting
`));
  }

  // Tasting notes, including names with special characters -----------------------------------------

  add("Tasting notes/Mara's cupping notes.md", withFrontmatter(['tags: [tasting, origin/ethiopia]'], `# Mara's cupping notes

Jasmine and bergamot on the dry fragrance, peach in the cup.
`));
  add('Tasting notes/Q&A with growers.md', withFrontmatter(['tags: [tasting]'], `# Q&A with growers

Questions we ask every producer: altitude, variety, process and drying time.
`));
  const descriptors = ['jasmine and lemon', 'milk chocolate and hazelnut', 'red apple and caramel', 'blueberry and wine', 'brown sugar and orange', 'cedar and dark chocolate'];
  for (let i = 0; i < 30; i++) {
    const o = ORIGINS[i % ORIGINS.length];
    add(`Tasting notes/Cupping ${pad(i + 1)} ${o.short}.md`, withFrontmatter([
      `score: ${82 + (i % 7)}`,
      `origin: ${o.country}`,
      'tags: [tasting]',
    ], `# Cupping ${pad(i + 1)} ${o.short}

${descriptors[i % descriptors.length]}. Clean finish, medium body. The lot comes from [[${o.supplier}]].
`));
  }

  // Folders with spaces, an accent and an emoji -----------------------------------------------------

  const contracts = ['Kaffa 2026', 'Huila 2026', 'Cerrado 2026', 'Kigali 2026', 'Nyeri 2026', 'Antigua 2026'];
  for (const [i, c] of contracts.entries()) {
    add(`Green coffee buying/Contracts/2026/${c}.md`, withFrontmatter([`volume_kg: ${300 + i * 60}`, 'status: signed'], `# Contract ${c}

Volume and price terms for the ${c} purchase.
`));
  }
  add('Green coffee buying/Buying checklist.md', `# Buying checklist

- [ ] Request a sample
- [ ] Cup the sample twice
- [ ] Agree the price
- [ ] Book the shipment
`);
  for (const [name, text] of [
    ['Rendez-vous avec les producteurs', 'Notes from the visit with the producers.'],
    ['Liste des partenaires', 'Partner cafes that serve our beans.'],
    ['Menu de la saison', 'The spring menu with the coffees on offer.'],
    ['Cafe au lait recipe', 'Steam milk to sixty degrees.'],
  ]) add(`Café Partners/${name}.md`, `# ${name}\n\n${text}\n`);
  for (const [name, text] of [
    ['V60 recipe', 'Fifteen grams of coffee to 250 grams of water at ninety-three degrees.'],
    ['Espresso dial-in', 'Aim for a 1:2 ratio in 28 seconds.'],
    ['French press', 'Four minutes of steeping, then press slowly.'],
    ['Cold brew', 'Twelve hours in the fridge at a 1:8 ratio.'],
  ]) add(`☕ Brew guides/${name}.md`, `# ${name}\n\n${text}\n`);

  const customers = ['Harbor Lane Cafe', 'Juniper Street Espresso', 'Old Mill Bakery', 'Granite Peak Cafe', 'The Lantern Room', 'Fernhill Bar', 'Copper Kettle', 'Quill and Cup', 'Saltmarsh Deli', 'Westbrook Bistro'];
  for (const [i, c] of customers.entries()) {
    add(`Wholesale/Accounts/${c}.md`, withFrontmatter([`weekly_kg: ${4 + (i % 4) * 2}`, 'tags: [wholesale]'], `# ${c}

A wholesale customer. Our contact is [[People/Wei Chen|Wei]]. Orders arrive every ${i % 2 ? 'Tuesday' : 'Thursday'}.
`));
  }

  // Projects -----------------------------------------------------------------------------------

  for (const [name, text] of [
    ['Spring release', 'Launch a washed Ethiopian and a natural Brazilian.'],
    ['Wholesale portal', 'Let cafe partners order online.'],
    ['Compostable bags', 'Switch to compostable packaging by April.'],
    ['Tasting room', 'Convert the storeroom to a small tasting room.'],
    ['Roaster maintenance', 'Service the drum bearings every quarter.'],
    ['Cupping app', 'Record cupping scores on a tablet.'],
  ]) add(`Projects/${name}.md`, withFrontmatter(['status: active', 'tags: [project]'], `# ${name}\n\n${text}\n`));

  // Daily notes for a fixed week ---------------------------------------------------------------------

  for (let d = 2; d <= 8; d++) {
    add(`Daily/2026-03-${pad(d)}.md`, `# Monday to Sunday, day ${d - 1}

- [ ] Roast the morning batch
- [ ] Cup the previous batch

Roast log for 2026-03-${pad(d)}: see [[Roasts/Batches/Batch ${pad(d - 1)} ${ORIGINS[(d - 2) % ORIGINS.length].short}]].
`);
  }

  // Templates ----------------------------------------------------------------------------------------

  add('Templates/Daily note.md', `# {{date:dddd, MMMM D}}

## Roasts

- [ ] Morning batch

Created from the daily template.
`);
  add('Templates/Tasting note.md', `# {{title}}

Tasted on {{date}}.

## Aroma

## Flavor

## Score
`);

  // Boards ------------------------------------------------------------------------------------------

  add('Boards/Roast week.canvas', `${JSON.stringify({
    nodes: [
      { id: 'plan', type: 'text', text: 'Plan the roast week', x: 0, y: 0, width: 260, height: 100 },
      { id: 'quarter', type: 'file', file: 'Roasts/Roast plan Q1.md', x: 340, y: 0, width: 320, height: 200 },
      { id: 'guide', type: 'link', url: 'https://example.org/northlight/roast-guide', x: 0, y: 200, width: 260, height: 120 },
      { id: 'cup', type: 'text', text: 'Cup every batch within two days', x: 340, y: 280, width: 260, height: 100 },
    ],
    edges: [
      { id: 'e1', fromNode: 'plan', fromSide: 'right', toNode: 'quarter', toSide: 'left' },
      { id: 'e2', fromNode: 'plan', fromSide: 'bottom', toNode: 'guide', toSide: 'top' },
      { id: 'e3', fromNode: 'quarter', fromSide: 'bottom', toNode: 'cup', toSide: 'top' },
    ],
  }, null, '\t')}\n`);

  // Edge cases --------------------------------------------------------------------------------------------

  add('Edge cases/Crlf note.md', '# Crlf note\r\n\r\nThis note uses Windows line ends.\r\nSecond line.\r\n');
  add('Edge cases/Bom note.md', Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('# Bom note\n\nThis note starts with a byte order mark.\n', 'utf8')]));
  add('Scratch/Empty note.md', '');
  add('Edge cases/Batch #12 review.md', '# Batch 12 review\n\nA note whose file name holds a hash sign. Nothing links to it.\n');
  add('Edge cases/Deep/Deeper/Deepest/Bottom note.md', '# Bottom note\n\nFour folders down.\n');

  const longLines = ['# Long roast log', ''];
  for (let i = 1; longLines.length < 2000; i++) {
    longLines.push(`Roast log entry ${pad(i, 4)}: charge ${190 + (i % 15)} C, first crack at ${8 + (i % 4)}:${pad((i * 7) % 60)}, drop at ${10 + (i % 3)}:${pad((i * 13) % 60)}.`);
  }
  add('Archive/Long roast log.md', `${longLines.join('\n')}\n`);

  // Attachments ----------------------------------------------------------------------------------------------

  add('Attachments/roast-curve.png', png(3, 2, [200, 120, 60], [60, 30, 10]));
  add('Attachments/bean-closeup.png', png(4, 4, [120, 80, 50], [30, 20, 10]));
  add('Attachments/logo.svg', SVG);
  add('Attachments/sourcing-guide.pdf', pdf('Northlight sourcing guide'));
  add('Attachments/cupping-scores.csv', 'lot,score\nKaffa,88\nHuila,86\nCerrado,84\n');
  add('Attachments/readme.txt', 'Plain text attachment for the Northlight test vault.\n');

  // Diagrams, built by scripts/northlight_diagrams/write_northlight_diagrams.ts, in their folders.
  const diagrams = join(dirname(fileURLToPath(import.meta.url)), 'northlight_diagrams');
  const walk = (dir) => {
    for (const name of readdirSync(dir).sort()) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (name.endsWith('.drawio')) add(relative(diagrams, p).split('\\').join('/'), readFileSync(p, 'utf8'));
    }
  };
  walk(diagrams);

  return files;
}

/** Every file of the vault as `{ path, bytes }`, sorted by path. Pure: calling it twice gives equal bytes. */
export function buildVault() {
  return [...buildNotes()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([path, content]) => ({ path, bytes: Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8') }));
}

/** Facts about the generated vault that the end-to-end spec asserts against the running app. */
export const FACTS = {
  /** Files the app lists: everything outside dot folders. */
  visibleFiles: 0,
  markdownFiles: 0,
  /** Folders the app lists. */
  folders: 0,
  topLevel: [],
  longNoteLines: 2000,
  batches: 24,
  /** Notes containing the word "yirgacheffe" in any case, and those inside Suppliers. */
  yirgacheffeNotes: 3,
  yirgacheffeSupplierNotes: 2,
  /** Notes with a tag, nested tags counted toward their parents. */
  tagNotes: { '#roast': 24, '#roast/light': 8, '#origin/ethiopia': 0, '#origin': 0 },
  /** Notes with a link to "Origin guide" in any form. */
  originGuideBacklinkNotes: 0,
  /** Diagrams with a shape that links to "Origin guide"; the backlinks pane lists them too. */
  originGuideBacklinkDiagrams: 0,
};

(function fillFacts() {
  const all = buildVault();
  const visible = all.filter((f) => !f.path.split('/').some((s) => s.startsWith('.')));
  const folders = new Set();
  for (const f of visible) {
    const parts = f.path.split('/');
    for (let i = 1; i < parts.length; i++) folders.add(parts.slice(0, i).join('/'));
  }
  FACTS.visibleFiles = visible.length;
  FACTS.markdownFiles = visible.filter((f) => f.path.endsWith('.md')).length;
  FACTS.folders = folders.size;
  FACTS.topLevel = [...new Set(visible.map((f) => f.path.split('/')[0]))].sort();
  const text = (f) => f.bytes.toString('utf8');
  const md = visible.filter((f) => f.path.endsWith('.md'));
  FACTS.originGuideBacklinkNotes = md.filter((f) => f.path !== 'Reference/Origin guide.md' && /\[\[(Reference\/)?Origin guide[|#\]]/.test(text(f))).length;
  FACTS.originGuideBacklinkDiagrams = visible.filter((f) => f.path.endsWith('.drawio') && /Origin guide/.test(text(f))).length;
  FACTS.tagNotes['#origin/ethiopia'] = md.filter((f) => /^tags:.*origin\/ethiopia/m.test(text(f))).length;
  FACTS.tagNotes['#origin'] = md.filter((f) => /^tags:.*origin\//m.test(text(f))).length;
  FACTS.tagNotes['#roast/light'] = md.filter((f) => /^tags:.*roast\/light/m.test(text(f))).length;
  FACTS.tagNotes['#roast'] = md.filter((f) => /^tags:.*roast\//m.test(text(f))).length;
  FACTS.yirgacheffeNotes = md.filter((f) => /yirgacheffe/i.test(text(f))).length;
  FACTS.yirgacheffeSupplierNotes = md.filter((f) => f.path.startsWith('Suppliers/') && /yirgacheffe/i.test(text(f))).length;
})();

/** Writes the vault under `outDir` and returns the number of files written. */
export function writeVault(outDir) {
  const root = resolve(outDir);
  const files = buildVault();
  for (const { path, bytes } of files) {
    const target = join(root, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, bytes);
  }
  return files.length;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const out = process.argv[2];
  if (out === '--facts') {
    console.log(JSON.stringify(FACTS));
  } else if (!out) {
    console.error('Usage: node scripts/generate_remote_test_vault.mjs <outDir>   (or --facts to print the vault facts as JSON)');
    process.exit(1);
  } else {
    console.log(`Wrote ${writeVault(out)} files to ${resolve(out)}`);
  }
}

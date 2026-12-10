// Synthetic demo vault used for first-run onboarding. Pure data: no I/O.
// Notes are written with the `md` tag, where the broken bar character stands in for a backtick.

import { demoDiagramFiles } from './demoDiagrams';

export const DEMO_VAULT_NAME = 'Tessera demo';

type VaultFiles = Record<string, string | Uint8Array>;

const md = (strings: TemplateStringsArray, ...values: unknown[]): string =>
  String.raw(strings, ...values).replaceAll('¦', '`');

const pad = (n: number): string => String(n).padStart(2, '0');

function isoDate(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function isoDateTime(d: Date): string {
  return `${isoDate(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}:00`;
}

function shiftDays(d: Date, days: number): Date {
  const out = new Date(d.getTime());
  out.setDate(out.getDate() + days);
  return out;
}

function mosaicSvg(): string {
  const palette = ['#2f6f73', '#e0a458', '#c2553b', '#5b7db1', '#7a9e5b', '#8a5a9e'];
  const size = 26;
  const gap = 4;
  const origin = 2;
  const tiles: string[] = [];
  for (let row = 0; row < 4; row++) {
    for (let col = 0; col < 4; col++) {
      // The tile at row 2, column 1 is left out so the mark reads as a mosaic with one gap to fill.
      if (row === 2 && col === 1) continue;
      const x = origin + col * (size + gap);
      const y = origin + row * (size + gap);
      const fill = palette[(row * 3 + col * 5) % palette.length];
      tiles.push(`  <rect x="${x}" y="${y}" width="${size}" height="${size}" rx="5" fill="${fill}"/>`);
    }
  }
  return [
    '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="120" viewBox="0 0 120 120" role="img" aria-label="Tessera mosaic mark">',
    '  <title>Tessera mosaic mark</title>',
    ...tiles,
    '</svg>',
    '',
  ].join('\n');
}

function canvasJson(): string {
  const canvas = {
    nodes: [
      { id: 'a1b2c3d4e5f60001', type: 'group', x: -40, y: -60, width: 900, height: 560, label: 'Start here', color: '4' },
      { id: 'a1b2c3d4e5f60002', type: 'file', file: 'Start here.md', x: 0, y: 0, width: 360, height: 420 },
      {
        id: 'a1b2c3d4e5f60003',
        type: 'text',
        text: '## Tessera map\n\nThis card is plain Markdown stored in the canvas file.\n\n- Drag cards to rearrange them\n- Draw an edge between two cards\n- Open a note card to edit it',
        x: 440,
        y: 0,
        width: 380,
        height: 190,
        color: '3',
      },
      {
        id: 'a1b2c3d4e5f60004',
        type: 'file',
        file: 'Guides/Linking notes.md',
        subpath: '#Link forms',
        x: 440,
        y: 230,
        width: 380,
        height: 190,
        color: '5',
      },
      {
        id: 'a1b2c3d4e5f60005',
        type: 'file',
        file: 'Attachments/tessera-mosaic.svg',
        x: 920,
        y: 0,
        width: 220,
        height: 220,
      },
      { id: 'a1b2c3d4e5f60006', type: 'link', url: 'https://jsoncanvas.org', x: 920, y: 280, width: 360, height: 220 },
      {
        id: 'a1b2c3d4e5f60007',
        type: 'file',
        file: 'Projects/Projects.base',
        x: 0,
        y: 560,
        width: 520,
        height: 300,
        color: '6',
      },
    ],
    edges: [
      {
        id: 'b1c2d3e4f5a60001',
        fromNode: 'a1b2c3d4e5f60002',
        fromSide: 'right',
        toNode: 'a1b2c3d4e5f60003',
        toSide: 'left',
        label: 'explains',
      },
      {
        id: 'b1c2d3e4f5a60002',
        fromNode: 'a1b2c3d4e5f60002',
        fromSide: 'right',
        toNode: 'a1b2c3d4e5f60004',
        toSide: 'left',
        label: 'links to',
        color: '5',
      },
      {
        id: 'b1c2d3e4f5a60003',
        fromNode: 'a1b2c3d4e5f60003',
        fromSide: 'right',
        toNode: 'a1b2c3d4e5f60005',
        toSide: 'left',
        toEnd: 'none',
      },
      {
        id: 'b1c2d3e4f5a60004',
        fromNode: 'a1b2c3d4e5f60004',
        fromSide: 'right',
        fromEnd: 'arrow',
        toNode: 'a1b2c3d4e5f60006',
        toSide: 'left',
        label: 'format spec',
        color: '#c2553b',
      },
      {
        id: 'b1c2d3e4f5a60005',
        fromNode: 'a1b2c3d4e5f60002',
        fromSide: 'bottom',
        toNode: 'a1b2c3d4e5f60007',
        toSide: 'top',
        label: 'tracks work in',
      },
    ],
  };
  return JSON.stringify(canvas, null, 2) + '\n';
}

function projectsBase(): string {
  return [
    'filters:',
    '  and:',
    '    - file.inFolder("Projects")',
    '    - file.hasTag("project")',
    'formulas:',
    '  overdue: \'if(due && due < today() && status != "Done", "Overdue", "")\'',
    '  effort_days: "(effort / 8).toFixed(1)"',
    '  priority_label: \'if(priority >= 3, "High", if(priority == 2, "Medium", "Low"))\'',
    'properties:',
    '  status:',
    '    displayName: Status',
    '  due:',
    '    displayName: Due date',
    '  priority:',
    '    displayName: Priority',
    '  effort:',
    '    displayName: Effort (hours)',
    '  owner:',
    '    displayName: Owner',
    '  formula.overdue:',
    '    displayName: Flag',
    '  formula.effort_days:',
    '    displayName: Work days',
    '  file.name:',
    '    displayName: Project',
    'summaries:',
    '  hoursTotal: "values.reduce(acc + value, 0)"',
    'views:',
    '  - type: table',
    '    name: All projects',
    '    groupBy:',
    '      property: note.status',
    '      direction: ASC',
    '    order:',
    '      - file.name',
    '      - note.status',
    '      - note.priority',
    '      - note.due',
    '      - note.effort',
    '      - formula.effort_days',
    '      - formula.overdue',
    '    columnSize:',
    '      file.name: 280',
    '      note.status: 112',
    '      note.priority: 112',
    '    summaries:',
    '      note.effort: hoursTotal',
    '      note.priority: Average',
    '  - type: cards',
    '    name: Priority board',
    '    groupBy:',
    '      property: note.priority',
    '      direction: DESC',
    '    order:',
    '      - file.name',
    '      - note.status',
    '      - note.due',
    '      - formula.priority_label',
    '  - type: list',
    '    name: Open work',
    '    limit: 10',
    '    filters:',
    '      not:',
    '        - \'status == "Done"\'',
    '    groupBy:',
    '      property: note.owner',
    '      direction: ASC',
    '    order:',
    '      - file.name',
    '      - note.due',
    '      - formula.overdue',
    '',
  ].join('\n');
}

/** A drawn diagram in the draw.io format, stored uncompressed so Git diffs stay readable. */
function gardenDiagram(): string {
  const shape = (id: string, label: string, link: string | null, parent: string, x: number, y: number, style: string, w = 140, h = 60) => {
    const cell = `<mxCell style="${style}" vertex="1" parent="${parent}"><mxGeometry x="${x}" y="${y}" width="${w}" height="${h}" as="geometry"/></mxCell>`;
    return link ? `        <object id="${id}" label="${label}" link="${link}">${cell}</object>` : `        <mxCell id="${id}" value="${label}" style="${style}" vertex="1" parent="${parent}"><mxGeometry x="${x}" y="${y}" width="${w}" height="${h}" as="geometry"/></mxCell>`;
  };
  const edge = (id: string, source: string, target: string, label = '', extra = '') =>
    `        <mxCell id="${id}" value="${label}" style="edgeStyle=orthogonalEdgeStyle;rounded=1;html=1;endArrow=block;${extra}" edge="1" parent="1" source="${source}" target="${target}"><mxGeometry relative="1" as="geometry"/></mxCell>`;
  const card = 'rounded=1;whiteSpace=wrap;html=1;fillColor=#dae8fc;strokeColor=#6c8ebf;';
  const step = 'rounded=1;whiteSpace=wrap;html=1;fillColor=#d5e8d4;strokeColor=#82b366;';
  const lane = 'swimlane;whiteSpace=wrap;html=1;startSize=28;fillColor=#f5f5f5;strokeColor=#999999;';
  return `<mxfile host="Tessera">
  <diagram id="garden-plan" name="Build plan">
    <mxGraphModel dx="900" dy="600" grid="1" gridSize="10" guides="1" connect="1" arrows="1" page="0">
      <root>
        <mxCell id="0"/>
        <mxCell id="1" parent="0"/>
        <mxCell id="plan" value="Plan" style="${lane}" vertex="1" parent="1"><mxGeometry x="20" y="20" width="200" height="260" as="geometry"/></mxCell>
${shape('idea', 'Pick a roof', null, 'plan', 30, 50, step)}
${shape('tools', 'Check the tool shed', '[[Tool shed inventory]]', 'plan', 30, 160, card)}
        <mxCell id="build" value="Build" style="${lane}" vertex="1" parent="1"><mxGeometry x="280" y="20" width="200" height="260" as="geometry"/></mxCell>
${shape('garden', 'Rooftop garden', '[[Rooftop garden build]]', 'build', 30, 50, card)}
${shape('water', 'Rain barrels', '[[Rain barrel install]]', 'build', 30, 160, card)}
${shape('swap', 'Seed swap', '[[Seed swap event]]', '1', 560, 70, 'ellipse;whiteSpace=wrap;html=1;fillColor=#fff2cc;strokeColor=#d6b656;', 120, 120)}
${edge('e1', 'idea', 'tools')}
${edge('e2', 'tools', 'garden', 'tools ready', 'exitX=1;exitY=0.5;entryX=0;entryY=0.5;labelBackgroundColor=default;')}
${edge('e3', 'garden', 'water')}
${edge('e4', 'garden', 'swap', 'first harvest', 'dashed=1;labelBackgroundColor=default;')}
      </root>
    </mxGraphModel>
  </diagram>
  <diagram id="garden-kiosk" name="Library kiosk">
    <mxGraphModel dx="900" dy="600" grid="1" gridSize="10" page="0">
      <root>
        <mxCell id="0"/>
        <mxCell id="1" parent="0"/>
${shape('kiosk', 'Library kiosk', '[[Community library kiosk]]', '1', 40, 40, card)}
${shape('zine', 'Map zine', '[[Neighborhood map zine]]', '1', 280, 40, card)}
${edge('k1', 'kiosk', 'zine', 'stocks')}
      </root>
    </mxGraphModel>
  </diagram>
</mxfile>
`;
}

export function demoVaultFiles(now: Date = new Date()): VaultFiles {
  const files: VaultFiles = {};
  const today = isoDate(now);
  const yesterday = isoDate(shiftDays(now, -1));
  const nowStamp = isoDateTime(now);
  const inDays = (n: number): string => isoDate(shiftDays(now, n));

  files['Start here.md'] = md`---
title: Start here
aliases:
  - Home
  - Index
tags:
  - demo/entry
  - welcome
cssclasses:
  - demo-entry
created: ${today}
---

# Start here

![[tessera-mosaic.svg|120]]

Tessera is a local-first Markdown knowledge base. Your notes are plain files in a folder, so you keep them, and the app reads and writes the same vault format that other Markdown editors use. This demo vault shows each feature once, with links that connect the pieces.

Every note in this vault is sample content. Edit it, delete it or break it: nothing here is precious. ^welcome-quote

> [!tip] Where to go first
> Open [[Welcome to Tessera]] for the short version, then follow [[Quick tour]] to try the editor. When you want details, the Guides folder has one note per feature.

## Map of the vault

### Welcome

- [[Welcome to Tessera]] explains the idea in a few paragraphs
- [[Quick tour]] is a ten-minute walk through the interface
- [[Core ideas]] lists the principles behind the design

### Guides

- [[Linking notes]]: wikilinks, aliases, headings and block references
- [[Embeds and attachments]]: notes, images and sections shown inline
- [[Callouts gallery]]: every callout type, foldable and nested
- [[Tags and properties]]: frontmatter fields of each type
- [[Tasks and checklists]]: checkboxes with custom statuses
- [[Tables and math]]: alignment, escaped pipes and formulas
- [[Diagrams and footnotes]]: Mermaid charts and notes at the bottom of a page
- [[Writing tips]]: comments, highlights, strikethrough and code
- [[Templates and daily notes]]: reusable starting points
- [[Canvas and databases]]: spatial boards and database views

### Projects

- [[Projects Overview]] embeds a live table of the sample projects
- [[Rooftop garden build]], [[Community library kiosk]], [[Neighborhood map zine]], [[Tool shed inventory]], [[Seed swap event]] and [[Rain barrel install]]

### Reference

- [[Markdown cheat sheet]], [[Glossary]], [[Keyboard shortcuts]] and [[Sample reading list]]

### Other

- Today's note: [[${today}]]
- The board: [[Tessera map.canvas|Tessera map]]
- The template: [[Daily note]]

## A block to embed

The quote above carries a block id, so other notes can embed it. Here it is, pulled in live:

![[Start here#^welcome-quote]]

%% This comment is visible only in the editor. Ideas for later: [[Roadmap ideas]]. %%
`;

  files['Welcome/Welcome to Tessera.md'] = md`---
aliases:
  - Welcome
  - Hello Tessera
tags:
  - demo/welcome
  - onboarding
---

# Welcome to Tessera

A tessera is one small tile in a mosaic. A note works the same way: small by itself, and more useful once it sits next to its neighbors.

![[tessera-mosaic.svg|120]]

## What you get

- A folder of Markdown files that you own and can open in any editor
- Links between notes, with a **backlinks** panel that shows who points at you
- Search, tags, properties, canvases and database views over your notes
- The same core on Mac, iPhone, Android and the web

## How to read this vault

1. Start from [[Start here]] and follow links.
2. Open the graph view to see how the demo notes connect.
3. Check the backlinks panel on [[Linking notes]] to see how many notes mention it.

> [!note] Local first
> Tessera never needs an account. Files stay on your device unless you choose a sync service yourself.

See [[Core ideas]] for the reasoning and [[Quick tour]] for the steps.
`;

  files['Welcome/Quick tour.md'] = md`---
tags:
  - demo/welcome
  - onboarding
related: "[[Welcome to Tessera]]"
---

# Quick tour

Ten minutes, five stops.

## 1. Create and link

Press the new note button, then type a title. Inside any note, type two opening square brackets to search for another note and link to it. Try linking to [[Glossary]].

## 2. Search

Open search and try ${'`tag:demo`'} to find every demo note. Operators combine, so ${'`tag:demo task:(call OR email)`'} narrows the list to notes with matching tasks.

## 3. Properties

Properties sit at the top of a note. See [[Tags and properties]] for each type.

## 4. Views of your notes

Open [[Projects Overview]] for a table, cards and list over the same six notes. Then open the [[Tessera map.canvas|map canvas]] for a spatial view.

## 5. Daily note

Run the daily note command to open [[${today}]]. It starts from [[Daily note]], the template in the Templates folder.

> [!success]+ You finished the tour
> Continue with [[Linking notes]] when you want to go deeper.
`;

  files['Welcome/Core ideas.md'] = md`---
tags:
  - demo/welcome
  - principles
aliases:
  - Principles
---

# Core ideas

## Plain files

Notes are ${'`.md`'} files. A vault is a folder. If Tessera disappears, your notes remain readable.

## Links are first-class

A link is an edge in a graph. Backlinks make the graph two-way: a note can list everything that mentions it.[^backlinks]

## Fast at scale

The index lives in memory and is rebuilt from files, so a large vault opens quickly and stays responsive while you type.

## One core, many shells

The same TypeScript core runs on desktop, mobile and the web. See [[Quick tour]] for the interface and [[Glossary]] for terms.

[^backlinks]: A backlink is the reverse of a link. If [[Start here]] links to this note, this note lists [[Start here]] as a backlink.
`;

  files['Guides/Linking notes.md'] = md`---
aliases:
  - Links
  - Wikilinks
tags:
  - demo/guide
  - linking
---

# Linking notes

Links connect notes. This note covers each form.

## Link forms

A plain link names the note: [[Glossary]]. The same link with display text reads better in a sentence: [[Glossary|the glossary]].

You can point at a heading in another note, as in [[Markdown cheat sheet#Headings]], or at a block, as in [[Start here#^welcome-quote]]. Links to a heading in the current note skip the note name: [[#Heading links]].

A path from the vault root picks one note when names repeat: [[Reference/Glossary]]. Aliases work too, so [[Wikilinks]] resolves to this very note through its aliases property.

### Heading links

A nested heading path joins levels with another hash sign, as in [[Linking notes#Link forms#Heading links]].

## Block references

A block id goes at the end of a paragraph, after a space. This paragraph can be linked and embedded from anywhere. ^link-rule

Lists and other structured blocks take the id on its own line, with a blank line before and after:

- first item
- second item
- third item

^list-block

Link to the list with [[#^list-block]] or embed it with ![[Linking notes#^list-block]].

## Markdown links

Standard Markdown links also work: [the cheat sheet](../Reference/Markdown%20cheat%20sheet.md) and [with angle brackets](<../Reference/Markdown cheat sheet.md#Lists>). External links look like [Tessera on the web](https://example.com/tessera).

## Unresolved links

A link to a note that does not exist yet is shown differently and can create the note when clicked. [[Roadmap ideas]] and [[Garden planting calendar]] are two such links in this vault.

> [!info] Backlinks
> Open the backlinks panel here to see [[Start here]], [[Quick tour]] and others that mention this note.
`;

  files['Guides/Embeds and attachments.md'] = md`---
tags:
  - demo/guide
  - embeds
---

# Embeds and attachments

Add an exclamation mark before a link to show the target inline.

## Notes and sections

Embed a whole note with ![[Core ideas]]. Embed just one section with the heading name:

![[Linking notes#Block references]]

Embed one block by its id:

![[Linking notes#^link-rule]]

## Images

The vault includes one SVG, stored in the Attachments folder.

Full size: ![[tessera-mosaic.svg]]

Width only, aspect ratio kept: ![[tessera-mosaic.svg|120]]

Width and height: ![[tessera-mosaic.svg|80x80]]

Inside a table the size separator needs an escaped pipe:

| Size | Image |
| --- | --- |
| 48 | ![[tessera-mosaic.svg\|48]] |
| 32 | ![[tessera-mosaic.svg\|32]] |

External images take a size in the alt text: ![Placeholder|100x60](https://example.com/placeholder.png)

## Other embeds

A database can be embedded with an optional view name:

![[Projects.base#Open work]]

Search results embed with a fenced block:

¦¦¦query
tag:demo/guide
¦¦¦

## PDFs

[[Reading PDFs in Tessera.pdf]] opens in the PDF reader, with a few annotations already in place. A link can point at a page, and an embed shows the page itself:

![[Reading PDFs in Tessera.pdf#page=3]]

Back to [[Linking notes]] or the [[Start here]] map.
`;

  files['Guides/Callouts gallery.md'] = md`---
tags:
  - demo/guide
  - callouts
---

# Callouts gallery

Callouts start with a type in square brackets inside a quote. The title is optional.

> [!note]
> The default type. Unknown types render the same way.

> [!abstract] Summary
> Aliases: summary and tldr.

> [!info] Information
> Body text supports **bold**, *italic*, [[Linking notes|links]] and ==highlights==.

> [!todo] Things to do
> - [ ] Read this note
> - [x] Open the demo vault

> [!tip] Hint
> Aliases: hint and important.

> [!success] Done
> Aliases: check and done.

> [!question] FAQ
> Aliases: help and faq.

> [!warning] Careful
> Aliases: caution and attention.

> [!failure] Failed
> Aliases: fail and missing.

> [!danger] Danger
> Alias: error.

> [!bug] A known bug
> Describe the steps to reproduce it here.

> [!example] Example
> Callouts can wrap code:
>
> ¦¦¦ts
> const tile = { id: 1, label: 'mosaic' };
> ¦¦¦

> [!quote] Quote
> Small pieces joined carefully make a picture. ^callout-quote

> [!faq]- Foldable and collapsed
> A minus after the type starts the callout collapsed.

> [!faq]+ Foldable and expanded
> A plus after the type starts it open.

> [!tip] Nested callouts
> The outer callout holds an inner one.
>
> > [!warning] Inner callout
> > Add one more quote marker per level.
> >
> > > [!bug] Third level
> > > Three levels deep.

> [!info] Title only

> [!tip] Embeds work inside callouts
> ![[tessera-mosaic.svg|60]]

Return to [[Start here]] or compare with [[Tasks and checklists]].
`;

  files['Guides/Tags and properties.md'] = md`---
title: Tags and properties
description: One example of every property type
aliases:
  - Properties
  - Frontmatter
tags:
  - demo/guide
  - properties
  - reference/frontmatter
cssclasses:
  - wide-page
  - demo-guide
rating: 4.5
year: 2026
published: true
draft: false
reviewed: 2026-11-30
updated: ${nowStamp}
authors:
  - Mira Okafor
  - Tomas Lindqvist
related: "[[Linking notes]]"
see_also:
  - "[[Glossary]]"
  - "[[Tasks and checklists]]"
---

# Tags and properties

The block between the dashed lines at the top of this note is frontmatter. Each line is a property.

## Property types

| Property | Type | Example in this note |
| --- | --- | --- |
| title | Text | ${'`Tags and properties`'} |
| authors | List | two fictional names |
| rating | Number | ${'`4.5`'} |
| published | Checkbox | ${'`true`'} |
| reviewed | Date | ${'`2026-11-30`'} |
| updated | Date and time | the time this demo vault was built |
| tags | Tags | three tags, one nested |
| aliases | List | alternate names for links |
| cssclasses | List | styling hooks |
| related | Text with a link | a quoted wikilink |

A property that holds a link must be quoted in YAML, also inside lists.

## Tags

A tag can sit in the text too: #demo/guide and #properties both come from the frontmatter, while #inline-tag and #notes/ideas/seed exist only here. Nested tags use slashes, and searching for ${'`tag:notes`'} finds every child.

A number alone is not a tag, so #2026 stays plain text, but #y2026 is a tag.

## Types are shared by name

Once a property name has a type, every note uses that type. Rename a property across the vault from the properties view.

Continue to [[Templates and daily notes]] or return to [[Linking notes]].
`;

  files['Guides/Tasks and checklists.md'] = md`---
tags:
  - demo/guide
  - tasks
---

# Tasks and checklists

A task is a list item that starts with a checkbox.

- [ ] An open task
- [x] A completed task
- [?] A question to answer
- [-] A cancelled task
- [>] A deferred task
- [!] An urgent task
- [ ] A parent task
  - [x] A finished subtask
  - [ ] An open subtask
    - [ ] A deeper subtask

Any character inside the brackets is a custom status. Themes can style them, and search can find them with ${'`task:`'}.

## Tasks from this vault

- [ ] Open [[Projects Overview]] and sort by due date
- [x] Read [[Welcome to Tessera]]
- [ ] Try the quick switcher on [[Seed swap event]]
- [/] Half done: write a note about ~~old plans~~ new plans

Toggle a checkbox in reading view and Tessera writes the change into the file. See [[Callouts gallery]] for tasks inside callouts.

## Dates, repeats and reminders

Fields after the task text give it a date, a priority, a repeat rule or a reminder. Type ${'`@`'} on a task line for suggestions such as ${'`@tomorrow 9am`'} or ${'`@every monday`'}. In live preview the fields show as small chips; click one to change it.

- [ ] Send the seed list to volunteers 🔼 📅 ${inDays(1)}
- [ ] Sweep the roof terrace 🔁 every week on Saturday 📅 ${inDays(-3)}
- [ ] Renew the hall booking 🔁 every year ⏰ ${inDays(14)} 10:00 📅 ${inDays(14)}
- [ ] Ask about a compost bin [scheduled:: ${inDays(2)}]

Completing a repeating task writes its next occurrence on a new line. The Tasks pane gathers every task in the vault, and a ${'`tasks`'} block lists matching ones in place:

${'```'}tasks
not done
due before in 8 days
group by due
${'```'}
`;

  files['Guides/Tables and math.md'] = md`---
tags:
  - demo/guide
  - tables
  - math
---

# Tables and math

## Tables

Alignment comes from colons in the separator row.

| Left | Center | Right |
| :-- | :-: | --: |
| apples | 12 | 1.50 |
| pears | 7 | 12.25 |
| figs | 130 | 0.75 |

Inside a cell, escape the pipe of a link with display text:

| Link | Points to |
| --- | --- |
| [[Linking notes\|links guide]] | a note |
| [[Markdown cheat sheet#Lists\|lists]] | a heading |

| Syntax | Result |
| --- | --- |
| ${'`**bold**`'} | **bold** |
| ${'`==mark==`'} | ==mark== |
| ${'`~~gone~~`'} | ~~gone~~ |

## Inline math

Euler's identity is $e^{i\pi} + 1 = 0$, and the area of a circle is $A = \pi r^2$.

## Block math

$$
\int_{0}^{\infty} e^{-x^2}\,dx = \frac{\sqrt{\pi}}{2}
$$

$$
\sum_{k=1}^{n} k = \frac{n(n+1)}{2}
$$

Related: [[Diagrams and footnotes]] and [[Writing tips]].
`;

  files['Guides/Diagrams and footnotes.md'] = md`---
tags:
  - demo/guide
  - diagrams
---

# Diagrams and footnotes

## Mermaid

A fenced block with the language ${'`mermaid`'} draws a diagram.

¦¦¦mermaid
flowchart LR
  Idea[Idea] --> Note[Write a note]
  Note --> Link[Link to others]
  Link --> Graph[See the graph]
  Graph --> Idea
  class Note,Link internal-link;
¦¦¦

¦¦¦mermaid
sequenceDiagram
  participant You
  participant Tessera
  You->>Tessera: Type a note
  Tessera-->>You: Show backlinks
¦¦¦

## Footnotes

A footnote marks a detail without interrupting the sentence.[^first] A named one still shows as a number.[^named-note] You can also write one inline.^[Inline footnotes put the text right where the mark goes.]

[^first]: The first definition. Footnotes render at the bottom of the page.
[^named-note]: Names are for you. The reader sees numbers.
  A second line continues the definition when it starts with two spaces.

## Drawn diagrams

A ${'`.drawio`'} file is a diagram you draw by hand: shapes, connectors, swimlanes and pages. Tessera opens it in its diagram editor, and other draw.io editors open the same file. A shape can link to a note, and that note then lists the shape in its backlinks.

![[Garden workflow.drawio]]

Open [[Garden workflow.drawio|Garden workflow]] to edit it. Its second page shows on its own with a page name after the hash:

![[Garden workflow.drawio#Library kiosk]]

More diagrams live in the Diagrams folder, each embedded in the note it explains:

- [[Volunteer app architecture.drawio|Volunteer app architecture]]: a system architecture with a Notes layer you can hide.
- [[Seed swap day.drawio|Seed swap day]]: a swimlane process.
- [[Community roadmap.drawio|Community roadmap]]: a roadmap, with an org chart on its Crew page.
- [[Tool library data.drawio|Tool library data]]: an entity relationship model.
- [[Garden sensor network.drawio|Garden sensor network]]: a network layout.

Next: [[Writing tips]]. Earlier: [[Tables and math]].
`;

  files['Guides/Writing tips.md'] = md`---
tags:
  - demo/guide
  - writing
---

# Writing tips

## Inline formatting

**Bold**, *italic*, ***both***, ~~strikethrough~~ and ==highlight== are the basics. Highlights can carry a color: ==🟡 yellow==, ==🟢 green== and ==🔵 blue==. Escape a marker with a backslash, as in \*not italic\*.

## Comments

Text like this %%hidden note to self%% shows only in the editor.

%%
A block comment can span many lines.

- It can hold lists
- And links such as [[Roadmap ideas]]
%%

The text after the closing markers is visible again.

## Code

Inline code looks like ${'`const x = 1`'}. Fenced blocks take a language:

¦¦¦ts
function greet(name: string): string {
  return ${'`Hello, ${name}`'};
}
¦¦¦

¦¦¦python
def tiles(n):
    return [i * i for i in range(n)]
¦¦¦

A longer outer fence can show a fence inside it:

~~~md
¦¦¦js
console.log('nested');
¦¦¦
~~~

## Quotes and rules

> A plain quote without a callout marker.
> It can span lines.

---

See the full syntax in the [[Markdown cheat sheet]] and the [[Glossary]].
`;

  files['Guides/Templates and daily notes.md'] = md`---
tags:
  - demo/guide
  - templates
related: "[[Daily note]]"
---

# Templates and daily notes

A template is a note you insert into another note. Variables are replaced when you insert it:

| Variable | Replaced with |
| --- | --- |
| ${'`{{title}}`'} | the note's name |
| ${'`{{date}}`'} | today's date |
| ${'`{{time}}`'} | the current time |
| ${'`{{date:YYYY-MM-DD}}`'} | the date in a format you choose |

The [[Daily note]] template uses all of them. Today's note, [[${today}]], came from it. Yesterday's is [[${yesterday}]].

> [!tip]
> Quote variables inside frontmatter, as in ${'`date: "{{date}}"`'}, so the properties editor keeps them intact.

Also try the [[Project template]] when you add a note under [[Projects Overview]].
`;

  files['Guides/Canvas and databases.md'] = md`---
tags:
  - demo/guide
  - canvas
  - databases
---

# Canvas and databases

## Canvas

A canvas is an infinite board. Cards can be text, notes, web pages or groups, and edges can carry labels. Open [[Tessera map.canvas|Tessera map]] to see one. The file uses an open JSON format, so other tools can read it.

![[Tessera map.canvas]]

## Databases

A database is a saved set of views over your notes, stored in a ${'`.base`'} file. It holds only configuration, while the data stays in each note's properties.

![[Projects.base#Priority board]]

The database filters the Projects folder by tag, adds formulas such as an overdue flag and offers three views: a grouped table, a gallery and a list. Read the sample data in [[Rooftop garden build]] to see which properties it uses.

Back to [[Start here]].
`;

  files['Projects/Projects Overview.md'] = md`---
tags:
  - demo/projects
---

# Projects Overview

Six sample projects live in this folder. Each carries properties such as status, priority, due date and effort. The database below reads them.

![[Projects.base#All projects]]

## Notes

- Status values: Planned, In progress and Done.
- Priority is a number from 1 to 3, where 3 is the most urgent.
- Add your own project from the [[Project template]].

## Roadmap

![[Community roadmap.drawio]]

The [[Community roadmap.drawio#Crew|Crew]] page shows who owns each project.

Return to [[Start here]] or open the [[Canvas and databases]] guide.
`;

  files['Projects/Rooftop garden build.md'] = md`---
status: In progress
priority: 3
due: ${inDays(12)}
kickoff: ${isoDateTime(shiftDays(now, -20))}
effort: 40
owner: Mira Okafor
public: true
tags:
  - project
  - garden/build
aliases:
  - Roof garden
related: "[[Rain barrel install]]"
---

# Rooftop garden build

Turn a bare flat roof into a small vegetable garden with raised beds.

## Plan

- [x] Measure the roof and check the load limit ✅ ${inDays(-9)}
- [x] Order six cedar beds ✅ ${inDays(-4)}
- [ ] Haul soil up to the roof ⏫ 📅 ${today}
  - [ ] Borrow the hand truck from [[Tool shed inventory]] 📅 ${today}
  - [ ] Book the freight elevator 📅 ${inDays(-1)}
- [ ] Plant the first row of herbs 🔼 ⏳ ${inDays(3)} 📅 ${inDays(5)}
- [ ] Water the rooftop beds 🔁 every 2 days ⏰ 07:30 📅 ${inDays(1)}
- [-] Install a greenhouse frame ❌ ${inDays(-2)}

## Notes

![[Garden sensor network.drawio]]

Water comes from the [[Rain barrel install]] project. Volunteers sign up through the [[Seed swap event]]. A planting schedule, [[Garden planting calendar]], is still to be written.

Owner: [[Mira Okafor]].
`;

  files['Projects/Community library kiosk.md'] = md`---
status: Planned
priority: 2
due: ${inDays(30)}
effort: 24
owner: Tomas Lindqvist
public: true
tags:
  - project
  - community
related: "[[Seed swap event]]"
---

# Community library kiosk

A weatherproof box on the corner where neighbors leave and take books.

- [ ] Choose a spot with the building committee 🆔 kiosk-spot 📅 ${inDays(9)}
- [ ] Sketch the shelves ⛔ kiosk-spot 📅 ${inDays(16)}
- [ ] Draft a short lending guide [due:: ${inDays(21)}] [priority:: low]

Pair the launch day with the [[Seed swap event]]. For reading ideas see [[Sample reading list]].

The kiosk tablet also takes volunteer sign-ups:

![[Volunteer app architecture.drawio]]
`;

  files['Projects/Neighborhood map zine.md'] = md`---
status: In progress
priority: 2
due: ${inDays(-3)}
effort: 16
owner: Priya Raman
public: false
tags:
  - project
  - print
related: "[[Community library kiosk]]"
---

# Neighborhood map zine

A folded one-page map of local shops, benches and shortcuts.

- [x] Walk every street and note landmarks ✅ ${inDays(-12)}
- [ ] Draw the final map 🔺 📅 ${inDays(-2)}
- [ ] Print fifty copies 📅 ${inDays(4)}

The due date has passed, so the database flags this project as overdue. Add the kiosk from [[Community library kiosk]] to the legend.
`;

  files['Projects/Tool shed inventory.md'] = md`---
status: Done
priority: 1
due: ${inDays(-15)}
effort: 6
owner: Tomas Lindqvist
public: false
tags:
  - project
  - garden
---

# Tool shed inventory

Counted and labeled every tool in the shared shed.

| Item | Count | Condition |
| :-- | --: | :-: |
| Spades | 4 | good |
| Rakes | 3 | worn |
| Wheelbarrows | 1 | good |

Feeds the [[Rooftop garden build]] shopping list. Status: all done.

The paper sign-out sheet is moving to this model:

![[Tool library data.drawio]]
`;

  files['Projects/Seed swap event.md'] = md`---
status: Planned
priority: 3
due: ${inDays(7)}
effort: 12
owner: Priya Raman
public: true
tags:
  - project
  - community
  - garden/events
related: "[[Community library kiosk]]"
---

# Seed swap event

A Saturday table where neighbors trade seeds and cuttings.

> [!todo] Checklist
> - [ ] Book the community hall ⏫ 📅 ${inDays(2)}
> - [ ] Print signs from the [[Neighborhood map zine]] template 📅 ${inDays(6)}
> - [ ] Collect envelopes and pens 🛫 ${inDays(3)} 📅 ${inDays(7)}

Volunteers help set up the [[Rooftop garden build]]. See also [[Community library kiosk]].

## On the day

![[Seed swap day.drawio]]
`;

  files['Projects/Rain barrel install.md'] = md`---
status: Done
priority: 1
due: ${inDays(-6)}
effort: 8
owner: Mira Okafor
public: true
tags:
  - project
  - garden/build
---

# Rain barrel install

Two barrels connected to the downspout, with a tap near the beds.

- [x] Buy barrels and a diverter
- [x] Level the stand
- [x] Test the overflow
- [ ] Clean the barrel filters 🔁 every month on the 1st 📅 ${inDays(-1)}

Supplies the [[Rooftop garden build]]. Capacity is about $2 \times 200$ liters.
`;

  files['Reference/Markdown cheat sheet.md'] = md`---
tags:
  - demo/reference
  - markdown
aliases:
  - Cheat sheet
---

# Markdown cheat sheet

## Headings

Use one to six hash signs at the start of a line.

## Lists

- Bullets use a dash
- Nested items indent
  - like this

1. Ordered lists use numbers
2. The numbers can be anything

## Emphasis

**bold**, *italic*, ~~strike~~ and ==mark==.

## Links and embeds

[[Linking notes]] covers links. [[Embeds and attachments]] covers embeds.

## Everything else

| Feature | Where |
| --- | --- |
| Callouts | [[Callouts gallery]] |
| Math | [[Tables and math]] |
| Diagrams | [[Diagrams and footnotes]] |
`;

  files['Reference/Glossary.md'] = md`---
tags:
  - demo/reference
aliases:
  - Terms
---

# Glossary

Alias
: another name for a note, listed in its aliases property. See [[Tags and properties]].

Backlink
: a link that points at the current note from another note.

Block id
: a short label at the end of a paragraph, written as a space, a caret and letters, such as ${'` ^link-rule`'}.

Canvas
: an infinite board of cards and edges.

Database
: a saved set of views over notes, stored in a ${'`.base`'} file. See [[Canvas and databases]].

Frontmatter
: the property block at the top of a note.

Vault
: the folder that holds all your notes and attachments.

Wikilink
: a link written with double square brackets. See [[Linking notes]].
`;

  files['Reference/Keyboard shortcuts.md'] = md`---
tags:
  - demo/reference
  - shortcuts
---

# Keyboard shortcuts

Common bindings on a Mac. Open the settings for the full list and to change them.

| Action | Keys |
| --- | --- |
| Command palette | ${'`Cmd+Shift+P`'} |
| Quick switcher | ${'`Cmd+O` or `Cmd+P`'} |
| Switch vault | ${'`Cmd+K Cmd+O`'} |
| New note | ${'`Cmd+N`'} |
| Search the vault | ${'`Cmd+Shift+F`'} |
| Find in note | ${'`Cmd+F`'} |
| Bold | ${'`Cmd+B`'} |
| Italic | ${'`Cmd+I`'} |

See [[Quick tour]] for how these fit together and [[Start here]] for the map.
`;

  files['Reference/Sample reading list.md'] = md`---
tags:
  - demo/reference
  - books
---

# Sample reading list

A short list of imaginary titles. Replace them with your own.

| Title | Author | Rating |
| --- | --- | --: |
| The Lantern Orchard | Elin Voss | 4 |
| Tides of Paper | Jonas Marek | 5 |
| A Field Guide to Quiet | Sana Idris | 3 |

- [x] The Lantern Orchard
- [ ] Tides of Paper

Good fit for the [[Community library kiosk]]. Back to [[Start here]].
`;

  files[`Daily/${today}.md`] = md`---
date: ${today}
created: ${nowStamp}
tags:
  - daily
mood: 4
---

# ${today}

## Plan

- [ ] Read [[Start here]]
- [ ] Follow the [[Quick tour]]
- [/] Skim [[Projects Overview]]

## Notes

Opened the demo vault today. The seed swap is the next deadline: [[Seed swap event]].

%% Private scratch space: remember to write [[Roadmap ideas]]. %%

## Yesterday

[[${yesterday}]]
`;

  files[`Daily/${yesterday}.md`] = md`---
date: ${yesterday}
tags:
  - daily
mood: 3
---

# ${yesterday}

- [x] Counted tools for the [[Tool shed inventory]]
- [ ] Reply to the building committee

Tomorrow is [[${today}]].
`;

  files['Templates/Daily note.md'] = md`---
date: "{{date:YYYY-MM-DD}}"
tags:
  - daily
---

# {{title}}

Created at {{time}} on {{date:YYYY-MM-DD}}.

## Plan

- [ ]

## Notes

`;

  files['Templates/Project template.md'] = md`---
status: Planned
priority: 2
due: "{{date:YYYY-MM-DD}}"
effort: 0
owner:
public: false
tags:
  - project
---

# {{title}}

## Goal

## Tasks

- [ ]

Part of [[Projects Overview]].
`;

  files['Attachments/tessera-mosaic.svg'] = mosaicSvg();
  files['Canvases/Tessera map.canvas'] = canvasJson();
  files['Diagrams/Garden workflow.drawio'] = gardenDiagram();
  Object.assign(files, demoDiagramFiles());
  files['Projects/Projects.base'] = projectsBase();

  return files;
}

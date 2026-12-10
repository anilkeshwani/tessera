/**
 * Demo `.drawio` files for the demo vault, and the small kit that draws them (also used by the
 * Northlight diagrams in `scripts/northlight_diagrams`). Colors are the Mosaic palette and neutrals
 * of `presets.ts` as `light-dark()` pairs, which draw.io reads natively. Each diagram has one
 * accent hue; everything else is neutral, and group washes are the text color at a low opacity so
 * they sit on any skin's canvas. Shapes link to demo notes with `[[Note]]`.
 */

type Pair = readonly [string, string];

// The Mosaic inks and tints from `presets.ts`, derived the same way. They are copied because an
// import would add a shared chunk to the startup preload list; a unit test keeps them equal.
const MOSAIC_INKS = {
  Cobalt: ['#2f55b4', '#e3e9f7'], Celadon: ['#4f8a6d', '#e3efe8'], Verdigris: ['#1c7e79', '#dcefed'],
  Ochre: ['#a26f12', '#f6ecd6'], Oxblood: ['#a2393f', '#f6e2e2'], Aubergine: ['#6f4c8f', '#ece4f3'],
  Slate: ['#56677a', '#e6eaef'], Rose: ['#b0506f', '#f6e3ea'], Sienna: ['#a85a25', '#f6e6da'],
} as const;
const mix = (a: string, b: string, amount: number): string => {
  const rgb = (c: string) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
  const x = rgb(a);
  const y = rgb(b);
  return '#' + x.map((n, i) => Math.round(Math.max(0, Math.min(255, n * amount + y[i] * (1 - amount)))).toString(16).padStart(2, '0')).join('');
};
/** Ink and tint pairs (light, dark) for one accent, as `presets.ts` builds its swatches. */
export function demoAccent(name: AccentName): { ink: Pair; tint: Pair } {
  const [ink, tint] = MOSAIC_INKS[name];
  return { ink: [ink, mix(ink, '#ffffff', 0.62)], tint: [tint, mix(ink, '#1d1d1c', 0.24)] };
}
const TEXT: Pair = ['#1f1f1d', '#ecebe8'];
const PAPER: Pair = ['#ffffff', '#262624'];
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const luminance = (c: string): number => {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const n = parseInt(c.slice(i, i + 2), 16) / 255;
    return n <= 0.03928 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: string, b: string): number => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};
/** Moves `fill` toward `toward` until `text` on it reaches 4.5:1, so solid accent labels stay legible. */
const legibleFill = (fill: string, text: string, toward: string): string => {
  let out = fill;
  for (let i = 0; i < 20 && contrast(out, text) < 4.5; i++) out = mix(out, toward, 0.94);
  return out;
};
const ld = (p: Pair) => `light-dark(${p[0]},${p[1]})`;

export type AccentName = keyof typeof MOSAIC_INKS;

export interface CellSpec {
  id: string;
  label: string;
  style: string;
  x: number;
  y: number;
  w: number;
  h: number;
  parent?: string;
  link?: string;
}

export interface EdgeOptions {
  label?: string;
  /** Label position along the edge, -1 (source) to 1 (target). */
  at?: number;
  /** Label offset in pixels from its place on the line. */
  offset?: [number, number];
  /** Puts the label beside the line instead of on it; wins over `offset`. */
  side?: 'above' | 'below' | 'left' | 'right';
  points?: [number, number][];
  parent?: string;
}

/** Shapes, connectors and text for one diagram with one accent. */
export function diagramKit(accent: AccentName) {
  const sw = demoAccent(accent);
  const INK = ld(TEXT);
  const MUTED = ld(['#6b6a65', '#a8a7a1']);
  const LINE = ld(['#9a9994', '#7f7e78']);
  const HAIR = ld(['#d9d8d3', '#44433f']);
  const CARD = ld(PAPER);
  const MIST = ld(['#f1f0ec', '#2b2b29']);
  const A = ld(sw.ink);
  const AT = ld(sw.tint);
  const ON_A = ld(['#ffffff', '#151514']);
  const FILL = ld([legibleFill(sw.ink[0], '#ffffff', '#000000'), legibleFill(sw.ink[1], '#151514', '#ffffff')]);

  const BASE = 'whiteSpace=wrap;html=1;fontSize=15;';
  const box = (fill: string, stroke: string, width: number, extra: string) =>
    `rounded=1;arcSize=16;absoluteArcSize=1;${BASE}spacingLeft=6;spacingRight=6;fillColor=${fill};strokeColor=${stroke};strokeWidth=${width};fontColor=${INK};${extra}`;

  const s = {
    INK, MUTED, LINE, HAIR, CARD, MIST, A, AT, ON_A, FILL,
    /** Small caps line above the title, in the accent. */
    eyebrow: `text;html=1;align=left;verticalAlign=middle;fontSize=12;fontStyle=1;fontColor=${A};strokeColor=none;fillColor=none;spacing=0;`,
    title: `text;html=1;align=left;verticalAlign=middle;fontSize=28;fontStyle=1;fontColor=${INK};strokeColor=none;fillColor=none;spacing=0;`,
    subtitle: `text;html=1;align=left;verticalAlign=top;whiteSpace=wrap;fontSize=15;fontColor=${MUTED};strokeColor=none;fillColor=none;spacing=0;`,
    text: (extra = '') => `text;html=1;align=left;verticalAlign=middle;whiteSpace=wrap;fontSize=14;fontColor=${INK};strokeColor=none;fillColor=none;${extra}`,
    note: (extra = '') => `text;html=1;align=left;verticalAlign=top;whiteSpace=wrap;fontSize=13;fontColor=${MUTED};strokeColor=none;fillColor=none;${extra}`,
    /** A neutral step. */
    card: (extra = '') => box(CARD, HAIR, 1, extra),
    /** A step on the primary path. */
    key: (extra = '') => box(AT, A, 1.5, extra),
    /** The start, the end or the one shape everything points at. */
    solid: (extra = '') => `rounded=1;arcSize=16;absoluteArcSize=1;${BASE}fillColor=${FILL};strokeColor=none;fontColor=${ON_A};fontStyle=1;${extra}`,
    pill: (h: number, extra = '') => `rounded=1;arcSize=${h};absoluteArcSize=1;${BASE}spacingLeft=8;spacingRight=8;fillColor=${FILL};strokeColor=none;fontColor=${ON_A};fontStyle=1;${extra}`,
    /** An optional or outside step. */
    ghost: (extra = '') => box('none', LINE, 1, `dashed=1;dashPattern=4 3;fontColor=${MUTED};${extra}`),
    decision: (extra = '') => `rhombus;${BASE}fontSize=14;fillColor=${AT};strokeColor=${A};strokeWidth=1.5;fontColor=${INK};${extra}`,
    /** A quiet group: the text color at low opacity, so it suits every canvas. */
    group: (extra = '') =>
      `rounded=1;arcSize=24;absoluteArcSize=1;html=1;whiteSpace=wrap;container=1;collapsible=0;fillColor=${INK};fillOpacity=5;strokeColor=none;verticalAlign=top;align=left;spacingLeft=16;spacingTop=8;fontSize=12;fontStyle=1;fontColor=${MUTED};${extra}`,
    accentGroup: (extra = '') =>
      `rounded=1;arcSize=24;absoluteArcSize=1;html=1;whiteSpace=wrap;container=1;collapsible=0;fillColor=${A};fillOpacity=8;strokeColor=${A};strokeOpacity=35;dashed=1;dashPattern=4 4;verticalAlign=top;align=left;spacingLeft=16;spacingTop=8;fontSize=12;fontStyle=1;fontColor=${A};${extra}`,
    cylinder: (fill: string, stroke: string, extra = '') => `shape=cylinder3;boundedLbl=1;backgroundOutline=1;size=10;${BASE}fillColor=${fill};strokeColor=${stroke};strokeWidth=1.5;fontColor=${INK};${extra}`,
    avatar: `ellipse;html=1;fillColor=${AT};strokeColor=none;fontColor=${A};fontStyle=1;fontSize=12;`,
    edge: (extra = '') =>
      `edgeStyle=orthogonalEdgeStyle;rounded=1;arcSize=24;orthogonalLoop=1;jettySize=auto;html=1;endArrow=blockThin;endFill=1;endSize=5;strokeWidth=1.5;strokeColor=${LINE};fontSize=13;fontColor=${MUTED};labelBackgroundColor=${CARD};labelBorderColor=${HAIR};labelPadding=3;${extra}`,
    primary: (extra = '') =>
      `edgeStyle=orthogonalEdgeStyle;rounded=1;arcSize=24;orthogonalLoop=1;jettySize=auto;html=1;endArrow=blockThin;endFill=1;endSize=5;strokeWidth=2;strokeColor=${A};fontSize=13;fontStyle=1;fontColor=${A};labelBackgroundColor=${CARD};labelBorderColor=${HAIR};labelPadding=3;${extra}`,
  };

  const v = (c: CellSpec): string => {
    const geo = `<mxGeometry x="${c.x}" y="${c.y}" width="${c.w}" height="${c.h}" as="geometry"/>`;
    const parent = c.parent ?? '1';
    if (c.link) {
      return `<object id="${c.id}" label="${esc(c.label)}" link="${esc(c.link)}"><mxCell style="${esc(c.style)}" vertex="1" parent="${parent}">${geo}</mxCell></object>`;
    }
    return `<mxCell id="${c.id}" value="${esc(c.label)}" style="${esc(c.style)}" vertex="1" parent="${parent}">${geo}</mxCell>`;
  };

  const e = (id: string, source: string, target: string, style: string, o: EdgeOptions = {}): string => {
    const pts = o.points?.length ? `<Array as="points">${o.points.map(([x, y]) => `<mxPoint x="${x}" y="${y}"/>`).join('')}</Array>` : '';
    // A label chip is about 7 px per character plus padding and 22 px tall at 13 px.
    const half = ((o.label ?? '').length * 7.2 + 12) / 2 + 6;
    const offset = o.side ? { above: [0, -17], below: [0, 17], left: [-half, 0], right: [half, 0] }[o.side] : o.offset;
    const off = offset ? `<mxPoint x="${offset[0]}" y="${offset[1]}" as="offset"/>` : '';
    const at = o.at === undefined ? '' : ` x="${o.at}"`;
    const inner = pts || off ? `<mxGeometry${at} relative="1" as="geometry">${pts}${off}</mxGeometry>` : `<mxGeometry${at} relative="1" as="geometry"/>`;
    return `<mxCell id="${id}" value="${esc(o.label ?? '')}" style="${esc(style)}" edge="1" parent="${o.parent ?? '1'}" source="${source}" target="${target}">${inner}</mxCell>`;
  };

  /** Eyebrow, title and subtitle at the top left. */
  const heading = (kicker: string, title: string, subtitle: string, width = 740): string[] => [
    v({ id: 'eyebrow', label: kicker.toUpperCase(), style: s.eyebrow, x: 40, y: 40, w: 360, h: 20 }),
    v({ id: 'title', label: title, style: s.title, x: 40, y: 62, w: width, h: 38 }),
    v({ id: 'subtitle', label: subtitle, style: s.subtitle, x: 40, y: 106, w: width, h: 24 }),
  ];

  return { s, v, e, heading };
}

/** A page. `layers` adds named layers above the default one; their cells use the layer id as parent. */
export function diagramPage(id: string, name: string, cells: string[], layers: { id: string; name: string; cells: string[] }[] = []): string {
  const extra = layers.map((l) => [`<mxCell id="${l.id}" value="${esc(l.name)}" parent="0"/>`, ...l.cells]).flat();
  return `  <diagram id="${id}" name="${esc(name)}">
    <mxGraphModel dx="1100" dy="700" grid="1" gridSize="10" guides="1" tooltips="1" connect="1" arrows="1" fold="1" page="0" pageScale="1" math="0" shadow="0">
      <root>
        <mxCell id="0"/>
        <mxCell id="1" value="Diagram" parent="0"/>
${[...cells, ...extra].map((c) => `        ${c}`).join('\n')}
      </root>
    </mxGraphModel>
  </diagram>`;
}

export const diagramFile = (pages: string[]): string => `<mxfile host="Tessera">\n${pages.join('\n')}\n</mxfile>\n`;


/** Flowchart with two decisions: from an empty roof to the first seed swap, plus the kiosk loop. */
function workflow(): string {
  const { s, v, e, heading } = diagramKit('Celadon');
  const plan = [
    ...heading('Workflow', 'Rooftop garden, start to harvest', 'Two checks decide the path. Shapes with a note link open it on click.'),
    v({ id: 'roof', label: 'Pick a roof', style: s.pill(60), x: 40, y: 170, w: 140, h: 60 }),
    v({ id: 'tools', label: 'Check the tool shed', style: s.key(), x: 230, y: 170, w: 150, h: 60, link: '[[Tool shed inventory]]' }),
    v({ id: 'ready', label: 'Tools ready?', style: s.decision(), x: 430, y: 160, w: 120, h: 80 }),
    v({ id: 'borrow', label: 'Borrow from a neighbor', style: s.card(), x: 415, y: 300, w: 150, h: 60 }),
    v({ id: 'beds', label: 'Build the beds', style: s.key(), x: 610, y: 170, w: 150, h: 60, link: '[[Rooftop garden build]]' }),
    v({ id: 'barrels', label: 'Install rain barrels', style: s.key(), x: 610, y: 430, w: 150, h: 60, link: '[[Rain barrel install]]' }),
    v({ id: 'spare', label: 'Seed to spare?', style: s.decision(), x: 430, y: 420, w: 120, h: 80 }),
    v({ id: 'swap', label: 'Bring it to the swap', style: s.pill(60), x: 200, y: 430, w: 180, h: 60, link: '[[Seed swap event]]' }),
    v({ id: 'save', label: 'Save it for spring', style: s.ghost(), x: 415, y: 560, w: 150, h: 50 }),
    e('f1', 'roof', 'tools', s.primary()),
    e('f2', 'tools', 'ready', s.primary()),
    e('f3', 'ready', 'beds', s.primary(), { label: 'yes', side: 'above' }),
    e('f4', 'ready', 'borrow', s.edge(), { label: 'no', side: 'right' }),
    e('f5', 'borrow', 'tools', s.edge('exitX=0;exitY=0.5;entryX=0.5;entryY=1;')),
    e('f6', 'beds', 'barrels', s.primary(), { label: 'after rain', side: 'left' }),
    e('f7', 'barrels', 'spare', s.primary()),
    e('f8', 'spare', 'swap', s.primary(), { label: 'yes', side: 'above' }),
    e('f9', 'spare', 'save', s.edge(), { label: 'not yet', side: 'right' }),
  ];
  const kiosk = [
    ...heading('Workflow', 'Library kiosk', 'How a donated book reaches a reader, and the zine rides along.'),
    v({ id: 'donate', label: 'Neighbor donates a book', style: s.pill(60), x: 40, y: 170, w: 150, h: 60 }),
    v({ id: 'kiosk', label: 'Library kiosk', style: s.key(), x: 250, y: 170, w: 150, h: 60, link: '[[Community library kiosk]]' }),
    v({ id: 'zine', label: 'Map zine', style: s.key(), x: 460, y: 170, w: 150, h: 60, link: '[[Neighborhood map zine]]' }),
    v({ id: 'reader', label: 'Someone takes both home', style: s.pill(60), x: 670, y: 170, w: 150, h: 60 }),
    e('k1', 'donate', 'kiosk', s.primary()),
    e('k2', 'kiosk', 'zine', s.primary(), { label: 'stocks', side: 'above' }),
    e('k3', 'zine', 'reader', s.primary()),
  ];
  return diagramFile([diagramPage('garden-plan', 'Build plan', plan), diagramPage('garden-kiosk', 'Library kiosk', kiosk)]);
}

/** System architecture: the volunteer sign-up app behind the seed swap and the kiosk, with a notes layer. */
function architecture(): string {
  const { s, v, e, heading } = diagramKit('Cobalt');
  const node = (id: string, label: string, parent: string, y: number, key = false, link?: string, extra = '') =>
    v({ id, label, style: key ? s.key(extra) : s.card(extra), x: 15, y, w: 135, h: 52, parent, link });
  const col = (id: string, label: string, x: number) => v({ id, label: label.toUpperCase(), style: s.group(), x, y: 160, w: 165, h: 320 });
  const cells = [
    ...heading('Architecture', 'Swap desk volunteer sign-up', 'From the flyer to the reminder text. The colored path is a neighbor signing up for a shift.'),
    col('z-clients', 'Clients', 40),
    node('phone', 'Phone browser', 'z-clients', 50, true),
    node('flyer', 'QR code on the map zine', 'z-clients', 140, false, '[[Neighborhood map zine]]'),
    node('tablet', 'Kiosk tablet', 'z-clients', 230, false, '[[Community library kiosk]]'),
    col('z-edge', 'Edge', 240),
    node('site', 'Static site', 'z-edge', 50, true),
    node('gateway', 'API gateway', 'z-edge', 230, true),
    col('z-svc', 'Services', 440),
    node('signup', 'Sign-up service', 'z-svc', 50, true, '[[Seed swap event]]'),
    node('reminder', 'Reminder worker', 'z-svc', 140),
    node('tiles', 'Map tiles', 'z-svc', 230, false, '[[Neighborhood map zine]]'),
    col('z-data', 'Data', 640),
    v({ id: 'db', label: 'Volunteers', style: s.cylinder(s.AT, s.A), x: 40, y: 40, w: 110, h: 72, parent: 'z-data' }),
    node('queue', 'Text queue', 'z-data', 140, false, undefined, 'shape=process;size=0.1;rounded=0;'),
    e('a1', 'phone', 'site', s.primary()),
    e('a2', 'flyer', 'site', s.edge('dashed=1;dashPattern=4 3;exitX=1;exitY=0.5;entryX=0;entryY=0.75;')),
    e('a3', 'tablet', 'gateway', s.edge()),
    e('a4', 'site', 'gateway', s.primary(), { label: 'fetch', side: 'right' }),
    e('a5', 'gateway', 'signup', s.primary('exitX=1;exitY=0.25;entryX=0;entryY=0.5;')),
    e('a6', 'gateway', 'tiles', s.edge('exitX=1;exitY=0.5;')),
    e('a7', 'signup', 'db', s.primary(), { label: 'writes', side: 'above' }),
    e('a8', 'signup', 'reminder', s.edge(), { label: 'schedules', side: 'left' }),
    e('a9', 'reminder', 'queue', s.edge(), { label: '6 pm', side: 'above' }),
  ];
  const note = s.note(`fillColor=${s.MIST};strokeColor=${s.HAIR};rounded=1;arcSize=12;absoluteArcSize=1;spacingLeft=12;spacingRight=12;spacingTop=8;fontSize=14;`);
  const notes = [
    v({ id: 'n1', label: '<b>Reminder worker</b><br>Texts go out at 6 pm the evening before a shift.', style: note, x: 440, y: 500, w: 165, h: 100, parent: 'notes' }),
    v({ id: 'n2', label: '<b>Volunteers</b><br>No accounts. A phone number is the only thing stored.', style: note, x: 640, y: 500, w: 165, h: 100, parent: 'notes' }),
  ];
  return diagramFile([diagramPage('arch', 'Architecture', cells, [{ id: 'notes', name: 'Notes', cells: notes }])]);
}

/** Swimlane process: one seed swap Saturday across neighbors, the hall desk and volunteers. */
function swimlane(): string {
  const { s, v, e, heading } = diagramKit('Ochre');
  const lane = (id: string, label: string, y: number) =>
    v({ id, label, style: `swimlane;horizontal=0;startSize=44;html=1;whiteSpace=wrap;container=1;collapsible=0;fillColor=${s.MIST};swimlaneFillColor=none;strokeColor=${s.HAIR};strokeWidth=1;fontColor=${s.INK};fontStyle=1;fontSize=14;rounded=0;`, x: 40, y, w: 780, h: 120 });
  const COL = (i: number) => 60 + i * 118;
  const step = (id: string, label: string, col: number, parent: string, key: boolean, link?: string) =>
    v({ id, label, style: key ? s.key('fontSize=14;') : s.card('fontSize=14;'), x: COL(col), y: 30, w: 104, h: 60, parent, link });
  const pill = (id: string, label: string, col: number, link?: string) =>
    v({ id, label, style: s.pill(60, 'fontSize=14;'), x: COL(col), y: 30, w: 104, h: 60, parent: 'l-neighbors', link });
  const cells = [
    ...heading('Swimlane', 'Seed swap Saturday', 'Who does what between doors open and the last packet out.'),
    lane('l-neighbors', 'Neighbors', 160),
    lane('l-desk', 'Hall desk', 280),
    lane('l-vol', 'Volunteers', 400),
    pill('arrive', 'Arrive with seeds', 0, '[[Seed swap event]]'),
    step('checkin', 'Check in the seeds', 1, 'l-desk', true),
    v({ id: 'labeled', label: 'Labeled?', style: s.decision(), x: COL(2) + 2, y: 20, w: 100, h: 80, parent: 'l-desk' }),
    step('label', 'Write a label', 2, 'l-vol', false),
    step('sort', 'Sort onto tables', 3, 'l-vol', true),
    step('pick', 'Pick seeds to take', 4, 'l-neighbors', true, '[[Rooftop garden build]]'),
    pill('leave', 'Leave with a packet', 5),
    step('tally', 'Tally the swaps', 5, 'l-desk', false, '[[Projects Overview]]'),
    e('s1', 'arrive', 'checkin', s.primary('exitX=0.5;exitY=1;entryX=0;entryY=0.5;')),
    e('s2', 'checkin', 'labeled', s.primary()),
    e('s3', 'labeled', 'label', s.edge(), { label: 'no', side: 'right' }),
    e('s4', 'labeled', 'sort', s.primary('exitX=1;exitY=0.5;entryX=0.5;entryY=0;'), { label: 'yes', at: -0.55, side: 'above' }),
    e('s5', 'label', 'sort', s.edge()),
    e('s6', 'sort', 'pick', s.primary('exitX=1;exitY=0.5;entryX=0.5;entryY=1;')),
    e('s7', 'pick', 'leave', s.primary()),
    e('s8', 'leave', 'tally', s.edge('dashed=1;dashPattern=4 3;'), { label: 'on the way out', at: 0.5, side: 'left' }),
  ];
  return diagramFile([diagramPage('swap-day', 'Seed swap day', cells)]);
}

/** Roadmap across eight weeks, plus an org chart of the crew on a second page. */
function roadmap(): string {
  const { s, v, e, heading } = diagramKit('Rose');
  const weeks = ['Nov 17', 'Nov 24', 'Dec 1', 'Dec 8', 'Dec 15', 'Dec 22', 'Dec 29', 'Jan 5'];
  const NAME = 186;
  const W = 72;
  const ROW = 48;
  const TOP = 44;
  const rows: { id: string; name: string; from: number; to: number; status: 'done' | 'active' | 'late' | 'planned' | 'milestone'; note: string }[] = [
    { id: 'shed', name: 'Tool shed inventory', from: 0, to: 0, status: 'done', note: 'Done' },
    { id: 'barrel', name: 'Rain barrel install', from: 0, to: 1, status: 'done', note: 'Done' },
    { id: 'zine', name: 'Neighborhood map zine', from: 0, to: 2, status: 'late', note: 'Overdue' },
    { id: 'garden', name: 'Rooftop garden build', from: 1, to: 4, status: 'active', note: 'In progress' },
    { id: 'swap', name: 'Seed swap event', from: 3, to: 3, status: 'milestone', note: 'Saturday' },
    { id: 'kiosk', name: 'Community library kiosk', from: 3, to: 7, status: 'planned', note: 'Planned' },
  ];
  const frameW = NAME + weeks.length * W + 14;
  const frameH = TOP + rows.length * ROW + 14;
  const barBase = 'rounded=1;arcSize=28;absoluteArcSize=1;html=1;fontSize=13;align=left;spacingLeft=10;';
  const bar = (status: string) => {
    switch (status) {
      case 'done': return `${barBase}fillColor=${s.MIST};strokeColor=${s.HAIR};fontColor=${s.MUTED};`;
      case 'late': return `${barBase}fillColor=none;strokeColor=${s.INK};strokeWidth=1.5;dashed=1;dashPattern=3 3;fontColor=${s.INK};fontStyle=1;`;
      case 'active': return s.pill(28, 'fontSize=13;align=left;spacingLeft=10;');
      default: return `${barBase}fillColor=${s.AT};strokeColor=${s.A};strokeWidth=1;fontColor=${s.INK};`;
    }
  };
  const NOW = 3;
  const header = weeks.map((w, i) =>
    v({ id: `wk${i}`, label: w, style: `text;html=1;align=center;verticalAlign=middle;fontSize=13;fontColor=${i === NOW ? s.A : s.MUTED};${i === NOW ? 'fontStyle=1;' : ''}strokeColor=none;fillColor=none;`, x: NAME + i * W, y: 10, w: W, h: 24, parent: 'chart' }));
  const stripes = rows.map((r, i) =>
    v({ id: `row-${r.id}`, label: '', style: `rounded=0;html=1;strokeColor=none;fillColor=${s.INK};fillOpacity=${i % 2 ? 0 : 4};`, x: 0, y: TOP + i * ROW, w: frameW, h: ROW, parent: 'chart' }));
  const body = rows.flatMap((r, i) => {
    const y = TOP + i * ROW;
    const out = [v({ id: `name-${r.id}`, label: r.name, style: s.text('spacingLeft=16;'), x: 0, y, w: NAME - 6, h: ROW, parent: 'chart', link: `[[${r.name}]]` })];
    if (r.status === 'milestone') {
      const cx = NAME + r.from * W + W / 2;
      out.push(v({ id: `bar-${r.id}`, label: '', style: `rhombus;html=1;fillColor=${s.A};strokeColor=${s.CARD};strokeWidth=2;`, x: cx - 12, y: y + 12, w: 24, h: 24, parent: 'chart' }));
      out.push(v({ id: `tag-${r.id}`, label: r.note, style: s.text(`fontSize=13;fontStyle=1;fontColor=${s.A};`), x: cx + 18, y: y + 12, w: 80, h: 24, parent: 'chart' }));
    } else {
      out.push(v({ id: `bar-${r.id}`, label: r.note, style: bar(r.status), x: NAME + r.from * W + 4, y: y + 10, w: (r.to - r.from + 1) * W - 8, h: 28, parent: 'chart' }));
    }
    return out;
  });
  const today = NAME + (NOW + 0.5) * W;
  const LY = 150 + frameH + 26;
  const legend = (id: string, label: string, style: string, x: number, w = 28, h = 14) => [
    v({ id: `lg-${id}`, label: '', style, x, y: LY + (14 - h) / 2, w, h }),
    v({ id: `lt-${id}`, label, style: s.note('verticalAlign=middle;'), x: x + w + 8, y: LY - 4, w: label.length * 8 + 6, h: 22 }),
  ];
  const cells = [
    ...heading('Roadmap', 'Community projects, eight weeks', 'Six projects on one timeline. Click a project name to open its note.'),
    v({ id: 'chart', label: '', style: `rounded=1;arcSize=20;absoluteArcSize=1;html=1;container=1;collapsible=0;fillColor=${s.CARD};strokeColor=${s.HAIR};strokeWidth=1;`, x: 40, y: 150, w: frameW, h: frameH }),
    ...header,
    ...stripes,
    v({ id: 'today', label: '', style: `line;direction=south;html=1;strokeWidth=2;strokeColor=${s.A};`, x: today - 5, y: TOP - 4, w: 10, h: rows.length * ROW + 8, parent: 'chart' }),
    ...body,
    ...legend('done', 'Done', bar('done'), 40),
    ...legend('active', 'In progress', bar('active'), 160),
    ...legend('planned', 'Planned', bar('planned'), 300),
    ...legend('late', 'Overdue', bar('late'), 420),
    ...legend('today', 'This week', `line;direction=south;html=1;strokeWidth=2;strokeColor=${s.A};`, 540, 10, 20),
  ];

  const person = (id: string, initials: string, name: string, role: string, x: number) => [
    v({ id, label: `<b>${name}</b><br><span style="font-size:13px">${role}</span>`, style: s.card('container=1;collapsible=0;align=left;spacingLeft=66;'), x, y: 250, w: 230, h: 68 }),
    v({ id: `${id}-av`, label: initials, style: s.avatar, x: 14, y: 14, w: 40, h: 40, parent: id }),
  ];
  const proj = (id: string, name: string, x: number, y: number) =>
    v({ id, label: name, style: s.key('fontSize=14;align=left;spacingLeft=14;'), x, y, w: 190, h: 40, link: `[[${name}]]` });
  // A spine down the left of each card, with a short branch into each project.
  const branch = (id: string, from: string, to: string, x: number, y: number) =>
    e(id, from, to, s.edge('edgeStyle=none;rounded=0;exitX=0;exitY=1;exitDx=20;exitDy=0;entryX=0;entryY=0.5;endSize=4;'), { points: [[x + 20, y + 20]] });
  const crew = [
    ...heading('Org chart', 'Garden crew', 'Who owns which project. Click a project to open its note.'),
    v({ id: 'root', label: 'Neighborhood crew', style: s.pill(48), x: 325, y: 160, w: 200, h: 48 }),
    ...person('mira', 'MO', 'Mira Okafor', 'Build lead', 40),
    ...person('tomas', 'TL', 'Tomas Lindqvist', 'Kiosk and tools', 310),
    ...person('priya', 'PR', 'Priya Raman', 'Events and print', 580),
    e('c1', 'root', 'mira', s.edge('edgeStyle=elbowEdgeStyle;elbow=vertical;endArrow=none;')),
    e('c2', 'root', 'tomas', s.edge('edgeStyle=elbowEdgeStyle;elbow=vertical;endArrow=none;')),
    e('c3', 'root', 'priya', s.edge('edgeStyle=elbowEdgeStyle;elbow=vertical;endArrow=none;')),
    proj('p-garden', 'Rooftop garden build', 80, 360),
    proj('p-barrel', 'Rain barrel install', 80, 420),
    proj('p-kiosk', 'Community library kiosk', 350, 360),
    proj('p-shed', 'Tool shed inventory', 350, 420),
    proj('p-swap', 'Seed swap event', 620, 360),
    proj('p-zine', 'Neighborhood map zine', 620, 420),
    branch('b1', 'mira', 'p-garden', 40, 360),
    branch('b2', 'mira', 'p-barrel', 40, 420),
    branch('b3', 'tomas', 'p-kiosk', 310, 360),
    branch('b4', 'tomas', 'p-shed', 310, 420),
    branch('b5', 'priya', 'p-swap', 580, 360),
    branch('b6', 'priya', 'p-zine', 580, 420),
  ];
  return diagramFile([diagramPage('roadmap', 'Roadmap', cells), diagramPage('crew', 'Crew', crew)]);
}

/** Entity relationship model of the shared tool library. */
function toolData(): string {
  const { s, v, e, heading } = diagramKit('Aubergine');
  const ROW = 30;
  const HEAD = 40;
  const W = 190;
  const entity = (id: string, name: string, x: number, y: number, fields: [string, string][], key: boolean, link?: string) => {
    const head = key ? `fillColor=${s.FILL};fontColor=${s.ON_A};` : `fillColor=${s.MIST};fontColor=${s.INK};`;
    const out = [
      v({
        id,
        label: name,
        style: `swimlane;childLayout=stackLayout;horizontal=1;startSize=${HEAD};horizontalStack=0;resizeParent=1;resizeParentMax=0;resizeLast=0;collapsible=0;marginBottom=0;rounded=1;arcSize=14;absoluteArcSize=1;html=1;${head}swimlaneFillColor=${s.CARD};strokeColor=${key ? s.A : s.HAIR};strokeWidth=${key ? 1.5 : 1};fontStyle=1;fontSize=15;`,
        x, y, w: W, h: HEAD + fields.length * ROW, link,
      }),
    ];
    fields.forEach(([field, tag], i) =>
      out.push(v({
        id: `${id}-${field}`,
        label: `<span style="display:inline-block;width:32px;font-size:13px;opacity:0.7">${tag}</span>${field}`,
        style: `text;html=1;strokeColor=none;fillColor=none;align=left;verticalAlign=middle;spacingLeft=12;spacingRight=10;overflow=hidden;points=[[0,0.5],[1,0.5]];portConstraint=eastwest;rotatable=0;whiteSpace=wrap;fontSize=14;fontFamily=Menlo,Courier New,monospace;fontColor=${s.INK};${tag === 'PK' ? 'fontStyle=1;' : ''}`,
        x: 0, y: HEAD + i * ROW, w: W, h: ROW, parent: id,
      })));
    return out;
  };
  const rel = (id: string, from: string, to: string, end: string, label: string, side: 'above' | 'left' | 'right') =>
    e(id, from, to, s.edge(`rounded=0;exitX=1;exitY=0.5;exitDx=0;exitDy=0;entryX=0;entryY=0.5;entryDx=0;entryDy=0;startArrow=ERmandOne;endArrow=${end};startFill=0;endFill=0;startSize=10;endSize=10;`), { label, side });
  const cells = [
    ...heading('Data model', 'Tool library data', 'What the shed sign-out sheet becomes once it moves off paper. A loan ties a member to a tool.'),
    ...entity('member', 'Member', 40, 230, [['id', 'PK'], ['name', ''], ['phone', ''], ['joined_on', '']], false),
    ...entity('loan', 'Loan', 335, 170, [['id', 'PK'], ['tool_id', 'FK'], ['member_id', 'FK'], ['out_on', ''], ['due_on', ''], ['returned_on', '']], true),
    ...entity('tool', 'Tool', 630, 200, [['id', 'PK'], ['name', ''], ['condition', ''], ['shed_id', 'FK']], false, '[[Tool shed inventory]]'),
    ...entity('shed', 'Shed', 335, 450, [['id', 'PK'], ['location', ''], ['key_holder_id', 'FK']], false, '[[Tool shed inventory]]'),
    rel('r1', 'member-id', 'loan-member_id', 'ERmany', 'borrows', 'above'),
    e('r2', 'tool-id', 'loan-tool_id', s.edge('rounded=0;exitX=0;exitY=0.5;exitDx=0;exitDy=0;entryX=1;entryY=0.5;entryDx=0;entryDy=0;startArrow=ERmandOne;endArrow=ERmany;startFill=0;endFill=0;startSize=10;endSize=10;'), { label: 'lent in', side: 'above' }),
    rel('r3', 'shed-id', 'tool-shed_id', 'ERmany', 'holds', 'right'),
    rel('r4', 'member-id', 'shed-key_holder_id', 'ERzeroToMany', 'keeps keys', 'left'),
    v({ id: 'key', label: '<b>PK</b> primary key &nbsp; <b>FK</b> foreign key &nbsp; A bar is one, a crow\'s foot is many', style: s.note('verticalAlign=middle;fontSize=14;'), x: 40, y: 620, w: 640, h: 24 }),
  ];
  return diagramFile([diagramPage('er', 'Data model', cells)]);
}

/** Network on a floor plan: rooftop sensors to the hall tablet without any cloud account. */
function network(): string {
  const { s, v, e, heading } = diagramKit('Verdigris');
  const bed = (id: string, label: string, y: number) => [
    v({ id, label: `<b>${label}</b><br><span style="font-size:13px">moisture</span>`, style: s.card('container=1;collapsible=0;align=left;spacingLeft=14;fontSize=14;'), x: 20, y, w: 160, h: 70, parent: 'z-roof' }),
    v({ id: `${id}-s`, label: '', style: `ellipse;html=1;fillColor=${s.AT};strokeColor=${s.A};strokeWidth=2;`, x: 120, y: 23, w: 24, h: 24, parent: id }),
  ];
  const device = (id: string, label: string, parent: string, x: number, y: number, key = false, link?: string) =>
    v({ id, label, style: key ? s.key('fontSize=14;') : s.card('fontSize=14;'), x, y, w: 130, h: 56, parent, link });
  const radio = (id: string, from: string) => e(id, from, 'lora', s.edge(`edgeStyle=none;rounded=0;dashed=1;dashPattern=1 4;strokeWidth=2.5;strokeColor=${s.A};endArrow=none;`));
  const LY = 548;
  const legend = (id: string, label: string, style: string, x: number) => [
    v({ id: `lg-${id}`, label: '', style, x, y: LY + 2, w: 40, h: 10 }),
    v({ id: `lt-${id}`, label, style: s.note('verticalAlign=middle;'), x: x + 48, y: LY - 4, w: label.length * 8 + 6, h: 22 }),
  ];
  const cells = [
    ...heading('Network', 'Garden sensor network', 'Soil and water readings travel from the roof to the hall tablet. Nothing leaves the building.'),
    v({ id: 'z-roof', label: 'ROOF', style: s.group(), x: 40, y: 160, w: 370, h: 350, link: '[[Rooftop garden build]]' }),
    ...bed('bed1', 'Bed 1', 50),
    ...bed('bed2', 'Bed 2', 150),
    ...bed('bed3', 'Bed 3', 250),
    v({ id: 'barrel', label: 'Barrel level', style: s.cylinder(s.CARD, s.HAIR, 'strokeWidth=1;fontSize=14;'), x: 230, y: 250, w: 110, h: 80, parent: 'z-roof', link: '[[Rain barrel install]]' }),
    device('lora', 'Radio gateway', 'z-roof', 220, 100, true),
    v({ id: 'z-closet', label: 'STAIRWELL CLOSET', style: s.group(), x: 450, y: 160, w: 160, h: 350 }),
    device('router', 'Wi-Fi router', 'z-closet', 15, 100, true),
    device('hub', 'Pi hub<br><span style="font-size:13px">stores readings</span>', 'z-closet', 15, 240),
    v({ id: 'z-hall', label: 'COMMUNITY HALL', style: s.group(), x: 650, y: 160, w: 160, h: 200 }),
    device('tablet', 'Hall tablet', 'z-hall', 15, 100, true, '[[Community library kiosk]]'),
    v({ id: 'weather', label: 'Weather feed<br><span style="font-size:13px">optional</span>', style: s.ghost('ellipse;shape=cloud;fontSize=14;'), x: 660, y: 380, w: 150, h: 96 }),
    radio('w1', 'bed1-s'),
    radio('w2', 'bed2-s'),
    radio('w3', 'bed3-s'),
    radio('w4', 'barrel'),
    e('c1', 'lora', 'router', s.primary('endArrow=none;')),
    e('c2', 'router', 'hub', s.edge('endArrow=none;')),
    e('c3', 'router', 'tablet', s.primary('dashed=1;dashPattern=6 4;endArrow=none;')),
    e('c4', 'weather', 'hub', s.edge('dashed=1;dashPattern=4 3;exitX=0;exitY=0.5;entryX=1;entryY=0.5;'), { label: 'hourly', side: 'above' }),
    ...legend('radio', 'Radio, 868 MHz', `line;html=1;strokeWidth=2.5;dashed=1;dashPattern=1 4;strokeColor=${s.A};`, 40),
    ...legend('wire', 'Cable', `line;html=1;strokeWidth=2;strokeColor=${s.A};`, 210),
    ...legend('wifi', 'Wi-Fi', `line;html=1;strokeWidth=2;dashed=1;dashPattern=6 4;strokeColor=${s.A};`, 340),
  ];
  return diagramFile([diagramPage('net', 'Network', cells)]);
}

/** Demo diagrams by vault path. The demo vault writes these after its own files. */
export function demoDiagramFiles(): Record<string, string> {
  return {
    'Diagrams/Garden workflow.drawio': workflow(),
    'Diagrams/Volunteer app architecture.drawio': architecture(),
    'Diagrams/Seed swap day.drawio': swimlane(),
    'Diagrams/Community roadmap.drawio': roadmap(),
    'Diagrams/Tool library data.drawio': toolData(),
    'Diagrams/Garden sensor network.drawio': network(),
  };
}

/**
 * Demo `.drawio` files for the demo vault. Every color is a `light-dark()` pair, which draw.io
 * reads natively, so each diagram looks deliberate in both schemes and in other draw.io editors.
 * Shapes link to demo notes with `[[Note]]`, so those notes list them in their backlinks.
 */

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const ld = (light: string, dark: string) => `light-dark(${light},${dark})`;

/** Each hue: light fill, dark fill, light stroke, dark stroke. */
const HUES = {
  blue: ['#e8effc', '#1d2a42', '#4b73c4', '#86a6e6'],
  green: ['#e5f3e8', '#1c3324', '#3d8b57', '#7cc495'],
  amber: ['#fcf0d9', '#3a2d14', '#bf8418', '#e5b65c'],
  rose: ['#fbe6e8', '#3d2125', '#c0505f', '#e88d9a'],
  violet: ['#eee8fb', '#2b2441', '#7657c2', '#ab95e8'],
  teal: ['#e0f3f1', '#163330', '#2f8a80', '#6cc7bb'],
  slate: ['#f1f2f4', '#23262b', '#69707d', '#9ba2ae'],
} as const;
type Hue = keyof typeof HUES;

const INK = ld('#1f2328', '#e9e7e4');
const MUTED = ld('#5d636e', '#a8adb6');
const fill = (h: Hue) => ld(HUES[h][0], HUES[h][1]);
const stroke = (h: Hue) => ld(HUES[h][2], HUES[h][3]);

const BASE = 'whiteSpace=wrap;html=1;fontSize=13;strokeWidth=1.5;';
/** A tinted card. */
const card = (h: Hue, extra = '') => `rounded=1;arcSize=10;absoluteArcSize=1;${BASE}fillColor=${fill(h)};strokeColor=${stroke(h)};fontColor=${INK};${extra}`;
/** A solid bar or badge in the hue's stroke color. */
const solid = (h: Hue, extra = '') => `rounded=1;arcSize=10;absoluteArcSize=1;${BASE}fillColor=${stroke(h)};strokeColor=none;fontColor=${ld('#ffffff', '#15171a')};fontStyle=1;${extra}`;
/** A dashed group frame with its title in the top left. */
const zone = (h: Hue, extra = '') =>
  `rounded=1;arcSize=16;absoluteArcSize=1;${BASE}container=1;collapsible=0;fillColor=${fill(h)};fillOpacity=55;strokeColor=${stroke(h)};dashed=1;dashPattern=5 4;strokeWidth=1;verticalAlign=top;align=left;spacingLeft=12;spacingTop=4;fontStyle=1;fontSize=12;fontColor=${stroke(h)};${extra}`;
const TITLE = `text;html=1;align=left;verticalAlign=middle;fontSize=20;fontStyle=1;fontColor=${INK};strokeColor=none;fillColor=none;`;
const CAPTION = `text;html=1;align=left;verticalAlign=top;whiteSpace=wrap;fontSize=12;fontColor=${MUTED};strokeColor=none;fillColor=none;`;
const line = (extra = '') =>
  `edgeStyle=orthogonalEdgeStyle;rounded=1;orthogonalLoop=1;html=1;endArrow=block;endFill=1;endSize=6;strokeWidth=1.5;strokeColor=${MUTED};fontColor=${MUTED};fontSize=11;labelBackgroundColor=default;${extra}`;

interface V {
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

function v(c: V): string {
  const geo = `<mxGeometry x="${c.x}" y="${c.y}" width="${c.w}" height="${c.h}" as="geometry"/>`;
  const parent = c.parent ?? '1';
  if (c.link) {
    return `<object id="${c.id}" label="${esc(c.label)}" link="${esc(c.link)}"><mxCell style="${esc(c.style)}" vertex="1" parent="${parent}">${geo}</mxCell></object>`;
  }
  return `<mxCell id="${c.id}" value="${esc(c.label)}" style="${esc(c.style)}" vertex="1" parent="${parent}">${geo}</mxCell>`;
}

function e(id: string, source: string, target: string, style = line(), label = '', points: [number, number][] = [], parent = '1'): string {
  const pts = points.length ? `<Array as="points">${points.map(([x, y]) => `<mxPoint x="${x}" y="${y}"/>`).join('')}</Array>` : '';
  return `<mxCell id="${id}" value="${esc(label)}" style="${esc(style)}" edge="1" parent="${parent}" source="${source}" target="${target}"><mxGeometry relative="1" as="geometry">${pts}</mxGeometry></mxCell>`;
}

/** A page. `layers` adds named layers above the default one; their cells use the layer id as parent. */
function page(id: string, name: string, cells: string[], layers: { id: string; name: string; cells: string[] }[] = []): string {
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

const file = (pages: string[]) => `<mxfile host="Tessera">\n${pages.join('\n')}\n</mxfile>\n`;

/** System architecture: the volunteer sign-up app behind the seed swap and the kiosk, with a notes layer. */
function architecture(): string {
  const node = (id: string, label: string, h: Hue, x: number, y: number, parent: string, link?: string, extra = '') =>
    v({ id, label, style: card(h, extra), x, y, w: 160, h: 56, parent, link });
  const cells = [
    v({ id: 'title', label: 'Swap desk: volunteer sign-up', style: TITLE, x: 40, y: 10, w: 520, h: 36 }),
    v({ id: 'sub', label: 'How a neighbor signs up for a seed swap shift, from the flyer to the reminder text.', style: CAPTION, x: 40, y: 44, w: 620, h: 24 }),
    v({ id: 'z-clients', label: 'Clients', style: zone('slate'), x: 40, y: 90, w: 200, h: 300 }),
    node('phone', 'Phone browser', 'slate', 20, 40, 'z-clients'),
    node('tablet', 'Kiosk tablet', 'slate', 20, 130, 'z-clients', '[[Community library kiosk]]'),
    node('flyer', 'QR code on the map zine', 'slate', 20, 220, 'z-clients', '[[Neighborhood map zine]]'),
    v({ id: 'z-edge', label: 'Edge', style: zone('blue'), x: 300, y: 90, w: 200, h: 300 }),
    node('site', 'Static site', 'blue', 20, 40, 'z-edge'),
    node('gateway', 'API gateway', 'blue', 20, 175, 'z-edge'),
    v({ id: 'z-svc', label: 'Services', style: zone('violet'), x: 560, y: 90, w: 200, h: 300 }),
    node('signup', 'Sign-up service', 'violet', 20, 40, 'z-svc', '[[Seed swap event]]'),
    node('reminder', 'Reminder worker', 'violet', 20, 130, 'z-svc'),
    node('tiles', 'Map tiles', 'violet', 20, 220, 'z-svc', '[[Neighborhood map zine]]'),
    v({ id: 'z-data', label: 'Data', style: zone('green'), x: 820, y: 90, w: 200, h: 300 }),
    v({ id: 'db', label: 'Volunteers', style: `shape=cylinder3;boundedLbl=1;backgroundOutline=1;size=10;${BASE}fillColor=${fill('green')};strokeColor=${stroke('green')};fontColor=${INK};`, x: 40, y: 34, w: 120, h: 76, parent: 'z-data' }),
    node('queue', 'Text queue', 'green', 20, 175, 'z-data', undefined, 'shape=process;size=0.08;rounded=0;'),
    e('a1', 'phone', 'site'),
    e('a2', 'flyer', 'site', line('dashed=1;'), 'scan'),
    e('a3', 'tablet', 'gateway'),
    e('a4', 'site', 'gateway', line(), 'fetch'),
    e('a5', 'gateway', 'signup'),
    e('a6', 'gateway', 'tiles'),
    e('a7', 'signup', 'db', line(), 'save shift'),
    e('a8', 'signup', 'queue', line('exitX=1;exitY=0.75;entryX=0;entryY=0.25;')),
    e('a9', 'queue', 'reminder', line('exitX=0;exitY=0.75;entryX=1;entryY=0.5;'), 'evening before'),
  ];
  const note = `shape=note;size=12;${BASE}fontSize=11;align=left;spacingLeft=8;fillColor=${fill('amber')};strokeColor=${stroke('amber')};fontColor=${INK};strokeWidth=1;`;
  const notes = [
    v({ id: 'n1', label: 'Reminder worker: texts go out at 6 pm the evening before a shift.', style: note, x: 560, y: 420, w: 200, h: 48, parent: 'notes' }),
    v({ id: 'n2', label: 'Volunteers: no accounts, a phone number is the only thing stored.', style: note, x: 820, y: 420, w: 200, h: 48, parent: 'notes' }),
  ];
  return file([page('arch', 'Architecture', cells, [{ id: 'notes', name: 'Notes', cells: notes }])]);
}

/** Swimlane process: one seed swap Saturday across neighbors, the hall desk and volunteers. */
function swimlane(): string {
  const lane = (id: string, label: string, h: Hue, y: number) =>
    v({ id, label, style: `swimlane;horizontal=0;startSize=36;${BASE}container=1;collapsible=0;fillColor=${fill(h)};swimlaneFillColor=${ld('#ffffff', '#17191c')};strokeColor=${stroke(h)};fontColor=${INK};fontStyle=1;strokeWidth=1;`, x: 40, y, w: 960, h: 130 });
  const step = (id: string, label: string, h: Hue, col: number, parent: string, link?: string) =>
    v({ id, label, style: card(h), x: 60 + col * 148, y: 37, w: 124, h: 56, parent, link });
  const pill = (id: string, label: string, h: Hue, col: number, parent: string, link?: string) =>
    v({ id, label, style: solid(h, 'arcSize=28;'), x: 60 + col * 148, y: 41, w: 124, h: 48, parent, link });
  const cells = [
    v({ id: 'title', label: 'Seed swap Saturday', style: TITLE, x: 40, y: 10, w: 520, h: 36 }),
    v({ id: 'sub', label: 'Who does what between doors open and the last packet out.', style: CAPTION, x: 40, y: 44, w: 620, h: 24 }),
    lane('l-neighbors', 'Neighbors', 'green', 80),
    lane('l-desk', 'Hall desk', 'amber', 210),
    lane('l-vol', 'Volunteers', 'blue', 340),
    pill('arrive', 'Arrive with seeds', 'green', 0, 'l-neighbors', '[[Seed swap event]]'),
    step('checkin', 'Check in the seeds', 'amber', 1, 'l-desk'),
    v({ id: 'labeled', label: 'Labeled?', style: `rhombus;${BASE}fillColor=${fill('amber')};strokeColor=${stroke('amber')};fontColor=${INK};`, x: 60 + 2 * 148 + 12, y: 25, w: 100, h: 80, parent: 'l-desk' }),
    step('label', 'Write a label', 'blue', 2, 'l-vol'),
    step('sort', 'Sort onto tables', 'blue', 3, 'l-vol'),
    step('pick', 'Pick seeds to take', 'green', 4, 'l-neighbors', '[[Rooftop garden build]]'),
    pill('leave', 'Leave with a packet', 'green', 5, 'l-neighbors'),
    step('tally', 'Tally the swaps', 'amber', 5, 'l-desk', '[[Projects Overview]]'),
    e('s1', 'arrive', 'checkin'),
    e('s2', 'checkin', 'labeled'),
    e('s3', 'labeled', 'label', line(), 'no'),
    e('s4', 'labeled', 'sort', line('exitX=1;exitY=0.5;'), 'yes'),
    e('s5', 'label', 'sort'),
    e('s6', 'sort', 'pick'),
    e('s7', 'pick', 'leave'),
    e('s8', 'leave', 'tally', line('dashed=1;'), 'on the way out'),
  ];
  return file([page('swap-day', 'Seed swap day', cells)]);
}

/** Roadmap across eight weeks, plus an org chart of the crew on a second page. */
function roadmap(): string {
  const weeks = ['2 wks ago', 'Last week', 'This week', 'Next week', 'In 2 wks', 'In 3 wks', 'In 4 wks', 'In 5 wks'];
  const X0 = 240;
  const W = 96;
  const rows: { id: string; name: string; hue: Hue; from: number; to: number; note: string; milestone?: boolean }[] = [
    { id: 'shed', name: 'Tool shed inventory', hue: 'green', from: 0, to: 0, note: 'Done' },
    { id: 'barrel', name: 'Rain barrel install', hue: 'green', from: 0, to: 1, note: 'Done' },
    { id: 'zine', name: 'Neighborhood map zine', hue: 'rose', from: 0, to: 2, note: 'Overdue' },
    { id: 'garden', name: 'Rooftop garden build', hue: 'blue', from: 1, to: 4, note: 'In progress' },
    { id: 'swap', name: 'Seed swap event', hue: 'amber', from: 3, to: 3, note: 'Saturday', milestone: true },
    { id: 'kiosk', name: 'Community library kiosk', hue: 'violet', from: 3, to: 7, note: 'Planned' },
  ];
  const header = weeks.map((w, i) =>
    v({ id: `wk${i}`, label: w, style: `text;html=1;align=center;verticalAlign=middle;fontSize=11;fontColor=${i === 2 ? stroke('blue') : MUTED};${i === 2 ? 'fontStyle=1;' : ''}strokeColor=none;fillColor=none;`, x: X0 + i * W, y: 90, w: W, h: 24 }));
  const body = rows.flatMap((r, i) => {
    const y = 124 + i * 56;
    const out = [
      v({ id: `row-${r.id}`, label: '', style: `rounded=0;html=1;strokeColor=none;fillColor=${i % 2 ? 'none' : ld('#f4f5f7', '#1f2226')};`, x: 40, y, w: X0 - 40 + weeks.length * W, h: 56 }),
      v({ id: `name-${r.id}`, label: r.name, style: `text;html=1;align=left;verticalAlign=middle;fontSize=13;fontColor=${INK};strokeColor=none;fillColor=none;spacingLeft=12;`, x: 40, y, w: X0 - 50, h: 56, link: `[[${r.name}]]` }),
    ];
    if (r.milestone) {
      out.push(v({ id: `bar-${r.id}`, label: '', style: `rhombus;html=1;fillColor=${stroke(r.hue)};strokeColor=none;`, x: X0 + r.from * W + W / 2 - 12, y: y + 16, w: 24, h: 24 }));
      out.push(v({ id: `tag-${r.id}`, label: r.note, style: `text;html=1;align=left;verticalAlign=middle;fontSize=11;fontColor=${MUTED};strokeColor=none;fillColor=none;`, x: X0 + r.from * W + W / 2 + 18, y: y + 16, w: 90, h: 24 }));
    } else {
      out.push(v({ id: `bar-${r.id}`, label: r.note, style: solid(r.hue, 'arcSize=14;fontSize=11;align=left;spacingLeft=10;'), x: X0 + r.from * W + 6, y: y + 14, w: (r.to - r.from + 1) * W - 12, h: 28 }));
    }
    return out;
  });
  const today = X0 + 2.5 * W;
  const cells = [
    v({ id: 'title', label: 'Community roadmap', style: TITLE, x: 40, y: 10, w: 520, h: 36 }),
    v({ id: 'sub', label: 'Six projects on one timeline. Click a name to open its note.', style: CAPTION, x: 40, y: 44, w: 620, h: 24 }),
    ...header,
    ...body,
    v({ id: 'today', label: '', style: `line;direction=south;html=1;strokeWidth=1.5;dashed=1;dashPattern=4 3;strokeColor=${stroke('blue')};`, x: today - 5, y: 114, w: 10, h: rows.length * 56 + 16 }),
    v({ id: 'today-tag', label: 'Today', style: solid('blue', 'arcSize=10;fontSize=10;'), x: today - 24, y: 124 + rows.length * 56 + 10, w: 48, h: 20 }),
  ];

  const person = (id: string, name: string, role: string, x: number, h: Hue) =>
    v({ id, label: `<b>${name}</b><br><span style="font-size:11px">${role}</span>`, style: card(h, 'arcSize=14;verticalAlign=middle;'), x, y: 160, w: 200, h: 64 });
  const proj = (id: string, name: string, x: number, y: number, h: Hue) =>
    v({ id, label: name, style: card(h, `fontSize=12;fillColor=none;strokeWidth=1;`), x, y, w: 170, h: 40, link: `[[${name}]]` });
  const branch = (id: string, from: string, to: string) => e(id, from, to, line('exitX=0.1;exitY=1;exitDx=0;exitDy=0;entryX=0;entryY=0.5;endSize=4;strokeWidth=1;'));
  const crew = [
    v({ id: 'title', label: 'Garden crew', style: TITLE, x: 40, y: 10, w: 520, h: 36 }),
    v({ id: 'sub', label: 'Who owns which project.', style: CAPTION, x: 40, y: 44, w: 620, h: 24 }),
    v({ id: 'root', label: 'Neighborhood crew', style: solid('slate', 'arcSize=14;fontSize=14;'), x: 390, y: 70, w: 200, h: 48 }),
    person('mira', 'Mira Okafor', 'Build lead', 80, 'blue'),
    person('tomas', 'Tomas Lindqvist', 'Kiosk and tools', 390, 'violet'),
    person('priya', 'Priya Raman', 'Events and print', 700, 'amber'),
    e('c1', 'root', 'mira', line('edgeStyle=elbowEdgeStyle;elbow=vertical;')),
    e('c2', 'root', 'tomas', line('edgeStyle=elbowEdgeStyle;elbow=vertical;')),
    e('c3', 'root', 'priya', line('edgeStyle=elbowEdgeStyle;elbow=vertical;')),
    proj('p-garden', 'Rooftop garden build', 120, 250, 'blue'),
    proj('p-barrel', 'Rain barrel install', 120, 304, 'blue'),
    proj('p-kiosk', 'Community library kiosk', 430, 250, 'violet'),
    proj('p-shed', 'Tool shed inventory', 430, 304, 'violet'),
    proj('p-swap', 'Seed swap event', 740, 250, 'amber'),
    proj('p-zine', 'Neighborhood map zine', 740, 304, 'amber'),
    branch('b1', 'mira', 'p-garden'),
    branch('b2', 'mira', 'p-barrel'),
    branch('b3', 'tomas', 'p-kiosk'),
    branch('b4', 'tomas', 'p-shed'),
    branch('b5', 'priya', 'p-swap'),
    branch('b6', 'priya', 'p-zine'),
  ];
  return file([page('roadmap', 'Roadmap', cells), page('crew', 'Crew', crew)]);
}

/** Entity relationship model of the shared tool library. */
function toolData(): string {
  const ROW = 28;
  const entity = (id: string, name: string, h: Hue, x: number, y: number, fields: [string, string][], link?: string) => {
    const height = 34 + fields.length * ROW;
    const out = [
      v({
        id,
        label: name,
        style: `swimlane;childLayout=stackLayout;horizontal=1;startSize=34;horizontalStack=0;resizeParent=1;resizeParentMax=0;resizeLast=0;collapsible=1;marginBottom=0;rounded=1;arcSize=8;absoluteArcSize=1;${BASE}fillColor=${stroke(h)};swimlaneFillColor=${fill(h)};strokeColor=${stroke(h)};fontColor=${ld('#ffffff', '#15171a')};fontStyle=1;fontSize=14;`,
        x,
        y,
        w: 230,
        h: height,
        link,
      }),
    ];
    fields.forEach(([field, key], i) =>
      out.push(
        v({
          id: `${id}-${field}`,
          label: `<span style="display:inline-block;width:28px;font-size:10px;opacity:0.7">${key}</span>${field}`,
          style: `text;html=1;strokeColor=none;fillColor=none;align=left;verticalAlign=middle;spacingLeft=12;spacingRight=10;overflow=hidden;points=[[0,0.5],[1,0.5]];portConstraint=eastwest;rotatable=0;whiteSpace=wrap;fontSize=12;fontColor=${INK};${key === 'PK' ? 'fontStyle=1;' : ''}`,
          x: 0,
          y: 34 + i * ROW,
          w: 230,
          h: ROW,
          parent: id,
        }),
      ));
    return out;
  };
  const rel = (id: string, from: string, to: string, start: string, end: string, label = '') =>
    e(id, from, to, `edgeStyle=entityRelationEdgeStyle;html=1;rounded=0;startArrow=${start};endArrow=${end};startFill=0;endFill=0;startSize=10;endSize=10;strokeWidth=1.5;strokeColor=${MUTED};fontColor=${MUTED};fontSize=11;labelBackgroundColor=default;`, label);
  const cells = [
    v({ id: 'title', label: 'Tool library data', style: TITLE, x: 40, y: 10, w: 520, h: 36 }),
    v({ id: 'sub', label: 'What the shed sign-out sheet becomes once it moves off paper.', style: CAPTION, x: 40, y: 44, w: 620, h: 24 }),
    ...entity('member', 'Member', 'teal', 40, 100, [['id', 'PK'], ['name', ''], ['phone', ''], ['joined_on', '']]),
    ...entity('loan', 'Loan', 'blue', 370, 100, [['id', 'PK'], ['tool_id', 'FK'], ['member_id', 'FK'], ['out_on', ''], ['due_on', ''], ['returned_on', '']]),
    ...entity('tool', 'Tool', 'violet', 700, 100, [['id', 'PK'], ['name', ''], ['condition', ''], ['shed_id', 'FK']], '[[Tool shed inventory]]'),
    ...entity('shed', 'Shed', 'amber', 370, 350, [['id', 'PK'], ['location', ''], ['key_holder_id', 'FK']], '[[Tool shed inventory]]'),
    rel('r1', 'member-id', 'loan-member_id', 'ERmandOne', 'ERmany', 'borrows'),
    rel('r2', 'tool-id', 'loan-tool_id', 'ERmandOne', 'ERmany', 'lent in'),
    rel('r3', 'shed-id', 'tool-shed_id', 'ERmandOne', 'ERmany', 'holds'),
    rel('r4', 'member-id', 'shed-key_holder_id', 'ERmandOne', 'ERzeroToMany', 'keeps keys'),
  ];
  return file([page('er', 'Data model', cells)]);
}

/** Network layout of the rooftop sensors, from the beds to the hall tablet. */
function network(): string {
  const device = (id: string, label: string, h: Hue, x: number, y: number, parent: string, link?: string, extra = '') =>
    v({ id, label, style: card(h, extra), x, y, w: 150, h: 52, parent, link });
  const sensor = (id: string, label: string, x: number, y: number, link?: string) =>
    v({ id, label, style: `ellipse;${BASE}fontSize=11;fillColor=${fill('green')};strokeColor=${stroke('green')};fontColor=${INK};`, x, y, w: 92, h: 64, parent: 'z-roof', link });
  const radio = (id: string, from: string, to: string, label = '') =>
    e(id, from, to, line(`dashed=1;dashPattern=1 4;strokeWidth=2;endArrow=none;strokeColor=${stroke('green')};edgeStyle=none;rounded=0;`), label);
  const wire = (id: string, from: string, to: string, label = '', extra = '') => e(id, from, to, line(`endArrow=none;strokeWidth=2;${extra}`), label);
  const cells = [
    v({ id: 'title', label: 'Garden sensor network', style: TITLE, x: 40, y: 10, w: 520, h: 36 }),
    v({ id: 'sub', label: 'Soil and water readings from the roof reach the hall tablet without any cloud account.', style: CAPTION, x: 40, y: 44, w: 700, h: 24 }),
    v({ id: 'z-roof', label: 'Roof', style: zone('green'), x: 40, y: 90, w: 420, h: 330, link: '[[Rooftop garden build]]' }),
    sensor('bed1', 'Bed 1<br>moisture', 24, 44),
    sensor('bed2', 'Bed 2<br>moisture', 24, 140),
    sensor('bed3', 'Bed 3<br>moisture', 24, 236),
    sensor('barrel', 'Barrel<br>level', 140, 236, '[[Rain barrel install]]'),
    device('lora', 'Radio gateway', 'green', 250, 146, 'z-roof'),
    v({ id: 'z-closet', label: 'Stairwell closet', style: zone('slate'), x: 520, y: 90, w: 240, h: 330 }),
    device('router', 'Wi-Fi router', 'slate', 45, 60, 'z-closet'),
    device('hub', 'Pi hub<br><span style="font-size:11px">stores readings</span>', 'slate', 45, 200, 'z-closet'),
    v({ id: 'z-hall', label: 'Community hall', style: zone('violet'), x: 820, y: 90, w: 240, h: 200 }),
    device('tablet', 'Hall tablet<br><span style="font-size:11px">dashboard</span>', 'violet', 45, 60, 'z-hall', '[[Community library kiosk]]'),
    v({ id: 'weather', label: 'Weather feed<br><span style="font-size:11px">optional</span>', style: `ellipse;shape=cloud;${BASE}fontSize=12;fillColor=${fill('blue')};strokeColor=${stroke('blue')};fontColor=${INK};dashed=1;`, x: 840, y: 320, w: 200, h: 100 }),
    radio('w1', 'bed1', 'lora'),
    radio('w2', 'bed2', 'lora', 'radio'),
    radio('w3', 'bed3', 'lora'),
    radio('w4', 'barrel', 'lora'),
    wire('c1', 'lora', 'router', 'Ethernet'),
    wire('c2', 'router', 'hub'),
    wire('c3', 'router', 'tablet', 'Wi-Fi', `dashed=1;dashPattern=6 4;`),
    e('c4', 'weather', 'hub', line(`dashed=1;strokeColor=${stroke('blue')};`), 'hourly'),
  ];
  return file([page('net', 'Network', cells)]);
}

/** Demo diagrams by vault path. */
export function demoDiagramFiles(): Record<string, string> {
  return {
    'Diagrams/Volunteer app architecture.drawio': architecture(),
    'Diagrams/Seed swap day.drawio': swimlane(),
    'Diagrams/Community roadmap.drawio': roadmap(),
    'Diagrams/Tool library data.drawio': toolData(),
    'Diagrams/Garden sensor network.drawio': network(),
  };
}

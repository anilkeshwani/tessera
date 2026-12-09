/**
 * Builds the six Northlight diagrams with the demo diagram kit. The `.drawio` files next to this
 * script are its output, committed so the vault generator can copy them with plain Node:
 *
 *   npx vite-node scripts/northlight_diagrams/write_northlight_diagrams.ts
 *
 * A unit test checks that the committed files match this builder.
 */
import { diagramFile, diagramKit, diagramPage } from '../../src/platform/demoDiagrams';

/** Flowchart with a cupping decision, then the same steps by owner in four lanes. */
function beanToCup(): string {
  const { s, v, e, heading } = diagramKit('Sienna');
  const C = (i: number) => 40 + i * 170;
  const flow = [
    ...heading('Flowchart', 'Bean to cup', 'One lot of green coffee, from the dock to a served cup. A lot that cups under 84 goes back.'),
    v({ id: 'arrive', label: 'Green coffee arrives', style: s.pill(60), x: C(0), y: 170, w: 140, h: 60 }),
    v({ id: 'receive', label: 'Receive and weigh', style: s.card(), x: C(1), y: 170, w: 140, h: 60 }),
    v({ id: 'sample', label: 'Sample roast', style: s.card(), x: C(2), y: 170, w: 140, h: 60 }),
    v({ id: 'score', label: 'Cups 84 or more?', style: s.decision(), x: C(3) + 5, y: 155, w: 130, h: 90 }),
    v({ id: 'reject', label: 'Return the lot', style: s.ghost(), x: C(4) + 20, y: 175, w: 120, h: 50 }),
    v({ id: 'plan', label: 'Plan the roast', style: s.key(), x: C(3), y: 330, w: 140, h: 60, link: '[[Roasts/Roast plan Q1]]' }),
    v({ id: 'roast', label: 'Roast the batch', style: s.card(), x: C(2), y: 330, w: 140, h: 60 }),
    v({ id: 'rest', label: 'Rest 48 hours', style: s.card(), x: C(1), y: 330, w: 140, h: 60 }),
    v({ id: 'pack', label: 'Pack in compostable bags', style: s.key(), x: C(0), y: 330, w: 140, h: 60, link: '[[Projects/Compostable bags]]' }),
    v({ id: 'ship', label: 'Ship to cafes', style: s.card(), x: C(0), y: 490, w: 140, h: 60 }),
    v({ id: 'serve', label: 'Brew and serve', style: s.pill(60), x: C(1), y: 490, w: 140, h: 60 }),
    e('f1', 'arrive', 'receive', s.primary()),
    e('f2', 'receive', 'sample', s.primary()),
    e('f3', 'sample', 'score', s.primary()),
    e('f4', 'score', 'reject', s.edge(), { label: 'no', side: 'above' }),
    e('f5', 'score', 'plan', s.primary(), { label: 'yes', side: 'right' }),
    e('f6', 'plan', 'roast', s.primary()),
    e('f7', 'roast', 'rest', s.primary()),
    e('f8', 'rest', 'pack', s.primary()),
    e('f9', 'pack', 'ship', s.primary()),
    e('f10', 'ship', 'serve', s.primary()),
  ];

  const lanes: [string, string, string, string][] = [
    ['l-buy', 'Buying', 'Jonas Lindqvist', '[[People/Jonas Lindqvist]]'],
    ['l-qc', 'Quality', 'Priya Nair', '[[People/Priya Nair]]'],
    ['l-roast', 'Roasting', 'Mara Okafor', '[[People/Mara Okafor]]'],
    ['l-sales', 'Wholesale', 'Wei Chen', '[[People/Wei Chen]]'],
  ];
  const LANE = 104;
  const col = (i: number) => 160 + i * 110;
  const step = (id: string, label: string, i: number, parent: string, style: string, link?: string) =>
    v({ id, label, style, x: col(i), y: 24, w: 98, h: 56, parent, link });
  const small = 'fontSize=13;';
  const owners = [
    ...heading('Swimlane', 'Who owns each step', 'The same flow by role. Click a lane to open its owner\'s note.'),
    ...lanes.map(([id, role, person, link], i) =>
      v({ id, label: `<b>${role}</b><br><span style="font-size:13px">${person}</span>`, style: s.group(`fillOpacity=${i % 2 ? 0 : 5};arcSize=0;rounded=0;verticalAlign=middle;fontSize=14;fontStyle=0;fontColor=${s.INK};spacingTop=0;strokeColor=${s.HAIR};`), x: 40, y: 160 + i * LANE, w: 820, h: LANE, link })),
    step('o-receive', 'Receive and weigh', 0, 'l-buy', s.key(small)),
    step('o-return', 'Return the lot', 2, 'l-buy', s.ghost(small)),
    step('o-sample', 'Sample roast', 1, 'l-qc', s.key(small)),
    v({ id: 'o-score', label: '84+?', style: s.decision(), x: col(2) + 9, y: 16, w: 80, h: 72, parent: 'l-qc' }),
    step('o-plan', 'Plan the roast', 3, 'l-roast', s.key(small), '[[Roasts/Roast plan Q1]]'),
    step('o-roast', 'Roast and rest', 4, 'l-roast', s.key(small)),
    step('o-pack', 'Pack and ship', 5, 'l-sales', s.pill(56, small), '[[Projects/Compostable bags]]'),
    e('o1', 'o-receive', 'o-sample', s.primary('exitX=0.5;exitY=1;entryX=0;entryY=0.5;')),
    e('o2', 'o-sample', 'o-score', s.primary()),
    e('o3', 'o-score', 'o-return', s.edge(), { label: 'no', side: 'right' }),
    e('o4', 'o-score', 'o-plan', s.primary('exitX=1;exitY=0.5;entryX=0.5;entryY=0;'), { label: 'yes', at: -0.6, side: 'above' }),
    e('o5', 'o-plan', 'o-roast', s.primary()),
    e('o6', 'o-roast', 'o-pack', s.primary('exitX=0.5;exitY=1;entryX=0;entryY=0.5;')),
  ];
  return diagramFile([diagramPage('flow', 'Flow', flow), diagramPage('owners', 'Owners', owners)]);
}

/** Map of where the green coffee comes from, into buying and the green store. */
function sourcingMap(): string {
  const { s, v, e, heading } = diagramKit('Celadon');
  const regions: { id: string; name: string; altitude: string; suppliers: [string, string, string][] }[] = [
    { id: 'et', name: 'Ethiopia', altitude: '1,900 to 2,000 m', suppliers: [['Kaffa', 'Kaffa Highlands Cooperative', 'washed'], ['Sidama', 'Sidama Morning Washing Station', 'natural']] },
    { id: 'co', name: 'Colombia', altitude: '1,750 to 2,100 m', suppliers: [['Huila', 'Huila Verde Farm', 'washed'], ['Narino', 'Narino Alto Collective', 'honey']] },
    { id: 'rw', name: 'Rwanda', altitude: '1,800 m', suppliers: [['Kigali', 'Kigali Hills Cooperative', 'washed']] },
    { id: 'br', name: 'Brazil', altitude: '1,100 m', suppliers: [['Cerrado', 'Cerrado Sol Fazenda', 'natural']] },
  ];
  const H = 100;
  const cells = [...heading('Map', 'Where our green coffee grows', 'Six suppliers in four countries feed one buying step. Click a supplier to open its note.')];
  regions.forEach((r, i) => {
    const y = 160 + i * (H + 14);
    cells.push(v({ id: r.id, label: `${r.name.toUpperCase()} <span style="font-weight:normal">&nbsp;${r.altitude}</span>`, style: s.group(), x: 40, y, w: 330, h: H }));
    r.suppliers.forEach(([short, full, process], j) =>
      cells.push(v({ id: `${r.id}-${j}`, label: `<b>${short}</b><br><span style="font-size:13px">${process}</span>`, style: s.card('align=left;spacingLeft=14;fontSize=14;'), x: 15 + j * 155, y: 36, w: 145, h: 52, parent: r.id, link: `[[Suppliers/${full}]]` })));
  });
  cells.push(
    v({ id: 'buy', label: 'Green coffee buying', style: s.solid('shape=hexagon;perimeter=hexagonPerimeter2;size=0.18;fixedSize=0;'), x: 440, y: 315, w: 170, h: 96, link: '[[Green coffee buying/Buying checklist]]' }),
    v({ id: 'store', label: 'Green store', style: s.cylinder(s.AT, s.A), x: 680, y: 303, w: 120, h: 120 }),
    v({ id: 'guide', label: '<b>Origin guide</b><br>Altitude, process and harvest months for every origin.', style: s.card('shape=note;size=16;rounded=0;align=left;verticalAlign=top;spacingLeft=14;spacingTop=10;fontSize=13;'), x: 620, y: 160, w: 200, h: 96, link: '[[Reference/Origin guide]]' }),
    ...regions.map((r) => e(`m-${r.id}`, r.id, 'buy', s.edge('exitX=1;exitY=0.5;entryX=0;entryY=0.5;'))),
    e('m-store', 'buy', 'store', s.primary(), { label: 'stores', side: 'above' }),
    e('m-guide', 'guide', 'buy', s.edge('dashed=1;dashPattern=4 3;exitX=0;exitY=0.5;entryX=0.5;entryY=0;endArrow=none;')),
    v({ id: 'index', label: 'All suppliers', style: s.text(`fontSize=13;fontStyle=1;fontColor=${s.A};align=center;`), x: 465, y: 426, w: 120, h: 24, link: '[[Suppliers/Index]]' }),
  );
  return diagramFile([diagramPage('map', 'Sourcing map', cells)]);
}

/** Org chart: the head roaster and three teams of three. */
function team(): string {
  const { s, v, e, heading } = diagramKit('Cobalt');
  const initials = (name: string) => name.split(' ').map((w) => w[0]).join('');
  const card = (id: string, name: string, role: string, x: number, y: number, w: number, parent: string | undefined, key = false) => [
    v({ id, label: `<b>${name}</b><br><span style="font-size:13px">${role}</span>`, style: (key ? s.key : s.card)('container=1;collapsible=0;align=left;spacingLeft=60;fontSize=14;'), x, y, w, h: 56, parent, link: `[[People/${name}]]` }),
    v({ id: `${id}-av`, label: initials(name), style: s.avatar, x: 12, y: 10, w: 36, h: 36, parent: id }),
  ];
  const teams: [string, string, [string, string][]][] = [
    ['t-source', 'Sourcing', [['Jonas Lindqvist', 'Green coffee buyer'], ['Lucia Ferreira', 'Producer liaison'], ['Priya Nair', 'Quality control']]],
    ['t-ops', 'Operations', [['Elin Haugen', 'Logistics'], ['Noah Bennett', 'Packaging'], ['Samir Haddad', 'Accounts']]],
    ['t-cust', 'Customers', [['Wei Chen', 'Wholesale sales'], ['Tomas Reyes', 'Barista trainer'], ['Ines Duarte', 'Events']]],
  ];
  const cells = [
    ...heading('Org chart', 'Northlight team', 'Ten people in three teams around the roaster. Click a card to open the person\'s note.'),
    ...card('mara', 'Mara Okafor', 'Head roaster', 305, 160, 230, undefined, true),
  ];
  teams.forEach(([id, name, people], i) => {
    const x = 40 + i * 270;
    cells.push(v({ id, label: name.toUpperCase(), style: s.group(), x, y: 280, w: 250, h: 250 }));
    people.forEach(([person, role], j) => cells.push(...card(`${id}-${j}`, person, role, 15, 40 + j * 68, 220, id)));
    cells.push(e(`r-${id}`, 'mara', id, s.edge('edgeStyle=elbowEdgeStyle;elbow=vertical;endArrow=none;')));
  });
  return diagramFile([diagramPage('team', 'Team', cells)]);
}

/** Architecture of the wholesale portal: a request path and asynchronous messages. */
function wholesalePortal(): string {
  const { s, v, e, heading } = diagramKit('Aubergine');
  const node = (id: string, label: string, parent: string, y: number, key: boolean, link?: string, extra = '') =>
    v({ id, label, style: key ? s.key(extra) : s.card(extra), x: 40, y, w: 180, h: 56, parent, link });
  const async = (extra = '') => s.edge(`dashed=1;dashPattern=4 3;${extra}`);
  const cells = [
    ...heading('Architecture', 'Wholesale portal', 'How a cafe partner orders beans. Solid lines are requests, dashed lines are messages sent later.'),
    v({ id: 'partner', label: 'Cafe partner', style: s.pill(56), x: 40, y: 210, w: 130, h: 56, link: '[[Wholesale/Accounts/Harbor Lane Cafe]]' }),
    v({ id: 'z-front', label: 'CUSTOMER FACING', style: s.group(), x: 210, y: 160, w: 260, h: 330 }),
    node('portal', 'Web portal', 'z-front', 50, true),
    node('orders', 'Order service', 'z-front', 150, true),
    node('email', 'Email notifications', 'z-front', 250, false),
    v({ id: 'z-back', label: 'BACK OFFICE', style: s.group(), x: 530, y: 160, w: 260, h: 330 }),
    v({ id: 'stock', label: 'Inventory', style: s.cylinder(s.AT, s.A), x: 70, y: 36, w: 120, h: 76, parent: 'z-back' }),
    node('schedule', 'Roast schedule', 'z-back', 150, false, '[[Roasts/Roast plan Q1]]'),
    node('accounts', 'Accounts', 'z-back', 250, false, '[[People/Samir Haddad]]'),
    e('w1', 'partner', 'portal', s.primary(), { label: 'order', side: 'above' }),
    e('w2', 'portal', 'orders', s.primary()),
    e('w3', 'orders', 'stock', s.primary('exitX=1;exitY=0.25;entryX=0;entryY=0.5;'), { label: 'reserve', at: 0.5, side: 'right' }),
    e('w4', 'orders', 'schedule', async()),
    e('w5', 'orders', 'accounts', async('exitX=1;exitY=0.75;entryX=0;entryY=0.5;')),
    e('w6', 'orders', 'email', async()),
    e('w7', 'email', 'partner', async('exitX=0;exitY=0.5;entryX=0.5;entryY=1;'), { label: 'confirmation', at: -0.45, side: 'above' }),
  ];
  return diagramFile([diagramPage('portal', 'Wholesale portal', cells)]);
}

/** Four-week release plan in three workstreams, with dependencies and a launch milestone. */
function springPlan(): string {
  const { s, v, e, heading } = diagramKit('Ochre');
  const NAME = 140;
  const W = 150;
  const LANE = 88;
  const TOP = 44;
  const weeks = ['Mar 2', 'Mar 9', 'Mar 16', 'Mar 23'];
  const frameW = NAME + weeks.length * W + 10;
  const frameH = TOP + 3 * LANE + 10;
  const lanes = ['Sourcing', 'Roasting', 'Launch'];
  const task = (id: string, label: string, lane: number, row: number, from: number, to: number, key: boolean, link?: string) =>
    v({ id, label, style: key ? s.pill(30, 'fontSize=13;align=left;spacingLeft=12;') : s.key('fontSize=13;align=left;spacingLeft=12;arcSize=30;'), x: NAME + from * W + 6, y: TOP + lane * LANE + 8 + row * 40, w: (to - from + 1) * W - 12, h: 30, parent: 'plan', link });
  const dep = (id: string, from: string, to: string) => e(id, from, to, s.edge('exitX=1;exitY=0.5;entryX=0.12;entryY=0;endSize=4;strokeWidth=1.25;'));
  const cells = [
    ...heading('Timeline', 'Spring release plan', 'Three coffees on the shelf by March 27. Arrows show what waits on what.'),
    v({ id: 'plan', label: '', style: `rounded=1;arcSize=20;absoluteArcSize=1;html=1;container=1;collapsible=0;fillColor=${s.CARD};strokeColor=${s.HAIR};`, x: 40, y: 150, w: frameW, h: frameH }),
    ...lanes.map((_, i) => v({ id: `band${i}`, label: '', style: `rounded=0;html=1;strokeColor=none;fillColor=${s.INK};fillOpacity=${i % 2 ? 0 : 4};`, x: 0, y: TOP + i * LANE, w: frameW, h: LANE, parent: 'plan' })),
    ...weeks.map((w, i) => v({ id: `wk${i}`, label: `Week ${i + 1} &nbsp;<span style="font-weight:normal">${w}</span>`, style: s.text(`fontSize=13;fontStyle=1;fontColor=${s.MUTED};spacingLeft=12;`), x: NAME + i * W, y: 10, w: W, h: 24, parent: 'plan' })),
    ...weeks.map((_, i) => v({ id: `gl${i}`, label: '', style: `line;direction=south;html=1;strokeWidth=1;strokeColor=${s.HAIR};`, x: NAME + i * W - 5, y: TOP - 4, w: 10, h: 3 * LANE + 4, parent: 'plan' })),
    ...lanes.map((name, i) => v({ id: `ln${i}`, label: name, style: s.text('fontStyle=1;spacingLeft=16;verticalAlign=top;spacingTop=12;'), x: 0, y: TOP + i * LANE, w: NAME - 6, h: LANE, parent: 'plan' })),
    task('cup', 'Cup the new lots', 0, 0, 0, 0, false, '[[Meetings/2026/Q1/Cupping session 2026-03-16]]'),
    task('contract', 'Confirm contracts', 0, 1, 1, 1, false),
    task('profile', 'Profile tests', 1, 0, 2, 2, false, '[[Roasts/Roast plan Q1]]'),
    task('production', 'Production roast', 1, 1, 3, 3, true),
    task('bags', 'Bag artwork', 2, 0, 0, 1, false, '[[Projects/Compostable bags]]'),
    task('invites', 'Tasting invites', 2, 0, 2, 2, false),
    v({ id: 'tasting', label: '', style: `rhombus;html=1;fillColor=${s.A};strokeColor=${s.CARD};strokeWidth=2;`, x: NAME + 3 * W + 60, y: TOP + 2 * LANE + 49, w: 26, h: 26, parent: 'plan', link: '[[People/Ines Duarte]]' }),
    v({ id: 'tasting-tag', label: 'Launch tasting', style: s.text(`fontSize=13;fontStyle=1;fontColor=${s.A};align=right;`), x: NAME + 3 * W - 60, y: TOP + 2 * LANE + 50, w: 114, h: 24, parent: 'plan' }),
    dep('d1', 'cup', 'contract'),
    dep('d2', 'contract', 'profile'),
    dep('d3', 'profile', 'production'),
    e('d4', 'production', 'tasting', s.edge('exitX=0.75;exitY=1;entryX=0.5;entryY=0;endSize=4;strokeWidth=1.25;')),
    v({ id: 'brief', label: '<b>Spring release</b><br>Goals, coffees and the launch budget live in the project note.', style: s.card('shape=note;size=16;rounded=0;align=left;verticalAlign=top;spacingLeft=14;spacingTop=10;fontSize=13;'), x: 40, y: 150 + frameH + 24, w: 330, h: 70, link: '[[Projects/Spring release]]' }),
  ];
  return diagramFile([diagramPage('plan', 'Plan', cells)]);
}

/** Hub of the vault: Home and the eight notes it leads to. */
function homeMap(): string {
  const { s, v, e, heading } = diagramKit('Oxblood');
  const spokes: [string, string, string, string, number, number][] = [
    ['origin', 'Reference', 'Origin guide', '[[Reference/Origin guide]]', 60, 170],
    ['plan', 'Roasts', 'Roast plan Q1', '[[Roasts/Roast plan Q1]]', 335, 160],
    ['suppliers', 'Suppliers', 'Supplier index', '[[Suppliers/Index]]', 610, 170],
    ['mara', 'People', 'Mara Okafor', '[[People/Mara Okafor]]', 40, 335],
    ['harbor', 'Wholesale', 'Harbor Lane Cafe', '[[Wholesale/Accounts/Harbor Lane Cafe]]', 630, 335],
    ['qa', 'Tasting notes', 'Q&A with growers', '[[Tasting notes/Q&A with growers]]', 60, 500],
    ['sync', 'Meeting, Mar 3', 'Supplier sync', '[[Meetings/2026/Q1/Supplier sync 2026-03-03]]', 335, 510],
    ['cupping', 'Meeting, Mar 16', 'Cupping session', '[[Meetings/2026/Q1/Cupping session 2026-03-16]]', 610, 500],
  ];
  const cells = [
    ...heading('Map', 'Northlight at a glance', 'Home and the eight notes most people open next.'),
    v({ id: 'home', label: 'Home', style: s.solid('ellipse;fontSize=20;'), x: 340, y: 320, w: 160, h: 90, link: '[[Home]]' }),
    ...spokes.map(([id, kind, title, link, x, y]) =>
      v({ id, label: `<span style="font-size:12px;font-weight:bold;letter-spacing:0.06em;opacity:0.6">${kind.toUpperCase()}</span><br>${title}`, style: s.card('align=left;spacingLeft=16;'), x, y, w: 170, h: 60, link })),
    ...spokes.map(([id]) => e(`s-${id}`, 'home', id, s.edge('edgeStyle=none;rounded=0;endArrow=none;'))),
  ];
  return diagramFile([diagramPage('home', 'Home map', cells)]);
}

/** Northlight diagrams by vault path. */
export function northlightDiagramFiles(): Record<string, string> {
  return {
    'Roasts/Bean to cup.drawio': beanToCup(),
    'Suppliers/Sourcing map.drawio': sourcingMap(),
    'People/Team.drawio': team(),
    'Projects/Wholesale portal architecture.drawio': wholesalePortal(),
    'Projects/Spring release plan.drawio': springPlan(),
    'Home map.drawio': homeMap(),
  };
}

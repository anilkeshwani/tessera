export type TesseraTemplate = {
  source: 'tessera';
  category: 'Tessera';
  title: string;
  description: string;
  xml: string;
};

const escape = (s: string) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const pair = (light: string, dark: string) => `light-dark(${light},${dark})`;
const ink = pair('#202830', '#edf0f4');
const muted = pair('#566170', '#b6c0cc');
const clear = 'fillOpacity=0;strokeOpacity=0;';
const tones = {
  neutral: [pair('#f2f4f6', '#252b34'), pair('#677586', '#a3afbd')],
  blue: [pair('#e5eefc', '#22344e'), pair('#4569aa', '#92b4f0')],
  teal: [pair('#e2f2ee', '#203c36'), pair('#36776b', '#86c7b7')],
  amber: [pair('#faf0db', '#44351f'), pair('#89641e', '#d8b472')],
};
type Tone = keyof typeof tones;
type Box = [x: number, y: number, width: number, height: number];

function paint(tone: Tone): string {
  const [fill, stroke] = tones[tone];
  return `fillColor=${fill};strokeColor=${stroke};fontColor=${ink};`;
}

function vertex(id: string, label: string, [x, y, width, height]: Box, style: string, parent = '1'): string {
  return `<mxCell id="${id}" value="${escape(label)}" style="${escape(style)}" vertex="1" parent="${parent}"><mxGeometry x="${x}" y="${y}" width="${width}" height="${height}" as="geometry"/></mxCell>`;
}

const box = (id: string, label: string, bounds: Box, tone: Tone = 'neutral', extra = '', parent = '1') =>
  vertex(id, label, bounds, `rounded=1;arcSize=10;absoluteArcSize=1;html=1;whiteSpace=wrap;fontSize=13;strokeWidth=1.5;${paint(tone)}${extra}`, parent);

const caption = (id: string, label: string, bounds: Box, headline = false) =>
  vertex(id, label, bounds, `text;html=1;whiteSpace=wrap;align=left;verticalAlign=middle;${paint('neutral')}${clear}${headline ? 'fontSize=14;fontStyle=1;' : `fontSize=12;fontColor=${muted};`}`);

const zone = (id: string, label: string, bounds: Box, tone: Tone) =>
  box(id, label, bounds, tone, 'container=1;collapsible=0;verticalAlign=top;align=left;spacingTop=10;spacingLeft=12;fontStyle=1;fillOpacity=55;strokeWidth=1;');

function edge(id: string, source: string, target: string, label = '', extra = ''): string {
  const style = `edgeStyle=orthogonalEdgeStyle;rounded=1;arcSize=10;html=1;endArrow=block;endSize=6;endFill=1;strokeColor=${muted};fontColor=${ink};fillColor=${tones.neutral[0]};labelBackgroundColor=${tones.neutral[0]};fontSize=12;strokeWidth=1.5;${extra}`;
  return `<mxCell id="${id}" value="${escape(label)}" style="${style}" edge="1" source="${source}" target="${target}" parent="1"><mxGeometry relative="1" as="geometry"/></mxCell>`;
}

function template(id: string, title: string, description: string, cells: string[]): TesseraTemplate {
  return {
    source: 'tessera', category: 'Tessera', title, description,
    xml: `<mxfile host="Tessera">
  <diagram id="${id}" name="${escape(title)}">
    <mxGraphModel grid="1" gridSize="10" guides="1" tooltips="1" connect="1" arrows="1" fold="1" page="0">
      <root>
        <mxCell id="0"/>
        <mxCell id="1" parent="0"/>
        ${cells.join('\n        ')}
      </root>
    </mxGraphModel>
  </diagram>
</mxfile>\n`,
  };
}

function flowchart(): TesseraTemplate {
  return template('flowchart', 'Flowchart with decisions', 'Follow a support request from intake to resolution.', [
    caption('title', 'Support request triage', [30, 10, 300, 30], true),
    box('start', 'Request received', [210, 60, 140, 40], 'blue', 'fontStyle=1;'),
    box('review', 'Review the details', [210, 130, 140, 40]),
    box('complete', 'Enough detail?', [200, 200, 160, 80], 'amber', 'shape=rhombus;'),
    box('ask', 'Ask for details', [30, 220, 120, 40], 'neutral'),
    box('urgent', 'Urgent?', [200, 320, 160, 80], 'amber', 'shape=rhombus;'),
    box('page', 'Page the on-call team', [410, 340, 150, 40], 'blue'),
    box('queue', 'Queue for next review', [200, 440, 160, 40], 'teal'),
    edge('a', 'start', 'review'), edge('b', 'review', 'complete'),
    edge('c', 'complete', 'ask', 'No', 'exitX=0;exitY=0.5;entryX=1;entryY=0.5;'),
    edge('d', 'ask', 'review', '', 'exitX=0.5;exitY=0;entryX=0;entryY=0.5;'),
    edge('e', 'complete', 'urgent', 'Yes'),
    edge('f', 'urgent', 'page', 'Yes'),
    edge('g', 'urgent', 'queue', 'No'),
  ]);
}

function architecture(): TesseraTemplate {
  return template('architecture', 'Software architecture', 'Trace an order through the client, services and data layers.', [
    caption('title', 'Order processing', [30, 10, 320, 30], true),
    zone('client', 'Client', [30, 60, 190, 220], 'neutral'),
    zone('services', 'Services', [280, 60, 190, 220], 'blue'),
    zone('data', 'Data', [530, 60, 190, 220], 'teal'),
    box('storefront', 'Storefront', [20, 60, 150, 50], 'neutral', '', 'client'),
    box('admin', 'Admin console', [20, 140, 150, 50], 'neutral', '', 'client'),
    box('api', 'Orders API', [20, 60, 150, 50], 'blue', '', 'services'),
    box('worker', 'Fulfillment worker', [20, 140, 150, 50], 'blue', '', 'services'),
    box('database', 'Order database', [20, 60, 150, 50], 'teal', 'shape=cylinder3;size=10;boundedLbl=1;', 'data'),
    box('events', 'Event queue', [20, 140, 150, 50], 'teal', '', 'data'),
    edge('a', 'storefront', 'api'), edge('b', 'admin', 'worker'),
    edge('c', 'api', 'database'), edge('d', 'worker', 'events', '', 'dashed=1;'),
    caption('legend', 'Legend', [30, 310, 90, 30], true),
    box('legend-sync', 'Solid line · Request', [130, 310, 170, 30], 'neutral'),
    box('legend-async', 'Dashed line · Event', [320, 310, 170, 30], 'neutral', 'dashed=1;'),
  ]);
}

function swimlane(): TesseraTemplate {
  return template('swimlane', 'Swimlane process', 'Show how a purchase request moves between three teams.', [
    caption('title', 'Purchase approvals', [30, 10, 320, 30], true),
    zone('requester', 'Requester', [30, 60, 730, 100], 'neutral'),
    zone('manager', 'Manager', [30, 170, 730, 100], 'blue'),
    zone('finance', 'Finance', [30, 280, 730, 100], 'teal'),
    box('submit', 'Submit request', [130, 40, 140, 40], 'neutral', '', 'requester'),
    box('confirm', 'Receive confirmation', [570, 40, 140, 40], 'neutral', '', 'requester'),
    box('review', 'Check need', [130, 40, 140, 40], 'blue', '', 'manager'),
    box('approve', 'Approve spend', [350, 40, 140, 40], 'blue', '', 'manager'),
    box('order', 'Place order', [350, 40, 140, 40], 'teal', '', 'finance'),
    box('record', 'Record payment', [570, 40, 140, 40], 'teal', '', 'finance'),
    edge('a', 'submit', 'review'), edge('b', 'review', 'approve'),
    edge('c', 'approve', 'order'), edge('d', 'order', 'record'), edge('e', 'record', 'confirm'),
  ]);
}

function kanban(): TesseraTemplate {
  const columns = [
    { id: 'todo', title: 'To do', tone: 'neutral', cards: ['Draft welcome email', 'Write setup checklist'] },
    { id: 'doing', title: 'In progress', tone: 'blue', cards: ['Build onboarding form', 'Review accessibility'] },
    { id: 'done', title: 'Done', tone: 'teal', cards: ['Interview new users', 'Map the sign-up flow'] },
  ] as const;
  return template('kanban', 'Kanban board', 'Track onboarding work from to do through completion.', [
    caption('title', 'Onboarding work', [30, 10, 320, 30], true),
    ...columns.flatMap(({ id, title, tone, cards }, i) => [
      zone(id, title, [30 + i * 220, 60, 200, 270], tone),
      ...cards.map((card, j) => box(`${id}-${j}`, card, [20, 50 + j * 70, 160, 50], tone, 'align=left;spacingLeft=10;', id)),
    ]),
  ]);
}

function entityTable(id: string, title: string, x: number, y: number, tone: Tone, fields: string[]): string[] {
  const w = 190;
  const h = 30;
  const table = `shape=table;startSize=${h};container=1;collapsible=0;childLayout=tableLayout;fixedHeader=1;tableRender=collapsed;fontStyle=1;fontSize=14;${paint(tone)}`;
  const row = 'shape=tableRow;horizontal=0;startSize=0;swimlaneHead=0;swimlaneBody=0;collapsible=0;dropTarget=0;fixedHeader=1;';
  const field = `shape=partialRectangle;html=1;whiteSpace=wrap;overflow=hidden;connectable=0;pointerEvents=1;align=left;spacingLeft=10;fontSize=12;${paint(tone)}`;
  return [
    vertex(id, title, [x, y, w, (fields.length + 1) * h], table),
    ...fields.flatMap((label, i) => {
      const rowId = `${id}-row-${i}`;
      return [
        vertex(rowId, '', [0, (i + 1) * h, w, h], row + paint(tone), id),
        vertex(`${id}-field-${i}`, label, [0, 0, w, h], field, rowId),
      ];
    }),
  ];
}

function entityRelationship(): TesseraTemplate {
  const crowFoot = 'startArrow=ERone;endArrow=ERmany;startSize=10;endSize=12;startFill=0;endFill=0;';
  return template('entities', 'Entity relationship model', 'Model members, rooms and reservations with primary and foreign keys.', [
    caption('title', 'Room reservations', [30, 10, 320, 30], true),
    caption('keys', 'PK · Primary key     FK · Foreign key', [30, 40, 360, 20]),
    ...entityTable('member', 'Member', 30, 90, 'neutral', ['PK   member_id', 'name', 'email']),
    ...entityTable('reservation', 'Reservation', 310, 140, 'blue', ['PK   reservation_id', 'FK   member_id', 'FK   room_id', 'starts_at']),
    ...entityTable('room', 'Room', 30, 260, 'teal', ['PK   room_id', 'name', 'capacity']),
    edge('member-link', 'member', 'reservation', '', crowFoot + 'exitX=1;exitY=0.5;entryX=0;entryY=0.3;'),
    edge('room-link', 'room', 'reservation', '', crowFoot + 'exitX=1;exitY=0.5;entryX=0;entryY=0.7;'),
  ]);
}

function roadmap(): TesseraTemplate {
  const quarters = [
    ['Q1', 'Discovery', 'Interview pilot teams', 'Agree on success criteria'],
    ['Q2', 'Prototype', 'Build and test a prototype', 'Approve the scope'],
    ['Q3', 'Pilot', 'Onboard three teams', 'Review pilot feedback'],
    ['Q4', 'Launch', 'Publish the release', 'Review adoption'],
  ];
  const tone: Tone[] = ['neutral', 'amber', 'blue', 'teal'];
  return template('roadmap', 'Roadmap timeline', 'Plan four quarters of work with a milestone in each quarter.', [
    caption('title', 'Product rollout', [30, 10, 320, 30], true),
    ...quarters.flatMap(([quarter, stage, work, milestone], i) => {
      const x = 30 + 180 * i;
      return [
        box(`header-${i}`, quarter, [x, 60, 150, 30], tone[i], 'fontStyle=1;'),
        box(`stage-${i}`, stage, [x, 120, 150, 40], tone[i], 'fontStyle=1;'),
        box(`work-${i}`, work, [x, 200, 150, 50], 'neutral'),
        box(`milestone-${i}`, milestone, [x, 280, 150, 50], tone[i], 'dashed=1;'),
        edge(`work-edge-${i}`, `stage-${i}`, `work-${i}`),
        edge(`milestone-edge-${i}`, `work-${i}`, `milestone-${i}`),
        ...(i ? [edge(`stage-edge-${i}`, `stage-${i - 1}`, `stage-${i}`)] : []),
      ];
    }),
  ]);
}

export const tesseraTemplates: readonly TesseraTemplate[] = [
  flowchart(), architecture(), swimlane(), kanban(), entityRelationship(), roadmap(),
];

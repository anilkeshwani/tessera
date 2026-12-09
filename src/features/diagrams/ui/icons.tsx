import type { JSX } from 'solid-js';

/**
 * The diagram editor's own icons, drawn for Tessera on the 24 px grid the app's icons use, with
 * round caps and joins and `currentColor` strokes. Shapes that stand for diagram content (the
 * shape, container, note and table tools) use a light fill so the rail reads at a glance.
 */
const P: Record<string, string> = {
  rect: '<rect x="3.5" y="6" width="17" height="12" rx="2.5" fill="currentColor" fill-opacity=".12"/>',
  ellipse: '<ellipse cx="12" cy="12" rx="8.5" ry="6.5" fill="currentColor" fill-opacity=".12"/>',
  catGeneral: '<rect x="3.5" y="3.5" width="10" height="10" rx="2" fill="currentColor" fill-opacity=".14"/><circle cx="15.5" cy="15.5" r="5"/>',
  catMisc: '<rect x="3.5" y="5" width="17" height="14" rx="3" fill="currentColor" fill-opacity=".1"/><circle cx="8" cy="12" r="1.3" fill="currentColor"/><circle cx="12" cy="12" r="1.3" fill="currentColor"/><circle cx="16" cy="12" r="1.3" fill="currentColor"/>',
  catAdvanced: '<path d="M4 18C7 6 17 18 20 6"/><circle cx="4" cy="18" r="1.8" fill="currentColor"/><circle cx="20" cy="6" r="1.8" fill="currentColor"/><path d="M7.5 9.5 4 6M16.5 14.5 20 18" opacity=".6"/>',
  catBasic: '<path d="m7 3.5 4 7H3Z"/><circle cx="17" cy="7" r="3.5"/><rect x="4" y="14" width="7" height="6.5" rx="1"/><path d="M14 14h6.5v6.5H14Z" fill="currentColor" fill-opacity=".14"/>',
  catArrows: '<path d="M3.5 9.5h9V5l8 7-8 7v-4.5h-9Z" fill="currentColor" fill-opacity=".14"/>',
  catFlow: '<rect x="2.5" y="3.5" width="8" height="5" rx="1.2"/><path d="m16.5 8.5 4 3.5-4 3.5-4-3.5Z" fill="currentColor" fill-opacity=".14"/><rect x="2.5" y="15.5" width="8" height="5" rx="1.2"/><path d="M6.5 8.5v7M10.5 6h6v2.5M16.5 15.5V18h-6"/>',
  catUml: '<rect x="4.5" y="3.5" width="15" height="17" rx="1.5"/><path d="M4.5 8h15M4.5 14h15" /><path d="M7.5 10.5h6M7.5 16.5h8" opacity=".6"/>',
  catEr: '<rect x="3.5" y="4.5" width="10" height="9" rx="1.5"/><path d="M3.5 8h10"/><path d="M13.5 9h3.5v9.5h3.5M17 18.5l3.5-2.5M17 18.5l3.5 2.5"/>',
  catBpmn: '<circle cx="5.5" cy="12" r="2.5"/><rect x="10" y="8" width="10.5" height="8" rx="2.5" fill="currentColor" fill-opacity=".14"/><path d="M8 12h2"/>',
  catMockup: '<rect x="3" y="4.5" width="18" height="15" rx="2"/><path d="M3 8.5h18"/><circle cx="5.8" cy="6.5" r=".6" fill="currentColor"/><circle cx="7.8" cy="6.5" r=".6" fill="currentColor"/><rect x="6" y="11" width="7" height="5.5" rx="1" fill="currentColor" fill-opacity=".14"/><path d="M15.5 11.5h3M15.5 14h3"/>',
  catCloud: '<path d="M7 18.5a4.5 4.5 0 0 1-.6-9A6 6 0 0 1 18 8.6a4 4 0 0 1-.5 9.9Z" fill="currentColor" fill-opacity=".12"/>',
  catNetwork: '<rect x="8.5" y="3" width="7" height="5" rx="1"/><rect x="2.5" y="16" width="7" height="5" rx="1"/><rect x="14.5" y="16" width="7" height="5" rx="1"/><path d="M12 8v4M6 16v-4h12v4"/>',
  catContainers: '<path d="m12 2.8 7.5 3.6 1.9 8.1-5.2 6.5H7.8l-5.2-6.5 1.9-8.1Z" fill="currentColor" fill-opacity=".1"/><circle cx="12" cy="12.5" r="2.6"/><path d="M12 6.5v3.4M6.6 10.7l3 1M17.4 10.7l-3 1M8.6 17.3l1.8-2.6M15.4 17.3l-1.8-2.6"/>',
  catDevice: '<rect x="6.5" y="2.5" width="11" height="19" rx="2.5"/><path d="M10.5 18.5h3"/>',
  catElectric: '<path d="M13 2.5 5.5 13.5H11L10 21.5 18.5 10H13Z" fill="currentColor" fill-opacity=".14"/>',
  catPlan: '<path d="M3.5 3.5h17v17h-17Z"/><path d="M3.5 12h7v8.5M14 3.5V9h6.5M10.5 12h2.5"/>',
  catChart: '<path d="M4 20.5V4"/><path d="M4 20h16.5"/><rect x="7" y="11" width="3" height="6.5" rx=".6" fill="currentColor" fill-opacity=".2"/><rect x="12" y="7" width="3" height="10.5" rx=".6" fill="currentColor" fill-opacity=".2"/><rect x="17" y="13" width="3" height="4.5" rx=".6" fill="currentColor" fill-opacity=".2"/>',
  catApp: '<rect x="3.5" y="3.5" width="7" height="7" rx="2"/><rect x="13.5" y="3.5" width="7" height="7" rx="2" fill="currentColor" fill-opacity=".14"/><rect x="3.5" y="13.5" width="7" height="7" rx="2" fill="currentColor" fill-opacity=".14"/><rect x="13.5" y="13.5" width="7" height="7" rx="2"/>',
  catPeople: '<circle cx="9" cy="8" r="3.2"/><path d="M3 19.5c.6-3.6 3-5.5 6-5.5s5.4 1.9 6 5.5"/><circle cx="17" cy="9" r="2.4"/><path d="M16.5 14c2.5 0 4 1.6 4.5 4.5"/>',
  layout: '<rect x="9" y="3" width="6" height="4.5" rx="1"/><rect x="3" y="16.5" width="6" height="4.5" rx="1"/><rect x="15" y="16.5" width="6" height="4.5" rx="1"/><path d="M12 7.5V12M6 16.5V12h12v4.5"/>',
  layoutCircle: '<circle cx="12" cy="12" r="7.5" stroke-dasharray="2 2.6" opacity=".7"/><circle cx="12" cy="4.5" r="2" fill="currentColor"/><circle cx="19.1" cy="14.3" r="2" fill="currentColor"/><circle cx="4.9" cy="14.3" r="2" fill="currentColor"/>',
  layoutOrganic: '<circle cx="6" cy="7" r="2.2"/><circle cx="17.5" cy="5.5" r="2.2"/><circle cx="12" cy="13" r="2.4" fill="currentColor" fill-opacity=".2"/><circle cx="5" cy="18.5" r="2.2"/><circle cx="18.5" cy="18" r="2.2"/><path d="M7.8 8.4 10.3 11.4M15.8 7 13.4 11M10.1 14.4 6.6 17M13.9 14.4l2.8 2.4"/>',
  layoutTree: '<rect x="3" y="9.5" width="5" height="5" rx="1"/><rect x="16" y="3" width="5" height="5" rx="1"/><rect x="16" y="16" width="5" height="5" rx="1"/><path d="M8 12h4V5.5h4M12 12v6.5h4"/>',
  layoutFlow: '<rect x="8.5" y="2.5" width="7" height="4.5" rx="1"/><rect x="3" y="10" width="7" height="4.5" rx="1"/><rect x="14" y="10" width="7" height="4.5" rx="1"/><rect x="8.5" y="17.5" width="7" height="4.5" rx="1"/><path d="M12 7v1.5H6.5V10M12 8.5h5.5V10M6.5 14.5V16H12v1.5M17.5 14.5V16H12"/>',
  route: '<rect x="9" y="8.5" width="6" height="7" rx="1" fill="currentColor" fill-opacity=".14"/><circle cx="3.8" cy="12" r="1.8"/><circle cx="20.2" cy="12" r="1.8"/><path d="M5.6 12H7V5.5h10V12h1.4"/>',
  importFile: '<path d="M14 3.5H7A1.5 1.5 0 0 0 5.5 5v14A1.5 1.5 0 0 0 7 20.5h10a1.5 1.5 0 0 0 1.5-1.5V8Z"/><path d="M14 3.5V8h4.5"/><path d="M12 10.5v6m0 0-2.5-2.5M12 16.5l2.5-2.5"/>',
  mermaid: '<path d="M4 19V6.5c0-1 .8-1.6 1.7-1.2L12 9l6.3-3.7c.9-.4 1.7.2 1.7 1.2V19"/><path d="M9 12.5v6.5M15 12.5v6.5" opacity=".6"/>',
  pdf: '<path d="M14 3.5H7A1.5 1.5 0 0 0 5.5 5v14A1.5 1.5 0 0 0 7 20.5h10a1.5 1.5 0 0 0 1.5-1.5V8Z"/><path d="M14 3.5V8h4.5"/><path d="M8.5 16.5v-4h1.6a1.3 1.3 0 0 1 0 2.6H8.5M13 16.5v-4h.9a2 2 0 0 1 0 4ZM16.5 12.5h-1.4v4M15.1 14.5h1.2"/>',
  replace: '<path d="M4 7.5h11m0 0-3-3m3 3-3 3"/><path d="M20 16.5H9m0 0 3-3m-3 3 3 3"/>',
  gradient: '<rect x="4" y="4" width="16" height="16" rx="3"/><path d="M8 4v16M12 4v16M16 4v16" opacity=".25"/><path d="M4 7.5 7.5 4M4 12.5 12.5 4M4 17.5 17.5 4M7.5 20 20 7.5M12.5 20 20 12.5" opacity=".55"/>',
  borders: '<path d="M4 4h16" stroke-width="2.4"/><path d="M20 4v16M4 20h16M4 4v16" stroke-dasharray="1.5 2.5" opacity=".6"/>',
  spacing: '<rect x="7.5" y="7.5" width="9" height="9" rx="1" fill="currentColor" fill-opacity=".14"/><path d="M4 4h16v16H4Z" stroke-dasharray="2 2.5" opacity=".6"/>',
  waypoints: '<circle cx="4.5" cy="18.5" r="1.8"/><circle cx="19.5" cy="5.5" r="1.8"/><path d="M6.3 18.5H12V5.5h5.7"/><rect x="10.5" y="10.5" width="3" height="3" fill="currentColor"/>',
  page: '<path d="M6.5 3.5h7l4 4v13h-11Z" fill="currentColor" fill-opacity=".1"/><path d="M13.5 3.5v4h4"/>',
  hover: '<rect x="3.5" y="7" width="10" height="10" rx="2" fill="currentColor" fill-opacity=".14"/><path d="M13.5 12h4.5m0 0-2-2m2 2-2 2"/><circle cx="20.5" cy="12" r="1" fill="currentColor"/>',
  keyboard: '<rect x="2.5" y="6" width="19" height="12" rx="2"/><path d="M6 9.5h.01M9.5 9.5h.01M13 9.5h.01M16.5 9.5h.01M6 13h.01M18 13h.01M8.5 15h7" stroke-width="2"/>',
  pointer: '<path d="M6 3.5 19 11l-6 1.6L9.8 18.5Z" fill="currentColor" fill-opacity=".14"/>',
  select: '<path d="M5.5 3.5 18 11l-5.6 1.4L9.6 18Z"/><path d="m12.6 12.6 4.2 5.4"/>',
  pan: '<path d="M8 11V5.5a1.5 1.5 0 0 1 3 0V10"/><path d="M11 10V4.5a1.5 1.5 0 0 1 3 0V10"/><path d="M14 10V6a1.5 1.5 0 0 1 3 0v7c0 4-2.5 7-6.5 7-2.8 0-4.3-1.3-5.8-3.6L3.4 14a1.6 1.6 0 0 1 2.6-1.8L8 14.5V11"/>',
  shapes: '<rect x="3.5" y="3.5" width="9" height="9" rx="2" fill="currentColor" fill-opacity=".14"/><circle cx="16" cy="15.5" r="4.5"/><path d="m5 20.5 3-5 3 5Z"/>',
  connector: '<circle cx="5" cy="6" r="2"/><circle cx="19" cy="18" r="2"/><path d="M7 6h5a2 2 0 0 1 2 2v8a2 2 0 0 0 2 2h1"/>',
  text: '<path d="M5 6.5V5h14v1.5"/><path d="M12 5v14"/><path d="M9.5 19h5"/>',
  container: '<path d="M3.5 8V6a2 2 0 0 1 2-2h4l1.5 2H18.5a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2Z" fill="currentColor" fill-opacity=".1"/><path d="M3.5 9.5h17"/>',
  table: '<rect x="3.5" y="4.5" width="17" height="15" rx="2"/><path d="M3.5 9.5h17M3.5 14.5h17M9.5 4.5v15"/>',
  note: '<path d="M5 4.5h14v9.5l-5.5 5.5H5Z" fill="currentColor" fill-opacity=".14"/><path d="M19 14h-5.5v5.5"/><path d="M8.5 9h7M8.5 12.5h4"/>',
  painter: '<rect x="4" y="3.5" width="13" height="6" rx="1.5"/><path d="M17 6.5h2.5v5H11v3"/><rect x="9.5" y="14.5" width="3" height="6" rx="1"/>',
  layers: '<path d="m12 3.5 8.5 4.5-8.5 4.5L3.5 8Z" fill="currentColor" fill-opacity=".14"/><path d="m3.5 12 8.5 4.5 8.5-4.5"/><path d="m3.5 16 8.5 4.5 8.5-4.5"/>',
  pages: '<rect x="6.5" y="3.5" width="12" height="15" rx="2"/><path d="M4.5 7v11.5a2 2 0 0 0 2 2H15"/>',
  minimap: '<rect x="3.5" y="5" width="17" height="14" rx="2"/><rect x="11" y="11" width="6.5" height="5" rx="1" fill="currentColor" fill-opacity=".2"/>',
  fit: '<path d="M4 9V5.5A1.5 1.5 0 0 1 5.5 4H9M15 4h3.5A1.5 1.5 0 0 1 20 5.5V9M20 15v3.5a1.5 1.5 0 0 1-1.5 1.5H15M9 20H5.5A1.5 1.5 0 0 1 4 18.5V15"/><rect x="8.5" y="8.5" width="7" height="7" rx="1.5"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  minus: '<path d="M5 12h14"/>',
  find: '<circle cx="10.5" cy="10.5" r="6"/><path d="m15 15 5 5"/>',
  export: '<path d="M12 15V4m0 0-4 4m4-4 4 4"/><path d="M5 13v5.5A1.5 1.5 0 0 0 6.5 20h11a1.5 1.5 0 0 0 1.5-1.5V13"/>',
  more: '<circle cx="5.5" cy="12" r="1.4" fill="currentColor"/><circle cx="12" cy="12" r="1.4" fill="currentColor"/><circle cx="18.5" cy="12" r="1.4" fill="currentColor"/>',
  undo: '<path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>',
  redo: '<path d="m15 14 5-5-5-5"/><path d="M20 9H9.5a5.5 5.5 0 0 0 0 11H13"/>',
  close: '<path d="M6 6l12 12M18 6 6 18"/>',
  star: '<path d="m12 4 2.4 5 5.4.7-4 3.8 1 5.4L12 16.3 7.2 19l1-5.4-4-3.8 5.4-.7Z"/>',
  starFilled: '<path d="m12 4 2.4 5 5.4.7-4 3.8 1 5.4L12 16.3 7.2 19l1-5.4-4-3.8 5.4-.7Z" fill="currentColor"/>',
  clock: '<circle cx="12" cy="12" r="8"/><path d="M12 8v4.5l3 2"/>',
  chevronRight: '<path d="m9.5 6 6 6-6 6"/>',
  chevronDown: '<path d="m6 9.5 6 6 6-6"/>',
  eye: '<path d="M2.5 12s3.5-6.5 9.5-6.5 9.5 6.5 9.5 6.5-3.5 6.5-9.5 6.5S2.5 12 2.5 12Z"/><circle cx="12" cy="12" r="2.8"/>',
  eyeOff: '<path d="M4 4l16 16"/><path d="M9.9 6A9.5 9.5 0 0 1 12 5.5C18 5.5 21.5 12 21.5 12a16 16 0 0 1-3 3.7M6.3 7.6A15.8 15.8 0 0 0 2.5 12S6 18.5 12 18.5a9 9 0 0 0 4-.9"/>',
  lock: '<rect x="5" y="10.5" width="14" height="9.5" rx="2"/><path d="M8 10.5V8a4 4 0 0 1 8 0v2.5"/>',
  unlock: '<rect x="5" y="10.5" width="14" height="9.5" rx="2"/><path d="M8 10.5V8a4 4 0 0 1 7.7-1.5"/>',
  link: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>',
  trash: '<path d="M4.5 7h15M9.5 7V5h5v2M6.5 7l1 12.5h9l1-12.5"/>',
  duplicate: '<rect x="8.5" y="8.5" width="11" height="11" rx="2"/><path d="M15.5 8.5V6a1.5 1.5 0 0 0-1.5-1.5H6A1.5 1.5 0 0 0 4.5 6v8A1.5 1.5 0 0 0 6 15.5h2.5"/>',
  group: '<rect x="3.5" y="3.5" width="17" height="17" rx="2" stroke-dasharray="3 2.5"/><rect x="7" y="7" width="5" height="5" rx="1"/><rect x="12" y="12" width="5" height="5" rx="1"/>',
  ungroup: '<rect x="4" y="4" width="7" height="7" rx="1.5"/><rect x="13" y="13" width="7" height="7" rx="1.5"/><path d="M15 4.5h3a1.5 1.5 0 0 1 1.5 1.5v3M9 19.5H6A1.5 1.5 0 0 1 4.5 18v-3"/>',
  front: '<rect x="8" y="8" width="11" height="11" rx="2" fill="currentColor" fill-opacity=".2"/><path d="M15.5 5.5V5A1.5 1.5 0 0 0 14 3.5H5A1.5 1.5 0 0 0 3.5 5v9A1.5 1.5 0 0 0 5 15.5h.5"/>',
  back: '<rect x="3.5" y="3.5" width="11" height="11" rx="2" fill="currentColor" fill-opacity=".2"/><path d="M17.5 8.5h1A1.5 1.5 0 0 1 20 10v8.5a1.5 1.5 0 0 1-1.5 1.5H10A1.5 1.5 0 0 1 8.5 18.5v-1"/>',
  alignLeft: '<path d="M4 3.5v17"/><rect x="7" y="6" width="12" height="4.5" rx="1"/><rect x="7" y="13.5" width="7" height="4.5" rx="1"/>',
  alignCenter: '<path d="M12 3.5v17"/><rect x="5" y="6" width="14" height="4.5" rx="1"/><rect x="8" y="13.5" width="8" height="4.5" rx="1"/>',
  alignRight: '<path d="M20 3.5v17"/><rect x="5" y="6" width="12" height="4.5" rx="1"/><rect x="10" y="13.5" width="7" height="4.5" rx="1"/>',
  alignTop: '<path d="M3.5 4h17"/><rect x="6" y="7" width="4.5" height="12" rx="1"/><rect x="13.5" y="7" width="4.5" height="7" rx="1"/>',
  alignMiddle: '<path d="M3.5 12h17"/><rect x="6" y="5" width="4.5" height="14" rx="1"/><rect x="13.5" y="8" width="4.5" height="8" rx="1"/>',
  alignBottom: '<path d="M3.5 20h17"/><rect x="6" y="5" width="4.5" height="12" rx="1"/><rect x="13.5" y="10" width="4.5" height="7" rx="1"/>',
  distributeH: '<path d="M3.5 4v16M20.5 4v16"/><rect x="9.5" y="7" width="5" height="10" rx="1"/>',
  distributeV: '<path d="M4 3.5h16M4 20.5h16"/><rect x="7" y="9.5" width="10" height="5" rx="1"/>',
  routeStraight: '<circle cx="5" cy="19" r="1.8"/><circle cx="19" cy="5" r="1.8"/><path d="M6.3 17.7 17.7 6.3"/>',
  routeOrthogonal: '<circle cx="5" cy="19" r="1.8"/><circle cx="19" cy="5" r="1.8"/><path d="M5 17.2V12h14V6.8"/>',
  routeCurved: '<circle cx="5" cy="19" r="1.8"/><circle cx="19" cy="5" r="1.8"/><path d="M5 17.2C5 9 19 15 19 6.8"/>',
  routeElbow: '<circle cx="5" cy="19" r="1.8"/><circle cx="19" cy="5" r="1.8"/><path d="M6.8 19H12V5h5.2"/>',
  headNone: '<path d="M4 12h16"/>',
  headArrow: '<path d="M4 12h15"/><path d="m14 7 5 5-5 5"/>',
  headBlock: '<path d="M4 12h11"/><path d="M14 7.5 20 12l-6 4.5Z" fill="currentColor"/>',
  headOpen: '<path d="M4 12h10"/><path d="M14 7.5 20 12l-6 4.5Z"/>',
  headDiamond: '<path d="M4 12h8"/><path d="m12 12 4-4 4 4-4 4Z" fill="currentColor"/>',
  headCircle: '<path d="M4 12h11"/><circle cx="17.5" cy="12" r="2.8" fill="currentColor"/>',
  headMany: '<path d="M4 12h16M14 12l6-5M14 12l6 5"/>',
  dashed: '<path d="M3.5 12h4M10 12h4M16.5 12h4"/>',
  dotted: '<path d="M4 12h.01M8 12h.01M12 12h.01M16 12h.01M20 12h.01" stroke-width="2.4"/>',
  solid: '<path d="M3.5 12h17"/>',
  bold: '<path d="M7 5h6a3.5 3.5 0 0 1 0 7H7Zm0 7h7a3.5 3.5 0 0 1 0 7H7Z"/>',
  italic: '<path d="M10 5h8M6 19h8M14 5l-4 14"/>',
  underline: '<path d="M7 4.5V11a5 5 0 0 0 10 0V4.5M5.5 20h13"/>',
  textLeft: '<path d="M4 6h16M4 10h10M4 14h16M4 18h10"/>',
  textCenter: '<path d="M4 6h16M7 10h10M4 14h16M7 18h10"/>',
  textRight: '<path d="M4 6h16M10 10h10M4 14h16M10 18h10"/>',
  rounded: '<path d="M4.5 19.5V11A6.5 6.5 0 0 1 11 4.5h8.5"/>',
  shadow: '<rect x="4" y="4" width="12" height="12" rx="2"/><path d="M18.5 7.5v9a2 2 0 0 1-2 2h-9" opacity=".55"/>',
  sketch: '<path d="M4 17c2-1 3-5 5-5s1.5 5 4 5 3-9 7-9"/>',
  swatchNone: '<rect x="4" y="4" width="16" height="16" rx="3"/><path d="M5 19 19 5"/>',
  dropper: '<path d="m14.5 5.5 4 4M16.5 3.5l4 4-3 3-4-4Z"/><path d="m13.5 6.5-8 8V18.5h4l8-8"/>',
  wand: '<path d="m4 20 11-11M14 4l.6 1.9L16.5 6.5l-1.9.6L14 9l-.6-1.9-1.9-.6 1.9-.6ZM19 9l.4 1.1 1.1.4-1.1.4L19 12l-.4-1.1-1.1-.4 1.1-.4Z"/>',
  sparkle: '<path d="M12 3.5 13.8 10l6.7 2-6.7 2-1.8 6.5-1.8-6.5L3.5 12l6.7-2Z"/>',
  library: '<rect x="3.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="3.5" width="7" height="7" rx="3.5"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.5"/><path d="m17 13.5 3.5 7h-7Z"/>',
  grid: '<path d="M4 9h16M4 15h16M9 4v16M15 4v16" opacity=".7"/><rect x="4" y="4" width="16" height="16" rx="2"/>',
  ruler: '<rect x="3" y="8" width="18" height="8" rx="1.5"/><path d="M7 8v3M11 8v4M15 8v3M19 8v4"/>',
  code: '<path d="m8.5 8-4 4 4 4M15.5 8l4 4-4 4"/>',
  diagram: '<rect x="3.5" y="4" width="7" height="5" rx="1.5"/><rect x="13.5" y="15" width="7" height="5" rx="1.5"/><rect x="3.5" y="15" width="7" height="5" rx="1.5"/><path d="M7 9v6M10.5 17.5h3"/>',
};

export function DgIcon(props: { name: string; size?: number; class?: string; style?: JSX.CSSProperties }) {
  return (
    <svg
      class={`dg-icon ${props.class ?? ''}`}
      width={props.size ?? 18}
      height={props.size ?? 18}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="1.6"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
      style={props.style}
      innerHTML={P[props.name] ?? P.shapes}
    />
  );
}

export const ICON_NAMES = Object.keys(P);

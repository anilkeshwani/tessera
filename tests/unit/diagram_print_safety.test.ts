import { describe, expect, it } from 'vitest';
import { buildPrintHtml, checkedExportSvg, checkedSvgFile, svgUseExpansion } from '../../src/features/diagrams/printDocument';

const NS = 'xmlns="http://www.w3.org/2000/svg"';

/** Nested groups that each draw the previous one twice: about 1 KB that renders 2^depth rects. */
function useBomb(depth: number): string {
  let defs = '<g id="a0"><rect width="1" height="1" fill="red"/></g>';
  for (let i = 1; i <= depth; i++) defs += `<g id="a${i}"><use href="#a${i - 1}"/><use href="#a${i - 1}"/></g>`;
  return `<svg ${NS} width="100" height="100"><defs>${defs}</defs><use href="#a${depth}"/></svg>`;
}

const page = (svg: string) => ({ name: 'Bomb', svg, width: 100, height: 100, links: [] });
const opts = { paper: { width: 400, height: 600 }, landscape: false, fit: true, margins: 20 };

describe('SVG use expansion cap', () => {
  it('counts references times fan-out', () => {
    expect(svgUseExpansion(useBomb(3))).toBeGreaterThan(8);
    expect(svgUseExpansion(useBomb(18))).toBeGreaterThan(200_000);
    expect(svgUseExpansion(`<svg ${NS}><g id="a"><use href="#a"/></g></svg>`)).toBe(Infinity);
  });

  it('refuses a use bomb before printing or previewing', () => {
    expect(() => checkedExportSvg(useBomb(18), 'Bomb')).toThrow(/Bomb/);
    expect(() => buildPrintHtml([page(useBomb(18))], opts)).toThrow(/Bomb/);
    expect(() => checkedExportSvg(`<svg ${NS}><g id="a"><use href="#b"/></g><g id="b"><use href="#a"/></g></svg>`, 'Loop')).toThrow(/Loop/);
  });

  it('keeps ordinary reuse', () => {
    expect(checkedExportSvg(useBomb(4), 'Small')).toBe(useBomb(4));
  });
});

describe('SVG file check', () => {
  // A file export in the shape the engine writes: XML declaration, doctype, the editable copy in
  // `content` (whose text may hold links) and HTML labels in foreignObject.
  const engineFile = '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd">\n' +
    `<svg ${NS} xmlns:xlink="http://www.w3.org/1999/xlink" version="1.1" width="201px" height="81px" viewBox="-0.5 -0.5 201 81" ` +
    'content="&lt;mxfile&gt;&lt;diagram name=&quot;P&quot;&gt;&lt;UserObject link=&quot;https://example.org/a&quot;/&gt;&lt;/diagram&gt;&lt;/mxfile&gt;" ' +
    'style="background: transparent; background-color: light-dark(#ffffff, #121212);"><defs><style type="text/css">' +
    '@font-face { font-family: "Tile"; src: url(data:font/woff2;base64,AAAA); }</style></defs><g><g data-cell-id="0"><g data-cell-id="1">' +
    '<a xlink:href="https://example.org/a"><rect x="0" y="0" width="200" height="80" fill="#eef" stroke="#336" pointer-events="all"/></a>' +
    '<g transform="translate(-0.5 -0.5)"><switch><foreignObject pointer-events="none" width="100%" height="100%" requiredFeatures="http://www.w3.org/TR/SVG11/feature#Extensibility" style="overflow: visible; text-align: left;">' +
    '<div xmlns="http://www.w3.org/1999/xhtml" style="display: flex; align-items: unsafe center; width: 198px; height: 1px; padding-top: 40px; margin-left: 1px;">' +
    '<div style="box-sizing: border-box; font-size: 0px; text-align: center;"><div style="display: inline-block; font-size: 12px; font-family: Helvetica; color: light-dark(#000000, #ffffff);"><b>Bold</b> label&nbsp;</div></div></div>' +
    '</foreignObject><text x="100" y="44" fill="light-dark(#000000, #ffffff)" font-family="Helvetica" font-size="12px" text-anchor="middle">Bold label</text></switch></g>' +
    '</g></g></g><switch><g requiredFeatures="http://www.w3.org/TR/SVG11/feature#Extensibility"/><a transform="translate(0,-5)" xlink:href="https://www.drawio.com/doc/faq/svg-export-text-problems" target="_blank"><text text-anchor="middle" font-size="10px" x="50%" y="100%">Text is not SVG - cannot display</text></a></switch></svg>';

  it('accepts the engine file shape', () => {
    expect(checkedSvgFile(engineFile)).toBe(engineFile);
  });

  it('keeps shape links to notes', () => {
    const linked = `<svg ${NS} xmlns:xlink="http://www.w3.org/1999/xlink"><a xlink:href="[[Tool shed inventory]]"><rect width="1" height="1"/></a></svg>`;
    expect(checkedSvgFile(linked)).toBe(linked);
  });

  it.each([
    ['single-quoted remote image', `<svg ${NS}><image href='https://evil.example/a.png' width="10" height="10"/></svg>`],
    ['prefixed script', `<svg ${NS} xmlns:s="http://www.w3.org/2000/svg"><s:script>fetch('https://evil.example')</s:script></svg>`],
    ['stylesheet instruction', `<?xml-stylesheet href="https://evil.example/x.css" type="text/css"?><svg ${NS}></svg>`],
    ['content attribute hiding onload', `<svg ${NS} aria-label=' content="' onload="alert(1)" data-x='"'></svg>`],
    ['CSS image-set', `<svg ${NS}><style>rect{fill:red}svg{background-image:image-set("https://evil.example/a.png" 1x)}</style></svg>`],
    ['CSS escaped url', `<svg ${NS}><style>svg{background:u\\72l(https://evil.example/a.png)}</style></svg>`],
    ['CSS escaped import', `<svg ${NS}><style>@\\69mport "https://evil.example/x.css";</style></svg>`],
    ['entity-encoded javascript link', `<svg ${NS}><a href='&#106;avascript:alert(1)'><text>x</text></a></svg>`],
    ['prefixed HTML image', `<svg ${NS}><foreignObject><h:img xmlns:h="http://www.w3.org/1999/xhtml" src='https://evil.example/a.png'/></foreignObject></svg>`],
    ['remote image', `<svg ${NS}><image href="https://evil.example/a.png"/></svg>`],
    ['use bomb', useBomb(18)],
    ['javascript link split by a tab', `<svg ${NS}><a href="java&#9;script:alert(1)"><text>x</text></a></svg>`],
    ['protocol-relative link', `<svg ${NS}><a href="//evil.example/"><text>x</text></a></svg>`],
    ['doctype with internal subset', `<?xml version="1.0"?><!DOCTYPE svg [<!ENTITY a "b">]><svg ${NS}></svg>`],
  ])('rejects %s', (_, hostile) => {
    expect(() => checkedSvgFile(hostile)).toThrow();
  });
});

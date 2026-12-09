import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readDiagram, type DiagramCell, type DiagramPage } from '../../src/features/diagrams/model/reader';
import { NEUTRALS, PALETTES, TEXT } from '../../src/features/diagrams/presets';
import { demoAccent, diagramKit } from '../../src/platform/demoDiagrams';
import { demoVaultFiles } from '../../src/platform/demoVault';
import { northlightDiagramFiles } from '../../scripts/northlight_diagrams/northlight_diagrams';
// @ts-expect-error plain JS generator, also run on its own from the command line
import { buildVault } from '../../scripts/generate_remote_test_vault.mjs';

/*
 * Structure checks for the twelve demo diagrams: six in the demo vault and six in the Northlight
 * vault. Rendering, opening and SVG export are checked in tests/e2e/diagrams_demo_quality.spec.ts.
 */

const NORTHLIGHT_DIR = join(process.cwd(), 'scripts/northlight_diagrams');

function northlightFiles(): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (name.endsWith('.drawio')) out[relative(NORTHLIGHT_DIR, p)] = readFileSync(p, 'utf8');
    }
  };
  walk(NORTHLIGHT_DIR);
  return out;
}

const demo = demoVaultFiles(new Date('2026-12-01T10:00:00Z'));
const demoDiagrams = Object.entries(demo).filter(([p]) => p.endsWith('.drawio')).map(([p, x]) => [p, x as string] as const);
const demoNotes = Object.keys(demo).filter((p) => p.endsWith('.md'));
const northlight = Object.entries(northlightFiles());
const northlightPaths: string[] = (buildVault() as { path: string }[]).map((f) => f.path);

interface Box { x: number; y: number; w: number; h: number }

/** Absolute bounds of each vertex on a page, children offset by their containers. */
function absoluteBoxes(page: DiagramPage): Map<string, Box> {
  const byId = new Map(page.cells.map((c) => [c.id, c]));
  const out = new Map<string, Box>();
  const place = (c: DiagramCell): Box | null => {
    const known = out.get(c.id);
    if (known) return known;
    const g = c.geometry;
    if (c.kind !== 'vertex' || !g || g.relative) return null;
    const parent = c.parentId ? byId.get(c.parentId) : undefined;
    const origin = parent && parent.kind === 'vertex' ? place(parent) : { x: 0, y: 0, w: 0, h: 0 };
    if (!origin) return null;
    const box = { x: origin.x + g.x, y: origin.y + g.y, w: g.width, h: g.height };
    out.set(c.id, box);
    return box;
  };
  page.cells.forEach(place);
  return out;
}

const overlap = (a: Box, b: Box) => Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) > 0.5 && Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) > 0.5;

function checkStructure(path: string, xml: string): DiagramPage[] {
  const doc = readDiagram(xml);
  if ('error' in doc) throw new Error(`${path}: ${doc.message}`);
  expect(doc.ambiguous, path).toBe(false);
  expect(doc.pages.length, path).toBeGreaterThan(0);
  for (const page of doc.pages) {
    const where = `${path} / ${page.name}`;
    const byId = new Map(page.cells.map((c) => [c.id, c]));
    const layers = new Set(page.cells.filter((c) => c.isLayer).map((c) => c.id));

    // Every connector starts and ends on a shape that exists on the same page.
    for (const edge of page.cells.filter((c) => c.kind === 'edge')) {
      for (const end of [edge.sourceId, edge.targetId]) {
        expect(end, `${where}: connector ${edge.id} has a loose end`).toBeTruthy();
        expect(byId.get(end!)?.kind, `${where}: connector ${edge.id} points at ${end}`).toBe('vertex');
      }
    }

    // Shapes that are not inside a container do not overlap, across all layers.
    const boxes = absoluteBoxes(page);
    const top = page.cells.filter((c) => c.kind === 'vertex' && c.parentId && layers.has(c.parentId) && boxes.has(c.id));
    for (let i = 0; i < top.length; i++) {
      for (let j = i + 1; j < top.length; j++) {
        expect(overlap(boxes.get(top[i].id)!, boxes.get(top[j].id)!), `${where}: ${top[i].id} overlaps ${top[j].id}`).toBe(false);
      }
    }

    // Fitted into a 1440 x 900 window beside the style panel, labels stay at 12 px or more.
    const all = [...boxes.values()];
    const width = Math.max(...all.map((b) => b.x + b.w)) - Math.min(...all.map((b) => b.x));
    const height = Math.max(...all.map((b) => b.y + b.h)) - Math.min(...all.map((b) => b.y));
    expect(width, `${where}: width`).toBeLessThanOrEqual(820);
    expect(height, `${where}: height`).toBeLessThanOrEqual(640);
    for (const c of page.cells) {
      const size = Number(c.styleMap.fontSize ?? 12);
      if (c.labelText.trim()) expect(size, `${where}: ${c.id} font size`).toBeGreaterThanOrEqual(12);
    }
  }
  return doc.pages;
}

const links = (pages: DiagramPage[]) =>
  pages.flatMap((p) => p.cells.map((c) => c.link).filter((l): l is string => !!l)).map((l) => /^\[\[([^\]#|]+)/.exec(l)?.[1] ?? l);

describe('diagram kit colors', () => {
  it('match the Mosaic palette and neutrals in presets.ts', () => {
    for (const sw of PALETTES.mosaic) {
      expect(demoAccent(sw.name as Parameters<typeof demoAccent>[0]), sw.name).toEqual({ ink: sw.ink, tint: sw.tint });
    }
    const { s } = diagramKit('Cobalt');
    expect(s.INK).toBe(`light-dark(${TEXT[0]},${TEXT[1]})`);
    expect(s.CARD).toBe(`light-dark(${NEUTRALS[0].pair[0]},${NEUTRALS[0].pair[1]})`);
  });
});

describe('demo vault diagrams', () => {
  it('has six diagrams', () => {
    expect(demoDiagrams.map(([p]) => p).sort()).toEqual([
      'Diagrams/Community roadmap.drawio', 'Diagrams/Garden sensor network.drawio', 'Diagrams/Garden workflow.drawio',
      'Diagrams/Seed swap day.drawio', 'Diagrams/Tool library data.drawio', 'Diagrams/Volunteer app architecture.drawio',
    ]);
  });

  it.each(demoDiagrams)('%s is well formed and links to demo notes', (path, xml) => {
    const pages = checkStructure(path, xml);
    const found = links(pages);
    expect(found.length, path).toBeGreaterThan(0);
    for (const target of found) expect(demoNotes.some((n) => n.endsWith(`/${target}.md`) || n === `${target}.md`), `${path} links ${target}`).toBe(true);
  });
});

describe('Northlight diagrams', () => {
  it('has six diagrams, each written into the generated vault', () => {
    expect(northlight.map(([p]) => p).sort()).toEqual([
      'Home map.drawio', 'People/Team.drawio', 'Projects/Spring release plan.drawio', 'Projects/Wholesale portal architecture.drawio',
      'Roasts/Bean to cup.drawio', 'Suppliers/Sourcing map.drawio',
    ]);
    const vault = new Map((buildVault() as { path: string; bytes: Buffer }[]).map((f) => [f.path, f.bytes.toString('utf8')]));
    for (const [path, xml] of northlight) expect(vault.get(path), path).toBe(xml);
  });

  it('match their builder', () => {
    expect(Object.fromEntries(northlight)).toEqual(northlightDiagramFiles());
  });

  it.each(northlight)('%s is well formed and links to Northlight notes', (path, xml) => {
    const pages = checkStructure(path, xml);
    const found = links(pages);
    expect(found.length, path).toBeGreaterThan(0);
    for (const target of found) expect(northlightPaths.includes(`${target}.md`), `${path} links ${target}`).toBe(true);
  });
});

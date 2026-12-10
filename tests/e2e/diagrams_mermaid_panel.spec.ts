import type { Page } from '@playwright/test';
import type { DiagramSession } from '../../src/features/diagrams/session';
import type { MermaidOp } from '../../src/features/diagrams/protocolAreas';
import { boot, expect, seed, test } from './panes_harness';

const file = 'Text edits.drawio';
const source = `<mxfile>
  <diagram id="main" name="Main"><mxGraphModel><root>
    <mxCell id="0"/><mxCell id="1" parent="0"/>
    <object id="anchor" label="Anchor" owner="team" link="https://example.com/">
      <mxCell style="html=1;whiteSpace=wrap;" vertex="1" parent="1">
        <mxGeometry x="40" y="40" width="120" height="60" as="geometry"/>
      </mxCell>
    </object>
  </root></mxGraphModel></diagram>
  <diagram id="other" name="Other"><mxGraphModel><root>
    <mxCell id="0"/><mxCell id="1" parent="0"/>
  </root></mxGraphModel></diagram>
</mxfile>`;

type Stage = HTMLElement & { dgSession: DiagramSession };

function stage(page: Page) {
  return page.locator('.dg-stage:visible');
}

function modelSnapshot(page: Page) {
  return page.frameLocator('.dg-stage:visible iframe').locator('body').evaluate(() => {
    type Cell = { id: string; value: string; geometry: { x: number; y: number; width: number; height: number } };
    type Model = {
      nextId: number;
      cells: Record<string, Cell>;
      isVertex: (cell: Cell) => boolean;
      isEdge: (cell: Cell) => boolean;
      getTerminal: (cell: Cell, source: boolean) => Cell | null;
    };
    const w = window as unknown as {
      __dg: { graph: { model: Model }; ui: { editor: { undoManager: { indexOfNextAdd: number; history: unknown[] } } } };
      mxCodec: new () => { encode(model: Model): Element };
      mxUtils: { getXml(node: Element): string };
    };
    const { model } = w.__dg.graph;
    const undo = w.__dg.ui.editor.undoManager;
    const cells = Object.values(model.cells);
    return {
      xml: w.mxUtils.getXml(new w.mxCodec().encode(model)),
      revisionState: { undo: undo.indexOfNextAdd, history: undo.history.length, nextId: model.nextId },
      vertices: cells.filter((cell) => model.isVertex(cell)).map(({ id, geometry: { x, y, width, height } }) => ({ id, x, y, width, height })),
      edges: cells.filter((cell) => model.isEdge(cell)).map((cell) => ({
        id: cell.id, source: model.getTerminal(cell, true)?.id, target: model.getTerminal(cell, false)?.id,
      })),
    };
  });
}

async function openPanel(page: Page) {
  await boot(page);
  await seed(page, { [file]: source });
  await page.evaluate((path) => window.__tessera!.workspace.openFile(path), file);
  await expect(page.locator('.dg-rail')).toBeVisible({ timeout: 30_000 });
  await page.evaluate(() => window.__tessera!.commands.execute('diagrams:toggle-text-panel'));
  const panel = page.getByRole('complementary', { name: 'Mermaid text' });
  const textarea = panel.getByRole('textbox', { name: 'Mermaid source' });
  await expect(textarea).toHaveValue(/n_anchor\["Anchor"\]/);
  return { panel, textarea, apply: panel.getByRole('button', { name: 'Apply', exact: true }) };
}

test.describe('Mermaid text panel', () => {
  test.skip(({ isMobile }) => !!isMobile, 'desktop only');

  test('adds two shapes and one connector without overlap and restores the model with one undo', async ({ app: page }) => {
    const { textarea, apply } = await openPanel(page);
    const before = await modelSnapshot(page);
    await textarea.fill((await textarea.inputValue()) + 'a["Alpha"]\nb(("Beta"))\na -->|"Next"| b\n');
    await expect(apply).toBeEnabled();
    await textarea.press('ControlOrMeta+Enter');
    await expect(textarea).toHaveValue(/n_alpha -->\|"Next"\| n_beta/);
    const after = await modelSnapshot(page);
    const anchor = after.vertices.find((cell) => cell.id === 'anchor')!;
    const added = after.vertices.filter((cell) => cell.id !== 'anchor');
    expect(anchor).toEqual(before.vertices[0]);
    expect(added).toHaveLength(2);
    expect(after.edges).toHaveLength(1);
    expect([after.edges[0].source, after.edges[0].target].sort()).toEqual(added.map((cell) => cell.id).sort());
    for (const vertex of added) {
      for (const other of after.vertices) {
        if (vertex.id === other.id) continue;
        const overlap = vertex.x < other.x + other.width && vertex.x + vertex.width > other.x &&
          vertex.y < other.y + other.height && vertex.y + vertex.height > other.y;
        expect(overlap).toBe(false);
      }
    }
    await expect.poll(() => stage(page).evaluate((el: Stage) => el.dgSession.selection().ids.slice().sort())).toEqual(
      [...added.map((cell) => cell.id), after.edges[0].id].sort(),
    );
    await page.locator('.dg-top button[aria-label="Undo"]').click();
    await expect.poll(async () => (await modelSnapshot(page)).xml).toBe(before.xml);
  });

  test('preserves stale text on a canvas edit and on a page switch until reloaded', async ({ app: page }) => {
    const { textarea, apply, panel } = await openPanel(page);
    const draft = (await textarea.inputValue()) + 'db["Database"]\n';
    await textarea.fill(draft);
    await expect(apply).toBeEnabled();
    await stage(page).evaluate(async (el: Stage) => {
      const { engine } = el.dgSession;
      await engine.call('reveal', 'anchor', undefined, { select: true });
      await engine.call('setLabel', 'Canvas edit');
    });
    await expect(panel.getByRole('button', { name: 'Reload text' })).toBeVisible();
    await expect(apply).toBeDisabled();
    await expect(textarea).toHaveValue(draft);
    await panel.getByRole('button', { name: 'Reload text' }).click();
    await expect(textarea).toHaveValue(/n_canvas_edit\["Canvas edit"\]/);

    await textarea.fill((await textarea.inputValue()) + 'db["Database"]\n');
    await expect(apply).toBeEnabled();
    await stage(page).evaluate((el: Stage) => el.dgSession.engine.call('page', 'select', 1));
    await expect(panel.getByRole('button', { name: 'Reload text' })).toBeVisible();
    await expect(apply).toBeDisabled();
    await expect(textarea).toHaveValue(/db\["Database"\]/);
    await panel.getByRole('button', { name: 'Reload text' }).click();
    await expect(textarea).toHaveValue('flowchart TD\n');
  });

  test('rolls back the first operation when the second fails through the frame API', async ({ app: page }) => {
    await openPanel(page);
    const before = await modelSnapshot(page);
    const ops: MermaidOp[] = [
      { op: 'addNode', ref: 'good', form: 'rect', text: 'Good', near: null },
      { op: 'addEdge', source: 'good', target: 'missing', operator: '-->', text: null },
    ];
    const result = await stage(page).evaluate(async (el: Stage, changes) => {
      const { engine } = el.dgSession;
      const { revision, pageId } = await engine.call('revision');
      const result = await engine.call('applyMermaid', changes, { revision, pageId });
      return { result, revision, current: (await engine.call('revision')).revision };
    }, ops);
    expect(result.result).toEqual({ ok: false, error: 'A connector endpoint does not exist.' });
    expect(result.current).toBe(result.revision);
    expect(await modelSnapshot(page)).toEqual(before);
    expect(await page.evaluate((path) => window.__tessera!.vault.read(path), file)).toBe(source);
  });

  test('refuses a connector to a locked shape', async ({ app: page }) => {
    await openPanel(page);
    const frame = page.frames().find((f) => f.url().includes('frame.html'))!;
    await frame.evaluate(() => {
      const { model } = (window as unknown as { __dg: { graph: { model: { getCell(id: string): { style: string }; setStyle(c: unknown, s: string): void } } } }).__dg.graph;
      const anchor = model.getCell('anchor');
      model.setStyle(anchor, `${anchor.style ?? ''};locked=1;`);
    });
    const result = await stage(page).evaluate(async (el: Stage) => {
      const { engine } = el.dgSession;
      const { revision, pageId } = await engine.call('revision');
      return engine.call('applyMermaid', [
        { op: 'addNode', ref: 'fresh', form: 'rect', text: 'Fresh', near: null },
        { op: 'addEdge', source: 'fresh', target: 'anchor', operator: '-->', text: null },
      ], { revision, pageId });
    });
    expect(result).toEqual({ ok: false, error: 'Unlock the shape or its layer to edit it.' });
  });

  test('escapes a wrapped HTML label and preserves the wrapper properties', async ({ app: page }) => {
    const { textarea, apply } = await openPanel(page);
    const draft = (await textarea.inputValue()).replace('["Anchor"]', '["#lt;b#gt;Literal#lt;/b#gt;"]');
    await textarea.fill(draft);
    await expect(apply).toBeEnabled();
    await apply.click();
    await expect(textarea).toHaveValue(/n_b_literal_b\["#lt;b#gt;Literal#lt;\/b#gt;"\]/);
    const { xml } = await modelSnapshot(page);
    const wrapper = await page.evaluate((text) => {
      const el = new DOMParser().parseFromString(text, 'application/xml').querySelector('object[id="anchor"]')!;
      return { label: el.getAttribute('label'), owner: el.getAttribute('owner'), link: el.getAttribute('link') };
    }, xml);
    expect(wrapper).toEqual({ label: '&lt;b&gt;Literal&lt;/b&gt;', owner: 'team', link: 'https://example.com/' });
  });

  test('round-trips each stock form and operator in the engine', async ({ app: page }) => {
    const { textarea, apply } = await openPanel(page);
    const forms = [
      'rect["Rect"]', 'round("Round")', 'circle(("Circle"))', 'stadium(["Stadium"])',
      'rhombus{"Rhombus"}', 'hexagon{{"Hexagon"}}', 'cylinder[("Cylinder")]', 'parallelogram[/"Parallelogram"/]',
    ];
    const edges = [
      'n_anchor --> rect', 'n_anchor --- round', 'n_anchor <--> circle', 'n_anchor -.-> stadium',
      'n_anchor -.- rhombus', 'n_anchor ==> hexagon', 'n_anchor === cylinder',
    ];
    await textarea.fill((await textarea.inputValue()) + [...forms, ...edges].join('\n') + '\n');
    await expect(apply).toBeEnabled();
    await apply.click();
    await expect(textarea).toHaveValue(/n_anchor === n_cylinder/);
    const regenerated = await textarea.inputValue();
    for (const form of forms) expect(regenerated).toContain('n_' + form);
    for (const edge of edges) {
      const [start, op, target] = edge.split(' ');
      expect(regenerated).toContain(`${start} ${op} n_${target}`);
    }
    const model = await modelSnapshot(page);
    for (const edge of model.edges) {
      const target = model.vertices.find((vertex) => vertex.id === edge.target)!;
      expect(target.y).toBe(140);
    }
  });
});

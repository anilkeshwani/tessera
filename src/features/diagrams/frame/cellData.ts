import { buildLinkAction, isDiagramTag, isPropertyName, isXmlText, parseLinkAction } from '../linkActions';
import type { CellDataApi } from '../protocolAreas';
import { ctx, requireEditable, requireUnlocked } from './ctx';
import { sanitizeLabelHtml } from './sanitize';

/* eslint-disable @typescript-eslint/no-explicit-any */
const BUILT_IN = new Set(['id', 'label', 'placeholders', 'tooltip', 'tags', 'link', 'xmlns']);

export function plainCellLabel(cell: any): string {
  const graph = ctx.graph;
  const label = String(graph.getLabel(cell) ?? '');
  if (!graph.isHtmlLabel(cell)) return label;
  const template = document.createElement('template');
  template.innerHTML = sanitizeLabelHtml(label.replace(/<br\s*\/?>|<\/(?:div|p|li|h[1-6])>/gi, '\n'));
  return (template.content.textContent ?? '').trim();
}

function cellForData() {
  const { graph } = ctx;
  const count = graph.getSelectionCount();
  if (count > 1) return null;
  return count ? graph.getSelectionCell() : graph.model.getRoot();
}

function xmlValue(cell: any): Element | null {
  const value = ctx.graph.model.getValue(cell);
  return value?.nodeType === Node.ELEMENT_NODE ? value : null;
}

const custom = (value: Element | null) => Array.from(value?.attributes ?? []).filter((attr) => !BUILT_IN.has(attr.name));
const editable = (attr: Attr) => isPropertyName(attr.name) && isXmlText(attr.value);

function checkedTags(input: unknown): string[] {
  if (!Array.isArray(input)) throw new Error('Expected a list of tags.');
  const tags = new Set<string>();
  for (const tag of input) {
    if (typeof tag !== 'string' || !isDiagramTag(tag.trim())) throw new Error('Tags must be single words.');
    tags.add(tag.trim());
  }
  const list = [...tags];
  if (!isXmlText(list.join(' '))) throw new Error('The tag list is too long.');
  return list;
}

export const cellDataApi: CellDataApi = {
  cellData() {
    const { graph } = ctx;
    const cell = cellForData();
    if (!cell) return null;
    const value = xmlValue(cell);
    return {
      id: String(cell.id),
      label: plainCellLabel(cell),
      html: graph.isHtmlLabel(cell),
      attributes: custom(value).filter(editable).map(({ name, value }) => ({ name, value })),
      kept: custom(value).filter((attr) => !editable(attr)).map((attr) => attr.name),
      tags: (String(graph.getTagsForCell(cell) ?? '').match(/\S+/g) ?? []),
      tooltip: value?.getAttribute('tooltip') ?? '',
      placeholders: value?.getAttribute('placeholders') === '1',
      link: value?.getAttribute('link') ?? null,
      diagram: cell === graph.model.getRoot(),
    };
  },

  setCellData(data) {
    requireEditable();
    const { graph } = ctx;
    const cell = cellForData();
    if (!cell) throw new Error('Select one shape to edit its data');
    if (cell !== graph.model.getRoot()) requireUnlocked([cell]);
    if (typeof data !== 'object' || data === null || Array.isArray(data) ||
        !Array.isArray(data.attributes) || !isXmlText(data.tooltip) || typeof data.placeholders !== 'boolean') {
      throw new Error('Invalid cell data.');
    }
    const attributes = new Map<string, string>();
    for (const attr of data.attributes) {
      if (!attr || !isPropertyName(attr.name) || !isXmlText(attr.value) || attributes.has(attr.name)) {
        throw new Error('Property names must be valid and unique, with values of up to 100,000 characters.');
      }
      attributes.set(attr.name, attr.value);
    }
    const tags = checkedTags(data.tags);
    const original = xmlValue(cell);
    const value = original ? original.cloneNode(true) as Element
      : document.implementation.createDocument(null, null).createElement('object');
    if (!original) value.setAttribute('label', String(graph.model.getValue(cell) ?? ''));
    // Properties the dialog cannot show were never offered for editing, so they stay as they are.
    for (const attr of custom(value)) {
      if (editable(attr) && !attributes.has(attr.name)) value.removeAttribute(attr.name);
    }
    for (const [name, text] of attributes) value.setAttribute(name, text);
    for (const [name, text] of [
      ['tooltip', data.tooltip],
      ['tags', tags.join(' ')],
      ['placeholders', data.placeholders ? '1' : ''],
    ]) {
      if (text) value.setAttribute(name, text);
      else value.removeAttribute(name);
    }
    if (original?.isEqualNode(value)) return;
    // A plain label with nothing added stays a plain label: no wrapper, no undo step.
    if (!original && Array.from(value.attributes).every((attr) => attr.name === 'label')) return;

    const model = graph.model;
    model.beginUpdate();
    try {
      model.setValue(cell, value);
    } finally {
      model.endUpdate();
    }
  },

  tags() {
    const { graph } = ctx;
    return {
      all: (graph.getAllTags() as string[]).filter(Boolean).sort((a, b) => a.localeCompare(b)),
      hidden: [...graph.hiddenTags],
    };
  },

  setHiddenTags(hidden) {
    const tags = checkedTags(hidden);
    ctx.graph.setHiddenTags(tags);
    ctx.graph.refreshHiddenTags();
  },

  tagSelection(tag, add) {
    requireEditable();
    if (typeof add !== 'boolean') throw new Error('Choose whether to add or remove the tag.');
    const tags = checkedTags([tag]);
    const { graph } = ctx;
    const cells = graph.getSelectionCells();
    requireUnlocked(cells);
    if (add) graph.addTagsForCells(cells, tags);
    else graph.removeTagsForCells(cells, tags);
  },

  linkTargets() {
    const { ui, graph } = ctx;
    const model = graph.model;
    const root = model.getRoot();
    return {
      pages: (ui.pages ?? []).map((page: any) => ({ id: String(page.getId()), name: String(page.getName()) })),
      layers: Array.from({ length: model.getChildCount(root) }, (_, i) => {
        const layer = model.getChildAt(root, i);
        return { id: String(layer.id), name: plainCellLabel(layer) || (i === 0 ? 'Background' : `Layer ${i + 1}`) };
      }),
    };
  },

  setLinks(link) {
    requireEditable();
    if (link !== null && typeof link !== 'string') throw new Error('This link type is not supported.');
    const parsed = parseLinkAction(link);
    if (parsed.kind === 'unknown') throw new Error('This link type is not supported.');
    const next = buildLinkAction(parsed) || null;
    const { graph } = ctx;
    const model = graph.model;
    requireUnlocked(graph.getSelectionCells());
    model.beginUpdate();
    try {
      for (const cell of graph.getSelectionCells()) {
        if ((xmlValue(cell)?.getAttribute('link') ?? null) !== next) graph.setLinkForCell(cell, next);
      }
    } finally {
      model.endUpdate();
    }
  },
};

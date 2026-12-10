export interface ReplaceOptions {
  regex?: boolean;
  caseSensitive?: boolean;
  all: boolean;
  currentId?: string;
}

interface Replacement {
  label: string;
  replaced: number;
}

function replaceText(text: string, pattern: RegExp, replacement: string, regex: boolean): Replacement {
  let replaced = 0;
  if (pattern.global) {
    for (const _ of text.matchAll(pattern)) replaced++;
  } else {
    replaced = Number(pattern.test(text));
  }
  if (!replaced) return { label: text, replaced };
  return { label: regex ? text.replace(pattern, replacement) : text.replace(pattern, () => replacement), replaced };
}

const INERT = 'script, style, textarea, title, xmp, iframe, noembed, noframes, noscript, plaintext';

/** The searchable text nodes of an HTML label: the same ones replace edits. */
function htmlTextNodes(html: string): { template: HTMLTemplateElement; nodes: Text[] } {
  // Template contents stay inert even when the label contains images or custom elements.
  const template = document.createElement('template');
  template.innerHTML = html;
  const walker = document.createTreeWalker(template.content, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.nodeValue && !node.parentElement?.closest(INERT)) nodes.push(node as Text);
  }
  return { template, nodes };
}

const labelOf = (graph: any, cell: any): string | null => {
  const value = graph.model.getValue(cell);
  const label = value?.nodeType === 1 ? (value as Element).getAttribute('label') : value;
  return typeof label === 'string' && label ? label : null;
};

/**
 * Whether find should report the cell. It matches exactly what replace would change: decoded text
 * inside each text node of an HTML label, and the raw text of a plain label.
 */
export function labelMatches(graph: any, cell: any, pattern: RegExp): boolean {
  const label = labelOf(graph, cell);
  if (!label) return false;
  const test = (text: string) => {
    pattern.lastIndex = 0;
    return pattern.test(text);
  };
  return graph.isHtmlLabel(cell) ? htmlTextNodes(label).nodes.some((n) => test(n.nodeValue ?? '')) : test(label);
}

export function replaceHtmlLabel(html: string, pattern: RegExp, replacement: string, regex = false): Replacement {
  const { template, nodes } = htmlTextNodes(html);
  let replaced = 0;
  let changed = false;
  for (const node of nodes) {
    const original = node.nodeValue ?? '';
    const result = replaceText(original, pattern, replacement, regex);
    replaced += result.replaced;
    if (result.label !== original) {
      node.nodeValue = result.label;
      changed = true;
    }
    if (replaced && !pattern.global) break;
  }
  return { label: changed ? template.innerHTML : html, replaced };
}

export function replaceLabels(graph: any, query: string, replacement: string, opts: ReplaceOptions): { replaced: number; skipped: number } {
  if (!query) return { replaced: 0, skipped: 0 };
  let pattern: RegExp;
  try {
    const source = opts.regex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    pattern = new RegExp(source, (opts.all ? 'g' : '') + (opts.caseSensitive ? '' : 'i'));
  } catch {
    return { replaced: 0, skipped: 0 };
  }

  const model = graph.model;
  const root = model.getRoot();
  const currentId = opts.all ? undefined : opts.currentId ?? graph.getSelectionCell?.()?.id;
  let replaced = 0;
  let skipped = 0;
  const changes: { cell: any; value: string | Element }[] = [];
  const visit = (cell: any) => {
    if (cell !== root && !model.isLayer?.(cell) && (currentId == null || String(cell.id) === String(currentId))) {
      const value = model.getValue(cell);
      const wrapper = value?.nodeType === 1 ? value as Element : null;
      const label = wrapper ? wrapper.getAttribute('label') : value;
      if (typeof label === 'string' && label && graph.isCellLocked?.(cell)) {
        // Locked shapes and shapes on locked layers keep their labels, as on the canvas.
        if (labelMatches(graph, cell, new RegExp(pattern.source, pattern.flags))) skipped++;
      } else if (typeof label === 'string' && label) {
        const result = graph.isHtmlLabel(cell)
          ? replaceHtmlLabel(label, pattern, replacement, opts.regex)
          : replaceText(label, pattern, replacement, !!opts.regex);
        replaced += result.replaced;
        if (result.label !== label) {
          if (wrapper) {
            const copy = wrapper.cloneNode(true) as Element;
            copy.setAttribute('label', result.label);
            changes.push({ cell, value: copy });
          } else {
            changes.push({ cell, value: result.label });
          }
        }
      }
    }
    for (let i = 0; i < model.getChildCount(cell) && (opts.all || !replaced); i++) {
      visit(model.getChildAt(cell, i));
    }
  };
  visit(root);

  if (changes.length) {
    model.beginUpdate();
    try {
      for (const { cell, value } of changes) model.setValue(cell, value);
    } finally {
      model.endUpdate();
    }
  }
  return { replaced, skipped };
}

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

export function replaceHtmlLabel(html: string, pattern: RegExp, replacement: string, regex = false): Replacement {
  // Template contents stay inert even when the label contains images or custom elements.
  const template = document.createElement('template');
  template.innerHTML = html;
  const walker = document.createTreeWalker(template.content, NodeFilter.SHOW_TEXT);
  let replaced = 0;
  let changed = false;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.parentElement?.closest('script, style, textarea, title, xmp, iframe, noembed, noframes, noscript, plaintext')) continue;
    const original = node.nodeValue ?? '';
    if (!original) continue;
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

export function replaceLabels(graph: any, query: string, replacement: string, opts: ReplaceOptions): { replaced: number } {
  if (!query) return { replaced: 0 };
  let pattern: RegExp;
  try {
    const source = opts.regex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    pattern = new RegExp(source, (opts.all ? 'g' : '') + (opts.caseSensitive ? '' : 'i'));
  } catch {
    return { replaced: 0 };
  }

  const model = graph.model;
  const root = model.getRoot();
  const currentId = opts.all ? undefined : opts.currentId ?? graph.getSelectionCell?.()?.id;
  let replaced = 0;
  const changes: { cell: any; value: string | Element }[] = [];
  const visit = (cell: any) => {
    if (cell !== root && !model.isLayer?.(cell) && (currentId == null || String(cell.id) === String(currentId))) {
      const value = model.getValue(cell);
      const wrapper = value?.nodeType === 1 ? value as Element : null;
      const label = wrapper ? wrapper.getAttribute('label') : value;
      if (typeof label === 'string' && label) {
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
  return { replaced };
}

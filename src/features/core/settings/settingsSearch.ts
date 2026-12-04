/**
 * Filters the settings panes by walking their rendered rows. Each tab mounts in its own
 * `.settings-result-group`; rows that do not match get `is-search-hidden`, and headings, lists and
 * groups that end up empty hide with them. Works on any tab, including plugin and feature tabs.
 */
const UNIT = '.setting-row, .cz-item, [data-search-unit]';
const HEADING = '.setting-heading, .cz-family-title';
const HIDDEN = 'is-search-hidden';
const HIGHLIGHT = 'settings-search';

interface HighlightRegistry {
  set(name: string, h: unknown): void;
  delete(name: string): void;
}
const registry = (): HighlightRegistry | undefined => (globalThis.CSS as unknown as { highlights?: HighlightRegistry } | undefined)?.highlights;

export function clearSearchHighlights(): void {
  registry()?.delete(HIGHLIGHT);
}

/** Text nodes under `root`, skipping live samples whose words are not setting text. */
function textNodes(root: Element): Text[] {
  const out: Text[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => (n.nodeType === Node.TEXT_NODE ? NodeFilter.FILTER_ACCEPT : (n as Element).classList.contains('settings-sample') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_SKIP),
  });
  for (let n = walker.nextNode(); n; n = walker.nextNode()) out.push(n as Text);
  return out;
}

const infoOf = (unit: Element): Element => unit.querySelector('.setting-row-info') ?? unit;

function headingText(unit: Element, group: Element): string {
  for (let node: Element | null = unit; node && node !== group; node = node.parentElement) {
    for (let sib = node.previousElementSibling; sib; sib = sib.previousElementSibling) if (sib.matches(HEADING)) return sib.textContent ?? '';
  }
  return '';
}

const isUnit = (el: Element) => el.matches(UNIT);

/** Applies `query` to every result group under `body`. Returns true when at least one row stays visible. */
export function applySearch(body: HTMLElement, query: string): boolean {
  const tokens = query.toLowerCase().split(/\s+/).filter(Boolean);
  const ranges: Range[] = [];
  const matches = (text: string) => {
    const t = text.toLowerCase();
    return tokens.every((k) => t.includes(k));
  };

  const unitVisible = (unit: Element, group: Element): boolean => {
    const info = infoOf(unit);
    const text = textNodes(info).map((n) => n.data).join(' ') + ' ' + headingText(unit, group);
    return matches(text);
  };

  const process = (el: Element, group: Element): boolean => {
    const kids = [...el.children];
    const visible = kids.map((c) => {
      if (c.matches(HEADING)) return true;
      let v: boolean;
      if (isUnit(c)) v = unitVisible(c, group);
      else if (c.querySelector(UNIT)) v = process(c, group);
      else v = matches(textNodes(c).map((n) => n.data).join(' '));
      if (isUnit(c) || !c.querySelector(UNIT)) c.classList.toggle(HIDDEN, !v);
      return v;
    });
    // A heading shows only while a sibling after it, before the next heading, stays visible.
    let heading = -1;
    let any = false;
    const flush = () => {
      if (heading >= 0) kids[heading].classList.toggle(HIDDEN, !any);
    };
    kids.forEach((c, i) => {
      if (c.matches(HEADING)) {
        flush();
        heading = i;
        any = false;
      } else if (visible[i]) any = true;
    });
    flush();
    const result = kids.some((c, i) => visible[i] && !c.matches(HEADING));
    if (el !== group) el.classList.toggle(HIDDEN, !result);
    return result;
  };

  let anyVisible = false;
  for (const group of body.querySelectorAll('.settings-result-group')) {
    const root = group.querySelector('.settings-tab');
    const shown = root ? process(root, group) : false;
    group.classList.toggle(HIDDEN, !shown);
    anyVisible ||= shown;
  }

  const reg = registry();
  const HighlightCtor = (globalThis as unknown as { Highlight?: new (...r: Range[]) => unknown }).Highlight;
  if (reg && HighlightCtor) {
    for (const unit of body.querySelectorAll(`.settings-result-group:not(.${HIDDEN}) :is(${UNIT})`)) {
      if (unit.closest(`.${HIDDEN}`)) continue;
      for (const node of textNodes(infoOf(unit))) {
        const lower = node.data.toLowerCase();
        for (const k of tokens) {
          for (let at = lower.indexOf(k); at >= 0; at = lower.indexOf(k, at + k.length)) {
            const r = new Range();
            r.setStart(node, at);
            r.setEnd(node, at + k.length);
            ranges.push(r);
          }
        }
      }
    }
    if (ranges.length) reg.set(HIGHLIGHT, new HighlightCtor(...ranges));
    else reg.delete(HIGHLIGHT);
  }
  return anyVisible;
}

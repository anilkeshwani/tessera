import {
  ArrowDown, ArrowUp, Code, Plus, Bug, Check, ChevronDown, ChevronRight, Circle, CircleCheck, CircleHelp, ClipboardList, Copy, ExternalLink, File, FilePlus,
  FileText, Flame, Folder, Hash, Image, Info, Link, List, Pencil, Quote, Search, TriangleAlert, X, Zap, createElement,
  type IconNode,
} from 'lucide';

const ICONS: Record<string, IconNode> = {
  'arrow-down': ArrowDown, 'arrow-up': ArrowUp, code: Code, plus: Plus,
  bug: Bug, check: Check, 'chevron-down': ChevronDown, 'chevron-right': ChevronRight, circle: Circle,
  'circle-check': CircleCheck, 'circle-help': CircleHelp, 'clipboard-list': ClipboardList, copy: Copy,
  'external-link': ExternalLink, file: File, 'file-plus': FilePlus, 'file-text': FileText, flame: Flame, hash: Hash,
  folder: Folder, image: Image, info: Info, link: Link, list: List, pencil: Pencil, quote: Quote, search: Search,
  'triangle-alert': TriangleAlert, x: X, zap: Zap,
};

/** A Lucide icon as an SVG element. Unknown names fall back to a plain circle. */
export function lucideIcon(name: string, size = 16): SVGElement {
  return createElement(ICONS[name] ?? Circle, {
    width: size, height: size, 'stroke-width': 1.75, class: `md-icon md-icon-${name}`, 'aria-hidden': 'true',
  });
}

/** Fills every `[data-icon]` placeholder below `root` that has no icon yet. */
export function hydrateIcons(root: ParentNode): void {
  for (const el of root.querySelectorAll<HTMLElement>('[data-icon]')) {
    if (el.firstElementChild) continue;
    el.append(lucideIcon(el.dataset.icon ?? ''));
  }
}

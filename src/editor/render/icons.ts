import { Bug, Circle, CircleCheck, ClipboardList, Flame, Zap, createElement, type IconNode } from 'lucide';
import { ICONS } from '@/ui/icons';
import { MORE_ICONS } from '@/ui/iconsMore';

// Callout icons the app registry does not carry; the rest come from it, so no icon ships twice.
const EXTRA: Record<string, IconNode> = { bug: Bug, 'circle-check': CircleCheck, 'clipboard-list': ClipboardList, flame: Flame, zap: Zap };

/** A Lucide icon as an SVG element. Unknown names fall back to a plain circle. */
export function lucideIcon(name: string, size = 16): SVGElement {
  return createElement(ICONS[name] ?? MORE_ICONS[name] ?? EXTRA[name] ?? Circle, {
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

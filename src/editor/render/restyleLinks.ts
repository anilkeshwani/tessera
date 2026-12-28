import { parseWikilinkInner } from '../syntax/patterns';

/** Updates unresolved styling on rendered links in place: a re-render would reload embeds and could move the scroll position. */
export function restyleLinks(host: HTMLElement, isResolved: (path: string) => boolean): void {
  for (const a of host.querySelectorAll<HTMLElement>('a.internal-link[data-href]:not(.md-embed-create)')) {
    // Links inside an embed resolve from the embedded note, which the caller does not know.
    if (a.closest('.internal-embed')) continue;
    const { path } = parseWikilinkInner(a.dataset.href!);
    a.classList.toggle('is-unresolved', !!path && !isResolved(path));
  }
}

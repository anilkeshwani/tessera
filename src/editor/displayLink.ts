import type { App } from '@/core/app';
import type { ParsedWikilink } from './syntax/patterns';

export function displayLinkTitle(app: App | null, link: ParsedWikilink, sourcePath: string): string | undefined {
  const titles = app?.titles?.get();
  if (!titles || link.alias !== undefined || !link.path || app!.settings.store.files.showTitlesForLinks === false) return;
  const target = app!.metadata.resolve(link.path, sourcePath);
  const title = target && titles.peek(target)?.text;
  if (title) return title + (link.subpath ? ` > ${link.subpath.replace(/^#\^?/, '').replace(/#/g, ' > ')}` : '');
}

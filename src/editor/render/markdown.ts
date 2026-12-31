import MarkdownIt from 'markdown-it';
import { blockIdsPlugin } from './plugins/blockids';
import { calloutsPlugin } from './plugins/callouts';
import { commentsPlugin } from './plugins/comments';
import { fencePlugin } from './plugins/fence';
import { footnotesPlugin } from './plugins/footnotes';
import { frontmatterPlugin } from './plugins/frontmatter';
import { headingsPlugin } from './plugins/headings';
import { highlightPlugin } from './plugins/highlight';
import { linksPlugin } from './plugins/links';
import { mathPlugin } from './plugins/math';
import { tagsPlugin } from './plugins/tags';
import { tasksPlugin } from './plugins/tasks';
import { wikilinksPlugin } from './plugins/wikilinks';

export interface MarkdownConfig {
  /** Single newlines become `<br>` (the inverse of the "strict line breaks" setting). */
  breaks: boolean;
  /** Raw HTML is shown as text. */
  plainHtml?: boolean;
}

/** A markdown-it instance with every Tessera syntax plugin. Per-render state travels in `env` (see RenderEnv). */
export function createMarkdownIt(cfg: MarkdownConfig): MarkdownIt {
  const md = new MarkdownIt({ html: !cfg.plainHtml, linkify: true, breaks: cfg.breaks, typographer: false });
  // Order matters for core rules inserted before "inline": callouts, then tasks, then block ids.
  md.use(frontmatterPlugin)
    .use(commentsPlugin)
    .use(mathPlugin)
    .use(footnotesPlugin)
    .use(wikilinksPlugin)
    .use(linksPlugin)
    .use(tagsPlugin)
    .use(highlightPlugin)
    .use(calloutsPlugin)
    .use(tasksPlugin)
    .use(blockIdsPlugin)
    .use(headingsPlugin)
    .use(fencePlugin);
  return md;
}

const instances = new Map<string, MarkdownIt>();

/** Shared instance per configuration. Parsing is reentrant, so one instance serves every render. */
export function getMarkdownIt(cfg: MarkdownConfig): MarkdownIt {
  const key = `${cfg.breaks ? 'breaks' : 'strict'}${cfg.plainHtml ? ':plain' : ''}`;
  let md = instances.get(key);
  if (!md) instances.set(key, (md = createMarkdownIt(cfg)));
  return md;
}

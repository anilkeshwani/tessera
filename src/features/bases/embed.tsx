import { render } from 'solid-js/web';
import type { App } from '@/core/app';
import { BaseSurface } from './BaseView';
import { createBaseController } from './controller';

export interface BaseEmbedOptions {
  /** Inline base YAML, as in a ```base block. */
  source?: string;
  /** Vault path of a `.base` file, as in `![[file.base]]`. */
  path?: string;
  /** Name of the view to show, as in `![[file.base#View]]`. Hides the view tabs. */
  view?: string;
  /** Note that contains the embed. `this` in filters and formulas refers to it. */
  sourcePath: string;
}

function EmbedRoot(props: { app: App; opts: BaseEmbedOptions }) {
  const { app, opts } = props;
  const ctl = createBaseController({
    app,
    path: opts.source === undefined ? opts.path : undefined,
    source: opts.source,
    thisPath: () => opts.sourcePath,
    initialView: opts.view ?? null,
  });
  return <BaseSurface app={app} ctl={ctl} sourcePath={opts.sourcePath} embed fixedView={!!opts.view} />;
}

/**
 * Renders a base into `container` and returns a function that removes it. Used by the editor for
 * `![[file.base]]` and `![[file.base#View]]` embeds and for ```base blocks.
 */
export function renderBaseEmbed(app: App, container: HTMLElement, opts: BaseEmbedOptions): () => void {
  container.classList.add('bs-embed-host');
  return render(() => <EmbedRoot app={app} opts={opts} />, container);
}

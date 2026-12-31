import type { App } from '@/core/app';

export interface RenderOptions {
  /**
   * Render every section before returning. Used for export, copy as HTML and small embeds.
   * Default false: long notes render the first screen synchronously and the rest when idle.
   */
  sync?: boolean;
  /** Embed nesting depth of this render. 0 for a top-level note. */
  depth?: number;
  /** Paths (with subpath) already rendering up the embed chain, to stop cycles. */
  visited?: Set<string>;
  /**
   * Called when a task checkbox is clicked. `line` is the zero-based line in the source text plus
   * `lineOffset`. Default: rewrites that line in `sourcePath` through `app.vault.process`.
   */
  onTaskToggle?: (line: number, nextStatus: string) => void;
  /** How frontmatter is shown. Default from `app.settings.store.editor.properties`. */
  frontmatter?: 'visible' | 'collapsed' | 'hidden' | 'source';
  /** Added to every `data-line` so a fragment (embed section, callout) maps to file lines. */
  lineOffset?: number;
  /** No click handlers, hover previews or copy buttons: for print and copy as HTML. */
  static?: boolean;
  /** Scroll container that IntersectionObserver uses for lazy sections. Default: nearest scrolling ancestor. */
  scrollRoot?: HTMLElement | null;
  /** Editor widgets defer untagged code until it is visible; `done` does not wait for hidden code. */
  visibleCodeOnly?: boolean;
  /** Raw HTML in the source shows as text. */
  plainHtml?: boolean;
  /** No code block or post processors: every fence, mermaid, query and math included, shows as highlighted code. */
  noProcessors?: boolean;
  /** Embeds and images render as links, so nothing they point to is loaded. */
  linkEmbeds?: boolean;
  /** Adds an Edit button to the note embeds of this render (not nested ones); called with the embed element. */
  onEmbedEdit?: (el: HTMLElement, linktext: string) => void;
}

export interface RenderHandle {
  /** Resolves when every section is in the DOM and async content (embeds, math, diagrams) has settled. */
  readonly done: Promise<void>;
  /** Renders up to the section containing `line` (zero-based, before `lineOffset`) and returns its element. */
  ensureLine(line: number): HTMLElement | null;
  /** Element of the heading or block for "#Heading", "#H1#H2" or "#^id", rendering as needed. */
  findSubpath(subpath: string): HTMLElement | null;
  /** Stops pending work and runs cleanups (observers, mermaid, child renders). Leaves the DOM in place. */
  dispose(): void;
}

export interface PostProcessorContext {
  app: App;
  sourcePath: string;
  /** Source text and zero-based line range of the section that produced `el`, when known. */
  getSectionInfo(el: HTMLElement): { text: string; lineStart: number; lineEnd: number } | null;
  /** Runs when the render is disposed. */
  addCleanup(fn: () => void): void;
}

/** Renders a fenced code block of one language into `el` (an empty div that replaces the `<pre>`). */
export type CodeBlockProcessor = (source: string, el: HTMLElement, ctx: PostProcessorContext) => void | Promise<void>;

/** Runs on each rendered section element after built-in hydration. */
export type PostProcessor = (el: HTMLElement, ctx: PostProcessorContext) => void | Promise<void>;

import { createMemo, createResource, createSignal, For, onCleanup, onMount, Show } from 'solid-js';
import type { App } from '@/core/app';
import { Button, TextInput } from '@/ui/primitives';
import type { DiagramSession } from '../session';
import { loadCatalog, loadTemplate, type TemplateEntry } from '../templates/catalog';
import './templates.css';

type Preview = (xml: string) => Promise<string>;
type Mode = 'insert' | 'new';
const idOf = (entry: TemplateEntry) => entry.source === 'stock' ? entry.file : entry.title;
const categoryNames: Record<string, string> = {
  basic: 'Basic', bpmn: 'BPMN', er: 'Entity relationship', uml: 'UML',
  floorplans: 'Floor plans', orgcharts: 'Organization charts', wireframes: 'Wireframes',
};

function categoryName(category: string): string {
  return categoryNames[category] ?? category.replace(/[_-]+/g, ' ').replace(/^./, (letter) => letter.toUpperCase());
}

export function openTemplateChooser(
  session: DiagramSession | null,
  app: App,
  mode: Mode,
  onPick: (xml: string, title: string) => void,
  preview?: Preview,
): void {
  const render = session
    ? (xml: string) => session.engine.call('templatePreview', xml, 240, document.body.classList.contains('theme-dark'))
    : preview;
  app.ui.modal({
    title: mode === 'insert' ? 'Insert a template' : 'Create from a template',
    class: 'dg-template-modal',
    content: (close) => <TemplateChooser app={app} mode={mode} onPick={onPick} preview={render} close={close} />,
  });
}

function TemplateChooser(props: { app: App; mode: Mode; onPick: (xml: string, title: string) => void; preview?: Preview; close: () => void }) {
  const [catalog] = createResource(loadCatalog);
  const [category, setCategory] = createSignal('Tessera');
  const [query, setQuery] = createSignal('');
  const [selected, setSelected] = createSignal<string>();
  const [picking, setPicking] = createSignal(false);
  const categories = createMemo(() => {
    const stock = new Set((catalog() ?? []).filter((entry) => entry.source === 'stock').map((entry) => entry.category));
    return ['Tessera', ...Array.from(stock).sort((a, b) => categoryName(a).localeCompare(categoryName(b)))];
  });
  const visible = createMemo(() => {
    const terms = query().trim().toLowerCase().split(/\s+/).filter(Boolean);
    return (catalog() ?? []).filter((entry) => {
      if (!terms.length) return entry.category === category();
      const detail = entry.source === 'tessera' ? entry.description : entry.tags;
      const words = `${entry.title} ${categoryName(entry.category)} ${detail}`.toLowerCase();
      return terms.every((term) => words.includes(term));
    });
  });
  const current = createMemo(() => visible().find((entry) => idOf(entry) === selected()));
  const files = new Map<string, Promise<string>>();
  const previews = new Map<string, string>();
  const jobs: { entry: TemplateEntry; show: (svg: string) => void; canceled: boolean }[] = [];
  let running = 0;
  let closed = false;
  let scroll!: HTMLDivElement;

  const getXml = (entry: TemplateEntry) => {
    const id = idOf(entry);
    let file = files.get(id);
    if (!file) {
      file = loadTemplate(entry).catch((error) => {
        files.delete(id);
        throw error;
      });
      files.set(id, file);
    }
    return file;
  };

  const pump = () => {
    const preview = props.preview;
    while (!closed && preview && running < 4 && jobs.length) {
      const job = jobs.shift()!;
      if (job.canceled) continue;
      running++;
      void getXml(job.entry).then(preview).then((svg) => {
        if (typeof svg !== 'string' || !svg || closed) return;
        const url = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
        previews.set(idOf(job.entry), url);
        if (!job.canceled) job.show(url);
      }).catch(() => {}).finally(() => {
        running--;
        pump();
      });
    }
  };

  onCleanup(() => {
    closed = true;
    jobs.length = 0;
  });

  const watch = (element: HTMLElement, entry: TemplateEntry, show: (url: string) => void) => {
    if (!props.preview) return;
    const cached = previews.get(idOf(entry));
    if (cached) {
      show(cached);
      return;
    }
    const job = { entry, show, canceled: false };
    const queuePreview = () => {
      jobs.push(job);
      pump();
    };
    const observer = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver((items) => {
      if (!items.some((item) => item.isIntersecting)) return;
      observer?.disconnect();
      queuePreview();
    }, { root: scroll });
    if (observer) observer.observe(element);
    else queuePreview();
    onCleanup(() => {
      observer?.disconnect();
      job.canceled = true;
    });
  };

  const pick = async (entry: TemplateEntry) => {
    if (picking()) return;
    setPicking(true);
    try {
      const xml = await getXml(entry);
      if (closed) return;
      props.onPick(xml, entry.title);
      props.close();
    } catch (error) {
      if (!closed) props.app.ui.notice((error as Error).message, { kind: 'error' });
    } finally {
      if (!closed) setPicking(false);
    }
  };

  return (
    <div class="dg-template-body">
      <div class="dg-template-toolbar">
        <TextInput type="search" value={query()} onChange={(value) => { setQuery(value); scroll.scrollTop = 0; }}
          live placeholder="Search templates" autofocus />
      </div>
      <div class="dg-template-main">
        <nav class="dg-template-categories" aria-label="Template categories">
          <For each={categories()}>
            {(name) => <Button variant="ghost" aria-pressed={!query().trim() && category() === name} onClick={() => {
              setCategory(name);
              setQuery('');
              setSelected(undefined);
              scroll.scrollTop = 0;
            }}>{categoryName(name)}</Button>}
          </For>
        </nav>
        <div class="dg-template-scroll" ref={scroll}>
          <div class="dg-template-grid">
            <For each={visible()}>
              {(entry) => <TemplateCard entry={entry} selected={selected() === idOf(entry)} watch={watch}
                select={() => setSelected(idOf(entry))} pick={() => void pick(entry)} />}
            </For>
          </div>
          <Show when={!visible().length}>
            <p class="dg-hint">{catalog.loading ? 'Loading templates' : 'No templates match your search.'}</p>
          </Show>
        </div>
      </div>
      <footer class="dg-template-footer">
        <Show when={catalog()?.some((entry) => entry.source === 'stock')}>
          <span class="dg-template-credit">draw.io templates by JGraph, CC BY 4.0</span>
        </Show>
        <Button variant="primary" disabled={!current() || picking()} onClick={() => {
          const entry = current();
          if (entry) void pick(entry);
        }}>{props.mode === 'insert' ? 'Insert' : 'Create'}</Button>
      </footer>
    </div>
  );
}

function TemplateCard(props: {
  entry: TemplateEntry;
  selected: boolean;
  watch: (element: HTMLElement, entry: TemplateEntry, show: (url: string) => void) => void;
  select: () => void;
  pick: () => void;
}) {
  const [url, setUrl] = createSignal('');
  let card!: HTMLButtonElement;
  onMount(() => props.watch(card, props.entry, setUrl));
  return (
    <button type="button" class="dg-template-card" aria-pressed={props.selected} ref={card}
      onClick={() => props.select()} onDblClick={() => props.pick()} onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          props.pick();
        }
      }}>
      <span class="dg-template-thumbnail">
        <Show when={url()}>{(src) => <img src={src()} alt="" draggable={false} />}</Show>
      </span>
      <strong>{props.entry.title}</strong>
      <Show when={props.entry.source === 'tessera' && props.entry.description}>
        {(description) => <span class="dg-template-description">{description()}</span>}
      </Show>
    </button>
  );
}

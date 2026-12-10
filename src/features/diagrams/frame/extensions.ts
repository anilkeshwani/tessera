import type { BridgeApi } from '../protocol';

/* eslint-disable @typescript-eslint/no-explicit-any */
declare const Editor: any, Graph: any, mxCodec: any, mxUtils: any, mxStencilRegistry: any;

const g = window as any;
const scripts = {
  core: { path: 'extensions.min.js', name: 'draw.io extensions' },
  gliffy: { path: 'gliffy/drawio-gliffy.min.js', name: 'Gliffy converter' },
};
type Extension = keyof typeof scripts;
const loads = new Map<Extension, Promise<void>>();

export function loadExtensions(ui: any, which: Extension): Promise<void> {
  const pending = loads.get(which);
  if (pending) return pending;

  const { path, name } = scripts[which];
  const app = document.querySelector<HTMLScriptElement>('script[src*="js/app.min.js"]');
  if (which === 'core') ui.loadingExtensions = true;
  const load = new Promise<void>((resolve, reject) => {
    const missing = () => reject(new Error('The bundled ' + name + ' could not be loaded.'));
    if (!app) return missing();

    const script = document.createElement('script');
    script.src = new URL(path, app.src).href;
    script.onerror = missing;
    script.onload = () => {
      try {
        mxStencilRegistry.allowEval = false;
        // Stock checks these methods and globals before it tries its own script loader.
        const ready = which === 'core'
          ? ui.doImportVisio && g.LucidImporter && g.mxMermaidToDrawio && g.ElkLayout
          : g.mxGliffyToDrawio?.convert;
        if (!ready) return missing();
        if (which === 'core') g.LibavoidRouting?.installAutoRouting?.(ui);
        resolve();
      } catch (cause) {
        reject(new Error('The bundled ' + name + ' could not be initialized.', { cause }));
      }
    };
    document.head.appendChild(script);
  }).finally(() => {
    if (which === 'core') ui.loadingExtensions = false;
  });
  // A failed load can be tried again by the next command.
  load.catch(() => loads.delete(which));
  loads.set(which, load);
  return load;
}

export function diagramXml(xml: string): Element {
  const node = mxUtils.parseXml(xml).documentElement as Element;
  if (node?.nodeName !== 'mxfile' && node?.nodeName !== 'mxGraphModel') {
    throw new Error('The converter did not produce a draw.io diagram.');
  }
  return node;
}

function stencilLibraryXml(node: Element): string {
  const shapes = JSON.parse(node.textContent ?? '[]') as { xml?: string; w: number; h: number }[];
  const sheet = new Graph();
  let x = 0;
  let y = 0;
  let height = 0;
  let count = 0;

  for (const shape of shapes) {
    if (!shape.xml) continue;
    const xml = shape.xml.startsWith('<') ? shape.xml : Graph.decompress(shape.xml, null, true);
    sheet.importGraphModel(diagramXml(xml), x, y);
    x += shape.w + 24;
    height = Math.max(height, shape.h);
    if (++count % 5 === 0) {
      x = 0;
      y += height + 24;
      height = 0;
    }
  }
  return mxUtils.getXml(new mxCodec().encode(sheet.model));
}

async function convertVisio(ui: any, name: string, data: ArrayBuffer): Promise<string> {
  // Some malformed archives never invoke either callback in the stock codec.
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await new Promise<string>((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('The Visio converter stopped responding.')), 60_000);
      const convert = (input: ArrayBuffer | Blob, filename: string) => {
        try {
          ui.doImportVisio(input, resolve, reject, filename);
        } catch (cause) {
          reject(cause);
        }
      };
      if (ui.isLegacyVisioFormat(name)) ui.convertBinaryVisio(new Blob([data]), name, convert, reject);
      else convert(data, name);
    });
  } finally {
    clearTimeout(timer);
  }
}

const formatNames = { visio: 'Visio', gliffy: 'Gliffy', lucid: 'Lucidchart' };

export async function importForeign(ui: any, kind: Parameters<BridgeApi['importForeign']>[0], name: string, data: ArrayBuffer | string): Promise<{ xml: string }> {
  await loadExtensions(ui, kind === 'gliffy' ? 'gliffy' : 'core');
  try {
    let xml: string;
    if (kind === 'visio') {
      if (typeof data === 'string') throw new Error('Visio requires file bytes.');
      xml = await convertVisio(ui, name, data);
      const node = mxUtils.parseXml(xml).documentElement as Element;
      // VSSX produces a library of individually compressed shapes.
      if (node?.nodeName === 'mxlibrary') xml = stencilLibraryXml(node);
    } else {
      const json = typeof data === 'string' ? data : new TextDecoder().decode(data);
      xml = kind === 'gliffy' ? g.mxGliffyToDrawio.convert(json) : g.LucidImporter.importState(JSON.parse(json));
    }
    diagramXml(xml);
    return { xml };
  } catch (cause) {
    throw new Error('Could not convert "' + name + '" as a ' + formatNames[kind] + ' file.', { cause });
  }
}

function stripMermaidUrls(text: string): string {
  const remote = /https?:|\/\//i;
  return text
    .replace(/(^|[;\r\n])[ \t]*click[ \t]+(?:"(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*'|[^"'\r\n;])*/gi, (rule, separator: string) => remote.test(rule) ? separator : rule)
    .replace(/<(?:img|image|source)\b(?:"[^"]*"|'[^']*'|[^'">])*>/gi, (tag) => remote.test(tag) ? '' : tag)
    .replace(/!\[([^\]\r\n]*)\]\(\s*<?(?:https?:|\/\/)[^)\r\n]*\)/gi, '$1')
    .replace(/(\b(?:img|image|imageUrl|src|srcset)["']?\s*:\s*)("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s,}]+)/gi,
      (field, key: string, value: string) => /^(?:"|')?\s*(?:https?:|\/\/)/i.test(value) ? key + '""' : field)
    .replace(/url\(\s*["']?(?:https?:|\/\/)[^)\r\n]*\)/gi, 'none');
}

export async function parseMermaid(ui: any, text: string): Promise<string> {
  await loadExtensions(ui, 'core');
  const source = stripMermaidUrls(text);
  let xml: string | null;
  try {
    // The stock UI wrapper loads theme fonts before invoking the same parser.
    xml = g.mxMermaidToDrawio.parseText(source, ui.getMermaidConfig(source));
  } catch (cause) {
    throw new Error('Could not parse the Mermaid text.', { cause });
  }
  if (!xml || !/\s(?:vertex|edge)="1"/.test(xml)) {
    throw new Error('The Mermaid text did not produce any shapes or connectors.');
  }
  return xml;
}

export function diagramPageModel(page: Element): Element {
  const node = Editor.parseDiagramNode(page, true) as Element | null;
  if (node?.nodeName !== 'mxGraphModel') throw new Error('An imported page could not be read.');
  return node;
}

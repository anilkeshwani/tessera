import vendor from '../../../../scripts/drawio_vendor.json';
import { tesseraTemplates, type TesseraTemplate } from './tessera';

export type StockTemplate = {
  source: 'stock';
  category: string;
  title: string;
  file: string;
  tags: string;
};
export type TemplateEntry = TesseraTemplate | StockTemplate;

export function isTemplateFile(file: unknown): file is string {
  return typeof file === 'string' && /^[a-z0-9_]+\/[a-z0-9_]+\.xml(?![\s\S])/.test(file);
}

export function mergeTemplateIndex(index: unknown): TemplateEntry[] {
  const entries: TemplateEntry[] = [...tesseraTemplates];
  if (!index || typeof index !== 'object') return entries;
  const { license, templates } = index as Record<string, unknown>;
  if (license !== 'CC-BY-4.0' || !Array.isArray(templates)) return entries;
  const seen = new Set<string>();
  for (const row of templates.slice(0, 5000)) {
    if (!row || typeof row !== 'object') continue;
    const { category, title, file, tags } = row as Record<string, unknown>;
    if (!isTemplateFile(file) || seen.has(file) ||
        typeof category !== 'string' || !/^[a-z0-9_-]+$/i.test(category) || category.toLowerCase() === 'tessera' ||
        typeof title !== 'string' || !title.trim()) continue;
    seen.add(file);
    entries.push({ source: 'stock', category, title: title.trim().slice(0, 250), file, tags: typeof tags === 'string' ? tags.slice(0, 500) : '' });
  }
  return entries;
}

function templateUrl(file: string): URL {
  const url = new URL(`drawio/${vendor.version}/templates/${file}`, document.baseURI);
  if (url.protocol !== location.protocol || url.host !== location.host || url.username || url.password) {
    throw new Error('Templates must be served by this app.');
  }
  return url;
}

export async function loadCatalog(): Promise<TemplateEntry[]> {
  try {
    const response = await fetch(templateUrl('index.json'), { redirect: 'error' });
    if (response.ok) return mergeTemplateIndex(await response.json());
  } catch {
    // A build can omit the stock templates.
  }
  return mergeTemplateIndex(null);
}

export async function loadTemplate(entry: TemplateEntry): Promise<string> {
  if (entry.source === 'tessera') return entry.xml;
  if (!isTemplateFile(entry.file)) throw new Error('Invalid template file name.');
  const response = await fetch(templateUrl(entry.file), { redirect: 'error' });
  if (!response.ok) throw new Error('Could not open the template file.');
  return response.text();
}

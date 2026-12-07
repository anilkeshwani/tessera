import { decodeEmbeds, decodeLinks, packedFrontmatterPos, tagNames, type PackedCache } from '../metadata/packed';
import { forEachRecord, forEachSection, packedCounts, taskStatuses } from '../metadata/packedScan';
import type { FileCache, LinkRef } from '../metadata/types';

/**
 * The parts of a note's metadata that structured queries (tag:, [property], block:, section:, task:) read,
 * packed so 10,000 of them clone to the search worker cheaply and stay small there.
 * Offsets in `data` are into the original text.
 */
export interface DocStructure {
  /** Inline tags without "#", as written, in document order. */
  tags: string[];
  frontmatter: Record<string, unknown> | null;
  /**
   * [fmEnd, tags, blocks, headings, tasks] counts, then [start, end] per inline tag, [start, end] per section
   * other than the frontmatter, the start of each heading and [start, end, open] per task (open is 1 for "[ ]").
   */
  data: Int32Array;
  /** [type, target] pairs, flattened, for each typed link and embed. Targets are as written. */
  typedLinks?: string[];
}

export const HEAD = 5;

export function toStructure(c: FileCache): DocStructure {
  const sections = c.sections.filter((s) => s.type !== 'yaml');
  const data = new Int32Array(HEAD + c.tags.length * 2 + sections.length * 2 + c.headings.length + c.tasks.length * 3);
  data[0] = c.frontmatterPos ? c.frontmatterPos.end : 0;
  data[1] = c.tags.length;
  data[2] = sections.length;
  data[3] = c.headings.length;
  data[4] = c.tasks.length;
  let k = HEAD;
  for (const t of c.tags) (data[k++] = t.pos.start), (data[k++] = t.pos.end);
  for (const s of sections) (data[k++] = s.pos.start), (data[k++] = s.pos.end);
  for (const h of c.headings) data[k++] = h.pos.start;
  for (const t of c.tasks) (data[k++] = t.pos.start), (data[k++] = t.pos.end), (data[k++] = t.status === ' ' ? 1 : 0);
  const fm = c.frontmatter && Object.keys(c.frontmatter).length ? c.frontmatter : null;
  return { tags: c.tags.map((t) => t.tag.slice(1)), frontmatter: fm, data, typedLinks: typedPairs(c.links, c.embeds) };
}

function typedPairs(...lists: LinkRef[][]): string[] | undefined {
  const out: string[] = [];
  for (const list of lists) for (const l of list) if (l.type) out.push(l.type, l.path);
  return out.length ? out : undefined;
}

/** Same result as `toStructure(unpack(p))`, read straight from the packed form without decoding it. */
export function packedToStructure(p: PackedCache): DocStructure {
  const counts = packedCounts(p);
  let sectionCount = 0;
  forEachSection(p, (type) => type !== 'yaml' && sectionCount++);
  const data = new Int32Array(HEAD + counts.tags * 2 + sectionCount * 2 + counts.headings + counts.tasks * 3);
  data[0] = packedFrontmatterPos(p)?.end ?? 0;
  data[1] = counts.tags;
  data[2] = sectionCount;
  data[3] = counts.headings;
  data[4] = counts.tasks;
  let k = HEAD;
  forEachRecord(p, 'tags', (n, r) => ((data[k++] = n[r]), (data[k++] = n[r + 1])));
  forEachSection(p, (type, start, end) => type !== 'yaml' && ((data[k++] = start), (data[k++] = end)));
  forEachRecord(p, 'headings', (n, r) => (data[k++] = n[r]));
  const statuses = taskStatuses(p);
  let t = 0;
  forEachRecord(p, 'tasks', (n, r) => ((data[k++] = n[r]), (data[k++] = n[r + 1]), (data[k++] = statuses[t++] === ' ' ? 1 : 0)));
  const fm = p.fm && Object.keys(p.fm).length ? p.fm : null;
  const typedLinks = counts.links + counts.embeds ? typedPairs(decodeLinks(p), decodeEmbeds(p)) : undefined;
  return { tags: tagNames(p).map((x) => x.slice(1)), frontmatter: fm, data, typedLinks };
}

/** A structure for the search worker, stamped with the file's mtime so the worker can tell whether it fits the text it holds. */
export interface StructureInput {
  path: string;
  mtime: number;
  structure: DocStructure;
}

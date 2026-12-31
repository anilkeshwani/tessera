import type { App } from '@/core/app';
import type { VaultTool } from '../types';
import { assertText, defineTool, objectSchema, optInt, optString, reqString, resolveFile, stringProp, ToolError, type Input } from './shared';

export const MAX_CHARS = 60_000;

interface Range {
  from: number;
  to: number;
}

function headingRange(app: App, path: string, wanted: string, total: number): Range {
  const headings = app.metadata.getCache(path)?.headings ?? [];
  const norm = (s: string) => s.replace(/^\s*#+\s*/, '').trim().toLowerCase();
  const i = headings.findIndex((h) => norm(h.heading) === norm(wanted));
  if (i < 0) throw new ToolError(`No heading "${wanted}" in "${path}". Use get_outline to list headings.`);
  const next = headings.slice(i + 1).find((h) => h.level <= headings[i].level);
  return { from: headings[i].pos.line + 1, to: next ? next.pos.line : total };
}

function blockRange(app: App, path: string, wanted: string, text: string): Range {
  const id = wanted.replace(/^#?\^/, '');
  const blocks = app.metadata.getCache(path)?.blocks ?? {};
  const block = blocks[id] ?? Object.values(blocks).find((b) => b.id.toLowerCase() === id.toLowerCase());
  if (!block) throw new ToolError(`No block "^${id}" in "${path}".`);
  const inside = text.slice(block.pos.start, block.pos.end).replace(/\n$/, '');
  return { from: block.pos.line + 1, to: block.pos.line + inside.split('\n').length };
}

function selection(app: App, input: Input, path: string, text: string, total: number): Range {
  const heading = optString(input, 'heading');
  const block = optString(input, 'block');
  const from = optInt(input, 'from_line');
  const to = optInt(input, 'to_line');
  const lines = from !== undefined || to !== undefined;
  if ([heading !== undefined, block !== undefined, lines].filter(Boolean).length > 1) {
    throw new ToolError('Give only one of "heading", "block" or a line range.');
  }
  if (heading !== undefined) return headingRange(app, path, heading, total);
  if (block !== undefined) return blockRange(app, path, block, text);
  if (from !== undefined && to !== undefined && from > to) throw new ToolError('"from_line" is after "to_line".');
  if (from !== undefined && from > total) throw new ToolError(`"${path}" has only ${total} lines.`);
  return { from: from ?? 1, to: to ?? total };
}

export function readNoteTool(): VaultTool {
  return defineTool({
    name: 'read_note',
    kind: 'read',
    description:
      'Returns a note with numbered lines, whole or just one heading section, block or line range. ' +
      'Prefer it to reading the file directly: it accepts a note name and reads sections without loading everything.',
    inputSchema: objectSchema(
      {
        path: stringProp('Note path (".md" optional) or note name.'),
        heading: stringProp('Return only the section under this heading.'),
        block: stringProp('Return only the block with this id.'),
        from_line: { type: 'integer', minimum: 1, description: 'First line, one-based.' },
        to_line: { type: 'integer', minimum: 1, description: 'Last line, inclusive.' },
      },
      ['path'],
    ),
    async run(app, input, ctx) {
      const { path } = resolveFile(app, ctx, reqString(input, 'path'));
      assertText(path);
      const text = await app.vault.read(path);
      const lines = text.split('\n').map((l) => l.replace(/\r$/, ''));
      if (lines.length && lines[lines.length - 1] === '') lines.pop();
      const total = lines.length;
      if (!total) {
        ctx.recordRead(path);
        return `${path} (empty)`;
      }
      const range = selection(app, input, path, text, total);
      // The index can trail the file by a moment, so clamp what it says to the text just read.
      const from = Math.min(range.from, total);
      const to = Math.max(from, Math.min(range.to, total));
      const out: string[] = [];
      let size = 0;
      let cut = false;
      let last = from - 1;
      for (let n = from; n <= to; n++) {
        let line = `${n}\t${lines[n - 1]}`;
        if (size + line.length > MAX_CHARS) {
          cut = true;
          if (out.length) break;
          line = line.slice(0, MAX_CHARS);
        }
        out.push(line);
        size += line.length + 1;
        last = n;
        if (cut) break;
      }
      ctx.recordRead(path, { from, to: last });
      if (cut) {
        out.push(
          last < to
            ? `... cut at ${MAX_CHARS} characters. Read the rest with from_line ${last + 1} and to_line ${to}.`
            : `... line ${last} is longer than ${MAX_CHARS} characters and was cut.`,
        );
      }
      return [`${path} (lines ${from}-${last} of ${total})`, ...out].join('\n');
    },
  });
}

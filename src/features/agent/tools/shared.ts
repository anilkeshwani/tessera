import type { App } from '@/core/app';
import { AUDIO_EXTS, extname, IMAGE_EXTS, normalizePath, PDF_EXTS, VIDEO_EXTS } from '@/core/path';
import type { VaultEntry } from '@/core/vault';
import { yieldTask } from '@/core/yieldTask';
import type { ToolContext, ToolResult, VaultTool } from '../types';

export type Input = Record<string, unknown>;

export const DEFAULT_LIMIT = 50;
export const MAX_LIMIT = 200;
const YIELD_EVERY = 500;

/** An expected refusal whose message goes to the model as is. */
export class ToolError extends Error {}

export function defineTool(
  spec: Omit<VaultTool, 'run'> & { run(app: App, input: Input, ctx: ToolContext): Promise<string> },
): VaultTool {
  return {
    ...spec,
    async run(app, input, ctx): Promise<ToolResult> {
      try {
        if (!isObject(input ?? {})) throw new ToolError('The input must be an object.');
        return { text: await spec.run(app, input ?? {}, ctx) };
      } catch (err) {
        return { text: err instanceof Error ? err.message : String(err), isError: true };
      }
    },
  };
}

export function objectSchema(properties: Record<string, unknown>, required: string[] = []): Record<string, unknown> {
  return { type: 'object', properties, required, additionalProperties: false };
}

export const stringProp = (description: string) => ({ type: 'string', description });
export const limitProp = { type: 'integer', minimum: 1, maximum: MAX_LIMIT, description: `Most entries to return (default ${DEFAULT_LIMIT}).` };

export function isObject(v: unknown): v is Input {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function optString(input: Input, key: string): string | undefined {
  const v = input[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'string') throw new ToolError(`"${key}" must be a string.`);
  return v;
}

export function reqString(input: Input, key: string): string {
  const v = optString(input, key);
  if (!v?.trim()) throw new ToolError(`"${key}" is required.`);
  return v;
}

export function optInt(input: Input, key: string): number | undefined {
  const v = input[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 1) throw new ToolError(`"${key}" must be a positive integer.`);
  return v;
}

export function optBool(input: Input, key: string): boolean | undefined {
  const v = input[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'boolean') throw new ToolError(`"${key}" must be true or false.`);
  return v;
}

export function readLimit(input: Input): number {
  return Math.min(optInt(input, 'limit') ?? DEFAULT_LIMIT, MAX_LIMIT);
}

export function capped(lines: string[], limit: number, noun: string, atLeast = false): string {
  const rest = lines.length - limit;
  if (rest <= 0) return lines.join('\n');
  const hint = limit < MAX_LIMIT ? `raise "limit" up to ${MAX_LIMIT} or narrow the request` : 'narrow the request';
  return `${lines.slice(0, limit).join('\n')}\n... ${atLeast ? 'at least ' : ''}${rest} more ${noun} not shown; ${hint}.`;
}

export const excludedError = (path: string) => new ToolError(`"${path}" is excluded from the agent on this device.`);

export function assertVisible(ctx: ToolContext, path: string, shown = path): void {
  if (ctx.isExcluded(path)) throw excludedError(shown);
}

/** The stored casing of a path, so exclusion cannot be bypassed on a case-insensitive disk. */
export function canonicalPath(app: App, path: string): string {
  const parts = path.split('/');
  let out = '';
  for (let i = 0; i < parts.length; i++) {
    const next = out ? `${out}/${parts[i]}` : parts[i];
    const entry = app.vault.findCaseInsensitive(next);
    out = entry ? entry.path : next;
  }
  return out;
}

/** Finds a file from a vault path (with or without ".md") or a bare note name. */
export function resolveFile(app: App, ctx: ToolContext, raw: string): VaultEntry {
  const path = normalizePath(raw.trim());
  if (!path) throw new ToolError('A note path is required.');
  const candidates = [canonicalPath(app, path), canonicalPath(app, `${path}.md`)];
  assertVisible(ctx, candidates[0], path);
  let entry = candidates.map((p) => app.vault.get(p)).find((e) => e && !e.isFolder);
  if (!entry && !path.includes('/')) {
    const found = app.metadata.resolve(path, '');
    const hit = found === null ? undefined : app.vault.get(found);
    if (hit && !hit.isFolder) entry = hit;
  }
  if (!entry) {
    assertVisible(ctx, candidates[1], path);
    throw new ToolError(`"${path}" does not exist.`);
  }
  assertVisible(ctx, entry.path, path);
  return entry;
}

const OPAQUE_EXTS = new Set(['zip', 'gz', 'tar', '7z', 'docx', 'xlsx', 'pptx', 'epub', 'age']);

export function assertText(path: string): void {
  const ext = extname(path);
  if (ext !== 'svg' && [IMAGE_EXTS, AUDIO_EXTS, VIDEO_EXTS, PDF_EXTS, OPAQUE_EXTS].some((set) => set.has(ext))) {
    throw new ToolError(`"${path}" is not a text file.`);
  }
}

export function allNotes(app: App): string[] {
  const indexed = app.metadata.indexedNotes?.();
  return indexed ? [...indexed] : app.vault.markdownFiles().map((f) => f.path);
}

/** Visits paths that are not excluded, yielding so a large vault does not freeze the window. */
export async function eachVisible(ctx: ToolContext, paths: string[], fn: (path: string) => void): Promise<void> {
  for (let i = 0; i < paths.length; i++) {
    if (i && i % YIELD_EVERY === 0) await yieldTask();
    if (!ctx.isExcluded(paths[i])) fn(paths[i]);
  }
}

export const byText = (a: string, b: string) => a.localeCompare(b);

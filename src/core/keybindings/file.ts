import type { VaultFS } from '../fs/VaultFS';
import type { KeybindingRule } from './engine';
import { chordToPortable, parseSequence, type OS } from './keys';

export const KEYBINDINGS_FILE = '.tessera/keybindings.json';
export const KEYBINDINGS_BACKUP_FILE = '.tessera/keybindings.backup.json';

/** Removes comments and trailing commas so JSON.parse accepts a hand-edited file. Keeps offsets stable. */
export function stripJsonc(text: string): string {
  let out = '';
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === '\\' ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j + 1;
    } else if (ch === '/' && text[i + 1] === '/') {
      const end = text.indexOf('\n', i);
      const stop = end < 0 ? text.length : end;
      out += ' '.repeat(stop - i);
      i = stop;
    } else if (ch === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      const stop = end < 0 ? text.length : end + 2;
      out += text.slice(i, stop).replace(/[^\n]/g, ' ');
      i = stop;
    } else if (ch === ',') {
      let j = i + 1;
      while (j < text.length && /\s/.test(text[j])) j++;
      // Comments after the comma were already blanked when reached; look past them too.
      let k = j;
      while (text[k] === '/' && (text[k + 1] === '/' || text[k + 1] === '*')) {
        if (text[k + 1] === '/') k = text.indexOf('\n', k) < 0 ? text.length : text.indexOf('\n', k);
        else k = text.indexOf('*/', k + 2) < 0 ? text.length : text.indexOf('*/', k + 2) + 2;
        while (k < text.length && /\s/.test(text[k])) k++;
      }
      out += text[k] === ']' || text[k] === '}' ? ' ' : ',';
      i++;
    } else {
      out += ch;
      i++;
    }
  }
  return out;
}

function lineOf(text: string, pos: number): number {
  let line = 1;
  for (let i = 0; i < pos && i < text.length; i++) if (text[i] === '\n') line++;
  return line;
}

export type ParseResult = { ok: true; rules: KeybindingRule[]; problems: string[] } | { ok: false; error: string; line?: number };

/**
 * Parses `.tessera/keybindings.json` (JSONC). Entries that are not objects with a string
 * `command` are dropped with a problem message; key and `when` validity is checked by the resolver.
 */
export function parseKeybindingsJson(text: string): ParseResult {
  if (!text.trim()) return { ok: true, rules: [], problems: [] };
  let data: unknown;
  const clean = stripJsonc(text);
  try {
    data = JSON.parse(clean);
  } catch (err) {
    const msg = (err as Error).message;
    const pos = /position (\d+)/.exec(msg);
    const lc = /line (\d+)/.exec(msg);
    const line = pos ? lineOf(text, Number(pos[1])) : lc ? Number(lc[1]) : undefined;
    return { ok: false, error: msg.replace(/^JSON\.parse: /, ''), line };
  }
  if (!Array.isArray(data)) return { ok: false, error: 'The file must contain a JSON array of rules' };
  const rules: KeybindingRule[] = [];
  const problems: string[] = [];
  data.forEach((raw, i) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return void problems.push(`Rule ${i + 1}: not an object`);
    const o = raw as Record<string, unknown>;
    if (typeof o.command !== 'string') return void problems.push(`Rule ${i + 1}: "command" must be a string`);
    const rule: KeybindingRule = { command: o.command };
    for (const f of ['key', 'mac', 'win', 'linux', 'when'] as const) {
      if (o[f] === undefined) continue;
      if (typeof o[f] !== 'string') return void problems.push(`Rule ${i + 1}: "${f}" must be a string`);
      rule[f] = o[f] as string;
    }
    if (o.args !== undefined) rule.args = o.args;
    rules.push(rule);
  });
  return { ok: true, rules, problems };
}

const HEADER = `// Tessera keyboard shortcuts. Rules apply after the defaults, and the last matching rule wins.
// "key": "mod" is Cmd on macOS and Ctrl elsewhere; a space separates the two steps of a chord.
// "command": a command id; "-id" removes that command's default binding on "key"; "" disables the key.
// "when": optional context, such as "editorTextFocus" or "!inputFocus && activeViewType == 'markdown'".
`;

export function serializeKeybindings(rules: readonly KeybindingRule[]): string {
  if (!rules.length) return `${HEADER}[]\n`;
  const lines = rules.map((r) => {
    const fields: string[] = [];
    for (const f of ['key', 'mac', 'win', 'linux', 'command', 'when', 'args'] as const) if (r[f] !== undefined) fields.push(`${JSON.stringify(f)}: ${JSON.stringify(r[f])}`);
    return `  { ${fields.join(', ')} }`;
  });
  return `${HEADER}[\n${lines.join(',\n')}\n]\n`;
}

/**
 * Converts the old `settings.hotkeys` map (command id to "Mod+Shift+P" strings) into rules. Each
 * command's defaults are removed first, because a stored list replaced them. An empty list only removes.
 */
export function legacyHotkeysToRules(hotkeys: Record<string, string[] | undefined>, os: OS): KeybindingRule[] {
  const out: KeybindingRule[] = [];
  for (const [id, keys] of Object.entries(hotkeys)) {
    if (!Array.isArray(keys)) continue;
    out.push({ command: `-${id}` });
    for (const k of keys) {
      const seq = typeof k === 'string' ? parseSequence(k, os) : null;
      if (seq) out.push({ key: seq.map((c) => chordToPortable(c, os)).join(' '), command: id });
    }
  }
  return out;
}

/**
 * Reads and writes the user keybindings file. External edits are noticed through the file system
 * watcher where it reports this file, and by re-checking the file's mtime on window focus and when
 * the page becomes visible. Without a watcher that covers the file, a slow poll fills the gap.
 */
export class KeybindingsFile {
  private mtime = -1;
  private lastText: string | null = null;
  private stops: (() => void)[] = [];

  constructor(private fs: VaultFS, private onChange: (result: ParseResult, text: string) => void, readonly path = KEYBINDINGS_FILE) {}

  async load(): Promise<ParseResult> {
    let text = '';
    try {
      const st = await this.fs.stat(this.path);
      if (st) {
        text = await this.fs.readText(this.path);
        this.mtime = st.mtime;
      } else this.mtime = 0;
    } catch (err) {
      console.warn('keybindings file is unreadable', err);
    }
    this.lastText = text;
    const result = parseKeybindingsJson(text);
    this.onChange(result, text);
    return result;
  }

  async text(): Promise<string> {
    try {
      if (await this.fs.stat(this.path)) return await this.fs.readText(this.path);
    } catch {
      // Treated as empty.
    }
    return '';
  }

  async writeText(text: string): Promise<void> {
    const st = await this.fs.writeText(this.path, text);
    this.mtime = st.mtime;
    this.lastText = text;
  }

  async save(rules: readonly KeybindingRule[]): Promise<void> {
    await this.writeText(serializeKeybindings(rules));
  }

  /** Re-reads the file when its mtime changed since the last read or write. */
  async check(): Promise<void> {
    try {
      const st = await this.fs.stat(this.path);
      const m = st?.mtime ?? 0;
      if (m === this.mtime) return;
      const text = st ? await this.fs.readText(this.path) : '';
      this.mtime = m;
      if (text === this.lastText) return;
      this.lastText = text;
      this.onChange(parseKeybindingsJson(text), text);
    } catch (err) {
      console.warn('could not re-read keybindings file', err);
    }
  }

  watch(): () => void {
    if (typeof window === 'undefined') return () => {};
    const run = () => void this.check();
    const onVis = () => document.visibilityState === 'visible' && run();
    window.addEventListener('focus', run);
    document.addEventListener('visibilitychange', onVis);
    // Covers edits made while the window keeps focus (a split-screen editor, a sync pull).
    let stopWatch: (() => void) | undefined;
    let timer: ReturnType<typeof setInterval> | undefined;
    if (this.fs.watchesKeybindings && this.fs.watch) {
      stopWatch = this.fs.watch((events) => {
        if (events.some((e) => e.path === this.path)) run();
      });
    } else timer = setInterval(run, 5000);
    this.stops.push(() => {
      window.removeEventListener('focus', run);
      document.removeEventListener('visibilitychange', onVis);
      stopWatch?.();
      if (timer) clearInterval(timer);
    });
    return () => this.dispose();
  }

  dispose(): void {
    for (const s of this.stops.splice(0)) s();
  }
}

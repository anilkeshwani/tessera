import { parseYaml, splitFrontmatter } from '../frontmatter';
import { isLinkTypeChar, normalizeLinkType } from './linkTypes';
import type { FileCache, FootnoteRef, LinkRef, Pos, SectionRef, SectionType, TaskRef } from './types';

export { PARSER_VERSION } from './parserVersion';

interface Item {
  indent: number;
  start: number;
  end: number;
  line: number;
  id: string | null;
}

interface Block {
  type: SectionType;
  start: number;
  end: number;
  line: number;
  lines: number;
  /** Block id found at the end of the most recent line. */
  lastId: string | null;
  firstLineHasPipe: boolean;
  footnote?: FootnoteRef;
}

type Opaque = { kind: 'fence'; ch: number; n: number; own: boolean } | { kind: 'math' | 'comment' | 'html'; own: boolean };

const RE_ATX = /^(#{1,6})(?:[ \t]+|$)/;
const RE_HR = /^(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/;
const RE_LIST = /^(?:[-*+]|\d{1,9}[.)])(?:[ \t]+|$)/;
const RE_TASK = /^\[(.)\](?:[ \t]|$)/u;
const RE_TABLE_DELIM = /^\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/;
const RE_FOOTNOTE = /^\[\^([^\]\s]+)\]:/;
const RE_HTML = /^<(?:[A-Za-z][A-Za-z0-9-]*(?:[\s/>]|$)|\/[A-Za-z]|!--)/;
const RE_FM_LINK = /(!?)\[\[([^[\]]+?)\]\]/g;
const RE_FM_WHOLE_LINK = /^\s*\[\[[^[\]]+?\]\]\s*$/;
const RE_TAG_UNICODE = /[\p{L}\p{N}\p{M}\p{So}\p{Sk}\p{Pc}\p{Pd}‍]/u;
const RE_SCHEME = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;

function isSpace(c: number): boolean {
  return c === 32 || c === 9;
}

function isTagChar(c: number): boolean {
  if (c < 128) return (c >= 97 && c <= 122) || (c >= 65 && c <= 90) || (c >= 48 && c <= 57) || c === 95 || c === 45 || c === 47;
  if (c >= 0xd800 && c <= 0xdfff) return true;
  return RE_TAG_UNICODE.test(String.fromCharCode(c));
}

function isIdChar(c: number): boolean {
  return (c >= 97 && c <= 122) || (c >= 65 && c <= 90) || (c >= 48 && c <= 57) || c === 45;
}

class Parser {
  readonly out: FileCache = {
    links: [], embeds: [], headings: [], tags: [], blocks: {}, tasks: [], sections: [], footnotes: [], wordCount: 0, charCount: 0,
  };
  private block: Block | null = null;
  private items: Item[] = [];
  private quoteItems: { indent: number; line: number }[] = [];
  private opaque: Opaque | null = null;
  private blankPending = false;
  private lastClosed: SectionRef | null = null;
  /** Type of the inline field being scanned, applied to links that start before `fieldEnd`. */
  private fieldType: string | null = null;
  private fieldEnd = 0;

  constructor(private readonly text: string) {}

  run(): FileCache {
    const text = this.text;
    const len = text.length;
    let pos = 0;
    let line = 0;
    const fm = splitFrontmatter(text);
    if (fm.yaml !== null) {
      const fmPos: Pos = { start: 0, end: fm.blockEnd, line: 0 };
      this.out.frontmatterPos = fmPos;
      this.out.sections.push({ type: 'yaml', pos: fmPos });
      const data = parseYaml(fm.yaml);
      if (data) {
        this.out.frontmatter = data;
        this.frontmatterLinks(data, fmPos);
      }
      pos = fm.bodyStart;
      for (let i = text.indexOf('\n'); i >= 0 && i < pos; i = text.indexOf('\n', i + 1)) line++;
    }
    const bodyStart = pos;
    while (pos <= len) {
      let eol = text.indexOf('\n', pos);
      if (eol < 0) eol = len;
      const end = eol > pos && text.charCodeAt(eol - 1) === 13 ? eol - 1 : eol;
      this.line(pos, end, line);
      if (eol >= len) break;
      pos = eol + 1;
      line++;
    }
    this.closeBlock();
    this.count(bodyStart);
    return this.out;
  }

  private frontmatterLinks(data: Record<string, unknown>, pos: Pos): void {
    // Only a property whose value is one link, or a list of such values, types its links.
    const visit = (key: string, v: unknown, type: string | null, depth: number): void => {
      if (typeof v === 'string') {
        if (!v.includes('[[')) return;
        const whole = type !== null && depth <= 1 && RE_FM_WHOLE_LINK.test(v);
        RE_FM_LINK.lastIndex = 0;
        for (let m = RE_FM_LINK.exec(v); m; m = RE_FM_LINK.exec(v)) {
          const ref = this.wikiRef(m[2], m[0], m[1] === '!', pos);
          if (ref) {
            ref.frontmatterKey = key;
            if (whole) ref.type = type!;
            this.out.links.push(ref);
          }
        }
      } else if (Array.isArray(v)) {
        for (const x of v) visit(key, x, depth === 0 ? type : null, depth + 1);
      } else if (v && typeof v === 'object') {
        for (const x of Object.values(v)) visit(key, x, null, depth + 1);
      }
    };
    for (const [k, v] of Object.entries(data)) visit(k, v, normalizeLinkType(k), 0);
  }

  private wikiRef(inner: string, original: string, embed: boolean, pos: Pos): LinkRef | null {
    let target = inner;
    let display: string | undefined;
    const bar = inner.indexOf('|');
    if (bar >= 0) {
      target = inner.slice(0, inner[bar - 1] === '\\' ? bar - 1 : bar);
      display = inner.slice(bar + 1);
    }
    // A backslash before "#" is an escape, as before "|" in table cells: "[[Note\#Heading]]".
    target = target.replace(/\\#/g, '#');
    const hash = target.indexOf('#');
    const path = (hash < 0 ? target : target.slice(0, hash)).trim();
    const subpath = hash < 0 ? '' : target.slice(hash).trim();
    if (!path && (!subpath || subpath === '#')) return null;
    const ref: LinkRef = { path, subpath, original, embed, markdown: false, pos };
    if (display !== undefined) ref.display = display;
    return ref;
  }

  // ---- block structure ----

  private closeItems(minIndent: number): void {
    while (this.items.length && this.items[this.items.length - 1].indent >= minIndent) {
      const it = this.items.pop()!;
      if (it.id) this.out.blocks[it.id] = { id: it.id, pos: { start: it.start, end: it.end, line: it.line } };
    }
  }

  private closeBlock(): void {
    const b = this.block;
    if (!b) return;
    this.block = null;
    this.closeItems(-1);
    const pos: Pos = { start: b.start, end: b.end, line: b.line };
    const sec: SectionRef = { type: b.type, pos };
    if (b.lastId && b.type !== 'list' && b.type !== 'code' && b.type !== 'html' && b.type !== 'heading') {
      sec.id = b.lastId;
      this.out.blocks[b.lastId] = { id: b.lastId, pos };
    }
    if (b.footnote) b.footnote.pos = pos;
    if (this.opaque && !this.opaque.own) this.opaque = null;
    this.out.sections.push(sec);
    this.lastClosed = sec;
  }

  private open(type: SectionType, s: number, e: number, line: number): Block {
    this.closeBlock();
    this.block = { type, start: s, end: e, line, lines: 1, lastId: null, firstLineHasPipe: false };
    return this.block;
  }

  private extend(e: number): void {
    const b = this.block!;
    b.end = e;
    b.lines++;
    for (const it of this.items) it.end = e;
  }

  private line(s: number, e: number, ln: number): void {
    const text = this.text;
    if (this.opaque) {
      this.opaqueLine(s, e, ln);
      return;
    }
    let fs = s;
    let indent = 0;
    while (fs < e) {
      const c = text.charCodeAt(fs);
      if (c === 32) indent++;
      else if (c === 9) indent += 4 - (indent % 4);
      else break;
      fs++;
    }
    if (fs >= e) {
      const t = this.block?.type;
      if (t !== 'list' && t !== 'footnoteDefinition' && t !== 'code') this.closeBlock();
      this.blankPending = true;
      return;
    }
    let b = this.block;
    if (b && this.blankPending) {
      const cont =
        (b.type === 'list' && (indent >= 2 || RE_LIST.test(text.slice(fs, Math.min(e, fs + 12))))) ||
        (b.type === 'footnoteDefinition' && indent >= 2) ||
        (b.type === 'code' && indent >= 4);
      if (!cont) {
        this.closeBlock();
        b = null;
      }
    }
    const wasBlank = this.blankPending;
    this.blankPending = false;
    const c0 = text.charCodeAt(fs);

    // A block id alone on its line belongs to the open block, or after a blank line to the previous one.
    if (c0 === 94) {
      const id = this.trailingId(fs, e);
      if (id && id.start === fs) {
        if (b && b.type !== 'code' && b.type !== 'html') {
          this.extend(e);
          if (b.type === 'list' && this.items.length) this.items[this.items.length - 1].id ??= id.id;
          else b.lastId = id.id;
        } else if (!b && this.lastClosed && wasBlank) {
          this.closeBlock();
          this.lastClosed.id = id.id;
          this.out.blocks[id.id] = { id: id.id, pos: this.lastClosed.pos };
        }
        return;
      }
    }

    if (b && (b.type === 'code' || b.type === 'html') && this.opaque === null) {
      // Indented code and HTML blocks run until a blank line (indented code: until a less indented line).
      if (b.type === 'html' || indent >= 4) {
        this.extend(e);
        return;
      }
    }

    if (indent < 4 || (b && b.type === 'list')) {
      // Block quote or callout.
      if (c0 === 62 && indent < 4) {
        let cs = fs;
        while (cs < e && text.charCodeAt(cs) === 62) {
          cs++;
          if (isSpace(text.charCodeAt(cs))) cs++;
          let k = cs;
          while (k < e && isSpace(text.charCodeAt(k))) k++;
          if (text.charCodeAt(k) === 62) cs = k;
          else break;
        }
        if (!b || (b.type !== 'blockquote' && b.type !== 'callout')) {
          const isCallout = text.startsWith('[!', cs) && text.indexOf(']', cs) > cs + 2;
          b = this.open(isCallout ? 'callout' : 'blockquote', s, e, ln);
          this.quoteItems = [];
        } else {
          this.extend(e);
        }
        this.containerContent(cs, e, ln);
        return;
      }
      const inList = b !== null && b.type === 'list' && indent >= 2;
      // Fenced code.
      if ((c0 === 96 || c0 === 126) && text.charCodeAt(fs + 1) === c0 && text.charCodeAt(fs + 2) === c0) {
        let n = 3;
        while (text.charCodeAt(fs + n) === c0) n++;
        if (c0 !== 96 || text.indexOf('`', fs + n) < 0 || text.indexOf('`', fs + n) >= e) {
          this.startOpaque({ kind: 'fence', ch: c0, n, own: !inList }, s, e, ln);
          return;
        }
      }
      // Block math.
      if (c0 === 36 && text.charCodeAt(fs + 1) === 36) {
        const close = text.indexOf('$$', fs + 2);
        if (close >= 0 && close < e) {
          if (!inList) {
            this.open('math', s, e, ln);
            this.closeBlock();
          } else this.extend(e);
          return;
        }
        this.startOpaque({ kind: 'math', own: !inList }, s, e, ln);
        return;
      }
      // Block comment.
      if (c0 === 37 && text.charCodeAt(fs + 1) === 37) {
        const close = text.indexOf('%%', fs + 2);
        if (close >= 0 && close < e) {
          if (!inList) this.open('comment', s, e, ln);
          else this.extend(e);
          this.inline(close + 2, e, ln, close + 2);
          if (!inList) this.closeBlock();
          return;
        }
        this.startOpaque({ kind: 'comment', own: !inList }, s, e, ln);
        return;
      }
    }

    if (indent < 4) {
      // ATX heading.
      if (c0 === 35) {
        const m = RE_ATX.exec(text.slice(fs, Math.min(e, fs + 8)));
        if (m) {
          const level = m[1].length;
          let hs = fs + m[0].length;
          let he = e;
          while (he > hs && isSpace(text.charCodeAt(he - 1))) he--;
          let k = he;
          while (k > hs && text.charCodeAt(k - 1) === 35) k--;
          if (k < he && (k === hs || isSpace(text.charCodeAt(k - 1)))) {
            he = k;
            while (he > hs && isSpace(text.charCodeAt(he - 1))) he--;
          }
          this.open('heading', s, e, ln);
          this.inline(hs, he, ln, hs);
          this.out.headings.push({ heading: text.slice(hs, he), level, pos: { start: s, end: e, line: ln } });
          this.closeBlock();
          return;
        }
      }
      // Setext heading underline.
      if (b && b.type === 'paragraph' && (c0 === 61 || c0 === 45)) {
        let k = fs;
        while (k < e && text.charCodeAt(k) === c0) k++;
        let k2 = k;
        while (k2 < e && isSpace(text.charCodeAt(k2))) k2++;
        if (k2 === e) {
          const heading = text.slice(b.start, b.end).trim().replace(/\s*\n\s*/g, ' ');
          this.out.headings.push({ heading, level: c0 === 61 ? 1 : 2, pos: { start: b.start, end: e, line: b.line } });
          b.type = 'heading';
          b.end = e;
          b.lastId = null;
          this.closeBlock();
          return;
        }
      }
      // Thematic break.
      if ((c0 === 42 || c0 === 45 || c0 === 95) && RE_HR.test(text.slice(fs, e))) {
        this.open('thematicBreak', s, e, ln);
        this.closeBlock();
        return;
      }
      // Table delimiter row turns a one-line paragraph with pipes into a table.
      if (b && b.type === 'paragraph' && b.lines === 1 && b.firstLineHasPipe && (c0 === 124 || c0 === 58 || c0 === 45)) {
        const row = text.slice(fs, e);
        if (row.includes('-') && (row.includes('|') || b.firstLineHasPipe) && RE_TABLE_DELIM.test(row)) {
          b.type = 'table';
          this.extend(e);
          return;
        }
      }
    }

    // List item.
    if ((c0 === 45 || c0 === 42 || c0 === 43 || (c0 >= 48 && c0 <= 57)) && (indent < 4 || (b && b.type === 'list'))) {
      const m = RE_LIST.exec(text.slice(fs, Math.min(e, fs + 12)));
      if (m) {
        if (!b || b.type !== 'list') b = this.open('list', s, e, ln);
        else {
          this.closeItems(indent);
          this.extend(e);
        }
        this.items.push({ indent, start: s, end: e, line: ln, id: null });
        this.listContent(fs + m[0].length, s, e, ln, this.items.length > 1 ? this.items[this.items.length - 2].line : -1);
        return;
      }
    }

    if (indent < 4) {
      // Footnote definition.
      if (c0 === 91 && text.charCodeAt(fs + 1) === 94) {
        const m = RE_FOOTNOTE.exec(text.slice(fs, e));
        if (m) {
          const nb = this.open('footnoteDefinition', s, e, ln);
          const ref: FootnoteRef = { id: m[1], pos: { start: s, end: e, line: ln } };
          nb.footnote = ref;
          this.out.footnotes.push(ref);
          this.inlineWithId(fs + m[0].length, e, ln);
          return;
        }
      }
      // HTML block. Kind 7 blocks cannot interrupt a paragraph.
      if (c0 === 60 && (!b || b.type !== 'paragraph') && RE_HTML.test(text.slice(fs, Math.min(e, fs + 40)))) {
        if (text.startsWith('<!--', fs) && text.indexOf('-->', fs + 4) < 0) {
          this.startOpaque({ kind: 'html', own: true }, s, e, ln);
          if (this.block) this.block.type = 'html';
          return;
        }
        this.open('html', s, e, ln);
        return;
      }
    }

    if (!b && indent >= 4) {
      this.open('code', s, e, ln);
      return;
    }

    // Continuation or a new paragraph.
    if (b && (b.type === 'paragraph' || b.type === 'table' || b.type === 'list' || b.type === 'footnoteDefinition' || b.type === 'blockquote' || b.type === 'callout')) {
      this.extend(e);
      if (b.type === 'list' && this.items.length) this.listContinuation(fs, e, ln);
      else this.inlineWithId(fs, e, ln);
      return;
    }
    const nb = this.open('paragraph', s, e, ln);
    nb.firstLineHasPipe = text.indexOf('|', fs) >= 0 && text.indexOf('|', fs) < e;
    this.inlineWithId(fs, e, ln);
  }

  private startOpaque(o: Opaque, s: number, e: number, ln: number): void {
    if (o.own) {
      this.open(o.kind === 'fence' ? 'code' : o.kind === 'html' ? 'html' : o.kind, s, e, ln);
    } else {
      this.extend(e);
    }
    this.opaque = o;
  }

  private opaqueLine(s: number, e: number, ln: number): void {
    const text = this.text;
    const o = this.opaque!;
    let cs = s;
    const bt = this.block?.type;
    if (!o.own && (bt === 'blockquote' || bt === 'callout')) {
      while (cs < e && isSpace(text.charCodeAt(cs))) cs++;
      if (text.charCodeAt(cs) !== 62) {
        // The quote ended, so a fence or math block opened inside it ends too.
        this.opaque = null;
        this.closeBlock();
        this.line(s, e, ln);
        return;
      }
    }
    if (this.block) this.extend(e);
    while (cs < e && (isSpace(text.charCodeAt(cs)) || text.charCodeAt(cs) === 62)) cs++;
    let closeAt = -1;
    if (o.kind === 'fence') {
      let k = cs;
      while (k < e && text.charCodeAt(k) === o.ch) k++;
      if (k - cs >= o.n) {
        let k2 = k;
        while (k2 < e && isSpace(text.charCodeAt(k2))) k2++;
        if (k2 === e) closeAt = e;
      }
    } else {
      const marker = o.kind === 'math' ? '$$' : o.kind === 'html' ? '-->' : '%%';
      const i = text.indexOf(marker, s);
      if (i >= 0 && i < e) closeAt = i + marker.length;
    }
    if (closeAt < 0) return;
    this.opaque = null;
    if (o.kind === 'comment' && closeAt < e) this.inline(closeAt, e, ln, closeAt);
    if (o.own && this.block?.type !== 'html') this.closeBlock();
  }

  /** Content of a quote line after its `>` markers: fences, tasks and inline text. */
  private containerContent(cs: number, e: number, ln: number): void {
    const text = this.text;
    const c0 = text.charCodeAt(cs);
    if ((c0 === 96 || c0 === 126) && text.charCodeAt(cs + 1) === c0 && text.charCodeAt(cs + 2) === c0) {
      let n = 3;
      while (text.charCodeAt(cs + n) === c0) n++;
      this.opaque = { kind: 'fence', ch: c0, n, own: false };
      return;
    }
    if (c0 === 36 && text.charCodeAt(cs + 1) === 36 && !(text.indexOf('$$', cs + 2) >= 0 && text.indexOf('$$', cs + 2) < e)) {
      this.opaque = { kind: 'math', own: false };
      return;
    }
    if (c0 === 35 && /^#{1,6}(?:[ \t]|$)/.test(text.slice(cs, cs + 8))) {
      this.inlineWithId(cs, e, ln);
      return;
    }
    let k = cs;
    while (k < e && isSpace(text.charCodeAt(k))) k++;
    const m = RE_LIST.exec(text.slice(k, Math.min(e, k + 12)));
    if (m) {
      // List items inside a quote nest by indent like any list, so quoted subtasks get a parent.
      const q = this.quoteItems, indent = k - cs;
      while (q.length && q[q.length - 1].indent >= indent) q.pop();
      this.taskAndInline(k + m[0].length, k, e, ln, q.length ? q[q.length - 1].line : -1);
      q.push({ indent, line: ln });
      return;
    }
    this.inlineWithId(cs, e, ln);
  }

  private listContent(cs: number, s: number, e: number, ln: number, parent: number): void {
    this.taskAndInline(cs, s, e, ln, parent);
  }

  private taskAndInline(cs: number, s: number, e: number, ln: number, parent = -1): void {
    const text = this.text;
    if (text.charCodeAt(cs) === 91) {
      const m = RE_TASK.exec(text.slice(cs, Math.min(e, cs + 6)));
      if (m) {
        const ts = cs + m[0].length;
        const id = this.trailingId(ts, e);
        let te = id ? id.start : e;
        while (te > ts && isSpace(text.charCodeAt(te - 1))) te--;
        const task: TaskRef = { status: m[1], text: text.slice(ts, te), pos: { start: s, end: e, line: ln } };
        if (parent >= 0) task.parent = parent;
        this.out.tasks.push(task);
        this.lineId(ts, e, ln);
        return;
      }
    }
    this.lineId(cs, e, ln);
  }

  private listContinuation(fs: number, e: number, ln: number): void {
    this.lineId(fs, e, ln);
  }

  /** Inline scan plus end-of-line block id, recorded on the current list item or block. */
  private lineId(cs: number, e: number, ln: number): void {
    const id = this.trailingId(cs, e);
    this.inline(cs, id ? id.start : e, ln, cs);
    const b = this.block;
    if (!b) return;
    if (b.type === 'list' && this.items.length) {
      if (id) this.items[this.items.length - 1].id ??= id.id;
    } else b.lastId = id ? id.id : null;
  }

  private inlineWithId(cs: number, e: number, ln: number): void {
    this.lineId(cs, e, ln);
  }

  private trailingId(cs: number, e: number): { id: string; start: number } | null {
    const text = this.text;
    let k = e;
    while (k > cs && isSpace(text.charCodeAt(k - 1))) k--;
    const idEnd = k;
    while (k > cs && isIdChar(text.charCodeAt(k - 1))) k--;
    if (k === idEnd || k - 1 < cs || text.charCodeAt(k - 1) !== 94) return null;
    const caret = k - 1;
    if (caret > cs && !isSpace(text.charCodeAt(caret - 1))) return null;
    return { id: text.slice(k, idEnd), start: caret };
  }

  // ---- inline ----

  private inline(s: number, e: number, ln: number, lineStart: number): void {
    const text = this.text;
    let i = s;
    this.fieldType = null;
    while (i < e) {
      const c = text.charCodeAt(i);
      switch (c) {
        case 58:
          if (text.charCodeAt(i + 1) === 58) {
            this.inlineField(i, lineStart, e);
            i += 2;
            continue;
          }
          break;
        case 92: // backslash escape
          i += 2;
          continue;
        case 96: {
          let n = 1;
          while (text.charCodeAt(i + n) === 96) n++;
          let j = i + n;
          let found = -1;
          while (j < e) {
            const k = text.indexOf('`', j);
            if (k < 0 || k >= e) break;
            let m = 1;
            while (text.charCodeAt(k + m) === 96) m++;
            if (m === n) {
              found = k + m;
              break;
            }
            j = k + m;
          }
          i = found < 0 ? i + n : found;
          continue;
        }
        case 37:
          if (text.charCodeAt(i + 1) === 37) {
            const k = text.indexOf('%%', i + 2);
            if (k >= 0 && k < e) {
              i = k + 2;
              continue;
            }
            this.opaque = { kind: 'comment', own: false };
            return;
          }
          break;
        case 36: {
          if (text.charCodeAt(i + 1) === 36) {
            const k = text.indexOf('$$', i + 2);
            i = k >= 0 && k < e ? k + 2 : i + 2;
            continue;
          }
          const next = text.charCodeAt(i + 1);
          if (i + 1 < e && !isSpace(next)) {
            let k = i + 1;
            let close = -1;
            while (k < e) {
              k = text.indexOf('$', k);
              if (k < 0 || k >= e) break;
              const prev = text.charCodeAt(k - 1);
              const after = text.charCodeAt(k + 1);
              if (prev !== 92 && !isSpace(prev) && !(after >= 48 && after <= 57)) {
                close = k;
                break;
              }
              k++;
            }
            if (close > i + 1) {
              i = close + 1;
              continue;
            }
          }
          break;
        }
        case 33:
          if (text.charCodeAt(i + 1) === 91) {
            const n = text.charCodeAt(i + 2) === 91 ? this.wikilink(i, i + 1, e, ln, true) : this.mdLink(i, i + 1, e, ln, true);
            if (n > 0) {
              i = n;
              continue;
            }
          }
          break;
        case 91: {
          const c1 = text.charCodeAt(i + 1);
          if (c1 === 91) {
            const n = this.wikilink(i, i, e, ln, false);
            if (n > 0) {
              i = n;
              continue;
            }
          } else if (c1 !== 94) {
            const n = this.mdLink(i, i, e, ln, false);
            if (n > 0) {
              i = n;
              continue;
            }
          }
          break;
        }
        case 35:
          if (i === lineStart || isSpace(text.charCodeAt(i - 1))) {
            let j = i + 1;
            let nonDigit = false;
            while (j < e) {
              const cc = text.charCodeAt(j);
              if (!isTagChar(cc)) break;
              if (!(cc >= 48 && cc <= 57) && cc !== 47) nonDigit = true;
              j++;
            }
            let te = j;
            while (te > i + 1 && text.charCodeAt(te - 1) === 47) te--;
            if (nonDigit && te > i + 1 && text.charCodeAt(i + 1) !== 47) {
              this.out.tags.push({ tag: text.slice(i, te), pos: { start: i, end: te, line: ln } });
            }
            i = j;
            continue;
          }
          break;
      }
      i++;
    }
  }

  /**
   * Checks for a Dataview-style inline field at the "::" at `i`: `key:: [[A]], [[B]]` at the start
   * of the line, or wrapped as `[key:: [[A]]]` or `(key:: [[A]])`. When the value is nothing but
   * links, those links get the key as their type.
   */
  private inlineField(i: number, lineStart: number, e: number): void {
    const text = this.text;
    if (!isSpace(text.charCodeAt(i + 2))) return;
    let k = i;
    while (k > lineStart && isLinkTypeChar(text.charCodeAt(k - 1))) k--;
    const type = normalizeLinkType(text.slice(k, i));
    if (!type) return;
    let end = e;
    if (k > lineStart) {
      const open = text.charCodeAt(k - 1);
      if (open !== 91 && open !== 40) return;
      if (open === 91 && k - 2 >= lineStart && text.charCodeAt(k - 2) === 91) return;
      const close = open === 91 ? 93 : 41;
      let depth = 1;
      end = -1;
      for (let j = i + 2; j < e; j++) {
        const c = text.charCodeAt(j);
        if (c === open) depth++;
        else if (c === close && --depth === 0) {
          end = j;
          break;
        }
      }
      if (end < 0) return;
    }
    let p = i + 2;
    let count = 0;
    while (p < end) {
      const c = text.charCodeAt(p);
      if (isSpace(c) || c === 44) {
        p++;
        continue;
      }
      if (c !== 91) return;
      if (text.charCodeAt(p + 1) === 91) {
        const close = text.indexOf(']]', p + 2);
        if (close < 0 || close + 2 > end) return;
        p = close + 2;
      } else {
        const mid = text.indexOf('](', p + 1);
        const close = mid < 0 ? -1 : text.indexOf(')', mid + 2);
        if (close < 0 || close >= end) return;
        p = close + 1;
      }
      count++;
    }
    if (!count) return;
    this.fieldType = type;
    this.fieldEnd = end;
  }

  private typeLink(ref: LinkRef): void {
    if (this.fieldType !== null && ref.pos.start < this.fieldEnd) ref.type = this.fieldType;
  }

  /** `start` is the link's first character ("!" for embeds), `i` its "[[". Returns the offset after the link, or -1. */
  private wikilink(start: number, i: number, e: number, ln: number, embed: boolean): number {
    const text = this.text;
    let close = text.indexOf(']]', i + 2);
    if (close < 0 || close >= e) return -1;
    const reopen = text.lastIndexOf('[[', close);
    if (reopen > i) return -1;
    const inner = text.slice(i + 2, close);
    const end = close + 2;
    const ref = this.wikiRef(inner, text.slice(start, end), embed, { start, end, line: ln });
    if (!ref) return -1;
    if (!embed) this.typeLink(ref);
    (embed ? this.out.embeds : this.out.links).push(ref);
    return end;
  }

  private mdLink(start: number, i: number, e: number, ln: number, embed: boolean): number {
    const text = this.text;
    let depth = 0;
    let j = i;
    for (; j < e; j++) {
      const c = text.charCodeAt(j);
      if (c === 92) j++;
      else if (c === 91) depth++;
      else if (c === 93 && --depth === 0) break;
      else if (c === 96) {
        const k = text.indexOf('`', j + 1);
        if (k > 0 && k < e) j = k;
      }
    }
    if (j >= e || text.charCodeAt(j + 1) !== 40) return -1;
    let k = j + 2;
    while (k < e && isSpace(text.charCodeAt(k))) k++;
    let raw: string;
    let angle = false;
    if (text.charCodeAt(k) === 60) {
      const close = text.indexOf('>', k + 1);
      if (close < 0 || close >= e) return -1;
      raw = text.slice(k + 1, close);
      angle = true;
      k = close + 1;
    } else {
      const ds = k;
      let paren = 0;
      for (; k < e; k++) {
        const c = text.charCodeAt(k);
        if (c === 92) {
          k++;
          continue;
        }
        if (isSpace(c)) break;
        if (c === 40) paren++;
        else if (c === 41 && paren-- === 0) break;
      }
      raw = text.slice(ds, k);
    }
    while (k < e && isSpace(text.charCodeAt(k))) k++;
    const q = text.charCodeAt(k);
    if (q === 34 || q === 39) {
      const close = text.indexOf(String.fromCharCode(q), k + 1);
      if (close < 0 || close >= e) return -1;
      k = close + 1;
      while (k < e && isSpace(text.charCodeAt(k))) k++;
    }
    if (text.charCodeAt(k) !== 41) return -1;
    const end = k + 1;
    if (!raw || RE_SCHEME.test(raw) || raw.startsWith('//')) return end;
    let decoded = raw;
    if (!angle && raw.includes('%')) {
      try {
        decoded = decodeURIComponent(raw);
      } catch {
        decoded = raw;
      }
    }
    const hash = decoded.indexOf('#');
    const path = (hash < 0 ? decoded : decoded.slice(0, hash)).trim();
    const subpath = hash < 0 ? '' : decoded.slice(hash);
    if (!path && subpath.length < 2) return end;
    const ref: LinkRef = {
      path, subpath, display: text.slice(i + 1, j), original: text.slice(start, end), embed, markdown: true,
      pos: { start, end, line: ln },
    };
    if (!embed) this.typeLink(ref);
    (embed ? this.out.embeds : this.out.links).push(ref);
    return end;
  }

  /** Words and characters of the body. CJK characters count as one word each. */
  private count(from: number): void {
    const text = this.text;
    let words = 0;
    let chars = 0;
    let inWord = false;
    for (let i = from; i < text.length; i++) {
      const c = text.charCodeAt(i);
      if (c === 10 || c === 13) {
        inWord = false;
        continue;
      }
      chars++;
      let w: boolean;
      if (c < 128) {
        w = (c >= 97 && c <= 122) || (c >= 65 && c <= 90) || (c >= 48 && c <= 57) || c === 95 || c === 39;
      } else if ((c >= 0x3040 && c <= 0x30ff) || (c >= 0x3400 && c <= 0x9fff) || (c >= 0xac00 && c <= 0xd7af) || (c >= 0xf900 && c <= 0xfaff)) {
        words++;
        inWord = false;
        continue;
      } else {
        w = !(c === 0xa0 || (c >= 0x2000 && c <= 0x206f) || (c >= 0x3000 && c <= 0x303f) || c === 0xfeff);
      }
      if (w && !inWord) words++;
      inWord = w;
    }
    this.out.wordCount = words;
    this.out.charCount = chars;
  }
}

/** Parses one Markdown note into its cache entry. Pure; safe to run in a worker. */
export function parseMarkdown(text: string): FileCache {
  return new Parser(text).run();
}

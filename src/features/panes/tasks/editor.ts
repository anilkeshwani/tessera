import { EditorState, Prec, StateEffect, StateField, type Extension, type Range, type Transaction } from '@codemirror/state';
import { Decoration, EditorView, keymap, showTooltip, ViewPlugin, WidgetType, type DecorationSet, type Tooltip, type ViewUpdate } from '@codemirror/view';
import { syntaxTree } from '@codemirror/language';
import type { App } from '@/core/app';
import { formatClock, parseDay, todayDay, weekStart } from './model/days';
import { parseLine, setField, type FieldKey, type FieldToken, PRIORITIES } from './model/fields';
import { dayLabel } from './model/query';
import { parseRule, ruleLabel, ruleText } from './model/recurrence';
import { setTaskStatus } from './model/task';
import { parseWhen } from './model/when';
import { completeOptions } from './actions';
import { editDatesAt, editStatusAt } from './editorCommands';
import { taskSettings, type TaskSettings } from './settings';

/** Cheap prefilter: list marker then `[x]`. Lines failing it are never parsed. */
const MAYBE_TASK = /^\s*(?:>\s?)*\s*(?:[-*+]|\d+[.)])\s+\[.\]/;

const SVG = 'http://www.w3.org/2000/svg';
function glyph(d: string): SVGSVGElement {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('class', 'tk-glyph');
  svg.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS(SVG, 'path');
  p.setAttribute('d', d);
  p.setAttribute('fill', 'none');
  p.setAttribute('stroke', 'currentColor');
  p.setAttribute('stroke-width', '1.4');
  p.setAttribute('stroke-linecap', 'round');
  p.setAttribute('stroke-linejoin', 'round');
  svg.append(p);
  return svg;
}
const GLYPHS: Partial<Record<FieldKey, string>> = {
  due: 'M3 4.5h10v8.5H3zM3 7h10M5.5 3v3M10.5 3v3',
  recurrence: 'M3 6.5A4.5 4.5 0 0 1 11.6 4.6L13 6M13 2.5V6H9.5M13 9.5A4.5 4.5 0 0 1 4.4 11.4L3 10M3 13.5V10h3.5',
  reminder: 'M4.5 11V7.2a3.5 3.5 0 0 1 7 0V11l1 1.2h-9zM6.8 13.6a1.3 1.3 0 0 0 2.4 0',
  priority: 'M4 14V2.5M4 3h7.5l-1.8 2.8L11.5 8.5H4',
  scheduled: 'M8 2.5a5.5 5.5 0 1 0 0 11a5.5 5.5 0 1 0 0-11M8 5v3l2 1.5',
  start: 'M4 13.5V2.5l8.5 5.5z',
  done: 'M3.5 8.5l3 3 6-7',
  cancelled: 'M4 4l8 8M12 4l-8 8',
  created: 'M8 3v10M3 8h10',
  id: 'M5.5 3l-1.5 10M11.5 3L10 13M3 6h10.5M2.5 10H13',
  dependsOn: 'M5 8h6M9 5.5L11.5 8 9 10.5M3 3v10',
};

class ChipWidget extends WidgetType {
  constructor(readonly key: FieldKey, readonly label: string, readonly value: string, readonly cls: string, readonly title: string) {
    super();
  }
  eq(o: ChipWidget): boolean {
    return o.key === this.key && o.label === this.label && o.cls === this.cls && o.value === this.value;
  }
  toDOM(): HTMLElement {
    const el = document.createElement('span');
    el.className = `tk-chip ${this.cls}`;
    el.dataset.kind = this.key;
    el.dataset.value = this.value;
    el.title = this.title;
    el.setAttribute('role', 'button');
    el.setAttribute('aria-label', this.title);
    if (GLYPHS[this.key]) el.append(glyph(GLYPHS[this.key]!));
    if (this.label) el.append(this.label);
    return el;
  }
  // The editor's mousedown handler below opens the picker, so events must reach it.
  ignoreEvent(): boolean {
    return false;
  }
}

const NAMES: Record<FieldKey, string> = {
  due: 'Due', scheduled: 'Scheduled', start: 'Starts', created: 'Created', done: 'Done', cancelled: 'Cancelled',
  priority: 'Priority', recurrence: 'Repeats', id: 'Task id', dependsOn: 'Waits for', reminder: 'Reminder',
};

function chipFor(t: FieldToken, today: number): ChipWidget | null {
  const date = (v: string) => {
    const d = parseDay(v);
    return d === null ? v : dayLabel(d, today);
  };
  switch (t.key) {
    case 'due':
    case 'scheduled':
    case 'start':
    case 'done':
    case 'cancelled':
    case 'created': {
      const d = parseDay(t.value);
      const cls = t.key === 'due' && d !== null ? (d < today ? 'is-overdue' : d === today ? 'is-today' : '') : '';
      return new ChipWidget(t.key, date(t.value), t.value, cls, `${NAMES[t.key]} ${t.value}`);
    }
    case 'reminder': {
      const label = t.value.length > 10 ? `${date(t.value.slice(0, 10))} ${t.value.slice(11)}` : t.value.length === 10 ? date(t.value) : t.value;
      return new ChipWidget('reminder', label, t.value, '', `Reminder ${t.value}`);
    }
    case 'recurrence': {
      const r = parseRule(t.value);
      return new ChipWidget('recurrence', r ? ruleLabel(r) : t.value, t.value, r ? '' : 'is-invalid', r ? `Repeats ${t.value}` : `Repeat rule not understood: ${t.value}`);
    }
    case 'priority':
      return new ChipWidget('priority', '', t.value, '', `${t.value[0].toUpperCase()}${t.value.slice(1)} priority`);
    case 'id':
      return new ChipWidget('id', t.value, t.value, '', `Task id ${t.value}`);
    case 'dependsOn':
      return new ChipWidget('dependsOn', t.value, t.value, '', `Waits for ${t.value}`);
  }
  return null;
}

function inCode(state: EditorState, pos: number): boolean {
  const n = syntaxTree(state).resolveInner(pos, 1);
  for (let x: typeof n | null = n; x; x = x.parent) if (/Code|Comment/.test(x.name) && x.name !== 'InlineCode') return true;
  return false;
}

function buildChips(view: EditorView): DecorationSet {
  const { state } = view;
  const today = todayDay();
  const out: Range<Decoration>[] = [];
  for (const { from, to } of view.visibleRanges) {
    for (let pos = from; pos <= to; ) {
      const line = state.doc.lineAt(pos);
      pos = line.to + 1;
      if (line.length > 4000 || !MAYBE_TASK.test(line.text)) continue;
      // The line under the cursor shows its source, as live preview does for other syntax.
      let touched = false;
      for (const r of state.selection.ranges) if (r.from <= line.to && r.to >= line.from) touched = true;
      if (touched) continue;
      const p = parseLine(line.text);
      if (!p || !p.tokens.length || inCode(state, line.from)) continue;
      for (const t of p.tokens) {
        const w = chipFor(t, today);
        if (w) out.push(Decoration.replace({ widget: w }).range(line.from + t.from, line.from + t.to));
      }
    }
  }
  return Decoration.set(out, true);
}

function chipsPlugin(enabled: () => boolean) {
  return ViewPlugin.fromClass(class {
    decorations: DecorationSet;
    live: boolean;
    constructor(view: EditorView) {
      this.live = enabled() && view.dom.classList.contains('is-live-preview');
      this.decorations = this.live ? buildChips(view) : Decoration.none;
    }
    update(u: ViewUpdate) {
      const live = enabled() && u.view.dom.classList.contains('is-live-preview');
      if (live !== this.live || (live && (u.docChanged || u.viewportChanged || u.selectionSet || u.transactions.some((t) => t.reconfigured)))) {
        this.live = live;
        this.decorations = live ? buildChips(u.view) : Decoration.none;
      }
    }
  }, {
    decorations: (v) => v.decorations,
    provide: (p) => EditorView.atomicRanges.of((view) => view.plugin(p)?.decorations ?? Decoration.none),
  });
}

/** Completing a task with the checkbox also stamps the done date and writes a repeating task's next occurrence. */
function completionFilter(app: App): Extension {
  return EditorState.transactionFilter.of((tr: Transaction) => {
    if (!tr.docChanged || !tr.isUserEvent('input.toggle') || tr.isUserEvent('input.toggle.tasks')) return tr;
    let change: { from: number; to: number; insert: string } | null = null;
    let count = 0;
    tr.changes.iterChanges((fromA, toA, _fb, _tb, ins) => {
      count++;
      change = { from: fromA, to: toA, insert: ins.toString() };
    });
    const c = change as { from: number; to: number; insert: string } | null;
    if (count !== 1 || !c || c.to - c.from !== 1 || c.insert.length !== 1) return tr;
    const line = tr.startState.doc.lineAt(c.from);
    const p = parseLine(line.text);
    if (!p || line.from + p.statusAt !== c.from) return tr;
    const r = setTaskStatus(line.text, c.insert, completeOptions(app));
    const insert = r.lines.join(tr.startState.lineBreak);
    if (r.badRule) queueMicrotask(() => app.ui.notice(`Could not read the repeat rule "${r.badRule}", so no next task was added.`, { kind: 'error' }));
    const changes = tr.startState.changes({ from: line.from, to: line.to, insert });
    return { changes, selection: tr.startState.selection.map(changes, 1), userEvent: 'input.toggle.tasks', scrollIntoView: false };
  });
}

// ---------- date suggestions after the trigger ----------

interface Suggestion {
  kind: string;
  label: string;
  apply: (line: string) => string;
  /** Opens the date picker instead of writing. */
  picker?: boolean;
}

interface SuggestState {
  /** Start of the trigger and end of the typed phrase, as document positions. */
  from: number;
  to: number;
  items: Suggestion[];
  selected: number;
}

const moveSel = StateEffect.define<number>();
const dismiss = StateEffect.define<number>();

const COMPLETIONS = ['today', 'tomorrow', 'tonight', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday', 'next week', 'next month', 'weekend', 'end of month', 'in 3 days', 'in 2 weeks'];

function suggestions(phrase: string, settings: TaskSettings, today: number): Suggestion[] {
  const fmt = { format: settings.format };
  const p = phrase.trim().toLowerCase();
  const day = (key: 'due' | 'scheduled' | 'start', d: number, label: string, time?: number): Suggestion => ({
    kind: key === 'due' ? 'Due' : key === 'scheduled' ? 'Scheduled' : 'Starts',
    label: label + (time !== undefined && key === 'due' ? `, remind ${formatClock(time)}` : ''),
    apply: (l) => {
      let out = setField(l, key, new Date(Date.UTC(1970, 0, 1 + d)).toISOString().slice(0, 10), fmt);
      if (time !== undefined && key === 'due') out = setField(out, 'reminder', formatClock(time), fmt);
      return out;
    },
  });
  if (!p) {
    return [
      day('due', today, 'Today'),
      day('due', today + 1, 'Tomorrow'),
      day('due', weekStart(today) + 7, `Next week (${dayLabel(weekStart(today) + 7, today)})`),
      { kind: 'Due', label: 'Pick a date…', apply: (l) => l, picker: true },
      { kind: 'Repeats', label: 'every week', apply: (l) => setField(l, 'recurrence', 'every week', fmt) },
      { kind: 'Priority', label: 'High', apply: (l) => setField(l, 'priority', 'high', fmt) },
    ];
  }
  const out: Suggestion[] = [];
  if (/^(every|daily|weekly|monthly|yearly|annually)\b/.test(p)) {
    const r = parseRule(p);
    if (r) out.push({ kind: 'Repeats', label: ruleLabel(r), apply: (l) => setField(l, 'recurrence', ruleText(r), fmt) });
    return out;
  }
  const prio = (PRIORITIES as readonly string[]).find((x) => x !== 'none' && x.startsWith(p)) ?? (p === 'urgent' || p === '!' ? 'highest' : undefined);
  const w = parseWhen(p, today);
  if (!w) {
    // Half-typed words complete to the phrases they start.
    for (const c of COMPLETIONS) {
      if (out.length >= 4 || c === p || !c.startsWith(p)) continue;
      const d = parseWhen(c, today);
      if (!d) continue;
      const long = dayLabel(d.day, today, true);
      out.push(day('due', d.day, long.toLowerCase() === c ? long : `${c[0].toUpperCase()}${c.slice(1)}, ${long}`, d.time));
    }
  }
  if (w) {
    const label = dayLabel(w.day, today, true);
    out.push(day('due', w.day, label, w.time));
    if (w.time !== undefined) out.push({ kind: 'Remind', label: `${label} at ${formatClock(w.time)}`, apply: (l) => setField(l, 'reminder', `${new Date(Date.UTC(1970, 0, 1 + w.day)).toISOString().slice(0, 10)} ${formatClock(w.time!)}`, fmt) });
    out.push(day('scheduled', w.day, label), day('start', w.day, label));
  }
  if (prio && p.length >= 2) out.push({ kind: 'Priority', label: prio[0].toUpperCase() + prio.slice(1), apply: (l) => setField(l, 'priority', prio, fmt) });
  return out;
}

function computeSuggest(state: EditorState, prev: SuggestState | null, dismissedAt: number, settings: () => TaskSettings): SuggestState | null {
  const trig = settings().trigger;
  const sel = state.selection.main;
  if (!trig || !sel.empty) return null;
  const line = state.doc.lineAt(sel.head);
  if (line.length > 4000 || !MAYBE_TASK.test(line.text)) return null;
  const p = parseLine(line.text);
  if (!p) return null;
  const col = sel.head - line.from;
  if (col < p.bodyFrom) return null;
  const before = line.text.slice(p.bodyFrom, col);
  const at = before.lastIndexOf(trig);
  if (at < 0 || (at > 0 && !/\s/.test(before[at - 1]))) return null;
  const phrase = before.slice(at + trig.length);
  if (phrase.length > 40 || /^\s/.test(phrase) || /\s{2}/.test(phrase)) return null;
  const from = line.from + p.bodyFrom + at;
  if (from === dismissedAt) return null;
  const items = suggestions(phrase, settings(), todayDay());
  if (!items.length) return null;
  const selected = prev && prev.from === from ? Math.min(prev.selected, items.length - 1) : 0;
  return { from, to: sel.head, items, selected };
}

function suggestExtension(app: App, settings: () => TaskSettings): Extension {
  const dismissed = StateField.define<number>({
    create: () => -1,
    update: (v, tr) => {
      for (const e of tr.effects) if (e.is(dismiss)) return e.value;
      return v >= 0 && tr.docChanged ? tr.changes.mapPos(v) : v;
    },
  });
  const field = StateField.define<SuggestState | null>({
    create: () => null,
    update(v, tr) {
      for (const e of tr.effects) if (e.is(moveSel) && v) return { ...v, selected: (v.selected + e.value + v.items.length) % v.items.length };
      if (!tr.docChanged && !tr.selection && !tr.effects.some((e) => e.is(dismiss))) return v;
      // Only typing opens the list; moving the cursor into an old "@" does not.
      if (!v && !tr.isUserEvent('input.type')) return null;
      return computeSuggest(tr.state, v, tr.state.field(dismissed), settings);
    },
    provide: (f) => showTooltip.compute([f], (state): Tooltip | null => {
      const s = state.field(f);
      if (!s) return null;
      return {
        pos: s.from,
        above: false,
        create: (view) => {
          const dom = document.createElement('div');
          dom.className = 'tk-suggest';
          dom.setAttribute('role', 'listbox');
          dom.setAttribute('aria-label', 'Task date suggestions');
          const render = (st: SuggestState) => {
            dom.replaceChildren();
            st.items.forEach((it, i) => {
              const row = document.createElement('div');
              row.className = 'tk-suggest-item';
              row.setAttribute('role', 'option');
              row.setAttribute('aria-selected', String(i === st.selected));
              const k = document.createElement('span');
              k.className = 'tk-suggest-kind';
              k.textContent = it.kind;
              const l = document.createElement('span');
              l.className = 'tk-suggest-label';
              l.textContent = it.label;
              row.append(k, l);
              row.addEventListener('mousedown', (e) => {
                e.preventDefault();
                accept(view, i);
              });
              dom.append(row);
            });
            const note = document.createElement('div');
            note.className = 'tk-suggest-note';
            note.textContent = 'Type a day, a time or "every …"';
            dom.append(note);
          };
          render(s);
          return { dom, update: (u) => { const st = u.state.field(f); if (st) render(st); } };
        },
      };
    }),
  });
  const accept = (view: EditorView, index?: number): boolean => {
    const s = view.state.field(field);
    if (!s) return false;
    const item = s.items[index ?? s.selected];
    const line = view.state.doc.lineAt(s.from);
    // Drop the trigger and phrase with one neighboring space, then add the field.
    let a = s.from - line.from, b = s.to - line.from;
    const text = line.text;
    if (a > 0 && text[a - 1] === ' ' && (b >= text.length || text[b] === ' ')) a--;
    const stripped = text.slice(0, a) + text.slice(b);
    const next = item.apply(stripped);
    view.dispatch({
      changes: { from: line.from, to: line.to, insert: next },
      selection: { anchor: line.from + Math.min(a, next.length) },
      effects: dismiss.of(-1),
      userEvent: 'input.complete',
    });
    if (item.picker) editDatesAt(app, view, line.number);
    else if (/remind/i.test(item.kind + item.label)) void import('./reminders/permission').then((m) => m.ensurePermission(app));
    return true;
  };
  const active = (v: EditorView) => !!v.state.field(field);
  return [
    dismissed,
    field,
    Prec.highest(keymap.of([
      { key: 'ArrowDown', run: (v) => (active(v) ? (v.dispatch({ effects: moveSel.of(1) }), true) : false) },
      { key: 'ArrowUp', run: (v) => (active(v) ? (v.dispatch({ effects: moveSel.of(-1) }), true) : false) },
      { key: 'Enter', run: (v) => accept(v) },
      { key: 'Tab', run: (v) => accept(v) },
      { key: 'Escape', run: (v) => { const s = v.state.field(field); if (!s) return false; v.dispatch({ effects: dismiss.of(s.from) }); return true; } },
    ])),
  ];
}

function chipEvents(app: App): Extension {
  return EditorView.domEventHandlers({
    mousedown(e, view) {
      const chip = (e.target as HTMLElement).closest?.<HTMLElement>('.tk-chip');
      if (!chip || e.button !== 0) return false;
      e.preventDefault();
      let pos: number;
      try { pos = view.posAtDOM(chip); } catch { return false; }
      const line = view.state.doc.lineAt(pos);
      const kind = chip.dataset.kind as FieldKey;
      if (kind === 'priority') {
        const fmt = { format: taskSettings(app).format };
        const target = { number: line.number, text: line.text };
        app.ui.menu(PRIORITIES.map((p) => ({
          label: p[0].toUpperCase() + p.slice(1), checked: chip.dataset.value === p,
          onClick: () => {
            const l = view.state.doc.line(target.number);
            if (l.text === target.text) view.dispatch({ changes: { from: l.from, to: l.to, insert: setField(l.text, 'priority', p === 'none' ? null : p, fmt) }, userEvent: 'input.tasks' });
          },
        })), e);
        return true;
      }
      if (kind === 'due' || kind === 'scheduled' || kind === 'start' || kind === 'reminder' || kind === 'recurrence') {
        editDatesAt(app, view, line.number, kind === 'scheduled' || kind === 'start' ? kind : 'due', chip);
        return true;
      }
      // Other chips reveal their source.
      view.dispatch({ selection: { anchor: pos } });
      view.focus();
      return true;
    },
  });
}

/** The core checkbox widget keeps events from editor handlers, so the status menu listens on the DOM. */
function checkboxMenu(app: App): Extension {
  return ViewPlugin.define((view) => {
    const onMenu = (e: MouseEvent) => {
      const box = (e.target as HTMLElement).closest?.<HTMLElement>('.lp-task-checkbox');
      if (!box || !view.contentDOM.contains(box)) return;
      e.preventDefault();
      e.stopPropagation();
      editStatusAt(app, view, view.state.doc.lineAt(view.posAtDOM(box)).number, box);
    };
    view.contentDOM.addEventListener('contextmenu', onMenu, true);
    return { destroy: () => view.contentDOM.removeEventListener('contextmenu', onMenu, true) };
  });
}

export function tasksEditorExtension(app: App): Extension {
  const settings = () => taskSettings(app);
  return [chipsPlugin(() => settings().chips), completionFilter(app), suggestExtension(app, settings), chipEvents(app), checkboxMenu(app)];
}

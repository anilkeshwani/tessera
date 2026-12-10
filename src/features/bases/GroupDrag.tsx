import { createEffect, createSignal, on, onCleanup, Show } from 'solid-js';
import { Portal } from 'solid-js/web';
import type { MenuItem } from '@/ui/api';
import { Icon } from '@/ui/primitives';
import { edgeStep, trackBoardPointer, type Point } from './boardPointer';
import { fileTitle } from './cell';
import { parsePropertyId, type ResultGroup, type ResultRow } from './engine';
import { groupMoveRefusal, planGroupMove, resolveGroupTarget, type GroupedRow } from './groupMove';
import type { LayoutProps } from './layout';
import { rowOpenMenu } from './rowOpen';
import { columnType, sameProperty } from './viewOptions';

type Selection = { size: number; rows(): Iterable<GroupedRow> };
type Drop = { group: ResultGroup; refusal?: string };

export function createGroupDrag(
  props: LayoutProps,
  scroller: () => HTMLDivElement,
  select: (source: GroupedRow) => Selection = (source) => ({ size: 1, rows: () => [source] }),
  insets: () => { top: number; bottom: number } = () => ({ top: 0, bottom: 0 }),
) {
  const [preview, setPreview] = createSignal('');
  const [drop, setDrop] = createSignal<Drop>();
  const [announcement, setAnnouncement] = createSignal('');
  const hitGroups = new WeakMap<Element, ResultGroup>();
  const members = new Map<ResultGroup, Set<HTMLElement>>();
  let ghost: HTMLDivElement | undefined;
  let highlight: ResultGroup | undefined;
  let stopPointer: (() => void) | undefined;
  let skipClick = false;
  let busy = false;

  const config = () => {
    const view = props.result.view;
    const id = view.groupBy?.property ?? '';
    const property = parsePropertyId(id);
    const column = props.result.columns.find((c) => sameProperty(c.id, id)) ?? { id, ...property, label: id };
    return { property, type: columnType(props.app, view, column) };
  };
  const refusal = (row: ResultRow) => {
    const { property, type } = config();
    return groupMoveRefusal(props.ctl.writable(), property, type, row);
  };
  let activeSource: GroupedRow | undefined;
  const notice = (message: string) => props.app.ui.notice(message, { kind: 'error' });

  const bindGroup = (el: HTMLElement, group: ResultGroup | undefined) => {
    if (!group) return;
    el.dataset.dbGroup = group.label;
    hitGroups.set(el, group);
    let elements = members.get(group);
    if (!elements) members.set(group, elements = new Set());
    elements.add(el);
    if (group === highlight) el.classList.add('is-group-drop');
    onCleanup(() => {
      // Rows outlive their group objects across re-evaluations, so a stale highlight must go with the binding.
      el.classList.remove('is-group-drop');
      elements.delete(el);
      if (!elements.size) members.delete(group);
    });
  };
  const updateTarget = (group: ResultGroup | undefined, why?: string) => {
    const next = why ? undefined : group;
    if (next !== highlight) {
      if (highlight) for (const el of members.get(highlight) ?? []) el.classList.remove('is-group-drop');
      if (next) for (const el of members.get(next) ?? []) el.classList.add('is-group-drop');
      highlight = next;
    }
    const prior = drop();
    if (prior?.group !== group || prior?.refusal !== why) setDrop(group ? { group, refusal: why } : undefined);
  };

  const move = async (source: GroupedRow, target: ResultGroup, selection: Selection) => {
    if (busy || !resolveGroupTarget(source.group, target)) return;
    const { property, type } = config();
    const plan = planGroupMove(source, target, selection.rows(), props.ctl.writable(), property, type);
    if ('refusal' in plan) return notice(plan.refusal);
    if (!plan.changes.length) return;
    busy = true;
    scroller().focus({ preventScroll: true });
    setAnnouncement('');
    try {
      await props.ctl.history.write(plan.changes);
      setAnnouncement(`Moved ${plan.changes.length === 1 ? fileTitle(source.row.file) : `${plan.changes.length} pages`} to ${target.label}`);
    } catch (err) {
      notice(`Could not move pages: ${(err as Error).message}`);
    } finally {
      busy = false;
    }
  };

  /** The row and its group in the latest result. Results are rebuilt whenever any note changes. */
  const current = (source: GroupedRow): GroupedRow | undefined => {
    for (const group of props.result.groups ?? []) {
      const row = group.rows.find((r) => r.path === source.row.path);
      if (row) return { row, group };
    }
    return undefined;
  };
  const sameGroup = (a: ResultGroup, b: ResultGroup) => a.label === b.label && (a.key === null) === (b.key === null);

  const choices = (source: GroupedRow): MenuItem[] => {
    const groups = props.result.groups;
    const why = refusal(source.row);
    if (why) return [{ label: why, disabled: true }];
    const selection = select(source);
    return (groups ?? []).filter((g) => g !== source.group).map((g) => ({
      label: g.key === null ? 'None (clear property)' : g.label,
      onClick: () => {
        const now = current(source);
        const target = (props.result.groups ?? []).find((x) => sameGroup(x, g));
        if (now && target) void move(now, target, props.result.groups === groups ? selection : select(now));
        else notice('The database changed before the move. Nothing was moved.');
      },
    }));
  };
  const moveItems = (source: GroupedRow) => {
    const items = choices(source);
    return items.length ? items : [{ label: 'No other groups in this view', disabled: true }];
  };
  const rowMenu = (row: ResultRow, group: ResultGroup | undefined, at: MouseEvent | Point) => {
    const items = rowOpenMenu(props.app, row.path, props.peek);
    if (group) items.push({ type: 'separator' }, { label: 'Move to group', icon: 'grip-vertical', submenu: moveItems({ row, group }) });
    props.app.ui.menu(items, at);
  };

  const start = (event: PointerEvent, source: GroupedRow) => {
    if (busy || stopPointer || event.button !== 0 || !event.isPrimary) return;
    skipClick = false;
    let active = false;
    let why: string | undefined;
    let selection: Selection;
    let ghostPoint: Point | undefined;
    const region = scroller();
    const targetAt = (p: Point) => {
      const hit = document.elementFromPoint(p.x, p.y)?.closest('[data-db-group]');
      return resolveGroupTarget((current(source) ?? source).group, hit ? hitGroups.get(hit) : undefined);
    };
    const placeGhost = (p: Point) => {
      if (!ghost || (p.x === ghostPoint?.x && p.y === ghostPoint.y)) return;
      ghostPoint = p;
      const x = p.x > window.innerWidth * 0.65 ? 'calc(-100% - var(--space-4))' : '0';
      const y = p.y > window.innerHeight * 0.8 ? 'calc(-100% - var(--space-4))' : '0';
      ghost.style.transform = `translate3d(${p.x}px, ${p.y}px, 0) translate(${x}, ${y})`;
    };
    const finish = () => {
      stopPointer = undefined;
      activeSource = undefined;
      updateTarget(undefined);
      region.classList.remove('is-group-moving');
      setPreview('');
      ghost = undefined;
    };
    activeSource = source;
    stopPointer = trackBoardPointer(event, {
      start: (p) => {
        active = true;
        selection = select(source);
        why = refusal(source.row);
        region.classList.add('is-group-moving');
        setPreview(selection.size === 1 ? fileTitle(source.row.file) : `${selection.size} pages`);
        placeGhost(p);
      },
      move: (p) => {
        const rect = region.getBoundingClientRect();
        const inset = insets();
        const inside = p.x >= rect.left && p.x < rect.right && p.y >= rect.top && p.y < rect.bottom;
        const from = rect.top + inset.top;
        const to = rect.bottom - inset.bottom;
        const target = inside ? targetAt(p) : undefined;
        const step = inside && from < to ? edgeStep(Math.max(from, Math.min(p.y, to)), from, to) : 0;
        const top = step ? region.scrollTop : 0;
        const next = step ? Math.max(0, Math.min(top + step, region.scrollHeight - region.clientHeight)) : 0;
        if (top !== next) region.scrollTop = next;
        updateTarget(target, target ? why : undefined);
        placeGhost(p);
        return top !== next;
      },
      drop: (p) => {
        const target = targetAt(p);
        const now = current(source);
        finish();
        if (target && now) void move(now, target, now.group === source.group ? selection : select(now));
      },
      cancel: () => {
        if (active) skipClick = true;
        finish();
      },
    });
  };

  // An unrelated note saving rebuilds the groups; the drag continues unless its own row is gone.
  createEffect(on(() => props.result.groups, () => { if (activeSource && !current(activeSource)) stopPointer?.(); }, { defer: true }));
  onCleanup(() => stopPointer?.());
  const Grip = (p: GroupedRow & { tabIndex?: number }) => (
    <button type="button" class="db-icon-btn db-board-grip db-group-grip" tabIndex={p.tabIndex}
      aria-label={`Move ${fileTitle(p.row.file)}`} aria-haspopup="menu"
      title="Drag or choose a group"
      onPointerDown={(event) => start(event, p)}
      onClick={(e) => {
        if (e.detail && skipClick) return;
        props.app.ui.menu(moveItems(p), e);
      }}>
      <Icon name="grip-vertical" size={14} />
    </button>
  );
  const Feedback = () => (
    <>
      <div class="db-board-sr" role="status">{announcement()}</div>
      <Show when={preview()}>
        <Portal>
          <div ref={ghost} class="db-board-ghost db-group-ghost" aria-hidden="true">
            <Icon name="grip-vertical" size={14} />
            <div class="db-group-ghost-copy">
              <div class="db-group-ghost-title">{preview()}</div>
              <Show when={drop()}>
                {(target) => <div class="db-group-ghost-target" classList={{ 'is-refused': !!target().refusal }}>
                  {target().refusal ?? (target().group.key === null ? 'Clear group property' : `Move to ${target().group.label}`)}
                </div>}
              </Show>
            </div>
          </div>
        </Portal>
      </Show>
    </>
  );

  return { bindGroup, rowMenu, Grip, Feedback };
}

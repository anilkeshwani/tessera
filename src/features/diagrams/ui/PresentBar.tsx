import type { DiagramSession } from '../session';
import { DgIcon } from './icons';

/** The presentation bar: page back and forward, the page count and the way out. */
export function PresentBar(props: { session: DiagramSession; onExit: () => void }) {
  const s = props.session;
  const go = (d: number) => {
    const { list, current } = s.pages();
    const next = current + d;
    if (next < 0 || next >= list.length) return;
    void s.engine.call('page', 'select', next).then(() => s.engine.call('zoom', 'fit'));
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'ArrowRight' || e.key === 'PageDown' || e.key === ' ') go(1);
    else if (e.key === 'ArrowLeft' || e.key === 'PageUp') go(-1);
    else if (e.key === 'Escape') props.onExit();
    else return;
    e.preventDefault();
  };
  return (
    <div class="dg-present-bar dg-float" role="toolbar" aria-label="Presentation" onKeyDown={onKey}>
      <button type="button" class="dg-icon-btn" aria-label="Previous page" disabled={s.pages().current === 0} onClick={() => go(-1)}>
        <DgIcon name="chevronRight" size={16} class="dg-flip-x" />
      </button>
      <span class="dg-present-count" aria-live="polite">{s.pages().current + 1} / {s.pages().list.length}</span>
      <button type="button" class="dg-icon-btn" aria-label="Next page" disabled={s.pages().current >= s.pages().list.length - 1} onClick={() => go(1)}>
        <DgIcon name="chevronRight" size={16} />
      </button>
      <span class="dg-top-sep" />
      <button type="button" class="dg-icon-btn" aria-label="End presentation" onClick={() => props.onExit()}>
        <DgIcon name="close" size={16} />
      </button>
    </div>
  );
}

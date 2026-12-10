import { createSignal, For, onCleanup, onMount } from 'solid-js';
import type { DiagramStyle } from '../protocolAreas';
import type { DiagramSession } from '../session';
import { DgIcon } from './icons';

const styles: { key: keyof DiagramStyle; label: string }[] = [
  { key: 'rounded', label: 'Rounded' },
  { key: 'sketch', label: 'Sketch' },
  { key: 'shadow', label: 'Shadow' },
];

export function DiagramStyleGroup(props: { session: DiagramSession }) {
  const { session } = props;
  const [style, setStyle] = createSignal<DiagramStyle>();
  const [busy, setBusy] = createSignal(false);
  let active = true;
  const refresh = async () => {
    const next = await session.engine.call('diagramStyle');
    if (active) setStyle(next);
  };
  const report = (error: Error) => {
    if (active) session.app.ui.notice(error.message, { kind: 'error' });
  };
  onMount(() => {
    const unsubscribe = session.engine.on('changed', () => void refresh().catch(report));
    onCleanup(() => { active = false; unsubscribe(); });
    void refresh().catch(report);
  });

  async function toggle(key: keyof DiagramStyle): Promise<void> {
    if (!style() || busy()) return;
    setBusy(true);
    try {
      await session.engine.call('setDiagramStyle', { [key]: !style()![key] });
      await refresh();
    } catch (error) {
      report(error as Error);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section class="dg-group">
      <h3 class="dg-group-label">Diagram style</h3>
      <div class="dg-row">
        <For each={styles}>
          {(entry) => (
            <button
              type="button"
              class="dg-chip"
              classList={{ 'is-on': style()?.[entry.key] }}
              aria-pressed={style()?.[entry.key] ?? false}
              disabled={!style() || busy()}
              onClick={() => void toggle(entry.key)}
            >
              <DgIcon name={entry.key} size={15} />
              {entry.label}
            </button>
          )}
        </For>
      </div>
    </section>
  );
}

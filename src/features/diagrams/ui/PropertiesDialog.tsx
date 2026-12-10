import { createResource, createSignal, Show } from 'solid-js';
import { SettingRow, Toggle } from '@/ui/primitives';
import type { DiagramSession } from '../session';

const FORMAT = { xml: 'draw.io XML', svg: 'Editable SVG', png: 'Editable PNG' } as const;

/** File properties: what the file is and how its pages are stored. */
export function openProperties(s: DiagramSession): void {
  s.app.ui.modal({
    title: 'Diagram properties',
    class: 'dg-modal',
    content: () => <Properties session={s} />,
  });
}

function Properties(props: { session: DiagramSession }) {
  const s = props.session;
  const [info, { refetch }] = createResource(() => s.engine.call('fileInfo'));
  const [error, setError] = createSignal('');
  const setCompressed = async (on: boolean) => {
    setError('');
    try {
      await s.engine.call('setCompressed', on);
      await refetch();
    } catch (err) {
      setError((err as Error).message);
    }
  };
  return (
    <div class="dg-properties">
      <SettingRow name="File" description={s.path} />
      <SettingRow name="Format" description={FORMAT[s.format]} />
      <Show when={info()}>
        {(i) => (
          <>
            <SettingRow name="Contents" description={`${i().pages} ${i().pages === 1 ? 'page' : 'pages'}, ${i().cells.toLocaleString('en-US')} cells`} />
            <Show when={s.format === 'xml'}>
              <SettingRow
                name="Compressed"
                description="Stores each page as compressed text. Uncompressed pages make readable Git diffs; the file saves in the chosen form from the next edit on."
              >
                <Toggle label="Compressed" value={i().compressed} onChange={(v) => void setCompressed(v)} />
              </SettingRow>
            </Show>
          </>
        )}
      </Show>
      <Show when={error()}>
        <p class="dg-hint" role="alert">{error()}</p>
      </Show>
    </div>
  );
}

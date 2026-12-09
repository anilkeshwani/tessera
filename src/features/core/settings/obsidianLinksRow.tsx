import { createResource, Show } from 'solid-js';
import type { App } from '@/core/app';
import { SettingHeading, SettingRow, Toggle } from '@/ui/primitives/controls';

const NAME = 'Open Obsidian links in Tessera';

/**
 * Whether Tessera follows `obsidian://` links from other apps. The main process keeps the user's choice
 * and asks macOS who the handler is each time, because another app can take the links back.
 */
export default function ObsidianLinksRow(props: { app: App }) {
  const native = window.tesseraNative;
  const [state, { mutate }] = createResource(async () => (native?.platform === 'darwin' && native.obsidianLinks ? native.obsidianLinks() : null));
  const set = async (on: boolean) => {
    try {
      const next = await native!.obsidianLinks!(on);
      mutate(next);
      if (next.on !== on) props.app.ui.notice(on ? 'macOS did not hand the links to Tessera.' : 'macOS still sends the links to Tessera.', { kind: 'error' });
    } catch (err) {
      props.app.ui.notice(`Could not change the setting: ${(err as Error).message}`, { kind: 'error' });
    }
  };
  return (
    <Show when={state()}>
      {(s) => (
        <>
          <SettingHeading>Links from other apps</SettingHeading>
          <SettingRow
            name={NAME}
            description={
              s().available
                ? 'macOS sends obsidian:// links from other apps, such as the Obsidian Web Clipper, to Tessera. Obsidian does not receive them while this is on. Tessera asks before a link writes to a vault.'
                : 'Only the installed app can receive obsidian:// links from other apps.'
            }
          >
            <Toggle value={s().on} disabled={!s().available} onChange={(v) => void set(v)} label={NAME} />
          </SettingRow>
        </>
      )}
    </Show>
  );
}

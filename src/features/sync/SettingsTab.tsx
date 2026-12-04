import { createResource, Show } from 'solid-js';
import type { App } from '@/core/app';
import { Button, SettingHeading, SettingRow, TextInput, Toggle } from '@/ui/primitives/controls';
import type { SyncController, SyncTriggers } from './controller';
import { describeStatus } from './status';

export default function SyncSettingsTab(props: { app: App; ctl: SyncController; openSetup: () => void; openActivity: () => void }) {
  const { app, ctl } = props;
  const cfg = () => ctl.config();
  const t = () => ctl.triggers();
  const [store] = createResource(() => ctl.credentials());
  const setTrigger = (patch: Partial<SyncTriggers>) => {
    const c = cfg();
    if (c) void ctl.saveConfig({ ...c, triggers: { ...t(), ...patch } });
  };
  const num = (v: string, fallback: number) => {
    const n = Math.floor(Number(v));
    return Number.isFinite(n) && n >= 0 ? n : fallback;
  };
  const mobile = app.platform.shell === 'capacitor';

  return (
    <div class="settings-tab">
      <Show
        when={cfg()}
        fallback={
          <>
            <p class="sy-intro">
              Sync this vault between your devices through a private git repository that you own. Notes stay plain Markdown files on every device, and every change is kept in the repository's history.
            </p>
            <Show when={app.platform.shell === 'web'}>
              <p class="sy-msg is-warning">In a browser, sync needs a CORS proxy you run yourself. The desktop and mobile apps connect directly.</p>
            </Show>
            <Button variant="primary" icon="refresh-cw" onClick={props.openSetup}>Set up sync</Button>
          </>
        }
      >
        {(c) => (
          <>
            <SettingHeading>Status</SettingHeading>
            <SettingRow name={describeStatus(ctl.status())} description={ctl.status().state === 'error' ? 'Sync retries on the next trigger. Fix the cause in the connection settings if it repeats.' : undefined}>
              <Button icon="refresh-cw" disabled={ctl.status().state === 'syncing'} onClick={() => void ctl.run('manual')}>Sync now</Button>
            </SettingRow>
            <SettingRow name="Activity" description="Recent syncs on this device and changes from every device.">
              <Button icon="activity" onClick={props.openActivity}>View activity</Button>
            </SettingRow>

            <SettingHeading>Connection</SettingHeading>
            <SettingRow name="Repository" description={`Branch ${c().branch}. This device is "${c().deviceName}".`}>
              <Button icon="pencil" onClick={props.openSetup}>Edit</Button>
            </SettingRow>
            <div class="sy-msg">{c().remoteUrl}</div>
            <Show when={store()}>
              <div class="sy-msg" classList={{ 'is-warning': !store()!.secure }}>Token storage: {store()!.describe}</div>
            </Show>

            <SettingHeading>When to sync</SettingHeading>
            <SettingRow name="When the vault opens">
              <Toggle value={t().onStart} onChange={(v) => setTrigger({ onStart: v })} label="Sync when the vault opens" />
            </SettingRow>
            <SettingRow name="Every so many minutes" description="0 turns the timer off.">
              <TextInput type="number" value={String(t().intervalMinutes)} onChange={(v) => setTrigger({ intervalMinutes: num(v, t().intervalMinutes) })} />
            </SettingRow>
            <SettingRow name="After editing stops, in seconds" description="0 turns this off.">
              <TextInput type="number" value={String(t().idleSeconds)} onChange={(v) => setTrigger({ idleSeconds: num(v, t().idleSeconds) })} />
            </SettingRow>
            <Show when={mobile}>
              <SettingRow name="When the app opens or closes" description="Pulls changes when you return to the app and sends your changes when you leave it, within a few seconds.">
                <Toggle value={t().onResume} onChange={(v) => setTrigger({ onResume: v })} label="Sync when the app opens or closes" />
              </SettingRow>
            </Show>

            <SettingHeading>Disconnect</SettingHeading>
            <SettingRow name="Stop syncing this vault on this device" description="Removes the saved token and connection settings from this device. Notes and the .git folder stay; the repository is not touched.">
              <Button
                variant="danger"
                onClick={async () => {
                  if (await app.ui.confirm({ title: 'Disconnect sync?', message: 'This device stops syncing this vault. Your notes stay as they are.', confirmLabel: 'Disconnect', danger: true })) {
                    await ctl.disconnect();
                    app.ui.notice('Sync is disconnected on this device.');
                  }
                }}
              >
                Disconnect
              </Button>
            </SettingRow>
          </>
        )}
      </Show>
    </div>
  );
}

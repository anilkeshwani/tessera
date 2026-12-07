import type { App } from '@/core/app';
import type { Settings } from '@/core/settings';
import { Select, SettingHeading, Toggle } from '@/ui/primitives/controls';
import { wsOf } from '@/ui/shell/leafMenu';
import AboutSection from './aboutTab';
import { Pref, PrefRow, prefs } from './prefRows';

type AppearanceKey = keyof Settings['appearance'];

const ZOOMS = ['0.8', '0.9', '1', '1.1', '1.2', '1.3', '1.5'];

/** Window layout and scale, then the About block. */
export default function GeneralTab(props: { app: App }) {
  const app = props.app;
  const s = app.settings;
  const a = () => s.store.appearance;
  const p = prefs(app);
  const setEmptyWorkspace = (value: 'home' | 'none') => {
    s.set('appearance', 'emptyWorkspace', value);
    wsOf(app).syncEmptyWorkspace();
  };
  const toggle = (key: AppearanceKey, name: string, desc?: string) => (
    <Pref app={app} group="appearance" key={key} name={name} description={desc}>
      <Toggle value={a()[key] as boolean} onChange={(v) => s.set('appearance', key, v as never)} label={name} />
    </Pref>
  );
  return (
    <div class="settings-tab">
      <SettingHeading>Window</SettingHeading>
      <PrefRow name="Empty workspace" description="What to show when there are no open tabs." dirty={a().emptyWorkspace === 'none'} onReset={() => setEmptyWorkspace('home')}>
        <Select
          value={a().emptyWorkspace === 'none' ? 'none' : 'home'}
          options={[{ value: 'home', label: 'Home' }, { value: 'none', label: 'Nothing' }]}
          onChange={setEmptyWorkspace}
          aria-label="Empty workspace"
        />
      </PrefRow>
      {toggle('showRibbon', 'Show ribbon', 'The column of icons at the far left.')}
      {toggle('showTabTitleBar', 'Show tab title bar', 'The header with navigation and title above each tab.')}
      {toggle('showStatusBar', 'Show status bar', 'Word count, indexing progress and sync state along the bottom.')}
      <PrefRow name="Zoom" description="Scales the whole interface." dirty={p.dataDirty('zoom', 1)} onReset={p.dataReset('zoom', 1)}>
        <Select
          value={String(s.data('zoom', 1))}
          options={ZOOMS.map((z) => ({ value: z, label: `${Math.round(Number(z) * 100)}%` }))}
          onChange={(v) => s.setData('zoom', Number(v))}
          aria-label="Zoom"
        />
      </PrefRow>
      <AboutSection app={app} />
    </div>
  );
}

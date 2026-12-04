import { createMemo, createSignal, For, Show } from 'solid-js';
import type { App } from '@/core/app';
import type { DefaultTemplateRule } from '@/core/settings';
import { Button, IconButton, SettingHeading, SettingRow, TextInput, Toggle } from '@/ui/primitives/controls';
import { matchDefaultTemplate, templateRules } from './defaultRules';
import { pickTemplateFolder, TemplatePicker } from './templatePickers';

export function DefaultTemplateSettings(props: { app: App }) {
  const settings = props.app.settings;
  const config = () => settings.store.templates;
  const rules = createMemo(() => templateRules(config()));
  const [example, setExample] = createSignal('Projects/Example.md');
  const [announcement, setAnnouncement] = createSignal('');
  let section!: HTMLElement;
  let addButton!: HTMLButtonElement;
  const focusRule = (index: number) => queueMicrotask(() => {
    if (!section.isConnected) return;
    const row = section.querySelectorAll('.dt-rule')[index];
    (row?.querySelector<HTMLElement>('.dt-picker') ?? addButton).focus();
  });
  const match = createMemo(() => matchDefaultTemplate(config(), example()));
  const update = (id: string, patch: Partial<DefaultTemplateRule>) => settings.set('templates', 'rules', rules().map((r) => r.id === id ? { ...r, ...patch } : { ...r }));
  const move = (index: number, direction: number) => {
    const next = rules().map((r) => ({ ...r }));
    const [rule] = next.splice(index, 1);
    next.splice(index + direction, 0, rule);
    settings.set('templates', 'rules', next);
    setAnnouncement(`Rule moved to position ${index + direction + 1}.`);
    focusRule(index + direction);
  };
  return <section ref={section} class="dt-settings" aria-label="Default templates">
    <SettingHeading>Default templates</SettingHeading>
    <p class="dt-description">Empty notes use the most specific folder rule. For the same folder, the first enabled rule wins. A database view can choose its own template.</p>
    <SettingRow name="Vault default" description="Used when no folder rule matches.">
      <div class="dt-actions">
        <TemplatePicker app={props.app} label="Choose vault default template" value={config().defaultTemplate ?? ''} empty="None" onChange={(path) => settings.set('templates', 'defaultTemplate', path)} />
        <Show when={config().defaultTemplate}><IconButton icon="x" label="Clear vault default" onClick={() => settings.set('templates', 'defaultTemplate', '')} /></Show>
      </div>
    </SettingRow>
    <ol class="dt-rules" aria-label="Folder rules">
      <For each={rules()}>{(rule, index) => <li class="dt-rule">
        <div class="dt-rule-header">
          <span class="dt-rule-title">Rule {index() + 1}</span>
          <span class="dt-state">{rule.enabled ? 'Enabled' : 'Disabled'}</span>
          <Toggle label={`Enable rule ${index() + 1}`} value={rule.enabled} onChange={(enabled) => update(rule.id, { enabled })} />
          <IconButton icon="arrow-up" label={`Move rule ${index() + 1} up`} disabled={index() === 0} onClick={() => move(index(), -1)} />
          <IconButton icon="arrow-down" label={`Move rule ${index() + 1} down`} disabled={index() === rules().length - 1} onClick={() => move(index(), 1)} />
          <IconButton icon="trash-2" label={`Delete rule ${index() + 1}`} onClick={() => {
            const removed = index();
            settings.set('templates', 'rules', rules().filter((r) => r.id !== rule.id).map((r) => ({ ...r })));
            setAnnouncement(`Rule ${removed + 1} deleted.`);
            focusRule(Math.min(removed, rules().length - 1));
          }} />
        </div>
        <div class="dt-rule-fields">
          <div class="dt-field"><span>Folder and subfolders</span>
            <Button class="dt-picker" icon="folder" aria-label={`Choose folder for rule ${index() + 1}`} aria-haspopup="dialog" onClick={() => pickTemplateFolder(props.app, (folder) => update(rule.id, { folder }))}><span>{rule.folder || 'Vault folder'}</span></Button>
          </div>
          <div class="dt-field"><span>Template</span>
            <TemplatePicker app={props.app} label={`Choose template for rule ${index() + 1}`} value={rule.template} onChange={(template) => update(rule.id, { template })} />
          </div>
        </div>
      </li>}</For>
    </ol>
    <Show when={!rules().length}><p class="dt-description">No folder rules. Add a rule to give notes in a folder the same starting text and properties.</p></Show>
    <Button ref={addButton} icon="plus" onClick={() => {
      settings.set('templates', 'rules', [...rules().map((r) => ({ ...r })), { id: crypto.randomUUID(), folder: '', template: '', enabled: true }]);
      focusRule(rules().length - 1);
    }}>Add folder rule</Button>
    <SettingRow name="Try a new-note path" vertical>
      <TextInput value={example()} live aria-label="Example new-note path" onChange={setExample} />
      <p class="dt-example" role="status">{!example().trim() ? 'Enter a note path to check its template.' : match() ? `${match()!.label} uses ${match()!.template}.` : 'No matching rule or vault default. The note starts empty.'}</p>
    </SettingRow>
    <span class="dt-description" role="status">{announcement()}</span>
  </section>;
}

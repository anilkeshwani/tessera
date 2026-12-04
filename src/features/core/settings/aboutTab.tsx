import type { App } from '@/core/app';
import { SettingHeading, SettingRow } from '@/ui/primitives/controls';
import { TesseraMark } from '@/ui/shell/Mark';

declare const __APP_VERSION__: string | undefined;

/** Version and vault facts, shown at the end of the General tab. */
export default function AboutSection(props: { app: App }) {
  const app = props.app;
  const version = typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : '0.1.0';
  return (
    <section class="about" data-anchor="about">
      <SettingHeading>About</SettingHeading>
      <div class="about-head">
        <TesseraMark size={40} />
        <div>
          <div class="about-name">Tessera</div>
          <div class="settings-muted">Version {version}</div>
        </div>
      </div>
      <p class="about-text">A local-first Markdown notebook. Your notes are plain files in a folder you control, and they open in any Markdown app.</p>
      <SettingRow name="Vault">{app.vault.name}</SettingRow>
      <SettingRow name="Storage">{app.fs.kind}</SettingRow>
      <SettingRow name="Notes">{app.vault.markdownFiles().length.toLocaleString()}</SettingRow>
      <SettingRow name="Shell">{app.platform.shell}</SettingRow>
      <p class="settings-muted about-legal">Tessera is an independent project and is not affiliated with Obsidian.</p>
    </section>
  );
}

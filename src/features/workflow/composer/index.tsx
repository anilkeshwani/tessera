import type { App, Feature } from '@/core/app';
import { linkpathFor } from '@/core/links';
import { basename, isMarkdown, sanitizeFileName, stem } from '@/core/path';
import { Select, SettingRow, Toggle } from '@/ui/primitives/controls';
import { pickNote } from '../shared/pickers';
import { createNoteAt, errorMessage, reportError } from '../shared/vaultUtils';
import { appendBlock, applyExtractTemplate, rebaseRelativeLinks, redirectLinks, replaceLines, sectionAtLine, sectionBody } from './composerLogic';

interface ComposerSettings {
  /** What stays behind where text was extracted. */
  replacement: 'link' | 'embed' | 'none';
  /** Text written to the target note. Variables: {{content}}, {{fromTitle}}, {{newTitle}}, {{date}}. */
  template: string;
  confirmMerge: boolean;
}

const DEFAULTS: ComposerSettings = { replacement: 'link', template: '{{content}}', confirmMerge: true };
const KEY = 'noteComposer';
const settingsOf = (app: App): ComposerSettings => ({ ...DEFAULTS, ...app.settings.data<Partial<ComposerSettings>>(KEY, {}) });

/** Link text to `target` as seen from `source`, in the user's link style. */
function linkTo(app: App, target: string, source: string, kind: 'link' | 'embed'): string {
  const text = app.metadata.generateLink(target, source);
  return kind === 'embed' ? `!${text}` : text;
}

async function currentText(app: App, path: string): Promise<string> {
  const ed = app.workspace.activeEditor();
  return ed && ed.path === path ? ed.getValue() : app.vault.read(path);
}

async function mergeInto(app: App, source: string, target: string): Promise<void> {
  const prefs = settingsOf(app);
  const backlinks = app.metadata.backlinks(source);
  const outside = backlinks.filter((b) => b.source !== source);
  if (prefs.confirmMerge) {
    const ok = await app.ui.confirm({
      title: `Merge "${stem(source)}" into "${stem(target)}"?`,
      message: `The text is appended to "${stem(target)}" and "${stem(source)}" is deleted. ${outside.length} ${outside.length === 1 ? 'note links' : 'notes link'} to it and will point at "${stem(target)}".`,
      confirmLabel: 'Merge',
      danger: true,
    });
    if (!ok) return;
  }
  try {
    const fmt = app.settings.store.files.newLinkFormat;
    const pathFor = (from: string) => (ref: { markdown: boolean }) => {
      const unique = app.metadata.resolve(stem(target), from) === target;
      return linkpathFor(target, from, fmt, unique, ref.markdown);
    };
    let srcText = await currentText(app, source);
    const selfRefs = backlinks.find((b) => b.source === source)?.refs ?? [];
    if (selfRefs.length) srcText = redirectLinks(srcText, selfRefs, pathFor(target)).text;
    const [{ parseYaml, splitFrontmatter, updateFrontmatter }, { mergeProperties }] = await Promise.all([import('@/core/frontmatter'), import('../templates/templateVars')]);
    const split = splitFrontmatter(srcText);
    const incoming = split.yaml === null ? null : parseYaml(split.yaml);

    await app.vault.process(target, (t) => {
      let next = appendBlock(t, rebaseRelativeLinks(split.body, source, target));
      if (incoming && Object.keys(incoming).length) {
        try {
          next = updateFrontmatter(next, (fm) => mergeProperties(fm, incoming));
        } catch (err) {
          app.ui.notice(`Properties were not merged: ${errorMessage(err)}`, { kind: 'error' });
        }
      }
      return next;
    });

    let rewritten = 0;
    for (const b of outside) {
      if (!app.vault.get(b.source)) continue;
      const refs = b.refs;
      const pf = pathFor(b.source);
      // `process` can run the transform again on a remote vault, so the count comes from the last run.
      let count = 0;
      await app.vault.process(b.source, (t) => {
        const r = redirectLinks(t, refs, pf);
        count = r.count;
        return r.text;
      });
      rewritten += count;
    }
    await app.vault.delete(source, app.settings.store.files.trash);
    await app.workspace.openFile(target);
    app.ui.notice(`Merged into "${stem(target)}"${rewritten ? ` and updated ${rewritten} ${rewritten === 1 ? 'link' : 'links'}` : ''}.`);
  } catch (err) {
    reportError(app, 'Could not merge the notes', err);
  }
}

function mergeCommand(app: App): void {
  const source = app.workspace.activeFile();
  if (!source || !isMarkdown(source)) {
    app.ui.notice('Open a note to merge it into another.', { kind: 'error' });
    return;
  }
  pickNote(app, {
    placeholder: `Merge "${stem(source)}" into...`,
    exclude: [source],
    onChoose: (c) => {
      if ('path' in c) void mergeInto(app, source, c.path);
    },
  });
}

/** Appends `content` to the note at `target` or creates it; returns the note's path. */
async function writeExtraction(app: App, target: { path: string } | { create: string }, fromPath: string, content: string): Promise<string> {
  const prefs = settingsOf(app);
  const dateFormat = app.settings.store.templates.dateFormat;
  const make = (newTitle: string) => applyExtractTemplate(prefs.template || '{{content}}', { content, fromTitle: stem(fromPath), newTitle, date: new Date(), dateFormat });
  if ('path' in target) {
    const text = make(stem(target.path));
    await app.vault.process(target.path, (t) => appendBlock(t, text));
    return target.path;
  }
  const path = app.vault.availablePath(app.files.newNoteFolder(fromPath), target.create, 'md');
  await createNoteAt(app, path, make(stem(path)).replace(/\s+$/, '') + '\n');
  return path;
}

function extractSelection(app: App): void {
  const ed = app.workspace.activeEditor();
  const selection = ed?.getSelection() ?? '';
  if (!ed || !selection.trim()) {
    app.ui.notice('Select some text to extract first.', { kind: 'error' });
    return;
  }
  const from = ed.path;
  pickNote(app, {
    placeholder: 'Extract the selection to a note',
    exclude: [from],
    allowCreate: true,
    onChoose: (choice) =>
      void (async () => {
        try {
          const path = await writeExtraction(app, choice, from, selection);
          const kind = settingsOf(app).replacement;
          if (kind === 'none') ed.replaceSelection('');
          else ed.replaceSelection(linkTo(app, path, from, kind));
          app.ui.notice(`Moved the selection to "${stem(path)}".`);
        } catch (err) {
          reportError(app, 'Could not extract the selection', err);
        }
      })(),
  });
}

async function extractHeading(app: App): Promise<void> {
  const ed = app.workspace.activeEditor();
  if (!ed) {
    app.ui.notice('Open a note in an editing mode first.', { kind: 'error' });
    return;
  }
  const text = ed.getValue();
  const section = sectionAtLine(text, ed.getCursor('head').line);
  if (!section) {
    app.ui.notice('Place the cursor under a heading to extract its section.', { kind: 'error' });
    return;
  }
  try {
    const from = ed.path;
    const { removed } = replaceLines(text, section.startLine, section.endLine, '');
    const title = sanitizeFileName(section.heading) || 'Untitled';
    const path = await writeExtraction(app, { create: title }, from, sectionBody(removed));
    const kind = settingsOf(app).replacement;
    const link = kind === 'none' ? '' : linkTo(app, path, from, kind);
    const last = ed.getLine(section.endLine);
    ed.replaceRange(link, { line: section.startLine, ch: 0 }, { line: section.endLine, ch: last.length });
    app.ui.notice(`Moved "${section.heading}" to "${basename(path)}".`);
  } catch (err) {
    reportError(app, 'Could not extract the heading', err);
  }
}

function ComposerSettingsTab(props: { app: App }) {
  const app = props.app;
  const prefs = () => settingsOf(app);
  const set = (patch: Partial<ComposerSettings>) => app.settings.setData(KEY, { ...prefs(), ...patch });
  return (
    <div class="settings-tab">
      <SettingRow name="Text after extraction" description="What replaces text that moves to another note.">
        <Select
          value={prefs().replacement}
          options={[{ value: 'link', label: 'Link to the new note' }, { value: 'embed', label: 'Embed the new note' }, { value: 'none', label: 'Nothing' }]}
          onChange={(v) => set({ replacement: v })}
          aria-label="Text after extraction"
        />
      </SettingRow>
      <SettingRow name="Template for extracted text" description="Variables: {{content}}, {{fromTitle}}, {{newTitle}} and {{date}} (or {{date:FORMAT}})." vertical>
        <textarea class="text-input wf-textarea" rows={4} value={prefs().template} spellcheck={false} onChange={(e) => set({ template: e.currentTarget.value })} aria-label="Template for extracted text" />
      </SettingRow>
      <SettingRow name="Confirm before merging" description="Shows how many notes link to the note that gets merged away.">
        <Toggle value={prefs().confirmMerge} onChange={(v) => set({ confirmMerge: v })} label="Confirm before merging" />
      </SettingRow>
    </div>
  );
}

export const noteComposerFeature: Feature = {
  id: 'note-composer',
  name: 'Note composer',
  description: 'Merges notes and splits a selection or a heading section into other notes.',
  defaultOn: true,
  setup(app) {
    const offs = [
      app.commands.register({ id: 'note-composer:merge', name: 'Note composer: Merge current note into another file', icon: 'files', run: () => mergeCommand(app) }),
      app.commands.register({ id: 'note-composer:extract-selection', name: 'Note composer: Extract current selection', icon: 'scissors', run: () => extractSelection(app) }),
      app.commands.register({ id: 'note-composer:extract-heading', name: 'Note composer: Extract current heading', icon: 'scissors', run: () => extractHeading(app) }),
      app.workspace.registerSettingsTab({ id: 'note-composer', title: 'Note composer', icon: 'files', section: 'features', order: 40, component: () => <ComposerSettingsTab app={app} /> }),
    ];
    return () => offs.forEach((o) => o());
  },
};

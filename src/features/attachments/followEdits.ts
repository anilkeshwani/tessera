import { ChangeSet } from '@codemirror/state';
import type { App } from '@/core/app';
import type { FileApp } from '@/core/fileRename';
import { applyEdits, diffEdits, mapRange, type Edit } from '@/core/replace/plan';
import { openDocs } from '@/editor/doc/openDocs';
import { lineChanges } from '@/editor/doc/registry';

interface Rewrite { after: string; inverse: Edit[] }

export class FollowEdits {
  // One baseline per note keeps memory bounded when many attachments move together.
  private rewrites = new Map<string, Rewrite>();

  constructor(private app: FileApp) {}

  private async process(path: string, transform: (text: string) => string): Promise<string> {
    const model = openDocs(this.app as App)?.get(path);
    if (model && !model.disposed) {
      await model.loaded;
      await model.onModify();
      if (model.loadError || model.disposed || model.path !== path) throw new Error(`Could not edit "${path}".`);
      const before = model.doc.toString();
      const after = transform(before);
      if (after !== before) model.applyLocal(null, ChangeSet.of(lineChanges(before, after), model.doc.length));
      await model.flush();
      if (model.dirty) throw new Error(`Could not finish saving "${path}".`);
      return after;
    }
    return this.app.vault.process(path, transform);
  }

  readonly apply = async (path: string, transform: (text: string) => string): Promise<string> => {
    let rewrite: Rewrite | undefined;
    const prior = this.rewrites.get(path);
    let previous = '';
    try {
      return await this.process(path, (before) => {
        const after = transform(before);
        if (after !== before) {
          previous = before;
          rewrite = { after, inverse: diffEdits(after, this.reverse(path, before)) };
          this.rewrites.set(path, rewrite);
        }
        return after;
      });
    } catch (error) {
      // A failed closed-file write may never have applied the recorded change.
      if (rewrite && !openDocs(this.app as App)?.get(path) && await this.app.vault.read(path) === previous) {
        if (prior) this.rewrites.set(path, prior);
        else this.rewrites.delete(path);
      }
      throw error;
    }
  };

  renamed(from: string, to: string): void {
    const rewrite = this.rewrites.get(from);
    if (!rewrite) return;
    const next = this.rewrites.get(to);
    this.rewrites.set(to, next ? { after: next.after, inverse: diffEdits(next.after, this.reverse(from, this.reverse(to, next.after))) } : rewrite);
    this.rewrites.delete(from);
  }

  get changedFiles(): number {
    return this.rewrites.size;
  }

  private reverse(path: string, text: string): string {
    const rewrite = this.rewrites.get(path);
    if (!rewrite) return text;
    const since = diffEdits(rewrite.after, text);
    const inverse = rewrite.inverse.map((edit) => {
      const from = mapRange(since, edit.from, edit.to);
      const length = edit.to - edit.from;
      if (from === null || text.slice(from, from + length) !== rewrite.after.slice(edit.from, edit.to)) {
        throw new Error(`"${path}" changed in a rewritten reference. Restoration was skipped.`);
      }
      return { from, to: from + length, insert: edit.insert };
    });
    return applyEdits(text, inverse);
  }

  async check(): Promise<void> {
    for (const path of this.rewrites.keys()) {
      const model = openDocs(this.app as App)?.get(path);
      if (model && !model.disposed) {
        await model.loaded;
        await model.onModify();
        if (model.loadError) throw model.loadError;
        this.reverse(path, model.doc.toString());
      } else this.reverse(path, await this.app.vault.read(path));
    }
  }

  async restore(): Promise<void> {
    for (const path of this.rewrites.keys()) {
      await this.process(path, (text) => this.reverse(path, text));
      this.rewrites.delete(path);
    }
  }
}

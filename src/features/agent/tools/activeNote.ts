import { noteInView } from '../placementStore';
import type { VaultTool } from '../types';
import { defineTool, objectSchema } from './shared';

const MAX_SELECTION = 4000;

export function getActiveNoteTool(): VaultTool {
  return defineTool({
    name: 'get_active_note',
    kind: 'read',
    description: 'Says which file the user has open, with the cursor line and selected text. Use it when the user says "this note" or "the selection".',
    inputSchema: objectSchema({}),
    async run(app, _input, ctx) {
      const note = noteInView(app);
      if (!note) return 'No file is open.';
      const { path, editor } = note;
      if (ctx.isExcluded(path)) return 'A note is open that is excluded from the agent on this device.';
      if (!editor || editor.path !== path) return path;
      const out = [path, `Cursor on line ${editor.getCursor().line + 1}`];
      const selected = editor.getSelection();
      if (selected) {
        const shown = selected.slice(0, MAX_SELECTION);
        const from = editor.getCursor('from').line + 1;
        const to = from + shown.replace(/\n$/, '').split('\n').length - 1;
        ctx.recordRead(path, { from, to });
        out.push(`Selection (lines ${from}-${to}):`, shown);
        if (selected.length > MAX_SELECTION) out.push(`... selection cut at ${MAX_SELECTION} characters.`);
      }
      return out.join('\n');
    },
  });
}

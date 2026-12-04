import { StateEffect, StateField } from '@codemirror/state';

export const codeLabelsChanged = StateEffect.define<ReadonlyMap<number, string>>();
export const codeLabels = StateField.define<ReadonlyMap<number, string>>({
  create: () => new Map(),
  update(labels, tr) {
    for (const effect of tr.effects) if (effect.is(codeLabelsChanged)) return effect.value;
    if (!tr.docChanged || !labels.size) return labels;
    return new Map([...labels].map(([from, lang]) => [tr.changes.mapPos(from, 1), lang]));
  },
});

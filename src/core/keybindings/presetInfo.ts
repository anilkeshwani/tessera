export type KeymapPreset = 'tessera' | 'obsidian';

export const PRESETS: { id: KeymapPreset; name: string; description: string }[] = [
  { id: 'tessera', name: 'Tessera (VS Code style)', description: 'VS Code keys with Cmd+K chords for notes commands.' },
  { id: 'obsidian', name: 'Obsidian', description: 'Cmd+P palette, Cmd+O switcher, Cmd+K link and no Cmd+K chords.' },
];

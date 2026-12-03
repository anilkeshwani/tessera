// What boot needs from the keymap that is too large for the entry chunk: bootstrap imports this
// module dynamically and awaits it before the vault loads, so no key arrives before the defaults.
export { DEFAULT_KEYBINDINGS } from './defaults';
export { KeybindingsFile, legacyHotkeysToRules } from './file';
export { presetRules } from './presets';

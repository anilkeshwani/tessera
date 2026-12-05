import { readLastBuiltinTheme } from '@/core/skin/bootCache';
import { loadBundledFont } from '@/ui/fonts';
import { BUILTIN_THEME_META } from '@/ui/themeCatalog';
import { BUILTIN_THEMES } from './builtin';

export const START_THEME_ID = 'tessera-start-theme';

/**
 * Dresses the start screen in the last active built-in theme's colors and fonts. Only the theme's id
 * is remembered, validated against the built-in catalog; its stylesheet is read from the app bundle,
 * never from storage. A vault's own theme is untrusted and gets nothing here. The controller removes
 * the style once the opened vault's theme is in place. Returns a function that cancels a pending load.
 */
export function applyStartScreenTheme(): () => void {
  let cancelled = false;
  const id = readLastBuiltinTheme((candidate) => BUILTIN_THEME_META.some((m) => m.id === candidate));
  const theme = id ? BUILTIN_THEMES.find((t) => t.id === id) : undefined;
  if (!theme) return () => {};
  void (async () => {
    try {
      const [raw, { prepareCss }] = await Promise.all([theme.load(), import('./css')]);
      const prepared = prepareCss(raw);
      if (cancelled || prepared.refused) return;
      let el = document.getElementById(START_THEME_ID) as HTMLStyleElement | null;
      if (!el) {
        el = document.createElement('style');
        el.id = START_THEME_ID;
        document.head.append(el);
      }
      el.textContent = prepared.css;
      for (const family of theme.fonts ?? []) void loadBundledFont(family);
    } catch (err) {
      console.warn('start screen theme could not be applied', err);
    }
  })();
  return () => {
    cancelled = true;
  };
}

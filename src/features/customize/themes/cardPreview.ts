import { loadBundledFont } from '@/ui/fonts';
import { bundledFamiliesIn, cardLook, collectTokens, type CardLook, type CardScheme, type TokenMap } from './cardLook';
import type { ThemeInfo } from './themes';

export type CardLooks = Partial<Record<CardScheme, CardLook>>;

const SCHEMES: CardScheme[] = ['light', 'dark'];

let baseTokens: Promise<Record<CardScheme, TokenMap>> | undefined;

/** Reads the stock tokens from `tokens.css` so the Vanilla card follows the app. */
function stock(): Promise<Record<CardScheme, TokenMap>> {
  baseTokens ??= import('@/styles/tokens.css?raw').then((m) => ({ light: collectTokens(m.default, 'light'), dark: collectTokens(m.default, 'dark') }));
  return baseTokens;
}

const cache = new WeakMap<object, Promise<CardLooks>>();
const VANILLA_CARD = {};

/**
 * Card looks for a theme, one per scheme it defines. `null` is Vanilla. A theme that
 * fails to load shows the stock look. Results are cached per `ThemeInfo`, which the controller
 * replaces on reload, so edited themes refresh.
 */
export function loadCardLooks(theme: Pick<ThemeInfo, 'modes' | 'load'> | null): Promise<CardLooks> {
  const key = theme ?? VANILLA_CARD;
  let hit = cache.get(key);
  if (!hit) {
    hit = (async () => {
      const base = await stock();
      const css = theme ? await theme.load().catch(() => '') : '';
      const out: CardLooks = {};
      for (const scheme of theme?.modes?.length ? theme.modes : SCHEMES) out[scheme] = cardLook(base[scheme], css ? collectTokens(css, scheme) : null);
      const font = (out.light ?? out.dark)?.font;
      if (font) for (const family of bundledFamiliesIn(font)) void loadBundledFont(family);
      return out;
    })();
    cache.set(key, hit);
  }
  return hit;
}

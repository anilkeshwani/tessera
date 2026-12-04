import { describe, expect, it } from 'vitest';
import { fold, foldBase, fuzzyFold, toFolded, toOriginal, unchanged, unfold } from '@/core/search/fold';

/** Folded range of every occurrence of `needle` mapped back to the original text. */
function highlight(original: string, needle: string): string[] {
  const f = foldBase(original);
  const lower = fold(original);
  const q = fold(needle);
  const out: string[] = [];
  for (let i = lower.indexOf(q); i >= 0; i = lower.indexOf(q, i + q.length)) {
    out.push(original.slice(toOriginal(f.patch, i), toOriginal(f.patch, i + q.length, true)));
  }
  return out;
}

const SAMPLES = [
  'Résumé of the café in São Paulo',
  'Die Straße in Köln, STRASSE und Ärger',
  'Ærøskøbing og Åland, smørrebrød',
  'Zażółć gęślą jaźń, Łódź',
  'Tiếng Việt có dấu: Đường phố Hà Nội',
  'Ἀθῆναι, Άρης και ΟΔΟΣ οδός',
  '東京タワーへ行くが한국어도 좋아',
  'Emoji 😀 café 👩🏽‍💻 naïve',
  'Café decomposed and ﬁle ligature… ＡＢＣ',
];

describe('fold', () => {
  it('folds accents and case across scripts', () => {
    expect(fold('Résumé')).toBe('resume');
    expect(fold('São Paulo')).toBe('sao paulo');
    expect(fold('Straße')).toBe('strasse');
    expect(fold('ẞ')).toBe('ss');
    expect(fold('Ærøskøbing Åland')).toBe('aeroskobing aland');
    expect(fold('Zażółć gęślą jaźń Łódź')).toBe('zazolc gesla jazn lodz');
    expect(fold('Tiếng Việt Đường')).toBe('tieng viet duong');
    expect(fold('Ἀθῆναι Άρης')).toBe('αθηναι αρησ');
    expect(fold('ΟΔΟΣ')).toBe(fold('οδός'));
    expect(fold('İstanbul ılık')).toBe('istanbul ilik');
    expect(fold('Café')).toBe('cafe');
    expect(fold('ﬁle… ＡＢＣ ①')).toBe('file... abc 1');
  });

  it('leaves CJK, kana voicing, Hangul and emoji untouched', () => {
    for (const s of ['東京タワー', 'がぎぐげご', '한국어', '😀👩🏽‍💻', 'हिन्दी', 'שָׁלוֹם']) {
      const f = foldBase(s);
      expect(f.text).toBe(s);
      expect(f.patch).toBeNull();
    }
    expect(fold('東京タワー Café')).toBe('東京タワー cafe');
  });

  it('returns ASCII text as the same string with no patch', () => {
    const s = 'Plain ASCII text, nothing to do.';
    const f = foldBase(s);
    expect(f.text).toBe(s);
    expect(f.patch).toBeNull();
  });

  it('rebuilds the original from the folded text and patch', () => {
    for (const s of SAMPLES) {
      const f = foldBase(s);
      expect(unfold(f.text, f.patch)).toBe(s);
      expect(fold(s).length).toBe(f.text.length);
    }
  });

  it('maps every original character boundary through the folded text and back', () => {
    for (const s of SAMPLES) {
      const f = foldBase(s);
      for (let i = 0; i <= s.length; i++) {
        // Skip offsets inside a surrogate pair or before a dropped combining mark, which are not character starts.
        if (i > 0 && i < s.length && s.charCodeAt(i) >= 0xdc00 && s.charCodeAt(i) <= 0xdfff) continue;
        if (/[̀-ͯ]/.test(s[i] ?? '')) continue;
        const fi = toFolded(f.patch, i);
        expect(toOriginal(f.patch, fi)).toBe(i);
      }
    }
  });

  it('slices the original behind any folded range of whole characters', () => {
    for (const s of SAMPLES) {
      const f = foldBase(s);
      const starts: number[] = [];
      for (let i = 0; i <= s.length; i++) {
        if (i > 0 && i < s.length && s.charCodeAt(i) >= 0xdc00 && s.charCodeAt(i) <= 0xdfff) continue;
        if (/[̀-ͯ]/.test(s[i] ?? '')) continue;
        starts.push(i);
      }
      for (let a = 0; a < starts.length; a++) {
        for (let b = a; b < starts.length; b++) {
          const fa = toFolded(f.patch, starts[a]);
          const fb = toFolded(f.patch, starts[b], true);
          let ob = starts[b];
          while (/[̀-ͯ]/.test(s[ob] ?? '')) ob++;
          expect(unfold(f.text, f.patch, fa, fb)).toBe(s.slice(starts[a], ob));
        }
      }
    }
  });

  it('highlights the original characters of folded matches', () => {
    expect(highlight('Mon Résumé et mon resume', 'resume')).toEqual(['Résumé', 'resume']);
    expect(highlight('Die Straße und die Strasse', 'strasse')).toEqual(['Straße', 'Strasse']);
    expect(highlight('Die Straße', 'ss')).toEqual(['ß']);
    expect(highlight('Café au lait', 'cafe')).toEqual(['Café']);
    expect(highlight('Łódź 😀 Łódź', 'lodz')).toEqual(['Łódź', 'Łódź']);
    expect(highlight('Hà Nội và Việt Nam', 'viet nam')).toEqual(['Việt Nam']);
    expect(highlight('ﬁle', 'fi')).toEqual(['ﬁ']);
    expect(highlight('東京 São', 'sao')).toEqual(['São']);
  });

  it('tells whether a folded range is unchanged', () => {
    const f = foldBase('abc Straße é x');
    expect(unchanged(f.patch, 0, 3)).toBe(true);
    expect(unchanged(f.patch, 4, 10)).toBe(false);
    expect(unchanged(f.patch, 12, 13)).toBe(false);
    expect(unchanged(f.patch, 14, 15)).toBe(true);
  });

  it('gives fuzzy matching an offset map only when lengths change', () => {
    expect(fuzzyFold('Résumé').map).toBeUndefined();
    expect(fuzzyFold('Résumé').text).toBe('Resume');
    const f = fuzzyFold('Straße');
    expect(f.text).toBe('Strasse');
    expect(f.map!(6, true)).toBe(5);
    expect(f.map!(7, true)).toBe(6);
  });
});

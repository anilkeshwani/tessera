import { describe, expect, it } from 'vitest';
import { normalizeForSpeech } from '@/features/readAloud/text/normalize';
import { sanitizeForEngine, speechText } from '@/features/readAloud/text/sanitize';

const cases: [string, string][] = [
  ...['-', '*', '+', '•', '▪', '◦', '→', '✓', '☐'].flatMap((mark): [string, string][] => [
    [`${mark} first`, 'first'],
    [`Intro\n  ${mark} next`, 'Intro next'],
  ]),
  ['Intro\r\n  + next', 'Intro next'],
  ['Intro\n-\n+ next', 'Intro next'],
  ['1) first\n2) second', '1) first 2) second'],
  ['## Agenda\n> quoted', 'Agenda quoted'],
  ['Intro\n> + quoted list item', 'Intro quoted list item'],
  ['**bold** _it_ `code` ==mark== ~~gone~~', 'bold it code mark gone'],
  ['[[Wiki link]] and [text](', 'Wiki link and text'],
  ['a | b', 'a b'],
  ['Left 👩🏽‍💻 👍🏻 🇻🇳 🏳️‍🌈 Right', 'Left Right'],
  ['Left 1️⃣ #️⃣ *️⃣ Right', 'Left Right'],
  ['co\u00adop zero\u200bwidth\u200d and\u0000\u0007\u007f\u0085 control', 'coop zerowidth and control'],
  ['a ★ §§ ※ ™ © ° ← ⇒ ∑ √ <> {} \\ ^ b', 'a, b'],
  ['a # @ b #3 @name', 'a b #3 @name'],
  ['2+2=4', '2+2=4'],
  [`"It's 12-34 / 5 & 6% ($7 €8 £9 ¥0) + 2 = 3; yes, @name: #3! Why?"`, `"It's 12-34 / 5 & 6% ($7 €8 £9 ¥0) + 2 = 3; yes, @name: #3! Why?"`],
  ['Nguyễn Thị Hồng Diệp', 'Nguyen Thi Hong Diep'],
  ['Łódź', 'Lodz'],
  ['Ramírez Müller François', 'Ramírez Müller François'],
  ['Keep Ελληνικά Русский 中文 العربية हिन्दी the rest', 'Keep the rest'],
  ['“That’s it…” one—two and three–four', `"That's it..." one, two and three, four`],
  ['• ★ —', ''],
];

describe('sanitizeForEngine', () => {
  it.each(cases)('sanitizes %j', (input, expected) => {
    expect(sanitizeForEngine(input, { latinOnly: true })).toBe(expected);
  });

  it('emits only allowed characters for every case', () => {
    const allowed = /[A-Za-z0-9À-ÖØ-öø-ÿ\s.,;:!?'"()\-/&%$€£¥+=@#]/;
    for (const [input] of cases) {
      for (const character of sanitizeForEngine(input, { latinOnly: true })) {
        expect(character).toMatch(allowed);
      }
    }
  });
});

describe('scripts other than Latin', () => {
  it.each([
    ['Привет, мир. Как дела?', 'Привет, мир. Как дела?'],
    ['Καλημέρα σας!', 'Καλημέρα σας!'],
    ['你好，世界。', '你好，世界。'],
    ['こんにちは。', 'こんにちは。'],
    ['مرحبا بالعالم', 'مرحبا بالعالم'],
    ['שלום עולם', 'שלום עולם'],
    ['नमस्ते दुनिया', 'नमस्ते दुनिया'],
    ['Łódź ★ Москва 👍', 'Łódź Москва'],
  ])('keeps the letters of %j for engines that read every script', (input, expected) => {
    expect(sanitizeForEngine(input)).toBe(expected);
  });

  it('gives a Latin-only engine nothing for a sentence with no Latin letters, not stray digits or marks', () => {
    expect(sanitizeForEngine('Москва, 2024 год.', { latinOnly: true })).toBe('');
    expect(sanitizeForEngine('第3章。', { latinOnly: true })).toBe('');
    expect(sanitizeForEngine('Keep Москва 2024 here.', { latinOnly: true })).toBe('Keep 2024 here.');
  });
});

describe('speechText', () => {
  it('adds a final period to a heading', () => {
    expect(speechText({ kind: 'heading', speech: 'Heteronyms' }, false)).toBe('Heteronyms.');
  });

  it('replaces the final colon in a list item with a period', () => {
    expect(speechText({ kind: 'list-item', speech: 'Bring these:' }, false)).toBe('Bring these.');
  });

  it('ends a title line without end punctuation with a period', () => {
    expect(speechText({ kind: 'paragraph', speech: 'A short paragraph' }, false)).toBe('A short paragraph.');
    expect(speechText({ kind: 'paragraph', speech: 'Already ends?' }, false)).toBe('Already ends?');
  });

  it('expands numbers before removing stray symbols', () => {
    const written = 'The price is $4.2M';
    const spoken = speechText({ kind: 'paragraph', speech: `★ ${written} 🏁` }, true);
    expect(spoken).toBe(`${normalizeForSpeech(written)}.`);
    expect(spoken).not.toMatch(/\d/);
  });
});

describe('speechText in other scripts', () => {
  it('keeps the end mark of a sentence in another script', () => {
    expect(speechText({ kind: 'paragraph', speech: '你好，世界。' }, false)).toBe('你好，世界。');
    expect(speechText({ kind: 'paragraph', speech: 'Как дела?' }, true)).toBe('Как дела?');
  });
});

import { budgetMs } from '../timingBudget';
import { describe, expect, it } from 'vitest';
import { detectCode, DetectionCache, MAX_CODE_LENGTH } from '@/editor/code/detect';
import { negativeCodeSamples, positiveCodeSamples } from './fixtures/code_detection_corpus';

describe('conservative code detection', () => {
  it('has zero false positives and at least 90% recall in every language', () => {
    let correct = 0, total = 0;
    const misses: string[] = [];
    for (const [language, samples] of Object.entries(positiveCodeSamples)) {
      expect(samples.length).toBeGreaterThanOrEqual(8);
      let hits = 0;
      for (const sample of samples) {
        const detected = detectCode(sample)?.language;
        if (detected === language) { hits++; correct++; }
        else misses.push(`${language} -> ${detected ?? 'plain'}: ${sample}`);
        total++;
      }
      expect(hits / samples.length, misses.join('\n')).toBeGreaterThanOrEqual(0.9);
    }
    expect(negativeCodeSamples.length).toBeGreaterThanOrEqual(40);
    for (const sample of negativeCodeSamples) expect(detectCode(sample), sample).toBeNull();
    console.log(`Detection corpus: ${correct}/${total} positives; 0/${negativeCodeSamples.length} false positives; precision 100%; recall ${100 * correct / total}%`);
  });

  it('skips oversized blocks and caches positive and negative content', () => {
    const cache = new DetectionCache();
    const python = 'def greet(name):\n  return name';
    expect(cache.get(python)).toBe(cache.get(python));
    expect(cache.get('some prose')).toBeNull();
    expect(cache.get('some prose')).toBeNull();
    expect(cache.get(python + ' '.repeat(MAX_CODE_LENGTH))).toBeNull();
    for (let i = 0; i < 200; i++) cache.get(`invented prose ${i}`);
    expect(cache.get(python)?.language).toBe('python');
  });

  it('bounds work on blocks with sparse content and repeated incomplete syntax', () => {
    const samples = {
      leading: ' \n'.repeat(6000) + 'ordinary words',
      middle: 'ordinary words\n' + ' \n'.repeat(5000) + 'more words',
      select: 'SELECT value\n'.repeat(900),
      print: 'print('.repeat(2000),
      functions: 'function f('.repeat(1000),
      punctuation: '{'.repeat(12_000),
    };
    for (const [name, code] of Object.entries(samples)) {
      const times: number[] = [];
      for (let i = 0; i < 5; i++) {
        const start = performance.now();
        const result = detectCode(code);
        times.push(performance.now() - start);
        expect(result).toBeNull();
      }
      times.sort((a, b) => a - b);
      expect(times[2], name).toBeLessThan(budgetMs(100));
    }
  });
});

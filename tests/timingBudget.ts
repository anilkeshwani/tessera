/** Timing budget in ms: strict locally, five times looser on CI runners, which are slower and noisier. */
export function budgetMs(ms: number): number {
  return process.env.CI ? ms * 5 : ms;
}

let calibrationLines = 0;

/**
 * `ms` scaled by how slowly this process runs one linear pass over `text`, never below budgetMs(ms).
 * `referenceMs` is that pass on a developer laptop; a quadratic regression still exceeds the result.
 */
export function calibratedBudgetMs(ms: number, text: string, referenceMs: number): number {
  let best = Infinity;
  for (let run = 0; run < 3; run++) {
    const started = performance.now();
    for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) calibrationLines++;
    best = Math.min(best, performance.now() - started);
  }
  return Math.max(budgetMs(ms), ms * best / referenceMs);
}

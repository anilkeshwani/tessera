/** Timing budget in ms: strict locally, five times looser on CI runners, which are slower and noisier. */
export function budgetMs(ms: number): number {
  return process.env.CI ? ms * 5 : ms;
}

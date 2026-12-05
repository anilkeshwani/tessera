import { spawnSync } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const [baseline, changed, output, count = '5', ...selected] = process.argv.slice(2);
if (!baseline || !changed || !output) throw new Error('Usage: node scripts/perf/run_interaction_performance_pairs.mjs BASELINE_DIST CHANGED_DIST OUTPUT_DIR [PAIRS] [SPEC ...]');
const pairs = Number(count);
if (!Number.isInteger(pairs) || pairs < 1) throw new Error('PAIRS must be a positive integer.');
const specs = selected.length ? selected : [
  'tests/e2e/perf_large_vault.spec.ts', 'tests/e2e/tables_perf.spec.ts',
  'tests/e2e/visual_live_typing_perf.spec.ts', 'tests/e2e/large_note_typing_perf.spec.ts',
  'tests/e2e/tables_open_perf.spec.ts',
];
const directory = resolve(output);
mkdirSync(directory, { recursive: true });
const runs = [];
for (let pair = 1; pair <= pairs; pair++) {
  const order = pair % 2 ? [['baseline', baseline], ['changed', changed]] : [['changed', changed], ['baseline', baseline]];
  for (const [label, dist] of order) {
    const name = `${pair}-${label}`;
    if (!existsSync('node_modules/@playwright/test/cli.js')) throw new Error('Local Playwright is unavailable; no benchmark was launched.');
    const path = join(directory, `${name}.log`), fd = openSync(path, 'w');
    const result = spawnSync(process.execPath, [
      'node_modules/@playwright/test/cli.js', 'test',
      ...specs,
      '--project=desktop', '--workers=1', '--trace=off', `--output=${join(directory, name)}`,
    ], { stdio: ['ignore', fd, fd], env: { ...process.env, TESSERA_DIST: resolve(dist), PERF_LABEL: label } });
    closeSync(fd);
    if (result.error) throw result.error;
    const log = readFileSync(path, 'utf8');
    runs.push({ pair, label, status: result.status });
    writeFileSync(join(directory, 'runs.json'), JSON.stringify(runs, null, 2) + '\n');
    console.log(JSON.stringify({ pair, label, status: result.status, measurements: log.split('\n').filter(line => /LARGE_NOTE_TYPING|LIVE_TYPING|TABLE TIMING|TABLE WHEEL|TABLE SPLIT|TABLE OPENING|^  (?:first note|open note|switcher|search |typing |shell first|explorer)/.test(line)) }));
  }
}
if (runs.some(run => run.status !== 0)) process.exitCode = 1;

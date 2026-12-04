import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BUILTIN_SETTINGS } from '@/features/core/palette/settingsIndex';

const DIR = join(process.cwd(), 'src/features/core/settings');
const SOURCE = readdirSync(DIR)
  .filter((f) => /\.tsx?$/.test(f))
  .map((f) => readFileSync(join(DIR, f), 'utf8'))
  .join('\n');

describe('palette settings index', () => {
  it('names only settings that still exist in the settings sources', () => {
    const missing = BUILTIN_SETTINGS.filter((e) => !SOURCE.includes(`'${e.label}'`) && !SOURCE.includes(`"${e.label}"`));
    expect(missing).toEqual([]);
  });

  it('has no duplicate rows', () => {
    const keys = BUILTIN_SETTINGS.map((e) => `${e.tab}/${e.label}`);
    expect(new Set(keys).size).toBe(keys.length);
  });
});

import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir } from './electron_harness';

export const GIT_ENV = {
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.invalid',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.invalid',
};
export const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env: { ...process.env, ...GIT_ENV }, encoding: 'utf8' });

/** Changed-path counts of the commits, oldest first; the strip shows them newest first. */
export const STRIP_COMMIT_SIZES = [1, 2, 3, 4, 6, 8, 9, 12, 5, 2, 1, 10, 3, 7];

/** A throwaway repository without remotes whose commits touch the given number of invented notes. */
export function makeStripRepo(sizes: readonly number[] = STRIP_COMMIT_SIZES): string {
  const vault = join(tempDir('commit-strip'), 'Lantern Shoal vault');
  const folders = ['Fieldwork', 'Habitats', 'Instruments'];
  for (const folder of folders) mkdirSync(join(vault, folder), { recursive: true });
  git(vault, 'init', '-b', 'main');
  let revision = 0;
  for (const [index, size] of sizes.entries()) {
    revision += 1;
    for (let file = 0; file < size; file += 1) {
      const folder = folders[(index + (file < size / 2 ? 0 : 1)) % folders.length];
      writeFileSync(join(vault, folder, `Survey ${file + 1}.md`), `# Survey ${file + 1}\n\nReading ${revision} of the shoal at station ${index + 1}.\n`);
    }
    git(vault, 'add', '-A');
    git(vault, 'commit', '-m', `Record ${size} survey ${size === 1 ? 'note' : 'notes'}`);
  }
  return vault;
}

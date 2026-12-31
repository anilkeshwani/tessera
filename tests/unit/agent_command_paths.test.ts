import { describe, expect, it } from 'vitest';
import { foldCase, namesPath } from '@/features/agent/commandPaths';
import { foldPath, toVaultPath } from '@/features/agent/policy';

/** What is found in a command while `excluded` is, in the vault "/v". */
function check(command: string, excluded = 'Private', cwd = '/v') {
  const entry = foldPath(excluded);
  const isExcluded = (path: string) => {
    const inside = foldPath(toVaultPath(path, '/v') ?? '');
    return inside === entry || inside.startsWith(`${entry}/`);
  };
  return namesPath(command, cwd, { isExcluded, names: [foldCase(entry.split('/').at(-1)!)] });
}

describe('namesPath', () => {
  it.each([
    'cat Private/s.md', 'cat private/s.md', 'cat ./notes/../Private/s.md', 'cat /v/Private/s.md', `cat 'Private/s.md'`, 'cat "Private"/s.md', 'cat Pri\\vate/s.md', `cat Pri''vate/s.md`,
    'ls>Private/out', 'grep x --file=Private/s.md', `python -c 'open("Private/s.md")'`, 'cat {Private/s.md,b}', 'cd notes && cat ../Private/s.md', 'git -C Private log', 'cat $PWD/Private/s.md', 'cat ~/v/Private/s.md', 'tar cf x Private',
    `bash -c 'cd notes && cat ../Private/s.md'`,
    `python3 -c "import os; os.chdir('notes'); print(open('../Private/s.md').read())"`,
    'cd && cat v/Private/s.md | head',
    'env --chdir=notes cat ../Private/s.md',
    'make --directory=notes -f ../Private/Makefile',
    'grep -rfPrivate/pats .',
    'gcc -IPrivate x.c',
    'gcc -I../v/Private x.c',
    // The name alone counts, wherever the path starts.
    'cat ../Private/s.md', 'cat /elsewhere/Private/s.md',
  ])('finds the path in %s', (command) => expect(check(command)).toBe('named'));

  it.each([
    [`bash -c 'cat My\\ Secret/s.md'`, 'My Secret'],
    [`sh -c "bash -c 'cat My\\\\ Secret/s.md'"`, 'My Secret'],
    [`# don't\ncat My\\ Secret/s.md`, 'My Secret'],
    ['grep x --file="Notes (old)/s.md"', 'Notes (old)'],
    ['grep x -f"Notes (old)/s.md"', 'Notes (old)'],
    ['dd if=R\\&D/s.md', 'R&D'],
    ['grep --file=a,b/s.md x', 'a,b'],
    [`dd if="it's/s.md"`, `it's`],
  ])('finds a name with special characters in %s', (command, excluded) => expect(check(command, excluded)).toBe('named'));

  // "HR" is too short to count by itself, so only the folder a path starts from tells.
  it.each([
    'cd Areas && cat HR/s.md', 'cd -- Areas && cat HR/s.md', 'cd -P Areas && cat HR/s.md', 'pushd Areas; cat HR/s.md', 'cd ~/v/Areas && cat HR/s.md', '(cd notes); cd Areas && cat HR/s.md',
    `bash -c 'cd Areas && cat HR/s.md'`, `node -e "process.chdir('Areas'); fs.readFileSync('HR/s.md')"`,
    'env --chdir=Areas cat HR/s.md', 'make -C Areas -f HR/Makefile', 'make -CAreas -f HR/Makefile', 'tar --directory Areas -cf x HR', 'pnpm --cwd=Areas exec cat HR/s.md',
    'cd - && cat v/Areas/HR/s.md',
  ])('follows a change of the folder in %s', (command) => expect(check(command, 'Areas/HR')).toBe('named'));

  it.each(['make', 'cat notes/private.md', 'cat Privateer/s.md', 'echo "not in there"', 'ls -la'])('finds none in %s', (command) => expect(check(command)).toBeNull());

  it('does not take a short name for the path that ends with it', () => expect(check('echo HR', 'Areas/HR')).toBeNull());

  it('reads paths from the folder the command runs in', () => {
    expect(check('cat s.md', 'HR', '/v/HR')).toBe('named');
    expect(check('cat ../HR/s.md', 'HR', '/v/notes')).toBe('named');
  });

  it.each([
    ['a long command', `echo ${'a'.repeat(20_000)}`],
    ['many changes of the folder', Array.from({ length: 30 }, (_, i) => `cd d${i}`).join(';')],
    ['a deep path', `cat ${'a/'.repeat(200)}b`],
    ['many paths in many folders', Array.from({ length: 1900 }, (_, i) => (i < 9 ? `cd d${i};` : `${i}/x`)).join(' ')],
  ])('does not check %s to the end', (_, command) => expect(check(command)).toBe('unchecked'));
});

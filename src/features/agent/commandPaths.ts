/** Finds the paths a shell command names, so that one that names an excluded path is refused. */

const QUOTES = `"'\``;
/** Characters that end a word of a command or stand around a path inside one, as in `--file=a` or `open("a")`. */
const AROUND = /["'`()<>|&;=,:@{}[\]\r\n]+/;
const AROUND_OR_SPACE = /["'`()<>|&;=,:@{}[\]\s]+/;
const BOUNDARY = /["'`()<>|&;=,:@{}[\]\s/]/;
/** A word with one of these can be a script, whose own words a program reads later. */
const SYNTAX = /[\s;|&<>()"'`\\]/;
const GOES_TO = /^(?:cd|pushd|(?:.*\.)?chdir)$/;
const TAKES_FOLDER = /^(?:-C|--(?:git-dir|work-tree|chdir|directory|cwd))$/;
const WITH_FOLDER = /^(?:-C|--(?:git-dir|work-tree|chdir|directory|cwd)=)(.+)$/s;
/** Where a path attached to bundled options, as in `-rfnotes`, can start at the latest. */
const MAX_OPTIONS = 64;
/** A shorter name is too common in commands to refuse each one that contains it. */
const MIN_NAME = 3;
/** No system opens a longer path. */
const MAX_PATH = 4096;

// Past one of these a command counts as unchecked, so that no command can hold up the app.
const MAX_COMMAND = 20_000;
/** Characters read while words are split into their own words. */
const MAX_READ = 200_000;
const MAX_DEPTH = 100;
const MAX_FOLDERS = 20;
const MAX_PATHS = 20_000;

/**
 * A spelling under which text compares equal when a case-insensitive disk treats it as one name.
 * Upper case first maps letters such as "ſ" that have no lower-case form of their own.
 */
export const foldCase = (text: string): string => text.toUpperCase().toLowerCase().normalize('NFC');

/** The words of a command with their quotes and backslashes resolved, as a shell passes them on. */
function shellWords(command: string): string[] {
  const words: string[] = [];
  let word = '';
  let quote = '';
  const end = () => {
    if (word) words.push(word);
    word = '';
  };
  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    if (c === '\\' && quote !== "'" && i + 1 < command.length) {
      const next = command[++i];
      if (next !== '\n') word += next;
    } else if (quote) {
      if (c === quote) quote = '';
      else word += c;
    } else if (QUOTES.includes(c)) quote = c;
    else if (/[\s;|&<>()]/.test(c)) end();
    else word += c;
  }
  end();
  return words;
}

/** The words of a command, then those of each word that can be a script, and so on. Null past the limit. */
function wordLists(command: string): string[][] | null {
  const lists = [shellWords(command)];
  let read = command.length;
  // The list grows while it is read. It ends because every word added is shorter than the one it comes from.
  for (const list of lists) {
    for (const word of list) {
      if (!SYNTAX.test(word)) continue;
      read += word.length;
      if (read > MAX_READ) return null;
      lists.push(shellWords(word).filter((w) => w !== word));
    }
  }
  return lists;
}

/** "a/b/c", "b/c" and "c": where the start of a path is unknown, only its end tells what it can be. */
function ends(path: string): string[] {
  const parts = path.split('/').filter(Boolean);
  return parts.map((_, i) => parts.slice(i).join('/'));
}

const isDeep = (path: string) => path.split('/').filter(Boolean).length > MAX_DEPTH;

/** The folder that a word of a command changes to. */
function folderAfter(words: string[], at: number): string | undefined {
  const attached = WITH_FOLDER.exec(words[at])?.[1];
  if (attached) return attached;
  if (TAKES_FOLDER.test(words[at])) return words[at + 1];
  if (!GOES_TO.test(words[at])) return undefined;
  const next = words.slice(at + 1);
  const first = next.findIndex((w) => w === '--' || !w.startsWith('-'));
  return next[first] === '--' ? next[first + 1] : next[first];
}

/** The folder a command starts in and those it changes to. Null past the limit. */
function foldersOf(lists: string[][], start: string): string[] | null {
  const folders = new Set([start]);
  let last = start;
  for (const list of lists) {
    for (let i = 0; i < list.length; i++) {
      const target = folderAfter(list, i);
      if (!target) continue;
      if (isDeep(target)) return null;
      if (/[~$]/.test(target)) for (const end of ends(target)) folders.add(end);
      else {
        // An earlier change can have ended with its subshell.
        if (!target.startsWith('/')) folders.add(`${start}/${target}`);
        last = target.startsWith('/') ? target : `${last}/${target}`;
        folders.add(last);
      }
      if (folders.size > MAX_FOLDERS) return null;
    }
  }
  return [...folders];
}

/** The texts in a word that can be a path. */
function pathsIn(word: string): string[] {
  const found = [word, ...word.split(AROUND), ...word.split(AROUND_OR_SPACE)];
  if (word.includes('=')) found.push(word.slice(word.indexOf('=') + 1));
  if (word.startsWith('-')) {
    const slash = word.indexOf('/');
    const latest = Math.min(slash < 0 ? word.length - 1 : slash, MAX_OPTIONS);
    for (let i = 2; i <= latest; i++) found.push(word.slice(i));
  }
  return found.map((p) => p.trim()).filter((p) => p && p.length <= MAX_PATH);
}

/** Whether one of the names stands in the text as a whole part of a path. */
function holdsName(text: string, names: readonly string[]): boolean {
  const folded = foldCase(text);
  const ended = (c: string | undefined) => c === undefined || BOUNDARY.test(c);
  return names.some((name) => {
    if (name.length < MIN_NAME) return false;
    for (let at = folded.indexOf(name); at >= 0; at = folded.indexOf(name, at + 1)) if (ended(folded[at - 1]) && ended(folded[at + name.length])) return true;
    return false;
  });
}

export interface ExcludedPaths {
  /** Gets absolute paths and paths below the vault folder, with their ".." unresolved. */
  isExcluded(path: string): boolean;
  /** The last parts of the excluded paths, as `foldCase` spells them. */
  names: readonly string[];
}

/**
 * Whether a command that runs in `folder` names an excluded path, or is `unchecked` because telling takes too long.
 * It errs on the side of `named`: the folder a path starts from is often unknown, so each end of a path is also taken
 * as one below the vault folder, and an excluded name counts wherever it stands. A path that is built while the
 * command runs is not seen.
 */
export function namesPath(command: string, folder: string, { isExcluded, names }: ExcludedPaths): 'named' | 'unchecked' | null {
  if (command.length > MAX_COMMAND) return 'unchecked';
  const lists = wordLists(command);
  if (!lists) return 'unchecked';
  const words = new Set([command, ...lists.flat()]);
  if (holdsName([...words].join('\n'), names)) return 'named';
  const folders = foldersOf(lists, folder);
  if (!folders) return 'unchecked';
  const paths = new Set<string>();
  for (const word of words) {
    for (const path of pathsIn(word)) {
      if (isDeep(path)) return 'unchecked';
      if (path.startsWith('/')) paths.add(path);
      else for (const from of folders) paths.add(`${from}/${path}`);
      for (const end of ends(path)) paths.add(end);
      if (paths.size > MAX_PATHS) return 'unchecked';
    }
  }
  return [...paths].some(isExcluded) ? 'named' : null;
}

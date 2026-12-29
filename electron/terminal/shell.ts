import { withoutAppImage } from '../appImageEnv';
export interface ShellSpec {
  file: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
}

export interface ShellInputs {
  platform: string;
  env: Record<string, string | undefined>;
  /** The account's shell from the user database, for a launch without `SHELL`. */
  userShell?: string | null;
  home: string;
  /** Folder of the open vault, or null when it is not on this computer. */
  vaultRoot: string | null;
  isDirectory: (path: string) => boolean;
  /** BCP 47 tag of the app's language, such as "en-US". */
  locale: string;
  version: string;
}

/** What the terminal runs: the user's login shell, so their dotfiles and full PATH load as in any terminal app. */
export function resolveShell(i: ShellInputs): ShellSpec {
  const env: Record<string, string> = {};
  // Electron's own switches would change how `node` and `electron` behave when run from the shell.
  for (const [k, v] of Object.entries(withoutAppImage(i.env))) if (v !== undefined && !/^(ELECTRON_(RUN_AS_NODE|NO_ASAR|NO_ATTACH_CONSOLE)|TESSERA_)/.test(k)) env[k] = v;
  Object.assign(env, { TERM: 'xterm-256color', COLORTERM: 'truecolor', TERM_PROGRAM: 'Tessera', TERM_PROGRAM_VERSION: i.version });
  const cwd = i.vaultRoot && i.isDirectory(i.vaultRoot) ? i.vaultRoot : i.home;
  if (i.platform === 'win32') return { file: i.env.COMSPEC || 'cmd.exe', args: [], cwd, env };

  const file = [i.env.SHELL, i.userShell].find((s) => s?.startsWith('/')) ?? (i.platform === 'darwin' ? '/bin/zsh' : '/bin/sh');
  env.SHELL = file;
  // An app started from the Finder has no locale, and shells then mangle non-ASCII text.
  if (!env.LANG && !env.LC_ALL && !env.LC_CTYPE) {
    env.LANG = `${/^[a-z]{2}-[A-Z]{2}$/.test(i.locale) ? i.locale.replace('-', '_') : 'en_US'}.UTF-8`;
  }
  return { file, args: ['-l'], cwd, env };
}

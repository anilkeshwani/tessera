import path from 'node:path';

/**
 * The environment for a program the app starts on the user's behalf (a shell, Git). An AppImage's
 * launcher puts its own folders first in the library and program paths; a child that inherited
 * them would load the app's bundled libraries in place of the system's.
 */
export function withoutAppImage(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const dir = env.APPDIR;
  if (!dir) return env;
  const out: NodeJS.ProcessEnv = {};
  const inside = (p: string) => p === dir || p.startsWith(dir + path.sep);
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined || ['APPDIR', 'APPIMAGE', 'ARGV0', 'OWD'].includes(k)) continue;
    const kept = v.split(path.delimiter).filter((p) => !inside(p)).join(path.delimiter);
    if (kept) out[k] = kept;
  }
  return out;
}

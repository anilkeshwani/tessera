/** Name checks that run before a Git call, so a typo gets an inline notice instead of a failed command. */

/** Returns a message for an invalid branch or tag name, or null. Mirrors the common cases of `git check-ref-format`. */
export function validateRefName(name: string): string | null {
  if (!name) return 'Enter a name';
  if (/\s/.test(name)) return 'Names cannot contain spaces';
  if (name.startsWith('-')) return 'Names cannot start with a dash';
  if (name.startsWith('/') || name.endsWith('/')) return 'Names cannot start or end with a slash';
  if (name.includes('//')) return 'Names cannot contain two slashes in a row';
  if (name.includes('..')) return 'Names cannot contain two dots in a row';
  if (name.includes('@{') || name === '@') return 'Names cannot contain "@{" or be "@"';
  // eslint-disable-next-line no-control-regex
  if (/[\x00-\x1f\x7f~^:?*[\\]/.test(name)) return 'Names cannot contain control characters or ~ ^ : ? * [ \\';
  if (name.endsWith('.')) return 'Names cannot end with a dot';
  if (name.split('/').some((part) => part.startsWith('.') || part.endsWith('.lock'))) return 'Name parts cannot start with a dot or end with ".lock"';
  return null;
}

export function validateRemoteName(name: string): string | null {
  const base = validateRefName(name);
  if (base) return base;
  return null;
}

export function validateRemoteUrl(url: string): string | null {
  if (!url) return 'Enter a URL or a path';
  if (/\s/.test(url)) return 'URLs cannot contain spaces';
  if (url.startsWith('-')) return 'URLs cannot start with a dash';
  return null;
}

/** A commit-ish typed by hand: a hash or a ref name. */
export function validateCommitish(text: string): string | null {
  if (!text) return 'Enter a commit hash or a ref';
  if (/\s/.test(text)) return 'Enter a single hash or ref without spaces';
  if (text.startsWith('-')) return 'Refs cannot start with a dash';
  return null;
}

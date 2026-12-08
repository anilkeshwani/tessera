import { validateHost } from './bootstrap';

/**
 * `Host` aliases from the text of an SSH config file, for the host pick list. Patterns (`*`, `?`,
 * negation with `!`) are skipped, `Include` is not followed and nothing but host names is read.
 * Names come back in file order without duplicates, and only names `validateHost` accepts.
 */
export function sshConfigHosts(text: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const m = /^host(?:\s*=\s*|\s+)(.*)$/i.exec(line);
    if (!m) continue;
    for (const token of tokens(m[1])) {
      if (/[*?!]/.test(token) || seen.has(token)) continue;
      try {
        validateHost(token);
      } catch {
        continue;
      }
      seen.add(token);
      out.push(token);
    }
  }
  return out;
}

/** Whitespace-separated words; double quotes group, and a `#` outside quotes starts a comment. */
function tokens(s: string): string[] {
  const out: string[] = [];
  let cur = '';
  let quoted = false;
  let has = false;
  for (const ch of s) {
    if (ch === '"') {
      quoted = !quoted;
      has = true;
    } else if (!quoted && ch === '#') break;
    else if (!quoted && /\s/.test(ch)) {
      if (has) out.push(cur);
      cur = '';
      has = false;
    } else {
      cur += ch;
      has = true;
    }
  }
  if (has) out.push(cur);
  return out.filter(Boolean);
}

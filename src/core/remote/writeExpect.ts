import type { VaultFS, WriteExpect, WriteTextOptions } from '@/core/fs/VaultFS';

/**
 * The `expect` of a write that must replace exactly `text` on the server, or create the file when
 * `text` is null. `text` must be the string a read returned (or a write sent), not an editor buffer:
 * the server reads with Node's UTF-8 decode, which keeps a BOM and CRLF, so this string encodes back
 * to the file's bytes. For a file that is not valid UTF-8 the server also compares the hash of its
 * decoded text, which is this one.
 */
export async function writeExpect(text: string | null): Promise<WriteExpect> {
  if (text === null) return { absent: true };
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  let hex = '';
  for (const b of new Uint8Array(digest)) hex += b.toString(16).padStart(2, '0');
  return { hash: hex };
}

/** Write options that make a remote vault's server check for `text` (see `writeExpect`); undefined for other vaults. */
export async function remoteExpect(fs: VaultFS, text: string | null): Promise<WriteTextOptions | undefined> {
  return fs.kind === 'remote' ? { expect: await writeExpect(text) } : undefined;
}

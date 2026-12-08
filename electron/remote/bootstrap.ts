// The ssh arguments, the sh bootstrap that installs and starts the server, and the client side of
// its lines. Bootstrap lines are `TESSERA-<WORD> ...`, printed after a newline so startup-file text
// cannot join them; the client ignores all else until `TESSERA-EXEC`, after which frames follow.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Readable, Writable } from 'node:stream';

export const MARK = 'TESSERA-';
export const MIN_NODE_MAJOR = 20;
/** Startup-file output tolerated before the bootstrap's lines, in bytes and in lines. */
export const MAX_PREAMBLE_BYTES = 64 * 1024;
export const MAX_PREAMBLE_LINES = 200;
/** Junk lines quoted in the error, each cut to `JUNK_QUOTE_CHARS`. */
const JUNK_QUOTE_LINES = 5;
const JUNK_QUOTE_CHARS = 160;
export const BUNDLE_NAME = 'tessera-server.mjs';

export type BootstrapErrorKind = 'node-missing' | 'node-too-old' | 'state-unwritable' | 'no-sha256' | 'bad-hash' | 'upload-failed' | 'install-failed' | 'exited' | 'preamble-too-long' | 'unexpected';

export class BootstrapError extends Error {
  constructor(
    readonly kind: BootstrapErrorKind,
    readonly detail = '',
  ) {
    super(`bootstrap ${kind}${detail ? `: ${detail}` : ''}`);
    this.name = 'BootstrapError';
  }
}

// ---- validation ------------------------------------------------------------------------------

/** `host`, `user@host`, an SSH config alias or a bracketed IPv6 address; never an option. */
export function validateHost(host: unknown): string {
  if (typeof host !== 'string' || !host || host.length > 255) throw new Error('EINVAL: host must be a non-empty string');
  if (host.startsWith('-')) throw new Error(`EINVAL: host may not start with '-': ${host}`);
  if (!/^[A-Za-z0-9._@:[\]-]+$/.test(host)) throw new Error(`EINVAL: host contains characters outside [A-Za-z0-9._@:[]-]: ${host}`);
  return host;
}

export function validateNodePath(p: unknown): string {
  if (typeof p !== 'string' || !p.startsWith('/') || p.length > 1024) throw new Error('EINVAL: the node path must be absolute');
  if (!/^[A-Za-z0-9._/+-]+$/.test(p)) throw new Error(`EINVAL: the node path contains characters outside [A-Za-z0-9._/+-]: ${p}`);
  return p;
}

export function validateHash(h: unknown): string {
  if (typeof h !== 'string' || !/^[0-9a-f]{64}$/.test(h)) throw new Error('EINVAL: bundle hash must be 64 lowercase hex characters');
  return h;
}

/** POSIX single quoting. The script it wraps has no `!`, so csh and tcsh login shells pass it through too. */
export function shellQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

// ---- the script ------------------------------------------------------------------------------

export interface BootstrapOptions {
  bundleHash: string;
  bundleSize: number;
  /** Tried first; then `$HOME/.local/share/mise/shims/node`, then `node` on PATH. */
  nodePath?: string;
  /** Deletes an installed bundle of this hash first, forcing an upload. */
  reinstall?: boolean;
}

/**
 * The bootstrap as one line of POSIX sh. One line because csh refuses newlines inside quotes, and no
 * `!` anywhere because csh and tcsh expand history even inside single quotes. The only single quotes
 * are around the validated node path, and `shellQuote` handles the outer layer.
 */
export function buildBootstrapScript(o: BootstrapOptions): string {
  const hash = validateHash(o.bundleHash);
  if (!Number.isSafeInteger(o.bundleSize) || o.bundleSize <= 0) throw new Error('EINVAL: bundle size must be a positive integer');
  const hint = o.nodePath === undefined ? '' : `'${validateNodePath(o.nodePath)}' `;
  const say = (msg: string) => `printf "\\n${MARK}%s\\n" "${msg}"`;
  const lines = [
    `S="\${XDG_STATE_HOME:-$HOME/.local/state}/tessera-server"`,
    `H=${hash}`,
    `Z=${o.bundleSize}`,
    `D="$S/$H"`,
    `F="$D/${BUNDLE_NAME}"`,
    `N=""`,
    `OLD=""`,
    `for c in ${hint}"$HOME/.local/share/mise/shims/node" "$(command -v node 2>/dev/null)"; do [ -n "$c" ] && [ -x "$c" ] || continue; v=$("$c" -v </dev/null 2>/dev/null); m=\${v#v}; m=\${m%%.*}; [ -n "$m" ] || continue; [ -z "$(printf %s "$m" | tr -d 0-9)" ] || continue; if [ "$m" -ge ${MIN_NODE_MAJOR} ]; then N=$c; break; fi; [ -n "$OLD" ] || OLD=$v; done`,
    `if [ -z "$N" ]; then if [ -n "$OLD" ]; then ${say('ERR node-too-old $OLD')}; else ${say('ERR node-missing')}; fi; exit 3; fi`,
    ...(o.reinstall ? [`rm -f "$F"`] : []),
    // The install runs in a subshell so its umask 077 and its exits never reach the server's exec.
    `if [ -f "$F" ]; then :; else ( umask 077; mkdir -m 700 -p "$S" && chmod 700 "$S" 2>/dev/null; [ -d "$S" ] || { ${say('ERR state-unwritable')}; exit 4; }; if command -v sha256sum >/dev/null 2>&1; then X="sha256sum"; elif command -v shasum >/dev/null 2>&1; then X="shasum -a 256"; else ${say('ERR no-sha256')}; exit 4; fi; T="$S/.upload.$$"; ${say('NEED $H $Z')}; head -c "$Z" > "$T" || { rm -f "$T"; ${say('ERR upload-failed')}; exit 4; }; G=$($X < "$T" 2>/dev/null); G=\${G%% *}; [ "$G" = "$H" ] || { rm -f "$T"; ${say('ERR bad-hash $G')}; exit 4; }; mkdir -p "$D" && mv -f "$T" "$F" || { rm -f "$T"; ${say('ERR install-failed')}; exit 4; } ) || exit 4; fi`,
    `touch "$D" 2>/dev/null`,
    say('EXEC'),
    `exec "$N" "$F"`,
  ];
  return lines.join('; ');
}

/** The remote command string ssh hands to the login shell. */
export function buildRemoteCommand(o: BootstrapOptions): string {
  return `sh -c ${shellQuote(buildBootstrapScript(o))}`;
}

/** `--` ends ssh's options, so a host can never be read as one. */
export function buildSshArgs(host: string, remoteCommand: string): string[] {
  return ['-T', '-o', 'BatchMode=yes', '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=3', '--', validateHost(host), remoteCommand];
}

// ---- the bundle ------------------------------------------------------------------------------

export interface Bundle {
  data: Buffer;
  hash: string;
}

export async function loadBundle(file: string): Promise<Bundle> {
  const data = await fs.promises.readFile(file);
  return { data, hash: crypto.createHash('sha256').update(data).digest('hex') };
}

/**
 * Where the bundle sits next to the built main process. Packaged builds keep it outside the asar
 * archive (`asarUnpack` in electron-builder.yml), so it is a plain file other processes can read.
 */
export function defaultBundlePath(mainDir: string): string {
  return path.join(mainDir, BUNDLE_NAME).replace(/(^|[\\/])app\.asar([\\/])/, '$1app.asar.unpacked$2');
}

// ---- the client side of the exchange ---------------------------------------------------------

/**
 * Reads the bootstrap's lines from `stdout`, uploads the bundle on `NEED` and resolves on `EXEC`
 * with the bytes that followed it, which belong to the frame stream. The stream is left paused.
 * Other lines (startup-file banners, blank lines, color codes) are skipped up to
 * `MAX_PREAMBLE_LINES` lines or `MAX_PREAMBLE_BYTES` bytes; past that the start fails with
 * `preamble-too-long`, quoting the first of them.
 */
export function readPreamble(stdout: Readable, stdin: Writable, bundle: Bundle): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    let buf: Buffer = Buffer.alloc(0);
    let junkBytes = 0;
    let junkLines = 0;
    const quoted: string[] = [];
    let marked = false;
    let done = false;
    let needed = false;
    const finish = (err: Error | null, rest?: Buffer) => {
      if (done) return;
      done = true;
      stdout.off('data', onData);
      stdout.off('end', onEnd);
      stdout.off('error', onEnd);
      stdout.pause();
      if (err) reject(err);
      else resolve(rest!);
    };
    const quote = (line: string) => {
      if (quoted.length < JUNK_QUOTE_LINES) quoted.push(JSON.stringify(line.length > JUNK_QUOTE_CHARS ? `${line.slice(0, JUNK_QUOTE_CHARS)}...` : line));
    };
    const tooLong = () => finish(new BootstrapError('preamble-too-long', `${junkLines} lines and ${junkBytes} bytes before the start marker, beginning ${quoted.join(', ')}`));
    const onEnd = () => finish(new BootstrapError('exited'));
    const onData = (chunk: Buffer) => {
      buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
      for (;;) {
        const nl = buf.indexOf(10);
        if (nl < 0) break;
        const line = buf.subarray(0, nl).toString('utf8').replace(/\r$/, '');
        buf = buf.subarray(nl + 1);
        if (!line.startsWith(MARK)) {
          // Every bootstrap line follows a newline of its own, so blank lines after the first one are expected.
          if (marked && line === '') continue;
          junkBytes += nl + 1;
          junkLines++;
          quote(line);
          if (junkLines > MAX_PREAMBLE_LINES || junkBytes > MAX_PREAMBLE_BYTES) return tooLong();
          continue;
        }
        marked = true;
        const [word, ...rest] = line.slice(MARK.length).split(' ');
        if (word === 'EXEC') return finish(null, Buffer.from(buf));
        if (word === 'ERR') return finish(new BootstrapError((rest[0] as BootstrapErrorKind) || 'unexpected', rest.slice(1).join(' ')));
        if (word === 'NEED') {
          // The bundle goes out once; a server that asks again would make the client resend it forever.
          if (needed) return finish(new BootstrapError('unexpected', 'asked for the bundle twice'));
          needed = true;
          if (rest[0] !== bundle.hash || Number(rest[1]) !== bundle.data.length) return finish(new BootstrapError('unexpected', `asked for ${rest.join(' ')}`));
          stdin.write(bundle.data);
        }
      }
      // A line without its newline yet.
      if (junkBytes + buf.length > MAX_PREAMBLE_BYTES) {
        quote(buf.subarray(0, JUNK_QUOTE_CHARS + 1).toString('utf8'));
        junkBytes += buf.length;
        tooLong();
      }
    };
    stdout.on('data', onData);
    stdout.on('end', onEnd);
    stdout.on('error', onEnd);
  });
}

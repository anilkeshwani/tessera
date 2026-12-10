import { createMemo, createSignal, For, type JSX, Match, onCleanup, Show, Switch } from 'solid-js';
import type { App } from '@/core/app';
import { basename } from '@/core/path';
import { Button, Toggle } from '@/ui/primitives/controls';
import { Icon } from '@/ui/Icon';
import { EncryptionError, type NamesMode } from './lockFormat';
import { displayName } from './paths';
import type { EncryptionService, FileResult, LockInfo, Progress } from './service';
import { clipboardReadable, copySecret } from './clipboard';
import { strengthOf } from './strength';

export const NO_RECOVERY = 'There is no password reset. Without the password or the recovery key, nobody can open this content, including you.';
const HISTORY_WARNING = 'Earlier unencrypted copies may remain in Git history, sync provider history and backups. Tessera cannot remove them.';

export function lockLabel(lock: LockInfo): string {
  return lock.kind === 'folder' ? basename(lock.root) || 'Vault' : displayName(lock.root);
}

function errorText(err: unknown, recovery = false): string {
  if (err instanceof EncryptionError) {
    if (err.kind === 'wrong-key') return recovery ? 'That recovery key does not open this lock.' : 'Wrong password.';
    if (err.kind === 'unsupported' || err.kind === 'untrusted') return err.message;
    return `The lock files are damaged: ${err.message}`;
  }
  return err instanceof Error ? err.message : String(err);
}

function PasswordInput(props: { value: string; onInput: (v: string) => void; label: string; autofocus?: boolean; autocomplete?: string; id?: string }) {
  const [shown, setShown] = createSignal(false);
  return (
    <div class="enc-pw">
      <input
        id={props.id}
        class="text-input enc-pw-input"
        type={shown() ? 'text' : 'password'}
        value={props.value}
        aria-label={props.label}
        placeholder={props.label}
        autocomplete={props.autocomplete ?? 'off'}
        spellcheck={false}
        onInput={(e) => props.onInput(e.currentTarget.value)}
        ref={(el) => props.autofocus && queueMicrotask(() => el.focus())}
      />
      <button type="button" class="enc-pw-eye" aria-label={shown() ? 'Hide password' : 'Show password'} aria-pressed={shown()} onClick={() => setShown(!shown())}>
        <Icon name={shown() ? 'eye-off' : 'eye'} size={14} />
      </button>
    </div>
  );
}

/** Password field, hint and recovery-key fallback for one lock. */
export function UnlockForm(props: { svc: EncryptionService; lock: LockInfo; onUnlocked?: (warnings: string[]) => void; onCancel?: () => void }) {
  const [password, setPassword] = createSignal('');
  const [recovery, setRecovery] = createSignal('');
  const [useRecovery, setUseRecovery] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal('');
  const submit = async (e: Event) => {
    e.preventDefault();
    if (busy()) return;
    setBusy(true);
    setError('');
    try {
      const warnings = useRecovery() ? await props.svc.unlockWithRecovery(props.lock.id, recovery()) : await props.svc.unlock(props.lock.id, password());
      props.onUnlocked?.(warnings);
    } catch (err) {
      setError(errorText(err, useRecovery()));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form class="enc-unlock" onSubmit={submit}>
      <Show when={props.lock.missing}>
        <p class="enc-note is-warning">The lock files of this folder are missing. Restore <code>.tessera-lock</code> and <code>.tessera-key.age</code> from your sync history or backup. Until then the folder stays locked on this device.</p>
      </Show>
      <Show when={!props.lock.missing && props.svc.unsupported()}>
        <p class="enc-note">{props.svc.unsupported()}</p>
      </Show>
      <Show when={!props.lock.missing && !props.svc.unsupported()}>
        <Show
          when={useRecovery()}
          fallback={<PasswordInput value={password()} onInput={setPassword} label="Password" autofocus autocomplete="current-password" />}
        >
          <textarea class="text-input enc-recovery-input" rows={3} spellcheck={false} aria-label="Recovery key" placeholder="AGE-SECRET-KEY-PQ-1..." value={recovery()} onInput={(e) => setRecovery(e.currentTarget.value)} ref={(el) => queueMicrotask(() => el.focus())} />
        </Show>
        <Show when={error()}>
          <p class="enc-error" role="alert">{error()}</p>
        </Show>
        <Show when={!useRecovery() && props.lock.lockFile.hint}>
          <p class="enc-hint">
            <span class="enc-hint-label">Hint</span> {props.lock.lockFile.hint}
            <span class="enc-faint"> · stored unencrypted</span>
          </p>
        </Show>
        <div class="enc-actions">
          <button type="button" class="enc-link" onClick={() => { setUseRecovery(!useRecovery()); setError(''); }}>
            {useRecovery() ? 'Use the password' : 'Use the recovery key'}
          </button>
          <span class="enc-spacer" />
          <Show when={props.onCancel}>
            <Button onClick={() => props.onCancel?.()}>Cancel</Button>
          </Show>
          <Button type="submit" variant="primary" disabled={busy() || (useRecovery() ? !recovery().trim() : !password())}>
            {busy() ? 'Unlocking…' : 'Unlock'}
          </Button>
        </div>
      </Show>
    </form>
  );
}

/** What an encrypted note shows while its lock is locked. */
export function LockedView(props: { svc: EncryptionService; lock: LockInfo | undefined; path: string; onUnlocked: (w: string[]) => void }) {
  return (
    <div class="enc-locked" data-testid="encrypted-locked-view" data-lock={props.lock?.id}>
      <div class="enc-locked-card">
        <div class="enc-locked-mark" aria-hidden="true">
          <Icon name="lock" size={18} strokeWidth={1.75} />
        </div>
        <h2 class="enc-locked-title">{props.lock && props.svc.hidden(props.lock) ? 'Locked file' : displayName(props.path)}</h2>
        <Show
          when={props.lock}
          fallback={<p class="enc-locked-sub">No lock files were found for this file. Open it outside Tessera with its recovery key; see the encryption guide.</p>}
        >
          {(lock) => (
            <>
              <p class="enc-locked-sub">{lock().kind === 'folder' ? `In the locked folder “${lockLabel(lock())}”` : 'Encrypted with its own password'}</p>
              <UnlockForm svc={props.svc} lock={lock()} onUnlocked={props.onUnlocked} />
            </>
          )}
        </Show>
      </div>
    </div>
  );
}

/** Shown before the first lock and in the settings tab. */
export const EXPERIMENTAL = 'Encryption is experimental. It is tested on local desktop vaults and in the browser. Vaults on a remote host and in the mobile app show locked items and do not unlock or create them.';

function StrengthMeter(props: { password: string }) {
  const s = createMemo(() => strengthOf(props.password));
  const label = () => ({ empty: '', weak: 'Weak', fair: 'Fair', strong: 'Strong' })[s()];
  return (
    <div class="enc-strength" data-strength={s()} aria-live="polite">
      <div class="enc-strength-bar">
        <span />
        <span />
        <span />
      </div>
      <span class="enc-strength-label">{label()}</span>
    </div>
  );
}

/** Groups a recovery key for reading aloud and copying by hand; spaces are ignored on entry. */
export function groupKey(key: string): string {
  const m = /^(AGE-SECRET-KEY-PQ-1|AGE-SECRET-KEY-1)(.*)$/.exec(key);
  if (!m) return key;
  return `${m[1]} ${m[2].replace(/(.{6})(?=.)/g, '$1 ')}`;
}

function downloadText(name: string, text: string): void {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function printKey(title: string, key: string): void {
  const frame = document.createElement('iframe');
  frame.style.cssText = 'position:fixed;width:0;height:0;border:0;opacity:0';
  document.body.append(frame);
  const doc = frame.contentDocument!;
  const h = doc.createElement('h1');
  h.textContent = `Recovery key for ${title}`;
  const p = doc.createElement('pre');
  p.textContent = groupKey(key);
  p.style.cssText = 'font: 14px/1.6 monospace; white-space: pre-wrap; word-break: break-all';
  const n = doc.createElement('p');
  n.textContent = 'Anyone with this key can open the encrypted content. Keep it somewhere safe, away from the computer.';
  doc.body.append(h, p, n);
  frame.contentWindow!.focus();
  frame.contentWindow!.print();
  setTimeout(() => frame.remove(), 1000);
}

export function RecoveryKeyPanel(props: { title: string; recoveryKey: string; onConfirm: () => void; confirmLabel: string; onCancel?: () => void }) {
  const [stored, setStored] = createSignal(false);
  const [copied, setCopied] = createSignal(false);
  return (
    <div class="enc-recovery">
      <p class="dialog-message">This key opens “{props.title}” if you forget the password. Tessera does not keep a copy, and it is shown only now.</p>
      <pre class="enc-key" data-testid="recovery-key">{groupKey(props.recoveryKey)}</pre>
      <div class="enc-key-actions">
        <Button icon="copy" onClick={() => void (navigator.clipboard ? copySecret(props.recoveryKey, navigator.clipboard, 60_000, clipboardReadable).then(() => setCopied(true)) : undefined)}>{copied() ? 'Copied' : 'Copy'}</Button>
        <Button icon="download" onClick={() => downloadText(`Recovery key - ${props.title}.txt`, `${props.recoveryKey}\n`)}>Save as file</Button>
        <Button icon="printer" onClick={() => printKey(props.title, props.recoveryKey)}>Print</Button>
      </div>
      <p class="enc-note">Anyone with this key can open the content without the password. Printers and print queues may keep a copy. After Copy, Tessera empties the clipboard a minute later where the system lets it.</p>
      <label class="enc-check">
        <input type="checkbox" checked={stored()} onChange={(e) => setStored(e.currentTarget.checked)} />
        <span>I stored the recovery key somewhere safe</span>
      </label>
      <div class="dialog-actions">
        <Show when={props.onCancel}>
          <Button onClick={() => props.onCancel?.()}>Cancel</Button>
        </Show>
        <Button variant="primary" disabled={!stored()} onClick={() => props.onConfirm()}>{props.confirmLabel}</Button>
      </div>
    </div>
  );
}

export function ProgressPanel(props: { progress: Progress; verb: string; onCancel?: () => void }) {
  const pct = () => (props.progress.total ? Math.round((props.progress.done / props.progress.total) * 100) : 100);
  return (
    <div class="enc-progress" data-testid="encryption-progress">
      <div class="enc-progress-row">
        <span>{props.verb}</span>
        <span class="enc-faint enc-tabular">{props.progress.done} of {props.progress.total}</span>
      </div>
      <div class="enc-progress-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct()}>
        <span style={{ width: `${pct()}%` }} />
      </div>
      <Show when={props.progress.current}>
        <p class="enc-faint enc-progress-file">{displayName(props.progress.current!)}</p>
      </Show>
      <Show when={props.onCancel}>
        <div class="dialog-actions">
          <Button onClick={() => props.onCancel?.()}>Stop</Button>
        </div>
      </Show>
    </div>
  );
}

export function ResultSummary(props: { results: FileResult[]; verb: string; onClose: () => void }) {
  const failed = () => props.results.filter((r) => r.state === 'failed');
  const skipped = () => props.results.filter((r) => r.state === 'skipped').length;
  const done = () => props.results.length - failed().length - skipped();
  return (
    <div class="enc-summary" data-testid="encryption-summary">
      <p class="dialog-message">
        {done()} {done() === 1 ? 'file' : 'files'} {props.verb}.
        <Show when={skipped()}> {skipped()} not started; run the command again to continue.</Show>
      </p>
      <Show when={failed().length}>
        <p class="enc-note is-warning">These files were left as they were:</p>
        <ul class="enc-failures">
          <For each={failed().slice(0, 50)}>{(r) => <li><span class="enc-mono">{r.path}</span> {r.error}</li>}</For>
        </ul>
      </Show>
      <div class="dialog-actions">
        <Button variant="primary" onClick={() => props.onClose()}>Done</Button>
      </div>
    </div>
  );
}

export interface SetupResult {
  password: string;
  hint: string;
  names: NamesMode;
}

/** Password, confirmation, hint and (for folders) hidden names, with the no-recovery statement. */
export function PasswordStep(props: { kind: 'folder' | 'note'; title: string; hideNamesDefault: boolean; existingPlaintext: boolean; /** No lock exists in this vault yet. */ first?: boolean; submitLabel: string; onSubmit: (r: SetupResult) => void; onCancel: () => void }) {
  const [password, setPassword] = createSignal('');
  const [confirm, setConfirm] = createSignal('');
  const [hint, setHint] = createSignal('');
  const [hide, setHide] = createSignal(props.hideNamesDefault);
  const [weakOk, setWeakOk] = createSignal(false);
  const s = () => strengthOf(password());
  const mismatch = () => confirm() !== '' && confirm() !== password();
  const hintLeaks = () => hint().trim() !== '' && password().length > 0 && hint().toLowerCase().includes(password().toLowerCase());
  const ready = () => password() !== '' && confirm() === password() && !hintLeaks() && (s() === 'strong' || weakOk());
  return (
    <form
      class="enc-setup"
      onSubmit={(e) => {
        e.preventDefault();
        if (ready()) props.onSubmit({ password: password(), hint: hint().trim(), names: props.kind === 'folder' && hide() ? 'hidden' : 'visible' });
      }}
    >
      <label class="enc-field">
        <span class="enc-label">Password</span>
        <PasswordInput value={password()} onInput={setPassword} label="Password" autofocus autocomplete="new-password" />
        <StrengthMeter password={password()} />
      </label>
      <Show when={password() && s() !== 'strong'}>
        <label class="enc-check">
          <input type="checkbox" checked={weakOk()} onChange={(e) => setWeakOk(e.currentTarget.checked)} />
          <span>Use this password anyway. A longer one, such as four unrelated words, is much harder to guess.</span>
        </label>
      </Show>
      <label class="enc-field">
        <span class="enc-label">Repeat password</span>
        <PasswordInput value={confirm()} onInput={setConfirm} label="Repeat password" autocomplete="new-password" />
        <Show when={mismatch()}>
          <span class="enc-error">The passwords differ.</span>
        </Show>
      </label>
      <label class="enc-field">
        <span class="enc-label">
          Hint <span class="enc-faint">optional, stored unencrypted</span>
        </span>
        <input class="text-input" value={hint()} onInput={(e) => setHint(e.currentTarget.value)} placeholder="Something only you would understand" aria-label="Hint" spellcheck={false} />
        <Show when={hintLeaks()}>
          <span class="enc-error">The hint contains the password.</span>
        </Show>
      </label>
      <Show when={props.kind === 'folder'}>
        <div class="enc-toggle-row">
          <div>
            <div class="enc-label">Hide file names</div>
            <div class="enc-faint">Files get random names on disk; the folder shows them only while unlocked.</div>
          </div>
          <Toggle value={hide()} onChange={setHide} label="Hide file names" />
        </div>
      </Show>
      <div class="enc-statement">
        <Icon name="info" size={14} />
        <div>
          <p>{NO_RECOVERY} The next step shows a recovery key to store.</p>
          <Show when={props.existingPlaintext}>
            <p>{HISTORY_WARNING}</p>
          </Show>
        </div>
      </div>
      <Show when={props.first}>
        <p class="enc-faint enc-experimental" data-testid="encryption-experimental">{EXPERIMENTAL} See “Limits” in the encryption guide (docs/ENCRYPTION.md).</p>
      </Show>
      <div class="dialog-actions">
        <Button onClick={() => props.onCancel()}>Cancel</Button>
        <Button type="submit" variant="primary" disabled={!ready()}>{props.submitLabel}</Button>
      </div>
    </form>
  );
}

/** Runs an async job with progress and a stop button inside a modal body. */
export function useJob<T>() {
  const [progress, setProgress] = createSignal<Progress | null>(null);
  const [result, setResult] = createSignal<T | null>(null);
  const controller = new AbortController();
  onCleanup(() => controller.abort());
  return { progress, setProgress, result, setResult, controller };
}

/**
 * Changes the password of a lock. The current password (or the recovery key) is always asked for:
 * the worker checks it before it writes anything. Re-encryption shows the new recovery key, and
 * waits for the user to store it, before the new keys are written or any file is rewritten.
 */
export function ChangePasswordForm(props: { app: App; svc: EncryptionService; lock: LockInfo; onDone: (results: FileResult[] | null) => void; onCancel: () => void; reencryptOnly?: boolean }) {
  const [current, setCurrent] = createSignal('');
  const [next, setNext] = createSignal('');
  const [confirm, setConfirm] = createSignal('');
  const [acceptWeak, setAcceptWeak] = createSignal(false);
  const [mode, setMode] = createSignal<'reencrypt' | 'rewrap'>('reencrypt');
  const [error, setError] = createSignal('');
  const [busy, setBusy] = createSignal(false);
  const [key, setKey] = createSignal<string | null>(null);
  const [progress, setProgress] = createSignal<Progress | null>(null);
  const weak = () => !props.reencryptOnly && strengthOf(next()) === 'weak';
  const ready = () => current() !== '' && (props.reencryptOnly || (next() !== '' && next() === confirm() && (!weak() || acceptWeak())));
  onCleanup(() => {
    if (key() && !progress()) void props.svc.cancelKeyChange(props.lock.id);
  });
  const submit = async (e: Event) => {
    e.preventDefault();
    if (!ready() || busy()) return;
    setBusy(true);
    setError('');
    const pw = props.reencryptOnly ? current() : next();
    try {
      if (!props.svc.isUnlocked(props.lock.id)) await props.svc.unlock(props.lock.id, current());
      if (mode() === 'rewrap' && !props.reencryptOnly) {
        await props.svc.changePassword(props.lock.id, pw, current());
        props.onDone(null);
      } else setKey(await props.svc.beginKeyChange(props.lock.id, pw, current()));
    } catch (err) {
      setError(err instanceof EncryptionError && err.kind === 'wrong-key' ? 'The current password is wrong.' : errorText(err));
    } finally {
      setBusy(false);
    }
  };
  const commit = async () => {
    setProgress({ done: 0, total: 0 });
    try {
      await props.svc.commitKeys(props.lock.id);
      props.onDone(await props.svc.reencryptRetired(props.lock, { onProgress: setProgress }));
    } catch (err) {
      props.onDone([{ path: '', state: 'failed', error: errorText(err) }]);
    }
  };
  return (
    <Switch>
      <Match when={progress()}>
        <ProgressPanel progress={progress()!} verb="Re-encrypting" />
      </Match>
      <Match when={key()}>
        <RecoveryKeyPanel title={lockLabel(props.lock)} recoveryKey={key()!} confirmLabel="Re-encrypt" onConfirm={() => void commit()} onCancel={() => props.onCancel()} />
      </Match>
      <Match when={true}>
        <form class="enc-setup" onSubmit={submit}>
          <Show when={props.reencryptOnly}>
            <p class="dialog-message">Tessera makes new keys and re-encrypts every file, so the old recovery key stops opening anything saved from now on. Copies in sync history and backups still open with the old key.</p>
          </Show>
          <label class="enc-field">
            <span class="enc-label">{props.reencryptOnly ? 'Password' : 'Current password'}</span>
            <PasswordInput value={current()} onInput={setCurrent} label={props.reencryptOnly ? 'Password' : 'Current password'} autofocus autocomplete="current-password" />
            <span class="enc-faint">Or paste the recovery key.</span>
          </label>
          <Show when={!props.reencryptOnly}>
            <label class="enc-field">
              <span class="enc-label">New password</span>
              <PasswordInput value={next()} onInput={setNext} label="New password" autocomplete="new-password" />
              <StrengthMeter password={next()} />
            </label>
            <label class="enc-field">
              <span class="enc-label">Repeat new password</span>
              <PasswordInput value={confirm()} onInput={setConfirm} label="Repeat new password" autocomplete="new-password" />
            </label>
            <Show when={weak() && next() !== ''}>
              <label class="enc-check">
                <input type="checkbox" checked={acceptWeak()} onChange={(e) => setAcceptWeak(e.currentTarget.checked)} />
                <span>Use this password anyway. A longer one, such as four unrelated words, is much harder to guess.</span>
              </label>
            </Show>
            <div class="enc-choice" role="radiogroup" aria-label="How to change the password">
              <label classList={{ 'is-on': mode() === 'reencrypt' }}>
                <input type="radio" name="enc-mode" checked={mode() === 'reencrypt'} onChange={() => setMode('reencrypt')} />
                <span>
                  <strong>Change password and re-encrypt</strong>
                  <span class="enc-faint">New keys and a new recovery key. Old passwords and the old recovery key stop working for everything saved from now on.</span>
                </span>
              </label>
              <label classList={{ 'is-on': mode() === 'rewrap' }}>
                <input type="radio" name="enc-mode" checked={mode() === 'rewrap'} onChange={() => setMode('rewrap')} />
                <span>
                  <strong>Change password only</strong>
                  <span class="enc-faint">Faster. Does not revoke old passwords or old copies in sync history.</span>
                </span>
              </label>
            </div>
          </Show>
          <Show when={error()}>
            <p class="enc-error" role="alert">{error()}</p>
          </Show>
          <div class="dialog-actions">
            <Button onClick={() => props.onCancel()}>Cancel</Button>
            <Button type="submit" variant="primary" disabled={!ready() || busy()}>{props.reencryptOnly ? 'Make new key' : 'Change password'}</Button>
          </div>
        </form>
      </Match>
    </Switch>
  );
}

export function Steps(props: { step: string; children: JSX.Element }) {
  return <div class="enc-steps" data-step={props.step}>{props.children}</div>;
}

export { Match, Switch };

/** Asks for the current password before an action; shows the action's error under the field. */
export function ConfirmPasswordForm(props: { message: string; submitLabel: string; onSubmit: (password: string) => Promise<void>; onCancel: () => void }) {
  const [password, setPassword] = createSignal('');
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal('');
  return (
    <form
      class="enc-setup"
      onSubmit={async (e) => {
        e.preventDefault();
        if (busy() || !password()) return;
        setBusy(true);
        setError('');
        try {
          await props.onSubmit(password());
        } catch (err) {
          setError(errorText(err));
        } finally {
          setBusy(false);
        }
      }}
    >
      <p class="dialog-message">{props.message}</p>
      <PasswordInput value={password()} onInput={setPassword} label="Password" autofocus autocomplete="current-password" />
      <Show when={error()}>
        <p class="enc-error" role="alert">{error()}</p>
      </Show>
      <div class="dialog-actions">
        <Button onClick={() => props.onCancel()}>Cancel</Button>
        <Button type="submit" variant="primary" disabled={busy() || !password()}>{props.submitLabel}</Button>
      </div>
    </form>
  );
}

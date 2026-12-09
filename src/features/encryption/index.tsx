import { createMemo, createResource, createSignal, For, Match, onCleanup, Show, Switch } from 'solid-js';
import type { App, Feature } from '@/core/app';
import { encryptedReader, setEncryptedReader } from '@/core/encryptedReader';
import { AutoEncrypter } from './autoEncrypt';
import { setEncryptedCreator } from '@/core/encryptedCreate';
import { setFileDecorator } from '@/core/fileDecor';
import { purgePlaintext } from '@/core/plaintextPurge';
import { basename, isInside, isMarkdown, joinPath } from '@/core/path';
import { editorContext, openDocs } from '@/editor/doc/openDocs';
import { MarkdownView } from '@/editor/view/MarkdownView';
import type { EditorFeatureContext } from '@/editor/view/context';
import type { Leaf, MenuItem } from '@/ui/api';
import { Icon } from '@/ui/Icon';
import { Button, Select, SettingRow, Toggle } from '@/ui/primitives/controls';
import { createCryptoClient } from './cryptoClient';
import { displayName, encryptedPath, isEncrypted, isEncryptedNote } from './paths';
import { idbRecords, purgeRecoverySnapshots } from './records';
import { EncryptionService, type DeviceRecords, type FileResult, type LockInfo, type OpenNotice, type Progress } from './service';
import { ChangePasswordForm, ConfirmPasswordForm, LockedView, lockLabel, PasswordStep, ProgressPanel, RecoveryKeyPanel, ResultSummary, UnlockForm, type SetupResult } from './ui';
import './encryption.css';

export interface EncryptionPrefs {
  /** Minutes without input before every lock locks again; 0 never. */
  idleMinutes: number;
  hideNames: boolean;
  /** Lock when the computer sleeps or the window stays hidden past the idle time. */
  lockOnSleep: boolean;
}

const DEFAULTS: EncryptionPrefs = { idleMinutes: 15, hideNames: false, lockOnSleep: true };
const prefsOf = (app: App): EncryptionPrefs => ({ ...DEFAULTS, ...app.settings.data<Partial<EncryptionPrefs>>('encryption', {}) });
const setPrefs = (app: App, patch: Partial<EncryptionPrefs>) => app.settings.setData('encryption', { ...prefsOf(app), ...patch });

const services = new WeakMap<App, EncryptionService>();
/** The running service, for tests and the settings tab. */
export const encryptionService = (app: App) => services.get(app);

/** Records in IndexedDB once it opens; memory until then and when it is unavailable. */
function lazyRecords(cacheName: string): DeviceRecords {
  const ready = idbRecords(cacheName).catch((err) => {
    console.warn('encryption device records are unavailable', err);
    return null;
  });
  const mem = new Map<string, unknown>();
  const go = async <T,>(fn: (r: DeviceRecords) => Promise<T>, fallback: () => T): Promise<T> => {
    const r = await ready;
    return r ? fn(r) : fallback();
  };
  return {
    pin: (uid) => go((r) => r.pin(uid), () => mem.get(`pin:${uid}`) as never),
    setPin: (uid, v) => go((r) => r.setPin(uid, v), () => void mem.set(`pin:${uid}`, v)),
    pins: () => go((r) => r.pins(), () => []),
    seq: (id) => go((r) => r.seq(id), () => mem.get(`seq:${id}`) as never),
    setSeq: (id, n) => go((r) => r.setSeq(id, n), () => void mem.set(`seq:${id}`, n)),
  };
}

const failed = (results: FileResult[]) => results.filter((r) => r.state === 'failed').length;

class Controller {
  auto?: AutoEncrypter;

  constructor(
    readonly app: App,
    readonly svc: EncryptionService,
  ) {}

  /** Saves open editors of a lock and finishes pending encryptions, then drops its key. */
  async lock(id: string): Promise<void> {
    await this.flushLock(id);
    await this.auto?.flush(id);
    await this.svc.lock(id);
  }

  async lockAll(): Promise<void> {
    if (!this.svc.anyUnlocked()) return;
    for (const id of [...this.svc.locks.keys()]) if (this.svc.isUnlocked(id)) await this.flushLock(id);
    await this.auto?.flush();
    await this.svc.lockAll();
  }

  private async flushLock(id: string): Promise<void> {
    const docs = openDocs(this.app);
    for (const leaf of this.app.workspace.leaves()) {
      const f = leaf.viewState().file;
      if (f && this.svc.lockOf(f)?.id === id) await docs?.get(f)?.flush().catch((err) => console.warn('saving before lock failed', err));
    }
  }

  /** Asks for the password when the lock is locked. Resolves true once unlocked. */
  ensureUnlocked(lock: LockInfo): Promise<boolean> {
    if (this.svc.isUnlocked(lock.id)) return Promise.resolve(true);
    return new Promise((resolve) => {
      let done = false;
      this.app.ui.modal({
        title: `Unlock “${lockLabel(lock)}”`,
        class: 'modal-dialog enc-modal',
        content: (close) => {
          onCleanup(() => !done && resolve(false));
          return (
            <div class="dialog-body">
              <UnlockForm
                svc={this.svc}
                lock={lock}
                onCancel={close}
                onUnlocked={(w) => {
                  done = true;
                  close();
                  this.warn(w);
                  resolve(true);
                }}
              />
            </div>
          );
        },
      });
    });
  }

  warn(warnings: string[]): void {
    for (const w of warnings) this.app.ui.notice(w, { kind: 'error', timeout: 12_000 });
  }

  /** Password, recovery key, then conversion with progress. One modal, several steps. */
  setup(kind: 'folder' | 'note', target: string): void {
    const { app, svc } = this;
    const title = kind === 'folder' ? basename(target) || 'Vault' : displayName(target);
    app.ui.modal({
      title: kind === 'folder' ? `Lock “${title}”` : `Encrypt “${title}”`,
      class: 'modal-dialog enc-modal',
      content: (close) => {
        const [step, setStep] = createSignal<'password' | 'creating' | 'recovery' | 'converting' | 'done'>('password');
        const [lock, setLock] = createSignal<LockInfo | null>(null);
        const [recoveryKey, setRecoveryKey] = createSignal('');
        const [progress, setProgress] = createSignal<Progress>({ done: 0, total: 0 });
        const [results, setResults] = createSignal<FileResult[]>([]);
        const [error, setError] = createSignal('');
        const abort = new AbortController();
        onCleanup(() => {
          abort.abort();
          // Closed before converting: take the empty lock away again.
          const l = lock();
          if (l && (step() === 'recovery' || step() === 'creating')) void svc.decryptAll(l);
        });
        const create = async (r: SetupResult) => {
          setStep('creating');
          setError('');
          try {
            const root = kind === 'folder' ? target : encryptedPath(target);
            const made = await svc.createLock(kind, root, r.password, { hint: r.hint, names: r.names });
            setLock(made.lock);
            setRecoveryKey(made.recoveryKey);
            setStep('recovery');
          } catch (err) {
            setError((err as Error).message);
            setStep('password');
          }
        };
        const convert = async () => {
          const l = lock()!;
          setStep('converting');
          const opts = { onProgress: setProgress, signal: abort.signal };
          const res = kind === 'folder' ? await svc.encryptAll(l, opts) : [await svc.encryptFile(l, target)];
          setResults(res);
          setStep('done');
          if (kind === 'note' && !failed(res) && res[0]?.to) void app.workspace.openFile(res[0].to);
        };
        const files = kind === 'folder' ? [...app.vault.all()].filter((e) => !e.isFolder && isInside(e.path, target)).length : 1;
        return (
          <div class="dialog-body" data-testid="encryption-setup">
            <Switch>
              <Match when={step() === 'password' || step() === 'creating'}>
                <Show when={error()}>
                  <p class="enc-error" role="alert">{error()}</p>
                </Show>
                <PasswordStep
                  kind={kind}
                  title={title}
                  hideNamesDefault={prefsOf(app).hideNames}
                  existingPlaintext={files > 0}
                  submitLabel={step() === 'creating' ? 'Creating keys…' : 'Continue'}
                  onSubmit={(r) => void create(r)}
                  onCancel={close}
                />
              </Match>
              <Match when={step() === 'recovery'}>
                <RecoveryKeyPanel
                  title={title}
                  recoveryKey={recoveryKey()}
                  confirmLabel={kind === 'folder' ? (files ? `Encrypt ${files} ${files === 1 ? 'file' : 'files'}` : 'Lock folder') : 'Encrypt note'}
                  onConfirm={() => void convert()}
                  onCancel={close}
                />
              </Match>
              <Match when={step() === 'converting'}>
                <ProgressPanel progress={progress()} verb="Encrypting" onCancel={() => abort.abort()} />
              </Match>
              <Match when={step() === 'done'}>
                <ResultSummary results={results()} verb="encrypted" onClose={close} />
              </Match>
            </Switch>
          </div>
        );
      },
    });
  }

  /** Decrypts every file of a lock and removes the lock files. */
  async removeLock(lock: LockInfo): Promise<void> {
    if (!(await this.ensureUnlocked(lock))) return;
    const n = this.svc.filesOf(lock).filter(isEncrypted).length;
    const ok = await this.app.ui.confirm({
      title: lock.kind === 'folder' ? `Remove the lock from “${lockLabel(lock)}”?` : `Remove encryption from “${lockLabel(lock)}”?`,
      message: `${n} ${n === 1 ? 'file is' : 'files are'} written back as plain files, readable by anyone with access to the vault folder, sync or backups.`,
      confirmLabel: 'Remove encryption',
      danger: true,
    });
    if (!ok) return;
    this.runJob(lock.kind === 'folder' ? `Unlocking “${lockLabel(lock)}”` : `Decrypting “${lockLabel(lock)}”`, 'Decrypting', 'decrypted', (opts) => this.svc.decryptAll(lock, opts));
  }

  runJob(title: string, verb: string, pastVerb: string, job: (opts: { onProgress: (p: Progress) => void; signal: AbortSignal }) => Promise<FileResult[]>): void {
    this.app.ui.modal({
      title,
      class: 'modal-dialog enc-modal',
      content: (close) => {
        const [progress, setProgress] = createSignal<Progress>({ done: 0, total: 0 });
        const [results, setResults] = createSignal<FileResult[] | null>(null);
        const abort = new AbortController();
        onCleanup(() => abort.abort());
        void job({ onProgress: setProgress, signal: abort.signal }).then(setResults, (err) => {
          setResults([{ path: '', state: 'failed', error: (err as Error).message }]);
        });
        return (
          <div class="dialog-body">
            <Show when={results()} fallback={<ProgressPanel progress={progress()} verb={verb} onCancel={() => abort.abort()} />}>
              {(r) => <ResultSummary results={r()} verb={pastVerb} onClose={close} />}
            </Show>
          </div>
        );
      },
    });
  }

  async changePassword(lock: LockInfo, title = 'Change password'): Promise<void> {
    this.app.ui.modal({
      title: `${title} for “${lockLabel(lock)}”`,
      class: 'modal-dialog enc-modal',
      content: (close) => {
        const [done, setDone] = createSignal<{ key: string | null; results: FileResult[] } | null>(null);
        const [stored, setStored] = createSignal(false);
        return (
          <div class="dialog-body">
            <Switch>
              <Match when={!done()}>
                <ChangePasswordForm app={this.app} svc={this.svc} lock={lock} onCancel={close} onDone={(key, results) => (key ? setDone({ key, results }) : (this.app.ui.notice('Password changed.'), close()))} />
              </Match>
              <Match when={done() && !stored()}>
                <RecoveryKeyPanel title={lockLabel(lock)} recoveryKey={done()!.key!} confirmLabel="Done" onConfirm={() => setStored(true)} />
              </Match>
              <Match when={stored()}>
                <ResultSummary results={done()!.results} verb="re-encrypted" onClose={close} />
              </Match>
            </Switch>
          </div>
        );
      },
    });
  }

  /** The lock the user means: the active file's, else one picked from a list. */
  pickLock(run: (lock: LockInfo) => void, want: (lock: LockInfo) => boolean = () => true): void {
    const active = this.app.workspace.activeFile();
    const lock = active ? this.svc.lockOf(active) : undefined;
    if (lock && want(lock)) return run(lock);
    const all = [...this.svc.locks.values()].filter(want);
    if (all.length === 1) return run(all[0]);
    if (!all.length) return void this.app.ui.notice(this.svc.locks.size ? 'Everything is already unlocked.' : 'No locked folders or encrypted notes in this vault.');
    this.app.ui.suggest<LockInfo>({
      placeholder: 'Choose a locked folder or note',
      items: (q) => all.filter((l) => lockLabel(l).toLowerCase().includes(q.toLowerCase())),
      render: (l) => (
        <span class="enc-suggest">
          <Icon name="lock" size={14} /> {l.kind === 'folder' ? l.root || 'Vault' : displayName(l.root)}
        </span>
      ),
      onChoose: run,
    });
  }

  /** Re-encrypts under new keys with the same password, which is the only way to replace the recovery key. */
  newRecoveryKey(lock: LockInfo): void {
    this.app.ui.modal({
      title: `New recovery key for “${lockLabel(lock)}”`,
      class: 'modal-dialog enc-modal',
      content: (close) => {
        const [key, setKey] = createSignal<string | null>(null);
        const [progress, setProgress] = createSignal<Progress | null>(null);
        const [results, setResults] = createSignal<FileResult[] | null>(null);
        let converted: FileResult[] = [];
        return (
          <div class="dialog-body">
            <Switch>
              <Match when={results()}>
                <ResultSummary results={results()!} verb="re-encrypted" onClose={close} />
              </Match>
              <Match when={key()}>
                <RecoveryKeyPanel title={lockLabel(lock)} recoveryKey={key()!} confirmLabel="Done" onConfirm={() => setResults(converted)} />
              </Match>
              <Match when={progress()}>
                <ProgressPanel progress={progress()!} verb="Re-encrypting" />
              </Match>
              <Match when={true}>
                <ConfirmPasswordForm
                  message="Tessera makes new keys and re-encrypts every file, so the old recovery key stops opening anything saved from now on. Copies in sync history and backups still open with the old key."
                  submitLabel="Make new key"
                  onCancel={close}
                  onSubmit={async (pw) => {
                    await this.svc.unlock(lock.id, pw);
                    setProgress({ done: 0, total: 0 });
                    try {
                      const r = await this.svc.changePasswordAndReencrypt(lock.id, pw, { onProgress: setProgress });
                      converted = r.results;
                      setKey(r.recoveryKey);
                    } catch (err) {
                      setProgress(null);
                      throw err;
                    }
                  }}
                />
              </Match>
            </Switch>
          </div>
        );
      },
    });
  }

  /** A new note inside an unlocked folder lock, encrypted from the first byte. */
  async newNote(lock: LockInfo): Promise<void> {
    if (!(await this.ensureUnlocked(lock))) return;
    const target = await this.svc.createText(joinPath(lock.root, 'Untitled.md'), '');
    await this.app.workspace.openFile(target);
  }

  pickFolder(): void {
    const taken = (p: string) => !!this.svc.lockOf(`${p}/x`) || [...this.svc.locks.values()].some((l) => l.kind === 'folder' && isInside(l.root, p));
    const folders = this.app.vault.folders().filter((f) => f.path && !taken(f.path));
    this.app.ui.suggest<{ path: string }>({
      placeholder: 'Choose a folder to lock',
      items: (q) => folders.filter((f) => f.path.toLowerCase().includes(q.toLowerCase())).slice(0, 200),
      render: (f) => (
        <span class="enc-suggest">
          <Icon name="folder" size={14} /> {f.path}
        </span>
      ),
      onChoose: (f) => this.setup('folder', f.path),
    });
  }
}

function NoticeBar(props: { notices: OpenNotice[] }) {
  return (
    <For each={props.notices.filter((n) => n.kind !== 'retired')}>
      {(n) => (
        <div class="enc-banner" role="status">
          <Icon name="triangle-alert" size={14} />
          <span>{n.message}</span>
        </div>
      )}
    </For>
  );
}

/** An encrypted file: the Markdown editor while unlocked, the unlock prompt while locked. */
function EncryptedView(props: { leaf: Leaf; ctl: Controller }) {
  const { svc, app } = props.ctl;
  const path = () => props.leaf.viewState().file ?? '';
  const lock = createMemo(() => (svc.version(), svc.lockOf(path())));
  const unlocked = createMemo(() => !!lock() && svc.isUnlocked(lock()!.id));
  const [opened] = createResource(
    () => (unlocked() ? path() : null),
    async (p) => {
      // Saves encrypt on this thread; load the library now so a save during unload need not fetch it.
      void import('./format');
      try {
        const r = await svc.open(p);
        return { ok: true as const, notices: r.notices, markdown: isEncryptedNote(p) || isMarkdown(svc.logicalPath(p)) };
      } catch (err) {
        return { ok: false as const, message: (err as Error).message };
      }
    },
  );
  const fx = () => editorContext<EditorFeatureContext>(app);
  return (
    <div class="enc-view">
      <Show
        when={unlocked()}
        fallback={<LockedView svc={svc} lock={lock()} path={path()} onUnlocked={(w) => props.ctl.warn(w)} />}
      >
        <Show when={opened()}>
          {(o) => (
            <Switch>
              <Match when={!o().ok}>
                <div class="enc-locked">
                  <div class="enc-locked-card">
                    <div class="enc-locked-mark is-warning" aria-hidden="true">
                      <Icon name="triangle-alert" size={18} />
                    </div>
                    <h2 class="enc-locked-title">This file cannot be opened</h2>
                    <p class="enc-locked-sub">{(o() as { message: string }).message}</p>
                    <p class="enc-faint">Tessera shows no part of a file that fails its integrity check. Restore it from sync history or a backup.</p>
                  </div>
                </div>
              </Match>
              <Match when={o().ok && (o() as { markdown: boolean }).markdown && fx()}>
                <NoticeBar notices={(o() as { notices: OpenNotice[] }).notices} />
                <MarkdownView leaf={props.leaf} fx={fx()!} />
              </Match>
              <Match when={o().ok}>
                <div class="enc-locked">
                  <div class="enc-locked-card">
                    <div class="enc-locked-mark" aria-hidden="true">
                      <Icon name="file" size={18} />
                    </div>
                    <h2 class="enc-locked-title">{basename(svc.logicalPath(path()))}</h2>
                    <p class="enc-locked-sub">Encrypted attachment. Remove encryption from its folder to use it outside Tessera.</p>
                  </div>
                </div>
              </Match>
            </Switch>
          )}
        </Show>
      </Show>
    </div>
  );
}

function SettingsTab(props: { ctl: Controller }) {
  const { app, svc } = props.ctl;
  const [prefs, setLocal] = createSignal(prefsOf(app));
  const update = (patch: Partial<EncryptionPrefs>) => {
    setPrefs(app, patch);
    setLocal(prefsOf(app));
  };
  const locks = createMemo(() => (svc.version(), [...svc.locks.values()].sort((a, b) => a.root.localeCompare(b.root))));
  return (
    <div class="enc-settings" data-testid="encryption-settings">
      <SettingRow name="Lock after inactivity" description="Locks every unlocked folder and note when you have not typed or clicked for this long.">
        <Select
          aria-label="Lock after inactivity"
          value={String(prefs().idleMinutes)}
          options={[
            { value: '1', label: '1 minute' },
            { value: '5', label: '5 minutes' },
            { value: '15', label: '15 minutes' },
            { value: '60', label: '1 hour' },
            { value: '0', label: 'Never' },
          ]}
          onChange={(v) => update({ idleMinutes: Number(v) })}
        />
      </SettingRow>
      <SettingRow name="Lock when the computer sleeps" description="Also locks when the window stays hidden for the time above.">
        <Toggle value={prefs().lockOnSleep} onChange={(v) => update({ lockOnSleep: v })} label="Lock when the computer sleeps" />
      </SettingRow>
      <SettingRow name="Hide file names in new locked folders" description="Files get random names on disk, so the folder reveals only how many files it holds and their sizes.">
        <Toggle value={prefs().hideNames} onChange={(v) => update({ hideNames: v })} label="Hide file names in new locked folders" />
      </SettingRow>
      <h3 class="setting-heading">Locked folders and notes</h3>
      <Show when={locks().length} fallback={<p class="enc-faint enc-empty">Nothing is locked yet. Right-click a folder or note and choose Lock folder or Encrypt note.</p>}>
        <ul class="enc-lock-list">
          <For each={locks()}>
            {(l) => {
              const open = () => svc.isUnlocked(l.id);
              return (
                <li class="enc-lock-row">
                  <Icon name={open() ? 'lock-open' : 'lock'} size={14} class={open() ? 'enc-open' : 'enc-closed'} />
                  <span class="enc-lock-name">
                    {l.kind === 'folder' ? l.root || 'Vault' : displayName(l.root)}
                    <span class="enc-faint"> · {l.kind === 'folder' ? `${svc.filesOf(l).length} files` : 'note'}{svc.hidden(l) ? ' · names hidden' : ''}{l.missing ? ' · lock files missing' : ''}</span>
                  </span>
                  <Button variant="ghost" onClick={() => void props.ctl.changePassword(l)}>Change password</Button>
                  <Show when={open()} fallback={<Button onClick={() => void props.ctl.ensureUnlocked(l)}>Unlock</Button>}>
                    <Button onClick={() => void props.ctl.lock(l.id)}>Lock</Button>
                  </Show>
                </li>
              );
            }}
          </For>
        </ul>
      </Show>
      <p class="enc-faint enc-footnote">Encrypted files use the open age format. The encryption guide explains how to open them without Tessera.</p>
    </div>
  );
}

function fileMenu(ctl: Controller, paths: string[]): MenuItem[] {
  const { app, svc } = ctl;
  if (paths.length !== 1) return [];
  const p = paths[0];
  const entry = app.vault.get(p);
  if (!entry) return [];
  const items: MenuItem[] = [];
  if (entry.isFolder) {
    const own = svc.folderLock(p);
    if (own) {
      if (svc.isUnlocked(own.id)) items.push({ label: 'New encrypted note', icon: 'file-plus', onClick: () => void ctl.newNote(own) }, { label: 'Lock folder', icon: 'lock', onClick: () => void ctl.lock(own.id) });
      else items.push({ label: 'Unlock folder…', icon: 'lock-open', onClick: () => void ctl.ensureUnlocked(own) });
      const plain = svc.unencrypted(own).length;
      if (plain) items.push({ label: `Encrypt ${plain} unencrypted ${plain === 1 ? 'file' : 'files'}`, icon: 'lock', onClick: () => void ctl.ensureUnlocked(own).then((ok) => ok && ctl.runJob(`Encrypting in “${lockLabel(own)}”`, 'Encrypting', 'encrypted', (o) => svc.encryptAll(own, o))) });
      items.push({ label: 'Change password…', icon: 'lock', onClick: () => void ctl.changePassword(own) });
      items.push({ label: 'Remove lock…', icon: 'lock-open', onClick: () => void ctl.removeLock(own) });
    } else if (p && !svc.lockOf(`${p}/x`) && ![...svc.locks.values()].some((l) => l.kind === 'folder' && isInside(l.root, p))) {
      items.push({ label: 'Lock folder…', icon: 'lock', onClick: () => ctl.setup('folder', p) });
    }
  } else if (isEncrypted(p)) {
    const lock = svc.lockOf(p);
    if (lock?.kind === 'note') {
      if (svc.isUnlocked(lock.id)) items.push({ label: 'Lock note', icon: 'lock', onClick: () => void ctl.lock(lock.id) });
      items.push({ label: 'Change password…', icon: 'lock', onClick: () => void ctl.changePassword(lock) });
      items.push({ label: 'Remove encryption…', icon: 'lock-open', onClick: () => void ctl.removeLock(lock) });
    }
  } else if (/\.md$/i.test(p) && !svc.lockOf(p)) {
    items.push({ label: 'Encrypt note…', icon: 'lock', onClick: () => ctl.setup('note', p) });
  }
  return items.length ? [{ type: 'separator' }, ...items] : [];
}

/** Locks after `idleMinutes` without input, and after a sleep or a long-hidden window. */
function installIdleLock(ctl: Controller): () => void {
  let last = Date.now();
  let tick = Date.now();
  let hiddenAt = 0;
  const touch = () => (last = Date.now());
  const opts = { capture: true, passive: true } as const;
  const events = ['keydown', 'pointerdown', 'wheel'] as const;
  for (const e of events) window.addEventListener(e, touch, opts);
  const timer = setInterval(() => {
    const now = Date.now();
    const p = prefsOf(ctl.app);
    // A gap far longer than the interval means the computer slept.
    const slept = p.lockOnSleep && now - tick > 60_000;
    tick = now;
    const idle = p.idleMinutes > 0 && now - last > p.idleMinutes * 60_000;
    if ((idle || slept) && ctl.svc.anyUnlocked()) void ctl.lockAll();
  }, 10_000);
  const onVisibility = () => {
    const p = prefsOf(ctl.app);
    if (document.hidden) hiddenAt = Date.now();
    else if (p.lockOnSleep && p.idleMinutes > 0 && hiddenAt && Date.now() - hiddenAt > p.idleMinutes * 60_000) void ctl.lockAll();
  };
  document.addEventListener('visibilitychange', onVisibility);
  return () => {
    clearInterval(timer);
    for (const e of events) window.removeEventListener(e, touch, opts);
    document.removeEventListener('visibilitychange', onVisibility);
  };
}

export const encryptionFeature: Feature = {
  id: 'encryption',
  name: 'Encryption',
  description: 'Encrypt notes and lock folders with a password.',
  core: true,
  setup(app) {
    const crypto = createCryptoClient();
    const svc: EncryptionService = new EncryptionService(
      app.fs,
      app.vault,
      crypto,
      {
        flush: async (path) => {
          await openDocs(app)?.get(path)?.flush();
        },
        moved: async (from, to, direction) => {
          for (const leaf of app.workspace.leavesForFile(from)) leaf.setViewState({ ...leaf.viewState(), type: direction === 'encrypt' ? 'encrypted-note' : 'markdown', file: to }, { replace: true });
          if (direction !== 'encrypt') return;
          const purge = async () => {
            await purgePlaintext(from);
            // Snapshots from sessions before the recovery feature loaded are only in IndexedDB.
            await purgeRecoverySnapshots(app.vault.cacheName, from).catch((err) => console.warn('purging recovery snapshots failed', err));
          };
          await purge();
          // A snapshot already in flight can land after the purge.
          setTimeout(() => void purge(), 2_000);
        },
      },
      lazyRecords(app.vault.cacheName),
      // The age library loads into this thread on the first save, never at startup.
      async (header, data, to) => (await import('./format')).encryptToRecipients(to, header, data),
    );
    services.set(app, svc);
    // Tests and benchmarks drive the service directly. Renderer code can reach it anyway (see the threat model).
    (window as { __tesseraEncryption?: EncryptionService }).__tesseraEncryption = svc;
    const ctl = new Controller(app, svc);
    const offs: (() => void)[] = [];

    let rescan: ReturnType<typeof setTimeout> | undefined;
    const discover = () => {
      clearTimeout(rescan);
      rescan = setTimeout(() => void svc.discover().catch((err) => console.warn('finding locks failed', err)), 150);
    };
    void svc.discover().catch((err) => console.warn('finding locks failed', err));

    // New notes in an unlocked folder lock are created encrypted. Other files made or moved there in
    // Tessera (a paste, a move) are encrypted shortly after, once whoever made them has opened them.
    // Files that arrive from outside (sync, another app) are only flagged: never encrypted silently.
    setEncryptedCreator((path, text) => {
      const lock = svc.lockOf(path);
      return lock?.kind === 'folder' && svc.isUnlocked(lock.id) ? svc.createText(path, text) : null;
    });
    const auto = (ctl.auto = new AutoEncrypter({
      lockOf: (p) => svc.lockOf(p),
      isUnlocked: (id) => svc.isUnlocked(id),
      isEncrypted,
      exists: (p) => app.vault.exists(p),
      encryptFile: (l, p) => svc.encryptFile(l, p),
      warn: (p, why) => {
        svc.changed();
        app.ui.notice(`“${basename(p)}” is not encrypted (${why}). It is marked in the file list; encrypt it from the folder's menu.`, { kind: 'error', timeout: 0 });
      },
    }));

    offs.push(
      app.vault.on('create', (e, external) => {
        if (isEncrypted(e.path) && !svc.lockOf(e.path)) discover();
        else if (!e.isFolder && !external) auto.created(e.path);
        else if (external) svc.changed();
      }),
      app.vault.on('rename', (e, old) => {
        if ([...svc.locks.values()].some((l) => isInside(l.root, old))) void svc.renameRoot(old, e.path);
        else if (!e.isFolder && !isEncrypted(e.path)) auto.renamed(old, e.path);
      }),
      app.vault.on('delete', (e) => {
        auto.removed(e.path);
        if ([...svc.locks.values()].some((l) => isInside(l.root, e.path))) discover();
      }),
    );

    const docs = openDocs(app);
    if (docs)
      offs.push(
        docs.registerCodec({
          matches: isEncrypted,
          read: (p) => svc.readText(p),
          write: (p, t) => svc.writeText(p, t),
          writeCopy: (p, t) => svc.createText(svc.logicalPath(p).replace(/(\.[^./]+)?$/, ' (conflict)$1'), t),
        }),
      );

    const LOCKED = { badge: 'lock', tone: 'is-locked' };
    const OPEN = { badge: 'lock-open', tone: 'is-unlocked' };
    const WARN = { badge: 'triangle-alert', tone: 'is-warning' };
    setFileDecorator((path, isFolder) => {
      if (!isFolder && !isEncrypted(path)) {
        // A plain file inside a folder lock is flagged where it sits.
        svc.version();
        return svc.lockOf(path)?.kind === 'folder' ? { ...WARN, tip: 'Not encrypted' } : undefined;
      }
      svc.version();
      if (isFolder) {
        const l = svc.folderLock(path);
        if (!l) return undefined;
        const open = svc.isUnlocked(l.id);
        const plain = svc.unencrypted(l).length;
        if (l.missing) return { ...WARN, tip: 'Lock files missing' };
        if (plain) return { ...WARN, tip: `${plain} unencrypted ${plain === 1 ? 'file' : 'files'}` };
        return open ? { ...OPEN, tip: 'Unlocked' } : { ...LOCKED, tip: 'Locked' };
      }
      const l = svc.lockOf(path);
      const open = !!l && svc.isUnlocked(l.id);
      const name = l && svc.hidden(l) ? (open && svc.headers.has(path) ? displayName(basename(svc.logicalPath(path))) : 'Locked file') : displayName(path);
      const icon = isEncryptedNote(path) || (open && isMarkdown(svc.logicalPath(path))) ? 'file-text' : 'file';
      if (svc.damaged.has(path)) return { name, icon, ...WARN, tip: 'Damaged' };
      // Inside a folder lock the folder carries the state; a note lock shows its own.
      if (l?.kind === 'folder') return { name, icon, tip: open ? 'Unlocked' : 'Encrypted' };
      return { name, icon, ...(open ? OPEN : LOCKED), tip: open ? 'Unlocked' : 'Encrypted' };
    });
    setEncryptedReader(app, async (path) => {
      const l = svc.lockOf(path);
      if (!l || !svc.isUnlocked(l.id)) throw new Error('locked');
      return svc.readText(path);
    });

    offs.push(
      app.workspace.registerView({
        type: 'encrypted-note',
        extensions: ['age'],
        icon: 'lock',
        title: (s) => {
          const f = s.file ?? '';
          const l = svc.lockOf(f);
          if (l && svc.hidden(l)) return svc.isUnlocked(l.id) && svc.headers.has(f) ? displayName(basename(svc.logicalPath(f))) : 'Locked file';
          return basename(f).replace(/(\.(md|markdown))?\.age$/i, '') || 'Locked note';
        },
        component: (props) => <EncryptedView leaf={props.leaf} ctl={ctl} />,
      }),
      app.commands.register({
        id: 'encryption:encrypt-note',
        name: 'Encryption: Encrypt this note',
        icon: 'lock',
        check(checking) {
          const f = app.workspace.activeFile();
          if (!f || !/\.md$/i.test(f) || svc.lockOf(f)) return false;
          if (!checking) ctl.setup('note', f);
          return true;
        },
      }),
      app.commands.register({
        id: 'encryption:remove',
        name: 'Encryption: Remove encryption from this note',
        icon: 'lock',
        check(checking) {
          const f = app.workspace.activeFile();
          const l = f && isEncrypted(f) ? svc.lockOf(f) : undefined;
          if (!l || l.kind !== 'note') return false;
          if (!checking) void ctl.removeLock(l);
          return true;
        },
      }),
      app.commands.register({ id: 'encryption:lock-folder', name: 'Encryption: Lock a folder', icon: 'lock', run: () => ctl.pickFolder() }),
      app.commands.register({ id: 'encryption:unlock', name: 'Encryption: Unlock', icon: 'lock-open', run: () => ctl.pickLock((l) => void ctl.ensureUnlocked(l), (l) => !svc.isUnlocked(l.id)) }),
      app.commands.register({ id: 'encryption:lock-all', name: 'Encryption: Lock all', icon: 'lock', run: () => void ctl.lockAll() }),
      app.commands.register({ id: 'encryption:change-password', name: 'Encryption: Change password', icon: 'lock', run: () => ctl.pickLock((l) => void ctl.changePassword(l)) }),
      app.commands.register({ id: 'encryption:new-recovery-key', name: 'Encryption: Make a new recovery key', icon: 'lock', run: () => ctl.pickLock((l) => ctl.newRecoveryKey(l)) }),
      app.workspace.registerSettingsTab({ id: 'encryption', title: 'Encryption', icon: 'lock', order: 35, section: 'options', component: () => <SettingsTab ctl={ctl} /> }),
      app.workspace.registerFileMenu((paths) => fileMenu(ctl, paths)),
      installIdleLock(ctl),
    );
    return () => {
      clearTimeout(rescan);
      offs.forEach((o) => o());
      setFileDecorator(undefined);
      setEncryptedCreator(undefined);
      if (encryptedReader(app)) setEncryptedReader(app, undefined);
      services.delete(app);
      delete (window as { __tesseraEncryption?: EncryptionService }).__tesseraEncryption;
      void auto.flush().finally(() => svc.lockAll().finally(() => crypto.dispose()));
    };
  },
};


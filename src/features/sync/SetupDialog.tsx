import { createSignal, Match, Show, Switch } from 'solid-js';
import type { App } from '@/core/app';
import type { RemoteInfo } from '@/core/sync/engine';
import { checkRemoteUrl } from '@/core/sync/remoteUrl';
import { Button, SettingRow, TextInput, Toggle } from '@/ui/primitives/controls';
import type { SyncController, DeviceConfig } from './controller';
import { newCredentialId } from './credentials';

type Mode = 'upload' | 'download' | 'merge';

function defaultDeviceName(app: App): string {
  const p = app.platform;
  if (p.isIOS) return 'iPhone';
  if (p.isAndroid) return 'Android';
  if (p.isMac) return 'Mac';
  return p.shell === 'web' ? 'Browser' : 'Computer';
}

/** Notes in the vault, ignoring this app's own configuration folders. */
function noteCount(app: App): number {
  return app.vault.files().length;
}

/**
 * Guided setup: repository and token, test, this device, then the first sync. Also used to
 * edit an existing connection (the token field may then stay empty to keep the saved one).
 */
export function SetupDialog(props: { app: App; ctl: SyncController; close: () => void }) {
  const { app, ctl } = props;
  const existing = ctl.config();
  const [url, setUrl] = createSignal(existing?.remoteUrl ?? '');
  const [username, setUsername] = createSignal('');
  const [token, setToken] = createSignal('');
  const [branch, setBranch] = createSignal(existing?.branch ?? 'main');
  const [device, setDevice] = createSignal(existing?.deviceName ?? defaultDeviceName(app));
  const [authorName, setAuthorName] = createSignal(existing?.authorName ?? '');
  const [authorEmail, setAuthorEmail] = createSignal(existing?.authorEmail ?? '');
  const [depth, setDepth] = createSignal(existing?.depth ?? 0);
  const [proxy, setProxy] = createSignal(existing?.corsProxy ?? '');
  const [plainOk, setPlainOk] = createSignal(false);
  const [secure, setSecure] = createSignal<boolean | null>(null);
  const [storeNote, setStoreNote] = createSignal('');
  const [info, setInfo] = createSignal<RemoteInfo | null>(null);
  const [testing, setTesting] = createSignal(false);
  const [working, setWorking] = createSignal(false);
  const [message, setMessage] = createSignal<{ kind: 'error' | 'ok'; text: string } | null>(null);
  const isWeb = app.platform.shell === 'web';
  const [hasSavedToken, setHasSavedToken] = createSignal(false);
  const credentialId = existing?.credentialId ?? newCredentialId();

  void ctl.credentials().then(async (s) => {
    setSecure(s.secure);
    setStoreNote(s.describe);
    if (existing) setHasSavedToken(await s.has(existing.credentialId).catch(() => false));
  });

  const urlCheck = () => checkRemoteUrl(url());
  const recommended = (): Mode | null => {
    const i = info();
    if (!i) return null;
    if (!i.branchExists) return 'upload';
    return noteCount(app) === 0 ? 'download' : 'merge';
  };

  const draft = (credentialId: string): DeviceConfig => ({
    remoteUrl: urlCheck().url ?? url().trim(),
    branch: branch().trim() || 'main',
    deviceName: device().trim() || defaultDeviceName(app),
    authorName: authorName().trim() || device().trim() || defaultDeviceName(app),
    authorEmail: authorEmail().trim(),
    depth: Math.max(0, Math.floor(depth()) || 0),
    credentialId,
    corsProxy: isWeb ? proxy().trim() : '',
    triggers: existing?.triggers,
  });

  const validate = (): string | null => {
    const u = urlCheck();
    if (!u.ok) return u.error!;
    if (!token().trim() && !hasSavedToken()) return 'Enter a personal access token.';
    if (existing && u.url !== existing.remoteUrl && !token().trim()) return 'Enter the token again: the saved one is tied to the previous address.';
    if (!/^[A-Za-z0-9._/-]+$/.test(branch().trim() || 'main')) return 'The branch name contains characters git does not allow.';
    if (isWeb && !/^https:\/\//.test(proxy().trim())) return 'Sync in a browser needs an https CORS proxy address.';
    if (secure() === false && !plainOk() && token().trim()) return 'Confirm that the token may be stored unencrypted on this device.';
    return null;
  };

  /** Saves the token (when one was typed) under a credential id and returns that id. */
  const storeToken = async (): Promise<string> => {
    const store = await ctl.credentials();
    const id = credentialId;
    if (token().trim()) await store.save(id, urlCheck().url!, username().trim(), token().trim(), plainOk());
    return id;
  };

  const test = async () => {
    const problem = validate();
    if (problem) return setMessage({ kind: 'error', text: problem });
    setTesting(true);
    setMessage(null);
    try {
      const engine = await ctl.getEngine(draft(await storeToken()));
      const i = await engine.remoteInfo();
      setInfo(i);
      setMessage({
        kind: 'ok',
        text: i.empty
          ? 'Connected. The repository is empty.'
          : i.branchExists
            ? `Connected. Branch "${branch()}" exists.`
            : `Connected. Branch "${branch()}" does not exist yet; it is created on the first sync. Branches found: ${i.branches.join(', ')}.`,
      });
    } catch (err) {
      setInfo(null);
      setMessage({ kind: 'error', text: (err as Error).message });
    } finally {
      setTesting(false);
    }
  };

  const connect = async () => {
    const problem = validate();
    if (problem) return setMessage({ kind: 'error', text: problem });
    if (!info()) await test();
    if (!info()) return;
    if (recommended() === 'merge') {
      const ok = await app.ui.confirm({
        title: 'Merge this vault with the repository?',
        message: 'Both this vault and the repository have files. Nothing is deleted: files that exist only on one side are kept, and a file that differs on both sides keeps this device\'s text with the other version saved next to it as a conflict copy.',
        confirmLabel: 'Merge and sync',
      });
      if (!ok) return;
    }
    setWorking(true);
    setMessage({ kind: 'ok', text: 'Syncing for the first time. Large vaults take a while.' });
    try {
      const cfg = draft(await storeToken());
      await ctl.saveConfig(cfg);
      const result = await ctl.run('setup');
      if (!result) throw new Error(ctl.status().error ?? 'The first sync failed.');
      app.ui.notice(`Sync is set up. ${result.committed} files sent, ${result.changedPaths.length} received.`);
      props.close();
    } catch (err) {
      setMessage({ kind: 'error', text: (err as Error).message });
    } finally {
      setWorking(false);
    }
  };

  const progressText = () => {
    const p = ctl.status().progress;
    if (!working() || !p || p.phase === 'idle') return '';
    return p.total ? `${p.phase} ${p.loaded ?? 0} of ${p.total}` : p.phase;
  };

  return (
    <div class="sy-setup">
      <p class="sy-intro">
        Sync keeps this vault in a private git repository you own (GitHub, GitLab, Gitea or any HTTPS git server). Every device commits its changes and merges the others'. See docs/SYNC.md for a walkthrough.
      </p>
      <h3 class="setting-heading">Repository</h3>
      <SettingRow name="Repository address" description="HTTPS address, for example https://github.com/you/notes.git">
        <TextInput value={url()} live placeholder="https://github.com/you/notes.git" onChange={(v) => (setUrl(v), setInfo(null))} />
      </SettingRow>
      <Show when={url() && !urlCheck().ok}>
        <div class="sy-msg is-error">{urlCheck().error}</div>
      </Show>
      <SettingRow name="User name" description="Your account name on the git host. GitHub accepts any value with a token.">
        <TextInput value={username()} live placeholder="you" onChange={setUsername} />
      </SettingRow>
      <SettingRow name="Access token" description={hasSavedToken() ? 'A token is saved. Leave empty to keep it.' : 'A personal access token that can read and write this repository only.'}>
        <TextInput type="password" value={token()} live placeholder={hasSavedToken() ? 'Saved' : 'Token'} onChange={(v) => (setToken(v), setInfo(null))} />
      </SettingRow>
      <Show when={storeNote()}>
        <div class="sy-msg" classList={{ 'is-warning': secure() === false }}>
          Token storage: {storeNote()}
        </div>
      </Show>
      <Show when={secure() === false}>
        <SettingRow name="Store the token unencrypted" description="Anyone with access to this device's app data could read it. Use a token limited to this one repository.">
          <Toggle value={plainOk()} onChange={setPlainOk} label="Allow storing the token unencrypted" />
        </SettingRow>
      </Show>
      <Show when={isWeb}>
        <SettingRow name="CORS proxy" description="Browsers block direct requests to git hosts, so sync here needs a CORS proxy. Whoever runs the proxy can read your token and every note. Only use a proxy you run yourself.">
          <TextInput value={proxy()} live placeholder="https://cors.example.com" onChange={setProxy} />
        </SettingRow>
      </Show>
      <SettingRow name="Branch">
        <TextInput value={branch()} live onChange={setBranch} />
      </SettingRow>

      <h3 class="setting-heading">This device</h3>
      <SettingRow name="Device name" description="Shown in history and in the names of conflict copies.">
        <TextInput value={device()} live onChange={setDevice} />
      </SettingRow>
      <SettingRow name="Author name" description="Recorded in commits. Defaults to the device name.">
        <TextInput value={authorName()} live onChange={setAuthorName} />
      </SettingRow>
      <SettingRow name="Author email" description="Recorded in commits. Any address; GitHub's no-reply address works.">
        <TextInput value={authorEmail()} live placeholder="you@users.noreply.github.com" onChange={setAuthorEmail} />
      </SettingRow>
      <SettingRow name="History to download" description="Commits fetched on the first sync. 0 downloads the full history; a small number saves space on phones.">
        <TextInput type="number" value={String(depth())} onChange={(v) => setDepth(Math.max(0, Math.floor(Number(v)) || 0))} />
      </SettingRow>

      <Show when={message()}>
        {(m) => <div class="sy-msg" classList={{ 'is-error': m().kind === 'error', 'is-ok': m().kind === 'ok' }} role="status">{m().text}</div>}
      </Show>
      <Show when={info() && recommended()}>
        <div class="sy-plan">
          <Switch>
            <Match when={recommended() === 'upload'}>This vault ({noteCount(app)} files) will be uploaded to the repository.</Match>
            <Match when={recommended() === 'download'}>The vault will be downloaded from the repository into this empty vault.</Match>
            <Match when={recommended() === 'merge'}>Both sides have files. They are merged; nothing is deleted on either side.</Match>
          </Switch>
        </div>
      </Show>
      <Show when={progressText()}>
        <div class="sy-msg">{progressText()}</div>
      </Show>
      <div class="sy-actions">
        <Button onClick={props.close} disabled={working()}>Cancel</Button>
        <Button icon="activity" onClick={() => void test()} disabled={testing() || working()}>{testing() ? 'Testing' : 'Test connection'}</Button>
        <Button variant="primary" icon="refresh-cw" onClick={() => void connect()} disabled={working() || testing()}>
          {existing ? 'Save and sync' : 'Connect and sync'}
        </Button>
      </div>
    </div>
  );
}

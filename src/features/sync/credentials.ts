import { SHELL, type Platform } from '@/platform/platform';

/**
 * Where this device keeps the sync token.
 * - Electron: the main process, encrypted with safeStorage (macOS Keychain, or a keyring on Linux). The token never
 *   returns to the renderer.
 * - Capacitor: iOS Keychain or Android Keystore through the `SecureStoragePlugin` native plugin
 *   (npm `capacitor-secure-storage-plugin`) when the app was built with it.
 * - Otherwise (PWA, or a native build without the plugin): local storage, unencrypted. The setup
 *   dialog says so and asks for consent first.
 */
export interface CredentialStore {
  kind: 'electron' | 'keychain' | 'plain';
  /** True when the token is encrypted at rest by the operating system. */
  secure: boolean;
  /** Human-readable description for the settings tab. */
  describe: string;
  save(id: string, remoteUrl: string, username: string, token: string, allowPlaintext: boolean): Promise<void>;
  /** Username and token, for transports that authenticate in the renderer. Null on Electron. */
  load(id: string): Promise<{ username: string; token: string } | null>;
  has(id: string): Promise<boolean>;
  clear(id: string): Promise<void>;
}

interface SecureStoragePlugin {
  get(o: { key: string }): Promise<{ value: string }>;
  set(o: { key: string; value: string }): Promise<{ value: boolean }>;
  remove(o: { key: string }): Promise<{ value: boolean }>;
}

const KEY_PREFIX = 'tessera-sync:';

export function newCredentialId(): string {
  const a = new Uint8Array(16);
  crypto.getRandomValues(a);
  return Array.from(a, (b) => b.toString(16).padStart(2, '0')).join('');
}

function plainStore(note: string): CredentialStore {
  return {
    kind: 'plain',
    secure: false,
    describe: note,
    async save(id, _remoteUrl, username, token, allowPlaintext) {
      if (!allowPlaintext) throw new Error('Storing the token unencrypted needs your consent.');
      localStorage.setItem(KEY_PREFIX + id, JSON.stringify({ username, token }));
    },
    async load(id) {
      const raw = localStorage.getItem(KEY_PREFIX + id);
      return raw ? (JSON.parse(raw) as { username: string; token: string }) : null;
    },
    async has(id) {
      return localStorage.getItem(KEY_PREFIX + id) !== null;
    },
    async clear(id) {
      localStorage.removeItem(KEY_PREFIX + id);
    },
  };
}

export async function credentialStore(platform: Platform): Promise<CredentialStore> {
  if (platform.shell === 'electron') {
    const api = window.tesseraNative?.sync;
    if (api) {
      const secure = (await api.secureStorage?.()) ?? true;
      const keeper = platform.isMac ? 'the macOS Keychain' : 'the system keyring';
      return {
        kind: 'electron',
        secure,
        describe: secure
          ? `Encrypted with ${keeper} by the app; never stored in the vault.`
          : 'This system has no keyring, so the app can only store the token unencrypted in its own data folder; never in the vault.',
        async save(id, remoteUrl, username, token, allowPlaintext) {
          await api.setCredentials(id, remoteUrl, username, token, allowPlaintext);
        },
        load: async () => null,
        has: async (id) => (await api.credentialsInfo(id)) !== null,
        clear: (id) => api.clearCredentials(id),
      };
    }
  }
  if (SHELL === 'capacitor' && platform.shell === 'capacitor') {
    const { Capacitor, registerPlugin } = await import('@capacitor/core');
    if (Capacitor.isPluginAvailable('SecureStoragePlugin')) {
      const plugin = registerPlugin<SecureStoragePlugin>('SecureStoragePlugin');
      return {
        kind: 'keychain',
        secure: true,
        describe: platform.isIOS ? 'Stored in the iOS Keychain.' : 'Encrypted with a key from the Android Keystore.',
        async save(id, _remoteUrl, username, token) {
          await plugin.set({ key: KEY_PREFIX + id, value: JSON.stringify({ username, token }) });
        },
        async load(id) {
          try {
            return JSON.parse((await plugin.get({ key: KEY_PREFIX + id })).value) as { username: string; token: string };
          } catch {
            return null;
          }
        },
        has: async (id) => (await plugin.get({ key: KEY_PREFIX + id }).then(() => true, () => false)),
        async clear(id) {
          await plugin.remove({ key: KEY_PREFIX + id }).catch(() => {});
        },
      };
    }
    return plainStore('Stored unencrypted in the app storage of this device: this build lacks the secure storage plugin.');
  }
  return plainStore('Stored unencrypted in this browser\'s local storage.');
}

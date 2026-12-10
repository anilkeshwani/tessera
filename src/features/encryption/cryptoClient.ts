import type { CryptoApi } from './cryptoCore';
import { EncryptionError } from './lockFormat';

/** Talks to the crypto worker. Without Worker support (unit tests) it runs the core in this thread. */
export function createCryptoClient(): CryptoApi & { dispose(): void } {
  const ops: (keyof CryptoApi)[] = ['create', 'unlock', 'unlockWithRecovery', 'rewrap', 'rotate', 'commitRotation', 'cancelRotation', 'authorize', 'checkKeyFile', 'encrypt', 'decrypt', 'readHeader', 'verify', 'rename', 'lock', 'lockAll', 'unlocked', 'recipients'];
  if (typeof Worker === 'undefined') {
    // Loaded on demand so the age library stays out of the UI thread's bundle.
    let core: Promise<CryptoApi> | null = null;
    const get = () => (core ??= import('./cryptoCore').then((m) => m.createCryptoCore()));
    const api = Object.fromEntries(ops.map((op) => [op, async (...args: unknown[]) => ((await get())[op] as (...a: unknown[]) => unknown)(...args)])) as unknown as CryptoApi;
    return Object.assign(api, { dispose() {} });
  }
  const worker = new Worker(new URL('./crypto.worker.ts', import.meta.url), { type: 'module', name: 'tessera-crypto' });
  let next = 1;
  const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: unknown) => void }>();
  worker.onmessage = (e: MessageEvent<{ id: number; ok: boolean; result?: unknown; kind?: string; message?: string }>) => {
    const p = pending.get(e.data.id);
    if (!p) return;
    pending.delete(e.data.id);
    if (e.data.ok) p.resolve(e.data.result);
    else p.reject(new EncryptionError((e.data.kind ?? 'damaged') as 'damaged', e.data.message ?? 'Encryption failed'));
  };
  worker.onerror = (e) => {
    for (const p of pending.values()) p.reject(new Error(`The encryption worker failed: ${e.message}`));
    pending.clear();
  };
  const call = (op: keyof CryptoApi) => (...args: unknown[]) =>
    new Promise((resolve, reject) => {
      const id = next++;
      pending.set(id, { resolve, reject });
      worker.postMessage({ id, op, args });
    });
  const api = Object.fromEntries(ops.map((op) => [op, call(op)])) as unknown as CryptoApi;
  return Object.assign(api, {
    dispose() {
      // Terminating drops every key with the worker's memory.
      worker.terminate();
      for (const p of pending.values()) p.reject(new Error('The vault closed.'));
      pending.clear();
    },
  });
}

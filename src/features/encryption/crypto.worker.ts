import { createCryptoCore, type CryptoApi } from './cryptoCore';
import { EncryptionError } from './format';

// Unlocked lock keys exist only in this worker's memory.
const core = createCryptoCore();

self.onmessage = async (e: MessageEvent<{ id: number; op: keyof CryptoApi; args: unknown[] }>) => {
  const { id, op, args } = e.data;
  try {
    const result = await (core[op] as (...a: unknown[]) => Promise<unknown>)(...args);
    const transfer: Transferable[] = [];
    if (result instanceof Uint8Array) transfer.push(result.buffer);
    else if (result && typeof result === 'object' && (result as { data?: unknown }).data instanceof Uint8Array) transfer.push((result as { data: Uint8Array }).data.buffer);
    (self as unknown as Worker).postMessage({ id, ok: true, result }, transfer);
  } catch (err) {
    const kind = err instanceof EncryptionError ? err.kind : 'damaged';
    (self as unknown as Worker).postMessage({ id, ok: false, kind, message: err instanceof Error ? err.message : String(err) });
  }
};

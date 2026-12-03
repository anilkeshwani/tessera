/// <reference lib="webworker" />
/**
 * Writes OPFS files with createSyncAccessHandle. Safari before 26 has no createWritable on
 * the main thread, and this is the only write path there. Requests carry a path from the
 * OPFS root as segments, so the worker needs no handles from the page.
 */
interface WriteRequest {
  id: number;
  segments: string[];
  data: Uint8Array;
}

const ctx = self as unknown as DedicatedWorkerGlobalScope;

async function writeFile(segments: string[], data: Uint8Array): Promise<void> {
  let dir = await navigator.storage.getDirectory();
  for (const seg of segments.slice(0, -1)) dir = await dir.getDirectoryHandle(seg, { create: true });
  const file = await dir.getFileHandle(segments[segments.length - 1], { create: true });
  // Another tab or a previous write can hold the lock for a moment.
  let handle: FileSystemSyncAccessHandle | undefined;
  for (let attempt = 0; ; attempt++) {
    try {
      handle = await file.createSyncAccessHandle();
      break;
    } catch (e) {
      if (attempt >= 20 || (e as DOMException).name !== 'NoModificationAllowedError') throw e;
      await new Promise((r) => setTimeout(r, 25 * (attempt + 1)));
    }
  }
  try {
    // Write first, truncate after: a crash mid-write leaves old tail bytes rather than an empty file.
    handle.write(data, { at: 0 });
    handle.truncate(data.byteLength);
    handle.flush();
  } finally {
    handle.close();
  }
}

ctx.onmessage = async (ev: MessageEvent<WriteRequest>) => {
  const { id, segments, data } = ev.data;
  try {
    await writeFile(segments, data);
    ctx.postMessage({ id, ok: true });
  } catch (e) {
    ctx.postMessage({ id, ok: false, error: `${(e as Error).name}: ${(e as Error).message}` });
  }
};

let channel: { port: MessagePort; queue: (() => void)[] } | null = null;

/**
 * Lets input, rendering and other queued tasks run, then resolves. Chromium throttles timers in hidden
 * windows to about one per second, so background loops must not pace themselves with `setTimeout`.
 * A message-channel task is not throttled and queues behind tasks already waiting (IPC replies, worker
 * messages); `scheduler.yield` continuations may run ahead of those, so they were not used.
 */
export function yieldTask(): Promise<void> {
  // Node (unit tests) drains port messages without running timers in between; setImmediate interleaves.
  if (typeof setImmediate === 'function') return new Promise((r) => setImmediate(r));
  if (typeof MessageChannel === 'undefined') return new Promise((r) => setTimeout(r, 0));
  if (!channel) {
    const ch = new MessageChannel();
    const queue: (() => void)[] = [];
    ch.port1.onmessage = () => queue.shift()?.();
    // Node keeps a process alive while a port is referenced; browsers have no unref.
    (ch.port1 as { unref?: () => void }).unref?.();
    channel = { port: ch.port2, queue };
  }
  const c = channel;
  return new Promise((resolve) => {
    c.queue.push(resolve);
    c.port.postMessage(null);
  });
}

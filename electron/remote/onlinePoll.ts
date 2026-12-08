/**
 * Electron main has no network-change event, so a cheap poll of `net.isOnline()` stands in for
 * one. It runs only while `setActive(true)`, which main keeps in step with open remote vaults.
 */
export class OnlinePoll {
  private timer: ReturnType<typeof setInterval> | undefined;
  private online = false;

  constructor(
    private isOnline: () => boolean,
    private onBackOnline: () => void,
    private intervalMs = 5000,
  ) {}

  get running(): boolean {
    return this.timer !== undefined;
  }

  setActive(active: boolean): void {
    if (active && !this.timer) {
      // Seeded at each start, so a state seen before a pause cannot cause or hide a reconnect.
      this.online = this.isOnline();
      this.timer = setInterval(() => {
        const now = this.isOnline();
        if (now && !this.online) this.onBackOnline();
        this.online = now;
      }, this.intervalMs);
      this.timer.unref?.();
    } else if (!active && this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }
}

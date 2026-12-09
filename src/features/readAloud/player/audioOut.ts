/** Sample-accurate output for PCM engines. The player schedules buffers back to back, so playback has no gaps. */

export interface PlayHandle {
  stop(): void;
}

export interface AudioOut {
  /** Output clock in seconds. Stops advancing while suspended. */
  now(): number;
  /** Plays mono samples at output time `at`. */
  play(samples: Float32Array, sampleRate: number, at: number): PlayHandle;
  suspend(): Promise<void>;
  resume(): Promise<void>;
  setVolume(volume: number): void;
  close(): void;
}

/**
 * Web Audio output. Audio goes through a gain node to the speakers; when the page allows it, the
 * same stream also feeds a media element so macOS treats the page as playing media, which is what
 * shows Now Playing and routes the media keys to Media Session.
 */
export class WebAudioOut implements AudioOut {
  private ctx: AudioContext;
  private gain: GainNode;
  private anchor: HTMLAudioElement | null = null;

  constructor() {
    this.ctx = new AudioContext({ latencyHint: 'playback' });
    this.gain = this.ctx.createGain();
    this.gain.connect(this.ctx.destination);
    this.attachAnchor();
  }

  private attachAnchor(): void {
    if (typeof this.ctx.createMediaStreamDestination !== 'function' || typeof HTMLAudioElement === 'undefined') return;
    try {
      const dest = this.ctx.createMediaStreamDestination();
      // The element carries a silent copy: sound stays on the context, so a blocked element changes nothing audible.
      const silent = this.ctx.createGain();
      silent.gain.value = 0;
      this.gain.connect(silent);
      silent.connect(dest);
      const el = new Audio();
      el.srcObject = dest.stream;
      this.anchor = el;
    } catch {
      this.anchor = null;
    }
  }

  get state(): AudioContextState {
    return this.ctx.state;
  }

  now(): number {
    return this.ctx.currentTime;
  }

  play(samples: Float32Array, sampleRate: number, at: number): PlayHandle {
    const buf = this.ctx.createBuffer(1, Math.max(1, samples.length), sampleRate);
    buf.copyToChannel(samples as Float32Array<ArrayBuffer>, 0);
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    src.connect(this.gain);
    src.start(Math.max(at, this.ctx.currentTime));
    let stopped = false;
    return {
      stop: () => {
        if (stopped) return;
        stopped = true;
        try {
          src.stop();
        } catch {
          // Already ended.
        }
        src.disconnect();
      },
    };
  }

  async suspend(): Promise<void> {
    this.anchor?.pause();
    if (this.ctx.state === 'running') await this.ctx.suspend();
  }

  async resume(): Promise<void> {
    if (this.ctx.state !== 'running') await this.ctx.resume();
    void this.anchor?.play().catch(() => {});
  }

  setVolume(volume: number): void {
    this.gain.gain.setValueAtTime(Math.max(0, Math.min(1, volume)), this.ctx.currentTime);
  }

  close(): void {
    this.anchor?.pause();
    if (this.anchor) this.anchor.srcObject = null;
    void this.ctx.close().catch(() => {});
  }
}

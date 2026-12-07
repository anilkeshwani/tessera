import fs from 'node:fs';
import path from 'node:path';
import { screen, type BrowserWindow, type Rectangle } from 'electron';

interface State {
  bounds: Rectangle;
  maximized: boolean;
  fullScreen: boolean;
}

const DEFAULT: Rectangle = { x: 0, y: 0, width: 1280, height: 820 };

export interface WindowAppearance {
  theme: string;
  scheme: 'light' | 'dark' | 'system';
}

/** Persists window bounds per key (a vault id, or "start") and the native appearance preference. */
export class WindowStateStore {
  private states: Record<string, State> = {};
  private vibrancyEnabled = false;
  private lastAppearance: WindowAppearance | undefined;

  constructor(private file: string) {
    try {
      const { vibrancy, appearance, ...states } = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, State> & { vibrancy?: boolean; appearance?: WindowAppearance };
      this.states = states;
      this.vibrancyEnabled = vibrancy === true;
      if (typeof appearance?.theme === 'string' && ['light', 'dark', 'system'].includes(appearance.scheme)) this.lastAppearance = appearance;
    } catch {
      // No saved state yet.
    }
  }

  private save(): void {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file, JSON.stringify({ ...this.states, vibrancy: this.vibrancyEnabled, appearance: this.lastAppearance }));
    } catch {
      // An unwritable store must not prevent window updates.
    }
  }

  get vibrancy(): boolean {
    return this.vibrancyEnabled;
  }

  setVibrancy(on: boolean): void {
    if (this.vibrancyEnabled === on) return;
    this.vibrancyEnabled = on;
    this.save();
  }

  get appearance(): WindowAppearance | undefined {
    return this.lastAppearance;
  }

  setAppearance(value: WindowAppearance): void {
    if (value.theme === this.lastAppearance?.theme && value.scheme === this.lastAppearance.scheme) return;
    this.lastAppearance = value;
    this.save();
  }

  initial(key: string): { bounds: Partial<Rectangle>; maximized: boolean; fullScreen: boolean } {
    const s = this.states[key];
    if (!s) return { bounds: { width: DEFAULT.width, height: DEFAULT.height }, maximized: false, fullScreen: false };
    const visible = screen.getAllDisplays().some((d) => {
      const a = d.workArea;
      return s.bounds.x < a.x + a.width - 40 && s.bounds.x + s.bounds.width > a.x + 40 && s.bounds.y < a.y + a.height - 40 && s.bounds.y >= a.y - 10;
    });
    return { bounds: visible ? s.bounds : { width: s.bounds.width, height: s.bounds.height }, maximized: s.maximized, fullScreen: s.fullScreen };
  }

  track(key: string, win: BrowserWindow): void {
    let timer: NodeJS.Timeout | null = null;
    const capture = () => {
      if (win.isDestroyed()) return;
      const prev = this.states[key];
      const maximized = win.isMaximized();
      const fullScreen = win.isFullScreen();
      this.states[key] = { bounds: maximized || fullScreen ? (prev?.bounds ?? win.getNormalBounds()) : win.getBounds(), maximized, fullScreen };
      this.save();
    };
    const later = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(capture, 400);
    };
    for (const ev of ['resize', 'move', 'maximize', 'unmaximize', 'enter-full-screen', 'leave-full-screen'] as const) win.on(ev as 'resize', later);
    win.on('close', () => {
      if (timer) clearTimeout(timer);
      capture();
    });
  }
}

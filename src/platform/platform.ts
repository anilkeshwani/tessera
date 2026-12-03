declare const __SHELL__: 'web' | 'electron' | 'capacitor';

const ua = typeof navigator === 'undefined' ? '' : navigator.userAgent;

export interface Platform {
  shell: 'web' | 'electron' | 'capacitor';
  isApple: boolean;
  isIOS: boolean;
  isAndroid: boolean;
  /** Touch-first device: phone or tablet. Drives the mobile layout together with viewport width. */
  isMobileDevice: boolean;
  isMac: boolean;
}

const isIOS = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && typeof navigator !== 'undefined' && navigator.maxTouchPoints > 1);
const isAndroid = /Android/.test(ua);

export const platform: Platform = {
  shell: typeof __SHELL__ === 'undefined' ? 'web' : __SHELL__,
  isIOS,
  isAndroid,
  isApple: isIOS || /Macintosh|Mac OS X/.test(ua),
  isMobileDevice: isIOS || isAndroid,
  isMac: /Macintosh|Mac OS X/.test(ua) && !isIOS,
};

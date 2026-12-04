import { watchLayout } from '@/core/skin/layout';
import './vibrancy.css';

export function installVibrancy(): () => void {
  if (window.tesseraNative?.platform !== 'darwin' || !window.tesseraNative.setVibrancy) return () => {};
  const root = document.documentElement;
  const apply = (on: boolean) => {
    root.classList.toggle('has-vibrancy', on);
    void window.tesseraNative?.setVibrancy?.(on).catch((error) => console.error('Could not set sidebar vibrancy', error));
  };
  const off = watchLayout('vibrancy', (value) => apply(value === 'sidebar'));
  return () => {
    off();
    apply(false);
  };
}

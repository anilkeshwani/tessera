import type { App } from '@/core/app';
import { pick, type PickItem } from './pick';

/** A short follow-up menu in the picker style. */
export function pickAction<T extends string>(app: App, placeholder: string, actions: PickItem<T>[]): Promise<T> {
  return pick(app, { placeholder, items: actions.map((a) => ({ ...a, pinned: true })) });
}

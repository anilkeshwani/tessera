import { describe, expect, it } from 'vitest';
import { type BackState, decideBack } from '@/ui/shell/androidBack';

const base: BackState = { menuOpen: false, sheetOpen: false, modalCount: 0, drawerOpen: false, canGoBack: false };

describe('decideBack', () => {
  it('exits when nothing is open', () => expect(decideBack(base)).toBe('exit'));
  it('goes back in tab history before exiting', () => expect(decideBack({ ...base, canGoBack: true })).toBe('go-back'));
  it('closes a drawer before history', () => expect(decideBack({ ...base, drawerOpen: true, canGoBack: true })).toBe('close-drawer'));
  it('closes a modal before a drawer', () => expect(decideBack({ ...base, modalCount: 2, drawerOpen: true })).toBe('close-modal'));
  it('closes a sheet before a modal', () => expect(decideBack({ ...base, sheetOpen: true, modalCount: 1 })).toBe('close-sheet'));
  it('closes a menu first', () => expect(decideBack({ ...base, menuOpen: true, sheetOpen: true, modalCount: 1, drawerOpen: true, canGoBack: true })).toBe('close-menu'));
});

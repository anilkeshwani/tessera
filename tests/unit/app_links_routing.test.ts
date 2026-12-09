import { describe, expect, it } from 'vitest';
import { chooseVault, parseAppLink, type LinkVault } from '../../electron/appLinks';

const vaults: LinkVault[] = [
  { id: 'id-notes', name: 'Notes', path: '/home/u/Notes' },
  { id: 'id-work', name: 'Work', path: '/home/u/Notes/Work' },
  { id: 'id-far', name: 'Far', remote: { host: 'h', path: '/srv/far' } },
];
const pick = (url: string, fallback: string | null = null) => chooseVault(parseAppLink(url)!, vaults, fallback);

describe('links from the operating system', () => {
  it('reads the vault, the clipboard flag and the vault-only case', () => {
    expect(parseAppLink('obsidian://new?file=Clippings%2FA&vault=Notes&clipboard&content=fallback')).toEqual({ scheme: 'obsidian', action: 'new', vault: 'Notes', absPath: null, clipboard: true, vaultOnly: false });
    expect(parseAppLink('obsidian://daily?&append=true&vault=Notes&clipboard')).toMatchObject({ action: 'daily', vault: 'Notes', clipboard: true });
    expect(parseAppLink('OBSIDIAN://Open?vault=My%20Vault')).toMatchObject({ action: 'open', vault: 'My Vault', vaultOnly: true });
    expect(parseAppLink('tessera://open?vault=id-notes&file=A')).toMatchObject({ vault: 'id-notes', vaultOnly: false });
    expect(parseAppLink('obsidian://vault/Notes/Folder/A.md')).toMatchObject({ action: 'vault', vault: 'Notes', vaultOnly: false });
    expect(parseAppLink('obsidian://vault/Notes')).toMatchObject({ vault: 'Notes', vaultOnly: true });
    expect(parseAppLink('obsidian://search?query=x')).toMatchObject({ action: 'search', vault: null, clipboard: false });
  });

  it('never reads the clipboard for an action that writes nothing', () => {
    expect(parseAppLink('obsidian://open?file=A&clipboard')!.clipboard).toBe(false);
    expect(parseAppLink('obsidian://search?query=a&clipboard=true')!.clipboard).toBe(false);
    expect(parseAppLink('obsidian://new/extra?clipboard')!.clipboard).toBe(false);
    expect(parseAppLink('TESSERA://new?clipboard')).toMatchObject({ scheme: 'tessera', clipboard: true });
  });

  it('rejects other schemes and broken encoding', () => {
    expect(parseAppLink('https://open?vault=Notes')).toBeNull();
    expect(parseAppLink('obsidian://vault/%E0%A4%A')).toBeNull();
    expect(parseAppLink('obsidian://')).toBeNull();
  });

  it('matches a named vault by id, then by name, then without case', () => {
    expect(pick('tessera://open?vault=id-work&file=A')).toMatchObject({ vault: { id: 'id-work' }, file: null });
    expect(pick('obsidian://new?vault=Work&name=A')).toMatchObject({ vault: { id: 'id-work' } });
    expect(pick('obsidian://new?vault=notes&name=A')).toMatchObject({ vault: { id: 'id-notes' } });
    expect(pick('obsidian://open?vault=Far&file=A')).toMatchObject({ vault: { id: 'id-far' } });
  });

  it('reports a vault it does not have and never falls back to another one', () => {
    expect(pick('obsidian://new?vault=Other&name=A', 'id-notes')).toEqual({ error: 'Tessera has no vault named "Other".' });
  });

  it('sends a link that names no vault to the fallback vault', () => {
    expect(pick('obsidian://new?name=A&content=x', 'id-work')).toMatchObject({ vault: { id: 'id-work' } });
    expect(pick('obsidian://new?name=A&content=x', null)).toHaveProperty('error');
    expect(pick('obsidian://new?name=A&content=x', 'gone')).toHaveProperty('error');
  });

  it('finds the innermost local vault of an absolute path', () => {
    expect(pick('obsidian:///home/u/Notes/Work/Plans/A.md')).toMatchObject({ vault: { id: 'id-work' }, file: 'Plans/A.md' });
    expect(pick('obsidian://open?path=%2Fhome%2Fu%2FNotes%2FB.md')).toMatchObject({ vault: { id: 'id-notes' }, file: 'B.md' });
    expect(pick('obsidian:///srv/far/A.md')).toHaveProperty('error');
    expect(pick('obsidian:///home/u/NotesOther/A.md')).toHaveProperty('error');
  });

  it('refuses a path outside the vault the link names, and can ignore case in paths', () => {
    expect(pick('obsidian://open?vault=Work&path=%2Fhome%2Fu%2FNotes%2FB.md')).toEqual({ error: '"/home/u/Notes/B.md" is not in the vault "Work".' });
    expect(pick('obsidian://open?vault=Notes&path=%2Fhome%2Fu%2FNotes%2FB.md')).toMatchObject({ vault: { id: 'id-notes' }, file: 'B.md' });
    expect(pick('obsidian:///HOME/u/notes/B.md')).toHaveProperty('error');
    expect(chooseVault(parseAppLink('obsidian:///HOME/u/notes/B.md')!, vaults, null, true)).toMatchObject({ vault: { id: 'id-notes' }, file: 'B.md' });
    expect(chooseVault(parseAppLink('obsidian:///etc/passwd')!, [{ id: 'root', name: 'root', path: '/' }], null)).toHaveProperty('error');
  });

  it('does not let a .. segment place a path in a vault it is not in', () => {
    expect(pick('obsidian:///home/u/Notes/../secret/A.md')).toHaveProperty('error');
    expect(pick('obsidian:///home/u/Notes/Work/../B.md')).toMatchObject({ vault: { id: 'id-notes' }, file: 'B.md' });
  });
});

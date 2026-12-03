import { describe, expect, it } from 'vitest';
import { diffSnapshots, toSnapshot } from '../../src/platform/snapshotDiff';
import { cleanVaultName, uniqueName } from '../../src/platform/hosts/common';
import { demoVaultFiles } from '../../src/platform/demoVault';
import { MemoryFS } from '../../src/core/fs/memory';
import { writeDemoVault } from '../../src/platform/hosts/common';
import type { DirEntry } from '../../src/core/fs/VaultFS';

const file = (path: string, mtime: number, size = 1): DirEntry => ({ path, stat: { type: 'file', size, mtime, ctime: mtime } });
const folder = (path: string): DirEntry => ({ path, stat: { type: 'folder', size: 0, mtime: 0, ctime: 0 } });

describe('diffSnapshots', () => {
  it('reports creates, modifies and deletes', () => {
    const prev = toSnapshot([file('a.md', 1), file('b.md', 1), folder('d'), file('d/c.md', 1)]);
    const next = [file('a.md', 1), file('b.md', 2), folder('d'), file('n.md', 5)];
    const events = diffSnapshots(prev, next);
    expect(events.map((e) => `${e.type}:${e.path}`).sort()).toEqual(['create:n.md', 'delete:d/c.md', 'modify:b.md']);
  });
  it('notices size changes with equal mtime and ignores folder mtime churn', () => {
    const prev = toSnapshot([file('a.md', 1, 1), { path: 'd', stat: { type: 'folder', size: 0, mtime: 1, ctime: 1 } }]);
    const next = [file('a.md', 1, 9), { path: 'd', stat: { type: 'folder' as const, size: 0, mtime: 99, ctime: 1 } }];
    expect(diffSnapshots(prev, next).map((e) => `${e.type}:${e.path}`)).toEqual(['modify:a.md']);
  });
});

describe('vault names', () => {
  it('cleans separators and makes names unique case-insensitively', () => {
    expect(cleanVaultName(' a/b:c ')).toBe('a b c');
    expect(cleanVaultName('...')).toBe('Vault');
    expect(uniqueName('Notes', ['notes', 'Notes 2'])).toBe('Notes 3');
  });
});

describe('demo vault', () => {
  it('has the promised files and valid canvas JSON', () => {
    const files = demoVaultFiles(new Date('2026-12-03T10:00:00'));
    expect(Object.keys(files).length).toBeGreaterThanOrEqual(25);
    const canvas = JSON.parse(files['Canvases/Tessera map.canvas'] as string);
    expect(Array.isArray(canvas.nodes)).toBe(true);
    expect(files['Daily/2026-12-03.md']).toBeTruthy();
    expect(Object.keys(files).some((p) => p.endsWith('.base'))).toBe(true);
  });
  it('writes into a MemoryFS', async () => {
    const fs = new MemoryFS('demo');
    await writeDemoVault(fs);
    expect((await fs.listAll()).length).toBeGreaterThan(25);
  });
});

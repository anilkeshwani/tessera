import { describe, expect, it } from 'vitest';
import type { RemoteVaultStatus } from '../../src/platform/tesseraNative';
import { pendingLabel, pendingLines, serverVersions, statusErrorSentence, statusView, watchNote } from '../../src/features/remote/statusModel';

const base: RemoteVaultStatus = { state: 'connected', pending: 0, stderr: [] };

describe('remote status view', () => {
  it('labels each state', () => {
    expect(statusView('box', { ...base, state: 'connected' }).stateLabel).toBe('Connected');
    expect(statusView('box', { ...base, state: 'connecting' }).stateLabel).toBe('Connecting');
    expect(statusView('box', { ...base, state: 'offline' }).stateLabel).toBe('Offline, reconnecting');
    expect(statusView('box', { ...base, state: 'failed' }).stateLabel).toBe('Failed');
  });

  it('reads as connecting before the first status arrives', () => {
    expect(statusView('box', null)).toMatchObject({ state: 'connecting', pendingLabel: '' });
  });

  it('counts waiting changes with the right plural', () => {
    expect(pendingLabel(0)).toBe('');
    expect(pendingLabel(1)).toBe('1 change waiting');
    expect(pendingLabel(2)).toBe('2 changes waiting');
  });

  it('puts the state and the waiting count in the summary', () => {
    expect(statusView('box', { ...base, state: 'offline', pending: 2 }).summary).toBe('box: offline, reconnecting, 2 changes waiting');
    expect(statusView('box', base).summary).toBe('box: connected');
  });

  it('adds the journaled notes to the settings writes in the item', () => {
    expect(statusView('box', { ...base, pending: 1 }, 2).pendingLabel).toBe('3 changes waiting');
    expect(statusView('box', base, 1)).toMatchObject({ pendingLabel: '1 change waiting', summary: 'box: connected, 1 change waiting' });
    expect(statusView('box', null, 1).pendingLabel).toBe('1 change waiting');
  });

  it('lists notes and settings on separate lines when either waits', () => {
    expect(pendingLines(base, 0)).toEqual([]);
    expect(pendingLines(null, 0)).toEqual([]);
    expect(pendingLines(base, 2)).toEqual(['Notes waiting to save: 2', 'Settings waiting to save: 0']);
    expect(pendingLines({ ...base, pending: 1 }, 0)).toEqual(['Notes waiting to save: 0', 'Settings waiting to save: 1']);
  });
});

describe('remote status panel text', () => {
  it('turns an error into its sentence', () => {
    const s = statusErrorSentence('box', { ...base, state: 'failed', error: { kind: 'auth', message: 'x' } });
    expect(s).toContain('ssh box');
    expect(statusErrorSentence('box', base)).toBeNull();
    expect(statusErrorSentence('box', null)).toBeNull();
  });

  it('explains the slow path only when the watcher is degraded', () => {
    expect(watchNote({ ...base, watch: { state: 'watching' } })).toBeNull();
    expect(watchNote(base)).toBeNull();
    const n = watchNote({ ...base, watch: { state: 'degraded', reason: 'ENOSPC' } });
    expect(n).toContain('30 seconds');
    expect(n).toContain('ENOSPC');
  });

  it('lists the server versions, with Git absent when it is not installed', () => {
    expect(serverVersions(null)).toEqual([]);
    expect(serverVersions({ ...base, server: { node: 'v20.11.1', git: null, version: '1.4.0' } })).toEqual([
      { label: 'Node', value: 'v20.11.1' },
      { label: 'Git', value: 'not installed' },
      { label: 'Server', value: '1.4.0' },
    ]);
  });
});

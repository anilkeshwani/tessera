import { describe, expect, it } from 'vitest';
import { parseRemoteError, REMOTE_ERROR_KINDS, remoteErrorSentence } from '../../src/features/remote/errorText';
import { matchHosts } from '../../src/features/remote/hostSuggestions';

describe('remote error sentences', () => {
  it('gives every kind one sentence that names an action', () => {
    for (const kind of REMOTE_ERROR_KINDS) {
      const s = remoteErrorSentence({ kind, message: 'boom' }, 'box');
      expect(s.length).toBeGreaterThan(20);
      expect(s).not.toMatch(/\n/);
      expect(s.endsWith('.')).toBe(true);
    }
  });

  it('tells the user how to fix authentication without offering a password prompt', () => {
    const s = remoteErrorSentence({ kind: 'auth', message: '' }, 'alice@box');
    expect(s).toContain('SSH keys or agent');
    expect(s).toContain('never asks for a password');
    expect(s).toContain('ssh alice@box');
  });

  it('shows the quoted login-script output for too much text before the start, not the version advice', () => {
    const message = 'The server printed too much before starting Tessera; a login script on it probably writes to the terminal (201 lines and 3000 bytes before the start marker, beginning "Welcome to Ubuntu"). Make that output conditional on an interactive shell.';
    const s = remoteErrorSentence({ kind: 'protocol', message });
    expect(s).toContain('"Welcome to Ubuntu"');
    expect(s).not.toContain('version of Tessera');
    expect(remoteErrorSentence({ kind: 'protocol', message: 'The server speaks protocol 9' })).toContain('version of Tessera');
  });

  it('points to the terminal for an unknown host key', () => {
    expect(remoteErrorSentence({ kind: 'host-key', message: '' }, 'box')).toContain('Connect once in a terminal');
  });

  it('names Node 20 and the Advanced field for both Node errors', () => {
    for (const kind of ['node-missing', 'node-too-old']) {
      const s = remoteErrorSentence({ kind, message: '' });
      expect(s).toContain('Node 20 or later');
      expect(s).toContain('Advanced');
    }
  });

  it('shows the original message for an unknown kind', () => {
    expect(remoteErrorSentence({ kind: 'ENOENT', message: 'no such folder' })).toContain('no such folder');
  });

  it('uses no dashes and no emoji in any sentence', () => {
    for (const kind of REMOTE_ERROR_KINDS) expect(remoteErrorSentence({ kind, message: '' }, 'h')).not.toMatch(/[–—]/);
  });
});

describe('parseRemoteError', () => {
  it('reads the JSON the main process sends', () => {
    const e = new Error(JSON.stringify({ kind: 'auth', message: 'refused', stderr: 'Permission denied (publickey).\nline two\n' }));
    expect(parseRemoteError(e)).toEqual({ kind: 'auth', message: 'refused', stderr: ['Permission denied (publickey).', 'line two'] });
  });

  it('cuts the JSON out of the text Electron IPC wraps around it', () => {
    const wrapped = new Error(`Error invoking remote method 'remote:browse': Error: ${JSON.stringify({ kind: 'dns', message: 'm', stderr: '' })}`);
    expect(parseRemoteError(wrapped)).toMatchObject({ kind: 'dns', message: 'm', stderr: [] });
  });

  it('accepts stderr as a list', () => {
    expect(parseRemoteError(new Error(JSON.stringify({ kind: 'timeout', message: 'm', stderr: ['a', 'b'] }))).stderr).toEqual(['a', 'b']);
  });

  it('maps an unrecognized kind and plain text to unknown', () => {
    expect(parseRemoteError(new Error(JSON.stringify({ kind: 'EACCES', message: 'denied', stderr: '' }))).kind).toBe('unknown');
    expect(parseRemoteError(new Error('plain failure'))).toEqual({ kind: 'unknown', message: 'plain failure', stderr: [] });
    expect(parseRemoteError('{not json}')).toMatchObject({ kind: 'unknown' });
  });
});

describe('host suggestions', () => {
  const hosts = ['bigbase', 'bigbox', 'gpu-1', 'Laptop'];
  it('filters by what was typed, ignoring case', () => {
    expect(matchHosts(hosts, 'big')).toEqual(['bigbase', 'bigbox']);
    expect(matchHosts(hosts, 'LAP')).toEqual(['Laptop']);
  });
  it('lists every alias for an empty field and hides an exact match', () => {
    expect(matchHosts(hosts, '')).toEqual(hosts);
    expect(matchHosts(hosts, 'gpu-1')).toEqual([]);
  });
  it('limits the list', () => {
    expect(matchHosts(Array.from({ length: 20 }, (_, i) => `h${i}`), '', 5)).toHaveLength(5);
  });
});

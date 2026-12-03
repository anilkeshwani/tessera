import { describe, expect, it } from 'vitest';
import { isSafeExternalUrl, openExternalUrl } from '../../src/core/urls';

describe('external URL allowlist', () => {
  it('accepts http, https and mailto only', () => {
    for (const ok of ['http://a.test', 'HTTPS://a.test/x?y=1', ' mailto:a@b.test ']) expect(isSafeExternalUrl(ok)).toBe(true);
    for (const bad of ['javascript:alert(1)', 'JAVASCRIPT:alert(1)', 'java\tscript:alert(1)', 'data:text/html,x', 'file:///etc/passwd', 'vbscript:x', 'tessera://open', 'smb://host/share', 'Note', '']) {
      expect(isSafeExternalUrl(bad)).toBe(false);
    }
  });

  it('opens only allowed URLs', () => {
    const opened: string[] = [];
    const win = { open: (u: string) => void opened.push(u) } as unknown as Window;
    expect(openExternalUrl('javascript:alert(1)', win)).toBe(false);
    expect(openExternalUrl('//a.test/x', win)).toBe(true);
    expect(openExternalUrl('https://a.test', win)).toBe(true);
    expect(opened).toEqual(['https://a.test/x', 'https://a.test']);
  });
});

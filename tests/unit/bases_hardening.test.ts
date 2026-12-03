import { describe, expect, it } from 'vitest';
import { isSafeExternalUrl } from '../../src/features/bases/engine/functions';

describe('bases hardening', () => {
  it('accepts only http, https and mailto as external links', () => {
    for (const ok of ['http://a.test', 'HTTPS://a.test/x', ' mailto:a@b.test']) expect(isSafeExternalUrl(ok)).toBe(true);
    for (const bad of ['javascript:alert(1)', 'JaVaScRiPt://x%0aalert(1)', 'data:text/html,<script>1</script>', 'file:///etc/passwd', 'vbscript:x', 'note', '']) {
      expect(isSafeExternalUrl(bad)).toBe(false);
    }
  });
});

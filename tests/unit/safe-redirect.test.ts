import { describe, expect, it } from 'vitest';
import { safeRedirectPath } from '@/lib/safe-redirect';

describe('safeRedirectPath', () => {
  it('keeps same-site paths, including query and hash', () => {
    expect(safeRedirectPath('/episode/123?tab=chat#x')).toBe('/episode/123?tab=chat#x');
  });

  it('falls back for empty values', () => {
    expect(safeRedirectPath(null)).toBe('/dashboard');
    expect(safeRedirectPath('')).toBe('/dashboard');
  });

  it.each([
    'javascript:alert(document.cookie)',
    'https://evil.com',
    '//evil.com',
    '/\\evil.com',
    '/\t/evil.com',
    '/\n/evil.com',
    'data:text/html,<script>alert(1)</script>',
    'evil.com',
  ])('rejects %j', (value) => {
    expect(safeRedirectPath(value)).toBe('/dashboard');
  });
});

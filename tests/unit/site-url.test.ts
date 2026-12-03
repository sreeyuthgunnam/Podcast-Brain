import { afterEach, describe, expect, it } from 'vitest';
import { getSiteUrl } from '@/lib/site-url';

const KEYS = ['NEXT_PUBLIC_APP_URL', 'VERCEL', 'VERCEL_PROJECT_PRODUCTION_URL'] as const;
const original = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));

function setEnv(values: Partial<Record<(typeof KEYS)[number], string>>) {
  for (const key of KEYS) delete process.env[key];
  Object.assign(process.env, values);
}

afterEach(() => setEnv(original as Record<string, string>));

describe('getSiteUrl', () => {
  it('ignores a localhost value on Vercel', () => {
    setEnv({
      NEXT_PUBLIC_APP_URL: 'http://localhost:3000',
      VERCEL: '1',
      VERCEL_PROJECT_PRODUCTION_URL: 'podcast-brain.vercel.app',
    });
    expect(getSiteUrl()).toBe('https://podcast-brain.vercel.app');
  });

  it('keeps localhost for local development', () => {
    setEnv({ NEXT_PUBLIC_APP_URL: 'http://localhost:3000' });
    expect(getSiteUrl()).toBe('http://localhost:3000');
  });

  it('strips trailing slashes', () => {
    setEnv({ NEXT_PUBLIC_APP_URL: 'https://example.com/' });
    expect(getSiteUrl()).toBe('https://example.com');
  });
});

import { afterEach, describe, expect, it } from 'vitest';
import { getServerEnv, isWebhookEnabled, resetServerEnvCache } from '@/lib/env';

const snapshot = { ...process.env };

afterEach(() => {
  process.env = { ...snapshot };
  resetServerEnvCache();
});

function baseEnv() {
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://abc.supabase.co';
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon';
  process.env.OPENAI_API_KEY = 'sk-test';
  process.env.ASSEMBLYAI_API_KEY = 'aai-test';
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  delete process.env.ASSEMBLYAI_WEBHOOK_SECRET;
}

describe('getServerEnv', () => {
  it('names the missing variable', () => {
    baseEnv();
    delete process.env.OPENAI_API_KEY;
    expect(() => getServerEnv()).toThrow(/OPENAI_API_KEY/);
  });

  it('treats blank values as missing', () => {
    baseEnv();
    process.env.ASSEMBLYAI_API_KEY = '   ';
    expect(() => getServerEnv()).toThrow(/ASSEMBLYAI_API_KEY/);
  });

  it('rejects a short webhook secret', () => {
    baseEnv();
    process.env.ASSEMBLYAI_WEBHOOK_SECRET = 'too-short';
    expect(() => getServerEnv()).toThrow(/ASSEMBLYAI_WEBHOOK_SECRET/);
  });
});

describe('isWebhookEnabled', () => {
  it('needs both the service role key and the secret', () => {
    baseEnv();
    expect(isWebhookEnabled()).toBe(false);
    process.env.ASSEMBLYAI_WEBHOOK_SECRET = 'x'.repeat(40);
    expect(isWebhookEnabled()).toBe(false);
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'service';
    expect(isWebhookEnabled()).toBe(true);
  });
});

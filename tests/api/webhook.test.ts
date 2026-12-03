import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeSupabase, PODCAST_ID } from '../helpers/fake-supabase';
import { resetServerEnvCache } from '@/lib/env';

const state = vi.hoisted(() => ({ db: null as unknown, sync: vi.fn(async () => true) }));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => state.db }));
vi.mock('@/lib/pipeline', () => ({
  PIPELINE_COLUMNS: 'id, status, updated_at, transcription_job_id, transcript',
  syncPodcast: state.sync,
}));

import { POST as webhook } from '@/app/api/webhooks/assemblyai/route';

const SECRET = 's'.repeat(40);
const snapshot = { ...process.env };

function request(body: unknown, secret?: string) {
  return new Request('http://localhost/api/webhooks/assemblyai', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(secret ? { 'x-podcast-brain-webhook-secret': secret } : {}),
    },
    body: JSON.stringify(body),
  });
}

describe('POST /api/webhooks/assemblyai', () => {
  beforeEach(() => {
    Object.assign(process.env, {
      NEXT_PUBLIC_SUPABASE_URL: 'https://abc.supabase.co',
      NEXT_PUBLIC_SUPABASE_ANON_KEY: 'anon',
      OPENAI_API_KEY: 'sk',
      ASSEMBLYAI_API_KEY: 'aai',
      SUPABASE_SERVICE_ROLE_KEY: 'service',
      ASSEMBLYAI_WEBHOOK_SECRET: SECRET,
    });
    resetServerEnvCache();
    state.sync.mockClear();
    state.db = createFakeSupabase(() => ({
      data: { id: PODCAST_ID, status: 'transcribing', transcription_job_id: 'job_1' },
    }));
  });

  afterEach(() => {
    process.env = { ...snapshot };
    resetServerEnvCache();
  });

  it('is disabled unless configured', async () => {
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    const res = await webhook(request({ transcript_id: 'job_1', status: 'completed' }, SECRET) as never);
    expect(res.status).toBe(404);
  });

  it('rejects a missing or wrong secret', async () => {
    expect((await webhook(request({ transcript_id: 'job_1', status: 'completed' }) as never)).status).toBe(401);
    expect((await webhook(request({ transcript_id: 'job_1', status: 'completed' }, 'x'.repeat(40)) as never)).status).toBe(401);
    expect(state.sync).not.toHaveBeenCalled();
  });

  it('syncs the podcast that owns the job', async () => {
    const res = await webhook(request({ transcript_id: 'job_1', status: 'completed' }, SECRET) as never);
    expect(res.status).toBe(200);
    expect(state.sync).toHaveBeenCalledTimes(1);
  });

  it('ignores unknown jobs', async () => {
    state.db = createFakeSupabase(() => ({ data: null }));
    const res = await webhook(request({ transcript_id: 'job_x', status: 'completed' }, SECRET) as never);
    expect(res.status).toBe(200);
    expect(state.sync).not.toHaveBeenCalled();
  });
});

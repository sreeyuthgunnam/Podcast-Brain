import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeSupabase, jsonRequest, kind, op, PODCAST_ID, USER_ID } from '../helpers/fake-supabase';

const state = vi.hoisted(() => ({ db: null as unknown, podcast: {} as Record<string, unknown> }));
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => state.db }));
vi.mock('@/lib/assemblyai', () => ({
  submitTranscriptionJob: vi.fn(async () => 'job_123'),
  getTranscriptionJob: vi.fn(),
  deleteTranscriptionJob: vi.fn(),
  WEBHOOK_AUTH_HEADER: 'x-podcast-brain-webhook-secret',
}));
vi.mock('@/lib/openai', () => ({
  generateEmbeddings: vi.fn(),
  generateSummary: vi.fn(),
  extractTopics: vi.fn(),
  generateEmbedding: vi.fn(),
}));

import { POST as transcribe } from '@/app/api/transcribe/route';
import { submitTranscriptionJob } from '@/lib/assemblyai';

function useDb(podcast: Record<string, unknown>, rateLimitOk = true) {
  const db = createFakeSupabase((q) => {
    if (q.table === 'rpc:consume_rate_limit') return { data: rateLimitOk };
    if (q.table === 'storage:createSignedUrl') return { data: { signedUrl: 'https://abc.supabase.co/storage/v1/object/sign/podcast-audio/x?token=t' } };
    if (q.table === 'podcasts' && kind(q) === 'update') return { data: [{ id: PODCAST_ID }] };
    if (q.table === 'podcasts') return { data: podcast };
    return {};
  });
  state.db = db;
  return db;
}

const base = {
  id: PODCAST_ID,
  user_id: USER_ID,
  status: 'uploading',
  updated_at: new Date().toISOString(),
  transcript: null,
  transcription_job_id: null,
  audio_path: `${USER_ID}/1_a.mp3`,
  audio_url: 'https://evil.com/10-hours.mp3',
};

describe('POST /api/transcribe', () => {
  beforeEach(() => vi.mocked(submitTranscriptionJob).mockClear());

  it('submits a signed URL for the stored path, never the stored URL', async () => {
    const db = useDb(base);
    const res = await transcribe(jsonRequest('/api/transcribe', { podcastId: PODCAST_ID }) as never);
    expect(res.status).toBe(202);
    expect(submitTranscriptionJob).toHaveBeenCalledWith(
      expect.stringContaining('/object/sign/podcast-audio/'),
      undefined
    );
    const signed = db.calls.find((q) => q.table === 'storage:createSignedUrl')!;
    expect(op(signed, 'args')![1]).toBe(`${USER_ID}/1_a.mp3`);
    const saved = db.calls.filter((q) => kind(q) === 'update').map((q) => op(q, 'update')![0]);
    expect(saved).toContainEqual(expect.objectContaining({ transcription_job_id: 'job_123' }));
  });

  it('claims the podcast atomically (conditional on its current status)', async () => {
    const db = useDb(base);
    await transcribe(jsonRequest('/api/transcribe', { podcastId: PODCAST_ID }) as never);
    const claim = db.calls.find((q) => kind(q) === 'update' && (op(q, 'update')![0] as { status?: string }).status === 'transcribing')!;
    const eqs = claim.ops.filter(([m]) => m === 'eq').map(([, c, v]) => [c, v]);
    expect(eqs).toContainEqual(['status', 'uploading']);
  });

  it('refuses to re-transcribe a transcribed podcast', async () => {
    useDb({ ...base, status: 'error', transcript: 'text' });
    const res = await transcribe(jsonRequest('/api/transcribe', { podcastId: PODCAST_ID }) as never);
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe('ALREADY_TRANSCRIBED');
    expect(submitTranscriptionJob).not.toHaveBeenCalled();
  });

  it('refuses while a tracked job is running', async () => {
    useDb({ ...base, status: 'transcribing', transcription_job_id: 'job_1' });
    const res = await transcribe(jsonRequest('/api/transcribe', { podcastId: PODCAST_ID }) as never);
    expect(res.status).toBe(409);
  });

  it('respects the daily limit before submitting', async () => {
    useDb(base, false);
    const res = await transcribe(jsonRequest('/api/transcribe', { podcastId: PODCAST_ID }) as never);
    expect(res.status).toBe(429);
    expect(submitTranscriptionJob).not.toHaveBeenCalled();
  });

  it('rejects podcasts whose audio is outside the user folder', async () => {
    useDb({ ...base, audio_path: null, audio_url: 'https://evil.com/10-hours.mp3' });
    const res = await transcribe(jsonRequest('/api/transcribe', { podcastId: PODCAST_ID }) as never);
    expect(res.status).toBe(400);
    expect(submitTranscriptionJob).not.toHaveBeenCalled();
  });
});

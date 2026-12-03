import { describe, expect, it, vi } from 'vitest';
import { createFakeSupabase, jsonRequest, kind, op, PODCAST_ID, type Handler } from '../helpers/fake-supabase';

const state = vi.hoisted(() => ({ db: null as unknown }));
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => state.db }));
vi.mock('@/lib/openai', () => ({
  generateEmbedding: vi.fn(async () => [0.1, 0.2]),
  chatWithContext: vi.fn(async () => 'The answer.'),
}));

import { POST as chat } from '@/app/api/chat/route';
import { chatWithContext } from '@/lib/openai';

const match = {
  chunk_id: 'c1',
  podcast_id: PODCAST_ID,
  podcast_title: 'Ep 1',
  content: 'Speaker A: hello',
  start_time: 61,
  end_time: 90,
  similarity: 0.62,
};

function useDb(overrides: Partial<Record<string, Handler>> = {}) {
  const db = createFakeSupabase((q) => {
    if (overrides[q.table]) return overrides[q.table]!(q);
    if (q.table === 'rpc:consume_rate_limit') return { data: true };
    if (q.table === 'rpc:match_chunks') return { data: [match] };
    if (q.table === 'chat_messages' && kind(q) === 'insert') return { data: [{ id: 'u1', role: 'user' }, { id: 'a1', role: 'assistant' }] };
    if (q.table === 'chat_messages') return { data: [] };
    if (q.table === 'podcasts') return { data: { id: PODCAST_ID } };
    return {};
  });
  state.db = db;
  return db;
}

describe('POST /api/chat', () => {
  it('accepts the "all podcasts" conversation (podcastId: null)', async () => {
    useDb();
    const res = await chat(jsonRequest('/api/chat', { message: 'hi', podcastId: null }) as never);
    expect(res.status).toBe(200);
  });

  it('returns sources in the shape the UI renders', async () => {
    useDb();
    const res = await chat(jsonRequest('/api/chat', { message: 'hi', podcastId: PODCAST_ID }) as never);
    const body = await res.json();
    expect(body.sources[0]).toEqual({
      podcast_id: PODCAST_ID,
      podcast_title: 'Ep 1',
      chunk_content: 'Speaker A: hello',
      start_time: 61,
      similarity: 0.62,
    });
    expect(body.id).toBe('a1');
  });

  it('saves the question and the answer to history', async () => {
    const db = useDb();
    await chat(jsonRequest('/api/chat', { message: 'hi' }) as never);
    const insert = db.calls.find((q) => q.table === 'chat_messages' && kind(q) === 'insert')!;
    const rows = op(insert, 'insert')![0] as { role: string; content: string; podcast_id: unknown }[];
    expect(rows.map((r) => [r.role, r.content])).toEqual([
      ['user', 'hi'],
      ['assistant', 'The answer.'],
    ]);
    expect(rows[0].podcast_id).toBeNull();
  });

  it('stops before calling OpenAI when rate limited', async () => {
    vi.mocked(chatWithContext).mockClear();
    useDb({ 'rpc:consume_rate_limit': () => ({ data: false }) });
    const res = await chat(jsonRequest('/api/chat', { message: 'hi' }) as never);
    expect(res.status).toBe(429);
    expect(chatWithContext).not.toHaveBeenCalled();
  });

  it('fails closed if the rate limiter is missing', async () => {
    useDb({ 'rpc:consume_rate_limit': () => ({ error: { message: 'function does not exist' } }) });
    const res = await chat(jsonRequest('/api/chat', { message: 'hi' }) as never);
    expect(res.status).toBe(503);
  });

  it('does not leak internal errors', async () => {
    useDb({ 'rpc:match_chunks': () => ({ error: { message: 'relation "secret_table" does not exist' } }) });
    const res = await chat(jsonRequest('/api/chat', { message: 'hi' }) as never);
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain('secret_table');
  });
});

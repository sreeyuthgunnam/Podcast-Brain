import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createFakeSupabase,
  jsonRequest,
  kind,
  op,
  OTHER_USER_ID,
  PODCAST_ID,
  USER_ID,
  type Handler,
} from '../helpers/fake-supabase';

const state = vi.hoisted(() => ({ db: null as unknown }));
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => state.db }));

import { POST as createPodcast, GET as listPodcasts } from '@/app/api/podcasts/route';
import { PATCH as patchPodcast, DELETE as deletePodcast } from '@/app/api/podcasts/[id]/route';

function useDb(handler: Handler, user: { id: string } | null = { id: USER_ID }) {
  const db = createFakeSupabase(handler, user);
  state.db = db;
  return db;
}

const params = { params: Promise.resolve({ id: PODCAST_ID }) };

describe('POST /api/podcasts', () => {
  beforeEach(() => {
    useDb((q) => (kind(q) === 'insert' ? { data: { id: PODCAST_ID } } : {}));
  });

  it('requires a signed-in user', async () => {
    useDb(() => ({}), null);
    const res = await createPodcast(jsonRequest('/api/podcasts', {}) as never);
    expect(res.status).toBe(401);
  });

  it("rejects audio in another user's folder", async () => {
    const res = await createPodcast(
      jsonRequest('/api/podcasts', { title: 'x', audio_path: `${OTHER_USER_ID}/1_a.mp3` }) as never
    );
    expect(res.status).toBe(400);
  });

  it('rejects arbitrary audio URLs (old field)', async () => {
    const res = await createPodcast(
      jsonRequest('/api/podcasts', { title: 'x', audio_url: 'https://evil.com/10h.mp3' }) as never
    );
    expect(res.status).toBe(400);
  });

  it('stores the path for audio in the user folder', async () => {
    const db = useDb((q) => (kind(q) === 'insert' ? { data: { id: PODCAST_ID } } : {}));
    const res = await createPodcast(
      jsonRequest('/api/podcasts', { title: 'Ep 1', audio_path: `${USER_ID}/1_a.mp3`, duration: 60 }) as never
    );
    expect(res.status).toBe(201);
    const insert = db.calls.find((q) => kind(q) === 'insert')!;
    expect(op(insert, 'insert')![0]).toMatchObject({
      user_id: USER_ID,
      audio_path: `${USER_ID}/1_a.mp3`,
      audio_url: null,
      status: 'uploading',
    });
  });
});

describe('GET /api/podcasts', () => {
  it('validates pagination and never selects transcripts', async () => {
    const db = useDb(() => ({ data: [], count: 0 }));
    const bad = await listPodcasts(new Request('http://localhost/api/podcasts?limit=abc') as never);
    expect(bad.status).toBe(400);

    const ok = await listPodcasts(new Request('http://localhost/api/podcasts?search=50%25') as never);
    expect(ok.status).toBe(200);
    const query = db.calls[0];
    const columns = String(op(query, 'select')![0]).split(',').map((c) => c.trim());
    expect(columns).not.toContain('transcript');
    expect(columns).not.toContain('*');
    expect(op(query, 'ilike')).toEqual(['title', '%50\\%%']);
  });
});

describe('PATCH /api/podcasts/[id]', () => {
  it('refuses server-owned fields', async () => {
    useDb(() => ({ data: { user_id: USER_ID } }));
    const res = await patchPodcast(
      jsonRequest(`/api/podcasts/${PODCAST_ID}`, { status: 'uploading' }, { method: 'PATCH' }) as never,
      params
    );
    expect(res.status).toBe(400);
  });

  it('updates title only', async () => {
    const db = useDb((q) => (kind(q) === 'update' ? { data: { id: PODCAST_ID } } : { data: { user_id: USER_ID } }));
    const res = await patchPodcast(
      jsonRequest(`/api/podcasts/${PODCAST_ID}`, { title: 'New' }, { method: 'PATCH' }) as never,
      params
    );
    expect(res.status).toBe(200);
    const update = db.calls.find((q) => kind(q) === 'update')!;
    expect(Object.keys(op(update, 'update')![0] as object).sort()).toEqual(['title', 'updated_at']);
  });
});

describe('DELETE /api/podcasts/[id]', () => {
  it('removes the audio file from the private bucket', async () => {
    const db = useDb((q) =>
      q.table === 'podcasts' && kind(q) === 'select'
        ? { data: { user_id: USER_ID, audio_path: `${USER_ID}/1_a.mp3`, audio_url: null } }
        : {}
    );
    const res = await deletePodcast(new Request('http://localhost', { method: 'DELETE' }) as never, params);
    expect(res.status).toBe(200);
    const removal = db.calls.find((q) => q.table === 'storage:remove')!;
    expect(op(removal, 'args')).toEqual(['podcast-audio', [`${USER_ID}/1_a.mp3`]]);
  });

  it("refuses another user's podcast", async () => {
    useDb(() => ({ data: { user_id: OTHER_USER_ID, audio_path: `${OTHER_USER_ID}/a.mp3` } }));
    const res = await deletePodcast(new Request('http://localhost', { method: 'DELETE' }) as never, params);
    expect(res.status).toBe(403);
  });
});

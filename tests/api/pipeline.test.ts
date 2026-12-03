import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeSupabase, kind, op, PODCAST_ID } from '../helpers/fake-supabase';

const background = vi.hoisted(() => ({ tasks: [] as Promise<unknown>[] }));
vi.mock('next/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/server')>()),
  after: (task: () => Promise<unknown>) => {
    background.tasks.push(Promise.resolve().then(task));
  },
}));
vi.mock('@/lib/assemblyai', () => ({
  submitTranscriptionJob: vi.fn(),
  getTranscriptionJob: vi.fn(),
  deleteTranscriptionJob: vi.fn(async () => undefined),
  WEBHOOK_AUTH_HEADER: 'x-podcast-brain-webhook-secret',
}));
vi.mock('@/lib/openai', () => ({
  generateEmbeddings: vi.fn(async (texts: string[]) => texts.map(() => [0.1, 0.2, 0.3])),
  generateSummary: vi.fn(async () => 'A summary.'),
  extractTopics: vi.fn(async () => ['AI']),
  generateEmbedding: vi.fn(),
}));

import { getTranscriptionJob, deleteTranscriptionJob } from '@/lib/assemblyai';
import { syncPodcast } from '@/lib/pipeline';

const transcript = '[00:00] Speaker A: Hello and welcome.\n[00:30] Speaker B: Thanks for having me.';

function podcast(overrides: Record<string, unknown> = {}) {
  return {
    id: PODCAST_ID,
    status: 'transcribing' as const,
    updated_at: new Date().toISOString(),
    transcription_job_id: 'job_1',
    transcript: null,
    ...overrides,
  };
}

function useDb(claimWins = true) {
  return createFakeSupabase((q) => {
    if (q.table === 'podcasts' && kind(q) === 'update') {
      const values = op(q, 'update')![0] as { status?: string };
      const conditional = q.ops.some(([m, c]) => m === 'eq' && c === 'status');
      if (conditional && values.status) return { data: claimWins ? [{ id: PODCAST_ID }] : [] };
      return { data: [{ id: PODCAST_ID }] };
    }
    return { data: [] };
  });
}

async function drain() {
  await Promise.all(background.tasks.splice(0));
}

describe('syncPodcast', () => {
  beforeEach(() => {
    background.tasks.length = 0;
    vi.mocked(deleteTranscriptionJob).mockClear();
  });

  it('does nothing while the job is still running', async () => {
    vi.mocked(getTranscriptionJob).mockResolvedValue({ status: 'processing' });
    const db = useDb();
    expect(await syncPodcast(db as never, podcast())).toBe(false);
    expect(db.calls).toHaveLength(0);
  });

  it('processes a completed job end to end', async () => {
    vi.mocked(getTranscriptionJob).mockResolvedValue({
      status: 'completed',
      transcript,
      plainText: 'Hello and welcome. Thanks for having me.',
      durationSeconds: 42,
    });
    const db = useDb();

    expect(await syncPodcast(db as never, podcast())).toBe(true);
    await drain();

    const updates = db.calls.filter((q) => q.table === 'podcasts' && kind(q) === 'update').map((q) => op(q, 'update')![0] as Record<string, unknown>);
    expect(updates[0]).toMatchObject({ status: 'processing' });
    expect(updates).toContainEqual(expect.objectContaining({ transcript, summary: 'A summary.', topics: ['AI'], duration: 42 }));
    expect(updates[updates.length - 1]).toMatchObject({ status: 'ready', error_message: null });

    const inserted = db.calls.find((q) => q.table === 'podcast_chunks' && kind(q) === 'insert')!;
    const rows = op(inserted, 'insert')![0] as { start_time: number; content: string }[];
    expect(rows[0].start_time).toBe(0);
    expect(rows[0].content).toContain('Speaker A: Hello and welcome.');

    // Old chunks are replaced, and AssemblyAI's copy is deleted afterwards
    expect(db.calls.some((q) => q.table === 'podcast_chunks' && kind(q) === 'delete')).toBe(true);
    expect(deleteTranscriptionJob).toHaveBeenCalledWith('job_1');
  });

  it('does not double-process when another request claimed it first', async () => {
    vi.mocked(getTranscriptionJob).mockResolvedValue({
      status: 'completed',
      transcript,
      plainText: 'x',
      durationSeconds: null,
    });
    const db = useDb(false);
    expect(await syncPodcast(db as never, podcast())).toBe(false);
    await drain();
    expect(db.calls.some((q) => q.table === 'podcast_chunks')).toBe(false);
  });

  it('marks failed jobs with a readable message', async () => {
    vi.mocked(getTranscriptionJob).mockResolvedValue({
      status: 'error',
      error: 'No speech was detected in this audio file.',
    });
    const db = useDb();
    expect(await syncPodcast(db as never, podcast())).toBe(true);
    const updates = db.calls.filter((q) => kind(q) === 'update').map((q) => op(q, 'update')![0]);
    expect(updates).toContainEqual(
      expect.objectContaining({ status: 'error', error_message: 'No speech was detected in this audio file.' })
    );
  });

  it('resumes processing abandoned for more than 5 minutes', async () => {
    const stale = new Date(Date.now() - 6 * 60 * 1000).toISOString();
    const db = createFakeSupabase((q) => {
      if (q.table === 'podcasts' && kind(q) === 'update') return { data: [{ id: PODCAST_ID }] };
      if (q.table === 'podcasts') return { data: { transcript } };
      return { data: [] };
    });
    expect(await syncPodcast(db as never, podcast({ status: 'processing', updated_at: stale, transcript }))).toBe(true);
    await drain();
    expect(db.calls.some((q) => q.table === 'podcast_chunks' && kind(q) === 'insert')).toBe(true);
  });

  it('leaves recent processing alone', async () => {
    const db = useDb();
    expect(await syncPodcast(db as never, podcast({ status: 'processing' }))).toBe(false);
    expect(db.calls).toHaveLength(0);
  });
});

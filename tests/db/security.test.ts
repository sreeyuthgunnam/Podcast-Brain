/**
 * Database security tests: run the real schema, storage and migration files
 * and check what anonymous and signed-in users can and cannot do.
 */

import { beforeAll, describe, expect, it } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { asRole, createDatabase, embedding, migrationFiles, readSql, tryAsRole } from '../helpers/pglite';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const POD_A = 'aaaaaaaa-0000-4000-8000-000000000001';
const POD_B = 'bbbbbbbb-0000-4000-8000-000000000001';

async function seed(db: PGlite) {
  await db.exec(`
    INSERT INTO auth.users (id, email) VALUES ('${A}', 'a@example.com'), ('${B}', 'b@example.com');
    INSERT INTO public.podcasts (id, user_id, title, audio_path, status, transcript) VALUES
      ('${POD_A}', '${A}', 'A pod', '${A}/1_a.mp3', 'ready', 'secret A'),
      ('${POD_B}', '${B}', 'B pod', '${B}/1_b.mp3', 'ready', 'secret B');
    INSERT INTO public.podcast_chunks (podcast_id, content, chunk_index, embedding) VALUES
      ('${POD_A}', 'A chunk', 0, '${embedding(1)}'),
      ('${POD_B}', 'B chunk', 0, '${embedding(1)}');
    INSERT INTO storage.objects (bucket_id, name) VALUES
      ('podcast-audio', '${A}/1_a.mp3'), ('podcast-audio', '${B}/1_b.mp3');
  `);
}

describe.each(['extensions', 'public'] as const)('fresh install (pgvector in %s)', (vectorSchema) => {
  let db: PGlite;

  beforeAll(async () => {
    db = await createDatabase(vectorSchema);
    await db.exec(readSql('supabase/schema.sql'));
    await db.exec(readSql('supabase/storage.sql'));
    // Migrations must be safe to run on top of a fresh install, twice
    for (let i = 0; i < 2; i++) {
      for (const file of migrationFiles()) await db.exec(readSql(file));
    }
    await seed(db);
  });

  it('creates a profile for new users', async () => {
    const { rows } = await db.query(`SELECT id FROM public.profiles ORDER BY id`);
    expect(rows).toHaveLength(2);
  });

  describe('vector search', () => {
    it('cannot be called anonymously', async () => {
      const result = await tryAsRole(db, 'anon', null, `SELECT * FROM public.match_chunks($1::vector, 0, 100, NULL)`, [embedding(1)]);
      expect(result.error).toMatch(/permission denied/);
    });

    it("only returns the caller's own chunks", async () => {
      const { rows } = await asRole(db, 'authenticated', A,
        `SELECT podcast_title, content FROM public.match_chunks($1::vector, 0, 100, NULL)`, [embedding(1)]);
      expect(rows).toEqual([{ podcast_title: 'A pod', content: 'A chunk' }]);
    });

    it("ignores another user's podcast id", async () => {
      const { rows } = await asRole(db, 'authenticated', A,
        `SELECT * FROM public.match_chunks($1::vector, 0, 100, $2)`, [embedding(1), POD_B]);
      expect(rows).toHaveLength(0);
    });

    it('applies the similarity threshold', async () => {
      const { rows } = await asRole(db, 'authenticated', A,
        `SELECT * FROM public.match_chunks($1::vector, 0.9999, 5, NULL)`, [embedding(-1)]);
      expect(rows).toHaveLength(0);
    });
  });

  describe('podcasts', () => {
    it("hides other users' podcasts", async () => {
      const { rows } = await asRole(db, 'authenticated', A, `SELECT title FROM public.podcasts`);
      expect(rows).toEqual([{ title: 'A pod' }]);
    });

    it("cannot point a podcast at another user's audio", async () => {
      const result = await tryAsRole(db, 'authenticated', A,
        `UPDATE public.podcasts SET audio_path = '${B}/1_b.mp3' WHERE id = '${POD_A}'`);
      expect(result.error).toMatch(/podcasts_audio_path_owner/);
    });

    it('caps transcript size', async () => {
      const result = await tryAsRole(db, 'authenticated', A,
        `UPDATE public.podcasts SET transcript = repeat('x', 1500001) WHERE id = '${POD_A}'`);
      expect(result.error).toMatch(/podcasts_transcript_length/);
    });

    it('keeps updated_at current via trigger', async () => {
      await db.exec(`UPDATE public.podcasts SET updated_at = '2000-01-01' WHERE id = '${POD_A}'`);
      await db.exec(`UPDATE public.podcasts SET title = 'A pod' WHERE id = '${POD_A}'`);
      const { rows } = await db.query<{ year: number }>(`SELECT extract(year FROM updated_at)::int AS year FROM public.podcasts WHERE id = '${POD_A}'`);
      expect(rows[0].year).toBeGreaterThan(2000);
    });

    it('allows each AssemblyAI job to belong to one podcast only', async () => {
      await db.exec(`UPDATE public.podcasts SET transcription_job_id = 'job_1' WHERE id = '${POD_A}'`);
      const result = await tryAsRole(db, 'authenticated', B,
        `UPDATE public.podcasts SET transcription_job_id = 'job_1' WHERE id = '${POD_B}'`);
      expect(result.error).toMatch(/duplicate key/);
    });
  });

  describe('chat history', () => {
    it("cannot attach messages to another user's podcast", async () => {
      const result = await tryAsRole(db, 'authenticated', A,
        `INSERT INTO public.chat_messages (user_id, podcast_id, role, content) VALUES ('${A}', '${POD_B}', 'user', 'hi')`);
      expect(result.error).toMatch(/row-level security/);
    });

    it('stores and clears own messages', async () => {
      await asRole(db, 'authenticated', A,
        `INSERT INTO public.chat_messages (user_id, podcast_id, role, content) VALUES ('${A}', '${POD_A}', 'user', 'hi')`);
      const { rows } = await asRole(db, 'authenticated', B, `SELECT * FROM public.chat_messages`);
      expect(rows).toHaveLength(0);
      await asRole(db, 'authenticated', A, `DELETE FROM public.chat_messages WHERE podcast_id = '${POD_A}'`);
      const after = await db.query(`SELECT * FROM public.chat_messages`);
      expect(after.rows).toHaveLength(0);
    });
  });

  describe('rate limits', () => {
    it('allows 5 transcriptions per user per day', async () => {
      let allowed = 0;
      for (let i = 0; i < 7; i++) {
        const { rows } = await asRole<{ ok: boolean }>(db, 'authenticated', A, `SELECT public.consume_rate_limit('transcribe') AS ok`);
        if (rows[0].ok) allowed++;
      }
      expect(allowed).toBe(5);
      const other = await asRole<{ ok: boolean }>(db, 'authenticated', B, `SELECT public.consume_rate_limit('transcribe') AS ok`);
      expect(other.rows[0].ok).toBe(true);
    });

    it('cannot be bypassed or read by clients', async () => {
      expect((await tryAsRole(db, 'anon', null, `SELECT public.consume_rate_limit('chat')`)).error).toMatch(/permission denied/);
      expect((await tryAsRole(db, 'authenticated', A, `DELETE FROM public.api_usage`)).error).toMatch(/permission denied/);
      expect((await tryAsRole(db, 'authenticated', A, `SELECT * FROM public.api_usage`)).error).toMatch(/permission denied/);
      const unknown = await asRole<{ ok: boolean }>(db, 'authenticated', A, `SELECT public.consume_rate_limit('anything') AS ok`);
      expect(unknown.rows[0].ok).toBe(false);
    });
  });

  describe('storage', () => {
    it('keeps the audio bucket private at 50 MB', async () => {
      const { rows } = await db.query(`SELECT public, file_size_limit FROM storage.buckets WHERE id = 'podcast-audio'`);
      expect(rows[0]).toEqual({ public: false, file_size_limit: 52428800 });
    });

    it('does not let anonymous users list files', async () => {
      const { rows } = await asRole(db, 'anon', null, `SELECT name FROM storage.objects`);
      expect(rows).toHaveLength(0);
    });

    it("limits users to their own folder", async () => {
      const { rows } = await asRole(db, 'authenticated', A, `SELECT name FROM storage.objects`);
      expect(rows).toEqual([{ name: `${A}/1_a.mp3` }]);
      const intrusion = await tryAsRole(db, 'authenticated', A,
        `INSERT INTO storage.objects (bucket_id, name) VALUES ('podcast-audio', '${B}/x.mp3')`);
      expect(intrusion.error).toMatch(/row-level security/);
      const removed = await asRole(db, 'authenticated', A,
        `DELETE FROM storage.objects WHERE name = '${B}/1_b.mp3' RETURNING name`);
      expect(removed.rows).toHaveLength(0);
    });
  });
});

describe('upgrading a database built from the old setup scripts', () => {
  it('closes the transcript leak and the public bucket', async () => {
    const db = await createDatabase('public');
    await db.exec(readSql('supabase/schema.sql'));

    // Recreate the vulnerable objects the old scripts installed
    await db.exec(`
      DROP FUNCTION public.match_chunks(vector, double precision, integer, uuid);
      CREATE FUNCTION public.match_chunks(query_embedding vector(1536), match_count int DEFAULT 5,
        filter_user_id uuid DEFAULT NULL, filter_podcast_id uuid DEFAULT NULL)
      RETURNS TABLE (content text) LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
      BEGIN
        RETURN QUERY SELECT pc.content FROM public.podcast_chunks pc
        JOIN public.podcasts p ON p.id = pc.podcast_id
        WHERE (filter_user_id IS NULL OR p.user_id = filter_user_id)
        ORDER BY pc.embedding <=> query_embedding LIMIT match_count;
      END; $$;
      GRANT EXECUTE ON FUNCTION public.match_chunks(vector, int, uuid, uuid) TO anon;
      INSERT INTO storage.buckets (id, name, public) VALUES ('podcast-audio', 'podcast-audio', true);
      CREATE POLICY "Anyone can read audio files" ON storage.objects FOR SELECT USING (bucket_id = 'podcast-audio');
    `);
    await seed(db);

    const before = await asRole(db, 'anon', null, `SELECT content FROM public.match_chunks($1::vector, 100, NULL, NULL)`, [embedding(1)]);
    expect(before.rows).toHaveLength(2); // the original vulnerability

    for (const file of migrationFiles()) await db.exec(readSql(file));

    const leak = await tryAsRole(db, 'anon', null, `SELECT * FROM public.match_chunks($1::vector, 0, 100, NULL)`, [embedding(1)]);
    expect(leak.error).toMatch(/permission denied/);
    const listing = await asRole(db, 'anon', null, `SELECT name FROM storage.objects`);
    expect(listing.rows).toHaveLength(0);
  });
});

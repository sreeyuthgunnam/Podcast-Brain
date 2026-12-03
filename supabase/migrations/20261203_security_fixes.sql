-- ============================================
-- PODCAST BRAIN - SECURITY FIX MIGRATION (2026-12-03)
-- ============================================
-- Run this ONCE in the Supabase SQL Editor for an existing project,
-- BEFORE deploying the app version that ships with it.
-- It is idempotent: running it again is harmless.
--
-- What it fixes:
--   1. match_chunks / get_podcast_with_stats were SECURITY DEFINER and trusted
--      a caller-supplied user id, so anyone with the public anon key could read
--      every user's transcripts. They are replaced by a SECURITY INVOKER
--      function that always filters on auth.uid().
--   2. The audio bucket was public and listable by anonymous users.
--      It becomes private; the app now uses short-lived signed URLs.
--   3. Adds podcasts.audio_path so the app stops trusting arbitrary audio URLs
--      (and can actually delete audio files when a podcast is deleted).
--   4. Adds per-user rate limits for the paid APIs (AssemblyAI / OpenAI).
--   5. Removes the IVFFlat index that was built on an empty table and caused
--      filtered vector searches to miss results.
-- ============================================

BEGIN;

-- --------------------------------------------
-- 1. Drop every overload of the insecure search/stat functions
-- --------------------------------------------
DO $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname IN ('match_chunks', 'match_podcast_chunks', 'get_podcast_with_stats')
  LOOP
    EXECUTE format('DROP FUNCTION %s', r.sig);
  END LOOP;
END $$;

-- Secure vector search: runs with the caller's permissions (RLS applies)
-- and only ever returns the signed-in user's own chunks.
CREATE OR REPLACE FUNCTION public.match_chunks(
  query_embedding vector(1536),
  match_threshold double precision DEFAULT 0.3,
  match_count integer DEFAULT 5,
  filter_podcast_id uuid DEFAULT NULL
)
RETURNS TABLE (
  chunk_id uuid,
  podcast_id uuid,
  podcast_title text,
  content text,
  start_time real,
  end_time real,
  similarity double precision
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public, extensions
AS $$
  SELECT
    pc.id,
    pc.podcast_id,
    p.title,
    pc.content,
    pc.start_time::real,
    pc.end_time::real,
    (1 - (pc.embedding <=> query_embedding))::double precision
  FROM public.podcast_chunks pc
  JOIN public.podcasts p ON p.id = pc.podcast_id
  WHERE p.user_id = auth.uid()
    AND (filter_podcast_id IS NULL OR pc.podcast_id = filter_podcast_id)
    AND pc.embedding IS NOT NULL
    AND 1 - (pc.embedding <=> query_embedding) > match_threshold
  ORDER BY pc.embedding <=> query_embedding
  LIMIT LEAST(GREATEST(match_count, 1), 20);
$$;

REVOKE ALL ON FUNCTION public.match_chunks(vector, double precision, integer, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.match_chunks(vector, double precision, integer, uuid) TO authenticated;

-- The IVFFlat index was created on an empty table (lists = 100), and with
-- probes = 1 it scanned ~1% of rows before the per-user filter, so searches
-- often returned nothing. An exact scan is correct and fast at this size.
-- (If the table grows past ~100k chunks, add an HNSW index instead.)
DROP INDEX IF EXISTS public.idx_podcast_chunks_embedding;

-- --------------------------------------------
-- 2. Signup trigger: pin search_path on the SECURITY DEFINER function
-- --------------------------------------------
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = 'handle_new_user'
  ) THEN
    ALTER FUNCTION public.handle_new_user() SET search_path = public;
  END IF;
END $$;

-- --------------------------------------------
-- 3. Podcasts: store the storage path, add size limits
-- --------------------------------------------
ALTER TABLE public.podcasts ADD COLUMN IF NOT EXISTS audio_path text;
ALTER TABLE public.podcasts ALTER COLUMN audio_url DROP NOT NULL;

-- Backfill audio_path for podcasts uploaded before this migration
UPDATE public.podcasts
SET audio_path = substring(audio_url FROM '/storage/v1/object/(?:public|sign|authenticated)/podcast-audio/([^?]+)')
WHERE audio_path IS NULL
  AND audio_url IS NOT NULL;

-- Users can write their own rows directly through the Supabase REST API,
-- so these limits are enforced in the database, not only in the API routes.
ALTER TABLE public.podcasts DROP CONSTRAINT IF EXISTS podcasts_audio_path_owner;
ALTER TABLE public.podcasts ADD CONSTRAINT podcasts_audio_path_owner
  CHECK (audio_path IS NULL OR split_part(audio_path, '/', 1) = user_id::text) NOT VALID;

ALTER TABLE public.podcasts DROP CONSTRAINT IF EXISTS podcasts_title_length;
ALTER TABLE public.podcasts ADD CONSTRAINT podcasts_title_length
  CHECK (char_length(title) <= 255) NOT VALID;

ALTER TABLE public.podcasts DROP CONSTRAINT IF EXISTS podcasts_description_length;
ALTER TABLE public.podcasts ADD CONSTRAINT podcasts_description_length
  CHECK (description IS NULL OR char_length(description) <= 5000) NOT VALID;

ALTER TABLE public.podcasts DROP CONSTRAINT IF EXISTS podcasts_transcript_length;
ALTER TABLE public.podcasts ADD CONSTRAINT podcasts_transcript_length
  CHECK (transcript IS NULL OR char_length(transcript) <= 1500000) NOT VALID;

-- --------------------------------------------
-- 4. Per-user rate limits for paid API calls
-- --------------------------------------------
CREATE TABLE IF NOT EXISTS public.api_usage (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  action text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_api_usage_user_action_time
  ON public.api_usage (user_id, action, created_at DESC);

-- RLS on with no policies: clients cannot read, insert, or delete rows.
-- Only consume_rate_limit() below (SECURITY DEFINER) touches this table.
ALTER TABLE public.api_usage ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.api_usage FROM anon, authenticated;

-- Limits live here (not in parameters) so calling this function directly
-- cannot raise them. Returns true if the call is allowed and records it.
CREATE OR REPLACE FUNCTION public.consume_rate_limit(p_action text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user uuid := auth.uid();
  v_limits integer[][];
  v_pair integer[];
  v_count integer;
BEGIN
  IF v_user IS NULL THEN
    RETURN false;
  END IF;

  -- {max calls, window in seconds}
  IF p_action = 'transcribe' THEN
    v_limits := ARRAY[[5, 86400]];
  ELSIF p_action = 'index' THEN
    v_limits := ARRAY[[20, 86400]];
  ELSIF p_action = 'chat' THEN
    v_limits := ARRAY[[20, 300], [300, 86400]];
  ELSE
    RETURN false;
  END IF;

  -- Serialize concurrent calls for the same user + action
  PERFORM pg_advisory_xact_lock(hashtext(v_user::text || ':' || p_action));

  FOREACH v_pair SLICE 1 IN ARRAY v_limits LOOP
    SELECT count(*) INTO v_count
    FROM public.api_usage
    WHERE user_id = v_user
      AND action = p_action
      AND created_at > now() - make_interval(secs => v_pair[2]);

    IF v_count >= v_pair[1] THEN
      RETURN false;
    END IF;
  END LOOP;

  INSERT INTO public.api_usage (user_id, action) VALUES (v_user, p_action);

  -- Keep the table small
  DELETE FROM public.api_usage
  WHERE user_id = v_user AND created_at < now() - interval '2 days';

  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.consume_rate_limit(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.consume_rate_limit(text) TO authenticated;

-- --------------------------------------------
-- 5. Storage: private audio bucket, owner-only access
-- --------------------------------------------
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'podcast-audio',
  'podcast-audio',
  false,
  104857600, -- 100MB
  ARRAY[
    'audio/mpeg', 'audio/mp3',
    'audio/wav', 'audio/wave', 'audio/x-wav',
    'audio/mp4', 'audio/x-m4a',
    'audio/ogg', 'audio/webm'
  ]
)
ON CONFLICT (id) DO UPDATE SET
  public = false,
  file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types;

-- Legacy bucket from older setup scripts (not used by the app): make private
UPDATE storage.buckets SET public = false WHERE id = 'podcasts';

-- Remove the public-read policies from the old setup docs/scripts
DROP POLICY IF EXISTS "Anyone can read audio files" ON storage.objects;
DROP POLICY IF EXISTS "Anyone can view podcast audio" ON storage.objects;
DROP POLICY IF EXISTS "Users can upload their own audio files" ON storage.objects;
DROP POLICY IF EXISTS "Users can delete their own audio files" ON storage.objects;

DROP POLICY IF EXISTS "podcast-audio: owner can read" ON storage.objects;
DROP POLICY IF EXISTS "podcast-audio: owner can upload" ON storage.objects;
DROP POLICY IF EXISTS "podcast-audio: owner can delete" ON storage.objects;

CREATE POLICY "podcast-audio: owner can read"
  ON storage.objects FOR SELECT
  TO authenticated
  USING (
    bucket_id = 'podcast-audio'
    AND (storage.foldername(name))[1] = auth.uid()::text
  );

-- Max 100 files per user so one account cannot fill the storage quota
CREATE POLICY "podcast-audio: owner can upload"
  ON storage.objects FOR INSERT
  TO authenticated
  WITH CHECK (
    bucket_id = 'podcast-audio'
    AND (storage.foldername(name))[1] = auth.uid()::text
    AND (
      SELECT count(*) FROM storage.objects o
      WHERE o.bucket_id = 'podcast-audio'
        AND (storage.foldername(o.name))[1] = auth.uid()::text
    ) < 100
  );

CREATE POLICY "podcast-audio: owner can delete"
  ON storage.objects FOR DELETE
  TO authenticated
  USING (
    bucket_id = 'podcast-audio'
    AND (storage.foldername(name))[1] = auth.uid()::text
  );

COMMIT;

-- ============================================
-- VERIFY (read the output after running)
-- ============================================
-- Both buckets should show public = false
SELECT id, public FROM storage.buckets;

-- Every remaining storage policy should be scoped to the owner's folder.
-- If you see any other policy with qual = (bucket_id = 'podcast-audio')
-- and no auth.uid() check (e.g. one created in the dashboard), drop it.
SELECT policyname, roles, cmd, qual
FROM pg_policies
WHERE schemaname = 'storage' AND tablename = 'objects'
ORDER BY policyname;

-- Should list match_chunks (prosecdef = false) and consume_rate_limit,
-- and no get_podcast_with_stats
SELECT proname, prosecdef, pg_get_function_arguments(oid) AS args
FROM pg_proc
WHERE pronamespace = 'public'::regnamespace
ORDER BY proname;

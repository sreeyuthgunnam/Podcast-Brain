-- ============================================
-- PODCAST BRAIN - PRODUCTION PIPELINE MIGRATION
-- ============================================
-- Run once in the Supabase SQL Editor, AFTER 20261203_security_fixes.sql
-- and BEFORE deploying the matching app version. Idempotent.
--
-- What it does:
--   1. Tracks the AssemblyAI job per podcast, so transcription runs in the
--      background instead of inside one long HTTP request.
--   2. Makes sure podcasts.updated_at is maintained by a trigger (older setup
--      scripts never created it); stuck-job recovery relies on it.
--   3. Chat history is now saved: tightens chat_messages so a message can
--      only reference the author's own podcast, and caps message size.
--   4. Lowers the audio bucket limit to 50 MB, the Supabase Free plan maximum.
-- ============================================

BEGIN;

-- --------------------------------------------
-- 1. AssemblyAI job tracking
-- --------------------------------------------
ALTER TABLE public.podcasts ADD COLUMN IF NOT EXISTS transcription_job_id text;

CREATE UNIQUE INDEX IF NOT EXISTS idx_podcasts_transcription_job_id
  ON public.podcasts (transcription_job_id)
  WHERE transcription_job_id IS NOT NULL;

ALTER TABLE public.podcasts DROP CONSTRAINT IF EXISTS podcasts_transcription_job_id_format;
ALTER TABLE public.podcasts ADD CONSTRAINT podcasts_transcription_job_id_format
  CHECK (transcription_job_id IS NULL OR transcription_job_id ~ '^[A-Za-z0-9_-]{1,100}$') NOT VALID;

-- In-flight podcasts are looked up on every status sync
CREATE INDEX IF NOT EXISTS idx_podcasts_user_status ON public.podcasts (user_id, status);

-- --------------------------------------------
-- 2. updated_at trigger
-- --------------------------------------------
CREATE OR REPLACE FUNCTION public.update_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS update_podcasts_updated_at ON public.podcasts;
CREATE TRIGGER update_podcasts_updated_at
  BEFORE UPDATE ON public.podcasts
  FOR EACH ROW
  EXECUTE FUNCTION public.update_updated_at();

-- --------------------------------------------
-- 3. Chat history
-- --------------------------------------------
DROP POLICY IF EXISTS "Users can create chat messages" ON public.chat_messages;
DROP POLICY IF EXISTS "Users can insert their own messages" ON public.chat_messages;
CREATE POLICY "Users can create chat messages"
  ON public.chat_messages
  FOR INSERT
  WITH CHECK (
    auth.uid() = user_id
    AND (
      podcast_id IS NULL
      OR EXISTS (
        SELECT 1 FROM public.podcasts
        WHERE podcasts.id = chat_messages.podcast_id
          AND podcasts.user_id = auth.uid()
      )
    )
  );

-- Users can clear their own history (older setups may lack this policy)
DROP POLICY IF EXISTS "Users can delete own chat messages" ON public.chat_messages;
CREATE POLICY "Users can delete own chat messages"
  ON public.chat_messages
  FOR DELETE
  USING (auth.uid() = user_id);

ALTER TABLE public.chat_messages DROP CONSTRAINT IF EXISTS chat_messages_content_length;
ALTER TABLE public.chat_messages ADD CONSTRAINT chat_messages_content_length
  CHECK (char_length(content) <= 20000) NOT VALID;

CREATE INDEX IF NOT EXISTS idx_chat_messages_user_podcast
  ON public.chat_messages (user_id, podcast_id, created_at DESC);

-- --------------------------------------------
-- 4. Storage: 50 MB per file (Supabase Free plan maximum).
--    On the Pro plan you can raise this together with NEXT_PUBLIC_MAX_UPLOAD_MB.
-- --------------------------------------------
UPDATE storage.buckets
SET file_size_limit = 52428800
WHERE id = 'podcast-audio';

COMMIT;

-- ============================================
-- VERIFY
-- ============================================
SELECT column_name FROM information_schema.columns
WHERE table_schema = 'public' AND table_name = 'podcasts'
  AND column_name IN ('audio_path', 'transcription_job_id');

SELECT id, public, file_size_limit FROM storage.buckets WHERE id = 'podcast-audio';

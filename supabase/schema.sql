-- ============================================
-- PODCAST BRAIN - SUPABASE DATABASE SCHEMA
-- ============================================
-- Run this entire script in the Supabase SQL Editor
-- https://supabase.com/dashboard/project/YOUR_PROJECT/sql
-- 
-- This script is IDEMPOTENT - safe to run multiple times
-- ============================================

-- ============================================
-- 1. ENABLE EXTENSIONS
-- ============================================

-- Enable pgvector for storing and searching embeddings
CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA extensions;

-- ============================================
-- 2. CREATE TABLES (IF NOT EXISTS)
-- ============================================

-- ---------------------------------------------
-- PROFILES TABLE
-- Extends Supabase auth.users with additional profile data
-- ---------------------------------------------
CREATE TABLE IF NOT EXISTS public.profiles (
  id UUID REFERENCES auth.users(id) ON DELETE CASCADE PRIMARY KEY,
  email TEXT NOT NULL,
  full_name TEXT,
  avatar_url TEXT,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW() NOT NULL,
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW() NOT NULL
);

-- Add comment for documentation
COMMENT ON TABLE public.profiles IS 'User profiles extending Supabase auth.users';

-- ---------------------------------------------
-- PODCASTS TABLE
-- Main podcast/episode entity
-- ---------------------------------------------
CREATE TABLE IF NOT EXISTS public.podcasts (
  id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  user_id UUID REFERENCES public.profiles(id) ON DELETE CASCADE NOT NULL,
  title TEXT NOT NULL,
  description TEXT,
  audio_url TEXT, -- Legacy public URL; new uploads use audio_path
  audio_path TEXT, -- Path in the private 'podcast-audio' bucket: {user_id}/{file}
  transcription_job_id TEXT, -- AssemblyAI transcript id while/after transcribing
  source_url TEXT,
  duration INTEGER, -- Duration in seconds
  transcript TEXT,
  summary TEXT,
  topics TEXT[] DEFAULT '{}',
  status TEXT DEFAULT 'uploading' NOT NULL,
  error_message TEXT,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW() NOT NULL,
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW() NOT NULL,

  -- Validate status values
  CONSTRAINT valid_status CHECK (status IN ('uploading', 'transcribing', 'processing', 'ready', 'error')),
  -- Users can write their own rows directly through the REST API,
  -- so these limits live in the database, not only in the API routes
  CONSTRAINT podcasts_audio_path_owner CHECK (audio_path IS NULL OR split_part(audio_path, '/', 1) = user_id::text),
  CONSTRAINT podcasts_title_length CHECK (char_length(title) <= 255),
  CONSTRAINT podcasts_description_length CHECK (description IS NULL OR char_length(description) <= 5000),
  CONSTRAINT podcasts_transcript_length CHECK (transcript IS NULL OR char_length(transcript) <= 1500000),
  CONSTRAINT podcasts_transcription_job_id_format CHECK (transcription_job_id IS NULL OR transcription_job_id ~ '^[A-Za-z0-9_-]{1,100}$')
);

COMMENT ON TABLE public.podcasts IS 'Uploaded podcasts and episodes';
COMMENT ON COLUMN public.podcasts.status IS 'Processing status: uploading, transcribing, processing, ready, error';
COMMENT ON COLUMN public.podcasts.duration IS 'Duration in seconds';

-- ---------------------------------------------
-- PODCAST_CHUNKS TABLE
-- Transcript segments with embeddings for RAG
-- ---------------------------------------------
CREATE TABLE IF NOT EXISTS public.podcast_chunks (
  id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  podcast_id UUID REFERENCES public.podcasts(id) ON DELETE CASCADE NOT NULL,
  content TEXT NOT NULL,
  start_time REAL, -- Start time in seconds
  end_time REAL, -- End time in seconds
  chunk_index INTEGER NOT NULL,
  embedding vector(1536), -- OpenAI text-embedding-3-small dimension
  created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW() NOT NULL
);

COMMENT ON TABLE public.podcast_chunks IS 'Transcript chunks with vector embeddings for RAG search';
COMMENT ON COLUMN public.podcast_chunks.embedding IS 'OpenAI text-embedding-3-small vector (1536 dimensions)';

-- ---------------------------------------------
-- CHAT_MESSAGES TABLE
-- Chat history with source citations
-- ---------------------------------------------
CREATE TABLE IF NOT EXISTS public.chat_messages (
  id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  user_id UUID REFERENCES public.profiles(id) ON DELETE CASCADE NOT NULL,
  podcast_id UUID REFERENCES public.podcasts(id) ON DELETE CASCADE, -- NULL = chat across all podcasts
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  sources JSONB, -- Array of ChatSource objects for citations
  created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW() NOT NULL,
  
  -- Validate role values
  CONSTRAINT valid_role CHECK (role IN ('user', 'assistant')),
  CONSTRAINT chat_messages_content_length CHECK (char_length(content) <= 20000)
);

COMMENT ON TABLE public.chat_messages IS 'Chat conversation history with source citations';
COMMENT ON COLUMN public.chat_messages.podcast_id IS 'NULL means chat across all user podcasts';
COMMENT ON COLUMN public.chat_messages.sources IS 'JSON array of source citations for assistant responses';

-- ============================================
-- 3. CREATE INDEXES (IF NOT EXISTS)
-- ============================================

-- Profiles indexes
CREATE INDEX IF NOT EXISTS idx_profiles_email ON public.profiles(email);

-- Podcasts indexes
CREATE INDEX IF NOT EXISTS idx_podcasts_user_id ON public.podcasts(user_id);
CREATE INDEX IF NOT EXISTS idx_podcasts_created_at ON public.podcasts(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_podcasts_status ON public.podcasts(status);
CREATE INDEX IF NOT EXISTS idx_podcasts_user_status ON public.podcasts(user_id, status);
CREATE UNIQUE INDEX IF NOT EXISTS idx_podcasts_transcription_job_id
  ON public.podcasts(transcription_job_id) WHERE transcription_job_id IS NOT NULL;

-- Podcast chunks indexes
CREATE INDEX IF NOT EXISTS idx_podcast_chunks_podcast_id ON public.podcast_chunks(podcast_id);
CREATE INDEX IF NOT EXISTS idx_podcast_chunks_chunk_index ON public.podcast_chunks(podcast_id, chunk_index);

-- No vector index on purpose: an IVFFlat index built on an empty table
-- (lists = 100, probes = 1) scans ~1% of rows before the per-user filter,
-- so searches miss results. An exact scan is correct and fast at this size.
-- If the table grows past ~100k chunks, add an HNSW index:
--   CREATE INDEX ON public.podcast_chunks USING hnsw (embedding vector_cosine_ops);

-- Chat messages indexes
CREATE INDEX IF NOT EXISTS idx_chat_messages_user_id ON public.chat_messages(user_id);
CREATE INDEX IF NOT EXISTS idx_chat_messages_podcast_id ON public.chat_messages(podcast_id);
CREATE INDEX IF NOT EXISTS idx_chat_messages_created_at ON public.chat_messages(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_chat_messages_user_podcast ON public.chat_messages(user_id, podcast_id, created_at DESC);

-- ============================================
-- 4. ENABLE ROW LEVEL SECURITY (RLS)
-- ============================================

ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.podcasts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.podcast_chunks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.chat_messages ENABLE ROW LEVEL SECURITY;

-- ============================================
-- 5. CREATE RLS POLICIES
-- ============================================
-- Drop ALL existing policies first for idempotency

-- Drop all policies upfront
DROP POLICY IF EXISTS "Users can view own profile" ON public.profiles;
DROP POLICY IF EXISTS "Users can update own profile" ON public.profiles;
DROP POLICY IF EXISTS "Users can view own podcasts" ON public.podcasts;
DROP POLICY IF EXISTS "Users can create podcasts" ON public.podcasts;
DROP POLICY IF EXISTS "Users can update own podcasts" ON public.podcasts;
DROP POLICY IF EXISTS "Users can delete own podcasts" ON public.podcasts;
DROP POLICY IF EXISTS "Users can view own podcast chunks" ON public.podcast_chunks;
DROP POLICY IF EXISTS "Users can insert own podcast chunks" ON public.podcast_chunks;
DROP POLICY IF EXISTS "Users can delete own podcast chunks" ON public.podcast_chunks;
DROP POLICY IF EXISTS "Users can view own chat messages" ON public.chat_messages;
DROP POLICY IF EXISTS "Users can create chat messages" ON public.chat_messages;
DROP POLICY IF EXISTS "Users can delete own chat messages" ON public.chat_messages;

-- ---------------------------------------------
-- PROFILES POLICIES
-- ---------------------------------------------

-- Users can view their own profile
CREATE POLICY "Users can view own profile"
  ON public.profiles
  FOR SELECT
  USING (auth.uid() = id);

-- Users can update their own profile
CREATE POLICY "Users can update own profile"
  ON public.profiles
  FOR UPDATE
  USING (auth.uid() = id)
  WITH CHECK (auth.uid() = id);

-- ---------------------------------------------
-- PODCASTS POLICIES
-- ---------------------------------------------

-- Users can view their own podcasts
CREATE POLICY "Users can view own podcasts"
  ON public.podcasts
  FOR SELECT
  USING (auth.uid() = user_id);

-- Users can create podcasts
CREATE POLICY "Users can create podcasts"
  ON public.podcasts
  FOR INSERT
  WITH CHECK (auth.uid() = user_id);

-- Users can update their own podcasts
CREATE POLICY "Users can update own podcasts"
  ON public.podcasts
  FOR UPDATE
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

-- Users can delete their own podcasts
CREATE POLICY "Users can delete own podcasts"
  ON public.podcasts
  FOR DELETE
  USING (auth.uid() = user_id);

-- ---------------------------------------------
-- PODCAST_CHUNKS POLICIES
-- ---------------------------------------------

-- Users can view chunks of their own podcasts
CREATE POLICY "Users can view own podcast chunks"
  ON public.podcast_chunks
  FOR SELECT
  USING (
    EXISTS (
      SELECT 1 FROM public.podcasts
      WHERE podcasts.id = podcast_chunks.podcast_id
      AND podcasts.user_id = auth.uid()
    )
  );

-- Users can insert chunks for their own podcasts
CREATE POLICY "Users can insert own podcast chunks"
  ON public.podcast_chunks
  FOR INSERT
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.podcasts
      WHERE podcasts.id = podcast_chunks.podcast_id
      AND podcasts.user_id = auth.uid()
    )
  );

-- Users can delete chunks of their own podcasts
CREATE POLICY "Users can delete own podcast chunks"
  ON public.podcast_chunks
  FOR DELETE
  USING (
    EXISTS (
      SELECT 1 FROM public.podcasts
      WHERE podcasts.id = podcast_chunks.podcast_id
      AND podcasts.user_id = auth.uid()
    )
  );

-- ---------------------------------------------
-- CHAT_MESSAGES POLICIES
-- ---------------------------------------------

-- Users can view their own chat messages
CREATE POLICY "Users can view own chat messages"
  ON public.chat_messages
  FOR SELECT
  USING (auth.uid() = user_id);

-- Users can create chat messages (only about their own podcasts)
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

-- Users can delete their own chat messages
CREATE POLICY "Users can delete own chat messages"
  ON public.chat_messages
  FOR DELETE
  USING (auth.uid() = user_id);

-- ============================================
-- 6. CREATE FUNCTIONS
-- ============================================

-- ---------------------------------------------
-- Function: Handle new user signup
-- Automatically creates a profile when a new user signs up
-- ---------------------------------------------
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  INSERT INTO public.profiles (id, email, full_name, avatar_url)
  VALUES (
    NEW.id,
    NEW.email,
    NEW.raw_user_meta_data->>'full_name',
    NEW.raw_user_meta_data->>'avatar_url'
  )
  ON CONFLICT (id) DO NOTHING;
  RETURN NEW;
END;
$$;

-- Trigger: Call handle_new_user on auth.users insert
CREATE OR REPLACE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW
  EXECUTE FUNCTION public.handle_new_user();

-- ---------------------------------------------
-- Function: Update updated_at timestamp
-- Automatically updates the updated_at column
-- ---------------------------------------------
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

-- Trigger: Update updated_at on profiles
CREATE OR REPLACE TRIGGER update_profiles_updated_at
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.update_updated_at();

-- Trigger: Update updated_at on podcasts
CREATE OR REPLACE TRIGGER update_podcasts_updated_at
  BEFORE UPDATE ON public.podcasts
  FOR EACH ROW
  EXECUTE FUNCTION public.update_updated_at();

-- ---------------------------------------------
-- Function: Vector similarity search for RAG
-- SECURITY INVOKER + auth.uid(): callers can only ever search their own
-- chunks, and RLS still applies. Never add a caller-supplied user id here.
-- ---------------------------------------------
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

COMMENT ON FUNCTION public.match_chunks IS 'Vector similarity search over the calling user''s own podcast chunks.';

-- ---------------------------------------------
-- Per-user rate limits for paid API calls (AssemblyAI / OpenAI)
-- ---------------------------------------------
CREATE TABLE IF NOT EXISTS public.api_usage (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  action text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_api_usage_user_action_time
  ON public.api_usage (user_id, action, created_at DESC);

-- RLS on with no policies: clients cannot read, insert, or delete rows.
ALTER TABLE public.api_usage ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.api_usage FROM anon, authenticated;

-- Limits live here (not in parameters) so calling this directly cannot raise
-- them. Returns true if the call is allowed and records it.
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

  DELETE FROM public.api_usage
  WHERE user_id = v_user AND created_at < now() - interval '2 days';

  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.consume_rate_limit(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.consume_rate_limit(text) TO authenticated;

-- ============================================
-- 7. STORAGE SETUP
-- ============================================
-- Storage bucket and policies are in a separate file: storage.sql
-- Run storage.sql AFTER this schema.sql
-- 
-- The storage.sql file creates:
-- - 'podcast-audio' bucket (private, 100MB limit, audio files only)
-- - Owner-only RLS policies (the app uses short-lived signed URLs)
-- ============================================

-- ============================================
-- SCHEMA COMPLETE!
-- ============================================
-- 
-- Next steps:
-- 1. Copy your Supabase URL and keys to .env.local
-- 2. Test the schema by creating a user account
-- 3. Verify the profile was auto-created
--
-- Tables created:
-- - profiles (user profiles)
-- - podcasts (podcast episodes)
-- - podcast_chunks (transcript segments with embeddings)
-- - chat_messages (chat history)
-- - api_usage (rate-limit bookkeeping, not readable by clients)
--
-- Functions created:
-- - handle_new_user() - auto-create profile on signup
-- - update_updated_at() - auto-update timestamps
-- - match_chunks() - vector similarity search over the caller's own chunks
-- - consume_rate_limit() - per-user limits for paid API calls
--
-- Storage (storage.sql):
-- - podcast-audio bucket (private) for audio files
--
-- ============================================

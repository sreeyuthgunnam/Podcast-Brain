-- ============================================
-- PODCAST BRAIN - SUPABASE STORAGE SETUP
-- ============================================
-- Run this in the Supabase SQL Editor AFTER running schema.sql
-- https://supabase.com/dashboard/project/YOUR_PROJECT/sql
--
-- The bucket is PRIVATE. Users can only read, upload and delete files in
-- their own folder ({user_id}/...). The server creates short-lived signed
-- URLs when it needs to hand a file to AssemblyAI.
-- ============================================

-- ============================================
-- 1. CREATE STORAGE BUCKET
-- ============================================

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'podcast-audio',
  'podcast-audio',
  false, -- Private: never make this public, uploads are personal
  52428800, -- 50MB: the Supabase Free plan maximum (raise on Pro together with NEXT_PUBLIC_MAX_UPLOAD_MB)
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

-- ============================================
-- 2. STORAGE RLS POLICIES (owner-only)
-- ============================================

DROP POLICY IF EXISTS "podcast-audio: owner can read" ON storage.objects;
DROP POLICY IF EXISTS "podcast-audio: owner can upload" ON storage.objects;
DROP POLICY IF EXISTS "podcast-audio: owner can delete" ON storage.objects;

-- Read/download (also required to create signed URLs)
CREATE POLICY "podcast-audio: owner can read"
  ON storage.objects FOR SELECT
  TO authenticated
  USING (
    bucket_id = 'podcast-audio'
    AND (storage.foldername(name))[1] = auth.uid()::text
  );

-- Upload into own folder, max 100 files per user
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

-- Delete own files
CREATE POLICY "podcast-audio: owner can delete"
  ON storage.objects FOR DELETE
  TO authenticated
  USING (
    bucket_id = 'podcast-audio'
    AND (storage.foldername(name))[1] = auth.uid()::text
  );

-- ============================================
-- 3. VERIFY SETUP
-- ============================================

-- public must be false
SELECT id, name, public, file_size_limit, allowed_mime_types
FROM storage.buckets
WHERE id = 'podcast-audio';

-- Every policy should check auth.uid(); none should allow anonymous reads
SELECT policyname, roles, cmd, qual, with_check
FROM pg_policies
WHERE schemaname = 'storage' AND tablename = 'objects';

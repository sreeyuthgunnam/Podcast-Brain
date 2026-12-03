/**
 * Episode Detail Page (Server Component)
 * - Fetches the podcast (RLS + explicit ownership check)
 * - Desktop: two columns (content + chat); mobile: tabs
 * - ?t=<seconds> opens the audio at that position (used by chat citations)
 */

import { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { z } from 'zod';
import { createClient } from '@/lib/supabase/server';
import { EpisodePageClient } from './episode-page-client';

interface EpisodePageProps {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ t?: string }>;
}

const idSchema = z.string().uuid();

export async function generateMetadata({ params }: EpisodePageProps): Promise<Metadata> {
  const { id } = await params;
  if (!idSchema.safeParse(id).success) return { title: 'Episode Not Found' };

  const supabase = await createClient();
  const { data: podcast } = await supabase
    .from('podcasts')
    .select('title')
    .eq('id', id)
    .maybeSingle();

  // Titles only: summaries are private and pages are not indexed anyway
  return {
    title: podcast?.title ?? 'Episode Not Found',
    robots: { index: false, follow: false },
  };
}

export default async function EpisodePage({ params, searchParams }: EpisodePageProps) {
  const { id } = await params;
  const { t } = await searchParams;
  if (!idSchema.safeParse(id).success) notFound();

  const supabase = await createClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    notFound();
  }

  const { data: podcast, error } = await supabase
    .from('podcasts')
    .select('*')
    .eq('id', id)
    .single();

  if (error || !podcast || podcast.user_id !== user.id) {
    notFound();
  }

  const { count: chunkCount } = await supabase
    .from('podcast_chunks')
    .select('id', { count: 'exact', head: true })
    .eq('podcast_id', id);

  const initialTime = t && /^\d{1,6}$/.test(t) ? Number(t) : null;

  return (
    <EpisodePageClient
      podcast={podcast}
      chunkCount={chunkCount || 0}
      initialTime={initialTime}
    />
  );
}

/**
 * GET /api/podcasts/[id]/status
 *
 * Polled by the episode page while a podcast is in flight. Advances the
 * pipeline if the AssemblyAI job has finished (see lib/pipeline.ts), then
 * returns the podcast. Without webhooks, this polling is what moves jobs on.
 */

import { NextRequest, NextResponse } from 'next/server';
import { jsonError, requireUser, uuidSchema } from '@/lib/api';
import { createLogger } from '@/lib/logger';
import { syncPodcast } from '@/lib/pipeline';
import { getChunkCount } from '@/lib/vectors';

// Finished jobs are processed in the background of this request
export const maxDuration = 300;

interface RouteParams {
  params: Promise<{ id: string }>;
}

export async function GET(_request: NextRequest, { params }: RouteParams) {
  const { id } = await params;
  if (!uuidSchema.safeParse(id).success) return jsonError(404, 'Podcast not found');

  const auth = await requireUser();
  if (auth.response) return auth.response;
  const { supabase, user } = auth;

  const load = () => supabase.from('podcasts').select('*').eq('id', id).single();

  let { data: podcast } = await load();
  if (!podcast || podcast.user_id !== user.id) {
    return jsonError(404, 'Podcast not found');
  }

  if (podcast.status === 'transcribing' || podcast.status === 'processing') {
    const log = createLogger({ route: 'podcast-status', userId: user.id });
    const changed = await syncPodcast(supabase, podcast, log);
    if (changed) {
      ({ data: podcast } = await load());
    }
  }

  const chunksCount = podcast?.status === 'ready' ? await getChunkCount(supabase, id).catch(() => 0) : 0;

  return NextResponse.json(
    { data: { ...podcast, chunks_count: chunksCount } },
    { headers: { 'Cache-Control': 'private, no-store' } }
  );
}

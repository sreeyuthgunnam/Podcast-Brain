/**
 * POST /api/reindex
 *
 * Rebuilds the search index for a podcast that already has a transcript
 * (e.g. indexing failed or was interrupted). Never re-transcribes, so it
 * costs only embeddings.
 */

import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { jsonError, parseJsonBody, requireUser } from '@/lib/api';
import { createLogger } from '@/lib/logger';
import { indexPodcast, PipelineError } from '@/lib/pipeline';
import { enforceRateLimit } from '@/lib/rate-limit';

export const maxDuration = 300;

const bodySchema = z.object({
  podcastId: z.string().uuid('Invalid podcast ID'),
});

export async function POST(request: NextRequest) {
  const auth = await requireUser();
  if (auth.response) return auth.response;
  const { supabase, user } = auth;

  const body = await parseJsonBody(request, bodySchema);
  if (body.response) return body.response;
  const { podcastId } = body.data;

  const log = createLogger({ route: 'reindex', podcastId, userId: user.id });

  const { data: podcast, error } = await supabase
    .from('podcasts')
    .select('id, user_id, status, transcript')
    .eq('id', podcastId)
    .single();

  if (error || !podcast || podcast.user_id !== user.id) {
    return jsonError(404, 'Podcast not found');
  }

  if (!podcast.transcript) {
    return jsonError(400, 'Podcast has no transcript. Please transcribe first.');
  }

  if (podcast.status === 'transcribing') {
    return jsonError(409, 'Transcription is still in progress');
  }

  // Per-user daily limit (OpenAI embeddings)
  const limited = await enforceRateLimit(supabase, 'index');
  if (limited) return limited;

  await supabase
    .from('podcasts')
    .update({ status: 'processing', error_message: null, updated_at: new Date().toISOString() })
    .eq('id', podcastId);

  try {
    const chunksCreated = await indexPodcast(supabase, podcastId, log);
    return NextResponse.json({ success: true, chunksCreated });
  } catch (indexError) {
    const message =
      indexError instanceof PipelineError ? indexError.message : 'Indexing failed. Please try again.';
    return jsonError(500, message);
  }
}

/**
 * Reindex API Route
 * POST: Retry indexing for stuck or failed podcasts
 *
 * Used for podcasts that already have a transcript but whose indexing
 * failed or got stuck in 'processing' (e.g. a Vercel function timeout).
 * Re-running only the embedding step avoids paying for transcription again.
 */

import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { createClient } from '@/lib/supabase/server';
import { indexPodcastChunks, getChunkCount } from '@/lib/vectors';
import { enforceRateLimit } from '@/lib/rate-limit';

// Increase timeout for embedding generation
export const maxDuration = 60;

const reindexRequestSchema = z.object({
  podcastId: z.string().uuid('Invalid podcast ID'),
});

export async function POST(request: NextRequest) {
  try {
    const supabase = await createClient();

    // Check authentication
    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser();

    if (authError || !user) {
      return NextResponse.json(
        { success: false, error: 'Unauthorized' },
        { status: 401 }
      );
    }

    // Parse request body
    const parsed = reindexRequestSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json(
        { success: false, error: 'Invalid podcastId' },
        { status: 400 }
      );
    }
    const { podcastId } = parsed.data;

    // Fetch podcast and verify ownership
    const { data: podcast, error: fetchError } = await supabase
      .from('podcasts')
      .select('id, user_id, status, transcript')
      .eq('id', podcastId)
      .single();

    if (fetchError || !podcast) {
      return NextResponse.json(
        { success: false, error: 'Podcast not found' },
        { status: 404 }
      );
    }

    // Verify ownership
    if (podcast.user_id !== user.id) {
      return NextResponse.json(
        { success: false, error: 'Forbidden' },
        { status: 403 }
      );
    }

    // Verify podcast has transcript
    if (!podcast.transcript) {
      return NextResponse.json(
        {
          success: false,
          error: 'Podcast has no transcript. Please transcribe first.',
        },
        { status: 400 }
      );
    }

    // Per-user daily limit (OpenAI embeddings)
    const limited = await enforceRateLimit(supabase, 'index');
    if (limited) return limited;

    console.log(`[Reindex] Starting reindex for podcast ${podcastId}`);

    await supabase
      .from('podcasts')
      .update({
        status: 'processing',
        error_message: null,
        updated_at: new Date().toISOString(),
      })
      .eq('id', podcastId);

    // Index the podcast chunks (replaces any existing chunks)
    try {
      await indexPodcastChunks(podcastId, user.id);
    } catch (indexError) {
      console.error('[Reindex] Indexing failed:', indexError);

      await supabase
        .from('podcasts')
        .update({
          status: 'error',
          error_message: 'Indexing failed. Please try again.',
          updated_at: new Date().toISOString(),
        })
        .eq('id', podcastId);

      return NextResponse.json(
        { success: false, error: 'Indexing failed. Please try again.' },
        { status: 500 }
      );
    }

    // Get chunk count for response
    const chunksCreated = await getChunkCount(podcastId);

    // Update podcast status to 'ready'
    const { error: updateError } = await supabase
      .from('podcasts')
      .update({
        status: 'ready',
        error_message: null,
        updated_at: new Date().toISOString(),
      })
      .eq('id', podcastId);

    if (updateError) {
      console.error('[Reindex] Failed to update podcast status:', updateError);
    }

    console.log(`[Reindex] Successfully reindexed podcast ${podcastId} with ${chunksCreated} chunks`);

    return NextResponse.json({
      success: true,
      chunksCreated,
    });
  } catch (error) {
    console.error('[Reindex] Unexpected error:', error);

    return NextResponse.json(
      { success: false, error: 'Failed to reindex podcast' },
      { status: 500 }
    );
  }
}

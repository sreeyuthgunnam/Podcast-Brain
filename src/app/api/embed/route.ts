/**
 * Embedding API Route
 * POST: Index podcast transcript for vector search
 * - Chunks transcript into semantic segments
 * - Generates embeddings via OpenAI
 * - Stores vectors in Supabase pgvector
 */

import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { createClient } from '@/lib/supabase/server';
import { indexPodcastChunks, getChunkCount } from '@/lib/vectors';
import { enforceRateLimit } from '@/lib/rate-limit';

// Embedding a long transcript can take a while
export const maxDuration = 60;

const embedRequestSchema = z.object({
  podcastId: z.string().uuid('Invalid podcast ID'),
});

// ============================================================================
// POST /api/embed - Index podcast for vector search
// ============================================================================

export async function POST(request: NextRequest) {
  // Parsed once up front so the error handler below can still use it
  // (the request body can only be read once)
  let podcastId: string | undefined;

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
    const parsed = embedRequestSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json(
        { success: false, error: 'Invalid podcastId' },
        { status: 400 }
      );
    }
    podcastId = parsed.data.podcastId;

    // Fetch podcast and verify ownership
    const { data: podcast, error: fetchError } = await supabase
      .from('podcasts')
      .select('id, user_id, status, title')
      .eq('id', podcastId)
      .single();

    if (fetchError || !podcast) {
      podcastId = undefined;
      return NextResponse.json(
        { success: false, error: 'Podcast not found' },
        { status: 404 }
      );
    }

    // Verify ownership
    if (podcast.user_id !== user.id) {
      podcastId = undefined;
      return NextResponse.json(
        { success: false, error: 'Forbidden' },
        { status: 403 }
      );
    }

    // Verify podcast has transcript (status should be 'processing' or later)
    const validStatuses = ['processing', 'ready'];
    if (!validStatuses.includes(podcast.status)) {
      podcastId = undefined;
      return NextResponse.json(
        {
          success: false,
          error: `Podcast must have a transcript before indexing. Current status: ${podcast.status}`,
        },
        { status: 400 }
      );
    }

    // Per-user daily limit (OpenAI embeddings)
    const limited = await enforceRateLimit(supabase, 'index');
    if (limited) {
      podcastId = undefined;
      return limited;
    }

    // Update status to 'processing' if not already
    if (podcast.status !== 'processing') {
      await supabase
        .from('podcasts')
        .update({ status: 'processing', error_message: null })
        .eq('id', podcastId);
    }

    console.log(`Starting indexing for podcast ${podcastId}`);

    // Index the podcast chunks
    await indexPodcastChunks(podcastId, user.id);

    // Get chunk count for response
    const chunksCreated = await getChunkCount(podcastId);

    // Update podcast status to 'ready'
    const { error: updateError } = await supabase
      .from('podcasts')
      .update({
        status: 'ready',
        error_message: null,
      })
      .eq('id', podcastId);

    if (updateError) {
      console.error('Failed to update podcast status:', updateError);
    }

    console.log(`Successfully indexed podcast ${podcastId} with ${chunksCreated} chunks`);

    return NextResponse.json({
      success: true,
      chunksCreated,
    });
  } catch (error) {
    console.error('Embedding error:', error);

    // Mark the podcast as failed so the UI offers "Try again"
    // instead of showing "Processing" forever
    if (podcastId) {
      try {
        const supabase = await createClient();
        await supabase
          .from('podcasts')
          .update({
            status: 'error',
            error_message: 'Indexing failed. Please try again.',
          })
          .eq('id', podcastId);
      } catch (updateError) {
        console.error('Failed to update error status:', updateError);
      }
    }

    return NextResponse.json(
      { success: false, error: 'Failed to index podcast' },
      { status: 500 }
    );
  }
}

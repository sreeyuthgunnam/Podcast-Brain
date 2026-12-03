/**
 * Transcription API Route
 *
 * POST /api/transcribe
 * Starts transcription for a podcast using AssemblyAI
 *
 * Flow:
 * 1. Validate request and ownership
 * 2. Check the podcast can be (re)transcribed and the per-user daily limit
 * 3. Update status to 'transcribing'
 * 4. Transcribe with AssemblyAI using a short-lived signed URL
 * 5. Generate/save summary and topics
 * 6. Update status to 'processing' (ready for embeddings)
 * 7. Return - client will call /api/embed separately
 *
 * Note: Embedding is NOT done in background here because Vercel serverless
 * functions terminate immediately after response, killing any pending promises.
 * The client should call /api/embed after receiving the transcription response.
 */

import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { createRouteHandlerClient } from '@/lib/supabase/server';
import { transcribePodcast, TranscriptionError } from '@/lib/assemblyai';
import { generateSummary, extractTopics } from '@/lib/openai';
import { AUDIO_BUCKET, getAudioPath, isOwnedAudioPath } from '@/lib/audio-path';
import { enforceRateLimit } from '@/lib/rate-limit';
import type { Podcast } from '@/types';

// ============================================
// CONFIG
// ============================================

// Increase timeout for long transcriptions
// Note: Vercel Hobby allows up to 300s with Fluid compute
export const maxDuration = 300;

/** A 'transcribing' podcast with no update for this long is considered stuck */
const STUCK_AFTER_MS = 15 * 60 * 1000;

/** Signed URL lifetime handed to AssemblyAI */
const SIGNED_URL_TTL_SECONDS = 60 * 60;

// ============================================
// VALIDATION
// ============================================

const transcribeRequestSchema = z.object({
  podcastId: z.string().uuid('Invalid podcast ID'),
});

// ============================================
// POST /api/transcribe
// ============================================

export async function POST(request: NextRequest) {
  let podcastId: string | undefined;
  let statusClaimed = false;

  try {
    const supabase = await createRouteHandlerClient();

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

    // Parse and validate request body
    let body: z.infer<typeof transcribeRequestSchema>;
    try {
      const rawBody = await request.json();
      body = transcribeRequestSchema.parse(rawBody);
      podcastId = body.podcastId;
    } catch (error) {
      if (error instanceof z.ZodError) {
        return NextResponse.json(
          { success: false, error: 'Invalid request', details: error.issues },
          { status: 400 }
        );
      }
      return NextResponse.json(
        { success: false, error: 'Invalid request body' },
        { status: 400 }
      );
    }

    // Fetch podcast and verify ownership
    const { data: podcast, error: fetchError } = await supabase
      .from('podcasts')
      .select('*')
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

    // Already transcribed: only indexing needs retrying, which costs far less
    if (podcast.transcript && podcast.status !== 'uploading') {
      return NextResponse.json(
        {
          success: false,
          code: 'ALREADY_TRANSCRIBED',
          error: 'This podcast is already transcribed. Retry indexing instead.',
        },
        { status: 409 }
      );
    }

    // Allowed: new uploads, failed runs, and runs stuck in 'transcribing'
    // (e.g. the function timed out before it could record the result)
    const updatedAt = new Date(podcast.updated_at).getTime();
    const isStuck =
      podcast.status === 'transcribing' && Date.now() - updatedAt > STUCK_AFTER_MS;

    if (!['uploading', 'error'].includes(podcast.status) && !isStuck) {
      return NextResponse.json(
        {
          success: false,
          error: `Cannot transcribe podcast with status '${podcast.status}'`,
        },
        { status: 409 }
      );
    }

    // Only audio the user uploaded to their own folder can be transcribed
    const audioPath = getAudioPath(podcast);
    if (!audioPath || !isOwnedAudioPath(audioPath, user.id)) {
      return NextResponse.json(
        { success: false, error: 'This podcast has no uploaded audio file.' },
        { status: 400 }
      );
    }

    // Per-user daily limit (AssemblyAI bills per audio hour)
    const limited = await enforceRateLimit(supabase, 'transcribe');
    if (limited) return limited;

    // Claim the job: only succeeds if nobody else changed the status meanwhile
    const { data: claimed, error: updateError } = await supabase
      .from('podcasts')
      .update({
        status: 'transcribing',
        error_message: null,
        updated_at: new Date().toISOString(),
      })
      .eq('id', podcastId)
      .eq('status', podcast.status)
      .select('id');

    if (updateError) {
      console.error(`[Transcribe] Failed to update status:`, updateError);
      return NextResponse.json(
        { success: false, error: 'Failed to update podcast status' },
        { status: 500 }
      );
    }

    if (!claimed || claimed.length === 0) {
      return NextResponse.json(
        { success: false, error: 'Transcription is already in progress' },
        { status: 409 }
      );
    }
    statusClaimed = true;

    // Short-lived signed URL for the private bucket
    const { data: signed, error: signError } = await supabase.storage
      .from(AUDIO_BUCKET)
      .createSignedUrl(audioPath, SIGNED_URL_TTL_SECONDS);

    if (signError || !signed?.signedUrl) {
      console.error(`[Transcribe] Could not sign audio URL:`, signError);
      await markError(supabase, podcastId, 'Audio file not found. Please upload it again.');
      return NextResponse.json(
        { success: false, error: 'Audio file not found. Please upload it again.' },
        { status: 400 }
      );
    }

    // Start transcription
    let transcriptResult;
    try {
      transcriptResult = await transcribePodcast(signed.signedUrl);
    } catch (error) {
      const errorMessage = error instanceof TranscriptionError
        ? error.message
        : 'Transcription failed';

      console.error(`[Transcribe] Transcription failed:`, error);
      await markError(supabase, podcastId, errorMessage);

      return NextResponse.json(
        { success: false, error: errorMessage },
        { status: 500 }
      );
    }

    // Process transcript - generate summary and topics
    let summary = transcriptResult.summary;
    let topics: string[] = [];

    // Generate summary if not provided by AssemblyAI
    if (!summary && transcriptResult.text) {
      try {
        summary = await generateSummary(transcriptResult.text);
      } catch {
        // Non-critical, continue without summary
      }
    }

    // Extract topics
    if (transcriptResult.text) {
      try {
        topics = await extractTopics(transcriptResult.text);
      } catch {
        // Non-critical, continue without topics
      }
    }

    // Update podcast with transcript data
    const { data: updatedPodcast, error: saveError } = await supabase
      .from('podcasts')
      .update({
        transcript: transcriptResult.text,
        summary: summary || null,
        topics: topics,
        duration: transcriptResult.audioDuration
          ? Math.round(transcriptResult.audioDuration)
          : podcast.duration,
        status: 'processing', // Ready for embedding
        error_message: null,
        updated_at: new Date().toISOString(),
      })
      .eq('id', podcastId)
      .select()
      .single();

    if (saveError) {
      console.error(`[Transcribe] Failed to save transcript:`, saveError);
      await markError(supabase, podcastId, 'Failed to save transcript');

      return NextResponse.json(
        { success: false, error: 'Failed to save transcript' },
        { status: 500 }
      );
    }

    // Return success - client will call /api/embed separately
    return NextResponse.json({
      success: true,
      podcast: updatedPodcast as Podcast,
      needsEmbedding: true, // Signal to client to call /api/embed
    });
  } catch (error) {
    console.error(`[Transcribe] Unexpected error:`, error);

    // Only touch the status if this request had claimed the job
    if (podcastId && statusClaimed) {
      try {
        const supabase = await createRouteHandlerClient();
        await markError(supabase, podcastId, 'An unexpected error occurred');
      } catch (updateError) {
        console.error(`[Transcribe] Failed to update error status:`, updateError);
      }
    }

    return NextResponse.json(
      { success: false, error: 'Internal server error' },
      { status: 500 }
    );
  }
}

// ============================================
// HELPERS
// ============================================

async function markError(
  supabase: Awaited<ReturnType<typeof createRouteHandlerClient>>,
  podcastId: string,
  message: string
) {
  await supabase
    .from('podcasts')
    .update({
      status: 'error',
      error_message: message,
      updated_at: new Date().toISOString(),
    })
    .eq('id', podcastId);
}

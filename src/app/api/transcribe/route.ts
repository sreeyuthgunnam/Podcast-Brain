/**
 * POST /api/transcribe
 *
 * Starts (or retries) transcription for a podcast. Returns within a second:
 * the job runs at AssemblyAI and the result is picked up by the webhook or
 * by status polling (see lib/pipeline.ts).
 *
 * Retry rules:
 * - Already transcribed  -> 409 ALREADY_TRANSCRIBED (client should reindex instead)
 * - Failed after the AssemblyAI job finished -> reprocess that job (no new cost)
 * - New upload / failed transcription / legacy stuck job -> submit a new job
 */

import { after, NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { jsonError, parseJsonBody, requireUser } from '@/lib/api';
import { getAudioPath, isOwnedAudioPath } from '@/lib/audio-path';
import { getTranscriptionJob } from '@/lib/assemblyai';
import { createLogger } from '@/lib/logger';
import {
  claimStatus,
  markError,
  PipelineError,
  processCompletedJob,
  startTranscription,
} from '@/lib/pipeline';
import { enforceRateLimit } from '@/lib/rate-limit';

// Only needed when a finished job is reprocessed in the background
export const maxDuration = 300;

/** A legacy 'transcribing' podcast without a job id is stuck after this long */
const LEGACY_STUCK_AFTER_MS = 15 * 60 * 1000;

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

  const log = createLogger({ route: 'transcribe', podcastId, userId: user.id });

  const { data: podcast, error: fetchError } = await supabase
    .from('podcasts')
    .select('id, user_id, status, updated_at, transcript, transcription_job_id, audio_path, audio_url')
    .eq('id', podcastId)
    .single();

  if (fetchError || !podcast || podcast.user_id !== user.id) {
    return jsonError(404, 'Podcast not found');
  }

  if (podcast.transcript && podcast.status !== 'uploading') {
    return jsonError(409, 'This podcast is already transcribed. Retry indexing instead.', {
      code: 'ALREADY_TRANSCRIBED',
    });
  }

  // A previous job may have finished even though processing failed afterwards:
  // reuse it instead of paying for a second transcription.
  if (podcast.status === 'error' && podcast.transcription_job_id) {
    const jobId: string = podcast.transcription_job_id;
    const job = await getTranscriptionJob(jobId).catch(() => null);

    if (job?.status === 'completed') {
      if (await claimStatus(supabase, podcastId, 'error', 'processing')) {
        after(() => processCompletedJob(supabase, podcastId, jobId, log));
        return NextResponse.json({ success: true, status: 'processing' }, { status: 202 });
      }
      return jsonError(409, 'Processing is already in progress');
    }

    if (job && (job.status === 'queued' || job.status === 'processing')) {
      await claimStatus(supabase, podcastId, 'error', 'transcribing');
      return NextResponse.json({ success: true, status: 'transcribing' }, { status: 202 });
    }
    // Job failed or is gone: fall through and submit a new one
  }

  const isLegacyStuck =
    podcast.status === 'transcribing' &&
    !podcast.transcription_job_id &&
    Date.now() - new Date(podcast.updated_at).getTime() > LEGACY_STUCK_AFTER_MS;

  if (!['uploading', 'error'].includes(podcast.status) && !isLegacyStuck) {
    return jsonError(409, 'Transcription is already in progress');
  }

  const audioPath = getAudioPath(podcast);
  if (!audioPath || !isOwnedAudioPath(audioPath, user.id)) {
    return jsonError(400, 'This podcast has no uploaded audio file.');
  }

  // Per-user daily limit (AssemblyAI bills per audio hour)
  const limited = await enforceRateLimit(supabase, 'transcribe');
  if (limited) return limited;

  // Claim the podcast so concurrent requests cannot submit twice
  const claimed = await claimStatus(supabase, podcastId, podcast.status, 'transcribing');
  if (!claimed) {
    return jsonError(409, 'Transcription is already in progress');
  }

  try {
    // Forget any previous job before submitting a new one
    if (podcast.transcription_job_id) {
      await supabase
        .from('podcasts')
        .update({ transcription_job_id: null })
        .eq('id', podcastId);
    }

    await startTranscription(supabase, podcastId, audioPath, log);
    return NextResponse.json({ success: true, status: 'transcribing' }, { status: 202 });
  } catch (error) {
    const message =
      error instanceof PipelineError ? error.message : 'Could not start transcription. Please try again.';
    log.error('transcribe.start_failed', { error });
    await markError(supabase, podcastId, message);
    return jsonError(502, message);
  }
}

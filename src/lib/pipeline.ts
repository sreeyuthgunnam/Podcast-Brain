/**
 * Podcast processing pipeline
 *
 *   uploading ──► transcribing ──► processing ──► ready
 *                     │                │
 *                     └──── error ◄────┘
 *
 * 1. startTranscription(): submit an AssemblyAI job (returns in ~1s).
 * 2. syncPodcast(): called by the AssemblyAI webhook (if configured) and by the
 *    app's status polling. When the job is done it atomically claims the
 *    podcast ('transcribing' -> 'processing') and schedules the heavy work with
 *    after(), so the HTTP response is not held open.
 * 3. processCompletedJob(): saves the transcript, summary and topics, builds
 *    the search index, marks the podcast 'ready', then deletes the transcript
 *    from AssemblyAI.
 *
 * Every step is idempotent and guarded by conditional updates, so concurrent
 * polls/webhooks cannot double-process. A podcast left in 'processing' (e.g.
 * the function was killed) is picked up again after PROCESSING_STALE_MS.
 */

import 'server-only';
import { after } from 'next/server';
import { AUDIO_BUCKET } from '@/lib/audio-path';
import {
  submitTranscriptionJob,
  getTranscriptionJob,
  deleteTranscriptionJob,
  type TranscriptionJob,
} from '@/lib/assemblyai';
import { chunkTranscript } from '@/lib/chunking';
import { getServerEnv, isWebhookEnabled } from '@/lib/env';
import { logger as rootLogger, type Logger } from '@/lib/logger';
import { generateEmbeddings, generateSummary, extractTopics } from '@/lib/openai';
import { getSiteUrl } from '@/lib/site-url';
import { replacePodcastChunks, type Db } from '@/lib/vectors';
import type { PodcastStatus } from '@/types';

/** A 'processing' podcast untouched for this long is assumed abandoned */
export const PROCESSING_STALE_MS = 5 * 60 * 1000;

/** Signed URL lifetime handed to AssemblyAI (covers queueing at busy times) */
const AUDIO_URL_TTL_SECONDS = 3 * 60 * 60;

/** The fields the pipeline needs from a podcast row */
export interface PipelinePodcast {
  id: string;
  status: PodcastStatus;
  updated_at: string;
  transcription_job_id: string | null;
  transcript?: string | null;
}

export const PIPELINE_COLUMNS = 'id, status, updated_at, transcription_job_id, transcript';

// ============================================
// STATE TRANSITIONS
// ============================================

/** Move a podcast from one status to another only if it is still in `from` */
export async function claimStatus(
  db: Db,
  podcastId: string,
  from: PodcastStatus,
  to: PodcastStatus
): Promise<boolean> {
  const { data, error } = await db
    .from('podcasts')
    .update({ status: to, error_message: null, updated_at: new Date().toISOString() })
    .eq('id', podcastId)
    .eq('status', from)
    .select('id');

  return !error && Array.isArray(data) && data.length === 1;
}

export async function markError(db: Db, podcastId: string, message: string): Promise<void> {
  await db
    .from('podcasts')
    .update({ status: 'error', error_message: message, updated_at: new Date().toISOString() })
    .eq('id', podcastId);
}

/** Run work after the response is sent (Vercel keeps the function alive) */
function runInBackground(log: Logger, name: string, task: () => Promise<void>): void {
  after(async () => {
    try {
      await task();
    } catch (error) {
      log.error(`pipeline.${name}_crashed`, { error });
    }
  });
}

// ============================================
// 1. START
// ============================================

/**
 * Submit the podcast's audio to AssemblyAI and record the job id.
 * The caller must already have claimed the podcast ('transcribing').
 */
export async function startTranscription(
  db: Db,
  podcastId: string,
  audioPath: string,
  log: Logger = rootLogger
): Promise<string> {
  const { data: signed, error: signError } = await db.storage
    .from(AUDIO_BUCKET)
    .createSignedUrl(audioPath, AUDIO_URL_TTL_SECONDS);

  if (signError || !signed?.signedUrl) {
    log.warn('pipeline.sign_url_failed', { podcastId, error: signError });
    throw new PipelineError('Audio file not found. Please upload it again.');
  }

  const siteUrl = getSiteUrl();
  const webhook =
    isWebhookEnabled() && siteUrl.startsWith('https://')
      ? {
          url: `${siteUrl}/api/webhooks/assemblyai`,
          secret: getServerEnv().ASSEMBLYAI_WEBHOOK_SECRET!,
        }
      : undefined;

  const jobId = await submitTranscriptionJob(signed.signedUrl, webhook);

  const { error } = await db
    .from('podcasts')
    .update({ transcription_job_id: jobId, updated_at: new Date().toISOString() })
    .eq('id', podcastId);

  if (error) {
    log.error('pipeline.save_job_id_failed', { podcastId, jobId, error });
    throw new PipelineError('Could not start transcription. Please try again.');
  }

  log.info('pipeline.transcription_submitted', { podcastId, jobId, webhook: !!webhook });
  return jobId;
}

// ============================================
// 2. SYNC
// ============================================

/**
 * Move an in-flight podcast forward if its job has finished.
 * Returns true if the podcast's status changed.
 */
export async function syncPodcast(
  db: Db,
  podcast: PipelinePodcast,
  log: Logger = rootLogger
): Promise<boolean> {
  const plog = log.child({ podcastId: podcast.id });

  if (podcast.status === 'transcribing' && podcast.transcription_job_id) {
    const jobId = podcast.transcription_job_id;

    let job;
    try {
      job = await getTranscriptionJob(jobId);
    } catch (error) {
      plog.warn('pipeline.job_check_failed', { jobId, error });
      return false;
    }

    if (job.status === 'error') {
      const claimed = await claimStatus(db, podcast.id, 'transcribing', 'error');
      if (claimed) {
        await markError(db, podcast.id, job.error);
        plog.warn('pipeline.transcription_failed', { jobId, reason: job.error });
      }
      return claimed;
    }

    if (job.status === 'completed') {
      const claimed = await claimStatus(db, podcast.id, 'transcribing', 'processing');
      if (claimed) {
        const completed = job;
        runInBackground(plog, 'process', () =>
          processCompletedJob(db, podcast.id, jobId, plog, completed)
        );
      }
      return claimed;
    }

    return false;
  }

  if (podcast.status === 'processing') {
    const age = Date.now() - new Date(podcast.updated_at).getTime();
    if (age < PROCESSING_STALE_MS) return false;

    // Re-claim an abandoned run; the updated_at match makes this a compare-and-swap
    const { data, error } = await db
      .from('podcasts')
      .update({ updated_at: new Date().toISOString() })
      .eq('id', podcast.id)
      .eq('status', 'processing')
      .eq('updated_at', podcast.updated_at)
      .select('id');

    if (error || !data || data.length !== 1) return false;

    plog.warn('pipeline.resuming_stale_processing', { ageMs: age });
    if (!podcast.transcript && podcast.transcription_job_id) {
      const jobId = podcast.transcription_job_id;
      runInBackground(plog, 'process', () => processCompletedJob(db, podcast.id, jobId, plog));
    } else {
      runInBackground(plog, 'reindex', async () => {
        await indexPodcast(db, podcast.id, plog);
      });
    }
    return true;
  }

  return false;
}

// ============================================
// 3. PROCESS
// ============================================

/**
 * Turn a completed AssemblyAI job into a ready podcast.
 * Expects the podcast to be claimed in 'processing'.
 */
export async function processCompletedJob(
  db: Db,
  podcastId: string,
  jobId: string,
  log: Logger = rootLogger,
  /** Result already fetched by the caller, to avoid downloading it twice */
  prefetched?: TranscriptionJob
): Promise<void> {
  const started = Date.now();

  try {
    const job = prefetched ?? (await getTranscriptionJob(jobId));
    if (job.status === 'error') {
      await markError(db, podcastId, job.error);
      return;
    }
    if (job.status !== 'completed') {
      // Should not happen; hand it back to the sync loop
      await claimStatus(db, podcastId, 'processing', 'transcribing');
      return;
    }

    // Summary and topics are nice-to-have: never fail the podcast over them
    const [summary, topics] = await Promise.all([
      generateSummary(job.plainText).catch((error) => {
        log.warn('pipeline.summary_failed', { error });
        return null;
      }),
      extractTopics(job.plainText).catch(() => [] as string[]),
    ]);

    // Save the transcript first so a later failure only needs re-indexing
    const { error: saveError } = await db
      .from('podcasts')
      .update({
        transcript: job.transcript,
        summary,
        topics,
        ...(job.durationSeconds ? { duration: job.durationSeconds } : {}),
        updated_at: new Date().toISOString(),
      })
      .eq('id', podcastId)
      .eq('transcription_job_id', jobId);

    if (saveError) {
      throw new Error(`Failed to save transcript: ${saveError.message}`);
    }

    await indexPodcast(db, podcastId, log, job.transcript);

    // We have our copy; remove the user's audio/transcript from AssemblyAI
    try {
      await deleteTranscriptionJob(jobId);
    } catch (error) {
      log.warn('pipeline.assemblyai_delete_failed', { jobId, error });
    }

    log.info('pipeline.processed', { jobId, durationMs: Date.now() - started });
  } catch (error) {
    log.error('pipeline.process_failed', { jobId, error });
    await markError(db, podcastId, 'Processing failed. Please try again.');
  }
}

/**
 * (Re)build the search index from the stored transcript and mark the
 * podcast ready. Throws on failure after marking the podcast as errored.
 */
export async function indexPodcast(
  db: Db,
  podcastId: string,
  log: Logger = rootLogger,
  transcriptOverride?: string
): Promise<number> {
  try {
    let transcript = transcriptOverride;
    if (transcript === undefined) {
      const { data, error } = await db
        .from('podcasts')
        .select('transcript')
        .eq('id', podcastId)
        .single();
      if (error) throw new Error(`Failed to load transcript: ${error.message}`);
      transcript = data?.transcript ?? '';
    }

    if (!transcript || !transcript.trim()) {
      throw new PipelineError('This podcast has no transcript to index.');
    }

    const chunks = chunkTranscript(transcript);
    const embeddings = await generateEmbeddings(chunks.map((chunk) => chunk.content));
    const count = await replacePodcastChunks(db, podcastId, chunks, embeddings);

    const { error: readyError } = await db
      .from('podcasts')
      .update({ status: 'ready', error_message: null, updated_at: new Date().toISOString() })
      .eq('id', podcastId);

    if (readyError) {
      throw new Error(`Failed to mark podcast ready: ${readyError.message}`);
    }

    log.info('pipeline.indexed', { chunks: count });
    return count;
  } catch (error) {
    log.error('pipeline.index_failed', { error });
    await markError(
      db,
      podcastId,
      error instanceof PipelineError ? error.message : 'Indexing failed. Please try again.'
    );
    throw error;
  }
}

/** Errors whose message is safe and useful to show to the user */
export class PipelineError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PipelineError';
  }
}

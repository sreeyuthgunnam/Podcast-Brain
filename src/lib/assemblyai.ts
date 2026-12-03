/**
 * AssemblyAI integration (background jobs)
 *
 * Transcription is submitted as a job and returns immediately. The result is
 * picked up later, either by an AssemblyAI webhook (if configured) or by the
 * app's status sync while the user has the app open. Nothing waits inside a
 * single long HTTP request any more.
 */

import 'server-only';
import { AssemblyAI } from 'assemblyai';
import { getServerEnv } from '@/lib/env';
import { formatTranscript, transcriptToPlainText } from '@/lib/transcript';

/** Header AssemblyAI sends back on webhook calls; value is ASSEMBLYAI_WEBHOOK_SECRET */
export const WEBHOOK_AUTH_HEADER = 'x-podcast-brain-webhook-secret';

let client: AssemblyAI | null = null;

function getClient(): AssemblyAI {
  if (!client) {
    client = new AssemblyAI({ apiKey: getServerEnv().ASSEMBLYAI_API_KEY });
  }
  return client;
}

export class TranscriptionError extends Error {
  constructor(message: string, public readonly code: string = 'TRANSCRIPTION_ERROR') {
    super(message);
    this.name = 'TranscriptionError';
  }
}

export type TranscriptionJob =
  | { status: 'queued' | 'processing' }
  | { status: 'error'; error: string }
  | {
      status: 'completed';
      /** Formatted, timestamped transcript to store (see lib/transcript.ts) */
      transcript: string;
      /** Plain text for summaries / topic extraction */
      plainText: string;
      /** Audio duration in whole seconds, if reported */
      durationSeconds: number | null;
    };

/**
 * Submit a transcription job. Returns the AssemblyAI transcript id.
 */
export async function submitTranscriptionJob(
  audioUrl: string,
  webhook?: { url: string; secret: string }
): Promise<string> {
  try {
    const job = await getClient().transcripts.submit({
      audio_url: audioUrl,
      punctuate: true,
      format_text: true,
      speaker_labels: true,
      ...(webhook
        ? {
            webhook_url: webhook.url,
            webhook_auth_header_name: WEBHOOK_AUTH_HEADER,
            webhook_auth_header_value: webhook.secret,
          }
        : {}),
    });

    if (!job.id) {
      throw new TranscriptionError('AssemblyAI did not return a job id', 'SUBMIT_FAILED');
    }
    return job.id;
  } catch (error) {
    if (error instanceof TranscriptionError) throw error;
    throw new TranscriptionError('Could not start transcription', 'SUBMIT_FAILED');
  }
}

/**
 * Fetch a job's current state. Completed jobs include the formatted transcript.
 */
export async function getTranscriptionJob(jobId: string): Promise<TranscriptionJob> {
  const job = await getClient().transcripts.get(jobId);

  if (job.status === 'queued' || job.status === 'processing') {
    return { status: job.status };
  }

  if (job.status === 'error') {
    return { status: 'error', error: describeAssemblyAIError(job.error) };
  }

  if (!job.text || !job.text.trim()) {
    return { status: 'error', error: 'No speech was detected in this audio file.' };
  }

  const transcript = formatTranscript({
    text: job.text,
    words: job.words ?? null,
    utterances: job.utterances ?? null,
  });

  return {
    status: 'completed',
    transcript,
    plainText: transcriptToPlainText(transcript),
    durationSeconds: job.audio_duration ? Math.round(job.audio_duration) : null,
  };
}

/**
 * Delete the transcript (and audio copy) from AssemblyAI once we have stored
 * it, so user data is not kept by a third party longer than needed.
 */
export async function deleteTranscriptionJob(jobId: string): Promise<void> {
  await getClient().transcripts.delete(jobId);
}

/** Map AssemblyAI's technical errors to something a user can act on */
function describeAssemblyAIError(error: string | null | undefined): string {
  const message = (error || '').toLowerCase();
  if (message.includes('download') || message.includes('url')) {
    return 'The audio file could not be read. Please upload it again.';
  }
  if (message.includes('no spoken audio') || message.includes('audio duration')) {
    return 'No speech was detected in this audio file.';
  }
  if (message.includes('format') || message.includes('codec') || message.includes('decode')) {
    return 'This audio format is not supported. Try MP3 or M4A.';
  }
  return 'Transcription failed. Please try again.';
}

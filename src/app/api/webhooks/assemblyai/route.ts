/**
 * POST /api/webhooks/assemblyai
 *
 * Called by AssemblyAI when a transcription job completes or fails, so
 * podcasts finish processing even when nobody has the app open.
 *
 * Only active when SUPABASE_SERVICE_ROLE_KEY and ASSEMBLYAI_WEBHOOK_SECRET are
 * set. Requests must carry the shared secret header we registered with the
 * job; anything else is rejected. There is no user session here, so the
 * admin client is used, always scoped to the podcast that owns the job id.
 */

import { timingSafeEqual } from 'crypto';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { WEBHOOK_AUTH_HEADER } from '@/lib/assemblyai';
import { getServerEnv, isWebhookEnabled } from '@/lib/env';
import { createLogger } from '@/lib/logger';
import { PIPELINE_COLUMNS, syncPodcast } from '@/lib/pipeline';
import { createAdminClient } from '@/lib/supabase/admin';

export const maxDuration = 300;

const payloadSchema = z.object({
  transcript_id: z.string().regex(/^[A-Za-z0-9_-]{1,100}$/),
  status: z.string(),
});

function secretMatches(received: string | null, expected: string): boolean {
  if (!received) return false;
  const a = Buffer.from(received);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function POST(request: NextRequest) {
  if (!isWebhookEnabled()) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 });
  }

  const log = createLogger({ route: 'webhook-assemblyai' });

  if (!secretMatches(request.headers.get(WEBHOOK_AUTH_HEADER), getServerEnv().ASSEMBLYAI_WEBHOOK_SECRET!)) {
    log.warn('webhook.unauthorized');
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const parsed = payloadSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: 'Invalid payload' }, { status: 400 });
  }

  const jobId = parsed.data.transcript_id;
  const db = createAdminClient();

  const { data: podcast, error } = await db
    .from('podcasts')
    .select(PIPELINE_COLUMNS)
    .eq('transcription_job_id', jobId)
    .maybeSingle();

  if (error) {
    log.error('webhook.lookup_failed', { jobId, error });
    // 5xx makes AssemblyAI retry later
    return NextResponse.json({ error: 'Lookup failed' }, { status: 500 });
  }

  if (!podcast) {
    // Podcast deleted or job replaced by a retry: nothing to do
    log.info('webhook.unknown_job', { jobId });
    return NextResponse.json({ ok: true });
  }

  await syncPodcast(db, podcast, log.child({ jobId }));
  return NextResponse.json({ ok: true });
}

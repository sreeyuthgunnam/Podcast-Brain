/**
 * POST /api/podcasts/sync
 *
 * Advances all of the user's in-flight podcasts (used by the dashboard and
 * library while something is processing) and returns their current state.
 */

import { NextResponse } from 'next/server';
import { requireUser } from '@/lib/api';
import { createLogger } from '@/lib/logger';
import { PIPELINE_COLUMNS, syncPodcast } from '@/lib/pipeline';
import { PODCAST_LIST_COLUMNS } from '@/lib/podcast-columns';

export const maxDuration = 300;

/** Bound the work done per request */
const MAX_IN_FLIGHT = 10;

export async function POST() {
  const auth = await requireUser();
  if (auth.response) return auth.response;
  const { supabase, user } = auth;

  const log = createLogger({ route: 'podcast-sync', userId: user.id });

  const { data: inFlight, error } = await supabase
    .from('podcasts')
    .select(PIPELINE_COLUMNS)
    .eq('user_id', user.id)
    .in('status', ['transcribing', 'processing'])
    .order('created_at', { ascending: false })
    .limit(MAX_IN_FLIGHT);

  if (error) {
    log.error('sync.load_failed', { error });
    return NextResponse.json({ success: false, error: 'Failed to sync' }, { status: 500 });
  }

  const ids = (inFlight ?? []).map((podcast) => podcast.id);
  for (const podcast of inFlight ?? []) {
    await syncPodcast(supabase, podcast, log);
  }

  if (ids.length === 0) {
    return NextResponse.json({ podcasts: [] });
  }

  const { data: podcasts } = await supabase
    .from('podcasts')
    .select(PODCAST_LIST_COLUMNS)
    .in('id', ids);

  return NextResponse.json(
    { podcasts: podcasts ?? [] },
    { headers: { 'Cache-Control': 'private, no-store' } }
  );
}

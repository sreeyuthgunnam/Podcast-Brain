/**
 * GET /api/podcasts/[id]/audio
 *
 * Returns a short-lived signed URL for the podcast's audio. The bucket is
 * private; the URL is created with the user's session, so storage RLS
 * guarantees it can only be for their own file.
 */

import { NextRequest, NextResponse } from 'next/server';
import { jsonError, requireUser, uuidSchema } from '@/lib/api';
import { AUDIO_BUCKET, getAudioPath, isOwnedAudioPath } from '@/lib/audio-path';

const URL_TTL_SECONDS = 60 * 60;

interface RouteParams {
  params: Promise<{ id: string }>;
}

export async function GET(_request: NextRequest, { params }: RouteParams) {
  const { id } = await params;
  if (!uuidSchema.safeParse(id).success) return jsonError(404, 'Podcast not found');

  const auth = await requireUser();
  if (auth.response) return auth.response;
  const { supabase, user } = auth;

  const { data: podcast } = await supabase
    .from('podcasts')
    .select('user_id, audio_path, audio_url')
    .eq('id', id)
    .single();

  if (!podcast || podcast.user_id !== user.id) {
    return jsonError(404, 'Podcast not found');
  }

  const path = getAudioPath(podcast);
  if (!path || !isOwnedAudioPath(path, user.id)) {
    return jsonError(404, 'No audio file for this podcast');
  }

  const { data, error } = await supabase.storage
    .from(AUDIO_BUCKET)
    .createSignedUrl(path, URL_TTL_SECONDS);

  if (error || !data?.signedUrl) {
    return jsonError(404, 'Audio file not found');
  }

  return NextResponse.json(
    {
      url: data.signedUrl,
      expiresAt: new Date(Date.now() + URL_TTL_SECONDS * 1000).toISOString(),
    },
    { headers: { 'Cache-Control': 'private, no-store' } }
  );
}

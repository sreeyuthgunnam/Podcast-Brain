/**
 * GET    /api/chat/history?podcastId=<uuid>  -> last 50 messages (oldest first)
 * DELETE /api/chat/history?podcastId=<uuid>  -> clear that conversation
 *
 * Omit podcastId for the "all podcasts" conversation.
 */

import { NextRequest, NextResponse } from 'next/server';
import { jsonError, requireUser, uuidSchema } from '@/lib/api';
import { clearHistory, loadRecentHistory } from '@/lib/chat-history';
import { createLogger } from '@/lib/logger';

const HISTORY_LIMIT = 50;

function readPodcastId(request: NextRequest): { podcastId: string | null; invalid: boolean } {
  const value = request.nextUrl.searchParams.get('podcastId');
  if (!value) return { podcastId: null, invalid: false };
  return uuidSchema.safeParse(value).success
    ? { podcastId: value, invalid: false }
    : { podcastId: null, invalid: true };
}

export async function GET(request: NextRequest) {
  const auth = await requireUser();
  if (auth.response) return auth.response;

  const { podcastId, invalid } = readPodcastId(request);
  if (invalid) return jsonError(400, 'Invalid podcastId');

  try {
    const messages = await loadRecentHistory(auth.supabase, podcastId, HISTORY_LIMIT);
    return NextResponse.json({ messages }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error) {
    createLogger({ route: 'chat-history' }).error('chat_history.load_failed', { error });
    return jsonError(500, 'Failed to load chat history');
  }
}

export async function DELETE(request: NextRequest) {
  const auth = await requireUser();
  if (auth.response) return auth.response;

  const { podcastId, invalid } = readPodcastId(request);
  if (invalid) return jsonError(400, 'Invalid podcastId');

  try {
    await clearHistory(auth.supabase, podcastId);
    return NextResponse.json({ success: true });
  } catch (error) {
    createLogger({ route: 'chat-history' }).error('chat_history.clear_failed', { error });
    return jsonError(500, 'Failed to clear chat history');
  }
}

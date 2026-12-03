/**
 * Chat history persistence (public.chat_messages, protected by RLS)
 *
 * A conversation is scoped to (user, podcast): podcast_id NULL means the
 * "all podcasts" chat.
 */

import 'server-only';
import type { Db } from '@/lib/vectors';
import type { ChatMessage, ChatSource } from '@/types';

const HISTORY_COLUMNS = 'id, user_id, podcast_id, role, content, sources, created_at';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function scoped(query: any, podcastId: string | null) {
  return podcastId ? query.eq('podcast_id', podcastId) : query.is('podcast_id', null);
}

/** Most recent messages in chronological order */
export async function loadRecentHistory(
  db: Db,
  podcastId: string | null,
  limit: number
): Promise<ChatMessage[]> {
  const { data, error } = await scoped(
    db.from('chat_messages').select(HISTORY_COLUMNS),
    podcastId
  )
    .order('created_at', { ascending: false })
    .limit(limit);

  if (error) throw new Error(`Failed to load chat history: ${error.message}`);
  return ((data ?? []) as ChatMessage[]).reverse();
}

export async function saveExchange(
  db: Db,
  exchange: {
    userId: string;
    podcastId: string | null;
    question: string;
    answer: string;
    sources: ChatSource[];
  }
): Promise<{ assistantId: string }> {
  // Explicit timestamps keep question-before-answer ordering stable
  const now = Date.now();
  const { data, error } = await db
    .from('chat_messages')
    .insert([
      {
        user_id: exchange.userId,
        podcast_id: exchange.podcastId,
        role: 'user',
        content: exchange.question,
        sources: null,
        created_at: new Date(now).toISOString(),
      },
      {
        user_id: exchange.userId,
        podcast_id: exchange.podcastId,
        role: 'assistant',
        content: exchange.answer,
        sources: exchange.sources,
        created_at: new Date(now + 1).toISOString(),
      },
    ])
    .select('id, role');

  if (error) throw new Error(`Failed to save chat: ${error.message}`);
  const assistant = (data ?? []).find((row: { role: string }) => row.role === 'assistant');
  return { assistantId: assistant?.id };
}

export async function clearHistory(db: Db, podcastId: string | null): Promise<void> {
  const { error } = await scoped(db.from('chat_messages').delete(), podcastId);
  if (error) throw new Error(`Failed to clear chat history: ${error.message}`);
}

export { HISTORY_COLUMNS };

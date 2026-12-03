/**
 * POST /api/chat
 *
 * RAG chat over the signed-in user's podcasts:
 * 1. Rate limit (each message costs an embedding + a completion)
 * 2. Load recent conversation history from the database
 * 3. Vector search over the user's own chunks (optionally one podcast)
 * 4. Answer with OpenAI, citing sources
 * 5. Save both messages so history survives reloads and devices
 */

import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { jsonError, parseJsonBody, requireUser } from '@/lib/api';
import { loadRecentHistory, saveExchange } from '@/lib/chat-history';
import { createLogger } from '@/lib/logger';
import { chatWithContext } from '@/lib/openai';
import { enforceRateLimit } from '@/lib/rate-limit';
import { searchSimilarChunks } from '@/lib/vectors';
import type { ChatSource } from '@/types';

export const maxDuration = 60;

const bodySchema = z.object({
  message: z.string().trim().min(1, 'Message is required').max(2000, 'Message too long'),
  // null/omitted = search across all of the user's podcasts
  podcastId: z.string().uuid('Invalid podcast ID').nullish(),
});

/** Cosine similarity cut-off for text-embedding-3-small */
const SIMILARITY_THRESHOLD = 0.3;

const NO_RESULTS_REPLY =
  "I couldn't find anything relevant in your podcasts to answer that. Try asking about a topic covered in your uploads.";

export async function POST(request: NextRequest) {
  const auth = await requireUser();
  if (auth.response) return auth.response;
  const { supabase, user } = auth;

  const body = await parseJsonBody(request, bodySchema);
  if (body.response) return body.response;
  const { message } = body.data;
  const podcastId = body.data.podcastId ?? null;

  const log = createLogger({ route: 'chat', userId: user.id, podcastId });

  if (podcastId) {
    // RLS makes other users' podcasts invisible, so this is also the ownership check
    const { data: podcast } = await supabase
      .from('podcasts')
      .select('id')
      .eq('id', podcastId)
      .maybeSingle();
    if (!podcast) return jsonError(404, 'Podcast not found');
  }

  const limited = await enforceRateLimit(supabase, 'chat');
  if (limited) return limited;

  try {
    const [history, results] = await Promise.all([
      loadRecentHistory(supabase, podcastId, 10),
      searchSimilarChunks(supabase, message, {
        podcastId: podcastId ?? undefined,
        limit: 5,
        similarityThreshold: SIMILARITY_THRESHOLD,
      }),
    ]);

    let response = NO_RESULTS_REPLY;
    let sources: ChatSource[] = [];

    if (results.length > 0) {
      const context = results
        .map((r, i) => `[Source ${i + 1} - ${r.podcastTitle}]\n${r.content}`)
        .join('\n\n');

      response = await chatWithContext(
        message,
        context,
        history.map(({ role, content }) => ({ role, content: content.slice(0, 4000) }))
      );

      sources = results.map((r) => ({
        podcast_id: r.podcastId,
        podcast_title: r.podcastTitle,
        chunk_content: r.content.length > 400 ? `${r.content.slice(0, 400)}...` : r.content,
        start_time: r.startTime,
        similarity: r.similarity,
      }));
    }

    const saved = await saveExchange(supabase, {
      userId: user.id,
      podcastId,
      question: message,
      answer: response,
      sources,
    }).catch((error) => {
      // The answer is still useful even if history could not be saved
      log.warn('chat.save_failed', { error });
      return null;
    });

    return NextResponse.json({
      id: saved?.assistantId ?? null,
      response,
      sources,
    });
  } catch (error) {
    log.error('chat.failed', { error });
    return jsonError(500, 'Failed to process chat. Please try again.');
  }
}

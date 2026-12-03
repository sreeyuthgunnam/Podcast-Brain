/**
 * Chat API Route
 * POST: RAG-powered chat with podcast content
 * - Receives user message (+ recent history for follow-up questions)
 * - Generates embedding for query
 * - Searches the user's own chunks in pgvector
 * - Constructs prompt with context
 * - Returns response from OpenAI
 */

import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { createClient } from '@/lib/supabase/server';
import { searchSimilarChunks } from '@/lib/vectors';
import { chatWithContext } from '@/lib/openai';
import { enforceRateLimit } from '@/lib/rate-limit';

// ============================================
// VALIDATION
// ============================================

const chatRequestSchema = z.object({
  message: z.string().trim().min(1, 'Message is required').max(2000, 'Message too long'),
  // null/omitted = search across all of the user's podcasts
  podcastId: z.string().uuid('Invalid podcast ID').nullish(),
  history: z
    .array(
      z.object({
        role: z.enum(['user', 'assistant']),
        // Long assistant answers are trimmed rather than rejected
        content: z.string().max(20000).transform((text) => text.slice(0, 4000)),
      })
    )
    .max(10)
    .optional(),
});

/** Cosine similarity cut-off for text-embedding-3-small */
const SIMILARITY_THRESHOLD = 0.3;

// ============================================
// POST /api/chat
// ============================================

export async function POST(request: NextRequest) {
  try {
    const supabase = await createClient();

    // Check authentication
    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser();

    if (authError || !user) {
      return NextResponse.json(
        { error: 'Unauthorized' },
        { status: 401 }
      );
    }

    // Parse and validate request body
    let body: z.infer<typeof chatRequestSchema>;
    try {
      const rawBody = await request.json();
      body = chatRequestSchema.parse(rawBody);
    } catch (error) {
      if (error instanceof z.ZodError) {
        return NextResponse.json(
          { error: 'Invalid request', details: error.issues },
          { status: 400 }
        );
      }
      return NextResponse.json(
        { error: 'Invalid request body' },
        { status: 400 }
      );
    }

    const { message, podcastId, history } = body;

    // Per-user limit (OpenAI embeddings + chat completion per message)
    const limited = await enforceRateLimit(supabase, 'chat');
    if (limited) return limited;

    // Search for relevant chunks (always scoped to the signed-in user)
    const searchResults = await searchSimilarChunks(message, {
      podcastId: podcastId ?? undefined,
      limit: 5,
      similarityThreshold: SIMILARITY_THRESHOLD,
    });

    // If no relevant content found
    if (searchResults.length === 0) {
      return NextResponse.json({
        response: "I couldn't find any relevant content in your podcasts to answer this question. Try asking something related to the topics covered in your uploaded podcasts.",
        sources: [],
      });
    }

    // Build context from search results
    const context = searchResults
      .map((r, i) => `[Source ${i + 1} - ${r.podcastTitle}]\n${r.content}`)
      .join('\n\n');

    // Generate response with OpenAI
    const response = await chatWithContext(message, context, history);

    // Format sources for response
    const sources = searchResults.map((r) => ({
      podcastId: r.podcastId,
      podcastTitle: r.podcastTitle,
      content: r.content.substring(0, 200) + (r.content.length > 200 ? '...' : ''),
      startTime: r.startTime,
      similarity: r.similarity,
    }));

    return NextResponse.json({
      response,
      sources,
    });
  } catch (error) {
    console.error('[Chat] Error:', error);
    return NextResponse.json(
      { error: 'Failed to process chat. Please try again.' },
      { status: 500 }
    );
  }
}

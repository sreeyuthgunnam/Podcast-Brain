/**
 * Vector storage and search (pgvector via Supabase)
 *
 * Every function takes the Supabase client to use, so the same code runs with
 * the signed-in user's client (RLS applies) or, for webhooks, the admin client.
 */

import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import { generateEmbedding } from '@/lib/openai';
import type { Chunk } from '@/lib/chunking';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Db = SupabaseClient<any, any, any>;

export interface SearchResult {
  chunkId: string;
  podcastId: string;
  podcastTitle: string;
  content: string;
  startTime: number | null;
  endTime: number | null;
  similarity: number;
}

export interface SearchOptions {
  podcastId?: string;
  limit?: number;
  similarityThreshold?: number;
}

const DEFAULT_LIMIT = 5;
/** Cosine similarity cut-off; text-embedding-3-small scores relevant text ~0.3-0.6 */
const DEFAULT_SIMILARITY_THRESHOLD = 0.3;
const INSERT_BATCH_SIZE = 100;

/**
 * Replace all chunks of a podcast with freshly embedded ones.
 * `embeddings[i]` must belong to `chunks[i]`.
 */
export async function replacePodcastChunks(
  db: Db,
  podcastId: string,
  chunks: Chunk[],
  embeddings: number[][]
): Promise<number> {
  if (chunks.length !== embeddings.length) {
    throw new Error('Chunk/embedding count mismatch');
  }

  const rows = chunks
    .map((chunk, i) => ({ chunk, embedding: embeddings[i] }))
    .filter(({ embedding }) => embedding && embedding.length > 0)
    .map(({ chunk, embedding }) => ({
      podcast_id: podcastId,
      content: chunk.content,
      embedding: JSON.stringify(embedding),
      chunk_index: chunk.chunkIndex,
      start_time: chunk.startTime,
      end_time: chunk.endTime,
    }));

  const { error: deleteError } = await db
    .from('podcast_chunks')
    .delete()
    .eq('podcast_id', podcastId);

  if (deleteError) {
    throw new Error(`Failed to delete old chunks: ${deleteError.message}`);
  }

  for (let i = 0; i < rows.length; i += INSERT_BATCH_SIZE) {
    const { error } = await db
      .from('podcast_chunks')
      .insert(rows.slice(i, i + INSERT_BATCH_SIZE));

    if (error) {
      throw new Error(`Failed to insert chunks: ${error.message}`);
    }
  }

  return rows.length;
}

/**
 * Search the signed-in user's chunks for ones similar to the query.
 *
 * Scoping to the current user happens inside the database: match_chunks()
 * is SECURITY INVOKER and filters on auth.uid(), so a caller can never
 * search another user's podcasts, even by passing their podcast id.
 * Must be called with the user's client, not the admin client.
 */
export async function searchSimilarChunks(
  db: Db,
  query: string,
  options: SearchOptions = {}
): Promise<SearchResult[]> {
  const {
    podcastId,
    limit = DEFAULT_LIMIT,
    similarityThreshold = DEFAULT_SIMILARITY_THRESHOLD,
  } = options;

  const queryEmbedding = await generateEmbedding(query);

  const { data, error } = await db.rpc('match_chunks', {
    query_embedding: `[${queryEmbedding.join(',')}]`,
    match_threshold: similarityThreshold,
    match_count: limit,
    filter_podcast_id: podcastId || null,
  });

  if (error) {
    // No fallback to unranked chunks: answers built on random context look
    // plausible but are wrong. Surface the failure instead.
    throw new Error(`Vector search failed: ${error.message}`);
  }

  return (data || []).map((row: {
    chunk_id: string;
    podcast_id: string;
    podcast_title: string;
    content: string;
    start_time: number | null;
    end_time: number | null;
    similarity: number;
  }) => ({
    chunkId: row.chunk_id,
    podcastId: row.podcast_id,
    podcastTitle: row.podcast_title,
    content: row.content,
    startTime: row.start_time,
    endTime: row.end_time,
    similarity: row.similarity,
  }));
}

/** Number of indexed chunks for a podcast */
export async function getChunkCount(db: Db, podcastId: string): Promise<number> {
  const { count, error } = await db
    .from('podcast_chunks')
    .select('id', { count: 'exact', head: true })
    .eq('podcast_id', podcastId);

  if (error) {
    throw new Error(`Failed to count chunks: ${error.message}`);
  }

  return count || 0;
}

/**
 * Vector Database Utilities
 * - Index podcast chunks with embeddings
 * - Semantic search using pgvector
 * - Delete podcast chunks
 */

import { createClient } from '@/lib/supabase/server';
import { generateEmbedding, generateEmbeddings } from '@/lib/openai';
import { chunkTranscript } from '@/lib/chunking';

// ============================================================================
// Types
// ============================================================================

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

interface PodcastChunkInsert {
  podcast_id: string;
  content: string;
  embedding: string;
  chunk_index: number;
  start_time: number | null;
  end_time: number | null;
}

// ============================================================================
// Constants
// ============================================================================

const DEFAULT_LIMIT = 5;
/** Cosine similarity cut-off; text-embedding-3-small scores relevant text ~0.3-0.6 */
const DEFAULT_SIMILARITY_THRESHOLD = 0.3;
const BATCH_SIZE = 20; // Process embeddings in batches

// ============================================================================
// Index Podcast Chunks
// ============================================================================

/**
 * Index podcast transcript by chunking, generating embeddings, and storing in DB
 * @param podcastId - The podcast ID to index
 * @param userId - The user ID (for ownership verification)
 */
export async function indexPodcastChunks(
  podcastId: string,
  userId: string
): Promise<void> {
  const supabase = await createClient();

  // Fetch podcast with transcript
  const { data: podcast, error: fetchError } = await supabase
    .from('podcasts')
    .select('id, title, transcript, user_id')
    .eq('id', podcastId)
    .single();

  if (fetchError) {
    throw new Error(`Failed to fetch podcast: ${fetchError.message}`);
  }

  if (!podcast) {
    throw new Error('Podcast not found');
  }

  // Verify ownership
  if (podcast.user_id !== userId) {
    throw new Error('Unauthorized: You do not own this podcast');
  }

  if (!podcast.transcript) {
    throw new Error('Podcast has no transcript to index');
  }

  // Chunk the transcript
  const chunks = chunkTranscript(podcast.transcript);

  if (chunks.length === 0) {
    await deletePodcastChunks(podcastId);
    return;
  }

  // Process chunks in batches to avoid rate limits
  const chunkInserts: PodcastChunkInsert[] = [];

  for (let i = 0; i < chunks.length; i += BATCH_SIZE) {
    const batchChunks = chunks.slice(i, i + BATCH_SIZE);
    const batchTexts = batchChunks.map((c) => c.content);

    // Generate embeddings for batch
    const embeddings = await generateEmbeddings(batchTexts);

    // Prepare inserts
    for (let j = 0; j < batchChunks.length; j++) {
      const chunk = batchChunks[j];
      const embedding = embeddings[j];

      chunkInserts.push({
        podcast_id: podcastId,
        content: chunk.content,
        embedding: JSON.stringify(embedding),
        chunk_index: chunk.chunkIndex,
        start_time: chunk.startTime,
        end_time: chunk.endTime,
      });
    }
  }

  // Only replace the old chunks once every embedding has been generated,
  // so a failed OpenAI call does not leave the podcast with no chunks
  await deletePodcastChunks(podcastId);

  // Insert all chunks in batches
  const insertBatchSize = 100;
  for (let i = 0; i < chunkInserts.length; i += insertBatchSize) {
    const batch = chunkInserts.slice(i, i + insertBatchSize);

    const { error: insertError } = await supabase
      .from('podcast_chunks')
      .insert(batch);

    if (insertError) {
      throw new Error(`Failed to insert chunks: ${insertError.message}`);
    }
  }

  // Update podcast status to indicate indexing is complete
  const { error: updateError } = await supabase
    .from('podcasts')
    .update({ status: 'ready' })
    .eq('id', podcastId);

  if (updateError) {
    console.error(`Failed to update podcast status: ${updateError.message}`);
  }
}

// ============================================================================
// Search Similar Chunks
// ============================================================================

/**
 * Search the signed-in user's chunks for ones similar to the query.
 *
 * Scoping to the current user happens inside the database: match_chunks()
 * is SECURITY INVOKER and filters on auth.uid(), so a caller can never
 * search another user's podcasts, even by passing their podcast id.
 *
 * @param query - The search query
 * @param options - Search options (podcastId filter, limit, threshold)
 */
export async function searchSimilarChunks(
  query: string,
  options: SearchOptions = {}
): Promise<SearchResult[]> {
  const {
    podcastId,
    limit = DEFAULT_LIMIT,
    similarityThreshold = DEFAULT_SIMILARITY_THRESHOLD,
  } = options;

  const supabase = await createClient();

  // Generate embedding for the query
  const queryEmbedding = await generateEmbedding(query);

  const { data, error } = await supabase.rpc('match_chunks', {
    query_embedding: `[${queryEmbedding.join(',')}]`,
    match_threshold: similarityThreshold,
    match_count: limit,
    filter_podcast_id: podcastId || null,
  });

  if (error) {
    // Do not fall back to unranked chunks: answers built on random context
    // look plausible but are wrong. Surface the failure instead.
    console.error('[Search] match_chunks failed:', error.message);
    throw new Error('Vector search failed');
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

// ============================================================================
// Delete Podcast Chunks
// ============================================================================

/**
 * Delete all chunks for a specific podcast
 * @param podcastId - The podcast ID whose chunks should be deleted
 */
export async function deletePodcastChunks(podcastId: string): Promise<void> {
  const supabase = await createClient();

  const { error } = await supabase
    .from('podcast_chunks')
    .delete()
    .eq('podcast_id', podcastId);

  if (error) {
    throw new Error(`Failed to delete chunks: ${error.message}`);
  }
}

// ============================================================================
// Utility Functions
// ============================================================================

/**
 * Get the count of chunks for a podcast
 * @param podcastId - The podcast ID
 */
export async function getChunkCount(podcastId: string): Promise<number> {
  const supabase = await createClient();

  const { count, error } = await supabase
    .from('podcast_chunks')
    .select('*', { count: 'exact', head: true })
    .eq('podcast_id', podcastId);

  if (error) {
    throw new Error(`Failed to count chunks: ${error.message}`);
  }

  return count || 0;
}

/**
 * Check if a podcast has been indexed
 * @param podcastId - The podcast ID
 */
export async function isPodcastIndexed(podcastId: string): Promise<boolean> {
  const count = await getChunkCount(podcastId);
  return count > 0;
}

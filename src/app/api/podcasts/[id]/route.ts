/**
 * Single Podcast API Route
 * 
 * GET /api/podcasts/[id] - Get podcast by ID with chunks count
 * PATCH /api/podcasts/[id] - Update podcast metadata
 * DELETE /api/podcasts/[id] - Delete podcast and associated data
 */

import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { createClient } from '@/lib/supabase/server';
import { AUDIO_BUCKET, getAudioPath, isOwnedAudioPath } from '@/lib/audio-path';
import type { Podcast } from '@/types';
import { logger } from '@/lib/logger';

// ============================================
// TYPES
// ============================================

interface RouteParams {
  params: Promise<{
    id: string;
  }>;
}

// ============================================
// VALIDATION SCHEMAS
// ============================================

// Only user-editable metadata. Processing fields (status, transcript, summary,
// topics, error_message) are owned by the server pipeline.
const updatePodcastSchema = z
  .object({
    title: z.string().trim().min(1).max(255).optional(),
    description: z.string().max(5000).nullable().optional(),
  })
  .strict()
  .refine((body) => body.title !== undefined || body.description !== undefined, {
    message: 'Nothing to update',
  });

type UpdatePodcastInput = z.infer<typeof updatePodcastSchema>;

const idSchema = z.string().uuid();

function notFound() {
  return NextResponse.json({ error: 'Podcast not found' }, { status: 404 });
}

// ============================================
// GET /api/podcasts/[id]
// ============================================

/**
 * Get a single podcast by ID
 * 
 * Returns podcast with chunks count
 * Verifies ownership
 */
export async function GET(request: NextRequest, { params }: RouteParams) {
  try {
    const { id } = await params;
    if (!idSchema.safeParse(id).success) return notFound();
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

    // Fetch podcast
    const { data: podcast, error: fetchError } = await supabase
      .from('podcasts')
      .select('*')
      .eq('id', id)
      .single();

    if (fetchError || !podcast) {
      return NextResponse.json(
        { error: 'Podcast not found' },
        { status: 404 }
      );
    }

    // Verify ownership
    if (podcast.user_id !== user.id) {
      return NextResponse.json(
        { error: 'Forbidden' },
        { status: 403 }
      );
    }

    // Get chunks count
    const { count: chunksCount } = await supabase
      .from('podcast_chunks')
      .select('*', { count: 'exact', head: true })
      .eq('podcast_id', id);

    return NextResponse.json({
      data: {
        ...podcast,
        chunks_count: chunksCount || 0,
      } as Podcast & { chunks_count: number },
    });
  } catch (error) {
    logger.error('podcast.get_failed', { error: error });
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    );
  }
}

// ============================================
// PATCH /api/podcasts/[id]
// ============================================

/**
 * Update a podcast
 * 
 * Updatable fields: title, description
 * Verifies ownership
 */
export async function PATCH(request: NextRequest, { params }: RouteParams) {
  try {
    const { id } = await params;
    if (!idSchema.safeParse(id).success) return notFound();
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

    // Fetch podcast to verify ownership
    const { data: existingPodcast, error: fetchError } = await supabase
      .from('podcasts')
      .select('user_id')
      .eq('id', id)
      .single();

    if (fetchError || !existingPodcast) {
      return NextResponse.json(
        { error: 'Podcast not found' },
        { status: 404 }
      );
    }

    // Verify ownership
    if (existingPodcast.user_id !== user.id) {
      return NextResponse.json(
        { error: 'Forbidden' },
        { status: 403 }
      );
    }

    // Parse and validate request body
    let body: UpdatePodcastInput;
    try {
      const rawBody = await request.json();
      body = updatePodcastSchema.parse(rawBody);
    } catch (error) {
      if (error instanceof z.ZodError) {
        return NextResponse.json(
          { error: 'Validation failed', details: error.issues },
          { status: 400 }
        );
      }
      return NextResponse.json(
        { error: 'Invalid request body' },
        { status: 400 }
      );
    }

    // Update podcast
    const { data: updatedPodcast, error: updateError } = await supabase
      .from('podcasts')
      .update({
        ...body,
        updated_at: new Date().toISOString(),
      })
      .eq('id', id)
      .select()
      .single();

    if (updateError) {
      logger.error('podcast.update_failed', { error: updateError });
      return NextResponse.json(
        { error: 'Failed to update podcast' },
        { status: 500 }
      );
    }

    return NextResponse.json({
      data: updatedPodcast as Podcast,
    });
  } catch (error) {
    logger.error('podcast.patch_failed', { error: error });
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    );
  }
}

// ============================================
// DELETE /api/podcasts/[id]
// ============================================

/**
 * Delete a podcast
 * 
 * Also deletes:
 * - Audio file from storage
 * - Associated chunks (via cascade)
 * - Associated chat messages (via cascade)
 * 
 * Verifies ownership
 */
export async function DELETE(request: NextRequest, { params }: RouteParams) {
  try {
    const { id } = await params;
    if (!idSchema.safeParse(id).success) return notFound();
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

    // Fetch podcast to verify ownership and get audio path
    const { data: podcast, error: fetchError } = await supabase
      .from('podcasts')
      .select('user_id, audio_url, audio_path')
      .eq('id', id)
      .single();

    if (fetchError || !podcast) {
      return NextResponse.json(
        { error: 'Podcast not found' },
        { status: 404 }
      );
    }

    // Verify ownership
    if (podcast.user_id !== user.id) {
      return NextResponse.json(
        { error: 'Forbidden' },
        { status: 403 }
      );
    }

    // Resolve the storage path (audio_path, or derived from a legacy URL)
    const audioPath = getAudioPath(podcast);

    // Delete audio file from storage (only ever from the caller's own folder)
    if (audioPath && isOwnedAudioPath(audioPath, user.id)) {
      const { error: storageError } = await supabase.storage
        .from(AUDIO_BUCKET)
        .remove([audioPath]);

      if (storageError) {
        logger.warn('podcast.audio_delete_failed', { error: storageError });
        // Continue with podcast deletion even if storage delete fails
      }
    }

    // Delete podcast (chunks will be cascade deleted)
    const { error: deleteError } = await supabase
      .from('podcasts')
      .delete()
      .eq('id', id);

    if (deleteError) {
      logger.error('podcast.delete_failed', { error: deleteError });
      return NextResponse.json(
        { error: 'Failed to delete podcast' },
        { status: 500 }
      );
    }

    return NextResponse.json({
      message: 'Podcast deleted successfully',
    });
  } catch (error) {
    logger.error('podcast.delete_crashed', { error: error });
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    );
  }
}

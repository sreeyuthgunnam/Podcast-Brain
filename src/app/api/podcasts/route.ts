/**
 * Podcasts API Route
 * 
 * GET /api/podcasts - List podcasts for authenticated user
 * POST /api/podcasts - Create new podcast entry
 */

import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { createClient } from '@/lib/supabase/server';
import { isOwnedAudioPath } from '@/lib/audio-path';
import { PODCAST_LIST_COLUMNS } from '@/lib/podcast-columns';
import type { Podcast, PodcastListItem, PodcastStatus } from '@/types';
import { logger } from '@/lib/logger';

// ============================================
// VALIDATION SCHEMAS
// ============================================

const createPodcastSchema = z.object({
  title: z.string().trim().min(1, 'Title is required').max(255, 'Title too long'),
  description: z.string().max(5000, 'Description too long').nullable().optional(),
  // Path of the file the client uploaded to the private bucket: {user_id}/{file}.
  // Arbitrary URLs are not accepted, so the server's AssemblyAI key can only
  // ever transcribe audio the user actually uploaded.
  audio_path: z.string().min(1).max(300),
  duration: z.number().int().positive().max(24 * 60 * 60).nullable().optional(),
});

type CreatePodcastInput = z.infer<typeof createPodcastSchema>;

const listQuerySchema = z.object({
  search: z.string().max(200).optional(),
  status: z.enum(['uploading', 'transcribing', 'processing', 'ready', 'error']).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).max(100000).default(0),
});

/** Escape LIKE wildcards so a search for "50%" matches literally */
function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (c) => `\\${c}`);
}

// ============================================
// GET /api/podcasts
// ============================================

/**
 * Get podcasts for the authenticated user
 * 
 * Query params:
 * - search: Filter by title (contains)
 * - status: Filter by status
 * - limit: Number of results (default 50, max 200)
 * - offset: Pagination offset (default 0)
 */
export async function GET(request: NextRequest) {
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

    // Parse and validate query parameters
    const { searchParams } = new URL(request.url);
    const parsedQuery = listQuerySchema.safeParse({
      search: searchParams.get('search') ?? undefined,
      status: searchParams.get('status') ?? undefined,
      limit: searchParams.get('limit') ?? undefined,
      offset: searchParams.get('offset') ?? undefined,
    });

    if (!parsedQuery.success) {
      return NextResponse.json(
        { error: 'Invalid query parameters', details: parsedQuery.error.issues },
        { status: 400 }
      );
    }

    const { search, status, limit, offset } = parsedQuery.data;

    // Build query
    let query = supabase
      .from('podcasts')
      .select(PODCAST_LIST_COLUMNS, { count: 'exact' })
      .eq('user_id', user.id)
      .order('created_at', { ascending: false });

    // Apply search filter
    if (search) {
      query = query.ilike('title', `%${escapeLike(search)}%`);
    }

    // Apply status filter
    if (status) {
      query = query.eq('status', status);
    }

    // Apply pagination
    query = query.range(offset, offset + limit - 1);

    // Execute query
    const { data: podcasts, error, count } = await query;

    if (error) {
      logger.error('podcasts.list_failed', { error: error });
      return NextResponse.json(
        { error: 'Failed to fetch podcasts' },
        { status: 500 }
      );
    }

    return NextResponse.json({
      podcasts: (podcasts ?? []) as PodcastListItem[],
      total: count || 0,
    });
  } catch (error) {
    logger.error('podcasts.list_crashed', { error: error });
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    );
  }
}

// ============================================
// POST /api/podcasts
// ============================================

/**
 * Create a new podcast entry
 * 
 * Request body:
 * - title: string (required)
 * - description: string (optional)
 * - audio_path: string (required) - {user_id}/{file} in the podcast-audio bucket
 * - duration: number (optional, seconds)
 */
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
    let body: CreatePodcastInput;
    try {
      const rawBody = await request.json();
      body = createPodcastSchema.parse(rawBody);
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

    // The file must be in the caller's own folder
    if (!isOwnedAudioPath(body.audio_path, user.id)) {
      return NextResponse.json(
        { error: 'Invalid audio file path' },
        { status: 400 }
      );
    }

    // Create podcast record
    const { data: podcast, error: insertError } = await supabase
      .from('podcasts')
      .insert({
        user_id: user.id,
        title: body.title,
        description: body.description || null,
        audio_path: body.audio_path,
        audio_url: null,
        source_url: null,
        duration: body.duration || null,
        status: 'uploading' as PodcastStatus,
        topics: [],
        transcript: null,
        summary: null,
        error_message: null,
      })
      .select()
      .single();

    if (insertError) {
      logger.error('podcasts.insert_failed', { error: insertError });
      return NextResponse.json(
        { error: 'Failed to create podcast' },
        { status: 500 }
      );
    }

    return NextResponse.json(
      { data: podcast as Podcast },
      { status: 201 }
    );
  } catch (error) {
    logger.error('podcasts.create_crashed', { error: error });
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    );
  }
}

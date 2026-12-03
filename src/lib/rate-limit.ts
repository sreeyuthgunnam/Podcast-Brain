/**
 * Per-user rate limits for paid API calls (AssemblyAI / OpenAI)
 *
 * Limits are enforced in Postgres by public.consume_rate_limit() so they hold
 * across serverless instances and cannot be raised by the client.
 * See supabase/schema.sql for the actual numbers.
 */

import { NextResponse } from 'next/server';
import type { SupabaseClient } from '@supabase/supabase-js';
import { logger } from '@/lib/logger';

export type RateLimitedAction = 'transcribe' | 'index' | 'chat';

const LIMIT_MESSAGES: Record<RateLimitedAction, string> = {
  transcribe: 'Daily transcription limit reached. Please try again tomorrow.',
  index: 'Daily indexing limit reached. Please try again tomorrow.',
  chat: 'You are sending messages too quickly. Please wait a few minutes.',
};

/**
 * Record one call to `action` for the signed-in user.
 * Returns null if allowed, or an error response to return as-is.
 * Fails closed: if the limiter is unavailable, the paid call is not made.
 */
export async function enforceRateLimit(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: SupabaseClient<any, any, any>,
  action: RateLimitedAction
): Promise<NextResponse | null> {
  const { data, error } = await supabase.rpc('consume_rate_limit', { p_action: action });

  if (error) {
    logger.error('rate_limit.check_failed', { action, error });
    return NextResponse.json(
      {
        success: false,
        error: 'This feature is temporarily unavailable. Please try again later.',
      },
      { status: 503 }
    );
  }

  if (data !== true) {
    return NextResponse.json(
      { success: false, error: LIMIT_MESSAGES[action] },
      { status: 429 }
    );
  }

  return null;
}

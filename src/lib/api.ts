/**
 * Shared helpers for API route handlers
 */

import 'server-only';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import type { User } from '@supabase/supabase-js';
import { createClient, type ServerSupabaseClient } from '@/lib/supabase/server';

export const uuidSchema = z.string().uuid();

/** JSON error response with a consistent shape: { success: false, error } */
export function jsonError(status: number, error: string, extra: Record<string, unknown> = {}) {
  return NextResponse.json({ success: false, error, ...extra }, { status });
}

type AuthResult =
  | { supabase: ServerSupabaseClient; user: User; response?: undefined }
  | { response: NextResponse; supabase?: undefined; user?: undefined };

/**
 * Create the user's Supabase client and require a signed-in user.
 * Usage:
 *   const auth = await requireUser();
 *   if (auth.response) return auth.response;
 */
export async function requireUser(): Promise<AuthResult> {
  const supabase = await createClient();
  const {
    data: { user },
    error,
  } = await supabase.auth.getUser();

  if (error || !user) {
    return { response: jsonError(401, 'Unauthorized') };
  }

  return { supabase, user };
}

/** Parse a JSON body against a schema; returns a 400 response on failure */
export async function parseJsonBody<T extends z.ZodTypeAny>(
  request: Request,
  schema: T
): Promise<{ data: z.infer<T>; response?: undefined } | { response: NextResponse; data?: undefined }> {
  const raw = await request.json().catch(() => undefined);
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    return {
      response: jsonError(400, 'Invalid request', {
        details: parsed.error.issues.map((issue) => ({
          path: issue.path.join('.'),
          message: issue.message,
        })),
      }),
    };
  }
  return { data: parsed.data };
}

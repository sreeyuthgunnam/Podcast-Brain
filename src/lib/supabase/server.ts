/**
 * Supabase Server Client
 *
 * Creates a Supabase client for Server Components and Route Handlers that
 * acts as the signed-in user (cookie session), so Row Level Security applies
 * to every query.
 */

import 'server-only';
import { createServerClient } from '@supabase/ssr';
import { cookies } from 'next/headers';

export async function createClient() {
  const cookieStore = await cookies();

  return createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return cookieStore.getAll();
        },
        setAll(cookiesToSet) {
          try {
            cookiesToSet.forEach(({ name, value, options }) => {
              cookieStore.set(name, value, options);
            });
          } catch {
            // Called from a Server Component (read-only cookies), or after the
            // response was sent. Middleware refreshes the session, so this is safe.
          }
        },
      },
    }
  );
}

export type ServerSupabaseClient = Awaited<ReturnType<typeof createClient>>;

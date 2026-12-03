/**
 * Supabase service-role client (SERVER ONLY)
 *
 * Bypasses Row Level Security. Used for exactly one thing: processing an
 * AssemblyAI webhook, where there is no signed-in user. Every query made with
 * this client must be scoped explicitly (by podcast id / job id).
 *
 * Never import this from client components or use it in user-facing routes.
 */

import 'server-only';
import { createClient } from '@supabase/supabase-js';
import { getServerEnv } from '@/lib/env';

export function createAdminClient() {
  const env = getServerEnv();
  if (!env.SUPABASE_SERVICE_ROLE_KEY) {
    throw new Error('SUPABASE_SERVICE_ROLE_KEY is not configured');
  }

  return createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
}

/**
 * GET /api/health
 *
 * Uptime check for monitors (e.g. UptimeRobot, Better Stack). Reports whether
 * configuration is valid and the database is reachable, without exposing
 * any values. Returns 503 when something is wrong.
 */

import { NextResponse } from 'next/server';
import { createClient as createSupabaseClient } from '@supabase/supabase-js';
import { getServerEnv, isWebhookEnabled } from '@/lib/env';

export const dynamic = 'force-dynamic';

export async function GET() {
  const checks: Record<string, boolean> = {};

  let env;
  try {
    env = getServerEnv();
    checks.config = true;
  } catch {
    checks.config = false;
  }

  if (env) {
    try {
      // Anonymous count query: proves connectivity; RLS returns no rows
      const db = createSupabaseClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_ANON_KEY, {
        auth: { persistSession: false, autoRefreshToken: false },
      });
      const { error } = await db.from('podcasts').select('id', { head: true, count: 'exact' }).limit(1);
      checks.database = !error;
    } catch {
      checks.database = false;
    }
  }

  const healthy = Object.values(checks).every(Boolean) && checks.database !== undefined;

  return NextResponse.json(
    {
      status: healthy ? 'ok' : 'degraded',
      checks,
      backgroundProcessing: isWebhookEnabled(),
      time: new Date().toISOString(),
    },
    {
      status: healthy ? 200 : 503,
      headers: { 'Cache-Control': 'no-store' },
    }
  );
}

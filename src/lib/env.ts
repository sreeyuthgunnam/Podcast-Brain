/**
 * Server environment configuration
 *
 * Validated lazily (on first use, not at build time) so `next build` works
 * without runtime secrets, but a misconfigured deployment fails with a clear
 * message naming the missing variables instead of an obscure SDK error.
 */

import 'server-only';
import { z } from 'zod';

const serverEnvSchema = z.object({
  NEXT_PUBLIC_SUPABASE_URL: z.string().url(),
  NEXT_PUBLIC_SUPABASE_ANON_KEY: z.string().min(1),
  OPENAI_API_KEY: z.string().min(1),
  ASSEMBLYAI_API_KEY: z.string().min(1),

  // Optional: enables AssemblyAI webhooks so transcripts finish processing
  // even when nobody has the app open. Both must be set together.
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(1).optional(),
  ASSEMBLYAI_WEBHOOK_SECRET: z.string().min(32).optional(),
});

export type ServerEnv = z.infer<typeof serverEnvSchema>;

let cached: ServerEnv | null = null;

/** Treat empty strings as unset (Vercel lets you save blank values) */
function read(name: string): string | undefined {
  const value = process.env[name];
  return value && value.trim() !== '' ? value.trim() : undefined;
}

export function getServerEnv(): ServerEnv {
  if (cached) return cached;

  const parsed = serverEnvSchema.safeParse({
    NEXT_PUBLIC_SUPABASE_URL: read('NEXT_PUBLIC_SUPABASE_URL'),
    NEXT_PUBLIC_SUPABASE_ANON_KEY: read('NEXT_PUBLIC_SUPABASE_ANON_KEY'),
    OPENAI_API_KEY: read('OPENAI_API_KEY'),
    ASSEMBLYAI_API_KEY: read('ASSEMBLYAI_API_KEY'),
    SUPABASE_SERVICE_ROLE_KEY: read('SUPABASE_SERVICE_ROLE_KEY'),
    ASSEMBLYAI_WEBHOOK_SECRET: read('ASSEMBLYAI_WEBHOOK_SECRET'),
  });

  if (!parsed.success) {
    const problems = parsed.error.issues
      .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid server environment configuration: ${problems}`);
  }

  cached = parsed.data;
  return cached;
}

/** True when background processing via AssemblyAI webhooks is configured */
export function isWebhookEnabled(): boolean {
  return Boolean(read('SUPABASE_SERVICE_ROLE_KEY') && read('ASSEMBLYAI_WEBHOOK_SECRET'));
}

/** Test helper: forget the cached configuration */
export function resetServerEnvCache(): void {
  cached = null;
}

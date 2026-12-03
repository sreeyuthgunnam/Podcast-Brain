# Security

## Reporting a vulnerability

Please report security issues privately through GitHub's
[private vulnerability reporting](https://github.com/sreeyuthgunnam/Podcast-Brain/security/advisories/new)
rather than a public issue. Include steps to reproduce and the impact you observed.

## Security model

**Access control lives in the database.** Every user-facing query runs with the
signed-in user's Supabase session, so Postgres Row Level Security decides what
can be read or written. API routes add ownership checks on top, but RLS is the
boundary. Users can also talk to the Supabase REST API directly with the public
anon key, which is why limits that matter are enforced as RLS policies, check
constraints, or `SECURITY DEFINER` functions with fixed parameters.

| Asset | Protection |
|-------|------------|
| Podcasts, chunks, chat history | RLS: owner only. Chat messages may only reference the author's own podcasts. |
| Vector search (`match_chunks`) | `SECURITY INVOKER`, filters on `auth.uid()`, not executable by `anon` |
| Audio files | Private `podcast-audio` bucket; owner-only folder policies; max 100 files per user; signed URLs valid for 1 hour (3 hours for AssemblyAI) |
| Paid APIs (OpenAI, AssemblyAI) | Per-user limits in `consume_rate_limit()`; the function fixes its own limits and clients cannot read or delete usage rows |
| Audio sent for transcription | Only files in the caller's own storage folder; never client-supplied URLs |
| AssemblyAI webhook | Shared secret header (constant-time compare); payload is not trusted, job status is re-fetched from AssemblyAI |
| Service-role key | Optional; used only by the webhook handler, scoped to the podcast that owns the job id |
| Redirects | `redirectTo` accepts same-site paths only (blocks `javascript:` and open redirects) |
| Cross-site requests | `SameSite=Lax` cookies, plus middleware rejects state-changing API calls with a foreign `Origin` |
| Browser | CSP, `frame-ancestors 'none'`, `X-Frame-Options: DENY`, `nosniff`, strict referrer policy, HSTS |
| Third-party data retention | Transcripts are deleted from AssemblyAI after they are stored |

## Checks

- `tests/db/security.test.ts` runs the real SQL files and asserts the RLS
  guarantees above for anonymous and signed-in users.
- CI fails on high-severity `npm audit` findings; Dependabot keeps dependencies current.

## Operational notes

- Never set `SUPABASE_SERVICE_ROLE_KEY` as a `NEXT_PUBLIC_` variable.
- Rotate `ASSEMBLYAI_WEBHOOK_SECRET` by updating it in Vercel; jobs submitted
  before the change will fall back to polling.
- Keep Supabase Auth's **Confirm email** on and the minimum password length at 8.

# 🎙️ Podcast Brain

Upload podcast episodes, get timestamped transcripts, summaries and topics, and chat with everything you've uploaded using retrieval-augmented generation (RAG) with source citations that jump straight to the moment in the audio.

![CI](https://github.com/sreeyuthgunnam/Podcast-Brain/actions/workflows/ci.yml/badge.svg)
![Next.js](https://img.shields.io/badge/Next.js-15-black?style=flat-square&logo=next.js)
![TypeScript](https://img.shields.io/badge/TypeScript-5-blue?style=flat-square&logo=typescript)
![Supabase](https://img.shields.io/badge/Supabase-Postgres%20%2B%20pgvector-green?style=flat-square&logo=supabase)

**Live:** https://podcast-brain.vercel.app

## ✨ Features

- **Upload** MP3, WAV, M4A, OGG or WebM (50 MB on Supabase Free) with real progress and cancel
- **Background transcription** with speaker labels and timestamps (AssemblyAI); you can close the tab
- **Summaries and topics** for every episode (OpenAI `gpt-4o-mini`)
- **Chat** with one episode or your whole library; answers cite sources, and each citation plays the audio from that point
- **Saved chat history** per episode and for "all podcasts"
- **Audio player** with clickable, searchable transcript
- **Library and dashboard** with live processing status

## 🏗️ Architecture

```
Browser ──upload (signed-in, own folder only)──► Supabase Storage (private bucket)
   │
   ├─ POST /api/podcasts ─────► podcasts row (audio_path)
   ├─ POST /api/transcribe ───► AssemblyAI job (signed URL, returns in ~1s)
   │                                  │
   │        ┌─────────────────────────┘ job finishes
   │        ▼
   │   /api/webhooks/assemblyai  (optional, instant)
   │   /api/podcasts/[id]/status, /api/podcasts/sync  (polling fallback)
   │        │  claim 'transcribing' → 'processing' (atomic)
   │        ▼  after(): transcript → summary/topics → chunks → embeddings
   │   podcasts.status = 'ready'; transcript deleted from AssemblyAI
   │
   └─ POST /api/chat ──► match_chunks() (pgvector, scoped to auth.uid()) ──► OpenAI ──► saved to chat_messages
```

Key design points:

- **Every query runs as the signed-in user**, so Postgres Row Level Security is the real access boundary. The service-role key is only used by the optional webhook, always scoped to one job.
- **The pipeline is idempotent.** Status changes use compare-and-swap updates, so concurrent polls and webhooks can't double-process. A podcast abandoned mid-processing is resumed after 5 minutes.
- **Paid API calls are rate limited per user** in Postgres (`consume_rate_limit()`): 5 transcriptions/day, 20 re-indexes/day, 20 chat messages per 5 minutes (300/day).
- **No public URLs.** Audio is private; AssemblyAI and the player get short-lived signed URLs.

## 🛠️ Tech Stack

| Area | Technology |
|------|------------|
| Framework | Next.js 15 (App Router), React 19, TypeScript |
| Database / Auth / Storage | Supabase (Postgres + pgvector, RLS) |
| Transcription | AssemblyAI (async jobs + webhooks) |
| AI | OpenAI `text-embedding-3-small`, `gpt-4o-mini` |
| UI | Tailwind CSS, Radix UI, Lucide, Sonner |
| State / Forms | Zustand, React Hook Form + Zod |
| Testing | Vitest, PGlite (real Postgres + pgvector in-process) |
| Hosting | Vercel |

## 🚀 Getting Started

Prerequisites: Node.js 22 (see `.nvmrc`), a Supabase project, OpenAI and AssemblyAI API keys.

```bash
git clone https://github.com/sreeyuthgunnam/Podcast-Brain.git
cd Podcast-Brain
npm ci
cp .env.example .env.local   # fill in your keys
npm run dev                  # http://localhost:3000
```

### Database

In the Supabase **SQL Editor**:

- **New project:** run [`supabase/schema.sql`](./supabase/schema.sql), then [`supabase/storage.sql`](./supabase/storage.sql).
- **Existing project:** run each file in [`supabase/migrations/`](./supabase/migrations) you haven't run yet, in filename order, **before** deploying the matching code. All SQL files are idempotent.

See [SETUP.md](./SETUP.md) for the full walkthrough.

## 🔑 Environment Variables

| Variable | Required | Purpose |
|----------|----------|---------|
| `NEXT_PUBLIC_SUPABASE_URL` | ✅ | Supabase project URL |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | ✅ | Supabase anon key (public) |
| `OPENAI_API_KEY` | ✅ | Embeddings, summaries, chat |
| `ASSEMBLYAI_API_KEY` | ✅ | Transcription |
| `NEXT_PUBLIC_APP_URL` | ✅ | Public site URL (metadata, sitemap, webhooks) |
| `SUPABASE_SERVICE_ROLE_KEY` | optional | Enables webhooks (with the secret below). Server-only. |
| `ASSEMBLYAI_WEBHOOK_SECRET` | optional | ≥32 random chars, e.g. `openssl rand -hex 32` |
| `NEXT_PUBLIC_MAX_UPLOAD_MB` | optional | Upload limit, default 50 (Supabase Free max) |

Missing or invalid server variables fail fast with a message naming them. `GET /api/health` reports whether configuration and the database are OK.

## 🧪 Testing

```bash
npm test          # unit, API-route and database tests
npm run lint
npm run type-check
```

- `tests/unit`: transcript formatting, chunking, redirects, path validation, env
- `tests/api`: route handlers and the pipeline with Supabase/OpenAI/AssemblyAI mocked
- `tests/db`: the real `supabase/*.sql` files in PGlite with Supabase-like roles, asserting RLS (no cross-user reads, no anonymous access, rate limits, storage isolation) and the upgrade path from the old scripts

CI runs audit, lint, type-check, tests and a production build on every push and pull request. Dependabot opens weekly update PRs.

## 📁 Project Structure

```
src/
├── app/
│   ├── (auth)/              login, signup, password reset
│   ├── (dashboard)/         dashboard, library, upload, episode/[id], chat
│   ├── api/                 route handlers (see Architecture)
│   └── auth/callback/       Supabase auth code exchange
├── components/              UI (chat, podcast, upload, layout, ui primitives)
├── hooks/                   client hooks (in-flight sync)
├── lib/
│   ├── pipeline.ts          processing state machine
│   ├── assemblyai.ts        transcription jobs
│   ├── openai.ts            embeddings, summaries, chat
│   ├── vectors.ts           chunk storage + vector search
│   ├── transcript.ts        timestamped transcript format
│   ├── chunking.ts          transcript → chunks
│   ├── rate-limit.ts        per-user limits (Postgres-backed)
│   ├── env.ts / logger.ts   config validation, structured logs
│   └── supabase/            user, middleware and admin clients
├── middleware.ts            session refresh, route protection, CSRF check
└── stores/                  Zustand chat store
supabase/
├── schema.sql, storage.sql  fresh install
└── migrations/              upgrades for existing projects
tests/                       unit, api, db
```

## 🔒 Security

See [SECURITY.md](./SECURITY.md) for the security model and how to report a vulnerability.

## 📄 License

MIT. See [LICENSE](LICENSE).

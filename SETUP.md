# 🛠️ Podcast Brain - Setup Guide

This guide will walk you through setting up all the required services and configurations for Podcast Brain.

## Table of Contents

1. [Supabase Setup](#1-supabase-setup)
2. [API Keys](#2-api-keys)
3. [Environment Configuration](#3-environment-configuration)
4. [Local Development](#4-local-development)
5. [Deployment](#5-deployment)

---

## 1. Supabase Setup

### 1.1 Create a Supabase Project

1. Go to [supabase.com](https://supabase.com) and sign up/log in
2. Click **"New Project"**
3. Fill in the details:
   - **Name**: `podcast-brain` (or your preferred name)
   - **Database Password**: Generate a strong password (save this!)
   - **Region**: Choose the closest to your users
4. Click **"Create new project"** and wait for setup (~2 minutes)

### 1.2 Get Your API Keys

1. In your Supabase project, go to **Settings** → **API**
2. Copy and save:
   - **Project URL** → `NEXT_PUBLIC_SUPABASE_URL`
   - **anon/public** key → `NEXT_PUBLIC_SUPABASE_ANON_KEY`

> ⚠️ The `service_role` key bypasses Row Level Security. It is **optional** and
> only used by the AssemblyAI webhook (see [5.2](#52-background-processing-optional)).
> Never expose it in client code or as a `NEXT_PUBLIC_` variable.

### 1.3 Create the Database

Everything (pgvector, tables, row-level security, search function, rate limits)
lives in versioned SQL files in [`supabase/`](./supabase). In **SQL Editor**, run:

1. [`supabase/schema.sql`](./supabase/schema.sql) — extension, tables, RLS policies, functions
2. [`supabase/storage.sql`](./supabase/storage.sql) — the private `podcast-audio` bucket and its owner-only policies

Both scripts are idempotent, so it is safe to run them again.

> **Upgrading an existing project?** Run every file in
> [`supabase/migrations/`](./supabase/migrations) that you have not run yet, in
> date order, **before** deploying the matching app code.

### 1.4 Security Notes

- The `podcast-audio` bucket must stay **private**. The app never uses public
  URLs; the server creates short-lived signed URLs for AssemblyAI.
- `match_chunks()` is `SECURITY INVOKER` and filters on `auth.uid()`. Never add
  a caller-supplied user id parameter to it, and never make it `SECURITY DEFINER`.
- Paid API calls (transcription, indexing, chat) are rate-limited per user by
  `consume_rate_limit()`. Adjust the limits inside that function.
- In the Supabase Auth settings for the **Email** provider, keep **Confirm email**
  on and set the minimum password length to 8 (with digits required), so the
  password rules shown in the UI are also enforced by the server.

---

## 2. API Keys

### 2.1 OpenAI API Key

1. Go to [platform.openai.com](https://platform.openai.com)
2. Sign up or log in
3. Navigate to **API Keys** in the left sidebar
4. Click **"Create new secret key"**
5. Name it (e.g., "podcast-brain") and click **Create**
6. Copy the key immediately (you won't see it again!)

**Models used:**
- `text-embedding-3-small` - For creating vector embeddings
- `gpt-4o-mini` - For chat responses

**Estimated costs:**
- Embeddings: ~$0.02 per 1M tokens
- Chat: ~$0.15 per 1M input tokens, ~$0.60 per 1M output tokens

### 2.2 AssemblyAI API Key

1. Go to [assemblyai.com](https://www.assemblyai.com)
2. Sign up or log in
3. Go to your **Dashboard**
4. Copy your **API Key** from the dashboard

**Pricing:**
- Pay-as-you-go: $0.37/hour of audio
- Free tier includes some credits for testing

---

## 3. Environment Configuration

### 3.1 Create Environment File

Create a `.env.local` file in your project root:

```env
# ===========================================
# Supabase Configuration
# ===========================================
# Get these from: Supabase Dashboard → Settings → API
NEXT_PUBLIC_SUPABASE_URL=https://your-project-id.supabase.co
NEXT_PUBLIC_SUPABASE_ANON_KEY=eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...

# ===========================================
# OpenAI Configuration
# ===========================================
# Get this from: platform.openai.com → API Keys
OPENAI_API_KEY=sk-...

# ===========================================
# AssemblyAI Configuration
# ===========================================
# Get this from: assemblyai.com → Dashboard
ASSEMBLYAI_API_KEY=...

# ===========================================
# App Configuration
# ===========================================
# Use http://localhost:3000 for local development
# Use your production URL when deployed
NEXT_PUBLIC_APP_URL=http://localhost:3000
```

### 3.2 Environment Variable Validation

The app validates environment variables on startup. Missing variables will cause build errors.

---

## 4. Local Development

### 4.1 Install Dependencies

```bash
# Using npm
npm install

# Using yarn
yarn install

# Using pnpm
pnpm install
```

### 4.2 Run Development Server

```bash
npm run dev
```

The app will be available at [http://localhost:3000](http://localhost:3000)

### 4.3 Development Tips

1. **Hot Reload**: The app automatically reloads when you save changes
2. **Error Overlay**: Build errors appear as overlays in the browser
3. **Type Checking**: Run `npm run type-check` to check for TypeScript errors
4. **Linting**: Run `npm run lint` to check for code style issues

### 4.4 Testing the Setup

1. **Auth Flow**:
   - Go to `/signup` and create an account
   - Check your email for the confirmation link
   - Log in at `/login`

2. **Upload Flow**:
   - Go to `/upload`
   - Upload a short audio file (< 5 minutes for testing)
   - Wait for transcription to complete

3. **Chat Flow**:
   - Open a completed podcast
   - Click "Chat"
   - Ask questions about the content

---

## 5. Deployment

### 5.1 Vercel Deployment (Recommended)

1. **Push to GitHub**
   ```bash
   git add .
   git commit -m "Initial commit"
   git push origin main
   ```

2. **Import to Vercel**
   - Go to [vercel.com](https://vercel.com)
   - Click **"New Project"**
   - Import your GitHub repository

3. **Configure Environment Variables**
   - In Vercel project settings, go to **Environment Variables**
   - Add all variables from your `.env.local`:
     - `NEXT_PUBLIC_SUPABASE_URL`
     - `NEXT_PUBLIC_SUPABASE_ANON_KEY`
     - `OPENAI_API_KEY`
     - `ASSEMBLYAI_API_KEY`
     - `NEXT_PUBLIC_APP_URL` (set to your production URL, **not** localhost)
     - Optional: `SUPABASE_SERVICE_ROLE_KEY` + `ASSEMBLYAI_WEBHOOK_SECRET` (see 5.2)

4. **Deploy**
   - Click **Deploy**
   - Wait for the build to complete

5. **Update Supabase**
   - Add your Vercel URL to Supabase Auth settings:
     - Go to **Authentication** → **URL Configuration**
     - Add your production URL to **Site URL**
     - Add to **Redirect URLs**: `https://your-app.vercel.app/**`

### 5.2 Background Processing (Optional)

Transcription runs as an AssemblyAI job. When it finishes, the app has to save
the transcript and build the search index. There are two ways that happens:

- **Polling (default, no setup):** the episode page, dashboard and library ask
  the server for progress every few seconds. If nobody has the app open, a
  finished job waits until someone does, then completes in under a minute.
- **Webhooks (recommended for production):** AssemblyAI calls
  `/api/webhooks/assemblyai` the moment a job finishes, so podcasts complete
  even when nobody is online. To enable, add both variables in Vercel and redeploy:

  | Variable | Value |
  |----------|-------|
  | `SUPABASE_SERVICE_ROLE_KEY` | Supabase → Project Settings → API → `service_role` |
  | `ASSEMBLYAI_WEBHOOK_SECRET` | Output of `openssl rand -hex 32` |

  Webhooks need a public HTTPS URL, so they are only registered when
  `NEXT_PUBLIC_APP_URL` (or the Vercel production URL) is `https://`.
  `GET /api/health` shows `"backgroundProcessing": true` when enabled.

### 5.3 Monitoring

- Point an uptime monitor (UptimeRobot, Better Stack) at `/api/health`;
  it returns `503` if configuration or the database is broken.
- Server logs are one JSON object per line. In Vercel → Logs, filter by
  fields such as `"msg":"pipeline.process_failed"` or a `podcastId`.

### 5.4 Custom Domain (Optional)

1. In Vercel, go to **Settings** → **Domains**
2. Add your custom domain
3. Follow DNS configuration instructions
4. Update `NEXT_PUBLIC_APP_URL` environment variable
5. Update Supabase redirect URLs

### 5.5 Production Checklist

- [ ] All environment variables set in production
- [ ] Supabase URL configuration updated
- [ ] `supabase/schema.sql`, `supabase/storage.sql` and all migrations run
- [ ] `podcast-audio` bucket is private
- [ ] `NEXT_PUBLIC_APP_URL` set to the production URL (not localhost)
- [ ] `/api/health` returns `"status": "ok"`
- [ ] Webhooks enabled (optional, see 5.2) and an uptime monitor on `/api/health`
- [ ] pgvector extension enabled
- [ ] Custom domain configured (optional)
- [ ] SSL certificate active

---

## Troubleshooting

### Common Issues

**"Invalid API key" errors**
- Double-check your API keys in `.env.local`
- Ensure no extra spaces or quotes around values
- Restart the dev server after changing env vars

**"Row Level Security" errors**
- Ensure RLS policies are created
- Check that the user is authenticated
- Verify the user ID matches in policies

**"Storage upload failed"**
- Check the `podcast-audio` bucket exists (it should be private)
- Verify `supabase/storage.sql` has been run
- Ensure the file is under the upload limit (50 MB on Supabase Free)

**"Vector search not working"**
- Ensure pgvector extension is enabled
- Verify embeddings are being created
- Check the similarity threshold

**"Podcast stuck in Transcribing or Processing"**
- Check AssemblyAI API key is valid
- Check AssemblyAI dashboard for errors
- Open the episode page: it advances finished jobs automatically, and abandoned
  processing is resumed after 5 minutes
- Use **Try again** if it shows an error (each user can start 5 transcriptions per day;
  retries of already-transcribed podcasts only re-index and don't count)

### Getting Help

- [Supabase Documentation](https://supabase.com/docs)
- [Next.js Documentation](https://nextjs.org/docs)
- [OpenAI Documentation](https://platform.openai.com/docs)
- [AssemblyAI Documentation](https://www.assemblyai.com/docs)

---

Happy podcasting! 🎙️

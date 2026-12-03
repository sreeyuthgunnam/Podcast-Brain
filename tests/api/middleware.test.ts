import { describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

vi.mock('@/lib/supabase/middleware', () => ({
  updateSession: vi.fn(async () => {
    const { NextResponse } = await import('next/server');
    return { supabaseResponse: NextResponse.next(), user: null };
  }),
}));

import { middleware } from '@/middleware';

function req(path: string, init: { method?: string; origin?: string } = {}) {
  return new NextRequest(`https://podcast-brain.vercel.app${path}`, {
    method: init.method ?? 'GET',
    headers: {
      host: 'podcast-brain.vercel.app',
      ...(init.origin ? { origin: init.origin } : {}),
    },
  });
}

describe('middleware', () => {
  it('blocks cross-site writes to the API', async () => {
    const res = await middleware(req('/api/podcasts/x', { method: 'DELETE', origin: 'https://evil.com' }));
    expect(res.status).toBe(403);
  });

  it('allows same-site writes and server-to-server calls', async () => {
    const same = await middleware(req('/api/chat', { method: 'POST', origin: 'https://podcast-brain.vercel.app' }));
    expect(same.status).toBe(200);
    const noOrigin = await middleware(req('/api/webhooks/assemblyai', { method: 'POST' }));
    expect(noOrigin.status).toBe(200);
  });

  it('redirects signed-out users from app pages to login', async () => {
    const res = await middleware(req('/library'));
    expect(res.status).toBe(307);
    expect(res.headers.get('location')).toContain('/login?redirectTo=%2Flibrary');
  });

  it('does not treat /chatter as a protected /chat route', async () => {
    const res = await middleware(req('/chatter'));
    expect(res.status).toBe(200);
  });
});

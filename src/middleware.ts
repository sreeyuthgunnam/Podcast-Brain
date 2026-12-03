/**
 * Next.js Middleware
 *
 * Pages:
 *   1. Refresh the Supabase session cookie
 *   2. Redirect signed-out users away from app pages
 *   3. Redirect signed-in users away from login/signup
 *
 * API routes:
 *   Reject state-changing requests sent from another site (CSRF defence in
 *   depth on top of SameSite cookies). Routes authenticate themselves, so
 *   the session is not refreshed here (saves one auth round trip per call).
 */

import { type NextRequest, NextResponse } from 'next/server';
import { updateSession } from '@/lib/supabase/middleware';

const protectedRoutes = ['/dashboard', '/library', '/upload', '/episode', '/chat'];
const authRoutes = ['/login', '/signup', '/forgot-password'];

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

function matchesRoute(pathname: string, routes: string[]): boolean {
  return routes.some((route) => pathname === route || pathname.startsWith(`${route}/`));
}

/** True if the request's Origin (when present) is this site */
function isSameOrigin(request: NextRequest): boolean {
  const origin = request.headers.get('origin');
  // Browsers always send Origin on cross-site POST/PATCH/DELETE; non-browser
  // clients (e.g. the AssemblyAI webhook) have no ambient cookies to abuse.
  if (!origin) return true;

  const host = request.headers.get('x-forwarded-host') ?? request.headers.get('host');
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

export async function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;

  if (pathname.startsWith('/api/')) {
    if (!SAFE_METHODS.has(request.method) && !isSameOrigin(request)) {
      return NextResponse.json({ success: false, error: 'Forbidden' }, { status: 403 });
    }
    return NextResponse.next();
  }

  const { supabaseResponse, user } = await updateSession(request);

  if (matchesRoute(pathname, protectedRoutes) && !user) {
    const redirectUrl = new URL('/login', request.url);
    redirectUrl.searchParams.set('redirectTo', pathname);
    return NextResponse.redirect(redirectUrl);
  }

  if (matchesRoute(pathname, authRoutes) && user) {
    return NextResponse.redirect(new URL('/dashboard', request.url));
  }

  return supabaseResponse;
}

export const config = {
  matcher: [
    // Everything except static assets and Next.js internals
    '/((?!_next/static|_next/image|favicon.ico|robots.txt|sitemap.xml|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)',
  ],
};

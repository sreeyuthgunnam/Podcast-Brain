/**
 * Auth Callback Route
 *
 * Handles OAuth callbacks and email confirmations from Supabase Auth.
 *
 * This route is called when:
 * 1. User signs in with OAuth (Google, GitHub)
 * 2. User confirms their email after signing up
 * 3. User clicks password reset link
 *
 * Flow:
 * 1. Extract the 'code' from URL search params
 * 2. Exchange code for session using Supabase
 * 3. Redirect to /dashboard on success (or a same-site redirectTo path)
 * 4. Redirect to /login?error=<code> on failure
 */

import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@supabase/ssr';
import { cookies } from 'next/headers';
import { type Database } from '@/types';
import { safeRedirectPath } from '@/lib/safe-redirect';
import { logger } from '@/lib/logger';

/** Redirect to the login page with a known error code (never free text) */
function loginWithError(origin: string, code: 'oauth' | 'exchange' | 'callback') {
  const loginUrl = new URL('/login', origin);
  loginUrl.searchParams.set('error', code);
  return NextResponse.redirect(loginUrl);
}

export async function GET(request: NextRequest) {
  const requestUrl = new URL(request.url);

  // Get the authorization code from the URL
  const code = requestUrl.searchParams.get('code');

  // Only same-site paths are allowed, so this cannot become an open redirect
  const redirectTo = safeRedirectPath(requestUrl.searchParams.get('redirectTo'));

  // Get the type of auth callback (for password recovery)
  const type = requestUrl.searchParams.get('type');

  // Handle error from OAuth provider
  const error = requestUrl.searchParams.get('error');
  const errorDescription = requestUrl.searchParams.get('error_description');

  if (error) {
    logger.warn('auth_callback.provider_error', { code: error, description: errorDescription?.slice(0, 200) });
    return loginWithError(requestUrl.origin, 'oauth');
  }

  if (code) {
    const cookieStore = await cookies();

    const supabase = createServerClient<Database>(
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
              // The `setAll` method was called from a Server Component.
              // This can be ignored if you have middleware refreshing user sessions.
            }
          },
        },
      }
    );

    try {
      // Exchange the code for a session
      const { error: exchangeError } = await supabase.auth.exchangeCodeForSession(code);

      if (exchangeError) {
        logger.warn('auth_callback.exchange_failed', { error: exchangeError });
        return loginWithError(requestUrl.origin, 'exchange');
      }

      // Handle password recovery redirect
      if (type === 'recovery') {
        // Redirect to password reset page
        const resetUrl = new URL('/reset-password', requestUrl.origin);
        return NextResponse.redirect(resetUrl);
      }

      // Successful authentication - redirect to dashboard or specified path
      const successUrl = new URL(redirectTo, requestUrl.origin);
      return NextResponse.redirect(successUrl);

    } catch (err) {
      logger.error('auth_callback.failed', { error: err });
      return loginWithError(requestUrl.origin, 'callback');
    }
  }

  // No code present - redirect to login with error
  logger.warn('auth_callback.missing_code');
  return loginWithError(requestUrl.origin, 'callback');
}

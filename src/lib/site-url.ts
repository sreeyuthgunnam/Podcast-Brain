/**
 * Canonical site URL for metadata, sitemap and robots.txt.
 *
 * Uses NEXT_PUBLIC_APP_URL, except that a localhost value on a Vercel
 * deployment (a common misconfiguration) is ignored in favour of the
 * project's production domain.
 */

const FALLBACK_URL = 'https://podcast-brain.vercel.app';

export function getSiteUrl(): string {
  const configured = process.env.NEXT_PUBLIC_APP_URL?.trim();
  const isLocalhost = !!configured && /\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(configured);
  const onVercel = !!process.env.VERCEL;

  if (configured && !(isLocalhost && onVercel)) {
    return configured.replace(/\/+$/, '');
  }

  if (process.env.VERCEL_PROJECT_PRODUCTION_URL) {
    return `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`;
  }

  return FALLBACK_URL;
}

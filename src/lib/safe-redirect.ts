/**
 * Open-redirect / javascript: URL protection for ?redirectTo= parameters.
 *
 * Only same-origin relative paths are allowed. Anything else
 * ("https://evil.com", "//evil.com", "/\\evil.com", "javascript:...")
 * falls back to the default.
 */

const DEFAULT_REDIRECT = '/dashboard';
const BASE = 'http://internal.invalid';

export function safeRedirectPath(
  value: string | null | undefined,
  fallback: string = DEFAULT_REDIRECT
): string {
  if (!value || typeof value !== 'string') return fallback;

  // Must be a root-relative path, not protocol-relative
  if (!value.startsWith('/') || value.startsWith('//') || value.startsWith('/\\')) {
    return fallback;
  }

  try {
    // The URL parser strips tabs/newlines and normalizes backslashes, so
    // checking the resolved origin catches tricks like "/\t/evil.com".
    const url = new URL(value, BASE);
    if (url.origin !== BASE) return fallback;
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return fallback;
  }
}

/**
 * robots.txt
 * Public pages are indexable; app pages and the API are not.
 */

import type { MetadataRoute } from 'next';
import { getSiteUrl } from '@/lib/site-url';

export default function robots(): MetadataRoute.Robots {
  const siteUrl = getSiteUrl();

  return {
    rules: [
      {
        userAgent: '*',
        allow: ['/', '/login', '/signup'],
        disallow: ['/api/', '/auth/', '/dashboard', '/library', '/upload', '/chat', '/episode'],
      },
    ],
    sitemap: `${siteUrl}/sitemap.xml`,
  };
}

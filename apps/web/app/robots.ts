import type { MetadataRoute } from 'next'

import { publicWebUrl } from '../lib/public-web-url'

/**
 * Public venue guides and the marketing pages may be indexed. Private previews, second-layer
 * guides, partner-app doors, embeds, fixtures and sign-in are excluded here as well as by their own
 * noindex metadata and headers.
 */
export default function robots(): MetadataRoute.Robots {
  const origin = publicWebUrl()
  return {
    rules: {
      userAgent: '*',
      allow: '/',
      disallow: [
        '/api/',
        '/trpc/',
        '/embed/',
        '/app/',
        '/dev-fixtures/',
        '/appearance-preview',
        '/sign-in',
        '/select-organization',
        '/*/preview',
        '/*/layer/',
      ],
    },
    sitemap: new URL('/sitemap.xml', origin).toString(),
  }
}

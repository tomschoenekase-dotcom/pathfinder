import type { MetadataRoute } from 'next'

import { publicWebUrl } from '../lib/public-web-url'

/** The static marketing pages. Venue guides are reached by QR code and venue links, not crawled. */
export default function sitemap(): MetadataRoute.Sitemap {
  const origin = publicWebUrl()
  return ['/', '/request-demo', '/privacy'].map((path) => ({
    url: new URL(path, origin).toString(),
    changeFrequency: 'monthly',
    priority: path === '/' ? 1 : 0.5,
  }))
}

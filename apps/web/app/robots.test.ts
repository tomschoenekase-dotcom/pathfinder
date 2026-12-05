import { afterEach, describe, expect, it, vi } from 'vitest'

import robots from './robots'
import sitemap from './sitemap'

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('robots and sitemap', () => {
  it('keeps private and framed surfaces out of crawlers and points at the sitemap', () => {
    vi.stubEnv('NEXT_PUBLIC_WEB_URL', 'https://guide.example.com')
    const result = robots()
    const rules = Array.isArray(result.rules) ? result.rules[0]! : result.rules
    expect(rules.allow).toBe('/')
    for (const path of ['/embed/', '/app/', '/dev-fixtures/', '/*/preview', '/*/layer/', '/api/'])
      expect(rules.disallow).toContain(path)
    expect(result.sitemap).toBe('https://guide.example.com/sitemap.xml')
  })

  it('lists only the public marketing pages on the configured origin', () => {
    vi.stubEnv('NEXT_PUBLIC_WEB_URL', 'https://guide.example.com')
    expect(sitemap().map((entry) => entry.url)).toEqual([
      'https://guide.example.com/',
      'https://guide.example.com/request-demo',
      'https://guide.example.com/privacy',
    ])
  })
})

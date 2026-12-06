import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, normalize, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * The visitor chat bundle stays free of zod and Clerk. zod-backed contracts and the API schema
 * barrel belong on the server; the browser uses @pathfinder/contracts/guest-client and
 * chat-languages instead. Clerk loads only on employee routes (EmployeeAuthBoundary).
 */
const webRoot = join(dirname(fileURLToPath(import.meta.url)), '..')
const repoRoot = join(webRoot, '..', '..')
const ENTRIES = ['components/VenueChatExperience.tsx', 'lib/trpc.tsx']
const FORBIDDEN = [/^zod$/u, /^@clerk\//u, /^@pathfinder\/auth(\/|$)/u, /^@pathfinder\/db(\/|$)/u]

function packageEntries(): Map<string, string> {
  const map = new Map<string, string>()
  for (const name of ['api', 'contracts', 'ui', 'analytics', 'config', 'auth', 'db']) {
    const manifest = join(repoRoot, 'packages', name, 'package.json')
    if (!existsSync(manifest)) continue
    const parsed = JSON.parse(readFileSync(manifest, 'utf8')) as {
      name: string
      exports?: Record<string, string | Record<string, string>>
    }
    for (const [key, value] of Object.entries(parsed.exports ?? {})) {
      const target = typeof value === 'string' ? value : (value.import ?? value.default)
      if (!target) continue
      map.set(
        key === '.' ? parsed.name : `${parsed.name}${key.slice(1)}`,
        join(repoRoot, 'packages', name, target),
      )
    }
  }
  return map
}

const RUNTIME_IMPORT =
  /^\s*(?:import|export)\s+(?!type\b)([^'"]*?)\s*from\s*['"]([^'"]+)['"]|^\s*import\s+['"]([^'"]+)['"]/gmu

function runtimeSpecifiers(source: string): string[] {
  const specifiers: string[] = []
  for (const match of source.matchAll(RUNTIME_IMPORT)) {
    const clause = match[1]
    const specifier = match[2] ?? match[3]
    if (!specifier) continue
    if (clause?.trim().startsWith('{')) {
      const names = clause
        .trim()
        .slice(1, -1)
        .split(',')
        .map((name) => name.trim())
      if (names.every((name) => name === '' || name.startsWith('type '))) continue
    }
    specifiers.push(specifier)
  }
  return specifiers
}

function resolveLocal(specifier: string, from: string, packages: Map<string, string>) {
  const base = specifier.startsWith('.')
    ? normalize(join(dirname(from), specifier))
    : packages.get(specifier)
  if (!base) return null
  for (const candidate of [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    join(base, 'index.ts'),
    join(base, 'index.tsx'),
  ]) {
    if (existsSync(candidate) && !candidate.endsWith('.json') && /\.(ts|tsx)$/u.test(candidate))
      return candidate
  }
  return null
}

describe('visitor chat bundle boundary', () => {
  it('reaches neither zod nor Clerk from the chat client entries', () => {
    const packages = packageEntries()
    const parents = new Map<string, string | null>()
    const violations: string[] = []
    const queue = ENTRIES.map((entry) => join(webRoot, entry))
    for (const entry of queue) parents.set(entry, null)
    while (queue.length > 0) {
      const file = queue.shift()!
      for (const specifier of runtimeSpecifiers(readFileSync(file, 'utf8'))) {
        if (FORBIDDEN.some((pattern) => pattern.test(specifier))) {
          const chain = [specifier]
          for (let at: string | null | undefined = file; at; at = parents.get(at)) {
            chain.push(relative(repoRoot, at).replaceAll('\\', '/'))
          }
          violations.push(chain.join(' <- '))
          continue
        }
        const resolved = resolveLocal(specifier, file, packages)
        if (resolved && !parents.has(resolved)) {
          parents.set(resolved, file)
          queue.push(resolved)
        }
      }
    }
    expect(parents.size).toBeGreaterThan(20)
    expect(violations).toEqual([])
  })
})

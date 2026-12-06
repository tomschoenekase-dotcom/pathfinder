import type { NextConfig } from 'next'
import { readdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { resolveMonitoringContext } from '@pathfinder/config/monitoring'

const workspaceRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const localFixtureAuth = process.env.TORCHIKO_LOCAL_FIXTURE_AUTH === '1'
if (localFixtureAuth) {
  if (process.env.NODE_ENV !== 'development') {
    throw new Error('Local fixture authentication is forbidden outside development')
  }
  const expectedArgs = ['dev', '--hostname', '127.0.0.1', '--port', '56345']
  const exactDevCommand = process.argv.slice(2).join('\\0') === expectedArgs.join('\\0')
  const exactNextWorker =
    process.env.NEXT_PRIVATE_WORKER === '1' &&
    process.argv.length === 2 &&
    /[\\/]next[\\/]dist[\\/]server[\\/]lib[\\/]start-server\.js$/u.test(process.argv[1] ?? '')
  if (!exactDevCommand && !exactNextWorker) {
    throw new Error('Local fixture authentication requires the exact loopback dev command')
  }
  if (
    process.env.TORCHIKO_LOCAL_FULL_STACK_NETWORK_GUARD !== '1' ||
    !process.env.NODE_OPTIONS?.includes('local-full-stack.mjs') ||
    (globalThis as unknown as Record<symbol, unknown>)[
      Symbol.for('torchiko.p14.egressGuardInstalled')
    ] !== true
  ) {
    throw new Error('Local fixture authentication requires the local egress guard')
  }
  if (
    readdirSync(dirname(fileURLToPath(import.meta.url))).some((name) =>
      /^\.env(?:\..+)?$/u.test(name),
    )
  ) {
    throw new Error('Local fixture authentication refuses app dotenv files')
  }
}
const monitoringContext = resolveMonitoringContext(process.env, 'web')
const transportSecurityHeaders = [
  { key: 'Strict-Transport-Security', value: 'max-age=31536000; includeSubDomains' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
]

const nextConfig: NextConfig = {
  allowedDevOrigins: ['127.0.0.1'],
  distDir: process.env.NEXT_DIST_DIR || '.next',
  env: {
    NEXT_PUBLIC_SENTRY_ENVIRONMENT: monitoringContext.environment,
    NEXT_PUBLIC_SENTRY_RELEASE: monitoringContext.release,
  },
  output: 'standalone',
  outputFileTracingRoot: workspaceRoot,
  serverExternalPackages: [
    '@opentelemetry/instrumentation',
    '@sentry/nextjs',
    'require-in-the-middle',
  ],
  transpilePackages: ['@pathfinder/config'],
  webpack(config, context) {
    if (localFixtureAuth) {
      if (!context.dev) {
        throw new Error('Local fixture authentication is forbidden in a production build')
      }
      const fixtureRoot = resolve(workspaceRoot, 'packages/auth/src/local-fixture')
      config.resolve ??= {}
      config.resolve.alias = {
        ...config.resolve.alias,
        '@clerk/nextjs$': resolve(fixtureRoot, 'client.ts'),
        '@clerk/nextjs/server$': resolve(
          fixtureRoot,
          context.nextRuntime === 'edge' ? 'edge.ts' : 'server.ts',
        ),
      }
    }
    if (!context.isServer && context.webpack) {
      // The browser SDK reports errors only: tracing, replay, logs and debug output are off in
      // instrumentation-client.ts, so drop their code from the visitor bundle (Sentry tree-shaking flags).
      config.plugins ??= []
      config.plugins.push(
        new context.webpack.DefinePlugin({
          __SENTRY_DEBUG__: false,
          __SENTRY_TRACING__: false,
          __RRWEB_EXCLUDE_IFRAME__: true,
          __RRWEB_EXCLUDE_SHADOW_DOM__: true,
          __SENTRY_EXCLUDE_REPLAY_WORKER__: true,
        }),
      )
    }
    return config
  },
  images: {
    dangerouslyAllowSVG: true,
    contentSecurityPolicy: "default-src 'self'; script-src 'none'; sandbox;",
  },
  // Build caches and the sibling app's build output are never runtime dependencies. A dev/test-only
  // source read rooted at process.cwd() makes the tracer include the whole working directory, which
  // otherwise copies the webpack cache (and, locally, the other app's build) into standalone output.
  outputFileTracingExcludes: {
    '/**': ['**/.next/cache/**', '../dashboard/.next/**'],
  },
  outputFileTracingIncludes: {
    '/**': ['../../node_modules/.pnpm/meriyah@*/node_modules/meriyah/**/*'],
  },
  async headers() {
    return [
      { source: '/:path*', headers: transportSecurityHeaders },
      {
        source: '/embed/:path*',
        headers: [{ key: 'X-Robots-Tag', value: 'noindex, nofollow' }],
      },
      {
        source: '/widget.js',
        headers: [
          { key: 'Cache-Control', value: 'public, max-age=0, must-revalidate' },
          { key: 'Cross-Origin-Resource-Policy', value: 'cross-origin' },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
        ],
      },
      {
        source: '/widget.css',
        headers: [
          { key: 'Cache-Control', value: 'public, max-age=0, must-revalidate' },
          { key: 'Cross-Origin-Resource-Policy', value: 'cross-origin' },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
        ],
      },
      {
        source: '/sw.js',
        headers: [
          { key: 'Cache-Control', value: 'public, max-age=0, must-revalidate' },
          { key: 'Service-Worker-Allowed', value: '/' },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
        ],
      },
      {
        source: '/offline.html',
        headers: [
          { key: 'Cache-Control', value: 'public, max-age=0, must-revalidate' },
          {
            key: 'Content-Security-Policy',
            value:
              "default-src 'none'; style-src 'unsafe-inline'; script-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'",
          },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'X-Robots-Tag', value: 'noindex, nofollow' },
        ],
      },
    ]
  },
}

export default nextConfig

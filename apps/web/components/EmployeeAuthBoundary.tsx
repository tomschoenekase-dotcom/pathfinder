import type { ReactNode } from 'react'
import { ClerkProvider } from '@clerk/nextjs'

/**
 * Clerk's browser session for the employee surfaces only: sign-in, organization selection and the
 * private second-layer guide, whose API calls need a refreshed session token. Public visitor
 * guides, embeds and the marketing pages never load the Clerk client. Server-side auth comes from
 * clerkMiddleware and does not depend on this provider.
 */
export function EmployeeAuthBoundary({ children }: { children: ReactNode }) {
  const publishableKey = process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY
  return publishableKey ? (
    <ClerkProvider publishableKey={publishableKey} afterSignOutUrl="/">
      {children}
    </ClerkProvider>
  ) : (
    <>{children}</>
  )
}

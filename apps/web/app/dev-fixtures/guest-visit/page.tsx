import { notFound } from 'next/navigation'

import { GuestVisitFixture } from './GuestVisitFixture'

/** Development-only fixture for the visit preferences sheet; never served in production. */
export default function GuestVisitFixturePage() {
  if (process.env.NODE_ENV !== 'development') notFound()
  return <GuestVisitFixture />
}

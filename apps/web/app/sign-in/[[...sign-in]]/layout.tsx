import type { ReactNode } from 'react'

import { EmployeeAuthBoundary } from '../../../components/EmployeeAuthBoundary'

export default function EmployeeAuthLayout({ children }: { children: ReactNode }) {
  return <EmployeeAuthBoundary>{children}</EmployeeAuthBoundary>
}

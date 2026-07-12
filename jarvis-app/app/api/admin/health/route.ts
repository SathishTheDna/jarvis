import { NextResponse } from 'next/server'

import { verifyAdmin } from '@/lib/auth/guards'
import { pingActiveServers } from '@/lib/mcp/health'
import { createAdminClient } from '@/lib/supabase/admin'

export const runtime = 'nodejs'
// Always ping live — never serve a cached status.
export const dynamic = 'force-dynamic'

/**
 * Admin-only, real-time MCP health endpoint. The dashboard polls this to reflect
 * each registered Docker container's exact Online/Offline status. Fail-closed:
 * a non-admin (or sub-`aal2`) caller gets `401`. The service-role client is used
 * only to enumerate the registry; the actual authorization gate is `verifyAdmin`.
 */
export async function GET() {
  const gate = await verifyAdmin()
  if (!gate.ok) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
  }

  const admin = createAdminClient()
  const statuses = await pingActiveServers(admin)

  return NextResponse.json(
    { statuses, checkedAt: new Date().toISOString() },
    { headers: { 'Cache-Control': 'no-store' } },
  )
}

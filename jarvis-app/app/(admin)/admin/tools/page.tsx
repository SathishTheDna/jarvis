import Link from 'next/link'

import { requireAdmin } from '@/lib/auth/guards'
import { createAdminClient } from '@/lib/supabase/admin'

import { ToolsRegistry, type RegistryTool } from './tools-registry'

/**
 * Admin → Tools. The global MCP server registry (`public.tools`) with real-time
 * container health pinging and a per-server activate/deactivate kill switch.
 * Per-user access is configured from each user's detail page
 * (`/admin/users/[id]`), not here.
 */
export default async function AdminToolsPage() {
  await requireAdmin()

  const admin = createAdminClient()
  const { data: tools } = await admin
    .from('tools')
    .select('id, name, endpoint_url, description, is_active')
    .order('name')

  const registry: RegistryTool[] = (tools ?? []).map((t) => ({
    id: t.id,
    name: t.name,
    endpointUrl: t.endpoint_url,
    description: t.description,
    isActive: t.is_active === true,
  }))

  return (
    <section className="mx-auto w-full max-w-4xl space-y-6">
      <div>
        <h1 className="text-xl font-semibold">Tools</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          The global MCP server registry. Toggle a server off to disable it for
          everyone (a global kill switch) — existing per-user grants are kept.
          Grant access to individual people from{' '}
          <Link href="/admin/users" className="underline underline-offset-2">
            Users
          </Link>
          .
        </p>
      </div>

      <ToolsRegistry tools={registry} />
    </section>
  )
}

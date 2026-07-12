import Link from 'next/link'

import { requireAdmin } from '@/lib/auth/guards'
import { reconcileCorpora } from '@/lib/mcp/reconcile'
import { createAdminClient } from '@/lib/supabase/admin'

import { syncCorpora } from '../actions'
import { ToolsRegistry, type RegistryTool } from './tools-registry'

/**
 * Admin → Tools. The global MCP server registry (`public.tools`) with real-time
 * container health pinging and a per-server activate/deactivate kill switch.
 * Per-user access is configured from each user's detail page
 * (`/admin/users/[id]`), not here.
 *
 * On load we reconcile the registry with the file-knowledge server's corpus
 * folders: every top-level folder becomes a default-OFF row, and rows whose
 * folder disappeared are deactivated. Best-effort — a reconcile failure never
 * blocks rendering the page.
 */
export default async function AdminToolsPage() {
  await requireAdmin()

  const admin = createAdminClient()
  await reconcileCorpora(admin)

  const { data: tools } = await admin
    .from('tools')
    .select('id, name, endpoint_url, description, is_active, corpus')
    .order('name')

  const registry: RegistryTool[] = (tools ?? []).map((t) => ({
    id: t.id,
    name: t.name,
    endpointUrl: t.endpoint_url,
    description: t.description,
    isActive: t.is_active === true,
    corpus: t.corpus,
  }))

  return (
    <section className="mx-auto w-full max-w-4xl space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold">Tools</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            The global MCP server registry. Toggle a server off to disable it for
            everyone (a global kill switch) — existing per-user grants are kept.
            Grant access to individual people from{' '}
            <Link href="/admin/users" className="underline underline-offset-2">
              Users
            </Link>
            . Knowledge corpora are created by dropping a folder into the
            file-knowledge Root Folder, then syncing here.
          </p>
        </div>
        <form action={syncCorpora} className="shrink-0">
          <button
            type="submit"
            className="inline-flex items-center rounded-md border border-border bg-card px-3 py-1.5 text-sm font-medium hover:bg-accent"
          >
            Sync corpora
          </button>
        </form>
      </div>

      <ToolsRegistry tools={registry} />
    </section>
  )
}

import Link from 'next/link'
import { notFound } from 'next/navigation'
import { ArrowLeft } from 'lucide-react'

import { requireAdmin } from '@/lib/auth/guards'
import { createAdminClient } from '@/lib/supabase/admin'

import { UserToolsMatrix, type MatrixTool } from './user-tools-matrix'
import { ChangeOwnPasswordControl, ResetPasswordControl } from './reset-password'

/**
 * Admin → Users → [id]. Detailed per-user tool configuration. Shows every MCP
 * server with its live health, and toggles that grant/revoke this user's access
 * (`public.user_tool_access`).
 */
export default async function AdminUserDetailPage({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  const { userId: callerId } = await requireAdmin()
  const { id } = await params

  const admin = createAdminClient()
  const [{ data: user }, { data: tools }, { data: access }] = await Promise.all([
    admin.from('users').select('id, email, name, role').eq('id', id).single(),
    admin.from('tools').select('id, name, description, is_active').order('name'),
    admin.from('user_tool_access').select('tool_id').eq('user_id', id),
  ])

  if (!user) notFound()

  const grantedIds = new Set((access ?? []).map((a) => a.tool_id))
  const matrix: MatrixTool[] = (tools ?? []).map((t) => ({
    id: t.id,
    name: t.name,
    description: t.description,
    isActive: t.is_active === true,
    granted: grantedIds.has(t.id),
  }))

  return (
    <section className="mx-auto w-full max-w-3xl space-y-6">
      <div>
        <Link
          href="/admin/users"
          className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="size-4" />
          Back to users
        </Link>
        <h1 className="mt-3 text-xl font-semibold">{user.name ?? user.email}</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          {user.name ? <>{user.email} · </> : null}Role:{' '}
          <span className="font-medium">{user.role ?? 'user'}</span>. Grant
          or revoke access to individual MCP servers below.
          {user.role === 'admin' ? ' Admins are auto-granted all active tools.' : ''}
        </p>
      </div>

      <UserToolsMatrix userId={user.id} tools={matrix} />

      {callerId === user.id ? (
        <ChangeOwnPasswordControl />
      ) : (
        <ResetPasswordControl userId={user.id} email={user.email} />
      )}
    </section>
  )
}

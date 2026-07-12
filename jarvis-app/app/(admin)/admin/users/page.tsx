import { requireAdmin } from '@/lib/auth/guards'
import { createAdminClient } from '@/lib/supabase/admin'

import { UsersRoster, type RosterUser } from './users-roster'

/**
 * Admin → Users. A polished roster of every identity (read via the service-role
 * client) with quick actions: invite, promote/demote, remove, and a row link to
 * per-user tool configuration.
 */
export default async function AdminUsersPage() {
  const { userId: callerId } = await requireAdmin()

  const admin = createAdminClient()
  const [{ data: users }, { data: access }] = await Promise.all([
    admin.from('users').select('id, email, name, role, created_at').order('created_at', { ascending: true }),
    admin.from('user_tool_access').select('user_id'),
  ])

  const toolCounts = new Map<string, number>()
  for (const row of access ?? []) {
    toolCounts.set(row.user_id, (toolCounts.get(row.user_id) ?? 0) + 1)
  }

  const roster: RosterUser[] = (users ?? []).map((u) => ({
    id: u.id,
    email: u.email,
    name: u.name,
    role: u.role === 'admin' ? 'admin' : 'user',
    createdAt: u.created_at,
    toolCount: toolCounts.get(u.id) ?? 0,
  }))

  return (
    <section className="mx-auto w-full max-w-3xl">
      <UsersRoster users={roster} callerId={callerId} />
    </section>
  )
}

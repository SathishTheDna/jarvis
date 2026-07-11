import { requireAdmin } from '@/lib/auth/guards'
import { createAdminClient } from '@/lib/supabase/admin'

import { setUserRole } from '../actions'

/**
 * Admin → Users. Lists every Jarvis identity and lets an admin flip each user's
 * role. Promotion to `admin` auto-grants all active tools (CP3 trigger); an admin
 * cannot demote themselves (guarded in {@link setUserRole}).
 */
export default async function AdminUsersPage() {
  const { userId: callerId } = await requireAdmin()

  const admin = createAdminClient()
  const { data: users } = await admin
    .from('users')
    .select('id, email, role, created_at')
    .order('created_at', { ascending: true })

  return (
    <section className="mx-auto w-full max-w-3xl">
      <h1 className="mb-1 text-lg font-semibold">Users</h1>
      <p className="mb-6 text-sm text-muted-foreground">
        Manage roles. Admins receive all active tools automatically.
      </p>

      <table className="w-full border-collapse text-sm">
        <thead>
          <tr className="border-b border-border text-left text-muted-foreground">
            <th className="py-2 pr-4 font-medium">Email</th>
            <th className="py-2 pr-4 font-medium">Role</th>
            <th className="py-2 font-medium">Action</th>
          </tr>
        </thead>
        <tbody>
          {(users ?? []).map((user) => {
            const isAdmin = user.role === 'admin'
            const isSelf = user.id === callerId
            return (
              <tr key={user.id} className="border-b border-border/60">
                <td className="py-2 pr-4">{user.email}</td>
                <td className="py-2 pr-4">
                  <span
                    className={
                      isAdmin
                        ? 'rounded bg-foreground/10 px-2 py-0.5 text-xs font-medium'
                        : 'text-xs text-muted-foreground'
                    }
                  >
                    {user.role ?? 'user'}
                  </span>
                </td>
                <td className="py-2">
                  {isSelf && isAdmin ? (
                    <span className="text-xs text-muted-foreground">You</span>
                  ) : (
                    <form action={setUserRole}>
                      <input type="hidden" name="userId" value={user.id} />
                      <input
                        type="hidden"
                        name="role"
                        value={isAdmin ? 'user' : 'admin'}
                      />
                      <button
                        type="submit"
                        className="rounded border border-border px-2 py-1 text-xs hover:bg-foreground/5"
                      >
                        {isAdmin ? 'Demote to user' : 'Promote to admin'}
                      </button>
                    </form>
                  )}
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </section>
  )
}

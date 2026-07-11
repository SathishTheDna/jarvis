'use server'

import { revalidatePath } from 'next/cache'

import { requireAdmin } from '@/lib/auth/guards'
import { createAdminClient } from '@/lib/supabase/admin'

/**
 * Admin server actions (§8). Every action **re-verifies** `role='admin'` + `aal2`
 * via {@link requireAdmin} before touching the service-role client — the page
 * guard is never trusted on its own. All writes bypass RLS through the
 * server-only service-role client, which is never exposed to the browser.
 */

/**
 * Promote/demote a user. Guards against an admin demoting themselves (which would
 * lock the last admin out). Promoting to `admin` fires the CP3 grant trigger,
 * which grants all active tools to the new admin.
 */
export async function setUserRole(formData: FormData): Promise<void> {
  const { userId: callerId } = await requireAdmin()

  const userId = String(formData.get('userId') ?? '')
  const role = String(formData.get('role') ?? '')
  if (!userId || (role !== 'admin' && role !== 'user')) return
  // Self-demotion lockout guard: an admin may not remove their own admin role.
  if (userId === callerId && role !== 'admin') return

  const admin = createAdminClient()
  await admin.from('users').update({ role }).eq('id', userId)

  revalidatePath('/admin/users')
  revalidatePath('/admin/tools')
}

/** Activate/deactivate an MCP server in the registry (`public.tools.is_active`). */
export async function setToolActive(formData: FormData): Promise<void> {
  await requireAdmin()

  const toolId = String(formData.get('toolId') ?? '')
  const isActive = String(formData.get('isActive') ?? '') === 'true'
  if (!toolId) return

  const admin = createAdminClient()
  await admin.from('tools').update({ is_active: isActive }).eq('id', toolId)

  revalidatePath('/admin/tools')
}

/**
 * The binary RBAC switch: grant or revoke a single user's access to a single tool
 * (`public.user_tool_access`). Because `/api/chat` re-authorizes on every request,
 * a change here takes effect on the user's very next message.
 */
export async function setToolAccess(formData: FormData): Promise<void> {
  await requireAdmin()

  const userId = String(formData.get('userId') ?? '')
  const toolId = String(formData.get('toolId') ?? '')
  const grant = String(formData.get('grant') ?? '') === 'true'
  if (!userId || !toolId) return

  const admin = createAdminClient()
  if (grant) {
    await admin
      .from('user_tool_access')
      .upsert({ user_id: userId, tool_id: toolId })
  } else {
    await admin
      .from('user_tool_access')
      .delete()
      .eq('user_id', userId)
      .eq('tool_id', toolId)
  }

  revalidatePath('/admin/tools')
}

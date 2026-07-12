'use server'

import { randomBytes } from 'node:crypto'

import { revalidatePath } from 'next/cache'

import { requireAdmin } from '@/lib/auth/guards'
import { validatePasswordStrength } from '@/lib/auth/password'
import { reconcileCorpora } from '@/lib/mcp/reconcile'
import { createAdminClient } from '@/lib/supabase/admin'
import { createClient } from '@/lib/supabase/server'

export type ActionResult = { ok: boolean; message: string }

/**
 * Result of a credential-issuing action (create user / reset password). On
 * success it carries the one-time temporary password so the admin can copy it
 * and hand it to the user over a secure out-of-band channel (Zero-Email flow).
 */
export type CredentialResult =
  | { ok: true; message: string; email: string; tempPassword: string }
  | { ok: false; message: string }

/**
 * Generate a strong, URL-safe temporary password: 18 random bytes (~144 bits)
 * of base64url entropy plus a fixed suffix guaranteeing lower/upper/digit/symbol
 * so it satisfies any password policy. Never persisted by the app — shown once
 * to the admin, then owned by the user until they set their own.
 */
function generateTempPassword(): string {
  return `${randomBytes(18).toString('base64url')}aA1!`
}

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

/**
 * Re-sync the registry with the file-knowledge server's corpus folders on demand
 * (the Tools page also reconciles on load). Mirrors each top-level folder as a
 * default-OFF `public.tools` row and deactivates rows whose folder disappeared.
 * Best-effort — {@link reconcileCorpora} never throws.
 */
export async function syncCorpora(): Promise<void> {
  await requireAdmin()

  const admin = createAdminClient()
  await reconcileCorpora(admin)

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
  revalidatePath(`/admin/users/${userId}`)
}

/**
 * Create a new user for out-of-band (Zero-Email) provisioning. Generates a
 * strong temporary password, creates a confirmed account (no email is sent),
 * and flags the account so the user is forced to set their own password — and
 * then enroll TOTP MFA — before any app access. The temporary password is
 * returned so the admin can share it over a secure channel. New users start with
 * only the **default-access** tools (e.g. Web Search), auto-granted by the
 * `handle_new_user` trigger; all other tools are opt-in (least privilege).
 */
export async function createUser(
  _prev: CredentialResult | null,
  formData: FormData,
): Promise<CredentialResult> {
  await requireAdmin()

  const email = String(formData.get('email') ?? '').trim().toLowerCase()
  if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    return { ok: false, message: 'Enter a valid email address.' }
  }

  // Display name is set once here and is immutable thereafter (no edit UI; also
  // enforced by the users_name_immutable DB trigger).
  const name = String(formData.get('name') ?? '').trim()
  if (!name || name.length > 60) {
    return { ok: false, message: 'Enter a name (1–60 characters).' }
  }

  const tempPassword = generateTempPassword()
  const admin = createAdminClient()
  const { data, error } = await admin.auth.admin.createUser({
    email,
    password: tempPassword,
    email_confirm: true,
    app_metadata: { requires_password_change: true },
    // The handle_new_user trigger reads this to set the (NOT NULL, immutable)
    // public.users.name at insert time.
    user_metadata: { name },
  })

  if (error || !data.user) {
    console.error('[admin] create user failed:', error)
    const exists = /already|registered|exists/i.test(error?.message ?? '')
    return {
      ok: false,
      message: exists
        ? 'A user with that email already exists.'
        : 'Could not create the user.',
    }
  }

  // The handle_new_user trigger mirrors the account into public.users and sets the
  // (NOT NULL, immutable) display name from the user_metadata above. Force the
  // durable flag on (the JWT app_metadata drives the pre-MFA guard); `name` is
  // re-asserted to the same value (a no-op the immutability trigger permits).
  await admin
    .from('users')
    .update({ requires_password_change: true, name })
    .eq('id', data.user.id)

  revalidatePath('/admin/users')
  return {
    ok: true,
    email,
    tempPassword,
    message: `Account created for ${email}.`,
  }
}

/**
 * Remove a user entirely. Deleting the auth user cascades to `public.users` (and
 * their tool grants) via the FK/trigger chain. Guards against an admin removing
 * themselves. No email is sent (Zero-Email) — communicate removals out-of-band.
 */
export async function removeUser(
  _prev: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const { userId: callerId } = await requireAdmin()

  const userId = String(formData.get('userId') ?? '')
  if (!userId) return { ok: false, message: 'Missing user.' }
  if (userId === callerId) {
    return { ok: false, message: 'You cannot remove your own account.' }
  }

  const admin = createAdminClient()
  const { error } = await admin.auth.admin.deleteUser(userId)
  if (error) {
    console.error('[admin] remove failed:', error)
    return { ok: false, message: 'Could not remove the user.' }
  }

  revalidatePath('/admin/users')
  revalidatePath('/admin/tools')
  return { ok: true, message: 'User removed.' }
}

/**
 * Reset a user's password out-of-band. Generates a fresh temporary password,
 * updates the user's auth credentials, and re-flags the account so the user is
 * forced back through the set-password + TOTP MFA flow (as if freshly invited).
 * The temporary password is returned for the admin to share securely.
 */
export async function resetUserPassword(
  _prev: CredentialResult | null,
  formData: FormData,
): Promise<CredentialResult> {
  await requireAdmin()

  const userId = String(formData.get('userId') ?? '')
  const email = String(formData.get('email') ?? '').trim()
  if (!userId) return { ok: false, message: 'Missing user.' }

  const tempPassword = generateTempPassword()
  const admin = createAdminClient()
  const { error } = await admin.auth.admin.updateUserById(userId, {
    password: tempPassword,
    app_metadata: { requires_password_change: true },
  })
  if (error) {
    console.error('[admin] reset password failed:', error)
    return { ok: false, message: 'Could not reset the password.' }
  }

  // Strip any enrolled TOTP factors so the reset returns the user to a clean
  // "new user" state (re-enrolls MFA after setting a new password). This is
  // required, not just tidiness: GoTrue refuses a password change at `aal1` when
  // a verified factor exists, and the forced-change guard runs *before* the MFA
  // challenge — so leaving a factor in place would deadlock `/update-password`.
  const { data: factorsData, error: listError } = await admin.auth.admin.mfa.listFactors({
    userId,
  })
  if (listError) {
    console.error('[admin] reset: list factors failed:', listError)
  }
  for (const factor of factorsData?.factors ?? []) {
    const { error: deleteError } = await admin.auth.admin.mfa.deleteFactor({
      id: factor.id,
      userId,
    })
    if (deleteError) {
      console.error('[admin] reset: delete factor failed:', deleteError)
    }
  }

  await admin
    .from('users')
    .update({ requires_password_change: true })
    .eq('id', userId)

  revalidatePath(`/admin/users/${userId}`)
  revalidatePath('/admin/users')
  return {
    ok: true,
    email,
    tempPassword,
    message: 'Temporary password generated.',
  }
}

/**
 * Change the **caller's own** password directly. Shown on the admin's own
 * per-user page: an admin managing their own account gets a simple change-password
 * form instead of the temp-password reset flow used for other people. Because the
 * caller is already `aal2` (enforced by {@link requireAdmin}), GoTrue permits the
 * change even with MFA enabled, and it runs through the caller's OWN session — so
 * it can never target another account. No temporary password, no MFA reset, and no
 * forced-change flag: the new password just takes effect immediately.
 */
export async function changeOwnPassword(
  _prev: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  await requireAdmin()

  const password = String(formData.get('password') ?? '')
  const confirm = String(formData.get('confirm') ?? '')
  const strength = validatePasswordStrength(password)
  if (!strength.ok) {
    return { ok: false, message: strength.message }
  }
  if (password !== confirm) {
    return { ok: false, message: 'Passwords do not match.' }
  }

  const supabase = await createClient()
  const { error } = await supabase.auth.updateUser({ password })
  if (error) {
    console.error('[admin] self password change failed:', error)
    return { ok: false, message: error.message }
  }

  return { ok: true, message: 'Your password has been changed.' }
}

/**
 * Complete a forced password change. Called by the `/update-password` page while
 * the user is signed in (aal1) but before MFA. Sets the user's chosen password
 * using **their own** session, then clears the forced-change flag in both the
 * durable `public.users` column and the JWT `app_metadata` mirror, and refreshes
 * the session so the cleared claim takes effect immediately. The user then falls
 * into the standard `aal2` guard (TOTP enroll/challenge) before the chat.
 */
export async function completePasswordChange(
  _prev: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const password = String(formData.get('password') ?? '')
  const confirm = String(formData.get('confirm') ?? '')
  const strength = validatePasswordStrength(password)
  if (!strength.ok) {
    return { ok: false, message: strength.message }
  }
  if (password !== confirm) {
    return { ok: false, message: 'Passwords do not match.' }
  }

  const supabase = await createClient()
  const { data: sessionData } = await supabase.auth.getSession()
  const token = sessionData.session?.access_token
  if (!token) {
    return { ok: false, message: 'Your session has expired. Please sign in again.' }
  }
  const { data: claimsData } = await supabase.auth.getClaims(token)
  const userId = typeof claimsData?.claims?.sub === 'string' ? claimsData.claims.sub : ''
  if (!userId) {
    return { ok: false, message: 'Your session has expired. Please sign in again.' }
  }

  // Set the password with the caller's OWN session (never the admin client), so
  // this can only ever change the authenticated user's own password.
  const { error: updateError } = await supabase.auth.updateUser({ password })
  if (updateError) {
    return { ok: false, message: updateError.message }
  }

  // Clear the forced-change flag: durable column (source of truth) + JWT mirror.
  const admin = createAdminClient()
  await admin
    .from('users')
    .update({ requires_password_change: false })
    .eq('id', userId)
  await admin.auth.admin.updateUserById(userId, {
    app_metadata: { requires_password_change: false },
  })

  // Refresh so the new access token drops the flag; the guard now lets the user
  // proceed to TOTP enrollment/challenge.
  await supabase.auth.refreshSession()

  return { ok: true, message: 'Password updated.' }
}

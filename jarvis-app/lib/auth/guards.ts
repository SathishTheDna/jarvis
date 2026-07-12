import 'server-only'

import { redirect } from 'next/navigation'

import { createClient } from '@/lib/supabase/server'

/**
 * Server-side guard for the protected `(app)` area. Enforces, in order:
 *  1. an authenticated session (JWT verified via `getClaims()`/`getUser()` —
 *     the stored `session.user` object is never trusted),
 *  2. a full `aal2` (MFA-verified) assurance level.
 *
 * Routing when not satisfied:
 *  - no session            → `/login`
 *  - session but no factor  → `/mfa/enroll` (mandatory TOTP enrollment)
 *  - session with a factor   → `/mfa` (TOTP challenge / step-up)
 *
 * Returns the cookie-bound server client and verified claims on success.
 */
export async function requireAal2() {
  const supabase = await createClient()

  // Read ONLY the raw token from the stored session (never the insecure `user`
  // object). The token itself is verified below via `getClaims()`/`getUser()`.
  const { data: sessionData } = await supabase.auth.getSession()
  const token = sessionData.session?.access_token
  if (!token) {
    redirect('/login')
  }

  // Verify the JWT (server-side for HS256), so the claims can be trusted.
  const { data: claimsData } = await supabase.auth.getClaims(token)
  if (!claimsData?.claims) {
    redirect('/login')
  }

  // A pending forced password change takes precedence over the MFA step-up: the
  // user must set their own password before enrolling/challenging TOTP. (The
  // proxy enforces this globally; this is defense-in-depth for the app area.)
  const appMetadata = claimsData.claims.app_metadata as
    | { requires_password_change?: boolean }
    | undefined
  if (appMetadata?.requires_password_change === true) {
    redirect('/update-password')
  }

  // Pass the verified token so AAL resolves factors via `getUser(jwt)` (Auth
  // server) instead of the insecure `getSession().user` fallback.
  const { data: aal, error } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel(token)
  if (error || !aal) {
    redirect('/login')
  }

  if (aal.currentLevel !== 'aal2') {
    // `nextLevel === 'aal2'` means a verified factor exists and only a step-up
    // challenge is needed; otherwise the user has no factor yet and must enroll.
    redirect(aal.nextLevel === 'aal2' ? '/mfa' : '/mfa/enroll')
  }

  return { supabase, claims: claimsData.claims }
}

/**
 * Non-redirecting `aal2` check for API route handlers. Unlike {@link requireAal2}
 * (which throws a redirect suited to page/layout rendering), this returns a plain
 * result so a Route Handler can answer with a proper HTTP status. Fail-closed:
 * any missing session, error, or sub-`aal2` level yields `{ ok: false }`.
 */
export async function verifyAal2(): Promise<
  | { ok: true; supabase: Awaited<ReturnType<typeof createClient>>; claims: Record<string, unknown> }
  | { ok: false }
> {
  const supabase = await createClient()

  // Read ONLY the raw token from the stored session (never the insecure `user`
  // object). The token itself is verified below via `getClaims()`/`getUser()`.
  const { data: sessionData } = await supabase.auth.getSession()
  const token = sessionData.session?.access_token
  if (!token) {
    return { ok: false }
  }

  // Verify the JWT (server-side for HS256); never trust the stored `user`.
  const { data: claimsData } = await supabase.auth.getClaims(token)
  if (!claimsData?.claims) {
    return { ok: false }
  }

  // Pass the verified token so AAL resolves factors via `getUser(jwt)` (Auth
  // server) instead of the insecure `getSession().user` fallback.
  const { data: aal, error } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel(token)
  if (error || !aal || aal.currentLevel !== 'aal2') {
    return { ok: false }
  }

  return { ok: true, supabase, claims: claimsData.claims }
}

/**
 * Server-side guard for the admin area. Builds on {@link requireAal2} (session +
 * `aal2`) and additionally requires the caller's `public.users.role` to be
 * `'admin'`. Fail-closed: any missing id, read error, or non-admin role
 * redirects to `/chat` (a signed-in, MFA-verified user simply lacks the page).
 *
 * The role is read through the cookie-bound server client under RLS (a user may
 * read only their own row), so it reflects the live DB — not just JWT claims.
 * Returns the server client, verified claims, and the caller's `userId`.
 */
export async function requireAdmin() {
  const { supabase, claims } = await requireAal2()

  const userId = typeof claims.sub === 'string' ? claims.sub : ''
  if (!userId) {
    redirect('/login')
  }

  const { data, error } = await supabase
    .from('users')
    .select('role')
    .eq('id', userId)
    .single()

  if (error || data?.role !== 'admin') {
    redirect('/chat')
  }

  return { supabase, claims, userId }
}

/**
 * Non-redirecting admin check for API route handlers. Like {@link verifyAal2}
 * but additionally requires `role='admin'`. Fail-closed: any missing session,
 * error, sub-`aal2` level, or non-admin role yields `{ ok: false }` so the
 * route can answer with a proper HTTP status instead of a redirect.
 */
export async function verifyAdmin(): Promise<
  | { ok: true; supabase: Awaited<ReturnType<typeof createClient>>; userId: string }
  | { ok: false }
> {
  const result = await verifyAal2()
  if (!result.ok) {
    return { ok: false }
  }

  const userId = typeof result.claims.sub === 'string' ? result.claims.sub : ''
  if (!userId) {
    return { ok: false }
  }

  const { data, error } = await result.supabase
    .from('users')
    .select('role')
    .eq('id', userId)
    .single()

  if (error || data?.role !== 'admin') {
    return { ok: false }
  }

  return { ok: true, supabase: result.supabase, userId }
}

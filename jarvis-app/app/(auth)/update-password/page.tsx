'use client'

import { useEffect, useState } from 'react'
import { useActionState } from 'react'
import { useRouter } from 'next/navigation'

import { Button } from '@/components/ui/button'
import { PasswordStrengthMeter } from '@/components/password-strength'
import { PASSWORD_MIN_LENGTH } from '@/lib/auth/password'
import { createClient } from '@/lib/supabase/client'

import { completePasswordChange, type ActionResult } from '../../(admin)/admin/actions'

const inputClass =
  'h-9 w-full rounded-md border border-input bg-background px-3 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50'

/**
 * Forced set-password page. Reached (via the global guard) when a user signs in
 * with a temporary password issued by an admin — before MFA. Submitting sets the
 * user's own password server-side (with their session), clears the forced-change
 * flag, and refreshes the session; the user is then routed to `/chat`, where the
 * `aal2` guard forces TOTP enrollment/challenge before any access.
 */
export default function UpdatePasswordPage() {
  const router = useRouter()
  const [password, setPassword] = useState('')
  const [state, formAction, pending] = useActionState<ActionResult | null, FormData>(
    completePasswordChange,
    null,
  )

  useEffect(() => {
    if (state?.ok) {
      // The server action already refreshed the session cookies (flag cleared);
      // navigate on to the MFA step-up.
      router.replace('/chat')
      router.refresh()
    }
  }, [state, router])

  async function signOut() {
    await createClient().auth.signOut()
    router.replace('/login')
    router.refresh()
  }

  return (
    <div className="flex flex-1 items-center justify-center p-6">
      <div className="w-full max-w-sm space-y-4 rounded-xl border border-border bg-card p-6 text-card-foreground shadow-sm">
        <div className="space-y-1">
          <h1 className="text-xl font-semibold">Set your password</h1>
          <p className="text-sm text-muted-foreground">
            You&apos;re signing in with a temporary password. Choose a new password
            to continue. You&apos;ll then set up your authenticator app before
            reaching the chat.
          </p>
        </div>

        <form action={formAction} className="space-y-4">
          <div className="space-y-2">
            <label htmlFor="password" className="text-sm font-medium">
              New password
            </label>
            <input
              id="password"
              name="password"
              type="password"
              autoComplete="new-password"
              required
              minLength={PASSWORD_MIN_LENGTH}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className={inputClass}
            />
            <PasswordStrengthMeter password={password} />
          </div>
          <div className="space-y-2">
            <label htmlFor="confirm" className="text-sm font-medium">
              Confirm password
            </label>
            <input
              id="confirm"
              name="confirm"
              type="password"
              autoComplete="new-password"
              required
              minLength={PASSWORD_MIN_LENGTH}
              className={inputClass}
            />
          </div>

          {state && !state.ok ? (
            <p role="alert" className="text-sm text-destructive">
              {state.message}
            </p>
          ) : null}

          <Button type="submit" size="lg" className="w-full" disabled={pending || state?.ok}>
            {pending ? 'Saving…' : 'Set password'}
          </Button>
        </form>

        <button
          type="button"
          onClick={signOut}
          className="w-full text-center text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
        >
          Sign out
        </button>
      </div>
    </div>
  )
}

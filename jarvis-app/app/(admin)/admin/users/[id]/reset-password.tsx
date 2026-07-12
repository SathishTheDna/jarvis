'use client'

import { useActionState, useState } from 'react'
import { useRouter } from 'next/navigation'
import { KeyRound, Loader2 } from 'lucide-react'

import { Button } from '@/components/ui/button'

import {
  changeOwnPassword,
  resetUserPassword,
  type ActionResult,
  type CredentialResult,
} from '../../actions'
import { PasswordStrengthMeter } from '@/components/password-strength'
import { PASSWORD_MIN_LENGTH } from '@/lib/auth/password'
import { TempPasswordDialog } from '../../temp-password-dialog'

const inputClass =
  'h-9 w-full rounded-md border border-input bg-background px-3 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50'

/**
 * Self-service password change shown on the admin's OWN per-user page. The admin
 * is already `aal2`, so they simply type a new password — it takes effect
 * immediately with no temporary password, no MFA reset, and no forced
 * re-enrollment.
 */
export function ChangeOwnPasswordControl() {
  const [password, setPassword] = useState('')
  const [state, formAction, pending] = useActionState<ActionResult | null, FormData>(
    changeOwnPassword,
    null,
  )

  return (
    <div className="rounded-xl border border-border bg-card p-5">
      <h2 className="text-sm font-semibold">Change your password</h2>
      <p className="mt-1 text-xs text-muted-foreground">
        Set a new password for your own account. It takes effect immediately; your
        authenticator (MFA) enrollment is unchanged.
      </p>
      <form action={formAction} className="mt-3 space-y-3">
        <div className="space-y-1">
          <label htmlFor="self-password" className="text-xs font-medium">
            New password
          </label>
          <input
            id="self-password"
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
        <div className="space-y-1">
          <label htmlFor="self-confirm" className="text-xs font-medium">
            Confirm password
          </label>
          <input
            id="self-confirm"
            name="confirm"
            type="password"
            autoComplete="new-password"
            required
            minLength={PASSWORD_MIN_LENGTH}
            className={inputClass}
          />
        </div>
        <Button type="submit" size="sm" variant="outline" disabled={pending}>
          {pending ? <Loader2 className="size-4 animate-spin" /> : <KeyRound className="size-4" />}
          Change password
        </Button>
      </form>

      {state ? (
        <p
          role="status"
          className={`mt-2 text-xs ${state.ok ? 'text-emerald-600 dark:text-emerald-400' : 'text-destructive'}`}
        >
          {state.message}
        </p>
      ) : null}
    </div>
  )
}

/**
 * Out-of-band password reset for a single OTHER user (Zero-Email). Generates a
 * fresh temporary password, forces the user back through the set-password + TOTP
 * MFA flow, and shows the credential once for the admin to share securely.
 */
export function ResetPasswordControl({ userId, email }: { userId: string; email: string }) {
  const router = useRouter()
  const [dismissed, setDismissed] = useState(false)
  const [state, formAction, pending] = useActionState<CredentialResult | null, FormData>(
    resetUserPassword,
    null,
  )

  const showDialog = state?.ok === true && !dismissed && !pending

  return (
    <div className="rounded-xl border border-border bg-card p-5">
      <h2 className="text-sm font-semibold">Reset password</h2>
      <p className="mt-1 text-xs text-muted-foreground">
        Generate a new temporary password for this user. Their current password
        stops working immediately, their authenticator (MFA) enrollment is cleared,
        and on next sign-in they must set a new password and re-enroll their
        authenticator. Share the temporary password over a secure channel.
      </p>
      <form
        action={formAction}
        className="mt-3"
        onSubmit={(e) => {
          if (!confirm(`Reset the password for ${email}? Their current password stops working immediately.`)) {
            e.preventDefault()
            return
          }
          setDismissed(false)
        }}
      >
        <input type="hidden" name="userId" value={userId} />
        <input type="hidden" name="email" value={email} />
        <Button type="submit" size="sm" variant="outline" disabled={pending}>
          {pending ? <Loader2 className="size-4 animate-spin" /> : <KeyRound className="size-4" />}
          Reset password
        </Button>
      </form>

      {state && !state.ok ? (
        <p role="status" className="mt-2 text-xs text-destructive">
          {state.message}
        </p>
      ) : null}

      {showDialog ? (
        <TempPasswordDialog
          title="Temporary password generated"
          email={state.email}
          password={state.tempPassword}
          onClose={() => {
            setDismissed(true)
            router.refresh()
          }}
        />
      ) : null}
    </div>
  )
}

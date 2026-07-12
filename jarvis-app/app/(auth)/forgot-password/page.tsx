import Link from 'next/link'

import { buttonVariants } from '@/components/ui/button'
import { cn } from '@/lib/utils'

/**
 * Forgot-password guidance. Jarvis is a Zero-Email / air-gapped deployment: there
 * is no automated self-service reset. An admin must issue a new temporary
 * password out-of-band (Admin → Users → the user → Reset password), then share it
 * over a secure channel. The user signs in with it and is forced to set a new
 * password and re-verify MFA. A locked-out *last admin* recovers via the manual DB
 * runbook ("Admin lockout recovery") in getting-started.md.
 */
export default function ForgotPasswordPage() {
  return (
    <div className="flex flex-1 items-center justify-center p-6">
      <div className="w-full max-w-sm space-y-4 rounded-xl border border-border bg-card p-6 text-card-foreground shadow-sm">
        <div className="space-y-1">
          <h1 className="text-xl font-semibold">Forgot your password?</h1>
          <p className="text-sm text-muted-foreground">
            Password resets are handled manually by an administrator.
          </p>
        </div>

        <div className="space-y-3 text-sm text-muted-foreground">
          <p>
            Contact your Jarvis administrator and ask them to reset your password.
            They will give you a one-time temporary password over a secure channel.
          </p>
          <p>
            Sign in with that temporary password — you&apos;ll be prompted to set a
            new password and verify your authenticator app before reaching the chat.
          </p>
          <p className="text-xs">
            <span className="font-medium text-foreground">Sole administrator?</span>{' '}
            If you&apos;re the only admin and forgot your password, follow the
            advanced recovery steps in the project docs.
          </p>
        </div>

        <Link href="/login" className={cn(buttonVariants({ size: 'lg' }), 'w-full')}>
          Back to sign in
        </Link>
      </div>
    </div>
  )
}

'use client'

import { useState } from 'react'
import { Check, Copy, KeyRound } from 'lucide-react'

import { Button } from '@/components/ui/button'

/**
 * One-time temporary-password modal. Shown after an admin creates a user or
 * resets a password so the credential can be copied and handed to the user over
 * a secure out-of-band channel (Zero-Email flow). The password is never
 * persisted by the app and is not recoverable once this dialog is dismissed.
 */
export function TempPasswordDialog({
  title,
  email,
  password,
  onClose,
}: {
  title: string
  email: string
  password: string
  onClose: () => void
}) {
  const [copied, setCopied] = useState(false)

  async function copy() {
    try {
      await navigator.clipboard.writeText(password)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch {
      // Clipboard may be unavailable (e.g. insecure context); the admin can
      // still select the value manually.
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="temp-password-title"
    >
      <div className="w-full max-w-md space-y-4 rounded-xl border border-border bg-card p-6 text-card-foreground shadow-lg">
        <div className="flex items-center gap-2">
          <span className="flex size-9 items-center justify-center rounded-full bg-foreground/10">
            <KeyRound className="size-4" />
          </span>
          <div>
            <h2 id="temp-password-title" className="text-sm font-semibold">
              {title}
            </h2>
            <p className="text-xs text-muted-foreground">{email}</p>
          </div>
        </div>

        <div className="space-y-1">
          <label htmlFor="temp-password" className="text-xs font-medium">
            Temporary password
          </label>
          <div className="flex gap-2">
            <input
              id="temp-password"
              readOnly
              value={password}
              onFocus={(e) => e.currentTarget.select()}
              className="h-9 w-full rounded-md border border-input bg-background px-3 font-mono text-sm outline-none"
            />
            <Button type="button" size="sm" variant="outline" onClick={copy} className="shrink-0">
              {copied ? <Check className="size-4" /> : <Copy className="size-4" />}
              {copied ? 'Copied' : 'Copy'}
            </Button>
          </div>
        </div>

        <p className="rounded-md bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-400">
          Share this with the user over a secure channel (e.g. Slack). It is shown
          <strong> once</strong> and cannot be retrieved later. They must set their
          own password and complete MFA before signing in.
        </p>

        <div className="flex justify-end">
          <Button type="button" size="sm" onClick={onClose}>
            Done
          </Button>
        </div>
      </div>
    </div>
  )
}

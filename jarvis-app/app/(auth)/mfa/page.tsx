'use client'

import { useMemo, useState } from 'react'
import { useRouter } from 'next/navigation'

import { Button } from '@/components/ui/button'
import { createClient } from '@/lib/supabase/client'

const inputClass =
  'h-9 w-full rounded-md border border-input bg-background px-3 text-center text-sm tracking-[0.4em] outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50'

export default function MfaChallengePage() {
  const router = useRouter()
  const supabase = useMemo(() => createClient(), [])

  const [code, setCode] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)

  async function onSubmit(event: React.FormEvent) {
    event.preventDefault()
    setError(null)
    setLoading(true)

    const { data: factors, error: factorsError } =
      await supabase.auth.mfa.listFactors()
    if (factorsError) {
      setLoading(false)
      setError(factorsError.message)
      return
    }

    const totp = factors?.totp?.[0]
    if (!totp) {
      // No verified factor yet — send the user to mandatory enrollment.
      setLoading(false)
      router.replace('/mfa/enroll')
      return
    }

    const { data: challenge, error: challengeError } =
      await supabase.auth.mfa.challenge({ factorId: totp.id })
    if (challengeError || !challenge) {
      setLoading(false)
      setError(challengeError?.message ?? 'Could not create a challenge.')
      return
    }

    const { error: verifyError } = await supabase.auth.mfa.verify({
      factorId: totp.id,
      challengeId: challenge.id,
      code,
    })

    setLoading(false)
    if (verifyError) {
      setError(verifyError.message)
      return
    }

    router.replace('/chat')
    router.refresh()
  }

  return (
    <div className="flex flex-1 items-center justify-center p-6">
      <form
        onSubmit={onSubmit}
        className="w-full max-w-sm space-y-4 rounded-xl border border-border bg-card p-6 text-card-foreground shadow-sm"
      >
        <div className="space-y-1">
          <h1 className="text-xl font-semibold">Two-factor authentication</h1>
          <p className="text-sm text-muted-foreground">
            Enter the 6-digit code from your authenticator app.
          </p>
        </div>

        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : null}

        <div className="space-y-2">
          <label htmlFor="code" className="text-sm font-medium">
            Authentication code
          </label>
          <input
            id="code"
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="[0-9]*"
            maxLength={6}
            required
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
            className={inputClass}
          />
        </div>

        <Button
          type="submit"
          size="lg"
          className="w-full"
          disabled={loading || code.length !== 6}
        >
          {loading ? 'Verifying…' : 'Verify'}
        </Button>
      </form>
    </div>
  )
}

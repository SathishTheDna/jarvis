'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'

import { Button } from '@/components/ui/button'
import { createClient } from '@/lib/supabase/client'

const inputClass =
  'h-9 w-full rounded-md border border-input bg-background px-3 text-center text-sm tracking-[0.4em] outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50'

export default function MfaEnrollPage() {
  const router = useRouter()
  const supabase = useMemo(() => createClient(), [])

  const [qrCode, setQrCode] = useState<string | null>(null)
  const [secret, setSecret] = useState<string | null>(null)
  const [factorId, setFactorId] = useState<string | null>(null)
  const [code, setCode] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const started = useRef(false)

  useEffect(() => {
    if (started.current) return
    started.current = true

    void (async () => {
      // Drop any leftover unverified TOTP factor so we always show a fresh QR.
      const { data: factors } = await supabase.auth.mfa.listFactors()
      const stale = factors?.all?.find(
        (f) => f.factor_type === 'totp' && f.status === 'unverified',
      )
      if (stale) {
        await supabase.auth.mfa.unenroll({ factorId: stale.id })
      }

      const { data, error: enrollError } = await supabase.auth.mfa.enroll({
        factorType: 'totp',
      })
      if (enrollError || !data) {
        setError(enrollError?.message ?? 'Could not start MFA enrollment.')
        return
      }

      setFactorId(data.id)
      setQrCode(data.totp.qr_code)
      setSecret(data.totp.secret)
    })()
  }, [supabase])

  async function onVerify(event: React.FormEvent) {
    event.preventDefault()
    if (!factorId) return

    setError(null)
    setLoading(true)

    const { data: challenge, error: challengeError } =
      await supabase.auth.mfa.challenge({ factorId })
    if (challengeError || !challenge) {
      setLoading(false)
      setError(challengeError?.message ?? 'Could not create a challenge.')
      return
    }

    const { error: verifyError } = await supabase.auth.mfa.verify({
      factorId,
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
        onSubmit={onVerify}
        className="w-full max-w-sm space-y-4 rounded-xl border border-border bg-card p-6 text-card-foreground shadow-sm"
      >
        <div className="space-y-1">
          <h1 className="text-xl font-semibold">Set up authentication</h1>
          <p className="text-sm text-muted-foreground">
            Scan the QR code with an authenticator app, then enter the 6-digit
            code to finish enrollment.
          </p>
        </div>

        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : null}

        {qrCode ? (
          <div className="flex flex-col items-center gap-3">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={qrCode}
              alt="TOTP QR code"
              className="size-44 rounded-md border border-border bg-white p-2"
            />
            {secret ? (
              <p className="break-all text-center text-xs text-muted-foreground">
                Or enter this key manually: <span className="font-mono">{secret}</span>
              </p>
            ) : null}
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">Preparing your QR code…</p>
        )}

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
          disabled={loading || !factorId || code.length !== 6}
        >
          {loading ? 'Verifying…' : 'Verify & continue'}
        </Button>
      </form>
    </div>
  )
}

'use client'

import { Check, X } from 'lucide-react'

import { PASSWORD_RULES, scorePassword } from '@/lib/auth/password'

const BAR_COLORS = ['bg-border', 'bg-destructive', 'bg-amber-500', 'bg-emerald-500', 'bg-emerald-600']

/**
 * Live password-strength feedback: a four-segment strength bar plus the
 * unmet requirements. Purely presentational — the authoritative check runs
 * server-side (`validatePasswordStrength`) using the same `PASSWORD_RULES`.
 */
export function PasswordStrengthMeter({ password }: { password: string }) {
  if (!password) return null

  const { score, label } = scorePassword(password)
  const unmet = PASSWORD_RULES.filter((rule) => !rule.test(password))

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2">
        <div className="flex flex-1 gap-1" aria-hidden="true">
          {[1, 2, 3, 4].map((segment) => (
            <span
              key={segment}
              className={`h-1 flex-1 rounded-full ${segment <= score ? BAR_COLORS[score] : 'bg-border'}`}
            />
          ))}
        </div>
        <span className="w-10 shrink-0 text-right text-xs text-muted-foreground">{label}</span>
      </div>
      <ul className="space-y-0.5">
        {PASSWORD_RULES.map((rule) => {
          const met = !unmet.includes(rule)
          return (
            <li
              key={rule.id}
              className={`flex items-center gap-1.5 text-xs ${met ? 'text-emerald-600 dark:text-emerald-400' : 'text-muted-foreground'}`}
            >
              {met ? <Check className="size-3" /> : <X className="size-3" />}
              {rule.label}
            </li>
          )
        })}
      </ul>
    </div>
  )
}

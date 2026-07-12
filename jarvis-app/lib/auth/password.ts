/**
 * Shared password-strength policy. Isomorphic (no secrets, no `server-only`) so
 * the same rules drive the authoritative server-side check in the password
 * actions AND the live strength meter in the client forms — a single source of
 * truth for "what counts as a strong password" everywhere a user sets one.
 */

export const PASSWORD_MIN_LENGTH = 12

export type PasswordRule = {
  id: string
  label: string
  test: (pw: string) => boolean
}

/** The requirements every user-chosen password must satisfy. */
export const PASSWORD_RULES: PasswordRule[] = [
  { id: 'length', label: `At least ${PASSWORD_MIN_LENGTH} characters`, test: (pw) => pw.length >= PASSWORD_MIN_LENGTH },
  { id: 'lower', label: 'A lowercase letter', test: (pw) => /[a-z]/.test(pw) },
  { id: 'upper', label: 'An uppercase letter', test: (pw) => /[A-Z]/.test(pw) },
  { id: 'digit', label: 'A number', test: (pw) => /\d/.test(pw) },
  { id: 'symbol', label: 'A symbol (e.g. !?@#$)', test: (pw) => /[^A-Za-z0-9]/.test(pw) },
]

/**
 * Authoritative validation. Returns the failing requirements so callers can show
 * a precise, actionable message. Also rejects a password made of a single
 * repeated character (e.g. "aaaaaaaaaaaa") which would otherwise pass length.
 */
export function validatePasswordStrength(pw: string): { ok: true } | { ok: false; message: string } {
  const failed = PASSWORD_RULES.filter((rule) => !rule.test(pw))
  if (failed.length > 0) {
    return {
      ok: false,
      message: `Password is too weak. It must include: ${failed.map((r) => r.label.toLowerCase()).join(', ')}.`,
    }
  }
  if (/^(.)\1+$/.test(pw)) {
    return { ok: false, message: 'Password is too weak. Avoid repeating a single character.' }
  }
  return { ok: true }
}

export type PasswordStrength = {
  /** 0 = empty, 1 = weak, 2 = fair, 3 = good, 4 = strong. */
  score: 0 | 1 | 2 | 3 | 4
  label: string
}

/**
 * A coarse strength score for the live meter. Combines how many rules pass with a
 * length bonus, so a long, varied password reads as "strong".
 */
export function scorePassword(pw: string): PasswordStrength {
  if (!pw) return { score: 0, label: '' }

  const passed = PASSWORD_RULES.filter((rule) => rule.test(pw)).length
  let points = passed
  if (pw.length >= 16) points += 1
  if (pw.length >= 24) points += 1

  if (validatePasswordStrength(pw).ok && points >= 6) return { score: 4, label: 'Strong' }
  if (validatePasswordStrength(pw).ok) return { score: 3, label: 'Good' }
  if (passed >= 3) return { score: 2, label: 'Fair' }
  return { score: 1, label: 'Weak' }
}

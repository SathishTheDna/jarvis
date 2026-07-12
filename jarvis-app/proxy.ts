import { createServerClient } from '@supabase/ssr'
import { NextResponse, type NextRequest } from 'next/server'

// Paths reachable without a verified session. Everything else is protected.
// (`/mfa` and `/mfa/enroll` are auth step-up pages; `/forgot-password` shows
// out-of-band reset guidance.) `/update-password` is intentionally NOT public —
// it requires an authenticated (aal1) session and is enforced below.
const PUBLIC_PATHS = ['/login', '/forgot-password', '/mfa', '/mfa/enroll']

const UPDATE_PASSWORD_PATH = '/update-password'

function isPublicPath(pathname: string): boolean {
  return PUBLIC_PATHS.some(
    (p) => pathname === p || pathname.startsWith(`${p}/`),
  )
}

/**
 * Reads the forced-password-change flag mirrored into the verified JWT
 * `app_metadata`. The durable source of truth is `public.users
 * .requires_password_change`, but RLS hides that row until `aal2`; the JWT
 * mirror lets the guard enforce the change at `aal1` (before MFA) with no DB
 * round-trip.
 */
function mustChangePassword(claims: Record<string, unknown> | undefined): boolean {
  const appMetadata = claims?.app_metadata as
    | { requires_password_change?: boolean }
    | undefined
  return appMetadata?.requires_password_change === true
}

/**
 * Session-refresh proxy + route guard (Next.js 16 `proxy` convention, formerly
 * `middleware`). Runs on every matched request: refreshes the auth cookies and,
 * using verified JWT claims (never `getSession()`), redirects unauthenticated
 * visitors to `/login` and users with a pending forced password change to
 * `/update-password` (blocking chat AND MFA until the password is set).
 */
export async function proxy(request: NextRequest) {
  // Machine-to-machine internal endpoints (e.g. the file-knowledge embed proxy)
  // authenticate themselves with INTERNAL_API_TOKEN and carry no user session,
  // so they must bypass the session-based guard rather than be redirected to
  // /login. Their own handlers enforce the token.
  if (request.nextUrl.pathname.startsWith('/api/internal/')) {
    return NextResponse.next({ request })
  }

  let response = NextResponse.next({ request })

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll()
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) =>
            request.cookies.set(name, value),
          )
          response = NextResponse.next({ request })
          cookiesToSet.forEach(({ name, value, options }) =>
            response.cookies.set(name, value, options),
          )
        },
      },
    },
  )

  // Refresh the session and read verified claims. Do NOT run other code between
  // creating the client and calling getClaims(), or the session may desync.
  const { data } = await supabase.auth.getClaims()
  const claims = data?.claims
  const pathname = request.nextUrl.pathname

  if (!claims) {
    if (!isPublicPath(pathname)) {
      const url = request.nextUrl.clone()
      url.pathname = '/login'
      return NextResponse.redirect(url)
    }
    return response
  }

  // Authenticated: force a pending password change before anything else. This
  // blocks the chat and the MFA screens until the user sets their own password.
  if (mustChangePassword(claims) && pathname !== UPDATE_PASSWORD_PATH) {
    const url = request.nextUrl.clone()
    url.pathname = UPDATE_PASSWORD_PATH
    return NextResponse.redirect(url)
  }

  return response
}

export const config = {
  matcher: [
    /*
     * Match all request paths except static assets and image files, so the
     * session cookie is refreshed on every real navigation.
     */
    '/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)',
  ],
}

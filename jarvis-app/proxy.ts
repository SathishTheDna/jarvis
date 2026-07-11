import { createServerClient } from '@supabase/ssr'
import { NextResponse, type NextRequest } from 'next/server'

// Paths reachable without a verified session. Everything else is protected.
// (`/mfa` and `/mfa/enroll` are auth step-up pages built in CP5.)
const PUBLIC_PATHS = ['/login', '/mfa', '/mfa/enroll', '/auth']

function isPublicPath(pathname: string): boolean {
  return PUBLIC_PATHS.some(
    (p) => pathname === p || pathname.startsWith(`${p}/`),
  )
}

/**
 * Session-refresh proxy + route guard (Next.js 16 `proxy` convention, formerly
 * `middleware`). Runs on every matched request: refreshes the auth cookies and,
 * using verified JWT claims (never `getSession()`), redirects unauthenticated
 * visitors to `/login`.
 */
export async function proxy(request: NextRequest) {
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

  if (!claims && !isPublicPath(request.nextUrl.pathname)) {
    const url = request.nextUrl.clone()
    url.pathname = '/login'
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

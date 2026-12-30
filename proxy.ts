import { safeAuthRedirect } from './lib/authRedirect'
import { createServerClient } from '@supabase/ssr'
import { NextResponse, type NextRequest } from 'next/server'
import { isLocalDevBypassEnabled } from './lib/devBypass'

export async function proxy(request: NextRequest) {
  let response = NextResponse.next({ request })

  const devBypass = isLocalDevBypassEnabled(request.nextUrl.hostname)

  const { pathname, search } = request.nextUrl
  const isRootRoute = pathname === '/'
  const isSigninRoute = pathname === '/signin'
  const isAuthCallbackRoute = pathname.startsWith('/auth/callback')
  const isApiRoute = pathname.startsWith('/api')
  const isPublicRoute = isSigninRoute || isAuthCallbackRoute || pathname === '/terms' || pathname === '/privacy'
  const isProtectedPageRoute = !isPublicRoute && !isApiRoute
  const coffeeChatsDemo = process.env.NEXT_PUBLIC_COFFEE_CHATS_DEMO === 'true'

  if (coffeeChatsDemo) {
    if (isRootRoute) {
      const demoUrl = request.nextUrl.clone()
      demoUrl.pathname = '/home'
      demoUrl.search = ''
      return NextResponse.redirect(demoUrl)
    }

    if (pathname === '/home' || pathname.startsWith('/coffee-chats')) {
      return response
    }
  }

  if (devBypass) {
    if (isSigninRoute || isRootRoute) {
      const dashboardUrl = request.nextUrl.clone()
      dashboardUrl.pathname = '/home'
      dashboardUrl.search = ''
      return NextResponse.redirect(dashboardUrl)
    }

    return response
  }

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL
  const supabaseKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY

  if (!supabaseUrl || !supabaseKey) {
    if (isRootRoute) {
      const signInUrl = request.nextUrl.clone()
      signInUrl.pathname = '/signin'
      signInUrl.search = ''
      return NextResponse.redirect(signInUrl)
    }

    if (isProtectedPageRoute) {
      const signInUrl = request.nextUrl.clone()
      signInUrl.pathname = '/signin'
      signInUrl.searchParams.set('next', `${pathname}${search}`)
      return NextResponse.redirect(signInUrl)
    }

    return response
  }

  const supabase = createServerClient(supabaseUrl, supabaseKey, {
    cookies: {
      getAll() {
        return request.cookies.getAll()
      },
      setAll(cookiesToSet, headers) {
        cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value))
        response = NextResponse.next({ request })
        cookiesToSet.forEach(({ name, value, options }) =>
          response.cookies.set(name, value, options)
        )
        // No-cache headers, so a shared cache never stores a response with session cookies.
        Object.entries(headers).forEach(([name, value]) => response.headers.set(name, value))
      },
    },
  })

  // getClaims verifies the session JWT locally against the project's cached ES256
  // JWKS (and refreshes an expired session), instead of calling Supabase Auth on
  // every page, RSC navigation and API request like getUser does. This proxy only
  // routes; pages and API routes still authorize with getUser and RLS.
  const { data: claimsData } = await supabase.auth.getClaims()
  const user = claimsData?.claims ?? null

  if (isRootRoute) {
    const targetUrl = request.nextUrl.clone()
    targetUrl.pathname = user ? '/home' : '/signin'
    targetUrl.search = ''
    return NextResponse.redirect(targetUrl)
  }

  if (!user && isProtectedPageRoute) {
    const signInUrl = request.nextUrl.clone()
    signInUrl.pathname = '/signin'
    signInUrl.searchParams.set('next', `${pathname}${search}`)
    return NextResponse.redirect(signInUrl)
  }

  if (user && isSigninRoute) {
    const redirectTarget = request.nextUrl.searchParams.get('next')
    const dashboardUrl = new URL(safeAuthRedirect(redirectTarget), request.url)
    return NextResponse.redirect(dashboardUrl)
  }

  return response
}

export const config = {
  matcher: [
    '/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico|css|js|map|txt|xml|webmanifest)$).*)',
  ],
}

import { NextResponse } from 'next/server'
import { createClient } from '../../../utils/supabase/server'

export async function GET(request) {
  const { searchParams, origin } = new URL(request.url)
  const code = searchParams.get('code')

  if (code) {
    const supabase = await createClient()

    const { error } =
      await supabase.auth.exchangeCodeForSession(code)

    if (!error) {
      // Only same-site paths. The password-reset email asks for /reset-password; if Supabase dropped that address
      // (it is not on the Redirect URLs list), the cookie set when the reset was requested on this browser still
      // sends them there.
      const next = searchParams.get('next') || ''
      const wantsReset = request.cookies.get('kc_pw_reset')?.value === '1'
      const target = next.startsWith('/') && !next.startsWith('//') ? next : wantsReset ? '/reset-password' : '/'
      const response = NextResponse.redirect(new URL(target, origin))
      if (wantsReset) response.cookies.delete('kc_pw_reset')
      return response
    }
  }

  return NextResponse.redirect(
    new URL('/login?error=google_login_failed', origin)
  )
}
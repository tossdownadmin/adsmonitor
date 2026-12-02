import { NextRequest, NextResponse } from 'next/server';
import { SESSION_COOKIE, verifySession, googleAuthEnabled } from './lib/session';

// Paths that never need a signed-in user: sign-in itself, and machine endpoints with their own secret.
const PUBLIC = ['/login', '/api/auth/', '/api/cron', '/api/orders', '/icon.svg'];

export async function middleware(req: NextRequest) {
  const path = req.nextUrl.pathname;
  if (PUBLIC.some((p) => path === p || path.startsWith(p))) return NextResponse.next();

  // Google sign-in (once GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET are set).
  if (googleAuthEnabled()) {
    const session = await verifySession(req.cookies.get(SESSION_COOKIE)?.value);
    if (session) return NextResponse.next();
    const login = new URL('/login', req.url);
    if (path !== '/') login.searchParams.set('next', path + req.nextUrl.search);
    return NextResponse.redirect(login);
  }

  // Fallback until Google sign-in is configured: the temporary shared password, if set.
  const pw = process.env.APP_PASSWORD;
  if (!pw) return NextResponse.next();
  const header = req.headers.get('authorization') || '';
  if (header.startsWith('Basic ')) {
    const decoded = atob(header.slice(6));
    if (decoded.slice(decoded.indexOf(':') + 1) === pw) return NextResponse.next();
  }
  return new NextResponse('Authentication required', { status: 401, headers: { 'WWW-Authenticate': 'Basic realm="tossdown ads"' } });
}

export const config = { matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'] };

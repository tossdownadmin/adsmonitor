import { NextRequest, NextResponse } from 'next/server';

// Temporary shared-password gate until real login is added. Active only when APP_PASSWORD is set.
export function middleware(req: NextRequest) {
  const pw = process.env.APP_PASSWORD;
  if (!pw || req.nextUrl.pathname.startsWith('/api/cron') || req.nextUrl.pathname.startsWith('/api/orders')) return NextResponse.next();
  const header = req.headers.get('authorization') || '';
  if (header.startsWith('Basic ')) {
    const decoded = atob(header.slice(6));
    const pass = decoded.slice(decoded.indexOf(':') + 1);
    if (pass === pw) return NextResponse.next();
  }
  return new NextResponse('Authentication required', {
    status: 401,
    headers: { 'WWW-Authenticate': 'Basic realm="Ads Monitor"' },
  });
}

export const config = { matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'] };

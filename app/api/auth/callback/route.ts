import { NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { appUrl } from '@/lib/url';
import { admitUser } from '@/lib/auth';
import { signSession, SESSION_COOKIE, SESSION_DAYS } from '@/lib/session';

export const dynamic = 'force-dynamic';

/** Google sends the user back here with a one-time code; we exchange it for their verified email. */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const base = appUrl(req);
  const jar = await cookies();
  const fail = (reason: string) => {
    const res = NextResponse.redirect(`${base}/login?error=${reason}`);
    res.cookies.delete('td_oauth_state');
    return res;
  };

  const state = url.searchParams.get('state');
  if (!state || state !== jar.get('td_oauth_state')?.value) return fail('expired');
  const code = url.searchParams.get('code');
  if (!code) return fail(url.searchParams.get('error') === 'access_denied' ? 'cancelled' : 'google');

  const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code,
      client_id: process.env.GOOGLE_CLIENT_ID!,
      client_secret: process.env.GOOGLE_CLIENT_SECRET!,
      redirect_uri: `${base}/api/auth/callback`,
      grant_type: 'authorization_code',
    }),
  });
  const tokens: any = await tokenRes.json().catch(() => ({}));
  if (!tokenRes.ok || !tokens.id_token) return fail('google');

  // The ID token came straight from Google over TLS, so its claims can be read directly.
  let claims: any;
  try {
    const part = tokens.id_token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    claims = JSON.parse(Buffer.from(part, 'base64').toString('utf8'));
  } catch {
    return fail('google');
  }
  if (claims.aud !== process.env.GOOGLE_CLIENT_ID || !claims.email || claims.email_verified === false) return fail('google');

  const admitted = await admitUser(claims.email, claims.name, claims.picture);
  if (!admitted.ok) return fail(admitted.reason || 'not_invited');

  const token = await signSession({ email: String(claims.email).toLowerCase(), name: claims.name, picture: claims.picture });
  const next = jar.get('td_oauth_next')?.value || '/';
  const res = NextResponse.redirect(`${base}${next.startsWith('/') && !next.startsWith('//') ? next : '/'}`);
  res.cookies.set(SESSION_COOKIE, token, { httpOnly: true, secure: true, sameSite: 'lax', path: '/', maxAge: SESSION_DAYS * 86400 });
  res.cookies.delete('td_oauth_state');
  res.cookies.delete('td_oauth_next');
  return res;
}

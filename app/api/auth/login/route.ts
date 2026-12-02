import { NextResponse } from 'next/server';
import { appUrl } from '@/lib/url';

export const dynamic = 'force-dynamic';

/** Starts Google sign-in. A random state value in a short-lived cookie protects the callback. */
export async function GET(req: Request) {
  const clientId = process.env.GOOGLE_CLIENT_ID;
  if (!clientId) return NextResponse.json({ error: 'Google sign-in is not configured (GOOGLE_CLIENT_ID)' }, { status: 500 });
  const url = new URL(req.url);
  const next = url.searchParams.get('next') || '/';
  const state = crypto.randomUUID();
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: `${appUrl(req)}/api/auth/callback`,
    response_type: 'code',
    scope: 'openid email profile',
    state,
    prompt: 'select_account',
  });
  const domains = (process.env.ALLOWED_DOMAINS || '').split(',').map((s) => s.trim()).filter(Boolean);
  if (domains.length === 1) params.set('hd', domains[0]); // pre-selects the company account in Google's picker
  const res = NextResponse.redirect(`https://accounts.google.com/o/oauth2/v2/auth?${params}`);
  const opts = { httpOnly: true, secure: true, sameSite: 'lax' as const, path: '/', maxAge: 600 };
  res.cookies.set('td_oauth_state', state, opts);
  res.cookies.set('td_oauth_next', next.startsWith('/') && !next.startsWith('//') ? next : '/', opts);
  return res;
}

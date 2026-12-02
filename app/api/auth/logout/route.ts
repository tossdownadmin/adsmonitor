import { NextResponse } from 'next/server';
import { appUrl } from '@/lib/url';
import { SESSION_COOKIE } from '@/lib/session';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  const reason = new URL(req.url).searchParams.get('error');
  const res = NextResponse.redirect(`${appUrl(req)}/login${reason ? `?error=${reason}` : '?signed_out=1'}`);
  res.cookies.delete(SESSION_COOKIE);
  return res;
}

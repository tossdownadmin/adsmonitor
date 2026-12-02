import '@fontsource/ibm-plex-sans/400.css';
import '@fontsource/ibm-plex-sans/500.css';
import '@fontsource/ibm-plex-sans/600.css';
import '@fontsource/ibm-plex-sans-condensed/500.css';
import '@fontsource/ibm-plex-sans-condensed/600.css';
import './globals.css';
import type { ReactNode } from 'react';
import Nav from '@/components/Nav';
import ThemeToggle from '@/components/ThemeToggle';
import { themeBootScript } from '@/lib/theme';
import { q, ensureSchema } from '@/lib/db';
import { ago } from '@/lib/format';
import { ACTIVE_ACCOUNT_IDS } from '@/lib/accounts';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { currentUser } from '@/lib/auth';
import { SESSION_COOKIE, verifySession, googleAuthEnabled } from '@/lib/session';

export const metadata = { title: 'tossdown ads', description: 'Meta Ads monitoring, alerts and AI diagnosis' };
export const dynamic = 'force-dynamic';

async function railData() {
  try {
    await ensureSchema();
    const [c] = await q(`SELECT COUNT(*) n FROM alerts WHERE status='open' AND severity IN ('critical','high') AND account_id IN (${ACTIVE_ACCOUNT_IDS})`);
    const [r] = await q(`SELECT finished_at FROM sync_runs WHERE finished_at IS NOT NULL ORDER BY id DESC LIMIT 1`);
    return { urgent: Number(c?.n || 0), last: r?.finished_at };
  } catch {
    return { urgent: 0, last: null };
  }
}

export default async function RootLayout({ children }: { children: ReactNode }) {
  const user = await currentUser();
  if (googleAuthEnabled() && !user) {
    // A valid cookie but no user means access was removed: sign them out. Otherwise this is the login page.
    const session = await verifySession((await cookies()).get(SESSION_COOKIE)?.value);
    if (session) redirect('/api/auth/logout?error=removed');
    return (
      <html lang="en" suppressHydrationWarning>
        <head><script dangerouslySetInnerHTML={{ __html: themeBootScript }} /></head>
        <body>{children}</body>
      </html>
    );
  }
  const { urgent, last } = await railData();
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeBootScript }} />
      </head>
      <body>
        <div className="shell">
          <aside className="rail">
            <a href="/" className="wordmark" style={{ textDecoration: 'none' }}>
              <img src="/icon.svg" width="26" height="26" alt="" />
              tossdown ads
            </a>
            <Nav openCritical={urgent} isAdmin={!user || user.role === 'admin'} authOn={!!user} />
            <div className="foot">
              {user ? (
                <div className="me">
                  {user.picture ? <img src={user.picture} alt="" width="28" height="28" referrerPolicy="no-referrer" /> : <span className="me-i">{(user.name || user.email)[0].toUpperCase()}</span>}
                  <div className="me-t">
                    <b>{user.name || user.email}</b>
                    <span>{user.role === 'admin' ? 'Admin' : 'Member'}</span>
                  </div>
                  <a href="/api/auth/logout" className="me-out">Sign out</a>
                </div>
              ) : null}
              <ThemeToggle />
              Meta Ads
              <br />
              Last sync {ago(last)}
            </div>
          </aside>
          <main className="page">{children}</main>
        </div>
      </body>
    </html>
  );
}

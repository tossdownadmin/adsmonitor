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
            <Nav openCritical={urgent} />
            <div className="foot">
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

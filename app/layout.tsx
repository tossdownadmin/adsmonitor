import '@fontsource/ibm-plex-sans/400.css';
import '@fontsource/ibm-plex-sans/500.css';
import '@fontsource/ibm-plex-sans/600.css';
import '@fontsource/ibm-plex-sans-condensed/500.css';
import '@fontsource/ibm-plex-sans-condensed/600.css';
import './globals.css';
import type { ReactNode } from 'react';
import Nav from '@/components/Nav';
import { q, ensureSchema } from '@/lib/db';
import { ago } from '@/lib/format';

export const metadata = { title: 'Ads Monitor', description: 'Meta Ads monitoring and alerts' };
export const dynamic = 'force-dynamic';

async function railData() {
  try {
    await ensureSchema();
    const [c] = await q(`SELECT COUNT(*) n FROM alerts WHERE status='open' AND severity IN ('critical','high')`);
    const [r] = await q(`SELECT finished_at FROM sync_runs WHERE finished_at IS NOT NULL ORDER BY id DESC LIMIT 1`);
    return { urgent: Number(c?.n || 0), last: r?.finished_at };
  } catch {
    return { urgent: 0, last: null };
  }
}

export default async function RootLayout({ children }: { children: ReactNode }) {
  const { urgent, last } = await railData();
  return (
    <html lang="en">
      <body>
        <div className="shell">
          <aside className="rail">
            <a href="/" className="wordmark" style={{ textDecoration: 'none' }}>
              <svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true">
                <rect x="2" y="13" width="4" height="9" rx="1" fill="#6f7d8c" />
                <rect x="10" y="7" width="4" height="15" rx="1" fill="#a98010" />
                <rect x="18" y="2" width="4" height="20" rx="1" fill="#c21f3a" />
              </svg>
              Ads Monitor
            </a>
            <Nav openCritical={urgent} />
            <div className="foot">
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

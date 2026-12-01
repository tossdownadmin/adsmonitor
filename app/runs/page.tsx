import { q, ensureSchema } from '@/lib/db';
import { ago } from '@/lib/format';

export const dynamic = 'force-dynamic';

export default async function Runs() {
  await ensureSchema();
  const runs = await q(`SELECT *, EXTRACT(EPOCH FROM (finished_at - started_at)) secs FROM sync_runs ORDER BY id DESC LIMIT 30`);
  return (
    <>
      <header className="page-head">
        <div>
          <h1>Sync log</h1>
          <p className="lede">The last 30 syncs, scheduled and manual. Open a row to see what happened in each account.</p>
        </div>
      </header>
      <div className="panel" style={{ overflowX: 'auto' }}>
        <table className="data">
          <thead>
            <tr>
              <th>When</th><th>Started by</th><th className="num">Accounts synced</th><th className="num">Failed</th>
              <th className="num">New alerts</th><th className="num">Cleared</th><th className="num">Diagnosed</th><th className="num">Took</th><th>Details</th>
            </tr>
          </thead>
          <tbody>
            {runs.map((r) => (
              <tr key={r.id}>
                <td>{ago(r.started_at)}{!r.finished_at ? <div className="small err">Did not finish</div> : null}</td>
                <td style={{ textTransform: 'capitalize' }}>{r.trigger === 'cron' ? 'Schedule' : r.trigger}</td>
                <td className="num">{r.accounts_ok}</td>
                <td className="num" style={{ color: r.accounts_failed ? 'var(--crit)' : undefined }}>{r.accounts_failed}</td>
                <td className="num">{r.alerts_new}</td>
                <td className="num">{r.alerts_auto_resolved}</td>
                <td className="num">{r.diagnosed}</td>
                <td className="num muted">{r.secs ? `${Math.round(Number(r.secs))} s` : '—'}</td>
                <td><details><summary className="small" style={{ cursor: 'pointer' }}>View log</summary><pre className="log">{r.log}</pre></details></td>
              </tr>
            ))}
            {!runs.length ? <tr><td colSpan={9} className="empty"><strong>No syncs yet</strong>Use Sync now on the overview to run the first one.</td></tr> : null}
          </tbody>
        </table>
      </div>
    </>
  );
}

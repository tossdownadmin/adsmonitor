import { q, ensureSchema } from '@/lib/db';
import { syncNow } from './actions';
import SubmitButton from '@/components/SubmitButton';
import SetupError from '@/components/SetupError';
import { deviationColor } from '@/components/charts';
import { ago, fmtMoney, fmtNum, compact } from '@/lib/format';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

const SEVS = ['critical', 'high', 'medium', 'low'] as const;
const SEV_COLOR: Record<string, string> = { critical: 'var(--crit)', high: 'var(--high)', medium: 'var(--med)', low: 'var(--low)' };

export default async function Overview() {
  try {
    await ensureSchema();
  } catch (e) {
    return <SetupError e={e} />;
  }

  const [sev] = await q(`SELECT
      COUNT(*) FILTER (WHERE severity='critical') critical, COUNT(*) FILTER (WHERE severity='high') high,
      COUNT(*) FILTER (WHERE severity='medium') medium, COUNT(*) FILTER (WHERE severity='low') low
    FROM alerts WHERE status='open'`);
  const counts = Object.fromEntries(SEVS.map((s) => [s, Number(sev?.[s] || 0)])) as Record<string, number>;
  const total = SEVS.reduce((t, s) => t + counts[s], 0);

  const [{ maxd } = { maxd: null }] = await q(`SELECT MAX(date)::text maxd FROM ad_daily`);
  const days: string[] = [];
  if (maxd) for (let i = 13; i >= 0; i--) days.push(new Date(new Date(maxd + 'T00:00:00Z').getTime() - i * 86400000).toISOString().slice(0, 10));

  const accounts = await q(`
    WITH al AS (
      SELECT account_id, COUNT(*) n,
        MIN(CASE severity WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END) worst
      FROM alerts WHERE status='open' GROUP BY account_id)
    SELECT a.*, COALESCE(al.n,0) open_alerts, al.worst FROM accounts a LEFT JOIN al ON al.account_id=a.id
    ORDER BY a.enabled DESC, COALESCE(al.worst,9), COALESCE(al.n,0) DESC, a.name`);

  const daily = maxd
    ? await q(`SELECT account_id, date::text d, SUM(spend) spend, SUM(results) results FROM ad_daily
               WHERE date > $1::date - 14 GROUP BY account_id, date`, [maxd])
    : [];
  const byAcct = new Map<string, Map<string, { spend: number; results: number }>>();
  for (const r of daily) {
    if (!byAcct.has(r.account_id)) byAcct.set(r.account_id, new Map());
    byAcct.get(r.account_id)!.set(r.d, { spend: Number(r.spend), results: Number(r.results) });
  }

  const [lastRun] = await q(`SELECT * FROM sync_runs ORDER BY id DESC LIMIT 1`);
  const monitored = accounts.filter((a) => a.enabled).length;

  return (
    <>
      <header className="page-head">
        <div>
          <h1>Overview</h1>
          <p className="lede">
            {monitored} of {accounts.length} ad accounts monitored. Last sync {ago(lastRun?.finished_at || lastRun?.started_at)}
            {lastRun?.accounts_failed ? <span className="err">, {lastRun.accounts_failed} failed to sync</span> : null}.
          </p>
        </div>
        <form action={syncNow}>
          <SubmitButton className="primary" pending="Syncing all accounts">Sync now</SubmitButton>
        </form>
      </header>

      <div className="sevbar-wrap">
        <div className="sevbar-total">
          {total}
          <span>{total === 1 ? 'open alert' : 'open alerts'} across all accounts</span>
        </div>
        <div>
          <div className="sevbar" role="img" aria-label={SEVS.map((s) => `${counts[s]} ${s}`).join(', ')}>
            {total ? SEVS.map((s) => (counts[s] ? <i key={s} style={{ width: `${(counts[s] / total) * 100}%`, background: SEV_COLOR[s] }} /> : null)) : null}
          </div>
          <div className="sevlegend">
            {SEVS.map((s) => (
              <a key={s} href={`/alerts?severity=${s}`}>
                <b style={{ color: counts[s] ? SEV_COLOR[s] : 'var(--muted)' }}>{counts[s]}</b>
                <span style={{ color: 'var(--ink-2)', textTransform: 'capitalize' }}>{s}</span>
              </a>
            ))}
          </div>
        </div>
      </div>

      <section className="section">
        <div className="section-head">
          <div>
            <h2>Account health, last 14 days</h2>
            <p className="hint" style={{ margin: '2px 0 0' }}>Each square is one day's cost per result compared with that account's own 14-day average. Hatched means no spend.</p>
          </div>
          <div className="legend-scale">Cheaper <span className="ramp" /> Dearer</div>
        </div>

        {accounts.length === 0 ? (
          <div className="panel empty">
            <strong>No accounts yet</strong>
            Sync now to pull every ad account the Meta token can read.
          </div>
        ) : (
          <div className="grid-panel">
            <table className="health">
              <thead>
                <tr>
                  <th className="left">Account</th>
                  {days.map((d, i) => (
                    <th key={d} title={d}>{i % 2 === 1 ? Number(d.slice(8)) : ''}</th>
                  ))}
                  <th className="right">Spend 7d</th>
                  <th className="right">CPA 7d</th>
                  <th className="right">Alerts</th>
                </tr>
              </thead>
              <tbody>
                {accounts.map((a) => {
                  const m = byAcct.get(a.id) || new Map();
                  const tot = [...m.values()].reduce((t, v) => ({ spend: t.spend + v.spend, results: t.results + v.results }), { spend: 0, results: 0 });
                  const base = tot.results > 0 ? tot.spend / tot.results : null;
                  const sum = (from: number, to: number) => days.slice(from, to).reduce((t, d) => {
                    const v = m.get(d);
                    return v ? { spend: t.spend + v.spend, results: t.results + v.results } : t;
                  }, { spend: 0, results: 0 });
                  const w1 = sum(7, 14), w0 = sum(0, 7);
                  const cpa = w1.results > 0 ? w1.spend / w1.results : null;
                  const cpaPrev = w0.results > 0 ? w0.spend / w0.results : null;
                  const chg = cpa !== null && cpaPrev ? cpa / cpaPrev - 1 : null;
                  const worst = a.worst !== null && a.worst !== undefined ? SEVS[Number(a.worst)] : null;
                  const result = a.primary_action || a.primary_action_auto;
                  return (
                    <tr key={a.id} style={{ opacity: a.enabled ? 1 : 0.45 }}>
                      <td className="acct">
                        <a href={`/accounts/${a.id}`}>{a.name}</a>
                        <div className="sub">
                          {a.account_status && a.account_status !== 1 ? <span className="err">Account not active. </span> : null}
                          {a.last_sync_error ? <span className="err" title={a.last_sync_error}>Sync failed. </span> : null}
                          {!a.enabled ? 'Not monitored. ' : null}
                          {result ? `Result: ${result.replace(/^offsite_conversion\.fb_pixel_|^onsite_conversion\./, '').replace(/_/g, ' ')}` : 'No conversion detected'}
                        </div>
                      </td>
                      {days.map((d) => {
                        const v = m.get(d);
                        if (!v || v.spend <= 0) return <td key={d} className="cell"><span className="none" title={`${d}: no spend`} /></td>;
                        const dayCpa = v.results > 0 ? v.spend / v.results : null;
                        const dev = dayCpa !== null && base ? dayCpa / base - 1 : null;
                        const noRes = v.results === 0 && base !== null;
                        const tip = `${d}: ${fmtMoney(v.spend, a.currency)} spent, ${fmtNum(v.results)} results${dayCpa ? `, CPA ${fmtMoney(dayCpa, a.currency)}` : ''}`;
                        return <td key={d} className="cell"><span style={{ background: deviationColor(dev, noRes) }} title={tip} /></td>;
                      })}
                      <td className="fig">{compact(w1.spend, a.currency)}</td>
                      <td className={`fig ${chg !== null && chg > 0.15 ? 'up' : chg !== null && chg < -0.1 ? 'down' : ''}`}>
                        {cpa !== null ? compact(cpa, a.currency) : '—'}
                        <small>{chg === null ? 'no prior week' : Math.abs(chg) < 0.005 ? 'flat vs prior week' : `${chg > 0 ? '+' : ''}${(chg * 100).toFixed(0)}% vs prior week`}</small>
                      </td>
                      <td className="fig">
                        {Number(a.open_alerts) ? (
                          <a href={`/alerts?account=${a.id}`} className={`sev ${worst}`}>{a.open_alerts} open</a>
                        ) : (
                          <span className="tag good">Clear</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}

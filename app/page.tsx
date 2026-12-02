import { q, ensureSchema } from '@/lib/db';
import { syncNow } from './actions';
import SubmitButton from '@/components/SubmitButton';
import SetupError from '@/components/SetupError';
import { deviationColor } from '@/components/charts';
import { accountHealth } from '@/lib/health';
import { ago, fmtMoney, fmtNum, compact } from '@/lib/format';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

const SEVS = ['critical', 'high', 'medium', 'low'] as const;
const SEV_COLOR: Record<string, string> = { critical: 'var(--crit)', high: 'var(--high)', medium: 'var(--med)', low: 'var(--low)' };

export default async function Overview({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const view = sp.view === 'all' ? 'all' : 'active';
  try {
    await ensureSchema();
  } catch (e) {
    return <SetupError e={e} />;
  }

  const [{ maxd } = { maxd: null }] = await q(`SELECT MAX(date)::text maxd FROM ad_daily`);
  const days: string[] = [];
  if (maxd) for (let i = 13; i >= 0; i--) days.push(new Date(new Date(maxd + 'T00:00:00Z').getTime() - i * 86400000).toISOString().slice(0, 10));

  const [accounts, alertCounts, daily, [lastRun]] = await Promise.all([
    q(`SELECT * FROM accounts`),
    q(`SELECT account_id, severity, COUNT(*) n FROM alerts WHERE status='open' GROUP BY 1, 2`),
    maxd
      ? q(`SELECT account_id, date::text d, SUM(spend) spend, SUM(results) results FROM ad_daily
           WHERE date > $1::date - 14 GROUP BY account_id, date`, [maxd])
      : Promise.resolve([] as any[]),
    q(`SELECT * FROM sync_runs ORDER BY id DESC LIMIT 1`),
  ]);

  const byAcct = new Map<string, Map<string, { spend: number; results: number }>>();
  for (const r of daily) {
    if (!byAcct.has(r.account_id)) byAcct.set(r.account_id, new Map());
    byAcct.get(r.account_id)!.set(r.d, { spend: Number(r.spend), results: Number(r.results) });
  }
  const open = new Map<string, Record<string, number>>();
  for (const r of alertCounts) {
    const o = open.get(r.account_id) || { critical: 0, high: 0, medium: 0, low: 0 };
    o[r.severity] = Number(r.n);
    open.set(r.account_id, o);
  }

  const rows = accounts.map((a) => {
    const m = byAcct.get(a.id) || new Map();
    const sum = (from: number, to: number) =>
      days.slice(from, to).reduce((t, d) => {
        const v = m.get(d);
        return v ? { spend: t.spend + v.spend, results: t.results + v.results } : t;
      }, { spend: 0, results: 0 });
    const all = sum(0, 14), w1 = sum(7, 14), w0 = sum(0, 7), r3 = sum(11, 14), before = sum(0, 11);
    const cpa = w1.results > 0 ? w1.spend / w1.results : null;
    const cpaPrev = w0.results > 0 ? w0.spend / w0.results : null;
    const chg = cpa !== null && cpaPrev ? cpa / cpaPrev - 1 : null;
    const o = open.get(a.id) || { critical: 0, high: 0, medium: 0, low: 0 };
    const nOpen = o.critical + o.high + o.medium + o.low;
    const health = accountHealth({
      account_status: a.account_status, last_sync_error: a.last_sync_error, open: o as any,
      cpaChange: chg, spend3d: r3.spend, results3d: r3.results, resultsPrior: before.results,
    });
    const active = a.enabled && (!a.account_status || a.account_status === 1) && w1.spend > 0;
    return { a, m, base: all.results > 0 ? all.spend / all.results : null, w1, cpa, chg, o, nOpen, health, active };
  });

  const activeCount = rows.filter((r) => r.active).length;
  const shown = rows
    .filter((r) => view === 'all' || r.active)
    .sort((x, y) => Number(y.active) - Number(x.active) || x.health.score - y.health.score || y.w1.spend - x.w1.spend);

  const counts = Object.fromEntries(SEVS.map((s) => [s, shown.reduce((t, r) => t + (r.o[s] || 0), 0)])) as Record<string, number>;
  const total = SEVS.reduce((t, s) => t + counts[s], 0);
  const atRisk = shown.filter((r) => r.health.band === 'risk').length;

  return (
    <>
      <header className="page-head">
        <div>
          <h1>Overview</h1>
          <p className="lede">
            {activeCount} of {accounts.length} ad accounts are active and spending. Last sync {ago(lastRun?.finished_at || lastRun?.started_at)}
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
          <span>
            open {total === 1 ? 'alert' : 'alerts'}{view === 'active' ? ' on active accounts' : ' across all accounts'}
            {atRisk ? `, ${atRisk} ${atRisk === 1 ? 'account' : 'accounts'} at risk` : ''}
          </span>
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
            <p className="hint" style={{ margin: '2px 0 0' }}>
              Each square is one day's cost per result against that account's own 14-day average. Hatched means no spend. Weakest accounts first.
            </p>
          </div>
          <div style={{ display: 'flex', gap: 16, alignItems: 'center', flexWrap: 'wrap' }}>
            <nav className="segmented" aria-label="Which accounts to show">
              <a href="/" aria-current={view === 'active' ? 'page' : undefined}>Active and spending <em>{activeCount}</em></a>
              <a href="/?view=all" aria-current={view === 'all' ? 'page' : undefined}>All accounts <em>{accounts.length}</em></a>
            </nav>
            <div className="legend-scale">Cheaper <span className="ramp" /> Dearer</div>
          </div>
        </div>

        {shown.length === 0 ? (
          <div className="panel empty">
            <strong>{accounts.length ? 'No account spent in the last 7 days' : 'No accounts yet'}</strong>
            {accounts.length ? <a href="/?view=all">Show all accounts</a> : 'Sync now to pull every ad account the Meta token can read.'}
          </div>
        ) : (
          <div className="grid-panel">
            <table className="health">
              <thead>
                <tr>
                  <th className="left">Account</th>
                  <th className="left">Health</th>
                  {days.map((d, i) => <th key={d} title={d}>{i % 2 === 1 ? Number(d.slice(8)) : ''}</th>)}
                  <th className="right">Spend 7d</th>
                  <th className="right">CPA 7d</th>
                  <th className="right">Alerts</th>
                </tr>
              </thead>
              <tbody>
                {shown.map(({ a, m, base, w1, cpa, chg, o, nOpen, health, active }) => {
                  const worst = SEVS.find((s) => o[s] > 0);
                  const result = a.primary_action || a.primary_action_auto;
                  return (
                    <tr key={a.id} style={{ opacity: active ? 1 : 0.5 }}>
                      <td className="acct">
                        <a href={`/accounts/${a.id}`}>{a.name}</a>
                        <div className="sub">
                          {a.account_status && a.account_status !== 1 ? <span className="err">Account not active. </span> : null}
                          {a.last_sync_error ? <span className="err" title={a.last_sync_error}>Sync failed. </span> : null}
                          {!a.enabled ? 'Not monitored. ' : null}
                          {result ? `Result: ${result.replace(/^offsite_conversion\.fb_pixel_|^onsite_conversion\./, '').replace(/_/g, ' ')}` : 'No conversion detected'}
                        </div>
                      </td>
                      <td className="healthcell" title={health.reasons.length ? health.reasons.join('\n') : 'No issues found'}>
                        <div className={`hscore ${health.band}`}>
                          <b>{health.score}</b>
                          <span>{health.label}</span>
                        </div>
                        <div className="hbar"><i className={health.band} style={{ width: `${health.score}%` }} /></div>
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
                        {nOpen ? <a href={`/alerts?account=${a.id}`} className={`sev ${worst}`}>{nOpen} open</a> : <span className="tag good">Clear</span>}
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

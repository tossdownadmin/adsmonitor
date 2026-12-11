import { setupLine } from '@/lib/setup';
import { q, ensureSchema } from '@/lib/db';
import { syncNow } from './actions';
import SubmitButton from '@/components/SubmitButton';
import SetupError from '@/components/SetupError';
import { deviationColor } from '@/components/charts';
import { accountRows } from '@/lib/accounts';
import { GOAL_TITLE, CONVERSION_GOALS } from '@/lib/goals';
import { parseRange, rangeQuery } from '@/lib/range';
import DateRange from '@/components/DateRange';
import { resultLabel } from '@/lib/meta';
import { ago, fmtMoney, fmtNum, compact, fmtUnitCost } from '@/lib/format';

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
  const range = parseRange(sp, maxd, 7);
  const [rows, [lastRun]] = await Promise.all([accountRows(range), q(`SELECT * FROM sync_runs ORDER BY id DESC LIMIT 1`)]);
  const keep = { view: sp.view === 'all' ? 'all' : undefined };
  const rq = rangeQuery(range.custom ? { from: range.from, to: range.to } : range.days !== 7 ? { days: range.days } : {});
  const days = rows[0]?.days || [];
  const accounts = rows.map((r) => r.a);

  const activeCount = rows.filter((r) => r.active).length;
  const shown = rows
    .filter((r) => view === 'all' || r.active)
    .sort((x, y) => Number(y.active) - Number(x.active) || x.health.score - y.health.score || y.w1.spend - x.w1.spend);

  const counts = Object.fromEntries(SEVS.map((s) => [s, shown.reduce((t, r) => t + (r.open[s] || 0), 0)])) as Record<string, number>;
  const total = SEVS.reduce((t, s) => t + counts[s], 0);
  const atRisk = shown.filter((r) => r.health.band === 'risk').length;

  return (
    <>
      <header className="page-head">
        <div>
          <h1>Overview</h1>
          <p className="lede">
            {activeCount} of {accounts.length} ad accounts spent in the last 7 days. Last sync {ago(lastRun?.finished_at || lastRun?.started_at)}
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
            <h2>Accounts, {range.label}</h2>
            <p className="hint" style={{ margin: '2px 0 0' }}>
              Spend and goal are for the chosen period vs the previous period of the same length; squares show each day's cost against the account's average, judged on its goal.
              {' '}Health is always this week vs last week; the main reason shows under each score.
            </p>
            <div style={{ marginTop: 10 }}><DateRange base="/" range={range} keep={keep} /></div>
          </div>
          <div style={{ display: 'flex', gap: 16, alignItems: 'center', flexWrap: 'wrap' }}>
            <nav className="segmented" aria-label="Which accounts to show">
              <a href={`/${rq}`} aria-current={view === 'active' ? 'page' : undefined}>Active <em>{activeCount}</em></a>
              <a href={`/${rq ? rq + '&' : '?'}view=all`} aria-current={view === 'all' ? 'page' : undefined}>All accounts <em>{accounts.length}</em></a>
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
                  <th className="right">Spend</th>
                  <th className="right">Goal</th>
                  <th className="right">Alerts</th>
                </tr>
              </thead>
              <tbody>
                {shown.map(({ a, daily: m, base, w1, w0, cpa, chg, open: o, nOpen, health, active, metric }) => {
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
                          {metric.setup || result || metric.units !== 'results' ? `${metric.setup ? setupLine(null, metric.setup) : GOAL_TITLE[metric.goal]} · judged on ${metric.per1k ? `cost per ${metric.unit}` : metric.units}` : 'No result type detected'}
                        </div>
                      </td>
                      <td className="healthcell" title={health.reasons.length ? health.reasons.join('\n') : 'No issues found'}>
                        <div className={`hscore ${health.band}`}>
                          <b>{health.score}</b>
                          <span>{health.label}</span>
                        </div>
                        <div className="hbar"><i className={health.band} style={{ width: `${health.score}%` }} /></div>
                        {health.reasons[0] ? <div className="hwhy">{health.reasons[0].replace(/^−\d+ /, '')}{health.reasons.length > 1 ? ` +${health.reasons.length - 1}` : ''}</div> : null}
                      </td>
                      {days.map((d) => {
                        const v = m.get(d);
                        if (!v || v.spend <= 0) return <td key={d} className="cell"><span className="none" title={`${d}: no spend`} /></td>;
                        const dayCpa = v.results > 0 ? v.mspend / v.results : null;
                        const dev = dayCpa !== null && base ? dayCpa / base - 1 : null;
                        const noRes = v.results === 0 && v.mspend > 0 && base !== null;
                        const tip = `${d}: ${fmtMoney(v.spend, a.currency)} spent, ${metric.per1k ? `${fmtNum(v.results * 1000)} ${metric.units}` : `${fmtNum(v.results)} ${metric.units}`}${dayCpa ? `, ${fmtUnitCost(dayCpa, a.currency)} per ${metric.unit}` : ''}`;
                        return <td key={d} className="cell"><span style={{ background: deviationColor(dev, noRes) }} title={tip} /></td>;
                      })}
                      <td className="fig">{compact(w1.spend, a.currency)}</td>
                      <td className={`fig ${chg !== null && chg > 0.15 ? 'up' : chg !== null && chg < -0.1 ? 'down' : ''}`}>
                        {CONVERSION_GOALS.has(metric.goal) || metric.goal === 'traffic' || metric.goal === 'other'
                          ? (cpa !== null ? <>{fmtUnitCost(cpa, a.currency)}<span className="unit"> per {metric.unit}</span></> : '—')
                          : <>{fmtNum(metric.per1k ? w1.results * 1000 : w1.results)} <span className="unit">{metric.units}</span></>}
                        <small>
                          {!CONVERSION_GOALS.has(metric.goal) && metric.goal !== 'traffic' && metric.goal !== 'other' && cpa !== null
                            ? `${fmtUnitCost(cpa, a.currency)} per ${metric.unit}, ` : ''}
                          {chg !== null
                          ? Math.abs(chg) < 0.005 ? 'cost flat vs previous period' : `cost ${chg > 0 ? '+' : ''}${(chg * 100).toFixed(0)}% vs previous period`
                          : !w1.results && !w0.results ? (w1.mspend + w0.mspend > 0 ? `0 ${metric.units} in either period` : 'no spend on main goal')
                          : !w1.results ? `0 ${metric.units} in this period`
                          : !w0.mspend ? 'no spend in the previous period' : `0 ${metric.units} in the previous period`}</small>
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

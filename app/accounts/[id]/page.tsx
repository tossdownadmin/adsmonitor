import { q, ensureSchema } from '@/lib/db';
import { saveAccountSettings, syncNow, creativeAngles } from '@/app/actions';
import { budgetRecommendations } from '@/lib/budget';
import { rankCreatives } from '@/lib/creatives';
import SubmitButton from '@/components/SubmitButton';
import { Sparkline, SpendCpaChart } from '@/components/charts';
import { ago, compact, fmtMoney, fmtNum, RULE_LABEL, fmtUnitCost } from '@/lib/format';
import { RESULT_PRIORITY, ACCOUNT_STATUS, resultLabel } from '@/lib/meta';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

export default async function Account({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const { id } = await params;
  const sp = await searchParams;
  const range = [14, 30, 90].includes(Number(sp.range)) ? Number(sp.range) : 30;
  await ensureSchema();
  const [a] = await q(`SELECT * FROM accounts WHERE id=$1`, [id]);
  if (!a) return <div className="panel empty"><strong>Account not found</strong><a href="/">Back to overview</a></div>;
  const cur = a.currency;

  const [{ maxd } = { maxd: null }] = await q(`SELECT MAX(date)::text maxd FROM ad_daily WHERE account_id=$1`, [id]);
  const series = maxd
    ? await q(`SELECT date::text date, SUM(spend) spend, SUM(results) results, SUM(revenue) revenue, SUM(impressions) impr, SUM(link_clicks) lc
               FROM ad_daily WHERE account_id=$1 AND date > $2::date - $3::int GROUP BY date ORDER BY date`, [id, maxd, Math.max(range, 14)])
    : [];
  const days = series.map((r) => ({ date: r.date, spend: Number(r.spend), results: Number(r.results), revenue: Number(r.revenue), impr: Number(r.impr), lc: Number(r.lc) }));
  const half = (from: number, to: number) => days.slice(from, to).reduce((t, d) => ({ spend: t.spend + d.spend, results: t.results + d.results, revenue: t.revenue + d.revenue, impr: t.impr + d.impr, lc: t.lc + d.lc }), { spend: 0, results: 0, revenue: 0, impr: 0, lc: 0 });
  const now = half(Math.max(0, days.length - 7), days.length);
  const prev = half(Math.max(0, days.length - 14), Math.max(0, days.length - 7));
  const last14 = days.slice(-14);
  const ratio = (x: number, y: number) => (y > 0 ? x / y : null);
  const delta = (x: number | null, y: number | null) => (x !== null && y ? x / y - 1 : null);

  const kpis = [
    { label: 'Spend, last 7 days', value: compact(now.spend, cur), d: delta(now.spend, prev.spend), worseWhenUp: false, neutral: true, spark: last14.map((d) => d.spend) },
    // Results differ by campaign objective, so the account header only shows measures every campaign shares.
    { label: 'Link clicks, last 7 days', value: fmtNum(now.lc), d: delta(now.lc, prev.lc), worseWhenUp: false, spark: last14.map((d) => d.lc) },
    { label: 'Cost per link click', value: compact(ratio(now.spend, now.lc), cur), d: delta(ratio(now.spend, now.lc), ratio(prev.spend, prev.lc)), worseWhenUp: true, spark: last14.map((d) => (d.lc ? d.spend / d.lc : null)) },
    { label: 'Click-through rate', value: now.impr ? `${((now.lc / now.impr) * 100).toFixed(2)}%` : '—', d: delta(ratio(now.lc, now.impr), ratio(prev.lc, prev.impr)), worseWhenUp: false, spark: last14.map((d) => (d.impr ? d.lc / d.impr : null)) },
  ];

  const campaigns = await q(
    `WITH m AS (SELECT MAX(date) d FROM ad_daily WHERE account_id=$1)
     SELECT x.campaign_id, MAX(x.campaign_name) name, MODE() WITHIN GROUP (ORDER BY x.result_type) result_type,
       SUM(spend) FILTER (WHERE date > m.d - 3) r_spend, SUM(results) FILTER (WHERE date > m.d - 3) r_results,
       SUM(revenue) FILTER (WHERE date > m.d - 3) r_revenue,
       SUM(spend) FILTER (WHERE date <= m.d - 3) b_spend, SUM(results) FILTER (WHERE date <= m.d - 3) b_results,
       MAX(c.daily_budget) daily_budget, MAX(c.lifetime_budget) lifetime_budget, MAX(c.adset_daily_budget) adset_budget,
       MAX(c.live_adsets) live_adsets, MAX(c.effective_status) status
     FROM ad_daily x CROSS JOIN m LEFT JOIN campaigns c ON c.account_id=x.account_id AND c.id=x.campaign_id
     WHERE x.account_id=$1 AND date > m.d - 10
     GROUP BY x.campaign_id ORDER BY SUM(spend) FILTER (WHERE date > m.d - 3) DESC NULLS LAST`,
    [id],
  );
  const alerts = await q(
    `SELECT * FROM alerts WHERE account_id=$1 AND status IN ('open','snoozed')
     ORDER BY CASE severity WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END, last_seen_at DESC`,
    [id],
  );
  const [budget, creatives, [ideasRow]] = await Promise.all([
    budgetRecommendations(id),
    rankCreatives(id),
    q(`SELECT * FROM creative_ideas WHERE account_id=$1`, [id]),
  ]);
  const ideas = ideasRow?.ideas;
  const shownCreatives = creatives.rows.filter((r) => r.verdict !== 'learning').slice(0, 12);
  const crCount = (v: string) => creatives.rows.filter((r) => r.verdict === v).length;
  const cpa = (s: any, r: any) => (Number(r) > 0 ? Number(s) / Number(r) : null);
  const statusOk = !a.account_status || a.account_status === 1;

  return (
    <>
      <header className="page-head">
        <div>
          <a href="/" className="small">Overview</a>
          <h1 style={{ marginTop: 4 }}>{a.name}</h1>
          <p className="lede">
            {statusOk ? 'Active' : <span className="err">{ACCOUNT_STATUS[a.account_status] || `Status ${a.account_status}`}</span>}, {cur}, {a.timezone}. Synced {ago(a.last_synced_at)}.
            {a.last_sync_error ? <span className="err"> Last sync failed: {a.last_sync_error}</span> : null}
          </p>
        </div>
        <form action={syncNow}>
          <input type="hidden" name="accountId" value={a.id} />
          <SubmitButton className="primary" pending="Syncing this account">Sync this account</SubmitButton>
        </form>
      </header>

      <div className="kpis">
        {kpis.map((k) => {
          const bad = k.d !== null && !k.neutral && (k.worseWhenUp ? k.d > 0.1 : k.d < -0.1);
          const good = k.d !== null && !k.neutral && (k.worseWhenUp ? k.d < -0.05 : k.d > 0.05);
          return (
            <div className="kpi" key={k.label}>
              <div className="label">{k.label}</div>
              <div className="value">{k.value}</div>
              <div className={`delta ${bad ? 'bad' : good ? 'ok' : 'muted'}`}>
                {k.d === null ? 'No prior week to compare' : `${k.d > 0 ? '+' : ''}${(k.d * 100).toFixed(0)}% vs prior 7 days`}
              </div>
              <Sparkline values={k.spark} color={bad ? 'var(--high)' : 'var(--accent)'} />
            </div>
          );
        })}
      </div>

      <section className="section chart-panel">
        <div className="section-head">
          <div style={{ display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap' }}>
            <h2>Daily spend and cost per link click</h2>
            <nav className="segmented" aria-label="Chart range">
              {[14, 30, 90].map((r) => (
                <a key={r} href={`/accounts/${a.id}?range=${r}`} aria-current={range === r ? 'page' : undefined}>{r} days</a>
              ))}
            </nav>
          </div>
          <div className="chart-legend">
            <span><i style={{ background: 'var(--chart-bar)' }} />Spend ({cur})</span>
            <span><i style={{ background: 'var(--chart-bar-bad)' }} />Spend with no clicks</span>
            <span><i style={{ background: 'var(--accent)' }} />Cost per link click</span>
          </div>
        </div>
        <SpendCpaChart days={days.slice(-range).map((d) => ({ date: d.date, spend: d.spend, results: d.lc }))} currency={cur} />
      </section>

      <section className="section">
        <div className="section-head">
          <h2>Open alerts</h2>
          {alerts.length ? <a href={`/alerts?account=${a.id}`} className="small">Open in triage</a> : null}
        </div>
        <div className="panel mini-alerts">
          {alerts.length ? alerts.map((al) => (
            <a key={al.id} href={`/alerts?account=${a.id}&id=${al.id}`}>
              <span className={`sev ${al.severity}`} style={{ width: 150, flex: 'none' }}>{RULE_LABEL[al.rule] || al.rule}</span>
              <span style={{ fontWeight: 500 }}>{al.title}</span>
              <span className="small muted" style={{ marginLeft: 'auto', whiteSpace: 'nowrap' }}>{al.diagnosis ? 'Diagnosed' : ''}</span>
            </a>
          )) : <div className="empty"><strong>Nothing open</strong>This account is within its normal range.</div>}
        </div>
      </section>

      <section className="section">
        <div className="section-head">
          <div>
            <h2>Budget moves</h2>
            <p className="hint" style={{ margin: '2px 0 0' }}>
              Last 7 days. Each campaign is judged on its own result and only compared with campaigns optimising for the same thing (or with its own previous week). Never more than 20% at once, so learning isn't reset.
            </p>
          </div>
          {budget.moved || budget.added ? (
            <span className="hint">
              {budget.moved ? `Shifts ${fmtMoney(budget.moved, cur)}/day from expensive to efficient campaigns` : ''}
              {budget.added > 0 ? `${budget.moved ? '; ' : ''}adds ${fmtMoney(budget.added, cur)}/day net` : budget.added < 0 ? `${budget.moved ? '; ' : ''}saves ${fmtMoney(-budget.added, cur)}/day net` : ''}
            </span>
          ) : null}
        </div>
        <div className="panel" style={{ overflowX: 'auto' }}>
          <table className="data">
            <thead>
              <tr><th>Campaign</th><th className="num">Daily budget</th><th className="num">Suggested</th><th className="num">Spend, 7 days</th><th className="num">Results, 7 days</th><th className="num">Cost per result</th><th>Why</th></tr>
            </thead>
            <tbody>
              {budget.recs.map((r) => (
                <tr key={r.campaign_id}>
                  <td><span style={{ fontWeight: 500 }}>{r.name}</span><div className="small muted">{r.budget_type === 'campaign' ? 'Campaign budget' : 'Ad set budgets'}</div></td>
                  <td className="num">{fmtMoney(r.budget, cur)}</td>
                  <td className="num"><span className={`move ${r.action}`}>{r.action === 'hold' ? 'Keep' : `${r.action === 'increase' ? '+20%' : '−20%'} → ${fmtMoney(r.newBudget, cur)}`}</span></td>
                  <td className="num">{fmtMoney(r.spend7, cur)}</td>
                  <td className="num">{fmtNum(r.results7)}<div className="small muted" style={{ fontFamily: 'var(--sans)' }}>{r.result_label}</div></td>
                  <td className="num">{r.cpa === null ? '—' : fmtUnitCost(r.cpa, cur, r.result_type)}{r.vsAvg !== null ? <div className="small muted">{`${r.vsAvg > 1 ? '+' : ''}${Math.round((r.vsAvg - 1) * 100)}%`} vs {r.compared_with === 'its own previous week' ? 'last week' : 'similar'}</div> : null}</td>
                  <td className="small" style={{ color: 'var(--ink-2)', maxWidth: 340 }}>{r.reason}</td>
                </tr>
              ))}
              {!budget.recs.length ? <tr><td colSpan={7} className="empty">No live campaigns with a daily budget.</td></tr> : null}
            </tbody>
          </table>
        </div>
      </section>

      <section className="section">
        <div className="section-head">
          <div>
            <h2>
              Creatives{' '}
              <span className="hint" style={{ fontWeight: 400 }}>
                {crCount('pause')} to pause, {crCount('refresh')} to refresh, {crCount('scale')} to scale
              </span>
            </h2>
            <p className="hint" style={{ margin: '2px 0 0' }}>
              Last 7 days. Each ad is judged on its campaign's own result and compared only with ads chasing the same result. Pause: cost per result 60%+ above them, or none after spending 2× their cost. Refresh: click-through rate falling or the audience seeing it too often. Scale: 20%+ cheaper over 3+ results.
            </p>
          </div>
          <form action={creativeAngles}>
            <input type="hidden" name="accountId" value={a.id} />
            <SubmitButton className="primary" pending="Claude is studying the ads">{ideas ? 'New creative ideas' : 'Suggest next creative angles'}</SubmitButton>
          </form>
        </div>
        {shownCreatives.length ? (
          <div className="creatives">
            {shownCreatives.map((c) => (
              <div className="creative" key={c.ad_id}>
                {c.thumbnail_url ? <img src={c.thumbnail_url} alt="" loading="lazy" /> : <div className="ph" />}
                <div style={{ minWidth: 0 }}>
                  <span className={`verdict ${c.verdict}`}>{({ scale: 'Scale', pause: 'Pause', refresh: 'Refresh', keep: 'Keep', learning: 'Learning' } as any)[c.verdict]}</span>
                  <div className="nm" title={c.name}>{c.name}</div>
                  <div className="meta">{c.campaign}{c.active ? '' : ', not active now'}</div>
                  <div className="nums"><span>{compact(c.spend, cur)}</span><span>{fmtNum(c.results)} {c.result_label}</span><span>{c.cpa ? fmtUnitCost(c.cpa, cur, c.result_type) : '—'}{c.result_type === 'reach' || c.result_type === 'impressions' ? '' : ' each'}</span></div>
                </div>
                <p className="why">{c.why}</p>
              </div>
            ))}
          </div>
        ) : <div className="panel empty"><strong>Nothing to judge yet</strong>No ad has spent enough in the last 7 days.</div>}

        {ideasRow?.error && !ideas ? <p className="small err">Couldn't generate ideas: {ideasRow.error}</p> : null}
        {ideas ? (
          <div className="panel claude ideas">
            <div className="claude-head">
              <span className="who">Next creative angles</span>
              <span className="small muted">Claude, {ago(ideasRow.created_at)}</span>
            </div>
            <p className="summary">{ideas.summary}</p>
            {(ideas.angles || []).map((x: any, i: number) => (
              <div className="idea" key={i}>
                <div><b>{x.angle}</b><span className="fmt">{x.format}</span></div>
                <div>
                  <div className="hook">{x.hook}</div>
                  <p className="copy">{x.copy}</p>
                  <div className="why">{x.why}</div>
                </div>
              </div>
            ))}
            {ideas.stop_doing?.length ? (
              <>
                <h4>Stop doing</h4>
                <ul>{ideas.stop_doing.map((x: string, i: number) => <li key={i}>{x}</li>)}</ul>
              </>
            ) : null}
          </div>
        ) : null}
      </section>

      <section className="section">
        <div className="section-head">
          <h2>Campaigns</h2>
          <span className="hint">Last 3 days against the 7 days before, the same windows the alerts use</span>
        </div>
        <div className="panel" style={{ overflowX: 'auto' }}>
          <table className="data">
            <thead>
              <tr>
                <th>Campaign</th><th className="num">Daily budget</th><th className="num">Spend, 3 days</th><th className="num">Results, 3 days</th>
                <th className="num">CPA, 3 days</th><th className="num">CPA, prior 7</th><th className="num">ROAS, 3 days</th>
              </tr>
            </thead>
            <tbody>
              {campaigns.map((c) => {
                const rc = cpa(c.r_spend, c.r_results), bc = cpa(c.b_spend, c.b_results);
                const worse = rc !== null && bc !== null && rc > bc * 1.35;
                const zero = Number(c.r_spend) > 0 && Number(c.r_results) === 0 && Number(c.b_results) > 0;
                return (
                  <tr key={c.campaign_id}>
                    <td>
                      <span style={{ fontWeight: 500 }}>{c.name}</span>
                      <div className="small muted">{c.status === 'ACTIVE' ? 'Active' : 'Not active now'}</div>
                    </td>
                    <td className="num">
                      {c.daily_budget || c.lifetime_budget ? fmtMoney(c.daily_budget ?? c.lifetime_budget, cur) : c.adset_budget ? fmtMoney(c.adset_budget, cur) : '—'}
                      <div className="small muted" style={{ fontFamily: 'var(--sans)' }}>
                        {c.status !== 'ACTIVE' ? '' : c.daily_budget || c.lifetime_budget
                          ? `CBO${c.lifetime_budget && !c.daily_budget ? ', lifetime' : ''}${c.live_adsets ? ` · ${c.live_adsets} ad set${Number(c.live_adsets) === 1 ? '' : 's'}` : ''}`
                          : `ABO${c.live_adsets ? ` · ${c.live_adsets} ad set${Number(c.live_adsets) === 1 ? '' : 's'}` : ''}`}
                      </div>
                    </td>
                    <td className="num">{fmtMoney(c.r_spend, cur)}</td>
                    <td className="num" style={{ color: zero ? 'var(--crit)' : undefined }}>{fmtNum(c.r_results)}<div className="small muted" style={{ fontFamily: 'var(--sans)' }}>{resultLabel(c.result_type)}</div></td>
                    <td className="num" style={{ color: worse ? 'var(--high)' : undefined }}>{fmtUnitCost(rc, cur, c.result_type)}</td>
                    <td className="num muted">{fmtUnitCost(bc, cur, c.result_type)}</td>
                    <td className="num">{Number(c.r_revenue) > 0 && Number(c.r_spend) > 0 ? (Number(c.r_revenue) / Number(c.r_spend)).toFixed(2) : '—'}</td>
                  </tr>
                );
              })}
              {!campaigns.length ? <tr><td colSpan={7} className="empty">No delivery in the last 10 days.</td></tr> : null}
            </tbody>
          </table>
        </div>
      </section>

      <section className="section">
        <details className="panel">
          <summary>
            <span>
              <h2 style={{ display: 'inline' }}>Monitoring settings</h2>
              <span className="hint" style={{ marginLeft: 10 }}>Targets, what counts as a result, minimum spend</span>
            </span>
            <svg className="chev" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M9 6l6 6-6 6" /></svg>
          </summary>
          <form action={saveAccountSettings}>
            <input type="hidden" name="id" value={a.id} />
            <div className="settings">
              <label>
                Main result for account-level checks
                <select name="primary_action" defaultValue={a.primary_action || ''}>
                  <option value="">Detect automatically (now: {a.primary_action_auto || 'nothing found'})</option>
                  {RESULT_PRIORITY.map((r) => <option key={r} value={r}>{r}</option>)}
                </select>
              </label>
              <label>Target cost per result ({cur})<input name="target_cpa" type="number" step="any" defaultValue={a.target_cpa ?? ''} placeholder="Optional" /></label>
              <label>Target ROAS<input name="target_roas" type="number" step="any" defaultValue={a.target_roas ?? ''} placeholder="Optional" /></label>
              <label>Ignore items that spent less than ({cur}, 3 days)<input name="min_spend" type="number" step="any" defaultValue={a.min_spend ?? ''} placeholder="Set automatically" /></label>
              <label className="check"><input type="checkbox" name="enabled" defaultChecked={a.enabled} /> Monitor this account</label>
            </div>
            <div style={{ padding: '0 18px 18px', display: 'flex', alignItems: 'center', gap: 12 }}>
              <SubmitButton className="primary" pending="Saving">Save settings</SubmitButton>
              <span className="hint">Changes to what counts as a result apply from the next sync.</span>
            </div>
          </form>
        </details>
      </section>
    </>
  );
}

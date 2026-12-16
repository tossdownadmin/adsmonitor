import { q, ensureSchema } from '@/lib/db';
import { saveAccountSettings, syncNow, creativeAngles } from '@/app/actions';
import { budgetRecommendations } from '@/lib/budget';
import { rankCreatives } from '@/lib/creatives';
import SubmitButton from '@/components/SubmitButton';
import CampaignGoals from '@/components/CampaignGoals';
import DateRange from '@/components/DateRange';
import { parseRange, rangeQuery } from '@/lib/range';
import { Sparkline, GoalChart } from '@/components/charts';
import { chartMetrics, explainSeries } from '@/lib/explain';
import { issuesFor } from '@/lib/issues';
import IssueList from '@/components/IssueList';
import { statusLabel } from '@/lib/status';
import { ago, compact, fmtMoney, fmtNum, RULE_LABEL, fmtUnitCost } from '@/lib/format';
import { RESULT_PRIORITY, ACCOUNT_STATUS, resultLabel } from '@/lib/meta';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

export default async function Account({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const { id } = await params;
  const sp = await searchParams;
  await ensureSchema();
  const [a] = await q(`SELECT * FROM accounts WHERE id=$1`, [id]);
  if (!a) return <div className="panel empty"><strong>Account not found</strong><a href="/">Back to overview</a></div>;
  const cur = a.currency;

  const [{ maxd } = { maxd: null }] = await q(`SELECT MAX(date)::text maxd FROM ad_daily WHERE account_id=$1`, [id]);
  const range = parseRange(sp, maxd, 7);
  // Daily series covering the previous period through the end of the selected one.
  const series = maxd
    ? await q(`SELECT date::text date, SUM(spend) spend, SUM(results) results, SUM(revenue) revenue, SUM(impressions) impr, SUM(link_clicks) lc
               FROM ad_daily WHERE account_id=$1 AND date >= LEAST($2::date, $3::date - 13) AND date <= $3::date GROUP BY date ORDER BY date`, [id, range.pfrom, range.to])
    : [];
  const days = series.map((r) => ({ date: r.date, spend: Number(r.spend), results: Number(r.results), revenue: Number(r.revenue), impr: Number(r.impr), lc: Number(r.lc) }));
  const total = (from: string, to: string) => days.filter((d) => d.date >= from && d.date <= to).reduce((t, d) => ({ spend: t.spend + d.spend, results: t.results + d.results, revenue: t.revenue + d.revenue, impr: t.impr + d.impr, lc: t.lc + d.lc }), { spend: 0, results: 0, revenue: 0, impr: 0, lc: 0 });
  const now = total(range.from, range.to);
  const prev = total(range.pfrom, range.pto);
  // Chart and sparklines: the selected period, at least 14 days for context.
  const chartDays = days.filter((d) => d.date <= range.to).slice(-Math.max(14, range.days));
  const last14 = chartDays;
  const ratio = (x: number, y: number) => (y > 0 ? x / y : null);
  const delta = (x: number | null, y: number | null) => (x !== null && y ? x / y - 1 : null);

  // Goal-aware cards and chart: the results this account's campaigns actually optimise for.
  const chartFrom = (() => {
    const t = new Date(range.to + 'T00:00:00Z').getTime() - (Math.max(14, range.days) - 1) * 86400000;
    return new Date(t).toISOString().slice(0, 10);
  })();
  const [metricsNow, metricsPrev] = maxd ? await Promise.all([chartMetrics(id, range.from, range.to), chartMetrics(id, range.pfrom, range.pto)]) : [[], []];
  const prevBy = new Map(metricsPrev.map((m) => [m.key, m]));
  const goalMetrics = metricsNow.filter((m) => !['link_clicks', 'impressions'].includes(m.key));
  const cardMetrics = [...goalMetrics.slice(0, 3)];
  if (cardMetrics.length < 3) cardMetrics.push(...metricsNow.filter((m) => m.key === 'impressions'));
  const selected = metricsNow.find((m) => m.key === sp.metric) || goalMetrics[0] || metricsNow[0];
  const [chart, ...cardSeries] = maxd && selected
    ? await Promise.all([explainSeries(id, selected.key, chartFrom, range.to, cur, selected.label.toLowerCase()), ...cardMetrics.map((m) => explainSeries(id, m.key, chartFrom, range.to, cur))])
    : [null];
  const unitCost = (m: { spend: number; value: number; per1k: boolean } | undefined) => (m && m.value > 0 ? (m.per1k ? (m.spend / m.value) * 1000 : m.spend / m.value) : null);
  const kpis = [
    { label: `Spend, ${range.label}`, value: compact(now.spend, cur), sub: (() => {
        const ctr = now.impr ? now.lc / now.impr : null, pctr = prev.impr ? prev.lc / prev.impr : null;
        const d = ctr !== null && pctr ? ctr / pctr - 1 : null;
        const parts = [ctr !== null ? `CTR ${(ctr * 100).toFixed(2)}%${d !== null && Math.abs(d) >= 0.05 ? ` (${d > 0 ? '+' : ''}${Math.round(d * 100)}%)` : ''}` : null,
          now.impr ? `CPM ${cur} ${((now.spend / now.impr) * 1000).toFixed(2)}` : null];
        return parts.filter(Boolean).join(' · ') || null;
      })() as string | null, d: delta(now.spend, prev.spend), worseWhenUp: false, neutral: true, spark: last14.map((d) => d.spend) },
    ...cardMetrics.map((m, i) => {
      const pm = prevBy.get(m.key);
      const c = unitCost(m);
      return {
        label: m.label,
        value: m.per1k && m.key !== 'reach' ? compact(m.value) : fmtNum(m.value),
        sub: c !== null ? `${fmtUnitCost(m.per1k ? c / 1000 : c, cur, m.per1k ? 'reach' : null)} ${m.per1k ? '' : `per ${m.unit}`}`.trim() : null,
        d: delta(m.value, pm?.value ?? null), worseWhenUp: false, neutral: false,
        spark: (cardSeries[i]?.series || []).map((x) => x.value),
      };
    }),
  ];

  const alerts = await q(
    `SELECT * FROM alerts WHERE account_id=$1 AND status IN ('open','snoozed')
     ORDER BY CASE severity WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END, last_seen_at DESC`,
    [id],
  );
  // Everything wrong, per campaign / ad set / ad (Meta flags, open alerts, checks), worst first.
  const issues = await issuesFor(id, cur);
  const acctAlerts = alerts.filter((al: any) => !['campaign', 'adset', 'ad'].includes(al.entity_type) && al.status === 'open');
  const issueIds = [...issues.keys()];
  const names = issueIds.length ? await q(
    `SELECT DISTINCT ON (k) k, lvl, name, campaign, adset FROM (
       SELECT campaign_id k, 'campaign' lvl, campaign_name name, NULL campaign, NULL adset, date FROM ad_daily WHERE account_id=$1 AND date > current_date - 20
       UNION ALL SELECT adset_id, 'adset', adset_name, campaign_name, NULL, date FROM ad_daily WHERE account_id=$1 AND date > current_date - 20
       UNION ALL SELECT ad_id, 'ad', ad_name, campaign_name, adset_name, date FROM ad_daily WHERE account_id=$1 AND date > current_date - 20) t
     WHERE k = ANY($2::text[]) ORDER BY k, date DESC`, [id, issueIds]) : [];
  const stRows = issueIds.length ? await q(`SELECT id, effective_status FROM entity_status WHERE account_id=$1 AND id = ANY($2::text[])`, [id, issueIds]) : [];
  const stOf = new Map(stRows.map((r) => [String(r.id), r.effective_status]));
  const SEVN: Record<string, number> = { critical: 0, high: 1, medium: 2, low: 3 };
  const issueRows = names.map((r) => ({ id: String(r.k), level: r.lvl as string, name: r.name as string, status: stOf.get(String(r.k)) ?? null,
    path: r.lvl === 'campaign' ? '' : [r.campaign, r.adset].filter(Boolean).join(' › '), issues: issues.get(String(r.k)) || [] }))
    .filter((r) => r.issues.length)
    .sort((x, y) => SEVN[x.issues[0].sev] - SEVN[y.issues[0].sev] || y.issues.length - x.issues.length);
  const [budget, creatives, [ideasRow]] = await Promise.all([
    budgetRecommendations(id),
    rankCreatives(id),
    q(`SELECT * FROM creative_ideas WHERE account_id=$1`, [id]),
  ]);
  const ideas = ideasRow?.ideas;
  // Every live ad, grouped by campaign (campaign with the most spend first).
  const liveCreatives = creatives.rows.filter((r) => r.active);
  const byCampaign = [...new Set(liveCreatives.map((r) => r.campaign))]
    .map((name) => {
      const ads = liveCreatives.filter((r) => r.campaign === name);
      const sets = [...new Set(ads.map((r) => r.adset_id || ''))].map((id) => {
        const list = ads.filter((r) => (r.adset_id || '') === id);
        return { id, name: list[0].adset || 'Not delivered yet', setup: list.find((r) => r.setup_line)?.setup_line, ads: list };
      }).sort((x, y) => y.ads.reduce((t, r) => t + r.spend, 0) - x.ads.reduce((t, r) => t + r.spend, 0));
      return { name, ads, sets };
    })
    .sort((x, y) => y.ads.reduce((t, r) => t + r.spend, 0) - x.ads.reduce((t, r) => t + r.spend, 0));
  const crCount = (v: string) => creatives.rows.filter((r) => r.verdict === v).length;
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

      <div style={{ margin: '0 0 14px' }}><DateRange base={`/accounts/${a.id}`} range={range} keep={{ metric: sp.metric }} /></div>

      <div className="kpis">
        {kpis.map((k) => {
          const bad = k.d !== null && !k.neutral && (k.worseWhenUp ? k.d > 0.1 : k.d < -0.1);
          const good = k.d !== null && !k.neutral && (k.worseWhenUp ? k.d < -0.05 : k.d > 0.05);
          return (
            <div className="kpi" key={k.label}>
              <div className="label">{k.label}</div>
              <div className="value">{k.value}</div>
              {k.sub ? <div className="small muted" style={{ marginTop: 2 }}>{k.sub}</div> : null}
              <div className={`delta ${bad ? 'bad' : good ? 'ok' : 'muted'}`}>
                {k.d === null ? 'Nothing to compare in the previous period' : `${k.d > 0 ? '+' : ''}${(k.d * 100).toFixed(0)}% vs previous ${range.days} day${range.days === 1 ? '' : 's'}`}
              </div>
              <Sparkline values={k.spark} color={bad ? 'var(--high)' : 'var(--accent)'} />
            </div>
          );
        })}
      </div>

      <section className="section chart-panel">
        <div className="section-head">
          <div style={{ display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap' }}>
            <h2>Daily spend and cost per {selected?.unit || 'result'}</h2>
            <nav className="segmented" aria-label="Chart metric">
              {metricsNow.map((m) => (
                <a key={m.key} href={`/accounts/${a.id}${rangeQuery(range.custom ? { from: range.from, to: range.to } : { days: range.days }, { metric: m.key })}`}
                  aria-current={selected?.key === m.key ? 'page' : undefined}>{m.label}</a>
              ))}
            </nav>
          </div>
          <div className="chart-legend">
            <span><i style={{ background: 'var(--chart-bar)' }} />Spend ({cur})</span>
            <span><i style={{ background: 'var(--chart-bar-bad)' }} />Spend with none</span>
            <span><i style={{ background: 'var(--accent)' }} />Cost per {selected?.unit || 'result'}</span>
            <span><i style={{ background: 'var(--high)', borderRadius: 9 }} />Unusual day: hover for why</span>
          </div>
        </div>
        {chart ? (
          <GoalChart days={chart.series} notes={chart.notes} currency={cur} unit={selected!.unit} per1k={selected!.per1k} recentDays={range.days} />
        ) : <div className="empty">No delivery in this period.</div>}
      </section>

      <section className="section" id="issues">
        <div className="section-head">
          <h2>What's wrong in this account</h2>
          <span className="small muted">{issueRows.length ? `${issueRows.reduce((t, r) => t + r.issues.length, 0)} issues on ${issueRows.length} campaigns, ad sets and ads · worst first` : ''}</span>
        </div>
        <div className="panel wrong-list">
          {acctAlerts.map((al: any) => (
            <a key={al.id} className="wrong-acct" href={`/alerts?account=${a.id}&id=${al.id}`}>
              <span className={`sev ${al.severity}`}>{RULE_LABEL[al.rule] || al.rule}</span> <b>{al.title}</b>
            </a>
          ))}
          {issueRows.length ? issueRows.map((r) => (
            <div key={r.id} className="wrong-row">
              <div className="wrong-name">
                <span className="lvl-tag">{r.level === 'adset' ? 'Ad set' : r.level === 'ad' ? 'Ad' : 'Campaign'}</span>{' '}
                <b>{r.name}</b>{' '}<span className={`st ${statusLabel(r.status).tone}`}>{statusLabel(r.status).text}</span>
                {r.path ? <div className="small muted">{r.path}</div> : null}
              </div>
              <IssueList issues={r.issues} />
            </div>
          )) : !acctAlerts.length ? <div className="empty"><strong>Nothing wrong found</strong>No Meta flags, open alerts or failed checks on any campaign, ad set or ad.</div> : null}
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
                {liveCreatives.length} active ads in {byCampaign.length} campaign{byCampaign.length === 1 ? '' : 's'}: {crCount('pause')} to pause, {crCount('starved')} to give spend, {crCount('refresh')} to refresh, {crCount('scale')} to scale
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
        {byCampaign.length ? byCampaign.map((g) => (
          <div key={g.name} className="cr-group">
            <div className="goal-head"><b>{g.name}</b><span className="small muted">{g.ads.length} active ad{g.ads.length === 1 ? '' : 's'}</span></div>
            {g.sets.map((st) => (
            <div key={st.id} className="cr-set">
            <div className="cr-set-head"><span className="lvl-tag">Ad set</span> {st.name}{st.setup ? <span className="small muted"> · {st.setup}</span> : null}</div>
            <div className="creatives">
              {st.ads.map((c) => (
                <div className="creative" key={c.ad_id}>
                  {c.thumbnail_url ? <img src={c.thumbnail_url} alt="" loading="lazy" /> : <div className="ph" />}
                  <div style={{ minWidth: 0 }}>
                    <span className={`verdict ${c.verdict}`}>{({ scale: 'Scale', pause: 'Pause', refresh: 'Refresh', starved: 'Give it spend', keep: 'Keep', learning: 'Learning', idle: 'Not spending' } as any)[c.verdict]}</span>
                    <div className="nm" title={c.name}>{c.name}</div>
                    {c.verdict === 'idle' ? null : (
                      <div className="nums"><span>{compact(c.spend, cur)}</span><span>{fmtNum(c.results)} {c.result_label}</span><span>{c.cpa ? fmtUnitCost(c.cpa, cur, c.result_type) : '—'}{c.result_type === 'reach' || c.result_type === 'impressions' ? '' : ' each'}</span>{c.ctr !== null ? <span>CTR {c.ctr.toFixed(2)}%</span> : null}</div>
                    )}
                  </div>
                  <p className="why">{c.why}</p>
                  <div className="cr-issues"><IssueList issues={(issues.get(String(c.ad_id)) || []).filter((i) => i.key !== 'chk:idle')} /></div>
                </div>
              ))}
            </div>
            </div>
            ))}
          </div>
        )) : <div className="panel empty"><strong>No active ads</strong>Nothing is live in this account right now.</div>}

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
          <span className="hint">{range.label[0].toUpperCase() + range.label.slice(1)}, grouped by what each campaign optimises for, compared with the previous {range.days} day{range.days === 1 ? '' : 's'}</span>
        </div>
        <CampaignGoals accountId={id} cur={cur} range={range} issues={issues} />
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
              <label>Ignore items that spent less than ({cur}, 7 days)<input name="min_spend" type="number" step="any" defaultValue={a.min_spend ?? ''} placeholder="Set automatically" /></label>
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

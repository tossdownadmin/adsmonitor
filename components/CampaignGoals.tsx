import { q } from '@/lib/db';
import { fmtMoney, fmtNum, fmtUnitCost, compact } from '@/lib/format';
import { resultLabel } from '@/lib/meta';
import { objectiveOf, resultKind, campaignMetrics, OBJECTIVE_TITLE, OBJECTIVE_ORDER, type MetricOut } from '@/lib/goals';
import { campaignWindowFor } from '@/lib/windows';
import { setupOf, setupLine, type Setup } from '@/lib/setup';

type W = { spend: number; impressions: number; reach: number | null; frequency: number | null; link_clicks: number; clicks?: number;
  results: number; revenue: number; follows: number; engagements: number; engagers: number | null };

const n = (x: any) => (x === null || x === undefined ? 0 : Number(x));
const div = (a: number, b: number | null) => (b && b > 0 ? a / b : null);

/** Change vs last week, coloured when it moved the wrong way. */
function Delta({ now, prev, worseWhenUp }: { now: number | null; prev: number | null; worseWhenUp: boolean }) {
  if (now === null || prev === null || !prev) return null;
  const d = now / prev - 1;
  if (!isFinite(d)) return null;
  const bad = worseWhenUp ? d > 0.15 : d < -0.15;
  return <div className="small" style={{ color: bad ? 'var(--high)' : 'var(--muted)' }}>{`${d > 0 ? '+' : ''}${Math.round(d * 100)}%`} vs previous period</div>;
}

/** Campaigns grouped by what they optimise for, each group with the numbers that matter for that goal. */
export default async function CampaignGoals({ accountId, cur, range }: {
  accountId: string; cur: string; range: { from: string; to: string; pfrom: string; pto: string };
}) {
  // Totals per campaign and per ad set setup (performance goal + conversion location + event), both periods.
  const [daily, cw1, cw0] = await Promise.all([
    q(`SELECT x.campaign_id, MAX(x.campaign_name) name, s.optimization_goal g, s.destination_type dt, s.promoted_event ev,
         MODE() WITHIN GROUP (ORDER BY x.result_type) result_type,
         CASE WHEN date >= $2::date THEN 'w1' ELSE 'w0' END win,
         array_agg(DISTINCT x.adset_name) adsets,
         SUM(spend) spend, SUM(impressions) impressions, SUM(clicks) clicks, SUM(link_clicks) link_clicks, SUM(results) results,
         SUM(revenue) revenue, SUM(follows) follows, SUM(engagements) engagements
       FROM ad_daily x LEFT JOIN adset_setup s ON s.account_id=x.account_id AND s.adset_id=x.adset_id
       WHERE x.account_id=$1 AND date >= $3::date AND date <= $4::date
       GROUP BY x.campaign_id, s.optimization_goal, s.destination_type, s.promoted_event, win`, [accountId, range.from, range.pfrom, range.to]),
    campaignWindowFor(accountId, range.from, range.to),
    campaignWindowFor(accountId, range.pfrom, range.pto),
  ]);
  const camps = await q(
    `SELECT id, name, objective, effective_status, daily_budget, lifetime_budget, adset_daily_budget, live_adsets FROM campaigns WHERE account_id=$1`, [accountId]);
  const info = new Map(camps.map((c) => [String(c.id), c]));
  const winOf = new Map<string, any>();
  for (const r of cw1) winOf.set(`${r.campaign_id}|w1`, r);
  for (const r of cw0) winOf.set(`${r.campaign_id}|w0`, r);

  type Part = { key: string; setup: Setup | null; type: string | null; adsets: Set<string>; w1?: W; w0?: W };
  const byCampaign = new Map<string, { id: string; name: string; parts: Map<string, Part> }>();
  for (const r of daily) {
    const id = String(r.campaign_id);
    if (!byCampaign.has(id)) byCampaign.set(id, { id, name: r.name, parts: new Map() });
    const c = byCampaign.get(id)!;
    const setup = setupOf(r.g, r.dt, r.ev);
    const key = setup ? `${r.g}|${r.dt}|${r.ev}` : `type:${r.result_type}`;
    if (!c.parts.has(key)) c.parts.set(key, { key, setup, type: r.result_type, adsets: new Set() });
    const part = c.parts.get(key)!;
    (r.adsets || []).filter(Boolean).forEach((x: string) => part.adsets.add(x));
    (part as any)[r.win] = { spend: n(r.spend), impressions: n(r.impressions), reach: null, frequency: null, clicks: n(r.clicks), link_clicks: n(r.link_clicks),
      results: n(r.results), revenue: n(r.revenue), follows: n(r.follows), engagements: n(r.engagements), engagers: null };
  }
  // Unique reach, frequency and engagers only exist per campaign: use them when the campaign has a single setup.
  for (const c of byCampaign.values()) {
    if (c.parts.size !== 1) continue;
    const part = [...c.parts.values()][0];
    for (const win of ['w1', 'w0'] as const) {
      const cw = winOf.get(`${c.id}|${win}`), w = part[win];
      if (cw && w) Object.assign(w, { reach: n(cw.reach), frequency: n(cw.frequency), engagers: cw.engagers === null ? null : n(cw.engagers) });
    }
  }

  const budgetCell = (c: any) => (
    <td className="num">
      {!c ? '—' : c.daily_budget || c.lifetime_budget ? fmtMoney(c.daily_budget ?? c.lifetime_budget, cur) : c.adset_daily_budget ? fmtMoney(c.adset_daily_budget, cur) : '—'}
      {c && c.effective_status === 'ACTIVE' ? (
        <div className="small muted" style={{ fontFamily: 'var(--sans)' }}>
          {c.daily_budget || c.lifetime_budget ? 'CBO' : 'ABO'}{c.live_adsets ? ` · ${c.live_adsets} ad set${Number(c.live_adsets) === 1 ? '' : 's'}` : ''}
        </div>
      ) : null}
    </td>
  );

  const rows = [...byCampaign.values()]
    .map((c) => {
      const parts = [...c.parts.values()].filter((p) => (p.w1?.spend ?? 0) > 0 || (p.w0?.spend ?? 0) > 0)
        .sort((x, y) => (y.w1?.spend ?? 0) - (x.w1?.spend ?? 0));
      const main = parts[0];
      return { ...c, parts, c: info.get(c.id), spend1: parts.reduce((t, p) => t + (p.w1?.spend ?? 0), 0),
        obj: objectiveOf(info.get(c.id)?.objective, main?.type) };
    })
    .filter((c) => c.parts.length)
    .sort((a, b) => b.spend1 - a.spend1);
  const groups = OBJECTIVE_ORDER.map((g) => [g, rows.filter((r) => r.obj === g)] as const).filter(([, list]) => list.length);
  if (!groups.length) return <div className="panel"><p className="empty">No delivery in this period or the one before.</p></div>;

  const zero: W = { spend: 0, impressions: 0, reach: null, frequency: null, link_clicks: 0, results: 0, revenue: 0, follows: 0, engagements: 0, engagers: null };
  const show = (m: MetricOut) => {
    if (m.value === null || m.value === undefined || !isFinite(m.value)) return '—';
    if (m.kind === 'money') return m.per1k && m.label !== 'CPM' ? fmtUnitCost(m.value / 1000, cur, 'reach') : fmtUnitCost(m.value, cur);
    if (m.kind === 'pct') return `${(m.value * 100).toFixed(m.value < 0.1 ? 2 : 1)}%`;
    if (m.kind === 'ratio') return m.value.toFixed(2);
    return m.value >= 100000 ? compact(m.value) : fmtNum(m.value);
  };

  return (
    <div className="goal-groups">
      {groups.map(([obj, list]) => (
        <div key={obj} className="panel" style={{ overflowX: 'auto' }}>
          <div className="goal-head"><b>{OBJECTIVE_TITLE[obj]}</b><span className="small muted">{list.length} campaign{list.length === 1 ? '' : 's'}</span></div>
          <table className="data">
            <thead>
              <tr><th>Campaign</th><th className="num">Daily budget</th><th className="num">Spend</th><th className="num">Result</th><th className="num">Cost per result</th><th>Also</th></tr>
            </thead>
            <tbody>
              {list.map((r) => {
                const split = r.parts.length > 1;
                const lines = r.parts.map((p) => {
                  const label = p.setup?.result || resultLabel(p.type).replace(/^./, (m) => m.toUpperCase());
                  const kind = p.setup?.kind || resultKind(p.type);
                  const opts = { onSite: p.setup?.onSite };
                  return { p, now: campaignMetrics(kind, p.w1 || zero, label, opts), before: p.w0 ? campaignMetrics(kind, p.w0, label, opts) : null };
                });
                const cells = (x: typeof lines[number]) => (
                  <>
                    <td className="num">
                      <b>{show(x.now.result)}</b>
                      <div className="small muted" style={{ fontFamily: 'var(--sans)' }}>{x.now.result.label === 'Reach' ? 'people reached' : x.now.result.label}</div>
                      <Delta now={x.now.result.value} prev={x.before?.result.value ?? null} worseWhenUp={false} />
                    </td>
                    <td className="num">
                      {show(x.now.cost)}
                      <div className="small muted" style={{ fontFamily: 'var(--sans)' }}>{x.now.cost.label}</div>
                      <Delta now={x.now.cost.value} prev={x.before?.cost.value ?? null} worseWhenUp />
                    </td>
                    <td>
                      <div className="also">
                        {x.now.extra.filter((m) => m.value !== null && m.value !== undefined && (m.kind !== 'count' || m.value > 0 || m.label === 'Follows')).map((m) => {
                          const prev = x.before?.extra.find((b) => b.label === m.label)?.value;
                          const d = m.label.startsWith('CTR') && prev && m.value ? m.value / prev - 1 : null;
                          return (
                            <span key={m.label} className={d !== null && d <= -0.2 ? 'warn' : undefined} title={d !== null ? `${d > 0 ? '+' : ''}${Math.round(d * 100)}% vs previous period` : undefined}>
                              <em>{m.label}</em> {show(m)}{d !== null && Math.abs(d) >= 0.1 ? ` (${d > 0 ? '+' : ''}${Math.round(d * 100)}%)` : ''}
                            </span>
                          );
                        })}
                      </div>
                    </td>
                  </>
                );
                const names = (p: Part) => { const a = [...p.adsets]; return a.slice(0, 2).join(', ') + (a.length > 2 ? ` +${a.length - 2} more` : ''); };
                return [
                  <tr key={r.id}>
                    <td>
                      <span style={{ fontWeight: 500 }}>{r.name}</span>
                      <div className="small muted">
                        {r.c?.effective_status === 'ACTIVE' ? 'Active' : 'Not active now'}
                        {split ? ` · ${r.parts.length} ad set goals, shown separately` : lines[0].p.setup ? ` · ${setupLine(r.c?.objective, lines[0].p.setup)}` : ''}
                      </div>
                    </td>
                    {budgetCell(r.c)}
                    <td className="num">{fmtMoney(r.spend1, cur)}</td>
                    {split ? <td colSpan={3} /> : cells(lines[0])}
                  </tr>,
                  ...(split ? lines.map((x) => (
                    <tr key={r.id + x.p.key} className="subrow">
                      <td>
                        <span>{names(x.p) || 'Ad sets'}</span>
                        <div className="small muted">{x.p.setup ? setupLine(null, x.p.setup) : 'Goal not synced yet'}</div>
                      </td>
                      <td />
                      <td className="num">{fmtMoney(x.p.w1?.spend ?? 0, cur)}</td>
                      {cells(x)}
                    </tr>
                  )) : []),
                ];
              })}
            </tbody>
          </table>
        </div>
      ))}
    </div>
  );
}

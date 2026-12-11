import { q } from '@/lib/db';
import { fmtMoney, fmtNum, fmtUnitCost, compact } from '@/lib/format';
import { resultLabel } from '@/lib/meta';
import { objectiveOf, resultKind, campaignMetrics, OBJECTIVE_TITLE, OBJECTIVE_ORDER, type MetricOut } from '@/lib/goals';
import { campaignWindowFor } from '@/lib/windows';

type W = { spend: number; impressions: number; reach: number | null; frequency: number | null; link_clicks: number;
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
  // Week totals per campaign. Campaign-level windows (unique reach, engagers) when synced, else ad-level sums.
  const [daily, cw1, cw0] = await Promise.all([
    q(`SELECT x.campaign_id, MAX(x.campaign_name) name, MODE() WITHIN GROUP (ORDER BY x.result_type) result_type,
         CASE WHEN date >= $2::date THEN 'w1' ELSE 'w0' END win,
         SUM(spend) spend, SUM(impressions) impressions, SUM(link_clicks) link_clicks, SUM(results) results,
         SUM(revenue) revenue, SUM(follows) follows, SUM(engagements) engagements
       FROM ad_daily x WHERE x.account_id=$1 AND date >= $3::date AND date <= $4::date
       GROUP BY x.campaign_id, win`, [accountId, range.from, range.pfrom, range.to]),
    campaignWindowFor(accountId, range.from, range.to),
    campaignWindowFor(accountId, range.pfrom, range.pto),
  ]);
  const windows = [...cw1.map((r: any) => ({ ...r, win: 'w1' })), ...cw0.map((r: any) => ({ ...r, win: 'w0' }))];
  const camps = await q(
    `SELECT id, name, objective, effective_status, daily_budget, lifetime_budget, adset_daily_budget, live_adsets FROM campaigns WHERE account_id=$1`, [accountId]);
  const info = new Map(camps.map((c) => [String(c.id), c]));

  const byCampaign = new Map<string, { id: string; name: string; type: string | null; w1?: W; w0?: W }>();
  const touch = (id: string, name: string, type: string | null) => {
    if (!byCampaign.has(id)) byCampaign.set(id, { id, name, type });
    const e = byCampaign.get(id)!;
    if (!e.type && type) e.type = type;
    return e;
  };
  for (const r of daily) {
    const e = touch(String(r.campaign_id), r.name, r.result_type);
    (e as any)[r.win] = { spend: n(r.spend), impressions: n(r.impressions), reach: null, frequency: null, link_clicks: n(r.link_clicks),
      results: n(r.results), revenue: n(r.revenue), follows: n(r.follows), engagements: n(r.engagements), engagers: null };
  }
  for (const r of windows) { // campaign-level numbers win where we have them
    const e = touch(String(r.campaign_id), r.name, r.result_type);
    (e as any)[r.win] = { spend: n(r.spend), impressions: n(r.impressions), reach: n(r.reach), frequency: n(r.frequency),
      link_clicks: n(r.link_clicks), results: n(r.results), revenue: n(r.revenue), follows: n(r.follows),
      engagements: n(r.engagements), engagers: r.engagers === null ? null : n(r.engagers) };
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

  const rows = [...byCampaign.values()].filter((c) => (c.w1?.spend ?? 0) > 0 || (c.w0?.spend ?? 0) > 0)
    .map((c) => ({ ...c, obj: objectiveOf(info.get(c.id)?.objective, c.type), kind: resultKind(c.type), c: info.get(c.id) }))
    .sort((a, b) => (b.w1?.spend ?? 0) - (a.w1?.spend ?? 0));
  const groups = OBJECTIVE_ORDER.map((g) => [g, rows.filter((r) => r.obj === g)] as const).filter(([, list]) => list.length);
  if (!groups.length) return <div className="panel"><p className="empty">No delivery in this period or the one before.</p></div>;

  const zero: W = { spend: 0, impressions: 0, reach: null, frequency: null, link_clicks: 0, results: 0, revenue: 0, follows: 0, engagements: 0, engagers: null };
  const show = (m: MetricOut) => {
    if (m.value === null || m.value === undefined || !isFinite(m.value)) return '—';
    if (m.kind === 'money') return m.per1k ? fmtUnitCost(m.value / 1000, cur, 'reach') : fmtUnitCost(m.value, cur);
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
                const label = resultLabel(r.type);
                const now = campaignMetrics(r.kind, r.w1 || zero, label);
                const before = r.w0 ? campaignMetrics(r.kind, r.w0, label) : null;
                return (
                  <tr key={r.id}>
                    <td>
                      <span style={{ fontWeight: 500 }}>{r.name}</span>
                      <div className="small muted">{r.c?.effective_status === 'ACTIVE' ? 'Active' : 'Not active now'}</div>
                    </td>
                    {budgetCell(r.c)}
                    <td className="num">{fmtMoney(r.w1?.spend ?? 0, cur)}</td>
                    <td className="num">
                      <b>{show(now.result)}</b>
                      <div className="small muted" style={{ fontFamily: 'var(--sans)' }}>{now.result.label === 'Reach' ? 'people reached' : now.result.label}</div>
                      <Delta now={now.result.value} prev={before?.result.value ?? null} worseWhenUp={false} />
                    </td>
                    <td className="num">
                      {show(now.cost)}
                      <div className="small muted" style={{ fontFamily: 'var(--sans)' }}>{now.cost.label}</div>
                      <Delta now={now.cost.value} prev={before?.cost.value ?? null} worseWhenUp />
                    </td>
                    <td>
                      <div className="also">
                        {now.extra.filter((m) => m.value !== null && m.value !== undefined && (m.kind !== 'count' || m.value > 0 || m.label === 'Follows')).map((m) => (
                          <span key={m.label}><em>{m.label}</em> {show(m)}</span>
                        ))}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ))}
    </div>
  );
}

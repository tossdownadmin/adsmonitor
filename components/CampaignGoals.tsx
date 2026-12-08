import { q } from '@/lib/db';
import { fmtMoney, fmtNum, fmtUnitCost, compact } from '@/lib/format';
import { resultLabel } from '@/lib/meta';
import { goalOf, GOAL_TITLE, GOAL_ORDER, type Goal } from '@/lib/goals';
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

  const rows = [...byCampaign.values()].filter((c) => (c.w1?.spend ?? 0) > 0 || (c.w0?.spend ?? 0) > 0)
    .map((c) => ({ ...c, goal: goalOf(c.type, info.get(c.id)?.objective) as Goal, c: info.get(c.id) }))
    .sort((a, b) => (b.w1?.spend ?? 0) - (a.w1?.spend ?? 0));
  const groups = GOAL_ORDER.map((g) => [g, rows.filter((r) => r.goal === g)] as const).filter(([, list]) => list.length);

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
  const nameCell = (r: any) => (
    <td>
      <span style={{ fontWeight: 500 }}>{r.name}</span>
      <div className="small muted">{r.c?.effective_status === 'ACTIVE' ? 'Active' : 'Not active now'}</div>
    </td>
  );

  // Columns per goal: [header, cell] after the shared Campaign / Budget / Spend columns.
  const cols = (goal: Goal): [string, (w1: W | undefined, w0: W | undefined, type: string | null) => any][] => {
    const cost = (w: W | undefined, of: (w: W) => number | null) => (w ? div(w.spend, of(w)) : null);
    const reachOf = (w: W) => w.reach ?? null;
    const engagersOf = (w: W) => w.engagers ?? w.engagements;
    switch (goal) {
      case 'sales': return [
        ['Purchases', (w1) => fmtNum(w1?.results ?? 0)],
        ['Cost per purchase', (w1, w0, t) => <>{fmtUnitCost(cost(w1, (w) => w.results), cur, t)}<Delta now={cost(w1, (w) => w.results)} prev={cost(w0, (w) => w.results)} worseWhenUp /></>],
        ['ROAS', (w1) => (w1 && w1.revenue > 0 && w1.spend > 0 ? (w1.revenue / w1.spend).toFixed(2) : '—')],
      ];
      case 'profile': return [
        ['Profile visits', (w1, w0) => <>{fmtNum(w1?.results ?? 0)}<Delta now={w1?.results ?? null} prev={w0?.results ?? null} worseWhenUp={false} /></>],
        ['Cost per visit', (w1, w0, t) => <>{fmtUnitCost(cost(w1, (w) => w.results), cur, t)}<Delta now={cost(w1, (w) => w.results)} prev={cost(w0, (w) => w.results)} worseWhenUp /></>],
        ['Follows', (w1, w0) => <><b>{fmtNum(w1?.follows ?? 0)}</b><Delta now={w1?.follows ?? null} prev={w0?.follows ?? null} worseWhenUp={false} /></>],
        ['Cost per follow', (w1) => fmtUnitCost(cost(w1, (w) => w.follows), cur)],
      ];
      case 'awareness': return [
        ['Reach', (w1, w0) => <>{w1?.reach !== null && w1?.reach !== undefined ? compact(w1.reach) : '—'}<Delta now={w1?.reach ?? null} prev={w0?.reach ?? null} worseWhenUp={false} /></>],
        ['Frequency', (w1) => (w1?.frequency ? w1.frequency.toFixed(2) : '—')],
        ['Cost per 1,000 reached', (w1, w0) => <>{fmtUnitCost(cost(w1, reachOf), cur, 'reach')}<Delta now={cost(w1, reachOf)} prev={cost(w0, reachOf)} worseWhenUp /></>],
        ['Engagers', (w1, w0) => <><b>{fmtNum(w1 ? engagersOf(w1) : 0)}</b><Delta now={w1 ? engagersOf(w1) : null} prev={w0 ? engagersOf(w0) : null} worseWhenUp={false} /></>],
        ['Follows', (w1) => fmtNum(w1?.follows ?? 0)],
      ];
      case 'engagement': return [
        ['Engagers', (w1, w0) => <><b>{fmtNum(w1 ? engagersOf(w1) : 0)}</b><Delta now={w1 ? engagersOf(w1) : null} prev={w0 ? engagersOf(w0) : null} worseWhenUp={false} /></>],
        ['Cost per engager', (w1, w0) => <>{fmtUnitCost(cost(w1, engagersOf), cur)}<Delta now={cost(w1, engagersOf)} prev={cost(w0, engagersOf)} worseWhenUp /></>],
        ['Results', (w1, _w0, t) => <>{fmtNum(w1?.results ?? 0)}<div className="small muted" style={{ fontFamily: 'var(--sans)' }}>{resultLabel(t)}</div></>],
        ['Follows', (w1) => fmtNum(w1?.follows ?? 0)],
        ['Reach', (w1) => (w1?.reach ? compact(w1.reach) : '—')],
      ];
      case 'traffic': return [
        ['Link clicks', (w1) => fmtNum(w1?.link_clicks ?? 0)],
        ['Cost per click', (w1, w0) => <>{fmtUnitCost(cost(w1, (w) => w.link_clicks), cur)}<Delta now={cost(w1, (w) => w.link_clicks)} prev={cost(w0, (w) => w.link_clicks)} worseWhenUp /></>],
        ['Click-through rate', (w1) => (w1 && w1.impressions ? `${((w1.link_clicks / w1.impressions) * 100).toFixed(2)}%` : '—')],
        ['Results', (w1, _w0, t) => <>{fmtNum(w1?.results ?? 0)}<div className="small muted" style={{ fontFamily: 'var(--sans)' }}>{resultLabel(t)}</div></>],
      ];
      default: return [
        ['Results', (w1, _w0, t) => <>{fmtNum(w1?.results ?? 0)}<div className="small muted" style={{ fontFamily: 'var(--sans)' }}>{resultLabel(t)}</div></>],
        ['Cost per result', (w1, w0, t) => <>{fmtUnitCost(cost(w1, (w) => w.results), cur, t)}<Delta now={cost(w1, (w) => w.results)} prev={cost(w0, (w) => w.results)} worseWhenUp /></>],
        ['Follows', (w1) => fmtNum(w1?.follows ?? 0)],
      ];
    }
  };

  if (!groups.length) return <div className="panel"><p className="empty">No delivery in this period or the one before.</p></div>;

  return (
    <div className="goal-groups">
      {groups.map(([goal, list]) => {
        const c = cols(goal);
        return (
          <div key={goal} className="panel" style={{ overflowX: 'auto' }}>
            <div className="goal-head"><b>{GOAL_TITLE[goal]}</b><span className="small muted">{list.length} campaign{list.length === 1 ? '' : 's'}</span></div>
            <table className="data">
              <thead>
                <tr><th>Campaign</th><th className="num">Daily budget</th><th className="num">Spend</th>{c.map(([h]) => <th key={h} className="num">{h}</th>)}</tr>
              </thead>
              <tbody>
                {list.map((r) => (
                  <tr key={r.id}>
                    {nameCell(r)}
                    {budgetCell(r.c)}
                    <td className="num">{fmtMoney(r.w1?.spend ?? 0, cur)}</td>
                    {c.map(([h, cell]) => <td key={h} className="num">{cell(r.w1, r.w0, r.type)}</td>)}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      })}
    </div>
  );
}

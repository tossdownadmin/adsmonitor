import { q } from '@/lib/db';
import { fmtMoney, fmtNum, fmtUnitCost, compact } from '@/lib/format';
import { resultLabel } from '@/lib/meta';
import { objectiveOf, resultKind, campaignMetrics, OBJECTIVE_TITLE, OBJECTIVE_ORDER, type MetricOut } from '@/lib/goals';
import { campaignWindowFor } from '@/lib/windows';
import { setupOf, setupLine, type Setup } from '@/lib/setup';
import RowToggle from './RowToggle';
import IssueList from './IssueList';
import { issuesFor, type Issue } from '@/lib/issues';

type W = { spend: number; impressions: number; reach: number | null; frequency: number | null; link_clicks: number; clicks: number;
  results: number; revenue: number; follows: number; engagements: number; engagers: number | null };

const n = (x: any) => (x === null || x === undefined ? 0 : Number(x));
const zero = (): W => ({ spend: 0, impressions: 0, reach: null, frequency: null, link_clicks: 0, clicks: 0, results: 0, revenue: 0, follows: 0, engagements: 0, engagers: null });
const addTo = (t: W, r: any) => {
  t.spend += n(r.spend); t.impressions += n(r.impressions); t.clicks += n(r.clicks); t.link_clicks += n(r.link_clicks);
  t.results += n(r.results); t.revenue += n(r.revenue); t.follows += n(r.follows); t.engagements += n(r.engagements);
};
const sumW = (list: (W | undefined)[]) => { const t = zero(); for (const w of list) if (w) addTo(t, w); return t; };

/** Change vs the previous period, coloured when it moved the wrong way. */
function Delta({ now, prev, worseWhenUp }: { now: number | null; prev: number | null; worseWhenUp: boolean }) {
  if (now === null || prev === null || !prev) return null;
  const d = now / prev - 1;
  if (!isFinite(d)) return null;
  const bad = worseWhenUp ? d > 0.15 : d < -0.15;
  return <div className="small" style={{ color: bad ? 'var(--high)' : 'var(--muted)' }}>{`${d > 0 ? '+' : ''}${Math.round(d * 100)}%`} vs previous period</div>;
}

type Ad = { id: string; name: string; w1: W; w0: W; thumb: string | null; status: string | null };
type AdSet = { id: string; name: string; setup: Setup | null; type: string | null; key: string; w1: W; w0: W; ads: Map<string, Ad>; budget: number | null; learning: string | null };

/**
 * Campaigns grouped by objective. Each campaign is measured on its ad sets' performance goal and
 * conversion location; a campaign whose ad sets have different goals gets one line per goal.
 * Every campaign opens down to its ad sets and ads, each with the same goal-specific numbers.
 */
export default async function CampaignGoals({ accountId, cur, range, issues }: {
  accountId: string; cur: string; range: { from: string; to: string; pfrom: string; pto: string }; issues?: Map<string, Issue[]>;
}) {
  const iss = issues || (await issuesFor(accountId, cur));
  const nIss = (id: string) => iss.get(String(id))?.length || 0;
  const [daily, cw1, cw0, camps, adsetInfo, creatives] = await Promise.all([
    q(`SELECT x.campaign_id, MAX(x.campaign_name) cname, x.adset_id, MAX(x.adset_name) aname, x.ad_id, MAX(x.ad_name) adname,
         s.optimization_goal g, s.destination_type dt, s.promoted_event ev, MODE() WITHIN GROUP (ORDER BY x.result_type) result_type,
         CASE WHEN date >= $2::date THEN 'w1' ELSE 'w0' END win,
         SUM(spend) spend, SUM(impressions) impressions, SUM(clicks) clicks, SUM(link_clicks) link_clicks, SUM(results) results,
         SUM(revenue) revenue, SUM(follows) follows, SUM(engagements) engagements
       FROM ad_daily x LEFT JOIN adset_setup s ON s.account_id=x.account_id AND s.adset_id=x.adset_id
       WHERE x.account_id=$1 AND date >= $3::date AND date <= $4::date
       GROUP BY x.campaign_id, x.adset_id, x.ad_id, s.optimization_goal, s.destination_type, s.promoted_event, win`, [accountId, range.from, range.pfrom, range.to]),
    campaignWindowFor(accountId, range.from, range.to),
    campaignWindowFor(accountId, range.pfrom, range.pto),
    q(`SELECT id, name, objective, effective_status, daily_budget, lifetime_budget, adset_daily_budget, live_adsets FROM campaigns WHERE account_id=$1`, [accountId]),
    q(`SELECT adset_id, daily_budget, lifetime_budget, learning_status FROM adset_structure WHERE account_id=$1`, [accountId]),
    q(`SELECT ad_id, thumbnail_url, effective_status FROM ad_creatives WHERE account_id=$1`, [accountId]),
  ]);
  const info = new Map(camps.map((c) => [String(c.id), c]));
  const asInfo = new Map(adsetInfo.map((r) => [String(r.adset_id), r]));
  const crInfo = new Map(creatives.map((r) => [String(r.ad_id), r]));
  const winOf = new Map<string, any>();
  for (const r of cw1) winOf.set(`${r.campaign_id}|w1`, r);
  for (const r of cw0) winOf.set(`${r.campaign_id}|w0`, r);

  // Build campaign → ad set → ad.
  const byCampaign = new Map<string, { id: string; name: string; adsets: Map<string, AdSet> }>();
  for (const r of daily) {
    const cid = String(r.campaign_id);
    if (!byCampaign.has(cid)) byCampaign.set(cid, { id: cid, name: r.cname, adsets: new Map() });
    const c = byCampaign.get(cid)!;
    const asid = String(r.adset_id ?? 'unknown');
    if (!c.adsets.has(asid)) {
      const setup = setupOf(r.g, r.dt, r.ev);
      const ai = asInfo.get(asid);
      c.adsets.set(asid, { id: asid, name: r.aname || 'Ad set', setup, type: r.result_type, key: setup ? `${r.g}|${r.dt}|${r.ev}` : `type:${r.result_type}`,
        w1: zero(), w0: zero(), ads: new Map(), budget: ai ? n(ai.daily_budget) || n(ai.lifetime_budget) || null : null, learning: ai?.learning_status ?? null });
    }
    const as = c.adsets.get(asid)!;
    if (!as.type && r.result_type) as.type = r.result_type;
    addTo(as[r.win as 'w1' | 'w0'], r);
    const adid = String(r.ad_id);
    if (!as.ads.has(adid)) {
      const ci = crInfo.get(adid);
      as.ads.set(adid, { id: adid, name: r.adname || adid, w1: zero(), w0: zero(), thumb: ci?.thumbnail_url ?? null, status: ci?.effective_status ?? null });
    }
    addTo(as.ads.get(adid)![r.win as 'w1' | 'w0'], r);
  }

  const measure = (setup: Setup | null, type: string | null, w1: W, w0: W) => {
    const label = setup?.result || resultLabel(type).replace(/^./, (m) => m.toUpperCase());
    const kind = setup?.kind || resultKind(type);
    const opts = { onSite: setup?.onSite };
    return { now: campaignMetrics(kind, w1, label, opts), before: w0.spend > 0 ? campaignMetrics(kind, w0, label, opts) : null };
  };
  type M = ReturnType<typeof measure>;

  const rows = [...byCampaign.values()].map((c) => {
    const adsets = [...c.adsets.values()].filter((a) => a.w1.spend > 0 || a.w0.spend > 0).sort((x, y) => y.w1.spend - x.w1.spend);
    // Ad sets sharing a goal are added up into one line per goal.
    const parts = new Map<string, { key: string; setup: Setup | null; type: string | null; adsets: AdSet[] }>();
    for (const a of adsets) {
      if (!parts.has(a.key)) parts.set(a.key, { key: a.key, setup: a.setup, type: a.type, adsets: [] });
      parts.get(a.key)!.adsets.push(a);
    }
    const lines = [...parts.values()].map((p) => {
      const w1 = sumW(p.adsets.map((a) => a.w1)), w0 = sumW(p.adsets.map((a) => a.w0));
      if (parts.size === 1) { // unique reach, frequency and engagers only exist per campaign
        for (const [w, win] of [[w1, 'w1'], [w0, 'w0']] as const) {
          const cw = winOf.get(`${c.id}|${win}`);
          if (cw) Object.assign(w, { reach: n(cw.reach), frequency: n(cw.frequency), engagers: cw.engagers === null ? null : n(cw.engagers) });
        }
      }
      return { ...p, w1, m: measure(p.setup, p.type, w1, w0) };
    }).sort((x, y) => y.w1.spend - x.w1.spend);
    const main = lines[0];
    return { ...c, adsets, lines, c: info.get(c.id), spend1: adsets.reduce((t, a) => t + a.w1.spend, 0), obj: objectiveOf(info.get(c.id)?.objective, main?.type) };
  }).filter((c) => c.adsets.length).sort((a, b) => b.spend1 - a.spend1);

  const groups = OBJECTIVE_ORDER.map((g) => [g, rows.filter((r) => r.obj === g)] as const).filter(([, list]) => list.length);
  if (!groups.length) return <div className="panel"><p className="empty">No delivery in this period or the one before.</p></div>;

  const show = (m: MetricOut) => {
    if (m.value === null || m.value === undefined || !isFinite(m.value)) return '—';
    if (m.kind === 'money') return m.per1k && m.label !== 'CPM' ? fmtUnitCost(m.value / 1000, cur, 'reach') : fmtUnitCost(m.value, cur);
    if (m.kind === 'pct') return `${(m.value * 100).toFixed(m.value < 0.1 ? 2 : 1)}%`;
    if (m.kind === 'ratio') return m.value.toFixed(2);
    return m.value >= 100000 ? compact(m.value) : fmtNum(m.value);
  };
  const cells = (x: M) => (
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
              <span key={m.label} className={d !== null && d <= -0.2 ? 'warn' : undefined}>
                <em>{m.label}</em> {show(m)}{d !== null && Math.abs(d) >= 0.1 ? ` (${d > 0 ? '+' : ''}${Math.round(d * 100)}%)` : ''}
              </span>
            );
          })}
        </div>
      </td>
    </>
  );
  const budgetCell = (c: any) => (
    <td className="num">
      {!c ? '—' : c.daily_budget || c.lifetime_budget ? fmtMoney(c.daily_budget ?? c.lifetime_budget, cur) : c.adset_daily_budget ? fmtMoney(c.adset_daily_budget, cur) : '—'}
      {c && c.effective_status === 'ACTIVE' ? (
        <div className="small muted" style={{ fontFamily: 'var(--sans)' }}>
          {c.daily_budget || c.lifetime_budget ? 'CBO' : 'ABO'}{c.live_adsets ? ` · ${c.live_adsets} live ad set${Number(c.live_adsets) === 1 ? '' : 's'}` : ''}
        </div>
      ) : null}
    </td>
  );
  const statusText = (s: string | null) => (!s ? '' : s === 'ACTIVE' ? 'Active' : s.charAt(0) + s.slice(1).toLowerCase().replace(/_/g, ' '));

  return (
    <div className="goal-groups">
      {groups.map(([obj, list]) => (
        <div key={obj} className="panel" style={{ overflowX: 'auto' }}>
          <div className="goal-head"><b>{OBJECTIVE_TITLE[obj]}</b><span className="small muted">{list.length} campaign{list.length === 1 ? '' : 's'}</span></div>
          <table className="data tree">
            <thead>
              <tr><th>Campaign › ad set › ad</th><th className="num">Daily budget</th><th className="num">Spend</th><th className="num">Result</th><th className="num">Cost per result</th><th>Also</th></tr>
            </thead>
            {list.map((r) => {
              const split = r.lines.length > 1;
              const nAds = r.adsets.reduce((t, a) => t + a.ads.size, 0);
              return (
                <tbody key={r.id}>
                  <tr className="lvl-campaign">
                    <td>
                      <span style={{ fontWeight: 500 }}>{r.name}</span>
                      <div className="small muted">
                        {r.c?.effective_status === 'ACTIVE' ? 'Active' : 'Not active now'}
                        {split ? ` · ${r.lines.length} ad set goals, shown separately` : r.lines[0].setup ? ` · ${setupLine(r.c?.objective, r.lines[0].setup)}` : ''}
                      </div>
                      <IssueList issues={iss.get(r.id)} extra={r.adsets.reduce((t, a) => t + nIss(a.id) + [...a.ads.keys()].reduce((u, k) => u + nIss(k), 0), 0)} />
                      <RowToggle adsets={r.adsets.length} ads={nAds} />
                    </td>
                    {budgetCell(r.c)}
                    <td className="num">{fmtMoney(r.spend1, cur)}</td>
                    {split ? <td colSpan={3} /> : cells(r.lines[0].m)}
                  </tr>
                  {split ? r.lines.map((x) => (
                    <tr key={x.key} className="subrow">
                      <td>
                        <span>{x.setup ? x.setup.result : 'Other ad sets'}</span>
                        <div className="small muted">{x.setup ? setupLine(null, x.setup) : 'Goal not synced yet'} · {x.adsets.length} ad set{x.adsets.length === 1 ? '' : 's'}</div>
                      </td>
                      <td />
                      <td className="num">{fmtMoney(x.w1.spend, cur)}</td>
                      {cells(x.m)}
                    </tr>
                  )) : null}
                  {r.adsets.map((a) => [
                    <tr key={a.id} className="lvl-adset">
                      <td>
                        <span className="lvl-tag">Ad set</span> <span style={{ fontWeight: 500 }}>{a.name}</span>
                        <div className="small muted">
                          {a.setup ? setupLine(null, a.setup) : 'Goal not synced yet'}
                          {a.learning === 'LEARNING' ? ' · Learning' : a.learning === 'FAIL' ? ' · Learning limited' : ''}
                        </div>
                        <IssueList issues={iss.get(a.id)} extra={[...a.ads.keys()].reduce((u, k) => u + nIss(k), 0)} />
                      </td>
                      <td className="num">{a.budget ? fmtMoney(a.budget, cur) : ''}</td>
                      <td className="num">{fmtMoney(a.w1.spend, cur)}</td>
                      {cells(measure(a.setup, a.type, a.w1, a.w0))}
                    </tr>,
                    ...[...a.ads.values()].filter((d) => d.w1.spend > 0 || d.w0.spend > 0).sort((x, y) => y.w1.spend - x.w1.spend).map((d) => (
                      <tr key={a.id + d.id} className="lvl-ad">
                        <td>
                          <div className="adcell">
                            {d.thumb ? <img src={d.thumb} alt="" loading="lazy" /> : <span className="ph" />}
                            <div style={{ minWidth: 0 }}>
                              <span className="lvl-tag">Ad</span> {d.name}
                              <div className="small muted">
                                {statusText(d.status) || 'Status not synced'}
                              </div>
                              <IssueList issues={iss.get(d.id)} />
                            </div>
                          </div>
                        </td>
                        <td />
                        <td className="num">{fmtMoney(d.w1.spend, cur)}</td>
                        {cells(measure(a.setup, a.type, d.w1, d.w0))}
                      </tr>
                    )),
                  ])}
                </tbody>
              );
            })}
          </table>
        </div>
      ))}
    </div>
  );
}

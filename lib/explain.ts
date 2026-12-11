import { q } from './db';
import { SETUP_KEY, SETUP_JOIN, describeKey } from './accounts';

/**
 * Metrics an account page can chart: each result type its campaigns optimise for (by spend),
 * plus follows, link clicks and impressions. For a result type, spend means spend on the
 * campaigns chasing that result, so cost per result is never mixed across goals.
 */
export type ChartMetric = { key: string; label: string; unit: string; per1k: boolean; spend: number; value: number };

const METRIC_SQL = (key: string) => {
  if (key === 'link_clicks') return { v: 'SUM(link_clicks)', s: 'SUM(spend)', where: 'TRUE' };
  if (key === 'impressions') return { v: 'SUM(impressions)', s: 'SUM(spend)', where: 'TRUE' };
  if (key === 'follows') return { v: 'SUM(follows)', s: "SUM(spend) FILTER (WHERE s.optimization_goal ~ 'PROFILE' OR d.result_type ~ 'profile_visit')", where: 'TRUE' };
  return { v: `SUM(results) FILTER (WHERE ${SETUP_KEY} = $4)`, s: `SUM(spend) FILTER (WHERE ${SETUP_KEY} = $4)`, where: 'TRUE' };
};

export async function chartMetrics(accountId: string, from: string, to: string): Promise<ChartMetric[]> {
  const [types, totals] = await Promise.all([
    q(`SELECT ${SETUP_KEY} k, SUM(d.spend) spend, SUM(d.results) results FROM ad_daily d ${SETUP_JOIN}
       WHERE d.account_id=$1 AND d.date >= $2 AND d.date <= $3 GROUP BY 1 HAVING SUM(d.spend) > 0 ORDER BY 2 DESC`, [accountId, from, to]),
    q(`SELECT SUM(d.spend) spend, SUM(d.link_clicks) lc, SUM(d.impressions) impr, SUM(d.follows) f,
              SUM(d.spend) FILTER (WHERE s.optimization_goal ~ 'PROFILE' OR d.result_type ~ 'profile_visit') fspend
       FROM ad_daily d ${SETUP_JOIN} WHERE d.account_id=$1 AND d.date >= $2 AND d.date <= $3`, [accountId, from, to]),
  ]);
  const t = totals[0] || {};
  // One option per ad set goal (performance goal + conversion location), biggest spend first.
  const out: ChartMetric[] = types.filter((r) => r.k !== 'type:').map((r) => {
    const dsc = describeKey(r.k);
    const per1k = dsc.kind === 'reach' || dsc.kind === 'impressions';
    const name = dsc.label.charAt(0).toUpperCase() + dsc.label.slice(1);
    const where = dsc.setup?.location ? ` (${dsc.setup.location.toLowerCase()})` : '';
    return { key: r.k, label: name + (types.filter((x) => describeKey(x.k).label === dsc.label).length > 1 ? where : ''), unit: per1k ? '1,000 ' + dsc.label : dsc.label.replace(/s$/, '').replace(/ie$/, 'y'), per1k, spend: Number(r.spend), value: Number(r.results) };
  });
  if (Number(t.f) > 0) out.push({ key: 'follows', label: 'Instagram follows', unit: 'follow', per1k: false, spend: Number(t.fspend || 0), value: Number(t.f) });
  out.push({ key: 'link_clicks', label: 'Link clicks', unit: 'link click', per1k: false, spend: Number(t.spend || 0), value: Number(t.lc || 0) });
  out.push({ key: 'impressions', label: 'Impressions', unit: '1,000 impressions', per1k: true, spend: Number(t.spend || 0), value: Number(t.impr || 0) });
  return out;
}

export type DayNote = { headline: string; lines: string[]; flag: 'spike' | 'dip' | 'costly' | 'cheap' | null };

/**
 * Daily series for one metric plus a plain explanation for every day: how it compares with the
 * other days shown, and when it stands out, which ads and campaigns drove it, which ads started
 * or stopped that day.
 */
export async function explainSeries(accountId: string, key: string, from: string, to: string, currency: string, unitLabel = 'results') {
  const m = METRIC_SQL(key);
  const params: any[] = [accountId, from, to];
  if (!['link_clicks', 'impressions', 'follows'].includes(key)) params.push(key);
  const rows = await q(
    `SELECT d.date::text d, d.ad_id, MAX(d.ad_name) ad, MAX(d.campaign_name) campaign, MAX(d.adset_name) adset,
            COALESCE(${m.s}, 0) spend, COALESCE(${m.v}, 0) v
     FROM ad_daily d ${SETUP_JOIN} WHERE d.account_id=$1 AND d.date >= $2 AND d.date <= $3
     GROUP BY 1, 2`, params);

  const dates: string[] = [];
  for (let d = from; d <= to; d = new Date(new Date(d + 'T00:00:00Z').getTime() + 86400000).toISOString().slice(0, 10)) dates.push(d);
  const day = new Map(dates.map((d) => [d, { spend: 0, v: 0 }]));
  const ads = new Map<string, { ad: string; campaign: string; adset?: string; byDay: Map<string, { spend: number; v: number }> }>();
  for (const r of rows) {
    const s = Number(r.spend), v = Number(r.v);
    if (!s && !v) continue;
    const t = day.get(r.d);
    if (t) { t.spend += s; t.v += v; }
    if (!ads.has(r.ad_id)) ads.set(r.ad_id, { ad: r.ad, campaign: r.campaign, adset: r.adset, byDay: new Map() });
    ads.get(r.ad_id)!.byDay.set(r.d, { spend: s, v });
  }
  const series = dates.map((d) => ({ date: d, spend: day.get(d)!.spend, value: day.get(d)!.v }));
  const per1k = key === 'impressions' || ['reach', 'impressions'].includes(describeKey(key).kind);
  const money = (x: number) => `${currency} ${x >= 100 ? Math.round(x).toLocaleString('en-US') : x >= 1 ? x.toFixed(2) : x.toFixed(3)}`;
  const n = (x: number) => (x >= 10000 ? `${(x / 1000).toFixed(1)}k` : Math.round(x).toLocaleString('en-US'));
  const costOf = (spend: number, v: number) => (v > 0 ? (per1k ? (spend / v) * 1000 : spend / v) : null);
  const firstSeen = new Map<string, string>();
  for (const [id, a] of ads) firstSeen.set(id, [...a.byDay.keys()].filter((d) => (a.byDay.get(d)!.spend > 0)).sort()[0]);

  const notes: Record<string, DayNote> = {};
  for (const [i, d] of dates.entries()) {
    const others = series.filter((x) => x.date !== d && x.spend > 0);
    const me = series[i];
    const avgV = others.length ? others.reduce((t, x) => t + x.value, 0) / others.length : 0;
    const avgS = others.length ? others.reduce((t, x) => t + x.spend, 0) / others.length : 0;
    const cost = costOf(me.spend, me.value);
    const avgCost = costOf(others.reduce((t, x) => t + x.spend, 0), others.reduce((t, x) => t + x.value, 0));
    const lines: string[] = [];
    let flag: DayNote['flag'] = null;
    if (me.spend > 0 || me.value > 0) {
      if (avgV > 0 && me.value >= avgV * 1.6 && me.value - avgV >= 5) flag = 'spike';
      else if (avgV > 0 && me.value <= avgV * 0.5 && me.spend >= avgS * 0.6) flag = 'dip';
      else if (cost !== null && avgCost && cost >= avgCost * 1.5) flag = 'costly';
      else if (cost !== null && avgCost && cost <= avgCost * 0.6) flag = 'cheap';
    }
    const headline = me.spend === 0 && me.value === 0
      ? 'No delivery'
      : [`${n(me.value)} ${unitLabel} (usually ${n(avgV)} a day)`, `${money(me.spend)} spent (usually ${money(avgS)})`,
         cost !== null ? `${money(cost)} per ${per1k ? '1,000' : 'one'}${avgCost ? ` (usually ${money(avgCost)})` : ''}` : 'No results'].join('\n');
    if (flag) {
      // Which ads moved the number, compared with their own average on the other days.
      const moves = [...ads.values()].map((a) => {
        const today = a.byDay.get(d) || { spend: 0, v: 0 };
        const rest = dates.filter((x) => x !== d).map((x) => a.byDay.get(x) || { spend: 0, v: 0 });
        const avg = rest.reduce((t, x) => t + x.v, 0) / Math.max(1, rest.length);
        const avgSp = rest.reduce((t, x) => t + x.spend, 0) / Math.max(1, rest.length);
        return { a, dv: today.v - avg, ds: today.spend - avgSp, today };
      });
      const up = flag === 'spike' || flag === 'cheap';
      const drivers = moves.filter((x) => (up ? x.dv > 0 : x.dv < 0)).sort((x, y) => Math.abs(y.dv) - Math.abs(x.dv)).slice(0, 3);
      const total = Math.abs(me.value - avgV) || 1;
      for (const x of drivers) {
        if (Math.abs(x.dv) < 1) continue;
        lines.push(`${x.dv > 0 ? '+' : '−'}${n(Math.abs(x.dv))} from ad "${x.a.ad}" (${x.a.campaign}${x.a.adset ? ` › ${x.a.adset}` : ''}), ${Math.round((Math.abs(x.dv) / total) * 100)}% of the change`);
      }
      if (flag === 'costly') {
        const spenders = moves.filter((x) => x.ds > 0).sort((p, q2) => q2.ds - p.ds).slice(0, 2);
        for (const x of spenders) if (x.ds >= avgS * 0.1) lines.push(`Spend +${money(x.ds)} on "${x.a.ad}" with ${n(x.today.v)} results that day`);
      }
      const started = [...ads.entries()].filter(([id]) => firstSeen.get(id) === d && d !== dates[0]).map(([, a]) => a.ad);
      if (started.length) lines.push(`New ad${started.length > 1 ? 's' : ''} started: ${started.slice(0, 3).map((x) => `"${x}"`).join(', ')}`);
      const stopped = [...ads.values()].filter((a) => {
        const prev = dates[i - 1] ? a.byDay.get(dates[i - 1]) : null;
        return prev && prev.spend > 0 && !(a.byDay.get(d)?.spend);
      }).map((a) => a.ad);
      if (stopped.length) lines.push(`Stopped spending: ${stopped.slice(0, 3).map((x) => `"${x}"`).join(', ')}`);
      if (!lines.length) lines.push('Spread across ads; no single ad stands out.');
    }
    notes[d] = { headline, lines, flag };
  }
  return { series, notes };
}

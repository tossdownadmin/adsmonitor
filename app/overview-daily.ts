import { SETUP_JOIN, SETUP_KEY, type AccountRow } from '@/lib/accounts';
import { q } from '@/lib/db';
import { compact, fmtMoney, fmtNum, fmtUnitCost } from '@/lib/format';
import { GOAL_TITLE, type Goal } from '@/lib/goals';
import { rangeQuery, type Range } from '@/lib/range';

export const karachi = 'Asia/Karachi';
const dateForLabel = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
export const shortDate = (date: string) => dateForLabel.format(new Date(date + 'T00:00:00Z'));
export const goalLabel = (goal: Goal) => goal === 'profile' ? 'Profile visits / follows' : GOAL_TITLE[goal];
const fullNumber = (n: number) => fmtNum(n, Number.isInteger(n) ? 0 : 2);
const accountName = (r: AccountRow) => String(r.a.name || r.a.id);
const pluralResults = (r: AccountRow) => r.metric.goal === 'profile'
  ? r.metric.setup?.location === 'Facebook Page' ? 'Facebook follows' : 'Follows'
  : r.metric.units === 'reach' ? 'People reached' : r.metric.units.replace(/^./, c => c.toUpperCase());
const accountHref = (r: AccountRow, range: Range) => '/accounts/' + encodeURIComponent(r.a.id) + rangeQuery(range.custom
  ? { from: range.from, to: range.to } : { days: range.days });
const billingHref = (id: string) => 'https://business.facebook.com/billing_hub/' + (/^act_\d+$/.test(id) ? '?asset_id=' + id.slice(4) : '');
const mainObjective = (account: AccountRow): Goal => {
  const action = account.a.primary_action || account.a.primary_action_auto || '';
  return account.metric.goal === 'other' && /(?:^|[._])(?:profile_)?follows?$/.test(action) ? 'profile' : account.metric.goal;
};

type DayTotals = { spend: number; mspend: number; results: number; mrev: number };
export type DayCell = { value: string; state: 'regular' | 'empty' | 'zero' | 'expensive' | 'missing'; detail: string };
const resultCount = (r: AccountRow, value: number) => r.metric.per1k ? Math.round(value * 1000) : value;

function dailyCell(account: AccountRow, date: string, day: DayTotals | undefined, complete: boolean): DayCell {
  const cur = account.a.currency || undefined;
  if (!day) {
    return complete
      ? { state: 'empty', value: '–', detail: 'No spend recorded.' }
      : { state: 'missing', value: '?', detail: 'No data available for this day.' };
  }
  const n = resultCount(account, day.results);
  const cost = day.results > 0 && day.mspend > 0 ? day.mspend / day.results : null;
  const overNormal = cost !== null && account.normalCost > 0 && cost >= account.normalCost * 1.5;
  const state = !n && day.mspend > 0 ? 'zero' : overNormal ? 'expensive' : !n && !day.spend ? 'empty' : 'regular';
  const details = [`${fullNumber(n)} ${pluralResults(account).toLowerCase()}`, `${fmtMoney(day.spend, cur, 2)} spent`];
  if (day.spend > day.mspend + 0.01) details.push(`${fmtMoney(day.mspend, cur, 2)} spent on the main goal`);
  if (cost !== null) details.push(`${fmtUnitCost(cost, cur)} per ${account.metric.unit}`);
  if (overNormal) details.push(`50%+ above normal cost of ${fmtUnitCost(account.normalCost, cur)}`);
  if (!complete && account.a.last_sync_error) details.push(`Latest sync failed. ${shortDate(date)} data may be incomplete.`);
  return { state, value: state === 'empty' ? '–' : n >= 1000 ? compact(n) : fullNumber(n), detail: details.join(' · ') };
}

function weekMetrics(account: AccountRow, now: DayTotals, prior: DayTotals) {
  const results = resultCount(account, now.results);
  const returnFor = (totals: DayTotals) => totals.mspend > 0 ? totals.mrev / totals.mspend : null;
  const useRoas = account.metric.goal === 'sales' && (now.mrev > 0 || prior.mrev > 0);
  const roas = returnFor(now), priorRoas = returnFor(prior);
  const current = useRoas ? roas : now.results;
  const previous = useRoas ? priorRoas : prior.results;
  const change = previous > 0 && current !== null ? Math.round((current / previous - 1) * 100) : null;
  const cost = now.results > 0 && now.mspend > 0 ? now.mspend / now.results : null;
  return {
    results: results >= 10000 ? compact(results) : fullNumber(results),
    exactResults: fullNumber(results),
    resultLabel: pluralResults(account),
    cost: useRoas ? roas === null ? '—' : roas.toFixed(2) + '×' : fmtUnitCost(cost, account.a.currency),
    costLabel: useRoas ? 'ROAS' : account.metric.per1k ? 'per 1,000' : null,
    change,
    changeLabel: useRoas ? 'Return on ad spend change' : 'Result count change',
  };
}

const add = (totals: DayTotals, day: DayTotals) => {
  totals.spend += day.spend;
  totals.mspend += day.mspend;
  totals.results += day.results;
  totals.mrev += day.mrev;
  return totals;
};
const empty = (): DayTotals => ({ spend: 0, mspend: 0, results: 0, mrev: 0 });

type AdSetDay = {
  account_id: string; adset_id: string; name: string; day: string; setup_key: string; result_type: string | null;
  spend: string; results: string; follows: string; revenue: string;
};

export async function adSetEvidence(rows: AccountRow[], dates: string[]) {
  const accounts = new Map(rows.map(row => [String(row.a.id), row]));
  const out = new Map<string, Map<string, { id: string; name: string; daily: Map<string, DayTotals> }>>();
  if (!accounts.size || !dates.length) return out;
  const entries = await q<AdSetDay>(`SELECT d.account_id, d.adset_id, MAX(d.adset_name) name, d.date::text AS day,
      ${SETUP_KEY} setup_key, d.result_type, SUM(d.spend) spend, SUM(d.results) results,
      SUM(d.follows) follows, SUM(d.revenue) revenue
    FROM ad_daily d ${SETUP_JOIN}
    WHERE d.account_id = ANY($1::text[]) AND d.date BETWEEN $2::date AND $3::date AND d.adset_id IS NOT NULL
    GROUP BY d.account_id, d.adset_id, d.date, 5, d.result_type`, [[...accounts.keys()], dates[0], dates.at(-1)]);
  for (const entry of entries) {
    const account = accounts.get(entry.account_id)!;
    const manual = account.a.primary_action;
    if (manual ? entry.result_type && entry.result_type !== manual : account.mainSetupKey && entry.setup_key !== account.mainSetupKey) continue;
    if (!out.has(entry.account_id)) out.set(entry.account_id, new Map());
    const adSets = out.get(entry.account_id)!;
    if (!adSets.has(entry.adset_id)) adSets.set(entry.adset_id, { id: entry.adset_id, name: entry.name || 'Unnamed ad set', daily: new Map() });
    const daily = adSets.get(entry.adset_id)!.daily;
    const spend = Number(entry.spend);
    const results = account.metric.goal === 'profile' ? Number(entry.follows)
      : Number(entry.results) / (account.metric.per1k ? 1000 : 1);
    daily.set(entry.day, add(daily.get(entry.day) ?? empty(), { spend, mspend: spend, results, mrev: Number(entry.revenue) }));
  }
  return out;
}

export function overviewRows(rows: AccountRow[], dates: string[], range: Range, evidence: Awaited<ReturnType<typeof adSetEvidence>>) {
  return rows.map(r => {
    const name = accountName(r);
    const blocked = r.health.kind === 'blocked';
    const billing = r.a.account_status === 3;
    const lastSync = r.a.last_synced_at ? new Date(r.a.last_synced_at) : null;
    const syncDay = lastSync && Number.isFinite(lastSync.getTime()) ? lastSync.toISOString().slice(0, 10) : '';
    const successfulThrough = r.a.last_sync_error ? '' : syncDay;
    const comparisonEnd = dates.at(-1);
    const recorded = [...r.daily.keys()].sort();
    const firstRecorded = recorded[0];
    const historyDate = r.a.history_from ? new Date(r.a.history_from) : null;
    const historyFrom = historyDate && Number.isFinite(historyDate.getTime()) ? historyDate.toISOString().slice(0, 10) : firstRecorded;
    const covered = (date: string) => date < successfulThrough && Boolean(historyFrom && historyFrom <= date);
    const lastSpent = recorded.findLast(date => date <= comparisonEnd && r.daily.get(date).spend > 0);
    const offSince = lastSpent && successfulThrough > comparisonEnd && lastSpent < comparisonEnd
      ? new Date(Date.parse(lastSpent) + 86400000).toISOString().slice(0, 10) : null;
    const daysOff = offSince && Math.round((Date.parse(comparisonEnd) - Date.parse(lastSpent)) / 86400000);
    const priorSpendDays = dates.slice(0, 7).map(date => r.daily.get(date)).filter(day => day?.mspend > 0);
    const priorAverage = priorSpendDays.length ? resultCount(r, priorSpendDays.reduce((sum, day) => sum + day.results, 0) / priorSpendDays.length) : 0;

    const href = accountHref(r, range);
    const adSets = Array.from(evidence.get(r.a.id)?.values() ?? [], adSet => {
      const totals = (week: string[]) => week.reduce((t, date) => add(t, adSet.daily.get(date) || empty()), empty());
      const now = totals(dates.slice(-7)), prior = totals(dates.slice(0, 7));
      return {
        id: adSet.id, name: adSet.name, spend: now.mspend + prior.mspend,
        share: r.w1.mspend > 0 ? Math.round(now.mspend / r.w1.mspend * 100) : null,
        cells: dates.map(date => dailyCell(r, date, adSet.daily.get(date), covered(date))),
        metrics: weekMetrics(r, now, prior),
      };
    }).filter(adSet => adSet.spend > 0).sort((a, b) => b.spend - a.spend || a.name.localeCompare(b.name));
    return {
      id: String(r.a.id), name, href, goal: mainObjective(r), goalLabel: pluralResults(r),
      billingHref: billing ? billingHref(r.a.id) : null,
      blocked, billing, daysOff, offSince: offSince ? shortDate(offSince) : null, priorAverage,
      monitored: !!r.a.enabled, active: r.active, syncFailed: !!r.a.last_sync_error,
      score: r.health.kind === 'scored' && r.a.enabled && r.active && !r.a.last_sync_error ? r.health.score : null,
      band: !r.a.enabled ? 'early' : r.a.last_sync_error || blocked ? 'risk' : r.health.kind === 'early' ? 'early' : r.health.band,
      health: !r.a.enabled ? 'Not monitored' : r.a.last_sync_error ? 'Sync failed' : r.health.label,
      reason: !r.a.enabled ? null : billing ? 'Unpaid balance' : r.health.reasons[0],
      reasons: r.a.enabled ? r.health.reasons : [],
      cells: dates.map(date => dailyCell(r, date, r.daily.get(date), covered(date))),
      metrics: weekMetrics(r, r.w1, r.w0),
      adSets,
    };
  }).sort((a, b) => Number(b.monitored) - Number(a.monitored) || Number(b.blocked) - Number(a.blocked)
    || Number(a.band === 'early') - Number(b.band === 'early')
    || (a.score ?? 0) - (b.score ?? 0) || a.name.localeCompare(b.name));
}

export type DailyRow = ReturnType<typeof overviewRows>[number];

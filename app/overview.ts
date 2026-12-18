import type { AccountRow } from '@/lib/accounts';
import { fmtNum, fmtUnitCost, fmtMoney, compact, RULE_LABEL } from '@/lib/format';
import { ACCOUNT_STATUS } from '@/lib/meta';
import { HEALTH } from '@/lib/rules-config';
import { rangeQuery, type Range } from '@/lib/range';

export type UrgentAlert = {
  id: string;
  account_id: string;
  severity: 'critical' | 'high';
  rule: string;
  entity_name: string | null;
  title: string;
  recent_roas: string | null;
  baseline_roas: string | null;
  recent_results: string | null;
  baseline_results: string | null;
};

export type Priority = {
  key: string;
  tone: 'blocked' | 'review' | 'watch';
  icon: 'card' | 'warning' | 'fall' | 'eye' | 'sync';
  title: string;
  summary: string;
  action: string;
  owner: string;
  next: string;
  links: { label: string; href: string }[];
  comparison?: [string, string, string][];
};

export const countLabel = (n: number, label: string) => `${n} ${label}${n === 1 ? '' : 's'}`;
const nameOf = (r: AccountRow): string => r.a.name || r.a.id;
const byName = (a: AccountRow, b: AccountRow) => nameOf(a).localeCompare(nameOf(b), 'en', { sensitivity: 'base', numeric: true });
const blocked = (r: AccountRow) => [2, 3, 101, 202].includes(r.a.account_status);
const statusIssue = (r: AccountRow) => !!r.a.account_status && r.a.account_status !== 1;
const accountPath = (r: AccountRow, range: Range) =>
  '/accounts/' + encodeURIComponent(r.a.id) + rangeQuery(range.custom ? { from: range.from, to: range.to } : { days: range.days });
const alertPath = (r: AccountRow) => '/alerts?account=' + encodeURIComponent(r.a.id);

function resultName(r: AccountRow) {
  if (r.metric.goal === 'profile') {
    if (r.metric.setup?.location === 'Facebook Page') return 'Facebook follows';
    if (!r.metric.setup || r.metric.setup.location === 'Instagram profile') return 'Instagram follows';
  }
  return r.metric.units === 'reach' ? 'people reached' : r.metric.units;
}

function units(r: AccountRow, n: number) {
  const value = r.metric.per1k ? Math.round(n * 1000) : n;
  const label = resultName(r);
  const single = label === 'people reached' ? 'person reached' : label.endsWith('ies') ? label.slice(0, -3) + 'y' : label.replace(/s$/, '');
  return `${fmtNum(value)} ${value === 1 ? single : label}`;
}

function comparisonReason(r: AccountRow) {
  if (!r.w1.spend) return 'No spend';
  if (!r.w1.mspend) return 'No spend on goal';
  if (!r.w1.results) return 'No results';
  if (!r.w0.mspend) return 'No prior spend';
  if (!r.w0.results) return 'No prior results';
  return 'No prior cost';
}

function statusOf(r: AccountRow) {
  if (!r.a.enabled) return 'Not monitored';
  if (r.a.last_sync_error) return 'Sync failed';
  if (blocked(r)) return 'Blocked';
  if (statusIssue(r) || r.open.critical || r.open.high) return 'Review';
  if (!r.active) return 'No spend';
  return r.health.band === 'healthy' ? 'Running' : 'Watch';
}

function rowDetail(r: AccountRow, urgent?: UrgentAlert) {
  if (!r.a.enabled) return 'Monitoring is off. The figures reflect the last available data.';
  if (r.a.last_sync_error) return 'The latest sync failed. Check the connection before relying on these figures.';
  if (r.a.account_status === 3) return 'Meta reports an unpaid balance. Check billing before reviewing performance.';
  if (statusIssue(r)) return `Meta account status · ${ACCOUNT_STATUS[r.a.account_status] || 'Check account status in Meta'}`;
  if (urgent) return [urgent.entity_name, urgent.title].filter(Boolean).join(' · ');
  if (!r.active) return 'No spend in the last 7 days. Confirm whether this was planned.';
  if (r.health.band !== 'healthy' && r.health.reasons.length) {
    const reason = r.health.reasons[0].replace(/^−\d+ /, '');
    return 'Latest weekly check · ' + reason;
  }
  return 'This account spent in the last 7 days.';
}

export type DayState = 'ok' | 'warn' | 'bad' | 'low' | 'off';
const dayName = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });

/**
 * One bar per day, status-page style: height = that day's spend, colour = how that day went for the
 * account's main goal, against its own normal cost over the days shown.
 *   ok   = results at a normal cost        warn = results, but 50%+ above normal cost
 *   bad  = spent 1.5× a normal result's cost with nothing back
 *   low  = spent a little, no result yet (too little to judge)      off = no spend
 */
function dayStrip(r: AccountRow, range: Range) {
  const n = Math.min(30, Math.max(14, range.days));
  const end = new Date(range.to + 'T00:00:00Z').getTime();
  const dates = Array.from({ length: n }, (_, i) => new Date(end - (n - 1 - i) * 86400000).toISOString().slice(0, 10));
  const cur = r.a.currency;
  const days = dates.map(d => ({ d, ...(r.daily.get(d) || { spend: 0, mspend: 0, results: 0 }) }));
  const withResults = days.filter(x => x.results > 0 && x.mspend > 0);
  const normal = withResults.length
    ? withResults.reduce((t, x) => t + x.mspend, 0) / withResults.reduce((t, x) => t + x.results, 0) : null;
  const max = Math.max(...days.map(x => x.spend), 0);
  const per1k = r.metric.per1k;
  // Daily results for per-1,000 goals are already in thousands, so this is already the cost per 1,000.
  const costTxt = (c: number) => fmtUnitCost(c, cur) + (per1k ? ' per 1,000' : '');
  const bars = days.map(x => {
    const cost = x.results > 0 ? x.mspend / x.results : null;
    const state: DayState = !x.spend ? 'off'
      : cost !== null ? (normal && cost >= normal * 1.5 ? 'warn' : 'ok')
      : normal && x.mspend >= normal * 1.5 ? 'bad' : !normal && x.mspend > 0 ? 'bad' : 'low';
    const when = dayName.format(new Date(x.d + 'T00:00:00Z'));
    const what = state === 'off' ? 'no spend'
      : `${fmtMoney(x.spend, cur, 2)} spent, ${units(r, x.results)}`
        + (cost !== null ? ` at ${costTxt(cost)}${normal ? ` (normal ${costTxt(normal)})` : ''}` : state === 'bad' ? ' — nothing back' : ' — too little spend to judge');
    return { d: x.d, state, h: max ? Math.max(0.14, x.spend / max) : 0, label: `${when}: ${what}` };
  });
  const spent = bars.filter(b => b.state !== 'off');
  const good = bars.filter(b => b.state === 'ok' || b.state === 'low').length;
  return {
    bars, normal: normal === null ? null : costTxt(normal),
    summary: !spent.length ? `No spend in the last ${n} days` : `${good} of ${spent.length} days with spend went normally`,
    problems: bars.filter(b => b.state === 'bad' || b.state === 'warn').map(b => ({ state: b.state, label: b.label })),
  };
}

// Send only display fields to the interactive table. Sync errors, settings and raw alerts stay server-side.
function accountSummary(r: AccountRow, range: Range, urgent?: UrgentAlert) {
  const name = nameOf(r);
  const cur = r.a.currency;
  const unknown = !r.metric.setup && !r.a.primary_action && !r.a.primary_action_auto && r.metric.units === 'results';
  const cost = r.cpa === null ? null : fmtUnitCost(r.cpa, cur);
  const change = r.chg === null || !Number.isFinite(r.chg) ? null : Math.round(r.chg * 100);
  const reason = !r.a.enabled && !r.w1.spend ? 'No data' : unknown && !r.w1.results && r.w1.spend ? 'No goal' : comparisonReason(r);
  const mainSpend = r.w1.mspend !== r.w1.spend
    && Math.abs(r.w1.mspend - r.w1.spend) >= 0.01 ? fmtMoney(r.w1.mspend, cur, 2) : null;
  return {
    id: String(r.a.id), name, href: accountPath(r, range),
    initials: name.trim().split(/\s+/).slice(0, 2).map(word => word.charAt(0)).join('').toUpperCase(),
    status: statusOf(r), detail: rowDetail(r, urgent), alerts: r.nOpen,
    alertsHref: r.active ? alertPath(r) : null,
    result: !r.w1.spend && !r.w1.results ? reason : unknown && !r.w1.results ? 'Goal unconfirmed' : units(r, r.w1.results),
    spend: !r.a.enabled && !r.w1.spend ? '—' : r.w1.spend ? compact(r.w1.spend, cur) : fmtMoney(0, cur),
    exactSpend: fmtMoney(r.w1.spend, cur, 2), mainSpend,
    cost, per1k: r.metric.per1k, change,
    comparison: change === null ? reason : change === 0 ? 'Unchanged' : `${Math.abs(change)}% ${change < 0 ? 'lower' : 'higher'}`,
    previousCost: r.w0.results && r.w0.mspend ? fmtUnitCost(r.w0.mspend / r.w0.results, cur) : null,
    unit: r.metric.unit,
    judged: 'Judged on ' + (r.metric.per1k ? 'cost per 1,000 ' + resultName(r) : resultName(r)),
    results: !r.w1.spend && !r.w1.results ? null : units(r, r.w1.results),
    change_words: change === null ? null : change === 0 ? 'same cost as before' : `${Math.abs(change)}% ${change < 0 ? 'cheaper' : 'more expensive'}`,
    strip: dayStrip(r, range),
    group: statusOf(r) === 'Running' ? 'ok' : ['No spend', 'Not monitored'].includes(statusOf(r)) ? 'idle' : 'attention',
    rank: ['Blocked', 'Sync failed', 'Review', 'Watch'].indexOf(statusOf(r)),
    spendValue: r.w1.spend,
  };
}

export type AccountSummary = ReturnType<typeof accountSummary>;

function alertPriority(r: AccountRow, alert: UrgentAlert, range: Range): Priority {
  const before = Number(alert.baseline_roas), after = Number(alert.recent_roas);
  const roas = alert.rule === 'roas_drop' && before > 0 && alert.recent_roas != null && after >= 0 && after < before;
  const tracking = ['pixel_stale', 'pixel_event_drop', 'orders_gap', 'crm_feed_stale'].includes(alert.rule);
  const comparison: Priority['comparison'] = [];
  let summary = alert.title;
  if (roas) {
    const currency = r.a.currency;
    const per = currency === 'PKR' ? 'rupee' : ['USD', 'CAD', 'AUD'].includes(currency) ? 'dollar' : currency + ' 1';
    summary = currency
      ? `${fmtMoney(after, currency, 2)} returned per ${per} spent, down from ${fmtMoney(before, currency, 2)}.`
      : `Return on ad spend fell from ${before.toFixed(2)}× to ${after.toFixed(2)}×.`;
    if (alert.baseline_results != null && alert.recent_results != null) {
      comparison.push(['Campaign results', fmtNum(alert.baseline_results), fmtNum(alert.recent_results)]);
    }
    comparison.push(['Return on ad spend', before.toFixed(2) + '×', after.toFixed(2) + '×']);
  }
  return {
    key: 'alert-' + alert.id, tone: 'review', icon: roas ? 'fall' : 'warning',
    title: nameOf(r) + ' · ' + (roas ? `Campaign return fell ${Math.round((1 - after / before) * 100)}%` : RULE_LABEL[alert.rule] || 'Review delivery'),
    summary: [alert.entity_name !== nameOf(r) && alert.entity_name, summary].filter(Boolean).join(' · '),
    action: roas ? 'Check revenue' : tracking ? 'Check tracking' : 'Review alert',
    owner: 'Media buyer',
    next: roas ? 'Compare reported order values with checkout records. Check the amounts and currency sent to Meta before drawing conclusions about ad performance.'
      : tracking ? 'Compare the latest event activity in Meta with your own records. Check when the tracking change started.'
      : 'Review the affected campaign and the evidence in the alert before taking action.',
    comparison,
    links: r.active ? [{ label: 'Open alert', href: alertPath(r) + '&id=' + encodeURIComponent(alert.id) }]
      : [{ label: 'Open account', href: accountPath(r, range) }],
  };
}

// The health check always compares complete weeks. The table's date picker must not redefine a priority.
function weeklyPriority(r: AccountRow, week: Range, range: Range): Priority {
  let current = 0, previous = 0, spend = 0, priorSpend = 0;
  for (const [date, day] of r.daily) {
    if (date >= week.from && date <= week.to) { current += day.results; spend += day.mspend; }
    if (date >= week.pfrom && date <= week.pto) { previous += day.results; priorSpend += day.mspend; }
  }
  const fewer = previous > 0 && current <= previous * HEALTH.collapseShare && spend >= priorSpend * HEALTH.spendHeldShare;
  const label = resultName(r);
  const noResults = current === 0 && spend > 0;
  const reason = r.health.reasons[0]?.replace(/^−\d+ /, '') || 'Compare this week’s results with the previous week.';
  return {
    key: 'week-' + r.a.id, tone: 'watch', icon: 'eye',
    title: nameOf(r) + ' · ' + (noResults ? 'No ' + label : fewer ? 'Fewer ' + label : 'Check weekly performance'),
    summary: noResults ? `${fmtMoney(spend, r.a.currency, 2)} spent on this goal in the last 7 days with no results.`
      : fewer ? `${units(r, current)} this week, down from ${fmtNum(previous * (r.metric.per1k ? 1000 : 1))} the week before.` : reason,
    action: 'Compare weeks', owner: 'Ads executive',
    next: fewer && previous <= 2 && !r.metric.per1k
      ? 'A single result can change this comparison considerably. Check the next few days before escalating.'
      : 'Compare spend and results for the main goal. Check which campaigns account for the change.',
    comparison: [
      [label[0].toUpperCase() + label.slice(1), fmtNum(previous * (r.metric.per1k ? 1000 : 1)), fmtNum(current * (r.metric.per1k ? 1000 : 1))],
      ['Spend on goal', fmtMoney(priorSpend, r.a.currency, 2), fmtMoney(spend, r.a.currency, 2)],
    ],
    links: [{ label: 'Open account', href: accountPath(r, range) }],
  };
}

export function overviewData(rows: AccountRow[], alerts: UrgentAlert[], week: Range, range: Range, view: string) {
  const ordered = [...rows].sort(byName);
  const monitored = ordered.filter(r => r.a.enabled);
  const active = monitored.filter(r => r.active);
  const urgent = new Map(alerts.map(alert => [alert.account_id, alert]));
  const priorities: Priority[] = [];
  const failed: AccountRow[] = [], billing: AccountRow[] = [], limited: AccountRow[] = [];
  const critical: Priority[] = [], high: Priority[] = [], watch: Priority[] = [];
  for (const r of monitored) {
    const alert = urgent.get(r.a.id);
    if (r.a.last_sync_error) failed.push(r);
    else if (r.a.account_status === 3) billing.push(r);
    else if (statusIssue(r) && (r.active || alert)) limited.push(r);
    else if (alert) (alert.severity === 'critical' ? critical : high).push(alertPriority(r, alert, range));
    else if (r.active && r.health.band !== 'healthy') watch.push(weeklyPriority(r, week, range));
  }

  function group(accounts: AccountRow[], item: Omit<Priority, 'summary' | 'links'>) {
    if (!accounts.length) return;
    const names = accounts.slice(0, 3).map(nameOf).join(', ');
    priorities.push({ ...item, summary: names + (accounts.length > 3 ? ` and ${accounts.length - 3} more` : ''),
      links: accounts.map(r => ({ label: nameOf(r), href: accountPath(r, range) })) });
  }
  group(billing, {
    key: 'billing', tone: 'blocked', icon: 'card', action: 'Check billing', owner: 'Account manager',
    title: billing.length === 1 ? 'An unpaid balance is blocking 1 account' : `Unpaid balances are blocking ${countLabel(billing.length, 'account')}`,
    next: 'Confirm outstanding balances with the clients, then verify that delivery resumes after payment.',
  });
  group(limited, {
    key: 'delivery', tone: 'blocked', icon: 'warning', action: 'Check status', owner: 'Account manager',
    title: `Check delivery on ${countLabel(limited.length, 'account')}`,
    next: 'Check the account status in Meta and confirm whether the interruption was planned.',
  });
  group(failed, {
    key: 'sync', tone: 'review', icon: 'sync', action: 'Check sync', owner: 'Account manager',
    title: `Sync failed for ${countLabel(failed.length, 'account')}`,
    next: 'These figures may be out of date. Check account access and retry the sync before reviewing performance.',
  });
  priorities.push(...critical, ...high, ...watch);
  const visible = view === 'all' ? ordered : view === 'active' ? active : monitored;
  return {
    priorities, priorityCount: failed.length + billing.length + limited.length + critical.length + high.length + watch.length,
    connected: ordered.length, monitored: monitored.length, active: active.length,
    accounts: visible.map(r => accountSummary(r, range, urgent.get(r.a.id))),
  };
}

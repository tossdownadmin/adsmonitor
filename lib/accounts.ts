// One place that computes each account's 14-day picture and health score.
// Used by the overview, the daily brief and the health history recorded after every sync.
import { q } from './db';
import { accountHealth, Health } from './health';
import { goalOf, type Goal } from './goals';
import { HEALTH } from './rules-config';
import { resultLabel } from './meta';

/**
 * "Active" everywhere in the app: monitored and spent something in the last 7 days.
 * An account that was blocked yesterday (unpaid, disabled) still counts, so its critical alert is seen.
 */
/** SQL condition: row belongs to the account's main result type (alias d = ad_daily, a = accounts). */
export const MAIN_RESULT = `(d.result_type IS NULL OR d.result_type = COALESCE(a.primary_action, a.primary_action_auto) OR COALESCE(a.primary_action, a.primary_action_auto) IS NULL)`;

export const ACTIVE_ACCOUNT_IDS = `SELECT a.id FROM accounts a WHERE a.enabled AND EXISTS (
  SELECT 1 FROM ad_daily d WHERE d.account_id = a.id AND d.spend > 0 AND d.date > (SELECT MAX(date) FROM ad_daily) - 7)`;

export type AccountRow = {
  a: any;
  days: string[];
  daily: Map<string, { spend: number; mspend: number; results: number }>;
  base: number | null; // average cost over the days shown
  w1: { spend: number; mspend: number; results: number }; // selected period (default last 7 days)
  w0: { spend: number; mspend: number; results: number }; // previous period of equal length
  cpa: number | null;
  chg: number | null;
  open: Record<string, number>;
  nOpen: number;
  health: Health;
  active: boolean;
  /** What the account is judged on. "results" in daily/w1/w0 hold this unit, not always Meta's results. */
  metric: { goal: Goal; unit: string; units: string; per1k: boolean };
};

/**
 * The yardstick per goal. Conversions: cost per result. Profile visits: cost per follow (follower
 * growth is the point). Awareness: cost per 1,000 impressions. Engagement: cost per engagement.
 */
function metricFor(goal: Goal, type: string | null) {
  if (goal === 'profile') return { goal, unit: 'follow', units: 'follows', per1k: false };
  if (goal === 'awareness') return { goal, unit: '1,000 impressions', units: 'impressions', per1k: true };
  if (goal === 'engagement') return { goal, unit: 'engagement', units: 'engagements', per1k: false };
  const l = resultLabel(type);
  return { goal, unit: l.replace(/s$/, ''), units: l, per1k: false };
}

/**
 * One row per account. Health and "active" always describe now (last 7 complete days vs the 7 before).
 * When a range is given, days/w1/w0/cpa/chg describe that period and the previous period of equal length.
 */
export async function accountRows(range?: { from: string; to: string; pfrom: string; pto: string }): Promise<AccountRow[]> {
  const [{ maxd } = { maxd: null }] = await q(`SELECT MAX(date)::text maxd FROM ad_daily`);
  const shift = (d: string, n: number) => new Date(new Date(d + 'T00:00:00Z').getTime() + n * 86400000).toISOString().slice(0, 10);
  const span = (from: string, to: string) => {
    const out: string[] = [];
    for (let d = from; d <= to; d = shift(d, 1)) out.push(d);
    return out;
  };
  const now7 = maxd ? span(shift(maxd, -6), maxd) : [];
  const prev7 = maxd ? span(shift(maxd, -13), shift(maxd, -7)) : [];
  const per = range ? span(range.from, range.to) : now7;
  const perPrev = range ? span(range.pfrom, range.pto) : prev7;
  // Squares on the overview: the chosen period, at least 14 days for context, at most 62.
  const days = (() => {
    const end = range ? range.to : maxd;
    if (!end) return [] as string[];
    const n = Math.min(62, Math.max(14, per.length));
    return span(shift(end, -(n - 1)), end);
  })();
  const earliest = [prev7[0], perPrev[0], days[0]].filter(Boolean).sort()[0];

  const [accounts, alertCounts, daily] = await Promise.all([
    q(`SELECT * FROM accounts`),
    q(`SELECT account_id, severity, COUNT(*) n FROM alerts WHERE status='open' GROUP BY 1, 2`),
    maxd && earliest
      // spend = all campaigns; mspend/results = only campaigns optimising for the account's main result,
      // so e.g. a profile-visits campaign never mixes into the purchase cost per result.
      ? q(`SELECT d.account_id, d.date::text d, SUM(d.spend) spend,
             SUM(d.spend) FILTER (WHERE ${MAIN_RESULT}) mspend, SUM(d.results) FILTER (WHERE ${MAIN_RESULT}) results,
             SUM(d.impressions) FILTER (WHERE ${MAIN_RESULT}) mimpr, SUM(d.follows) FILTER (WHERE ${MAIN_RESULT}) mfollows,
             SUM(d.engagements) FILTER (WHERE ${MAIN_RESULT}) meng
           FROM ad_daily d JOIN accounts a ON a.id = d.account_id
           WHERE d.date >= $1::date GROUP BY d.account_id, d.date`, [earliest])
      : Promise.resolve([] as any[]),
  ]);
  const goals = new Map(accounts.map((a) => {
    const type = a.primary_action || a.primary_action_auto || null;
    return [a.id, metricFor(goalOf(type), type)];
  }));
  const byAcct = new Map<string, Map<string, { spend: number; mspend: number; results: number }>>();
  for (const r of daily) {
    if (!byAcct.has(r.account_id)) byAcct.set(r.account_id, new Map());
    const g = goals.get(r.account_id)?.goal;
    // "results" = the unit this account is judged on.
    const units = g === 'profile' ? Number(r.mfollows || 0)
      : g === 'awareness' ? Number(r.mimpr || 0) / 1000
      : g === 'engagement' ? Number(r.meng || 0)
      : Number(r.results || 0);
    byAcct.get(r.account_id)!.set(r.d, { spend: Number(r.spend), mspend: Number(r.mspend || 0), results: units });
  }
  const open = new Map<string, Record<string, number>>();
  for (const r of alertCounts) {
    const o = open.get(r.account_id) || { critical: 0, high: 0, medium: 0, low: 0 };
    o[r.severity] = Number(r.n);
    open.set(r.account_id, o);
  }

  return accounts.map((a) => {
    const m = byAcct.get(a.id) || new Map();
    const sum = (list: string[]) =>
      list.reduce((t, d) => {
        const v = m.get(d);
        return v ? { spend: t.spend + v.spend, mspend: t.mspend + v.mspend, results: t.results + v.results } : t;
      }, { spend: 0, mspend: 0, results: 0 });
    const shown = sum(days), w1 = sum(per), w0 = sum(perPrev), n1 = sum(now7), n0 = sum(prev7);
    const all = sum([...prev7, ...now7]);
    const cpa = w1.results > 0 ? w1.mspend / w1.results : null;
    const cpaPrev = w0.results > 0 ? w0.mspend / w0.results : null;
    const chg = cpa !== null && cpaPrev ? cpa / cpaPrev - 1 : null;
    // Health always uses this week vs last week, whatever period is on screen.
    const nowCpa = n1.results > 0 ? n1.mspend / n1.results : null;
    const nowPrevCpa = n0.results > 0 ? n0.mspend / n0.results : null;
    const nowChg = nowCpa !== null && nowPrevCpa ? nowCpa / nowPrevCpa - 1 : null;
    const o = open.get(a.id) || { critical: 0, high: 0, medium: 0, low: 0 };
    const met = goals.get(a.id);
    const target = met && ['sales', 'leads', 'messages', 'app', 'other'].includes(met.goal) && a.target_cpa ? Number(a.target_cpa) : null;
    const health = accountHealth({
      account_status: a.account_status, last_sync_error: a.last_sync_error, open: o as any,
      spend: n1.mspend, units: n1.results, prevSpend: n0.mspend, prevUnits: n0.results,
      unitName: met?.units || 'results', costChange: nowChg,
      costVsTarget: nowCpa !== null && target ? nowCpa / target - 1 : null,
      // Too little goal spend to judge: under two average days of it (or the account's own setting).
      minSpend: a.min_spend ? Number(a.min_spend) : Math.max((all.mspend / 14) * HEALTH.minSpendDays, 0.01),
    });
    const active = !!a.enabled && n1.spend > 0;
    return {
      a, days, daily: m, base: shown.results > 0 ? shown.mspend / shown.results : null, w1, w0, cpa, chg,
      open: o, nOpen: o.critical + o.high + o.medium + o.low, health, active,
      metric: goals.get(a.id) || metricFor('other', null),
    };
  });
}

/** Store today's score per active account so the brief can say who got worse. */
export async function recordHealth(rows: AccountRow[]) {
  const act = rows.filter((r) => r.active);
  if (!act.length) return;
  await q(
    `INSERT INTO health_history (account_id, day, score, band, reasons)
     SELECT * FROM unnest($1::text[], $2::date[], $3::int[], $4::text[], $5::jsonb[])
     ON CONFLICT (account_id, day) DO UPDATE SET score=EXCLUDED.score, band=EXCLUDED.band, reasons=EXCLUDED.reasons`,
    [act.map((r) => r.a.id), act.map(() => new Date().toISOString().slice(0, 10)), act.map((r) => r.health.score),
      act.map((r) => r.health.band), act.map((r) => JSON.stringify(r.health.reasons))],
  );
}

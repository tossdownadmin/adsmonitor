// One place that computes each account's 14-day picture and health score.
// Used by the overview, the daily brief and the health history recorded after every sync.
import { q } from './db';
import { accountHealth, Health } from './health';
import { goalOf, type Goal } from './goals';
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
  base: number | null; // 14-day CPA
  w1: { spend: number; mspend: number; results: number }; // last 7 days
  w0: { spend: number; mspend: number; results: number }; // 7 days before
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

export async function accountRows(): Promise<AccountRow[]> {
  const [{ maxd } = { maxd: null }] = await q(`SELECT MAX(date)::text maxd FROM ad_daily`);
  const days: string[] = [];
  if (maxd) for (let i = 13; i >= 0; i--) days.push(new Date(new Date(maxd + 'T00:00:00Z').getTime() - i * 86400000).toISOString().slice(0, 10));

  const [accounts, alertCounts, daily] = await Promise.all([
    q(`SELECT * FROM accounts`),
    q(`SELECT account_id, severity, COUNT(*) n FROM alerts WHERE status='open' GROUP BY 1, 2`),
    maxd
      // spend = all campaigns; mspend/results = only campaigns optimising for the account's main result,
      // so e.g. a profile-visits campaign never mixes into the purchase cost per result.
      ? q(`SELECT d.account_id, d.date::text d, SUM(d.spend) spend,
             SUM(d.spend) FILTER (WHERE ${MAIN_RESULT}) mspend, SUM(d.results) FILTER (WHERE ${MAIN_RESULT}) results,
             SUM(d.impressions) FILTER (WHERE ${MAIN_RESULT}) mimpr, SUM(d.follows) FILTER (WHERE ${MAIN_RESULT}) mfollows,
             SUM(d.engagements) FILTER (WHERE ${MAIN_RESULT}) meng
           FROM ad_daily d JOIN accounts a ON a.id = d.account_id
           WHERE d.date > $1::date - 14 GROUP BY d.account_id, d.date`, [maxd])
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
    const sum = (from: number, to: number) =>
      days.slice(from, to).reduce((t, d) => {
        const v = m.get(d);
        return v ? { spend: t.spend + v.spend, mspend: t.mspend + v.mspend, results: t.results + v.results } : t;
      }, { spend: 0, mspend: 0, results: 0 });
    const all = sum(0, 14), w1 = sum(7, 14), w0 = sum(0, 7), r3 = sum(11, 14), before = sum(0, 11);
    const cpa = w1.results > 0 ? w1.mspend / w1.results : null;
    const cpaPrev = w0.results > 0 ? w0.mspend / w0.results : null;
    const chg = cpa !== null && cpaPrev ? cpa / cpaPrev - 1 : null;
    const o = open.get(a.id) || { critical: 0, high: 0, medium: 0, low: 0 };
    const health = accountHealth({
      account_status: a.account_status, last_sync_error: a.last_sync_error, open: o as any,
      // Follows are sparse, so a quiet 3 days isn't "no results" for a profile-visits account.
      cpaChange: chg, spend3d: r3.mspend, results3d: r3.results,
      resultsPrior: goals.get(a.id)?.goal === 'profile' ? 0 : before.results,
    });
    const active = !!a.enabled && w1.spend > 0;
    return {
      a, days, daily: m, base: all.results > 0 ? all.mspend / all.results : null, w1, w0, cpa, chg,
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

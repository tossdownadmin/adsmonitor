// One place that computes each account's 14-day picture and health score.
// Used by the overview, the daily brief and the health history recorded after every sync.
import { q } from './db';
import { accountHealth, Health } from './health';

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
};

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
             SUM(d.spend) FILTER (WHERE ${MAIN_RESULT}) mspend, SUM(d.results) FILTER (WHERE ${MAIN_RESULT}) results
           FROM ad_daily d JOIN accounts a ON a.id = d.account_id
           WHERE d.date > $1::date - 14 GROUP BY d.account_id, d.date`, [maxd])
      : Promise.resolve([] as any[]),
  ]);
  const byAcct = new Map<string, Map<string, { spend: number; mspend: number; results: number }>>();
  for (const r of daily) {
    if (!byAcct.has(r.account_id)) byAcct.set(r.account_id, new Map());
    byAcct.get(r.account_id)!.set(r.d, { spend: Number(r.spend), mspend: Number(r.mspend || 0), results: Number(r.results || 0) });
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
      cpaChange: chg, spend3d: r3.mspend, results3d: r3.results, resultsPrior: before.results,
    });
    const active = !!a.enabled && w1.spend > 0;
    return {
      a, days, daily: m, base: all.results > 0 ? all.mspend / all.results : null, w1, w0, cpa, chg,
      open: o, nOpen: o.critical + o.high + o.medium + o.low, health, active,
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

// One place that computes each account's 14-day picture and health score.
// Used by the overview, the daily brief and the health history recorded after every sync.
import { q } from './db';
import { accountHealth, Health } from './health';

/**
 * "Active" everywhere in the app: monitored and spent something in the last 7 days.
 * An account that was blocked yesterday (unpaid, disabled) still counts, so its critical alert is seen.
 */
export const ACTIVE_ACCOUNT_IDS = `SELECT a.id FROM accounts a WHERE a.enabled AND EXISTS (
  SELECT 1 FROM ad_daily d WHERE d.account_id = a.id AND d.spend > 0 AND d.date > (SELECT MAX(date) FROM ad_daily) - 7)`;

export type AccountRow = {
  a: any;
  days: string[];
  daily: Map<string, { spend: number; results: number }>;
  base: number | null; // 14-day CPA
  w1: { spend: number; results: number }; // last 7 days
  w0: { spend: number; results: number }; // 7 days before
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
      ? q(`SELECT account_id, date::text d, SUM(spend) spend, SUM(results) results FROM ad_daily
           WHERE date > $1::date - 14 GROUP BY account_id, date`, [maxd])
      : Promise.resolve([] as any[]),
  ]);
  const byAcct = new Map<string, Map<string, { spend: number; results: number }>>();
  for (const r of daily) {
    if (!byAcct.has(r.account_id)) byAcct.set(r.account_id, new Map());
    byAcct.get(r.account_id)!.set(r.d, { spend: Number(r.spend), results: Number(r.results) });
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
        return v ? { spend: t.spend + v.spend, results: t.results + v.results } : t;
      }, { spend: 0, results: 0 });
    const all = sum(0, 14), w1 = sum(7, 14), w0 = sum(0, 7), r3 = sum(11, 14), before = sum(0, 11);
    const cpa = w1.results > 0 ? w1.spend / w1.results : null;
    const cpaPrev = w0.results > 0 ? w0.spend / w0.results : null;
    const chg = cpa !== null && cpaPrev ? cpa / cpaPrev - 1 : null;
    const o = open.get(a.id) || { critical: 0, high: 0, medium: 0, low: 0 };
    const health = accountHealth({
      account_status: a.account_status, last_sync_error: a.last_sync_error, open: o as any,
      cpaChange: chg, spend3d: r3.spend, results3d: r3.results, resultsPrior: before.results,
    });
    const active = !!a.enabled && w1.spend > 0;
    return {
      a, days, daily: m, base: all.results > 0 ? all.spend / all.results : null, w1, w0, cpa, chg,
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

// Budget recommendations: move money from expensive campaigns to efficient ones, never more than ±20%
// per campaign per change (bigger jumps reset Meta's learning phase).
import { q } from './db';
import { resultLabel } from './meta';

export const BUDGET = {
  step: 0.2, //              max change per campaign
  goodRatio: 0.85, //        CPA ≤ 85% of the account average → candidate to increase
  badRatio: 1.3, //          CPA ≥ 130% of the account average → candidate to decrease
  minResults: 5, //          results in 7 days before trusting a campaign's CPA
  spendingBudget: 0.8, //    only raise campaigns that actually spend ≥ 80% of their budget (budget is the limit)
};

export type BudgetRec = {
  campaign_id: string;
  name: string;
  budget: number;
  budget_type: 'campaign' | 'ad sets';
  spend7: number;
  results7: number;
  cpa: number | null;
  vsAvg: number | null;
  result_type?: string | null;
  result_label?: string;
  compared_with?: string;
  action: 'increase' | 'decrease' | 'hold';
  newBudget: number;
  reason: string;
};

export async function budgetRecommendations(accountId: string) {
  const [{ maxd } = { maxd: null }] = await q(`SELECT MAX(date)::text maxd FROM ad_daily WHERE account_id=$1`, [accountId]);
  if (!maxd) return { avgCpa: null as number | null, recs: [] as BudgetRec[], moved: 0, added: 0 };
  const rows = await q(
    `SELECT c.id, c.name, c.daily_budget, c.adset_daily_budget, c.live_adsets,
       MODE() WITHIN GROUP (ORDER BY d.result_type) result_type,
       COALESCE(SUM(d.spend) FILTER (WHERE d.date > $2::date - 7),0) spend7,
       COALESCE(SUM(d.results) FILTER (WHERE d.date > $2::date - 7),0) results7,
       COALESCE(SUM(d.spend) FILTER (WHERE d.date > $2::date - 14 AND d.date <= $2::date - 7),0) spend_prev,
       COALESCE(SUM(d.results) FILTER (WHERE d.date > $2::date - 14 AND d.date <= $2::date - 7),0) results_prev,
       COALESCE(SUM(d.spend) FILTER (WHERE d.date > $2::date - 3),0) spend3
     FROM campaigns c LEFT JOIN ad_daily d ON d.account_id=c.account_id AND d.campaign_id=c.id
     WHERE c.account_id=$1 GROUP BY c.id, c.name, c.daily_budget, c.adset_daily_budget, c.live_adsets`,
    [accountId, maxd],
  );
  const live = rows.filter((r) => Number(r.live_adsets ?? 1) > 0 && (Number(r.daily_budget) > 0 || Number(r.adset_daily_budget) > 0));

  // Each campaign is judged on its own result (profile visits, purchases, leads…), and only compared with
  // campaigns optimising for the same result. Different result types are never averaged together.
  const groupAvg = new Map<string, { cpa: number | null; n: number }>();
  for (const r of live) {
    const k = r.result_type || 'unknown';
    const g = groupAvg.get(k) || { cpa: null, n: 0 };
    groupAvg.set(k, { cpa: null, n: g.n + 1 });
  }
  for (const k of groupAvg.keys()) {
    const grp = live.filter((r) => (r.result_type || 'unknown') === k);
    const sp = grp.reduce((t, r) => t + Number(r.spend7), 0), rs = grp.reduce((t, r) => t + Number(r.results7), 0);
    groupAvg.set(k, { cpa: rs > 0 ? sp / rs : null, n: grp.length });
  }
  const plural = (n: number, label: string) => `${n} ${n === 1 ? label.replace(/s$/, '') : label}`;

  const recs: BudgetRec[] = live.map((r) => {
    const budget = Number(r.daily_budget) > 0 ? Number(r.daily_budget) : Number(r.adset_daily_budget);
    const spend7 = Number(r.spend7), results7 = Number(r.results7);
    const label = resultLabel(r.result_type);
    const g = groupAvg.get(r.result_type || 'unknown')!;
    const cpa = results7 > 0 ? spend7 / results7 : null;
    // Alone in its result type: compare with its own previous week instead of other campaigns.
    const prevCpa = Number(r.results_prev) > 0 ? Number(r.spend_prev) / Number(r.results_prev) : null;
    const ref = g.n > 1 ? g.cpa : prevCpa;
    const against = g.n > 1 ? `other campaigns optimising for ${label}` : 'its own previous week';
    const vsAvg = cpa !== null && ref ? cpa / ref : null;
    const usesBudget = Number(r.spend3) / 3 >= budget * BUDGET.spendingBudget;
    const base = {
      campaign_id: r.id, name: r.name, budget, budget_type: (Number(r.daily_budget) > 0 ? 'campaign' : 'ad sets') as BudgetRec['budget_type'],
      spend7, results7, cpa, vsAvg, result_type: r.result_type, result_label: label, compared_with: against,
    };
    const round = (x: number) => Math.round(x * 100) / 100;

    if (ref === null || ref === undefined) {
      return { ...base, action: 'hold', newBudget: budget, reason: results7 ? `${plural(results7, label)} this week; nothing comparable to judge against yet.` : `No ${label} this week or last; check the campaign is delivering.` };
    }
    if (results7 === 0 && spend7 >= ref * 2) {
      return { ...base, action: 'decrease', newBudget: round(budget * (1 - BUDGET.step)), reason: `No ${label} this week after spending ${(spend7 / ref).toFixed(1)}× the usual cost per result (${against}).` };
    }
    if (results7 < BUDGET.minResults || vsAvg === null) {
      return { ...base, action: 'hold', newBudget: budget, reason: `Only ${plural(results7, label)} this week; too few to judge.` };
    }
    if (vsAvg >= BUDGET.badRatio) {
      return { ...base, action: 'decrease', newBudget: round(budget * (1 - BUDGET.step)), reason: `Cost per ${label.replace(/s$/, '')} ${Math.round((vsAvg - 1) * 100)}% above ${against}.` };
    }
    if (vsAvg <= BUDGET.goodRatio) {
      if (!usesBudget) return { ...base, action: 'hold', newBudget: budget, reason: `Efficient (${Math.round((1 - vsAvg) * 100)}% below ${against}) but not spending its full budget, so more budget would not be used.` };
      return { ...base, action: 'increase', newBudget: round(budget * (1 + BUDGET.step)), reason: `Cost per ${label.replace(/s$/, '')} ${Math.round((1 - vsAvg) * 100)}% below ${against}, and spending its full budget.` };
    }
    return { ...base, action: 'hold', newBudget: budget, reason: `Within the normal range compared with ${against}.` };
  });

  const cut = recs.filter((r) => r.action === 'decrease').reduce((t, r) => t + (r.budget - r.newBudget), 0);
  const add = recs.filter((r) => r.action === 'increase').reduce((t, r) => t + (r.newBudget - r.budget), 0);
  const rank = { decrease: 0, increase: 1, hold: 2 } as const;
  recs.sort((x, y) => rank[x.action] - rank[y.action] || y.spend7 - x.spend7);
  // "moved" = budget shifted from losers to winners; "added" = net new spend if increases exceed cuts.
  return { avgCpa: null as number | null, recs, moved: Math.min(cut, add), added: add - cut };
}

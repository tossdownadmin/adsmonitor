// Budget recommendations: move money from expensive campaigns to efficient ones, never more than ±20%
// per campaign per change (bigger jumps reset Meta's learning phase).
import { q } from './db';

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
  action: 'increase' | 'decrease' | 'hold';
  newBudget: number;
  reason: string;
};

export async function budgetRecommendations(accountId: string) {
  const [{ maxd } = { maxd: null }] = await q(`SELECT MAX(date)::text maxd FROM ad_daily WHERE account_id=$1`, [accountId]);
  if (!maxd) return { avgCpa: null, recs: [] as BudgetRec[], moved: 0, added: 0 };
  const rows = await q(
    `SELECT c.id, c.name, c.daily_budget, c.adset_daily_budget, c.live_adsets,
       COALESCE(SUM(d.spend) FILTER (WHERE d.date > $2::date - 7),0) spend7,
       COALESCE(SUM(d.results) FILTER (WHERE d.date > $2::date - 7),0) results7,
       COALESCE(SUM(d.spend) FILTER (WHERE d.date > $2::date - 3),0) spend3
     FROM campaigns c LEFT JOIN ad_daily d ON d.account_id=c.account_id AND d.campaign_id=c.id
     WHERE c.account_id=$1 GROUP BY c.id, c.name, c.daily_budget, c.adset_daily_budget, c.live_adsets`,
    [accountId, maxd],
  );
  const live = rows.filter((r) => Number(r.live_adsets ?? 1) > 0 && (Number(r.daily_budget) > 0 || Number(r.adset_daily_budget) > 0));
  const totSpend = live.reduce((t, r) => t + Number(r.spend7), 0);
  const totRes = live.reduce((t, r) => t + Number(r.results7), 0);
  const avgCpa = totRes > 0 ? totSpend / totRes : null;

  const recs: BudgetRec[] = live.map((r) => {
    const budget = Number(r.daily_budget) > 0 ? Number(r.daily_budget) : Number(r.adset_daily_budget);
    const spend7 = Number(r.spend7), results7 = Number(r.results7);
    const cpa = results7 > 0 ? spend7 / results7 : null;
    const vsAvg = cpa !== null && avgCpa ? cpa / avgCpa : null;
    const usesBudget = Number(r.spend3) / 3 >= budget * BUDGET.spendingBudget;
    const base = { campaign_id: r.id, name: r.name, budget, budget_type: (Number(r.daily_budget) > 0 ? 'campaign' : 'ad sets') as BudgetRec['budget_type'], spend7, results7, cpa, vsAvg };
    const round = (x: number) => Math.round(x * 100) / 100;

    if (avgCpa === null) return { ...base, action: 'hold', newBudget: budget, reason: 'No results in the account this week to compare against.' };
    if (results7 === 0 && spend7 >= avgCpa * 2) {
      return { ...base, action: 'decrease', newBudget: round(budget * (1 - BUDGET.step)), reason: `Spent ${(spend7 / avgCpa).toFixed(1)}× the account's average cost per result with no results.` };
    }
    if (results7 < BUDGET.minResults || vsAvg === null) {
      return { ...base, action: 'hold', newBudget: budget, reason: `Only ${results7} results this week; too few to judge.` };
    }
    if (vsAvg >= BUDGET.badRatio) {
      return { ...base, action: 'decrease', newBudget: round(budget * (1 - BUDGET.step)), reason: `Cost per result ${Math.round((vsAvg - 1) * 100)}% above the account average.` };
    }
    if (vsAvg <= BUDGET.goodRatio) {
      if (!usesBudget) return { ...base, action: 'hold', newBudget: budget, reason: `Efficient (${Math.round((1 - vsAvg) * 100)}% below average) but not spending its full budget, so more budget would not be used.` };
      return { ...base, action: 'increase', newBudget: round(budget * (1 + BUDGET.step)), reason: `Cost per result ${Math.round((1 - vsAvg) * 100)}% below the account average and spending its full budget.` };
    }
    return { ...base, action: 'hold', newBudget: budget, reason: 'Within the normal range for this account.' };
  });

  const cut = recs.filter((r) => r.action === 'decrease').reduce((t, r) => t + (r.budget - r.newBudget), 0);
  const add = recs.filter((r) => r.action === 'increase').reduce((t, r) => t + (r.newBudget - r.budget), 0);
  const rank = { decrease: 0, increase: 1, hold: 2 } as const;
  recs.sort((x, y) => rank[x.action] - rank[y.action] || y.spend7 - x.spend7);
  // "moved" = budget shifted from losers to winners; "added" = net new spend if increases exceed cuts.
  return { avgCpa, recs, moved: Math.min(cut, add), added: add - cut };
}

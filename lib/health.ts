// Account health score (0–100): one number a strategist can sort by, based mainly on performance.
// Week on week (last 7 complete days vs the 7 before), judged on the account's goal:
// cost per result for sales/leads/messages, per follow for profile visits, per 1,000 impressions
// for awareness, per engagement for engagement. Starts at 100 and loses points for:
//   · spending on the goal and getting none of it this week (the biggest penalty)
//   · goal volume collapsing while spend held
//   · the goal's cost rising week on week, or sitting well above the account's target
//   · serious open alerts (tracking, disapprovals, account problems) and failed syncs
// An account that can't deliver (disabled, unpaid) scores 0.

export type HealthInput = {
  account_status: number | null;
  last_sync_error?: string | null;
  open: { critical: number; high: number; medium: number; low: number };
  /** Goal spend and goal volume (results / follows / impressions÷1000 / engagements) this week and last. */
  spend: number; units: number; prevSpend: number; prevUnits: number;
  unitName: string; // e.g. "website purchases", "follows"
  costChange: number | null; // cost per unit, this week vs last, e.g. 0.25 = +25%
  costVsTarget: number | null; // cost per unit ÷ target − 1, when a target is set
  minSpend: number; // below this a week's spend is too small to judge
};

export type Health = { score: number; band: 'healthy' | 'watch' | 'risk'; label: string; reasons: string[] };

export function accountHealth(h: HealthInput): Health {
  const reasons: string[] = [];
  if (h.account_status && h.account_status !== 1) {
    return { score: 0, band: 'risk', label: 'At risk', reasons: ['Account cannot deliver ads (status ' + h.account_status + ')'] };
  }
  let score = 100;
  const hit = (pts: number, why: string) => {
    if (pts <= 0) return;
    score -= pts;
    reasons.push(`−${pts} ${why}`);
  };
  const pct = (x: number) => `${x > 0 ? '+' : ''}${Math.round(x * 100)}%`;

  // 1. Spent on the goal this week and got none of it.
  if (h.spend >= h.minSpend && h.units === 0) {
    hit(50, `spent this week with 0 ${h.unitName}`);
  } else if (h.spend >= h.minSpend && h.prevUnits > 0) {
    // 2. Volume collapsed while spend held (≥ 70% of last week's spend, ≤ 50% of last week's volume).
    if (h.spend >= h.prevSpend * 0.7 && h.units <= h.prevUnits * 0.5) {
      hit(20, `${h.unitName} down ${Math.round((1 - h.units / h.prevUnits) * 100)}% week on week with similar spend`);
    }
  }

  // 3. Cost of the goal rising week on week.
  if (h.costChange !== null && h.units > 0) {
    if (h.costChange > 0.75) hit(30, `cost per result ${pct(h.costChange)} week on week`);
    else if (h.costChange > 0.35) hit(20, `cost per result ${pct(h.costChange)} week on week`);
    else if (h.costChange > 0.15) hit(10, `cost per result ${pct(h.costChange)} week on week`);
  }

  // 4. Well above the account's own target.
  if (h.costVsTarget !== null && h.units > 0) {
    if (h.costVsTarget > 0.5) hit(15, `cost per result ${pct(h.costVsTarget)} above target`);
    else if (h.costVsTarget > 0.2) hit(8, `cost per result ${pct(h.costVsTarget)} above target`);
  }

  // 5. Serious open problems (tracking, disapprovals, account status…). Low alerts don't count.
  hit(Math.min(40, h.open.critical * 20), `${h.open.critical} critical alert${h.open.critical === 1 ? '' : 's'}`);
  hit(Math.min(24, h.open.high * 8), `${h.open.high} high alert${h.open.high === 1 ? '' : 's'}`);
  hit(Math.min(8, h.open.medium * 2), `${h.open.medium} medium alert${h.open.medium === 1 ? '' : 's'}`);
  if (h.last_sync_error) hit(10, 'last sync failed');

  score = Math.max(0, Math.min(100, Math.round(score)));
  const band = score >= 80 ? 'healthy' : score >= 55 ? 'watch' : 'risk';
  return { score, band, label: band === 'healthy' ? 'Healthy' : band === 'watch' ? 'Watch' : 'At risk', reasons };
}

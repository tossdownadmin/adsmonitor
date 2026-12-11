// Account health score (0–100): one number a strategist can sort by, based mainly on performance.
// Week on week (last 7 complete days vs the 7 before), judged on the account's goal:
// cost per result for sales/leads/messages, per follow for profile visits, per 1,000 impressions
// for awareness, per engagement for engagement. Starts at 100 and loses points for:
//   · spending on the goal and getting none of it this week (the biggest penalty)
//   · goal volume collapsing while spend held
//   · the goal's cost rising week on week, or sitting well above the account's target
//   · serious open alerts (tracking, disapprovals, account problems) and failed syncs
// An account that can't deliver (disabled, unpaid) scores 0.

import { HEALTH as H } from './rules-config';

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
    hit(H.noResults, `spent this week with 0 ${h.unitName}`);
  } else if (h.spend >= h.minSpend && h.prevUnits > 0) {
    // 2. Volume collapsed while spend held.
    if (h.spend >= h.prevSpend * H.spendHeldShare && h.units <= h.prevUnits * H.collapseShare) {
      hit(H.volumeCollapse, `${h.unitName} down ${Math.round((1 - h.units / h.prevUnits) * 100)}% week on week with similar spend`);
    }
  }

  // 3. Cost of the goal rising week on week.
  if (h.costChange !== null && h.units > 0) {
    const step = H.costRise.find(([over]) => h.costChange! > over);
    if (step) hit(step[1], `cost per result ${pct(h.costChange)} week on week`);
  }

  // 4. Above the account's own target.
  if (h.costVsTarget !== null && h.units > 0) {
    const step = H.aboveTarget.find(([over]) => h.costVsTarget! > over);
    if (step) hit(step[1], `cost per result ${pct(h.costVsTarget)} above target`);
  }

  // 5. Serious open problems (tracking, disapprovals, account status…).
  for (const sev of ['critical', 'high', 'medium', 'low'] as const) {
    const [each, cap] = H.alerts[sev] || [0, 0];
    const n = h.open[sev];
    if (n && each) hit(Math.min(cap, n * each), `${n} ${sev} alert${n === 1 ? '' : 's'}`);
  }
  if (h.last_sync_error) hit(H.syncFailed, 'last sync failed');

  score = Math.max(0, Math.min(100, Math.round(score)));
  const band = score >= H.healthyFrom ? 'healthy' : score >= H.watchFrom ? 'watch' : 'risk';
  return { score, band, label: band === 'healthy' ? 'Healthy' : band === 'watch' ? 'Watch' : 'At risk', reasons };
}

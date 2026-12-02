// Account health score (0–100): one number a strategist can sort by.
// Starts at 100 and loses points for open alerts, worsening cost per result, spend without results,
// and sync problems. An account that can't deliver (disabled, unpaid) scores 0.

export type HealthInput = {
  account_status: number | null;
  last_sync_error?: string | null;
  open: { critical: number; high: number; medium: number; low: number };
  cpaChange: number | null; // this week vs last week, e.g. 0.25 = +25%
  spend3d: number;
  results3d: number;
  resultsPrior: number; // results in the 11 days before, to know the account normally converts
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
  hit(Math.min(60, h.open.critical * 40), `${h.open.critical} critical alert${h.open.critical === 1 ? '' : 's'}`);
  hit(Math.min(45, h.open.high * 15), `${h.open.high} high alert${h.open.high === 1 ? '' : 's'}`);
  hit(Math.min(24, h.open.medium * 6), `${h.open.medium} medium alert${h.open.medium === 1 ? '' : 's'}`);
  hit(Math.min(8, h.open.low * 2), `${h.open.low} low alert${h.open.low === 1 ? '' : 's'}`);
  if (h.cpaChange !== null) {
    if (h.cpaChange > 0.35) hit(20, `cost per result up ${(h.cpaChange * 100).toFixed(0)}% week on week`);
    else if (h.cpaChange > 0.15) hit(10, `cost per result up ${(h.cpaChange * 100).toFixed(0)}% week on week`);
  }
  if (h.spend3d > 0 && h.results3d === 0 && h.resultsPrior > 0) hit(25, 'spending for 3 days with no results');
  if (h.last_sync_error) hit(10, 'last sync failed');
  score = Math.max(0, Math.min(100, Math.round(score)));
  const band = score >= 80 ? 'healthy' : score >= 55 ? 'watch' : 'risk';
  return { score, band, label: band === 'healthy' ? 'Healthy' : band === 'watch' ? 'Watch' : 'At risk', reasons };
}

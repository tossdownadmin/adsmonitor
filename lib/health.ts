// Account health: one judgement a strategist can sort by.
//
// Step 1 — can it run, and can its results be trusted? If not, it gets a state instead of a score:
//   · "Can't run"         account disabled / unpaid (score 0, sorts first)
//   · "Tracking broken"   the pixel or CRM feed the account optimises on stopped or dropped
//   · "Too early to tell" too little spend this week, or too little history to know its normal
// Step 2 — if it runs and is measurable, score how well it works (0–100), judged on its main goal
// against its OWN 90-day normal (the days before this week), not just against last week:
//   cost 40 · volume 20 · direction 20 · where the money goes 20, then hard caps.
// A steady but poor account therefore no longer scores "Healthy".
// All numbers live in lib/rules-config.ts → HEALTH.

import { HEALTH as H } from './rules-config';

type Totals = { spend: number; units: number; revenue: number };

export type HealthInput = {
  account_status: number | null;
  last_sync_error?: string | null;
  /** Open alert counts by severity, and by rule. */
  open: { critical: number; high: number; medium: number; low: number };
  rules: Record<string, number>;
  /** Judged on revenue (ROAS) when the goal is sales and the normal period has revenue. */
  sales: boolean;
  unitName: string; // e.g. "website purchases", "follows"
  week: Totals; //   last 7 complete days, main goal only
  prev: Totals; //   the 7 days before
  normal: Totals & { days: number }; // the normal period (up to 90 days before this week), days with goal spend
  /** Goal spend this week on ads with no results after spending 2× the normal cost, as a share of goal spend. */
  wasteShare: number;
  /** Fallback minimum spend when there is no normal yet. */
  minSpend: number;
};

export type HealthKind = 'scored' | 'blocked' | 'tracking' | 'early';
export type Health = {
  /** 0–100 when kind = 'scored'; for other kinds a value used only for sorting. */
  score: number;
  kind: HealthKind;
  band: 'healthy' | 'watch' | 'risk';
  label: string;
  /** Plain-language reasons, most important first. */
  reasons: string[];
  parts?: { cost: number; volume: number; direction: number; money: number };
};

const r1 = (x: number) => Math.round(x * 10) / 10;
const pct = (x: number) => `${Math.round(x * 100)}%`;
const fromSteps = (steps: [number, number][], x: number, upTo: boolean) => {
  for (const [lim, pts] of steps) if (upTo ? x <= lim : x >= lim) return pts;
  return 0;
};

export function accountHealth(h: HealthInput): Health {
  // ── Step 1: states ───────────────────────────────────────────
  if ((h.account_status && h.account_status !== 1) || (h.rules.account_status || 0) > 0) {
    return { score: 0, kind: 'blocked', band: 'risk', label: "Can't run", reasons: ['The account cannot deliver ads (unpaid balance or disabled)'] };
  }
  const tracking = H.trackingRules.filter((r) => (h.rules[r] || 0) > 0);
  if (tracking.length) {
    const why = tracking.includes('pixel_stale') ? 'The pixel the ads optimise on has stopped sending events'
      : tracking.includes('crm_feed_stale') ? 'The CRM feed the ads optimise on has stopped'
      : 'Conversion events dropped sharply on the pixel';
    return { score: 20, kind: 'tracking', band: 'risk', label: 'Tracking broken', reasons: [why, 'Results can’t be trusted until tracking is fixed, so no score is given'] };
  }

  const nCost = h.normal.units > 0 ? h.normal.spend / h.normal.units : null; // normal cost per result
  const wCost = h.week.units > 0 ? h.week.spend / h.week.units : null;
  const enoughHistory = h.normal.units >= H.minNormalUnits && nCost !== null;
  const minSpend = enoughHistory ? nCost! * H.minSpendNormalCosts : h.minSpend;

  if (h.week.spend < minSpend) {
    return { score: 70, kind: 'early', band: 'watch', label: 'Too early to tell',
      reasons: [h.week.spend <= 0 ? `No spend on ${h.unitName} this week` : `Too little spend this week to judge ${h.unitName}`] };
  }
  if (!enoughHistory && h.week.units > 0) {
    return { score: 70, kind: 'early', band: 'watch', label: 'Too early to tell',
      reasons: [`Not enough history yet to know this account’s normal cost per ${h.unitName.replace(/s$/, '')}`] };
  }

  // ── Step 2: score ────────────────────────────────────────────
  const reasons: { w: number; t: string }[] = [];
  const say = (w: number, t: string) => reasons.push({ w, t });

  // 1. Cost vs normal. Sales with revenue: ROAS vs normal ROAS.
  const nRoas = h.normal.spend > 0 ? h.normal.revenue / h.normal.spend : 0;
  const useRoas = h.sales && nRoas > 0;
  const wRoas = h.week.spend > 0 ? h.week.revenue / h.week.spend : 0;
  const pRoas = h.prev.spend > 0 ? h.prev.revenue / h.prev.spend : 0;
  let ratio: number; // > 1 = worse than normal
  if (h.week.units === 0) ratio = Infinity;
  else if (useRoas) ratio = wRoas > 0 ? nRoas / wRoas : Infinity;
  else ratio = wCost! / nCost!;
  const cost = Number.isFinite(ratio) ? fromSteps(H.cost, ratio, true) : 0;
  if (h.week.units === 0) say(100, `Spent this week with 0 ${h.unitName}`);
  else if (useRoas && ratio > 1.15) say(40 - cost, `Return ${r1(wRoas)}× vs its normal ${r1(nRoas)}×`);
  else if (!useRoas && ratio > 1.15) say(40 - cost, `Cost per ${h.unitName.replace(/s$/, '')} ${r1(ratio)}× its 90-day normal`);

  // 2. Volume vs a normal week, allowing for a deliberate budget cut.
  const nWeekUnits = h.normal.days > 0 ? (h.normal.units / h.normal.days) * 7 : 0;
  const nWeekSpend = h.normal.days > 0 ? (h.normal.spend / h.normal.days) * 7 : 0;
  const spendShare = nWeekSpend > 0 ? Math.min(1, h.week.spend / nWeekSpend) : 1;
  const volShare = nWeekUnits > 0 ? h.week.units / (nWeekUnits * Math.max(spendShare, 0.3)) : 1;
  const volume = fromSteps(H.volume, volShare, false);
  if (volume < 14) say(20 - volume, `${Math.round(h.week.units)} ${h.unitName} this week, a normal week is about ${Math.round(nWeekUnits)}`);

  // 3. Direction vs last week.
  const pCost = h.prev.units > 0 ? h.prev.spend / h.prev.units : null;
  const collapsed = h.prev.units > 0 && h.week.units <= h.prev.units * H.collapseShare && h.week.spend >= h.prev.spend * H.spendHeldShare;
  let direction = 20;
  if (collapsed) {
    direction = 0;
    say(20, `${h.unitName} down ${pct(1 - h.week.units / h.prev.units)} vs last week with similar spend`);
  } else if (useRoas && pRoas > 0 && wRoas > 0) {
    const rise = pRoas / wRoas - 1;
    direction = fromSteps(H.direction, rise, true);
    if (direction < 14) say(20 - direction, `Return down ${pct(1 - wRoas / pRoas)} vs last week`);
  } else if (!useRoas && pCost && wCost) {
    const rise = wCost / pCost - 1;
    direction = fromSteps(H.direction, rise, true);
    if (direction < 14) say(20 - direction, `Cost per ${h.unitName.replace(/s$/, '')} up ${pct(rise)} vs last week`);
  }

  // 4. Where the money goes.
  let money = fromSteps(H.waste, h.wasteShare, true);
  if (money < 20) say(20 - money, `${pct(h.wasteShare)} of spend went to ads with no ${h.unitName}`);
  const ma = H.moneyAlerts.rules.reduce((t, r) => t + (h.rules[r] || 0), 0);
  if (ma) {
    const off = Math.min(H.moneyAlerts.cap, ma * H.moneyAlerts.each);
    money = Math.max(0, money - off);
    const names = [h.rules.starved_winner && 'ads with results lost their spend', h.rules.ctr_fatigue && 'creative fatigue', h.rules.high_frequency && 'high frequency'].filter(Boolean);
    say(off, names.join(', ').replace(/^./, (c) => c.toUpperCase()));
  }

  let score = cost + volume + direction + money;
  if (h.last_sync_error) { score -= H.syncFailed; say(H.syncFailed, 'Last sync failed, figures may be out of date'); }

  // Hard caps.
  if (h.week.units === 0) score = Math.min(score, H.capNoResults);
  if (useRoas && wRoas < 1 && pRoas < 1 && h.prev.spend > 0) {
    score = Math.min(score, H.capLosingMoney);
    say(90, `Losing money on ads: return ${r1(wRoas)}× this week and ${r1(pRoas)}× last week`);
  }
  if (Number.isFinite(ratio) && ratio > H.capCostAbove[0]) score = Math.min(score, H.capCostAbove[1]);
  const otherCritical = h.open.critical - tracking.length;
  if (otherCritical > 0) {
    score = Math.min(score, H.capCriticalAlert);
    say(30, `${otherCritical} critical alert${otherCritical === 1 ? '' : 's'} open`);
  }

  score = Math.max(0, Math.min(100, Math.round(score)));
  const band = score >= H.healthyFrom ? 'healthy' : score >= H.watchFrom ? 'watch' : 'risk';
  const list = reasons.sort((a, b) => b.w - a.w).map((r) => r.t);
  if (!list.length) list.push(score >= 100 ? 'At or better than its normal cost, with normal volume' : 'Close to its normal cost and volume');
  return {
    score, kind: 'scored', band, label: band === 'healthy' ? 'Healthy' : band === 'watch' ? 'Watch' : 'At risk',
    reasons: list, parts: { cost, volume, direction, money },
  };
}

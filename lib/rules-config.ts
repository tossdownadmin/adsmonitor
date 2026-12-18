// Every threshold the rules engine uses, in one place. Tune these as the team learns what's noise.
// "Recent" = last 7 complete days. "Baseline" = the 7 days before that (week on week).

export const RULES = {
  cpa_spike: {
    label: 'CPA spike',
    ratio: 1.35, //            recent CPA ≥ 1.35× baseline → medium
    highRatio: 1.75, //        ≥ 1.75× → high
    targetRatio: 1.5, //       or recent CPA ≥ 1.5× the account's target CPA
    minBaselineResults: 3, //  baseline needs enough conversions to be meaningful
  },
  roas_drop: {
    label: 'ROAS drop',
    ratio: 0.7, //             recent ROAS ≤ 70% of baseline → medium
    highRatio: 0.5, //         ≤ 50% → high
    targetRatio: 0.7, //       or ≤ 70% of target ROAS
  },
  zero_results: {
    label: 'Spending with zero results',
    cpaMultiple: 2, //         recent spend ≥ 2× baseline CPA (or target CPA) with 0 results
  },
  ctr_fatigue: {
    label: 'Creative fatigue (CTR drop)',
    ratio: 0.75, //            recent CTR ≤ 75% of baseline
    minBaselineImpr: 2000,
    minRecentImpr: 1000,
  },
  starved_winner: {
    label: 'Ads with results lost their spend',
    minResults: 2, //          the ad had at least 2 results in a week
    spendDrop: 0.7, //         and Meta then cut its spend by 70%+
    costTolerance: 1.3, //     while its cost per result was within 1.3× its ad set's
  },
  high_frequency: {
    label: 'High frequency',
    medium: 3.5, //            7-day frequency
    high: 5,
  },
  ad_disapproved: { label: 'Ad disapproved / has issues' },
  underpacing: {
    label: 'Under-delivering vs budget',
    ratio: 0.6, //             yesterday spend < 60% of daily budget
  },
  overpacing: {
    label: 'Over-spending vs budget',
    ratio: 1.3, //             yesterday spend > 130% of daily budget
  },
  spend_spike: {
    label: 'Account spend spike',
    ratio: 1.6, //             yesterday spend ≥ 1.6× baseline daily average
  },
  account_status: { label: 'Account not active' },
  pixel_stale: { label: 'Pixel not firing', hours: 24 },
  crm_feed_stale: { label: 'CRM lead statuses stopped', hours: 72 },
  pixel_event_drop: {
    label: 'Conversion event drop',
    ratio: 0.4, //          conversion events per day ≤ 40% of the week before
    minDaily: 3, //         …when there were at least 3 a day
    trafficHeld: 0.7, //    …while page views stayed ≥ 70%
  },
  conversion_rate_drop: {
    label: 'Conversion rate collapse',
    ratio: 0.4, //          results per link click ≤ 40% of baseline
    clicksHeld: 0.7, //     clicks per day ≥ 70% of baseline
    minBaselineResults: 10,
  },
  orders_gap: {
    label: 'Meta vs orders gap',
    ratio: 0.5, //          share of real orders Meta records halves
    ordersHeld: 0.7, //     while real orders stay ≥ 70%
  },
  // Rules only judge entities that spent at least this share of the account's average daily spend
  // over the recent window (unless the account has a fixed min_spend set).
  autoMinSpendShareOfDaily: 0.15,
} as const;

export type RuleKey = Exclude<keyof typeof RULES, 'autoMinSpendShareOfDaily'>;

export const SEVERITY_ORDER: Record<string, number> = { critical: 0, high: 1, medium: 2, low: 3 };

/** Ad set structure & audience checks (lib/structure.ts). */
export const STRUCTURE = {
  fragmented: { minAdsets: 3, resultsPerAdset: 5 }, //   ≥3 ad sets with the same goal averaging < 5 results a week each
  cboConcentration: { minAdsets: 3, share: 0.8 }, //       CBO puts ≥80% of spend into one ad set
  thinBudget: { resultsPerWeek: 3 }, //                    budget buys < 3 results a week per ad set at current CPA
  capUnderdelivery: { spendShare: 0.5 }, //                cost/bid-capped ad set spends < 50% of its budget
  narrowAudience: { maxPeople: 10000 }, //                 Meta's audience estimate (upper bound) below this
  overlap: { share: 0.6 }, //                              ≥60% of the smaller ad set's area × ages × genders shared
};

/**
 * Account health (lib/health.ts). First: can the account run, and can its results be trusted?
 * If not, it gets a state instead of a score ("Can't run", "Tracking broken", "Too early to tell").
 * Otherwise it is scored 0–100 on four parts, judged against the account's own 90-day normal
 * (the days before this week), on its main goal:
 *   cost 40 · volume 20 · direction (vs last week) 20 · where the money goes 20.
 * Hard caps stop a bad result being averaged away. Change any number here and redeploy.
 */
export const HEALTH = {
  normalDays: 90, //            history used for the account's normal (excluding this week)
  minNormalUnits: 8, //         fewer results than this in that history → "Too early to tell"
  minSpendNormalCosts: 2, //    this week must spend ≥ 2× the normal cost per result to be judged
  minSpendDays: 2, //           fallback when there is no normal: two average days of goal spend
  // 1. Cost (40): this week's cost per result ÷ normal (for sales with revenue: normal ROAS ÷ this ROAS).
  cost: [[1.0, 40], [1.15, 34], [1.35, 26], [1.75, 14], [2.5, 6]] as [number, number][], // [ratio up to, points]; above the last → 0
  // 2. Volume (20): results vs the normal week, allowing for a deliberate budget cut.
  volume: [[0.85, 20], [0.6, 14], [0.35, 7]] as [number, number][], // [share at least, points]; below → 0
  // 3. Direction (20): cost per result vs last week.
  direction: [[0.1, 20], [0.25, 14], [0.5, 8]] as [number, number][], // [rise up to, points]; above → 0
  collapseShare: 0.5, //        results ≤ 50% of last week…
  spendHeldShare: 0.7, //       …while spend stayed ≥ 70% → direction scores 0
  // 4. Where the money goes (20): share of goal spend on ads with no results after spending 2× the normal cost.
  waste: [[0.15, 20], [0.3, 13], [0.5, 6]] as [number, number][], // [share up to, points]; above → 0
  wasteMultiple: 2,
  moneyAlerts: { rules: ['starved_winner', 'ctr_fatigue', 'high_frequency'], each: 5, cap: 10 },
  // Hard caps.
  capLosingMoney: 54, //        sales ROAS below 1.0× this week and last week
  capCostAbove: [1.5, 79] as [number, number], // cost per result > 1.5× normal → at most Watch
  capNoResults: 40, //          spent enough to judge and got none of the goal
  capCriticalAlert: 79, //      another open critical alert (e.g. disapprovals)
  syncFailed: 10, //            points off when the last sync failed (data may be stale)
  // Tracking: open alerts of these types mean the results can't be trusted.
  trackingRules: ['pixel_stale', 'pixel_event_drop', 'crm_feed_stale'],
  // Bands.
  healthyFrom: 80,
  watchFrom: 55,
};

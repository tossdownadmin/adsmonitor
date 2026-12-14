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
 * Account health score (lib/health.ts). Starts at 100 and subtracts the points below.
 * Judged on the account's main goal, this week (last 7 complete days) vs last week.
 * Change any number here and redeploy; the overview and alerts pick it up on the next page load.
 */
export const HEALTH = {
  // Spent at least `minSpendDays` average days of goal spend this week and got none of the goal.
  noResults: 50,
  minSpendDays: 2,
  // Goal volume fell to ≤ `collapseShare` of last week while spend stayed ≥ `spendHeldShare` of last week.
  volumeCollapse: 20,
  collapseShare: 0.5,
  spendHeldShare: 0.7,
  // Cost per result up week on week: [rise above, points] — the first matching step applies.
  costRise: [[0.75, 30], [0.35, 20], [0.15, 10]] as [number, number][],
  // Cost per result above the account's target CPA (only when a target is set).
  aboveTarget: [[0.5, 15], [0.2, 8]] as [number, number][],
  // Open alerts: points each, capped.
  alerts: { critical: [20, 40], high: [8, 24], medium: [2, 8], low: [0, 0] } as Record<string, [number, number]>,
  syncFailed: 10,
  // Bands.
  healthyFrom: 80,
  watchFrom: 55,
};

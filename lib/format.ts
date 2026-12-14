export const fmtNum = (x: any, d = 0) =>
  x === null || x === undefined || x === '' || !isFinite(Number(x))
    ? '—'
    : Number(x).toLocaleString('en-US', { maximumFractionDigits: d, minimumFractionDigits: d });

export const fmtMoney = (x: any, cur?: string, d = 0) =>
  x === null || x === undefined || !isFinite(Number(x)) ? '—' : `${cur ? cur + ' ' : ''}${fmtNum(x, d)}`;

/**
 * Cost per result with enough precision to mean something: CAD 0.16, CAD 0.003.
 * Reach and impressions are shown per 1,000 (CAD 2.94 / 1k), as Ads Manager does.
 */
export function fmtUnitCost(x: any, cur?: string, resultType?: string | null) {
  const v = Number(x);
  if (x === null || x === undefined || !isFinite(v)) return '—';
  const per1k = resultType === 'reach' || resultType === 'impressions';
  const n = per1k ? v * 1000 : v;
  const d = n >= 100 ? 0 : n >= 1 ? 2 : n >= 0.01 ? 2 : 3;
  return `${cur ? cur + ' ' : ''}${fmtNum(n, d)}${per1k ? ' / 1k' : ''}`;
}

/** 12.4k style for dense tables. */
export function compact(x: any, cur?: string) {
  const v = Number(x);
  if (x === null || x === undefined || !isFinite(v)) return '—';
  const s = Math.abs(v) >= 1e6 ? `${(v / 1e6).toFixed(1)}M` : Math.abs(v) >= 1e4 ? `${(v / 1e3).toFixed(0)}k` : Math.abs(v) >= 1e3 ? `${(v / 1e3).toFixed(1)}k` : v.toFixed(v < 10 ? 2 : 0);
  return `${cur ? cur + ' ' : ''}${s}`;
}

export function ago(ts: any) {
  if (!ts) return 'never';
  const s = (Date.now() - new Date(ts).getTime()) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86400)} d ago`;
}

export const RULE_LABEL: Record<string, string> = {
  cpa_spike: 'Cost per result up',
  roas_drop: 'ROAS drop',
  zero_results: 'Zero results',
  ctr_fatigue: 'Creative fatigue',
  starved_winner: 'Ads lost their spend',
  high_frequency: 'High frequency',
  ad_disapproved: 'Disapproved ad',
  underpacing: 'Under-delivering',
  overpacing: 'Over-spending',
  spend_spike: 'Spend spike',
  account_status: 'Account status',
  pixel_stale: 'Pixel not firing',
  crm_feed_stale: 'CRM lead statuses stopped',
  learning_limited: 'Learning limited',
  fragmented: 'Too many ad sets',
  cbo_concentration: 'CBO budget in one ad set',
  thin_budget: 'Budget too thin to learn',
  cap_underdelivery: 'Cost/bid cap holding back delivery',
  narrow_audience: 'Audience too small',
  travel_only: 'Targets travellers only',
  audience_overlap: 'Ad sets targeting the same people',
  pixel_event_drop: 'Conversion event drop',
  conversion_rate_drop: 'Conversion rate collapse',
  orders_gap: 'Meta vs orders gap',
};

export const ENTITY_LABEL: Record<string, string> = { account: 'Account', campaign: 'Campaign', adset: 'Ad set', ad: 'Ad' };

/** Human labels for alert metric keys. */
export const METRIC_LABEL: Record<string, string> = {
  audience_upper: 'Estimated audience', setup: 'Budget set on', adsets: 'Ad sets', results_7d: 'Results, 7 days',
  cpa_7d: 'Cost per result, 7 days', learning_limited: 'Learning limited',
  top_adset: 'Top ad set', top_share_pct: 'Share of spend, %', results_per_week: 'Results the budget buys a week',
  bid_strategy: 'Bid strategy', spend_per_day_3d: 'Spend per day, last 3 days', location_types: 'Location setting',
  max_overlap_pct: 'Overlap, %', campaigns: 'Campaigns', dataset_id: 'Dataset', hours_since_last_status: 'Hours since last lead status',
  recent_cpa: 'Cost per result, last 7 days', baseline_cpa: 'Cost per result, prior 7 days', target_cpa: 'Target cost per result',
  starved_ads: 'Ads that lost spend', winning_ads: 'Ads winning now',
  live_cpa_3d: 'Cost per result, last 3 days', live_roas_3d: 'ROAS, last 3 days',
  recent_roas: 'ROAS, last 7 days', baseline_roas: 'ROAS, prior 7 days', recent_revenue: 'Revenue, last 7 days',
  recent_spend: 'Spend, last 7 days', recent_results: 'Results, last 7 days', baseline_results: 'Results, prior 7 days',
  long_run_cpa: 'Cost per result, up to 90 days',
  recent_ctr: 'CTR %, last 7 days', baseline_ctr: 'CTR %, prior 7 days', recent_impressions: 'Impressions, last 7 days',
  frequency_7d: 'Frequency, 7 days', spend_7d: 'Spend, 7 days',
  yesterday_spend: 'Spend yesterday', daily_budget: 'Daily budget', pacing: 'Share of budget spent',
  baseline_daily_avg: 'Average daily spend', account_status: 'Status code', disable_reason: 'Disable reason',
  effective_status: 'Delivery status',
  hours_since_last_event: 'Hours since last event', pixel_id: 'Pixel',
  event: 'Event', recent_per_day: 'Per day, last 7 days', baseline_per_day: 'Per day, prior 7 days',
  recent_conv_rate_pct: 'Conversion rate %, last 7 days', baseline_conv_rate_pct: 'Conversion rate %, prior 7 days', recent_link_clicks: 'Link clicks, last 7 days',
  orders_per_day: 'Real orders per day', meta_results_per_day: 'Meta results per day', baseline_share_pct: 'Share tracked before %',
};

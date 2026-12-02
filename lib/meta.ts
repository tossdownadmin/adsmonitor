// Thin Meta Marketing API client (read-only). Uses one System User token for every account.

const VERSION = () => process.env.META_API_VERSION || 'v24.0';
const TOKEN = () => {
  const t = process.env.META_ACCESS_TOKEN;
  if (!t) throw new Error('META_ACCESS_TOKEN is not set');
  return t;
};

const RETRYABLE = new Set([1, 2, 4, 17, 32, 341, 613, 80000, 80003, 80004]);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function getJson(url: string, attempt = 0): Promise<any> {
  const res = await fetch(url, { cache: 'no-store' });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || body.error) {
    const err = body.error || {};
    if (attempt < 3 && (RETRYABLE.has(err.code) || res.status >= 500)) {
      await sleep(2000 * 2 ** attempt);
      return getJson(url, attempt + 1);
    }
    // Never leak the token in error messages.
    throw new Error(`Meta API ${res.status}: ${err.message || 'unknown error'} (code ${err.code ?? '?'})`);
  }
  return body;
}

/** GET a Graph edge and follow pagination. */
export async function graphAll(path: string, params: Record<string, any> = {}, maxPages = 50): Promise<any[]> {
  const usp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null) continue;
    usp.set(k, typeof v === 'string' ? v : JSON.stringify(v));
  }
  usp.set('access_token', TOKEN());
  let url: string | null = `https://graph.facebook.com/${VERSION()}/${path}?${usp.toString()}`;
  const out: any[] = [];
  let pages = 0;
  while (url && pages < maxPages) {
    const body = await getJson(url);
    if (Array.isArray(body.data)) out.push(...body.data);
    url = body.paging?.next || null;
    pages++;
  }
  return out;
}

export type MetaAccount = {
  id: string;
  name: string;
  account_status: number;
  disable_reason?: number;
  currency: string;
  timezone_name: string;
};

export async function listAdAccounts(): Promise<MetaAccount[]> {
  const only = (process.env.META_AD_ACCOUNT_IDS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => (s.startsWith('act_') ? s : `act_${s}`));
  const all = await graphAll('me/adaccounts', {
    fields: 'id,name,account_status,disable_reason,currency,timezone_name',
    limit: 200,
  });
  return only.length ? all.filter((a) => only.includes(a.id)) : all;
}

/** Daily ad-level insights for the last 14 complete days (account timezone). */
export function adDailyInsights(accountId: string) {
  return graphAll(`${accountId}/insights`, {
    level: 'ad',
    date_preset: 'last_14d',
    time_increment: 1,
    fields:
      'date_start,campaign_id,campaign_name,adset_id,adset_name,ad_id,ad_name,spend,impressions,clicks,inline_link_clicks,reach,actions,action_values',
    limit: 500,
  });
}

/** Daily ad-level insights for an explicit date range (used for the one-time history backfill). */
export function adDailyInsightsRange(accountId: string, since: string, until: string) {
  return graphAll(`${accountId}/insights`, {
    level: 'ad',
    time_range: { since, until },
    time_increment: 1,
    fields:
      'date_start,campaign_id,campaign_name,adset_id,adset_name,ad_id,ad_name,spend,impressions,clicks,inline_link_clicks,reach,actions,action_values',
    limit: 500,
  }, 200);
}

/** 7-day ad set totals — frequency only makes sense over a window, not summed daily. */
export function adsetWeekly(accountId: string) {
  return graphAll(`${accountId}/insights`, {
    level: 'adset',
    date_preset: 'last_7d',
    fields: 'adset_id,adset_name,campaign_id,campaign_name,spend,impressions,reach,frequency',
    limit: 500,
  });
}

export function activeCampaigns(accountId: string) {
  return graphAll(`${accountId}/campaigns`, {
    fields: 'id,name,objective,effective_status,daily_budget,lifetime_budget',
    filtering: [{ field: 'effective_status', operator: 'IN', value: ['ACTIVE'] }],
    limit: 200,
  });
}

/** Ad sets that can deliver right now: active and not past their end date. */
export async function liveAdsets(accountId: string) {
  const rows = await graphAll(`${accountId}/adsets`, {
    fields: 'id,campaign_id,daily_budget,lifetime_budget,end_time,effective_status,promoted_object',
    filtering: [{ field: 'effective_status', operator: 'IN', value: ['ACTIVE'] }],
    limit: 500,
  });
  const now = Date.now();
  return rows.filter((a) => !a.end_time || new Date(a.end_time).getTime() > now);
}

/**
 * Disapproved / with-issues ads, but only where the ad's campaign and ad set are switched on.
 * Old disapproved ads in paused or finished campaigns keep that status forever and would be noise.
 */
export async function problemAds(accountId: string) {
  const rows = await graphAll(`${accountId}/ads`, {
    fields: 'id,name,effective_status,configured_status,ad_review_feedback,campaign{name,effective_status},adset{name,effective_status,end_time}',
    filtering: [{ field: 'effective_status', operator: 'IN', value: ['DISAPPROVED', 'WITH_ISSUES'] }],
    limit: 200,
  });
  const now = Date.now();
  return rows.filter((a) =>
    a.configured_status !== 'PAUSED' &&
    a.campaign?.effective_status === 'ACTIVE' &&
    a.adset?.effective_status === 'ACTIVE' &&
    (!a.adset?.end_time || new Date(a.adset.end_time).getTime() > now),
  );
}

/** Pixels / datasets attached to the ad account, with when each last received an event. */
export function adsPixels(accountId: string) {
  return graphAll(`${accountId}/adspixels`, { fields: 'id,name,last_fired_time,is_unavailable', limit: 50 });
}

/**
 * Every event the pixel received (not only ad-attributed), bucketed per hour by event name.
 * Returns daily counts per event: { 'YYYY-MM-DD': { Purchase: 12, PageView: 900, ... } }.
 */
export async function pixelDailyEvents(pixelId: string, days = 10) {
  const end = Math.floor(Date.now() / 1000);
  const start = end - days * 86400;
  const rows = await graphAll(`${pixelId}/stats`, { aggregation: 'event', start_time: start, end_time: end }, 30);
  const out: Record<string, Record<string, number>> = {};
  for (const bucket of rows) {
    const day = String(bucket.start_time || '').slice(0, 10);
    if (!day) continue;
    out[day] = out[day] || {};
    for (const e of bucket.data || []) out[day][e.value] = (out[day][e.value] || 0) + Number(e.count || 0);
  }
  return out;
}

/** Pixel event name that corresponds to the account's primary result. */
export function pixelEventFor(primary: string | null): string | null {
  if (!primary) return null;
  if (/purchase/.test(primary)) return 'Purchase';
  if (/lead/.test(primary)) return 'Lead';
  if (/complete_registration/.test(primary)) return 'CompleteRegistration';
  return null;
}

/** Thumbnails and copy for ads that are switched on, for the creatives view and angle suggestions. */
export function activeAdCreatives(accountId: string) {
  return graphAll(`${accountId}/ads`, {
    fields: 'id,name,effective_status,tracking_specs,creative{thumbnail_url,title,body,object_type}',
    filtering: [{ field: 'effective_status', operator: 'IN', value: ['ACTIVE'] }],
    thumbnail_width: 160,
    thumbnail_height: 160,
    limit: 200,
  });
}

/**
 * Pixels that live ads actually use: the pixel each live ad set optimises for (promoted_object.pixel_id)
 * plus any pixel listed in active ads' tracking specs. Other pixels in the account are ignored.
 */
export function pixelsUsedByAds(liveAdsets: any[], activeAds: any[]): Map<string, string | null> {
  const used = new Map<string, string | null>(); // pixel id -> optimisation event (e.g. PURCHASE) if known
  for (const a of liveAdsets) {
    const id = a.promoted_object?.pixel_id;
    if (id) used.set(String(id), a.promoted_object?.custom_event_type ?? used.get(String(id)) ?? null);
  }
  for (const ad of activeAds) {
    for (const spec of ad.tracking_specs || []) {
      for (const id of spec.fb_pixel || []) if (!used.has(String(id))) used.set(String(id), null);
    }
  }
  return used;
}

/** Objectives where link CTR is a meaningful health signal. */
export const CLICK_OBJECTIVES = new Set([
  'OUTCOME_SALES', 'OUTCOME_LEADS', 'OUTCOME_TRAFFIC', 'OUTCOME_APP_PROMOTION',
  'CONVERSIONS', 'LINK_CLICKS', 'PRODUCT_CATALOG_SALES', 'LEAD_GENERATION', 'APP_INSTALLS',
]);
/** Objectives where high frequency is expected (reach / awareness buying). */
export const REACH_OBJECTIVES = new Set(['OUTCOME_AWARENESS', 'REACH', 'BRAND_AWARENESS', 'VIDEO_VIEWS']);

/** Priority order used to auto-detect each account's main result when the team hasn't set one. */
export const RESULT_PRIORITY = [
  'offsite_conversion.fb_pixel_purchase',
  'purchase',
  'omni_purchase',
  'onsite_web_purchase',
  'offsite_conversion.fb_pixel_lead',
  'lead',
  'onsite_conversion.lead_grouped',
  'onsite_conversion.messaging_conversation_started_7d',
  'offsite_conversion.fb_pixel_complete_registration',
  'landing_page_view',
];

export const ACCOUNT_STATUS: Record<number, string> = {
  1: 'Active',
  2: 'Disabled',
  3: 'Unsettled (payment due)',
  7: 'Pending risk review',
  8: 'Pending settlement',
  9: 'In grace period',
  100: 'Pending closure',
  101: 'Closed',
  201: 'Any active',
  202: 'Any closed',
};

export function actionValue(list: any[] | undefined, type: string | null): number {
  if (!list || !type) return 0;
  const hit = list.find((a) => a.action_type === type);
  return hit ? Number(hit.value) || 0 : 0;
}

export function detectPrimaryAction(rows: any[]): string | null {
  const totals: Record<string, number> = {};
  for (const r of rows) for (const a of r.actions || []) totals[a.action_type] = (totals[a.action_type] || 0) + Number(a.value || 0);
  return RESULT_PRIORITY.find((t) => (totals[t] || 0) > 0) || null;
}

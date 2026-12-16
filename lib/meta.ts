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

const BASE_FIELDS = 'date_start,campaign_id,campaign_name,adset_id,adset_name,ad_id,ad_name,spend,impressions,clicks,inline_link_clicks,reach,actions,action_values';
// Meta's own "Results" column: one result per ad, matching its ad set's optimisation goal.
// The Graph field is `results` in current versions; some versions/apps only know `objective_results`.
// We try each in turn and remember the first one Meta accepts.
const RESULT_FIELDS = ['results', 'objective_results'];
const INSIGHT_FIELDS = BASE_FIELDS;
let resultField: string | null | undefined; // undefined = not probed yet, null = none supported

const rejectsField = (e: any, f: string) =>
  new RegExp(`\\b${f}\\b|nonexisting field|not valid for fields`, 'i').test(String(e?.message || ''));

// Instagram follows attributed to ads (Ads Manager's "Instagram follows" column). Not in the
// action list; Meta exposes it as the undocumented insights field instagram_profile_follow.
const FOLLOW_FIELD = 'instagram_profile_follow';
let followField: boolean | undefined; // undefined = not probed, false = rejected by this Graph version

async function insights(path: string, params: Record<string, any>, maxPages?: number) {
  if (followField !== false) {
    try {
      const rows = await insightsWithResult(path, { ...params, fields: `${params.fields},${FOLLOW_FIELD}` }, maxPages);
      followField = true;
      return rows;
    } catch (e: any) {
      if (!rejectsField(e, FOLLOW_FIELD)) throw e;
      followField = false;
      console.warn(`[meta] insights field "${FOLLOW_FIELD}" rejected: ${e.message}`);
    }
  }
  return insightsWithResult(path, params, maxPages);
}

/** Insights with Meta's own result field added; falls back field by field if this Graph version rejects one. */
async function insightsWithResult(path: string, params: Record<string, any>, maxPages?: number) {
  const withField = (f: string | null) => ({ ...params, fields: f ? `${params.fields},${f}` : params.fields });
  if (resultField !== undefined) {
    try {
      return await graphAll(path, withField(resultField), maxPages);
    } catch (e: any) {
      if (!resultField || !rejectsField(e, resultField)) throw e;
    }
  }
  for (const f of RESULT_FIELDS) {
    try {
      const rows = await graphAll(path, withField(f), maxPages);
      resultField = f;
      return rows;
    } catch (e: any) {
      if (!rejectsField(e, f)) throw e;
      console.warn(`[meta] insights field "${f}" rejected: ${e.message}`);
    }
  }
  resultField = null;
  console.warn('[meta] no per-ad result field available; falling back to the account main result');
  return graphAll(path, withField(null), maxPages);
}

/** Which result field Meta accepted on this run (for the Runs page / debugging). */
export const resultFieldInUse = () => resultField;
export const followFieldInUse = () => followField;

/**
 * Meta's own result for an insights row: { type, value } from `results` / `objective_results`
 * (default attribution), e.g. { type: 'profile_visit_view', value: 245 }. Null when absent.
 */
export function objectiveResult(row: any): { type: string; value: number } | null {
  let list = row?.results ?? row?.objective_results;
  if (list && !Array.isArray(list)) list = [list];
  if (!Array.isArray(list) || !list.length) return null;
  const r = list[0];
  const raw = String(r.indicator || r.action_type || '');
  const type = raw.replace(/^(actions|conversions|results?):/, '');
  if (!type) return null;
  let value: any = r.value;
  if (Array.isArray(r.values)) {
    const v = r.values.find((x: any) => !x.attribution_windows?.length || x.attribution_windows?.includes?.('default') || x.attribution_window === 'default') || r.values[0];
    value = v?.value;
  }
  return { type, value: Number(value) || 0 };
}

/** Daily ad-level insights for the last 14 complete days (account timezone). */
export function adDailyInsights(accountId: string) {
  return insights(`${accountId}/insights`, {
    level: 'ad',
    date_preset: 'last_14d',
    time_increment: 1,
    fields:
      INSIGHT_FIELDS,
    limit: 500,
  });
}

/** Daily ad-level insights for an explicit date range (used for the one-time history backfill). */
export function adDailyInsightsRange(accountId: string, since: string, until: string) {
  return insights(`${accountId}/insights`, {
    level: 'ad',
    time_range: { since, until },
    time_increment: 1,
    fields:
      INSIGHT_FIELDS,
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
    fields: 'id,name,objective,effective_status,daily_budget,lifetime_budget,created_time,start_time,bid_strategy',
    filtering: [{ field: 'effective_status', operator: 'IN', value: ['ACTIVE'] }],
    limit: 200,
  });
}

/** Ad sets that can deliver right now: active and not past their end date. */
export async function liveAdsets(accountId: string) {
  const rows = await graphAll(`${accountId}/adsets`, {
    fields: 'id,name,campaign_id,daily_budget,lifetime_budget,end_time,effective_status,promoted_object,optimization_goal,destination_type,bid_strategy,learning_stage_info,targeting',
    filtering: [{ field: 'effective_status', operator: 'IN', value: ['ACTIVE'] }],
    limit: 500,
  });
  const now = Date.now();
  return rows.filter((a) => !a.end_time || new Date(a.end_time).getTime() > now);
}

/**
 * Any objects by id (campaigns, ad sets, ads), in batches of 50. If a batch fails it is retried with the
 * fallback fields (some fields aren't available on every API version), then one by one; an id that
 * still fails on its own is gone (deleted).
 */
export async function objectsByIds(ids: string[], fields: string, fallback?: string) {
  const get = (path: string, f: string, extra: Record<string, string> = {}) =>
    getJson(`https://graph.facebook.com/${VERSION()}/${path}?${new URLSearchParams({ ...extra, fields: f, access_token: TOKEN() })}`);
  const out: any[] = [];
  for (let i = 0; i < ids.length; i += 50) {
    const batch = ids.slice(i, i + 50);
    let got: any = null;
    for (const f of fallback ? [fields, fallback] : [fields]) {
      try { got = await get('', f, { ids: batch.join(',') }); break; } catch { /* try next */ }
    }
    if (got) { out.push(...Object.values(got)); continue; }
    for (const id of batch) {
      let one: any = null;
      for (const f of fallback ? [fields, fallback] : [fields]) {
        try { one = await get(id, f); break; } catch { /* try next */ }
      }
      out.push(one || { id, effective_status: 'DELETED' });
    }
  }
  return out;
}

/** Setup (performance goal, conversion location, event) of specific ad sets, in batches of 50. */
export async function adsetSetups(ids: string[]) {
  const out: any[] = [];
  for (let i = 0; i < ids.length; i += 50) {
    const usp = new URLSearchParams({ ids: ids.slice(i, i + 50).join(','), fields: 'id,name,campaign_id,optimization_goal,destination_type,promoted_object', access_token: TOKEN() });
    const body = await getJson(`https://graph.facebook.com/${VERSION()}/?${usp.toString()}`);
    out.push(...Object.values(body));
  }
  return out;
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
  return (await pixelActivity(pixelId, days)).daily;
}

/**
 * What Events Manager shows for a pixel / dataset: daily counts per event, and the last hour each event
 * was received (from the hourly stats buckets). Same data as Events Manager's overview.
 */
export async function pixelActivity(pixelId: string, days = 10) {
  const end = Math.floor(Date.now() / 1000);
  const start = end - days * 86400;
  const rows = await graphAll(`${pixelId}/stats`, { aggregation: 'event', start_time: start, end_time: end }, 30);
  const daily: Record<string, Record<string, number>> = {};
  const last: Record<string, string> = {};
  const last24: Record<string, number> = {};
  const dayAgo = Date.now() - 86400000;
  for (const bucket of rows) {
    const ts = String(bucket.start_time || '');
    const day = ts.slice(0, 10);
    if (!day) continue;
    daily[day] = daily[day] || {};
    for (const e of bucket.data || []) {
      const c = Number(e.count || 0);
      daily[day][e.value] = (daily[day][e.value] || 0) + c;
      if (c > 0 && (!last[e.value] || ts > last[e.value])) last[e.value] = ts;
      if (c > 0 && new Date(ts).getTime() >= dayAgo) last24[e.value] = (last24[e.value] || 0) + c;
    }
  }
  return { daily, last, last24 };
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
/**
 * Datasets that ad sets use for "conversion leads" (QUALITY_LEAD): the CRM sends lead statuses
 * (Qualified, Converted…) back to them. They are CRM feeds, not website pixels.
 */
export function crmFeedsUsedByAds(liveAdsets: any[]): Map<string, number> {
  const m = new Map<string, number>(); // dataset id -> number of live ad sets using it
  for (const a of liveAdsets) {
    const id = a.promoted_object?.pixel_id;
    if (id && a.optimization_goal === 'QUALITY_LEAD') m.set(String(id), (m.get(String(id)) || 0) + 1);
  }
  return m;
}

/** Meta's estimate of how many people an ad set's targeting can reach (monthly active users). */
export async function adsetAudience(adsetId: string): Promise<{ lower: number | null; upper: number | null }> {
  const usp = new URLSearchParams({ fields: 'estimate_mau_lower_bound,estimate_mau_upper_bound,estimate_ready', access_token: TOKEN() });
  const b = await getJson(`https://graph.facebook.com/${VERSION()}/${adsetId}/delivery_estimate?${usp}`);
  const d = b.data?.[0] || {};
  const n = (v: any) => (v === undefined || v === null || Number(v) < 0 ? null : Number(v));
  return { lower: n(d.estimate_mau_lower_bound), upper: n(d.estimate_mau_upper_bound) };
}

/** One dataset's name and when it last received any event. */
export async function datasetInfo(id: string): Promise<{ id: string; name: string; last_fired_time: string | null }> {
  const usp = new URLSearchParams({ fields: 'name,last_fired_time', access_token: TOKEN() });
  const b = await getJson(`https://graph.facebook.com/${VERSION()}/${id}?${usp}`);
  return { id, name: b.name ?? id, last_fired_time: b.last_fired_time ?? null };
}

/** Ad set goals that optimise on a website pixel, so a broken pixel actually costs money. */
const PIXEL_GOALS = new Set(['OFFSITE_CONVERSIONS', 'VALUE', 'CONVERSIONS', 'LANDING_PAGE_VIEWS', 'APP_INSTALLS_AND_OFFSITE_CONVERSIONS']);

/**
 * Pixels that live ad sets optimise on, with those ad sets. A pixel an ad merely lists for tracking
 * (Meta attaches it to most ads automatically, even engagement ones) does not count: it is not reviewed.
 */
export function pixelsUsedByAds(liveAdsets: any[], _activeAds: any[] = []): Map<string, { event: string | null; adsets: string[] }> {
  const used = new Map<string, { event: string | null; adsets: string[] }>();
  for (const a of liveAdsets) {
    if (!PIXEL_GOALS.has(String(a.optimization_goal || '').toUpperCase())) continue; // CRM feeds (QUALITY_LEAD) are checked separately
    const id = a.promoted_object?.pixel_id;
    if (!id) continue;
    const cur = used.get(String(id)) || { event: null, adsets: [] };
    cur.event = a.promoted_object?.custom_event_type ?? cur.event;
    cur.adsets.push(String(a.id));
    used.set(String(id), cur);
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

/** Instagram/Facebook follows attributed to the ad (any follow action type, never unfollows). */
export function followsFrom(list: any[] | undefined, row?: any): number {
  const f = row?.[FOLLOW_FIELD];
  if (f !== undefined && f !== null) {
    if (Array.isArray(f)) return f.reduce((t: number, x: any) => t + (Number(x?.value) || 0), 0);
    return Number(f) || 0;
  }
  if (!list) return 0;
  return list.filter((a) => /follow/i.test(a.action_type) && !/unfollow/i.test(a.action_type))
    .reduce((t, a) => t + (Number(a.value) || 0), 0);
}

/** Post engagements (reactions, comments, shares, saves, clicks on the ad). */
export const engagementsFrom = (list: any[] | undefined) => actionValue(list, 'post_engagement');

/**
 * Campaign totals over a date range at campaign level, so reach and frequency are unique people
 * (summing ad-level daily reach would double count). Includes unique engagers.
 */
export async function campaignWindow(accountId: string, since: string, until: string) {
  return insights(`${accountId}/insights`, {
    level: 'campaign',
    fields: 'campaign_id,campaign_name,objective,spend,impressions,reach,frequency,inline_link_clicks,actions,unique_actions,action_values',
    time_range: JSON.stringify({ since, until }),
    limit: 200,
  });
}

export function actionValue(list: any[] | undefined, type: string | null): number {
  if (!list || !type) return 0;
  const hit = list.find((a) => a.action_type === type);
  return hit ? Number(hit.value) || 0 : 0;
}

/** Plain-language name for a result type, for labels. */
export function resultLabel(type: string | null | undefined): string {
  if (!type) return 'results';
  const known: Record<string, string> = {
    'offsite_conversion.fb_pixel_purchase': 'website purchases', purchase: 'purchases', omni_purchase: 'purchases', onsite_web_purchase: 'website purchases',
    'offsite_conversion.fb_pixel_lead': 'website leads', lead: 'leads', 'onsite_conversion.lead_grouped': 'leads (forms)',
    'onsite_conversion.messaging_conversation_started_7d': 'messaging conversations', link_click: 'link clicks', landing_page_view: 'landing page views',
    post_engagement: 'post engagements', page_engagement: 'page engagements', video_view: 'video views', 'video_thruplay_watched_actions': 'ThruPlays',
    profile_visit_view: 'Instagram profile visits', reach: 'reach', impressions: 'impressions', like: 'page likes', 'offsite_conversion.fb_pixel_add_to_cart': 'adds to cart',
    'offsite_conversion.fb_pixel_complete_registration': 'registrations',
    estimated_ad_recallers: 'people with ad recall lift', 'video_continuous_2_sec_watched_actions': '2-second video plays',
    'onsite_conversion.messaging_first_reply': 'new messaging contacts', 'onsite_conversion.total_messaging_connection': 'messaging contacts',
    'onsite_conversion.messaging_conversation_replied_7d': 'messaging replies',
    click_to_call_call_confirm: 'calls', 'click_to_call_native_call_placed': 'calls', 'onsite_conversion.call_confirm': 'calls',
    mobile_app_install: 'app installs', app_install: 'app installs', omni_app_install: 'app installs',
    'onsite_conversion.post_net_like': 'post likes', post_interaction_gross: 'post interactions',
  };
  if (known[type]) return known[type];
  if (/profile_visit|ig_profile/.test(type)) return 'Instagram profile visits';
  if (/call/.test(type)) return 'calls';
  if (/thruplay/.test(type)) return 'ThruPlays';
  if (/app_custom_event/.test(type)) return 'app events';
  if (/profile/.test(type)) return 'profile actions';
  return type.replace(/^(offsite_conversion\.fb_pixel_|onsite_conversion\.|onsite_app_)/, '').replace(/[._]/g, ' ');
}

const CONVERSION_TYPE = /purchase|lead|messaging_conversation|complete_registration|add_to_cart|initiate_checkout|subscribe|contact|schedule/;

/**
 * The account's main result: the result type carrying the most spend among conversion-type results
 * (purchases, leads, messages…); if the account runs none, the type with the most spend overall.
 * Account-level CPA, health and tracking checks use only campaigns with this result type.
 */
export function detectMainResult(rows: any[]): string | null {
  const spendBy: Record<string, number> = {};
  for (const r of rows) {
    const o = objectiveResult(r);
    if (!o) continue;
    spendBy[o.type] = (spendBy[o.type] || 0) + Number(r.spend || 0);
  }
  const types = Object.entries(spendBy).sort((a, b) => b[1] - a[1]);
  if (!types.length) return detectPrimaryAction(rows);
  return (types.find(([t]) => CONVERSION_TYPE.test(t)) || types[0])[0];
}

export function detectPrimaryAction(rows: any[]): string | null {
  const totals: Record<string, number> = {};
  for (const r of rows) for (const a of r.actions || []) totals[a.action_type] = (totals[a.action_type] || 0) + Number(a.value || 0);
  return RESULT_PRIORITY.find((t) => (totals[t] || 0) > 0) || null;
}

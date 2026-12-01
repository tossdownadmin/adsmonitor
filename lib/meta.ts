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

/** 7-day ad set totals — frequency only makes sense over a window, not summed daily. */
export function adsetWeekly(accountId: string) {
  return graphAll(`${accountId}/insights`, {
    level: 'adset',
    date_preset: 'last_7d',
    fields: 'adset_id,adset_name,campaign_name,spend,impressions,reach,frequency',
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

export function problemAds(accountId: string) {
  return graphAll(`${accountId}/ads`, {
    fields: 'id,name,effective_status,ad_review_feedback,campaign{name},adset{name}',
    filtering: [{ field: 'effective_status', operator: 'IN', value: ['DISAPPROVED', 'WITH_ISSUES'] }],
    limit: 200,
  });
}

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

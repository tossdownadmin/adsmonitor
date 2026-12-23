import { slackDigest } from './slack';
import { storeWindow } from './windows';
import { q, ensureSchema } from './db';
import * as meta from './meta';
import { evaluate, Snapshot, EntityAgg, Window } from './rules';
import { SETUP_KEY, SETUP_JOIN } from './accounts';
import { diagnoseAlert, DIAGNOSIS_FORMAT } from './diagnose';
import { accountRows, recordHealth } from './accounts';

const num = (x: any) => (x === null || x === undefined || x === '' ? 0 : Number(x) || 0);

async function pool<T>(items: T[], size: number, fn: (t: T) => Promise<void>) {
  const queue = [...items];
  await Promise.all(Array.from({ length: Math.min(size, queue.length) }, async () => {
    while (queue.length) await fn(queue.shift() as T);
  }));
}

// Upsert ad-level daily rows; results/revenue use the account's primary conversion.
async function storeDaily(accountId: string, rows: any[], primary: string | null) {
  if (rows.length) {
    const cols: Record<string, any[]> = {
      date: [], ad_id: [], ad_name: [], adset_id: [], adset_name: [], campaign_id: [], campaign_name: [],
      spend: [], impressions: [], clicks: [], link_clicks: [], reach: [], results: [], revenue: [], result_type: [], follows: [], engagements: [],
    };
    for (const r of rows) {
      cols.date.push(r.date_start);
      cols.ad_id.push(r.ad_id);
      cols.ad_name.push(r.ad_name ?? null);
      cols.adset_id.push(r.adset_id ?? null);
      cols.adset_name.push(r.adset_name ?? null);
      cols.campaign_id.push(r.campaign_id ?? null);
      cols.campaign_name.push(r.campaign_name ?? null);
      cols.spend.push(num(r.spend));
      cols.impressions.push(Math.round(num(r.impressions)));
      cols.clicks.push(Math.round(num(r.clicks)));
      cols.link_clicks.push(Math.round(num(r.inline_link_clicks)));
      cols.reach.push(Math.round(num(r.reach)));
      // Meta's own result for this ad (matches the Results column in Ads Manager); falls back to the
      // account's chosen result type when the API doesn't return objective_results.
      const own = meta.objectiveResult(r);
      const type = own?.type ?? primary;
      cols.result_type.push(type ?? null);
      cols.results.push(own ? own.value : meta.actionValue(r.actions, primary));
      cols.revenue.push(meta.actionValue(r.action_values, type));
      cols.follows.push(meta.followsFrom(r.actions, r));
      cols.engagements.push(meta.engagementsFrom(r.actions));
    }
    // Chunk to keep each request small.
    const CH = 1000;
    for (let i = 0; i < rows.length; i += CH) {
      const s = (k: string) => cols[k].slice(i, i + CH);
      await q(
        `INSERT INTO ad_daily (account_id,date,ad_id,ad_name,adset_id,adset_name,campaign_id,campaign_name,spend,impressions,clicks,link_clicks,reach,results,revenue,result_type,follows,engagements)
         SELECT $1, * FROM unnest($2::date[],$3::text[],$4::text[],$5::text[],$6::text[],$7::text[],$8::text[],$9::numeric[],$10::bigint[],$11::bigint[],$12::bigint[],$13::bigint[],$14::numeric[],$15::numeric[],$16::text[],$17::numeric[],$18::numeric[])
         ON CONFLICT (account_id,date,ad_id) DO UPDATE SET
           ad_name=EXCLUDED.ad_name, adset_id=EXCLUDED.adset_id, adset_name=EXCLUDED.adset_name,
           campaign_id=EXCLUDED.campaign_id, campaign_name=EXCLUDED.campaign_name, spend=EXCLUDED.spend,
           impressions=EXCLUDED.impressions, clicks=EXCLUDED.clicks, link_clicks=EXCLUDED.link_clicks,
           reach=EXCLUDED.reach, results=EXCLUDED.results, revenue=EXCLUDED.revenue, result_type=EXCLUDED.result_type,
           follows=EXCLUDED.follows, engagements=EXCLUDED.engagements`,
        [accountId, s('date'), s('ad_id'), s('ad_name'), s('adset_id'), s('adset_name'), s('campaign_id'), s('campaign_name'),
          s('spend'), s('impressions'), s('clicks'), s('link_clicks'), s('reach'), s('results'), s('revenue'), s('result_type'), s('follows'), s('engagements')],
      );
    }
  }
}

/** Stores every pixel on the account, but only checks (and pulls event stats for) the ones live ads use. */
// Campaign totals for the last 7 complete days and the 7 before, at campaign level so reach is unique.
// Never fails the sync: the goal tables fall back to ad-level sums if this is missing.
async function syncCampaignWindows(accountId: string, rows: any[]) {
  const last = rows.reduce((m: string, r: any) => (r.date_start > m ? r.date_start : m), '');
  if (!last) return;
  const shift = (d: string, n: number) => new Date(new Date(d + 'T00:00:00Z').getTime() + n * 86400000).toISOString().slice(0, 10);
  const wins: [string, string, string][] = [['w1', shift(last, -6), last], ['w0', shift(last, -13), shift(last, -7)]];
  for (const [win, since, until] of wins) {
    try { await storeWindow(accountId, win, since, until); } catch { /* fall back to ad-level sums */ }
  }
}

// Live ad sets' structure (budget, bid strategy, learning status, targeting) for the structure checks.
// Audience size estimates are refreshed about once a day; a refused estimate never fails the sync.
async function saveSetups(accountId: string, list: any[]) {
  for (const a of list) {
    if (!a?.id) continue;
    await q(
      `INSERT INTO adset_setup (account_id,adset_id,campaign_id,name,optimization_goal,destination_type,promoted_event,updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,now())
       ON CONFLICT (account_id,adset_id) DO UPDATE SET campaign_id=EXCLUDED.campaign_id, name=EXCLUDED.name,
         optimization_goal=EXCLUDED.optimization_goal, destination_type=EXCLUDED.destination_type, promoted_event=EXCLUDED.promoted_event, updated_at=now()`,
      [accountId, String(a.id), a.campaign_id ?? null, a.name ?? null, a.optimization_goal ?? null, a.destination_type ?? null,
        a.promoted_object?.custom_event_type ?? a.promoted_object?.custom_event_str ?? null]);
  }
}

// Statuses (active, paused, in review...) of everything that delivered in the last 14 days or is in an open alert.
async function syncStatuses(accountId: string) {
  // Everything that delivered in the last 14 days or sits in an open alert, per level.
  const rows = await q(
    `SELECT 'campaign' lvl, campaign_id id FROM ad_daily WHERE account_id=$1 AND date > current_date - 15
     UNION SELECT 'adset', adset_id FROM ad_daily WHERE account_id=$1 AND date > current_date - 15
     UNION SELECT 'ad', ad_id FROM ad_daily WHERE account_id=$1 AND date > current_date - 15
     UNION SELECT entity_type, entity_id FROM alerts WHERE account_id=$1 AND status IN ('open','snoozed') AND entity_type IN ('campaign','adset','ad')`, [accountId]);
  const byLevel: Record<string, string[]> = { campaign: [], adset: [], ad: [] };
  for (const r of rows) if (r.id && /^\d+$/.test(String(r.id)) && byLevel[r.lvl]) byLevel[r.lvl].push(String(r.id));
  // Meta's own flags per level: delivery issues, Meta's recommendations, learning phase, review feedback.
  const FIELDS: Record<string, string> = {
    campaign: 'id,name,effective_status,issues_info,recommendations',
    adset: 'id,name,effective_status,issues_info,recommendations,learning_stage_info',
    ad: 'id,name,effective_status,issues_info,recommendations,ad_review_feedback',
  };
  for (const lvl of ['campaign', 'adset', 'ad'] as const) {
    const ids = byLevel[lvl];
    if (!ids.length) continue;
    let list: any[] = [];
    try { list = await meta.objectsByIds(ids, FIELDS[lvl], 'id,name,effective_status'); }
    catch (e: any) { console.warn(`[sync] ${accountId} ${lvl} statuses: ${e.message}`); continue; }
    for (const o of list) {
      if (!o?.id) continue;
      const flags = {
        issues: o.issues_info || [],
        recommendations: o.recommendations || [],
        learning: o.learning_stage_info || null,
        review: o.ad_review_feedback || null,
      };
      await q(
        `INSERT INTO entity_status (account_id,id,level,name,effective_status,meta_flags,updated_at) VALUES ($1,$2,$3,$4,$5,$6,now())
         ON CONFLICT (account_id,id) DO UPDATE SET level=EXCLUDED.level, name=COALESCE(EXCLUDED.name, entity_status.name),
           effective_status=COALESCE(EXCLUDED.effective_status, entity_status.effective_status), meta_flags=EXCLUDED.meta_flags, updated_at=now()`,
        [accountId, String(o.id), lvl, o.name ?? null, o.effective_status ?? null, JSON.stringify(flags)]);
    }
  }
}

// Ad set setups: live ones every sync, plus any ad set with recent delivery we haven't seen yet.
async function syncSetups(accountId: string, live: any[]) {
  await saveSetups(accountId, live);
  const missing = await q(
    `SELECT DISTINCT d.adset_id FROM ad_daily d LEFT JOIN adset_setup s ON s.account_id=d.account_id AND s.adset_id=d.adset_id
     WHERE d.account_id=$1 AND d.adset_id IS NOT NULL AND s.adset_id IS NULL AND d.date > current_date - 95 LIMIT 400`, [accountId]);
  if (!missing.length) return;
  try { await saveSetups(accountId, await meta.adsetSetups(missing.map((r) => String(r.adset_id)))); }
  catch (e: any) { console.warn(`[sync] ${accountId} ad set setups: ${e.message}`); }
}

async function syncStructure(accountId: string, live: any[]) {
  const minor = (v: any) => (v ? num(v) / 100 : null);
  const ids = live.map((a) => String(a.id));
  await q(`DELETE FROM adset_structure WHERE account_id=$1 AND NOT (adset_id = ANY($2::text[]))`, [accountId, ids]);
  for (const a of live) {
    await q(
      `INSERT INTO adset_structure (account_id,adset_id,campaign_id,name,optimization_goal,destination_type,bid_strategy,daily_budget,lifetime_budget,learning_status,targeting,updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,now())
       ON CONFLICT (account_id,adset_id) DO UPDATE SET campaign_id=EXCLUDED.campaign_id, name=EXCLUDED.name,
         optimization_goal=EXCLUDED.optimization_goal, destination_type=EXCLUDED.destination_type, bid_strategy=EXCLUDED.bid_strategy,
         daily_budget=EXCLUDED.daily_budget, lifetime_budget=EXCLUDED.lifetime_budget, learning_status=EXCLUDED.learning_status,
         targeting=EXCLUDED.targeting, updated_at=now()`,
      [accountId, String(a.id), a.campaign_id ?? null, a.name ?? null, a.optimization_goal ?? null, a.destination_type ?? null,
        a.bid_strategy ?? null, minor(a.daily_budget), minor(a.lifetime_budget), a.learning_stage_info?.status ?? null,
        a.targeting ? JSON.stringify(a.targeting) : null],
    );
  }
  const due = await q(
    `SELECT adset_id FROM adset_structure WHERE account_id=$1 AND (audience_checked_at IS NULL OR audience_checked_at < now() - interval '20 hours') LIMIT 30`,
    [accountId],
  );
  for (const r of due) {
    try {
      const e = await meta.adsetAudience(r.adset_id);
      await q(`UPDATE adset_structure SET audience_lower=$3, audience_upper=$4, audience_checked_at=now() WHERE account_id=$1 AND adset_id=$2`,
        [accountId, r.adset_id, e.lower, e.upper]);
    } catch {
      await q(`UPDATE adset_structure SET audience_checked_at=now() WHERE account_id=$1 AND adset_id=$2`, [accountId, r.adset_id]);
    }
  }
}

// CRM lead-status feeds used by "conversion leads" ad sets. A lookup refusal is stored, never thrown.
async function syncCrmFeeds(accountId: string, feeds: Map<string, number>) {
  await q(`DELETE FROM crm_feeds WHERE account_id=$1`, [accountId]);
  for (const [id, adsets] of feeds) {
    let info: any = { id, name: null, last_fired_time: null }, error: string | null = null;
    try { info = await meta.datasetInfo(id); } catch (e: any) { error = e.message; }
    await q(`INSERT INTO crm_feeds (account_id,dataset_id,name,last_fired_time,adsets,error) VALUES ($1,$2,$3,$4,$5,$6)`,
      [accountId, id, info.name, info.last_fired_time, adsets, error]);
  }
}

async function syncPixels(accountId: string, used: Map<string, { event: string | null; adsets: string[] }>) {
  try {
    const pixels = await meta.adsPixels(accountId);
    for (const p of pixels) {
      const inUse = used.has(String(p.id));
      await q(
        `INSERT INTO pixels (account_id,pixel_id,name,last_fired_time,is_unavailable,used_by_ads,optimised_event,adset_ids,updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,now())
         ON CONFLICT (account_id,pixel_id) DO UPDATE SET name=EXCLUDED.name, last_fired_time=EXCLUDED.last_fired_time,
           is_unavailable=EXCLUDED.is_unavailable, used_by_ads=EXCLUDED.used_by_ads, optimised_event=EXCLUDED.optimised_event,
           adset_ids=EXCLUDED.adset_ids, updated_at=now()`,
        [accountId, p.id, p.name, p.last_fired_time || null, !!p.is_unavailable, inUse, used.get(String(p.id))?.event ?? null, used.get(String(p.id))?.adsets ?? []],
      );
      if (p.is_unavailable || !inUse) continue;
      try {
        const act = await meta.pixelActivity(p.id, 10);
        const daily = act.daily;
        await q(`UPDATE pixels SET last_events=$3 WHERE account_id=$1 AND pixel_id=$2`, [accountId, p.id, JSON.stringify(act.last)]);
        const d: string[] = [], ev: string[] = [], n: number[] = [];
        for (const [day, events] of Object.entries(daily)) for (const [e, c] of Object.entries(events)) { d.push(day); ev.push(e); n.push(c); }
        if (d.length) {
          await q(
            `INSERT INTO pixel_events (account_id,pixel_id,date,event,count)
             SELECT $1,$2,* FROM unnest($3::date[],$4::text[],$5::bigint[])
             ON CONFLICT (account_id,pixel_id,date,event) DO UPDATE SET count=EXCLUDED.count`,
            [accountId, p.id, d, ev, n],
          );
        }
      } catch { /* stats not available for this pixel */ }
    }
    // Pixels no longer returned for the account are not in use either.
    await q(`UPDATE pixels SET used_by_ads=FALSE WHERE account_id=$1 AND NOT (pixel_id = ANY($2::text[]))`, [accountId, pixels.map((p) => String(p.id))]);
    await q(`DELETE FROM pixel_events WHERE account_id=$1 AND date < CURRENT_DATE - 30`, [accountId]);
  } catch { /* token can't read pixels for this account */ }
}

async function syncCreatives(accountId: string): Promise<any[]> {
  try {
    const ads = await meta.activeAdCreatives(accountId);
    if (ads.length) await q(
      `INSERT INTO ad_creatives (account_id,ad_id,name,effective_status,thumbnail_url,title,body,object_type,updated_at)
       SELECT $1,*,now() FROM unnest($2::text[],$3::text[],$4::text[],$5::text[],$6::text[],$7::text[],$8::text[])
       ON CONFLICT (account_id,ad_id) DO UPDATE SET name=EXCLUDED.name, effective_status=EXCLUDED.effective_status,
         thumbnail_url=EXCLUDED.thumbnail_url, title=EXCLUDED.title, body=EXCLUDED.body, object_type=EXCLUDED.object_type, updated_at=now()`,
      [accountId, ads.map((a) => a.id), ads.map((a) => a.name), ads.map((a) => a.effective_status),
        ads.map((a) => a.creative?.thumbnail_url ?? null), ads.map((a) => a.creative?.title ?? null),
        ads.map((a) => a.creative?.body ?? null), ads.map((a) => a.creative?.object_type ?? null)],
    );
    // Ads not returned as active any more keep their row but lose the ACTIVE flag.
    await q(`UPDATE ad_creatives SET effective_status='NOT_ACTIVE' WHERE account_id=$1 AND NOT (ad_id = ANY($2::text[]))`, [accountId, ads.map((a) => a.id)]);
    // Ads that are off now but delivered in the last 14 days: fetch their thumbnail again too. Meta's image
    // links expire after a few days, so a stored link for a paused ad turns into a broken image.
    try {
      const recent = await q(
        `SELECT DISTINCT ad_id FROM ad_daily WHERE account_id=$1 AND date > current_date - 15 AND spend > 0
           AND ad_id IS NOT NULL AND NOT (ad_id = ANY($2::text[])) LIMIT 300`, [accountId, ads.map((a) => String(a.id))]);
      const off = recent.length ? await meta.adCreativesByIds(recent.map((r) => String(r.ad_id))) : [];
      if (off.length) await q(
        `INSERT INTO ad_creatives (account_id,ad_id,name,effective_status,thumbnail_url,title,body,object_type,updated_at)
         SELECT $1,*,now() FROM unnest($2::text[],$3::text[],$4::text[],$5::text[],$6::text[],$7::text[],$8::text[])
         ON CONFLICT (account_id,ad_id) DO UPDATE SET name=EXCLUDED.name, effective_status=EXCLUDED.effective_status,
           thumbnail_url=COALESCE(EXCLUDED.thumbnail_url, ad_creatives.thumbnail_url), title=EXCLUDED.title, body=EXCLUDED.body,
           object_type=EXCLUDED.object_type, updated_at=now()`,
        [accountId, off.map((a) => String(a.id)), off.map((a) => a.name), off.map((a) => a.effective_status),
          off.map((a) => a.creative?.thumbnail_url ?? null), off.map((a) => a.creative?.title ?? null),
          off.map((a) => a.creative?.body ?? null), off.map((a) => a.creative?.object_type ?? null)]);
    } catch (e: any) { console.warn(`[sync] ${accountId} paused ad thumbnails: ${e.message}`); }
    return ads;
  } catch { /* creative fields not readable */ return []; }
}

/** Days of history kept and backfilled per account. */
export const HISTORY_DAYS = 90;

/** One-time pull of older history (days 15–90) in 30-day slices, so analysis has a quarter of data. */
async function backfillAccount(acc: { id: string }) {
  const [a] = await q(`SELECT primary_action, primary_action_auto FROM accounts WHERE id=$1`, [acc.id]);
  const primary = a?.primary_action || a?.primary_action_auto || null;
  const day = (n: number) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);
  let total = 0;
  for (const [from, to] of [[HISTORY_DAYS, 61], [60, 31], [30, 15]]) {
    const rows = await meta.adDailyInsightsRange(acc.id, day(from), day(to));
    await storeDaily(acc.id, rows, primary);
  await syncCampaignWindows(acc.id, rows);
    total += rows.length;
  }
  await q(`UPDATE accounts SET history_from=$2 WHERE id=$1`, [acc.id, day(HISTORY_DAYS)]);
  return total;
}

// ── 1. Pull from Meta and store ─────────────────────────────────────
async function pullAccount(acc: { id: string; primary_action: string | null }) {
  const [rows, adsets, camps, issues, live] = await Promise.all([
    meta.adDailyInsights(acc.id),
    meta.adsetWeekly(acc.id),
    meta.activeCampaigns(acc.id),
    meta.problemAds(acc.id),
    meta.liveAdsets(acc.id),
  ]);
  // Per campaign: how many ad sets can deliver now, and the sum of their daily budgets (ABO).
  const liveBy = new Map<string, { n: number; budget: number }>();
  for (const a of live) {
    const cur = liveBy.get(a.campaign_id) || { n: 0, budget: 0 };
    cur.n += 1;
    cur.budget += a.daily_budget ? num(a.daily_budget) / 100 : 0;
    liveBy.set(a.campaign_id, cur);
  }

  const detected = meta.detectMainResult(rows);
  const primary = acc.primary_action || detected;

  await storeDaily(acc.id, rows, primary);
  // Keep a little over the analysis window.
  await q(`DELETE FROM ad_daily WHERE account_id=$1 AND date < CURRENT_DATE - ${HISTORY_DAYS + 10}`, [acc.id]);

  await q(`DELETE FROM adset_7d WHERE account_id=$1`, [acc.id]);
  if (adsets.length) {
    await q(
      `INSERT INTO adset_7d (account_id,adset_id,adset_name,campaign_name,spend,impressions,reach,frequency,campaign_id)
       SELECT $1,* FROM unnest($2::text[],$3::text[],$4::text[],$5::numeric[],$6::bigint[],$7::bigint[],$8::numeric[],$9::text[])`,
      [acc.id, adsets.map((a) => a.adset_id), adsets.map((a) => a.adset_name), adsets.map((a) => a.campaign_name),
        adsets.map((a) => num(a.spend)), adsets.map((a) => Math.round(num(a.impressions))), adsets.map((a) => Math.round(num(a.reach))),
        adsets.map((a) => num(a.frequency)), adsets.map((a) => a.campaign_id ?? null)],
    );
  }

  await q(`DELETE FROM campaigns WHERE account_id=$1`, [acc.id]);
  if (camps.length) {
    // Budgets come back in the currency's minor unit (e.g. cents).
    const minor = (v: any) => (v ? num(v) / 100 : null);
    await q(
      `INSERT INTO campaigns (account_id,id,name,objective,effective_status,daily_budget,lifetime_budget,live_adsets,adset_daily_budget,created_time,start_time,bid_strategy)
       SELECT $1,* FROM unnest($2::text[],$3::text[],$4::text[],$5::text[],$6::numeric[],$7::numeric[],$8::int[],$9::numeric[],$10::timestamptz[],$11::timestamptz[],$12::text[])`,
      [acc.id, camps.map((c) => c.id), camps.map((c) => c.name), camps.map((c) => c.objective ?? null),
        camps.map((c) => c.effective_status), camps.map((c) => minor(c.daily_budget)), camps.map((c) => minor(c.lifetime_budget)),
        camps.map((c) => liveBy.get(c.id)?.n ?? 0), camps.map((c) => liveBy.get(c.id)?.budget || null),
        camps.map((c) => c.created_time ?? null), camps.map((c) => c.start_time ?? null), camps.map((c) => c.bid_strategy ?? null)],
    );
  }

  await q(`DELETE FROM ad_issues WHERE account_id=$1`, [acc.id]);
  if (issues.length) {
    await q(
      `INSERT INTO ad_issues (account_id,ad_id,ad_name,campaign_name,adset_name,effective_status,feedback)
       SELECT $1,* FROM unnest($2::text[],$3::text[],$4::text[],$5::text[],$6::text[],$7::jsonb[])`,
      [acc.id, issues.map((a) => a.id), issues.map((a) => a.name), issues.map((a) => a.campaign?.name ?? null),
        issues.map((a) => a.adset?.name ?? null), issues.map((a) => a.effective_status),
        issues.map((a) => JSON.stringify(a.ad_review_feedback ?? null))],
    );
  }

  // Tracking signals and creatives only matter for accounts that are delivering. These calls can be
  // refused (pixel not shared with the system user, etc.); that must never fail the account's sync.
  if (rows.length) {
    const ads = await syncCreatives(acc.id);
    await syncPixels(acc.id, meta.pixelsUsedByAds(live, ads));
  }
  await syncCrmFeeds(acc.id, meta.crmFeedsUsedByAds(live));
  await syncStructure(acc.id, live);
  await syncSetups(acc.id, live);
  await syncStatuses(acc.id);

  await q(`UPDATE accounts SET primary_action_auto=$2, last_synced_at=now(), last_sync_error=NULL WHERE id=$1`, [acc.id, detected]);
  return { rows: rows.length };
}

// A pixel is reviewed only when a live ad set optimises on it and that ad set spent in the last 3 days.
// SQL condition on pixels aliased p; $1 = account id, $2 = latest date.
const ACTIVE_PIXEL = `p.account_id=$1 AND p.used_by_ads AND NOT p.is_unavailable AND EXISTS (
  SELECT 1 FROM ad_daily x WHERE x.account_id=$1 AND x.adset_id = ANY(p.adset_ids) AND x.date > $2::date - 3 AND x.spend > 0)`;

// ── 2. Aggregate into recent / baseline / yesterday windows ─────────
function aggSql(key: string, name: string, parent: string, extra = '') {
  // Every row carries its ad set's setup key (goal + location + event, or Meta result type if unknown).
  const from = `(SELECT d.*, ${SETUP_KEY} setup_key FROM ad_daily d ${SETUP_JOIN} WHERE d.account_id=$1 AND d.date > $2::date - 14) ad_daily`;
  const w = (cond: string, p: string) => `
    COALESCE(SUM(spend) FILTER (WHERE ${cond}),0) ${p}_spend,
    COALESCE(SUM(impressions) FILTER (WHERE ${cond}),0) ${p}_impressions,
    COALESCE(SUM(clicks) FILTER (WHERE ${cond}),0) ${p}_clicks,
    COALESCE(SUM(link_clicks) FILTER (WHERE ${cond}),0) ${p}_link_clicks,
    COALESCE(SUM(results) FILTER (WHERE ${cond}),0) ${p}_results,
    COALESCE(SUM(revenue) FILTER (WHERE ${cond}),0) ${p}_revenue`;
  return `SELECT ${key} AS id, MAX(${name}) AS name, MAX(${parent}) AS parent, MAX(campaign_id) AS campaign_id,
    MODE() WITHIN GROUP (ORDER BY result_type) AS result_type,
    MAX(adset_id) AS adset_id, MODE() WITHIN GROUP (ORDER BY setup_key) AS setup_key, MAX(adset_name) AS adset_name,
    ${w('date > $2::date - 7', 'r')},
    ${w('date > $2::date - 3', 'l')},
    ${w('date > $2::date - 14 AND date <= $2::date - 7', 'b')},
    ${w('date = $2::date', 'y')}
    FROM ${from} WHERE TRUE ${extra} GROUP BY ${key}`;
}

function toAgg(r: any): EntityAgg {
  const win = (p: string): Window => ({
    spend: num(r[`${p}_spend`]), impressions: num(r[`${p}_impressions`]), clicks: num(r[`${p}_clicks`]),
    link_clicks: num(r[`${p}_link_clicks`]), results: num(r[`${p}_results`]), revenue: num(r[`${p}_revenue`]),
  });
  return { id: r.id, name: r.name, parent: r.parent, campaign_id: r.campaign_id, result_type: r.result_type ?? null, adset_id: r.adset_id ?? null, adset_name: r.adset_name ?? null, setup_key: r.setup_key ?? null, recent: win('r'), baseline: win('b'), yesterday: win('y'), last3: win('l') };
}

export async function buildSnapshot(accountId: string): Promise<Snapshot | null> {
  const [acc] = await q(`SELECT * FROM accounts WHERE id=$1`, [accountId]);
  if (!acc) return null;
  const [{ maxd }] = await q(`SELECT MAX(date)::text AS maxd FROM ad_daily WHERE account_id=$1`, [accountId]);
  const account = {
    id: acc.id, name: acc.name, currency: acc.currency, account_status: acc.account_status, disable_reason: acc.disable_reason,
    target_cpa: acc.target_cpa ? num(acc.target_cpa) : null, target_roas: acc.target_roas ? num(acc.target_roas) : null,
    min_spend: acc.min_spend ? num(acc.min_spend) : null, primary_action: acc.primary_action || acc.primary_action_auto,
  };
  const [adsets, budgets, issues] = await Promise.all([
    q(`SELECT adset_id id, adset_name name, campaign_name, campaign_id, spend, frequency FROM adset_7d WHERE account_id=$1`, [accountId]),
    q(`SELECT id, name, objective, daily_budget, live_adsets, adset_daily_budget FROM campaigns WHERE account_id=$1`, [accountId]),
    q(`SELECT ad_id id, ad_name name, campaign_name, effective_status, feedback FROM ad_issues WHERE account_id=$1`, [accountId]),
  ]);
  const base = {
    account,
    adsets7d: adsets.map((a) => ({ ...a, spend: num(a.spend), frequency: num(a.frequency) })),
    // Campaign budget (CBO) if set, otherwise the sum of its live ad sets' budgets (ABO).
    budgets: budgets.map((b) => ({
      id: b.id, name: b.name, live_adsets: Number(b.live_adsets ?? 1),
      daily_budget: b.daily_budget ? num(b.daily_budget) : b.adset_daily_budget ? num(b.adset_daily_budget) : null,
    })),
    objectives: Object.fromEntries(budgets.map((b) => [b.id, b.objective])),
    issues,
  };
  if (!maxd) return { ...base, accountTotals: null, campaigns: [], ads: [] } as Snapshot;
  // Campaigns and ads are judged on their own result (whatever their objective). Account-level conversion
  // checks only use campaigns sharing the account's main result type, so results of different kinds never add up.
  const [camps, ads, adsetAggs, tot, totMain] = await Promise.all([
    q(aggSql('campaign_id', 'campaign_name', 'NULL'), [accountId, maxd]),
    q(aggSql('ad_id', 'ad_name', 'campaign_name'), [accountId, maxd]),
    q(aggSql('adset_id', 'adset_name', 'campaign_name'), [accountId, maxd]),
    q(aggSql('account_id', 'account_id', 'NULL'), [accountId, maxd]),
    q(aggSql('account_id', 'account_id', 'NULL', 'AND (result_type IS NULL OR $3::text IS NULL OR result_type = $3::text)'), [accountId, maxd, account.primary_action]),
  ]);
  // Tracking signals: pixel freshness, pixel event volume, and the team's own order counts (if pushed in).
  const pixelEvent = meta.pixelEventFor(account.primary_action);
  const [pixels, pev, orders, crm] = await Promise.all([
    q(`SELECT pixel_id id, name, last_fired_time, is_unavailable, last_events FROM pixels p WHERE ${ACTIVE_PIXEL}`, [accountId, maxd]),
    q(`SELECT event,
         SUM(count) FILTER (WHERE date > $2::date - 7 AND date <= $2::date) recent,
         COUNT(DISTINCT date) FILTER (WHERE date > $2::date - 7 AND date <= $2::date) recent_days,
         SUM(count) FILTER (WHERE date > $2::date - 14 AND date <= $2::date - 7) baseline,
         COUNT(DISTINCT date) FILTER (WHERE date > $2::date - 14 AND date <= $2::date - 7) baseline_days
       FROM pixel_events WHERE account_id=$1 AND event = ANY($3::text[])
         AND pixel_id IN (SELECT pixel_id FROM pixels p WHERE ${ACTIVE_PIXEL}) GROUP BY event`,
      [accountId, maxd, [pixelEvent || 'Purchase', 'PageView']]),
    q(`SELECT SUM(orders) FILTER (WHERE date > $2::date - 7) recent, COUNT(*) FILTER (WHERE date > $2::date - 7) recent_days,
              SUM(orders) FILTER (WHERE date <= $2::date - 7) baseline, COUNT(*) FILTER (WHERE date <= $2::date - 7) baseline_days
       FROM account_orders WHERE account_id=$1 AND date > $2::date - 14 AND date <= $2::date`, [accountId, maxd]),
    q(`SELECT dataset_id id, name, last_fired_time, adsets FROM crm_feeds WHERE account_id=$1 AND error IS NULL`, [accountId]),
  ]);
  const win = (r: any) => (r && num(r.recent_days) && num(r.baseline_days)
    ? { recent: num(r.recent), baseline: num(r.baseline), recentDays: num(r.recent_days), baselineDays: num(r.baseline_days) } : null);
  const tracking = {
    pixels: pixels.map((p) => ({ id: p.id, name: p.name, last_fired_time: p.last_fired_time, is_unavailable: p.is_unavailable, last_events: p.last_events || {} })),
    event: pixelEvent,
    ev: pixelEvent ? win(pev.find((r) => r.event === pixelEvent)) : null,
    pageview: win(pev.find((r) => r.event === 'PageView')),
    orders: win(orders[0]),
    crm: crm.map((c) => ({ id: c.id, name: c.name, last_fired_time: c.last_fired_time, adsets: num(c.adsets) })),
    mainResult: account.primary_action as string | null,
  };

  // Current status of each ad (status pull first, then the active-ads list).
  const adStatus = new Map<string, string>();
  for (const r of await q(`SELECT ad_id id, effective_status FROM ad_creatives WHERE account_id=$1`, [accountId])) adStatus.set(String(r.id), r.effective_status);
  for (const r of await q(`SELECT id, effective_status FROM entity_status WHERE account_id=$1 AND effective_status IS NOT NULL`, [accountId])) adStatus.set(String(r.id), r.effective_status);

  // Everything before the recent window (up to 90 days): the campaign's longer-run normal.
  const quarter = await q(
    `SELECT campaign_id id, SUM(spend) spend, SUM(results) results, SUM(revenue) revenue, COUNT(DISTINCT date) days
     FROM ad_daily WHERE account_id=$1 AND date <= $2::date - 7 GROUP BY campaign_id`,
    [accountId, maxd],
  );
  const qBy = new Map(quarter.map((r) => [r.id, { spend: num(r.spend), results: num(r.results), revenue: num(r.revenue), days: num(r.days) }]));
  // Live ad sets with their structure and last-7-day delivery, for the structure checks.
  const structure = (await q(
    `SELECT s.adset_id id, s.name, s.campaign_id, c.name campaign_name, s.optimization_goal, s.destination_type,
            COALESCE(s.bid_strategy, c.bid_strategy) bid_strategy, s.daily_budget, s.lifetime_budget,
            c.daily_budget camp_daily, c.lifetime_budget camp_lifetime, s.learning_status, s.targeting,
            s.audience_lower, s.audience_upper,
            COALESCE(d.spend7, 0) spend7, COALESCE(d.results7, 0) results7, COALESCE(d.spend3, 0) spend3, d.rtype
     FROM adset_structure s
     LEFT JOIN campaigns c ON c.account_id = s.account_id AND c.id = s.campaign_id
     LEFT JOIN (
       SELECT adset_id, SUM(spend) spend7, SUM(results) results7,
              SUM(spend) FILTER (WHERE date > $2::date - 3) spend3,
              MODE() WITHIN GROUP (ORDER BY result_type) rtype
       FROM ad_daily WHERE account_id=$1 AND date > $2::date - 7 AND date <= $2::date GROUP BY adset_id
     ) d ON d.adset_id = s.adset_id
     WHERE s.account_id=$1`,
    [accountId, maxd],
  )).map((r) => ({
    id: r.id, name: r.name, campaign_id: r.campaign_id, campaign_name: r.campaign_name,
    optimization_goal: r.optimization_goal, destination_type: r.destination_type, bid_strategy: r.bid_strategy,
    daily_budget: r.daily_budget === null ? null : num(r.daily_budget), lifetime_budget: r.lifetime_budget === null ? null : num(r.lifetime_budget),
    camp_daily: r.camp_daily === null ? null : num(r.camp_daily), camp_lifetime: r.camp_lifetime === null ? null : num(r.camp_lifetime),
    learning_status: r.learning_status, targeting: r.targeting,
    audience_upper: r.audience_upper === null ? null : num(r.audience_upper),
    spend7: num(r.spend7), results7: num(r.results7), spend3: num(r.spend3), rtype: r.rtype,
  }));

  return {
    ...base,
    structure,
    accountTotals: tot[0] ? toAgg(tot[0]) : null,
    accountMain: totMain[0] ? toAgg(totMain[0]) : null,
    tracking,
    campaigns: camps.map((r) => ({ ...toAgg(r), longRun: qBy.get(r.id) })),
    ads: ads.map((r) => ({ ...toAgg(r), status: adStatus.get(String(r.id)) ?? null })),
    adsets: adsetAggs.map(toAgg),
  };
}

// ── 3. Turn fired rules into alerts (dedupe, respect manual resolve, auto-resolve) ──
// Statuses that mean the item is switched off (by the team, or because its campaign / ad set is).
const OFF_STATUSES = new Set(['PAUSED', 'CAMPAIGN_PAUSED', 'ADSET_PAUSED', 'ARCHIVED', 'DELETED', 'COMPLETED']);

/** Drop alerts about campaigns, ad sets and ads that are switched off now: there is nothing to act on. */
async function withoutSwitchedOff(accountId: string, fired: ReturnType<typeof evaluate>) {
  const st = new Map<string, string>();
  for (const r of await q(`SELECT id, effective_status FROM entity_status WHERE account_id=$1`, [accountId])) st.set(String(r.id), r.effective_status);
  const keep: typeof fired = [], off: string[] = [];
  for (const f of fired) {
    const s = ['campaign', 'adset', 'ad'].includes(f.entity_type) ? st.get(String(f.entity_id)) : undefined;
    if (s && OFF_STATUSES.has(s)) off.push(f.fingerprint); else keep.push(f);
  }
  return { keep, off };
}

async function applyAlerts(accountId: string, fired: ReturnType<typeof evaluate>, blocked = false, off: string[] = []) {
  if (off.length) await q(
    `UPDATE alerts SET status='auto_resolved', resolved_at=now(), resolved_note='Closed: it is switched off now (paused, or its campaign / ad set is).'
     WHERE account_id=$1 AND status IN ('open','snoozed') AND fingerprint = ANY($2::text[])`, [accountId, off]);
  const recentlyResolved = new Set(
    (await q(`SELECT fingerprint FROM alerts WHERE account_id=$1 AND status='resolved' AND resolved_at > now() - interval '3 days'`, [accountId]))
      .map((r) => r.fingerprint),
  );
  const newIds: number[] = [];
  for (const f of fired) {
    if (recentlyResolved.has(f.fingerprint)) continue;
    const [row] = await q(
      `INSERT INTO alerts (fingerprint,account_id,rule,severity,entity_type,entity_id,entity_name,title,detail,metrics)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
       ON CONFLICT (fingerprint) WHERE status IN ('open','snoozed') DO UPDATE SET
         severity=EXCLUDED.severity, title=EXCLUDED.title, detail=EXCLUDED.detail, metrics=EXCLUDED.metrics,
         entity_name=EXCLUDED.entity_name, last_seen_at=now()
       RETURNING id, (xmax = 0) AS inserted`,
      [f.fingerprint, accountId, f.rule, f.severity, f.entity_type, f.entity_id, f.entity_name, f.title, f.detail, JSON.stringify(f.metrics)],
    );
    if (row?.inserted) newIds.push(Number(row.id));
  }
  const live = fired.map((f) => f.fingerprint);
  const resolved = await q(
    `UPDATE alerts SET status='auto_resolved', resolved_at=now(), resolved_note=$3
     WHERE account_id=$1 AND status IN ('open','snoozed') AND NOT (fingerprint = ANY($2::text[])) RETURNING id`,
    [accountId, live, blocked ? 'Paused: the account can’t run (payment or account problem). Only that alert stays open until it is fixed.' : 'Condition cleared on latest sync'],
  );
  return { newIds, autoResolved: resolved.length };
}

// ── Orchestrator ────────────────────────────────────────────────────
export async function runSync(trigger: string, opts: { accountId?: string; diagnose?: boolean } = {}) {
  const started = Date.now();
  await ensureSchema();
  const [run] = await q(`INSERT INTO sync_runs (trigger) VALUES ($1) RETURNING id`, [trigger]);
  const log: string[] = [];
  let ok = 0, failed = 0, alertsNew = 0, autoResolved = 0, diagnosed = 0, backfills = 0;
  const newAlertIds: number[] = [];

  try {
    await q(`UPDATE alerts SET status='open', snoozed_until=NULL WHERE status='snoozed' AND snoozed_until < now()`);

    const accounts = await meta.listAdAccounts();
    for (const a of accounts) {
      await q(
        `INSERT INTO accounts (id,name,currency,timezone,account_status,disable_reason) VALUES ($1,$2,$3,$4,$5,$6)
         ON CONFLICT (id) DO UPDATE SET name=EXCLUDED.name, currency=EXCLUDED.currency, timezone=EXCLUDED.timezone,
           account_status=EXCLUDED.account_status, disable_reason=EXCLUDED.disable_reason`,
        [a.id, a.name, a.currency, a.timezone_name, a.account_status, a.disable_reason ?? null],
      );
    }
    log.push(`Token sees ${accounts.length} ad account(s).`);

    const targets = await q(
      `SELECT id, primary_action, history_from FROM accounts WHERE enabled AND platform='meta' ${opts.accountId ? 'AND id=$1' : ''}`,
      opts.accountId ? [opts.accountId] : [],
    );

    await pool(targets, 4, async (acc) => {
      try {
        const { rows } = await pullAccount(acc);
        // First time an account is spending: pull 90 days of history before judging it, so rules and
        // Claude see its longer-run normal. Capped per run to stay inside the function time limit.
        if (rows > 0 && (!acc.history_from || new Date(acc.history_from) > new Date(Date.now() - (HISTORY_DAYS - 1) * 86400000))
            && backfills < Number(process.env.BACKFILL_PER_SYNC || 6) && Date.now() - started < 150_000) {
          backfills++;
          try {
            const n = await backfillAccount(acc);
            log.push(`${acc.id}: backfilled ${n} rows of ${HISTORY_DAYS}-day history`);
          } catch (e: any) {
            log.push(`${acc.id}: history backfill failed, will retry next sync: ${e.message}`);
          }
        }
        const snap = await buildSnapshot(acc.id);
        const { keep: fired, off } = await withoutSwitchedOff(acc.id, snap ? evaluate(snap) : []);
        const st = snap?.account.account_status;
        const r = await applyAlerts(acc.id, fired, !!st && st !== 1, off);
        alertsNew += r.newIds.length;
        autoResolved += r.autoResolved;
        newAlertIds.push(...r.newIds);
        ok++;
        log.push(`${acc.id}: ${rows} rows, ${fired.length} firing, ${r.newIds.length} new`);
      } catch (e: any) {
        failed++;
        log.push(`${acc.id}: FAILED ${e.message}`);
        await q(`UPDATE accounts SET last_sync_error=$2 WHERE id=$1`, [acc.id, String(e.message).slice(0, 500)]);
      }
    });

    // Claude only looks at the most important new alerts; the rest get a "Diagnose" button.
    if (opts.diagnose !== false && process.env.AWS_BEARER_TOKEN_BEDROCK && process.env.BEDROCK_MODEL_ID) {
      const limit = Number(process.env.AUTO_DIAGNOSE_LIMIT || 8);
      const pick = await q(
        // New critical/high alerts, plus open ones whose diagnosis is in an older, longer format.
        `SELECT id FROM alerts WHERE severity IN ('critical','high') AND (
           id = ANY($1::bigint[])
           OR (status = 'open' AND diagnosis IS NOT NULL AND COALESCE((diagnosis->>'format')::int, 1) < ${DIAGNOSIS_FORMAT}))
         ORDER BY (id = ANY($1::bigint[])) DESC, CASE severity WHEN 'critical' THEN 0 ELSE 1 END, id LIMIT $2`,
        [newAlertIds, limit],
      );
      await pool(pick, 3, async ({ id }) => {
        if (Date.now() - started > 240_000) return; // stay inside the function time limit
        try {
          await diagnoseAlert(Number(id));
          diagnosed++;
        } catch (e: any) {
          log.push(`diagnose ${id}: ${e.message}`);
        }
      });
    }
    // Health history for the overview trend. (The daily brief screen was removed, so no brief is generated.)
    try {
      await recordHealth(await accountRows());
    } catch (e: any) {
      log.push(`health: ${e.message}`);
    }
  } catch (e: any) {
    log.push(`SYNC FAILED: ${e.message}`);
  }

  if (trigger === 'cron' && !opts.accountId && process.env.SLACK_WEBHOOK_URL) {
    try {
      const r: any = await slackDigest({ runId: run.id });
      log.push(r.sent ? `Slack: posted (${r.new} new, ${r.fixed} fixed, ${r.open} still open).` : `Slack: skipped, ${r.reason}.`);
    } catch (e: any) {
      log.push(`Slack: ${e.message}`);
    }
  }

  await q(
    `UPDATE sync_runs SET finished_at=now(), accounts_ok=$2, accounts_failed=$3, alerts_new=$4, alerts_auto_resolved=$5, diagnosed=$6, log=$7 WHERE id=$1`,
    [run.id, ok, failed, alertsNew, autoResolved, diagnosed, log.join('\n')],
  );
  return { ok, failed, alertsNew, autoResolved, diagnosed, log, seconds: Math.round((Date.now() - started) / 1000) };
}

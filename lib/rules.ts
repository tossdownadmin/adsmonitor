import { resultLabel } from './meta';
import { evaluateStructure, type AdsetStructure } from './structure';
// Deterministic rules: cheap, explainable, run on every sync. Claude is only called for what fires here.
import { RULES } from './rules-config';
import { ACCOUNT_STATUS, CLICK_OBJECTIVES, REACH_OBJECTIVES } from './meta';

export type Window = { spend: number; impressions: number; clicks: number; link_clicks: number; results: number; revenue: number };

export type EntityAgg = {
  id: string;
  name: string;
  parent?: string; // campaign name for ads
  campaign_id?: string;
  result_type?: string | null;
  longRun?: { spend: number; results: number; revenue: number; days: number }; // up to 90 days before the recent window
  recent: Window; // last 7 complete days
  baseline: Window; // the 7 days before that
  yesterday: Window;
};

export type Snapshot = {
  account: {
    id: string;
    name: string;
    currency: string;
    account_status: number;
    disable_reason?: number;
    target_cpa?: number | null;
    target_roas?: number | null;
    min_spend?: number | null;
    primary_action?: string | null;
  };
  accountTotals: EntityAgg | null;
  accountMain?: EntityAgg | null; // only campaigns with the account's main result type
  campaigns: EntityAgg[];
  ads: EntityAgg[];
  adsets7d: { id: string; name: string; campaign_name: string; campaign_id?: string; spend: number; frequency: number }[];
  budgets: { id: string; name: string; daily_budget: number | null; live_adsets?: number }[];
  objectives?: Record<string, string | null>;
  tracking?: {
    pixels: { id: string; name: string; last_fired_time: any; is_unavailable: boolean }[];
    event: string | null;
    ev: Win | null;
    pageview: Win | null;
    orders: Win | null;
    crm?: { id: string; name: string; last_fired_time: any; adsets: number }[];
    mainResult?: string | null;
  };
  issues: { id: string; name: string; campaign_name: string; effective_status: string; feedback: any }[];
  structure?: AdsetStructure[];
};

type Win = { recent: number; baseline: number; recentDays: number; baselineDays: number };

export type Fired = {
  fingerprint: string;
  rule: string;
  severity: 'critical' | 'high' | 'medium' | 'low';
  entity_type: 'account' | 'campaign' | 'adset' | 'ad';
  entity_id: string;
  entity_name: string;
  title: string;
  detail: string;
  metrics: Record<string, any>;
};

const cpa = (w: Window) => (w.results > 0 ? w.spend / w.results : null);
const roas = (w: Window) => (w.spend > 0 ? w.revenue / w.spend : null);
const ctr = (w: Window) => (w.impressions > 0 ? (w.link_clicks || w.clicks) / w.impressions : null);
const pct = (x: number) => `${x >= 0 ? '+' : ''}${(x * 100).toFixed(0)}%`;
const r2 = (x: number | null) => (x === null || !isFinite(x) ? null : Math.round(x * 100) / 100);

export function evaluate(s: Snapshot): Fired[] {
  const out: Fired[] = [];
  const a = s.account;
  const cur = a.currency || '';
  const money = (x: number | null) => (x === null ? '—' : `${cur} ${x.toLocaleString('en-US', { maximumFractionDigits: Math.abs(x) >= 100 ? 0 : 2 })}`);
  const fp = (rule: string, id: string) => `${a.id}:${rule}:${id}`;

  // ── Account status ──────────────────────────────────
  // Only for accounts that actually spent in the last 10 days; long-dead closed/disabled accounts are not news.
  const T0 = s.accountTotals;
  const spentRecently = !!T0 && T0.recent.spend + T0.baseline.spend > 0;
  if (a.account_status && a.account_status !== 1 && spentRecently) {
    out.push({
      fingerprint: fp('account_status', a.id),
      rule: 'account_status',
      severity: 'critical',
      entity_type: 'account',
      entity_id: a.id,
      entity_name: a.name,
      title: `Ad account is "${ACCOUNT_STATUS[a.account_status] || a.account_status}"`,
      detail: 'Ads in this account cannot deliver normally until the account status is fixed.',
      metrics: { account_status: a.account_status, disable_reason: a.disable_reason ?? null },
    });
  }

  const T = s.accountTotals;
  const avgDaily = T ? T.baseline.spend / 7 : 0;
  const minSpend = a.min_spend ?? Math.max(avgDaily * 7 * RULES.autoMinSpendShareOfDaily, 1);

  // ── Account spend spike ─────────────────────────────
  if (T && avgDaily > 0 && T.yesterday.spend >= avgDaily * RULES.spend_spike.ratio && T.yesterday.spend >= minSpend) {
    out.push({
      fingerprint: fp('spend_spike', a.id),
      rule: 'spend_spike',
      severity: 'medium',
      entity_type: 'account',
      entity_id: a.id,
      entity_name: a.name,
      title: `Spend yesterday ${money(T.yesterday.spend)} vs ${money(avgDaily)} daily average (${pct(T.yesterday.spend / avgDaily - 1)})`,
      detail: 'Check for budget changes, new campaigns, or a campaign scaling unexpectedly.',
      metrics: { yesterday_spend: r2(T.yesterday.spend), baseline_daily_avg: r2(avgDaily) },
    });
  }

  // ── Campaign-level efficiency ───────────────────────
  for (const c of s.campaigns) {
    if (c.recent.spend < minSpend) continue;
    const rc = cpa(c.recent), bc = cpa(c.baseline);
    const rr = roas(c.recent), br = roas(c.baseline);
    const base = { recent_spend: r2(c.recent.spend), recent_results: c.recent.results, baseline_results: c.baseline.results };

    // Zero results
    const refCpa = a.target_cpa || bc;
    if (c.recent.results === 0 && refCpa && c.baseline.results > 0 && c.recent.spend >= refCpa * RULES.zero_results.cpaMultiple) {
      out.push({
        fingerprint: fp('zero_results', c.id), rule: 'zero_results', severity: 'high',
        entity_type: 'campaign', entity_id: c.id, entity_name: c.name,
        title: `${money(c.recent.spend)} spent in 7 days with 0 ${resultLabel(c.result_type)}`,
        detail: `Baseline CPA was ${money(bc)}. Possible tracking break, landing page issue, or audience/creative collapse.`,
        metrics: { ...base, baseline_cpa: r2(bc), target_cpa: a.target_cpa ?? null },
      });
      continue;
    }

    // CPA spike
    if (rc !== null && bc !== null && c.baseline.results >= RULES.cpa_spike.minBaselineResults) {
      const ratio = rc / bc;
      const overTarget = a.target_cpa ? rc >= a.target_cpa * RULES.cpa_spike.targetRatio : false;
      if (ratio >= RULES.cpa_spike.ratio || overTarget) {
        // With enough history, a jump that only brings CPA back to its 90-day level is not news.
        const lr = c.longRun && c.longRun.days >= 21 && c.longRun.results >= 10 ? c.longRun.spend / c.longRun.results : null;
        const backToNormal = !overTarget && lr !== null && rc <= lr * 1.2;
        out.push({
          fingerprint: fp('cpa_spike', c.id), rule: 'cpa_spike',
          severity: backToNormal ? 'low' : ratio >= RULES.cpa_spike.highRatio ? 'high' : 'medium',
          entity_type: 'campaign', entity_id: c.id, entity_name: c.name,
          title: `Cost per ${resultLabel(c.result_type).replace(/s$/, '')} ${money(rc)} vs ${money(bc)} last week (${pct(ratio - 1)})`,
          detail: backToNormal
            ? `Last week was unusually cheap; ${money(rc)} is in line with this campaign's longer-run CPA of ${money(lr)}.`
            : lr !== null
              ? `Also ${pct(rc / lr - 1)} vs its longer-run CPA of ${money(lr)}.${a.target_cpa ? ` Target CPA is ${money(a.target_cpa)}.` : ''}`
              : a.target_cpa ? `Target CPA is ${money(a.target_cpa)}.` : 'No target CPA set for this account — compared against its own baseline.',
          metrics: { ...base, recent_cpa: r2(rc), baseline_cpa: r2(bc), long_run_cpa: r2(lr), target_cpa: a.target_cpa ?? null },
        });
      }
    }

    // ROAS drop (only where revenue is tracked)
    if (rr !== null && br !== null && br > 0 && c.baseline.revenue > 0) {
      const ratio = rr / br;
      const underTarget = a.target_roas ? rr <= a.target_roas * RULES.roas_drop.targetRatio : false;
      if (ratio <= RULES.roas_drop.ratio || underTarget) {
        const lr = c.longRun && c.longRun.days >= 21 && c.longRun.spend > 0 && c.longRun.revenue > 0 ? c.longRun.revenue / c.longRun.spend : null;
        const backToNormal = !underTarget && lr !== null && rr >= lr * 0.85;
        out.push({
          fingerprint: fp('roas_drop', c.id), rule: 'roas_drop',
          severity: backToNormal ? 'low' : ratio <= RULES.roas_drop.highRatio ? 'high' : 'medium',
          entity_type: 'campaign', entity_id: c.id, entity_name: c.name,
          title: `ROAS ${rr.toFixed(2)} vs ${br.toFixed(2)} baseline (${pct(ratio - 1)})`,
          detail: a.target_roas ? `Target ROAS is ${a.target_roas}.` : 'Compared against its own baseline.',
          metrics: { ...base, recent_roas: r2(rr), baseline_roas: r2(br), recent_revenue: r2(c.recent.revenue) },
        });
      }
    }
  }

  // ── Budget pacing (campaign budgets only; ad set budgets are skipped in v1) ──
  const yByCampaign = new Map(s.campaigns.map((c) => [c.id, c.yesterday.spend]));
  for (const b of s.budgets) {
    if (!b.daily_budget || b.daily_budget <= 0) continue;
    // Campaign is "active" but every ad set is paused or past its end date (ended boosts): nothing to pace.
    if ((b.live_adsets ?? 1) === 0) continue;
    // Budget too small to matter for this account.
    if (b.daily_budget * 7 < minSpend) continue;
    const y = yByCampaign.get(b.id) ?? 0;
    const ratio = y / b.daily_budget;
    if (ratio < RULES.underpacing.ratio) {
      out.push({
        fingerprint: fp('underpacing', b.id), rule: 'underpacing', severity: ratio < 0.2 ? 'medium' : 'low',
        entity_type: 'campaign', entity_id: b.id, entity_name: b.name,
        title: `Spent ${money(y)} of ${money(b.daily_budget)} daily budget yesterday (${(ratio * 100).toFixed(0)}%)`,
        detail: 'Campaign is active but not spending its budget — check bid caps, audience size, learning phase or ad approvals.',
        metrics: { yesterday_spend: r2(y), daily_budget: b.daily_budget, pacing: r2(ratio) },
      });
    } else if (ratio > RULES.overpacing.ratio) {
      out.push({
        fingerprint: fp('overpacing', b.id), rule: 'overpacing', severity: 'low',
        entity_type: 'campaign', entity_id: b.id, entity_name: b.name,
        title: `Spent ${money(y)} vs ${money(b.daily_budget)} daily budget yesterday (${(ratio * 100).toFixed(0)}%)`,
        detail: 'Meta can spend up to 75% over daily budget on a given day; flag only if it persists.',
        metrics: { yesterday_spend: r2(y), daily_budget: b.daily_budget, pacing: r2(ratio) },
      });
    }
  }

  // ── Creative fatigue (ad level) ─────────────────────
  const freqByAdset = s.adsets7d;
  const objectives = s.objectives || {};
  for (const ad of s.ads) {
    if (ad.recent.spend < minSpend / 2) continue;
    // CTR only matters for campaigns buying clicks/conversions; skip awareness, video views, engagement.
    const obj = ad.campaign_id ? objectives[ad.campaign_id] : null;
    if (obj && !CLICK_OBJECTIVES.has(obj)) continue;
    if (ad.baseline.impressions < RULES.ctr_fatigue.minBaselineImpr || ad.recent.impressions < RULES.ctr_fatigue.minRecentImpr) continue;
    const rc = ctr(ad.recent), bc = ctr(ad.baseline);
    if (rc === null || bc === null || bc === 0) continue;
    if (rc / bc <= RULES.ctr_fatigue.ratio) {
      out.push({
        fingerprint: fp('ctr_fatigue', ad.id), rule: 'ctr_fatigue', severity: 'medium',
        entity_type: 'ad', entity_id: ad.id, entity_name: ad.name,
        title: `CTR ${(rc * 100).toFixed(2)}% vs ${(bc * 100).toFixed(2)}% baseline (${pct(rc / bc - 1)})`,
        detail: `In campaign "${ad.parent || ''}". Likely creative fatigue — consider refreshing or rotating this creative.`,
        metrics: { recent_ctr: r2(rc * 100), baseline_ctr: r2(bc * 100), recent_impressions: ad.recent.impressions, recent_spend: r2(ad.recent.spend) },
      });
    }
  }

  // ── Frequency (ad set, 7-day) ───────────────────────
  for (const as of freqByAdset) {
    if (as.spend < minSpend) continue;
    const obj = as.campaign_id ? objectives[as.campaign_id] : null;
    if (obj && REACH_OBJECTIVES.has(obj)) continue; // high frequency is the point of reach buying
    if (as.frequency >= RULES.high_frequency.medium) {
      out.push({
        fingerprint: fp('high_frequency', as.id), rule: 'high_frequency',
        severity: as.frequency >= RULES.high_frequency.high ? 'high' : 'medium',
        entity_type: 'adset', entity_id: as.id, entity_name: as.name,
        title: `7-day frequency ${as.frequency.toFixed(2)}`,
        detail: `In campaign "${as.campaign_name}". The same people are seeing these ads repeatedly; expect rising CPA.`,
        metrics: { frequency_7d: r2(as.frequency), spend_7d: r2(as.spend) },
      });
    }
  }

  // ── Disapproved / with issues ───────────────────────
  for (const ad of s.issues) {
    out.push({
      fingerprint: fp('ad_disapproved', ad.id), rule: 'ad_disapproved',
      severity: ad.effective_status === 'DISAPPROVED' ? 'high' : 'medium',
      entity_type: 'ad', entity_id: ad.id, entity_name: ad.name,
      title: ad.effective_status === 'DISAPPROVED' ? 'Ad disapproved' : 'Ad has delivery issues',
      detail: `In campaign "${ad.campaign_name}".`,
      metrics: { effective_status: ad.effective_status, feedback: ad.feedback ?? null },
    });
  }

  out.push(...evaluateTracking(s, fp));
  if (s.structure?.length) out.push(...evaluateStructure(s.structure, fp, money));
  return out;
}

// ── Tracking health ────────────────────────────────────
// Meta's results can only be trusted if the pixel is firing; these checks look for the signs of a break.
/** Results that come from the website's pixel or Conversions API (as opposed to Meta-side results). */
export function isWebsiteResult(type: string | null | undefined) {
  if (!type) return false;
  return /^offsite_conversion\./.test(type) || ['purchase', 'omni_purchase', 'onsite_web_purchase', 'complete_registration'].includes(type);
}

function evaluateTracking(s: Snapshot, fp: (rule: string, id: string) => string): Fired[] {
  const out: Fired[] = [];
  const a = s.account, T = s.accountTotals, t = s.tracking;
  if (!T || T.yesterday.spend <= 0) return out; // only accounts that are delivering
  const perDay = (w: Win, k: 'recent' | 'baseline') => w[k] / (k === 'recent' ? w.recentDays : w.baselineDays);

  // 1. Pixel stopped receiving events
  if (t) {
    for (const p of t.pixels) {
      if (p.is_unavailable || !p.last_fired_time) continue;
      const hours = (Date.now() - new Date(p.last_fired_time).getTime()) / 3600000;
      if (hours > RULES.pixel_stale.hours) {
        out.push({
          fingerprint: fp('pixel_stale', p.id), rule: 'pixel_stale', severity: 'critical',
          entity_type: 'account', entity_id: p.id, entity_name: `Pixel ${p.name || p.id}`,
          title: `Pixel has not received any event for ${Math.round(hours)} hours`,
          detail: 'Ads are spending but the website is sending nothing to Meta. Conversions are not being counted and optimisation is running blind.',
          metrics: { hours_since_last_event: Math.round(hours), pixel_id: p.id },
        });
      }
    }
  }

  // 2. Conversion event volume fell while site traffic held
  if (t?.ev && t.event) {
    const r = perDay(t.ev, 'recent'), b = perDay(t.ev, 'baseline');
    const pvOk = t.pageview ? perDay(t.pageview, 'recent') >= perDay(t.pageview, 'baseline') * RULES.pixel_event_drop.trafficHeld : true;
    if (b >= RULES.pixel_event_drop.minDaily && r <= b * RULES.pixel_event_drop.ratio && pvOk) {
      out.push({
        fingerprint: fp('pixel_event_drop', a.id), rule: 'pixel_event_drop', severity: 'high',
        entity_type: 'account', entity_id: a.id, entity_name: a.name,
        title: `${t.event} events on the pixel down ${Math.round((1 - r / b) * 100)}% (${r.toFixed(1)}/day vs ${b.toFixed(1)}/day)`,
        detail: t.pageview
          ? 'Page views held steady, so people are still reaching the site. The conversion event itself is likely broken (checkout change, tag removed, CAPI down).'
          : 'Check Events Manager for this event; a site or checkout change often removes the tag.',
        metrics: { event: t.event, recent_per_day: Math.round(r * 10) / 10, baseline_per_day: Math.round(b * 10) / 10 },
      });
    }
  }

  // 3. Conversion rate from ads collapsed while clicks held
  // Only for results the website reports (pixel / CAPI). Instant-form leads, messages, profile visits
  // etc. are counted by Meta itself, so a drop there is a performance change, not a tracking break.
  if (isWebsiteResult(t?.mainResult ?? a.primary_action)) {
    const M = s.accountMain || T;
    const rc = M.recent.link_clicks, bc = M.baseline.link_clicks;
    if (M.baseline.results >= RULES.conversion_rate_drop.minBaselineResults && rc > 0 && bc > 0) {
      const rRate = M.recent.results / rc, bRate = M.baseline.results / bc;
      const clicksHeld = rc / 7 >= (bc / 7) * RULES.conversion_rate_drop.clicksHeld;
      if (clicksHeld && rRate <= bRate * RULES.conversion_rate_drop.ratio) {
        out.push({
          fingerprint: fp('conversion_rate_drop', a.id), rule: 'conversion_rate_drop', severity: 'high',
          entity_type: 'account', entity_id: a.id, entity_name: a.name,
          title: `Conversion rate from ads down ${Math.round((1 - rRate / bRate) * 100)}% while clicks held`,
          detail: 'The same number of people are clicking but far fewer conversions are recorded. Usually tracking, the ordering flow or the offer, not the ads.',
          metrics: { recent_conv_rate_pct: Math.round(rRate * 1000) / 10, baseline_conv_rate_pct: Math.round(bRate * 1000) / 10, recent_link_clicks: rc },
        });
      }
    }
  }

  // 3b. CRM lead-status feed for "conversion leads" ad sets has gone quiet
  for (const c of t?.crm || []) {
    const hours = c.last_fired_time ? (Date.now() - new Date(c.last_fired_time).getTime()) / 3600000 : null;
    if (hours === null || hours > RULES.crm_feed_stale.hours) {
      const days = hours === null ? null : Math.floor(hours / 24);
      out.push({
        fingerprint: fp('crm_feed_stale', c.id), rule: 'crm_feed_stale', severity: 'high',
        entity_type: 'account', entity_id: c.id, entity_name: `CRM dataset ${c.name || c.id}`,
        title: days === null ? 'CRM has never sent lead statuses to Meta' : `CRM hasn't sent lead statuses to Meta for ${days} days`,
        detail: `${c.adsets} live ad set${c.adsets === 1 ? '' : 's'} optimise for conversion leads, which learns from the statuses your CRM sends back (Qualified, Converted, Bad). Without them Meta optimises blind. Check the CRM → Meta sync or upload.`,
        metrics: { dataset_id: c.id, hours_since_last_status: hours === null ? null : Math.round(hours), adsets: c.adsets },
      });
    }
  }

  // 4. Meta reports far fewer results than the business's own orders (needs order data pushed in)
  if (t?.orders) {
    const oR = perDay(t.orders, 'recent'), oB = perDay(t.orders, 'baseline');
    const M2 = s.accountMain || T;
    const mR = M2.recent.results / 7, mB = M2.baseline.results / 7;
    if (oB > 0 && mB > 0 && oR >= oB * RULES.orders_gap.ordersHeld) {
      const shareR = mR / oR, shareB = mB / oB;
      if (shareR <= shareB * RULES.orders_gap.ratio) {
        out.push({
          fingerprint: fp('orders_gap', a.id), rule: 'orders_gap', severity: 'high',
          entity_type: 'account', entity_id: a.id, entity_name: a.name,
          title: `Meta is tracking ${Math.round(shareR * 100)}% of orders, down from ${Math.round(shareB * 100)}%`,
          detail: 'Real orders held steady but Meta is recording far fewer of them. Strong sign the pixel or Conversions API stopped sending purchases.',
          metrics: { orders_per_day: Math.round(oR * 10) / 10, meta_results_per_day: Math.round(mR * 10) / 10, baseline_share_pct: Math.round(shareB * 100) },
        });
      }
    }
  }
  return out;
}

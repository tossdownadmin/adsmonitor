import { resultLabel } from './meta';
import { setupOf } from './setup';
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
  adset_id?: string | null;
  adset_name?: string | null;
  status?: string | null; // ads: Meta effective_status
  setup_key?: string | null; // ad set goal + location + event ("type:<meta result>" when not synced)
  last3?: Window; // last 3 days: what's running now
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
  adsets?: EntityAgg[];
  adsets7d: { id: string; name: string; campaign_name: string; campaign_id?: string; spend: number; frequency: number }[];
  budgets: { id: string; name: string; daily_budget: number | null; live_adsets?: number }[];
  objectives?: Record<string, string | null>;
  tracking?: {
    pixels: { id: string; name: string; last_fired_time: any; is_unavailable: boolean; last_events?: Record<string, string> }[];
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
  // An account that can't run (unpaid, disabled, in review…) gets only that one alert: everything else
  // (performance, pixels, delivery) is noise until it's fixed, and the other open alerts close on this sync.
  if (a.account_status && a.account_status !== 1) return out;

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

  // ── Campaign efficiency, like for like ──────────────
  // A campaign's total can move just because its mix changed: an ad set paused, a new one started, or ad
  // sets with different goals adding up different kinds of results. So inside each campaign:
  //  1. ad sets are grouped by goal (performance goal + conversion location) and each group is compared
  //     only with its own last week;
  //  2. a rise caused by ad sets that are now off is ignored when what's running now (last 3 days) is fine;
  //  3. when it is real, the alert names the ad set(s) behind it, and lands on the ad set itself when one
  //     ad set is the whole story, with the ad inside it that drives the cost.
  const adsetsBy = new Map<string, EntityAgg[]>();
  for (const x of s.adsets || []) {
    const cid = String(x.campaign_id);
    if (!adsetsBy.has(cid)) adsetsBy.set(cid, []);
    adsetsBy.get(cid)!.push(x);
  }
  const sumW = (list: Window[]): Window => list.reduce((t, w) => ({
    spend: t.spend + w.spend, impressions: t.impressions + w.impressions, clicks: t.clicks + w.clicks,
    link_clicks: t.link_clicks + w.link_clicks, results: t.results + w.results, revenue: t.revenue + w.revenue,
  }), { spend: 0, impressions: 0, clicks: 0, link_clicks: 0, results: 0, revenue: 0 });
  const keyLabel = (key: string | null | undefined, type: string | null | undefined) => {
    const k = String(key || '');
    if (k && !k.startsWith('type:')) {
      const [g, dt, ev] = k.split('|');
      const st = setupOf(g, dt, ev || null);
      if (st) return st.result.replace(/^([A-Z])(?=[a-z]*\b)/, (m, _c, _i, str) => (/^(Instagram|Facebook|WhatsApp|Messenger)/.test(str) ? m : m.toLowerCase()));
    }
    return resultLabel(type);
  };
  const one = (label: string) => label.replace(/ies$/, 'y').replace(/s$/, '');
  // The ad inside an ad set that drives its cost (most spend, cost well above the ad set's).
  const worstAd = (adsetId: string, cost: number) => {
    const list = s.ads.filter((d) => d.adset_id === adsetId && d.recent.spend > 0);
    if (list.length < 2) return null;
    const top = [...list].sort((x, y) => y.recent.spend - x.recent.spend)[0];
    const c = cpa(top.recent);
    return (c === null && top.recent.spend >= cost) || (c !== null && c >= cost * 1.25) ? { ad: top, cost: c } : null;
  };

  for (const c of s.campaigns) {
    const sets = adsetsBy.get(String(c.id)) || [];
    const groups = new Map<string, EntityAgg[]>();
    for (const x of sets.length ? sets : [{ ...c, setup_key: `type:${c.result_type}` } as EntityAgg]) {
      const k = x.setup_key || `type:${x.result_type}`;
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k)!.push(x);
    }
    const multiGoal = groups.size > 1;

    for (const [key, list] of groups) {
      const recent = sumW(list.map((x) => x.recent)), baseline = sumW(list.map((x) => x.baseline));
      if (recent.spend < minSpend) continue;
      const label = keyLabel(key, list[0].result_type);
      const rc = cpa(recent), bc = cpa(baseline);
      const live = list.filter((x) => (x.last3?.spend || 0) > 0);
      const liveNow = sumW(live.map((x) => x.last3!));
      const goalNote = multiGoal ? ` Only ad sets optimising for ${label} are counted; the campaign's other ad sets have a different goal.` : '';
      const fpId = multiGoal ? `${c.id}:${key}` : c.id;
      const base = { recent_spend: r2(recent.spend), recent_results: recent.results, baseline_results: baseline.results };
      const nameOf = (x: EntityAgg) => `"${x.name}"`;

      // Zero results: nothing at all for this goal in 7 days.
      const refCpa = a.target_cpa || bc;
      if (recent.results === 0 && refCpa && baseline.results > 0 && recent.spend >= refCpa * RULES.zero_results.cpaMultiple) {
        const single = list.filter((x) => x.recent.spend > 0);
        const onAdset = single.length === 1 && sets.length > 1;
        out.push({
          fingerprint: fp('zero_results', onAdset ? single[0].id : fpId), rule: 'zero_results', severity: 'high',
          entity_type: onAdset ? 'adset' : 'campaign', entity_id: onAdset ? single[0].id : c.id, entity_name: onAdset ? single[0].name : c.name,
          title: `${money(recent.spend)} spent in 7 days with 0 ${label}`,
          detail: `${onAdset ? `In campaign "${c.name}". ` : ''}Last week this cost ${money(bc)} each. Possible tracking break, landing page issue, or audience/creative collapse.${goalNote}`,
          metrics: { ...base, baseline_cpa: r2(bc), target_cpa: a.target_cpa ?? null },
        });
        continue;
      }

      // Cost per result up
      if (rc !== null && bc !== null && baseline.results >= RULES.cpa_spike.minBaselineResults) {
        const ratio = rc / bc;
        const overTarget = a.target_cpa ? rc >= a.target_cpa * RULES.cpa_spike.targetRatio : false;
        if (ratio >= RULES.cpa_spike.ratio || overTarget) {
          // Each ad set against its own last week; a new ad set against the group's last week.
          const judged = list.filter((x) => x.recent.spend > 0).map((x) => {
            const own = cpa(x.recent), ref = x.baseline.results >= 3 ? cpa(x.baseline) : bc;
            const isNew = x.baseline.spend === 0;
            const worse = own === null ? x.recent.spend >= (ref || bc) : ref !== null && own / ref >= RULES.cpa_spike.ratio;
            // Recovered: the last 3 days are back near normal (e.g. the bad ad was paused and a better one took over).
            const l3 = x.last3 && x.last3.results >= 3 ? cpa(x.last3) : null;
            const recovered = worse && l3 !== null && ref !== null && l3 < ref * RULES.cpa_spike.ratio;
            return { x, own, ref, isNew, bad: worse && !recovered, recovered, live: (x.last3?.spend || 0) > 0 };
          });
          const culprits = judged.filter((j) => j.bad);
          const liveCost = cpa(liveNow);
          const liveOk = live.length > 0 && liveCost !== null && liveCost < bc * RULES.cpa_spike.ratio && !(a.target_cpa && liveCost >= a.target_cpa * RULES.cpa_spike.targetRatio);
          // Mix change only: what's bad is already off, and what runs now is fine (or nothing for this goal runs now).
          if ((liveOk || !live.length) && culprits.every((j) => !j.live)) continue;
          // No single ad set got worse: the total moved because spend shifted between ad sets.
          if (!culprits.length && !overTarget) continue;

          const lr = !multiGoal && c.longRun && c.longRun.days >= 21 && c.longRun.results >= 10 ? c.longRun.spend / c.longRun.results : null;
          const backToNormal = !overTarget && lr !== null && rc <= lr * 1.2;
          const liveCulprits = culprits.filter((j) => j.live);
          const target = liveCulprits.length === 1 && sets.length > 1 ? liveCulprits[0] : null;
          const good = judged.filter((j) => !j.bad && j.live);
          const parts: string[] = [];
          if (target) parts.push(`In campaign "${c.name}".`);
          if (!target && culprits.length && sets.length > 1) parts.push(`Driven by ${culprits.slice(0, 3).map((j) => `${nameOf(j.x)} (${j.own === null ? 'no results' : money(j.own)}${j.isNew ? ', new this week' : ''}${j.live ? '' : ', now off'})`).join(', ')}.`);
          const rec = judged.filter((j) => j.recovered);
          if (rec.length) parts.push(`Back to normal in the last 3 days: ${rec.slice(0, 3).map((j) => nameOf(j.x)).join(', ')}.`);
          if (good.length) parts.push(`Running fine: ${good.slice(0, 3).map((j) => `${nameOf(j.x)} at ${money(j.own)}`).join(', ')}.`);
          const w = target ? worstAd(target.x.id, target.own ?? rc) : null;
          if (w) parts.push(`Most of it is the ad "${w.ad.name}" at ${w.cost === null ? 'no results' : money(w.cost)} each.`);
          if (backToNormal) parts.push(`Last week was unusually cheap; ${money(rc)} is in line with the longer-run ${money(lr)}.`);
          else if (lr !== null) parts.push(`Also ${pct(rc / lr - 1)} vs its longer-run ${money(lr)}.`);
          parts.push(a.target_cpa ? `Target is ${money(a.target_cpa)}.` : target?.isNew ? 'New this week; compared with what this goal cost the campaign last week.' : 'No target set; compared with its own last week.');
          if (goalNote) parts.push(goalNote.trim());
          const tc = target ? target.own : rc, tb = target ? target.ref : bc;
          const tr = tc !== null && tb ? tc / tb : ratio;
          out.push({
            fingerprint: fp('cpa_spike', target ? target.x.id : fpId), rule: 'cpa_spike',
            severity: backToNormal ? 'low' : tr >= RULES.cpa_spike.highRatio ? 'high' : 'medium',
            entity_type: target ? 'adset' : 'campaign', entity_id: target ? target.x.id : c.id, entity_name: target ? target.x.name : c.name,
            title: tc === null
              ? `${money(target ? target.x.recent.spend : recent.spend)} spent in 7 days with 0 ${label} (${money(tb)} each ${target?.isNew ? 'for the campaign ' : ''}last week)`
              : `Cost per ${one(label)} ${money(tc)} vs ${money(tb)} ${target?.isNew ? 'for the campaign ' : ''}last week (${pct(tr - 1)})`,
            detail: parts.join(' '),
            metrics: { ...base, recent_cpa: r2(tc), baseline_cpa: r2(tb), live_cpa_3d: r2(liveCost), long_run_cpa: r2(lr), target_cpa: a.target_cpa ?? null },
          });
        }
      }

      // ROAS drop (only where revenue is tracked), with the same mix check.
      const rr = roas(recent), br = roas(baseline);
      if (rr !== null && br !== null && br > 0 && baseline.revenue > 0) {
        const ratio = rr / br;
        const underTarget = a.target_roas ? rr <= a.target_roas * RULES.roas_drop.targetRatio : false;
        const liveRoas = roas(liveNow);
        const liveOk = liveRoas !== null && liveNow.revenue > 0 && liveRoas > br * RULES.roas_drop.ratio && !(a.target_roas && liveRoas <= a.target_roas * RULES.roas_drop.targetRatio);
        if ((ratio <= RULES.roas_drop.ratio || underTarget) && !liveOk) {
          const lr = !multiGoal && c.longRun && c.longRun.days >= 21 && c.longRun.spend > 0 && c.longRun.revenue > 0 ? c.longRun.revenue / c.longRun.spend : null;
          const backToNormal = !underTarget && lr !== null && rr >= lr * 0.85;
          const weak = list.filter((x) => x.recent.spend > 0 && (roas(x.recent) ?? 0) < br * RULES.roas_drop.ratio).sort((x, y) => y.recent.spend - x.recent.spend);
          out.push({
            fingerprint: fp('roas_drop', fpId), rule: 'roas_drop',
            severity: backToNormal ? 'low' : ratio <= RULES.roas_drop.highRatio ? 'high' : 'medium',
            entity_type: 'campaign', entity_id: c.id, entity_name: c.name,
            title: `ROAS ${rr.toFixed(2)} vs ${br.toFixed(2)} last week (${pct(ratio - 1)})`,
            detail: [weak.length && sets.length > 1 ? `Weakest: ${weak.slice(0, 3).map((x) => `${nameOf(x)} at ${(roas(x.recent) ?? 0).toFixed(2)}`).join(', ')}.` : '',
              liveRoas !== null ? `Last 3 days: ${liveRoas.toFixed(2)}.` : '',
              a.target_roas ? `Target ROAS is ${a.target_roas}.` : 'Compared against its own last week.', goalNote.trim()].filter(Boolean).join(' '),
            metrics: { ...base, recent_roas: r2(rr), baseline_roas: r2(br), live_roas_3d: r2(liveRoas), recent_revenue: r2(recent.revenue) },
          });
        }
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

  // ── Ads with results that lost their spend ──────────
  // Meta concentrates an ad set's spend on one or two ads fast, and can starve ads that were converting
  // fine. Flag live ads that got results at a decent cost (last week, or early this week) whose spend
  // was then cut by 70%+, alongside the ads winning now, so they can get a fair test.
  {
    const SW = RULES.starved_winner;
    const byAdset = new Map<string, EntityAgg[]>();
    for (const d of s.ads) if (d.adset_id) { if (!byAdset.has(d.adset_id)) byAdset.set(d.adset_id, []); byAdset.get(d.adset_id)!.push(d); }
    for (const [adsetId, list] of byAdset) {
      if (list.length < 2 || !list.some((d) => (d.last3?.spend || 0) > 0)) continue; // ad set must still be delivering
      const sumOf = (k: 'recent' | 'baseline') => list.reduce((t, d) => ({ spend: t.spend + d[k].spend, results: t.results + d[k].results }), { spend: 0, results: 0 });
      const B = sumOf('baseline'), R = sumOf('recent');
      const bCost = B.results > 0 ? B.spend / B.results : null, rCost = R.results > 0 ? R.spend / R.results : null;
      const label = keyLabel(list[0].setup_key, list[0].result_type);
      const starved: { d: EntityAgg; why: string; drop: number }[] = [];
      for (const d of list) {
        if (d.status && d.status !== 'ACTIVE') continue; // paused on purpose: not Meta's doing
        const c1 = cpa(d.baseline);
        // (a) results last week at a decent cost, spend cut this week
        // "Decent cost" = no worse than what the ad set paid per result last week or pays now, whichever is higher.
        const ref = Math.max(bCost ?? 0, rCost ?? 0) || null;
        if (d.baseline.results >= SW.minResults && c1 !== null && ref !== null && c1 <= ref * SW.costTolerance && d.recent.spend <= d.baseline.spend * (1 - SW.spendDrop)) {
          const drop = 1 - d.recent.spend / d.baseline.spend;
          starved.push({ d, drop, why: `${d.baseline.results} ${label} last week at ${money(c1)} each, spend down ${Math.round(drop * 100)}% this week` });
          continue;
        }
        // (b) results early this week, then spend cut in the last 3 days
        const early = d.recent.spend - (d.last3?.spend || 0), c2 = cpa(d.recent);
        const earlyDaily = early / 4, lateDaily = (d.last3?.spend || 0) / 3;
        if (d.recent.results >= SW.minResults && c2 !== null && ref !== null && c2 <= ref * SW.costTolerance && earlyDaily > 0 && lateDaily <= earlyDaily * (1 - SW.spendDrop)) {
          const drop = 1 - lateDaily / earlyDaily;
          starved.push({ d, drop, why: `${d.recent.results} ${label} this week at ${money(c2)} each, daily spend down ${Math.round(drop * 100)}% in the last 3 days` });
        }
      }
      if (!starved.length) continue;
      const starvedIds = new Set(starved.map((x) => x.d.id));
      const winners = list.filter((d) => !starvedIds.has(d.id) && d.recent.results >= SW.minResults && (d.last3?.spend || 0) > 0)
        .sort((x, y) => (cpa(x.recent) ?? Infinity) - (cpa(y.recent) ?? Infinity)).slice(0, 2);
      const short = (n: string) => (n.length > 32 ? n.slice(0, 30).trimEnd() + '…' : n);
      const testSet = [...starved.map((x) => x.d), ...winners];
      out.push({
        fingerprint: fp('starved_winner', adsetId), rule: 'starved_winner', severity: 'medium',
        entity_type: 'adset', entity_id: adsetId, entity_name: list[0].adset_name || adsetId,
        title: `${starved.length} ad${starved.length === 1 ? '' : 's'} with ${label} lost ${starved.length === 1 ? 'its' : 'their'} spend (${starved.slice(0, 2).map((x) => `${short(x.d.name)} −${Math.round(x.drop * 100)}%`).join(', ')}${starved.length > 2 ? ', …' : ''})`,
        detail: [
          `In campaign "${list[0].parent || ''}". Meta moved the budget away from ads that were converting: ${starved.map((x) => `"${x.d.name}" (${x.why})`).join('; ')}.`,
          winners.length ? `Spend went to ${winners.map((d) => `"${d.name}" (${d.recent.results} ${label} this week at ${money(cpa(d.recent))} each)`).join(' and ')}.` : '',
          `Give ${testSet.length > 1 ? `these ${testSet.length}` : 'it'} a fair test: duplicate ${testSet.length > 1 ? 'them' : 'it'} into a new ad set with its own equal budget (ABO) for 5–7 days, keep the current ad set running, then scale whichever keeps cost per ${one(label)} lowest.`,
        ].filter(Boolean).join(' '),
        metrics: {
          starved_ads: starved.length, winning_ads: winners.length,
          starved: starved.map((x) => ({ id: x.d.id, name: x.d.name, why: x.why })),
          winners: winners.map((d) => ({ id: d.id, name: d.name })),
        },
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

/** "14 Dec, 7 PM (5 h ago)" in Pakistan time: when Events Manager last received something. */
export function seenAt(iso: string | null | undefined) {
  if (!iso) return 'never in the last 10 days';
  const d = new Date(iso);
  const h = Math.max(0, (Date.now() - d.getTime()) / 3600000);
  const ago = h < 1 ? 'under an hour ago' : h < 48 ? `${Math.round(h)} h ago` : `${Math.round(h / 24)} days ago`;
  return `${d.toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: 'numeric', hour12: true, timeZone: 'Asia/Karachi' })} (${ago})`;
}

function evaluateTracking(s: Snapshot, fp: (rule: string, id: string) => string): Fired[] {
  const out: Fired[] = [];
  const a = s.account, T = s.accountTotals, t = s.tracking;
  if (!T || T.yesterday.spend <= 0) return out; // only accounts that are delivering
  const perDay = (w: Win, k: 'recent' | 'baseline') => w[k] / (k === 'recent' ? w.recentDays : w.baselineDays);
  // Newest time Events Manager received this event on any pixel the live ads optimise on.
  const lastOf = (ev: string) => (t?.pixels || []).map((p) => p.last_events?.[ev]).filter(Boolean).sort().pop() || null;

  // 1. Pixel stopped receiving events
  if (t) {
    for (const p of t.pixels) {
      if (p.is_unavailable || !p.last_fired_time) continue;
      const hours = (Date.now() - new Date(p.last_fired_time).getTime()) / 3600000;
      if (hours > RULES.pixel_stale.hours) {
        out.push({
          fingerprint: fp('pixel_stale', p.id), rule: 'pixel_stale', severity: 'critical',
          entity_type: 'account', entity_id: p.id, entity_name: `Pixel ${p.name || p.id}`,
          title: `Pixel has not received any event for ${hours >= 48 ? `${Math.round(hours / 24)} days` : `${Math.round(hours)} hours`}`,
          detail: `Events Manager: last event of any kind received ${seenAt(p.last_fired_time)}${t.event && p.last_events?.[t.event] ? `, last ${t.event} ${seenAt(p.last_events[t.event])}` : ''}. Ads optimising on this pixel are spending, but the website is sending nothing to Meta, so conversions are not counted and delivery is optimising blind.`,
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
        detail: [
          `Events Manager: last ${t.event} received ${seenAt(lastOf(t.event))}${t.pageview ? `, last PageView ${seenAt(lastOf('PageView'))}` : ''}.`,
          t.pageview
            ? 'Page views held steady, so people still reach the site; the conversion event itself is likely broken (checkout change, tag removed, CAPI down).'
            : 'A site or checkout change often removes the event tag.',
        ].join(' '),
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

/**
 * Structure & audience checks. Works out for each campaign whether the budget sits on the campaign
 * (CBO, "Advantage campaign budget") or on its ad sets (ABO), and judges it accordingly.
 * Everything here comes from Meta's own data: learning status, budgets, bid strategy, targeting and
 * Meta's audience-size estimate. Exact audience overlap % is not available through the API, so
 * overlap is judged from the targeting itself (same area, ages, genders, custom audiences).
 */
import type { Fired } from './rules';
import { STRUCTURE } from './rules-config';
import { resultLabel } from './meta';

export type AdsetStructure = {
  id: string; name: string; campaign_id: string; campaign_name: string | null;
  optimization_goal: string | null; destination_type: string | null; bid_strategy: string | null;
  daily_budget: number | null; lifetime_budget: number | null; camp_daily: number | null; camp_lifetime: number | null;
  learning_status: string | null; targeting: any; audience_upper: number | null;
  spend7: number; results7: number; spend3: number; rtype: string | null;
};

const isCBO = (a: AdsetStructure) => a.camp_daily !== null || a.camp_lifetime !== null;
const CAPPED = new Set(['COST_CAP', 'LOWEST_COST_WITH_BID_CAP', 'LOWEST_COST_WITH_MIN_ROAS']);
const CAP_NAME: Record<string, string> = { COST_CAP: 'cost cap', LOWEST_COST_WITH_BID_CAP: 'bid cap', LOWEST_COST_WITH_MIN_ROAS: 'minimum ROAS' };

// ── Targeting overlap ─────────────────────────────────────────
const R_EARTH = 6371;
const toKm = (c: any) => Number(c.radius || 0) * (String(c.distance_unit || 'mile') === 'kilometer' ? 1 : 1.609);

function distKm(a: any, b: any) {
  const rad = (x: number) => (x * Math.PI) / 180;
  const dLat = rad(b.latitude - a.latitude), dLon = rad(b.longitude - a.longitude);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.latitude)) * Math.cos(rad(b.latitude)) * Math.sin(dLon / 2) ** 2;
  return 2 * R_EARTH * Math.asin(Math.sqrt(h));
}

/** Share of the smaller circle covered by the larger one (0..1). */
function circleOverlap(r1: number, r2: number, d: number) {
  if (d >= r1 + r2) return 0;
  const small = Math.min(r1, r2), big = Math.max(r1, r2);
  if (d <= big - small) return 1;
  const a1 = r1 * r1 * Math.acos((d * d + r1 * r1 - r2 * r2) / (2 * d * r1));
  const a2 = r2 * r2 * Math.acos((d * d + r2 * r2 - r1 * r1) / (2 * d * r2));
  const a3 = 0.5 * Math.sqrt((-d + r1 + r2) * (d + r1 - r2) * (d - r1 + r2) * (d + r1 + r2));
  return Math.min(1, (a1 + a2 - a3) / (Math.PI * small * small));
}

const geoKeys = (g: any) => {
  const keys = new Set<string>();
  for (const c of g?.countries || []) keys.add(`country:${c}`);
  for (const r of g?.regions || []) keys.add(`region:${r.key}`);
  for (const c of g?.cities || []) keys.add(`city:${c.key}:${c.radius ?? ''}`);
  for (const z of g?.zips || []) keys.add(`zip:${z.key}`);
  for (const m of g?.geo_markets || []) keys.add(`dma:${m.key}`);
  return keys;
};

/** How much of the smaller ad set's area the other one also covers (0..1). */
export function geoOverlap(ta: any, tb: any) {
  const ga = ta?.geo_locations || {}, gb = tb?.geo_locations || {};
  const ca: any[] = ga.custom_locations || [], cb: any[] = gb.custom_locations || [];
  let best = 0;
  for (const x of ca) for (const y of cb) {
    if (x.latitude == null || y.latitude == null) continue;
    best = Math.max(best, circleOverlap(toKm(x), toKm(y), distKm(x, y)));
  }
  const ka = geoKeys(ga), kb = geoKeys(gb);
  if (ka.size && kb.size) {
    const shared = [...ka].filter((k) => kb.has(k)).length;
    best = Math.max(best, shared / Math.min(ka.size, kb.size));
  }
  return best;
}

function ageOverlap(ta: any, tb: any) {
  const lo = Math.max(ta?.age_min ?? 18, tb?.age_min ?? 18), hi = Math.min(ta?.age_max ?? 65, tb?.age_max ?? 65);
  if (hi < lo) return 0;
  const spanA = (ta?.age_max ?? 65) - (ta?.age_min ?? 18), spanB = (tb?.age_max ?? 65) - (tb?.age_min ?? 18);
  return (hi - lo) / Math.max(1, Math.min(spanA, spanB));
}

const genderOverlap = (ta: any, tb: any) => {
  const a: number[] = ta?.genders || [], b: number[] = tb?.genders || [];
  return !a.length || !b.length || a.some((g) => b.includes(g)) ? 1 : 0;
};

const audiences = (t: any) => new Set<string>((t?.custom_audiences || []).map((c: any) => String(c.id)));
const excluded = (t: any) => new Set<string>((t?.excluded_custom_audiences || []).map((c: any) => String(c.id)));

/** Estimated share of the smaller ad set's people the other ad set also targets (0..1), from targeting only. */
export function targetingOverlap(ta: any, tb: any) {
  // One ad set excludes the other's audience: they are built not to overlap.
  const inA = audiences(ta), inB = audiences(tb);
  if ([...inA].some((id) => excluded(tb).has(id)) || [...inB].some((id) => excluded(ta).has(id))) return 0;
  // Different custom audiences on both sides (e.g. two different retargeting lists): can't judge, assume low.
  if (inA.size && inB.size && ![...inA].some((id) => inB.has(id))) return 0;
  return geoOverlap(ta, tb) * ageOverlap(ta, tb) * genderOverlap(ta, tb);
}

// ── Checks ─────────────────────────────────────────────────────
export function evaluateStructure(
  rows: AdsetStructure[], fp: (rule: string, id: string) => string, money: (x: number | null) => string,
): Fired[] {
  const out: Fired[] = [];
  const live = rows.filter((a) => a.spend7 > 0);
  const byCampaign = new Map<string, AdsetStructure[]>();
  for (const a of live) byCampaign.set(a.campaign_id, [...(byCampaign.get(a.campaign_id) || []), a]);

  // CPA per campaign and result type over 7 days (the yardstick for "is this budget enough").
  const cpaOf = (list: AdsetStructure[]) => {
    const s = list.reduce((x, a) => x + a.spend7, 0), r = list.reduce((x, a) => x + a.results7, 0);
    return r > 0 ? s / r : null;
  };

  const fragmented = new Set<string>();

  for (const [campaignId, list] of byCampaign) {
    const cbo = isCBO(list[0]);
    const campName = list[0].campaign_name || campaignId;
    const type = list[0].rtype;
    const label = resultLabel(type);
    const sameType = list.filter((a) => a.rtype === type);
    const cpa = cpaOf(sameType);
    const weekResults = sameType.reduce((x, a) => x + a.results7, 0);
    const limited = sameType.filter((a) => a.learning_status === 'FAIL').length;

    // 1. Too many ad sets for the results they share: each learns from too little.
    if (sameType.length >= STRUCTURE.fragmented.minAdsets && weekResults > 0
        && weekResults / sameType.length < STRUCTURE.fragmented.resultsPerAdset) {
      fragmented.add(campaignId);
      out.push({
        fingerprint: fp('fragmented', campaignId), rule: 'fragmented', severity: 'medium',
        entity_type: 'campaign', entity_id: campaignId, entity_name: campName,
        title: `${sameType.length} ad sets sharing ${weekResults} ${label} a week`,
        detail: `The ${cbo ? 'campaign budget (CBO)' : 'budget (ABO, set on each ad set)'} is split across ${sameType.length} ad sets, so each gets about ${(weekResults / sameType.length).toFixed(1)} ${label} a week to learn from.`
          + (limited ? ` Meta already shows ${limited} of them as learning limited.` : '')
          + ` Merging into ${Math.max(1, Math.ceil(sameType.length / 3))} ad set${sameType.length > 3 ? 's' : ''} gives Meta more to learn from per ad set.`,
        metrics: { setup: cbo ? 'CBO' : 'ABO', adsets: sameType.length, results_7d: weekResults, cpa_7d: cpa, learning_limited: limited },
      });
    }

    // 2. CBO: Meta pours almost everything into one ad set; the others barely run.
    if (cbo && list.length >= STRUCTURE.cboConcentration.minAdsets) {
      const total = list.reduce((x, a) => x + a.spend7, 0);
      const top = [...list].sort((x, y) => y.spend7 - x.spend7)[0];
      if (total > 0 && top.spend7 / total >= STRUCTURE.cboConcentration.share) {
        out.push({
          fingerprint: fp('cbo_concentration', campaignId), rule: 'cbo_concentration', severity: 'low',
          entity_type: 'campaign', entity_id: campaignId, entity_name: campName,
          title: `${Math.round((top.spend7 / total) * 100)}% of the campaign budget goes to one ad set`,
          detail: `Meta is spending almost all of this CBO budget on "${top.name}". The other ${list.length - 1} ad set${list.length > 2 ? 's' : ''} barely deliver: switch them off or move them to their own campaign. If "${top.name}" tires, the whole campaign drops with it.`,
          metrics: { setup: 'CBO', top_adset: top.name, top_share_pct: Math.round((top.spend7 / total) * 100), adsets: list.length },
        });
      }
    }

    // 3. CBO: the campaign budget spread across its ad sets buys too few results per ad set.
    if (cbo && !fragmented.has(campaignId) && cpa && list[0].camp_daily && list.length >= 2) {
      const perAdsetWeek = (list[0].camp_daily * 7) / list.length / cpa;
      if (perAdsetWeek < STRUCTURE.thinBudget.resultsPerWeek) {
        out.push({
          fingerprint: fp('thin_budget', campaignId), rule: 'thin_budget', severity: 'low',
          entity_type: 'campaign', entity_id: campaignId, entity_name: campName,
          title: `Campaign budget spread over ${list.length} ad sets buys about ${perAdsetWeek.toFixed(1)} ${label} each a week`,
          detail: `At the current cost (${money(cpa)} per result), ${money(list[0].camp_daily)} a day across ${list.length} ad sets is too little for each to learn. Fewer ad sets or a bigger campaign budget.`,
          metrics: { setup: 'CBO', daily_budget: list[0].camp_daily, adsets: list.length, cpa_7d: cpa },
        });
      }
    }
  }

  for (const a of live) {
    const cbo = isCBO(a);
    const label = resultLabel(a.rtype);
    const sameCampaign = live.filter((x) => x.campaign_id === a.campaign_id && x.rtype === a.rtype);
    const cpa = cpaOf(sameCampaign);

    // 4. Meta's own verdict: not enough conversions to finish learning.
    if (a.learning_status === 'FAIL' && !fragmented.has(a.campaign_id)) {
      out.push({
        fingerprint: fp('learning_limited', a.id), rule: 'learning_limited', severity: 'medium',
        entity_type: 'adset', entity_id: a.id, entity_name: a.name,
        title: 'Learning limited',
        detail: `Meta says this ad set isn't getting enough ${label} to finish learning (${a.results7} in 7 days). `
          + (cbo
            ? 'It sits in a CBO campaign: reduce the number of ad sets in the campaign so each gets more of the budget, or widen the audience.'
            : `It has its own budget (ABO, ${money(a.daily_budget)}/day): raise it, merge it with a similar ad set, or widen the audience.`),
        metrics: { setup: cbo ? 'CBO' : 'ABO', results_7d: a.results7, spend_7d: a.spend7, daily_budget: cbo ? a.camp_daily : a.daily_budget },
      });
    }

    // 5. ABO: this ad set's own budget can't buy enough results to learn.
    if (!cbo && !fragmented.has(a.campaign_id) && a.learning_status !== 'FAIL' && cpa && a.daily_budget) {
      const perWeek = (a.daily_budget * 7) / cpa;
      if (perWeek < STRUCTURE.thinBudget.resultsPerWeek) {
        out.push({
          fingerprint: fp('thin_budget', a.id), rule: 'thin_budget', severity: 'low',
          entity_type: 'adset', entity_id: a.id, entity_name: a.name,
          title: `Budget buys about ${perWeek.toFixed(1)} ${label} a week`,
          detail: `At ${money(cpa)} per result, ${money(a.daily_budget)} a day is too little for Meta to learn who converts. Raise the budget or merge it with a similar ad set.`,
          metrics: { setup: 'ABO', daily_budget: a.daily_budget, cpa_7d: cpa, results_per_week: Math.round(perWeek * 10) / 10 },
        });
      }
    }

    // 6. Cost or bid cap set so tight the ad set barely spends.
    const budget = cbo ? null : a.daily_budget; // CBO budgets are shared, so only judge ABO ad sets on spend vs budget
    if (a.bid_strategy && CAPPED.has(a.bid_strategy) && budget && a.spend3 / 3 < budget * STRUCTURE.capUnderdelivery.spendShare) {
      out.push({
        fingerprint: fp('cap_underdelivery', a.id), rule: 'cap_underdelivery', severity: 'medium',
        entity_type: 'adset', entity_id: a.id, entity_name: a.name,
        title: `${CAP_NAME[a.bid_strategy]} is holding back delivery (${Math.round((a.spend3 / 3 / budget) * 100)}% of budget spent)`,
        detail: `This ad set uses a ${CAP_NAME[a.bid_strategy]} and spent ${money(a.spend3 / 3)} a day over the last 3 days against a ${money(budget)} budget. The cap is likely below what results cost right now: raise it or switch to highest volume.`,
        metrics: { bid_strategy: a.bid_strategy, spend_per_day_3d: Math.round((a.spend3 / 3) * 100) / 100, daily_budget: budget },
      });
    }

    // 7. Audience too small to deliver well.
    if (a.audience_upper !== null && a.audience_upper > 0 && a.audience_upper < STRUCTURE.narrowAudience.maxPeople) {
      out.push({
        fingerprint: fp('narrow_audience', a.id), rule: 'narrow_audience', severity: 'medium',
        entity_type: 'adset', entity_id: a.id, entity_name: a.name,
        title: `Audience of only about ${a.audience_upper.toLocaleString('en-US')} people`,
        detail: 'Meta estimates the targeting can reach very few people. Delivery stalls and the same people see the ad again and again. Widen the radius, ages or interests, or turn on Advantage+ audience.',
        metrics: { audience_upper: a.audience_upper },
      });
    }

    // 8. Location set to "people travelling in this area" only: residents are left out.
    const types: string[] = a.targeting?.geo_locations?.location_types || [];
    if (types.length && types.every((t) => t === 'travel_in')) {
      out.push({
        fingerprint: fp('travel_only', a.id), rule: 'travel_only', severity: 'low',
        entity_type: 'adset', entity_id: a.id, entity_name: a.name,
        title: 'Targets only people travelling in the area',
        detail: 'Location is set to "people travelling in this location", which leaves out the people who live there. For a restaurant you usually want "people who live in or were recently in this location".',
        metrics: { location_types: types },
      });
    }
  }

  // 9. Ad sets aiming at the same people with the same goal: they split what Meta learns.
  // (Ads from one account don't bid against each other in the auction; the cost is split learning.)
  const pairs: [AdsetStructure, AdsetStructure, number][] = [];
  for (let i = 0; i < live.length; i++) for (let j = i + 1; j < live.length; j++) {
    const x = live[i], y = live[j];
    if (!x.targeting || !y.targeting || x.rtype !== y.rtype || x.optimization_goal !== y.optimization_goal) continue;
    const o = targetingOverlap(x.targeting, y.targeting);
    if (o >= STRUCTURE.overlap.share) pairs.push([x, y, o]);
  }
  // Group overlapping ad sets into clusters so 4 look-alike ad sets make one alert, not six.
  const parent = new Map<string, string>();
  const find = (k: string): string => {
    if (!parent.has(k)) parent.set(k, k);
    let r = k;
    while (parent.get(r) !== r) r = parent.get(r)!;
    return r;
  };
  for (const [x, y] of pairs) parent.set(find(x.id), find(y.id));
  const clusters = new Map<string, AdsetStructure[]>();
  for (const [x, y] of pairs) for (const a of [x, y]) {
    const root = find(a.id);
    const list = clusters.get(root) || [];
    if (!list.some((b) => b.id === a.id)) list.push(a);
    clusters.set(root, list);
  }
  for (const list of clusters.values()) {
    const ids = list.map((a) => a.id).sort();
    const maxO = Math.max(...pairs.filter(([x, y]) => ids.includes(x.id) && ids.includes(y.id)).map((p) => p[2]));
    const campaigns = new Set(list.map((a) => a.campaign_id));
    const anyLimited = list.some((a) => a.learning_status === 'FAIL');
    const names = list.map((a) => `"${a.name}"`);
    out.push({
      fingerprint: fp('audience_overlap', ids.join('+')), rule: 'audience_overlap', severity: anyLimited ? 'medium' : 'low',
      entity_type: 'adset', entity_id: ids[0], entity_name: list.map((a) => a.name).join(' + '),
      title: `${list.length} ad sets target largely the same people`,
      detail: `${names.join(', ')} target the same area, ages and genders${campaigns.size > 1 ? ' across different campaigns' : ''} with the same goal (${resultLabel(list[0].rtype)}). They don't bid against each other, but they split the results Meta learns from${anyLimited ? ', and at least one is already learning limited' : ''}. Merge them, or make them distinct (different areas or audiences, or exclude one from the other). Based on targeting settings; Meta's exact overlap % is only in Ads Manager's Audience Overlap tool.`,
      metrics: { adsets: list.length, max_overlap_pct: Math.round(maxO * 100), campaigns: campaigns.size },
    });
  }

  return out;
}

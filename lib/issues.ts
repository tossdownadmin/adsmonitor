import { q } from './db';
import { RULE_LABEL } from './format';
import { MANUAL_CHECK } from './events-manager';

/**
 * Everything wrong with each campaign, ad set and ad, in one place, each with a plain diagnosis and the
 * fix. Three sources:
 *  - Meta's own flags (delivery issues, rejected ads, learning limited, Meta's recommendations, statuses);
 *  - this app's open alerts on that item (plus Claude's actions when it diagnosed one);
 *  - quick checks run on every item, alert or not (no results, CTR falling, not delivering, costly ad).
 */
export type Sev = 'critical' | 'high' | 'medium' | 'low';
export type Issue = { key: string; sev: Sev; source: 'meta' | 'alert' | 'check'; title: string; why: string; fix: string[]; alertId?: number };

const SEV_RANK: Record<Sev, number> = { critical: 0, high: 1, medium: 2, low: 3 };
export const worst = (list: Issue[]) => list.reduce<Sev | null>((w, i) => (!w || SEV_RANK[i.sev] < SEV_RANK[w] ? i.sev : w), null);

/** What to do about each alert type, step by step (the tool is read-only: these are the changes to make). */
export const FIX: Record<string, string[]> = {
  cpa_spike: [
    'Open this item below and start with the ad set / ad marked "Main cause": pause it if it has been worse for 3+ days.',
    'If no single ad drives it, add 2–3 fresh creatives to the ad set rather than editing the live ones.',
    'Change budgets by no more than 20% at a time so the ad set does not restart learning.',
  ],
  roas_drop: [
    'Pause or cut budget on the ad set / ad with the lowest ROAS shown below.',
    'Check that the offer, prices and menu in the ads still match the ordering page.',
    'Move budget to the ad sets still at or above the target ROAS.',
  ],
  zero_results: [
    'Check the destination (ordering page / form / profile) opens and works on mobile.',
    'If tracking is fine and clicks are coming in, cut the budget ~50% until results return instead of pausing (pausing loses learning).',
  ],
  ctr_fatigue: [
    'Launch a new creative with a different hook (new dish, offer or first 3 seconds) in the same ad set.',
    'Turn the tired ad off once the new one has 2–3 days of delivery.',
  ],
  starved_winner: [
    'Duplicate the starved ads and the current winner into a new ad set with its own equal budget (ABO) for 5–7 days.',
    'Keep the current ad set running; then scale whichever keeps the lowest cost per result.',
  ],
  high_frequency: [
    'Add new creatives so the same people stop seeing the same ad.',
    'Widen the audience (broader age, interests or Advantage+ audience), or lower the budget if frequency is above 4.',
  ],
  ad_disapproved: [
    'Edit the ad to remove what the rejection names (claims, text in image, restricted wording), or replace it with another creative.',
    'If you believe it complies, request another review from the ad.',
  ],
  underpacing: [
    'Check the audience is not too small and the bid / cost cap is not too low.',
    'Check every ad in it is approved and active.',
  ],
  overpacing: ['Check the budget and schedule settings; a lifetime budget may be spending too fast.'],
  spend_spike: ['Check whether a budget change or a new campaign caused it; set it back if it was not intended.'],
  account_status: ['Fix the billing / payment method or the account restriction; nothing in the account delivers until then.'],
  pixel_stale: ['Check the website still loads the pixel (and the Conversions API integration is connected); the times below show when events stopped.'],
  pixel_event_drop: ['Fix the conversion event on the site: checkout / thank-you page tag, ordering platform pixel settings, or Conversions API token.'],
  conversion_rate_drop: ['Check the ordering flow works (store open online, delivery zones, items in the ad available) and that tracking still fires.'],
  orders_gap: ['Real orders held but Meta records fewer: fix the pixel / Conversions API before judging the ads.'],
  crm_feed_stale: ['Fix the CRM → Meta lead-status sync (integration or scheduled upload); until then conversion-lead ad sets optimise blind.'],
  learning_limited: [
    'Merge similar ad sets so one ad set gets ~50 results a week.',
    'Or raise its budget, or optimise for a more frequent result (e.g. add to cart instead of purchase).',
  ],
  fragmented: ['Merge ad sets with the same goal and audience into fewer, bigger ad sets.'],
  cbo_concentration: ['Turn off the ad sets that barely get spend under this campaign budget, or move them to their own campaign.'],
  thin_budget: ['Raise the budget or run fewer ad sets so each gets enough to learn.'],
  cap_underdelivery: ['Raise the cost cap / bid cap, or switch to highest volume while it learns.'],
  narrow_audience: ['Widen the audience: bigger radius, broader age, fewer stacked interests, or Advantage+ audience.'],
  travel_only: ['Change location targeting to "People living in or recently in" this location instead of travelling there.'],
  audience_overlap: ['Merge the overlapping ad sets, or exclude one audience from the other, so they stop bidding against each other.'],
};

const META_SUGGESTION_FIX = 'This is Meta\'s own suggestion; apply it if it fits the brief.';

type Agg = { spend: number; results: number; impr: number; lc: number; cl: number };
const zero = (): Agg => ({ spend: 0, results: 0, impr: 0, lc: 0, cl: 0 });

/** Issues for every campaign / ad set / ad of an account that delivered in the last 14 days, keyed by id. */
export async function issuesFor(accountId: string, cur = '') {
  // An account that can't run shows only its payment / account problem (on the account itself),
  // not Meta flags or checks on its campaigns, ad sets and ads.
  const [acct] = await q(`SELECT account_status FROM accounts WHERE id=$1`, [accountId]);
  if (acct?.account_status && Number(acct.account_status) !== 1) return new Map<string, Issue[]>();
  const [statuses, alerts, rows] = await Promise.all([
    q(`SELECT id, level, effective_status, meta_flags FROM entity_status WHERE account_id=$1`, [accountId]),
    q(`SELECT id, rule, severity, entity_type, entity_id, title, detail, diagnosis FROM alerts
       WHERE account_id=$1 AND status='open' AND entity_type IN ('campaign','adset','ad')`, [accountId]),
    q(`WITH m AS (SELECT MAX(date) d FROM ad_daily WHERE account_id=$1)
       SELECT ad_id, MAX(adset_id) adset_id, MAX(campaign_id) campaign_id,
         ${['spend', 'results', 'impressions', 'link_clicks', 'clicks'].map((k) =>
           `COALESCE(SUM(${k}) FILTER (WHERE date > m.d - 7),0) r_${k}, COALESCE(SUM(${k}) FILTER (WHERE date <= m.d - 7),0) b_${k}`).join(', ')},
         COALESCE(SUM(spend) FILTER (WHERE date > m.d - 3),0) l_spend
       FROM ad_daily, m WHERE account_id=$1 AND date > m.d - 14 GROUP BY ad_id`, [accountId]),
  ]);
  const out = new Map<string, Issue[]>();
  const push = (id: string | null | undefined, i: Issue) => {
    if (!id) return;
    const list = out.get(String(id)) || [];
    if (!list.some((x) => x.key === i.key)) list.push(i);
    out.set(String(id), list);
  };
  const money = (x: number) => `${cur ? cur + ' ' : ''}${x >= 100 ? Math.round(x).toLocaleString('en-US') : x.toFixed(2)}`;

  // 1. Meta's own flags
  const statusOf = new Map<string, string>();
  for (const s of statuses) {
    const id = String(s.id), f = s.meta_flags || {};
    statusOf.set(id, s.effective_status);
    switch (s.effective_status) {
      case 'DISAPPROVED': if (!Object.keys(f.review?.global || {}).length) push(id, { key: 'st:rejected', sev: 'critical', source: 'meta', title: 'Rejected by Meta', why: 'This ad cannot deliver until it is fixed.', fix: FIX.ad_disapproved }); break;
      case 'WITH_ISSUES': push(id, { key: 'st:issues', sev: 'high', source: 'meta', title: 'Meta reports a problem', why: 'Delivery is blocked or limited; details below.', fix: ['Fix the problem Meta names below; delivery resumes once it is resolved.'] }); break;
      case 'PENDING_BILLING_INFO': push(id, { key: 'st:billing', sev: 'critical', source: 'meta', title: 'Billing needed', why: 'Meta is waiting for payment details before delivering.', fix: FIX.account_status }); break;
      case 'PENDING_REVIEW': case 'IN_PROCESS': push(id, { key: 'st:review', sev: 'low', source: 'meta', title: 'In review', why: 'Meta is still reviewing it; it delivers once approved (usually within 24 h).', fix: ['No action yet; if it stays in review for more than 24 h, duplicate it and publish again.'] }); break;
    }
    for (const [k, v] of Object.entries(f.review?.global || {})) {
      push(id, { key: `rev:${k}`, sev: 'critical', source: 'meta', title: `Rejected: ${k}`, why: String(v), fix: FIX.ad_disapproved });
    }
    for (const [placement, reasons] of Object.entries(f.review?.placement_specific || {})) {
      for (const [k, v] of Object.entries((reasons as any) || {})) push(id, { key: `rev:${placement}:${k}`, sev: 'medium', source: 'meta', title: `Rejected on ${placement}: ${k}`, why: String(v), fix: ['Edit the ad for that placement, or exclude the placement.'] });
    }
    for (const it of f.issues || []) {
      push(id, { key: `iss:${it.error_code || it.error_summary}`, sev: it.level === 'AD' || it.error_type === 'HARD_ERROR' ? 'high' : 'medium', source: 'meta',
        title: it.error_summary || 'Delivery issue', why: it.error_message || '', fix: ['Fix what Meta describes here; the item delivers again once it is resolved.'] });
    }
    if (f.learning?.status === 'FAIL') {
      push(id, { key: 'learn:fail', sev: 'medium', source: 'meta', title: 'Learning limited', why: `Meta can't get enough results to finish learning${f.learning.conversions !== undefined ? ` (${f.learning.conversions} results in its learning window, ~50 a week needed)` : ''}; delivery stays less stable and more expensive.`, fix: FIX.learning_limited });
    } else if (f.learning?.status === 'LEARNING') {
      push(id, { key: 'learn:on', sev: 'low', source: 'meta', title: 'In learning phase', why: 'Results are less stable until Meta gets ~50 results in a week.', fix: ['Avoid edits to budget, audience or creatives until it exits learning.'] });
    }
    for (const r of f.recommendations || []) {
      push(id, { key: `rec:${r.code || r.title}`, sev: r.importance === 'HIGH' ? 'medium' : 'low', source: 'meta', title: `Meta suggests: ${r.title}`, why: r.message || '', fix: [META_SUGGESTION_FIX] });
    }
  }

  // 2. Open alerts on the item, with their fix (and Claude's actions when it diagnosed it)
  const alertRules = new Map<string, Set<string>>();
  for (const a of alerts) {
    const id = String(a.entity_id);
    if (!alertRules.has(id)) alertRules.set(id, new Set());
    alertRules.get(id)!.add(a.rule);
    const claude = ((a.diagnosis?.recommended_actions || []) as any[]).map((x) => x.action).filter((x) => x && !MANUAL_CHECK.test(x));
    push(id, {
      key: `alert:${a.id}`, alertId: a.id, sev: a.severity, source: 'alert', title: a.title,
      why: `${RULE_LABEL[a.rule] || a.rule}. ${a.detail || ''}`.trim(),
      fix: claude.length ? claude : FIX[a.rule] || ['See the alert for details.'],
    });
  }

  // 3. Quick checks on every item that delivered, alert or not
  const lvl = { ad: new Map<string, Agg & { b: Agg; l: number; adset?: string; campaign?: string }>(), adset: new Map<string, { r: Agg; b: Agg }>() };
  for (const r of rows) {
    const R = { spend: +r.r_spend, results: +r.r_results, impr: +r.r_impressions, lc: +r.r_link_clicks, cl: +r.r_clicks };
    const B = { spend: +r.b_spend, results: +r.b_results, impr: +r.b_impressions, lc: +r.b_link_clicks, cl: +r.b_clicks };
    lvl.ad.set(String(r.ad_id), { ...R, b: B, l: +r.l_spend, adset: r.adset_id, campaign: r.campaign_id });
    const as = lvl.adset.get(String(r.adset_id)) || { r: zero(), b: zero() };
    for (const k of Object.keys(R) as (keyof Agg)[]) { as.r[k] += R[k]; as.b[k] += B[k]; }
    lvl.adset.set(String(r.adset_id), as);
  }
  const has = (id: string, ...rules: string[]) => rules.some((r) => alertRules.get(id)?.has(r));
  const ctr = (a: Agg) => (a.impr > 0 ? (a.cl || a.lc) / a.impr : null);
  for (const [id, d] of lvl.ad) {
    const st = statusOf.get(id);
    const as = d.adset ? lvl.adset.get(String(d.adset)) : null;
    const asCost = as && as.r.results > 0 ? as.r.spend / as.r.results : null;
    // Spending with nothing back, while its ad set gets results
    if (d.results === 0 && asCost && d.spend >= asCost * 2 && !has(id, 'zero_results'))
      push(id, { key: 'chk:noresults', sev: 'high', source: 'check', title: `${money(d.spend)} spent in 7 days with no results`,
        why: `Its ad set gets results at ${money(asCost)} each; this ad has spent ${Math.round(d.spend / asCost)}× that with none.`, fix: ['Pause this ad, or replace it with a new creative.'] });
    // Much more expensive than its ad set
    else if (d.results > 0 && asCost && d.spend / d.results >= asCost * 1.5 && as && d.spend >= as.r.spend * 0.15 && !has(id, 'cpa_spike'))
      push(id, { key: 'chk:costly', sev: 'medium', source: 'check', title: `Cost per result ${money(d.spend / d.results)} vs ${money(asCost)} for its ad set`,
        why: `It takes ${Math.round((d.spend / as!.r.spend) * 100)}% of the ad set's spend at ${Math.round(((d.spend / d.results) / asCost - 1) * 100)}% higher cost.`, fix: ['Pause it or lower its share by adding a better creative; keep the cheaper ads running.'] });
    // CTR falling (early fatigue)
    const c1 = ctr(d), c0 = ctr(d.b);
    if (c1 !== null && c0 && d.impr >= 1000 && d.b.impr >= 1000 && c1 <= c0 * 0.75 && !has(id, 'ctr_fatigue'))
      push(id, { key: 'chk:ctr', sev: 'medium', source: 'check', title: `CTR down ${Math.round((1 - c1 / c0) * 100)}% (${(c1 * 100).toFixed(2)}% vs ${(c0 * 100).toFixed(2)}%)`,
        why: 'People are clicking less on the same ad: an early sign of creative fatigue.', fix: FIX.ctr_fatigue });
    // Active but not delivering any more
    if (st === 'ACTIVE' && d.l === 0 && d.spend + d.b.spend > 0 && !has(id, 'starved_winner'))
      push(id, { key: 'chk:idle', sev: 'low', source: 'check', title: 'Active but no spend in the last 3 days',
        why: 'Meta has stopped giving it budget in favour of other ads in the ad set.', fix: ['If it had results before, test it in its own ad set; otherwise turn it off to keep the ad set tidy.'] });
  }
  for (const [id, as] of lvl.adset) {
    const st = statusOf.get(id);
    const c1 = ctr(as.r), c0 = ctr(as.b);
    if (c1 !== null && c0 && as.r.impr >= 3000 && as.b.impr >= 3000 && c1 <= c0 * 0.75 && !has(id, 'ctr_fatigue', 'high_frequency'))
      push(id, { key: 'chk:ctr', sev: 'medium', source: 'check', title: `CTR down ${Math.round((1 - c1 / c0) * 100)}% across this ad set`,
        why: 'Most of its ads are getting fewer clicks than last week: the audience has likely seen them too often.', fix: FIX.high_frequency });
    if (as.r.results === 0 && as.b.results > 0 && as.r.spend > 0 && as.r.spend >= (as.b.spend / as.b.results) * 2 && !has(id, 'zero_results'))
      push(id, { key: 'chk:noresults', sev: 'high', source: 'check', title: `${money(as.r.spend)} spent in 7 days with no results`,
        why: `It got ${as.b.results} results the week before at ${money(as.b.spend / as.b.results)} each.`, fix: FIX.zero_results });
    if (st === 'ACTIVE' && as.r.spend === 0 && as.b.spend > 0)
      push(id, { key: 'chk:stopped', sev: 'medium', source: 'check', title: 'Active but stopped spending this week',
        why: 'It spent last week and nothing this week while switched on.', fix: FIX.underpacing });
  }
  for (const list of out.values()) list.sort((x, y) => SEV_RANK[x.sev] - SEV_RANK[y.sev]);
  return out;
}

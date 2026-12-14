/**
 * Objectives and results, the way the team plans campaigns:
 *   Awareness: reach, impressions, ad recall lift, video views
 *   Traffic: link clicks, landing page views, profile visits, messaging traffic, calls
 *   Engagement: messages, profile visits, video views, post interactions, website engagement/conversions, calls
 *   Leads: website leads, instant form leads, messaging leads, calls
 *   App promotion: app installs, app events
 *   Sales: conversions, catalog sales, purchases, messages, calls
 * A campaign is grouped by its Meta objective and judged on the result Meta optimises it for
 * (the "Results" column in Ads Manager). Each kind of result has its own supporting metrics.
 */
export type Objective = 'awareness' | 'traffic' | 'engagement' | 'leads' | 'app' | 'sales' | 'other';
export type ResultKind =
  | 'reach' | 'impressions' | 'ad_recall' | 'video' | 'link_click' | 'landing_page_view' | 'profile_visit'
  | 'messaging' | 'call' | 'post_engagement' | 'web_conversion' | 'lead' | 'app' | 'purchase' | 'other';

export const OBJECTIVE_TITLE: Record<Objective, string> = {
  awareness: 'Awareness', traffic: 'Traffic', engagement: 'Engagement', leads: 'Leads', app: 'App promotion', sales: 'Sales', other: 'Other',
};
export const OBJECTIVE_ORDER: Objective[] = ['sales', 'leads', 'app', 'traffic', 'engagement', 'awareness', 'other'];

export function objectiveOf(objective: string | null | undefined, resultType?: string | null): Objective {
  const o = String(objective || '').toUpperCase();
  if (/OUTCOME_AWARENESS|^REACH$|BRAND_AWARENESS|VIDEO_VIEWS/.test(o)) return 'awareness';
  if (/OUTCOME_TRAFFIC|LINK_CLICKS/.test(o)) return 'traffic';
  if (/OUTCOME_ENGAGEMENT|POST_ENGAGEMENT|PAGE_LIKES|EVENT_RESPONSES|MESSAGES/.test(o)) return 'engagement';
  if (/OUTCOME_LEADS|LEAD_GENERATION/.test(o)) return 'leads';
  if (/OUTCOME_APP_PROMOTION|APP_INSTALLS/.test(o)) return 'app';
  if (/OUTCOME_SALES|CONVERSIONS|PRODUCT_CATALOG_SALES|STORE_VISITS/.test(o)) return 'sales';
  // No objective stored: infer from the result.
  const k = resultKind(resultType);
  if (['reach', 'impressions', 'ad_recall'].includes(k)) return 'awareness';
  if (['link_click', 'landing_page_view'].includes(k)) return 'traffic';
  if (['post_engagement', 'video', 'profile_visit', 'messaging'].includes(k)) return 'engagement';
  if (k === 'lead') return 'leads';
  if (k === 'app') return 'app';
  if (k === 'purchase' || k === 'web_conversion') return 'sales';
  return 'other';
}

export function resultKind(type: string | null | undefined): ResultKind {
  const t = String(type || '').toLowerCase();
  if (!t) return 'other';
  if (t === 'reach') return 'reach';
  if (t === 'impressions') return 'impressions';
  if (/ad_recall|estimated_ad_recallers/.test(t)) return 'ad_recall';
  if (/thruplay|video_view|video_play|2_sec|video_continuous/.test(t)) return 'video';
  if (/landing_page_view/.test(t)) return 'landing_page_view';
  if (/profile_visit|ig_profile/.test(t)) return 'profile_visit';
  if (/call_confirm|click_to_call|phone_call|calls?_placed|\bcall\b/.test(t)) return 'call';
  if (/messag|conversation_started|total_messaging|whatsapp/.test(t)) return 'messaging';
  if (/purchase/.test(t)) return 'purchase';
  if (/lead/.test(t)) return 'lead';
  if (/app_install|mobile_app_install|app_custom_event|mobile_app|app_event/.test(t)) return 'app';
  if (/link_click|outbound_click/.test(t)) return 'link_click';
  if (/post_engagement|page_engagement|post_interaction|post_reaction|like|comment|post_save|share/.test(t)) return 'post_engagement';
  if (/offsite_conversion|onsite_conversion|complete_registration|add_to_cart|initiate_checkout|contact|schedule|subscribe/.test(t)) return 'web_conversion';
  return 'other';
}

/** What one campaign or ad set did over a period. */
export type Totals = {
  spend: number; impressions: number; reach: number | null; frequency: number | null; link_clicks: number; clicks?: number;
  results: number; revenue: number; follows: number; engagements: number; engagers: number | null;
};

export type MetricOut = { label: string; value: number | null; kind: 'count' | 'money' | 'pct' | 'ratio'; per1k?: boolean };

const div = (a: number, b: number | null | undefined) => (b && b > 0 ? a / b : null);

/**
 * The headline result and its cost (from the ad set's performance goal), then the secondary numbers.
 * CTR and CPM are always first among the secondary numbers: a falling CTR is the earliest sign of
 * creative fatigue whatever the goal. CTR uses link clicks when the result happens on a website,
 * and all clicks otherwise (an on-ad video or profile visit rarely has link clicks).
 */
export function campaignMetrics(kind: ResultKind, w: Totals, label: string, opts: { onSite?: boolean } = {}): { result: MetricOut; cost: MetricOut; extra: MetricOut[] } {
  const cost = (n: number | null, l: string, per1k = false): MetricOut => {
    const c = n === null ? null : div(w.spend, n);
    return { label: l, value: c === null ? null : per1k ? c * 1000 : c, kind: 'money', per1k };
  };
  const count = (v: number | null, l: string): MetricOut => ({ label: l, value: v, kind: 'count' });
  const onSite = opts.onSite ?? ['link_click', 'landing_page_view', 'purchase', 'web_conversion'].includes(kind);
  const allClicks = w.clicks ?? null;
  const ctr: MetricOut = onSite || allClicks === null
    ? { label: 'CTR', value: w.impressions ? w.link_clicks / w.impressions : null, kind: 'pct' }
    : { label: 'CTR (all)', value: w.impressions ? allClicks / w.impressions : null, kind: 'pct' };
  const cpm = cost(w.impressions, 'CPM', true);
  const reachM = count(w.reach, 'Reach');
  const freq: MetricOut = { label: 'Frequency', value: w.frequency, kind: 'ratio' };
  const eng = count(w.engagers ?? w.engagements, w.engagers !== null ? 'Engagers' : 'Engagements');
  const one = label.replace(/s$/, '').replace(/^([A-Z])(?=[a-z]*\b)/, (m, c, i, str) => (/^(Instagram|Facebook|WhatsApp|Messenger)/.test(str) ? m : m.toLowerCase()));
  // ROAS joins any row where revenue is tracked (sales campaigns at every level), right after CTR and CPM.
  const roasM: MetricOut[] = w.revenue > 0 ? [{ label: 'ROAS', value: div(w.revenue, w.spend), kind: 'ratio' }, { label: 'Revenue', value: w.revenue, kind: 'money' }] : [];
  const out = (result: MetricOut, c: MetricOut, rest: MetricOut[]) => {
    const r = rest.filter((m) => m.label !== 'CPM' && !m.label.startsWith('CTR'));
    const extra = [ctr, cpm, ...roasM.filter((m) => !r.some((x) => x.label === m.label)), ...r];
    return { result, cost: c, extra };
  };
  switch (kind) {
    case 'reach': {
      const r = w.reach ?? w.results;
      return out(count(r, 'Reach'), cost(r, 'Cost per 1,000 reached', true), [freq, count(w.impressions, 'Impressions'), eng]);
    }
    case 'impressions':
      return out(count(w.impressions, 'Impressions'), cost(w.impressions, 'Cost per 1,000 impressions', true), [reachM, freq, eng]);
    case 'ad_recall':
      return out(count(w.results, label), cost(w.results, 'Cost per ad recall person'), [reachM, freq]);
    case 'video':
      return out(count(w.results, label), cost(w.results, `Cost per ${one}`), [freq, reachM, eng]);
    case 'link_click':
      return out(count(w.results || w.link_clicks, label), cost(w.results || w.link_clicks, 'Cost per click'), [reachM, freq]);
    case 'landing_page_view':
      return out(count(w.results, label), cost(w.results, 'Cost per landing page view'), [count(w.link_clicks, 'Link clicks'), { label: 'Clicks that loaded the page', value: div(w.results, w.link_clicks), kind: 'pct' }]);
    case 'profile_visit':
      return out(count(w.results, label), cost(w.results, 'Cost per visit'), [count(w.follows, 'Follows'), cost(w.follows, 'Cost per follow'), reachM]);
    case 'messaging':
      return out(count(w.results, label), cost(w.results, /^Conversations/.test(label) ? 'Cost per conversation' : /^Replies/.test(label) ? 'Cost per reply' : /^(Purchases|Appointments) via/.test(label) ? `Cost per ${label.split(' ')[0].toLowerCase().replace(/s$/, '')}` : `Cost per ${one}`), [reachM, freq]);
    case 'call':
      return out(count(w.results, label), cost(w.results, 'Cost per call'), [reachM, freq]);
    case 'post_engagement':
      return out(count(w.results || w.engagements, label), cost(w.results || w.engagements, `Cost per ${one}`), [count(w.engagers, 'Engagers'), count(w.follows, 'Follows'), reachM]);
    case 'purchase':
      return out(count(w.results, label), cost(w.results, 'Cost per purchase'), [{ label: 'ROAS', value: div(w.revenue, w.spend), kind: 'ratio' }, { label: 'Revenue', value: w.revenue || null, kind: 'money' }, { label: 'Click to purchase', value: div(w.results, w.link_clicks), kind: 'pct' }]);
    case 'lead':
      return out(count(w.results, label), cost(w.results, 'Cost per lead'), [{ label: 'Click to lead', value: div(w.results, w.link_clicks || w.clicks || 0), kind: 'pct' }, reachM]);
    case 'app':
      return out(count(w.results, label), cost(w.results, `Cost per ${one}`), [count(w.link_clicks, 'Clicks')]);
    case 'web_conversion':
      return out(count(w.results, label), cost(w.results, `Cost per ${one}`), [{ label: 'Click to conversion', value: div(w.results, w.link_clicks), kind: 'pct' }, { label: 'ROAS', value: w.revenue ? div(w.revenue, w.spend) : null, kind: 'ratio' }]);
    default:
      return out(count(w.results, label), cost(w.results, 'Cost per result'), [reachM]);
  }
}

// ── Account-level goal (Overview, health): unchanged behaviour, expressed with the same result kinds ──
export type Goal = 'sales' | 'leads' | 'messages' | 'profile' | 'awareness' | 'engagement' | 'traffic' | 'app' | 'other';

export function goalFromKind(k: ResultKind): Goal {
  return goalOf(null, null, k);
}

export function goalOf(resultType: string | null | undefined, objective?: string | null, kind?: ResultKind): Goal {
  const k = kind || resultKind(resultType);
  if (k === 'purchase') return 'sales';
  if (k === 'lead' || k === 'web_conversion' || k === 'call') return 'leads';
  if (k === 'messaging') return 'messages';
  if (k === 'profile_visit') return 'profile';
  if (k === 'reach' || k === 'impressions' || k === 'ad_recall') return 'awareness';
  if (k === 'post_engagement' || k === 'video') return 'engagement';
  if (k === 'link_click' || k === 'landing_page_view') return 'traffic';
  if (k === 'app') return 'app';
  const o = objectiveOf(objective);
  return o === 'awareness' ? 'awareness' : o === 'traffic' ? 'traffic' : o === 'engagement' ? 'engagement' : o === 'leads' ? 'leads' : o === 'app' ? 'app' : o === 'sales' ? 'sales' : 'other';
}

export const GOAL_TITLE: Record<Goal, string> = {
  sales: 'Sales', leads: 'Leads', messages: 'Messages', profile: 'Profile visits', awareness: 'Awareness',
  engagement: 'Engagement', traffic: 'Traffic', app: 'App installs', other: 'Other',
};
export const CONVERSION_GOALS = new Set<Goal>(['sales', 'leads', 'messages', 'app']);
export const GOAL_ORDER: Goal[] = ['sales', 'leads', 'messages', 'traffic', 'profile', 'engagement', 'awareness', 'app', 'other'];

/**
 * What a campaign (or an account's main result) is trying to achieve, and so which numbers matter.
 * Conversions are judged on cost per result; awareness on reach and cost per 1,000; profile visits on
 * visits AND the follows they bring; engagement on engagers (people you can retarget later).
 */
export type Goal = 'sales' | 'leads' | 'messages' | 'profile' | 'awareness' | 'engagement' | 'traffic' | 'app' | 'other';

export function goalOf(resultType: string | null | undefined, objective?: string | null): Goal {
  const t = String(resultType || '').toLowerCase();
  if (/purchase/.test(t)) return 'sales';
  if (/lead|conversion_leads|complete_registration|submit_application|schedule|contact/.test(t)) return 'leads';
  if (/messag|conversation/.test(t)) return 'messages';
  if (/profile_visit|ig_profile/.test(t)) return 'profile';
  if (/^reach$|^impressions$|ad_recall|estimated_ad_recallers/.test(t)) return 'awareness';
  if (/post_engagement|page_engagement|thruplay|video_view|video_thruplay|post_reaction|like|follow/.test(t)) return 'engagement';
  if (/link_click|landing_page_view|outbound/.test(t)) return 'traffic';
  if (/app_install|mobile_app/.test(t)) return 'app';
  const o = String(objective || '').toUpperCase();
  if (/SALES|CONVERSIONS|PRODUCT_CATALOG/.test(o)) return 'sales';
  if (/LEAD/.test(o)) return 'leads';
  if (/AWARENESS|REACH|BRAND/.test(o)) return 'awareness';
  if (/ENGAGEMENT|POST_ENGAGEMENT|VIDEO_VIEWS|PAGE_LIKES/.test(o)) return 'engagement';
  if (/TRAFFIC|LINK_CLICKS/.test(o)) return 'traffic';
  if (/APP/.test(o)) return 'app';
  return 'other';
}

export const GOAL_TITLE: Record<Goal, string> = {
  sales: 'Sales', leads: 'Leads', messages: 'Messages', profile: 'Profile visits', awareness: 'Awareness',
  engagement: 'Engagement', traffic: 'Traffic', app: 'App installs', other: 'Other',
};

/** Goals where cost per result is the right yardstick. */
export const CONVERSION_GOALS = new Set<Goal>(['sales', 'leads', 'messages', 'app']);

/** Display order of goal groups on the account page. */
export const GOAL_ORDER: Goal[] = ['sales', 'leads', 'messages', 'traffic', 'profile', 'engagement', 'awareness', 'app', 'other'];

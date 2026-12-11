import type { ResultKind } from './goals';

/**
 * What an ad set is set up to get: its performance goal (optimization_goal), where the result happens
 * (conversion location = destination_type) and, for conversion goals, the event it optimises for.
 * This decides the headline result and its cost; Meta's "results" column follows the same goal,
 * so the count matches Ads Manager.
 */
export type Setup = { kind: ResultKind; result: string; goal: string; location: string | null; onSite: boolean };

const GOALS: Record<string, [ResultKind, string, string]> = {
  // optimization_goal: [kind, result name, goal as shown in Ads Manager]
  THRUPLAY: ['video', 'ThruPlays', 'ThruPlay'],
  TWO_SECOND_CONTINUOUS_VIDEO_VIEWS: ['video', '2-second video views', '2-second continuous video views'],
  VIDEO_VIEWS: ['video', 'Video views', 'Video views'],
  REACH: ['reach', 'Reach', 'Maximise reach'],
  IMPRESSIONS: ['impressions', 'Impressions', 'Maximise impressions'],
  AD_RECALL_LIFT: ['ad_recall', 'Ad recall lift (people)', 'Ad recall lift'],
  LINK_CLICKS: ['link_click', 'Link clicks', 'Link clicks'],
  LANDING_PAGE_VIEWS: ['landing_page_view', 'Landing page views', 'Landing page views'],
  POST_ENGAGEMENT: ['post_engagement', 'Post engagements', 'Post engagement'],
  ENGAGED_USERS: ['post_engagement', 'Engaged people', 'Engaged users'],
  PAGE_LIKES: ['post_engagement', 'Page likes', 'Page likes'],
  EVENT_RESPONSES: ['post_engagement', 'Event responses', 'Event responses'],
  PROFILE_VISIT: ['profile_visit', 'Profile visits', 'Profile visits'],
  VISIT_INSTAGRAM_PROFILE: ['profile_visit', 'Instagram profile visits', 'Instagram profile visits'],
  PROFILE_AND_PAGE_ENGAGEMENT: ['profile_visit', 'Profile and Page engagement', 'Profile and Page engagement'],
  CONVERSATIONS: ['messaging', 'Conversations started', 'Conversations'],
  REPLIES: ['messaging', 'Replies', 'Replies'],
  MESSAGING_PURCHASE_CONVERSION: ['messaging', 'Purchases via messaging', 'Purchases through messaging'],
  MESSAGING_APPOINTMENT_CONVERSION: ['messaging', 'Appointments via messaging', 'Appointments booked through messaging'],
  QUALITY_CALL: ['call', 'Calls', 'Calls'],
  LEAD_GENERATION: ['lead', 'Leads', 'Leads'],
  QUALITY_LEAD: ['lead', 'Conversion leads', 'Conversion leads'],
  OFFSITE_CONVERSIONS: ['web_conversion', 'Conversions', 'Conversions'],
  VALUE: ['purchase', 'Purchases', 'Value'],
  CONVERSIONS: ['web_conversion', 'Conversions', 'Conversions'],
  APP_INSTALLS: ['app', 'App installs', 'App installs'],
  APP_INSTALLS_AND_OFFSITE_CONVERSIONS: ['app', 'App installs', 'App installs and conversions'],
  IN_APP_VALUE: ['app', 'App purchases', 'In-app value'],
  STORE_VISITS: ['web_conversion', 'Store visits', 'Store visits'],
};

const LOCATIONS: Record<string, string> = {
  WEBSITE: 'Website', APP: 'App', ON_AD: 'On your ad', ON_VIDEO: 'On your ad', ON_POST: 'On your post',
  ON_PAGE: 'Facebook Page', ON_EVENT: 'Event', MESSENGER: 'Messenger', WHATSAPP: 'WhatsApp',
  INSTAGRAM_DIRECT: 'Instagram Direct', MESSAGING_MESSENGER_WHATSAPP: 'Messenger and WhatsApp',
  MESSAGING_INSTAGRAM_DIRECT_MESSENGER: 'Instagram Direct and Messenger',
  MESSAGING_INSTAGRAM_DIRECT_MESSENGER_WHATSAPP: 'Messaging apps', MESSAGING_INSTAGRAM_DIRECT_WHATSAPP: 'Instagram Direct and WhatsApp',
  INSTAGRAM_PROFILE: 'Instagram profile', FACEBOOK_PAGE: 'Facebook Page', INSTAGRAM_PROFILE_AND_FACEBOOK_PAGE: 'Instagram profile and Facebook Page',
  PHONE_CALL: 'Calls', SHOP_AUTOMATIC: 'Shop', WEBSITE_AND_APP: 'Website and app', WEBSITE_AND_PHONE_CALL: 'Website and calls',
  APPLINKS_AUTOMATIC: 'App', UNDEFINED: '', FACEBOOK: 'Facebook', INSTANT_FORM: 'Instant form',
};

const EVENT_NAME: Record<string, string> = {
  PURCHASE: 'Purchases', LEAD: 'Leads', COMPLETE_REGISTRATION: 'Registrations', ADD_TO_CART: 'Adds to cart',
  INITIATE_CHECKOUT: 'Checkouts started', CONTACT: 'Contacts', SCHEDULE: 'Schedules', SUBSCRIBE: 'Subscriptions',
  SUBMIT_APPLICATION: 'Applications', CONTENT_VIEW: 'Content views', SEARCH: 'Searches', ADD_PAYMENT_INFO: 'Payment info added',
  START_TRIAL: 'Trials started', FIND_LOCATION: 'Location searches', DONATE: 'Donations', OTHER: 'Conversions',
};

const title = (s: string) => s.charAt(0).toUpperCase() + s.slice(1).toLowerCase().replace(/_/g, ' ');

export function setupOf(goal: string | null | undefined, destination: string | null | undefined, event?: string | null): Setup | null {
  const g = String(goal || '').toUpperCase();
  if (!g || g === 'NONE') return null;
  const d = String(destination || '').toUpperCase();
  const base = GOALS[g] || (['other', title(g), title(g)] as [ResultKind, string, string]);
  let [kind, result] = base;
  const ev = String(event || '').toUpperCase();
  // Conversion goals take the event they optimise for: a Purchase-optimised ad set is judged on purchases.
  if ((g === 'OFFSITE_CONVERSIONS' || g === 'VALUE' || g === 'CONVERSIONS') && ev) {
    result = EVENT_NAME[ev] || title(ev);
    kind = ev === 'PURCHASE' ? 'purchase' : ev === 'LEAD' ? 'lead' : 'web_conversion';
  }
  const goalName = ev && /CONVERSIONS|VALUE/.test(g) ? `${base[2]}: ${title(ev)}` : base[2];
  // Link clicks / engagement sent to messaging or calls are really conversations or calls.
  if (g === 'LINK_CLICKS' && /MESSENGER|WHATSAPP|INSTAGRAM_DIRECT|MESSAGING/.test(d)) { kind = 'messaging'; result = 'Messaging link clicks'; }
  if (g === 'LEAD_GENERATION' && /MESSENGER|WHATSAPP|INSTAGRAM_DIRECT|MESSAGING/.test(d)) result = 'Messaging leads';
  if (g === 'LEAD_GENERATION' && (d === 'ON_AD' || d === '' || d === 'UNDEFINED')) result = 'Instant form leads';
  const location = LOCATIONS[d] ?? (d ? title(d) : null);
  const onSite = d === 'WEBSITE' || d === 'WEBSITE_AND_APP' || d === 'WEBSITE_AND_PHONE_CALL' || ['link_click', 'landing_page_view', 'purchase', 'web_conversion'].includes(kind);
  return { kind, result, goal: goalName, location: location || null, onSite };
}

/** "Engagement · On your ad · ThruPlay": the setup as one readable line. */
export function setupLine(objective: string | null | undefined, s: Setup | null) {
  const o = String(objective || '').replace(/^OUTCOME_/, '');
  return [o ? title(o) : null, s?.location, s?.goal].filter(Boolean).join(' · ');
}

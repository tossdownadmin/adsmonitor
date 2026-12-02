// Fills a local database with realistic demo data (fake Meta + fake Claude) so the UI can be previewed.
// Run: DATABASE_URL=postgres://... npx tsx scripts/demo-seed.ts
import { runSync } from '../lib/sync';

process.env.META_ACCESS_TOKEN = 'demo';
process.env.AWS_BEARER_TOKEN_BEDROCK = 'demo';
process.env.BEDROCK_MODEL_ID = 'demo';

let seed = 7;
const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const days: string[] = [];
for (let i = 14; i >= 1; i--) days.push(new Date(Date.now() - i * 86400000).toISOString().slice(0, 10));

type Plan = { id: string; name: string; cur: string; daily: number; cpa: number; status?: number; trouble?: 'cpa' | 'zero' | 'fatigue' | 'none' };
const plans: Plan[] = [
  { id: 'act_101', name: 'Khan Baba', cur: 'PKR', daily: 42000, cpa: 950, trouble: 'cpa' },
  { id: 'act_102', name: 'BurgerBloc', cur: 'CAD', daily: 260, cpa: 14, trouble: 'fatigue' },
  { id: 'act_103', name: 'Neamat Khana', cur: 'PKR', daily: 18000, cpa: 600, trouble: 'none' },
  { id: 'act_104', name: 'Urban Hibachi', cur: 'USD', daily: 310, cpa: 22, trouble: 'zero' },
  { id: 'act_105', name: 'Baba Bakers & Sweets', cur: 'PKR', daily: 25000, cpa: 700, trouble: 'none' },
  { id: 'act_106', name: 'Mrakovic', cur: 'CAD', daily: 180, cpa: 31, trouble: 'none' },
  { id: 'act_107', name: 'Pita Land', cur: 'CAD', daily: 220, cpa: 18, trouble: 'none', status: 3 },
  { id: 'act_108', name: 'Al Khan Sweets', cur: 'PKR', daily: 9000, cpa: 450, trouble: 'none' },
];

const fx: Record<string, any> = { 'me/adaccounts': plans.map((p) => ({ id: p.id, name: p.name, account_status: p.status || 1, currency: p.cur, timezone_name: p.cur === 'PKR' ? 'Asia/Karachi' : 'America/Toronto' })) };

for (const p of plans) {
  const rows: any[] = [];
  const camps = [
    { id: `${p.id}-c1`, name: 'Delivery orders, prospecting', share: 0.55 },
    { id: `${p.id}-c2`, name: 'Retargeting, menu visitors', share: 0.25 },
    { id: `${p.id}-c3`, name: 'Weekend deal, broad', share: 0.2 },
  ];
  days.forEach((d, di) => {
    const recent = di >= 11;
    const weekend = [5, 6].includes(new Date(d).getUTCDay());
    for (const c of camps) {
      for (const ad of ['Video, signature dish', 'Carousel, combo deal']) {
        const share = c.share / 2;
        let spend = p.daily * share * (0.85 + rnd() * 0.3) * (weekend ? 1.15 : 1);
        let cpa = p.cpa * (0.8 + rnd() * 0.45) * (weekend ? 0.9 : 1.05);
        let ctr = 0.018 + rnd() * 0.006;
        if (p.trouble === 'cpa' && c.id.endsWith('c1') && recent) cpa *= 1.9;
        if (p.trouble === 'fatigue' && ad.startsWith('Video') && c.id.endsWith('c1')) ctr *= recent ? 0.5 : 1;
        if (p.trouble === 'fatigue' && ad.startsWith('Video') && c.id.endsWith('c1') && recent) cpa *= 1.25;
        let results = Math.max(0, Math.round(spend / cpa));
        if (p.trouble === 'zero' && c.id.endsWith('c2') && recent) results = 0;
        if (c.id.endsWith('c3') && di === 13) spend *= 0.35;
        const impr = Math.round(spend / (p.cur === 'PKR' ? 0.9 : 0.012) * (0.9 + rnd() * 0.2));
        const lc = Math.round(impr * ctr);
        rows.push({
          date_start: d, campaign_id: c.id, campaign_name: c.name, adset_id: `${c.id}-as`, adset_name: `${c.name}, main audience`,
          ad_id: `${c.id}-${ad.slice(0, 5)}`, ad_name: ad, spend: spend.toFixed(2), impressions: String(impr), clicks: String(lc + 20),
          inline_link_clicks: String(lc), reach: String(Math.round(impr / 1.6)),
          actions: [{ action_type: 'offsite_conversion.fb_pixel_purchase', value: String(results) }],
          action_values: [{ action_type: 'offsite_conversion.fb_pixel_purchase', value: String(results * p.cpa * 3.2) }],
        });
      }
    }
  });
  fx[`${p.id}/insights:ad`] = rows;
  fx[`${p.id}/insights:adset`] = camps.map((c) => ({ adset_id: `${c.id}-as`, adset_name: `${c.name}, main audience`, campaign_name: c.name, spend: String(p.daily * c.share * 7), impressions: '1', reach: '1', frequency: p.trouble === 'fatigue' && c.id.endsWith('c1') ? '4.3' : String(1.4 + rnd()) }));
  fx[`${p.id}/campaigns`] = camps.map((c) => ({ id: c.id, name: c.name, effective_status: 'ACTIVE', daily_budget: String(Math.round(p.daily * c.share * 100)) }));
  fx[`${p.id}/adspixels`] = [{ id: `px_${p.id}`, name: `${p.name} pixel`, last_fired_time: new Date(Date.now() - (p.id === 'act_104' ? 30 : 1) * 3600e3).toISOString() }];
  fx[`px_${p.id}/stats`] = days.map((d, i) => ({ start_time: `${d}T10:00:00+0000`, data: [
    { value: 'PageView', count: Math.round(p.daily / p.cpa * 40) }, { value: 'Purchase', count: p.id === 'act_102' && i >= 11 ? 2 : Math.round(p.daily / p.cpa) },
  ] }));
  fx[`${p.id}/adsets`] = camps.map((c) => ({ id: `${c.id}-as`, campaign_id: c.id, effective_status: 'ACTIVE' }));
  fx[`${p.id}/ads:active`] = camps.flatMap((c) => ['Video, signature dish', 'Carousel, combo deal'].map((ad) => ({
    id: `${c.id}-${ad.slice(0, 5)}`, name: ad, effective_status: 'ACTIVE',
    creative: { title: ad.includes('Video') ? 'Taste the smash' : 'Family combo', body: ad.includes('Video') ? 'Double smash, crispy edges. Order now.' : '4 burgers, 4 fries, 4 drinks.', object_type: ad.includes('Video') ? 'VIDEO' : 'SHARE' },
  })));
  fx[`${p.id}/ads`] = p.id === 'act_105' ? [{ id: 'dis1', name: 'Story, Eid mithai box', effective_status: 'DISAPPROVED', ad_review_feedback: { global: { 'Misleading claims': 'Ad text makes claims that may mislead people.' } }, campaign: { name: 'Weekend deal, broad' }, adset: { name: 'Weekend deal, broad, main audience' } }] : [];
}

const DIAG = {
  summary: 'Cost per order on the prospecting campaign roughly doubled over the last three days. The rise comes almost entirely from the video ad, whose click-through rate held while orders per click fell, which points past the ad to the ordering flow or the offer.',
  likely_causes: [
    { cause: 'Fewer clickers are completing an order', evidence: 'Link clicks held steady, while purchases fell from about 22 a day to 11 a day on the same spend.', likelihood: 'high' },
    { cause: 'The combo offer shown in the ad may have ended on the site', evidence: 'The drop starts on a single day and affects both ads in the campaign equally.', likelihood: 'medium' },
    { cause: 'Attribution lag on the most recent day', evidence: 'Yesterday is lowest, but the two days before are also high, so lag explains only part of it.', likelihood: 'low' },
  ],
  recommended_actions: [
    { action: 'Place a test order from the ad’s landing link on mobile', why: 'Confirms whether the ordering flow or the purchase event is broken before touching the campaign.', priority: 'now', risk: 'low' },
    { action: 'Check that the combo deal in the video is still live on the menu', why: 'If it ended, swap the ad to a current offer instead of pausing.', priority: 'today', risk: 'low' },
    { action: 'If both check out, cut the prospecting budget by 20% for two days', why: 'Limits waste while the cause is confirmed, without resetting learning.', priority: 'today', risk: 'medium' },
  ],
  check_next: ['Events Manager: purchase event volume for the last 3 days', 'Activity history: budget or targeting edits in the last week'],
  confidence: 'medium',
  is_false_alarm: false,
};

const BRIEF = {
  headline: 'Urban Hibachi’s pixel stopped sending events 30 hours ago; fix that before judging any of its campaigns.',
  summary: 'Seven accounts are active. Most are steady, but Khan Baba’s prospecting campaign doubled its cost per order and BurgerBloc’s purchase events on the pixel fell sharply while page views held.',
  top_actions: [
    { account: 'Urban Hibachi', action: 'Check the pixel in Events Manager and place a test order', why: 'No events received for 30 hours while spending USD 300 a day; every result in this account is undercounted.', urgency: 'now' },
    { account: 'BurgerBloc', action: 'Test the Purchase event on the ordering site', why: 'Purchase events down 87% (2/day vs 15/day) while page views held steady.', urgency: 'now' },
    { account: 'Khan Baba', action: 'Cut "Delivery orders, prospecting" budget 20% and test the ordering link from the video ad', why: 'CPA PKR 1,816 vs PKR 1,001 baseline over 69k spend; clicks held, orders per click fell.', urgency: 'today' },
  ],
  worse_accounts: [
    { account: 'Khan Baba', what_changed: 'Health 94 → 63: cost per result up 81% on prospecting and a new high alert.' },
    { account: 'Urban Hibachi', what_changed: 'Health 88 → 40: pixel not firing and zero results on retargeting.' },
  ],
  overnight: [
    { account: 'Urban Hibachi', line: 'Pixel not firing for 30 hours (critical).' },
    { account: 'BurgerBloc', line: 'Purchase events on the pixel down 87% while traffic held.' },
    { account: 'Khan Baba', line: 'CPA spike on prospecting; ROAS down 45%.' },
    { account: 'Baba Bakers & Sweets', line: 'Eid mithai box story ad disapproved for misleading claims.' },
  ],
  good_news: ['Al Khan Sweets cost per result down 7% week on week.', 'Neamat Khana and Mrakovic had no issues.'],
};
const IDEAS = {
  summary: 'Winners open on the dish itself and name the price in the first line; losers lead with the brand logo and generic copy.',
  angles: [
    { angle: 'Sizzle close-up', hook: 'Two seconds of the smash hitting the grill, price on screen', format: '9:16 video, 8–12 s', copy: 'Double smash, crispy edges, PKR 999. Delivered hot in 30 minutes.', why: 'Builds on "Video, signature dish" (CPA PKR 610, 34% below average).' },
    { angle: 'Family combo maths', hook: '"4 people, one price" with the full spread on the table', format: 'Carousel, 4 cards', copy: '4 burgers, 4 fries, 4 drinks for PKR 3,499. Saves PKR 1,200 vs ordering separately.', why: 'The combo carousel converts at average CPA; adding the saving tests price framing.' },
    { angle: 'Late-night cravings', hook: '"Still open. Still hot." over a 1 a.m. delivery shot', format: '9:16 video', copy: 'Open till 3 a.m. Order in two taps.', why: 'Weekend evenings carry the cheapest orders in the weekday profile.' },
  ],
  stop_doing: ['Opening on the logo or storefront instead of food', 'Copy without a price or offer'],
};

const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: any, init?: any) => {
  const url = new URL(String(input));
  if (url.hostname === 'graph.facebook.com') {
    const path = url.pathname.split('/').slice(2).join('/');
    const filtering = url.searchParams.get('filtering') || '';
    const key = path.endsWith('insights') ? `${path}:${url.searchParams.get('level')}`
      : path.endsWith('/ads') && filtering.includes('"ACTIVE"') && !filtering.includes('DISAPPROVED') ? `${path}:active` : path;
    return new Response(JSON.stringify({ data: fx[key] ?? [] }), { status: 200 });
  }
  if (url.hostname.startsWith('bedrock-runtime')) {
    const tool = JSON.parse(init.body).toolConfig?.tools?.[0]?.toolSpec?.name;
    if (tool === 'submit_brief') return new Response(JSON.stringify({ output: { message: { content: [{ toolUse: { toolUseId: 't', name: tool, input: BRIEF } }] } } }), { status: 200 });
    if (tool === 'submit_ideas') return new Response(JSON.stringify({ output: { message: { content: [{ toolUse: { toolUseId: 't', name: tool, input: IDEAS } }] } } }), { status: 200 });
    return new Response(JSON.stringify({ output: { message: { content: [{ toolUse: { toolUseId: 't1', name: 'submit_diagnosis', input: DIAG } }] } }, stopReason: 'tool_use' }), { status: 200 });
  }
  return realFetch(input, init);
}) as any;

import { suggestAngles } from '../lib/creatives';
import { q } from '../lib/db';
runSync('manual').then(async (r) => {
  console.log(r);
  // yesterday's health, so the brief can show who got worse
  await q(`INSERT INTO health_history (account_id, day, score) VALUES ('act_101', CURRENT_DATE - 1, 94), ('act_104', CURRENT_DATE - 1, 88) ON CONFLICT DO NOTHING`);
  await suggestAngles('act_101');
  process.exit(0);
});

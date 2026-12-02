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

const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: any, init?: any) => {
  const url = new URL(String(input));
  if (url.hostname === 'graph.facebook.com') {
    const path = url.pathname.split('/').slice(2).join('/');
    const key = path.endsWith('insights') ? `${path}:${url.searchParams.get('level')}` : path;
    return new Response(JSON.stringify({ data: fx[key] ?? [] }), { status: 200 });
  }
  if (url.hostname.startsWith('bedrock-runtime')) {
    return new Response(JSON.stringify({ output: { message: { content: [{ toolUse: { toolUseId: 't1', name: 'submit_diagnosis', input: DIAG } }] } }, stopReason: 'tool_use' }), { status: 200 });
  }
  return realFetch(input, init);
}) as any;

runSync('manual').then((r) => { console.log(r); process.exit(0); });

// End-to-end test with fake Meta + Bedrock responses against a real Postgres.
// Run: DATABASE_URL=postgres://... npx tsx scripts/test-sync.ts
import { runSync } from '../lib/sync';
import { q } from '../lib/db';

process.env.META_ACCESS_TOKEN = 'test-token';
process.env.AWS_BEARER_TOKEN_BEDROCK = 'test-key';
process.env.BEDROCK_MODEL_ID = 'us.anthropic.claude-test';

const days: string[] = [];
for (let i = 14; i >= 1; i--) {
  const d = new Date(Date.now() - i * 86400000);
  days.push(d.toISOString().slice(0, 10));
}
const recent = (d: string) => days.indexOf(d) >= 11; // last 3 days

function row(d: string, c: string, ad: string, spend: number, impr: number, linkClicks: number, purchases: number, value: number) {
  return {
    date_start: d, campaign_id: c, campaign_name: `Campaign ${c}`, adset_id: `${c}-as`, adset_name: `Adset ${c}`,
    ad_id: ad, ad_name: `Ad ${ad}`, spend: String(spend), impressions: String(impr), clicks: String(linkClicks + 5),
    inline_link_clicks: String(linkClicks), reach: String(Math.round(impr / 1.5)),
    actions: purchases ? [{ action_type: 'offsite_conversion.fb_pixel_purchase', value: String(purchases) }, { action_type: 'link_click', value: String(linkClicks) }] : [{ action_type: 'link_click', value: String(linkClicks) }],
    action_values: purchases ? [{ action_type: 'offsite_conversion.fb_pixel_purchase', value: String(value) }] : [],
  };
}

const insights1: any[] = [];
for (const d of days) {
  const r = recent(d);
  // C1: CPA doubles recently (500 → 1000), A1's CTR collapses (fatigue)
  insights1.push(row(d, 'C1', 'A1', 3000, 20000, r ? 120 : 400, r ? 2 : 4, r ? 5000 : 12000));
  insights1.push(row(d, 'C1', 'A2', 2000, 15000, 300, r ? 2 : 4, r ? 5000 : 10000));
  // C2: converted before, zero results now
  insights1.push(row(d, 'C2', 'B1', 2500, 18000, 250, r ? 0 : 5, r ? 0 : 9000));
  // C3: healthy, under-spending its budget yesterday
  insights1.push(row(d, 'C3', 'D1', d === days[13] ? 500 : 1500, 9000, 150, 3, 6000));
}

const fixtures: Record<string, any> = {
  'me/adaccounts': [
    { id: 'act_1', name: 'Burger Test PK', account_status: 1, currency: 'PKR', timezone_name: 'Asia/Karachi' },
    { id: 'act_2', name: 'Pizza Unpaid', account_status: 3, currency: 'USD', timezone_name: 'America/Toronto' },
  ],
  'act_1/insights:ad': insights1,
  'act_1/insights:adset': [
    { adset_id: 'C1-as', adset_name: 'Adset C1', campaign_name: 'Campaign C1', spend: '35000', impressions: '245000', reach: '52000', frequency: '4.71' },
    { adset_id: 'C3-as', adset_name: 'Adset C3', campaign_name: 'Campaign C3', spend: '9500', impressions: '63000', reach: '40000', frequency: '1.6' },
  ],
  'act_1/campaigns': [
    { id: 'C1', name: 'Campaign C1', effective_status: 'ACTIVE', daily_budget: '500000' },
    { id: 'C3', name: 'Campaign C3', effective_status: 'ACTIVE', daily_budget: '200000' },
  ],
  'act_1/ads': [
    { id: 'X9', name: 'Ad X9 alcohol promo', effective_status: 'DISAPPROVED', ad_review_feedback: { global: { 'Alcohol': 'Ad promotes alcohol' } }, campaign: { name: 'Campaign C1' }, adset: { name: 'Adset C1' } },
  ],
  'act_2/insights:ad': [],
  'act_2/insights:adset': [],
  'act_2/campaigns': [],
  'act_2/ads': [],
};

let bedrockCalls = 0;
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: any, init?: any) => {
  const url = new URL(String(input));
  if (url.hostname === 'graph.facebook.com') {
    const path = url.pathname.split('/').slice(2).join('/');
    const level = url.searchParams.get('level');
    const key = path.endsWith('insights') ? `${path}:${level}` : path;
    if (!(key in fixtures)) return new Response(JSON.stringify({ error: { message: `no fixture ${key}`, code: 100 } }), { status: 400 });
    return new Response(JSON.stringify({ data: fixtures[key] }), { status: 200 });
  }
  if (url.hostname.startsWith('bedrock-runtime')) {
    bedrockCalls++;
    const body = JSON.parse(init.body);
    if (!body.system[0].text.includes('Core diagnosis method')) throw new Error('core skill not loaded');
    const reply = {
      summary: 'Test diagnosis', likely_causes: [{ cause: 'test', evidence: 'x', likelihood: 'high' }],
      recommended_actions: [{ action: 'do thing', why: 'because', priority: 'now', risk: 'low' }],
      check_next: ['check'], confidence: 'medium', is_false_alarm: false,
    };
    return new Response(JSON.stringify({ output: { message: { content: [{ text: 'Here:\n' + JSON.stringify(reply) }] } } }), { status: 200 });
  }
  return realFetch(input, init);
}) as any;

(async () => {
  const r1 = await runSync('test');
  console.log('RUN 1', JSON.stringify({ ...r1, log: r1.log }, null, 1));
  const alerts = await q(`SELECT rule, severity, entity_name, title, status, (diagnosis IS NOT NULL) diagnosed FROM alerts ORDER BY id`);
  console.table(alerts);

  // Second run with C2 recovered → its zero_results alert should auto-resolve; others should not duplicate.
  for (const r of fixtures['act_1/insights:ad']) if (r.campaign_id === 'C2') r.actions = [{ action_type: 'offsite_conversion.fb_pixel_purchase', value: '5' }];
  const r2 = await runSync('test');
  console.log('RUN 2', { new: r2.alertsNew, autoResolved: r2.autoResolved, diagnosed: r2.diagnosed });
  const counts = await q(`SELECT status, COUNT(*) n FROM alerts GROUP BY status`);
  console.table(counts);
  console.log('bedrock calls', bedrockCalls);
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });

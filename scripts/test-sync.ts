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
    objective_results: [{ indicator: 'actions:offsite_conversion.fb_pixel_purchase', values: [{ attribution_windows: ['default'], value: String(purchases) }] }],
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
  // C6: last week unusually cheap (CPA 500), recent back to its long-run 1000 → should be LOW, not high
  insights1.push(row(d, 'C6', 'E1', 5000, 30000, 400, r ? 5 : 10, 0));
  // C7: Instagram profile visits campaign: Meta's result = ~60 profile visits a day, no purchases.
  insights1.push({ ...row(d, 'C7', 'PV1', 300, 2000, 20, 0, 0), objective_results: [{ indicator: 'actions:instagram_profile_visit', values: [{ attribution_windows: ['default'], value: '60' }] }] });
  // C8: like Neamat Khana: a purchase appears in actions, but Meta's own result for the campaign is 0.
  insights1.push({ ...row(d, 'C8', 'NK1', 900, 6000, 80, d === days[13] ? 1 : 0, 0), objective_results: [{ indicator: 'actions:offsite_conversion.fb_pixel_purchase', values: [{ attribution_windows: ['default'], value: '0' }] }] });
  // C5: awareness campaign whose CTR collapses: must NOT raise creative fatigue
  insights1.push(row(d, 'C5', 'V1', 1500, 30000, r ? 30 : 300, 0, 0));
  // C3: healthy, under-spending its budget yesterday
  insights1.push(row(d, 'C3', 'D1', d === days[13] ? 500 : 1500, 9000, 150, 3, 6000));
}

// Pixel: purchases collapse in the last 3 days while page views hold → pixel_event_drop
const pixelBuckets = days.map((d, i) => ({ start_time: `${d}T12:00:00+0000`, data: [
  { value: 'PageView', count: 900 }, { value: 'Purchase', count: i >= 11 ? 1 : 8 },
] }));

const fixtures: Record<string, any> = {
  // 5 pixels on the account; only the 5th (px1) is used by the live ads. old4 stopped firing weeks ago and must be ignored.
  'act_1/adspixels': [
    { id: 'old1', name: 'Old pixel 1', last_fired_time: new Date(Date.now() - 2 * 3600e3).toISOString() },
    { id: 'old2', name: 'Old pixel 2' },
    { id: 'old3', name: 'Agency test pixel', last_fired_time: new Date(Date.now() - 5 * 3600e3).toISOString() },
    { id: 'old4', name: 'Previous website pixel', last_fired_time: new Date(Date.now() - 400 * 3600e3).toISOString() },
    { id: 'px1', name: 'Burger pixel', last_fired_time: new Date(Date.now() - 2 * 3600e3).toISOString() },
  ],
  'act_2/adspixels': [{ id: 'px2', name: 'Pizza pixel', last_fired_time: new Date(Date.now() - 50 * 3600e3).toISOString() }],
  'px1/stats': pixelBuckets,
  'px2/stats': [],
  'act_1/ads:active': [
    { id: 'A1', name: 'Ad A1', effective_status: 'ACTIVE', creative: { thumbnail_url: 'https://example.com/a1.jpg', title: 'Smash burger', body: 'Double smash, PKR 999', object_type: 'VIDEO' } },
    { id: 'A2', name: 'Ad A2', effective_status: 'ACTIVE', creative: { title: 'Combo', body: 'Burger + fries', object_type: 'PHOTO' } },
  ],
  'act_2/ads:active': [],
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
    { id: 'C3', name: 'Campaign C3', effective_status: 'ACTIVE', daily_budget: '200000', objective: 'OUTCOME_SALES' },
    { id: 'C4', name: 'Boost ended', effective_status: 'ACTIVE', daily_budget: '300000', objective: 'OUTCOME_ENGAGEMENT' },
    { id: 'C5', name: 'Video views', effective_status: 'ACTIVE', objective: 'OUTCOME_AWARENESS' },
    { id: 'C7', name: 'Instagram Profile Visits', effective_status: 'ACTIVE', daily_budget: '30000', objective: 'OUTCOME_TRAFFIC' },
  ],
  'act_1/adsets': [
    { id: 'C1-as', campaign_id: 'C1', effective_status: 'ACTIVE', promoted_object: { pixel_id: 'px1', custom_event_type: 'PURCHASE' } },
    { id: 'C3-as', campaign_id: 'C3', effective_status: 'ACTIVE' },
    { id: 'C7-as', campaign_id: 'C7', effective_status: 'ACTIVE' },
    // C4 is an ended boost: its ad set has an end date in the past, so it must not raise a pacing alert
    { id: 'C4-as', campaign_id: 'C4', effective_status: 'ACTIVE', end_time: '2020-01-01T00:00:00+0000' },
  ],
  'act_2/adsets': [],
  'act_1/ads': [
    // Old disapproved ad in a paused campaign: must be ignored
    { id: 'OLD', name: 'Old disapproved', effective_status: 'DISAPPROVED', configured_status: 'ACTIVE', campaign: { name: 'Old', effective_status: 'PAUSED' }, adset: { name: 'Old', effective_status: 'CAMPAIGN_PAUSED' } },
    { id: 'X9', name: 'Ad X9 alcohol promo', effective_status: 'DISAPPROVED', ad_review_feedback: { global: { 'Alcohol': 'Ad promotes alcohol' } }, configured_status: 'ACTIVE', campaign: { name: 'Campaign C1', effective_status: 'ACTIVE' }, adset: { name: 'Adset C1', effective_status: 'ACTIVE' } },
  ],
  'act_2/insights:ad': days.map((d) => row(d, 'P1', 'P1A', 50, 4000, 40, 1, 120)),
  'act_2/insights:adset': [],
  'act_2/campaigns': [],
  'act_2/ads': [],
};

let bedrockCalls = 0;
let briefFactsSeen: any = null;
let ideasSeen: any = null;
let backfillCalls = 0;
const statsCalls: string[] = [];
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: any, init?: any) => {
  const url = new URL(String(input));
  if (url.hostname === 'graph.facebook.com') {
    const path = url.pathname.split('/').slice(2).join('/');
    const tr = url.searchParams.get('time_range');
    if (tr) {
      // history backfill: C1 steady at CPA 625, C6 steady at CPA 1000
      backfillCalls++;
      const { since, until } = JSON.parse(tr);
      const out: any[] = [];
      if (path === 'act_1/insights') {
        for (let t = new Date(since).getTime(); t <= new Date(until).getTime(); t += 86400000) {
          const d = new Date(t).toISOString().slice(0, 10);
          out.push(row(d, 'C1', 'A1', 5000, 35000, 700, 8, 22000));
          out.push(row(d, 'C6', 'E1', 5000, 30000, 400, 5, 0));
        }
      }
      return new Response(JSON.stringify({ data: out }), { status: 200 });
    }
    const level = url.searchParams.get('level');
    const filtering = url.searchParams.get('filtering') || '';
    const key = path.endsWith('insights') ? `${path}:${level}`
      : path.endsWith('/ads') && filtering.includes('"ACTIVE"') && !filtering.includes('DISAPPROVED') ? `${path}:active` : path;
    if (path.endsWith('/stats')) statsCalls.push(path.split('/')[0]);
    if (path === 'act_2/insights' && (url.searchParams.get('fields') || '').includes('objective_results'))
      return new Response(JSON.stringify({ error: { message: '(#100) objective_results is not valid for fields param', code: 100 } }), { status: 400 });
    if (!(key in fixtures)) return new Response(JSON.stringify({ error: { message: `no fixture ${key}`, code: 100 } }), { status: 400 });
    return new Response(JSON.stringify({ data: fixtures[key] }), { status: 200 });
  }
  if (url.hostname.startsWith('bedrock-runtime')) {
    bedrockCalls++;
    const body = JSON.parse(init.body);
    const tool = body.toolConfig?.tools?.[0]?.toolSpec?.name;
    if (tool === 'submit_brief') {
      const facts = JSON.parse(body.messages[0].content[0].text);
      briefFactsSeen = facts;
      const brief = { headline: 'Tracking broke on Burger Test PK', summary: 'test', top_actions: [{ account: 'Burger Test PK', action: 'Fix pixel', why: 'x', urgency: 'now' }],
        worse_accounts: [], overnight: [{ account: 'Burger Test PK', line: 'pixel' }], good_news: [] };
      return new Response(JSON.stringify({ output: { message: { content: [{ toolUse: { toolUseId: 't', name: tool, input: brief } }] } } }), { status: 200 });
    }
    if (tool === 'submit_ideas') {
      ideasSeen = JSON.parse(body.messages[0].content[0].text);
      return new Response(JSON.stringify({ output: { message: { content: [{ toolUse: { toolUseId: 't', name: tool, input: { summary: 's', angles: [{ angle: 'Hero dish', hook: 'h', format: '9:16', copy: 'c', why: 'w' }], stop_doing: [] } } }] } } }), { status: 200 });
    }
    if (!body.system[0].text.includes('Core diagnosis method')) throw new Error('core skill not loaded');
    const reply = {
      summary: 'Test diagnosis', likely_causes: [{ cause: 'test', evidence: 'x', likelihood: 'high' }],
      recommended_actions: [{ action: 'do thing', why: 'because', priority: 'now', risk: 'low' }],
      check_next: ['check'], confidence: 'medium', is_false_alarm: false,
    };
    return new Response(JSON.stringify({ output: { message: { content: [{ toolUse: { toolUseId: 't1', name: 'submit_diagnosis', input: reply } }] } }, stopReason: 'tool_use' }), { status: 200 });
  }
  return realFetch(input, init);
}) as any;

(async () => {
  const r1 = await runSync('test');
  console.log('RUN 1', JSON.stringify({ ...r1, log: r1.log }, null, 1));
  const alerts = await q(`SELECT rule, severity, entity_name, title, status, (diagnosis IS NOT NULL) diagnosed FROM alerts ORDER BY id`);
  console.table(alerts);
  const bad = alerts.filter((a: any) => ['Old disapproved', 'Boost ended', 'Ad V1'].includes(a.entity_name));
  if (bad.length) { console.error('NOISE NOT FILTERED', bad); process.exit(1); }
  console.log('noise filters OK');

  // Real orders held at 30/day; with Meta's results falling, the next sync should flag the gap.
  for (const d of days) await q(`INSERT INTO account_orders (account_id,date,orders) VALUES ('act_1',$1,30) ON CONFLICT DO NOTHING`, [d]);
  // Second run with C2 recovered → its zero_results alert should auto-resolve; others should not duplicate.
  for (const r of fixtures['act_1/insights:ad']) if (r.campaign_id === 'C2') r.actions = [{ action_type: 'offsite_conversion.fb_pixel_purchase', value: '5' }];
  const r2 = await runSync('test');
  console.log('RUN 2', { new: r2.alertsNew, autoResolved: r2.autoResolved, diagnosed: r2.diagnosed });
  const counts = await q(`SELECT status, COUNT(*) n FROM alerts GROUP BY status`);
  console.table(counts);
  console.log('bedrock calls', bedrockCalls, 'backfill calls', backfillCalls);
  const tr = await q(`SELECT rule, severity, title FROM alerts WHERE rule IN ('pixel_stale','pixel_event_drop','conversion_rate_drop','orders_gap') AND status='open'`);
  console.log('TRACKING', tr);
  console.log('RESULTS BY CAMPAIGN', await q(`SELECT campaign_id, MODE() WITHIN GROUP (ORDER BY result_type) type, SUM(results) results FROM ad_daily WHERE date > CURRENT_DATE - 8 GROUP BY 1 ORDER BY 1`));
  console.log('MAIN RESULT', await q(`SELECT id, primary_action_auto FROM accounts ORDER BY id`));
  console.log('PIXEL STATS FETCHED FOR', [...new Set(statsCalls)]);
  console.log('PIXELS', await q(`SELECT account_id, pixel_id, used_by_ads, optimised_event FROM pixels ORDER BY account_id, pixel_id`));
  const { budgetRecommendations } = await import('../lib/budget');
  const b = await budgetRecommendations('act_1');
  console.log('BUDGET avgCpa', Math.round(b.avgCpa || 0), b.recs.map((r) => `${r.name}: ${r.action} ${r.budget}->${r.newBudget} (${r.reason})`));
  const { rankCreatives, suggestAngles } = await import('../lib/creatives');
  const c = await rankCreatives('act_1');
  console.log('CREATIVES', c.rows.map((r) => `${r.name}: ${r.verdict} thumb=${!!r.thumbnail_url} (${r.why})`));
  await suggestAngles('act_1');
  console.log('IDEAS input winners/losers', ideasSeen?.winners?.length, ideasSeen?.losers?.length);
  const briefs = await q(`SELECT day::text, content->>'headline' headline, error FROM briefs ORDER BY id`);
  console.log('BRIEFS', briefs, 'facts keys', briefFactsSeen && Object.keys(briefFactsSeen), 'new alerts in facts', briefFactsSeen?.new_alerts?.length);
  const hh = await q(`SELECT account_id, score FROM health_history`);
  console.log('HEALTH', hh);
  const [h] = await q(`SELECT MIN(date)::text oldest, COUNT(DISTINCT date) days FROM ad_daily WHERE account_id='act_1'`);
  console.log('act_1 history', h);
  const c6 = await q(`SELECT rule, severity, title, detail FROM alerts WHERE entity_name='Campaign C6'`);
  console.log('C6', c6);
  const c1 = await q(`SELECT severity, detail FROM alerts WHERE entity_name='Campaign C1' AND rule='cpa_spike'`);
  console.log('C1', c1);
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });

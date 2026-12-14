// Winning and losing creatives per account, judged on the last 7 days against the account's average.
import { q } from './db';
import { claudeJson } from './claude';
import { loadSkills } from './skills';
import { RULES } from './rules-config';
import { resultLabel } from './meta';
import { setupOf, setupLine } from './setup';

export const CREATIVE = {
  winRatio: 0.8, //     CPA ≤ 80% of account average with ≥ minResults → scale
  loseRatio: 1.6, //    CPA ≥ 160% of account average → pause
  minResults: 3,
  minSpendMultiple: 2, // judge an ad only once it spent ≥ 2× the account's average CPA
};

export type CreativeRow = {
  ad_id: string; name: string; campaign: string; adset?: string | null; adset_id?: string | null; setup_line?: string; spend: number; results: number; result_label?: string; result_type?: string | null; impressions: number; link_clicks: number;
  cpa: number | null; ctr: number | null; vsAvg: number | null; verdict: 'scale' | 'pause' | 'refresh' | 'starved' | 'keep' | 'learning' | 'idle';
  why: string; thumbnail_url: string | null; body: string | null; title: string | null; object_type: string | null; active: boolean;
};

export async function rankCreatives(accountId: string) {
  const [{ maxd } = { maxd: null }] = await q(`SELECT MAX(date)::text maxd FROM ad_daily WHERE account_id=$1`, [accountId]);
  if (!maxd) return { avgCpa: null, rows: [] as CreativeRow[] };
  const ads = await q(
    `SELECT d.ad_id, MAX(d.ad_name) name, MAX(d.campaign_name) campaign, MAX(d.adset_id) adset_id, MAX(d.adset_name) adset, MAX(s.optimization_goal) g, MAX(s.destination_type) dt, MAX(s.promoted_event) ev, SUM(d.spend) spend, SUM(d.results) results,
            MODE() WITHIN GROUP (ORDER BY d.result_type) result_type,
            SUM(d.impressions) impressions, SUM(d.link_clicks) link_clicks,
            MAX(c.thumbnail_url) thumbnail_url, MAX(c.body) body, MAX(c.title) title, MAX(c.object_type) object_type,
            BOOL_OR(c.effective_status = 'ACTIVE') active
     FROM ad_daily d LEFT JOIN ad_creatives c ON c.account_id=d.account_id AND c.ad_id=d.ad_id
       LEFT JOIN adset_setup s ON s.account_id=d.account_id AND s.adset_id=d.adset_id
     WHERE d.account_id=$1 AND d.date > $2::date - 7 GROUP BY d.ad_id HAVING SUM(d.spend) > 0`,
    [accountId, maxd],
  );
  // Fatigue signals, so this view agrees with the alerts: open creative-fatigue alerts on the ad,
  // and ad sets whose 7-day frequency is high enough to raise an alert.
  const [fatigue, freq] = await Promise.all([
    q(`SELECT entity_id, metrics FROM alerts WHERE account_id=$1 AND rule='ctr_fatigue' AND status IN ('open','snoozed')`, [accountId]),
    q(`SELECT adset_id, frequency FROM adset_7d WHERE account_id=$1 AND frequency >= $2`, [accountId, RULES.high_frequency.medium]),
  ]);
  const fatigueBy = new Map(fatigue.map((f) => [f.entity_id, f.metrics]));
  // Ads that had results but Meta cut their spend (open "ads lost their spend" alerts).
  const starvedBy = new Map<string, string>();
  for (const al of await q(`SELECT metrics FROM alerts WHERE account_id=$1 AND rule='starved_winner' AND status IN ('open','snoozed')`, [accountId]))
    for (const x of al.metrics?.starved || []) starvedBy.set(String(x.id), x.why);
  const freqBy = new Map(freq.map((f) => [f.adset_id, Number(f.frequency)]));
  // Each ad is judged on its own campaign's result and compared only with ads chasing the same result
  // (profile visits with profile visits, purchases with purchases). Different results are never averaged together.
  // Same goal = same ad set performance goal + conversion location (or Meta result type when not synced).
  const gk = (a: any) => (a.g ? `${a.g}|${a.dt}|${a.ev}` : a.result_type || 'unknown');
  const groupCpa = new Map<string, { cpa: number | null; n: number }>();
  for (const k of new Set(ads.map(gk))) {
    const grp = ads.filter((a) => gk(a) === k);
    const sp = grp.reduce((t, a) => t + Number(a.spend), 0), rs = grp.reduce((t, a) => t + Number(a.results), 0);
    groupCpa.set(k, { cpa: rs > 0 ? sp / rs : null, n: grp.length });
  }
  const avgCpa: number | null = null;

  const rows: CreativeRow[] = ads.map((a) => {
    const spend = Number(a.spend), results = Number(a.results), impressions = Number(a.impressions), lc = Number(a.link_clicks);
    const setup = setupOf(a.g, a.dt, a.ev);
    const label = setup ? setup.result.replace(/^([A-Z])(?=[a-z]*\b)/, (m: string, c: string, i: number, str: string) => (/^(Instagram|Facebook|WhatsApp|Messenger)/.test(str) ? m : m.toLowerCase())) : resultLabel(a.result_type);
    const one = label.replace(/s$/, '');
    const g = groupCpa.get(gk(a))!;
    const ref = g.n > 1 ? g.cpa : null;
    const cpa = results > 0 ? spend / results : null;
    const vsAvg = cpa !== null && ref ? cpa / ref : null;
    const enough = ref !== null && spend >= ref * CREATIVE.minSpendMultiple;
    let verdict: CreativeRow['verdict'] = 'keep', why = `In line with other ads optimising for ${label}.`;
    if (g.n <= 1) { verdict = 'keep'; why = `${results} ${results === 1 ? one : label}. The only ad optimising for ${label}, so there's nothing to compare it with.`; }
    else if (!enough) { verdict = 'learning'; why = 'Has not spent enough yet to judge.'; }
    else if (results === 0) { verdict = 'pause'; why = `No ${label} after spending ${(spend / ref!).toFixed(1)}× what other ads pay per ${one}.`; }
    else if (vsAvg !== null && vsAvg >= CREATIVE.loseRatio) { verdict = 'pause'; why = `Cost per ${one} ${Math.round((vsAvg - 1) * 100)}% above other ads optimising for ${label}.`; }
    else if (vsAvg !== null && vsAvg <= CREATIVE.winRatio && results >= CREATIVE.minResults) { verdict = 'scale'; why = `Cost per ${one} ${Math.round((1 - vsAvg) * 100)}% below other ads optimising for ${label}, over ${results} ${label}.`; }
    // Fatigue outranks "scale"/"keep" (but not "pause"): CTR falls before CPA does, so act early.
    const fm = fatigueBy.get(a.ad_id);
    const fq = freqBy.get(a.adset_id);
    if (verdict !== 'pause' && (fm || fq)) {
      const parts: string[] = [];
      if (fm) parts.push(`CTR ${fm.recent_ctr}% vs ${fm.baseline_ctr}% the week before`);
      if (fq) parts.push(`its ad set's 7-day frequency is ${fq.toFixed(1)}`);
      why = `${parts.join(' and ')}. Rotate in a new version before cost per result follows${verdict === 'scale' ? ' (still efficient for now, so refresh rather than pause)' : ''}.`;
      why = why.charAt(0).toUpperCase() + why.slice(1);
      verdict = 'refresh';
    }
    const sw = starvedBy.get(String(a.ad_id));
    if (sw) {
      verdict = 'starved';
      why = `${sw.charAt(0).toUpperCase() + sw.slice(1)}. Meta moved its budget elsewhere; give it its own budget for a fair test.`;
    }
    return {
      ad_id: a.ad_id, name: a.name, campaign: a.campaign, adset: a.adset, adset_id: a.adset_id, setup_line: setup ? setupLine(null, setup) : undefined, spend, results, result_label: label, result_type: a.result_type ?? null, impressions, link_clicks: lc, cpa,
      ctr: impressions > 0 ? (lc / impressions) * 100 : null, vsAvg, verdict, why,
      thumbnail_url: a.thumbnail_url, body: a.body, title: a.title, object_type: a.object_type, active: a.active !== false,
    };
  });
  // Active ads that didn't spend in the last 7 days, so every live creative is visible.
  const idle = await q(
    `SELECT c.ad_id, c.name, c.thumbnail_url, c.body, c.title, c.object_type,
            (SELECT campaign_name FROM ad_daily x WHERE x.account_id=c.account_id AND x.ad_id=c.ad_id ORDER BY date DESC LIMIT 1) campaign
     FROM ad_creatives c WHERE c.account_id=$1 AND c.effective_status='ACTIVE' AND NOT (c.ad_id = ANY($2::text[]))`,
    [accountId, ads.map((a) => a.ad_id)]);
  for (const a of idle) {
    rows.push({
      ad_id: a.ad_id, name: a.name, campaign: a.campaign || 'Campaign not yet delivered', spend: 0, results: 0, result_label: 'results', result_type: null,
      impressions: 0, link_clicks: 0, cpa: null, ctr: null, vsAvg: null,
      verdict: starvedBy.has(String(a.ad_id)) ? 'starved' : 'idle',
      why: starvedBy.has(String(a.ad_id)) ? `${starvedBy.get(String(a.ad_id))!.replace(/^./, (m) => m.toUpperCase())}. Meta moved its budget elsewhere; give it its own budget for a fair test.` : 'Active, but no spend in the last 7 days.',
      thumbnail_url: a.thumbnail_url, body: a.body, title: a.title, object_type: a.object_type, active: true,
    });
  }
  const rank = { pause: 0, starved: 1, refresh: 2, scale: 3, keep: 4, learning: 5, idle: 6 } as const;
  rows.sort((x, y) => rank[x.verdict] - rank[y.verdict] || y.spend - x.spend);
  return { avgCpa, rows };
}

const IDEAS_SCHEMA = {
  type: 'object',
  properties: {
    summary: { type: 'string', description: 'One or two sentences: what the winners have in common and what the losers have in common.' },
    angles: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          angle: { type: 'string', description: 'Short name for the creative angle.' },
          hook: { type: 'string', description: 'The first line / first 2 seconds.' },
          format: { type: 'string', description: 'e.g. 9:16 video, carousel, static, UGC-style video.' },
          copy: { type: 'string', description: 'Example primary text, ready to adapt.' },
          why: { type: 'string', description: 'Which winning ad or pattern this builds on, with its numbers.' },
        },
        required: ['angle', 'hook', 'format', 'copy', 'why'],
      },
    },
    stop_doing: { type: 'array', items: { type: 'string' }, description: 'Patterns from the losing ads to avoid.' },
  },
  required: ['summary', 'angles', 'stop_doing'],
};

export async function suggestAngles(accountId: string) {
  const [acc] = await q(`SELECT name, currency FROM accounts WHERE id=$1`, [accountId]);
  const { avgCpa, rows } = await rankCreatives(accountId);
  const pick = (r: CreativeRow) => ({
    ad: r.name, campaign: r.campaign, format: r.object_type, headline: r.title, primary_text: r.body?.slice(0, 600),
    spend: Math.round(r.spend), results: r.results, result_type: r.result_label, cpa: r.cpa ? Math.round(r.cpa) : null, ctr_pct: r.ctr ? Math.round(r.ctr * 100) / 100 : null,
  });
  const winners = rows.filter((r) => r.verdict === 'scale').slice(0, 6).map(pick);
  const losers = rows.filter((r) => r.verdict === 'pause').slice(0, 6).map(pick);
  const fatiguing = rows.filter((r) => r.verdict === 'refresh').slice(0, 6).map((r) => ({ ...pick(r), signal: r.why }));
  const others = rows.filter((r) => r.verdict === 'keep').slice(0, 4).map(pick);
  const skill = loadSkills().find((s) => s.slug === 'creative-angles');
  const system = [
    'You are a senior performance creative strategist for restaurant and food brands running Meta ads.',
    'Use only the ads and numbers given. Do not invent results.',
    skill ? `\n## Skill: ${skill.name}\n${skill.body}` : '',
    '\nReturn your answer by calling the submit_ideas tool.',
  ].join('\n');
  const user = JSON.stringify({ brand: acc?.name, currency: acc?.currency, account_avg_cpa_7d: avgCpa ? Math.round(avgCpa) : null, winners, losers, fatiguing_need_new_version: fatiguing, middle: others });
  try {
    const ideas = await claudeJson(system, user, 'submit_ideas', IDEAS_SCHEMA);
    await q(`INSERT INTO creative_ideas (account_id, ideas, error, created_at) VALUES ($1,$2,NULL,now())
             ON CONFLICT (account_id) DO UPDATE SET ideas=EXCLUDED.ideas, error=NULL, created_at=now()`, [accountId, JSON.stringify(ideas)]);
    return ideas;
  } catch (e: any) {
    await q(`INSERT INTO creative_ideas (account_id, error, created_at) VALUES ($1,$2,now())
             ON CONFLICT (account_id) DO UPDATE SET error=EXCLUDED.error, created_at=now()`, [accountId, String(e.message).slice(0, 500)]);
    throw e;
  }
}

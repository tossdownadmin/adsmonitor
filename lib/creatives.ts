// Winning and losing creatives per account, judged on the last 7 days against the account's average.
import { q } from './db';
import { claudeJson } from './claude';
import { loadSkills } from './skills';

export const CREATIVE = {
  winRatio: 0.8, //     CPA ≤ 80% of account average with ≥ minResults → scale
  loseRatio: 1.6, //    CPA ≥ 160% of account average → pause
  minResults: 3,
  minSpendMultiple: 2, // judge an ad only once it spent ≥ 2× the account's average CPA
};

export type CreativeRow = {
  ad_id: string; name: string; campaign: string; spend: number; results: number; impressions: number; link_clicks: number;
  cpa: number | null; ctr: number | null; vsAvg: number | null; verdict: 'scale' | 'pause' | 'keep' | 'learning';
  why: string; thumbnail_url: string | null; body: string | null; title: string | null; object_type: string | null; active: boolean;
};

export async function rankCreatives(accountId: string) {
  const [{ maxd } = { maxd: null }] = await q(`SELECT MAX(date)::text maxd FROM ad_daily WHERE account_id=$1`, [accountId]);
  if (!maxd) return { avgCpa: null, rows: [] as CreativeRow[] };
  const ads = await q(
    `SELECT d.ad_id, MAX(d.ad_name) name, MAX(d.campaign_name) campaign, SUM(d.spend) spend, SUM(d.results) results,
            SUM(d.impressions) impressions, SUM(d.link_clicks) link_clicks,
            MAX(c.thumbnail_url) thumbnail_url, MAX(c.body) body, MAX(c.title) title, MAX(c.object_type) object_type,
            BOOL_OR(c.effective_status = 'ACTIVE') active
     FROM ad_daily d LEFT JOIN ad_creatives c ON c.account_id=d.account_id AND c.ad_id=d.ad_id
     WHERE d.account_id=$1 AND d.date > $2::date - 7 GROUP BY d.ad_id HAVING SUM(d.spend) > 0`,
    [accountId, maxd],
  );
  const tSpend = ads.reduce((t, a) => t + Number(a.spend), 0);
  const tRes = ads.reduce((t, a) => t + Number(a.results), 0);
  const avgCpa = tRes > 0 ? tSpend / tRes : null;

  const rows: CreativeRow[] = ads.map((a) => {
    const spend = Number(a.spend), results = Number(a.results), impressions = Number(a.impressions), lc = Number(a.link_clicks);
    const cpa = results > 0 ? spend / results : null;
    const vsAvg = cpa !== null && avgCpa ? cpa / avgCpa : null;
    const enough = avgCpa !== null && spend >= avgCpa * CREATIVE.minSpendMultiple;
    let verdict: CreativeRow['verdict'] = 'keep', why = 'In line with the account average.';
    if (!enough) { verdict = 'learning'; why = 'Has not spent enough yet to judge.'; }
    else if (results === 0) { verdict = 'pause'; why = `Spent ${(spend / avgCpa!).toFixed(1)}× the average cost per result with no results.`; }
    else if (vsAvg !== null && vsAvg >= CREATIVE.loseRatio) { verdict = 'pause'; why = `Cost per result ${Math.round((vsAvg - 1) * 100)}% above the account average.`; }
    else if (vsAvg !== null && vsAvg <= CREATIVE.winRatio && results >= CREATIVE.minResults) { verdict = 'scale'; why = `Cost per result ${Math.round((1 - vsAvg) * 100)}% below the account average over ${results} results.`; }
    return {
      ad_id: a.ad_id, name: a.name, campaign: a.campaign, spend, results, impressions, link_clicks: lc, cpa,
      ctr: impressions > 0 ? (lc / impressions) * 100 : null, vsAvg, verdict, why,
      thumbnail_url: a.thumbnail_url, body: a.body, title: a.title, object_type: a.object_type, active: a.active !== false,
    };
  });
  const rank = { scale: 0, pause: 1, keep: 2, learning: 3 } as const;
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
    spend: Math.round(r.spend), results: r.results, cpa: r.cpa ? Math.round(r.cpa) : null, ctr_pct: r.ctr ? Math.round(r.ctr * 100) / 100 : null,
  });
  const winners = rows.filter((r) => r.verdict === 'scale').slice(0, 6).map(pick);
  const losers = rows.filter((r) => r.verdict === 'pause').slice(0, 6).map(pick);
  const others = rows.filter((r) => r.verdict === 'keep').slice(0, 4).map(pick);
  const skill = loadSkills().find((s) => s.slug === 'creative-angles');
  const system = [
    'You are a senior performance creative strategist for restaurant and food brands running Meta ads.',
    'Use only the ads and numbers given. Do not invent results.',
    skill ? `\n## Skill: ${skill.name}\n${skill.body}` : '',
    '\nReturn your answer by calling the submit_ideas tool.',
  ].join('\n');
  const user = JSON.stringify({ brand: acc?.name, currency: acc?.currency, account_avg_cpa_7d: avgCpa ? Math.round(avgCpa) : null, winners, losers, middle: others });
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

// Daily brief: what changed since the last brief, the 3 most important actions, and which accounts got worse.
// Facts are gathered deterministically; Claude only writes them up and ranks the actions.
import { q } from './db';
import { claudeJson } from './claude';
import { loadSkills } from './skills';
import { accountRows } from './accounts';
import { budgetRecommendations } from './budget';
import { rankCreatives } from './creatives';
import { RULE_LABEL } from './format';

const SEV = `CASE severity WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END`;

export async function briefFacts() {
  const [last] = await q(`SELECT created_at FROM briefs WHERE content IS NOT NULL OR facts IS NOT NULL ORDER BY id DESC LIMIT 1`);
  const since = last?.created_at ? new Date(last.created_at) : new Date(Date.now() - 24 * 3600 * 1000);

  const rows = (await accountRows()).filter((r) => r.active);
  const ids = rows.map((r) => r.a.id);
  const name = (id: string) => rows.find((r) => r.a.id === id)?.a.name || id;

  const [newAlerts, cleared, prevHealth] = await Promise.all([
    q(`SELECT id, account_id, severity, rule, title, diagnosis FROM alerts
       WHERE status='open' AND first_seen_at > $1 AND account_id = ANY($2::text[]) ORDER BY ${SEV}, first_seen_at DESC LIMIT 30`, [since, ids]),
    q(`SELECT account_id, rule, title, status FROM alerts
       WHERE status IN ('resolved','auto_resolved') AND resolved_at > $1 AND account_id = ANY($2::text[]) ORDER BY resolved_at DESC LIMIT 30`, [since, ids]),
    q(`SELECT DISTINCT ON (account_id) account_id, score, day::text FROM health_history
       WHERE day < CURRENT_DATE AND account_id = ANY($1::text[]) ORDER BY account_id, day DESC`, [ids]),
  ]);

  const health = rows.map((r) => {
    const prev = prevHealth.find((p) => p.account_id === r.a.id);
    return { account: r.a.name, id: r.a.id, score: r.health.score, band: r.health.band, previous: prev ? Number(prev.score) : null, reasons: r.health.reasons };
  });
  const worse = health.filter((h) => h.previous !== null && h.score <= h.previous - 10).sort((a, b) => (a.score - a.previous!) - (b.score - b.previous!));
  const better = health.filter((h) => h.previous !== null && h.score >= h.previous + 10);

  // Budget moves and creative calls for the accounts that matter most (weakest first, capped for speed).
  const focus = [...rows].sort((x, y) => x.health.score - y.health.score || y.w1.spend - x.w1.spend).slice(0, 12);
  const budget: any[] = [];
  const creatives: any[] = [];
  for (const r of focus) {
    const b = await budgetRecommendations(r.a.id);
    for (const x of b.recs.filter((x) => x.action !== 'hold').slice(0, 3)) {
      budget.push({ account: r.a.name, campaign: x.name, action: x.action, from: x.budget, to: x.newBudget, currency: r.a.currency, why: x.reason });
    }
    const c = await rankCreatives(r.a.id);
    for (const x of c.rows.filter((x) => x.verdict === 'pause' || x.verdict === 'refresh' || x.verdict === 'scale').slice(0, 3)) {
      creatives.push({ account: r.a.name, ad: x.name, verdict: x.verdict, spend: Math.round(x.spend), results: x.results, why: x.why });
    }
  }

  return {
    since: since.toISOString(),
    active_accounts: rows.length,
    at_risk: health.filter((h) => h.band === 'risk').map((h) => ({ account: h.account, score: h.score, reasons: h.reasons })),
    open_by_severity: rows.reduce((t, r) => {
      for (const k of Object.keys(r.open)) t[k] = (t[k] || 0) + r.open[k];
      return t;
    }, {} as Record<string, number>),
    new_alerts: newAlerts.map((a) => ({
      id: Number(a.id), account: name(a.account_id), account_id: a.account_id, severity: a.severity, type: RULE_LABEL[a.rule] || a.rule, title: a.title,
      claude_summary: a.diagnosis?.summary ?? null, claude_first_action: a.diagnosis?.recommended_actions?.[0]?.action ?? null,
    })),
    cleared: cleared.map((a) => ({ account: name(a.account_id), type: RULE_LABEL[a.rule] || a.rule, title: a.title, how: a.status === 'auto_resolved' ? 'cleared by itself' : 'resolved by the team' })),
    accounts_worse: worse.map((h) => ({ account: h.account, id: h.id, from: h.previous, to: h.score, reasons: h.reasons })),
    accounts_better: better.map((h) => ({ account: h.account, from: h.previous, to: h.score })),
    budget_moves: budget,
    creative_calls: creatives,
  };
}

const BRIEF_SCHEMA = {
  type: 'object',
  properties: {
    headline: { type: 'string', description: 'One sentence: the single most important thing this morning.' },
    summary: { type: 'string', description: 'Two or three sentences on the state of the accounts since the last brief.' },
    top_actions: {
      type: 'array', minItems: 1, maxItems: 3,
      items: {
        type: 'object',
        properties: {
          account: { type: 'string' },
          action: { type: 'string', description: 'Concrete step, naming the campaign/ad and the change.' },
          why: { type: 'string', description: 'The numbers behind it.' },
          urgency: { type: 'string', enum: ['now', 'today', 'this_week'] },
        },
        required: ['account', 'action', 'why', 'urgency'],
      },
    },
    worse_accounts: {
      type: 'array',
      items: { type: 'object', properties: { account: { type: 'string' }, what_changed: { type: 'string' } }, required: ['account', 'what_changed'] },
    },
    overnight: {
      type: 'array', description: 'Short lines on what changed since the last brief, most important first (max 8).',
      items: { type: 'object', properties: { account: { type: 'string' }, line: { type: 'string' } }, required: ['account', 'line'] },
    },
    good_news: { type: 'array', items: { type: 'string' } },
  },
  required: ['headline', 'summary', 'top_actions', 'worse_accounts', 'overnight', 'good_news'],
};

export async function generateBrief() {
  const facts = await briefFacts();
  const day = new Date().toISOString().slice(0, 10);
  if (!process.env.AWS_BEARER_TOKEN_BEDROCK || !process.env.BEDROCK_MODEL_ID) {
    await q(`INSERT INTO briefs (day, facts, error) VALUES ($1,$2,$3)`, [day, JSON.stringify(facts), 'Claude is not configured, showing the raw facts.']);
    return null;
  }
  const skill = loadSkills().find((s) => s.slug === 'daily-brief');
  const system = [
    'You write the morning brief for a paid-media team managing Meta ads for restaurant and food brands.',
    'Use only the facts given. Never invent numbers, accounts or alerts.',
    skill ? `\n## Skill: ${skill.name}\n${skill.body}` : '',
    '\nReturn the brief by calling the submit_brief tool.',
  ].join('\n');
  try {
    const content = await claudeJson(system, JSON.stringify(facts), 'submit_brief', BRIEF_SCHEMA);
    await q(`INSERT INTO briefs (day, content, facts) VALUES ($1,$2,$3)`, [day, JSON.stringify(content), JSON.stringify(facts)]);
    return content;
  } catch (e: any) {
    await q(`INSERT INTO briefs (day, facts, error) VALUES ($1,$2,$3)`, [day, JSON.stringify(facts), String(e.message).slice(0, 500)]);
    return null;
  }
}

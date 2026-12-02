import { q } from './db';
import { claudeJson } from './claude';
import { skillsForRule } from './skills';
import { resultLabel } from './meta';

const OUTPUT_SPEC = 'Return your diagnosis by calling the submit_diagnosis tool (never as a written report). Keep every field concise and specific to this data.';

const str = { type: 'string' };
const level = { type: 'string', enum: ['high', 'medium', 'low'] };
const DIAGNOSIS_SCHEMA = {
  type: 'object',
  properties: {
    summary: { type: 'string', description: 'One or two sentences a media buyer can read in 5 seconds.' },
    likely_causes: {
      type: 'array',
      items: { type: 'object', properties: { cause: str, evidence: { type: 'string', description: 'The specific numbers from the data that point to it.' }, likelihood: level }, required: ['cause', 'evidence', 'likelihood'] },
    },
    recommended_actions: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          action: { type: 'string', description: 'Concrete step in Ads Manager, naming the specific ad, ad set or campaign.' },
          why: str,
          priority: { type: 'string', enum: ['now', 'today', 'this_week'] },
          risk: level,
        },
        required: ['action', 'why', 'priority', 'risk'],
      },
    },
    check_next: { type: 'array', items: str, description: 'What to verify that this data cannot show.' },
    confidence: level,
    is_false_alarm: { type: 'boolean' },
  },
  required: ['summary', 'likely_causes', 'recommended_actions', 'check_next', 'confidence', 'is_false_alarm'],
};

export async function diagnoseAlert(alertId: number) {
  const [alert] = await q(`SELECT * FROM alerts WHERE id=$1`, [alertId]);
  if (!alert) throw new Error('Alert not found');
  const [account] = await q(`SELECT * FROM accounts WHERE id=$1`, [alert.account_id]);

  // Daily series for the entity behind the alert (last 14 days).
  const col = { campaign: 'campaign_id', ad: 'ad_id', adset: 'adset_id' }[alert.entity_type as string];
  const where = col ? `AND ${col}=$2` : '';
  const series = await q(
    `SELECT date::text, ROUND(SUM(spend)::numeric,2) spend, SUM(impressions) impressions, SUM(link_clicks) link_clicks,
            ROUND(SUM(results)::numeric,2) results, ROUND(SUM(revenue)::numeric,2) revenue
     FROM ad_daily WHERE account_id=$1 ${where} AND date > (SELECT MAX(date) FROM ad_daily WHERE account_id=$1) - 14
     GROUP BY date ORDER BY date`,
    col ? [alert.account_id, alert.entity_id] : [alert.account_id],
  );
  // Up to 90 days of context: weekly totals and a weekday profile, so Claude can tell a real shift
  // from a return to normal or an ordinary weekend pattern.
  const weekly = await q(
    `SELECT date_trunc('week', date)::date::text week_start, ROUND(SUM(spend)::numeric,2) spend, ROUND(SUM(results)::numeric,2) results,
            ROUND(SUM(revenue)::numeric,2) revenue, SUM(impressions) impressions, SUM(link_clicks) link_clicks
     FROM ad_daily WHERE account_id=$1 ${where} GROUP BY 1 ORDER BY 1`,
    col ? [alert.account_id, alert.entity_id] : [alert.account_id],
  );
  const weekdays = await q(
    `SELECT to_char(date, 'Dy') weekday, ROUND(AVG(spend)::numeric,2) avg_spend, ROUND(AVG(results)::numeric,2) avg_results
     FROM (SELECT date, SUM(spend) spend, SUM(results) results FROM ad_daily WHERE account_id=$1 ${where} GROUP BY date) d
     GROUP BY to_char(date, 'Dy'), EXTRACT(ISODOW FROM date) ORDER BY EXTRACT(ISODOW FROM date)`,
    col ? [alert.account_id, alert.entity_id] : [alert.account_id],
  );

  // For campaign/account alerts, show which ads moved most — that's usually where the cause is.
  let breakdown: any[] = [];
  if (alert.entity_type === 'campaign' || alert.entity_type === 'account') {
    breakdown = await q(
      `WITH m AS (SELECT MAX(date) d FROM ad_daily WHERE account_id=$1)
       SELECT ad_name, MAX(campaign_name) campaign,
         ROUND(SUM(spend) FILTER (WHERE date > m.d - 3)::numeric,2) recent_spend,
         ROUND(SUM(results) FILTER (WHERE date > m.d - 3)::numeric,2) recent_results,
         ROUND(SUM(spend) FILTER (WHERE date <= m.d - 3)::numeric,2) baseline_spend,
         ROUND(SUM(results) FILTER (WHERE date <= m.d - 3)::numeric,2) baseline_results,
         SUM(impressions) FILTER (WHERE date > m.d - 3) recent_impr,
         SUM(link_clicks) FILTER (WHERE date > m.d - 3) recent_link_clicks,
         SUM(impressions) FILTER (WHERE date <= m.d - 3) baseline_impr,
         SUM(link_clicks) FILTER (WHERE date <= m.d - 3) baseline_link_clicks
       FROM ad_daily, m WHERE account_id=$1 AND date > m.d - 10 ${alert.entity_type === 'campaign' ? 'AND campaign_id=$2' : ''}
       GROUP BY ad_id, ad_name ORDER BY SUM(spend) FILTER (WHERE date > m.d - 3) DESC NULLS LAST LIMIT 10`,
      alert.entity_type === 'campaign' ? [alert.account_id, alert.entity_id] : [alert.account_id],
    );
  }

  const [rt] = col
    ? await q(`SELECT MODE() WITHIN GROUP (ORDER BY result_type) t FROM ad_daily WHERE account_id=$1 AND ${col}=$2`, [alert.account_id, alert.entity_id])
    : [{ t: account?.primary_action || account?.primary_action_auto }];
  const skills = skillsForRule(alert.rule);
  const system = [
    'You are a senior Meta Ads performance strategist reviewing an automated alert for an agency that runs ads for restaurant and food brands.',
    'Use only the data provided. Never invent numbers. If the data cannot support a conclusion, say so and lower your confidence.',
    ...skills.map((s) => `\n## Skill: ${s.name}\n${s.body}`),
    `\n${OUTPUT_SPEC}`,
  ].join('\n');

  const user = JSON.stringify({
    alert: { rule: alert.rule, severity: alert.severity, entity_type: alert.entity_type, entity: alert.entity_name, title: alert.title, detail: alert.detail, metrics: alert.metrics },
    account: {
      name: account?.name, currency: account?.currency, timezone: account?.timezone,
      result_of_this_item: `${resultLabel(rt?.t)} (Meta's own result for its objective; 'results' in the series means this)`,
      target_cpa: account?.target_cpa, target_roas: account?.target_roas,
    },
    windows: 'recent = last 3 complete days; baseline = the 7 days before that',
    daily_series_last_14_days: series,
    weekly_totals_up_to_90_days: weekly,
    weekday_profile_up_to_90_days: weekdays,
    ad_breakdown: breakdown,
  });

  try {
    const json = await claudeJson(system, user, 'submit_diagnosis', DIAGNOSIS_SCHEMA);
    await q(`UPDATE alerts SET diagnosis=$2, diagnosed_at=now(), diagnosis_error=NULL WHERE id=$1`, [alertId, JSON.stringify(json)]);
    return json;
  } catch (e: any) {
    await q(`UPDATE alerts SET diagnosis_error=$2 WHERE id=$1`, [alertId, String(e.message).slice(0, 500)]);
    throw e;
  }
}

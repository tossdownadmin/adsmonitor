import { q } from './db';
import { claude, parseJson } from './claude';
import { skillsForRule } from './skills';

const OUTPUT_SPEC = `Reply with ONLY a JSON object, no prose around it:
{
  "summary": "one or two sentences a media buyer can read in 5 seconds",
  "likely_causes": [{"cause": "...", "evidence": "the specific numbers from the data that point to it", "likelihood": "high|medium|low"}],
  "recommended_actions": [{"action": "concrete step in Ads Manager", "why": "...", "priority": "now|today|this_week", "risk": "low|medium|high"}],
  "check_next": ["what to verify that the data here cannot show"],
  "confidence": "high|medium|low",
  "is_false_alarm": false
}`;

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
     FROM ad_daily WHERE account_id=$1 ${where} GROUP BY date ORDER BY date`,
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
      primary_result: account?.primary_action || account?.primary_action_auto,
      target_cpa: account?.target_cpa, target_roas: account?.target_roas,
    },
    windows: 'recent = last 3 complete days; baseline = the 7 days before that',
    daily_series: series,
    ad_breakdown: breakdown,
  });

  try {
    const text = await claude(system, user);
    const json = parseJson(text);
    await q(`UPDATE alerts SET diagnosis=$2, diagnosed_at=now(), diagnosis_error=NULL WHERE id=$1`, [alertId, JSON.stringify(json)]);
    return json;
  } catch (e: any) {
    await q(`UPDATE alerts SET diagnosis_error=$2 WHERE id=$1`, [alertId, String(e.message).slice(0, 500)]);
    throw e;
  }
}

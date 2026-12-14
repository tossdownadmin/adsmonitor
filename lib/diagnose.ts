import { liveTracking, TRACKING_RULES, MANUAL_CHECK } from './events-manager';
import { q } from './db';
import { claudeJson } from './claude';
import { skillsForRule } from './skills';
import { resultLabel } from './meta';

const OUTPUT_SPEC = `Return your diagnosis by calling the submit_diagnosis tool (never as a written report).

How to write it — clarity first, the reader has 20 seconds:
- summary: the verdict in plain words, at most 2 short sentences (~35 words). Say what is really going on and whether it is urgent.
- recommended_actions: 1 to 3, most important first. Each "action" is one imperative line that names the exact ad, ad set or campaign. "why" is one short sentence with the one or two numbers that justify it (e.g. "1 sale vs ~3 expected on CAD 33"). Never list "do nothing" unless that is the main advice.
- likely_causes: 1 to 3, strongest first, and only causes the data actually supports. "cause" is one short line; "evidence" is one sentence with the key numbers only — no day-by-day lists.
- check_next: at most 2 things the data cannot show, one short line each.
- Don't repeat the same point across sections. No hedging filler, no restating the alert title.`;

const str = { type: 'string' };
const level = { type: 'string', enum: ['high', 'medium', 'low'] };
const DIAGNOSIS_SCHEMA = {
  type: 'object',
  properties: {
    summary: { type: 'string', description: 'The verdict: at most 2 short sentences (~35 words).' },
    recommended_actions: {
      type: 'array', minItems: 1, maxItems: 3,
      items: {
        type: 'object',
        properties: {
          action: { type: 'string', description: 'One imperative line (≤ 15 words) naming the specific ad, ad set or campaign.' },
          why: { type: 'string', description: 'One sentence (≤ 20 words) with the 1–2 numbers that justify it.' },
          priority: { type: 'string', enum: ['now', 'today', 'this_week'] },
          risk: level,
        },
        required: ['action', 'why', 'priority'],
      },
    },
    likely_causes: {
      type: 'array', minItems: 1, maxItems: 3,
      items: {
        type: 'object',
        properties: {
          cause: { type: 'string', description: 'One short line (≤ 12 words).' },
          evidence: { type: 'string', description: 'One sentence (≤ 25 words) with only the key numbers.' },
          likelihood: level,
        },
        required: ['cause', 'evidence', 'likelihood'],
      },
    },
    check_next: { type: 'array', maxItems: 2, items: str, description: 'What to verify that this data cannot show; one short line each.' },
    confidence: level,
    is_false_alarm: { type: 'boolean' },
  },
  required: ['summary', 'recommended_actions', 'likely_causes', 'confidence', 'is_false_alarm'],
};

/** Bump when the diagnosis format changes, so open alerts with an older-format diagnosis get re-run. */
export const DIAGNOSIS_FORMAT = 2;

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
  // Tracking alerts: what Events Manager shows right now, so Claude never has to send anyone to check it.
  const tracking = TRACKING_RULES.includes(alert.rule) || alert.rule === 'zero_results' ? await liveTracking(alert).catch(() => []) : [];
  const skills = skillsForRule(alert.rule);
  const system = [
    'You are a senior Meta Ads performance strategist reviewing an automated alert for an agency that runs ads for restaurant and food brands.',
    'Use only the data provided. Never invent numbers. If the data cannot support a conclusion, say so and lower your confidence.',
    'Pixel and dataset activity comes straight from Events Manager (events_manager_live: last time each event was received, last-24h and daily counts). Never tell anyone to open Events Manager, use Pixel Helper, send test events or place a test order to see whether events arrive: that is already answered. Use those timestamps in your verdict and point to the fix (site / checkout / tag / CAPI / CRM integration).',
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
    windows: 'recent = last 7 complete days; baseline = the 7 days before that (week on week)',
    daily_series_last_14_days: series,
    weekly_totals_up_to_90_days: weekly,
    weekday_profile_up_to_90_days: weekdays,
    ad_breakdown: breakdown,
    ...(tracking.length ? { events_manager_live: tracking } : {}),
  });

  try {
    const raw: any = await claudeJson(system, user, 'submit_diagnosis', DIAGNOSIS_SCHEMA);
    // Keep it short even if the model overshoots.
    const json = {
      ...raw,
      recommended_actions: (raw.recommended_actions || []).filter((x: any) => !MANUAL_CHECK.test(`${x.action} ${x.why}`)).slice(0, 3),
      likely_causes: (raw.likely_causes || []).slice(0, 3),
      check_next: (raw.check_next || []).filter((x: string) => !MANUAL_CHECK.test(x)).slice(0, 2),
      format: DIAGNOSIS_FORMAT,
    };
    await q(`UPDATE alerts SET diagnosis=$2, diagnosed_at=now(), diagnosis_error=NULL WHERE id=$1`, [alertId, JSON.stringify(json)]);
    return json;
  } catch (e: any) {
    await q(`UPDATE alerts SET diagnosis_error=$2 WHERE id=$1`, [alertId, String(e.message).slice(0, 500)]);
    throw e;
  }
}

import { q, ensureSchema } from './db';
import { ACTIVE_ACCOUNT_IDS } from './accounts';

/**
 * Jack's daily Slack update (10 AM PKT): what changed since yesterday's post.
 *   New        — alerts first seen since the last post, grouped by account and campaign
 *   Fixed      — alerts resolved since then (numbers recovered, or closed by a person)
 *   Still open — carried over; critical ones named, the rest counted
 *   Launched   — morning post only: campaigns that started in the last 24 hours
 * Posted after each scheduled sync through an incoming webhook (SLACK_WEBHOOK_URL).
 */

const SEV_RANK = `CASE al.severity WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END`;
const SEV_ORDER = ['critical', 'high', 'medium', 'low'];
const MAX_CAMPAIGN_LINES = 12;

const esc = (s: any) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const base = () => (process.env.APP_URL || 'https://adstudio.tossdown.com').replace(/\/$/, '');
const dot = (sev: string) => (sev === 'critical' ? '🔴' : sev === 'high' ? '🟠' : '⚪️');
const short = (s: string, n = 46) => (s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s);
const worst = (rows: any[]) => SEV_ORDER.find((s) => rows.some((a) => a.severity === s)) || 'low';

function groupBy<T>(rows: T[], key: (r: T) => string) {
  const m = new Map<string, T[]>();
  for (const r of rows) m.set(key(r), [...(m.get(key(r)) || []), r]);
  return m;
}

function age(from: string | Date) {
  const h = Math.max(0, (Date.now() - new Date(from).getTime()) / 3_600_000);
  if (h < 1) return 'under 1 h';
  if (h < 48) return `${Math.round(h)} h`;
  return `${Math.round(h / 24)} days`;
}

/** A few words per alert instead of the full title, e.g. "CPA +438%", "frequency 5.6", "no results". */
const FIXED_LABEL: Record<string, string> = {
  cpa_spike: 'cost per result', roas_drop: 'ROAS', spend_spike: 'spend', overpacing: 'overspending', underpacing: 'underspending',
  ctr_fatigue: 'CTR', starved_winner: 'ads lost spend', high_frequency: 'frequency', zero_results: 'results', ad_disapproved: 'ad approval',
  pixel_stale: 'pixel', pixel_event_drop: 'pixel events', conversion_rate_drop: 'conversion rate', orders_gap: 'order tracking',
  account_status: 'account status', crm_feed_stale: 'CRM lead statuses',
  learning_limited: 'learning', fragmented: 'ad set structure', cbo_concentration: 'CBO spread', thin_budget: 'budget',
  cap_underdelivery: 'cost cap', narrow_audience: 'audience size', travel_only: 'location setting', audience_overlap: 'audience overlap',
};

function label(a: any): string {
  const t = String(a.title || '');
  const pct = (t.match(/\(([+\-−]?\d[\d,.]*%)\)/) || [])[1];
  const n = (t.match(/(\d+(?:\.\d+)?)\s*$/) || [])[1];
  const down = pct ? `down ${pct.replace(/^[+\-−]/, '')}` : 'down';
  switch (a.rule) {
    case 'cpa_spike': { const what = (t.match(/^Cost per (.+?) [A-Z]{3} /) || [])[1]; return `cost per ${what || 'result'} ${pct ?? 'up'}`; }
    case 'roas_drop': return `ROAS ${pct ?? 'down'}`;
    case 'spend_spike': return `spend ${pct ?? 'spike'}`;
    case 'overpacing': return `overspending${pct ? ` (${pct} of budget)` : ''}`;
    case 'underpacing': return `underspending${pct ? ` (${pct} of budget)` : ''}`;
    case 'ctr_fatigue': return `CTR ${pct ?? 'falling'}`;
    case 'high_frequency': return `frequency ${n ? Number(n).toFixed(1) : 'high'}`;
    case 'zero_results': return 'spending with no results';
    case 'ad_disapproved': return 'ad disapproved';
    case 'pixel_stale': return 'pixel silent';
    case 'pixel_event_drop': return `pixel events ${down}`;
    case 'conversion_rate_drop': return `conversion rate ${down}`;
    case 'orders_gap': return 'Meta missing orders';
    case 'crm_feed_stale': return 'CRM lead statuses stopped';
    case 'learning_limited': return 'learning limited';
    case 'fragmented': return 'too many ad sets for the results';
    case 'cbo_concentration': return 'CBO budget stuck in one ad set';
    case 'thin_budget': return 'budget too thin to learn';
    case 'cap_underdelivery': return 'cost cap holding back spend';
    case 'narrow_audience': return 'audience too small';
    case 'travel_only': return 'targets travellers only';
    case 'audience_overlap': return 'ad sets targeting the same people';
    default: return short(t, 60);
  }
}

const section = (text: string) => ({ type: 'section', text: { type: 'mrkdwn', text: text.slice(0, 2990) } });
const small = (text: string) => ({ type: 'context', elements: [{ type: 'mrkdwn', text: text.slice(0, 2990) }] });
const accountLink = (a: any) => `<${base()}/alerts?account=${encodeURIComponent(a.account_id)}|${esc(a.account_name)}>`;

/** What to do, in a few words, for each kind of alert. */
const ACTION: Record<string, string> = {
  account_status: 'Fix billing or the account issue in Ads Manager; nothing delivers until then',
  crm_feed_stale: 'Check the CRM → Meta sync; Meta is optimising blind',
  pixel_stale: 'Pixel silent: check the site still loads it (and CAPI)',
  pixel_event_drop: 'Fix the conversion event on the site (checkout / tag / CAPI)',
  orders_gap: 'Check the pixel / Conversions API',
  conversion_rate_drop: 'Check the ordering flow and tracking before the ads',
  zero_results: 'Check the campaign, its landing page and tracking',
  cpa_spike: 'See what changed; pause the worst ads if it holds',
  roas_drop: 'See what changed; pause the worst ads if it holds',
  spend_spike: 'Check for a budget change',
  overpacing: 'Check the budget settings',
  underpacing: 'Check why it isn\'t delivering (audience, cap, review)',
  ad_disapproved: 'Fix or replace the ad',
  ctr_fatigue: 'Refresh the creative',
  starved_winner: 'Test the starved ads in their own ad set',
  high_frequency: 'Refresh the creative or widen the audience',
  learning_limited: 'Merge ad sets or raise the budget',
  fragmented: 'Merge into fewer ad sets',
  cbo_concentration: 'Switch off the ad sets that barely run',
  thin_budget: 'Raise the budget or run fewer ad sets',
  cap_underdelivery: 'Raise the cost cap',
  narrow_audience: 'Widen the audience',
  travel_only: 'Change location to people who live there',
  audience_overlap: 'Merge or separate the ad sets',
};

const URGENT = new Set(['critical', 'high']);

/** One to-do line: who, what happened, what to do. */
function todo(a: any, isNew: boolean) {
  const where = a.entity_type !== 'account' && a.entity_name ? `  ·  _${esc(short(a.entity_name, 40))}_` : '';
  const tag = isNew ? '  `new`' : `  _(open ${age(a.first_seen_at)})_`;
  return `${dot(a.severity)}  *${esc(a.account_name)}*  ${esc(label(a))}${where}${tag}\n`
    + `      → ${esc(ACTION[a.rule] || 'Open it in the app')}  ·  <${base()}/alerts?id=${a.id}|details>`;
}

/** Launched: campaigns that started in the last 24 hours (morning post). */
function launchedBlocks(rows: any[]) {
  if (!rows.length) return [section(`*Launched since yesterday*`), small('No new campaigns.')];
  const lines = rows.slice(0, 15).map((c) => {
    const budget = c.daily_budget ?? c.adset_daily_budget;
    const money = budget ? `  · ${c.currency} ${Math.round(Number(budget)).toLocaleString('en-US')}/day`
      : c.lifetime_budget ? `  · ${c.currency} ${Math.round(Number(c.lifetime_budget)).toLocaleString('en-US')} total` : '';
    return `🚀  *${esc(c.account_name)}*  ${esc(short(c.name, 52))}${money}`;
  });
  if (rows.length > 15) lines.push(`+ ${rows.length - 15} more`);
  return [section(`*Launched since yesterday*`), small(lines.join('\n'))];
}

export async function slackDigest(opts: { force?: boolean; runId?: number } = {}) {
  const url = process.env.SLACK_WEBHOOK_URL;
  if (!url) return { sent: false, reason: 'SLACK_WEBHOOK_URL is not set' };
  await ensureSchema();

  const [last] = await q(`SELECT sent_at FROM slack_digests WHERE ok ORDER BY sent_at DESC LIMIT 1`);
  const since: Date = last?.sent_at ? new Date(last.sent_at) : new Date(Date.now() - 24 * 3_600_000);
  // One run a day (05:00 UTC = 10 AM PKT): it always posts, with yesterday's launches at the top.
  const morning = true;

  const cols = `al.id, al.rule, al.severity, al.title, al.entity_type, al.entity_name, al.first_seen_at, al.resolved_at,
                al.status, al.resolved_by, al.account_id, ac.name AS account_name`;
  const from = `FROM alerts al JOIN accounts ac ON ac.id = al.account_id WHERE al.account_id IN (${ACTIVE_ACCOUNT_IDS})`;
  const [fresh, still, fixed, launched] = await Promise.all([
    q(`SELECT ${cols} ${from} AND al.status='open' AND al.first_seen_at > $1 ORDER BY ${SEV_RANK}, ac.name`, [since]),
    q(`SELECT ${cols} ${from} AND al.status='open' AND al.first_seen_at <= $1 ORDER BY ${SEV_RANK}, al.first_seen_at`, [since]),
    q(`SELECT ${cols} ${from} AND al.status IN ('resolved','auto_resolved') AND al.resolved_at > $1 ORDER BY ac.name`, [since]),
    morning || opts.force
      ? q(`SELECT c.name, c.daily_budget, c.lifetime_budget, c.adset_daily_budget, ac.name AS account_name, ac.currency
           FROM campaigns c JOIN accounts ac ON ac.id = c.account_id
           WHERE ac.enabled AND COALESCE(c.start_time, c.created_time) > now() - interval '24 hours'
             AND COALESCE(c.start_time, c.created_time) <= now()
           ORDER BY ac.name, c.name`)
      : Promise.resolve(null),
  ]);

  if (!opts.force && !morning && !fresh.length && !fixed.length) {
    return { sent: false, reason: 'nothing changed since the last post' };
  }

  const now = new Date();
  const clock = (d: Date, withDay = false) => d.toLocaleString('en-US', {
    timeZone: 'Asia/Karachi', hour: 'numeric', minute: '2-digit', ...(withDay ? { day: 'numeric', month: 'short' } : {}),
  }).replace(':00', '');
  const title = morning ? 'Good morning' : `${clock(now)} check-in`;

  const newIds = new Set(fresh.map((a: any) => a.id));
  const open = [...fresh, ...still];
  // Needs attention: everything critical or high, plus anything new. Most important first, new before old.
  const rank = (a: any) => SEV_ORDER.indexOf(a.severity) * 2 + (newIds.has(a.id) ? 0 : 1);
  const attention = open.filter((a: any) => URGENT.has(a.severity) || newIds.has(a.id)).sort((x: any, y: any) => rank(x) - rank(y));
  const shown = attention.slice(0, 6);
  const rest = open.length - shown.length;

  const lead = shown.length
    ? `*${shown.length === 1 ? '1 thing needs' : `${attention.length} things need`} attention.*`
    : '*Nothing urgent.* All open alerts are low priority.';
  const changes = [fresh.length ? `${fresh.length} new` : '', fixed.length ? `${fixed.length} fixed` : ''].filter(Boolean).join(', ');

  const divider = { type: 'divider' };
  const blocks: any[] = [
    section(`*${esc(title)}*${changes ? `  ·  ${changes} since ${clock(since, now.getTime() - since.getTime() > 20 * 3_600_000)}` : ''}`),
  ];
  // Campaign launches sit right under the headline (morning post and manual posts).
  if (launched) {
    const lines = launched.slice(0, 8).map((c: any) => {
      const budget = c.daily_budget ?? c.adset_daily_budget;
      const money = budget ? `  ·  ${c.currency} ${Math.round(Number(budget)).toLocaleString('en-US')}/day`
        : c.lifetime_budget ? `  ·  ${c.currency} ${Math.round(Number(c.lifetime_budget)).toLocaleString('en-US')} total` : '';
      return `•  *${esc(c.account_name)}*  ${esc(short(c.name, 50))}${money}`;
    });
    if (launched.length > 8) lines.push(`+ ${launched.length - 8} more`);
    blocks.push(section(launched.length
      ? `🚀 *${launched.length} campaign${launched.length === 1 ? '' : 's'} launched since yesterday*\n${lines.join('\n')}`
      : '🚀 *No new campaigns launched since yesterday*'));
    blocks.push(divider);
  }
  blocks.push(section(shown.length ? `${lead}\n\n${shown.map((a: any) => todo(a, newIds.has(a.id))).join('\n\n')}` : lead));
  if (attention.length > shown.length) blocks.push(small(`+ ${attention.length - shown.length} more that need attention in <${base()}/alerts|the app>`));

  const footer: string[] = [];
  if (fixed.length) {
    const what = [...groupBy(fixed, (a: any) => a.account_name)].map(([acc, list]) =>
      `${esc(acc)} (${[...new Set(list.map((a: any) => FIXED_LABEL[a.rule] || label(a)))].join(', ')})`);
    footer.push(`✓ Fixed: ${what.join(', ')}`);
  }
  if (rest > 0) footer.push(`${rest} lower-priority alert${rest === 1 ? '' : 's'} still open: <${base()}/alerts|see all>`);
  if (footer.length) blocks.push(divider, small(footer.join('\n')));

  const headline = `${fresh.length} new, ${fixed.length} fixed, ${still.length} still open`
    + (launched ? `, ${launched.length} launched` : '');

  let ok = false, error: string | null = null;
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: `Jack: ${headline}`, blocks }),
    });
    ok = res.ok;
    if (!ok) error = `Slack ${res.status}: ${(await res.text()).slice(0, 200)}`;
  } catch (e: any) {
    error = e.message;
  }
  await q(
    `INSERT INTO slack_digests (run_id, new_count, open_count, fixed_count, ok, error) VALUES ($1,$2,$3,$4,$5,$6)`,
    [opts.runId ?? null, fresh.length, still.length, fixed.length, ok, error],
  );
  if (!ok) throw new Error(error || 'Slack post failed');
  return { sent: true, new: fresh.length, fixed: fixed.length, open: still.length, launched: launched?.length ?? null };
}

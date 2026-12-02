import { q, ensureSchema } from './db';
import { ACTIVE_ACCOUNT_IDS } from './accounts';

/**
 * Jack's Slack check-in: what changed since the last post.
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
  cpa_spike: 'CPA', roas_drop: 'ROAS', spend_spike: 'spend', overpacing: 'overspending', underpacing: 'underspending',
  ctr_fatigue: 'CTR', high_frequency: 'frequency', zero_results: 'results', ad_disapproved: 'ad approval',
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
    case 'cpa_spike': return `CPA ${pct ?? 'up'}`;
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

/** New: one block per account; inside it one line per campaign with its issues joined. */
function newBlocks(rows: any[]) {
  if (!rows.length) return [];
  const blocks: any[] = [section(`*New issues*`)];
  let lines = 0, hidden = 0;
  for (const [, list] of groupBy(rows, (a) => a.account_id)) {
    const out: string[] = [];
    for (const [entity, items] of groupBy(list, (a) => (a.entity_type === 'account' ? '' : a.entity_name || ''))) {
      if (lines >= MAX_CAMPAIGN_LINES) { hidden += items.length; continue; }
      out.push(`${dot(worst(items))}  ${esc(items.map(label).join(', '))}${entity ? `   _${esc(short(entity))}_` : ''}`);
      lines++;
    }
    if (out.length) blocks.push(section(`*${accountLink(list[0])}*\n${out.join('\n')}`));
  }
  if (hidden) blocks.push(small(`+ ${hidden} more in <${base()}/alerts|the app>`));
  return blocks;
}

/** Fixed: a single grey block, one short line per account. */
function fixedBlocks(rows: any[]) {
  if (!rows.length) return [];
  const lines = [...groupBy(rows, (a) => a.account_name)].map(([account, list]) => {
    const what = [...new Set(list.map((a) => FIXED_LABEL[a.rule] || label(a)))].join(', ') + ' back to normal';
    const who = [...new Set(list.filter((a) => a.status === 'resolved').map((a) => a.resolved_by).filter(Boolean))];
    return `✓  *${esc(account)}*  ${esc(what)}${who.length ? `  · closed by ${esc(who.join(', '))}` : ''}`;
  });
  return [section(`*Fixed*`), small(lines.join('\n'))];
}

/** Still open: critical ones named; everything else as counts per account. */
function openBlocks(rows: any[]) {
  if (!rows.length) return [];
  const crit = rows.filter((a) => a.severity === 'critical');
  const rest = rows.filter((a) => a.severity !== 'critical');
  const lines: string[] = crit.slice(0, 5).map((a) => `🔴  *${esc(a.account_name)}*  ${esc(label(a))}  · open ${age(a.first_seen_at)}`);
  if (rest.length) {
    lines.push([...groupBy(rest, (a) => a.account_name)]
      .sort((x, y) => y[1].length - x[1].length)
      .map(([account, list]) => `${esc(account)} ${list.length}`)
      .join('  ·  ')
      .replace(/^/, crit.length ? `${rest.length} more:  ` : ''));
  }
  return [section(`*Still open*`), small(lines.join('\n'))];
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
  const since: Date = last?.sent_at ? new Date(last.sent_at) : new Date(Date.now() - 6 * 3_600_000);
  // The morning run (04:00 UTC = 9 AM PKT) always posts and adds launches; other runs only post on change.
  const morning = new Date().getUTCHours() === 4;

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
  const title = morning ? 'Good morning · daily check-in' : `Check-in · ${clock(now)}`;

  // Summary as a two-column grid of numbers.
  const stat = (name: string, n: number) => ({ type: 'mrkdwn', text: `*${name}*\n${n}` });
  const fields = [stat('New issues', fresh.length), stat('Fixed', fixed.length), stat('Still open', still.length)];
  if (launched) fields.push(stat('Campaigns launched', launched.length));

  const divider = { type: 'divider' };
  const parts = [newBlocks(fresh), fixedBlocks(fixed), openBlocks(still), launched ? launchedBlocks(launched) : []]
    .filter((p) => p.length);
  const blocks: any[] = [
    { type: 'header', text: { type: 'plain_text', text: title } },
    small(`Changes since ${clock(since, now.getTime() - since.getTime() > 20 * 3_600_000)} PKT`),
    { type: 'section', fields },
    ...parts.flatMap((p) => [divider, ...p]),
    divider,
    small(`<${base()}/alerts|Open alerts>   ·   <${base()}/brief|Daily brief>   ·   <${base()}/tracking|Tracking>`),
  ].slice(0, 50);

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

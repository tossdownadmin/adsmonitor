import { q, ensureSchema } from './db';
import { ACTIVE_ACCOUNT_IDS } from './accounts';

/**
 * Slack digest: what changed since the last digest.
 *   New        — alerts first seen since the last digest
 *   Still open — open alerts that were already there last time
 *   Fixed      — alerts resolved since the last digest (by the numbers recovering, or by a person)
 * Posted after each scheduled sync through an incoming webhook (SLACK_WEBHOOK_URL).
 */

const SEV_RANK = `CASE severity WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END`;
const NEW_MAX = 12;

// Short, plain names for what went back to normal.
const RULE_LABEL: Record<string, string> = {
  account_status: 'account status', ad_disapproved: 'disapproved ad', conversion_rate_drop: 'conversion rate',
  cpa_spike: 'CPA', ctr_fatigue: 'CTR / fatigue', high_frequency: 'frequency', orders_gap: 'orders vs Meta',
  overpacing: 'overspending', underpacing: 'underspending', pixel_event_drop: 'pixel events', pixel_stale: 'pixel silent',
  roas_drop: 'ROAS', spend_spike: 'spend spike', zero_results: 'zero results',
};

const esc = (s: any) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const base = () => (process.env.APP_URL || 'https://adstudio.tossdown.com').replace(/\/$/, '');
const dot = (sev: string) => (sev === 'critical' ? '🔴' : sev === 'high' ? '🟠' : '▫️');
const short = (s: string, n = 48) => (s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s);

function age(from: string | Date) {
  const h = Math.max(0, (Date.now() - new Date(from).getTime()) / 3_600_000);
  if (h < 1) return 'under 1 h';
  if (h < 48) return `${Math.round(h)} h`;
  return `${Math.round(h / 24)} days`;
}

function groupBy<T>(rows: T[], key: (r: T) => string) {
  const m = new Map<string, T[]>();
  for (const r of rows) m.set(key(r), [...(m.get(key(r)) || []), r]);
  return m;
}

const mrkdwn = (text: string) => ({ type: 'section', text: { type: 'mrkdwn', text: text.slice(0, 2990) } });
const small = (text: string) => ({ type: 'context', elements: [{ type: 'mrkdwn', text: text.slice(0, 2990) }] });

/** New alerts, grouped by account: one line each, title in plain text and a small "view" link. */
function newBlocks(rows: any[]) {
  if (!rows.length) return [];
  const blocks: any[] = [mrkdwn(`*New*`)];
  let shown = 0;
  for (const [account, list] of groupBy(rows, (a) => a.account_name)) {
    if (shown >= NEW_MAX) break;
    const lines = list.slice(0, NEW_MAX - shown).map((a) => {
      const where = a.entity_name && a.entity_type !== 'account' ? `  ·  _${esc(short(a.entity_name))}_` : '';
      return `${dot(a.severity)}  ${esc(a.title)}${where}  <${base()}/alerts?id=${a.id}|view>`;
    });
    shown += lines.length;
    blocks.push(mrkdwn(`*${esc(account)}*\n${lines.join('\n')}`));
  }
  if (rows.length > shown) blocks.push(small(`+ ${rows.length - shown} more  ·  <${base()}/alerts|see all in the app>`));
  return blocks;
}

/** Fixed alerts: one quiet grey line per account. */
function fixedBlocks(rows: any[]) {
  if (!rows.length) return [];
  const lines = [...groupBy(rows, (a) => a.account_name)].map(([account, list]) => {
    const what = [...new Set(list.map((a) => RULE_LABEL[a.rule] || a.rule))].join(', ');
    const who = list.filter((a) => a.status === 'resolved').map((a) => a.resolved_by).filter(Boolean);
    return `✓  *${esc(account)}*  ${esc(what)}${who.length ? `  (closed by ${esc([...new Set(who)].join(', '))})` : ''}`;
  });
  return [mrkdwn(`*Fixed*`), small(lines.join('\n'))];
}

/** Still open: critical ones named, everything else as counts per account. */
function openBlocks(rows: any[]) {
  if (!rows.length) return [];
  const crit = rows.filter((a) => a.severity === 'critical');
  const blocks: any[] = [mrkdwn(`*Still open*`)];
  if (crit.length) {
    blocks.push(mrkdwn(crit.slice(0, 5).map((a) =>
      `🔴  *${esc(a.account_name)}*  ${esc(a.title)}  ·  open ${age(a.first_seen_at)}  <${base()}/alerts?id=${a.id}|view>`).join('\n')));
  }
  const rest = rows.filter((a) => a.severity !== 'critical');
  if (rest.length) {
    const counts = [...groupBy(rest, (a) => a.account_name)]
      .sort((x, y) => y[1].length - x[1].length)
      .map(([account, list]) => `${esc(account)} ${list.length}`);
    const high = rest.filter((a) => a.severity === 'high').length;
    blocks.push(small(`${rest.length} carried over${high ? `, ${high} high` : ''}:  ${counts.join('  ·  ')}`));
  }
  return blocks;
}

export async function slackDigest(opts: { force?: boolean; runId?: number } = {}) {
  const url = process.env.SLACK_WEBHOOK_URL;
  if (!url) return { sent: false, reason: 'SLACK_WEBHOOK_URL is not set' };
  await ensureSchema();

  const [last] = await q(`SELECT sent_at FROM slack_digests WHERE ok ORDER BY sent_at DESC LIMIT 1`);
  const since: Date = last?.sent_at ? new Date(last.sent_at) : new Date(Date.now() - 6 * 3_600_000);

  const cols = `al.id, al.rule, al.severity, al.title, al.entity_type, al.entity_name, al.first_seen_at, al.resolved_at,
                al.status, al.resolved_by, ac.name AS account_name`;
  const from = `FROM alerts al JOIN accounts ac ON ac.id = al.account_id WHERE al.account_id IN (${ACTIVE_ACCOUNT_IDS})`;
  const [fresh, still, fixed] = await Promise.all([
    q(`SELECT ${cols} ${from} AND al.status='open' AND al.first_seen_at > $1 ORDER BY ${SEV_RANK}, ac.name`, [since]),
    q(`SELECT ${cols} ${from} AND al.status='open' AND al.first_seen_at <= $1 ORDER BY ${SEV_RANK}, al.first_seen_at`, [since]),
    q(`SELECT ${cols} ${from} AND al.status IN ('resolved','auto_resolved') AND al.resolved_at > $1 ORDER BY ${SEV_RANK}, ac.name`, [since]),
  ]);

  // The morning run (04:00 UTC = 9 AM PKT) always posts; other runs only when something changed.
  const morning = new Date().getUTCHours() === 4;
  if (!opts.force && !morning && !fresh.length && !fixed.length) {
    return { sent: false, reason: 'nothing changed since the last digest' };
  }

  const pkt = (d: Date, withDay = false) => d.toLocaleString('en-US', {
    timeZone: 'Asia/Karachi', hour: 'numeric', minute: '2-digit', ...(withDay ? { day: 'numeric', month: 'short' } : {}),
  });
  const now = new Date();
  const sameDay = now.getTime() - since.getTime() < 20 * 3_600_000;
  const counts = [`*${fresh.length} new*`, `${fixed.length} fixed`, `${still.length} still open`].join('   ·   ');
  const headline = !fresh.length && !fixed.length
    ? `No change since the last check. ${still.length} still open.`
    : `${fresh.length} new, ${fixed.length} fixed, ${still.length} still open`;

  const divider = { type: 'divider' };
  const parts = [newBlocks(fresh), fixedBlocks(fixed), openBlocks(still)].filter((p) => p.length);
  const blocks: any[] = [
    { type: 'header', text: { type: 'plain_text', text: `Jack · ${pkt(now).replace(':00', '')} check` } },
    small(`${!fresh.length && !fixed.length ? 'No change since the last check' : counts}   ·   since ${pkt(since, !sameDay)}`),
    ...parts.flatMap((p) => [divider, ...p]),
    divider,
    small(`<${base()}/alerts|Open alerts>   ·   <${base()}/brief|Daily brief>   ·   <${base()}/tracking|Tracking>`),
  ].slice(0, 50);

  let ok = false, error: string | null = null;
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: `tossdown ads: ${headline}`, blocks }),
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
  return { sent: true, new: fresh.length, fixed: fixed.length, open: still.length };
}

import { q, ensureSchema } from './db';
import { ACTIVE_ACCOUNT_IDS } from './accounts';

/**
 * Slack digest: what changed since the last digest.
 *   New        — alerts first seen since the last digest
 *   Still open — open alerts that were already there last time
 *   Fixed      — alerts resolved since the last digest (by the numbers recovering, or by a person)
 * Posted after each scheduled sync through an incoming webhook (SLACK_WEBHOOK_URL).
 */

const SEV_ICON: Record<string, string> = { critical: '🔴', high: '🟠', medium: '🟡', low: '⚪️' };
const SEV_RANK = `CASE severity WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END`;
const LIST_MAX = 10;

const esc = (s: any) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const base = () => (process.env.APP_URL || 'https://adstudio.tossdown.com').replace(/\/$/, '');
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

function age(from: string | Date) {
  const h = Math.max(0, (Date.now() - new Date(from).getTime()) / 3_600_000);
  if (h < 1) return 'under 1 h';
  if (h < 48) return `${Math.round(h)} h`;
  return `${Math.round(h / 24)} days`;
}

function line(a: any, extra?: string) {
  const closed = a.status === 'resolved' || a.status === 'auto_resolved';
  const where = a.entity_name && a.entity_type !== 'account' ? ` · ${esc(a.entity_name)}` : '';
  const link = `<${base()}/alerts?${closed ? 'status=closed&' : ''}id=${a.id}|${esc(a.title)}>`;
  return `${SEV_ICON[a.severity] || '•'} *${esc(a.account_name)}*${where}\n      ${link}${extra ? `  _${esc(extra)}_` : ''}`;
}

function section(title: string, rows: any[], total: number, fmt: (a: any) => string, moreHref: string) {
  if (!total) return [];
  const body = rows.slice(0, LIST_MAX).map(fmt).join('\n');
  const more = total > LIST_MAX ? `\n<${moreHref}|+ ${total - LIST_MAX} more in the app>` : '';
  // Slack section text is capped at 3000 characters.
  let text = `*${title} (${total})*\n${body}${more}`;
  if (text.length > 2900) text = text.slice(0, 2850) + `…\n<${moreHref}|See all in the app>`;
  return [{ type: 'section', text: { type: 'mrkdwn', text } }];
}

export async function slackDigest(opts: { force?: boolean; runId?: number } = {}) {
  const url = process.env.SLACK_WEBHOOK_URL;
  if (!url) return { sent: false, reason: 'SLACK_WEBHOOK_URL is not set' };
  await ensureSchema();

  const [last] = await q(`SELECT sent_at FROM slack_digests WHERE ok ORDER BY sent_at DESC LIMIT 1`);
  const since: Date = last?.sent_at ? new Date(last.sent_at) : new Date(Date.now() - 6 * 3_600_000);

  const cols = `al.id, al.severity, al.title, al.entity_type, al.entity_name, al.first_seen_at, al.resolved_at,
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

  const crit = [...fresh, ...still].filter((a) => a.severity === 'critical' || a.severity === 'high').length;
  const headline = !fresh.length && !fixed.length
    ? `No change since the last check. ${still.length} alert${still.length === 1 ? '' : 's'} still open.`
    : `${fresh.length} new · ${fixed.length} fixed · ${still.length} still open` + (crit ? ` · ${crit} high or critical` : '');

  const blocks: any[] = [
    { type: 'header', text: { type: 'plain_text', text: morning ? 'tossdown ads · morning check' : 'tossdown ads · 6-hour check' } },
    { type: 'section', text: { type: 'mrkdwn', text: `*${headline}*\nChanges since ${since.toLocaleString('en-GB', { timeZone: 'Asia/Karachi', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })} PKT.` } },
    ...section('🆕 New', fresh, fresh.length, (a) => line(a), `${base()}/alerts`),
    ...section('✅ Fixed', fixed, fixed.length,
      (a) => line(a, a.status === 'auto_resolved' ? 'back to normal' : `resolved${a.resolved_by ? ` by ${a.resolved_by}` : ''}`),
      `${base()}/alerts?status=closed`),
    ...section('⏳ Still open', still, still.length, (a) => line(a, `open ${age(a.first_seen_at)}`), `${base()}/alerts`),
    { type: 'context', elements: [{ type: 'mrkdwn', text: `<${base()}/alerts|Open alerts>  ·  <${base()}/brief|Daily brief>  ·  <${base()}/tracking|Tracking>` }] },
  ];
  // Slack allows 50 blocks per message; we use at most 6.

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

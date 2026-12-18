import { q, ensureSchema } from '@/lib/db';
import { ACTIVE_ACCOUNT_IDS, accountRows } from '@/lib/accounts';
import AlertDetail from '@/components/AlertDetail';
import EntityPath from '@/components/EntityPath';
import { alertPaths } from '@/lib/status';
import { ago, RULE_LABEL, ENTITY_LABEL } from '@/lib/format';

const SEVS = ['critical', 'high', 'medium', 'low'];

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

type SP = Promise<Record<string, string | undefined>>;
const SEV_ORDER = `CASE al.severity WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END`;

export default async function Alerts({ searchParams }: { searchParams: SP }) {
  const sp = await searchParams;
  await ensureSchema();
  const status = sp.status === 'closed' || sp.status === 'resolved' ? 'closed' : 'open';
  const by = sp.by === 'team' || sp.by === 'auto' ? sp.by : undefined;

  // Only active accounts here; inactive ones are reachable from the overview.
  const where: string[] = [`al.account_id IN (${ACTIVE_ACCOUNT_IDS})`];
  const params: any[] = [];
  const add = (sql: string, v: any) => { params.push(v); where.push(sql.replace('?', `$${params.length}`)); };
  // Open = needs action (snoozed ones come back on their own). Resolved = closed in the last 30 days,
  // by someone on the team or automatically once the numbers recovered.
  if (status === 'closed') {
    where.push(by === 'team' ? `al.status = 'resolved'` : by === 'auto' ? `al.status = 'auto_resolved'` : `al.status IN ('resolved','auto_resolved')`);
    where.push(`al.resolved_at > now() - interval '30 days'`);
  } else add('al.status = ?', 'open');
  if (sp.account) add('al.account_id = ?', sp.account);
  if (sp.rule) add('al.rule = ?', sp.rule);
  const accountWhere = [...where];
  const accountParams = [...params];
  if (sp.account) add('al.account_id = ?', sp.account);
  const sevWhere = [...where];
  const sevParams = [...params];
  if (sp.severity) add('al.severity = ?', sp.severity);

  const [alerts, perAccount, sevCounts, rows] = await Promise.all([
    q(`SELECT al.*, a.name account_name, a.currency FROM alerts al JOIN accounts a ON a.id=al.account_id
       WHERE ${where.join(' AND ')} ORDER BY ${status === 'closed' ? 'al.resolved_at DESC' : `${SEV_ORDER}, al.last_seen_at DESC`} LIMIT 300`, params),
    // Count per account for the chosen status, plus the worst severity among them.
    q(`SELECT al.account_id, COUNT(*) n, MIN(${SEV_ORDER}) worst FROM alerts al
       WHERE ${accountWhere.join(' AND ')} GROUP BY 1`, accountParams),
    q(`SELECT al.severity, COUNT(*) n FROM alerts al WHERE ${sevWhere.join(' AND ')} GROUP BY 1`, sevParams),
    accountRows(),
  ]);
  // Counts for the Open / Resolved switch (same client filter, all severities).
  const tabWhere = [`al.account_id IN (${ACTIVE_ACCOUNT_IDS})`, ...(sp.account ? [`al.account_id = $1`] : [])];
  const [tabs] = await q(
    `SELECT COUNT(*) FILTER (WHERE al.status='open') open,
            COUNT(*) FILTER (WHERE al.status='resolved' AND al.resolved_at > now() - interval '30 days') team,
            COUNT(*) FILTER (WHERE al.status='auto_resolved' AND al.resolved_at > now() - interval '30 days') auto
     FROM alerts al WHERE ${tabWhere.join(' AND ')}`, sp.account ? [sp.account] : []);

  // Clients, weakest first (same health score as the overview).
  const counts = new Map(perAccount.map((r) => [String(r.account_id), { n: Number(r.n), worst: SEVS[Number(r.worst)] }]));
  const clients = rows
    .filter((r) => r.active)
    .map((r) => ({ id: String(r.a.id), name: r.a.name, health: r.health, ...(counts.get(String(r.a.id)) || { n: 0, worst: null }) }))
    .sort((x, y) => x.health.score - y.health.score || y.n - x.n || x.name.localeCompare(y.name));
  const total = clients.reduce((t, c) => t + c.n, 0);

  const sc: Record<string, number> = Object.fromEntries(sevCounts.map((r) => [r.severity, Number(r.n)]));
  const sevTotal = Object.values(sc).reduce((t, n) => t + n, 0);
  const selected = alerts.find((a) => String(a.id) === sp.id) || alerts[0];
  const paths = await alertPaths(alerts);

  const link = (patch: Record<string, string | undefined>) => {
    const next: Record<string, string | undefined> = { ...sp, ...patch };
    if (!('id' in patch)) delete next.id;
    const usp = new URLSearchParams();
    for (const [k, v] of Object.entries(next)) if (v) usp.set(k, v);
    return `/alerts${usp.toString() ? '?' + usp.toString() : ''}`;
  };


  return (
    <>
      <header className="page-head">
        <div>
          <h1>Alerts</h1>
          <p className="lede">Active accounts only. Alerts close on their own once the problem stops showing up in a sync; resolve one yourself and it stays quiet for 3 days.</p>
        </div>
        <nav className="segmented" aria-label="Alert status">
          <a href={link({ status: undefined, by: undefined, severity: undefined })} aria-current={status === 'open' ? 'page' : undefined}>Open <em>{Number(tabs.open)}</em></a>
          <a href={link({ status: 'closed', by: undefined, severity: undefined })} aria-current={status === 'closed' ? 'page' : undefined}>Resolved, last 30 days <em>{Number(tabs.team) + Number(tabs.auto)}</em></a>
        </nav>
      </header>

      <div className="triage">
        <nav className="facets" aria-label="Filter alerts">
          <div className="facet clients">
            <a href={link({ account: undefined })} className={!sp.account ? 'on' : ''}>All clients<em>{total}</em></a>
            {clients.map((c) => (
              <a key={c.id} href={link({ account: c.id })} className={`${sp.account === c.id ? 'on' : ''} ${c.n ? '' : 'none'}`}
                title={`${c.health.kind === 'scored' ? `Health ${c.health.score}/100` : c.health.label}${c.health.reasons.length ? ': ' + c.health.reasons.join('; ') : ''}`}>
                <span className="cl">
                  <i className={`dot ${c.worst || 'ok'}`} aria-hidden="true" />
                  <span className="nm">{c.name}</span>
                </span>
                <em>{c.n}</em>
              </a>
            ))}
            {sp.rule ? <a href={link({ rule: undefined })} className="small">Showing {RULE_LABEL[sp.rule] || sp.rule} only · clear</a> : null}
          </div>
        </nav>

        <div className="queue">
          <div className="queue-head">
            <span>{alerts.length} {alerts.length === 1 ? 'alert' : 'alerts'}{sp.account ? ` for ${clients.find((c) => c.id === sp.account)?.name || 'this client'}` : ''}{status === 'closed' ? ' resolved' : ''}</span>
            {status === 'closed' ? (
              <div className="sevchips" role="group" aria-label="Resolved by">
                <a href={link({ by: undefined })} aria-current={!by ? 'true' : undefined}>All <em>{Number(tabs.team) + Number(tabs.auto)}</em></a>
                <a href={link({ by: 'team' })} aria-current={by === 'team' ? 'true' : undefined}>By the team <em>{Number(tabs.team)}</em></a>
                <a href={link({ by: 'auto' })} aria-current={by === 'auto' ? 'true' : undefined}>Recovered on their own <em>{Number(tabs.auto)}</em></a>
              </div>
            ) : null}
            <div className="sevchips" role="group" aria-label="Severity">
              <a href={link({ severity: undefined })} aria-current={!sp.severity ? 'true' : undefined}>All <em>{sevTotal}</em></a>
              {SEVS.map((v) => (
                <a key={v} href={link({ severity: sp.severity === v ? undefined : v })} aria-current={sp.severity === v ? 'true' : undefined}
                  className={sc[v] ? '' : 'zero'}>
                  <i className={`dot ${v}`} aria-hidden="true" />{v[0].toUpperCase() + v.slice(1)} <em>{sc[v] || 0}</em>
                </a>
              ))}
            </div>
          </div>
          {alerts.map((a) => (
            <a key={a.id} href={link({ id: String(a.id) })}
              className={`qrow ${selected && selected.id === a.id ? 'sel' : ''} ${a.status === 'open' || a.status === 'snoozed' ? '' : 'closed'}`}
              aria-current={selected && selected.id === a.id ? 'true' : undefined}>
              <div className="top">
                <span className={`sev ${a.severity}`}>{RULE_LABEL[a.rule] || a.rule}</span>
                <span className="when">{status === 'closed' ? `closed ${ago(a.resolved_at)}` : ago(a.first_seen_at)}</span>
              </div>
              <div className="brand">{a.account_name}</div>
              <div className="t">{a.title}</div>
              {paths.get(String(a.id))?.length
                ? <EntityPath path={paths.get(String(a.id))!} compact />
                : a.entity_type !== 'account' && a.entity_type !== undefined && !String(a.entity_name || '').startsWith('Pixel')
                  ? <div className="who">{ENTITY_LABEL[a.entity_type]} {a.entity_name}</div>
                  : a.entity_name && a.entity_name !== a.account_name ? <div className="who">{a.entity_name}</div> : null}
              {status === 'closed' ? (
                <div className="resolved-line">
                  {a.status === 'resolved' ? `✓ Resolved by ${a.resolved_by || 'someone on the team'}` : '✓ Recovered on its own'}
                  {a.status === 'resolved' && a.resolved_note ? `: “${a.resolved_note}”` : ''}
                </div>
              ) : null}
            </a>
          ))}
          {!alerts.length ? (
            <div className="empty">
              <strong>{status === 'open' ? 'Nothing needs attention' : 'Nothing resolved yet'}</strong>
              {status === 'open' ? 'Every active account is within its normal range.' : 'Alerts the team resolves, and ones that recover on their own, show here for 30 days.'}
            </div>
          ) : null}
        </div>

        <div className="detail">
          {selected ? <AlertDetail a={selected} path={paths.get(String(selected.id)) || []} /> : <div className="empty">Select an alert to see the numbers and Claude's diagnosis.</div>}
        </div>
      </div>
    </>
  );
}

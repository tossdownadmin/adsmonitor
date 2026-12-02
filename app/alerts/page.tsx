import { q, ensureSchema } from '@/lib/db';
import AlertDetail from '@/components/AlertDetail';
import { ago, RULE_LABEL, ENTITY_LABEL } from '@/lib/format';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

type SP = Promise<Record<string, string | undefined>>;
const SEV_ORDER = `CASE al.severity WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END`;

export default async function Alerts({ searchParams }: { searchParams: SP }) {
  const sp = await searchParams;
  await ensureSchema();
  const status = sp.status || 'open';

  const where: string[] = [];
  const params: any[] = [];
  const add = (sql: string, v: any) => { params.push(v); where.push(sql.replace('?', `$${params.length}`)); };
  if (status === 'closed') where.push(`al.status IN ('resolved','auto_resolved')`);
  else if (status !== 'all') add('al.status = ?', status);
  if (sp.account) add('al.account_id = ?', sp.account);
  if (sp.rule) add('al.rule = ?', sp.rule);
  const baseWhere = [...where];
  const baseParams = [...params];
  if (sp.severity) add('al.severity = ?', sp.severity);

  const alerts = await q(
    `SELECT al.*, a.name account_name FROM alerts al JOIN accounts a ON a.id=al.account_id
     ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY ${SEV_ORDER}, al.last_seen_at DESC LIMIT 300`,
    params,
  );
  const sevCounts = await q(
    `SELECT al.severity, COUNT(*) n FROM alerts al ${baseWhere.length ? 'WHERE ' + baseWhere.join(' AND ') : ''} GROUP BY 1`,
    baseParams,
  );
  const sf: string[] = [];
  const sfp: any[] = [];
  if (sp.account) { sfp.push(sp.account); sf.push(`account_id = $${sfp.length}`); }
  if (sp.rule) { sfp.push(sp.rule); sf.push(`rule = $${sfp.length}`); }
  const statusCounts = await q(`SELECT status, COUNT(*) n FROM alerts ${sf.length ? 'WHERE ' + sf.join(' AND ') : ''} GROUP BY 1`, sfp);
  const accounts = await q(
    `SELECT a.id, a.name FROM accounts a
     WHERE (a.enabled AND COALESCE(a.account_status,1)=1 AND EXISTS (
              SELECT 1 FROM ad_daily d WHERE d.account_id=a.id AND d.spend > 0 AND d.date > (SELECT MAX(date) FROM ad_daily) - 7))
        OR EXISTS (SELECT 1 FROM alerts x WHERE x.account_id=a.id AND x.status='open')
        OR a.id = $1
     ORDER BY a.name`,
    [sp.account || ''],
  );

  const sc = Object.fromEntries(sevCounts.map((r) => [r.severity, Number(r.n)]));
  const st = Object.fromEntries(statusCounts.map((r) => [r.status, Number(r.n)]));
  const selected = alerts.find((a) => String(a.id) === sp.id) || alerts[0];

  const link = (patch: Record<string, string | undefined>) => {
    const next: Record<string, string | undefined> = { ...sp, ...patch };
    if (!('id' in patch)) delete next.id;
    const usp = new URLSearchParams();
    for (const [k, v] of Object.entries(next)) if (v) usp.set(k, v);
    return `/alerts${usp.toString() ? '?' + usp.toString() : ''}`;
  };

  const statuses: [string, string, number][] = [
    ['open', 'Open', st.open || 0],
    ['snoozed', 'Snoozed', st.snoozed || 0],
    ['closed', 'Closed', (st.resolved || 0) + (st.auto_resolved || 0)],
    ['all', 'Everything', Object.values(st).reduce((a: number, b: any) => a + Number(b), 0)],
  ];

  return (
    <>
      <header className="page-head">
        <div>
          <h1>Alerts</h1>
          <p className="lede">Alerts close on their own once the problem stops showing up in a sync. Resolve one yourself and it stays quiet for 3 days.</p>
        </div>
      </header>

      <div className="triage">
        <nav className="facets" aria-label="Filter alerts">
          <div className="facet">
            <h3>Status</h3>
            {statuses.map(([k, label, n]) => (
              <a key={k} href={link({ status: k })} className={status === k ? 'on' : ''}>{label}<em>{n}</em></a>
            ))}
          </div>
          <div className="facet">
            <h3>Severity</h3>
            {['critical', 'high', 'medium', 'low'].map((s) => (
              <a key={s} href={link({ severity: sp.severity === s ? undefined : s })} className={sp.severity === s ? 'on' : ''}>
                <span className={`sev cap ${s}`}>{s}</span><em>{sc[s] || 0}</em>
              </a>
            ))}
          </div>
          <form className="facet" action="/alerts">
            <h3>Narrow down</h3>
            <input type="hidden" name="status" value={status} />
            {sp.severity ? <input type="hidden" name="severity" value={sp.severity} /> : null}
            <div className="stack">
              <select name="account" defaultValue={sp.account || ''} aria-label="Account">
                <option value="">All accounts</option>
                {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
              </select>
              <select name="rule" defaultValue={sp.rule || ''} aria-label="Alert type">
                <option value="">All alert types</option>
                {Object.entries(RULE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
              <button type="submit" style={{ width: '100%', justifyContent: 'center' }}>Apply</button>
              {sp.account || sp.rule ? <a href={link({ account: undefined, rule: undefined })} className="small">Clear filters</a> : null}
            </div>
          </form>
        </nav>

        <div className="queue">
          <div className="queue-head">{alerts.length} {alerts.length === 1 ? 'alert' : 'alerts'}, most severe first</div>
          {alerts.map((a) => (
            <a key={a.id} href={link({ id: String(a.id) })}
              className={`qrow ${selected && selected.id === a.id ? 'sel' : ''} ${a.status === 'open' || a.status === 'snoozed' ? '' : 'closed'}`}
              aria-current={selected && selected.id === a.id ? 'true' : undefined}>
              <div className="top">
                <span className={`sev ${a.severity}`}>{RULE_LABEL[a.rule] || a.rule}</span>
                <span className="when">{ago(a.first_seen_at)}</span>
              </div>
              <div className="t">{a.title}</div>
              <div className="who">
                {a.account_name}{a.entity_type !== 'account' ? `, ${ENTITY_LABEL[a.entity_type].toLowerCase()} ${a.entity_name}` : ''}
              </div>
            </a>
          ))}
          {!alerts.length ? (
            <div className="empty">
              <strong>{status === 'open' ? 'Nothing needs attention' : 'No alerts here'}</strong>
              {status === 'open' ? 'Every monitored account is within its normal range.' : 'Try another status or clear the filters.'}
            </div>
          ) : null}
        </div>

        <div className="detail">
          {selected ? <AlertDetail a={selected} /> : <div className="empty">Select an alert to see the numbers and Claude's diagnosis.</div>}
        </div>
      </div>
    </>
  );
}

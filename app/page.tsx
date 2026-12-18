import { accountRows } from '@/lib/accounts';
import { q, ensureSchema } from '@/lib/db';
import { parseRange, rangeQuery } from '@/lib/range';
import SetupError from '@/components/SetupError';
import SubmitButton from '@/components/SubmitButton';
import { syncNow } from './actions';
import { countLabel, overviewData, type Priority, type UrgentAlert } from './overview';
import AccountPerformance from './AccountPerformance';
import Icon from './OverviewIcon';
import styles from './overview.module.css';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

const timeZone = 'Asia/Karachi';
const dateHeading = new Intl.DateTimeFormat('en-GB', { dateStyle: 'full', timeZone });
const syncTime = new Intl.DateTimeFormat('en-GB', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone });
const syncDate = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone });

type SyncRun = { started_at: string; finished_at: string | null; accounts_ok: number; accounts_failed: number; failed: boolean };

function SyncStatus({ run, data }: { run?: SyncRun; data: ReturnType<typeof overviewData> }) {
  const timestamp = run && new Date(run.finished_at || run.started_at);
  const unfinished = run && !run.finished_at;
  const delayed = unfinished && Date.now() - timestamp.getTime() > 10 * 60 * 1000;
  const problem = delayed || run?.failed || run?.accounts_failed > 0;
  const label = !run ? 'No sync yet' : delayed ? 'Sync incomplete' : unfinished ? 'Sync in progress'
    : run.failed ? 'Sync failed' : run.accounts_failed ? `${countLabel(run.accounts_failed, 'account')} failed to sync`
    : `${countLabel(run.accounts_ok, 'account')} synced`;
  const sameDay = timestamp && dateHeading.format(timestamp) === dateHeading.format(new Date());

  return (
    <details className={styles.sync}>
      <summary>
        <span className={problem ? styles.blocked : !run || unfinished ? styles.watch : styles.running}>
          <Icon name={problem ? 'warning' : !run || unfinished ? 'sync' : 'check'} />
        </span>
        {label}
        {timestamp && <time dateTime={timestamp.toISOString()}>
          {!sameDay && syncDate.format(timestamp) + ' · '}{syncTime.format(timestamp)} PKT
        </time>}
        <Icon name="down" size={14} />
      </summary>
      <div className={styles.coverage}>
        <strong>{data.monitored} monitored · {data.connected} connected</strong>
        <p>{data.active} spent in the last 7 days. {data.monitored - data.active} had no recent spend.</p>
        {run && !unfinished && <p>Latest sync · {run.accounts_ok} succeeded, {run.accounts_failed} failed.</p>}
        <form action={syncNow}>
          <SubmitButton pending="Syncing accounts">Sync now</SubmitButton>
        </form>
      </div>
    </details>
  );
}

function PriorityItem({ item }: { item: Priority }) {
  return (
    <details className={`${styles.priority} ${styles[item.tone]}`} name="overview-priorities">
      <summary>
        <span className={styles.symbol}><Icon name={item.icon} size={19} /></span>
        <span className={styles.issue}><strong>{item.title}</strong><span>{item.summary}</span></span>
        <span className={styles.action}>{item.action}</span>
        <span className={styles.chevron}><Icon name="chevron" size={15} /></span>
      </summary>
      <div className={styles.evidence}>
        <div className={styles.evidenceHead}><strong>{item.action}</strong><span>Suggested owner · {item.owner}</span></div>
        <p>{item.next}</p>
        {item.comparison?.length > 0 && (
          <table className={styles.comparison}>
            <thead><tr><th scope="col">Weekly check</th><th scope="col">Prior 7 days</th><th scope="col">Last 7 days</th></tr></thead>
            <tbody>{item.comparison.map(([label, previous, current]) => (
              <tr key={label}><th scope="row">{label}</th><td>{previous}</td><td>{current}</td></tr>
            ))}</tbody>
          </table>
        )}
        <div className={styles.links}>
          {item.links.map(link => <a href={link.href} key={link.href}>{link.label}<Icon name="arrow" size={14} /></a>)}
        </div>
      </div>
    </details>
  );
}

export default async function Overview({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const view = sp.view === 'all' || sp.view === 'active' ? sp.view : 'monitored';
  try {
    await ensureSchema();
  } catch (e) {
    return <SetupError e={e} />;
  }

  // One existing open alert per monitored account. Never load diagnoses or sync logs into the UI.
  const [[{ maxd }], [lastRun], alerts] = await Promise.all([
    q<{ maxd: string | null }>('SELECT MAX(date)::text maxd FROM ad_daily'),
    q<SyncRun>(`SELECT started_at, finished_at, accounts_ok, accounts_failed, COALESCE(log LIKE '%SYNC FAILED:%', false) failed
                FROM sync_runs ORDER BY id DESC LIMIT 1`),
    q<UrgentAlert>(`SELECT DISTINCT ON (al.account_id) al.id, al.account_id, al.severity, al.rule, al.entity_name, al.title,
                    al.metrics->>'recent_roas' recent_roas, al.metrics->>'baseline_roas' baseline_roas,
                    al.metrics->>'recent_results' recent_results, al.metrics->>'baseline_results' baseline_results
                  FROM alerts al JOIN accounts a ON a.id = al.account_id
                  WHERE a.enabled AND al.status = 'open' AND al.severity IN ('critical', 'high')
                  ORDER BY al.account_id, al.severity = 'critical' DESC, al.last_seen_at DESC, al.id DESC`),
  ]);
  const week = parseRange({}, maxd, 7);
  const earliest = parseRange({ days: '90' }, maxd).from;
  // A bookmarked custom range can age out of the available 90 days.
  const bound = (date?: string) => typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date)
    ? date < earliest ? earliest : date > week.to ? week.to : date
    : undefined;
  const range = parseRange({ from: bound(sp.from), to: bound(sp.to), days: sp.days }, maxd, 7);
  const data = overviewData(await accountRows(range), alerts, week, range, view);
  const scopeHref = (scope: string) => '/' + rangeQuery(range.custom ? { from: range.from, to: range.to } : { days: range.days },
    { view: scope === 'monitored' ? undefined : scope });

  return (
    <div className={styles.overview}>
      <header className={styles.header}>
        <div><h1>Overview</h1><div className={styles.dateline}>{dateHeading.format(new Date())}</div></div>
        <SyncStatus run={lastRun} data={data} />
      </header>

      <section className={styles.panel} aria-labelledby="priorities-heading">
        <div className={styles.sectionHead}>
          <div><h2 id="priorities-heading">Today’s priorities</h2>
            {data.priorityCount > 0 && <span className={styles.count}>{countLabel(data.priorityCount, 'account')}</span>}
          </div>
          <a href="/alerts">All alerts <Icon name="arrow" size={15} /></a>
        </div>
        {data.priorities.slice(0, 3).map(item => <PriorityItem key={item.key} item={item} />)}
        {data.priorities.length > 3 && (
          <details className={styles.more}>
            <summary>{data.priorities.length - 3} more {data.priorities.length === 4 ? 'check' : 'checks'} <Icon name="down" size={14} /></summary>
            {data.priorities.slice(3).map(item => <PriorityItem key={item.key} item={item} />)}
          </details>
        )}
        {!data.priorityCount && (
          <div className={styles.empty}>
            {!data.connected ? 'No accounts yet. Sync to load your Meta accounts.'
              : !data.monitored ? 'No accounts are being monitored.'
              : !lastRun?.finished_at || lastRun.failed || lastRun.accounts_failed ? 'Waiting for a complete sync to confirm priorities.'
              : !data.active ? 'No monitored accounts spent in the last 7 days.'
              : 'No urgent alerts or weekly performance warnings at the last check.'}
          </div>
        )}
      </section>

      <AccountPerformance accounts={data.accounts} range={range} earliest={earliest} latest={week.to} view={view}>
        {data.connected > 0 && (
          <nav className={styles.scope} aria-label="Accounts to display">
            {view !== 'monitored' && <a href={scopeHref('monitored')}>Monitored ({data.monitored})</a>}
            {view !== 'active' && data.active !== data.monitored && <a href={scopeHref('active')}>Active ({data.active})</a>}
            {view !== 'all' && data.connected !== data.monitored && <a href={scopeHref('all')}>All connected ({data.connected})</a>}
          </nav>
        )}
      </AccountPerformance>
    </div>
  );
}

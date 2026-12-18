import { accountRows } from '@/lib/accounts';
import { q, ensureSchema } from '@/lib/db';
import { datesIn, parseRange, rangeQuery } from '@/lib/range';
import { GOAL_ORDER } from '@/lib/goals';
import SetupError from '@/components/SetupError';
import SubmitButton from '@/components/SubmitButton';
import { syncNow } from './actions';
import { adSetEvidence, goalLabel, karachi, overviewRows, shortDate } from './overview-daily';
import AccountPerformance from './AccountPerformance';
import styles from './overview.module.css';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

const localDate = new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: karachi });
const localDay = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: karachi });
const localTime = new Intl.DateTimeFormat('en-GB', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: karachi });
const weekday = new Intl.DateTimeFormat('en-GB', { weekday: 'short', timeZone: 'UTC' });
const count = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

type SyncRun = { finished_at: string | null; accounts_failed: number; failed: boolean };

export default async function Overview({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const view = sp.view === 'all' || sp.view === 'active' ? sp.view : 'monitored';
  try {
    await ensureSchema();
  } catch (e) {
    return <SetupError e={e} />;
  }
  const [[{ maxd }], [lastRun]] = await Promise.all([
    q<{ maxd: string | null }>('SELECT MAX(date)::text maxd FROM ad_daily'),
    q<SyncRun>(`SELECT finished_at, accounts_failed, COALESCE(log LIKE '%SYNC FAILED:%', false) failed
       FROM sync_runs WHERE finished_at IS NOT NULL ORDER BY id DESC LIMIT 1`),
  ]);
  const range = parseRange({}, maxd, 7);
  const days = datesIn(range.pfrom, range.to);
  const rows = await accountRows(range);
  const monitored = rows.filter(row => row.a.enabled);
  const active = monitored.filter(row => row.active);
  const evidence = await adSetEvidence(monitored.filter(row => row.active && ['risk', 'watch'].includes(row.health.band)
    && row.health.kind !== 'blocked' && row.health.kind !== 'early'), days);
  const summaries = overviewRows(rows, days, range, evidence);
  const blockers = summaries.filter(row => row.monitored && row.blocked && (row.active || row.daysOff !== null && row.daysOff <= 14));
  const attention = summaries.filter(row => row.monitored && (blockers.includes(row) || row.syncFailed || (row.active && ['risk', 'watch'].includes(row.band))));
  const visible = view === 'all' ? summaries : summaries.filter(row => view === 'active' ? row.active : row.monitored);
  const now = new Date();
  const lastSync = lastRun?.finished_at ? new Date(lastRun.finished_at) : null;
  const heading = attention.length
    ? `${count(attention.length, 'account')} ${attention.length === 1 ? 'needs' : 'need'} a look.${blockers.length ? ` ${blockers.length} ${blockers.length === 1 ? 'has' : 'have'} stopped running.` : ''}`
    : !monitored.length ? 'No monitored accounts yet.' : !lastSync ? 'Waiting for the first sync.' : 'No monitored accounts need a look.';
  const dates = days.map(day => ({ iso: day, day: String(Number(day.slice(8))), weekday: weekday.format(new Date(day + 'T00:00:00Z')), label: shortDate(day) }));
  const labels = Object.fromEntries(GOAL_ORDER.map(goal => [goal, goalLabel(goal)]));
  const scopeHref = (scope: string) => '/' + rangeQuery({}, { view: scope === 'monitored' ? undefined : scope });

  return (
    <div className={styles.overview}>
      <header className={styles.header}>
        <div className={styles.dateline}>
          <span>{localDate.format(now)} · {count(monitored.length, 'account')}</span>
          {lastSync && <details className={styles.sync}>
            <summary>{`Checked ${localDay.format(lastSync) === localDay.format(now) ? 'at ' : `${localDay.format(lastSync)} at `}${localTime.format(lastSync)} PKT`}</summary>
            <form action={syncNow}><SubmitButton pending="Syncing accounts">Sync now</SubmitButton></form>
          </details>}
        </div>
        <h1>{heading}</h1>
        {(lastRun?.failed || lastRun?.accounts_failed > 0) && <p className={styles.risk}>
          {lastRun.failed ? 'The last sync failed.' : `${count(lastRun.accounts_failed, 'account')} failed to sync.`}
        </p>}
        {!lastSync && <form action={syncNow}><SubmitButton pending="Syncing accounts">Sync now</SubmitButton></form>}
      </header>

      {blockers.length > 0 && (
        <section className={styles.blockers} aria-labelledby="blocker-heading">
          <div className={styles.blockerHead}>
            <span aria-hidden="true" className={styles.warning}>!</span>
            <div>
              <h2 id="blocker-heading">{count(blockers.length, 'blocker')}{blockers.length === 1 ? ' is' : ' are'} stopping delivery</h2>
              <p>{blockers.every(row => row.billing) ? 'Meta reports unpaid balances on these accounts.' : 'Check the Meta account status to restore delivery.'}</p>
            </div>
          </div>
          <div className={styles.cards}>
            {blockers.map(row => <article className={styles.blockerCard} key={row.id}>
              <h3>{row.name}</h3>
              <span className={styles.risk}>{row.billing ? 'Unpaid balance' : row.health}</span>
              <strong>{row.daysOff ? `${count(row.daysOff, 'day')} off` : 'Delivery blocked'}</strong>
              <p>{row.offSince ? `No spend since ${row.offSince}${row.priorAverage > 0 ? ` · previously ~${Math.round(row.priorAverage)} ${row.goalLabel.toLowerCase()} per spending day` : ''}`
                : 'The latest check shows a delivery block.'}</p>
              {row.billingHref ? <a className={styles.billing} href={row.billingHref} target="_blank" rel="noopener noreferrer">Open billing</a>
                : <a className={styles.billing} href={row.href}>Open account</a>}
            </article>)}
          </div>
        </section>
      )}

      <AccountPerformance accounts={visible} dates={dates} labels={labels}>
        <nav className={styles.scope} aria-label="Account coverage and alerts">
          {view !== 'monitored' && <a href={scopeHref('monitored')}>Monitored ({monitored.length})</a>}
          {view !== 'active' && active.length !== monitored.length && <a href={scopeHref('active')}>Active ({active.length})</a>}
          {view !== 'all' && rows.length !== monitored.length && <a href={scopeHref('all')}>All connected ({rows.length})</a>}
          <a href="/alerts">All alerts</a>
        </nav>
      </AccountPerformance>
    </div>
  );
}

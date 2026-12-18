'use client';

import { useEffect, useState, useTransition, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { rangeQuery, type Range } from '@/lib/range';
import type { AccountSummary } from './overview';
import Icon from './OverviewIcon';
import styles from './overview.module.css';

const previewSize = 5;
const periods = [7, 14, 30, 90];
const statusStyle: Record<string, string> = {
  Blocked: styles.blocked, 'Sync failed': styles.blocked, Review: styles.review, Watch: styles.watch, Running: styles.running,
};

function dateSpan(from: string, to: string, year: boolean) {
  const day = (date: string, month: boolean) => new Date(date + 'T00:00:00Z').toLocaleDateString('en-GB', {
    timeZone: 'UTC', day: 'numeric', month: month ? 'short' : undefined, year: month && year ? 'numeric' : undefined,
  });
  return (from === to ? '' : day(from, from.slice(0, 7) !== to.slice(0, 7)) + '–') + day(to, true);
}

function Row({ row, index, trend, scale }: { row: AccountSummary; index: number; trend: boolean; scale: number }) {
  const [expanded, setExpanded] = useState(false);
  const { change } = row;
  const direction = change < 0 ? 'lower' : change > 0 ? 'higher' : null;
  const detailId = 'account-details-' + index;
  return (
    <li className={styles.account}>
      <div className={`${styles.columns} ${styles.row} ${trend ? styles.trends : ''}`}>
        <a className={styles.identity} href={row.href}>
          <span className={styles.initials} aria-hidden="true">{row.initials}</span>
          <span><strong>{row.name}</strong><small>{row.result}</small></span>
        </a>
        <span className={`${styles.status} ${statusStyle[row.status] || ''}`}>{row.status}</span>
        {trend ? (
          <div className={styles.visual}>
            {change === null ? <span>{row.comparison}</span> : (
              <div className={styles.track} aria-hidden="true">
                {direction && <span className={styles[direction]} style={{ width: Math.abs(change) / scale * 50 + '%' }} />}
              </div>
            )}
          </div>
        ) : (
          <>
            <span className={styles.spend}><small>Spend</small>{row.spend}</span>
            <span className={styles.cost}><small>Cost / result</small>
              {row.cost ?? '—'}{row.per1k && row.cost && <span className={styles.per}>per 1,000</span>}
            </span>
          </>
        )}
        <span className={`${styles.delta} ${direction ? styles[direction] : ''}`}>
          <small>Cost change</small>
          <span aria-label={row.comparison}>
            {direction && <Icon name={direction} size={14} />}
            {change === null ? '—' : Math.abs(change) + '%'}
          </span>
        </span>
        <button type="button" className={styles.expand} aria-expanded={expanded} aria-controls={detailId}
          aria-label={`${expanded ? 'Hide' : 'Show'} details for ${row.name}`} onClick={() => setExpanded(!expanded)}>
          <Icon name="chevron" size={15} />
        </button>
      </div>
      <div id={detailId} hidden={!expanded} className={styles.rowDetails}>
        <p><strong>{row.status}</strong> · {row.detail}</p>
        <p>
          {row.spend !== '—' && <>Total spend {row.exactSpend}. </>}
          {row.mainSpend && <>Spend on the main goal {row.mainSpend}. </>}
          {row.cost && <>Cost per {row.unit} {row.cost}{row.previousCost && ` vs ${row.previousCost} previously`}. </>}
          {row.change === null && row.comparison !== row.result && <>{row.comparison}.</>}
        </p>
        <div className={styles.links}>
          <a href={row.href}>Open account <Icon name="arrow" size={14} /></a>
          {row.alerts > 0 && (row.alertsHref
            ? <a href={row.alertsHref}>{row.alerts} open {row.alerts === 1 ? 'alert' : 'alerts'} <Icon name="arrow" size={14} /></a>
            : <span>{row.alerts} open {row.alerts === 1 ? 'alert' : 'alerts'} on file</span>)}
        </div>
      </div>
    </li>
  );
}

type Props = {
  accounts: AccountSummary[];
  range: Range;
  earliest: string;
  latest: string;
  view: string;
  children: ReactNode;
};

export default function AccountPerformance({ accounts, range, earliest, latest, view, children }: Props) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [trend, setTrend] = useState(false);
  const [all, setAll] = useState(view !== 'monitored');
  const [custom, setCustom] = useState(range.custom);
  const [error, setError] = useState('');
  const [from, setFrom] = useState(range.from);
  const [to, setTo] = useState(range.to);
  useEffect(() => {
    setCustom(range.custom);
    setFrom(range.from);
    setTo(range.to);
    setError('');
  }, [range.custom, range.from, range.to]);
  const dates = range.pfrom.slice(0, 4) !== range.to.slice(0, 4);
  const shown = all ? accounts : accounts.slice(0, previewSize);
  // One symmetric scale for all accounts, including those behind 'Show all'.
  const scale = Math.max(100, ...accounts.map(a => Math.abs(a.change ?? 0)));

  function selectRange(next: { days?: number; from?: string; to?: string }) {
    setError('');
    const query = rangeQuery(next, { view: view === 'monitored' ? undefined : view });
    startTransition(() => router.push('/' + query, { scroll: false }));
  }

  return (
    <section className={styles.performance} aria-labelledby="performance-heading" aria-busy={pending}>
      <div className={styles.tableTop}>
        <div>
          <h2 id="performance-heading">Account performance</h2>
          <div className={styles.dateline} aria-live="polite">
            {pending ? 'Updating comparison…' : `${dateSpan(range.from, range.to, dates)} vs ${dateSpan(range.pfrom, range.pto, dates)}`}
          </div>
        </div>
        <div className={styles.tools}>
          <div className={styles.toggle} role="group" aria-label="Performance view">
            <button type="button" aria-pressed={!trend} onClick={() => setTrend(false)}><Icon name="table" size={14} />Table</button>
            <button type="button" aria-pressed={trend} onClick={() => setTrend(true)}><Icon name="trend" size={14} />Trends</button>
          </div>
          <label className={styles.select}>
            <Icon name="calendar" size={15} />
            <select aria-label="Performance reporting period" value={custom ? 'custom' : range.days} disabled={pending}
              onChange={event => {
                const value = event.target.value;
                setCustom(value === 'custom');
                setError('');
                if (value === 'custom') { setFrom(range.from); setTo(range.to); }
                else selectRange({ days: Number(value) });
              }}>
              {Array.from(new Set(range.custom ? periods : [...periods, range.days])).map(n => <option key={n} value={n}>Last {n} {n === 1 ? 'day' : 'days'}</option>)}
              <option value="custom">Custom dates</option>
            </select>
            <Icon name="down" size={14} />
          </label>
        </div>
      </div>
      {custom && (
        <form className={styles.custom} onSubmit={event => {
          event.preventDefault();
          if (from > to) { setError('Choose an end date on or after the start date.'); return; }
          selectRange({ from, to });
        }}>
          <label>From <input type="date" value={from} min={earliest} max={latest} required onChange={e => setFrom(e.target.value)} /></label>
          <label>To <input type="date" value={to} min={earliest} max={latest} required onChange={e => setTo(e.target.value)} /></label>
          <button type="submit" disabled={pending}>Apply</button>
          {error && <span role="alert">{error}</span>}
        </form>
      )}
      <div className={styles.panel}>
        {accounts.length ? (
          <>
            <div className={`${styles.columns} ${styles.headings} ${trend ? styles.trends : ''}`}>
              <span>Account &amp; result</span><span>Status now</span>
              {trend ? <span>Lower cost ← &nbsp; · &nbsp; → Higher cost</span> : <><span>Spend</span><span>Cost / result</span></>}
              <span>{trend ? 'Change' : 'Cost change'}</span>
            </div>
            <ul className={styles.rows} id="performance-rows">
              {shown.map((row, index) => <Row key={row.id} row={row} index={index} trend={trend} scale={scale} />)}
            </ul>
            <div className={styles.footer}>
              <span aria-live="polite">{shown.length} of {accounts.length} {view === 'active' ? 'active ' : view === 'all' ? 'connected ' : 'monitored '}
                {accounts.length === 1 ? 'account' : 'accounts'}</span>
              {accounts.length > previewSize && (
                <button type="button" onClick={() => setAll(!all)} aria-expanded={all} aria-controls="performance-rows">
                  {all ? 'Show fewer accounts' : `Show all ${accounts.length} accounts`}<Icon name="down" size={14} />
                </button>
              )}
            </div>
          </>
        ) : (
          <div className={styles.empty}>{view === 'active' ? 'No account spent in the last 7 days.' : 'No accounts to show.'}</div>
        )}
      </div>
      {children}
    </section>
  );
}

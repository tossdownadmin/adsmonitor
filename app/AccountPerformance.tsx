'use client';

import { useEffect, useState, useTransition, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { rangeQuery, type Range } from '@/lib/range';
import type { AccountSummary } from './overview';
import Icon from './OverviewIcon';
import styles from './overview.module.css';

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

function Strip({ strip }: { strip: AccountSummary['strip'] }) {
  return (
    <div className={styles.strip} role="img" aria-label={strip.summary}>
      {strip.bars.map(b => (
        <span key={b.d} className={`${styles.bar} ${styles['day_' + b.state]}`} title={b.label}>
          <i style={{ height: b.state === 'off' ? undefined : `${Math.round(b.h * 100)}%` }} />
        </span>
      ))}
    </div>
  );
}

function Row({ row, index }: { row: AccountSummary; index: number }) {
  const [expanded, setExpanded] = useState(false);
  const { change } = row;
  const direction = change < 0 ? 'lower' : change > 0 ? 'higher' : null;
  const detailId = 'account-details-' + index;
  return (
    <li className={styles.account}>
      <div className={`${styles.columns} ${styles.row}`}>
        <a className={styles.identity} href={row.href}>
          <span className={styles.initials} aria-hidden="true">{row.initials}</span>
          <span><strong>{row.name}</strong><small>{row.status !== 'Running' ? <b className={`${styles.statusWord} ${statusStyle[row.status] || ''}`}>{row.status} · </b> : null}{row.judged}</small></span>
        </a>
        <div className={styles.stripCell}>
          <Strip strip={row.strip} />
          <small className={styles.stripNote}>{row.strip.summary}</small>
        </div>
        <span className={styles.resultCell}>{row.results ?? <span className={styles.mutedText}>{row.result}</span>}</span>
        <span className={styles.costCell}>
          {row.cost ?? '—'}{row.per1k && row.cost && <span className={styles.per}>per 1,000</span>}
          {row.change_words && <span className={`${styles.changeWords} ${direction ? styles[direction] : ''}`}>
            {direction && <Icon name={direction} size={13} />}{row.change_words}
          </span>}
        </span>
        <span className={styles.issuesCell}>
          {row.alerts > 0 ? (row.alertsHref
            ? <a className={styles.issueChip} href={row.alertsHref}>{row.alerts} open</a>
            : <span className={styles.issueChip}>{row.alerts} open</span>) : <span className={styles.mutedText}>—</span>}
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
          {row.cost && <>Cost per {row.unit} {row.cost}{row.previousCost && ` vs ${row.previousCost} the period before`}. </>}
          {row.strip.normal && <>Normal cost over these days: {row.strip.normal}{row.per1k ? '' : ` per ${row.unit}`}. </>}
        </p>
        {row.strip.problems.length > 0 && (
          <ul className={styles.dayList}>
            {row.strip.problems.slice(-6).reverse().map(p => (
              <li key={p.label}><span className={`${styles.dot} ${styles['day_' + p.state]}`} />{p.label}</li>
            ))}
          </ul>
        )}
        <div className={styles.links}>
          <a href={row.href}>Open account <Icon name="arrow" size={14} /></a>
          {row.alerts > 0 && row.alertsHref && <a href={row.alertsHref}>{row.alerts} open {row.alerts === 1 ? 'alert' : 'alerts'} <Icon name="arrow" size={14} /></a>}
        </div>
      </div>
    </li>
  );
}

const GROUPS: { key: string; title: string; note: string }[] = [
  { key: 'attention', title: 'Needs attention', note: 'Blocked, open alerts or a weak week' },
  { key: 'ok', title: 'On track', note: 'Spending normally' },
  { key: 'idle', title: 'Not spending', note: 'No spend in the last 7 days' },
];

function Legend() {
  return (
    <div className={styles.legend} aria-hidden="true">
      <span><i className={styles.day_ok} />Normal day</span>
      <span><i className={styles.day_warn} />Expensive day (50%+ above normal)</span>
      <span><i className={styles.day_bad} />Spent with nothing back</span>
      <span><i className={styles.day_off} />No spend</span>
      <span className={styles.legendNote}>Bar height = that day's spend. Hover a day, or open a row, for the details.</span>
    </div>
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
  const [showIdle, setShowIdle] = useState(false);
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
  const grouped = GROUPS.map(g => ({ ...g, rows: accounts.filter(a => a.group === g.key)
    .sort((x, y) => g.key === 'attention' ? x.rank - y.rank || y.spendValue - x.spendValue : y.spendValue - x.spendValue || x.name.localeCompare(y.name)) }))
    .filter(g => g.rows.length);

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
            <Legend />
            <div className={`${styles.columns} ${styles.headings}`}>
              <span>Account</span><span>Day by day</span><span>Results</span><span>Cost per result</span><span>Alerts</span><span />
            </div>
            {grouped.map(g => {
              const hide = g.key === 'idle' && !showIdle;
              return (
                <div key={g.key} className={styles.group}>
                  <div className={`${styles.groupHead} ${styles['group_' + g.key]}`}>
                    <strong>{g.title}</strong><span>{g.rows.length}</span><small>{g.note}</small>
                    {g.key === 'idle' && (
                      <button type="button" onClick={() => setShowIdle(!showIdle)} aria-expanded={showIdle}>
                        {showIdle ? 'Hide' : 'Show'} <Icon name="down" size={13} />
                      </button>
                    )}
                  </div>
                  {!hide && <ul className={styles.rows}>{g.rows.map((row, index) => <Row key={row.id} row={row} index={index + g.key.length * 1000} />)}</ul>}
                </div>
              );
            })}
          </>
        ) : (
          <div className={styles.empty}>{view === 'active' ? 'No account spent in the last 7 days.' : 'No accounts to show.'}</div>
        )}
      </div>
      {children}
    </section>
  );
}

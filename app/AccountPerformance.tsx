'use client';

import { Fragment, useState, type ReactNode } from 'react';
import { GOAL_ORDER, type Goal } from '@/lib/goals';
import type { DailyRow, DayCell } from './overview-daily';
import styles from './overview.module.css';

type DateColumn = { iso: string; day: string; weekday: string; label: string };
const severityStyle = { risk: styles.risk, watch: styles.watch, healthy: styles.healthy, early: styles.early };

function Metrics({ metrics }: { metrics: DailyRow['metrics'] }) {
  const change = metrics.change;
  return (
    <>
      <td className={styles.number}><strong title={metrics.exactResults}>{metrics.results}</strong><span>{metrics.resultLabel}</span></td>
      <td className={styles.number}>{metrics.cost}<span>{metrics.costLabel}</span></td>
      <td className={`${styles.number} ${change < 0 ? styles.risk : ''}`}>
        <span title={metrics.changeLabel}>{change === null ? '—' : (change > 0 ? '+' : change < 0 ? '−' : '') + Math.abs(change) + '%'}</span>
      </td>
    </>
  );
}

export default function AccountPerformance({ accounts, dates, labels, children }: {
  accounts: DailyRow[];
  dates: DateColumn[];
  labels: Partial<Record<Goal, string>>;
  children?: ReactNode;
}) {
  const [objective, setObjective] = useState<Goal | 'all'>('all');
  const [expanded, setExpanded] = useState<string | null>(null);
  const [picked, setPicked] = useState<{ id: string; date: DateColumn; cell: DayCell; name: string } | null>(null);
  const counts = new Map<Goal, number>();
  accounts.forEach(row => counts.set(row.goal, (counts.get(row.goal) ?? 0) + 1));
  const activeGoal = objective === 'all' || counts.has(objective) ? objective : 'all';
  const shown = activeGoal === 'all' ? accounts : accounts.filter(row => row.goal === activeGoal);

  function filter(goal: Goal | 'all') {
    setObjective(goal);
    setExpanded(null);
    setPicked(null);
  }

  function renderDays(name: string, id: string, cells: DayCell[]) {
    return dates.map((date, index) => {
      const cell = cells[index];
      const selected = picked?.id === id && picked.date.iso === date.iso;
      return (
        <td className={styles.day} key={date.iso}>
          <button type="button" className={`${styles.cell} ${styles[cell.state]}`} aria-pressed={selected}
            aria-label={`${name}, ${date.label}. ${cell.detail}`} title={cell.detail}
            onClick={() => setPicked(selected ? null : { id, date, cell, name })}>
            {cell.value}
          </button>
        </td>
      );
    });
  }

  function selection(id: string) {
    if (picked?.id !== id) return null;
    return (
      <tr className={styles.noteRow}><td colSpan={20}>
        <div aria-live="polite"><strong>{picked.name} · {picked.date.label}</strong><span>{picked.cell.detail}</span></div>
      </td></tr>
    );
  }

  return (
    <section aria-labelledby="performance-heading" className={styles.performance}>
      <div className={styles.tableTop}>
        <h2 id="performance-heading">All accounts, day by day</h2>
        <div className={styles.legend} aria-label="Daily result legend">
          <span><i className={styles.regular}>9</i>Results that day</span>
          <span><i className={styles.expensive}>3</i>Cost 50%+ above normal</span>
          <span><i className={styles.zero}>0</i>Spent, no results</span>
          <span><i className={styles.empty}>–</i>No spend recorded</span>
          <span><i className={styles.missing}>?</i>Data unavailable</span>
        </div>
      </div>
      <div className={styles.filters} role="group" aria-label="Filter accounts by main objective">
        <span>Main objective</span>
        <button type="button" aria-pressed={activeGoal === 'all'} onClick={() => filter('all')}>
          All objectives <small>{accounts.length}</small>
        </button>
        {GOAL_ORDER.filter(goal => counts.has(goal)).map(goal => (
          <button type="button" key={goal} aria-pressed={activeGoal === goal} onClick={() => filter(goal)}>
            {labels[goal]} <small>{counts.get(goal)}</small>
          </button>
        ))}
        <span className={styles.srOnly} aria-live="polite">{shown.length} accounts shown</span>
      </div>
      {!shown.length ? <div className={styles.noRows}>No accounts to show in this view.</div> : (
        <div className={styles.tablePanel} role="region" aria-label="Daily account performance" tabIndex={0}>
          <table className={styles.table}>
            <thead>
              <tr className={styles.weekGroups}>
                <th colSpan={2}></th>
                <th scope="colgroup" colSpan={7}>Last week</th>
                <th scope="colgroup" colSpan={7}>This week</th>
                <th colSpan={4}></th>
              </tr>
              <tr className={styles.headings}>
                <th scope="col" className={styles.accountColumn}>Account</th>
                <th scope="col">Health</th>
                {dates.map((date, index) => <th key={date.iso} scope="col" title={date.label}
                  className={index === 13 ? styles.latest : ['Sat', 'Sun'].includes(date.weekday) ? styles.weekend : ''}>
                  <span>{date.weekday}</span><b>{date.day}</b>
                </th>)}
                <th scope="col">This week</th>
                <th scope="col">Cost / result<br />or ROAS</th>
                <th scope="col">vs last wk</th>
                <th scope="col"><span className={styles.srOnly}>Action</span></th>
              </tr>
            </thead>
            <tbody>
              {shown.map(row => {
                const open = expanded === row.id;
                const canExpand = row.monitored && !row.blocked && (row.band === 'risk' || row.band === 'watch');
                return (
                  <Fragment key={row.id}>
                    <tr className={styles.accountRow}>
                      <th scope="row" className={styles.accountColumn}>
                        <a href={row.href} className={styles.accountName}>{row.name}</a>
                        <span className={styles.secondary}>{row.goalLabel}</span>
                      </th>
                      <td className={styles.health}>
                        <div className={severityStyle[row.band]}>
                          {row.score !== null && <strong>{row.score} </strong>}{row.health}
                        </div>
                        {row.score !== null && <div aria-hidden="true" className={styles.healthTrack}>
                          <span className={severityStyle[row.band]} style={{ width: row.score + '%' }} />
                        </div>}
                        {row.reason && <small>{row.reason}</small>}
                      </td>
                      {renderDays(row.name, row.id, row.cells)}
                      <Metrics metrics={row.metrics} />
                      <td className={styles.actionCell}>
                        {row.billingHref && row.monitored ? (
                          <a href={row.billingHref} target="_blank" rel="noopener noreferrer" className={styles.rowAction}>Open billing</a>
                        ) : canExpand ? (
                          <button type="button" className={styles.rowAction} aria-expanded={open}
                            onClick={() => { setExpanded(open ? null : row.id); setPicked(null); }}>
                            {open ? 'Hide details' : 'See why'}
                          </button>
                        ) : row.blocked && row.monitored ? <a className={styles.rowAction} href={row.href}>Open account</a> : null}
                      </td>
                    </tr>
                    {selection(row.id)}
                    {open && row.adSets.map(adSet => {
                      const id = row.id + ':' + adSet.id;
                      return (
                        <Fragment key={id}>
                          <tr className={styles.adSet}>
                            <th scope="row" className={styles.accountColumn}>{adSet.name}<span className={styles.secondary}>
                              Ad set{adSet.share !== null && ` · ${adSet.share}% of this week’s goal spend`}
                            </span></th>
                            <td />
                            {renderDays(adSet.name, id, adSet.cells)}
                            <Metrics metrics={adSet.metrics} />
                            <td />
                          </tr>
                          {selection(id)}
                        </Fragment>
                      );
                    })}
                    {open && <tr className={styles.noteRow}><td colSpan={20}>
                      <div><strong>What to check</strong><span>{row.reasons.join(' · ')}</span><a href={row.href}>Open account details →</a></div>
                    </td></tr>}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <div className={styles.footer}>
        <span>Select a day for spend, results and cost. The health score uses the latest weekly check.</span>
        {children}
      </div>
    </section>
  );
}

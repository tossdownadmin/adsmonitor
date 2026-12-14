import { resolveAlert, snoozeAlert, reopenAlert, diagnose } from '@/app/actions';
import SubmitButton from './SubmitButton';
import AlertAds from './AlertAds';
import TrackingCheck from './TrackingCheck';
import { MANUAL_CHECK } from '@/lib/events-manager';
import EntityPath from './EntityPath';
import type { PathItem } from '@/lib/status';
import { ago, fmtNum, RULE_LABEL, ENTITY_LABEL, METRIC_LABEL } from '@/lib/format';

function Figures({ m }: { m: any }) {
  if (!m) return null;
  const entries = Object.entries(m).filter(([k, v]) => v !== null && k !== 'feedback' && typeof v !== 'object');
  if (!entries.length) return null;
  return (
    <dl className="figures">
      {entries.map(([k, v]) => (
        <div key={k}>
          <dt>{METRIC_LABEL[k] || k.replace(/_/g, ' ')}</dt>
          <dd>{typeof v === 'number' ? fmtNum(v, k === 'pacing' ? 2 : Number.isInteger(v) ? 0 : 2) : String(v)}</dd>
        </div>
      ))}
    </dl>
  );
}

const WHEN: Record<string, string> = { now: 'Now', today: 'Today', this_week: 'This week' };

function ClaudeRead({ d, at }: { d: any; at: any }) {
  return (
    <section className="claude" aria-label="Claude's diagnosis">
      <div className="claude-head">
        <span className="who">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
            <path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M5.6 18.4l2.1-2.1M16.3 7.7l2.1-2.1" />
          </svg>
          Claude's diagnosis
        </span>
        <span className="small muted">
          {d.is_false_alarm ? <span className="false-alarm">Likely a false alarm</span> : null} Confidence {d.confidence || 'unknown'}, {ago(at)}
        </span>
      </div>
      <p className="summary">{d.summary}</p>

      {d.recommended_actions?.length ? (
        <div className="dx-block">
          <h4>What to do</h4>
          <ol className="dx-actions">
            {d.recommended_actions.filter((x: any) => !MANUAL_CHECK.test(`${x.action} ${x.why}`)).slice(0, 3).map((x: any, i: number) => (
              <li key={i}>
                <span className={`when when-${x.priority}`}>{WHEN[x.priority] || x.priority}</span>
                <div>
                  <b>{x.action}</b>
                  {x.why ? <span className="why">{x.why}</span> : null}
                </div>
              </li>
            ))}
          </ol>
        </div>
      ) : null}

      {d.likely_causes?.length ? (
        <div className="dx-block">
          <h4>Why Claude thinks so</h4>
          <ul className="dx-causes">
            {d.likely_causes.slice(0, 3).map((c: any, i: number) => (
              <li key={i}>
                <span className={`likely ${c.likelihood}`} title={`${c.likelihood} likelihood`}>{c.likelihood}</span>
                <div><b>{c.cause}</b>{c.evidence ? <span className="why">{c.evidence}</span> : null}</div>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {d.check_next?.filter((x: string) => !MANUAL_CHECK.test(x)).length ? (
        <p className="dx-check"><b>Check first:</b> {d.check_next.filter((x: string) => !MANUAL_CHECK.test(x)).slice(0, 2).join(' · ')}</p>
      ) : null}
    </section>
  );
}

export default function AlertDetail({ a, path = [] }: { a: any; path?: PathItem[] }) {
  const live = a.status === 'open' || a.status === 'snoozed';
  const statusText: Record<string, string> = {
    snoozed: `Snoozed until ${a.snoozed_until ? new Date(a.snoozed_until).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' }) : 'later'}`,
    resolved: `Resolved ${ago(a.resolved_at)}${a.resolved_by ? ` by ${a.resolved_by}` : ''}`,
    auto_resolved: `Cleared on its own ${ago(a.resolved_at)}`,
  };
  return (
    <article>
      <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
        <span className={`sev cap ${a.severity}`}>{a.severity}</span>
        <span className="tag">{RULE_LABEL[a.rule] || a.rule}</span>
        {statusText[a.status] ? <span className="tag good">{statusText[a.status]}</span> : null}
        <span className="small muted" style={{ marginLeft: 'auto' }}>
          First seen {ago(a.first_seen_at)}, last confirmed {ago(a.last_seen_at)}
        </span>
      </div>
      <a className="brand-big" href={`/accounts/${a.account_id}`}>{a.account_name || a.account_id}</a>
      <h2>{a.title}</h2>
      {path.length ? <EntityPath path={path} /> : a.entity_type !== 'account' || (a.entity_name && a.entity_name !== a.account_name) ? (
        <div className="crumb">{a.entity_type !== 'account' ? `${ENTITY_LABEL[a.entity_type]}: ` : ''}{a.entity_name}</div>
      ) : null}
      {a.detail ? <p className="why">{a.detail}</p> : null}
      <Figures m={a.metrics} />
      <TrackingCheck a={a} />
      <AlertAds a={a} />
      {a.metrics?.feedback ? (
        <p className="small muted" style={{ marginTop: 10 }}>Meta review feedback: {JSON.stringify(a.metrics.feedback)}</p>
      ) : null}

      {a.diagnosis ? (
        <ClaudeRead d={a.diagnosis} at={a.diagnosed_at} />
      ) : (
        <div className="claude-empty">
          <p>
            {a.diagnosis_error
              ? <span className="err">{/expired|security token|UnrecognizedClient|403/i.test(a.diagnosis_error) ? 'Claude can\'t run: the Bedrock key in Vercel (AWS_BEARER_TOKEN_BEDROCK) has expired or was rejected. Replace it and redeploy.' : `The last diagnosis failed: ${a.diagnosis_error}`}</span>
              : 'Claude hasn’t looked at this alert yet. It reads the last 14 days for this item and the ads behind it, then suggests causes and next steps.'}
          </p>
          <form action={diagnose}>
            <input type="hidden" name="id" value={a.id} />
            <SubmitButton className="primary" pending="Claude is reading the data">Diagnose with Claude</SubmitButton>
          </form>
        </div>
      )}
      {!live && (a.status === 'resolved' || a.status === 'auto_resolved') ? (
        <div className="resolution">
          <b>{a.status === 'resolved' ? `Resolved by ${a.resolved_by || 'someone on the team'}` : 'Recovered on its own'}</b>
          <span className="small muted"> {a.resolved_at ? new Date(a.resolved_at).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Karachi' }) : ''}</span>
          <p>{a.status === 'resolved' ? (a.resolved_note || 'No note left.') : 'The latest sync no longer found the problem.'}</p>
        </div>
      ) : null}

      <div className="toolbar">
        {live ? (
          <>
            <form action={resolveAlert}>
              <input type="hidden" name="id" value={a.id} />
              <input name="note" placeholder="What did you change? (optional)" aria-label="Resolution note" />
              <SubmitButton pending="Resolving">Resolve</SubmitButton>
            </form>
            <form action={snoozeAlert}>
              <input type="hidden" name="id" value={a.id} />
              <input type="hidden" name="hours" value="24" />
              <SubmitButton className="quiet" pending="Snoozing">Snooze 24 h</SubmitButton>
            </form>
          </>
        ) : (
          <form action={reopenAlert}>
            <input type="hidden" name="id" value={a.id} />
            <SubmitButton pending="Reopening">Reopen</SubmitButton>
          </form>
        )}
        {a.diagnosis ? (
          <form action={diagnose} style={{ marginLeft: 'auto' }}>
            <input type="hidden" name="id" value={a.id} />
            <SubmitButton className="quiet" pending="Claude is reading the data">Run diagnosis again</SubmitButton>
          </form>
        ) : null}
      </div>
    </article>
  );
}

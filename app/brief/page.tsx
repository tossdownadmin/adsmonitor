import { q, ensureSchema } from '@/lib/db';
import { regenerateBrief } from '@/app/actions';
import SubmitButton from '@/components/SubmitButton';
import { ago } from '@/lib/format';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

const WHEN: Record<string, string> = { now: 'Now', today: 'Today', this_week: 'This week' };

export default async function Brief() {
  await ensureSchema();
  const [b] = await q(`SELECT * FROM briefs ORDER BY id DESC LIMIT 1`);
  const accounts = await q(`SELECT id, name FROM accounts`);
  const idOf = (name: string) => accounts.find((a) => a.name === name)?.id;
  const acct = (name: string) => {
    const id = idOf(name);
    return id ? <a href={`/accounts/${id}`} className="brief-acct">{name}</a> : <span className="brief-acct">{name}</span>;
  };
  const c = b?.content;
  const f = b?.facts;
  const dateLabel = b ? new Date(b.created_at).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' }) : '';

  return (
    <>
      <header className="page-head">
        <div>
          <h1>Daily brief</h1>
          <p className="lede">
            {b ? <>{dateLabel}. Written {ago(b.created_at)} from {f?.active_accounts ?? 0} active accounts, covering changes since {ago(f?.since)}.</> :
              'Written automatically after the morning sync: what changed, the three things to do first, and which accounts got worse.'}
          </p>
        </div>
        <form action={regenerateBrief}>
          <SubmitButton className="primary" pending="Writing the brief">{b ? 'Write a fresh brief' : 'Write the brief now'}</SubmitButton>
        </form>
      </header>

      {!b ? (
        <div className="panel empty"><strong>No brief yet</strong>It appears after the next sync, or write one now.</div>
      ) : (
        <>
          {b.error ? <p className="small err" style={{ marginTop: 0 }}>{b.error}</p> : null}

          {c ? (
            <section className="brief-hero">
              <p className="brief-headline">{c.headline}</p>
              <p className="brief-summary">{c.summary}</p>
            </section>
          ) : null}

          <section className="section">
            <div className="section-head"><h2>Do these first</h2></div>
            <div className="brief-actions">
              {(c?.top_actions || []).map((x: any, i: number) => (
                <article key={i} className="brief-action">
                  <div className="brief-action-top">
                    <span className="brief-num">{i + 1}</span>
                    <span className={`likely when-${x.urgency}`}>{WHEN[x.urgency] || x.urgency}</span>
                  </div>
                  {acct(x.account)}
                  <h3>{x.action}</h3>
                  <p>{x.why}</p>
                </article>
              ))}
              {!c && f?.new_alerts?.length ? f.new_alerts.slice(0, 3).map((a: any) => (
                <article key={a.id} className="brief-action">
                  <div className="brief-action-top"><span className={`sev cap ${a.severity}`}>{a.severity}</span></div>
                  {acct(a.account)}
                  <h3>{a.claude_first_action || a.title}</h3>
                  <p>{a.type}</p>
                </article>
              )) : null}
            </div>
          </section>

          <div className="brief-cols">
            <section className="section panel brief-list">
              <h2>Accounts that got worse</h2>
              {(c?.worse_accounts?.length ? c.worse_accounts : (f?.accounts_worse || []).map((w: any) => ({ account: w.account, what_changed: `Health ${w.from} → ${w.to}. ${w.reasons.join(', ')}` }))).map((w: any, i: number) => {
                const fw = (f?.accounts_worse || []).find((x: any) => x.account === w.account);
                return (
                  <div key={i} className="brief-row">
                    <div className="brief-row-head">
                      {acct(w.account)}
                      {fw ? <span className="brief-delta">{fw.from} → <b>{fw.to}</b></span> : null}
                    </div>
                    <p>{w.what_changed}</p>
                  </div>
                );
              })}
              {!(c?.worse_accounts?.length || f?.accounts_worse?.length) ? <p className="muted">No account dropped 10 or more health points since yesterday.</p> : null}
            </section>

            <section className="section panel brief-list">
              <h2>Since the last brief</h2>
              {(c?.overnight || []).map((o: any, i: number) => (
                <div key={i} className="brief-row"><div className="brief-row-head">{acct(o.account)}</div><p>{o.line}</p></div>
              ))}
              {!c ? (f?.new_alerts || []).slice(0, 8).map((a: any) => (
                <div key={a.id} className="brief-row"><div className="brief-row-head">{acct(a.account)} <span className={`sev cap ${a.severity}`}>{a.severity}</span></div><p>{a.title}</p></div>
              )) : null}
              {c?.good_news?.length ? (
                <>
                  <h3 className="brief-sub">Good news</h3>
                  <ul className="brief-good">{c.good_news.map((g: string, i: number) => <li key={i}>{g}</li>)}</ul>
                </>
              ) : null}
            </section>
          </div>

          <p className="hint" style={{ marginTop: 18 }}>
            {f?.new_alerts?.length ?? 0} new alerts, {f?.cleared?.length ?? 0} cleared, {f?.budget_moves?.length ?? 0} budget moves and{' '}
            {f?.creative_calls?.length ?? 0} creative calls were considered. <a href="/alerts">Open all alerts</a>
          </p>
        </>
      )}
    </>
  );
}

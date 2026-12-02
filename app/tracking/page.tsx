import { q, ensureSchema } from '@/lib/db';
import { ago, fmtNum } from '@/lib/format';
import { pixelEventFor } from '@/lib/meta';
import { MAIN_RESULT } from '@/lib/accounts';

export const dynamic = 'force-dynamic';

const TRACKING_RULES = ['pixel_stale', 'pixel_event_drop', 'conversion_rate_drop', 'orders_gap', 'crm_feed_stale'];

export default async function Tracking() {
  await ensureSchema();
  const [{ maxd } = { maxd: null }] = await q(`SELECT MAX(date)::text maxd FROM ad_daily`);
  const accounts = maxd
    ? await q(
        `SELECT a.id, a.name, a.primary_action, a.primary_action_auto,
           SUM(d.spend) FILTER (WHERE d.date > $1::date - 3) spend3,
           SUM(d.results) FILTER (WHERE d.date > $1::date - 3 AND ${MAIN_RESULT}) res3,
           SUM(d.link_clicks) FILTER (WHERE d.date > $1::date - 3 AND ${MAIN_RESULT}) clicks3,
           SUM(d.results) FILTER (WHERE d.date <= $1::date - 3 AND ${MAIN_RESULT}) res7,
           SUM(d.link_clicks) FILTER (WHERE d.date <= $1::date - 3 AND ${MAIN_RESULT}) clicks7
         FROM accounts a JOIN ad_daily d ON d.account_id=a.id AND d.date > $1::date - 10
         WHERE a.enabled
         GROUP BY a.id HAVING SUM(d.spend) FILTER (WHERE d.date > $1::date - 7) > 0 ORDER BY a.name`,
        [maxd],
      )
    : [];
  const ids = accounts.map((a) => a.id);
  const [pixels, events, orders, alerts] = await Promise.all([
    q(`SELECT * FROM pixels WHERE account_id = ANY($1::text[])`, [ids]),
    maxd ? q(`SELECT account_id, event, SUM(count) FILTER (WHERE date > $2::date - 3 AND date <= $2::date) / 3.0 r,
                     SUM(count) FILTER (WHERE date > $2::date - 10 AND date <= $2::date - 3) / 7.0 b
              FROM pixel_events e WHERE account_id = ANY($1::text[])
                AND EXISTS (SELECT 1 FROM pixels p WHERE p.account_id=e.account_id AND p.pixel_id=e.pixel_id AND p.used_by_ads)
              GROUP BY 1, 2`, [ids, maxd]) : Promise.resolve([] as any[]),
    maxd ? q(`SELECT account_id, SUM(orders) FILTER (WHERE date > $2::date - 3) / 3.0 r, COUNT(*) n
              FROM account_orders WHERE account_id = ANY($1::text[]) AND date > $2::date - 10 AND date <= $2::date GROUP BY 1`, [ids, maxd]) : Promise.resolve([] as any[]),
    q(`SELECT account_id, id, rule, severity, title FROM alerts WHERE status='open' AND rule = ANY($1::text[])`, [TRACKING_RULES]),
  ]);

  const rows = accounts.map((a) => {
    const allPx = pixels.filter((p) => p.account_id === a.id);
    const px = allPx.filter((p) => p.used_by_ads);
    const ignored = allPx.length - px.length;
    const ev = pixelEventFor(a.primary_action || a.primary_action_auto);
    const e = events.find((x) => x.account_id === a.id && x.event === ev);
    const pv = events.find((x) => x.account_id === a.id && x.event === 'PageView');
    const o = orders.find((x) => x.account_id === a.id);
    const al = alerts.filter((x) => x.account_id === a.id);
    const freshest = px.map((p) => p.last_fired_time).filter(Boolean).sort().pop();
    const rate = (r: any, c: any) => (Number(c) > 0 ? (Number(r) / Number(c)) * 100 : null);
    const status = al.some((x) => x.severity === 'critical') ? 'broken' : al.length ? 'check' : px.length ? 'ok' : allPx.length ? 'nopixel' : 'unknown';
    return { a, px, ignored, ev, e, pv, o, al, freshest, cr3: rate(a.res3, a.clicks3), cr7: rate(a.res7, a.clicks7), status };
  });
  const order = { broken: 0, check: 1, unknown: 2, nopixel: 3, ok: 4 } as Record<string, number>;
  rows.sort((x, y) => order[x.status] - order[y.status]);
  const label: Record<string, [string, string]> = {
    broken: ['Broken', 'crit'], check: ['Check', 'warn'], ok: ['Tracking', 'good'], unknown: ['No pixel access', ''], nopixel: ['Ads use no pixel', ''],
  };

  return (
    <>
      <header className="page-head">
        <div>
          <h1>Tracking health</h1>
          <p className="lede">
            Whether Meta is still receiving each account's conversions. Only the pixel(s) the live ads use are checked; other pixels on the account
            are ignored. "Ads use no pixel" means the live campaigns optimise for something else, such as messages or instant forms.
          </p>
        </div>
      </header>

      <div className="panel" style={{ overflowX: 'auto' }}>
        <table className="data">
          <thead>
            <tr>
              <th>Account</th><th>Status</th><th>Pixel last event</th><th className="num">Conversion events / day</th>
              <th className="num">Page views / day</th><th className="num">Ad conversion rate</th><th className="num">Real orders / day</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(({ a, px, ignored, ev, e, pv, o, al, freshest, cr3, cr7, status }) => {
              const [text, cls] = label[status];
              const dp = (x: any) => (Number(x) >= 10 ? 0 : 1);
              const trend = (r: any, b: any) => (b && Number(b) > 0 ? `${fmtNum(r, dp(r))} vs ${fmtNum(b, dp(b))}` : r ? fmtNum(r, dp(r)) : "—");
              return (
                <tr key={a.id}>
                  <td>
                    <a href={`/accounts/${a.id}`} style={{ fontWeight: 600, color: 'var(--ink)' }}>{a.name}</a>
                    {al.map((x) => <div key={x.id} className="small"><a href={`/alerts?id=${x.id}&account=${a.id}`}>{x.title}</a></div>)}
                  </td>
                  <td><span className={`tag ${cls}`}>{text}</span></td>
                  <td className="small">
                    {freshest ? ago(freshest) : px.length ? 'never' : '—'}
                    <div className="muted">{px.map((p) => `${p.name}${p.optimised_event ? ` (${String(p.optimised_event).toLowerCase().replace(/_/g, ' ')})` : ''}`).join(', ')}</div>
                    {ignored ? <div className="muted">{ignored} other pixel{ignored === 1 ? '' : 's'} not used by live ads, ignored</div> : null}
                  </td>
                  <td className="num">{e ? trend(e.r, e.b) : '—'}<div className="small muted">{ev || 'no pixel event for this result'}</div></td>
                  <td className="num">{pv ? trend(pv.r, pv.b) : '—'}</td>
                  <td className="num">{cr3 !== null ? `${cr3.toFixed(1)}%` : '—'}<div className="small muted">{cr7 !== null ? `${cr7.toFixed(1)}% the week before` : ''}</div></td>
                  <td className="num">{o ? fmtNum(o.r, 1) : <span className="muted small">not connected</span>}</td>
                </tr>
              );
            })}
            {!rows.length ? <tr><td colSpan={7} className="empty"><strong>No active accounts yet</strong>Run a sync first.</td></tr> : null}
          </tbody>
        </table>
      </div>

      <section className="section panel" style={{ padding: '16px 18px' }}>
        <h2>Connecting real orders</h2>
        <p className="lede" style={{ marginTop: 6 }}>
          The strongest check compares Meta's purchases with the orders the restaurant actually received. When order data is ready, push it once a day
          from MetrixMate, BigQuery or n8n to <code>POST /api/orders</code> with header <code>Authorization: Bearer ORDERS_SECRET</code> and a body like{' '}
          <code>{'[{"account_id":"act_123","date":"2026-12-01","orders":84,"revenue":152000}]'}</code>. The "Meta vs orders gap" check switches on by itself.
        </p>
      </section>
    </>
  );
}
